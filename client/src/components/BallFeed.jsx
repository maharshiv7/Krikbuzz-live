function getBallBadge(ball) {
  if (ball.wicket) {
    return {
      text: "W",
      classes: "bg-rose-600 text-white",
    };
  }
  if (ball.extraType === "wide") {
    return {
      text: `${ball.extras > 1 ? `${ball.extras}` : ""}Wd`,
      classes: "bg-amber-100 text-amber-900 border border-amber-300",
    };
  }
  if (ball.extraType === "noball") {
    return {
      text: `${ball.batterRuns > 0 ? `${ball.batterRuns}+` : ""}Nb`,
      classes: "bg-amber-100 text-amber-900 border border-amber-300",
    };
  }
  if (ball.batterRuns === 6) {
    return {
      text: "6",
      classes: "bg-[#a3e635] text-[#0b1630]",
    };
  }
  if (ball.batterRuns === 4) {
    return {
      text: "4",
      classes: "bg-blue-600 text-white",
    };
  }
  const total = (ball.batterRuns || 0) + (ball.extras || 0);
  return {
    text: String(total),
    classes: "bg-slate-100 text-slate-800 border border-slate-200",
  };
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

export function BallFeed({ balls }) {
  if (!balls || balls.length === 0) {
    return (
      <div className="p-6 text-center text-sm text-slate-500">
        Waiting for the first ball to be bowled…
      </div>
    );
  }

  return (
    <ul aria-label="Ball by ball feed" className="divide-y divide-slate-100">
      {balls.map((ball) => {
        const badge = getBallBadge(ball);
        return (
          <li key={ball.seq} className="flex items-start gap-3 px-4 py-3.5 sm:px-5">
            <span className="mt-1 w-9 shrink-0 text-xs font-semibold text-slate-500 tabular-nums">
              {ball.over - 1}.{ball.ballInOver}
            </span>

            <span
              className={`mt-0.5 flex h-7 min-w-[28px] shrink-0 items-center justify-center rounded-full px-1.5 text-xs font-bold tabular-nums ${badge.classes}`}
            >
              {badge.text}
            </span>

            <div className="min-w-0 flex-1">
              <p className="text-sm font-medium text-slate-900">
                {ball.commentary || describeBall(ball)}
              </p>
              <div className="mt-0.5 flex flex-wrap items-center gap-x-2 text-xs text-slate-500">
                <span>
                  Match #{ball.matchNumber} • Inn {ball.innings}
                </span>
                <span>•</span>
                {ball.commentarySource === "ai" ? (
                  <span className="rounded bg-blue-50 px-1.5 py-0.5 text-[10px] font-semibold text-blue-700">
                    AI commentary
                  </span>
                ) : ball.commentarySource === "template" ? (
                  <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-medium text-slate-600">
                    Template
                  </span>
                ) : (
                  <span className="text-slate-400">Live update</span>
                )}
                <span>•</span>
                <span className="text-slate-400 tabular-nums">#{ball.seq}</span>
              </div>
              {ball.inningsEnded && (
                <p className="mt-1 text-xs font-semibold text-blue-700">
                  Innings {ball.innings} ended ({ball.inningsEndReason?.replace(/_/g, " ")})
                </p>
              )}
            </div>
          </li>
        );
      })}
    </ul>
  );
}
