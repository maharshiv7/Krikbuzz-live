import { EventEmitter } from "node:events";
import { Ball } from "../models/Ball.js";
import { InningsSummary, toPublicSummary } from "../models/InningsSummary.js";
import { getTeamsForInnings } from "../simulator/cricketRules.js";
import { DEMO_TEAMS } from "../simulator/teams.js";
import { buildStatsFromBalls } from "./askService.js";
import {
  DEFAULT_LLM_TIMEOUT_MS,
  extractJsonObject,
  resolveLlmConfigs,
  runLlmWithFallback,
} from "./llmClient.js";
import { defaultQuotaManager } from "./quotaManager.js";

const SUMMARY_SYSTEM_PROMPT = [
  "Write EXACTLY 3 crisp cricket innings highlight sentences using ONLY the verified facts in <summary_facts>.",
  "Highlight 1 MUST describe the top batter (exact name, runs, balls).",
  "Highlight 2 MUST describe the best bowler (exact name, wickets, runs conceded, overs).",
  "Highlight 3 MUST describe the pivotal over (exact over number and runs scored) and innings finish context.",
  "NEVER invent numbers, players, milestones, run rates, or extra matches. No line breaks inside strings.",
  'Reply ONLY JSON: {"highlights":["...","...","..."]}.',
].join(" ");

function normalizeForTokens(text) {
  return String(text || "").toLowerCase();
}

function getNameTokens(name) {
  return String(name || "")
    .toLowerCase()
    .split(/\s+/)
    .filter((p) => p.length >= 3);
}

function mentionsPlayer(line, fullName) {
  const lower = normalizeForTokens(line);
  const tokens = getNameTokens(fullName);
  return tokens.some((tok) =>
    new RegExp(`\\b${tok.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`).test(lower)
  );
}

function extractNumbersAfterStrippingLabels(line) {
  // Strip boundary notation like "4s", "6s", "3x4", "2x6" without dropping the boundary count digit.
  const cleaned = normalizeForTokens(line)
    .replace(/\b(\d+)\s*x\s*[46]\b/g, "$1")
    .replace(/\b[46]s\b/g, " ");
  return cleaned.match(/\d+\.\d+|\d+/g) || [];
}

function collectPlayerTokenCounts(names) {
  const counts = new Map();
  for (const name of names) {
    for (const part of getNameTokens(name)) {
      counts.set(part, (counts.get(part) || 0) + 1);
    }
  }
  return counts;
}

export function computeInningsFacts({
  matchId,
  matchNumber,
  innings,
  inningsBalls,
  firstInningsRuns = null,
  teams = DEMO_TEAMS,
}) {
  if (!Array.isArray(inningsBalls) || inningsBalls.length === 0) {
    return null;
  }

  const endedBall = [...inningsBalls].reverse().find((b) => Boolean(b.inningsEnded));
  if (!endedBall) {
    return null;
  }

  const { battingTeam, bowlingTeam } = getTeamsForInnings(teams, matchNumber, innings);
  const stats = buildStatsFromBalls(inningsBalls);
  const target = innings === 2 && firstInningsRuns !== null ? firstInningsRuns + 1 : null;
  const scorecard = {
    ...stats.scorecard,
    target,
  };

  // Highlight 1: top batter (highest runs, tie-break fewer balls, then batting appearance order).
  const sortedBatters = [...stats.batters].sort((a, b) => {
    if (b.runs !== a.runs) return b.runs - a.runs;
    return a.balls - b.balls;
  });
  const topBatter = sortedBatters[0] || {
    name: endedBall.striker,
    runs: 0,
    balls: 0,
    fours: 0,
    sixes: 0,
    out: false,
  };

  // Highlight 2: best bowler (most wickets, tie-break fewest runs, then most legalBalls).
  const sortedBowlers = [...stats.bowlers].sort((a, b) => {
    if (b.wickets !== a.wickets) return b.wickets - a.wickets;
    if (a.runs !== b.runs) return a.runs - b.runs;
    return b.legalBalls - a.legalBalls;
  });
  const bestBowler = sortedBowlers[0] || {
    name: endedBall.bowler,
    wickets: 0,
    runs: 0,
    overs: "0.0",
  };

  // Highlight 3: biggest over (highest total runs including extras; tie-break latest over).
  const oversMap = new Map();
  for (const ball of inningsBalls) {
    if (!oversMap.has(ball.over)) {
      oversMap.set(ball.over, { over: ball.over, runs: 0, wickets: 0 });
    }
    const entry = oversMap.get(ball.over);
    entry.runs += (ball.batterRuns || 0) + (ball.extras || 0);
    if (ball.wicket) {
      entry.wickets += 1;
    }
  }
  const biggestOver =
    Array.from(oversMap.values()).sort((a, b) => {
      if (b.runs !== a.runs) return b.runs - a.runs;
      return b.over - a.over;
    })[0] || { over: endedBall.over, runs: scorecard.runs, wickets: scorecard.wickets };

  let headline;
  if (endedBall.inningsEndReason === "target_reached" && target !== null) {
    headline = `${battingTeam.name} chased ${target}, finishing ${scorecard.runs}/${scorecard.wickets} (${scorecard.overs} ov)`;
  } else if (endedBall.inningsEndReason === "all_out") {
    headline = `${battingTeam.name} all out for ${scorecard.runs} (${scorecard.overs} ov)`;
  } else {
    headline = `${battingTeam.name} finished ${scorecard.runs}/${scorecard.wickets} (${scorecard.overs} ov)`;
  }

  return {
    matchId,
    matchNumber,
    innings,
    battingTeam: battingTeam.name,
    bowlingTeam: bowlingTeam.name,
    endReason: endedBall.inningsEndReason || "overs_completed",
    scorecard,
    headline,
    fours: stats.fours,
    sixes: stats.sixes,
    topBatter: {
      name: topBatter.name,
      runs: topBatter.runs,
      balls: topBatter.balls,
      fours: topBatter.fours,
      sixes: topBatter.sixes,
      out: topBatter.out,
    },
    bestBowler: {
      name: bestBowler.name,
      wickets: bestBowler.wickets,
      runs: bestBowler.runs,
      overs: bestBowler.overs,
    },
    biggestOver,
  };
}

export function buildTemplateInningsSummary(facts) {
  const {
    topBatter,
    bestBowler,
    biggestOver,
    bowlingTeam,
    scorecard,
    endReason,
    fours,
    sixes,
  } = facts;

  const h1 = `${topBatter.name} top-scored with ${topBatter.runs} off ${
    topBatter.balls
  } ${topBatter.balls === 1 ? "ball" : "balls"} (${topBatter.fours}x4, ${
    topBatter.sixes
  }x6).`;

  const h2 = `${bestBowler.name} led ${bowlingTeam}'s attack with ${bestBowler.wickets}/${bestBowler.runs} in ${bestBowler.overs} overs.`;

  const h3 =
    endReason === "target_reached" && scorecard.target !== null
      ? `Target ${scorecard.target} chased down in ${scorecard.overs} overs, boosted by Over ${biggestOver.over} (${biggestOver.runs} ${biggestOver.runs === 1 ? "run" : "runs"}).`
      : `Biggest surge came in Over ${biggestOver.over} (${biggestOver.runs} ${
          biggestOver.runs === 1 ? "run" : "runs"
        }); innings totaled ${fours} fours and ${sixes} sixes.`;

  return {
    headline: facts.headline,
    highlights: [h1, h2, h3],
    source: "template",
  };
}

export function validateInningsSummary(candidate, facts, knownPlayers = []) {
  const highlights = Array.isArray(candidate)
    ? candidate
    : candidate && Array.isArray(candidate.highlights)
      ? candidate.highlights
      : null;

  if (!highlights || highlights.length !== 3) {
    return { valid: false, reason: "must contain exactly 3 highlights" };
  }

  const normalized = [];
  for (const item of highlights) {
    if (typeof item !== "string" || /[\r\n]/.test(item)) {
      return { valid: false, reason: "highlight must be a single-line string" };
    }
    const trimmed = item.replace(/\s+/g, " ").trim();
    if (trimmed.length < 10 || trimmed.length > 220) {
      return { valid: false, reason: "highlight length out of bounds" };
    }
    if (/\b(mph|kph|km\/h|toss|weather|rain|predict|win probability)\b/i.test(trimmed)) {
      return { valid: false, reason: "off-match invented concept" };
    }
    normalized.push(trimmed);
  }

  const [h1, h2, h3] = normalized;

  // Highlight 1 must stay grounded in topBatter stats.
  if (!mentionsPlayer(h1, facts.topBatter.name)) {
    return { valid: false, reason: "highlight 1 missing top batter name" };
  }
  const h1Allowed = new Set([
    String(facts.topBatter.runs),
    String(facts.topBatter.balls),
    String(facts.topBatter.fours),
    String(facts.topBatter.sixes),
    String(facts.innings),
  ]);
  const h1Nums = extractNumbersAfterStrippingLabels(h1);
  if (!h1Nums.includes(String(facts.topBatter.runs))) {
    return { valid: false, reason: "highlight 1 missing top batter runs" };
  }
  for (const num of h1Nums) {
    if (!h1Allowed.has(num)) {
      return { valid: false, reason: `highlight 1 invented number ${num}` };
    }
  }

  // Highlight 2 must stay grounded in bestBowler stats.
  if (!mentionsPlayer(h2, facts.bestBowler.name)) {
    return { valid: false, reason: "highlight 2 missing best bowler name" };
  }
  const h2Allowed = new Set([
    String(facts.bestBowler.wickets),
    String(facts.bestBowler.runs),
    String(facts.bestBowler.overs),
    String(facts.innings),
  ]);
  const h2Nums = extractNumbersAfterStrippingLabels(h2);
  if (
    !h2Nums.includes(String(facts.bestBowler.wickets)) ||
    !h2Nums.includes(String(facts.bestBowler.runs))
  ) {
    return { valid: false, reason: "highlight 2 missing bowler figures" };
  }
  for (const num of h2Nums) {
    if (!h2Allowed.has(num)) {
      return { valid: false, reason: `highlight 2 invented number ${num}` };
    }
  }

  // Highlight 3 must stay grounded in biggestOver and innings totals.
  const h3Allowed = new Set([
    String(facts.biggestOver.over),
    String(facts.biggestOver.runs),
    String(facts.biggestOver.wickets),
    String(facts.scorecard.runs),
    String(facts.scorecard.wickets),
    String(facts.scorecard.overs),
    String(facts.fours),
    String(facts.sixes),
    String(facts.innings),
  ]);
  if (facts.scorecard.target !== null) {
    h3Allowed.add(String(facts.scorecard.target));
  }
  if (facts.endReason === "overs_completed") {
    h3Allowed.add("20");
  }
  const h3Nums = extractNumbersAfterStrippingLabels(h3);
  if (
    !h3Nums.includes(String(facts.biggestOver.over)) ||
    !h3Nums.includes(String(facts.biggestOver.runs))
  ) {
    return { valid: false, reason: "highlight 3 missing biggest over numbers" };
  }
  for (const num of h3Nums) {
    if (!h3Allowed.has(num)) {
      return { valid: false, reason: `highlight 3 invented number ${num}` };
    }
  }

  // Reject any squad player name not belonging to the featured top batter / best bowler.
  const allSquad = knownPlayers.length
    ? knownPlayers
    : DEMO_TEAMS.flatMap((t) => t.players || []);
  const globalTokens = collectPlayerTokenCounts(allSquad);

  const checkAllowedPlayers = (line, allowedFullNames) => {
    const lower = normalizeForTokens(line);
    const allowedTokens = new Set(allowedFullNames.flatMap(getNameTokens));
    for (const player of allSquad) {
      if (allowedFullNames.some((n) => n.toLowerCase() === player.toLowerCase())) {
        continue;
      }
      if (lower.includes(player.toLowerCase())) {
        return `wrong player ${player}`;
      }
      for (const tok of getNameTokens(player)) {
        if (allowedTokens.has(tok)) continue;
        if (
          globalTokens.get(tok) >= 1 &&
          new RegExp(`\\b${tok.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`).test(lower)
        ) {
          return `wrong player token ${tok}`;
        }
      }
    }
    return null;
  };

  const err1 = checkAllowedPlayers(h1, [facts.topBatter.name]);
  if (err1) return { valid: false, reason: `highlight 1 ${err1}` };

  const err2 = checkAllowedPlayers(h2, [facts.bestBowler.name]);
  if (err2) return { valid: false, reason: `highlight 2 ${err2}` };

  const err3 = checkAllowedPlayers(h3, [facts.topBatter.name, facts.bestBowler.name]);
  if (err3) return { valid: false, reason: `highlight 3 ${err3}` };

  return { valid: true, highlights: normalized };
}

export class InningsSummaryService extends EventEmitter {
  constructor({
    simulator,
    summaryModel = InningsSummary,
    ballModel = Ball,
    teams = DEMO_TEAMS,
    quotaManager = defaultQuotaManager,
    customLlm = null,
    env = process.env,
    fetchImpl = fetch,
    timeoutMs = DEFAULT_LLM_TIMEOUT_MS,
    logger = console,
  }) {
    super();
    this._simulator = simulator;
    this._summaryModel = summaryModel;
    this._ballModel = ballModel;
    this._teams = teams;
    this._knownPlayers = (teams || []).flatMap((t) => t.players || []);
    this._quotaManager = quotaManager;
    this._customLlm = customLlm;
    this._env = env;
    this._fetchImpl = fetchImpl;
    this._timeoutMs = timeoutMs;
    this._logger = logger;

    this._queue = Promise.resolve();
    this._attached = false;
    this._onBall = this._handleBall.bind(this);
  }

  attach() {
    if (this._attached || !this._simulator) {
      return;
    }
    this._attached = true;
    this._simulator.on("ball", this._onBall);
  }

  detach() {
    if (!this._attached || !this._simulator) {
      return;
    }
    this._attached = false;
    this._simulator.off("ball", this._onBall);
  }

  async flush() {
    await this._queue;
  }

  _enqueue(task) {
    const run = this._queue.then(task, task);
    this._queue = run.catch((error) => {
      this._logger?.error?.(
        "[summary] Background summary task failed:",
        error?.message || error
      );
    });
    return run;
  }

  _handleBall(ball) {
    if (!ball || !ball.inningsEnded) {
      return;
    }

    // Run only on the bowling owner instance.
    if (
      typeof this._simulator.isBowlingOwner === "function" &&
      !this._simulator.isBowlingOwner()
    ) {
      return;
    }

    this._enqueue(() =>
      this.ensureSummaryForInnings({
        matchId: ball.matchId,
        matchNumber: ball.matchNumber,
        innings: ball.innings,
      })
    );
  }

  async ensureSummaryForInnings({ matchId, matchNumber, innings }) {
    const existing = await this._summaryModel
      .findOne({ matchId, matchNumber, innings })
      .lean();
    if (existing) {
      return null;
    }

    const matchBalls = await this._ballModel
      .find({ matchId, matchNumber })
      .sort({ seq: 1 })
      .lean();

    const inningsBalls = matchBalls.filter((b) => b.innings === innings);
    const firstInningsRuns =
      innings === 2
        ? matchBalls
            .filter((b) => b.innings === 1)
            .reduce((sum, b) => sum + (b.batterRuns || 0) + (b.extras || 0), 0)
        : null;

    const facts = computeInningsFacts({
      matchId,
      matchNumber,
      innings,
      inningsBalls,
      firstInningsRuns,
      teams: this._teams,
    });
    if (!facts) {
      return null;
    }

    const template = buildTemplateInningsSummary(facts);
    let finalHighlights = template.highlights;
    let source = "template";

    const configs = resolveLlmConfigs(this._env);
    const hasLlm = Boolean(this._customLlm) || configs.length > 0;

    if (hasLlm) {
      try {
        let quotaAllowed = true;
        if (this._quotaManager) {
          const quota = await this._quotaManager.consume("summary");
          quotaAllowed = quota.allowed;
        }

        if (quotaAllowed) {
          const promptPayload = {
            battingTeam: facts.battingTeam,
            bowlingTeam: facts.bowlingTeam,
            innings: facts.innings,
            endReason: facts.endReason,
            score: `${facts.scorecard.runs}/${facts.scorecard.wickets} (${facts.scorecard.overs} ov)`,
            target: facts.scorecard.target,
            topBatter: facts.topBatter,
            bestBowler: facts.bestBowler,
            biggestOver: facts.biggestOver,
            fours: facts.fours,
            sixes: facts.sixes,
          };

          const rawResult = await runLlmWithFallback({
            systemPrompt: SUMMARY_SYSTEM_PROMPT,
            userPrompt: `<summary_facts>${JSON.stringify(promptPayload)}</summary_facts>`,
            env: this._env,
            timeoutMs: this._timeoutMs,
            maxCompletionTokens: 220,
            maxOutputTokens: 300,
            reasoningEffort: "low",
            responseMimeType: "application/json",
            fetchImpl: this._fetchImpl,
            customCall: this._customLlm
              ? async ({ systemPrompt, userPrompt, timeoutMs }) =>
                  this._customLlm(promptPayload, { systemPrompt, userPrompt, timeoutMs })
              : null,
          });

          let candidate = rawResult;
          if (rawResult && typeof rawResult.rawText === "string") {
            candidate = extractJsonObject(rawResult.rawText);
          }

          const check = validateInningsSummary(
            candidate,
            facts,
            this._knownPlayers
          );
          if (check.valid) {
            finalHighlights = check.highlights;
            source = "ai";
          } else {
            this._logger?.warn?.(
              `[summary] Rejected AI summary for match=${matchNumber} inn=${innings} (${check.reason}); using template.`
            );
          }
        }
      } catch (error) {
        this._logger?.warn?.(
          `[summary] LLM failed for match=${matchNumber} inn=${innings} (${
            error?.message || error
          }); using template.`
        );
      }
    }

    try {
      const doc = await this._summaryModel.create({
        matchId,
        matchNumber,
        innings,
        battingTeam: facts.battingTeam,
        bowlingTeam: facts.bowlingTeam,
        endReason: facts.endReason,
        scorecard: facts.scorecard,
        headline: template.headline,
        highlights: finalHighlights,
        source,
      });

      const event = toPublicSummary(doc);
      this.emit("summary", event);
      return event;
    } catch (error) {
      if (error?.code === 11000) {
        return null;
      }
      throw error;
    }
  }

  async recoverMissingSummaries(matchId = this._simulator?.matchId) {
    if (!matchId) {
      return 0;
    }
    if (
      typeof this._simulator?.isBowlingOwner === "function" &&
      !this._simulator.isBowlingOwner()
    ) {
      return 0;
    }

    const endedBalls = await this._ballModel
      .find({ matchId, inningsEnded: true })
      .sort({ seq: 1 })
      .lean();
    if (endedBalls.length === 0) {
      return 0;
    }

    const existing = await this._summaryModel
      .find({ matchId })
      .select({ matchNumber: 1, innings: 1 })
      .lean();
    const existingKeys = new Set(
      existing.map((s) => `${s.matchNumber}:${s.innings}`)
    );

    let created = 0;
    for (const ball of endedBalls) {
      const key = `${ball.matchNumber}:${ball.innings}`;
      if (existingKeys.has(key)) {
        continue;
      }
      const res = await this.ensureSummaryForInnings({
        matchId,
        matchNumber: ball.matchNumber,
        innings: ball.innings,
      });
      if (res) {
        existingKeys.add(key);
        created += 1;
      }
    }

    return created;
  }

  async getSummariesForMatch(matchId) {
    const ref = this._simulator?.parseMatchRef
      ? this._simulator.parseMatchRef(matchId)
      : this._simulator?.hasMatch(matchId)
        ? { isLive: true, matchId }
        : null;

    if (!ref) {
      return null;
    }

    const query = ref.isLive
      ? { matchId: ref.matchId }
      : { matchId: ref.matchId, matchNumber: ref.matchNumber };

    const docs = await this._summaryModel
      .find(query)
      .sort({ matchNumber: -1, innings: -1 })
      .limit(ref.isLive ? 6 : 2)
      .lean();

    return docs.map(toPublicSummary);
  }
}
