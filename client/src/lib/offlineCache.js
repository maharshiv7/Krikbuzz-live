export const ALLOWED_MATCH_ID = "demo";
const OFFLINE_MATCHES_KEY = "krikbuzz_offline_matches_v1";
const OFFLINE_MATCH_PREFIX = "krikbuzz_offline_match_v1_";
const MAX_CACHED_BALLS = 150;

export function purgeRemovedMatchCaches() {
  try {
    const keysToDelete = [];
    for (let i = 0; i < localStorage.length; i += 1) {
      const key = localStorage.key(i);
      if (
        key &&
        key.startsWith(OFFLINE_MATCH_PREFIX) &&
        key !== `${OFFLINE_MATCH_PREFIX}${ALLOWED_MATCH_ID}`
      ) {
        keysToDelete.push(key);
      }
    }
    for (const key of keysToDelete) {
      localStorage.removeItem(key);
    }

    const rawMatches = localStorage.getItem(OFFLINE_MATCHES_KEY);
    if (rawMatches) {
      const parsed = JSON.parse(rawMatches);
      if (Array.isArray(parsed?.matches)) {
        const filtered = parsed.matches.filter((m) => m?.id === ALLOWED_MATCH_ID);
        if (filtered.length !== parsed.matches.length) {
          if (filtered.length === 0) {
            localStorage.removeItem(OFFLINE_MATCHES_KEY);
          } else {
            localStorage.setItem(
              OFFLINE_MATCHES_KEY,
              JSON.stringify({ matches: filtered, savedAt: parsed.savedAt || null })
            );
          }
        }
      }
    }
  } catch {
    // ignore storage errors
  }
}

function sanitizeMatchForOffline(match) {
  if (!match || typeof match !== "object") {
    return null;
  }
  return {
    id: match.id,
    format: match.format,
    status: match.status,
    matchNumber: match.matchNumber,
    innings: match.innings,
    battingTeam: match.battingTeam,
    bowlingTeam: match.bowlingTeam,
    striker: match.striker || null,
    nonStriker: match.nonStriker || null,
    bowler: match.bowler || null,
    target: match.target ?? null,
    firstInningsScore: match.firstInningsScore || null,
    inningsScores: Array.isArray(match.inningsScores) ? match.inningsScores : undefined,
    teams: Array.isArray(match.teams) ? match.teams : [],
    scorecard: match.scorecard || null,
    lastSeq: match.lastSeq ?? 0,
    lastBall: match.lastBall || null,
    result: match.result || null,
    winProbability: match.winProbability || null,
  };
}

export function saveOfflineMatches(matches, savedAt = new Date().toISOString()) {
  if (!Array.isArray(matches)) {
    return;
  }
  try {
    purgeRemovedMatchCaches();
    const cleanMatches = matches
      .map(sanitizeMatchForOffline)
      .filter((m) => m && m.id === ALLOWED_MATCH_ID);
    localStorage.setItem(
      OFFLINE_MATCHES_KEY,
      JSON.stringify({ matches: cleanMatches, savedAt })
    );
  } catch {
    // ignore storage quota failures
  }
}

export function loadOfflineMatches() {
  try {
    purgeRemovedMatchCaches();
    const raw = localStorage.getItem(OFFLINE_MATCHES_KEY);
    if (!raw) {
      return null;
    }
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed?.matches)) {
      return null;
    }
    const clean = parsed.matches.filter((m) => m?.id === ALLOWED_MATCH_ID);
    if (clean.length === 0) {
      return null;
    }
    return {
      matches: clean,
      savedAt: parsed.savedAt || null,
    };
  } catch {
    return null;
  }
}

export function saveOfflineMatchSnapshot(
  matchId,
  { match, balls },
  savedAt = new Date().toISOString()
) {
  if (!matchId || matchId !== ALLOWED_MATCH_ID || !match || match.id !== ALLOWED_MATCH_ID) {
    return null;
  }
  try {
    const payload = {
      match: sanitizeMatchForOffline(match),
      balls: Array.isArray(balls) ? balls.slice(0, MAX_CACHED_BALLS) : [],
      savedAt,
    };
    localStorage.setItem(
      `${OFFLINE_MATCH_PREFIX}${matchId}`,
      JSON.stringify(payload)
    );
    return savedAt;
  } catch {
    return null;
  }
}

export function loadOfflineMatchSnapshot(matchId) {
  purgeRemovedMatchCaches();
  if (!matchId || matchId !== ALLOWED_MATCH_ID) {
    return null;
  }
  try {
    const raw = localStorage.getItem(`${OFFLINE_MATCH_PREFIX}${matchId}`);
    if (!raw) {
      return null;
    }
    const parsed = JSON.parse(raw);
    if (!parsed?.match) {
      return null;
    }
    return {
      match: parsed.match,
      balls: Array.isArray(parsed.balls) ? parsed.balls : [],
      savedAt: parsed.savedAt || null,
    };
  } catch {
    return null;
  }
}

export function formatSavedTime(isoString) {
  if (!isoString) {
    return "earlier";
  }
  const date = new Date(isoString);
  if (Number.isNaN(date.getTime())) {
    return "earlier";
  }
  const now = new Date();
  const sameDay =
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate();

  const timePart = date.toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
  if (sameDay) {
    return timePart;
  }
  return `${date.toLocaleDateString([], { month: "short", day: "numeric" })} ${timePart}`;
}
