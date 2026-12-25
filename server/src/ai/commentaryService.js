import { EventEmitter } from "node:events";
import { Ball } from "../models/Ball.js";
import { DEMO_TEAMS } from "../simulator/teams.js";
import {
  DEFAULT_LLM_TIMEOUT_MS,
  extractJsonObject,
  resolveLlmConfigs,
  runLlmWithFallback,
} from "./llmClient.js";
import { defaultQuotaManager } from "./quotaManager.js";

const COMMENTARY_SYSTEM_PROMPT = [
  "Write ONE short, vivid cricket commentary sentence (max 18 words) using ONLY the JSON ball data inside <ball_data>.",
  "Use exact player names, runs, extra type, and wicket status from <ball_data>.",
  "NEVER invent cumulative scores (like 120/3), partnerships, targets, milestones, player speeds, or other players.",
  "On non-wicket balls, use 'delivers' or 'bowls' (never 'bowled').",
  'Reply ONLY JSON: {"line":"..."}',
].join(" ");

export function buildTemplateCommentary(ball) {
  const totalRuns = (ball.batterRuns || 0) + (ball.extras || 0);

  if (ball.wicket) {
    return `${ball.wicket.playerOut} is out (${ball.wicket.kind}) off ${ball.bowler}!`;
  }

  if (ball.extraType) {
    const label =
      ball.extraType === "wide"
        ? "Wide ball"
        : ball.extraType === "noball"
          ? "No-ball"
          : ball.extraType === "legbye"
            ? "Leg bye"
            : "Bye";
    const suffix =
      ball.extraType === "noball" && ball.batterRuns > 0
        ? ` — ${ball.striker} scores ${ball.batterRuns}, ${totalRuns} total ${
            totalRuns === 1 ? "run" : "runs"
          }.`
        : `, ${totalRuns} ${totalRuns === 1 ? "run" : "runs"} added.`;
    return `${label} from ${ball.bowler}${suffix}`;
  }

  if (ball.batterRuns === 0) {
    return `Dot ball, ${ball.striker} defends solidly against ${ball.bowler}.`;
  }
  if (ball.batterRuns === 4) {
    return `FOUR! ${ball.striker} sends ${ball.bowler} racing to the boundary.`;
  }
  if (ball.batterRuns === 6) {
    return `SIX! ${ball.striker} launches ${ball.bowler} clean over the ropes!`;
  }
  return `${ball.striker} takes ${totalRuns} ${
    totalRuns === 1 ? "run" : "runs"
  } off ${ball.bowler}.`;
}

function collectPlayerTokens(names) {
  const tokenCounts = new Map();
  for (const name of names) {
    for (const part of String(name).toLowerCase().split(/\s+/).filter(Boolean)) {
      if (part.length < 3) continue;
      tokenCounts.set(part, (tokenCounts.get(part) || 0) + 1);
    }
  }
  return tokenCounts;
}

function buildNameTokensForBall(ball) {
  const activeNames = [
    ball.striker,
    ball.nonStriker,
    ball.bowler,
    ball.wicket?.playerOut,
  ].filter(Boolean);

  const tokens = new Set();
  for (const full of activeNames) {
    const lower = full.toLowerCase();
    tokens.add(lower);
    for (const part of lower.split(/\s+/).filter(Boolean)) {
      if (part.length >= 3) {
        tokens.add(part);
      }
    }
  }
  return { activeLower: new Set(activeNames.map((n) => n.toLowerCase())), tokens };
}

export function validateCommentaryLine(rawLine, ball, knownPlayers = []) {
  if (!rawLine || typeof rawLine !== "string") {
    return { valid: false, reason: "empty commentary" };
  }
  if (/[\r\n]/.test(rawLine)) {
    return { valid: false, reason: "multi-line commentary" };
  }
  const line = rawLine.replace(/\s+/g, " ").trim();
  if (line.length < 8 || line.length > 220) {
    return { valid: false, reason: "invalid length" };
  }

  const lower = line.toLowerCase();
  const totalRuns = (ball.batterRuns || 0) + (ball.extras || 0);
  const ballLabel = `${ball.over - 1}.${ball.ballInOver}`;

  // Reject scorelines like "120/3" or invented cumulative concepts.
  if (/\d+\s*\/\s*\d+/.test(line)) {
    return { valid: false, reason: "invented scoreline" };
  }
  if (
    /\b(total|score|target|chasing|required|run rate|crr|rrr|economy|strike rate|partnership|century|fifty|half-century|maiden|hat-trick|series|winning|predict|mph|kph|km\/h)\b/i.test(
      lower
    )
  ) {
    return { valid: false, reason: "invented cumulative or off-ball detail" };
  }

  // Reject decimal numbers other than this ball's over.ball label.
  const decimals = lower.match(/\d+\.\d+/g) || [];
  for (const dec of decimals) {
    if (dec !== ballLabel) {
      return { valid: false, reason: `wrong decimal ${dec}` };
    }
  }

  // Strip valid over.ball label and explicit over/ball references before checking run digits.
  const stripped = lower
    .split(ballLabel)
    .join(" ")
    .replace(new RegExp(`\\bover\\s+${ball.over}\\b`, "g"), " ")
    .replace(new RegExp(`\\bball\\s+${ball.ballInOver}\\b`, "g"), " ");

  const digits = stripped.match(/\b\d+\b/g) || [];
  const allowedDigits = new Set([totalRuns, ball.batterRuns || 0]);
  if (ball.extras > 0) {
    allowedDigits.add(ball.extras);
  }
  for (const dStr of digits) {
    const num = Number(dStr);
    if (!allowedDigits.has(num)) {
      return { valid: false, reason: `wrong number ${num}` };
    }
  }

  // Check English run words.
  if (/\b(dot|no run|no runs|zero)\b/.test(lower) && (totalRuns !== 0 || ball.wicket)) {
    return { valid: false, reason: "dot word on scoring or wicket ball" };
  }
  if (/\bsingle\b|\bone run\b/.test(lower) && totalRuns !== 1 && ball.batterRuns !== 1) {
    return { valid: false, reason: "wrong single mention" };
  }
  if (/\b(two|double|couple)\b/.test(lower) && totalRuns !== 2 && ball.batterRuns !== 2) {
    return { valid: false, reason: "wrong two mention" };
  }
  if (/\b(three|triple)\b/.test(lower) && totalRuns !== 3 && ball.batterRuns !== 3) {
    return { valid: false, reason: "wrong three mention" };
  }
  if (/\b(four|boundary)\b/.test(lower) && ball.batterRuns !== 4 && totalRuns !== 4) {
    return { valid: false, reason: "wrong four/boundary mention" };
  }
  if (/\bfive\b/.test(lower) && totalRuns !== 5 && ball.batterRuns !== 5) {
    return { valid: false, reason: "wrong five mention" };
  }
  if (/\b(six|maximum)\b/.test(lower) && ball.batterRuns !== 6 && totalRuns !== 6) {
    return { valid: false, reason: "wrong six mention" };
  }

  // Reject wrong player names from the match squads.
  const { activeLower, tokens: allowedTokens } = buildNameTokensForBall(ball);
  const allSquadPlayers = knownPlayers.length
    ? knownPlayers
    : DEMO_TEAMS.flatMap((t) => t.players || []);
  const globalTokenCounts = collectPlayerTokens(allSquadPlayers);

  for (const player of allSquadPlayers) {
    const pLower = player.toLowerCase();
    if (activeLower.has(pLower)) {
      continue;
    }
    if (lower.includes(pLower)) {
      return { valid: false, reason: `wrong player ${player}` };
    }
    for (const part of pLower.split(/\s+/).filter(Boolean)) {
      if (part.length < 3 || allowedTokens.has(part)) continue;
      // Check whole-word match for non-participant unique squad names.
      if (
        globalTokenCounts.get(part) >= 1 &&
        new RegExp(`\\b${part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`).test(lower)
      ) {
        return { valid: false, reason: `wrong player token ${part}` };
      }
    }
  }

  // Require at least one participant actor (striker/playerOut or bowler) to be mentioned.
  const actorTokens = new Set();
  for (const name of [ball.striker, ball.bowler, ball.wicket?.playerOut].filter(Boolean)) {
    for (const part of name.toLowerCase().split(/\s+/).filter(Boolean)) {
      if (part.length >= 3) actorTokens.add(part);
    }
  }
  const hasKnownActor = Array.from(actorTokens).some((tok) =>
    new RegExp(`\\b${tok.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`).test(lower)
  );
  if (!hasKnownActor) {
    return { valid: false, reason: "missing active player name" };
  }

  // Check wickets.
  const dismissalRegex =
    /\b(wicket|dismissed|is out|got out|caught|lbw|stumped|run\s*out|clean bowled|departs|falls|timber)\b/;
  if (!ball.wicket) {
    if (dismissalRegex.test(lower)) {
      return { valid: false, reason: "invented wicket" };
    }
  } else {
    const outLower = ball.wicket.playerOut.toLowerCase();
    const outParts = outLower.split(/\s+/).filter((p) => p.length >= 3);
    if (!outParts.some((p) => lower.includes(p))) {
      return { valid: false, reason: "missing dismissed batter name" };
    }
    if (!/\b(wicket|out|bowled|caught|lbw|stumped|run\s*out|dismissed|departs|gone|falls)\b/.test(lower)) {
      return { valid: false, reason: "missing wicket mention" };
    }
    const otherKinds = {
      bowled: /\b(caught|lbw|stumped|run\s*out)\b/,
      caught: /\b(clean bowled|lbw|stumped|run\s*out)\b/,
      lbw: /\b(caught|clean bowled|stumped|run\s*out)\b/,
      stumped: /\b(caught|clean bowled|lbw|run\s*out)\b/,
      runout: /\b(caught|clean bowled|lbw|stumped)\b/,
    };
    const wrongKindPattern = otherKinds[ball.wicket.kind];
    if (wrongKindPattern && wrongKindPattern.test(lower)) {
      return { valid: false, reason: `wrong dismissal kind for ${ball.wicket.kind}` };
    }
  }

  // Check extras.
  const extraRegex = /\b(wide|no-ball|no ball|noball|leg bye|legbye|bye|byes)\b/;
  if (!ball.extraType) {
    if (extraRegex.test(lower)) {
      return { valid: false, reason: "invented extra" };
    }
  } else {
    const expectedExtraPatterns = {
      wide: /\bwide\b/,
      noball: /\b(no-ball|no ball|noball)\b/,
      legbye: /\b(leg bye|legbye)\b/,
      bye: /\bbyes?\b/,
    };
    if (!expectedExtraPatterns[ball.extraType]?.test(lower)) {
      return { valid: false, reason: `missing extra type ${ball.extraType}` };
    }
    if (ball.extraType !== "wide" && /\bwide\b/.test(lower)) {
      return { valid: false, reason: "wrong extra wide" };
    }
    if (ball.extraType !== "noball" && /\b(no-ball|no ball|noball)\b/.test(lower)) {
      return { valid: false, reason: "wrong extra noball" };
    }
    if (ball.extraType === "bye" && /\b(leg bye|legbye)\b/.test(lower)) {
      return { valid: false, reason: "wrong extra legbye" };
    }
  }

  return { valid: true, line };
}

export class CommentaryService extends EventEmitter {
  constructor({
    simulator,
    ballModel = Ball,
    teams = DEMO_TEAMS,
    hasWatchers = null,
    quotaManager = defaultQuotaManager,
    customLlm = null,
    env = process.env,
    fetchImpl = fetch,
    timeoutMs = DEFAULT_LLM_TIMEOUT_MS,
    logger = console,
  }) {
    super();
    this._simulator = simulator;
    this._ballModel = ballModel;
    this._knownPlayers = (teams || []).flatMap((t) => t.players || []);
    this._hasWatchers = hasWatchers;
    this._quotaManager = quotaManager;
    this._customLlm = customLlm;
    this._env = env;
    this._fetchImpl = fetchImpl;
    this._timeoutMs = timeoutMs;
    this._logger = logger;

    this._inFlight = false;
    this._pendingBall = null;
    this._activePromise = Promise.resolve();
    this._onBall = this._handleBall.bind(this);
  }

  attach() {
    this._simulator.on("ball", this._onBall);
  }

  detach() {
    this._simulator.off("ball", this._onBall);
  }

  async flush() {
    await this._activePromise;
  }

  _handleBall(ball) {
    if (!ball || typeof ball.seq !== "number") {
      return;
    }

    // Generate only on the active bowling owner instance and only while someone is watching.
    if (
      typeof this._simulator.isBowlingOwner === "function" &&
      !this._simulator.isBowlingOwner()
    ) {
      return;
    }

    if (typeof this._hasWatchers === "function" && !this._hasWatchers(ball.matchId)) {
      return;
    }

    if (this._inFlight) {
      // Bounded single-slot latest ball: never allow a growing backlog.
      this._pendingBall = ball;
      return;
    }

    this._inFlight = true;
    this._activePromise = this._drainLoop(ball);
  }

  async _drainLoop(initialBall) {
    let nextBall = initialBall;
    try {
      while (nextBall) {
        await this._generateForBall(nextBall);
        nextBall = this._pendingBall;
        this._pendingBall = null;
      }
    } catch (error) {
      this._logger?.error?.(
        "[commentary] Unexpected loop failure:",
        error?.message || error
      );
    } finally {
      this._inFlight = false;
    }
  }

  async generateForBall(ball) {
    return this._generateForBall(ball);
  }

  async _generateForBall(ball) {
    let text = null;
    let source = "template";

    const configs = resolveLlmConfigs(this._env);
    const hasLlm = Boolean(this._customLlm) || configs.length > 0;

    if (hasLlm) {
      try {
        let quotaAllowed = true;
        if (this._quotaManager) {
          const quota = await this._quotaManager.consume("commentary");
          quotaAllowed = quota.allowed;
        }

        if (quotaAllowed) {
          const ballPayload = {
            over: ball.over,
            ballInOver: ball.ballInOver,
            isLegal: ball.isLegal,
            striker: ball.striker,
            nonStriker: ball.nonStriker,
            bowler: ball.bowler,
            batterRuns: ball.batterRuns,
            extras: ball.extras,
            extraType: ball.extraType ?? null,
            wicket: ball.wicket
              ? { kind: ball.wicket.kind, playerOut: ball.wicket.playerOut }
              : null,
            inningsEnded: Boolean(ball.inningsEnded),
          };

          const rawResult = await runLlmWithFallback({
            systemPrompt: COMMENTARY_SYSTEM_PROMPT,
            userPrompt: `<ball_data>${JSON.stringify(ballPayload)}</ball_data>`,
            env: this._env,
            timeoutMs: this._timeoutMs,
            maxCompletionTokens: 120,
            maxOutputTokens: 200,
            reasoningEffort: "low",
            responseMimeType: "application/json",
            fetchImpl: this._fetchImpl,
            customCall: this._customLlm
              ? async ({ systemPrompt, userPrompt, timeoutMs }) =>
                  this._customLlm(ballPayload, { systemPrompt, userPrompt, timeoutMs })
              : null,
          });

          let candidateLine = null;
          if (typeof rawResult === "string") {
            candidateLine = rawResult;
          } else if (rawResult && typeof rawResult.line === "string") {
            candidateLine = rawResult.line;
          } else if (rawResult && typeof rawResult.rawText === "string") {
            try {
              const parsed = extractJsonObject(rawResult.rawText);
              candidateLine = parsed?.line ?? null;
            } catch {
              candidateLine = rawResult.rawText;
            }
          }

          const check = validateCommentaryLine(
            candidateLine,
            ball,
            this._knownPlayers
          );
          if (check.valid) {
            text = check.line;
            source = "ai";
          } else {
            this._logger?.warn?.(
              `[commentary] Rejected AI line for seq=${ball.seq} (${check.reason}); using template.`
            );
          }
        }
      } catch (error) {
        this._logger?.warn?.(
          `[commentary] LLM failed for seq=${ball.seq} (${
            error?.message || error
          }); using template.`
        );
      }
    }

    if (!text) {
      text = buildTemplateCommentary(ball);
      source = "template";
    }

    try {
      await this._ballModel.updateOne(
        { matchId: ball.matchId, seq: ball.seq },
        { $set: { commentary: text, commentarySource: source } }
      );
      this._simulator.updateBallCommentary?.(ball.seq, {
        commentary: text,
        commentarySource: source,
      });
    } catch (error) {
      this._logger?.error?.(
        `[commentary] DB update failed for seq=${ball.seq}:`,
        error?.message || error
      );
    }

    const event = {
      type: "commentary",
      matchId: ball.matchId,
      ballSeq: ball.seq,
      commentary: text,
      commentarySource: source,
    };
    this.emit("commentary", event);
    return event;
  }
}
