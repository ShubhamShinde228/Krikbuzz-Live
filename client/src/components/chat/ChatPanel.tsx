import { type FormEvent, useEffect, useRef, useState } from "react";
import { ApiError } from "../../services/api";
import { postChatMessage } from "../../services/chatService";
import type { AuthUser } from "../../types/auth";
import type { ChatMessage } from "../../types/chat";

const MAX_CHAT_LENGTH = 500;

interface ChatPanelProps {
  matchId: string;
  messages: ChatMessage[];
  user: AuthUser | null;
  token: string | null;
  onMessageAccepted: (msg: ChatMessage) => void;
  onRequireLogin: () => void;
}

function formatTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

export function ChatPanel({
  matchId,
  messages,
  user,
  token,
  onMessageAccepted,
  onRequireLogin
}: ChatPanelProps) {
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);

  // Auto-scroll only when the user is already near the bottom so older reading isn't interrupted.
  useEffect(() => {
    const el = listRef.current;
    if (!el) return;
    const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    if (distanceFromBottom < 120) {
      el.scrollTop = el.scrollHeight;
    }
  }, [messages.length]);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!user || !token) {
      onRequireLogin();
      return;
    }
    if (user.role !== "fan") {
      setError("Only fan accounts can post in live chat.");
      return;
    }

    const trimmed = text.trim();
    if (!trimmed) {
      setError("Please enter a message.");
      return;
    }
    if (trimmed.length > MAX_CHAT_LENGTH) {
      setError(`Message cannot exceed ${MAX_CHAT_LENGTH} characters.`);
      return;
    }

    setSending(true);
    setError(null);
    try {
      const res = await postChatMessage(matchId, trimmed, token);
      onMessageAccepted(res.message);
      setText("");
    } catch (err) {
      if (err instanceof ApiError) {
        if (err.status === 422) {
          setError("Message blocked by moderation policy. Keep chat respectful.");
        } else if (err.status === 429) {
          setError("Rate limit reached (5 messages / 10s). Please wait a moment.");
        } else if (err.status === 503) {
          setError("Chat moderation is temporarily unavailable. Try again shortly.");
        } else {
          setError(err.message);
        }
      } else {
        setError("Could not send message.");
      }
    } finally {
      setSending(false);
    }
  };

  return (
    <section className="card" aria-label="Live fan chat">
      <div className="card-header">
        <h2 className="card-title">Live Fan Chat</h2>
        <span className="brand-subtitle">Moderated &middot; 5 / 10s</span>
      </div>

      <div ref={listRef} className="chat-messages" role="log" aria-live="polite" aria-label="Chat messages">
        {messages.length === 0 ? (
          <div className="empty-state">No chat messages yet. Say hello!</div>
        ) : (
          messages.map((msg) => (
            <div key={msg.id} className="chat-item">
              <div className="chat-item-head">
                <strong>{msg.name}</strong>
                <span>{formatTime(msg.created_at)}</span>
              </div>
              <p className="chat-text">{msg.text}</p>
            </div>
          ))
        )}
      </div>

      <form onSubmit={handleSubmit}>
        <label htmlFor="chat-input" className="sr-only">
          Chat message
        </label>
        <div style={{ display: "flex", gap: 8 }}>
          <input
            id="chat-input"
            type="text"
            className="input"
            placeholder={user ? "Cheer your team..." : "Log in to join fan chat"}
            value={text}
            maxLength={MAX_CHAT_LENGTH}
            onChange={(e) => setText(e.target.value)}
            disabled={sending}
          />
          <button type="submit" className="btn btn-primary" disabled={sending}>
            {sending ? "..." : "Send"}
          </button>
        </div>
      </form>

      {error && (
        <div className="status-msg status-error" role="alert">
          {error}
        </div>
      )}
    </section>
  );
}
