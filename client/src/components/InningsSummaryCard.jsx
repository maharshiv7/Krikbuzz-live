function formatEndReason(reason) {
  if (reason === "all_out") return "All out";
  if (reason === "target_reached") return "Target chased";
  return "20 overs";
}

export function InningsSummaryCard({ summaries = [] }) {
  if (!Array.isArray(summaries) || summaries.length === 0) {
    return null;
  }

  return (
    <section
      id="innings-summary"
      aria-label="Innings summary"
      className="space-y-3"
    >
      {summaries.map((sum) => {
        const isAi = sum.source === "ai";
        return (
          <article
            key={sum.id || `${sum.matchNumber}:${sum.innings}`}
            className="rounded-2xl border border-blue-200/80 bg-white p-4 shadow-sm sm:p-5"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <span className="rounded-md bg-blue-50 px-2 py-0.5 text-[11px] font-bold tracking-wide text-blue-700 uppercase">
                  Innings {sum.innings} Summary
                </span>
                <span className="rounded-full bg-slate-100 px-2.5 py-0.5 text-[11px] font-semibold text-slate-700">
                  {formatEndReason(sum.endReason)}
                </span>
              </div>
              <span
                className={`rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${
                  isAi
                    ? "bg-emerald-50 text-emerald-800"
                    : "bg-slate-100 text-slate-700"
                }`}
              >
                {isAi ? "AI summary" : "Template summary"}
              </span>
            </div>

            <h3 className="mt-2.5 text-sm font-bold text-slate-900 sm:text-base">
              {sum.headline}
            </h3>

            <ol
              aria-label={`Innings ${sum.innings} highlights`}
              className="mt-2.5 space-y-2"
            >
              {(sum.highlights || []).slice(0, 3).map((line, idx) => (
                <li
                  key={idx}
                  className="flex items-start gap-2.5 rounded-xl bg-slate-50 px-3 py-2 text-xs leading-relaxed text-slate-800"
                >
                  <span
                    aria-hidden="true"
                    className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-blue-600 text-[11px] font-bold text-white"
                  >
                    {idx + 1}
                  </span>
                  <span className="break-words [overflow-wrap:anywhere]">{line}</span>
                </li>
              ))}
            </ol>
          </article>
        );
      })}
    </section>
  );
}
