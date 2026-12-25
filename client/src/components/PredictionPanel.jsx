const BUCKETS = [
  { id: "0-5", label: "0–5", hint: "Quiet over" },
  { id: "6-10", label: "6–10", hint: "Steady" },
  { id: "11+", label: "11+", hint: "Big over" },
];

export function PredictionPanel({
  openTarget,
  user,
  predictionsByKey,
  submittingBucket,
  error,
  onPredict,
  onOpenAuth,
}) {
  if (!openTarget) {
    return null;
  }

  const targetKey = `${openTarget.matchNumber}:${openTarget.innings}:${openTarget.over}`;
  const existingForOpen = predictionsByKey[targetKey] || null;
  const recentPredictions = Object.values(predictionsByKey)
    .sort((a, b) => {
      if (b.matchNumber !== a.matchNumber) return b.matchNumber - a.matchNumber;
      if (b.innings !== a.innings) return b.innings - a.innings;
      return b.over - a.over;
    })
    .slice(0, 4);

  return (
    <section
      aria-label="Over predictions"
      className="rounded-2xl border border-slate-800 bg-slate-900/90 p-4 shadow-lg"
    >
      <div className="flex items-center justify-between gap-2">
        <div>
          <h2 className="text-sm font-semibold text-white">Predict Next Over</h2>
          <p className="text-xs text-slate-400">
            Innings {openTarget.innings} • Over {openTarget.over} (Exact: 10 pts, Neighbor: 3 pts)
          </p>
        </div>

        <span
          className={`rounded-full px-2.5 py-0.5 text-xs font-semibold ${
            existingForOpen
              ? "bg-amber-500/15 text-amber-300"
              : "bg-emerald-500/15 text-emerald-300"
          }`}
        >
          {existingForOpen ? "Locked (Predicted)" : `Over ${openTarget.over} Open`}
        </span>
      </div>

      {!user ? (
        <div className="mt-3 flex items-center justify-between gap-3 rounded-xl border border-slate-800 bg-slate-950/70 p-3">
          <p className="text-xs text-slate-300">Log in to predict runs and climb the leaderboard.</p>
          <button
            type="button"
            onClick={onOpenAuth}
            className="shrink-0 rounded-lg bg-emerald-500 px-3 py-2 text-xs font-semibold text-slate-950 transition hover:bg-emerald-400"
          >
            Log in
          </button>
        </div>
      ) : (
        <div className="mt-3 grid grid-cols-3 gap-2">
          {BUCKETS.map((b) => {
            const isSelected = existingForOpen?.bucket === b.id;
            const isBusy = submittingBucket === b.id;
            const disabled = Boolean(existingForOpen) || Boolean(submittingBucket);

            return (
              <button
                key={b.id}
                type="button"
                disabled={disabled}
                aria-pressed={isSelected}
                onClick={() => onPredict(openTarget, b.id)}
                className={`flex min-h-[52px] flex-col items-center justify-center rounded-xl border px-2 py-2 text-center transition disabled:cursor-not-allowed ${
                  isSelected
                    ? "border-emerald-400 bg-emerald-500/20 text-emerald-200"
                    : "border-slate-700 bg-slate-950/80 text-white hover:border-emerald-500/60 hover:bg-slate-800 disabled:opacity-50"
                }`}
              >
                <span className="text-sm font-bold">
                  {isBusy ? "Saving…" : b.label}
                </span>
                <span className="text-[11px] text-slate-400">{b.hint}</span>
              </button>
            );
          })}
        </div>
      )}

      {error && (
        <p role="alert" className="mt-2 text-xs text-rose-400">
          {error}
        </p>
      )}

      {user && recentPredictions.length > 0 && (
        <div className="mt-3 border-t border-slate-800 pt-3">
          <p className="mb-2 text-xs font-medium text-slate-400">Your predictions</p>
          <ul className="space-y-1.5">
            {recentPredictions.map((pred) => {
              const key = `${pred.matchNumber}:${pred.innings}:${pred.over}`;
              return (
                <li
                  key={key}
                  className="flex items-center justify-between rounded-lg bg-slate-950/70 px-3 py-1.5 text-xs"
                >
                  <span className="text-slate-300">
                    M{pred.matchNumber} • I{pred.innings} Ov {pred.over} •{" "}
                    <strong className="text-white">{pred.bucket}</strong>
                  </span>
                  {pred.status === "scored" ? (
                    <span
                      className={`font-semibold ${
                        pred.points > 0 ? "text-emerald-400" : "text-slate-400"
                      }`}
                    >
                      +{pred.points} pts ({pred.actualRuns} runs)
                    </span>
                  ) : pred.status === "void" ? (
                    <span className="text-slate-500">Void (0 pts)</span>
                  ) : (
                    <span className="text-amber-300">Pending</span>
                  )}
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </section>
  );
}
