import { z } from "zod";
import { BALLS_PER_OVER, MAX_OVERS } from "../simulator/cricketRules.js";
import { AppError } from "../utils/AppError.js";

export const VALID_BUCKETS = ["0-5", "6-10", "11+"];

export const predictionInputSchema = z.object({
  innings: z.union([z.literal(1), z.literal(2)], {
    error: "innings must be 1 or 2",
  }),
  over: z
    .number({ error: "over must be an integer between 1 and 20" })
    .int("over must be an integer between 1 and 20")
    .min(1, "over must be between 1 and 20")
    .max(MAX_OVERS, `over must be between 1 and ${MAX_OVERS}`),
  bucket: z.enum(VALID_BUCKETS, {
    error: 'bucket must be "0-5", "6-10", or "11+"',
  }),
});

export function parsePredictionInput(body) {
  const result = predictionInputSchema.safeParse(body ?? {});
  if (!result.success) {
    const details = result.error.issues.map((issue) => ({
      field: issue.path.join(".") || "body",
      message: issue.message,
    }));
    throw new AppError(400, "Validation failed", details);
  }
  return result.data;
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

export function scorePrediction(predictedBucket, actualRuns) {
  const predictedIdx = VALID_BUCKETS.indexOf(predictedBucket);
  if (predictedIdx === -1) {
    throw new Error(`Invalid prediction bucket: ${predictedBucket}`);
  }
  const actualIdx = VALID_BUCKETS.indexOf(getBucketForRuns(actualRuns));
  const distance = Math.abs(predictedIdx - actualIdx);
  if (distance === 0) {
    return 10;
  }
  if (distance === 1) {
    return 3;
  }
  return 0;
}

export function getOpenPredictionTarget(summary) {
  if (!summary) {
    return null;
  }

  const legalBalls = summary.scorecard?.legalBalls ?? 0;
  const currentOver = Math.floor(legalBalls / BALLS_PER_OVER) + 1;
  const lastBall = summary.lastBall;

  const hasCurrentOverStarted =
    legalBalls % BALLS_PER_OVER > 0 ||
    (Boolean(lastBall) &&
      lastBall.matchNumber === summary.matchNumber &&
      lastBall.innings === summary.innings &&
      !lastBall.inningsEnded &&
      lastBall.over === currentOver);

  if (!hasCurrentOverStarted) {
    return {
      matchNumber: summary.matchNumber,
      innings: summary.innings,
      over: currentOver,
    };
  }

  if (currentOver < MAX_OVERS) {
    return {
      matchNumber: summary.matchNumber,
      innings: summary.innings,
      over: currentOver + 1,
    };
  }

  // Over 20 has started: only the next innings' over 1 is open.
  return {
    matchNumber:
      summary.innings === 1 ? summary.matchNumber : summary.matchNumber + 1,
    innings: summary.innings === 1 ? 2 : 1,
    over: 1,
  };
}
