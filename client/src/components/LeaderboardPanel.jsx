export function LeaderboardPanel({
  leaderboard,
  currentUserId,
  loading = false,
  error = "",
  onRetry = null,
}) {
  if (loading && (!leaderboard || leaderboard.length === 0)) {
    return (
      <div className="p-6 text-center text-sm text-slate-600" aria-busy="true">
        Loading leaderboard…
      </div>
    );
  }

  if (error && (!leaderboard || leaderboard.length === 0)) {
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

  if (!leaderboard || leaderboard.length === 0) {
    return (
      <div className="p-6 text-center text-sm text-slate-600">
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
            className={`flex items-center justify-between gap-2 px-4 py-3 sm:px-5 ${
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
                        : "bg-slate-100 text-slate-800"
                }`}
              >
                <span className="sr-only">Rank </span>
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
                <p className="text-xs text-slate-600">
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
