export function PlayingXiPanel({ match }) {
  const teams = match?.teams || [];

  if (teams.length === 0 || teams.every((t) => !Array.isArray(t.players) || t.players.length === 0)) {
    return (
      <div className="p-6 text-center text-sm text-slate-600">
        Playing XI data is not available for this match yet.
      </div>
    );
  }

  return (
    <div
      aria-label="Playing XI"
      className="grid grid-cols-1 divide-y divide-slate-200 md:grid-cols-2 md:divide-x md:divide-y-0"
    >
      {teams.map((team) => {
        const players = team.players || [];
        const isLive = match.status === "live";

        return (
          <div key={team.name} className="p-4 sm:p-5">
            <div className="mb-3 flex items-center justify-between gap-2">
              <h3 className="text-xs font-bold tracking-wide text-slate-700 uppercase">
                {team.name} ({team.shortName})
              </h3>
              <span className="text-xs font-medium text-slate-600">
                {players.length} players
              </span>
            </div>

            <ol className="divide-y divide-slate-100">
              {players.map((player, index) => {
                const isStriker = isLive && player === match.striker;
                const isNonStriker = isLive && player === match.nonStriker;
                const isBowler = isLive && player === match.bowler;

                return (
                  <li
                    key={player}
                    className="flex items-center justify-between gap-2 py-2 text-xs"
                  >
                    <div className="flex min-w-0 items-center gap-2.5">
                      <span className="w-5 shrink-0 font-semibold text-slate-600 tabular-nums">
                        {index + 1}.
                      </span>
                      <span className="truncate font-semibold text-slate-900">
                        {player}
                      </span>
                    </div>

                    {isStriker ? (
                      <span className="shrink-0 rounded-full bg-blue-50 px-2 py-0.5 text-[10px] font-bold text-blue-700">
                        Striker *
                      </span>
                    ) : isNonStriker ? (
                      <span className="shrink-0 rounded-full bg-slate-100 px-2 py-0.5 text-[10px] font-semibold text-slate-700">
                        Non-striker
                      </span>
                    ) : isBowler ? (
                      <span className="shrink-0 rounded-full bg-[#ecfccb] px-2 py-0.5 text-[10px] font-bold text-[#3f6212]">
                        Bowler
                      </span>
                    ) : null}
                  </li>
                );
              })}
            </ol>
          </div>
        );
      })}
    </div>
  );
}
