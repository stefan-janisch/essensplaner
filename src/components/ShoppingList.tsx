import React, { useState, useEffect, useMemo, useRef } from 'react';
import { format, parseISO } from 'date-fns';
import { de } from 'date-fns/locale';
import {
  Archive, ArrowDownAZ, CalendarDays, Check, ChevronDown, ChevronUp, Copy, EllipsisVertical, LoaderCircle, MessageCircle, Pencil, Plus, Printer, Send, ShoppingBasket, Store,
} from 'lucide-react';
import { useMealPlan } from '../context/MealPlanContext';
import { api, API_URL } from '../api/client';
import {
  applyConversions, conversionsNeeded, defaultShoppingRange, entriesInRange, formatAmounts, formatSourceAmount,
  generateShoppingList, planDays, purchaseAmount, shoppingNameKey,
} from '../utils/shoppingListAggregator';
import type { AggregatedIngredient, ShoppingRange, UnitConversionResult } from '../utils/shoppingListAggregator';
import { OTHER_CATEGORY } from '../constants/shoppingCategories';
import { useColumnCount } from '../hooks/useColumnCount';
import { useShoppingOrder } from '../hooks/useShoppingOrder';
import { categoryLabel, groupLabel, sectionColumns, shopSections } from '../utils/shoppingCategories';
import type { ShopSection } from '../utils/shoppingCategories';
import { pantryMatcher } from '../utils/shoppingPantry';
import { formatDateRange } from '../utils/planDates';
import { planPortionFactor, portionFactorLabel } from '../utils/planPortions';
import { openPlanChat } from '../utils/planChatStore';
import { showToast } from '../utils/toasts';
import { ActionMenu } from './ActionMenu';
import { DayPopover } from './DayPopover';
import { ShopPresetDialog } from './ShopPresetDialog';

/**
 * 🛒 The plan's shopping list (look: App.css „SHOPPING LIST“). A line reads like a shopping slip —
 * name, dotted leader, amount — and flows into columns on wide screens. The circle ticks a line
 * off (= excluded for this plan: not printed, copied or sent to Bring!); a tap on the line opens
 * its details: recipes it comes from, rename, Vorratskammer. The names under „Im Vorrat“ open the
 * same details, with the total on top: is there enough at home?
 *
 * 🏬 Order (useShoppingOrder.ts): by name, or by category in the order of a shop. Then the lines
 * stand in sections that fold away (per device; folded lines are still printed and exported), and
 * the details move a product to another category for good.
 */

const fmtDay = (date: string) => format(parseISO(date), 'EEEEEE dd.MM.', { locale: de });
const fmtRange = (r: ShoppingRange) => (r.from === r.to ? fmtDay(r.from) : `${fmtDay(r.from)}–${fmtDay(r.to)}`);

/** A choice made for one plan; another plan starts from the defaults again. */
type PlanChoice<T> = { planId: number | undefined; value: T };

// /api/convert-units takes at most 50 conversions per request.
const CONVERT_BATCH = 50;

/** Lines with several units summed up in one, via the shared density cache (AI only on a miss). */
async function mergeUnits(list: AggregatedIngredient[]): Promise<AggregatedIngredient[]> {
  const needed = conversionsNeeded(list);
  if (needed.length === 0) return list;
  const results: UnitConversionResult[] = [];
  for (let i = 0; i < needed.length; i += CONVERT_BATCH) {
    const answer = await api.post<{ results?: UnitConversionResult[] }>('/api/convert-units', {
      conversions: needed.slice(i, i + CONVERT_BATCH),
    });
    results.push(...(answer.results ?? []));
  }
  return applyConversions(list, results);
}

const esc = (value: unknown) => String(value)
  .replace(/&/g, '&amp;')
  .replace(/</g, '&lt;')
  .replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;')
  .replace(/'/g, '&#39;');

/**
 * `page`: the phone's „Einkauf“ page — always open, with its own title and menu. In the plan
 * (desktop) the list is collapsed below the table; the parent holds that state.
 */
export const ShoppingList: React.FC<{ page?: boolean; expanded?: boolean; onExpandedChange?: (open: boolean) => void }> = ({ page = false, expanded = false, onExpandedChange }) => {
  const {
    allMealsForActivePlan, activePlan, renameIngredientInAllMeals, toggleIngredientExcluded, togglePantryBuy,
    pantryStaples, setPantryStaples, state,
  } = useMealPlan();
  const isExpanded = page || expanded;
  const setIsExpanded = (open: boolean) => onExpandedChange?.(open);
  // Phone: the period is one line; the choices open on tap.
  const [periodOpen, setPeriodOpen] = useState(false);
  // The line whose details are open, and its rename field (null = not renaming).
  const [openKey, setOpenKey] = useState<string | null>(null);
  const [editingName, setEditingName] = useState<string | null>(null);
  const [stockOpen, setStockOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  // 🏬 The shop being edited; id null = a new one.
  const [editingShop, setEditingShop] = useState<{ id: number | null } | null>(null);
  // The merged list belongs to the list it was computed from: after a plan change the fresh
  // (unmerged) list shows until its own merge is back — never an older merge.
  const [merged, setMerged] = useState<{ listKey: string; list: AggregatedIngredient[] } | null>(null);
  const [isMerging, setIsMerging] = useState(false);
  const detailsRef = useRef<HTMLDivElement>(null);
  // The name under „Im Vorrat“ whose details are open.
  const stockAnchorRef = useRef<HTMLButtonElement | null>(null);

  // 📅 Period: plan days to buy for. Default while the plan runs: from today on (earlier days are
  // cooked); menus have no dates. Extras have no day — they come along unless unticked.
  const planId = activePlan?.id;
  const today = format(new Date(), 'yyyy-MM-dd');
  const days = useMemo(
    () => (activePlan?.planType === 'menu' ? [] : planDays(activePlan?.startDate, activePlan?.endDate)),
    [activePlan?.planType, activePlan?.startDate, activePlan?.endDate]
  );
  const firstDay = days[0];
  const lastDay = days[days.length - 1];
  const [rangeChoice, setRangeChoice] = useState<PlanChoice<ShoppingRange | null> | null>(null);
  const [extrasChoice, setExtrasChoice] = useState<PlanChoice<boolean> | null>(null);
  const range = days.length === 0
    ? null
    : rangeChoice && rangeChoice.planId === planId ? rangeChoice.value : defaultShoppingRange(firstDay, lastDay, today);
  const withExtras = range === null || (extrasChoice && extrasChoice.planId === planId ? extrasChoice.value : true);
  const chooseRange = (r: ShoppingRange | null) =>
    setRangeChoice({ planId, value: r && r.from === firstDay && r.to === lastDay ? null : r });

  const entries = activePlan?.entries;
  const planExtra = portionFactorLabel(planPortionFactor(activePlan));
  const extras = activePlan?.extras;
  const rangeFrom = range?.from;
  const rangeTo = range?.to;
  const shoppingList = useMemo(
    () => generateShoppingList(
      entriesInRange(entries || [], rangeFrom && rangeTo ? { from: rangeFrom, to: rangeTo } : null),
      allMealsForActivePlan,
      withExtras ? extras || [] : []
    ),
    [entries, extras, allMealsForActivePlan, rangeFrom, rangeTo, withExtras]
  );
  const enabledExtras = (extras || []).filter(e => e.enabled).length;
  const listKey = useMemo(
    () => JSON.stringify(shoppingList.map(i => [i.key, i.name, i.amounts])),
    [shoppingList]
  );

  useEffect(() => {
    if (!isExpanded || !shoppingList.some(item => item.amounts.length > 1)) {
      setMerged(null);
      setIsMerging(false);
      return;
    }
    let current = true;
    setIsMerging(true);
    mergeUnits(shoppingList)
      .catch(() => shoppingList)
      .then(list => {
        if (!current) return;
        setMerged({ listKey, list });
        setIsMerging(false);
      });
    return () => { current = false; };
    // shoppingList changes exactly when listKey does.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isExpanded, listKey]);

  // Details close on a click elsewhere and on Escape.
  useEffect(() => {
    if (openKey === null) return;
    const close = () => { setOpenKey(null); setEditingName(null); };
    const handleClick = (e: MouseEvent) => {
      const target = e.target as Element;
      if (detailsRef.current?.contains(target) || target.closest?.(`[data-shop-line="${CSS.escape(openKey)}"]`)) return;
      close();
    };
    const handleKey = (e: KeyboardEvent) => { if (e.key === 'Escape') close(); };
    document.addEventListener('mousedown', handleClick);
    document.addEventListener('keydown', handleKey);
    return () => {
      document.removeEventListener('mousedown', handleClick);
      document.removeEventListener('keydown', handleKey);
    };
  }, [openKey]);

  const displayList = merged?.listKey === listKey ? merged.list : shoppingList;

  const excludedSet = useMemo(
    // Stored names are lowercased display names; the key also maps an old „sahne“ to today's
    // „Schlagobers“ and „majoran (getrocknet)“ to „Majoran getrocknet“.
    () => new Set((activePlan?.excludedIngredients || []).map(shoppingNameKey)),
    [activePlan?.excludedIngredients]
  );
  const isExcluded = (item: AggregatedIngredient) => excludedSet.has(item.key);

  // 🥫 Lines the Vorratskammer covers are not bought — unless marked „diesmal kaufen“ for this plan.
  const matchPantry = useMemo(() => pantryMatcher(pantryStaples), [pantryStaples]);
  const pantryTerms = useMemo(
    () => new Map(shoppingList.map(item => [item.key, matchPantry(item.name)?.term ?? null])),
    [shoppingList, matchPantry]
  );
  const buysSet = useMemo(
    () => new Set((activePlan?.pantryBuys || []).map(shoppingNameKey)),
    [activePlan?.pantryBuys]
  );
  const isInStock = (item: AggregatedIngredient) => !!pantryTerms.get(item.key) && !buysSet.has(item.key);
  const toBuyList = displayList.filter(item => !isInStock(item));
  const stockList = displayList.filter(isInStock);

  const names = useMemo(() => shoppingList.map(item => item.name), [shoppingList]);
  const order = useShoppingOrder(names, isExpanded, planId);
  const [columnsRef, columnCount] = useColumnCount();
  const sections = order.byCategory ? shopSections(toBuyList, order.groups, order.categoryOf) : [];
  // What is printed, copied and sent: in the order of the screen, folded sections included.
  const orderedList = order.byCategory ? sections.flatMap(s => s.items) : toBuyList;
  const exportList = orderedList.filter(item => !isExcluded(item));
  const exportSections = sections
    .map(s => ({ ...s, items: s.items.filter(item => !isExcluded(item)) }))
    .filter(s => s.items.length > 0);
  const isShared = state.plans.some(p => !p.isOwner || (p.collaborators?.length ?? 0) > 0);
  const doneCount = toBuyList.length - exportList.length;
  const lineText = (item: AggregatedIngredient) => {
    const amounts = formatAmounts(item);
    return amounts ? `${item.name}: ${amounts}` : item.name;
  };

  const handlePrint = () => {
    const printWindow = window.open('', '', 'width=800,height=600');
    if (!printWindow) return;
    // The print window shares the app's origin: every value (ingredient names can come from
    // shared recipes of other users) must be escaped before it goes into document.write.
    // A slip for the pen: two columns, a box to tick per line.
    const sub = [activePlan?.name, range ? fmtRange(range) : null, planExtra && `${planExtra} für große Esser`].filter(Boolean).join(', ');
    const lines = (items: AggregatedIngredient[]) => `<ul>${items.map(item => `<li><span class="box"></span><span class="name">${esc(item.name)}</span><span class="amount">${esc(formatAmounts(item))}</span></li>`).join('')}</ul>`;
    const html = `<!DOCTYPE html>
<html lang="de">
  <head>
    <meta charset="utf-8">
    <title>Einkaufsliste</title>
    <style>
      body { font: 13px/1.4 system-ui, 'Segoe UI', Roboto, sans-serif; color: #1a1a1a; margin: 28px; }
      h1 { font-size: 20px; margin: 0; }
      p { margin: 2px 0 18px; color: #666; }
      .list { columns: 2; column-gap: 36px; }
      h2 { font-size: 13px; margin: 14px 0 2px; break-after: avoid; }
      .list > h2:first-child { margin-top: 0; }
      ul { list-style: none; padding: 0; margin: 0; }
      li { break-inside: avoid; display: flex; align-items: baseline; gap: 8px; padding: 5px 0; border-bottom: 1px solid #ddd; }
      .box { flex: none; width: 10px; height: 10px; border: 1.5px solid #444; border-radius: 2px; transform: translateY(1px); }
      .name { flex: 1; }
      .amount { white-space: nowrap; font-variant-numeric: tabular-nums; font-weight: 600; }
    </style>
  </head>
  <body>
    <h1>Einkaufsliste</h1>
    <p>${esc(sub)}</p>
    <div class="list">
      ${order.byCategory ? exportSections.map(s => `<h2>${esc(s.label)}</h2>${lines(s.items)}`).join('') : lines(exportList)}
    </div>
  </body>
</html>`;

    printWindow.document.write(html);
    printWindow.document.close();
    printWindow.print();
  };

  const handleCopyToClipboard = () => {
    const text = order.byCategory
      ? exportSections.map(s => [s.label.toUpperCase(), ...s.items.map(lineText)].join('\n')).join('\n\n')
      : exportList.map(lineText).join('\n');
    navigator.clipboard.writeText(text).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    });
  };

  const handleExportToBring = () => {
    // Bring! reads numbers: amounts to buy (whole pieces, rounded grams), „nach Belieben“ as the
    // name alone. The server writes them as „3 Zwiebeln“, „285 g Mehl“ (sanitizeBringList).
    const bringList = exportList.map(item => ({
      name: item.name,
      amounts: item.amounts
        .filter(a => a.amount > 0)
        .map(a => ({ amount: purchaseAmount(a.amount, a.unit), unit: a.unit })),
    }));

    const form = document.createElement('form');
    form.method = 'POST';
    form.action = `${API_URL}/api/bring-export`;
    form.target = '_blank';

    const input = document.createElement('input');
    input.type = 'hidden';
    input.name = 'shoppingList';
    input.value = JSON.stringify(bringList);

    form.appendChild(input);
    document.body.appendChild(form);
    form.submit();
    document.body.removeChild(form);
  };

  const toggleDetails = (item: AggregatedIngredient) => {
    setEditingName(null);
    setOpenKey(openKey === item.key ? null : item.key);
  };

  // Renames every spelling of the line (Sahne, Schlagobers, „Zitrone“ …) in all own recipes — so
  // renaming to the shown name also unifies the spellings.
  const handleSaveEdit = (item: AggregatedIngredient) => {
    const newName = (editingName ?? '').trim();
    const changing = item.rawNames.filter(n => n !== newName);
    if (newName && changing.length > 0) {
      const spellings = changing.length > 1 || changing[0] !== item.name
        ? `\n\nSchreibweisen: ${changing.map(n => `„${n}“`).join(', ')}`
        : '';
      const confirmed = window.confirm(
        `„${item.name}“ wird in allen Rezepten zu „${newName}“ umbenannt. Fortfahren?${spellings}`
      );
      if (confirmed) {
        renameIngredientInAllMeals(item.rawNames, newName);
        // The product keeps the category it was moved to; otherwise the new name gets its own.
        if (order.isMoved(item.name)) order.moveTo(newName, order.categoryOf(item.name)!).catch(() => {});
      }
    }
    setEditingName(null);
    setOpenKey(null);
  };

  const handlePantry = (item: AggregatedIngredient) => {
    if (pantryTerms.get(item.key)) {
      togglePantryBuy(item.name); // „Diesmal kaufen“ and back to „Im Vorrat“
      setOpenKey(null);
      return;
    }
    const ok = window.confirm(
      `„${item.name}“ in die Vorratskammer aufnehmen?\n\nEs steht dann in allen Einkaufslisten unter „Im Vorrat“ statt auf der Liste und zählt bei „Was kann ich kochen?“ als vorhanden.`
    );
    if (ok) {
      setPantryStaples([...pantryStaples, item.name]);
      setOpenKey(null);
    }
  };

  const handleMove = async (item: AggregatedIngredient, category: string) => {
    const before = order.categoryOf(item.name) ?? OTHER_CATEGORY.id;
    if (category === before) return;
    setOpenKey(null);
    const move = (to: string) => order.moveTo(item.name, to)
      .then(() => true)
      .catch(() => { showToast({ text: 'Die Kategorie konnte nicht gespeichert werden.' }); return false; });
    if (await move(category)) {
      showToast({
        text: `„${item.name}“ steht jetzt immer bei „${categoryLabel(category)}“`,
        action: { label: 'Rückgängig', onClick: () => { move(before); } },
      }, 8000);
    }
  };

  const renderDetails = (item: AggregatedIngredient) => {
    const inStock = isInStock(item);
    return (
      <>
        {item.sources.length > 0 && (
          <>
            <p className="shop-details-head">Enthalten in</p>
            <ul className="shop-sources">
              {item.sources.map((s, i) => (
                <li key={i}>
                  <span>{s.mealName}</span>
                  <span className="shop-source-amount">{formatSourceAmount(s)}</span>
                </li>
              ))}
            </ul>
          </>
        )}
        {order.byCategory && !inStock && editingName === null && (
          <label className="shop-category">
            <span>Kategorie</span>
            <select className="shop-select" value={order.categoryOf(item.name) ?? OTHER_CATEGORY.id} onChange={e => handleMove(item, e.target.value)}>
              {order.groups.map(g => (g.ids.length === 1
                ? <option key={g.ids[0]} value={g.ids[0]}>{categoryLabel(g.ids[0])}</option>
                : (
                  <optgroup key={g.ids[0]} label={groupLabel(g)}>
                    {g.ids.map(id => <option key={id} value={id}>{categoryLabel(id)}</option>)}
                  </optgroup>
                )))}
              <option value={OTHER_CATEGORY.id}>{OTHER_CATEGORY.label}</option>
            </select>
          </label>
        )}
        {editingName !== null ? (
          <form className="shop-rename" onSubmit={e => { e.preventDefault(); handleSaveEdit(item); }}>
            <input
              className="input"
              aria-label={`Neuer Name für „${item.name}“`}
              value={editingName}
              onChange={e => setEditingName(e.target.value)}
              onKeyDown={e => { if (e.key === 'Escape') { e.stopPropagation(); setEditingName(null); } }}
              autoFocus
            />
            <button type="submit" className="btn btn-primary btn-sm">Umbenennen</button>
            <button type="button" className="btn-ghost shop-rename-cancel" onClick={() => setEditingName(null)}>Abbrechen</button>
          </form>
        ) : (
          <div className="shop-details-actions">
            {inStock && (
              <button type="button" onClick={() => handlePantry(item)}>
                <Plus size={14} aria-hidden /> Diesmal kaufen
              </button>
            )}
            <button type="button" onClick={() => setEditingName(item.name)}>
              <Pencil size={14} aria-hidden /> Umbenennen
            </button>
            {!inStock && (
              <button type="button" onClick={() => handlePantry(item)}>
                <Archive size={14} aria-hidden /> {pantryTerms.get(item.key) ? 'Zurück in den Vorrat' : 'In die Vorratskammer'}
              </button>
            )}
          </div>
        )}
      </>
    );
  };

  // A name under „Im Vorrat“ and its details. They float (DayPopover): the names stand anywhere in
  // the line and at the end of the page. No backdrop and upwards, so the next name is one tap away.
  const renderStockName = (item: AggregatedIngredient, className: string) => {
    const open = openKey === item.key;
    const amounts = formatAmounts(item);
    return (
      <>
        <button
          type="button"
          className={className}
          data-shop-line={item.key}
          aria-expanded={open}
          title={`Vorrat: ${pantryTerms.get(item.key)}`}
          onClick={e => { stockAnchorRef.current = e.currentTarget; toggleDetails(item); }}
        >
          {item.name}
        </button>
        {open && (
          <DayPopover
            anchorRef={stockAnchorRef}
            onClose={() => (editingName !== null ? setEditingName(null) : setOpenKey(null))}
            label={`„${item.name}“ im Vorrat`}
            width={320}
            estimatedHeight={Math.min(420, 130 + 26 * item.sources.length)}
            className="shop-popover"
            backdrop={false}
            preferAbove
          >
            <div className="shop-popover-body" ref={detailsRef}>
              <p className="shop-popover-total">
                <span className="shop-name">{item.name}</span>
                <span className="shop-leader" aria-hidden />
                {amounts && <span className="shop-amount">{amounts}</span>}
              </p>
              {renderDetails(item)}
            </div>
          </DayPopover>
        )}
      </>
    );
  };

  const renderItem = (item: AggregatedIngredient) => {
    const done = isExcluded(item);
    const open = openKey === item.key;
    const pantryTerm = pantryTerms.get(item.key);
    const amounts = formatAmounts(item);
    return (
      <li key={item.key} className={`shop-item${done ? ' is-done' : ''}${open ? ' is-open' : ''}`}>
        <div className="shop-row">
          <button
            type="button"
            className="shop-check"
            aria-pressed={done}
            aria-label={done ? `„${item.name}“ wieder kaufen` : `„${item.name}“ abhaken – nicht kaufen`}
            title={done ? 'Wieder kaufen' : 'Abhaken – nicht kaufen'}
            onClick={() => toggleIngredientExcluded(item.name)}
          >
            {done && <Check size={12} strokeWidth={3.2} aria-hidden />}
          </button>
          <button
            type="button"
            className="shop-line"
            data-shop-line={item.key}
            aria-expanded={open}
            onClick={() => toggleDetails(item)}
          >
            <span className="shop-name">
              {item.name}
              {pantryTerm && <span className="shop-tag">trotz Vorrat</span>}
            </span>
            <span className="shop-leader" aria-hidden />
            {amounts && <span className="shop-amount">{amounts}</span>}
          </button>
        </div>

        {open && (
          <div className="shop-details" ref={detailsRef}>
            {renderDetails(item)}
          </div>
        )}
      </li>
    );
  };

  // A section of the shop: the heading folds it away and counts what is still to buy.
  const renderSection = (section: ShopSection<AggregatedIngredient>) => {
    const open = !order.collapsed.has(section.key);
    const left = section.items.filter(item => !isExcluded(item)).length;
    return (
      <section key={section.key} className={`shop-section${open ? '' : ' is-collapsed'}${left === 0 ? ' is-done' : ''}`}>
        <h4>
          <button type="button" aria-expanded={open} onClick={() => { setOpenKey(null); order.toggleCollapsed(section.key); }}>
            <span>{section.label}</span>
            <span className="shop-section-count" aria-label={left === 0 ? 'alles abgehakt' : `${left} zu kaufen`}>
              {left === 0 ? <Check size={15} strokeWidth={2.6} aria-hidden /> : left}
            </span>
            <ChevronDown size={17} className="shop-section-chevron" aria-hidden />
          </button>
        </h4>
        {open && <ul className="shop-list is-section">{section.items.map(renderItem)}</ul>}
      </section>
    );
  };

  const chooseSort = (sort: string) => {
    setOpenKey(null);
    order.chooseSort(sort).catch(() => showToast({ text: 'Die Sortierung konnte nicht gespeichert werden.' }));
  };
  const orderName = order.sort === 'az' ? 'Alphabetisch' : order.preset?.name ?? 'Nach Kategorie';
  const orderMenu = order.available && (
    <ActionMenu
      label="Sortierung"
      className="shop-order"
      align={page ? 'left' : 'right'}
      width={290}
      items={[
        ...order.presets.map(p => ({
          label: p.name, icon: Store, hint: p.ownerEmail ? `von ${p.ownerEmail}` : undefined,
          checked: order.preset?.id === p.id, onSelect: () => chooseSort(String(p.id)),
        })),
        { label: 'Nach Kategorie', icon: Store, hint: 'übliche Reihenfolge im Supermarkt', checked: order.sort === 'standard', onSelect: () => chooseSort('standard') },
        { label: 'Alphabetisch', icon: ArrowDownAZ, checked: order.sort === 'az', onSelect: () => chooseSort('az') },
        order.preset && { label: 'Reihenfolge bearbeiten', icon: Pencil, separator: true, onSelect: () => setEditingShop({ id: order.preset!.id }) },
        { label: 'Neues Geschäft', icon: Plus, separator: !order.preset, onSelect: () => setEditingShop({ id: null }) },
      ]}
    >
      {order.sort === 'az' ? <ArrowDownAZ size={18} aria-hidden /> : <Store size={18} aria-hidden />}
      <span>{orderName}</span>
      <ChevronDown size={17} aria-hidden />
    </ActionMenu>
  );
  const shopInEditor = editingShop?.id != null ? order.presets.find(p => p.id === editingShop.id) ?? null : null;

  const visibleCount = shoppingList.filter(item => !isInStock(item) && !isExcluded(item)).length;

  // Nothing to buy in the whole plan: no panel. In a chosen period only: the panel stays, so the
  // period can be changed.
  if (shoppingList.length === 0 && (range === null || generateShoppingList(entries || [], allMealsForActivePlan, extras || []).length === 0)) {
    return page ? (
      <section className="shop is-page" aria-label="Einkaufsliste">
        <h2 className="page-title">Einkauf</h2>
        <p className="empty-hint">{activePlan ? `In „${activePlan.name}“ ist noch nichts geplant, das du einkaufen musst.` : 'Leg zuerst einen Plan an.'}</p>
      </section>
    ) : null;
  }

  if (!isExpanded) {
    return (
      <button type="button" className="shop-summary" onClick={() => setIsExpanded(true)}>
        <ShoppingBasket className="shop-title-icon" aria-hidden />
        <span className="shop-summary-text">
          <strong>Einkaufsliste</strong>
          <span className="shop-sub">
            {visibleCount} {visibleCount === 1 ? 'Zutat' : 'Zutaten'}{range ? ` für ${fmtRange(range)}` : ''}
          </span>
        </span>
        <span className="shop-summary-open">Anzeigen <ChevronDown size={16} aria-hidden /></span>
      </button>
    );
  }

  const showToday = days.length > 0 && today >= firstDay && today <= lastDay && today !== firstDay;
  const from = range?.from ?? firstDay;
  const to = range?.to ?? lastDay;

  return (
    <section className={`shop${page ? ' is-page' : ''}`} aria-label="Einkaufsliste">
      <header className="shop-head">
        <div className="shop-title">
          {!page && <ShoppingBasket className="shop-title-icon" aria-hidden />}
          <div>
            {page ? <h2 className="page-title">Einkauf</h2> : <h3>Einkaufsliste</h3>}
            <p className="shop-sub" aria-live="polite">
              {exportList.length} {exportList.length === 1 ? 'Zutat' : 'Zutaten'}
              {doneCount > 0 && `, ${doneCount} abgehakt`}
              {page && activePlan && `, ${activePlan.name}`}
              {planExtra && `, ${planExtra} für große Esser`}
              {isMerging && (
                <span className="shop-merging">
                  <LoaderCircle size={13} className="shop-spin" aria-hidden /> Einheiten werden zusammengerechnet
                </span>
              )}
              {order.isSorting && (
                <span className="shop-merging">
                  <LoaderCircle size={13} className="shop-spin" aria-hidden /> Neue Zutaten werden zugeordnet
                </span>
              )}
            </p>
          </div>
        </div>
        <div className="shop-actions">
          <button type="button" className="btn btn-primary shop-bring" onClick={handleExportToBring} disabled={exportList.length === 0}>
            <Send size={15} aria-hidden /> An Bring! senden
          </button>
          {page ? (
            <ActionMenu
              label="Weitere Aktionen"
              icon={copied ? Check : EllipsisVertical}
              items={[
                { label: 'Liste verkleinern', icon: MessageCircle, hint: 'im Chat: was du tauschen könntest', disabled: exportList.length === 0, onSelect: () => openPlanChat('shrink') },
                { label: 'Als Text kopieren', icon: Copy, disabled: exportList.length === 0, onSelect: handleCopyToClipboard },
                { label: 'Drucken', icon: Printer, disabled: exportList.length === 0, onSelect: handlePrint },
              ]}
            />
          ) : (
            <>
              <button type="button" className="btn btn-outline" onClick={() => openPlanChat('shrink')} disabled={exportList.length === 0} title="Im Chat fragen, welche Rezepte du tauschen könntest">
                <MessageCircle size={15} aria-hidden /> Liste verkleinern
              </button>
              <button type="button" className="shop-icon-btn" onClick={handlePrint} title="Drucken" aria-label="Drucken" disabled={exportList.length === 0}>
                <Printer size={18} aria-hidden />
              </button>
              <button type="button" className="shop-icon-btn" onClick={handleCopyToClipboard} title="Als Text kopieren" aria-label="Als Text kopieren" disabled={exportList.length === 0}>
                {copied ? <Check size={18} aria-hidden /> : <Copy size={18} aria-hidden />}
              </button>
              <button type="button" className="shop-icon-btn" onClick={() => setIsExpanded(false)} title="Einklappen" aria-label="Einklappen">
                <ChevronUp size={18} aria-hidden />
              </button>
            </>
          )}
          {copied && <span className="visually-hidden" role="status">Kopiert</span>}
        </div>
      </header>

      <div className="shop-controls">
        {page && days.length > 0 && (
          <button type="button" className="shop-period-toggle" aria-expanded={periodOpen} onClick={() => setPeriodOpen(o => !o)}>
            <CalendarDays size={19} aria-hidden />
            <span>{range === null ? 'Ganzer Plan' : range.from === today && range.to === lastDay ? 'Ab heute' : 'Zeitraum'}, {formatDateRange(from, to, today)}</span>
            <ChevronDown size={18} className="shop-stock-chevron" aria-hidden />
          </button>
        )}
        {days.length > 0 && (!page || periodOpen) && (
          <div className="shop-period" role="group" aria-label="Für welche Tage einkaufen">
            <CalendarDays size={17} className="shop-period-icon" aria-hidden />
            <div className="shop-seg">
              {showToday && (
                <button
                  type="button"
                  aria-pressed={range?.from === today && range.to === lastDay}
                  onClick={() => chooseRange({ from: today, to: lastDay })}
                >
                  Ab heute
                </button>
              )}
              <button type="button" aria-pressed={range === null} onClick={() => chooseRange(null)}>
                Ganzer Plan
              </button>
            </div>
            <span className="shop-days">
              <select
                className="shop-select"
                aria-label="Einkaufen ab"
                value={from}
                onChange={e => chooseRange({ from: e.target.value, to: to < e.target.value ? e.target.value : to })}
              >
                {days.map(d => <option key={d} value={d}>{fmtDay(d)}</option>)}
              </select>
              <span aria-hidden>bis</span>
              <select
                className="shop-select"
                aria-label="Einkaufen bis"
                value={to}
                onChange={e => chooseRange({ from, to: e.target.value })}
              >
                {days.filter(d => d >= from).map(d => <option key={d} value={d}>{fmtDay(d)}</option>)}
              </select>
            </span>
            {range !== null && enabledExtras > 0 && (
              <label className="shop-extras" title="Extras gehören zu keinem Tag">
                <input type="checkbox" checked={withExtras} onChange={e => setExtrasChoice({ planId, value: e.target.checked })} />
                Extras ({enabledExtras})
              </label>
            )}
          </div>
        )}
        {orderMenu}
      </div>

      {toBuyList.length === 0 ? (
        <p className="shop-empty">
          {shoppingList.length === 0
            ? 'Für diese Tage ist nichts geplant. Wähle „Ganzer Plan“ oder andere Tage.'
            : 'Alles ist im Vorrat – für diese Tage musst du nichts einkaufen.'}
        </p>
      ) : !order.ready ? (
        <div className="shop-loading" aria-busy="true"><LoaderCircle size={22} className="shop-spin" aria-label="Wird geladen" /></div>
      ) : order.byCategory ? (
        <div className="shop-sections" ref={columnsRef}>
          {sectionColumns(sections, columnCount).map((column, i) => <div key={i}>{column.map(renderSection)}</div>)}
        </div>
      ) : (
        <ul
          className="shop-list"
          style={{
            '--shop-rows-2': Math.ceil(toBuyList.length / 2),
            '--shop-rows-3': Math.ceil(toBuyList.length / 3),
          } as React.CSSProperties}
        >
          {toBuyList.map(renderItem)}
        </ul>
      )}

      {stockList.length > 0 && (
        <div className={`shop-stock${stockOpen ? ' is-open' : ''}`}>
          <button type="button" className="shop-stock-head" aria-expanded={stockOpen} onClick={() => { setOpenKey(null); setStockOpen(!stockOpen); }}>
            <Archive size={16} aria-hidden />
            <span>{stockList.length} {stockList.length === 1 ? 'Zutat hast du' : 'Zutaten hast du'} im Vorrat</span>
            <ChevronDown size={16} className="shop-stock-chevron" aria-hidden />
          </button>
          {stockOpen ? (
            <>
              <ul className="shop-chips">
                {stockList.map(item => (
                  <li key={item.key} className="shop-chip">
                    <button
                      type="button"
                      className="shop-chip-buy"
                      onClick={() => togglePantryBuy(item.name)}
                      title="Diesmal kaufen"
                      aria-label={`„${item.name}“ diesmal kaufen`}
                    >
                      <Plus size={13} strokeWidth={2.6} aria-hidden />
                    </button>
                    {renderStockName(item, 'shop-chip-name')}
                  </li>
                ))}
              </ul>
              <p className="shop-stock-hint">
                Tippe auf eine Zutat, um zu sehen, wie viel du brauchst, oder auf +, um sie diesmal zu kaufen. Die Vorratskammer bearbeitest du unter „Was kann ich kochen?“.
              </p>
            </>
          ) : (
            <ul className="shop-stock-names">
              {stockList.map(item => <li key={item.key}>{renderStockName(item, 'shop-stock-name')}</li>)}
            </ul>
          )}
        </div>
      )}

      {editingShop && (
        <ShopPresetDialog
          preset={shopInEditor}
          start={order.groups}
          isShared={isShared}
          onSave={(name, groups) => order.savePreset(editingShop.id, name, groups)}
          onDelete={shopInEditor?.isOwn ? () => order.deletePreset(shopInEditor.id) : undefined}
          onClose={() => setEditingShop(null)}
        />
      )}
    </section>
  );
};
