import { MAX_LEGAL_BALLS, MAX_WICKETS, getTeamsForInnings } from "./cricketRules.js";

const PAR_T20_SCORE = 165;

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function logistic(x) {
  return 1 / (1 + Math.exp(-clamp(x, -20, 20)));
}

/**
 * Computes deterministic win probability percentages (totaling 100) per team
 * from stored match & ball state. Zero LLM involvement.
 */
export function computeWinProbability({
  teams,
  matchNumber = 1,
  innings = 1,
  runs = 0,
  wickets = 0,
  legalBalls = 0,
  target = null,
  status = "live",
  innings1Runs = null,
  innings2Score = null,
}) {
  if (!Array.isArray(teams) || teams.length < 2) {
    return null;
  }

  const teamA = teams[0];
  const teamB = teams[1];
  const { battingTeam, bowlingTeam } = getTeamsForInnings(teams, matchNumber, innings);

  // Completed match: settle strictly from final innings totals.
  if (status === "completed") {
    const first = getTeamsForInnings(teams, matchNumber, 1).battingTeam;
    const second = getTeamsForInnings(teams, matchNumber, 2).battingTeam;
    const r1 = innings1Runs ?? 0;
    const r2 = innings2Score?.runs ?? runs ?? 0;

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
        probability: t.name === first.name ? probFirst : probSecond,
      })),
    };
  }

  let battingProbPct = 50;

  if (innings === 1) {
    if (legalBalls === 0 && runs === 0 && wickets === 0) {
      battingProbPct = 50;
    } else {
      const wicketsLeft = Math.max(0, MAX_WICKETS - wickets);
      const ballsLeft = Math.max(0, MAX_LEGAL_BALLS - legalBalls);
      const wicketFactor = Math.pow(wicketsLeft / MAX_WICKETS, 0.72);
      const currentRpo = legalBalls > 0 ? (runs * 6) / legalBalls : 8.25;
      const progress = clamp(legalBalls / MAX_LEGAL_BALLS, 0, 1);
      const expectedRpo = 8.25 * (1 - progress * 0.45) + currentRpo * (progress * 0.45);
      const projectedScore =
        wickets >= MAX_WICKETS || ballsLeft === 0
          ? runs
          : runs + (ballsLeft / 6) * clamp(expectedRpo, 5.0, 13.5) * wicketFactor;

      const raw = logistic((projectedScore - PAR_T20_SCORE) / 22);
      battingProbPct = clamp(Math.round(raw * 100), 5, 95);
    }
  } else {
    const chaseTarget = target ?? (innings1Runs !== null ? innings1Runs + 1 : 166);
    const runsNeeded = chaseTarget - runs;
    const wicketsLeft = Math.max(0, MAX_WICKETS - wickets);
    const ballsLeft = Math.max(0, MAX_LEGAL_BALLS - legalBalls);

    if (runsNeeded <= 0) {
      battingProbPct = 100;
    } else if (wickets >= MAX_WICKETS || ballsLeft === 0) {
      // Exact tie when scores are level (runs === target - 1, so runsNeeded === 1).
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
    teams: [teamA, teamB].map((t) => ({
      name: t.name,
      shortName: t.shortName,
      probability: t.name === battingTeam.name ? battingProbPct : bowlingProbPct,
    })),
  };
}
