const BALLS_PER_OVER = 6;
const MAX_OVERS = 20;
const BUCKETS = ["0-5", "6-10", "11+"];
export const MAX_FEED_BALLS = 150;

export function matchReducer(state, action) {
  if (action.type === "INIT_MATCH") {
    const initialMatch = action.match ?? null;
    const rawBalls = Array.isArray(action.balls) ? action.balls : [];
    const sortedDesc = [...rawBalls].sort((a, b) => b.seq - a.seq);

    if (!initialMatch) {
      return { match: null, balls: sortedDesc.slice(0, MAX_FEED_BALLS) };
    }

    let nextMatch = initialMatch;
    let nextBalls = sortedDesc.slice(0, MAX_FEED_BALLS);

    // If /balls returned newer balls than /matches, apply them ascending.
    const newerBalls = sortedDesc
      .filter((b) => b.seq > (initialMatch.lastSeq ?? 0))
      .sort((a, b) => a.seq - b.seq);
    for (const ball of newerBalls) {
      const res = applyBallToMatch(nextMatch, nextBalls, ball);
      nextMatch = res.match;
      nextBalls = res.balls;
    }

    return { match: nextMatch, balls: nextBalls };
  }

  if (action.type === "APPLY_BALL") {
    const res = applyBallToMatch(state.match, state.balls, action.ball);
    if (!res.applied) {
      return state;
    }
    return {
      match: res.match,
      balls: res.balls,
    };
  }

  return state;
}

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

export function applyBallToMatch(match, currentBalls, ball) {
  if (!match || !ball || typeof ball.seq !== "number") {
    return { match, balls: currentBalls, applied: false };
  }

  // Never count a ball twice.
  if (
    ball.seq <= (match.lastSeq ?? 0) ||
    currentBalls.some((existing) => existing.seq === ball.seq)
  ) {
    return { match, balls: currentBalls, applied: false };
  }

  const isNewInningsOrMatch =
    ball.matchNumber !== match.matchNumber || ball.innings !== match.innings;

  let runs = isNewInningsOrMatch ? 0 : match.scorecard?.runs ?? 0;
  let wickets = isNewInningsOrMatch ? 0 : match.scorecard?.wickets ?? 0;
  let legalBalls = isNewInningsOrMatch ? 0 : match.scorecard?.legalBalls ?? 0;

  let target = match.target ?? null;
  if (isNewInningsOrMatch) {
    if (
      ball.innings === 2 &&
      ball.matchNumber === match.matchNumber &&
      match.innings === 1
    ) {
      target = (match.scorecard?.runs ?? 0) + 1;
    } else if (ball.innings === 1) {
      target = null;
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

  const updatedMatch = {
    ...match,
    matchNumber: ball.matchNumber,
    innings: ball.innings,
    battingTeam,
    bowlingTeam,
    striker: ball.striker,
    nonStriker: ball.nonStriker,
    bowler: ball.bowler,
    target,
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

  const nextBalls = [ball, ...currentBalls]
    .sort((a, b) => b.seq - a.seq)
    .slice(0, MAX_FEED_BALLS);

  return {
    match: updatedMatch,
    balls: nextBalls,
    applied: true,
  };
}

export function getOpenTarget(match) {
  if (!match) {
    return null;
  }

  const legalBalls = match.scorecard?.legalBalls ?? 0;
  const currentOver = Math.floor(legalBalls / BALLS_PER_OVER) + 1;
  const lastBall = match.lastBall;

  // If the previous ball ended the innings, the next innings' over 1 is open.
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
