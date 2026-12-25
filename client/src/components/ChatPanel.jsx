import { useEffect, useRef, useState } from "react";

const MAX_CHAT_CHARS = 300;

export function ChatPanel({
  messages,
  user,
  currentUserId,
  error,
  onSend,
  onOpenAuth,
}) {
  const [text, setText] = useState("");
  const listRef = useRef(null);

  useEffect(() => {
    if (listRef.current) {
      listRef.current.scrollTop = listRef.current.scrollHeight;
    }
  }, [messages.length]);

  async function handleSubmit(event) {
    event.preventDefault();
    const trimmed = text.trim();
    if (!trimmed) {
      return;
    }
    setText("");
    const ok = await onSend(trimmed);
    if (!ok) {
      setText((current) => (current.trim().length === 0 ? trimmed : current));
    }
  }

  return (
    <section
      aria-label="Fan chat"
      className="rounded-2xl border border-slate-200/90 bg-white p-4 shadow-sm sm:p-5"
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <span
            aria-hidden="true"
            className="flex h-6 w-6 items-center justify-center rounded-md bg-blue-50 text-xs font-bold text-blue-700"
          >
            💬
          </span>
          <h2 className="text-sm font-bold text-slate-900">Fan chat</h2>
        </div>
        <span className="text-[11px] font-medium text-slate-400">
          {messages.length} {messages.length === 1 ? "msg" : "msgs"}
        </span>
      </div>

      <div
        ref={listRef}
        className="mt-3 max-h-64 space-y-2 overflow-y-auto pr-1"
      >
        {messages.length === 0 ? (
          <p className="py-4 text-center text-xs text-slate-500">
            Be the first to cheer for your team.
          </p>
        ) : (
          <ul aria-label="Fan chat messages" className="space-y-2">
            {messages.map((msg) => {
              const isMine = currentUserId && msg.userId === currentUserId;
              return (
                <li
                  key={msg.id}
                  className={`rounded-xl px-3 py-2 text-xs ${
                    isMine
                      ? "border border-blue-200 bg-blue-50/70"
                      : "border border-slate-100 bg-slate-50"
                  }`}
                >
                  <div className="flex items-baseline justify-between gap-2">
                    <span className="truncate font-bold text-slate-900">
                      {msg.name}
                    </span>
                    {msg.pending ? (
                      <span className="shrink-0 text-[10px] font-semibold text-blue-600">
                        Sending...
                      </span>
                    ) : (
                      msg.createdAt && (
                        <span className="shrink-0 text-[10px] text-slate-400 tabular-nums">
                          {new Date(msg.createdAt).toLocaleTimeString([], {
                            hour: "2-digit",
                            minute: "2-digit",
                          })}
                        </span>
                      )
                    )}
                  </div>
                  <p className="mt-0.5 break-words text-slate-700">{msg.text}</p>
                </li>
              );
            })}
          </ul>
        )}
      </div>

      {!user ? (
        <div className="mt-3 flex items-center justify-between gap-3 rounded-xl border border-slate-200 bg-slate-50 p-3">
          <p className="text-xs text-slate-600">Sign in to join fan chat.</p>
          <button
            type="button"
            onClick={onOpenAuth}
            className="shrink-0 rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-blue-700"
          >
            Log in
          </button>
        </div>
      ) : (
        <form onSubmit={handleSubmit} className="mt-3 border-t border-slate-100 pt-3">
          <label htmlFor="fan-chat-input" className="sr-only">
            Fan chat message
          </label>
          <div className="flex items-center gap-2">
            <input
              id="fan-chat-input"
              type="text"
              value={text}
              onChange={(e) => setText(e.target.value)}
              maxLength={MAX_CHAT_CHARS}
              placeholder="Cheer for your team…"
              className="min-w-0 flex-1 rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900 placeholder:text-slate-400"
            />
            <button
              type="submit"
              disabled={text.trim().length === 0}
              className="shrink-0 rounded-xl bg-blue-600 px-3.5 py-2 text-xs font-semibold text-white transition hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-55"
            >
              Send
            </button>
          </div>
          <div className="mt-1 flex items-center justify-between text-[10px] text-slate-400">
            <span>5 msgs / 10s limit</span>
            <span className="tabular-nums">
              {text.length}/{MAX_CHAT_CHARS}
            </span>
          </div>
          {error && (
            <p role="alert" className="mt-1.5 text-xs font-medium text-rose-600">
              {error}
            </p>
          )}
        </form>
      )}
    </section>
  );
}
