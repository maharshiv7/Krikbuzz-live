import { useRef, useState } from "react";

const MAX_ASK_CHARS = 300;
const QUICK_QUESTIONS = [
  "Who is the top scorer?",
  "What is the best bowler's figures?",
  "What happened in the last over?",
];

export function AskPanel({ asking, answer, error, offline = false, onAsk }) {
  const [question, setQuestion] = useState("");
  const [lastAsked, setLastAsked] = useState("");
  const submitLockRef = useRef(false);

  async function submitQuestion(text) {
    const trimmed = text.trim();
    if (offline || !trimmed || asking || submitLockRef.current) {
      return;
    }
    submitLockRef.current = true;
    setLastAsked(trimmed);
    try {
      await onAsk(trimmed);
    } finally {
      submitLockRef.current = false;
    }
  }

  async function handleSubmit(event) {
    event.preventDefault();
    await submitQuestion(question);
  }

  return (
    <section
      id="ask-panel"
      aria-label="Ask the match"
      className="overflow-hidden rounded-2xl border border-slate-200/90 bg-white shadow-sm ring-1 ring-slate-900/5"
    >
      <div className="flex items-center gap-2 border-b border-slate-200/80 bg-slate-50/90 px-4 py-3 sm:px-5">
        <span
          aria-hidden="true"
          className="flex h-6 w-6 items-center justify-center rounded-md bg-blue-100/80 text-xs font-bold text-blue-700"
        >
          ✦
        </span>
        <h2 className="font-display text-sm font-bold text-slate-900">Ask the match</h2>
      </div>

      <div className="p-4 sm:p-5">
      <form onSubmit={handleSubmit}>
        <label htmlFor="ask-match-input" className="sr-only">
          Ask a question about the match
        </label>
        <div className="flex items-center gap-2">
          <input
            id="ask-match-input"
            type="text"
            value={question}
            onChange={(e) => setQuestion(e.target.value)}
            onFocus={(e) => e.currentTarget.scrollIntoView?.({ block: "nearest" })}
            maxLength={MAX_ASK_CHARS}
            placeholder={offline ? "Ask disabled while offline" : "Who is the top scorer?"}
            disabled={asking || offline}
            className="min-w-0 flex-1 rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900 placeholder:text-slate-500 disabled:bg-slate-50"
          />
          <button
            type="submit"
            disabled={offline || asking || question.trim().length === 0}
            className="shrink-0 rounded-xl bg-blue-600 px-3.5 py-2 text-xs font-semibold text-white transition hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-55"
          >
            {asking ? "Asking…" : "Ask"}
          </button>
        </div>
      </form>

      {offline && (
        <p role="status" className="mt-2 rounded-lg bg-rose-50 px-2.5 py-1.5 text-xs font-medium text-rose-800">
          Offline — Ask the match is disabled until you reconnect.
        </p>
      )}

      <div className="mt-2.5 flex flex-wrap gap-1.5">
        {QUICK_QUESTIONS.map((q) => (
          <button
            key={q}
            type="button"
            disabled={asking || offline}
            onClick={() => {
              setQuestion(q);
              submitQuestion(q);
            }}
            className="rounded-full border border-slate-200 bg-slate-50 px-2.5 py-1 text-[11px] font-medium text-blue-700 transition hover:border-blue-300 hover:bg-blue-50 disabled:opacity-55"
          >
            {q}
          </button>
        ))}
      </div>

      {error && (
        <div role="alert" className="mt-2.5 flex items-center justify-between gap-2 text-xs font-medium text-rose-700">
          <span className="break-words [overflow-wrap:anywhere]">{error}</span>
          {lastAsked && (
            <button
              type="button"
              disabled={asking}
              onClick={() => submitQuestion(lastAsked)}
              className="shrink-0 rounded-lg border border-rose-200 bg-rose-50 px-2.5 py-1 text-[11px] font-semibold text-rose-800 hover:bg-rose-100"
            >
              Retry
            </button>
          )}
        </div>
      )}

      {answer && !error && (
        <div
          aria-live="polite"
          className="mt-3 rounded-xl border border-blue-100 bg-blue-50/60 p-3 text-xs leading-relaxed text-slate-800 break-words [overflow-wrap:anywhere]"
        >
          {answer}
        </div>
      )}
      </div>
    </section>
  );
}
