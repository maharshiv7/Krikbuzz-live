import { useEffect, useRef, useState } from "react";

const PAGE_SIZE = 25;

function getBallBadge(ball) {
  if (ball.wicket) {
    return {
      text: "W",
      srLabel: "Wicket",
      classes: "bg-rose-600 text-white",
    };
  }
  if (ball.extraType === "wide") {
    return {
      text: `${ball.extras > 1 ? `${ball.extras}` : ""}Wd`,
      srLabel: `Wide ball, ${ball.extras} extra runs`,
      classes: "bg-amber-100 text-amber-950 border border-amber-300",
    };
  }
  if (ball.extraType === "noball") {
    return {
      text: `${ball.batterRuns > 0 ? `${ball.batterRuns}+` : ""}Nb`,
      srLabel: `No-ball, ${(ball.batterRuns || 0) + (ball.extras || 0)} runs`,
      classes: "bg-amber-100 text-amber-950 border border-amber-300",
    };
  }
  if (ball.batterRuns === 6) {
    return {
      text: "6",
      srLabel: "Six runs",
      classes: "bg-[#a3e635] text-[#0b1630]",
    };
  }
  if (ball.batterRuns === 4) {
    return {
      text: "4",
      srLabel: "Four runs",
      classes: "bg-blue-600 text-white",
    };
  }
  const total = (ball.batterRuns || 0) + (ball.extras || 0);
  return {
    text: String(total),
    srLabel: `${total} ${total === 1 ? "run" : "runs"}`,
    classes: "bg-slate-100 text-slate-800 border border-slate-300",
  };
}

function getRowHighlight(ball) {
  if (ball.wicket) {
    return "border-l-4 border-l-rose-500 bg-rose-50/45";
  }
  if (ball.batterRuns === 6) {
    return "border-l-4 border-l-[#65a30d] bg-lime-50/45";
  }
  if (ball.batterRuns === 4) {
    return "border-l-4 border-l-blue-600 bg-blue-50/40";
  }
  return "";
}

function buildOverSummaries(balls = []) {
  const map = new Map();
  for (const ball of balls) {
    const key = `${ball.matchNumber}:${ball.innings}:${ball.over}`;
    let entry = map.get(key);
    if (!entry) {
      entry = {
        over: ball.over,
        runs: 0,
        wickets: 0,
        legalBalls: 0,
        maxSeq: ball.seq,
      };
      map.set(key, entry);
    }
    entry.runs += (ball.batterRuns || 0) + (ball.extras || 0);
    if (ball.wicket) entry.wickets += 1;
    if (ball.isLegal) entry.legalBalls += 1;
    if (ball.seq > entry.maxSeq) entry.maxSeq = ball.seq;
  }
  return map;
}

function describeBall(ball) {
  const total = (ball.batterRuns || 0) + (ball.extras || 0);
  if (ball.wicket) {
    return `${ball.wicket.playerOut} is out (${ball.wicket.kind}) off ${ball.bowler}.`;
  }
  if (ball.extraType) {
    const label =
      ball.extraType === "wide"
        ? "Wide ball"
        : ball.extraType === "noball"
          ? "No-ball"
          : ball.extraType === "legbye"
            ? "Leg bye"
            : "Bye";
    return `${label} by ${ball.bowler}, ${total} ${total === 1 ? "run" : "runs"} added.`;
  }
  if (ball.batterRuns === 0) {
    return `${ball.striker} plays a dot ball to ${ball.bowler}.`;
  }
  if (ball.batterRuns === 4) {
    return `FOUR! ${ball.striker} drives ${ball.bowler} to the boundary.`;
  }
  if (ball.batterRuns === 6) {
    return `SIX! ${ball.striker} sends ${ball.bowler} over the ropes.`;
  }
  return `${ball.striker} takes ${ball.batterRuns} ${ball.batterRuns === 1 ? "run" : "runs"} off ${ball.bowler}.`;
}

export function BallFeed({
  balls,
  loading = false,
  error = "",
  onRetry = null,
}) {
  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE);
  const [pausedHeadSeq, setPausedHeadSeq] = useState(null);
  const containerRef = useRef(null);
  const latestIncomingSeq = balls?.[0]?.seq ?? 0;

  useEffect(() => {
    function handleWindowScroll() {
      if (!containerRef.current) return;
      const rect = containerRef.current.getBoundingClientRect();
      // When scrolled far past the top of the feed (reading older balls), pause head prepending
      // so the viewport does not jump every 2.5 seconds.
      if (rect.top < -160) {
        setPausedHeadSeq((prev) => (prev === null ? latestIncomingSeq : prev));
      } else {
        setPausedHeadSeq(null);
      }
    }

    window.addEventListener("scroll", handleWindowScroll, { passive: true });
    return () => window.removeEventListener("scroll", handleWindowScroll);
  }, [latestIncomingSeq]);

  if (loading && (!balls || balls.length === 0)) {
    return (
      <div className="p-6 text-center text-sm text-slate-600" aria-busy="true">
        Loading ball-by-ball commentary…
      </div>
    );
  }

  if (error && (!balls || balls.length === 0)) {
    return (
      <div role="alert" className="p-6 text-center">
        <p className="text-sm font-medium text-rose-700">{error}</p>
        {onRetry && (
          <button
            type="button"
            onClick={onRetry}
            className="mt-3 rounded-xl bg-blue-600 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-700"
          >
            Retry
          </button>
        )}
      </div>
    );
  }

  if (!balls || balls.length === 0) {
    return (
      <div className="p-6 text-center text-sm text-slate-600">
        Waiting for the first ball to be bowled…
      </div>
    );
  }

  const displayedAll =
    pausedHeadSeq !== null
      ? balls.filter((b) => b.seq <= pausedHeadSeq)
      : balls;
  const hiddenNewCount =
    pausedHeadSeq !== null
      ? balls.filter((b) => b.seq > pausedHeadSeq).length
      : 0;
  const sliced = displayedAll.slice(0, visibleCount);
  const remainingOlder = Math.max(0, displayedAll.length - sliced.length);

  function jumpToLatest() {
    setPausedHeadSeq(null);
    containerRef.current?.scrollIntoView?.({ behavior: "smooth", block: "start" });
  }

  const overSummaries = buildOverSummaries(balls);

  return (
    <div ref={containerRef}>
      {hiddenNewCount > 0 && (
        <div className="sticky top-[56px] z-10 flex items-center justify-between gap-2 border-b border-blue-200 bg-blue-50 px-4 py-2 text-xs">
          <span className="font-medium text-blue-900">
            Paused while reading older balls ({hiddenNewCount} new{" "}
            {hiddenNewCount === 1 ? "ball" : "balls"})
          </span>
          <button
            type="button"
            onClick={jumpToLatest}
            className="rounded-lg bg-blue-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-blue-700"
          >
            Jump to latest
          </button>
        </div>
      )}

      <ul aria-label="Ball by ball feed" className="divide-y divide-slate-100">
        {sliced.map((ball) => {
          const badge = getBallBadge(ball);
          const overKey = `${ball.matchNumber}:${ball.innings}:${ball.over}`;
          const overMeta = overSummaries.get(overKey);
          const showOverSummary =
            overMeta && overMeta.legalBalls >= 6 && overMeta.maxSeq === ball.seq;

          return (
            <li key={ball.seq} className="overflow-hidden">
              {showOverSummary && (
                <div className="flex items-center justify-between gap-2 border-b border-slate-200/80 bg-[#0b1630]/[0.04] px-4 py-1.5 text-[11px] font-bold text-slate-700 sm:px-5">
                  <span className="tracking-wide uppercase">
                    End of Over {overMeta.over}
                  </span>
                  <span className="tabular-nums text-blue-800">
                    {overMeta.runs} {overMeta.runs === 1 ? "run" : "runs"} •{" "}
                    {overMeta.wickets}{" "}
                    {overMeta.wickets === 1 ? "wicket" : "wickets"}
                  </span>
                </div>
              )}

              <div
                className={`flex items-start gap-3 px-4 py-3.5 sm:px-5 ${getRowHighlight(
                  ball
                )}`}
              >
                <span className="mt-1 w-9 shrink-0 text-xs font-semibold text-slate-600 tabular-nums">
                  {ball.over - 1}.{ball.ballInOver}
                </span>

                <span
                  className={`mt-0.5 flex h-7 min-w-[28px] shrink-0 items-center justify-center rounded-full px-1.5 text-xs font-bold tabular-nums shadow-2xs ${badge.classes}`}
                >
                  <span className="sr-only">{badge.srLabel}</span>
                  <span aria-hidden="true">{badge.text}</span>
                </span>

                <div className="min-w-0 flex-1">
                  <p className="text-sm font-medium text-slate-900 break-words [overflow-wrap:anywhere]">
                    {ball.commentary || describeBall(ball)}
                  </p>
                  <div className="mt-0.5 flex flex-wrap items-center gap-x-2 text-xs text-slate-600">
                    <span>
                      Match #{ball.matchNumber} • Inn {ball.innings}
                    </span>
                    <span aria-hidden="true">•</span>
                    {ball.commentarySource === "ai" ? (
                      <span className="rounded bg-blue-50 px-1.5 py-0.5 text-[10px] font-semibold text-blue-700">
                        AI commentary
                      </span>
                    ) : ball.commentarySource === "template" ? (
                      <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-medium text-slate-700">
                        Template
                      </span>
                    ) : (
                      <span className="text-slate-600">Live update</span>
                    )}
                  </div>
                  {ball.inningsEnded && (
                    <p className="mt-1 text-xs font-semibold text-blue-700">
                      Innings {ball.innings} ended ({ball.inningsEndReason?.replace(/_/g, " ")})
                    </p>
                  )}
                </div>
              </div>
            </li>
          );
        })}
      </ul>

      {remainingOlder > 0 && (
        <div className="border-t border-slate-100 p-3 text-center">
          <button
            type="button"
            onClick={() => setVisibleCount((c) => c + PAGE_SIZE)}
            className="rounded-xl border border-slate-200 bg-slate-50 px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-100"
          >
            Show older balls ({remainingOlder} remaining)
          </button>
        </div>
      )}
    </div>
  );
}
