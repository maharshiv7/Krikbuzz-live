import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react";
import { AskPanel } from "./components/AskPanel.jsx";
import { AuthModal } from "./components/AuthModal.jsx";
import { BallFeed } from "./components/BallFeed.jsx";
import { ChatPanel } from "./components/ChatPanel.jsx";
import { HomePage } from "./components/HomePage.jsx";
import { InningsSummaryCard } from "./components/InningsSummaryCard.jsx";
import { LeaderboardPanel } from "./components/LeaderboardPanel.jsx";
import { PlayingXiPanel } from "./components/PlayingXiPanel.jsx";
import { PredictionPanel } from "./components/PredictionPanel.jsx";
import { ScoreboardCard } from "./components/ScoreboardCard.jsx";
import { ScorecardPanel } from "./components/ScorecardPanel.jsx";
import { WicketAlertsButton } from "./components/WicketAlertsButton.jsx";
import {
  askMatch,
  fetchBalls,
  fetchChatMessages,
  fetchLeaderboard,
  fetchMatches,
  fetchSummaries,
  placePrediction,
  postChatMessage,
  simulateBall,
  subscribeWicketAlerts,
} from "./lib/api.js";
import {
  clearSession,
  loadSession,
  loadUserPredictions,
  saveSession,
  saveUserPredictions,
} from "./lib/auth.js";
import {
  buildScorecardFromBalls,
  evaluatePredictionFromBalls,
  getOpenTarget,
  getTeamsForInnings,
  matchReducer,
} from "./lib/matchState.js";
import {
  ALLOWED_MATCH_ID,
  formatSavedTime,
  loadOfflineMatches,
  loadOfflineMatchSnapshot,
  purgeRemovedMatchCaches,
  saveOfflineMatches,
  saveOfflineMatchSnapshot,
} from "./lib/offlineCache.js";
import {
  disableWicketPush,
  enableWicketPush,
  getExistingPushSubscription,
} from "./lib/pushNotifications.js";
import { useMatchSocket } from "./lib/useMatchSocket.js";

const TABS = ["live", "scorecard", "commentary", "playing-xi", "leaderboard"];
const SLOW_WAKEUP_DELAY_MS = 3500;

function parseRoute(pathname = "/") {
  const matchRoute = pathname.match(/^\/matches\/([^/]+)\/?$/);
  if (matchRoute) {
    return { view: "match", matchId: decodeURIComponent(matchRoute[1]) };
  }
  return { view: "home", matchId: null };
}

function BrandMark() {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 32 32"
      className="h-7 w-7 shrink-0"
      fill="none"
    >
      <circle cx="16" cy="16" r="15" fill="#132954" stroke="#a3e635" strokeWidth="2" />
      <path d="M11 9v14M16 8v15M21 9v14" stroke="#a3e635" strokeWidth="2" strokeLinecap="round" />
      <path d="M9.5 10h13" stroke="#ffffff" strokeWidth="2" strokeLinecap="round" />
    </svg>
  );
}

function buildMilestoneAnnouncement(ball) {
  if (!ball) return "";
  if (ball.wicket) {
    return `Wicket! ${ball.wicket.playerOut} is out (${ball.wicket.kind}) off ${ball.bowler}.`;
  }
  if (ball.batterRuns === 6) {
    return `Six! ${ball.striker} hits ${ball.bowler} for 6 runs.`;
  }
  if (ball.batterRuns === 4) {
    return `Four! ${ball.striker} hits ${ball.bowler} for 4 runs.`;
  }
  return "";
}

export default function App() {
  const initialSession = useMemo(() => loadSession(), []);
  const [token, setToken] = useState(initialSession.token);
  const [user, setUser] = useState(initialSession.user);
  const [sessionNotice, setSessionNotice] = useState(
    initialSession.expired ? "Your previous session expired. Please sign in again." : ""
  );

  const [route, setRoute] = useState(() => parseRoute(window.location.pathname));

  const [authModalOpen, setAuthModalOpen] = useState(false);
  const [authMode, setAuthMode] = useState("login");

  const [homeMatches, setHomeMatches] = useState([]);
  const [homeLoading, setHomeLoading] = useState(false);
  const [homeError, setHomeError] = useState("");

  const [matchState, dispatchMatch] = useReducer(matchReducer, {
    match: null,
    balls: [],
    inningsBalls: [],
    matchBalls: [],
  });
  const { match, balls, inningsBalls, matchBalls } = matchState;

  const [loading, setLoading] = useState(true);
  const [slowWakeup, setSlowWakeup] = useState(false);
  const [loadError, setLoadError] = useState("");

  const [ballsLoading, setBallsLoading] = useState(false);
  const [ballsError, setBallsError] = useState("");

  const [leaderboard, setLeaderboard] = useState([]);
  const [leaderboardLoading, setLeaderboardLoading] = useState(false);
  const [leaderboardError, setLeaderboardError] = useState("");

  const [chatMessages, setChatMessages] = useState([]);
  const [chatLoading, setChatLoading] = useState(false);
  const [chatFetchError, setChatFetchError] = useState("");
  const [chatError, setChatError] = useState("");

  const [askAnswer, setAskAnswer] = useState("");
  const [askingMatch, setAskingMatch] = useState(false);
  const [askError, setAskError] = useState("");
  const [summaries, setSummaries] = useState([]);

  const [activeTab, setActiveTab] = useState("live");
  const [predictionsByKey, setPredictionsByKey] = useState(() =>
    loadUserPredictions(initialSession.user?.id)
  );
  const [submittingBucket, setSubmittingBucket] = useState(null);
  const [predictionError, setPredictionError] = useState("");

  const [simulating, setSimulating] = useState(false);
  const [simulateError, setSimulateError] = useState("");
  const [liveAnnouncement, setLiveAnnouncement] = useState("");
  const [browserOffline, setBrowserOffline] = useState(
    () => typeof navigator !== "undefined" && navigator.onLine === false
  );
  const [lastSavedAt, setLastSavedAt] = useState(null);
  const [homeSavedAt, setHomeSavedAt] = useState(null);
  const [showingOfflineCache, setShowingOfflineCache] = useState(false);

  const [wicketAlertsEnabled, setWicketAlertsEnabled] = useState(false);
  const [wicketAlertsBusy, setWicketAlertsBusy] = useState(false);
  const [wicketAlertsNotice, setWicketAlertsNotice] = useState("");
  const [showMiniScorebar, setShowMiniScorebar] = useState(false);

  const lastSeqRef = useRef(0);
  const matchRef = useRef(null);
  matchRef.current = match;
  const syncInFlightRef = useRef(null);
  const tabRefs = useRef({});
  const activeMatchId = route.matchId;

  useEffect(() => {
    purgeRemovedMatchCaches();
    // Passive subscription check only (never calls requestPermission on mount).
    let active = true;
    getExistingPushSubscription().then((sub) => {
      if (active && sub) {
        setWicketAlertsEnabled(true);
      }
    });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    const onPopState = () => {
      setRoute(parseRoute(window.location.pathname));
    };
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);

  useEffect(() => {
    const onScroll = () => {
      setShowMiniScorebar(window.scrollY > 360);
    };
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);

  const navigate = useCallback((path) => {
    if (window.location.pathname !== path) {
      window.history.pushState({}, "", path);
    }
    setRoute(parseRoute(path));
    if (typeof window.scrollTo === "function") {
      window.scrollTo({ top: 0 });
    }
  }, []);

  useEffect(() => {
    const busy = route.view === "home" ? homeLoading : loading;
    if (!busy) {
      setSlowWakeup(false);
      return undefined;
    }
    const timer = setTimeout(() => {
      setSlowWakeup(true);
    }, SLOW_WAKEUP_DELAY_MS);
    return () => clearTimeout(timer);
  }, [loading, homeLoading, route.view]);

  const handleSessionExpired = useCallback(() => {
    clearSession();
    setToken(null);
    setUser(null);
    setSessionNotice("Your session expired. Please sign in again.");
    setAuthMode("login");
    setAuthModalOpen(true);
  }, []);

  const loadHomeMatches = useCallback(async ({ silent = false } = {}) => {
    const isNavOffline = typeof navigator !== "undefined" && navigator.onLine === false;
    if (isNavOffline) {
      const cached = loadOfflineMatches();
      if (cached?.matches?.length) {
        setHomeMatches(cached.matches);
        setHomeSavedAt(cached.savedAt);
        setHomeError("");
      } else if (!silent) {
        setHomeError("You are offline and no saved matches are available yet.");
      }
      if (!silent) {
        setHomeLoading(false);
      }
      return;
    }

    if (!silent) {
      setHomeLoading(true);
      setHomeError("");
    }
    try {
      const data = await fetchMatches();
      const nextMatches = (data.matches || []).filter((m) => m.id === ALLOWED_MATCH_ID);
      setHomeMatches(nextMatches);
      setHomeError("");
      const savedAt = new Date().toISOString();
      saveOfflineMatches(nextMatches, savedAt);
      setHomeSavedAt(savedAt);
    } catch (err) {
      const cached = loadOfflineMatches();
      if (cached?.matches?.length) {
        setHomeMatches(cached.matches);
        setHomeSavedAt(cached.savedAt);
        setHomeError("");
      } else if (!silent) {
        setHomeError(err.message || "Could not load matches");
      }
    } finally {
      if (!silent) {
        setHomeLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    if (route.view !== "home") {
      return undefined;
    }
    loadHomeMatches();
    const timer = setInterval(() => {
      loadHomeMatches({ silent: true });
    }, 5000);
    return () => clearInterval(timer);
  }, [route.view, loadHomeMatches]);

  const loadBallsOnly = useCallback(async () => {
    if (!activeMatchId) return;
    setBallsLoading(true);
    setBallsError("");
    try {
      const ballsData = await fetchBalls(activeMatchId, 0);
      const orderedBalls = [...(ballsData.balls || [])].sort((a, b) => b.seq - a.seq);
      if ((orderedBalls[0]?.seq ?? 0) > (lastSeqRef.current ?? 0)) {
        lastSeqRef.current = orderedBalls[0].seq;
      }
      dispatchMatch({ type: "MERGE_BALLS", balls: orderedBalls });
    } catch (err) {
      setBallsError(err.message || "Could not load ball commentary");
    } finally {
      setBallsLoading(false);
    }
  }, [activeMatchId]);

  const loadLeaderboardOnly = useCallback(async () => {
    if (!activeMatchId) return;
    setLeaderboardLoading(true);
    setLeaderboardError("");
    try {
      const lbData = await fetchLeaderboard(activeMatchId);
      setLeaderboard(lbData.leaderboard || []);
    } catch (err) {
      setLeaderboardError(err.message || "Could not load leaderboard");
    } finally {
      setLeaderboardLoading(false);
    }
  }, [activeMatchId]);

  const loadChatOnly = useCallback(async () => {
    if (!activeMatchId) return;
    setChatLoading(true);
    setChatFetchError("");
    try {
      const chatData = await fetchChatMessages(activeMatchId);
      setChatMessages((chatData.messages || []).slice(-100));
    } catch (err) {
      setChatFetchError(err.message || "Could not load fan chat");
    } finally {
      setChatLoading(false);
    }
  }, [activeMatchId]);

  const loadInitialMatch = useCallback(async () => {
    if (!activeMatchId) return;
    setLoading(true);
    setLoadError("");
    setBallsError("");
    setLeaderboardError("");
    setChatFetchError("");
    setAskAnswer("");
    setAskError("");
    setPredictionError("");
    setSimulateError("");
    setChatError("");
    setSummaries([]);
    setActiveTab("live");

    const applyOfflineFallback = (fallbackErr = null) => {
      if (activeMatchId !== ALLOWED_MATCH_ID) {
        purgeRemovedMatchCaches();
        dispatchMatch({ type: "INIT_MATCH", match: null, balls: [] });
        setLoadError("");
        return false;
      }
      const cached = loadOfflineMatchSnapshot(activeMatchId);
      if (cached?.match) {
        const cachedBalls = [...(cached.balls || [])].sort((a, b) => b.seq - a.seq);
        lastSeqRef.current = Math.max(
          cached.match.lastSeq ?? 0,
          cachedBalls[0]?.seq ?? 0
        );
        dispatchMatch({
          type: "INIT_MATCH",
          match: cached.match,
          balls: cachedBalls,
        });
        setLastSavedAt(cached.savedAt);
        setShowingOfflineCache(true);
        setLoadError("");
        setBallsError("");
        return true;
      }
      if (fallbackErr) {
        setLoadError(fallbackErr.message || "Could not load live match data");
      } else {
        setLoadError("You are offline and no saved scorecard is stored for this match yet.");
      }
      return false;
    };

    if (typeof navigator !== "undefined" && navigator.onLine === false) {
      applyOfflineFallback();
      setLoading(false);
      setBallsLoading(false);
      setLeaderboardLoading(false);
      setChatLoading(false);
      return;
    }

    setBallsLoading(true);
    setLeaderboardLoading(true);
    setChatLoading(true);

    try {
      const matchesPromise = fetchMatches();
      const ballsPromise = fetchBalls(activeMatchId, 0).catch((err) => ({ __err: err }));
      const lbPromise = fetchLeaderboard(activeMatchId).catch((err) => ({ __err: err }));
      const chatPromise = fetchChatMessages(activeMatchId).catch((err) => ({ __err: err }));

      const [matchesData, ballsRes, lbRes, chatRes] = await Promise.all([
        matchesPromise,
        ballsPromise,
        lbPromise,
        chatPromise,
      ]);

      fetchSummaries(activeMatchId)
        .then((summariesRes) => {
          if (Array.isArray(summariesRes?.summaries)) {
            setSummaries(summariesRes.summaries);
          }
        })
        .catch(() => {});

      saveOfflineMatches(matchesData.matches || []);

      const selectedMatch =
        matchesData.matches?.find((m) => m.id === activeMatchId) || null;

      let rawBalls = ballsRes?.__err ? [] : ballsRes.balls || [];
      if (ballsRes?.__err) {
        const cached = loadOfflineMatchSnapshot(activeMatchId);
        if (cached?.match?.matchNumber === selectedMatch?.matchNumber && cached.balls?.length) {
          rawBalls = cached.balls;
          setLastSavedAt(cached.savedAt);
        } else {
          setBallsError(ballsRes.__err.message || "Could not load ball commentary");
        }
      }
      const orderedBalls = [...rawBalls].sort((a, b) => b.seq - a.seq);

      if (lbRes?.__err) {
        setLeaderboardError(lbRes.__err.message || "Could not load leaderboard");
      } else {
        setLeaderboard(lbRes.leaderboard || []);
      }
      if (chatRes?.__err) {
        setChatFetchError(chatRes.__err.message || "Could not load fan chat");
      } else {
        setChatMessages((chatRes.messages || []).slice(-100));
      }

      lastSeqRef.current = Math.max(
        selectedMatch?.lastSeq ?? 0,
        orderedBalls[0]?.seq ?? 0
      );
      setShowingOfflineCache(false);
      dispatchMatch({ type: "INIT_MATCH", match: selectedMatch, balls: orderedBalls });
      if (selectedMatch) {
        const savedAt = saveOfflineMatchSnapshot(activeMatchId, {
          match: selectedMatch,
          balls: orderedBalls,
        });
        if (savedAt) {
          setLastSavedAt(savedAt);
        }
      }
    } catch (err) {
      applyOfflineFallback(err);
    } finally {
      setLoading(false);
      setBallsLoading(false);
      setLeaderboardLoading(false);
      setChatLoading(false);
    }
  }, [activeMatchId]);

  useEffect(() => {
    if (route.view === "match" && activeMatchId) {
      loadInitialMatch();
    }
  }, [route.view, activeMatchId, loadInitialMatch]);

  const handleBall = useCallback((ball) => {
    if (typeof ball?.seq === "number" && ball.seq > (lastSeqRef.current ?? 0)) {
      lastSeqRef.current = ball.seq;
    }
    const announcement = buildMilestoneAnnouncement(ball);
    if (announcement) {
      setLiveAnnouncement(announcement);
    }
    dispatchMatch({ type: "APPLY_BALL", ball });
  }, []);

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

  const handleChatMessage = useCallback((chatMsg) => {
    if (!chatMsg?.id) {
      return;
    }
    setChatFetchError("");
    setChatMessages((prev) => {
      if (prev.some((existing) => existing.id === chatMsg.id)) {
        return prev;
      }
      const pendingIdx = prev.findIndex(
        (existing) =>
          existing.pending &&
          existing.userId === chatMsg.userId &&
          existing.text === chatMsg.text
      );
      if (pendingIdx !== -1) {
        const next = prev.slice();
        next[pendingIdx] = chatMsg;
        return next;
      }
      return [...prev, chatMsg].slice(-100);
    });
  }, []);

  const handleCommentary = useCallback((commentaryMsg) => {
    dispatchMatch({ type: "APPLY_COMMENTARY", payload: commentaryMsg });
  }, []);

  const handleSummary = useCallback((summaryMsg) => {
    if (!summaryMsg?.id && !summaryMsg?.innings) {
      return;
    }
    setSummaries((prev) => {
      if (
        prev.some(
          (s) =>
            (summaryMsg.id && s.id === summaryMsg.id) ||
            (s.matchNumber === summaryMsg.matchNumber && s.innings === summaryMsg.innings)
        )
      ) {
        return prev;
      }
      return [summaryMsg, ...prev].slice(0, 6);
    });
  }, []);

  useEffect(() => {
    if (
      route.view === "match" &&
      activeMatchId &&
      match &&
      match.id === activeMatchId &&
      !browserOffline &&
      !showingOfflineCache
    ) {
      const savedAt = saveOfflineMatchSnapshot(activeMatchId, {
        match,
        balls: matchBalls && matchBalls.length > 0 ? matchBalls : balls,
      });
      if (savedAt) {
        setLastSavedAt(savedAt);
      }
    }
  }, [route.view, activeMatchId, match, balls, matchBalls, browserOffline, showingOfflineCache]);

  const syncMissedBalls = useCallback(async () => {
    if (!activeMatchId) return;
    if (syncInFlightRef.current) {
      return syncInFlightRef.current;
    }
    const since = lastSeqRef.current ?? 0;
    const task = (async () => {
      try {
        const [matchesRes, missedBallsRes, summariesRes] = await Promise.all([
          fetchMatches().catch(() => null),
          fetchBalls(activeMatchId, since).catch(() => null),
          fetchSummaries(activeMatchId).catch(() => null),
        ]);

        if (Array.isArray(summariesRes?.summaries)) {
          setSummaries((prev) => {
            const merged = [...summariesRes.summaries];
            for (const s of prev) {
              if (
                !merged.some(
                  (m) =>
                    m.id === s.id ||
                    (m.matchNumber === s.matchNumber && m.innings === s.innings)
                )
              ) {
                merged.push(s);
              }
            }
            return merged.slice(0, 6);
          });
        }

        if (matchesRes?.matches) {
          saveOfflineMatches(matchesRes.matches);
        }

        const serverMatch =
          matchesRes?.matches?.find((m) => m.id === activeMatchId) || null;
        const missed = missedBallsRes?.balls || [];

        if (serverMatch && matchRef.current && serverMatch.matchNumber !== matchRef.current.matchNumber) {
          const freshBallsRes = await fetchBalls(activeMatchId, 0).catch(() => null);
          const freshBalls = [...(freshBallsRes?.balls || [])].sort((a, b) => b.seq - a.seq);
          lastSeqRef.current = Math.max(
            serverMatch.lastSeq ?? 0,
            freshBalls[0]?.seq ?? 0
          );
          dispatchMatch({
            type: "INIT_MATCH",
            match: serverMatch,
            balls: freshBalls,
          });
        } else if (missed.length > 0) {
          const maxMissedSeq = missed.reduce(
            (max, b) => (typeof b.seq === "number" && b.seq > max ? b.seq : max),
            since
          );
          if (maxMissedSeq > (lastSeqRef.current ?? 0)) {
            lastSeqRef.current = maxMissedSeq;
          }
          dispatchMatch({ type: "MERGE_BALLS", balls: missed });
        } else if (serverMatch && (serverMatch.lastSeq ?? 0) > (lastSeqRef.current ?? 0)) {
          lastSeqRef.current = serverMatch.lastSeq;
          dispatchMatch({
            type: "INIT_MATCH",
            match: serverMatch,
            balls: [...(missedBallsRes?.balls || [])].sort((a, b) => b.seq - a.seq),
          });
        }

        setShowingOfflineCache(false);
        setBallsError("");
      } finally {
        syncInFlightRef.current = null;
      }
    })();
    syncInFlightRef.current = task;
    return task;
  }, [activeMatchId]);

  const handleReconnect = useCallback(() => {
    setBrowserOffline(false);
    if (route.view === "home") {
      loadHomeMatches();
      return;
    }
    if (loadError) {
      loadInitialMatch();
      return;
    }
    syncMissedBalls();
    loadLeaderboardOnly();
    if (chatFetchError) {
      loadChatOnly();
    }
  }, [
    route.view,
    loadError,
    chatFetchError,
    loadHomeMatches,
    loadInitialMatch,
    syncMissedBalls,
    loadLeaderboardOnly,
    loadChatOnly,
  ]);

  useEffect(() => {
    const onOffline = () => {
      setBrowserOffline(true);
    };
    const onOnline = () => {
      setBrowserOffline(false);
      if (route.view === "match" && activeMatchId && !loading) {
        if (loadError) {
          loadInitialMatch();
        } else {
          syncMissedBalls();
          loadLeaderboardOnly();
          if (chatFetchError) {
            loadChatOnly();
          }
        }
      }
    };
    window.addEventListener("offline", onOffline);
    window.addEventListener("online", onOnline);
    return () => {
      window.removeEventListener("offline", onOffline);
      window.removeEventListener("online", onOnline);
    };
  }, [
    route.view,
    activeMatchId,
    loading,
    loadError,
    chatFetchError,
    loadInitialMatch,
    syncMissedBalls,
    loadLeaderboardOnly,
    loadChatOnly,
  ]);

  const isLiveMatch = Boolean(match && match.status === "live");

  const wsStatus = useMatchSocket({
    matchId: activeMatchId || "demo",
    enabled: route.view === "match" && !loading && !loadError && isLiveMatch,
    lastSeqRef,
    onBall: handleBall,
    onLeaderboard: useCallback((nextLeaderboard) => {
      setLeaderboardError("");
      setLeaderboard(nextLeaderboard);
    }, []),
    onChat: handleChatMessage,
    onCommentary: handleCommentary,
    onSummary: handleSummary,
    onReconnect: handleReconnect,
  });

  const openTarget = useMemo(() => {
    if (!match || match.status === "completed") {
      return null;
    }
    return getOpenTarget(match);
  }, [match]);

  const scorecardData = useMemo(
    () => buildScorecardFromBalls(inningsBalls, match),
    [inningsBalls, match]
  );

  const inningsScorecards = useMemo(() => {
    if (!match) {
      return [];
    }
    const sourceBalls = (matchBalls && matchBalls.length > 0 ? matchBalls : balls).filter(
      (b) => b.matchNumber === match.matchNumber
    );
    const hasSecondInnings =
      match.innings === 2 || sourceBalls.some((b) => b.innings === 2);
    const inningsList = hasSecondInnings ? [1, 2] : [match.innings || 1];

    return inningsList.map((inn) => {
      const innBalls = sourceBalls.filter((b) => b.innings === inn);
      const { battingTeam, bowlingTeam } = getTeamsForInnings(
        match.teams,
        match.matchNumber,
        inn
      );
      return {
        inningsNumber: inn,
        battingTeam,
        bowlingTeam,
        inningsBalls: innBalls,
        scorecardData: buildScorecardFromBalls(innBalls),
        isCurrent: inn === match.innings && match.status !== "completed",
      };
    });
  }, [match, matchBalls, balls]);

  const activeMatchSummaries = useMemo(() => {
    if (!match?.matchNumber) {
      return [];
    }
    return summaries
      .filter((s) => s.matchNumber === match.matchNumber)
      .sort((a, b) => b.innings - a.innings);
  }, [summaries, match?.matchNumber]);

  const handleCloseAuth = useCallback(() => {
    setAuthModalOpen(false);
  }, []);

  const handleAuthSuccess = useCallback((result) => {
    saveSession({ token: result.token, user: result.user });
    setToken(result.token);
    setUser(result.user);
    setPredictionsByKey(loadUserPredictions(result.user.id));
    setSessionNotice("");
    setPredictionError("");
    setChatError("");
    setSimulateError("");
    setAskError("");

    getExistingPushSubscription().then((sub) => {
      if (sub) {
        const json = typeof sub.toJSON === "function" ? sub.toJSON() : {};
        subscribeWicketAlerts(
          {
            subscription: {
              endpoint: sub.endpoint,
              keys: {
                p256dh: json.keys?.p256dh || "",
                auth: json.keys?.auth || "",
              },
            },
            matchId: ALLOWED_MATCH_ID,
          },
          result.token
        ).catch(() => {});
      }
    });
  }, []);

  function handleLogout() {
    const activeToken = token;
    clearSession();
    setToken(null);
    setUser(null);
    setPredictionsByKey({});
    setPredictionError("");
    setChatError("");
    setSimulateError("");
    setAskError("");
    setWicketAlertsEnabled(false);
    setWicketAlertsNotice("");
    void disableWicketPush({ token: activeToken });
  }

  async function handleToggleWicketAlerts() {
    if (wicketAlertsBusy || isOffline) {
      return;
    }
    setWicketAlertsBusy(true);
    setWicketAlertsNotice("");
    try {
      if (wicketAlertsEnabled) {
        await disableWicketPush({ token });
        setWicketAlertsEnabled(false);
      } else {
        await enableWicketPush({
          matchId: activeMatchId || ALLOWED_MATCH_ID,
          token,
          onUnauthorized: handleSessionExpired,
        });
        setWicketAlertsEnabled(true);
      }
    } catch (err) {
      setWicketAlertsNotice(err?.message || "Could not update wicket alerts");
    } finally {
      setWicketAlertsBusy(false);
    }
  }

  async function handlePredict(target, bucket) {
    if (!activeMatchId) return;
    if (!token) {
      setAuthMode("login");
      setAuthModalOpen(true);
      return;
    }

    setSubmittingBucket(bucket);
    setPredictionError("");
    try {
      const res = await placePrediction(
        activeMatchId,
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
    if (!token || !activeMatchId) {
      return;
    }
    setSimulating(true);
    setSimulateError("");
    try {
      const res = await simulateBall(activeMatchId, token, handleSessionExpired);
      if (res?.ball) {
        handleBall(res.ball);
      }
    } catch (err) {
      setSimulateError(err.message || "Failed to bowl ball");
    } finally {
      setSimulating(false);
    }
  }

  async function handleSendChat(text) {
    if (!activeMatchId) return false;
    if (!token || !user) {
      setAuthMode("login");
      setAuthModalOpen(true);
      return false;
    }

    const tempId = `pending:${Date.now()}:${Math.random().toString(36).slice(2, 8)}`;
    const optimistic = {
      type: "chat",
      id: tempId,
      matchId: activeMatchId,
      userId: user.id,
      name: user.name,
      text,
      pending: true,
      createdAt: new Date().toISOString(),
    };

    setChatError("");
    setChatMessages((prev) => [...prev, optimistic].slice(-100));

    try {
      const res = await postChatMessage(
        activeMatchId,
        { text },
        token,
        handleSessionExpired
      );
      if (res?.message) {
        setChatMessages((prev) => {
          if (prev.some((m) => m.id === res.message.id)) {
            return prev.filter((m) => m.id !== tempId);
          }
          const idx = prev.findIndex((m) => m.id === tempId);
          if (idx !== -1) {
            const next = prev.slice();
            next[idx] = res.message;
            return next;
          }
          return [...prev, res.message].slice(-100);
        });
      }
      return true;
    } catch (err) {
      setChatMessages((prev) => prev.filter((m) => m.id !== tempId));
      setChatError(err.message || "Could not send message");
      return false;
    }
  }

  async function handleAskMatch(question) {
    if (!activeMatchId) return;
    setAskingMatch(true);
    setAskError("");
    try {
      const res = await askMatch(
        activeMatchId,
        { question },
        token,
        token ? handleSessionExpired : null
      );
      setAskAnswer(res?.answer || "");
    } catch (err) {
      setAskError(err.message || "Could not get an answer right now");
    } finally {
      setAskingMatch(false);
    }
  }

  function handleTabKeyDown(event) {
    const currentIdx = TABS.indexOf(activeTab);
    let nextIdx = null;
    if (event.key === "ArrowRight") {
      nextIdx = (currentIdx + 1) % TABS.length;
    } else if (event.key === "ArrowLeft") {
      nextIdx = (currentIdx - 1 + TABS.length) % TABS.length;
    } else if (event.key === "Home") {
      nextIdx = 0;
    } else if (event.key === "End") {
      nextIdx = TABS.length - 1;
    }

    if (nextIdx !== null) {
      event.preventDefault();
      const nextId = TABS[nextIdx];
      setActiveTab(nextId);
      tabRefs.current[nextId]?.focus();
    }
  }

  const isCompletedMatch = match?.status === "completed";
  const isOffline = browserOffline || wsStatus === "offline" || showingOfflineCache;
  const statusLabel = isOffline
    ? "OFFLINE"
    : isCompletedMatch
      ? "COMPLETED"
      : wsStatus === "live"
        ? "LIVE"
        : wsStatus === "connected"
          ? "WAITING"
          : wsStatus === "reconnecting"
            ? "RECONNECTING"
            : "CONNECTING";

  return (
    <div className="min-h-screen stadium-arena-bg text-slate-900">
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:rounded-lg focus:bg-[#a3e635] focus:px-3 focus:py-2 focus:text-xs focus:font-bold focus:text-[#0b1630]"
      >
        Skip to match content
      </a>

      <div role="status" aria-live="polite" aria-atomic="true" className="sr-only">
        {liveAnnouncement}
      </div>

      <header className="sticky top-0 z-30 border-b border-white/10 bg-[#071127]/95 text-white shadow-sm backdrop-blur-md">
        <div className="mx-auto flex max-w-6xl items-center justify-between gap-2 px-4 py-3 sm:px-6">
          <div className="flex items-center gap-2.5">
            <button
              type="button"
              onClick={() => navigate("/")}
              className="flex items-center gap-2.5 rounded-lg text-left"
              aria-label="Go to Match Centre home"
            >
              <BrandMark />
              <span className="text-base font-extrabold tracking-tight text-white">
                krikbuzz
              </span>
            </button>
            <span
              className={`rounded px-1.5 py-0.5 text-[10px] font-extrabold tracking-wider ${
                isOffline
                  ? "bg-rose-200 text-rose-950"
                  : route.view === "match" && isLiveMatch && wsStatus === "live"
                    ? "bg-[#a3e635] text-[#0b1630]"
                    : route.view === "match" && isLiveMatch && wsStatus === "reconnecting"
                      ? "bg-amber-300 text-[#0b1630]"
                      : "bg-slate-700 text-slate-100"
              }`}
            >
              {isOffline
                ? "OFFLINE"
                : route.view === "home"
                  ? "CENTRE"
                  : isCompletedMatch
                    ? "RESULT"
                    : wsStatus === "live"
                      ? "LIVE"
                      : "MATCH"}
            </span>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => {
                setActiveTab("leaderboard");
                if (route.view !== "match") {
                  navigate(`/matches/${ALLOWED_MATCH_ID}`);
                } else {
                  setTimeout(() => {
                    document.getElementById("match-details")?.scrollIntoView({
                      behavior: "smooth",
                      block: "start",
                    });
                  }, 50);
                }
              }}
              aria-label="View prediction leaderboard"
              className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-1.5 text-xs font-semibold whitespace-nowrap transition sm:px-3 ${
                route.view === "match" && activeTab === "leaderboard"
                  ? "border-[#a3e635] bg-[#a3e635]/15 text-[#a3e635]"
                  : "border-slate-500 text-slate-100 hover:bg-white/10"
              }`}
            >
              <span aria-hidden="true">🏆</span>
              <span className="hidden sm:inline">Leaderboard</span>
              {leaderboard.length > 0 && (
                <span className="rounded-full bg-white/15 px-1.5 py-0.5 text-[10px] leading-none font-bold text-white">
                  {leaderboard.length}
                </span>
              )}
            </button>
            {user ? (
              <button
                type="button"
                onClick={handleLogout}
                className="inline-flex items-center gap-1.5 rounded-full border border-slate-500 bg-white/10 px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-white/20"
              >
                {user.role === "admin" && (
                  <span className="rounded bg-[#a3e635] px-1.5 py-0.5 text-[10px] leading-none font-extrabold text-[#0b1630] uppercase">
                    Admin
                  </span>
                )}
                {user.role !== "admin" || user.name.toLowerCase() !== "admin" ? (
                  <>
                    <span className="max-w-[95px] truncate">{user.name}</span>
                    <span aria-hidden="true" className="text-slate-300">
                      •
                    </span>
                  </>
                ) : null}
                <span>Sign out</span>
              </button>
            ) : (
              <>
                <button
                  type="button"
                  onClick={() => {
                    setAuthMode("login");
                    setAuthModalOpen(true);
                  }}
                  className="rounded-full border border-slate-500 px-3 py-1.5 text-xs font-semibold text-slate-100 transition hover:bg-white/10"
                >
                  Log in
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setAuthMode("signup");
                    setAuthModalOpen(true);
                  }}
                  className="rounded-full bg-[#a3e635] px-3 py-1.5 text-xs font-bold text-[#0b1630] transition hover:bg-[#bef264]"
                >
                  Sign up
                </button>
              </>
            )}
          </div>
        </div>
      </header>

      <main id="main-content" className="mx-auto max-w-6xl px-3 py-5 pb-12 sm:px-6">
        {sessionNotice && (
          <div
            role="alert"
            className="mb-4 flex items-center justify-between gap-2 rounded-xl border border-amber-300 bg-amber-50 px-3.5 py-2.5 text-xs font-medium text-amber-950"
          >
            <span>{sessionNotice}</span>
            <button
              type="button"
              onClick={() => setSessionNotice("")}
              aria-label="Dismiss notice"
              className="rounded px-1.5 py-0.5 text-amber-900 hover:bg-amber-100"
            >
              ✕
            </button>
          </div>
        )}

        {route.view === "home" ? (
          <HomePage
            matches={homeMatches}
            loading={homeLoading}
            slowWakeup={slowWakeup}
            error={homeError}
            offline={browserOffline}
            savedAt={homeSavedAt}
            onRetry={() => loadHomeMatches()}
            onOpenMatch={(id) => navigate(`/matches/${encodeURIComponent(id)}`)}
          />
        ) : (
          <>
            <div className="mb-3">
              <button
                type="button"
                onClick={() => navigate("/")}
                className="inline-flex items-center gap-1 rounded-full border border-white/15 bg-white/10 px-3 py-1 text-xs font-semibold text-blue-100 transition hover:bg-white/20 hover:text-white"
              >
                ← All matches
              </button>
            </div>

            {isOffline && !loading && (
              <div
                role="status"
                aria-live="polite"
                className="mb-4 rounded-xl border border-rose-300 bg-rose-50 px-3.5 py-2 text-xs font-medium text-rose-900"
              >
                Offline — showing last saved scorecard
                {lastSavedAt ? ` (saved at ${formatSavedTime(lastSavedAt)})` : ""}. Live updates, predictions, chat, and Ask will resume when you reconnect.
              </div>
            )}

            {isLiveMatch && !isOffline && wsStatus === "reconnecting" && !loading && (
              <div
                role="status"
                aria-live="polite"
                className="mb-4 rounded-xl border border-amber-300 bg-amber-50 px-3.5 py-2 text-xs font-medium text-amber-950"
              >
                Connection lost. Reconnecting from ball #{lastSeqRef.current}…
              </div>
            )}

            {loading ? (
              <div
                className="space-y-4"
                aria-busy="true"
                aria-label="Loading match"
              >
                {slowWakeup && (
                  <div
                    role="status"
                    aria-live="polite"
                    className="rounded-xl border border-blue-200 bg-blue-50 px-4 py-3 text-xs font-medium text-blue-900"
                  >
                    Waking up the live server — free hosting can take 20–40 seconds on the first visit.
                  </div>
                )}
                <div className="grid grid-cols-1 gap-5 lg:grid-cols-[minmax(0,1fr)_350px]">
                  <div className="space-y-4">
                    <div className="h-56 animate-pulse rounded-2xl bg-slate-200" />
                    <div className="h-72 animate-pulse rounded-2xl bg-white" />
                  </div>
                  <div className="h-48 animate-pulse rounded-2xl bg-white" />
                </div>
              </div>
            ) : loadError ? (
              <div
                role="alert"
                className="rounded-2xl border border-rose-200 bg-white p-6 text-center shadow-sm"
              >
                <p className="text-sm font-semibold text-rose-700">{loadError}</p>
                <p className="mt-1 text-xs text-slate-600">
                  If this is your first load, the server may still be waking up.
                </p>
                <button
                  type="button"
                  onClick={loadInitialMatch}
                  className="mt-3 rounded-xl bg-blue-600 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-700"
                >
                  Retry
                </button>
              </div>
            ) : !match ? (
              <div
                role="status"
                className="rounded-2xl border border-slate-200 bg-white p-6 text-center shadow-sm"
              >
                <h1 className="text-lg font-bold text-slate-900">Match not found</h1>
                <p className="mt-1 text-xs text-slate-600">
                  {activeMatchId && activeMatchId !== ALLOWED_MATCH_ID
                    ? `Match "${activeMatchId}" is no longer available. Only the live "demo" match is active.`
                    : "The live match could not be found."}
                </p>
                <div className="mt-3 flex flex-wrap justify-center gap-2">
                  <button
                    type="button"
                    onClick={() => navigate(`/matches/${ALLOWED_MATCH_ID}`)}
                    className="rounded-xl bg-blue-600 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-700"
                  >
                    Go to Live Demo Match
                  </button>
                  <button
                    type="button"
                    onClick={() => navigate("/")}
                    className="rounded-xl border border-slate-300 bg-white px-4 py-2 text-xs font-semibold text-slate-800 hover:bg-slate-50"
                  >
                    Back to Match Centre
                  </button>
                </div>
              </div>
            ) : (
              <>
                {showMiniScorebar && (
                  <div
                    role="region"
                    aria-label="Compact live score bar"
                    data-dark-surface="true"
                    className="sticky top-[56px] z-20 mb-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-white/15 bg-[#0b1630]/95 px-3.5 py-2 text-xs text-white shadow-md backdrop-blur-sm"
                  >
                    <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 tabular-nums">
                      <span className="font-bold text-[#a3e635]">
                        {match.teams?.find((t) => t.name === match.battingTeam)?.shortName ||
                          match.battingTeam}
                      </span>
                      <span className="font-extrabold text-white">
                        {match.scorecard?.runs ?? 0}/{match.scorecard?.wickets ?? 0}
                      </span>
                      <span className="text-blue-200">
                        ({match.scorecard?.overs ?? "0.0"} ov)
                      </span>
                      <span className="hidden text-blue-200 sm:inline">
                        • CRR {Number(match.scorecard?.runRate || 0).toFixed(2)}
                      </span>
                      {match.target !== null && match.target !== undefined && !isCompletedMatch && (
                        <span className="font-medium text-sky-200">
                          • Need {Math.max(0, match.target - (match.scorecard?.runs ?? 0))}
                        </span>
                      )}
                    </div>
                    <button
                      type="button"
                      onClick={() => window.scrollTo({ top: 0, behavior: "smooth" })}
                      className="rounded-lg bg-white/10 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-white/20"
                    >
                      ↑ Top
                    </button>
                  </div>
                )}

                <div
                  data-dark-surface="true"
                  className="mb-4 rounded-2xl bg-gradient-to-r from-[#091532] via-[#0e2252] to-[#112d6b] px-4 py-4 text-white shadow-md ring-1 ring-white/15 sm:px-6"
                >
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div>
                      <h1 className="font-display text-xl font-extrabold tracking-tight text-white sm:text-2xl">
                        {match.teams?.map((t) => t.name).join(" vs ") || "Live Match"}
                      </h1>
                      <p className="mt-0.5 text-xs text-blue-200">
                        {match.format || "T20"} • Match #{match.matchNumber} •{" "}
                        {isCompletedMatch ? "Completed" : "Simulated live"}
                      </p>
                    </div>

                    <div className="flex flex-col items-end gap-2">
                      <p
                        aria-live="polite"
                        aria-label="Connection status"
                        className="inline-flex items-center gap-2 text-xs font-bold tracking-wider text-blue-100 uppercase"
                      >
                        <span className="relative flex h-2.5 w-2.5 items-center justify-center" aria-hidden="true">
                          {!isCompletedMatch && wsStatus === "live" && (
                            <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-400 opacity-75" />
                          )}
                          <span
                            className={`relative inline-block h-2 w-2 rounded-full ${
                              isCompletedMatch
                                ? "bg-slate-400"
                                : wsStatus === "live"
                                  ? "bg-[#a3e635]"
                                  : wsStatus === "offline"
                                    ? "bg-rose-400"
                                    : wsStatus === "reconnecting"
                                      ? "bg-amber-400 animate-pulse"
                                      : "bg-slate-400"
                            }`}
                          />
                        </span>
                        {statusLabel}
                      </p>
                      <WicketAlertsButton
                        enabled={wicketAlertsEnabled}
                        busy={wicketAlertsBusy}
                        offline={isOffline}
                        dark
                        notice={wicketAlertsNotice}
                        onToggle={handleToggleWicketAlerts}
                      />
                    </div>
                  </div>
                </div>

                <nav
                  aria-label="Quick section links"
                  className="mb-4 flex flex-wrap gap-1.5 lg:hidden"
                >
                  {[
                    { href: "#scoreboard", label: "Scoreboard" },
                    { href: "#match-details", label: "Match tabs" },
                    { href: "#predict-panel", label: "Predict" },
                    { id: "leaderboard", label: "Leaderboard" },
                    { href: "#ask-panel", label: "Ask" },
                    { href: "#chat-panel", label: "Chat" },
                  ].map((link) =>
                    link.id ? (
                      <button
                        key={link.id}
                        type="button"
                        onClick={() => {
                          setActiveTab(link.id);
                          document.getElementById("match-details")?.scrollIntoView({
                            behavior: "smooth",
                            block: "start",
                          });
                        }}
                        className="rounded-full border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-blue-700 shadow-2xs hover:bg-blue-50"
                      >
                        {link.label}
                      </button>
                    ) : (
                      <a
                        key={link.href}
                        href={link.href}
                        className="rounded-full border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-blue-700 shadow-2xs hover:bg-blue-50"
                      >
                        {link.label}
                      </a>
                    )
                  )}
                </nav>

                <div className="grid grid-cols-1 items-start gap-5 lg:grid-cols-[minmax(0,1fr)_350px]">
                  <div className="min-w-0 space-y-5 lg:col-start-1">
                    <ScoreboardCard
                      match={match}
                      inningsBalls={inningsBalls}
                      scorecardData={scorecardData}
                      user={user}
                      offline={isOffline}
                      savedAt={lastSavedAt}
                      onSimulate={handleSimulate}
                      simulating={simulating}
                      simulateError={simulateError}
                    />

                    <InningsSummaryCard summaries={activeMatchSummaries} />

                    <section
                      id="match-details"
                      aria-label="Match details"
                      className="overflow-hidden rounded-2xl border border-slate-200/90 bg-white shadow-sm ring-1 ring-slate-900/5"
                    >
                      <h2 className="sr-only">Match details</h2>

                      <div
                        role="tablist"
                        aria-label="Match views"
                        onKeyDown={handleTabKeyDown}
                        className="flex flex-wrap border-b border-slate-200/90 bg-slate-50/90 px-3 sm:px-5"
                      >
                        {[
                          { id: "live", label: "Live" },
                          { id: "scorecard", label: "Scorecard" },
                          { id: "commentary", label: "Commentary" },
                          { id: "playing-xi", label: "Playing XI" },
                          {
                            id: "leaderboard",
                            label:
                              leaderboard.length > 0
                                ? `Leaderboard (${leaderboard.length})`
                                : "Leaderboard",
                          },
                        ].map((tab) => {
                          const selected = activeTab === tab.id;
                          return (
                            <button
                              key={tab.id}
                              ref={(el) => {
                                tabRefs.current[tab.id] = el;
                              }}
                              id={`tab-${tab.id}`}
                              role="tab"
                              type="button"
                              tabIndex={selected ? 0 : -1}
                              aria-selected={selected}
                              aria-controls={`panel-${tab.id}`}
                              onClick={() => setActiveTab(tab.id)}
                              className={`-mb-px border-b-2 px-3 py-3 text-xs font-semibold transition sm:px-4 sm:text-sm ${
                                selected
                                  ? "border-blue-600 text-blue-700"
                                  : "border-transparent text-slate-600 hover:text-slate-900"
                              }`}
                            >
                              {tab.label}
                            </button>
                          );
                        })}
                      </div>

                      {activeTab === "live" && (
                        <div
                          id="panel-live"
                          role="tabpanel"
                          aria-labelledby="tab-live"
                        >
                          <div className="flex items-center justify-between border-b border-slate-100 px-4 py-2.5 sm:px-5">
                            <h3 className="text-xs font-bold tracking-wide text-slate-700 uppercase">
                              Recent deliveries
                            </h3>
                            {balls.length > 8 && (
                              <button
                                type="button"
                                onClick={() => setActiveTab("commentary")}
                                className="text-xs font-semibold text-blue-700 hover:underline"
                              >
                                Full commentary ({balls.length}) →
                              </button>
                            )}
                          </div>
                          <BallFeed
                            balls={balls.slice(0, 8)}
                            loading={ballsLoading}
                            error={ballsError}
                            onRetry={loadBallsOnly}
                          />
                        </div>
                      )}

                      {activeTab === "scorecard" && (
                        <div
                          id="panel-scorecard"
                          role="tabpanel"
                          aria-labelledby="tab-scorecard"
                        >
                          <ScorecardPanel
                            match={match}
                            scorecardData={scorecardData}
                            inningsScorecards={inningsScorecards}
                            loading={ballsLoading}
                            error={ballsError}
                            onRetry={loadBallsOnly}
                          />
                        </div>
                      )}

                      {activeTab === "commentary" && (
                        <div
                          id="panel-commentary"
                          role="tabpanel"
                          aria-labelledby="tab-commentary"
                        >
                          <BallFeed
                            balls={balls}
                            loading={ballsLoading}
                            error={ballsError}
                            onRetry={loadBallsOnly}
                          />
                        </div>
                      )}

                      {activeTab === "playing-xi" && (
                        <div
                          id="panel-playing-xi"
                          role="tabpanel"
                          aria-labelledby="tab-playing-xi"
                        >
                          <PlayingXiPanel match={match} />
                        </div>
                      )}

                      {activeTab === "leaderboard" && (
                        <div
                          id="panel-leaderboard"
                          role="tabpanel"
                          aria-labelledby="tab-leaderboard"
                        >
                          <div className="border-b border-slate-100 px-4 py-2.5 sm:px-5">
                            <h3 className="text-xs font-bold tracking-wide text-slate-700 uppercase">
                              Prediction Leaderboard ({leaderboard.length})
                            </h3>
                          </div>
                          <LeaderboardPanel
                            leaderboard={leaderboard}
                            currentUserId={user?.id}
                            loading={leaderboardLoading}
                            error={leaderboardError}
                            onRetry={loadLeaderboardOnly}
                          />
                        </div>
                      )}
                    </section>
                  </div>

                  <aside
                    className="space-y-5 lg:col-start-2 lg:row-start-1"
                    aria-label="Match sidebar"
                  >
                    <PredictionPanel
                      matchStatus={match.status}
                      openTarget={openTarget}
                      user={user}
                      predictionsByKey={predictionsByKey}
                      submittingBucket={submittingBucket}
                      error={predictionError}
                      offline={isOffline}
                      onPredict={handlePredict}
                      onOpenAuth={() => {
                        setAuthMode("login");
                        setAuthModalOpen(true);
                      }}
                    />
                    <AskPanel
                      asking={askingMatch}
                      answer={askAnswer}
                      error={askError}
                      offline={isOffline}
                      onAsk={handleAskMatch}
                    />
                    <ChatPanel
                      messages={chatMessages}
                      user={user}
                      currentUserId={user?.id}
                      loading={chatLoading}
                      fetchError={chatFetchError}
                      onRetry={loadChatOnly}
                      error={chatError}
                      offline={isOffline}
                      onSend={handleSendChat}
                      onOpenAuth={() => {
                        setAuthMode("login");
                        setAuthModalOpen(true);
                      }}
                    />
                  </aside>
                </div>
              </>
            )}
          </>
        )}
      </main>

      <AuthModal
        isOpen={authModalOpen}
        initialMode={authMode}
        onClose={handleCloseAuth}
        onSuccess={handleAuthSuccess}
      />
    </div>
  );
}
