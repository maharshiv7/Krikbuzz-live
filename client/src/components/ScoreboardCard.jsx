import { useEffect, useRef, useState } from "react";
import {
  MAX_INNINGS_LEGAL_BALLS,
  computePartnership,
  getCurrentOverSummary,
} from "../lib/matchState.js";
import { formatSavedTime } from "../lib/offlineCache.js";
import { getTeamTheme } from "../lib/teamTheme.js";
import { computeWinProbabilityFromMatch } from "../lib/winProbability.js";
import { WinProbabilityBar } from "./WinProbabilityBar.jsx";

function getMiniBallPill(ball) {
  if (ball.wicket) {
    return {
      text: "W",
      srLabel: `Ball ${ball.over - 1}.${ball.ballInOver}: Wicket`,
      classes: "bg-rose-500 text-white",
    };
  }
  if (ball.extraType === "wide") {
    return {
      text: `${ball.extras > 1 ? ball.extras : ""}Wd`,
      srLabel: `Ball ${ball.over - 1}.${ball.ballInOver}: Wide, ${ball.extras} runs`,
      classes: "bg-amber-300 text-slate-950",
    };
  }
  if (ball.extraType === "noball") {
    return {
      text: `${ball.batterRuns > 0 ? `${ball.batterRuns}+` : ""}Nb`,
      srLabel: `Ball ${ball.over - 1}.${ball.ballInOver}: No ball, ${(ball.batterRuns || 0) + (ball.extras || 0)} runs`,
      classes: "bg-amber-300 text-slate-950",
    };
  }
  if (ball.batterRuns === 6) {
    return {
      text: "6",
      srLabel: `Ball ${ball.over - 1}.${ball.ballInOver}: Six, 6 runs`,
      classes: "bg-[#a3e635] text-[#0b1630]",
    };
  }
  if (ball.batterRuns === 4) {
    return {
      text: "4",
      srLabel: `Ball ${ball.over - 1}.${ball.ballInOver}: Four, 4 runs`,
      classes: "bg-sky-300 text-[#0b1630]",
    };
  }
  const total = (ball.batterRuns || 0) + (ball.extras || 0);
  return {
    text: String(total),
    srLabel: `Ball ${ball.over - 1}.${ball.ballInOver}: ${total} ${total === 1 ? "run" : "runs"}`,
    classes: "bg-white/95 text-[#0b1630]",
  };
}

function StadiumBackdrop() {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 800 320"
      preserveAspectRatio="xMidYMid slice"
      className="pointer-events-none absolute inset-0 h-full w-full opacity-35"
    >
      <defs>
        <radialGradient id="stadiumGlowLeft" cx="28%" cy="18%" r="48%">
          <stop offset="0%" stopColor="#93c5fd" stopOpacity="0.65" />
          <stop offset="100%" stopColor="#0b2764" stopOpacity="0" />
        </radialGradient>
        <radialGradient id="stadiumGlowRight" cx="76%" cy="14%" r="50%">
          <stop offset="0%" stopColor="#bae6fd" stopOpacity="0.7" />
          <stop offset="100%" stopColor="#0b2764" stopOpacity="0" />
        </radialGradient>
      </defs>
      <rect width="800" height="320" fill="url(#stadiumGlowLeft)" />
      <rect width="800" height="320" fill="url(#stadiumGlowRight)" />

      {/* Left floodlight mast */}
      <g stroke="#93c5fd" strokeOpacity="0.45" strokeWidth="2.5" fill="none">
        <line x1="230" y1="78" x2="215" y2="235" />
        <line x1="252" y1="80" x2="265" y2="235" />
        <rect x="206" y="42" width="70" height="36" rx="5" fill="#dbeafe" fillOpacity="0.2" />
      </g>

      {/* Right floodlight mast */}
      <g stroke="#bfdbfe" strokeOpacity="0.5" strokeWidth="2.5" fill="none">
        <line x1="590" y1="68" x2="575" y2="225" />
        <line x1="618" y1="70" x2="632" y2="225" />
        <rect x="562" y="28" width="84" height="40" rx="6" fill="#e0f2fe" fillOpacity="0.24" />
      </g>

      {/* Curved stadium tiers */}
      <path
        d="M -20 265 Q 400 185 820 265"
        stroke="#60a5fa"
        strokeOpacity="0.35"
        strokeWidth="2"
        fill="none"
      />
      <path
        d="M -20 285 Q 400 210 820 285"
        stroke="#93c5fd"
        strokeOpacity="0.25"
        strokeWidth="1.5"
        fill="none"
      />
      <path
        d="M -20 308 Q 400 238 820 308"
        stroke="#bae6fd"
        strokeOpacity="0.2"
        strokeWidth="1.5"
        fill="none"
      />
    </svg>
  );
}

function getEventBanner(ball) {
  if (!ball) return null;
  if (ball.wicket) {
    return { label: "WICKET!", classes: "bg-rose-500 text-white shadow-rose-950/40" };
  }
  if (ball.batterRuns === 6) {
    return { label: "SIX!", classes: "bg-[#a3e635] text-[#0b1630] shadow-lime-950/30" };
  }
  if (ball.batterRuns === 4) {
    return { label: "FOUR!", classes: "bg-sky-300 text-[#0b1630] shadow-sky-950/30" };
  }
  return null;
}

export function ScoreboardCard({
  match,
  inningsBalls,
  scorecardData,
  user,
  offline = false,
  savedAt = null,
  onSimulate,
  simulating,
  simulateError,
}) {
  const [eventBanner, setEventBanner] = useState(null);
  const lastSeenSeqRef = useRef(null);
  const lastBall = match?.lastBall;

  useEffect(() => {
    if (simulating) {
      setEventBanner(null);
    }
  }, [simulating]);

  useEffect(() => {
    const seq = lastBall?.seq ?? null;
    if (seq === null) {
      return;
    }
    if (lastSeenSeqRef.current === null) {
      lastSeenSeqRef.current = seq;
      return;
    }
    if (seq > lastSeenSeqRef.current) {
      lastSeenSeqRef.current = seq;
      const banner = getEventBanner(lastBall);
      setEventBanner(banner);
      if (banner) {
        const timer = setTimeout(() => setEventBanner(null), 2200);
        return () => clearTimeout(timer);
      }
    }
  }, [lastBall]);

  if (!match) {
    return null;
  }

  const { scorecard } = match;
  const isCompleted = match.status === "completed";
  const isAdmin = user?.role === "admin";
  const currentOver = getCurrentOverSummary(inningsBalls, match);
  const partnership = computePartnership(inningsBalls, match);
  const legalInCurrentOver = currentOver.balls.filter((b) => b.isLegal).length;
  const remainingGhostBalls = Math.max(0, 6 - legalInCurrentOver);
  const winProbability = match.winProbability || computeWinProbabilityFromMatch(match);

  const battingShort =
    match.teams?.find((t) => t.name === match.battingTeam)?.shortName ||
    match.battingTeam?.slice(0, 3).toUpperCase();
  const teamTheme = getTeamTheme(match.battingTeam, battingShort);

  const runsNeeded =
    match.target !== null && match.target !== undefined
      ? Math.max(0, match.target - (scorecard.runs ?? 0))
      : null;
  const ballsRemaining = Math.max(
    0,
    MAX_INNINGS_LEGAL_BALLS - (scorecard.legalBalls ?? 0)
  );

  const strikerStats = scorecardData?.batters?.find(
    (b) => b.name === match.striker
  );
  const nonStrikerStats = scorecardData?.batters?.find(
    (b) => b.name === match.nonStriker
  );
  const bowlerStats = scorecardData?.bowlers?.find(
    (bw) => bw.name === match.bowler
  );

  return (
    <section
      id="scoreboard"
      data-dark-surface="true"
      aria-label="Live scoreboard"
      className="relative overflow-hidden rounded-2xl bg-gradient-to-br from-[#071535] via-[#0b2764] to-[#0e449b] p-4 text-white shadow-md sm:p-6"
    >
      <StadiumBackdrop />

      <div className="relative z-10">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2.5">
            <span
              className={`inline-flex h-7 items-center rounded-md px-2.5 text-xs font-extrabold tracking-wide ${teamTheme.pillDark}`}
            >
              {battingShort}
            </span>
            <p className="font-display text-sm font-bold text-white sm:text-base">
              {match.battingTeam}
            </p>
            <span className="text-xs text-blue-200">
              {isCompleted
                ? "Completed"
                : match.innings === 1
                  ? "1st innings"
                  : "2nd innings"}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {eventBanner && (
              <span
                role="status"
                aria-live="polite"
                className={`rounded-full px-3 py-1 text-xs font-extrabold tracking-wider uppercase shadow-sm ${eventBanner.classes}`}
              >
                {eventBanner.label}
              </span>
            )}
            {offline && (
              <span
                role="status"
                className="rounded-md border border-rose-300/60 bg-rose-950/80 px-2 py-1 text-[11px] font-bold text-rose-100"
              >
                Offline • Saved {formatSavedTime(savedAt)}
              </span>
            )}
            {isAdmin && !isCompleted && (
              <button
                type="button"
                onClick={onSimulate}
                disabled={simulating || offline}
                className="rounded-lg bg-[#a3e635] px-3 py-1.5 text-xs font-bold text-[#0b1630] shadow-sm transition hover:bg-[#bef264] disabled:cursor-not-allowed disabled:opacity-60"
              >
                {simulating ? "Bowling…" : "Bowl a ball"}
              </button>
            )}
          </div>
        </div>

        <div className="mt-3 flex flex-wrap items-baseline gap-x-3 gap-y-1">
          <p className="font-display text-4xl font-extrabold tracking-tight text-white tabular-nums sm:text-5xl">
            {scorecard.runs}/{scorecard.wickets}
          </p>
          <span className="text-base font-medium text-blue-100 tabular-nums sm:text-lg">
            ({scorecard.overs} ov)
          </span>
        </div>

        <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-blue-100 sm:text-sm">
          <span>
            CRR{" "}
            <strong className="font-semibold text-white tabular-nums">
              {Number(scorecard.runRate || 0).toFixed(2)}
            </strong>
          </span>
          {(partnership.balls > 0 || partnership.runs > 0) && (
            <span className="rounded-md bg-white/10 px-2 py-0.5 text-xs font-medium text-blue-50 tabular-nums ring-1 ring-white/10">
              P&apos;ship <strong className="text-white">{partnership.runs}</strong>
              <span className="text-blue-200">({partnership.balls})</span>
            </span>
          )}
          {isCompleted && match.firstInningsScore ? (
            <span className="text-blue-100 tabular-nums">
              {match.firstInningsScore.team}: {match.firstInningsScore.runs}/
              {match.firstInningsScore.wickets} ({match.firstInningsScore.overs} ov)
            </span>
          ) : runsNeeded !== null ? (
            <span className="font-medium text-blue-50">
              Need{" "}
              <strong className="text-[#a3e635] tabular-nums">{runsNeeded}</strong>{" "}
              off{" "}
              <strong className="text-white tabular-nums">{ballsRemaining}</strong>
              <span className="ml-2 text-blue-200">(Target {match.target})</span>
            </span>
          ) : (
            <span className="text-blue-200">vs {match.bowlingTeam}</span>
          )}
        </div>

        {isCompleted && match.result?.text && (
          <div
            role="status"
            className="mt-3 rounded-lg border border-[#a3e635]/40 bg-[#a3e635]/15 px-3 py-2 text-xs font-bold text-[#ecfccb]"
          >
            Result: {match.result.text}
          </div>
        )}

        {!isCompleted && lastBall?.inningsEnded && (
          <div
            role="status"
            className="mt-3 rounded-lg border border-amber-300/35 bg-amber-400/15 px-3 py-1.5 text-xs font-medium text-amber-100"
          >
            Innings ended ({lastBall.inningsEndReason?.replace(/_/g, " ")}) — starting next innings
          </div>
        )}

        {winProbability && (
          <div className="mt-4">
            <WinProbabilityBar winProbability={winProbability} dark />
          </div>
        )}

        <div className="mt-4 grid grid-cols-1 gap-2 text-xs sm:grid-cols-3">
          <div className="min-w-0 rounded-xl bg-[#05102b]/65 px-3 py-2.5 ring-1 ring-white/12">
            <div className="flex items-center justify-between gap-2">
              <p className="text-[11px] font-medium text-blue-200">Striker *</p>
              {strikerStats && (
                <span className="text-[10px] text-blue-200/90 tabular-nums">
                  SR {strikerStats.strikeRate.toFixed(0)}
                </span>
              )}
            </div>
            <p className="mt-0.5 truncate font-semibold text-white">
              {match.striker}
              <span className="sr-only"> (on strike)</span>
              {strikerStats && (
                <span className="ml-1.5 font-normal text-blue-100 tabular-nums">
                  {strikerStats.runs}({strikerStats.balls})
                </span>
              )}
            </p>
          </div>
          <div className="min-w-0 rounded-xl bg-[#05102b]/65 px-3 py-2.5 ring-1 ring-white/12">
            <div className="flex items-center justify-between gap-2">
              <p className="text-[11px] font-medium text-blue-200">Non-striker</p>
              {nonStrikerStats && (
                <span className="text-[10px] text-blue-200/90 tabular-nums">
                  SR {nonStrikerStats.strikeRate.toFixed(0)}
                </span>
              )}
            </div>
            <p className="mt-0.5 truncate font-medium text-blue-50">
              {match.nonStriker}
              {nonStrikerStats && (
                <span className="ml-1.5 font-normal text-blue-100 tabular-nums">
                  {nonStrikerStats.runs}({nonStrikerStats.balls})
                </span>
              )}
            </p>
          </div>
          <div className="min-w-0 rounded-xl bg-[#05102b]/65 px-3 py-2.5 ring-1 ring-white/12">
            <div className="flex items-center justify-between gap-2">
              <p className="text-[11px] font-medium text-blue-200">Bowler</p>
              {bowlerStats && (
                <span className="text-[10px] text-blue-200/90 tabular-nums">
                  Econ {bowlerStats.economy.toFixed(1)}
                </span>
              )}
            </div>
            <p className="mt-0.5 truncate font-semibold text-[#a3e635]">
              {match.bowler}
              <span className="sr-only"> (current bowler)</span>
              {bowlerStats && (
                <span className="ml-1.5 font-normal text-blue-100 tabular-nums">
                  {bowlerStats.wickets}-{bowlerStats.runs} ({bowlerStats.overs})
                </span>
              )}
            </p>
          </div>
        </div>

        <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-white/15 pt-3">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="mr-1 text-xs font-medium text-blue-100">
              Over {currentOver.overNumber}
            </span>
            {currentOver.balls.length === 0 ? (
              <span className="text-xs text-blue-100">Waiting for first ball…</span>
            ) : (
              <>
                {currentOver.balls.map((b) => {
                  const pill = getMiniBallPill(b);
                  return (
                    <span
                      key={b.seq}
                      title={pill.srLabel}
                      className={`inline-flex h-7 min-w-[28px] items-center justify-center rounded-full px-1.5 text-xs font-bold tabular-nums shadow-xs ${pill.classes}`}
                    >
                      <span className="sr-only">{pill.srLabel}</span>
                      <span aria-hidden="true">{pill.text}</span>
                    </span>
                  );
                })}
                {Array.from({ length: remainingGhostBalls }).map((_, idx) => (
                  <span
                    key={`ghost-${idx}`}
                    aria-hidden="true"
                    className="inline-flex h-7 w-7 rounded-full border border-dashed border-white/25 bg-white/[0.04]"
                  />
                ))}
              </>
            )}
          </div>

          <span className="text-xs font-bold text-[#a3e635] tabular-nums">
            {currentOver.runs} {currentOver.runs === 1 ? "run" : "runs"}
          </span>
        </div>

        {simulateError && (
          <p
            role="alert"
            className="mt-2 rounded-lg border border-rose-300/40 bg-rose-950/90 px-3 py-1.5 text-xs font-medium text-rose-100"
          >
            {simulateError}
          </p>
        )}
      </div>
    </section>
  );
}
