import { useState } from "react";

const MAX_ASK_CHARS = 300;
const QUICK_QUESTIONS = [
  "Who is the top scorer?",
  "What is the best bowler's figures?",
  "What happened in the last over?",
];

export function AskPanel({ asking, answer, error, onAsk }) {
  const [question, setQuestion] = useState("");

  async function submitQuestion(text) {
    const trimmed = text.trim();
    if (!trimmed || asking) {
      return;
    }
    await onAsk(trimmed);
  }

  async function handleSubmit(event) {
    event.preventDefault();
    await submitQuestion(question);
  }

  return (
    <section
      aria-label="Ask the match"
      className="rounded-2xl border border-slate-200/90 bg-white p-4 shadow-sm sm:p-5"
    >
      <div className="flex items-center gap-2">
        <span
          aria-hidden="true"
          className="flex h-6 w-6 items-center justify-center rounded-md bg-blue-50 text-xs font-bold text-blue-700"
        >
          ✦
        </span>
        <h2 className="text-sm font-bold text-slate-900">Ask the match</h2>
      </div>

      <form onSubmit={handleSubmit} className="mt-3">
        <label htmlFor="ask-match-input" className="sr-only">
          Ask a question about the match
        </label>
        <div className="flex items-center gap-2">
          <input
            id="ask-match-input"
            type="text"
            value={question}
            onChange={(e) => setQuestion(e.target.value)}
            maxLength={MAX_ASK_CHARS}
            placeholder="Who is the top scorer?"
            disabled={asking}
            className="min-w-0 flex-1 rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900 placeholder:text-slate-400 disabled:bg-slate-50"
          />
          <button
            type="submit"
            disabled={asking || question.trim().length === 0}
            className="shrink-0 rounded-xl bg-blue-600 px-3.5 py-2 text-xs font-semibold text-white transition hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-55"
          >
            {asking ? "Asking…" : "Ask"}
          </button>
        </div>
      </form>

      <div className="mt-2.5 flex flex-wrap gap-1.5">
        {QUICK_QUESTIONS.map((q) => (
          <button
            key={q}
            type="button"
            disabled={asking}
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
        <p role="alert" className="mt-2.5 text-xs font-medium text-rose-600">
          {error}
        </p>
      )}

      {answer && !error && (
        <div
          aria-live="polite"
          className="mt-3 rounded-xl border border-blue-100 bg-blue-50/60 p-3 text-xs leading-relaxed text-slate-800"
        >
          {answer}
        </div>
      )}
    </section>
  );
}
