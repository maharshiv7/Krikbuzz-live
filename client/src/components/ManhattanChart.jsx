import { buildOverByOverChartData } from "../lib/matchState.js";

export function ManhattanChart({ inningsBalls = [], inningsNumber = 1 }) {
  const overs = buildOverByOverChartData(inningsBalls);
  if (overs.length === 0) {
    return null;
  }

  const maxRuns = Math.max(12, ...overs.map((o) => o.runs));

  return (
    <div className="bg-slate-50/60 px-4 py-3.5 sm:px-5">
      <div className="mb-2 flex items-center justify-between gap-2">
        <p className="text-[11px] font-bold tracking-wide text-slate-700 uppercase">
          Over-by-over scoring (Inn {inningsNumber})
        </p>
        <div className="flex items-center gap-3 text-[10px] font-medium text-slate-600">
          <span className="inline-flex items-center gap-1">
            <span className="h-2 w-2 rounded-xs bg-blue-600" aria-hidden="true" />
            Runs
          </span>
          <span className="inline-flex items-center gap-1">
            <span className="h-2 w-2 rounded-full bg-rose-500" aria-hidden="true" />
            Wicket over
          </span>
        </div>
      </div>

      <div
        role="img"
        aria-label={`Innings ${inningsNumber} runs per over chart across ${overs.length} overs`}
        className="flex h-24 items-end gap-1 overflow-x-auto rounded-xl border border-slate-200/80 bg-white px-2.5 pt-4 pb-2"
      >
        {overs.map((entry) => {
          const heightPct = Math.max(8, Math.round((entry.runs / maxRuns) * 100));
          const isBig = entry.runs >= 12;
          return (
            <div
              key={entry.over}
              title={`Over ${entry.over}: ${entry.runs} runs, ${entry.wickets} wkts`}
              className="flex h-full min-w-[16px] flex-1 flex-col items-center justify-end gap-1"
            >
              <div className="flex h-full w-full flex-col items-center justify-end">
                {entry.wickets > 0 && (
                  <span
                    aria-hidden="true"
                    className="mb-0.5 h-2 w-2 shrink-0 rounded-full bg-rose-500 ring-1 ring-white"
                  />
                )}
                <div
                  style={{ height: `${heightPct}%` }}
                  className={`w-full max-w-[18px] rounded-t-sm transition-all ${
                    entry.wickets > 0
                      ? "bg-rose-500/85"
                      : isBig
                        ? "bg-[#65a30d]"
                        : "bg-blue-600/85"
                  }`}
                />
              </div>
              <span className="text-[9px] leading-none font-semibold text-slate-600 tabular-nums">
                {entry.over}
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
}
