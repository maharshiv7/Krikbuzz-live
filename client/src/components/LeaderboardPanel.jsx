export function LeaderboardPanel({ leaderboard, currentUserId }) {
  if (!leaderboard || leaderboard.length === 0) {
    return (
      <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-6 text-center text-sm text-slate-400">
        No scored predictions yet. Predict the next over to get on the board!
      </div>
    );
  }

  return (
    <ol aria-label="Prediction leaderboard" className="space-y-2">
      {leaderboard.map((entry) => {
        const isCurrentUser = currentUserId && entry.userId === currentUserId;
        return (
          <li
            key={entry.userId}
            className={`flex items-center justify-between rounded-xl border px-3.5 py-2.5 ${
              isCurrentUser
                ? "border-emerald-500/50 bg-emerald-500/10"
                : "border-slate-800 bg-slate-900/80"
            }`}
          >
            <div className="flex min-w-0 items-center gap-3">
              <span
                className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-xs font-bold ${
                  entry.rank === 1
                    ? "bg-amber-400 text-slate-950"
                    : entry.rank === 2
                      ? "bg-slate-300 text-slate-950"
                      : entry.rank === 3
                        ? "bg-amber-700 text-white"
                        : "bg-slate-800 text-slate-300"
                }`}
              >
                {entry.rank}
              </span>
              <div className="min-w-0">
                <p className="truncate text-sm font-semibold text-white">
                  {entry.name}
                  {isCurrentUser && (
                    <span className="ml-1.5 text-xs font-normal text-emerald-300">
                      (You)
                    </span>
                  )}
                </p>
                <p className="text-[11px] text-slate-400">
                  {entry.scoredCount} overs • {entry.exactHits} exact
                </p>
              </div>
            </div>

            <span className="shrink-0 text-sm font-bold text-emerald-400 tabular-nums">
              {entry.points} pts
            </span>
          </li>
        );
      })}
    </ol>
  );
}
