import { describe, expect, it } from "vitest";
import {
  advanceAfterInningsEnd,
  applyDelivery,
  buildStateFromBalls,
  computeRunRate,
  computeScorecard,
  createInitialMatchState,
  formatOvers,
  selectNextBowler,
} from "../src/simulator/cricketRules.js";
import { DEMO_MATCH_ID, DEMO_TEAMS } from "../src/simulator/teams.js";

function makeState() {
  return createInitialMatchState({
    matchId: DEMO_MATCH_ID,
    teams: DEMO_TEAMS,
    rng: () => 0,
  });
}

describe("scorecard helpers", () => {
  it("formats overs as completed.balls from legal balls only", () => {
    expect(formatOvers(0)).toBe("0.0");
    expect(formatOvers(1)).toBe("0.1");
    expect(formatOvers(5)).toBe("0.5");
    expect(formatOvers(6)).toBe("1.0");
    expect(formatOvers(119)).toBe("19.5");
    expect(formatOvers(120)).toBe("20.0");
  });

  it("computes run rate from legal balls without divide by zero", () => {
    expect(computeRunRate(0, 0)).toBe(0);
    expect(computeRunRate(10, 0)).toBe(0);
    expect(computeRunRate(12, 6)).toBe(12);
    expect(computeRunRate(10, 4)).toBe(15);

    expect(
      computeScorecard({ runs: 5, wickets: 0, legalBalls: 0, target: null })
    ).toEqual({
      runs: 5,
      wickets: 0,
      legalBalls: 0,
      overs: "0.0",
      runRate: 0,
      target: null,
    });
  });
});

describe("wides and no-balls", () => {
  it("adds runs for wides and no-balls without counting them as legal balls", () => {
    let state = makeState();

    const wide = applyDelivery(state, { batterRuns: 0, extras: 1, extraType: "wide" });
    expect(wide.ballRecord.isLegal).toBe(false);
    expect(wide.ballRecord.over).toBe(1);
    expect(wide.ballRecord.ballInOver).toBe(1);
    expect(wide.nextState.runs).toBe(1);
    expect(wide.nextState.legalBalls).toBe(0);
    expect(wide.nextState.striker).toBe(state.striker);

    state = wide.nextState;

    const noBall = applyDelivery(state, { batterRuns: 4, extras: 1, extraType: "noball" });
    expect(noBall.ballRecord.isLegal).toBe(false);
    expect(noBall.ballRecord.over).toBe(1);
    expect(noBall.ballRecord.ballInOver).toBe(1);
    expect(noBall.nextState.runs).toBe(6);
    expect(noBall.nextState.legalBalls).toBe(0);
    expect(noBall.nextState.striker).toBe(state.striker);
  });
});

describe("strike rotation", () => {
  it("rotates strike on odd batter runs and odd running extras", () => {
    let state = makeState();
    const opener1 = state.striker;
    const opener2 = state.nonStriker;

    // 1 run off bat -> swap
    state = applyDelivery(state, { batterRuns: 1 }).nextState;
    expect(state.striker).toBe(opener2);
    expect(state.nonStriker).toBe(opener1);

    // 1 bye -> swap
    state = applyDelivery(state, { extras: 1, extraType: "bye" }).nextState;
    expect(state.striker).toBe(opener1);

    // 1 legbye -> swap
    state = applyDelivery(state, { extras: 1, extraType: "legbye" }).nextState;
    expect(state.striker).toBe(opener2);

    // Wide + 1 run (extras = 2 -> 1 running run) -> swap
    state = applyDelivery(state, { extras: 2, extraType: "wide" }).nextState;
    expect(state.striker).toBe(opener1);

    // Wide + 2 runs (extras = 3 -> 2 running runs) -> no swap
    state = applyDelivery(state, { extras: 3, extraType: "wide" }).nextState;
    expect(state.striker).toBe(opener1);

    // No-ball + 1 batter run (running runs = 1) -> swap
    state = applyDelivery(state, { batterRuns: 1, extras: 1, extraType: "noball" }).nextState;
    expect(state.striker).toBe(opener2);
  });

  it("swaps strike at end of over, and cancels double swap on odd last-ball run", () => {
    let state = makeState();
    const opener1 = state.striker;
    const opener2 = state.nonStriker;

    // 5 dot balls + 1 dot ball -> end of over swaps striker
    for (let i = 0; i < 6; i += 1) {
      state = applyDelivery(state, { batterRuns: 0 }, { rng: () => 0 }).nextState;
    }
    expect(state.legalBalls).toBe(6);
    expect(state.striker).toBe(opener2);
    expect(state.nonStriker).toBe(opener1);

    // Over 2: 5 dots + 1 single -> odd run + end-of-over swap cancel out
    for (let i = 0; i < 5; i += 1) {
      state = applyDelivery(state, { batterRuns: 0 }, { rng: () => 0 }).nextState;
    }
    state = applyDelivery(state, { batterRuns: 1 }, { rng: () => 0 }).nextState;
    expect(state.legalBalls).toBe(12);
    expect(state.striker).toBe(opener2);
  });
});

describe("wickets and new batter", () => {
  it("replaces the dismissed striker and preserves the surviving non-striker", () => {
    let state = makeState();
    const opener1 = state.striker;
    const opener2 = state.nonStriker;
    const number3 = state.battingOrder[2];

    const res = applyDelivery(state, {
      batterRuns: 0,
      wicket: { kind: "bowled", playerOut: opener1 },
    });

    expect(res.nextState.wickets).toBe(1);
    expect(res.nextState.striker).toBe(number3);
    expect(res.nextState.nonStriker).toBe(opener2);
  });

  it("replaces non-striker on non-striker runout", () => {
    let state = makeState();
    const opener1 = state.striker;
    const opener2 = state.nonStriker;
    const number3 = state.battingOrder[2];

    const res = applyDelivery(state, {
      batterRuns: 0,
      wicket: { kind: "runout", playerOut: opener2 },
    });

    expect(res.nextState.wickets).toBe(1);
    expect(res.nextState.striker).toBe(opener1);
    expect(res.nextState.nonStriker).toBe(number3);
  });
});

describe("bowler rules", () => {
  it("forbids consecutive overs and enforces the 4-over cap per bowler", () => {
    const bowlers = ["B1", "B2", "B3", "B4", "B5"];
    const oversBowled = { B1: 4, B2: 4, B3: 4, B4: 3, B5: 3 };

    const picked = selectNextBowler(bowlers, oversBowled, "B4", () => 0);
    expect(picked).toBe("B5");

    expect(() =>
      selectNextBowler(
        bowlers,
        { B1: 4, B2: 4, B3: 4, B4: 4, B5: 4 },
        "B5",
        () => 0
      )
    ).toThrow(/4-over limit/);
  });

  it("never assigns consecutive overs or more than 4 overs across a full 20-over innings", () => {
    let state = makeState();
    let prevOverBowler = null;

    while (!state.inningsEnded) {
      const { nextState, ballRecord } = applyDelivery(
        state,
        { batterRuns: 1 },
        { rng: () => 0 }
      );
      if (ballRecord.ballInOver === 1) {
        expect(ballRecord.bowler).not.toBe(prevOverBowler);
      }
      if (ballRecord.ballInOver === 6 && ballRecord.isLegal) {
        prevOverBowler = ballRecord.bowler;
      }
      state = nextState;
    }

    expect(state.inningsEndReason).toBe("overs_completed");
    for (const overs of Object.values(state.oversBowled)) {
      expect(overs).toBeLessThanOrEqual(4);
    }
    const totalOvers = Object.values(state.oversBowled).reduce((a, b) => a + b, 0);
    expect(totalOvers).toBe(20);
  });
});

describe("innings endings and transitions", () => {
  it("ends innings at 10 wickets (all_out)", () => {
    let state = makeState();
    for (let w = 0; w < 10; w += 1) {
      const res = applyDelivery(state, {
        wicket: { kind: "caught", playerOut: state.striker },
      });
      state = res.nextState;
    }

    expect(state.wickets).toBe(10);
    expect(state.inningsEnded).toBe(true);
    expect(state.inningsEndReason).toBe("all_out");
    expect(state.matchEnded).toBe(false);

    const next = advanceAfterInningsEnd(state, DEMO_TEAMS, () => 0);
    expect(next.matchNumber).toBe(1);
    expect(next.innings).toBe(2);
    expect(next.target).toBe(1);
  });

  it("ends innings at 20 overs (overs_completed)", () => {
    let state = makeState();
    for (let i = 0; i < 120; i += 1) {
      state = applyDelivery(state, { batterRuns: 1 }, { rng: () => 0 }).nextState;
    }

    expect(state.legalBalls).toBe(120);
    expect(state.runs).toBe(120);
    expect(state.inningsEnded).toBe(true);
    expect(state.inningsEndReason).toBe("overs_completed");
  });

  it("ends chase when target is reached/passed (target_reached) and increments matchNumber & innings", () => {
    let firstInnings = makeState();
    firstInnings = applyDelivery(firstInnings, { batterRuns: 6 }).nextState;
    for (let w = 0; w < 10; w += 1) {
      firstInnings = applyDelivery(firstInnings, {
        wicket: { kind: "bowled", playerOut: firstInnings.striker },
      }).nextState;
    }
    expect(firstInnings.runs).toBe(6);

    let chase = advanceAfterInningsEnd(firstInnings, DEMO_TEAMS, () => 0);
    expect(chase.matchNumber).toBe(1);
    expect(chase.innings).toBe(2);
    expect(chase.target).toBe(7);

    chase = applyDelivery(chase, { batterRuns: 4 }).nextState;
    expect(chase.inningsEnded).toBe(false);

    chase = applyDelivery(chase, { batterRuns: 4 }).nextState;
    expect(chase.runs).toBe(8);
    expect(chase.inningsEnded).toBe(true);
    expect(chase.inningsEndReason).toBe("target_reached");
    expect(chase.matchEnded).toBe(true);

    const nextMatch = advanceAfterInningsEnd(chase, DEMO_TEAMS, () => 0);
    expect(nextMatch.matchNumber).toBe(2);
    expect(nextMatch.innings).toBe(1);
    expect(nextMatch.target).toBeNull();
    expect(nextMatch.seq).toBe(chase.seq);
  });

  it("rejects invalid innings numbers and mixed matchNumber + innings histories", () => {
    const first = makeState();
    const { ballRecord: m1Ball } = applyDelivery(first, { batterRuns: 1 }, { rng: () => 0 });
    const m2Ball = { ...m1Ball, seq: 2, matchNumber: 2, innings: 1 };

    expect(() =>
      buildStateFromBalls({
        matchId: DEMO_MATCH_ID,
        teams: DEMO_TEAMS,
        inningsBalls: [m1Ball, m2Ball],
        rng: () => 0,
      })
    ).toThrow(/mixed match\/innings/i);

    expect(() =>
      buildStateFromBalls({
        matchId: DEMO_MATCH_ID,
        teams: DEMO_TEAMS,
        inningsBalls: [{ ...m1Ball, innings: 3 }],
        rng: () => 0,
      })
    ).toThrow(/expected 1 or 2/i);
  });

  it("rebuilds identical state from stored balls", () => {
    let state = makeState();
    const history = [];

    const deliveries = [
      { batterRuns: 4 },
      { extras: 1, extraType: "wide" },
      { batterRuns: 1 },
      { wicket: { kind: "caught" } },
      { batterRuns: 2, extras: 1, extraType: "noball" },
      { batterRuns: 0 },
    ];

    for (const d of deliveries) {
      const { nextState, ballRecord } = applyDelivery(state, d, { rng: () => 0 });
      history.push(ballRecord);
      state = nextState;
    }

    const rebuilt = buildStateFromBalls({
      matchId: DEMO_MATCH_ID,
      teams: DEMO_TEAMS,
      inningsBalls: history,
      rng: () => 0,
    });

    expect(rebuilt.runs).toBe(state.runs);
    expect(rebuilt.wickets).toBe(state.wickets);
    expect(rebuilt.legalBalls).toBe(state.legalBalls);
    expect(rebuilt.striker).toBe(state.striker);
    expect(rebuilt.nonStriker).toBe(state.nonStriker);
    expect(rebuilt.seq).toBe(state.seq);
  });

  it("handles empty history rebuilds, tie chase finishes, 10th wicket on wide, and target scorecard", () => {
    const emptyRebuilt = buildStateFromBalls({
      matchId: DEMO_MATCH_ID,
      teams: DEMO_TEAMS,
      inningsBalls: [],
      rng: () => 0,
    });
    expect(emptyRebuilt.runs).toBe(0);
    expect(emptyRebuilt.legalBalls).toBe(0);
    expect(emptyRebuilt.seq).toBe(0);

    expect(
      computeScorecard({ runs: 10, wickets: 1, legalBalls: 3, target: 150 })
    ).toEqual({
      runs: 10,
      wickets: 1,
      legalBalls: 3,
      overs: "0.3",
      runRate: 20,
      target: 150,
    });

    // 10th wicket on a wide ends innings as all_out without counting a legal ball.
    let s1 = makeState();
    for (let w = 0; w < 9; w += 1) {
      s1 = applyDelivery(s1, { wicket: { kind: "bowled" } }).nextState;
    }
    const wideStump = applyDelivery(s1, {
      extras: 1,
      extraType: "wide",
      wicket: { kind: "stumped" },
    });
    expect(wideStump.ballRecord.isLegal).toBe(false);
    expect(wideStump.nextState.inningsEnded).toBe(true);
    expect(wideStump.nextState.inningsEndReason).toBe("all_out");

    // Innings 2 ending at 20 overs with runs === target - 1 results in tied match end.
    let chase = advanceAfterInningsEnd(wideStump.nextState, DEMO_TEAMS, () => 0);
    expect(chase.target).toBe(2);
    chase = applyDelivery(chase, { batterRuns: 1 }, { rng: () => 0 }).nextState;
    for (let i = 1; i < 120; i += 1) {
      chase = applyDelivery(chase, { batterRuns: 0 }, { rng: () => 0 }).nextState;
    }
    expect(chase.runs).toBe(1);
    expect(chase.legalBalls).toBe(120);
    expect(chase.inningsEnded).toBe(true);
    expect(chase.inningsEndReason).toBe("overs_completed");
    expect(chase.matchEnded).toBe(true);
  });
});
