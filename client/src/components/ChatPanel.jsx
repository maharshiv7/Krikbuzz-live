import { useEffect, useRef, useState } from "react";

const MAX_CHAT_CHARS = 300;
const AVATAR_TONES = [
  "bg-blue-600 text-white",
  "bg-[#0b1630] text-[#a3e635]",
  "bg-emerald-700 text-white",
  "bg-indigo-600 text-white",
  "bg-rose-600 text-white",
];

function getInitials(name = "Fan") {
  const parts = String(name).trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "F";
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
}

function getAvatarTone(name = "") {
  let hash = 0;
  for (let i = 0; i < name.length; i += 1) {
    hash = (hash * 31 + name.charCodeAt(i)) >>> 0;
  }
  return AVATAR_TONES[hash % AVATAR_TONES.length];
}

export function ChatPanel({
  messages,
  user,
  currentUserId,
  loading = false,
  fetchError = "",
  onRetry = null,
  error,
  offline = false,
  onSend,
  onOpenAuth,
}) {
  const [text, setText] = useState("");
  const [hasUnreadBelow, setHasUnreadBelow] = useState(false);
  const listRef = useRef(null);
  const isNearBottomRef = useRef(true);
  const justSentRef = useRef(false);
  const submitLockRef = useRef(false);

  function handleListScroll() {
    const el = listRef.current;
    if (!el) return;
    const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    const nearBottom = distanceFromBottom <= 48;
    isNearBottomRef.current = nearBottom;
    if (nearBottom && hasUnreadBelow) {
      setHasUnreadBelow(false);
    }
  }

  useEffect(() => {
    const el = listRef.current;
    if (!el) return;
    if (isNearBottomRef.current || justSentRef.current) {
      el.scrollTop = el.scrollHeight;
      justSentRef.current = false;
      setHasUnreadBelow(false);
    } else if (messages.length > 0) {
      setHasUnreadBelow(true);
    }
  }, [messages.length]);

  function scrollToBottom() {
    const el = listRef.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
    isNearBottomRef.current = true;
    setHasUnreadBelow(false);
  }

  async function handleSubmit(event) {
    event.preventDefault();
    const trimmed = text.trim();
    if (offline || !trimmed || submitLockRef.current) {
      return;
    }
    submitLockRef.current = true;
    justSentRef.current = true;
    setText("");
    try {
      const ok = await onSend(trimmed);
      if (!ok) {
        setText((current) => (current.trim().length === 0 ? trimmed : current));
      }
    } finally {
      submitLockRef.current = false;
    }
  }

  return (
    <section
      id="chat-panel"
      aria-label="Fan chat"
      className="overflow-hidden rounded-2xl border border-slate-200/90 bg-white shadow-sm ring-1 ring-slate-900/5"
    >
      <div className="flex items-center justify-between gap-2 border-b border-slate-200/80 bg-slate-50/90 px-4 py-3 sm:px-5">
        <div className="flex items-center gap-2">
          <span
            aria-hidden="true"
            className="flex h-6 w-6 items-center justify-center rounded-md bg-blue-100/80 text-xs font-bold text-blue-700"
          >
            💬
          </span>
          <h2 className="font-display text-sm font-bold text-slate-900">Fan chat</h2>
        </div>
        <span className="text-[11px] font-medium text-slate-600 tabular-nums">
          {messages.length} {messages.length === 1 ? "msg" : "msgs"}
        </span>
      </div>

      <div className="p-4 sm:p-5">
      {loading && messages.length === 0 ? (
        <div className="mt-3 py-6 text-center text-xs text-slate-600" aria-busy="true">
          Loading fan chat…
        </div>
      ) : fetchError && messages.length === 0 ? (
        <div role="alert" className="mt-3 rounded-xl border border-rose-200 bg-rose-50/60 p-3 text-center">
          <p className="text-xs font-medium text-rose-700">{fetchError}</p>
          {onRetry && (
            <button
              type="button"
              onClick={onRetry}
              className="mt-2 rounded-lg bg-blue-600 px-3 py-1 text-xs font-semibold text-white hover:bg-blue-700"
            >
              Retry
            </button>
          )}
        </div>
      ) : (
        <div className="relative mt-3">
          <div
            ref={listRef}
            onScroll={handleListScroll}
            className="max-h-64 space-y-2 overflow-y-auto pr-1"
          >
            {messages.length === 0 ? (
              <p className="py-4 text-center text-xs text-slate-600">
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
                          : "border border-slate-200/80 bg-slate-50"
                      }`}
                    >
                      <div className="flex items-start gap-2.5">
                        <span
                          aria-hidden="true"
                          className={`mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-[10px] font-extrabold ${getAvatarTone(
                            msg.name
                          )}`}
                        >
                          {getInitials(msg.name)}
                        </span>
                        <div className="min-w-0 flex-1">
                          <div className="flex items-baseline justify-between gap-2">
                            <span className="truncate font-bold text-slate-900">
                              {msg.name}
                            </span>
                            {msg.pending ? (
                              <span className="shrink-0 text-[10px] font-semibold text-blue-700">
                                Sending...
                              </span>
                            ) : (
                              msg.createdAt && (
                                <span className="shrink-0 text-[10px] text-slate-600 tabular-nums">
                                  {new Date(msg.createdAt).toLocaleTimeString([], {
                                    hour: "2-digit",
                                    minute: "2-digit",
                                  })}
                                </span>
                              )
                            )}
                          </div>
                          <p className="mt-0.5 break-words [overflow-wrap:anywhere] text-slate-800">
                            {msg.text}
                          </p>
                        </div>
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>

          {hasUnreadBelow && (
            <div className="mt-2 flex justify-center">
              <button
                type="button"
                onClick={scrollToBottom}
                className="rounded-full border border-blue-200 bg-blue-50 px-3 py-1 text-[11px] font-semibold text-blue-700 shadow-xs hover:bg-blue-100"
              >
                ↓ New messages
              </button>
            </div>
          )}
        </div>
      )}

      {offline && (
        <p role="status" className="mt-3 rounded-lg bg-rose-50 px-2.5 py-1.5 text-xs font-medium text-rose-800">
          Offline — fan chat is disabled until you reconnect.
        </p>
      )}

      {!user ? (
        <div className="mt-3 flex items-center justify-between gap-3 rounded-xl border border-slate-200 bg-slate-50 p-3">
          <p className="text-xs text-slate-700">Sign in to join fan chat.</p>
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
              onFocus={(e) => e.currentTarget.scrollIntoView?.({ block: "nearest" })}
              maxLength={MAX_CHAT_CHARS}
              disabled={offline}
              placeholder={offline ? "Chat disabled while offline" : "Cheer for your team…"}
              className="min-w-0 flex-1 rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900 placeholder:text-slate-500 disabled:bg-slate-50"
            />
            <button
              type="submit"
              disabled={offline || text.trim().length === 0}
              className="shrink-0 rounded-xl bg-blue-600 px-3.5 py-2 text-xs font-semibold text-white transition hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-55"
            >
              Send
            </button>
          </div>
          <div className="mt-1 flex items-center justify-between text-[10px] text-slate-600">
            <span>5 msgs / 10s limit</span>
            <span className="tabular-nums">
              {text.length}/{MAX_CHAT_CHARS}
            </span>
          </div>
          {error && (
            <p role="alert" className="mt-1.5 text-xs font-medium text-rose-700 break-words [overflow-wrap:anywhere]">
              {error}
            </p>
          )}
        </form>
      )}
      </div>
    </section>
  );
}
