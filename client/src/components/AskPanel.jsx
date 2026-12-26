import { useRef, useState } from "react";

const MAX_ASK_CHARS = 300;
const PRIMARY_QUESTIONS = [
  "Who is the top scorer?",
  "What is the best bowler's figures?",
  "What happened in the last over?",
];

const EXTRA_FAN_QUESTIONS = [
  "What is the current score?",
  "What is the win probability?",
  "What is Mumbai ke Maharathi's win probability?",
  "What is Bangalore Blasters' win probability?",
  "What is the target?",
  "What is the required run rate?",
  "How many sixes have been hit so far?",
  "How many fours have been hit so far?",
  "What happened in the 1st innings?",
  "Who was the top scorer in the 1st innings?",
  "Who was the best bowler in the 1st innings?",
  "What are the best batting and bowling figures in the 1st innings?",
  "What was the 1st innings score?",
  "How many sixes were hit in the 1st innings?",
  "How many fours were hit in the 1st innings?",
  "What are the best batting and bowling figures right now?",
  "How many runs are needed to win?",
  "What is the score in the 2nd innings?",
  "Who has taken the most wickets?",
  "What happened in the current over?",
];

export function AskPanel({ asking, answer, error, offline = false, onAsk }) {
  const [question, setQuestion] = useState("");
  const [lastAsked, setLastAsked] = useState("");
  const [showAllQuestions, setShowAllQuestions] = useState(false);
  const submitLockRef = useRef(false);

  const displayedQuestions = showAllQuestions
    ? [...PRIMARY_QUESTIONS, ...EXTRA_FAN_QUESTIONS]
    : PRIMARY_QUESTIONS;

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
        {displayedQuestions.map((q) => (
          <button
            key={q}
            type="button"
            disabled={asking || offline}
            onClick={() => {
              setQuestion(q);
              submitQuestion(q);
            }}
            className="rounded-full border border-slate-200 bg-slate-50 px-2.5 py-1 text-left text-[11px] font-medium text-blue-700 transition hover:border-blue-300 hover:bg-blue-50 disabled:opacity-55"
          >
            {q}
          </button>
        ))}
        <button
          type="button"
          onClick={() => setShowAllQuestions((v) => !v)}
          aria-expanded={showAllQuestions}
          className="rounded-full border border-blue-200 bg-blue-50/70 px-2.5 py-1 text-[11px] font-semibold text-blue-800 transition hover:bg-blue-100"
        >
          {showAllQuestions
            ? "Show fewer questions ▴"
            : `More fan questions (+${EXTRA_FAN_QUESTIONS.length}) ▾`}
        </button>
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
    </section>
  );
}
