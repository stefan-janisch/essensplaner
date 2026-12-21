/**
 * Boxes in recipe texts (rule E2 in server/recipeStyle.js): „> **Achtung:** …“, „> **Tipp:** …“
 * directly under the step they belong to, „> **Vorab:** …“ above step 1 (lead time). The recipe
 * view draws them as callouts (RecipeText.tsx), the plan shows the Vorab line ahead of the day
 * (planAhead.ts).
 */

export type CalloutLabel = 'Achtung' | 'Tipp' | 'Vorab';

const CALLOUT_LINE_RE = /^\s*>\s*\*\*\s*(Achtung|Tipp|Vorab)\s*:?\s*\*\*\s*:?\s*(.*)$/;
const QUOTE_LINE_RE = /^\s*>\s?(.*)$/;
const STEP_LINE_RE = /^(\s{0,3}\d{1,3}[.)]\s+)\S/;

export interface Callout { label: CalloutLabel; text: string }

type Piece = { line: string } | { callout: Callout };

/** The text as plain lines and whole callouts (quote lines after a callout line belong to it). */
function pieces(text: string): Piece[] {
  const out: Piece[] = [];
  let open: Callout | null = null;
  for (const line of text.split('\n')) {
    const start = line.match(CALLOUT_LINE_RE);
    if (start) {
      open = { label: start[1] as CalloutLabel, text: start[2].trim() };
      out.push({ callout: open });
      continue;
    }
    const more = open ? line.match(QUOTE_LINE_RE) : null;
    if (open && more) {
      open.text = `${open.text} ${more[1].trim()}`.trim();
      continue;
    }
    open = null;
    out.push({ line });
  }
  return out;
}

export function listCallouts(text: string | undefined): Callout[] {
  if (!text || !text.includes('>')) return [];
  return pieces(text).flatMap(p => ('callout' in p && p.callout.text ? [p.callout] : []));
}

/** The text without its boxes (the ingredient order follows the steps, not the warnings). */
export function stripCallouts(text: string): string {
  if (!text.includes('>')) return text;
  return pieces(text).flatMap(p => ('line' in p ? [p.line] : [])).join('\n');
}

/**
 * Puts every callout where Markdown attaches it correctly, however the AI or the user indented it:
 * Vorab at the margin, the others at the content column of the step above them („10. “ needs four
 * spaces), each one a block of its own.
 */
export function normalizeCallouts(text: string): string {
  if (!text.includes('>')) return text;
  const out: string[] = [];
  let indent = 0;
  for (const p of pieces(text)) {
    if ('line' in p) {
      const step = p.line.match(STEP_LINE_RE);
      if (step) indent = step[1].length;
      // A heading or paragraph at the margin ends the step; indented lines still belong to it.
      else if (/^\S/.test(p.line)) indent = 0;
      out.push(p.line);
      continue;
    }
    if (!p.callout.text) continue;
    const pad = p.callout.label === 'Vorab' ? '' : ' '.repeat(indent);
    out.push('', `${pad}> **${p.callout.label}:** ${p.callout.text}`, '');
  }
  return out.join('\n').replace(/\n{3,}/g, '\n\n').replace(/^\n+/, '');
}
