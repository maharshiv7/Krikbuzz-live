const TEAM_PALETTES = {
  MM: {
    pillDark: "bg-sky-400/20 text-sky-200 ring-1 ring-sky-300/40",
    barDark: "bg-sky-400",
    barLight: "bg-blue-600",
    textDark: "text-sky-200",
    textLight: "text-blue-700",
  },
  BB: {
    pillDark: "bg-[#a3e635]/20 text-[#bef264] ring-1 ring-[#a3e635]/45",
    barDark: "bg-[#a3e635]",
    barLight: "bg-rose-600",
    textDark: "text-[#a3e635]",
    textLight: "text-rose-700",
  },
};

export function getTeamTheme(name = "", shortName = "", fallbackIndex = 0) {
  const key = (shortName || "").trim().toUpperCase();
  if (TEAM_PALETTES[key]) {
    return TEAM_PALETTES[key];
  }
  const lower = (name || "").toLowerCase();
  if (lower.includes("mumbai")) {
    return TEAM_PALETTES.MM;
  }
  if (lower.includes("bangalore") || lower.includes("bengaluru")) {
    return TEAM_PALETTES.BB;
  }
  return fallbackIndex % 2 === 0 ? TEAM_PALETTES.MM : TEAM_PALETTES.BB;
}
