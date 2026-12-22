import type { ReactNode } from 'react';
import ReactMarkdown from 'react-markdown';
import { EFFORTS, formatMeta, lastParagraph, MODELS } from '../utils/aiChat';
import type { ChatEffort, ChatMessage, ChatModel, ChatPhase } from '../utils/aiChat';

/** Parts of the recipe chat and the plan chat (hooks/useAiChat.ts, styles .recipe-chat-* in App.css). */

/** Assistant text: a little markdown (bold, lists) — nothing that could break the bubble. */
function AssistantText({ text }: { text: string }) {
  return (
    <ReactMarkdown allowedElements={['p', 'strong', 'em', 'ul', 'ol', 'li', 'br', 'code']} unwrapDisallowed>
      {text}
    </ReactMarkdown>
  );
}

const PHASE_TEXT: Record<ChatPhase, string> = {
  thinking: 'Denke nach …',
  writing: 'Denke nach …',
  checking: 'Rechne deine Liste durch …',
  proposal: 'Schreibe Änderungsvorschlag …',
};

/** One message; `children` = its proposal card. */
export function ChatTurn<P>({ message, elapsed, children }: { message: ChatMessage<P>; elapsed: number; children?: ReactNode }) {
  if (message.role === 'note') return <div className="recipe-chat-note">{message.content}</div>;
  const { role, content, streaming, phase = 'thinking', reasoning, meta } = message;
  const seconds = elapsed > 2 && <span className="recipe-chat-elapsed">{elapsed} s</span>;
  return (
    <div className={`recipe-chat-turn recipe-chat-turn-${role}`}>
      {role === 'assistant' && reasoning && (
        streaming ? (
          <div className="recipe-chat-reasoning is-live">{lastParagraph(reasoning)}</div>
        ) : (
          <details className="recipe-chat-reasoning">
            <summary>Überlegungen</summary>
            <AssistantText text={reasoning} />
          </details>
        )
      )}
      {streaming && !content ? (
        <div className="recipe-chat-bubble recipe-chat-bubble-assistant recipe-chat-loading">{PHASE_TEXT[phase]} {seconds}</div>
      ) : (
        <div className={`recipe-chat-bubble recipe-chat-bubble-${role}`}>
          {role === 'assistant' ? <AssistantText text={content} /> : content}
        </div>
      )}
      {streaming && content && phase !== 'writing' && (
        <div className="recipe-chat-loading recipe-chat-status">{PHASE_TEXT[phase]} {seconds}</div>
      )}
      {children}
      {meta && <div className="recipe-chat-meta">{formatMeta(meta)}</div>}
    </div>
  );
}

/** Model and reasoning effort for the next message. */
export function ChatSettings({ model, effort, onModel, onEffort, disabled }: {
  model: ChatModel;
  effort: ChatEffort;
  onModel: (m: ChatModel) => void;
  onEffort: (e: ChatEffort) => void;
  disabled: boolean;
}) {
  return (
    <div className="recipe-chat-settings">
      <label>
        Modell
        <select value={model} onChange={e => onModel(e.target.value as ChatModel)} disabled={disabled}>
          {MODELS.map(m => <option key={m.id} value={m.id}>{m.label} – {m.hint}</option>)}
        </select>
      </label>
      <label>
        Denkaufwand
        <select value={effort} onChange={e => onEffort(e.target.value as ChatEffort)} disabled={disabled}>
          {EFFORTS.map(x => <option key={x.id} value={x.id}>{x.label}</option>)}
        </select>
      </label>
    </div>
  );
}
