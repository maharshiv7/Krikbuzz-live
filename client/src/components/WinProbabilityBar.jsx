export function WinProbabilityBar({ winProbability, dark = false }) {
  if (!winProbability?.teams || winProbability.teams.length < 2) {
    return null;
  }

  const [teamA, teamB] = winProbability.teams;

  return (
    <div
      aria-label="Win probability estimate"
      className={
        dark
          ? "rounded-xl bg-[#05102b]/65 p-3 ring-1 ring-white/10"
          : "rounded-xl border border-slate-200 bg-slate-50 p-3"
      }
    >
      <div className="mb-1.5 flex items-center justify-between gap-2 text-[11px]">
        <span className={dark ? "font-semibold text-blue-100" : "font-semibold text-slate-700"}>
          {winProbability.label || "Win probability (estimate)"}
        </span>
      </div>

      <div className="mb-1.5 flex items-center justify-between gap-2 text-xs font-bold tabular-nums">
        <span className={dark ? "text-white" : "text-slate-900"}>
          {teamA.shortName || teamA.name} {teamA.probability}%
        </span>
        <span className={dark ? "text-[#a3e635]" : "text-blue-700"}>
          {teamB.probability}% {teamB.shortName || teamB.name}
        </span>
      </div>

      <div
        role="img"
        aria-label={`${teamA.name} ${teamA.probability} percent, ${teamB.name} ${teamB.probability} percent estimate`}
        className={`flex h-2 w-full overflow-hidden rounded-full ${
          dark ? "bg-white/15" : "bg-slate-200"
        }`}
      >
        <div
          style={{ width: `${teamA.probability}%` }}
          className={dark ? "bg-sky-400 transition-all" : "bg-blue-600 transition-all"}
        />
        <div
          style={{ width: `${teamB.probability}%` }}
          className={dark ? "bg-[#a3e635] transition-all" : "bg-[#0b1630] transition-all"}
        />
      </div>
    </div>
  );
}
