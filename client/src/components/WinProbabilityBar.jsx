import { getTeamTheme } from "../lib/teamTheme.js";

export function WinProbabilityBar({ winProbability, dark = false }) {
  if (!winProbability?.teams || winProbability.teams.length < 2) {
    return null;
  }

  const [teamA, teamB] = winProbability.teams;
  const themeA = getTeamTheme(teamA.name, teamA.shortName, 0);
  const themeB = getTeamTheme(teamB.name, teamB.shortName, 1);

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
        <span className={dark ? themeA.textDark : themeA.textLight}>
          {teamA.shortName || teamA.name} {teamA.probability}%
        </span>
        <span className={dark ? themeB.textDark : themeB.textLight}>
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
          className={`${dark ? themeA.barDark : themeA.barLight} transition-all duration-300`}
        />
        <div
          style={{ width: `${teamB.probability}%` }}
          className={`${dark ? themeB.barDark : themeB.barLight} transition-all duration-300`}
        />
      </div>
    </div>
  );
}
