import { useRef } from "react";

const BUCKETS = [
  { id: "0-5", label: "0-5", hint: "Quiet" },
  { id: "6-10", label: "6-10", hint: "Steady" },
  { id: "11+", label: "11+", hint: "Big over" },
];

export function PredictionPanel({
  matchStatus = "live",
  openTarget,
  user,
  predictionsByKey,
  submittingBucket,
  error,
  offline = false,
  onPredict,
  onOpenAuth,
}) {
  const clickLockRef = useRef(false);
  const isCompleted = matchStatus === "completed";

  if (isCompleted) {
    return (
      <section
        id="predict-panel"
        aria-label="Over predictions"
        className="rounded-2xl border border-slate-200/90 bg-white p-4 shadow-sm sm:p-5"
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <span
              aria-hidden="true"
              className="flex h-6 w-6 items-center justify-center rounded-full bg-slate-100 text-xs font-bold text-slate-700"
            >
              ◎
            </span>
            <h2 className="text-sm font-bold text-slate-900">Predict the over</h2>
          </div>
          <span className="rounded-full bg-slate-200 px-2 py-0.5 text-[11px] font-semibold text-slate-700">
            Closed
          </span>
        </div>
        <p className="mt-2 text-xs text-slate-600">
          Match completed — predictions are closed and no longer accepted.
        </p>
      </section>
    );
  }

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

  async function handleSelect(bucket) {
    if (offline || clickLockRef.current || submittingBucket || existingForOpen) {
      return;
    }
    clickLockRef.current = true;
    try {
      await onPredict(openTarget, bucket);
    } finally {
      clickLockRef.current = false;
    }
  }

  return (
    <section
      id="predict-panel"
      aria-label="Over predictions"
      className="overflow-hidden rounded-2xl border border-slate-200/90 bg-white shadow-sm ring-1 ring-slate-900/5"
    >
      <div className="flex items-center gap-2 border-b border-slate-200/80 bg-slate-50/90 px-4 py-3 sm:px-5">
        <span
          aria-hidden="true"
          className="flex h-6 w-6 items-center justify-center rounded-full bg-blue-100/80 text-xs font-bold text-blue-700"
        >
          ◎
        </span>
        <h2 className="font-display text-sm font-bold text-slate-900">Predict the over</h2>
      </div>

      <div className="p-4 sm:p-5">
      <div className="flex items-center justify-between gap-2 text-xs text-slate-700">
        <p>
          How many runs in over {openTarget.over} (Innings {openTarget.innings})?
        </p>
        <span
          className={`shrink-0 rounded-full px-2 py-0.5 text-[11px] font-semibold ${
            offline
              ? "bg-rose-100 text-rose-900"
              : existingForOpen
                ? "bg-amber-100 text-amber-900"
                : "bg-blue-50 text-blue-700"
          }`}
        >
          {offline ? "Offline" : existingForOpen ? "Locked" : "Open"}
        </span>
      </div>

      {offline && (
        <p role="status" className="mt-2 rounded-lg bg-rose-50 px-2.5 py-1.5 text-xs font-medium text-rose-800">
          Offline — predictions are disabled until you reconnect.
        </p>
      )}

      {!user ? (
        <div className="mt-3 flex items-center justify-between gap-3 rounded-xl border border-slate-200 bg-slate-50 p-3">
          <p className="text-xs text-slate-700">
            Sign in to predict runs and earn points.
          </p>
          <button
            type="button"
            disabled={offline}
            onClick={onOpenAuth}
            className="shrink-0 rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-55"
          >
            Log in
          </button>
        </div>
      ) : (
        <div className="mt-3 grid grid-cols-3 gap-2">
          {BUCKETS.map((b) => {
            const isSelected = existingForOpen?.bucket === b.id;
            const isBusy = submittingBucket === b.id;
            const disabled = offline || Boolean(existingForOpen) || Boolean(submittingBucket);

            return (
              <button
                key={b.id}
                type="button"
                disabled={disabled}
                aria-pressed={isSelected}
                onClick={() => handleSelect(b.id)}
                className={`flex min-h-[52px] flex-col items-center justify-center rounded-xl border px-2 py-2 transition disabled:cursor-not-allowed ${
                  isSelected
                    ? "border-blue-600 bg-blue-600 text-white shadow-sm ring-2 ring-blue-600/25"
                    : "border-blue-200 bg-white text-blue-800 hover:border-blue-500 hover:bg-blue-50 disabled:opacity-55"
                }`}
              >
                <span className="text-sm font-bold leading-tight">
                  {isBusy ? "…" : b.label}
                </span>
                <span
                  className={`mt-0.5 text-[10px] font-medium ${
                    isSelected ? "text-blue-100" : "text-slate-500"
                  }`}
                >
                  {b.hint}
                </span>
              </button>
            );
          })}
        </div>
      )}

      <p className="mt-3 text-[11px] text-slate-600">
        Correct +10 pts • Adjacent bucket +3 pts
      </p>

      {error && (
        <p role="alert" className="mt-2 text-xs font-medium text-rose-700">
          {error}
        </p>
      )}

      {user && recentPredictions.length > 0 && (
        <div className="mt-3 border-t border-slate-100 pt-3">
          <p className="mb-2 text-[11px] font-semibold tracking-wide text-slate-600 uppercase">
            Your predictions
          </p>
          <ul className="space-y-1.5">
            {recentPredictions.map((pred) => {
              const key = `${pred.matchNumber}:${pred.innings}:${pred.over}`;
              return (
                <li
                  key={key}
                  className="flex items-center justify-between gap-2 rounded-lg bg-slate-50 px-2.5 py-1.5 text-xs"
                >
                  <span className="text-slate-700">
                    M{pred.matchNumber} • I{pred.innings} Ov {pred.over} •{" "}
                    <strong className="text-slate-900">{pred.bucket}</strong>
                  </span>
                  {pred.status === "scored" ? (
                    <span
                      className={`font-bold ${
                        pred.points > 0 ? "text-emerald-800" : "text-slate-600"
                      }`}
                    >
                      +{pred.points} pts ({pred.actualRuns}r)
                    </span>
                  ) : pred.status === "void" ? (
                    <span className="text-slate-600">Void</span>
                  ) : (
                    <span className="font-semibold text-blue-700">Pending</span>
                  )}
                </li>
              );
            })}
          </ul>
        </div>
      )}
      </div>
    </section>
  );
}
