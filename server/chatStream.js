/**
 * What the recipe chat and the plan chat share: reading the request (history, model, effort) and
 * streaming one answer of the Responses API as NDJSON — so long reasoning (effort xhigh/max) never
 * runs into nginx's 60 s read timeout, and the client can show what is happening:
 *   {type:'status', phase:'thinking'|'writing'|'proposal'|'checking'}  {type:'reasoning', delta}
 *   {type:'text', delta}  {type:'ping'}  {type:'done', reply, proposal, meta, reasoning}
 *   {type:'error', error}
 */
import { sanitizeLlmInput } from './utils/security.js';
import { CHAT_MODELS, CHAT_DEFAULT_MODEL, CHAT_EFFORTS, CHAT_DEFAULT_EFFORT } from './aiModels.js';

/**
 * The conversation as the model gets it, or `{ error }` (400). Earlier proposals travel as a short
 * note: `describeProposal(proposal, state)` says what it changed and what the user did with it.
 */
export function parseHistory(messages, describeProposal) {
  if (!Array.isArray(messages) || messages.length === 0 || messages.length > 20) {
    return { error: 'messages muss ein Array mit 1-20 Einträgen sein' };
  }
  if (messages[messages.length - 1]?.role !== 'user') return { error: 'Letzte Nachricht muss vom Benutzer sein' };

  const history = messages
    .filter(m => m && (m.role === 'user' || m.role === 'assistant'))
    .map(m => {
      let content = sanitizeLlmInput(String(m.content || ''), m.role === 'user' ? 2000 : 5000);
      const p = m.role === 'assistant' && m.proposal && typeof m.proposal === 'object' ? m.proposal : null;
      if (p) content += `\n\n[${describeProposal(p, m.proposalState)}]`;
      return { role: m.role, content: content.trim() };
    })
    .filter(m => m.content.length > 0);
  return history.length === 0 ? { error: 'Keine gültige Nachricht' } : { history };
}

/** The `changes` bullet points of a proposal, for parseHistory. */
export const proposalChanges = (p, max = 6) => (Array.isArray(p.changes) ? p.changes : [])
  .filter(c => typeof c === 'string').slice(0, max).map(c => sanitizeLlmInput(c, 200)).join('; ') || 'ohne Stichpunkte';

export const chatSettings = body => ({
  model: Object.hasOwn(CHAT_MODELS, body?.model) ? body.model : CHAT_DEFAULT_MODEL,
  effort: CHAT_EFFORTS.includes(body?.effort) ? body.effort : CHAT_DEFAULT_EFFORT,
});

const MAX_REPLY = 6000;

/**
 * Streams the answer. A call of `proposeTool` ends it (`toProposal(args)` → what the client shows).
 * Calls of other tools go to `runTool(name, args, { send, signal })`; its text goes back to the
 * model, which then continues — at most `maxRounds` requests, the last one without those tools.
 * `log(response)` returns the cost in USD.
 */
export async function streamChat({ res, openaiClient, model, effort, instructions, history, tools = [], proposeTool, toProposal, runTool, maxRounds = 1, log, fallbackReply, label }) {
  res.writeHead(200, {
    'Content-Type': 'application/x-ndjson; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    'X-Accel-Buffering': 'no', // nginx: pass each line through instead of buffering the response
  });
  const send = obj => { if (!res.writableEnded) res.write(JSON.stringify(obj) + '\n'); };
  // Keeps the connection busy while the model reasons silently (nginx read timeout: 60 s).
  const ping = setInterval(() => send({ type: 'ping' }), 15000);
  const abort = new AbortController();
  res.on('close', () => { if (!res.writableEnded) abort.abort(); });
  const started = Date.now();

  let text = '';
  let reasoning = '';
  let toolArgs = null;
  let costUsd = null;
  let reasoningTokens = null;
  let response = null;
  const input = [...history];

  try {
    for (let round = 1; round <= maxRounds && toolArgs === null; round++) {
      const offered = round === maxRounds && maxRounds > 1 ? tools.filter(t => t.name === proposeTool) : tools;
      const stream = await openaiClient.responses.create({
        model: CHAT_MODELS[model],
        reasoning: { effort, summary: 'auto' },
        instructions,
        input,
        ...(offered.length > 0 ? { tools: offered, tool_choice: 'auto', parallel_tool_calls: false } : {}),
        // Nothing is stored at OpenAI, so a second round brings the reasoning of the first along.
        ...(maxRounds > 1 ? { include: ['reasoning.encrypted_content'] } : {}),
        store: false,
        stream: true,
      }, { signal: abort.signal });

      const calls = [];
      response = null;
      for await (const ev of stream) {
        switch (ev.type) {
          case 'response.output_item.added':
            if (ev.item?.type === 'reasoning') send({ type: 'status', phase: 'thinking' });
            else if (ev.item?.type === 'message') {
              send({ type: 'status', phase: 'writing' });
              if (text && !text.endsWith('\n')) { text += '\n\n'; send({ type: 'text', delta: '\n\n' }); }
            } else if (ev.item?.type === 'function_call') {
              send({ type: 'status', phase: ev.item.name === proposeTool ? 'proposal' : 'checking' });
            }
            break;
          case 'response.reasoning_summary_text.delta':
            reasoning += ev.delta;
            send({ type: 'reasoning', delta: ev.delta });
            break;
          case 'response.reasoning_summary_part.done':
            reasoning += '\n\n';
            send({ type: 'reasoning', delta: '\n\n' });
            break;
          case 'response.output_text.delta':
            text += ev.delta;
            send({ type: 'text', delta: ev.delta });
            break;
          case 'response.output_item.done':
            if (ev.item?.type === 'function_call') calls.push(ev.item);
            break;
          case 'response.completed':
          case 'response.incomplete':
            response = ev.response;
            break;
          case 'response.failed':
            throw new Error(ev.response?.error?.message || 'response.failed');
          case 'error':
            throw new Error(ev.message || 'stream error');
        }
      }

      if (response) {
        const cost = log(response);
        if (typeof cost === 'number') costUsd = (costUsd ?? 0) + cost;
        const used = response.usage?.output_tokens_details?.reasoning_tokens;
        if (typeof used === 'number') reasoningTokens = (reasoningTokens ?? 0) + used;
      }
      toolArgs = calls.find(c => c.name === proposeTool)?.arguments ?? null;
      if (toolArgs !== null || calls.length === 0 || !runTool || response?.status === 'incomplete') break;
      input.push(...response.output);
      for (const call of calls) {
        input.push({ type: 'function_call_output', call_id: call.call_id, output: await runTool(call.name, call.arguments, { send, signal: abort.signal }) });
      }
    }

    const proposal = toolArgs !== null ? toProposal(toolArgs) : null;
    const reply = text.trim().slice(0, MAX_REPLY);
    if (!reply && !proposal) {
      send({ type: 'error', error: response?.status === 'incomplete' ? 'Die Antwort wurde abgebrochen (zu lang). Bitte nochmal versuchen.' : 'Leere Antwort von der KI' });
    } else {
      send({
        type: 'done',
        reply: reply || fallbackReply,
        proposal,
        meta: { model, effort, seconds: Math.round((Date.now() - started) / 100) / 10, reasoningTokens, costUsd },
        reasoning: reasoning.trim().slice(0, 8000) || undefined,
      });
    }
  } catch (error) {
    if (abort.signal.aborted) return; // the user pressed Stopp / closed the chat
    console.error(`${label} error:`, error);
    send({ type: 'error', error: 'Fehler beim Chat' });
  } finally {
    clearInterval(ping);
    res.end();
  }
}
