import { describe, expect, it } from "vitest";
import {
  buildScorecardFromBalls,
  getCurrentOverSummary,
  matchReducer,
} from "../src/lib/matchState.js";

describe("buildScorecardFromBalls and innings isolation", () => {
  it("computes batting, bowling, extras, and maidens strictly from current match + innings balls", () => {
    const match = {
      matchNumber: 2,
      innings: 1,
      scorecard: { legalBalls: 7 },
      lastBall: { matchNumber: 2, innings: 1, over: 2, isLegal: true },
    };

    const balls = [
      // Old match 1 ball must be ignored
      {
        seq: 50,
        matchNumber: 1,
        innings: 2,
        over: 1,
        ballInOver: 1,
        isLegal: true,
        striker: "Old Batter",
        nonStriker: "Other",
        bowler: "Old Bowler",
        batterRuns: 6,
        extras: 0,
        extraType: null,
        wicket: null,
      },
      // Over 1 of Match 2 Inn 1: 6 dot balls (maiden!)
      ...[1, 2, 3, 4, 5, 6].map((b, idx) => ({
        seq: 100 + idx,
        matchNumber: 2,
        innings: 1,
        over: 1,
        ballInOver: b,
        isLegal: true,
        striker: "Aarav",
        nonStriker: "Rohan",
        bowler: "Bowler A",
        batterRuns: 0,
        extras: 0,
        extraType: null,
        wicket: null,
      })),
      // Over 2 ball 1: wide + 1, then FOUR, then wicket
      {
        seq: 106,
        matchNumber: 2,
        innings: 1,
        over: 2,
        ballInOver: 1,
        isLegal: false,
        striker: "Rohan",
        nonStriker: "Aarav",
        bowler: "Bowler B",
        batterRuns: 0,
        extras: 1,
        extraType: "wide",
        wicket: null,
      },
      {
        seq: 107,
        matchNumber: 2,
        innings: 1,
        over: 2,
        ballInOver: 1,
        isLegal: true,
        striker: "Rohan",
        nonStriker: "Aarav",
        bowler: "Bowler B",
        batterRuns: 4,
        extras: 0,
        extraType: null,
        wicket: { kind: "caught", playerOut: "Rohan" },
      },
    ];

    const sc = buildScorecardFromBalls(balls, match);
    expect(sc.totalRuns).toBe(5);
    expect(sc.totalWickets).toBe(1);
    expect(sc.overs).toBe("1.1");
    expect(sc.extras).toEqual({
      total: 1,
      wides: 1,
      noballs: 0,
      byes: 0,
      legbyes: 0,
    });

    expect(sc.batters).toEqual([
      {
        name: "Aarav",
        runs: 0,
        balls: 6,
        fours: 0,
        sixes: 0,
        dismissal: "not out",
        isOut: false,
        strikeRate: 0,
      },
      {
        name: "Rohan",
        runs: 4,
        balls: 1, // wide does not count as ball faced
        fours: 1,
        sixes: 0,
        dismissal: "caught b Bowler B",
        isOut: true,
        strikeRate: 400,
      },
    ]);

    expect(sc.bowlers).toEqual([
      {
        name: "Bowler A",
        legalBalls: 6,
        maidens: 1,
        runs: 0,
        wickets: 0,
        overs: "1.0",
        economy: 0,
      },
      {
        name: "Bowler B",
        legalBalls: 1,
        maidens: 0,
        runs: 5,
        wickets: 1,
        overs: "0.1",
        economy: 30,
      },
    ]);

    const overSummary = getCurrentOverSummary(balls, match);
    expect(overSummary.overNumber).toBe(2);
    expect(overSummary.balls.map((b) => b.seq)).toEqual([106, 107]);
    expect(overSummary.runs).toBe(5);
  });

  it("resets inningsBalls cleanly when a new innings starts", () => {
    const initial = matchReducer(
      { match: null, balls: [], inningsBalls: [] },
      {
        type: "INIT_MATCH",
        match: {
          id: "demo",
          matchNumber: 1,
          innings: 1,
          teams: [
            { name: "Mumbai ke Maharathi", shortName: "MM" },
            { name: "Bangalore Blasters", shortName: "BB" },
          ],
          battingTeam: "Mumbai ke Maharathi",
          bowlingTeam: "Bangalore Blasters",
          striker: "A",
          nonStriker: "B",
          bowler: "C",
          target: null,
          lastSeq: 1,
          scorecard: { runs: 6, wickets: 0, legalBalls: 1, overs: "0.1", runRate: 36 },
          lastBall: { seq: 1, matchNumber: 1, innings: 1, over: 1, ballInOver: 1, isLegal: true },
        },
        balls: [
          {
            seq: 1,
            matchNumber: 1,
            innings: 1,
            over: 1,
            ballInOver: 1,
            isLegal: true,
            striker: "A",
            nonStriker: "B",
            bowler: "C",
            batterRuns: 6,
            extras: 0,
          },
        ],
      }
    );

    expect(initial.inningsBalls).toHaveLength(1);

    const nextInnings = matchReducer(initial, {
      type: "APPLY_BALL",
      ball: {
        seq: 2,
        matchNumber: 1,
        innings: 2,
        over: 1,
        ballInOver: 1,
        isLegal: true,
        striker: "X",
        nonStriker: "Y",
        bowler: "Z",
        batterRuns: 1,
        extras: 0,
      },
    });

    expect(nextInnings.inningsBalls.map((b) => b.seq)).toEqual([2]);
    expect(nextInnings.match.scorecard.runs).toBe(1);
    expect(nextInnings.match.target).toBe(7);
  });

  it("applies newer /balls entries onto /matches snapshot during INIT_MATCH without skipping", () => {
    const state = matchReducer(
      { match: null, balls: [], inningsBalls: [] },
      {
        type: "INIT_MATCH",
        match: {
          id: "demo",
          matchNumber: 1,
          innings: 1,
          teams: [
            { name: "Mumbai ke Maharathi", shortName: "MM" },
            { name: "Bangalore Blasters", shortName: "BB" },
          ],
          battingTeam: "Mumbai ke Maharathi",
          bowlingTeam: "Bangalore Blasters",
          striker: "A",
          nonStriker: "B",
          bowler: "C",
          target: null,
          lastSeq: 1,
          scorecard: { runs: 1, wickets: 0, legalBalls: 1, overs: "0.1", runRate: 6 },
        },
        balls: [
          {
            seq: 1,
            matchNumber: 1,
            innings: 1,
            over: 1,
            ballInOver: 1,
            isLegal: true,
            striker: "A",
            nonStriker: "B",
            bowler: "C",
            batterRuns: 1,
            extras: 0,
          },
          {
            seq: 2,
            matchNumber: 1,
            innings: 1,
            over: 1,
            ballInOver: 2,
            isLegal: true,
            striker: "B",
            nonStriker: "A",
            bowler: "C",
            batterRuns: 4,
            extras: 0,
          },
        ],
      }
    );

    expect(state.match.lastSeq).toBe(2);
    expect(state.match.scorecard.runs).toBe(5);
    expect(state.match.scorecard.overs).toBe("0.2");
    expect(state.inningsBalls.map((b) => b.seq)).toEqual([1, 2]);
  });
});
