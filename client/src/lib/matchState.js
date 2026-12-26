import { computeWinProbabilityFromMatch } from "./winProbability.js";

const BALLS_PER_OVER = 6;
const MAX_OVERS = 20;
const BUCKETS = ["0-5", "6-10", "11+"];
export const MAX_FEED_BALLS = 150;
export const MAX_MATCH_BALLS = 350;
export const MAX_INNINGS_LEGAL_BALLS = MAX_OVERS * BALLS_PER_OVER;

export function formatOvers(legalBalls) {
  const safe = Math.max(0, legalBalls);
  return `${Math.floor(safe / BALLS_PER_OVER)}.${safe % BALLS_PER_OVER}`;
}

export function computeRunRate(runs, legalBalls) {
  if (!legalBalls || legalBalls <= 0) {
    return 0;
  }
  return Number(((runs * BALLS_PER_OVER) / legalBalls).toFixed(2));
}

export function getTeamsForInnings(teams, matchNumber, innings) {
  if (!teams || teams.length < 2) {
    return { battingTeam: "Team A", bowlingTeam: "Team B" };
  }
  const firstIndex = matchNumber % 2 === 1 ? 0 : 1;
  const battingIndex = innings === 1 ? firstIndex : 1 - firstIndex;
  const bowlingIndex = 1 - battingIndex;
  return {
    battingTeam: teams[battingIndex].name,
    bowlingTeam: teams[bowlingIndex].name,
  };
}

function filterInningsBalls(balls, match) {
  if (!match) {
    return [];
  }
  return balls
    .filter(
      (b) => b.matchNumber === match.matchNumber && b.innings === match.innings
    )
    .sort((a, b) => a.seq - b.seq);
}

function filterMatchBalls(balls, match) {
  if (!match) {
    return [];
  }
  return balls
    .filter((b) => b.matchNumber === match.matchNumber)
    .sort((a, b) => a.seq - b.seq)
    .slice(-MAX_MATCH_BALLS);
}

export function matchReducer(state, action) {
  if (action.type === "INIT_MATCH") {
    const initialMatch = action.match ?? null;
    const rawBalls = Array.isArray(action.balls) ? action.balls : [];
    const sortedDesc = [...rawBalls].sort((a, b) => b.seq - a.seq);

    if (!initialMatch) {
      return {
        match: null,
        balls: sortedDesc.slice(0, MAX_FEED_BALLS),
        inningsBalls: [],
        matchBalls: [],
      };
    }

    const baseSeq = initialMatch.lastSeq ?? 0;
    const baseBalls = rawBalls.filter((b) => b.seq <= baseSeq);
    const baseSortedDesc = [...baseBalls].sort((a, b) => b.seq - a.seq);

    let nextMatch = initialMatch;
    let nextBalls = baseSortedDesc.slice(0, MAX_FEED_BALLS);
    let nextInningsBalls = filterInningsBalls(baseBalls, initialMatch);
    let nextMatchBalls = filterMatchBalls(baseBalls, initialMatch);

    // If /balls returned newer balls than /matches, apply them ascending.
    const newerBalls = rawBalls
      .filter((b) => b.seq > baseSeq)
      .sort((a, b) => a.seq - b.seq);
    for (const ball of newerBalls) {
      const res = applyBallToMatch(
        nextMatch,
        nextBalls,
        ball,
        nextInningsBalls,
        nextMatchBalls
      );
      nextMatch = res.match;
      nextBalls = res.balls;
      nextInningsBalls = res.inningsBalls;
      nextMatchBalls = res.matchBalls;
    }

    if (nextMatch && !nextMatch.winProbability) {
      nextMatch = {
        ...nextMatch,
        winProbability: computeWinProbabilityFromMatch(nextMatch),
      };
    }

    return {
      match: nextMatch,
      balls: nextBalls,
      inningsBalls: nextInningsBalls,
      matchBalls: nextMatchBalls,
    };
  }

  if (action.type === "MERGE_BALLS") {
    const incoming = Array.isArray(action.balls) ? action.balls : [];
    const bySeq = new Map();
    for (const b of state.matchBalls || []) {
      bySeq.set(b.seq, b);
    }
    for (const b of state.balls) {
      if (!bySeq.has(b.seq)) {
        bySeq.set(b.seq, b);
      }
    }
    for (const b of incoming) {
      const existing = bySeq.get(b.seq);
      if (!existing || (!existing.commentary && b.commentary)) {
        bySeq.set(b.seq, b);
      }
    }
    const allSortedDesc = Array.from(bySeq.values()).sort((a, b) => b.seq - a.seq);
    if (!state.match) {
      return {
        ...state,
        balls: allSortedDesc.slice(0, MAX_FEED_BALLS),
      };
    }

    const baseSeq = state.match.lastSeq ?? 0;
    const baseBalls = allSortedDesc.filter((b) => b.seq <= baseSeq);
    let nextMatch = state.match;
    let nextBalls = baseBalls.slice(0, MAX_FEED_BALLS);
    let nextInningsBalls = filterInningsBalls(
      [...state.inningsBalls, ...baseBalls].filter(
        (b, i, arr) => arr.findIndex((x) => x.seq === b.seq) === i
      ),
      state.match
    );
    let nextMatchBalls = filterMatchBalls(baseBalls, state.match);

    const newerBalls = allSortedDesc
      .filter((b) => b.seq > baseSeq)
      .sort((a, b) => a.seq - b.seq);
    for (const ball of newerBalls) {
      const res = applyBallToMatch(
        nextMatch,
        nextBalls,
        ball,
        nextInningsBalls,
        nextMatchBalls
      );
      nextMatch = res.match;
      nextBalls = res.balls;
      nextInningsBalls = res.inningsBalls;
      nextMatchBalls = res.matchBalls;
    }

    return {
      match: nextMatch,
      balls: nextBalls,
      inningsBalls: nextInningsBalls,
      matchBalls: nextMatchBalls,
    };
  }

  if (action.type === "APPLY_BALL") {
    const res = applyBallToMatch(
      state.match,
      state.balls,
      action.ball,
      state.inningsBalls,
      state.matchBalls
    );
    if (!res.applied) {
      return state;
    }
    return {
      match: res.match,
      balls: res.balls,
      inningsBalls: res.inningsBalls,
      matchBalls: res.matchBalls,
    };
  }

  if (action.type === "APPLY_COMMENTARY") {
    const { ballSeq, commentary, commentarySource } = action.payload || {};
    if (typeof ballSeq !== "number" || !commentary) {
      return state;
    }
    const patch = (list) =>
      (list || []).map((b) =>
        b.seq === ballSeq
          ? {
              ...b,
              commentary,
              commentarySource: commentarySource ?? "template",
            }
          : b
      );

    return {
      match:
        state.match?.lastBall?.seq === ballSeq
          ? {
              ...state.match,
              lastBall: {
                ...state.match.lastBall,
                commentary,
                commentarySource: commentarySource ?? "template",
              },
            }
          : state.match,
      balls: patch(state.balls),
      inningsBalls: patch(state.inningsBalls),
      matchBalls: patch(state.matchBalls),
    };
  }

  return state;
}

export function applyBallToMatch(
  match,
  currentBalls,
  ball,
  currentInningsBalls = [],
  currentMatchBalls = currentInningsBalls
) {
  if (!match || match.status === "completed" || !ball || typeof ball.seq !== "number") {
    return {
      match,
      balls: currentBalls,
      inningsBalls: currentInningsBalls,
      matchBalls: currentMatchBalls,
      applied: false,
    };
  }

  // Never count a ball twice.
  if (
    ball.seq <= (match.lastSeq ?? 0) ||
    currentBalls.some((existing) => existing.seq === ball.seq) ||
    currentInningsBalls.some((existing) => existing.seq === ball.seq)
  ) {
    return {
      match,
      balls: currentBalls,
      inningsBalls: currentInningsBalls,
      matchBalls: currentMatchBalls,
      applied: false,
    };
  }

  const isNewInningsOrMatch =
    ball.matchNumber !== match.matchNumber || ball.innings !== match.innings;

  let runs = isNewInningsOrMatch ? 0 : match.scorecard?.runs ?? 0;
  let wickets = isNewInningsOrMatch ? 0 : match.scorecard?.wickets ?? 0;
  let legalBalls = isNewInningsOrMatch ? 0 : match.scorecard?.legalBalls ?? 0;

  let target = match.target ?? null;
  let firstInningsScore = match.firstInningsScore ?? null;
  if (isNewInningsOrMatch) {
    if (
      ball.innings === 2 &&
      ball.matchNumber === match.matchNumber &&
      match.innings === 1
    ) {
      target = (match.scorecard?.runs ?? 0) + 1;
      firstInningsScore = {
        team: match.battingTeam,
        ...(match.scorecard || {}),
      };
    } else if (ball.innings === 1) {
      target = null;
      firstInningsScore = null;
    }
  }

  runs += (ball.batterRuns || 0) + (ball.extras || 0);
  if (ball.wicket) {
    wickets += 1;
  }
  if (ball.isLegal) {
    legalBalls += 1;
  }

  const { battingTeam, bowlingTeam } = isNewInningsOrMatch
    ? getTeamsForInnings(match.teams, ball.matchNumber, ball.innings)
    : { battingTeam: match.battingTeam, bowlingTeam: match.bowlingTeam };

  const draftMatch = {
    ...match,
    matchNumber: ball.matchNumber,
    innings: ball.innings,
    battingTeam,
    bowlingTeam,
    striker: ball.striker,
    nonStriker: ball.nonStriker,
    bowler: ball.bowler,
    target,
    firstInningsScore,
    lastSeq: ball.seq,
    lastBall: ball,
    scorecard: {
      runs,
      wickets,
      legalBalls,
      overs: formatOvers(legalBalls),
      runRate: computeRunRate(runs, legalBalls),
      target,
    },
  };

  const updatedMatch = {
    ...draftMatch,
    winProbability: computeWinProbabilityFromMatch(draftMatch),
  };

  const nextBalls = [ball, ...currentBalls]
    .sort((a, b) => b.seq - a.seq)
    .slice(0, MAX_FEED_BALLS);

  const nextInningsBalls = isNewInningsOrMatch
    ? [ball]
    : [...currentInningsBalls, ball].sort((a, b) => a.seq - b.seq);

  const isNewMatch = ball.matchNumber !== match.matchNumber;
  const baseMatchBalls = isNewMatch ? [] : currentMatchBalls || [];
  const nextMatchBalls = [...baseMatchBalls, ball]
    .sort((a, b) => a.seq - b.seq)
    .slice(-MAX_MATCH_BALLS);

  return {
    match: updatedMatch,
    balls: nextBalls,
    inningsBalls: nextInningsBalls,
    matchBalls: nextMatchBalls,
    applied: true,
  };
}

export function getCurrentOverSummary(inningsBalls, match) {
  if (!match) {
    return { overNumber: 1, balls: [], runs: 0 };
  }

  const legalBalls = match.scorecard?.legalBalls ?? 0;
  const activeOver =
    legalBalls > 0 && legalBalls % BALLS_PER_OVER === 0 && match.lastBall?.isLegal
      ? Math.floor(legalBalls / BALLS_PER_OVER)
      : Math.floor(legalBalls / BALLS_PER_OVER) + 1;

  // If the current innings hasn't bowled a single ball yet, show Over 1 empty.
  const currentInningsOnly = (inningsBalls || []).filter(
    (b) => b.matchNumber === match.matchNumber && b.innings === match.innings
  );

  if (currentInningsOnly.length === 0) {
    return { overNumber: 1, balls: [], runs: 0 };
  }

  const overNumber = Math.min(MAX_OVERS, activeOver);
  const overBalls = currentInningsOnly
    .filter((b) => b.over === overNumber)
    .sort((a, b) => a.seq - b.seq);
  const runs = overBalls.reduce(
    (sum, b) => sum + (b.batterRuns || 0) + (b.extras || 0),
    0
  );

  return {
    overNumber,
    balls: overBalls,
    runs,
  };
}

export function buildScorecardFromBalls(inningsBalls = [], match = null) {
  const relevant = match
    ? inningsBalls.filter(
        (b) => b.matchNumber === match.matchNumber && b.innings === match.innings
      )
    : [...inningsBalls];
  const ordered = [...relevant].sort((a, b) => a.seq - b.seq);

  const battersMap = new Map();
  const bowlersMap = new Map();
  const overBuckets = new Map(); // `${bowler}:${over}` -> { legal, runsConceded }
  const extras = {
    total: 0,
    wides: 0,
    noballs: 0,
    byes: 0,
    legbyes: 0,
  };

  let totalRuns = 0;
  let totalWickets = 0;
  let legalBalls = 0;

  function ensureBatter(name) {
    if (!name) return null;
    if (!battersMap.has(name)) {
      battersMap.set(name, {
        name,
        runs: 0,
        balls: 0,
        fours: 0,
        sixes: 0,
        dismissal: "not out",
        isOut: false,
      });
    }
    return battersMap.get(name);
  }

  function ensureBowler(name) {
    if (!name) return null;
    if (!bowlersMap.has(name)) {
      bowlersMap.set(name, {
        name,
        legalBalls: 0,
        maidens: 0,
        runs: 0,
        wickets: 0,
      });
    }
    return bowlersMap.get(name);
  }

  for (const ball of ordered) {
    const batRuns = ball.batterRuns || 0;
    const ballExtras = ball.extras || 0;
    totalRuns += batRuns + ballExtras;
    if (ball.isLegal) {
      legalBalls += 1;
    }

    const striker = ensureBatter(ball.striker);
    ensureBatter(ball.nonStriker);

    if (striker) {
      striker.runs += batRuns;
      if (ball.extraType !== "wide") {
        striker.balls += 1;
      }
      if (batRuns === 4) {
        striker.fours += 1;
      } else if (batRuns === 6) {
        striker.sixes += 1;
      }
    }

    if (ballExtras > 0) {
      extras.total += ballExtras;
      if (ball.extraType === "wide") extras.wides += ballExtras;
      else if (ball.extraType === "noball") extras.noballs += ballExtras;
      else if (ball.extraType === "bye") extras.byes += ballExtras;
      else if (ball.extraType === "legbye") extras.legbyes += ballExtras;
    }

    if (ball.wicket) {
      totalWickets += 1;
      const outName = ball.wicket.playerOut || ball.striker;
      const outBatter = ensureBatter(outName);
      if (outBatter) {
        outBatter.isOut = true;
        outBatter.dismissal =
          ball.wicket.kind === "runout"
            ? "run out"
            : `${ball.wicket.kind} b ${ball.bowler}`;
      }
    }

    const bowler = ensureBowler(ball.bowler);
    if (bowler) {
      if (ball.isLegal) {
        bowler.legalBalls += 1;
      }
      const concededToBowler =
        batRuns +
        (ball.extraType === "wide" || ball.extraType === "noball" ? ballExtras : 0);
      bowler.runs += concededToBowler;
      if (ball.wicket && ball.wicket.kind !== "runout") {
        bowler.wickets += 1;
      }

      const overKey = `${ball.bowler}:${ball.over}`;
      const bucket = overBuckets.get(overKey) || {
        bowler: ball.bowler,
        legal: 0,
        runsConceded: 0,
      };
      if (ball.isLegal) bucket.legal += 1;
      bucket.runsConceded += concededToBowler;
      overBuckets.set(overKey, bucket);
    }
  }

  for (const bucket of overBuckets.values()) {
    if (bucket.legal === BALLS_PER_OVER && bucket.runsConceded === 0) {
      const bowler = bowlersMap.get(bucket.bowler);
      if (bowler) {
        bowler.maidens += 1;
      }
    }
  }

  const batters = Array.from(battersMap.values()).map((b) => ({
    ...b,
    strikeRate: b.balls > 0 ? Number(((b.runs * 100) / b.balls).toFixed(1)) : 0,
  }));

  const bowlers = Array.from(bowlersMap.values()).map((bw) => ({
    ...bw,
    overs: formatOvers(bw.legalBalls),
    economy:
      bw.legalBalls > 0
        ? Number(((bw.runs * BALLS_PER_OVER) / bw.legalBalls).toFixed(2))
        : 0,
  }));

  return {
    batters,
    bowlers,
    extras,
    totalRuns,
    totalWickets,
    legalBalls,
    overs: formatOvers(legalBalls),
    runRate: computeRunRate(totalRuns, legalBalls),
  };
}

export function computePartnership(inningsBalls = [], match = null) {
  const relevant = match
    ? inningsBalls.filter(
        (b) => b.matchNumber === match.matchNumber && b.innings === match.innings
      )
    : [...inningsBalls];
  const ordered = [...relevant].sort((a, b) => a.seq - b.seq);

  let runs = 0;
  let balls = 0;
  for (let i = ordered.length - 1; i >= 0; i -= 1) {
    const ball = ordered[i];
    if (ball.wicket) {
      break;
    }
    runs += (ball.batterRuns || 0) + (ball.extras || 0);
    if (ball.isLegal) {
      balls += 1;
    }
  }

  return { runs, balls };
}

export function buildOverByOverChartData(inningsBalls = []) {
  const byOver = new Map();
  for (const ball of inningsBalls) {
    const ov = ball.over;
    if (!ov) continue;
    let entry = byOver.get(ov);
    if (!entry) {
      entry = { over: ov, runs: 0, wickets: 0, legalBalls: 0 };
      byOver.set(ov, entry);
    }
    entry.runs += (ball.batterRuns || 0) + (ball.extras || 0);
    if (ball.wicket) entry.wickets += 1;
    if (ball.isLegal) entry.legalBalls += 1;
  }
  return Array.from(byOver.values()).sort((a, b) => a.over - b.over);
}

export function getOpenTarget(match) {
  if (!match) {
    return null;
  }

  const legalBalls = match.scorecard?.legalBalls ?? 0;
  const currentOver = Math.floor(legalBalls / BALLS_PER_OVER) + 1;
  const lastBall = match.lastBall;

  if (
    lastBall &&
    lastBall.matchNumber === match.matchNumber &&
    lastBall.innings === match.innings &&
    lastBall.inningsEnded
  ) {
    return {
      matchNumber: match.innings === 1 ? match.matchNumber : match.matchNumber + 1,
      innings: match.innings === 1 ? 2 : 1,
      over: 1,
    };
  }

  const hasCurrentOverStarted =
    legalBalls % BALLS_PER_OVER > 0 ||
    (Boolean(lastBall) &&
      lastBall.matchNumber === match.matchNumber &&
      lastBall.innings === match.innings &&
      !lastBall.inningsEnded &&
      lastBall.over === currentOver);

  if (!hasCurrentOverStarted) {
    return {
      matchNumber: match.matchNumber,
      innings: match.innings,
      over: currentOver,
    };
  }

  if (currentOver < MAX_OVERS) {
    return {
      matchNumber: match.matchNumber,
      innings: match.innings,
      over: currentOver + 1,
    };
  }

  return {
    matchNumber: match.innings === 1 ? match.matchNumber : match.matchNumber + 1,
    innings: match.innings === 1 ? 2 : 1,
    over: 1,
  };
}

export function getBucketForRuns(runs) {
  if (runs <= 5) {
    return "0-5";
  }
  if (runs <= 10) {
    return "6-10";
  }
  return "11+";
}

export function computePredictionPoints(predictedBucket, actualRuns) {
  const pIdx = BUCKETS.indexOf(predictedBucket);
  const aIdx = BUCKETS.indexOf(getBucketForRuns(actualRuns));
  if (pIdx === -1 || aIdx === -1) {
    return 0;
  }
  const diff = Math.abs(pIdx - aIdx);
  if (diff === 0) {
    return 10;
  }
  if (diff === 1) {
    return 3;
  }
  return 0;
}

export function evaluatePredictionFromBalls(prediction, balls) {
  if (!prediction || prediction.status !== "pending") {
    return prediction;
  }

  const overBalls = balls.filter(
    (b) =>
      b.matchNumber === prediction.matchNumber &&
      b.innings === prediction.innings &&
      b.over === prediction.over
  );
  const legalCount = overBalls.filter((b) => b.isLegal).length;

  if (legalCount >= BALLS_PER_OVER) {
    const actualRuns = overBalls.reduce(
      (sum, b) => sum + (b.batterRuns || 0) + (b.extras || 0),
      0
    );
    return {
      ...prediction,
      status: "scored",
      actualRuns,
      points: computePredictionPoints(prediction.bucket, actualRuns),
    };
  }

  const endedBall = balls.find(
    (b) =>
      b.matchNumber === prediction.matchNumber &&
      b.innings === prediction.innings &&
      b.inningsEnded
  );
  if (endedBall && prediction.over >= endedBall.over) {
    return {
      ...prediction,
      status: "void",
      points: 0,
    };
  }

  return prediction;
}
