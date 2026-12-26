import { formatSavedTime } from "../lib/offlineCache.js";

export function HomePage({
  matches,
  loading,
  slowWakeup,
  error,
  offline = false,
  savedAt = null,
  onRetry,
  onOpenMatch,
}) {
  if (loading && matches.length === 0) {
    return (
      <section aria-label="Matches loading" className="space-y-4" aria-busy="true">
        <div>
          <h1 className="text-xl font-extrabold tracking-tight text-slate-900 sm:text-2xl">
            Match Centre
          </h1>
          <p className="mt-0.5 text-xs text-slate-600">
            Live and recent completed matches
          </p>
        </div>

        {slowWakeup && (
          <div
            role="status"
            aria-live="polite"
            className="rounded-xl border border-blue-200 bg-blue-50 px-4 py-3 text-xs font-medium text-blue-900"
          >
            Waking up the live server — free hosting can take 20–40 seconds on the first visit.
          </div>
        )}

        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          <div className="h-44 animate-pulse rounded-2xl bg-white" />
          <div className="h-44 animate-pulse rounded-2xl bg-white" />
        </div>
      </section>
    );
  }

  if (error && matches.length === 0) {
    return (
      <div
        role="alert"
        className="rounded-2xl border border-rose-200 bg-white p-6 text-center shadow-sm"
      >
        <p className="text-sm font-semibold text-rose-700">{error}</p>
        <p className="mt-1 text-xs text-slate-600">
          If this is your first visit, the server may still be waking up.
        </p>
        <button
          type="button"
          onClick={onRetry}
          className="mt-3 rounded-xl bg-blue-600 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-700"
        >
          Retry
        </button>
      </div>
    );
  }

  return (
    <section aria-label="Match centre">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
        <div>
          <h1 className="text-xl font-extrabold tracking-tight text-slate-900 sm:text-2xl">
            Match Centre
          </h1>
          <p className="mt-0.5 text-xs text-slate-600">
            Select a match to open live commentary, scorecard, Playing XI, predictions, and chat
          </p>
        </div>
      </div>

      {offline && matches.length > 0 && (
        <div
          role="status"
          aria-live="polite"
          className="mb-4 rounded-xl border border-rose-300 bg-rose-50 px-3.5 py-2 text-xs font-medium text-rose-900"
        >
          Offline — showing saved matches (last saved at {formatSavedTime(savedAt)}).
        </div>
      )}

      {matches.length === 0 ? (
        <div
          role="status"
          className="rounded-2xl border border-slate-200 bg-white p-6 text-center shadow-sm"
        >
          <p className="text-sm font-semibold text-slate-800">No matches available yet</p>
          <button
            type="button"
            onClick={onRetry}
            className="mt-3 rounded-xl bg-blue-600 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-700"
          >
            Retry
          </button>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          {matches.map((m) => {
            const isLive = m.status === "live";
            const teamA = m.teams?.[0];
            const teamB = m.teams?.[1];
            const title = m.teams?.map((t) => t.name).join(" vs ") || "Cricket Match";
            const winProb = m.winProbability?.teams;

            return (
              <article
                key={m.id}
                className={`rounded-2xl border bg-white p-4 shadow-sm transition sm:p-5 ${
                  isLive
                    ? "border-blue-200 ring-1 ring-blue-100"
                    : "border-slate-200/90"
                }`}
              >
                <button
                  type="button"
                  onClick={() => onOpenMatch(m.id)}
                  className="block w-full text-left"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-slate-600">
                      {m.format || "T20"} • Match #{m.matchNumber}
                    </span>
                    <span
                      className={`rounded-full px-2.5 py-0.5 text-[11px] font-bold uppercase ${
                        isLive
                          ? "bg-[#a3e635] text-[#0b1630]"
                          : "bg-slate-200 text-slate-800"
                      }`}
                    >
                      {isLive ? "Live" : "Completed"}
                    </span>
                  </div>

                  <h2 className="mt-2 text-base font-extrabold text-slate-900">
                    {title}
                  </h2>

                  {isLive ? (
                    <div className="mt-3 space-y-1.5 text-sm">
                      {m.innings === 2 && m.firstInningsScore && (
                        <div className="flex items-center justify-between text-slate-600">
                          <span className="font-medium">{m.firstInningsScore.team}</span>
                          <span className="font-semibold tabular-nums">
                            {m.firstInningsScore.runs}/{m.firstInningsScore.wickets} (
                            {m.firstInningsScore.overs} ov)
                          </span>
                        </div>
                      )}
                      <div className="flex items-center justify-between text-slate-900">
                        <span className="font-bold">
                          {m.battingTeam}
                          {m.innings === 1 ? " (1st inn)" : " (2nd inn)"}
                        </span>
                        <span className="font-extrabold tabular-nums">
                          {m.scorecard?.runs ?? 0}/{m.scorecard?.wickets ?? 0} (
                          {m.scorecard?.overs ?? "0.0"} ov)
                        </span>
                      </div>
                      <p className="text-xs text-slate-600 tabular-nums">
                        CRR {Number(m.scorecard?.runRate || 0).toFixed(2)}
                        {m.target !== null && m.target !== undefined
                          ? ` • Target ${m.target}`
                          : ""}
                      </p>
                    </div>
                  ) : (
                    <div className="mt-3 space-y-1.5 text-sm">
                      {(m.inningsScores || []).map((inn) => (
                        <div
                          key={inn.innings}
                          className="flex items-center justify-between text-slate-800"
                        >
                          <span className="font-semibold">{inn.team}</span>
                          <span className="font-bold tabular-nums">
                            {inn.runs}/{inn.wickets} ({inn.overs} ov)
                          </span>
                        </div>
                      ))}
                      {m.result?.text && (
                        <p className="pt-1 text-xs font-bold text-blue-700">
                          {m.result.text}
                        </p>
                      )}
                    </div>
                  )}

                  <div className="mt-4 flex items-center justify-between gap-2 border-t border-slate-100 pt-3 text-xs">
                    {winProb?.length === 2 ? (
                      <span className="font-medium text-slate-600 tabular-nums">
                        Est: {teamA?.shortName || teamA?.name} {winProb[0].probability}% •{" "}
                        {teamB?.shortName || teamB?.name} {winProb[1].probability}%
                      </span>
                    ) : (
                      <span className="text-slate-600">View details</span>
                    )}
                    <span className="shrink-0 font-bold text-blue-700">
                      Open match →
                    </span>
                  </div>
                </button>
              </article>
            );
          })}
        </div>
      )}
    </section>
  );
}
