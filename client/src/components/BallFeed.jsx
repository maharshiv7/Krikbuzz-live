function getBallBadge(ball) {
  if (ball.wicket) {
    return {
      text: "W",
      classes: "bg-rose-500 text-white",
    };
  }
  if (ball.extraType === "wide") {
    return {
      text: `${ball.extras > 1 ? `${ball.extras}` : ""}WD`,
      classes: "bg-amber-500/20 text-amber-300 border border-amber-500/40",
    };
  }
  if (ball.extraType === "noball") {
    return {
      text: `${ball.batterRuns > 0 ? `${ball.batterRuns}+` : ""}NB`,
      classes: "bg-amber-500/20 text-amber-300 border border-amber-500/40",
    };
  }
  if (ball.batterRuns === 6) {
    return {
      text: "6",
      classes: "bg-emerald-500 text-slate-950",
    };
  }
  if (ball.batterRuns === 4) {
    return {
      text: "4",
      classes: "bg-sky-500 text-slate-950",
    };
  }
  const total = (ball.batterRuns || 0) + (ball.extras || 0);
  return {
    text: String(total),
    classes: "bg-slate-800 text-slate-200",
  };
}

function describeBall(ball) {
  const total = (ball.batterRuns || 0) + (ball.extras || 0);
  if (ball.wicket) {
    return `OUT! ${ball.wicket.playerOut} (${ball.wicket.kind})`;
  }
  if (ball.extraType) {
    const extraLabel =
      ball.extraType === "wide"
        ? "Wide"
        : ball.extraType === "noball"
          ? "No-ball"
          : ball.extraType === "legbye"
            ? "Leg bye"
            : "Bye";
    return `${extraLabel} • ${total} ${total === 1 ? "run" : "runs"}`;
  }
  if (ball.batterRuns === 0) {
    return "Dot ball";
  }
  if (ball.batterRuns === 4) {
    return "FOUR! Driven to the boundary";
  }
  if (ball.batterRuns === 6) {
    return "SIX! Cleanly over the ropes";
  }
  return `${ball.batterRuns} ${ball.batterRuns === 1 ? "run" : "runs"}`;
}

export function BallFeed({ balls }) {
  if (!balls || balls.length === 0) {
    return (
      <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-6 text-center text-sm text-slate-400">
        Waiting for the first ball to be bowled…
      </div>
    );
  }

  return (
    <ul aria-label="Ball by ball feed" className="space-y-2">
      {balls.map((ball) => {
        const badge = getBallBadge(ball);
        return (
          <li
            key={ball.seq}
            className="flex items-start gap-3 rounded-xl border border-slate-800/90 bg-slate-900/80 p-3"
          >
            <div className="flex shrink-0 flex-col items-center gap-1">
              <span
                className={`flex h-9 w-9 items-center justify-center rounded-full text-xs font-bold ${badge.classes}`}
              >
                {badge.text}
              </span>
              <span className="text-[11px] font-medium text-slate-400 tabular-nums">
                {ball.over - 1}.{ball.ballInOver}
              </span>
            </div>

            <div className="min-w-0 flex-1">
              <div className="flex items-center justify-between gap-2 text-xs text-slate-400">
                <span className="truncate">
                  {ball.bowler} to <strong className="text-slate-200">{ball.striker}</strong>
                </span>
                <span className="shrink-0 text-[11px] text-slate-500 tabular-nums">
                  #{ball.seq}
                </span>
              </div>
              <p className="mt-0.5 text-sm font-medium text-white">
                {describeBall(ball)}
              </p>
              {ball.inningsEnded && (
                <p className="mt-1 text-xs font-medium text-amber-300">
                  End of Innings {ball.innings} ({ball.inningsEndReason?.replace(/_/g, " ")})
                </p>
              )}
            </div>
          </li>
        );
      })}
    </ul>
  );
}
