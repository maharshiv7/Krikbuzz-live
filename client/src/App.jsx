import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react";
import { AuthModal } from "./components/AuthModal.jsx";
import { BallFeed } from "./components/BallFeed.jsx";
import { LeaderboardPanel } from "./components/LeaderboardPanel.jsx";
import { PredictionPanel } from "./components/PredictionPanel.jsx";
import { ScoreboardCard } from "./components/ScoreboardCard.jsx";
import {
  fetchBalls,
  fetchLeaderboard,
  fetchMatches,
  placePrediction,
  simulateBall,
} from "./lib/api.js";
import {
  clearSession,
  loadSession,
  loadUserPredictions,
  saveSession,
  saveUserPredictions,
} from "./lib/auth.js";
import {
  evaluatePredictionFromBalls,
  getOpenTarget,
  matchReducer,
} from "./lib/matchState.js";
import { useMatchSocket } from "./lib/useMatchSocket.js";

const MATCH_ID = "demo";

export default function App() {
  const initialSession = useMemo(() => loadSession(), []);
  const [token, setToken] = useState(initialSession.token);
  const [user, setUser] = useState(initialSession.user);
  const [sessionNotice, setSessionNotice] = useState(
    initialSession.expired ? "Your previous session expired. Please log in again." : ""
  );

  const [authModalOpen, setAuthModalOpen] = useState(false);
  const [authMode, setAuthMode] = useState("login");

  const [matchState, dispatchMatch] = useReducer(matchReducer, {
    match: null,
    balls: [],
  });
  const { match, balls } = matchState;
  const [leaderboard, setLeaderboard] = useState([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");

  const [activeTab, setActiveTab] = useState("balls");
  const [predictionsByKey, setPredictionsByKey] = useState(() =>
    loadUserPredictions(initialSession.user?.id)
  );
  const [submittingBucket, setSubmittingBucket] = useState(null);
  const [predictionError, setPredictionError] = useState("");

  const [simulating, setSimulating] = useState(false);
  const [simulateError, setSimulateError] = useState("");

  const lastSeqRef = useRef(0);

  const handleSessionExpired = useCallback(() => {
    clearSession();
    setToken(null);
    setUser(null);
    setSessionNotice("Your session expired. Please log in again.");
    setAuthMode("login");
    setAuthModalOpen(true);
  }, []);

  const loadInitialData = useCallback(async () => {
    setLoading(true);
    setLoadError("");
    try {
      const [matchesData, ballsData, lbData] = await Promise.all([
        fetchMatches(),
        fetchBalls(MATCH_ID, 0),
        fetchLeaderboard(MATCH_ID),
      ]);

      const demoMatch =
        matchesData.matches?.find((m) => m.id === MATCH_ID) ||
        matchesData.matches?.[0] ||
        null;
      const orderedBalls = [...(ballsData.balls || [])].sort((a, b) => b.seq - a.seq);

      lastSeqRef.current = Math.max(
        demoMatch?.lastSeq ?? 0,
        orderedBalls[0]?.seq ?? 0
      );
      dispatchMatch({ type: "INIT_MATCH", match: demoMatch, balls: orderedBalls });
      setLeaderboard(lbData.leaderboard || []);
    } catch (err) {
      setLoadError(err.message || "Could not load live match data");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadInitialData();
  }, [loadInitialData]);

  const handleBall = useCallback((ball) => {
    if (typeof ball?.seq === "number" && ball.seq > (lastSeqRef.current ?? 0)) {
      lastSeqRef.current = ball.seq;
    }
    dispatchMatch({ type: "APPLY_BALL", ball });
  }, []);

  // Re-evaluate pending client predictions as balls arrive.
  useEffect(() => {
    if (!user?.id || balls.length === 0) {
      return;
    }
    setPredictionsByKey((prev) => {
      let changed = false;
      const next = {};
      for (const [key, pred] of Object.entries(prev)) {
        const updated = evaluatePredictionFromBalls(pred, balls);
        next[key] = updated;
        if (updated !== pred) {
          changed = true;
        }
      }
      if (changed) {
        saveUserPredictions(user.id, next);
        return next;
      }
      return prev;
    });
  }, [balls, user?.id]);

  const wsStatus = useMatchSocket({
    matchId: MATCH_ID,
    enabled: !loading && !loadError && Boolean(match),
    lastSeqRef,
    onBall: handleBall,
    onLeaderboard: useCallback((nextLeaderboard) => {
      setLeaderboard(nextLeaderboard);
    }, []),
  });

  const openTarget = useMemo(() => getOpenTarget(match), [match]);

  function handleAuthSuccess(result) {
    saveSession({ token: result.token, user: result.user });
    setToken(result.token);
    setUser(result.user);
    setPredictionsByKey(loadUserPredictions(result.user.id));
    setSessionNotice("");
    setPredictionError("");
  }

  function handleLogout() {
    clearSession();
    setToken(null);
    setUser(null);
    setPredictionsByKey({});
    setPredictionError("");
    setSimulateError("");
  }

  async function handlePredict(target, bucket) {
    if (!token) {
      setAuthMode("login");
      setAuthModalOpen(true);
      return;
    }

    setSubmittingBucket(bucket);
    setPredictionError("");
    try {
      const res = await placePrediction(
        MATCH_ID,
        { innings: target.innings, over: target.over, bucket },
        token,
        handleSessionExpired
      );
      const pred = res.prediction;
      const key = `${pred.matchNumber}:${pred.innings}:${pred.over}`;
      setPredictionsByKey((prev) => {
        const next = { ...prev, [key]: pred };
        saveUserPredictions(user.id, next);
        return next;
      });
    } catch (err) {
      setPredictionError(err.message || "Could not submit prediction");
    } finally {
      setSubmittingBucket(null);
    }
  }

  async function handleSimulate() {
    if (!token) {
      return;
    }
    setSimulating(true);
    setSimulateError("");
    try {
      const res = await simulateBall(MATCH_ID, token, handleSessionExpired);
      if (res?.ball) {
        handleBall(res.ball);
      }
    } catch (err) {
      setSimulateError(err.message || "Failed to bowl ball");
    } finally {
      setSimulating(false);
    }
  }

  function handleTabKeyDown(event) {
    if (event.key === "ArrowRight" || event.key === "ArrowLeft") {
      event.preventDefault();
      setActiveTab((prev) => (prev === "balls" ? "leaderboard" : "balls"));
    }
  }

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100">
      <header className="sticky top-0 z-30 border-b border-slate-800/80 bg-slate-950/90 backdrop-blur">
        <div className="mx-auto flex max-w-xl items-center justify-between gap-2 px-4 py-3">
          <div className="flex items-center gap-2.5">
            <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-emerald-500 text-sm font-black text-slate-950">
              K
            </span>
            <div>
              <h1 className="text-sm font-bold leading-tight text-white">
                Krikbuzz Live
              </h1>
              <p
                aria-live="polite"
                className="flex items-center gap-1.5 text-[11px] text-slate-400"
              >
                <span
                  className={`inline-block h-2 w-2 rounded-full ${
                    wsStatus === "live"
                      ? "bg-emerald-400"
                      : wsStatus === "reconnecting"
                        ? "bg-amber-400 animate-pulse"
                        : "bg-slate-500"
                  }`}
                />
                {wsStatus === "live"
                  ? "Live"
                  : wsStatus === "connected"
                    ? "Waiting for ball…"
                    : wsStatus === "reconnecting"
                      ? "Reconnecting…"
                      : "Connecting…"}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            {user ? (
              <>
                <span className="max-w-[110px] truncate rounded-lg bg-slate-900 px-2.5 py-1 text-xs font-medium text-slate-200">
                  {user.name}
                  {user.role === "admin" ? " (Admin)" : ""}
                </span>
                <button
                  type="button"
                  onClick={handleLogout}
                  className="rounded-lg border border-slate-700 px-2.5 py-1.5 text-xs font-medium text-slate-300 hover:bg-slate-800 hover:text-white"
                >
                  Log out
                </button>
              </>
            ) : (
              <>
                <button
                  type="button"
                  onClick={() => {
                    setAuthMode("login");
                    setAuthModalOpen(true);
                  }}
                  className="rounded-lg border border-slate-700 px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-800"
                >
                  Log in
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setAuthMode("signup");
                    setAuthModalOpen(true);
                  }}
                  className="rounded-lg bg-emerald-500 px-3 py-1.5 text-xs font-semibold text-slate-950 hover:bg-emerald-400"
                >
                  Sign up
                </button>
              </>
            )}
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-xl space-y-4 px-4 py-4 pb-12">
        {sessionNotice && (
          <div
            role="alert"
            className="flex items-center justify-between gap-2 rounded-xl border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-200"
          >
            <span>{sessionNotice}</span>
            <button
              type="button"
              onClick={() => setSessionNotice("")}
              aria-label="Dismiss notice"
              className="text-amber-300 hover:text-white"
            >
              ✕
            </button>
          </div>
        )}

        {wsStatus === "reconnecting" && !loading && (
          <div
            role="status"
            aria-live="polite"
            className="rounded-xl border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-200"
          >
            Connection lost. Reconnecting from ball #{lastSeqRef.current}…
          </div>
        )}

        {loading ? (
          <div className="space-y-4" aria-busy="true" aria-label="Loading match">
            <div className="h-44 animate-pulse rounded-2xl bg-slate-900" />
            <div className="h-32 animate-pulse rounded-2xl bg-slate-900" />
            <div className="h-48 animate-pulse rounded-2xl bg-slate-900" />
          </div>
        ) : loadError ? (
          <div
            role="alert"
            className="rounded-2xl border border-rose-500/30 bg-rose-500/10 p-5 text-center"
          >
            <p className="text-sm font-medium text-rose-200">{loadError}</p>
            <button
              type="button"
              onClick={loadInitialData}
              className="mt-3 rounded-xl bg-rose-500 px-4 py-2 text-xs font-semibold text-white hover:bg-rose-400"
            >
              Retry
            </button>
          </div>
        ) : (
          <>
            <ScoreboardCard
              match={match}
              user={user}
              onSimulate={handleSimulate}
              simulating={simulating}
              simulateError={simulateError}
            />

            <PredictionPanel
              openTarget={openTarget}
              user={user}
              predictionsByKey={predictionsByKey}
              submittingBucket={submittingBucket}
              error={predictionError}
              onPredict={handlePredict}
              onOpenAuth={() => {
                setAuthMode("login");
                setAuthModalOpen(true);
              }}
            />

            <section aria-label="Match details">
              <div
                role="tablist"
                aria-label="Feed and leaderboard tabs"
                onKeyDown={handleTabKeyDown}
                className="mb-3 grid grid-cols-2 gap-1 rounded-xl border border-slate-800 bg-slate-900 p-1"
              >
                <button
                  id="tab-balls"
                  role="tab"
                  type="button"
                  aria-selected={activeTab === "balls"}
                  aria-controls="panel-balls"
                  onClick={() => setActiveTab("balls")}
                  className={`rounded-lg py-2 text-xs font-semibold transition ${
                    activeTab === "balls"
                      ? "bg-emerald-500 text-slate-950"
                      : "text-slate-300 hover:text-white"
                  }`}
                >
                  Ball-by-Ball
                </button>
                <button
                  id="tab-leaderboard"
                  role="tab"
                  type="button"
                  aria-selected={activeTab === "leaderboard"}
                  aria-controls="panel-leaderboard"
                  onClick={() => setActiveTab("leaderboard")}
                  className={`rounded-lg py-2 text-xs font-semibold transition ${
                    activeTab === "leaderboard"
                      ? "bg-emerald-500 text-slate-950"
                      : "text-slate-300 hover:text-white"
                  }`}
                >
                  Leaderboard ({leaderboard.length})
                </button>
              </div>

              {activeTab === "balls" ? (
                <div id="panel-balls" role="tabpanel" aria-labelledby="tab-balls">
                  <BallFeed balls={balls} />
                </div>
              ) : (
                <div
                  id="panel-leaderboard"
                  role="tabpanel"
                  aria-labelledby="tab-leaderboard"
                >
                  <LeaderboardPanel
                    leaderboard={leaderboard}
                    currentUserId={user?.id}
                  />
                </div>
              )}
            </section>
          </>
        )}
      </main>

      <AuthModal
        isOpen={authModalOpen}
        initialMode={authMode}
        onClose={() => setAuthModalOpen(false)}
        onSuccess={handleAuthSuccess}
      />
    </div>
  );
}
