import { formatSavedTime } from "../lib/offlineCache.js";
import { getTeamTheme } from "../lib/teamTheme.js";
import { WinProbabilityBar } from "./WinProbabilityBar.jsx";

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
          <h1 className="font-display text-xl font-extrabold tracking-tight text-slate-900 sm:text-2xl">
            Match Centre
          </h1>
          <p className="mt-0.5 text-xs text-slate-600">
            Live match hub & ball-by-ball action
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

        <div className="h-64 animate-pulse rounded-2xl bg-[#0b2764]/20" />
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

  const singleFeatured = matches.length === 1;

  return (
    <section aria-label="Match centre">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
        <div>
          <h1 className="font-display text-xl font-extrabold tracking-tight text-slate-900 sm:text-2xl">
            Match Centre
          </h1>
          <p className="mt-0.5 text-xs text-slate-700">
            Live ball-by-ball feed, both-innings scorecard, Playing XI, over predictions, AI Q&A, and fan chat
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
        <div
          className={
            singleFeatured
              ? "space-y-4"
              : "grid grid-cols-1 gap-4 md:grid-cols-2"
          }
        >
          {matches.map((m) => {
            const isLive = m.status === "live";
            const teamA = m.teams?.[0];
            const teamB = m.teams?.[1];
            const title = m.teams?.map((t) => t.name).join(" vs ") || "Cricket Match";
            const winProb = m.winProbability;
            const themeA = getTeamTheme(teamA?.name, teamA?.shortName, 0);
            const themeB = getTeamTheme(teamB?.name, teamB?.shortName, 1);

            if (singleFeatured) {
              return (
                <article
                  key={m.id}
                  data-dark-surface="true"
                  className="relative overflow-hidden rounded-3xl bg-gradient-to-br from-[#071535] via-[#0b2764] to-[#0e449b] text-white shadow-lg ring-1 ring-white/15"
                >
                  <button
                    type="button"
                    onClick={() => onOpenMatch(m.id)}
                    className="group block w-full p-5 text-left transition sm:p-7"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-xs font-semibold tracking-wide text-blue-200">
                        {m.format || "T20"} • Match #{m.matchNumber} • Featured Live Match
                      </span>
                      <span
                        className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-[11px] font-extrabold uppercase ${
                          isLive
                            ? "bg-[#a3e635] text-[#0b1630]"
                            : "bg-slate-200 text-slate-800"
                        }`}
                      >
                        {isLive && (
                          <span className="h-1.5 w-1.5 rounded-full bg-[#0b1630]" aria-hidden="true" />
                        )}
                        {isLive ? "Live" : "Completed"}
                      </span>
                    </div>

                    <div className="mt-4 flex flex-wrap items-center gap-2.5">
                      {teamA && (
                        <span className={`rounded-lg px-2.5 py-1 text-xs font-extrabold ${themeA.pillDark}`}>
                          {teamA.shortName || teamA.name}
                        </span>
                      )}
                      <span className="text-xs font-semibold text-blue-200">vs</span>
                      {teamB && (
                        <span className={`rounded-lg px-2.5 py-1 text-xs font-extrabold ${themeB.pillDark}`}>
                          {teamB.shortName || teamB.name}
                        </span>
                      )}
                    </div>

                    <h2 className="font-display mt-2.5 text-xl font-extrabold tracking-tight text-white sm:text-2xl">
                      {title}
                    </h2>

                    <div className="mt-5 grid grid-cols-1 items-center gap-5 lg:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)]">
                      <div className="space-y-2 rounded-2xl bg-[#05102b]/65 p-4 ring-1 ring-white/12">
                        {isLive ? (
                          <>
                            {m.innings === 2 && m.firstInningsScore && (
                              <div className="flex items-center justify-between text-xs text-blue-200">
                                <span className="font-medium">{m.firstInningsScore.team} (1st inn)</span>
                                <span className="font-semibold tabular-nums">
                                  {m.firstInningsScore.runs}/{m.firstInningsScore.wickets} (
                                  {m.firstInningsScore.overs} ov)
                                </span>
                              </div>
                            )}
                            <div className="flex flex-wrap items-baseline justify-between gap-2">
                              <span className="text-sm font-bold text-white">
                                {m.battingTeam}
                                <span className="ml-1.5 text-xs font-normal text-blue-200">
                                  ({m.innings === 1 ? "1st inn" : "2nd inn"})
                                </span>
                              </span>
                              <span className="font-display text-3xl font-extrabold text-white tabular-nums">
                                {m.scorecard?.runs ?? 0}/{m.scorecard?.wickets ?? 0}{" "}
                                <span className="text-sm font-medium text-blue-200">
                                  ({m.scorecard?.overs ?? "0.0"} ov)
                                </span>
                              </span>
                            </div>
                            <p className="text-xs text-blue-100 tabular-nums">
                              CRR{" "}
                              <strong className="text-white">
                                {Number(m.scorecard?.runRate || 0).toFixed(2)}
                              </strong>
                              {m.target !== null && m.target !== undefined
                                ? ` • Target ${m.target}`
                                : ""}
                              {m.striker ? ` • Batting: ${m.striker}` : ""}
                            </p>
                          </>
                        ) : (
                          <>
                            {(m.inningsScores || []).map((inn) => (
                              <div
                                key={inn.innings}
                                className="flex items-center justify-between text-sm text-blue-50"
                              >
                                <span className="font-semibold">{inn.team}</span>
                                <span className="font-bold tabular-nums">
                                  {inn.runs}/{inn.wickets} ({inn.overs} ov)
                                </span>
                              </div>
                            ))}
                            {m.result?.text && (
                              <p className="pt-1 text-xs font-bold text-[#a3e635]">
                                {m.result.text}
                              </p>
                            )}
                          </>
                        )}
                      </div>

                      {winProb && <WinProbabilityBar winProbability={winProb} dark />}
                    </div>

                    <div className="mt-5 flex flex-wrap items-center justify-between gap-3 border-t border-white/15 pt-4 text-xs">
                      <div className="flex flex-wrap gap-1.5 text-[11px] font-medium text-blue-100">
                        {["Ball-by-Ball", "Both-Innings Scorecard", "Over Predictions", "Fan Chat", "AI Stats"].map(
                          (tag) => (
                            <span
                              key={tag}
                              className="rounded-full bg-white/10 px-2.5 py-0.5 ring-1 ring-white/10"
                            >
                              {tag}
                            </span>
                          )
                        )}
                      </div>
                      <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-[#a3e635] px-4 py-1.5 text-xs font-extrabold text-[#0b1630] shadow-sm transition group-hover:bg-[#bef264]">
                        Open match →
                      </span>
                    </div>
                  </button>
                </article>
              );
            }

            return (
              <article
                key={m.id}
                className={`rounded-2xl border bg-white p-4 shadow-sm transition sm:p-5 ${isLive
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
                      className={`rounded-full px-2.5 py-0.5 text-[11px] font-bold uppercase ${isLive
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

                  <div className="mt-4 flex items-center justify-between gap-2 border-t border-slate-100 pt-3 text-xs">
                    <span className="text-slate-600">View details</span>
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
