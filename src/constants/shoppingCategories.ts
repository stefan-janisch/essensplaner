/**
 * 🏬 Categories of the shopping list, in the built-in order. The list is fixed; presets per shop
 * order and combine it. Server copy with the hints for the AI: server/shoppingCategories.js — same
 * ids, order and labels (scripts/test-shopping-list.js checks it).
 * `short` is for the heading of a combined group („Obst, Gemüse & Kräuter“).
 */
export interface ShopCategory { id: string; label: string; short: string }

export const SHOP_CATEGORIES: ShopCategory[] = [
  { id: 'obst', label: 'Obst', short: 'Obst' },
  { id: 'gemuese', label: 'Gemüse & Salat', short: 'Gemüse' },
  { id: 'kraeuter', label: 'Frische Kräuter', short: 'Kräuter' },
  { id: 'brot', label: 'Brot & Gebäck', short: 'Brot' },
  { id: 'fleisch', label: 'Fleisch & Geflügel', short: 'Fleisch' },
  { id: 'wurst', label: 'Wurst, Schinken & Speck', short: 'Wurst' },
  { id: 'fisch', label: 'Fisch & Meeresfrüchte', short: 'Fisch' },
  { id: 'kaese', label: 'Käse', short: 'Käse' },
  { id: 'milch', label: 'Milch, Butter & Joghurt', short: 'Milch' },
  { id: 'eier', label: 'Eier', short: 'Eier' },
  { id: 'teig', label: 'Frische Teigwaren & Teige', short: 'Frische Teigwaren' },
  { id: 'vegan', label: 'Tofu & Veganes', short: 'Veganes' },
  { id: 'nudeln', label: 'Nudeln, Reis & Getreide', short: 'Nudeln' },
  { id: 'konserven', label: 'Konserven & Hülsenfrüchte', short: 'Konserven' },
  { id: 'saucen', label: 'Essig, Öl & Saucen', short: 'Saucen' },
  { id: 'gewuerze', label: 'Gewürze & Suppenwürze', short: 'Gewürze' },
  { id: 'asia', label: 'Asiatisch & International', short: 'Asiatisch' },
  { id: 'backen', label: 'Backzutaten', short: 'Backen' },
  { id: 'nuesse', label: 'Nüsse, Kerne & Trockenfrüchte', short: 'Nüsse' },
  { id: 'fruehstueck', label: 'Frühstück & Aufstriche', short: 'Frühstück' },
  { id: 'kaffee', label: 'Kaffee, Tee & Kakao', short: 'Kaffee' },
  { id: 'suesses', label: 'Süßes', short: 'Süßes' },
  { id: 'knabber', label: 'Knabbereien', short: 'Knabbereien' },
  { id: 'tk', label: 'Tiefkühl', short: 'Tiefkühl' },
  { id: 'getraenke', label: 'Alkoholfreie Getränke', short: 'Getränke' },
  { id: 'alkohol', label: 'Wein, Bier & Spirituosen', short: 'Wein' },
  { id: 'drogerie', label: 'Drogerie & Haushalt', short: 'Drogerie' },
  { id: 'spezial', label: 'Spezialzutaten', short: 'Spezialzutaten' },
];

/** What fits nowhere: always the last section, part of no preset. */
export const OTHER_CATEGORY: ShopCategory = { id: 'sonstiges', label: 'Sonstiges', short: 'Sonstiges' };
