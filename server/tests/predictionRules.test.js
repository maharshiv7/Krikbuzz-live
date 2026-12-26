import { describe, expect, it } from "vitest";
import {
  getBucketForRuns,
  getOpenPredictionTarget,
  parsePredictionInput,
  scorePrediction,
} from "../src/predictions/predictionRules.js";

describe("predictionRules", () => {
  it("maps runs to buckets and scores exact (10), neighbor (3), and far (0)", () => {
    expect(getBucketForRuns(0)).toBe("0-5");
    expect(getBucketForRuns(5)).toBe("0-5");
    expect(getBucketForRuns(6)).toBe("6-10");
    expect(getBucketForRuns(10)).toBe("6-10");
    expect(getBucketForRuns(11)).toBe("11+");
    expect(getBucketForRuns(36)).toBe("11+");

    expect(scorePrediction("0-5", 4)).toBe(10);
    expect(scorePrediction("0-5", 8)).toBe(3);
    expect(scorePrediction("0-5", 12)).toBe(0);

    expect(scorePrediction("6-10", 7)).toBe(10);
    expect(scorePrediction("6-10", 2)).toBe(3);
    expect(scorePrediction("6-10", 15)).toBe(3);

    expect(scorePrediction("11+", 14)).toBe(10);
    expect(scorePrediction("11+", 9)).toBe(3);
    expect(scorePrediction("11+", 0)).toBe(0);
  });

  it("validates prediction inputs strictly", () => {
    expect(parsePredictionInput({ innings: 1, over: 5, bucket: "6-10" })).toEqual({
      innings: 1,
      over: 5,
      bucket: "6-10",
    });

    expect(() => parsePredictionInput({ innings: 3, over: 1, bucket: "0-5" })).toThrow();
    expect(() => parsePredictionInput({ innings: 1, over: 0, bucket: "0-5" })).toThrow();
    expect(() => parsePredictionInput({ innings: 1, over: 21, bucket: "0-5" })).toThrow();
    expect(() => parsePredictionInput({ innings: 1, over: 1, bucket: "1-5" })).toThrow();
  });

  it("determines the open prediction over, including wide/no-ball starts and over 20 -> next innings over 1", () => {
    // Before ball 1 of innings 1: over 1 is open.
    expect(
      getOpenPredictionTarget({
        matchNumber: 1,
        innings: 1,
        scorecard: { legalBalls: 0 },
        lastBall: null,
      })
    ).toEqual({ matchNumber: 1, innings: 1, over: 1 });

    // Wide on ball 1 of over 1 (legalBalls still 0): over 1 is locked, over 2 is open!
    expect(
      getOpenPredictionTarget({
        matchNumber: 1,
        innings: 1,
        scorecard: { legalBalls: 0 },
        lastBall: {
          matchNumber: 1,
          innings: 1,
          over: 1,
          isLegal: false,
          inningsEnded: false,
        },
      })
    ).toEqual({ matchNumber: 1, innings: 1, over: 2 });

    // Mid over 19 (110 legal balls): over 20 is open.
    expect(
      getOpenPredictionTarget({
        matchNumber: 1,
        innings: 1,
        scorecard: { legalBalls: 110 },
        lastBall: {
          matchNumber: 1,
          innings: 1,
          over: 19,
          isLegal: true,
          inningsEnded: false,
        },
      })
    ).toEqual({ matchNumber: 1, innings: 1, over: 20 });

    // Over 19 finished (114 legal balls), over 20 hasn't started yet: over 20 is still open!
    expect(
      getOpenPredictionTarget({
        matchNumber: 1,
        innings: 1,
        scorecard: { legalBalls: 114 },
        lastBall: {
          matchNumber: 1,
          innings: 1,
          over: 19,
          isLegal: true,
          inningsEnded: false,
        },
      })
    ).toEqual({ matchNumber: 1, innings: 1, over: 20 });

    // Over 20 has started (115 legal balls): next innings' over 1 is open!
    expect(
      getOpenPredictionTarget({
        matchNumber: 1,
        innings: 1,
        scorecard: { legalBalls: 115 },
        lastBall: {
          matchNumber: 1,
          innings: 1,
          over: 20,
          isLegal: true,
          inningsEnded: false,
        },
      })
    ).toEqual({ matchNumber: 1, innings: 2, over: 1 });

    // Over 20 of innings 2 has started: matchNumber + 1, innings 1, over 1 is open!
    expect(
      getOpenPredictionTarget({
        matchNumber: 2,
        innings: 2,
        scorecard: { legalBalls: 115 },
        lastBall: {
          matchNumber: 2,
          innings: 2,
          over: 20,
          isLegal: true,
          inningsEnded: false,
        },
      })
    ).toEqual({ matchNumber: 3, innings: 1, over: 1 });

    // Null summary returns null; early all-out in innings 1 transitioned to innings 2 opens innings 2 over 1.
    expect(getOpenPredictionTarget(null)).toBeNull();
    expect(
      getOpenPredictionTarget({
        matchNumber: 1,
        innings: 2,
        scorecard: { legalBalls: 0 },
        lastBall: {
          matchNumber: 1,
          innings: 1,
          over: 3,
          isLegal: true,
          inningsEnded: true,
        },
      })
    ).toEqual({ matchNumber: 1, innings: 2, over: 1 });

    // Invalid buckets and non-integer/missing prediction fields reject strictly.
    expect(() => scorePrediction("bad", 5)).toThrow(/Invalid prediction bucket/);
    expect(() => parsePredictionInput({ innings: 1, over: 1.5, bucket: "0-5" })).toThrow();
    expect(() => parsePredictionInput({ innings: 1, over: "1", bucket: "0-5" })).toThrow();
    expect(() => parsePredictionInput({})).toThrow();
  });
});
