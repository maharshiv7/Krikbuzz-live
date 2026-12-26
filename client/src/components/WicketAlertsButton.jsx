export function WicketAlertsButton({
  enabled = false,
  busy = false,
  offline = false,
  dark = false,
  notice = "",
  onToggle,
}) {
  return (
    <div className="flex flex-col items-end gap-1">
      <button
        type="button"
        onClick={onToggle}
        disabled={busy || offline}
        aria-pressed={enabled}
        className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-semibold transition disabled:cursor-not-allowed disabled:opacity-55 ${
          enabled
            ? "border-emerald-500 bg-emerald-600 text-white shadow-2xs hover:bg-emerald-500"
            : dark
              ? "border-white/25 bg-white/10 text-white shadow-2xs hover:bg-white/20"
              : "border-slate-300 bg-white text-slate-800 shadow-2xs hover:border-blue-400 hover:bg-blue-50"
        }`}
      >
        <span aria-hidden="true">{enabled ? "🔔" : "🔕"}</span>
        <span>Wicket alerts: {busy ? "Updating…" : enabled ? "On" : "Off"}</span>
      </button>

      {notice && (
        <p
          role="status"
          aria-live="polite"
          className={`max-w-xs text-right text-[11px] font-medium ${
            dark ? "text-rose-200" : "text-rose-700"
          }`}
        >
          {notice}
        </p>
      )}
    </div>
  );
}
