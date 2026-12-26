import { MAX_INNINGS_LEGAL_BALLS, getTeamsForInnings } from "./matchState.js";

const MAX_WICKETS = 10;
const PAR_T20_SCORE = 165;

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function logistic(x) {
  return 1 / (1 + Math.exp(-clamp(x, -20, 20)));
}

export function computeWinProbabilityFromMatch(match) {
  if (!match || !Array.isArray(match.teams) || match.teams.length < 2) {
    return null;
  }

  const teams = match.teams;
  const matchNumber = match.matchNumber ?? 1;
  const innings = match.innings ?? 1;
  const scorecard = match.scorecard || {};
  const runs = scorecard.runs ?? 0;
  const wickets = scorecard.wickets ?? 0;
  const legalBalls = scorecard.legalBalls ?? 0;
  const target = match.target ?? scorecard.target ?? null;

  if (match.status === "completed") {
    if (match.winProbability?.teams?.length === 2) {
      return match.winProbability;
    }
    const r1 = match.firstInningsScore?.runs ?? (target !== null ? target - 1 : 0);
    const r2 = runs;
    const first = getTeamsForInnings(teams, matchNumber, 1).battingTeam;
    let probFirst = 50;
    let probSecond = 50;
    if (r2 > r1) {
      probFirst = 0;
      probSecond = 100;
    } else if (r1 > r2) {
      probFirst = 100;
      probSecond = 0;
    }
    return {
      label: "Win probability (estimate)",
      teams: teams.map((t) => ({
        name: t.name,
        shortName: t.shortName,
        probability: t.name === first ? probFirst : probSecond,
      })),
    };
  }

  const { battingTeam } = getTeamsForInnings(teams, matchNumber, innings);
  let battingProbPct = 50;

  if (innings === 1) {
    if (legalBalls === 0 && runs === 0 && wickets === 0) {
      battingProbPct = 50;
    } else {
      const wicketsLeft = Math.max(0, MAX_WICKETS - wickets);
      const ballsLeft = Math.max(0, MAX_INNINGS_LEGAL_BALLS - legalBalls);
      const wicketFactor = Math.pow(wicketsLeft / MAX_WICKETS, 0.72);
      const currentRpo = legalBalls > 0 ? (runs * 6) / legalBalls : 8.25;
      const progress = clamp(legalBalls / MAX_INNINGS_LEGAL_BALLS, 0, 1);
      const expectedRpo = 8.25 * (1 - progress * 0.45) + currentRpo * (progress * 0.45);
      const projectedScore =
        wickets >= MAX_WICKETS || ballsLeft === 0
          ? runs
          : runs + (ballsLeft / 6) * clamp(expectedRpo, 5.0, 13.5) * wicketFactor;

      const raw = logistic((projectedScore - PAR_T20_SCORE) / 22);
      battingProbPct = clamp(Math.round(raw * 100), 5, 95);
    }
  } else {
    const chaseTarget =
      target ?? (match.firstInningsScore ? match.firstInningsScore.runs + 1 : 166);
    const runsNeeded = chaseTarget - runs;
    const wicketsLeft = Math.max(0, MAX_WICKETS - wickets);
    const ballsLeft = Math.max(0, MAX_INNINGS_LEGAL_BALLS - legalBalls);

    if (runsNeeded <= 0) {
      battingProbPct = 100;
    } else if (wickets >= MAX_WICKETS || ballsLeft === 0) {
      battingProbPct = runsNeeded === 1 ? 50 : 0;
    } else {
      const expectedRemainingRuns =
        (ballsLeft / 6) * 8.5 * Math.pow(wicketsLeft / MAX_WICKETS, 0.72);
      const advantage = expectedRemainingRuns - runsNeeded;
      const scale = Math.max(7, Math.sqrt(ballsLeft) * 2.1);
      const raw = logistic(advantage / scale);
      battingProbPct = clamp(Math.round(raw * 100), 1, 99);
    }
  }

  const bowlingProbPct = 100 - battingProbPct;
  return {
    label: "Win probability (estimate)",
    teams: teams.map((t) => ({
      name: t.name,
      shortName: t.shortName,
      probability: t.name === battingTeam ? battingProbPct : bowlingProbPct,
    })),
  };
}
