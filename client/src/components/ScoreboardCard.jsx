export function ScoreboardCard({
  match,
  user,
  onSimulate,
  simulating,
  simulateError,
}) {
  if (!match) {
    return null;
  }

  const { scorecard } = match;
  const isAdmin = user?.role === "admin";
  const lastBall = match.lastBall;

  return (
    <section
      aria-label="Live scoreboard"
      className="rounded-2xl border border-slate-800 bg-slate-900/90 p-4 shadow-lg"
    >
      <div className="flex items-center justify-between gap-2 text-xs font-medium text-slate-400">
        <span>
          Match #{match.matchNumber} • Innings {match.innings} of 2 • {match.format}
        </span>
        <span className="rounded-full bg-emerald-500/15 px-2.5 py-0.5 text-emerald-300">
          {match.teams?.map((t) => t.shortName).join(" vs ")}
        </span>
      </div>

      <div className="mt-3 flex items-baseline justify-between gap-3">
        <div>
          <p className="text-sm font-semibold text-emerald-400">{match.battingTeam}</p>
          <p className="mt-0.5 text-3xl font-bold tracking-tight text-white tabular-nums">
            {scorecard.runs}/{scorecard.wickets}
            <span className="ml-2 text-base font-normal text-slate-400">
              ({scorecard.overs} ov)
            </span>
          </p>
        </div>

        <div className="text-right text-xs text-slate-300">
          <p>
            CRR:{" "}
            <span className="font-semibold text-white tabular-nums">
              {Number(scorecard.runRate || 0).toFixed(2)}
            </span>
          </p>
          {match.target !== null && match.target !== undefined ? (
            <p className="mt-1 text-amber-300">
              Target:{" "}
              <span className="font-semibold tabular-nums">{match.target}</span>
            </p>
          ) : (
            <p className="mt-1 text-slate-400">vs {match.bowlingTeam}</p>
          )}
        </div>
      </div>

      {lastBall?.inningsEnded && (
        <div
          role="status"
          className="mt-3 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs font-medium text-amber-200"
        >
          Innings ended ({lastBall.inningsEndReason?.replace(/_/g, " ")}) — transitioning!
        </div>
      )}

      <div className="mt-4 grid grid-cols-3 gap-2 rounded-xl bg-slate-950/70 p-2.5 text-xs">
        <div className="min-w-0">
          <p className="text-[11px] text-slate-400">Striker *</p>
          <p className="truncate font-semibold text-white">{match.striker}</p>
        </div>
        <div className="min-w-0">
          <p className="text-[11px] text-slate-400">Non-striker</p>
          <p className="truncate font-medium text-slate-200">{match.nonStriker}</p>
        </div>
        <div className="min-w-0">
          <p className="text-[11px] text-slate-400">Bowler</p>
          <p className="truncate font-medium text-emerald-300">{match.bowler}</p>
        </div>
      </div>

      {isAdmin && (
        <div className="mt-3 border-t border-slate-800 pt-3">
          <button
            type="button"
            onClick={onSimulate}
            disabled={simulating}
            className="w-full rounded-xl bg-emerald-500 px-4 py-2.5 text-sm font-semibold text-slate-950 transition hover:bg-emerald-400 disabled:cursor-not-allowed disabled:opacity-60"
          >
            {simulating ? "Bowling ball…" : "Bowl a ball (Admin)"}
          </button>
          {simulateError && (
            <p role="alert" className="mt-2 text-xs text-rose-400">
              {simulateError}
            </p>
          )}
        </div>
      )}
    </section>
  );
}
