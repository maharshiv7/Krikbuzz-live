import { useState } from "react";
import { ManhattanChart } from "./ManhattanChart.jsx";

function InningsScorecardSection({ match, entry }) {
  const {
    inningsNumber,
    battingTeam,
    bowlingTeam,
    scorecardData,
    inningsBalls,
    isCurrent,
  } = entry;
  const { batters, bowlers, extras, totalRuns, totalWickets, overs, runRate } =
    scorecardData;

  if (batters.length === 0 && bowlers.length === 0) {
    return (
      <div className="p-5 text-center text-sm text-slate-600">
        No balls bowled in Innings {inningsNumber} ({battingTeam}) yet. Scorecard updates on the first ball.
      </div>
    );
  }

  const extraParts = [
    extras.wides > 0 ? `w ${extras.wides}` : null,
    extras.noballs > 0 ? `nb ${extras.noballs}` : null,
    extras.byes > 0 ? `b ${extras.byes}` : null,
    extras.legbyes > 0 ? `lb ${extras.legbyes}` : null,
  ].filter(Boolean);

  return (
    <div className="divide-y divide-slate-200">
      <div className="flex flex-wrap items-center justify-between gap-2 bg-slate-50/90 px-4 py-2.5 sm:px-5">
        <div className="flex items-center gap-2">
          <span className="rounded-md bg-[#0b1630] px-2 py-0.5 text-[11px] font-bold text-white">
            Inn {inningsNumber}
          </span>
          <h3 className="text-xs font-bold tracking-wide text-slate-900 uppercase">
            {battingTeam} vs {bowlingTeam}
          </h3>
          {isCurrent && (
            <span className="rounded-full bg-[#a3e635] px-2 py-0.5 text-[10px] font-bold text-[#0b1630]">
              Current
            </span>
          )}
        </div>
        <span className="text-xs font-bold text-slate-800 tabular-nums">
          {totalRuns}/{totalWickets} ({overs} ov, RR {runRate.toFixed(2)})
        </span>
      </div>

      <div className="p-4 sm:px-5">
        <div className="mb-3 flex items-center justify-between gap-2">
          <h4 className="text-xs font-bold tracking-wide text-slate-700 uppercase">
            {battingTeam} — Batting (Inn {inningsNumber})
          </h4>
          <span className="text-xs font-semibold text-slate-600 tabular-nums">
            {totalRuns}/{totalWickets} ({overs} ov)
          </span>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <caption className="sr-only">
              {battingTeam} batting scorecard for innings {inningsNumber}
            </caption>
            <thead>
              <tr className="border-b border-slate-200 text-[11px] font-semibold text-slate-600">
                <th scope="col" className="py-2 pr-2">
                  Batter
                </th>
                <th scope="col" aria-label="Runs" className="px-1.5 py-2 text-right">
                  R
                </th>
                <th scope="col" aria-label="Balls faced" className="px-1.5 py-2 text-right">
                  B
                </th>
                <th scope="col" aria-label="Fours" className="px-1.5 py-2 text-right">
                  4s
                </th>
                <th scope="col" aria-label="Sixes" className="px-1.5 py-2 text-right">
                  6s
                </th>
                <th scope="col" aria-label="Strike rate" className="py-2 pl-1.5 text-right">
                  SR
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {batters.map((batter) => {
                const isStriker = isCurrent && batter.name === match.striker && !batter.isOut;
                return (
                  <tr key={batter.name}>
                    <td className="max-w-[150px] py-2 pr-2 sm:max-w-none">
                      <p className="font-semibold text-slate-900 break-words [overflow-wrap:anywhere]">
                        {batter.name}
                        {isStriker && (
                          <>
                            {" *"}
                            <span className="sr-only"> (on strike)</span>
                          </>
                        )}
                        {batter.runs >= 100 ? (
                          <span className="ml-1.5 inline-block rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-bold text-amber-900">
                            100
                          </span>
                        ) : batter.runs >= 50 ? (
                          <span className="ml-1.5 inline-block rounded bg-emerald-100 px-1.5 py-0.5 text-[10px] font-bold text-emerald-900">
                            50
                          </span>
                        ) : null}
                      </p>
                      <p className="text-[11px] text-slate-600">{batter.dismissal}</p>
                    </td>
                    <td className="px-1.5 py-2 text-right font-bold text-slate-900 tabular-nums">
                      {batter.runs}
                    </td>
                    <td className="px-1.5 py-2 text-right text-slate-600 tabular-nums">
                      {batter.balls}
                    </td>
                    <td className="px-1.5 py-2 text-right text-slate-600 tabular-nums">
                      {batter.fours}
                    </td>
                    <td className="px-1.5 py-2 text-right text-slate-600 tabular-nums">
                      {batter.sixes}
                    </td>
                    <td className="py-2 pl-1.5 text-right text-slate-600 tabular-nums">
                      {batter.strikeRate.toFixed(1)}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>

        <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-slate-200 pt-2.5 text-xs">
          <span className="text-slate-600">
            Extras: <strong className="text-slate-900">{extras.total}</strong>
            {extraParts.length > 0 && (
              <span className="ml-1 text-slate-600">({extraParts.join(", ")})</span>
            )}
          </span>
          <span className="font-semibold text-slate-800 tabular-nums">
            Total {totalRuns}/{totalWickets} ({overs} ov, RR {runRate.toFixed(2)})
          </span>
        </div>
      </div>

      <div className="p-4 sm:px-5">
        <h4 className="mb-3 text-xs font-bold tracking-wide text-slate-700 uppercase">
          {bowlingTeam} — Bowling
        </h4>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <caption className="sr-only">
              {bowlingTeam} bowling figures for innings {inningsNumber}
            </caption>
            <thead>
              <tr className="border-b border-slate-200 text-[11px] font-semibold text-slate-600">
                <th scope="col" className="py-2 pr-2">
                  Bowler
                </th>
                <th scope="col" aria-label="Overs" className="px-1.5 py-2 text-right">
                  O
                </th>
                <th scope="col" aria-label="Maidens" className="px-1.5 py-2 text-right">
                  M
                </th>
                <th scope="col" aria-label="Runs conceded" className="px-1.5 py-2 text-right">
                  R
                </th>
                <th scope="col" aria-label="Wickets" className="px-1.5 py-2 text-right">
                  W
                </th>
                <th scope="col" aria-label="Economy rate" className="py-2 pl-1.5 text-right">
                  Econ
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {bowlers.map((bowler) => (
                <tr key={bowler.name}>
                  <td className="max-w-[150px] py-2 pr-2 font-semibold text-slate-900 break-words [overflow-wrap:anywhere] sm:max-w-none">
                    {bowler.name}
                    {isCurrent && bowler.name === match.bowler && (
                      <>
                        {" *"}
                        <span className="sr-only"> (current bowler)</span>
                      </>
                    )}
                  </td>
                  <td className="px-1.5 py-2 text-right text-slate-700 tabular-nums">
                    {bowler.overs}
                  </td>
                  <td className="px-1.5 py-2 text-right text-slate-600 tabular-nums">
                    {bowler.maidens}
                  </td>
                  <td className="px-1.5 py-2 text-right text-slate-700 tabular-nums">
                    {bowler.runs}
                  </td>
                  <td className="px-1.5 py-2 text-right font-bold text-slate-900 tabular-nums">
                    {bowler.wickets}
                  </td>
                  <td className="py-2 pl-1.5 text-right text-slate-600 tabular-nums">
                    {bowler.economy.toFixed(2)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {Array.isArray(inningsBalls) && inningsBalls.length > 0 && (
        <ManhattanChart
          inningsBalls={inningsBalls}
          inningsNumber={inningsNumber}
        />
      )}
    </div>
  );
}

export function ScorecardPanel({
  match,
  scorecardData,
  inningsScorecards = null,
  loading = false,
  error = "",
  onRetry = null,
}) {
  const [selectedInnings, setSelectedInnings] = useState("all");

  const entries =
    Array.isArray(inningsScorecards) && inningsScorecards.length > 0
      ? inningsScorecards
      : match && scorecardData
        ? [
            {
              inningsNumber: match.innings,
              battingTeam: match.battingTeam,
              bowlingTeam: match.bowlingTeam,
              scorecardData,
              isCurrent: true,
            },
          ]
        : [];

  const hasAnyBalls = entries.some(
    (e) =>
      (e.scorecardData?.batters?.length || 0) > 0 ||
      (e.scorecardData?.bowlers?.length || 0) > 0
  );

  if (loading && !hasAnyBalls) {
    return (
      <div className="p-6 text-center text-sm text-slate-600" aria-busy="true">
        Loading scorecard…
      </div>
    );
  }

  if (error && !hasAnyBalls) {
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

  if (!match || entries.length === 0) {
    return null;
  }

  if (!hasAnyBalls) {
    return (
      <div className="p-6 text-center text-sm text-slate-600">
        No balls bowled in Innings {match.innings} yet. Scorecard updates on the first ball.
      </div>
    );
  }

  const visibleEntries =
    selectedInnings === "all" || entries.length === 1
      ? entries
      : entries.filter((e) => e.inningsNumber === selectedInnings);

  return (
    <div aria-label="Innings scorecard" className="divide-y divide-slate-200">
      {entries.length > 1 && (
        <div className="flex flex-wrap items-center gap-1.5 px-4 py-2.5 sm:px-5">
          <span className="mr-1 text-[11px] font-semibold text-slate-600">Show:</span>
          {[
            { id: "all", label: "Both innings" },
            ...entries.map((e) => ({
              id: e.inningsNumber,
              label: `${e.inningsNumber === 1 ? "1st" : "2nd"} Innings`,
            })),
          ].map((opt) => {
            const active = selectedInnings === opt.id;
            return (
              <button
                key={String(opt.id)}
                type="button"
                onClick={() => setSelectedInnings(opt.id)}
                aria-pressed={active}
                className={`rounded-full px-3 py-1 text-xs font-semibold transition ${
                  active
                    ? "bg-[#0b1630] text-white"
                    : "border border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100"
                }`}
              >
                {opt.label}
              </button>
            );
          })}
        </div>
      )}

      {visibleEntries.map((entry) => (
        <InningsScorecardSection key={entry.inningsNumber} match={match} entry={entry} />
      ))}
    </div>
  );
}
