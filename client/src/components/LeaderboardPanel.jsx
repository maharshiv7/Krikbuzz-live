export function LeaderboardPanel({ leaderboard, currentUserId }) {
  if (!leaderboard || leaderboard.length === 0) {
    return (
      <div className="p-6 text-center text-sm text-slate-500">
        No scored predictions yet. Predict the next over to get on the board!
      </div>
    );
  }

  return (
    <ol aria-label="Prediction leaderboard" className="divide-y divide-slate-100">
      {leaderboard.map((entry) => {
        const isCurrentUser = currentUserId && entry.userId === currentUserId;
        return (
          <li
            key={entry.userId}
            className={`flex items-center justify-between px-4 py-3 sm:px-5 ${
              isCurrentUser ? "bg-blue-50/70" : ""
            }`}
          >
            <div className="flex min-w-0 items-center gap-3">
              <span
                className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-xs font-bold ${
                  entry.rank === 1
                    ? "bg-[#a3e635] text-[#0b1630]"
                    : entry.rank === 2
                      ? "bg-blue-600 text-white"
                      : entry.rank === 3
                        ? "bg-slate-800 text-white"
                        : "bg-slate-100 text-slate-700"
                }`}
              >
                {entry.rank}
              </span>
              <div className="min-w-0">
                <p className="truncate text-sm font-semibold text-slate-900">
                  {entry.name}
                  {isCurrentUser && (
                    <span className="ml-1.5 text-xs font-semibold text-blue-700">
                      (You)
                    </span>
                  )}
                </p>
                <p className="text-xs text-slate-500">
                  {entry.scoredCount} overs • {entry.exactHits} exact
                </p>
              </div>
            </div>

            <span className="shrink-0 text-sm font-bold text-blue-700 tabular-nums">
              {entry.points} pts
            </span>
          </li>
        );
      })}
    </ol>
  );
}
