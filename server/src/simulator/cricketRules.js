export const MAX_OVERS = 20;
export const BALLS_PER_OVER = 6;
export const MAX_LEGAL_BALLS = MAX_OVERS * BALLS_PER_OVER;
export const MAX_WICKETS = 10;
export const MAX_OVERS_PER_BOWLER = 4;

export function isLegalDelivery(extraType) {
  return extraType !== "wide" && extraType !== "noball";
}

export function assertValidInnings(innings) {
  if (innings !== 1 && innings !== 2) {
    throw new Error(`Invalid innings number "${innings}": expected 1 or 2.`);
  }
}

export function getTeamsForInnings(teams, matchNumber, innings) {
  assertValidInnings(innings);
  const firstIndex = matchNumber % 2 === 1 ? 0 : 1;
  const secondIndex = 1 - firstIndex;
  const battingTeam = innings === 1 ? teams[firstIndex] : teams[secondIndex];
  const bowlingTeam = innings === 1 ? teams[secondIndex] : teams[firstIndex];
  return { battingTeam, bowlingTeam };
}

export function formatOvers(legalBalls) {
  const safeBalls = Math.max(0, legalBalls);
  const completedOvers = Math.floor(safeBalls / BALLS_PER_OVER);
  const ballsInCurrentOver = safeBalls % BALLS_PER_OVER;
  return `${completedOvers}.${ballsInCurrentOver}`;
}

export function computeRunRate(runs, legalBalls) {
  if (!legalBalls || legalBalls <= 0) {
    return 0;
  }
  return Number(((runs * BALLS_PER_OVER) / legalBalls).toFixed(2));
}

export function computeScorecard({ runs, wickets, legalBalls, target = null }) {
  return {
    runs,
    wickets,
    legalBalls,
    overs: formatOvers(legalBalls),
    runRate: computeRunRate(runs, legalBalls),
    target,
  };
}

export function getNextBatter(battingPlayers, nextBatterIndex) {
  if (nextBatterIndex >= battingPlayers.length) {
    return null;
  }
  return battingPlayers[nextBatterIndex];
}

export function selectNextBowler(bowlingPlayers, oversBowled, lastOverBowler, rng = Math.random) {
  const eligible = bowlingPlayers.filter(
    (name) => (oversBowled[name] || 0) < MAX_OVERS_PER_BOWLER && name !== lastOverBowler
  );

  if (eligible.length > 0) {
    const index = Math.floor(rng() * eligible.length);
    return eligible[Math.min(index, eligible.length - 1)];
  }

  // Fallback only if a test supplies fewer than 5 bowlers.
  const underCap = bowlingPlayers.filter(
    (name) => (oversBowled[name] || 0) < MAX_OVERS_PER_BOWLER
  );
  if (underCap.length > 0) {
    return underCap[0];
  }

  throw new Error("No eligible bowler available under the 4-over limit");
}

function getRunningRunsForStrikeRotation({ batterRuns, extras, extraType }) {
  if (extraType === "wide") {
    return Math.max(0, extras - 1);
  }
  if (extraType === "noball") {
    return batterRuns + Math.max(0, extras - 1);
  }
  if (extraType === "bye" || extraType === "legbye") {
    return extras;
  }
  return batterRuns;
}

export function createInningsState({
  matchId,
  matchNumber,
  innings,
  seq = 0,
  target = null,
  battingTeam,
  bowlingTeam,
  rng = Math.random,
}) {
  assertValidInnings(innings);
  const oversBowled = Object.fromEntries(bowlingTeam.bowlers.map((name) => [name, 0]));
  const currentBowler = selectNextBowler(bowlingTeam.bowlers, oversBowled, null, rng);

  return {
    matchId,
    matchNumber,
    innings,
    seq,
    target,
    battingTeamName: battingTeam.name,
    bowlingTeamName: bowlingTeam.name,
    battingOrder: [...battingTeam.players],
    bowlers: [...bowlingTeam.bowlers],
    striker: battingTeam.players[0],
    nonStriker: battingTeam.players[1],
    nextBatterIndex: 2,
    currentBowler,
    lastOverBowler: null,
    oversBowled,
    runs: 0,
    wickets: 0,
    legalBalls: 0,
    legalBallsInOver: 0,
    inningsEnded: false,
    inningsEndReason: null,
    matchEnded: false,
  };
}

export function createInitialMatchState({ matchId, teams, rng = Math.random }) {
  const { battingTeam, bowlingTeam } = getTeamsForInnings(teams, 1, 1);
  return createInningsState({
    matchId,
    matchNumber: 1,
    innings: 1,
    seq: 0,
    target: null,
    battingTeam,
    bowlingTeam,
    rng,
  });
}

export function advanceAfterInningsEnd(state, teams, rng = Math.random) {
  assertValidInnings(state.innings);

  const nextMatchNumber =
    state.innings === 1 ? state.matchNumber : state.matchNumber + 1;
  const nextInnings = state.innings === 1 ? 2 : 1;
  const nextTarget = nextInnings === 2 ? state.runs + 1 : null;

  const { battingTeam, bowlingTeam } = getTeamsForInnings(
    teams,
    nextMatchNumber,
    nextInnings
  );

  return createInningsState({
    matchId: state.matchId,
    matchNumber: nextMatchNumber,
    innings: nextInnings,
    seq: state.seq,
    target: nextTarget,
    battingTeam,
    bowlingTeam,
    rng,
  });
}

export function applyDelivery(state, delivery, options = {}) {
  if (state.inningsEnded) {
    throw new Error("Cannot apply a delivery to an innings that has already ended");
  }

  const rng = options.rng ?? Math.random;
  const batterRuns = delivery.batterRuns ?? 0;
  const extras = delivery.extras ?? 0;
  const extraType = delivery.extraType ?? null;
  const isLegal = isLegalDelivery(extraType);

  const over = Math.floor(state.legalBalls / BALLS_PER_OVER) + 1;
  const ballInOver = state.legalBallsInOver + 1;
  const seq = state.seq + 1;
  const bowler = delivery.bowler ?? state.currentBowler;

  const wicket = delivery.wicket
    ? {
        kind: delivery.wicket.kind,
        playerOut: delivery.wicket.playerOut || state.striker,
      }
    : null;

  const ballRuns = batterRuns + extras;
  const nextRuns = state.runs + ballRuns;
  const nextWickets = state.wickets + (wicket ? 1 : 0);
  const nextLegalBalls = state.legalBalls + (isLegal ? 1 : 0);
  const completedOver = isLegal && state.legalBallsInOver + 1 === BALLS_PER_OVER;
  const nextLegalBallsInOver = isLegal
    ? completedOver
      ? 0
      : state.legalBallsInOver + 1
    : state.legalBallsInOver;

  // Determine if the innings ended on this ball.
  let inningsEndReason = null;
  if (state.innings === 2 && state.target !== null && nextRuns >= state.target) {
    inningsEndReason = "target_reached";
  } else if (nextWickets >= MAX_WICKETS) {
    inningsEndReason = "all_out";
  } else if (nextLegalBalls >= MAX_LEGAL_BALLS) {
    inningsEndReason = "overs_completed";
  }
  const inningsEnded = inningsEndReason !== null;
  const matchEnded = inningsEnded && state.innings === 2;

  // Update striker / non-striker for wickets, odd runs, and end of over.
  let nextStriker = state.striker;
  let nextNonStriker = state.nonStriker;
  let nextBatterIndex = state.nextBatterIndex;

  if (wicket && !inningsEnded) {
    const incomingBatter =
      delivery.nextBatter ?? getNextBatter(state.battingOrder, state.nextBatterIndex);
    if (!incomingBatter) {
      throw new Error("No remaining batter available for wicket replacement");
    }
    nextBatterIndex += 1;

    if (wicket.playerOut === nextNonStriker) {
      nextNonStriker = incomingBatter;
    } else {
      nextStriker = incomingBatter;
    }
  }

  const runningRuns = getRunningRunsForStrikeRotation({ batterRuns, extras, extraType });
  if (runningRuns % 2 === 1) {
    [nextStriker, nextNonStriker] = [nextNonStriker, nextStriker];
  }

  const nextOversBowled = { ...state.oversBowled };
  let nextLastOverBowler = state.lastOverBowler;
  let nextBowler = bowler;

  if (completedOver) {
    nextOversBowled[bowler] = (nextOversBowled[bowler] || 0) + 1;
    nextLastOverBowler = bowler;

    if (!inningsEnded) {
      [nextStriker, nextNonStriker] = [nextNonStriker, nextStriker];
      nextBowler =
        delivery.nextBowler ??
        selectNextBowler(state.bowlers, nextOversBowled, nextLastOverBowler, rng);
    }
  }

  const ballRecord = {
    type: "ball",
    matchId: state.matchId,
    seq,
    matchNumber: state.matchNumber,
    innings: state.innings,
    over,
    ballInOver,
    isLegal,
    striker: state.striker,
    nonStriker: state.nonStriker,
    bowler,
    batterRuns,
    extras,
    extraType,
    wicket,
    inningsEnded,
    inningsEndReason,
    matchEnded,
    timestamp: delivery.timestamp ?? new Date(),
  };

  const nextState = {
    ...state,
    seq,
    striker: nextStriker,
    nonStriker: nextNonStriker,
    nextBatterIndex,
    currentBowler: nextBowler,
    lastOverBowler: nextLastOverBowler,
    oversBowled: nextOversBowled,
    runs: nextRuns,
    wickets: nextWickets,
    legalBalls: nextLegalBalls,
    legalBallsInOver: nextLegalBallsInOver,
    inningsEnded,
    inningsEndReason,
    matchEnded,
  };

  return { nextState, ballRecord };
}

export function generateDelivery(state, rng = Math.random) {
  const roll = rng();

  if (roll < 0.04) {
    const extraRuns = rng() < 0.2 ? 2 : 1;
    return { batterRuns: 0, extras: extraRuns, extraType: "wide", wicket: null };
  }

  if (roll < 0.07) {
    const batRoll = rng();
    const batterRuns = batRoll < 0.45 ? 0 : batRoll < 0.7 ? 1 : batRoll < 0.85 ? 2 : 4;
    return { batterRuns, extras: 1, extraType: "noball", wicket: null };
  }

  if (roll < 0.095) {
    return { batterRuns: 0, extras: rng() < 0.6 ? 1 : 2, extraType: "legbye", wicket: null };
  }

  if (roll < 0.11) {
    return { batterRuns: 0, extras: rng() < 0.6 ? 1 : 2, extraType: "bye", wicket: null };
  }

  if (roll < 0.175) {
    const kinds = ["bowled", "caught", "lbw", "runout", "stumped"];
    const kind = kinds[Math.min(Math.floor(rng() * kinds.length), kinds.length - 1)];
    const playerOut = kind === "runout" && rng() < 0.25 ? state.nonStriker : state.striker;
    return { batterRuns: 0, extras: 0, extraType: null, wicket: { kind, playerOut } };
  }

  if (roll < 0.43) {
    return { batterRuns: 0, extras: 0, extraType: null, wicket: null };
  }
  if (roll < 0.72) {
    return { batterRuns: 1, extras: 0, extraType: null, wicket: null };
  }
  if (roll < 0.83) {
    return { batterRuns: 2, extras: 0, extraType: null, wicket: null };
  }
  if (roll < 0.85) {
    return { batterRuns: 3, extras: 0, extraType: null, wicket: null };
  }
  if (roll < 0.945) {
    return { batterRuns: 4, extras: 0, extraType: null, wicket: null };
  }
  return { batterRuns: 6, extras: 0, extraType: null, wicket: null };
}

export function buildStateFromBalls({
  matchId,
  teams,
  inningsBalls,
  previousInningsRuns = null,
  rng = Math.random,
}) {
  if (!inningsBalls || inningsBalls.length === 0) {
    return createInitialMatchState({ matchId, teams, rng });
  }

  const firstBall = inningsBalls[0];
  assertValidInnings(firstBall.innings);

  for (const ball of inningsBalls) {
    if (ball.matchNumber !== firstBall.matchNumber || ball.innings !== firstBall.innings) {
      throw new Error(
        `Cannot rebuild state from mixed match/innings balls (expected matchNumber=${firstBall.matchNumber}, innings=${firstBall.innings}; got matchNumber=${ball.matchNumber}, innings=${ball.innings}).`
      );
    }
  }

  const target = firstBall.innings === 2 ? (previousInningsRuns ?? 0) + 1 : null;
  const { battingTeam, bowlingTeam } = getTeamsForInnings(
    teams,
    firstBall.matchNumber,
    firstBall.innings
  );

  let state = createInningsState({
    matchId,
    matchNumber: firstBall.matchNumber,
    innings: firstBall.innings,
    seq: firstBall.seq - 1,
    target,
    battingTeam,
    bowlingTeam,
    rng,
  });

  for (const ball of inningsBalls) {
    state = {
      ...state,
      seq: ball.seq - 1,
      currentBowler: ball.bowler,
    };

    const result = applyDelivery(
      state,
      {
        batterRuns: ball.batterRuns,
        extras: ball.extras,
        extraType: ball.extraType ?? null,
        wicket: ball.wicket ?? null,
        bowler: ball.bowler,
        timestamp: ball.timestamp,
      },
      { rng }
    );
    state = result.nextState;
  }

  return state;
}
