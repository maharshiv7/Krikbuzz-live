const OFFLINE_MATCHES_KEY = "krikbuzz_offline_matches_v1";
const OFFLINE_MATCH_PREFIX = "krikbuzz_offline_match_v1_";
const MAX_CACHED_BALLS = 150;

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
    const cleanMatches = matches.map(sanitizeMatchForOffline).filter(Boolean);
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
    const raw = localStorage.getItem(OFFLINE_MATCHES_KEY);
    if (!raw) {
      return null;
    }
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed?.matches)) {
      return null;
    }
    return {
      matches: parsed.matches,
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
  if (!matchId || !match) {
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
  if (!matchId) {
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
