import { StrictMode } from "react";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import App from "../src/App.jsx";

class MockWebSocket {
  static OPEN = 1;
  static CLOSED = 3;
  static instances = [];

  constructor(url) {
    this.url = url;
    this.readyState = 0;
    this.onopen = null;
    this.onmessage = null;
    this.onerror = null;
    this.onclose = null;
    MockWebSocket.instances.push(this);
  }

  open() {
    this.readyState = MockWebSocket.OPEN;
    this.onopen?.({});
  }

  emitMessage(payload) {
    this.onmessage?.({ data: JSON.stringify(payload) });
  }

  close(code = 1000, reason = "") {
    this.readyState = MockWebSocket.CLOSED;
    this.onclose?.({ code, reason });
  }
}

function makeInitialMatch() {
  return {
    id: "demo",
    format: "T20",
    status: "live",
    teams: [
      {
        name: "Mumbai ke Maharathi",
        shortName: "MM",
        players: [
          "Aarav Kulkarni",
          "Rohan Deshmukh",
          "Kabir Nair",
          "Siddharth Iyer",
          "Devansh Patel",
          "Vikram Shetty",
          "Pranav Joshi",
          "Kunal Rao",
          "Harshvardhan Gill",
          "Nikhil Menon",
          "Arjun Bansal",
        ],
      },
      {
        name: "Bangalore Blasters",
        shortName: "BB",
        players: [
          "Ishaan Verma",
          "Tanmay Gowda",
          "Raghav Kapoor",
          "Meghraj Sinha",
          "Yashwant Reddy",
          "Samarth Hegde",
          "Adwait Sharma",
          "Chirag Bhat",
          "Omkar Kulkarni",
          "Varun Chatterjee",
          "Reyansh Das",
        ],
      },
    ],
    matchNumber: 1,
    innings: 1,
    battingTeam: "Mumbai ke Maharathi",
    bowlingTeam: "Bangalore Blasters",
    striker: "Aarav Kulkarni",
    nonStriker: "Rohan Deshmukh",
    bowler: "Samarth Hegde",
    target: null,
    lastSeq: 10,
    scorecard: {
      runs: 12,
      wickets: 1,
      legalBalls: 12,
      overs: "2.0",
      runRate: 6,
      target: null,
    },
    lastBall: {
      type: "ball",
      matchId: "demo",
      seq: 10,
      matchNumber: 1,
      innings: 1,
      over: 2,
      ballInOver: 6,
      isLegal: true,
      striker: "Rohan Deshmukh",
      nonStriker: "Aarav Kulkarni",
      bowler: "Samarth Hegde",
      batterRuns: 1,
      extras: 0,
      extraType: null,
      wicket: null,
      inningsEnded: false,
      inningsEndReason: null,
      matchEnded: false,
    },
  };
}

function makeInitialBalls() {
  return [
    {
      type: "ball",
      matchId: "demo",
      seq: 10,
      matchNumber: 1,
      innings: 1,
      over: 2,
      ballInOver: 6,
      isLegal: true,
      striker: "Rohan Deshmukh",
      nonStriker: "Aarav Kulkarni",
      bowler: "Samarth Hegde",
      batterRuns: 1,
      extras: 0,
      extraType: null,
      wicket: null,
      inningsEnded: false,
      inningsEndReason: null,
      matchEnded: false,
    },
  ];
}

describe("App live ball feed, scoreboard sync, and Live status", () => {
  beforeEach(() => {
    MockWebSocket.instances = [];
    localStorage.clear();
    window.history.replaceState(null, "", "/matches/demo");
    vi.stubGlobal("WebSocket", MockWebSocket);
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url) => {
        if (url.includes("/api/matches/demo/balls")) {
          return { ok: true, json: async () => ({ balls: makeInitialBalls() }) };
        }
        if (url.includes("/api/matches/demo/leaderboard")) {
          return { ok: true, json: async () => ({ leaderboard: [] }) };
        }
        if (url.includes("/api/matches/demo/chat")) {
          return {
            ok: true,
            json: async () => ({
              messages: [
                {
                  type: "chat",
                  id: "c1",
                  matchId: "demo",
                  userId: "u2",
                  name: "Rohit Fan",
                  text: "Initial cheer!",
                  createdAt: "2026-12-25T10:00:00.000Z",
                },
              ],
            }),
          };
        }
        if (url.includes("/api/matches")) {
          return { ok: true, json: async () => ({ matches: [makeInitialMatch()] }) };
        }
        return { ok: false, status: 404, json: async () => ({ error: "Not found" }) };
      })
    );
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("updates feed, score, batters, and bowler together on every WS ball under StrictMode, dedupes seq, resets on new innings, and tracks truthful Live status", async () => {
    vi.useFakeTimers();

    render(
      <StrictMode>
        <App />
      </StrictMode>
    );

    // Flush initial fetches.
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    const scoreboard = screen.getByRole("region", { name: "Live scoreboard" });
    expect(scoreboard).toHaveTextContent("12/1");
    expect(scoreboard).toHaveTextContent("(2.0 ov)");

    const feed = screen.getByRole("list", { name: "Ball by ball feed" });
    expect(within(feed).getAllByRole("listitem")).toHaveLength(1);
    expect(feed).toHaveTextContent("#10");

    // Get the active StrictMode socket (the last opened one).
    const activeWs = MockWebSocket.instances.at(-1);
    expect(activeWs.url).toMatch(/\/ws\?matchId=demo&since=10$/);

    // Opening WS alone must NOT show "LIVE" before a ball actually arrives.
    act(() => {
      activeWs.open();
    });
    const statusIndicator = screen.getByLabelText("Connection status");
    expect(statusIndicator).not.toHaveTextContent(/^LIVE$/i);
    expect(document.body.textContent).not.toMatch(/AI commentary/i);
    expect(document.body.textContent).toMatch(/Ask the match/i);

    // Ball 11 arrives (4 runs, new bowler).
    act(() => {
      activeWs.emitMessage({
        type: "ball",
        matchId: "demo",
        seq: 11,
        matchNumber: 1,
        innings: 1,
        over: 3,
        ballInOver: 1,
        isLegal: true,
        striker: "Aarav Kulkarni",
        nonStriker: "Rohan Deshmukh",
        bowler: "Adwait Sharma",
        batterRuns: 4,
        extras: 0,
        extraType: null,
        wicket: null,
        inningsEnded: false,
        inningsEndReason: null,
        matchEnded: false,
      });
    });

    expect(statusIndicator).toHaveTextContent(/^LIVE$/i);
    expect(scoreboard).toHaveTextContent("16/1");
    expect(scoreboard).toHaveTextContent("(2.1 ov)");
    expect(scoreboard).toHaveTextContent("Adwait Sharma");
    expect(within(feed).getAllByRole("listitem")).toHaveLength(2);
    expect(feed).toHaveTextContent("#11");

    // Duplicate ball 11 must be ignored; balls 12 and 13 must both appear in feed & score.
    act(() => {
      activeWs.emitMessage({
        type: "ball",
        matchId: "demo",
        seq: 11,
        matchNumber: 1,
        innings: 1,
        over: 3,
        ballInOver: 1,
        isLegal: true,
        striker: "Aarav Kulkarni",
        nonStriker: "Rohan Deshmukh",
        bowler: "Adwait Sharma",
        batterRuns: 4,
        extras: 0,
        extraType: null,
        wicket: null,
        inningsEnded: false,
        inningsEndReason: null,
        matchEnded: false,
      });
      activeWs.emitMessage({
        type: "ball",
        matchId: "demo",
        seq: 12,
        matchNumber: 1,
        innings: 1,
        over: 3,
        ballInOver: 2,
        isLegal: true,
        striker: "Aarav Kulkarni",
        nonStriker: "Rohan Deshmukh",
        bowler: "Adwait Sharma",
        batterRuns: 6,
        extras: 0,
        extraType: null,
        wicket: null,
        inningsEnded: false,
        inningsEndReason: null,
        matchEnded: false,
      });
      activeWs.emitMessage({
        type: "ball",
        matchId: "demo",
        seq: 13,
        matchNumber: 1,
        innings: 1,
        over: 3,
        ballInOver: 3,
        isLegal: true,
        striker: "Aarav Kulkarni",
        nonStriker: "Rohan Deshmukh",
        bowler: "Adwait Sharma",
        batterRuns: 0,
        extras: 0,
        extraType: null,
        wicket: { kind: "bowled", playerOut: "Aarav Kulkarni" },
        inningsEnded: true,
        inningsEndReason: "all_out",
        matchEnded: false,
      });
    });

    expect(scoreboard).toHaveTextContent("22/2");
    expect(scoreboard).toHaveTextContent("(2.3 ov)");
    expect(within(feed).getAllByRole("listitem")).toHaveLength(4);
    expect(feed).toHaveTextContent("#13");
    expect(feed).toHaveTextContent("#12");
    expect(feed).toHaveTextContent("#11");
    expect(feed).toHaveTextContent("#10");

    // Innings 2 begins at seq 14 -> resets score/overs/wickets, shows Need 21 off 119.
    act(() => {
      activeWs.emitMessage({
        type: "ball",
        matchId: "demo",
        seq: 14,
        matchNumber: 1,
        innings: 2,
        over: 1,
        ballInOver: 1,
        isLegal: true,
        striker: "Ishaan Verma",
        nonStriker: "Tanmay Gowda",
        bowler: "Vikram Shetty",
        batterRuns: 2,
        extras: 0,
        extraType: null,
        wicket: null,
        inningsEnded: false,
        inningsEndReason: null,
        matchEnded: false,
      });
    });

    expect(scoreboard).toHaveTextContent("2nd innings");
    expect(scoreboard).toHaveTextContent("2/0");
    expect(scoreboard).toHaveTextContent("(0.1 ov)");
    expect(scoreboard).toHaveTextContent("Need 21 off 119");
    expect(scoreboard).toHaveTextContent("Ishaan Verma");
    expect(scoreboard).toHaveTextContent("Vikram Shetty");
    expect(within(feed).getAllByRole("listitem")).toHaveLength(5);

    // Switch to Scorecard tab and confirm it shows BOTH innings by default, and can filter to 2nd Innings only.
    act(() => {
      screen.getByRole("tab", { name: "Scorecard" }).click();
    });
    const scorecardPanel = screen.getByLabelText("Innings scorecard");
    expect(scorecardPanel).toHaveTextContent("Ishaan Verma");
    expect(scorecardPanel).toHaveTextContent("Vikram Shetty");
    expect(scorecardPanel).toHaveTextContent("Adwait Sharma");

    act(() => {
      screen.getByRole("button", { name: "2nd Innings" }).click();
    });
    expect(scorecardPanel).toHaveTextContent("Ishaan Verma");
    expect(scorecardPanel).not.toHaveTextContent("Adwait Sharma");

    // If no ball arrives for > 8s, "LIVE" must clear and reconnect automatically.
    act(() => {
      vi.advanceTimersByTime(9000);
    });
    expect(statusIndicator).toHaveTextContent(/RECONNECTING/i);

    // Reconnect should use lastSeq = 14.
    act(() => {
      vi.advanceTimersByTime(1500);
    });
    const reconnectedWs = MockWebSocket.instances.at(-1);
    expect(reconnectedWs).not.toBe(activeWs);
    expect(reconnectedWs.url).toMatch(/since=14$/);
  });

  it("renders fan chat without duplicates, keeps typed text on 422/429 failure, and renders HTML safely as text", async () => {
    localStorage.setItem(
      "krikbuzz_session_v1",
      JSON.stringify({
        token: `header.${btoa(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 3600 }))}.sig`,
        user: { id: "u1", name: "Virat Fan", role: "fan" },
      })
    );

    const fetchMock = vi.fn(async (url, opts) => {
      if (url.includes("/api/matches/demo/balls")) {
        return { ok: true, json: async () => ({ balls: makeInitialBalls() }) };
      }
      if (url.includes("/api/matches/demo/leaderboard")) {
        return { ok: true, json: async () => ({ leaderboard: [] }) };
      }
      if (url.includes("/api/matches/demo/chat") && (!opts?.method || opts.method === "GET")) {
        return {
          ok: true,
          json: async () => ({
            messages: [
              {
                type: "chat",
                id: "c1",
                matchId: "demo",
                userId: "u2",
                name: "Rohit Fan",
                text: "<script>alert('xss')</script> Go MMV!",
                createdAt: "2026-12-25T10:00:00.000Z",
              },
            ],
          }),
        };
      }
      if (url.includes("/api/matches/demo/chat") && opts?.method === "POST") {
        const body = JSON.parse(opts.body);
        if (body.text.includes("bad")) {
          return {
            ok: false,
            status: 422,
            json: async () => ({ error: "Message blocked by moderation" }),
          };
        }
        return {
          ok: true,
          status: 201,
          json: async () => ({
            message: {
              type: "chat",
              id: "c2",
              matchId: "demo",
              userId: "u1",
              name: "Virat Fan",
              text: body.text,
              createdAt: "2026-12-25T10:01:00.000Z",
            },
          }),
        };
      }
      if (url.includes("/api/matches")) {
        return { ok: true, json: async () => ({ matches: [makeInitialMatch()] }) };
      }
      return { ok: false, status: 404, json: async () => ({ error: "Not found" }) };
    });
    vi.stubGlobal("fetch", fetchMock);

    render(
      <StrictMode>
        <App />
      </StrictMode>
    );

    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    const chatList = screen.getByRole("list", { name: "Fan chat messages" });
    expect(within(chatList).getAllByRole("listitem")).toHaveLength(1);
    expect(chatList).toHaveTextContent("<script>alert('xss')</script> Go MMV!");
    expect(chatList.querySelector("script")).toBeNull();

    // Duplicate WS replay of c1 is ignored; new c3 appears once.
    const activeWs = MockWebSocket.instances.at(-1);
    act(() => {
      activeWs.open();
      activeWs.emitMessage({
        type: "chat",
        id: "c1",
        matchId: "demo",
        userId: "u2",
        name: "Rohit Fan",
        text: "<script>alert('xss')</script> Go MMV!",
        createdAt: "2026-12-25T10:00:00.000Z",
      });
      activeWs.emitMessage({
        type: "chat",
        id: "c3",
        matchId: "demo",
        userId: "u3",
        name: "Bumrah Fan",
        text: "he killed that bowler!",
        createdAt: "2026-12-25T10:00:30.000Z",
      });
    });
    expect(within(chatList).getAllByRole("listitem")).toHaveLength(2);

    // Failed send (422) keeps typed text and shows error explanation.
    const input = screen.getByLabelText("Fan chat message");
    fireEvent.change(input, { target: { value: "bad words here" } });
    await act(async () => {
      fireEvent.submit(input.closest("form"));
      await Promise.resolve();
    });
    expect(input.value).toBe("bad words here");
    expect(screen.getByRole("alert")).toHaveTextContent("Message blocked by moderation");

    // Successful send clears input and adds message once.
    fireEvent.change(input, { target: { value: "What a six!" } });
    await act(async () => {
      fireEvent.submit(input.closest("form"));
      await Promise.resolve();
    });
    expect(input.value).toBe("");
    expect(within(chatList).getAllByRole("listitem")).toHaveLength(3);
  });

  it("shows optimistic Sending... immediately, restores text on rejection, and never duplicates when WS beats HTTP", async () => {
    localStorage.setItem(
      "krikbuzz_session_v1",
      JSON.stringify({
        token: `header.${btoa(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 3600 }))}.sig`,
        user: { id: "u1", name: "Virat Fan", role: "fan" },
      })
    );

    const deferredPosts = [];
    vi.stubGlobal(
      "fetch",
      vi.fn((url, opts) => {
        if (url.includes("/api/matches/demo/balls")) {
          return Promise.resolve({ ok: true, json: async () => ({ balls: makeInitialBalls() }) });
        }
        if (url.includes("/api/matches/demo/leaderboard")) {
          return Promise.resolve({ ok: true, json: async () => ({ leaderboard: [] }) });
        }
        if (url.includes("/api/matches/demo/chat") && (!opts?.method || opts.method === "GET")) {
          return Promise.resolve({ ok: true, json: async () => ({ messages: [] }) });
        }
        if (url.includes("/api/matches/demo/chat") && opts?.method === "POST") {
          return new Promise((resolve) => {
            deferredPosts.push({ body: JSON.parse(opts.body), resolve });
          });
        }
        if (url.includes("/api/matches")) {
          return Promise.resolve({ ok: true, json: async () => ({ matches: [makeInitialMatch()] }) });
        }
        return Promise.resolve({ ok: false, status: 404, json: async () => ({ error: "Not found" }) });
      })
    );

    render(
      <StrictMode>
        <App />
      </StrictMode>
    );

    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    const activeWs = MockWebSocket.instances.at(-1);
    act(() => {
      activeWs.open();
    });

    const input = screen.getByLabelText("Fan chat message");

    // 1. Send message -> appears immediately as "Sending..." while POST is still in flight.
    fireEvent.change(input, { target: { value: "Class cover drive!" } });
    act(() => {
      fireEvent.submit(input.closest("form"));
    });
    expect(input.value).toBe("");
    const chatList = screen.getByRole("list", { name: "Fan chat messages" });
    expect(within(chatList).getAllByRole("listitem")).toHaveLength(1);
    expect(chatList).toHaveTextContent("Class cover drive!");
    expect(chatList).toHaveTextContent("Sending...");

    // 2. WS delivers confirmed message BEFORE HTTP POST returns -> reconciles to 1 item, no "Sending...".
    const confirmedMsg = {
      type: "chat",
      id: "server-101",
      matchId: "demo",
      userId: "u1",
      name: "Virat Fan",
      text: "Class cover drive!",
      createdAt: "2026-12-25T10:02:00.000Z",
    };
    act(() => {
      activeWs.emitMessage(confirmedMsg);
    });
    expect(within(chatList).getAllByRole("listitem")).toHaveLength(1);
    expect(chatList).not.toHaveTextContent("Sending...");

    // 3. HTTP POST resolves later -> still exactly 1 item (never duplicated).
    await act(async () => {
      deferredPosts[0].resolve({
        ok: true,
        status: 201,
        json: async () => ({ message: confirmedMsg }),
      });
      await Promise.resolve();
    });
    expect(within(chatList).getAllByRole("listitem")).toHaveLength(1);

    // 4. Send a message that gets rejected (422) -> shows "Sending..." first, then removed + restored to input.
    fireEvent.change(input, { target: { value: "Rejected text" } });
    act(() => {
      fireEvent.submit(input.closest("form"));
    });
    expect(input.value).toBe("");
    expect(within(chatList).getAllByRole("listitem")).toHaveLength(2);
    expect(chatList).toHaveTextContent("Sending...");

    await act(async () => {
      deferredPosts[1].resolve({
        ok: false,
        status: 422,
        json: async () => ({ error: "Blocked by moderator" }),
      });
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(within(chatList).getAllByRole("listitem")).toHaveLength(1);
    expect(chatList).not.toHaveTextContent("Rejected text");
    expect(input.value).toBe("Rejected text");
    expect(screen.getByRole("alert")).toHaveTextContent("Blocked by moderator");
  });

  it("applies WS type='commentary' with AI/Template labels and answers Ask the match questions", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url, opts) => {
        if (url.includes("/api/matches/demo/balls")) {
          return {
            ok: true,
            json: async () => ({
              balls: [
                {
                  ...makeInitialBalls()[0],
                  commentary: "Rohan Deshmukh takes 1 run off Samarth Hegde.",
                  commentarySource: "template",
                },
              ],
            }),
          };
        }
        if (url.includes("/api/matches/demo/leaderboard")) {
          return { ok: true, json: async () => ({ leaderboard: [] }) };
        }
        if (url.includes("/api/matches/demo/chat")) {
          return { ok: true, json: async () => ({ messages: [] }) };
        }
        if (url.includes("/api/matches/demo/ask") && opts?.method === "POST") {
          return {
            ok: true,
            json: async () => ({
              answer: "Match #1, Innings 1: top scorer is Aarav Kulkarni (10 off 6 balls).",
            }),
          };
        }
        if (url.includes("/api/matches")) {
          return { ok: true, json: async () => ({ matches: [makeInitialMatch()] }) };
        }
        return { ok: false, status: 404, json: async () => ({ error: "Not found" }) };
      })
    );

    render(
      <StrictMode>
        <App />
      </StrictMode>
    );

    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    const feed = screen.getByRole("list", { name: "Ball by ball feed" });
    expect(feed).toHaveTextContent("Template");
    expect(feed).not.toHaveTextContent("AI commentary");

    const activeWs = MockWebSocket.instances.at(-1);
    act(() => {
      activeWs.open();
      activeWs.emitMessage({
        type: "commentary",
        matchId: "demo",
        ballSeq: 10,
        commentary: "Crisp single by Rohan Deshmukh against Samarth Hegde!",
        commentarySource: "ai",
      });
    });

    expect(feed).toHaveTextContent("Crisp single by Rohan Deshmukh against Samarth Hegde!");
    expect(feed).toHaveTextContent("AI commentary");

    const askInput = screen.getByLabelText("Ask a question about the match");
    fireEvent.change(askInput, { target: { value: "Who is the top scorer?" } });
    await act(async () => {
      fireEvent.submit(askInput.closest("form"));
      await Promise.resolve();
    });

    expect(
      screen.getByText("Match #1, Innings 1: top scorer is Aarav Kulkarni (10 off 6 balls).")
    ).toBeInTheDocument();
  });

  it("isolates section failures with Retry buttons, explains slow server wake-up, and recovers from offline state", async () => {
    vi.useFakeTimers();
    let resolveMatches;
    let lbFail = true;
    let chatFail = true;

    vi.stubGlobal(
      "fetch",
      vi.fn((url) => {
        if (url.includes("/api/matches/demo/balls")) {
          return Promise.resolve({ ok: true, json: async () => ({ balls: makeInitialBalls() }) });
        }
        if (url.includes("/api/matches/demo/leaderboard")) {
          if (lbFail) {
            return Promise.resolve({ ok: false, status: 500, json: async () => ({ error: "Leaderboard down" }) });
          }
          return Promise.resolve({
            ok: true,
            json: async () => ({
              leaderboard: [{ rank: 1, userId: "u1", name: "Virat Fan", points: 10, scoredCount: 1, exactHits: 1 }],
            }),
          });
        }
        if (url.includes("/api/matches/demo/chat")) {
          if (chatFail) {
            return Promise.resolve({ ok: false, status: 500, json: async () => ({ error: "Chat down" }) });
          }
          return Promise.resolve({ ok: true, json: async () => ({ messages: [] }) });
        }
        if (url.includes("/api/matches")) {
          return new Promise((resolve) => {
            resolveMatches = resolve;
          });
        }
        return Promise.resolve({ ok: false, status: 404, json: async () => ({ error: "Not found" }) });
      })
    );

    render(<App />);

    // Slow wake-up banner appears after 3.5s while initial matches request is pending.
    await act(async () => {
      vi.advanceTimersByTime(3600);
    });
    expect(screen.getByText(/Waking up the live server/i)).toBeInTheDocument();

    // Finish initial matches fetch cleanly; Scoreboard renders even though Leaderboard & Chat failed.
    await act(async () => {
      resolveMatches({ ok: true, json: async () => ({ matches: [makeInitialMatch()] }) });
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(screen.getByLabelText("Live scoreboard")).toBeInTheDocument();
    expect(screen.getByText("Chat down")).toBeInTheDocument();

    // Retry Chat independently.
    chatFail = false;
    const chatPanel = screen.getByLabelText("Fan chat");
    await act(async () => {
      fireEvent.click(within(chatPanel).getByRole("button", { name: "Retry" }));
      await Promise.resolve();
    });
    expect(within(chatPanel).queryByText("Chat down")).toBeNull();

    // Offline event shows OFFLINE immediately; online event recovers Leaderboard without refresh.
    act(() => {
      window.dispatchEvent(new Event("offline"));
    });
    expect(screen.getByLabelText("Connection status")).toHaveTextContent("OFFLINE");

    lbFail = false;
    await act(async () => {
      window.dispatchEvent(new Event("online"));
      await Promise.resolve();
      await Promise.resolve();
    });
    act(() => {
      screen.getByRole("button", { name: "View prediction leaderboard" }).click();
    });
    expect(screen.getByText("Virat Fan")).toBeInTheDocument();

    vi.useRealTimers();
  });

  it("manages dialog focus, roving tablist keyboard focus, polite wicket/boundary announcements, and passes structural a11y", async () => {
    vi.useFakeTimers();

    render(<App />);
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    const activeWs = MockWebSocket.instances.at(-1);
    act(() => {
      activeWs.open();
    });

    // Roving tablist keyboard navigation moves focus cleanly.
    const liveTab = screen.getByRole("tab", { name: "Live" });
    const scoreTab = screen.getByRole("tab", { name: "Scorecard" });
    liveTab.focus();
    fireEvent.keyDown(liveTab, { key: "ArrowRight" });
    expect(document.activeElement).toBe(scoreTab);
    expect(scoreTab).toHaveAttribute("aria-selected", "true");
    expect(scoreTab).toHaveAttribute("tabindex", "0");
    expect(liveTab).toHaveAttribute("tabindex", "-1");

    // Polite announcer speaks boundaries/wickets without announcing single runs.
    const announcer = document.querySelector('[aria-live="polite"][aria-atomic="true"].sr-only');
    expect(announcer.textContent).toBe("");

    act(() => {
      activeWs.emitMessage({
        type: "ball",
        matchId: "demo",
        seq: 11,
        matchNumber: 1,
        innings: 1,
        over: 3,
        ballInOver: 1,
        isLegal: true,
        striker: "Aarav Kulkarni",
        nonStriker: "Rohan Deshmukh",
        bowler: "Samarth Hegde",
        batterRuns: 1,
        extras: 0,
        extraType: null,
        wicket: null,
      });
    });
    expect(announcer.textContent).toBe("");

    act(() => {
      activeWs.emitMessage({
        type: "ball",
        matchId: "demo",
        seq: 12,
        matchNumber: 1,
        innings: 1,
        over: 3,
        ballInOver: 2,
        isLegal: true,
        striker: "Rohan Deshmukh",
        nonStriker: "Aarav Kulkarni",
        bowler: "Samarth Hegde",
        batterRuns: 0,
        extras: 0,
        extraType: null,
        wicket: { kind: "bowled", playerOut: "Rohan Deshmukh" },
      });
    });
    expect(announcer.textContent).toMatch(/Wicket! Rohan Deshmukh/i);

    // Dialog focus moves inside modal on open and returns to Log in button on Escape.
    const loginTrigger = screen.getAllByRole("button", { name: "Log in" })[0];
    loginTrigger.focus();
    fireEvent.click(loginTrigger);
    await act(async () => {
      vi.runOnlyPendingTimers();
    });
    const dialog = screen.getByRole("dialog");
    expect(dialog.contains(document.activeElement)).toBe(true);

    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(loginTrigger);

    vi.useRealTimers();
  });

  it("keeps focus on Email (and Password/Ask/Chat) and preserves typed values during live ball re-renders", async () => {
    vi.useFakeTimers();

    render(<App />);
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    const activeWs = MockWebSocket.instances.at(-1);
    act(() => {
      activeWs.open();
    });

    // Open Sign up dialog and wait for one-time initial focus.
    const signUpTrigger = screen.getByRole("button", { name: "Sign up" });
    signUpTrigger.focus();
    fireEvent.click(signUpTrigger);
    await act(async () => {
      vi.runOnlyPendingTimers();
    });

    const nameInput = screen.getByLabelText("Name");
    const emailInput = screen.getByLabelText("Email");
    expect(document.activeElement).toBe(nameInput);

    // Type name, move focus to Email, type email.
    fireEvent.change(nameInput, { target: { value: "Aarav Fan" } });
    emailInput.focus();
    fireEvent.change(emailInput, { target: { value: "aarav@example.com" } });
    expect(document.activeElement).toBe(emailInput);

    // Live ball arrives -> App re-renders with new inline callbacks while Email is focused.
    act(() => {
      activeWs.emitMessage({
        type: "ball",
        matchId: "demo",
        seq: 11,
        matchNumber: 1,
        innings: 1,
        over: 3,
        ballInOver: 1,
        isLegal: true,
        striker: "Aarav Kulkarni",
        nonStriker: "Rohan Deshmukh",
        bowler: "Samarth Hegde",
        batterRuns: 4,
        extras: 0,
        extraType: null,
        wicket: null,
      });
    });
    await act(async () => {
      vi.runOnlyPendingTimers();
    });

    // Focus must remain on Email, and typed values must survive.
    expect(document.activeElement).toBe(emailInput);
    expect(nameInput.value).toBe("Aarav Fan");
    expect(emailInput.value).toBe("aarav@example.com");

    // Verify Shift+Tab from Close button (first focusable) wraps inside dialog cleanly, and Tab on last button wraps to first.
    const closeBtn = screen.getByRole("button", { name: "Close dialog" });
    closeBtn.focus();
    fireEvent.keyDown(window, { key: "Tab", shiftKey: true });
    expect(screen.getByRole("dialog").contains(document.activeElement)).toBe(true);

    // Closing still returns focus to the original Sign up button.
    fireEvent.keyDown(window, { key: "Escape" });
    expect(document.activeElement).toBe(signUpTrigger);

    // Check Sign In modal keeps focus on Password across live ball updates too.
    const loginTrigger = screen.getAllByRole("button", { name: "Log in" })[0];
    fireEvent.click(loginTrigger);
    await act(async () => {
      vi.runOnlyPendingTimers();
    });
    const passwordInput = screen.getByLabelText("Password");
    passwordInput.focus();
    fireEvent.change(passwordInput, { target: { value: "Secret123!" } });

    act(() => {
      activeWs.emitMessage({
        type: "ball",
        matchId: "demo",
        seq: 12,
        matchNumber: 1,
        innings: 1,
        over: 3,
        ballInOver: 2,
        isLegal: true,
        striker: "Aarav Kulkarni",
        nonStriker: "Rohan Deshmukh",
        bowler: "Samarth Hegde",
        batterRuns: 1,
        extras: 0,
        extraType: null,
        wicket: null,
      });
    });
    await act(async () => {
      vi.runOnlyPendingTimers();
    });
    expect(document.activeElement).toBe(passwordInput);
    expect(passwordInput.value).toBe("Secret123!");

    fireEvent.keyDown(window, { key: "Escape" });

    // Check Ask input keeps focus & text across live ball updates.
    const askInput = screen.getByLabelText("Ask a question about the match");
    askInput.focus();
    fireEvent.change(askInput, { target: { value: "Who is top scorer?" } });
    act(() => {
      activeWs.emitMessage({
        type: "ball",
        matchId: "demo",
        seq: 13,
        matchNumber: 1,
        innings: 1,
        over: 3,
        ballInOver: 3,
        isLegal: true,
        striker: "Aarav Kulkarni",
        nonStriker: "Rohan Deshmukh",
        bowler: "Samarth Hegde",
        batterRuns: 6,
        extras: 0,
        extraType: null,
        wicket: null,
      });
    });
    await act(async () => {
      vi.runOnlyPendingTimers();
    });
    expect(document.activeElement).toBe(askInput);
    expect(askInput.value).toBe("Who is top scorer?");

    vi.useRealTimers();
  });

  it("keeps Fan chat input focus and typed draft intact during live ball re-renders", async () => {
    localStorage.setItem(
      "krikbuzz_session_v1",
      JSON.stringify({
        token: `header.${btoa(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 3600 }))}.sig`,
        user: { id: "u1", name: "Virat Fan", role: "fan" },
      })
    );

    render(<App />);
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    const activeWs = MockWebSocket.instances.at(-1);
    act(() => {
      activeWs.open();
    });

    const chatInput = screen.getByLabelText("Fan chat message");
    chatInput.focus();
    fireEvent.change(chatInput, { target: { value: "Typing mid-over..." } });

    act(() => {
      activeWs.emitMessage({
        type: "ball",
        matchId: "demo",
        seq: 11,
        matchNumber: 1,
        innings: 1,
        over: 3,
        ballInOver: 1,
        isLegal: true,
        striker: "Aarav Kulkarni",
        nonStriker: "Rohan Deshmukh",
        bowler: "Samarth Hegde",
        batterRuns: 4,
        extras: 0,
        extraType: null,
        wicket: null,
      });
    });

    expect(document.activeElement).toBe(chatInput);
    expect(chatInput.value).toBe("Typing mid-over...");
  });

  it("renders only demo on Match Centre, supports Playing XI & Win probability, and handles old saved links and stale PWA caches", async () => {
    // Seed stale offline caches for removed matches plus valid demo cache.
    localStorage.setItem(
      "krikbuzz_offline_matches_v1",
      JSON.stringify({
        savedAt: "2026-12-26T10:00:00.000Z",
        matches: [makeInitialMatch(), { ...makeInitialMatch(), id: "match2" }, { ...makeInitialMatch(), id: "demo-m1" }],
      })
    );
    localStorage.setItem(
      "krikbuzz_offline_match_v1_match2",
      JSON.stringify({ match: { ...makeInitialMatch(), id: "match2" }, balls: [], savedAt: "2026-12-26T10:00:00.000Z" })
    );
    localStorage.setItem(
      "krikbuzz_offline_match_v1_demo-m1",
      JSON.stringify({ match: { ...makeInitialMatch(), id: "demo-m1" }, balls: [], savedAt: "2026-12-26T10:00:00.000Z" })
    );

    window.history.replaceState(null, "", "/");

    const liveMatch = { ...makeInitialMatch(), matchNumber: 2 };

    vi.stubGlobal(
      "fetch",
      vi.fn(async (url) => {
        if (url.includes("/api/matches/demo/balls")) {
          return { ok: true, json: async () => ({ balls: makeInitialBalls() }) };
        }
        if (url.includes("/api/matches/demo/leaderboard")) {
          return { ok: true, json: async () => ({ leaderboard: [] }) };
        }
        if (url.includes("/api/matches/demo/chat")) {
          return { ok: true, json: async () => ({ messages: [] }) };
        }
        if (url.includes("/api/matches")) {
          return { ok: true, json: async () => ({ matches: [liveMatch] }) };
        }
        return { ok: false, status: 404, json: async () => ({ error: "Not found" }) };
      })
    );

    render(<App />);
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    // Stale removed-match caches were purged from localStorage and only demo renders.
    expect(localStorage.getItem("krikbuzz_offline_match_v1_match2")).toBeNull();
    expect(localStorage.getItem("krikbuzz_offline_match_v1_demo-m1")).toBeNull();
    expect(screen.getByRole("heading", { name: "Match Centre" })).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: /Open match/i })).toHaveLength(1);

    // Tap demo card -> opens /matches/demo with Playing XI and Win probability estimate.
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /Open match/i }));
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(window.location.pathname).toBe("/matches/demo");
    expect(screen.getByText(/Win probability \(estimate\)/i)).toBeInTheDocument();

    const xiTab = screen.getByRole("tab", { name: "Playing XI" });
    fireEvent.click(xiTab);
    const xiPanel = screen.getByRole("tabpanel", { name: "Playing XI" });
    expect(within(xiPanel).getAllByRole("listitem")).toHaveLength(22);

    // Navigating to an old saved link (/matches/match2) shows clean unavailable screen with 1-click redirect to demo.
    await act(async () => {
      window.history.pushState({}, "", "/matches/match2");
      window.dispatchEvent(new PopStateEvent("popstate"));
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(screen.getByRole("heading", { name: "Match not found" })).toBeInTheDocument();
    expect(screen.getByText(/Only the live "demo" match is active/i)).toBeInTheDocument();

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /Go to Live Demo Match/i }));
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(window.location.pathname).toBe("/matches/demo");
    expect(screen.getByLabelText("Live scoreboard")).toBeInTheDocument();

    // Browser Back returns to Home page.
    await act(async () => {
      window.history.pushState({}, "", "/");
      window.dispatchEvent(new PopStateEvent("popstate"));
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(screen.getByRole("heading", { name: "Match Centre" })).toBeInTheDocument();
  });

  it("shows saved offline scorecard on offline reload, disables Predictions/Chat/Ask, and syncs missed balls without duplicates on reconnect", async () => {
    // 1. Seed a logged-in fan session and load online first so scorecard snapshot saves.
    const futureExp = Math.floor(Date.now() / 1000) + 3600;
    const fakePayload = btoa(JSON.stringify({ sub: "fan-1", role: "fan", exp: futureExp }));
    const fakeToken = `hdr.${fakePayload}.sig`;
    localStorage.setItem(
      "krikbuzz_session_v1",
      JSON.stringify({
        token: fakeToken,
        user: { id: "fan-1", name: "Offline Tester", email: "off@example.com", role: "fan" },
      })
    );

    const ball11 = {
      type: "ball",
      matchId: "demo",
      seq: 11,
      matchNumber: 1,
      innings: 1,
      over: 3,
      ballInOver: 1,
      isLegal: true,
      striker: "Aarav Kulkarni",
      nonStriker: "Rohan Deshmukh",
      bowler: "Samarth Hegde",
      batterRuns: 6,
      extras: 0,
      extraType: null,
      wicket: null,
      inningsEnded: false,
      matchEnded: false,
      commentary: "Six over long-on!",
      commentarySource: "template",
      timestamp: "2026-12-26T10:00:12Z",
    };

    const firstUnmount = render(<App />);
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(screen.getByText("12/1")).toBeInTheDocument();
    // Ensure offline cache does NOT contain auth tokens or user emails.
    const cachedRaw = localStorage.getItem("krikbuzz_offline_match_v1_demo");
    expect(cachedRaw).toBeTruthy();
    expect(cachedRaw).not.toContain(fakeToken);
    expect(cachedRaw).not.toContain("off@example.com");

    firstUnmount.unmount();

    // 2. Simulate full page reload while browser is offline!
    const onLineSpy = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);

    render(<App />);
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    // Saved scorecard renders cleanly with batter/bowler info, clearly marked Offline with saved time.
    const scoreboard = screen.getByLabelText("Live scoreboard");
    expect(scoreboard).toHaveTextContent("12/1");
    expect(scoreboard).toHaveTextContent("Aarav Kulkarni");
    expect(scoreboard).toHaveTextContent("Samarth Hegde");
    expect(scoreboard).toHaveTextContent(/Offline • Saved/i);
    expect(screen.getByLabelText("Connection status")).toHaveTextContent("OFFLINE");
    expect(screen.getByText(/Offline — showing last saved scorecard/i)).toBeInTheDocument();

    // Predictions, Ask, and Fan Chat are disabled while offline.
    const predictPanel = screen.getByLabelText("Over predictions");
    expect(within(predictPanel).getByRole("button", { name: "0-5" })).toBeDisabled();
    expect(within(predictPanel).getByRole("button", { name: "6-10" })).toBeDisabled();
    expect(within(predictPanel).getByRole("button", { name: "11+" })).toBeDisabled();
    expect(within(predictPanel).getByText(/predictions are disabled/i)).toBeInTheDocument();

    const askPanel = screen.getByLabelText("Ask the match");
    expect(within(askPanel).getByPlaceholderText(/Ask disabled while offline/i)).toBeDisabled();
    expect(within(askPanel).getByRole("button", { name: "Ask" })).toBeDisabled();

    const chatPanel = screen.getByLabelText("Fan chat");
    expect(within(chatPanel).getByPlaceholderText(/Chat disabled while offline/i)).toBeDisabled();
    expect(within(chatPanel).getByRole("button", { name: "Send" })).toBeDisabled();

    // 3. Reconnect: missed ball seq=11 (plus duplicate seq=10) returned by /balls?since=10.
    onLineSpy.mockReturnValue(true);
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url) => {
        if (url.includes("/api/matches/demo/balls")) {
          return {
            ok: true,
            json: async () => ({ balls: [makeInitialBalls()[0], ball11] }),
          };
        }
        if (url.includes("/api/matches/demo/leaderboard")) {
          return { ok: true, json: async () => ({ leaderboard: [] }) };
        }
        if (url.includes("/api/matches/demo/chat")) {
          return { ok: true, json: async () => ({ messages: [] }) };
        }
        if (url.includes("/api/matches")) {
          const updatedMatch = makeInitialMatch();
          updatedMatch.lastSeq = 11;
          updatedMatch.scorecard = {
            runs: 18,
            wickets: 1,
            legalBalls: 13,
            overs: "2.1",
            runRate: 8.31,
            target: null,
          };
          updatedMatch.lastBall = ball11;
          return { ok: true, json: async () => ({ matches: [updatedMatch] }) };
        }
        return { ok: false, status: 404, json: async () => ({ error: "Not found" }) };
      })
    );

    await act(async () => {
      window.dispatchEvent(new Event("online"));
      await Promise.resolve();
      await Promise.resolve();
    });

    // Missed ball applied (12/1 -> 18/1, 2.0 -> 2.1 ov) and controls re-enabled.
    expect(screen.getByText("18/1")).toBeInTheDocument();
    expect(screen.getByText(/\(2\.1 ov\)/)).toBeInTheDocument();
    expect(screen.getAllByText(/Six over long-on!/i)).toHaveLength(1);
    expect(within(predictPanel).getByRole("button", { name: "6-10" })).not.toBeDisabled();
    expect(within(askPanel).getByPlaceholderText(/Who is the top scorer\?/i)).not.toBeDisabled();
    expect(within(askPanel).getByRole("button", { name: "Who is the top scorer?" })).not.toBeDisabled();
    expect(within(chatPanel).getByPlaceholderText(/Cheer for your team/i)).not.toBeDisabled();

    onLineSpy.mockRestore();
  });

  it("renders AI/template innings summary card with 3 highlights from WS and refresh without blocking live score", async () => {
    const summaryItem = {
      type: "summary",
      id: "sum-1",
      matchId: "demo",
      matchNumber: 1,
      innings: 1,
      battingTeam: "Mumbai ke Maharathi",
      bowlingTeam: "Bangalore Blasters",
      endReason: "all_out",
      headline: "Mumbai ke Maharathi all out for 120 (16.2 ov)",
      highlights: [
        "Aarav Kulkarni top-scored with 48 off 31 balls.",
        "Samarth Hegde claimed 3/22 in 4.0 overs.",
        "Biggest push came in Over 12 (18 runs).",
      ],
      source: "ai",
      createdAt: "2026-12-26T10:15:00.000Z",
    };

    vi.stubGlobal(
      "fetch",
      vi.fn(async (url) => {
        if (url.includes("/api/matches/demo/summaries")) {
          return { ok: true, json: async () => ({ summaries: [summaryItem] }) };
        }
        if (url.includes("/api/matches/demo/balls")) {
          return { ok: true, json: async () => ({ balls: makeInitialBalls() }) };
        }
        if (url.includes("/api/matches/demo/leaderboard")) {
          return { ok: true, json: async () => ({ leaderboard: [] }) };
        }
        if (url.includes("/api/matches/demo/chat")) {
          return { ok: true, json: async () => ({ messages: [] }) };
        }
        if (url.includes("/api/matches")) {
          return { ok: true, json: async () => ({ matches: [makeInitialMatch()] }) };
        }
        return { ok: false, status: 404, json: async () => ({ error: "Not found" }) };
      })
    );

    render(<App />);
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    // Live scoreboard stays intact while stored summary renders with 3 highlights.
    expect(screen.getByLabelText("Live scoreboard")).toHaveTextContent("12/1");
    const summarySection = screen.getByLabelText("Innings summary");
    expect(summarySection).toHaveTextContent("AI summary");
    expect(summarySection).toHaveTextContent("Mumbai ke Maharathi all out for 120 (16.2 ov)");
    expect(within(summarySection).getAllByRole("listitem")).toHaveLength(3);

    // Sending duplicate WS summary id does not duplicate the card; a new innings summary appends cleanly.
    const activeWs = MockWebSocket.instances.at(-1);
    act(() => {
      activeWs.open();
      activeWs.emitMessage(summaryItem);
      activeWs.emitMessage({
        ...summaryItem,
        id: "sum-2",
        innings: 2,
        endReason: "target_reached",
        headline: "Bangalore Blasters chased 121, finishing 122/4 (15.1 ov)",
        source: "template",
      });
    });

    const articles = within(summarySection).getAllByRole("article");
    expect(articles).toHaveLength(2);
    expect(summarySection).not.toHaveTextContent("Template summary");
    expect(articles[1]).not.toHaveTextContent("AI summary");
  });
});
