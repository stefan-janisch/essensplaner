import React, { createContext, useContext, useMemo, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import type { Components } from 'react-markdown';
import { AlarmClock, Lightbulb, TriangleAlert } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import type { Element, ElementContent, Root, RootContent } from 'hast';
import type { Ingredient } from '../types/index.js';
import { createIngredientFinder, ingredientAmount, splitInline } from '../utils/recipeInline';
import type { IngredientFinder, InlinePart } from '../utils/recipeInline';
import { normalizeCallouts } from '../utils/recipeCallouts';
import { useTicks } from '../hooks/useTicks';
import type { Ticks } from '../hooks/useTicks';
import { formatCountdown, setDockOpen, startTimer, stopTimer, useTimerSeconds } from '../utils/kitchenTimers';

/**
 * „Zubereitung“ of a recipe: Markdown when the text has Markdown markers, else the legacy
 * plain-text format. Both get the same tappable parts, found without AI (recipeInline.ts): time
 * chips with a timer, temperature badges, ingredient amounts, scaled {…} quantities — and step
 * numbers that tick a step off. „> **Achtung|Tipp|Vorab:**“ lines become boxes (recipeCallouts.ts).
 */

interface RecipeTextProps {
  text: string;
  /** Multiplies the {…} quantities and the ingredient amounts like the list (1 = as written). */
  scale?: number;
  ingredients?: Ingredient[];
  /** Names the timers and keeps the ticked steps while the dialog is closed. */
  recipe?: { id: string; name: string };
  /** Ticked steps from the caller (the recipe view keeps them per plan); else per session. */
  ticks?: Ticks;
}

interface TextContext {
  ingredients: Ingredient[];
  scale: number;
  recipeId: string;
  recipeName: string;
  done: ReadonlySet<number>;
  toggleDone: (step: number) => void;
}

const RecipeTextContext = createContext<TextContext>({
  ingredients: [], scale: 1, recipeId: '', recipeName: '', done: new Set(), toggleDone: () => {},
});

/* ---------- inline parts ---------- */

function TimeChip({ text, seconds, id = 0, step }: { text: string; seconds: number; id?: number; step: string }) {
  const { recipeId, recipeName } = useContext(RecipeTextContext);
  const timerId = `${recipeId}|${id}|${text}`;
  const left = useTimerSeconds(timerId);
  const onClick = () => {
    if (left == null) startTimer({ id: timerId, recipe: recipeName, step, label: text }, seconds);
    else if (left === 0) stopTimer(timerId);
    // A running timer is stopped in the dock only — a stray tap must not lose it.
    else setDockOpen(true);
  };
  const label = left == null ? `Timer starten: ${text}` : left === 0 ? `Timer fertig, Alarm beenden: ${text}` : `Timer läuft: ${text}`;
  return (
    <button type="button" className={`recipe-time${left == null ? '' : left === 0 ? ' is-done' : ' is-running'}`}
      onClick={onClick} title={label} aria-label={label}>
      {left == null ? text : left === 0 ? 'fertig' : formatCountdown(left)}
    </button>
  );
}

/** „Weizenmehl (Type 480)“ → „Weizenmehl“ */
const shortName = (name: string) => name.split(/[,(]/)[0].trim();

function IngredientMention({ text, indexes }: { text: string; indexes: number[] }) {
  const { ingredients, scale } = useContext(RecipeTextContext);
  const [open, setOpen] = useState(false);
  const items = indexes.map(i => ingredients[i]).filter(Boolean);
  if (!items.length) return <>{text}</>;
  const full = items.map(i => `${ingredientAmount(i, scale)} ${i.name}${i.section ? ` (${i.section})` : ''}`).join(' + ');
  // The list's own name only where it says more than the word in the text („Mehl“ → Weizenmehl).
  const name = shortName(items[0].name);
  const amount = items.map(i => ingredientAmount(i, scale)).join(' + ');
  const toggle = () => setOpen(o => !o);
  return (
    <>
      <span className="recipe-ing" role="button" tabIndex={0} title={full} aria-expanded={open} onClick={toggle}
        onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggle(); } }}>
        {text}
      </span>
      {open && <span className="recipe-ing-amount"> ({amount}{items.length === 1 && name.length < 30 && !text.startsWith(name) ? ` ${name}` : ''})</span>}
    </>
  );
}

function Part({ part, step }: { part: InlinePart; step: string }) {
  switch (part.type) {
    case 'qty': return <mark className="recipe-qty" title={`Im Rezept: ${part.original}`}>{part.text}</mark>;
    case 'time': return <TimeChip text={part.text} seconds={part.seconds} id={part.id} step={step} />;
    case 'temp': return <span className="recipe-temp">{part.text}</span>;
    case 'ing': return <IngredientMention text={part.text} indexes={part.indexes} />;
    default: return <>{part.text}</>;
  }
}

function StepNumber({ ordinal, label }: { ordinal: number; label: string }) {
  const { done, toggleDone } = useContext(RecipeTextContext);
  const isDone = done.has(ordinal);
  return (
    <button type="button" className="recipe-step-number" aria-pressed={isDone} onClick={() => toggleDone(ordinal)}
      title={isDone ? 'Schritt wieder öffnen' : 'Schritt abhaken'} aria-label={`Schritt ${label} abhaken`}>
      {isDone ? '✓' : `${label}.`}
    </button>
  );
}

/** splitInline with numbered times; the number must not depend on the scale (running timers). */
function createSplitter(scale: number, finder: IngredientFinder) {
  let timeId = 0;
  return (text: string, section: string | undefined, seen: Set<string>) =>
    splitInline(text, { scale, finder, section, seen }).map(part => (part.type === 'time' ? { ...part, id: timeId++ } : part));
}

/** The wok's nutrition breakdown at the end of its text: no chips, no amounts. */
const PLAIN_SECTION_RE = /^Nährwerte/;

/* ---------- Markdown ---------- */

const textOf = (node: RootContent | ElementContent): string =>
  node.type === 'text' ? node.value : 'children' in node ? node.children.map(c => textOf(c as ElementContent)).join('') : '';

const CALLOUT_CLASS: Record<string, string> = { Achtung: 'is-warn', Tipp: 'is-tip', Vorab: 'is-pre' };
const CALLOUT_ICONS: Record<string, LucideIcon> = { 'is-pre': AlarmClock, 'is-warn': TriangleAlert, 'is-tip': Lightbulb };

/** <blockquote><p><strong>Tipp:</strong> …</p></blockquote> → the box's markup. */
function toCallout(quote: Element): void {
  const p = quote.children.find((c): c is Element => c.type === 'element');
  const first = p?.children[0];
  if (!p || first?.type !== 'element' || first.tagName !== 'strong') return;
  const label = textOf(first).replace(/:\s*$/, '').trim();
  const kind = CALLOUT_CLASS[label];
  if (!kind) return;
  quote.tagName = 'div';
  quote.properties = { className: ['recipe-callout', kind], role: 'note' };
  quote.children = [
    ...(CALLOUT_ICONS[kind] ? [{ type: 'element', tagName: 'span', properties: { dataCalloutIcon: kind }, children: [] } satisfies Element] : []),
    { type: 'element', tagName: 'strong', properties: { className: ['recipe-callout-label'] }, children: [{ type: 'text', value: label }] },
    { type: 'element', tagName: 'div', properties: {}, children: [{ ...p, children: p.children.slice(1) }, ...quote.children.filter(c => c !== p && c.type === 'element')] },
  ];
}

/**
 * Rehype plugin: numbers the steps, turns the callout quotes into boxes and splits text nodes
 * into <span data-part> elements, which PartSpan draws.
 */
function rehypeRecipe({ scale, finder }: { scale: number; finder: IngredientFinder }) {
  return (tree: Root) => {
    let section: string | undefined;
    let ordinal = 0;
    const split = createSplitter(scale, finder);

    const walk = (el: Element, step: string, seen: Set<string>) => {
      if (/^(?:h[1-6]|a|code|pre)$/.test(el.tagName)) return;
      if (el.tagName === 'blockquote') toCallout(el);
      el.children = el.children.flatMap((child): ElementContent[] => {
        if (child.type === 'element') { walk(child, step, seen); return [child]; }
        if (child.type !== 'text') return [child];
        return split(child.value, section, seen).map((part): ElementContent => (part.type === 'text'
          ? { type: 'text', value: part.text }
          : {
              type: 'element', tagName: 'span',
              properties: { dataPart: JSON.stringify(part), dataStep: step },
              children: [{ type: 'text', value: part.text }],
            }));
      });
    };

    for (const node of tree.children) {
      if (node.type !== 'element') continue;
      if (/^h[1-6]$/.test(node.tagName)) { section = textOf(node); continue; }
      if (section && PLAIN_SECTION_RE.test(section)) continue;
      if (node.tagName !== 'ol') { walk(node, '', new Set()); continue; }
      let label = Number(node.properties.start ?? 1);
      node.properties.className = ['recipe-steps'];
      for (const li of node.children) {
        if (li.type !== 'element' || li.tagName !== 'li') continue;
        walk(li, `Schritt ${label}`, new Set());
        li.properties.dataOrdinal = String(ordinal++);
        li.properties.dataLabel = String(label++);
      }
    }
  };
}

type HastProps = { node?: Element };
const prop = (node: Element | undefined, name: string) => {
  const value = node?.properties[name];
  return typeof value === 'string' ? value : undefined;
};

function PartSpan({ node, children, ...rest }: React.ComponentProps<'span'> & HastProps) {
  const Icon = CALLOUT_ICONS[prop(node, 'dataCalloutIcon') ?? ''];
  if (Icon) return <Icon className="recipe-callout-icon" aria-hidden="true" />;
  const raw = prop(node, 'dataPart');
  if (!raw) return <span {...rest}>{children}</span>;
  return <Part part={JSON.parse(raw) as InlinePart} step={prop(node, 'dataStep') ?? ''} />;
}

function ListItem({ node, children }: React.ComponentProps<'li'> & HastProps) {
  const { done } = useContext(RecipeTextContext);
  const label = prop(node, 'dataLabel');
  if (!label) return <li>{children}</li>;
  const ordinal = Number(prop(node, 'dataOrdinal'));
  return (
    <li className={`recipe-step${done.has(ordinal) ? ' is-done' : ''}`}>
      <StepNumber ordinal={ordinal} label={label} />
      <div className="recipe-step-body">{children}</div>
    </li>
  );
}

const Heading = ({ children }: { children?: React.ReactNode }) => <div className="recipe-text-heading">{children}</div>;

// Module level: new component identities on every render would remount the chips.
const MARKDOWN_COMPONENTS: Components = {
  a: ({ href, title, children }) => <a href={href} title={title} target="_blank" rel="noreferrer">{children}</a>,
  h1: Heading, h2: Heading, h3: Heading, h4: Heading,
  span: PartSpan,
  li: ListItem,
};

function MarkdownText({ text, scale, finder }: { text: string; scale: number; finder: IngredientFinder }) {
  return useMemo(() => (
    <ReactMarkdown components={MARKDOWN_COMPONENTS} rehypePlugins={[[rehypeRecipe, { scale, finder }]]}>
      {normalizeCallouts(text)}
    </ReactMarkdown>
  ), [text, scale, finder]);
}

/* ---------- legacy plain text ---------- */

// Numbered steps ("1.") are no marker on purpose — legacy recipes rely on them.
function looksLikeMarkdown(text: string): boolean {
  return /^#{1,6}\s/m.test(text)      // headings (## Aufbewahrung)
    || /\*\*[^*\n]+\*\*/.test(text)   // bold
    || /^[-*]\s+/m.test(text)         // bullet lists
    || /^\s*>\s/m.test(text);         // boxes
}

type LegacyLine = { kind: 'heading'; parts: InlinePart[] } | { kind: 'text'; parts: InlinePart[] } | { kind: 'step'; label: string; ordinal: number; parts: InlinePart[] };

const STEP_RE = /^(\d+)\.\s+(.*)/;

/** Blocks separated by blank lines; a short line above numbered ones is a heading. */
function parseLegacy(text: string, scale: number, finder: IngredientFinder): LegacyLine[][] {
  const blocks = text.split(/\n\n+/).map(b => b.split('\n').map(l => l.trim()).filter(Boolean));
  const isNumbered = (lines: string[] | undefined) => !!lines?.some(l => STEP_RE.test(l));
  const split = createSplitter(scale, finder);
  let section: string | undefined;
  let ordinal = 0;
  return blocks.map((lines, bi) => lines.map((line, li): LegacyLine => {
    const step = line.match(STEP_RE);
    if (step) {
      return { kind: 'step', label: step[1], ordinal: ordinal++, parts: split(step[2], section, new Set()) };
    }
    const short = li === 0 && line.length < 60;
    if (short && (lines.length === 1 ? isNumbered(blocks[bi + 1]) : isNumbered(lines))) {
      section = line.replace(/:\s*$/, '');
      return { kind: 'heading', parts: [{ type: 'text', text: line }] };
    }
    return { kind: 'text', parts: split(line, section, new Set()) };
  })).filter(block => block.length > 0);
}

function LegacyText({ text, scale, finder }: { text: string; scale: number; finder: IngredientFinder }) {
  const { done } = useContext(RecipeTextContext);
  const blocks = useMemo(() => parseLegacy(text, scale, finder), [text, scale, finder]);
  return (
    <>
      {blocks.map((lines, bi) => (
        <div key={bi} className="recipe-text-block">
          {lines.map((line, li) => {
            const step = line.kind === 'step' ? `Schritt ${line.label}` : '';
            const content = line.parts.map((part, pi) => <Part key={pi} part={part} step={step} />);
            if (line.kind === 'heading') return <Heading key={li}>{content}</Heading>;
            if (line.kind === 'text') return <p key={li}>{content}</p>;
            return (
              <div key={li} className={`recipe-step${done.has(line.ordinal) ? ' is-done' : ''}`}>
                <StepNumber ordinal={line.ordinal} label={line.label} />
                <div className="recipe-step-body">{content}</div>
              </div>
            );
          })}
        </div>
      ))}
    </>
  );
}

const NO_INGREDIENTS: Ingredient[] = [];

export function FormattedRecipeText({ text, scale = 1, ingredients = NO_INGREDIENTS, recipe, ticks }: RecipeTextProps) {
  const finder = useMemo(() => createIngredientFinder(ingredients), [ingredients]);
  const recipeId = recipe?.id ?? '';
  const recipeName = recipe?.name ?? 'Rezept';
  const sessionTicks = useTicks('steps', recipeId, text);
  const { ticked: done, toggle } = ticks ?? sessionTicks;
  const Text = looksLikeMarkdown(text) ? MarkdownText : LegacyText;
  return (
    <RecipeTextContext.Provider value={{ ingredients, scale, recipeId, recipeName, done, toggleDone: toggle }}>
      <div className="recipe-text"><Text text={text} scale={scale} finder={finder} /></div>
    </RecipeTextContext.Provider>
  );
}
