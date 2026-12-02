// Calculates a recipe's nutrition from its ingredients with USDA data, keeping every step so the
// app can show how each number was reached. Ported from RecipeMan (nutrition/NutritionCalculator.kt).
//
// For each ingredient line: match a USDA food, convert the amount to grams (weights as written,
// USDA household measures for cups/spoons/pieces, package weights written in the line), and scale
// USDA's per-100 g values. Lines that can't be weighed are listed as not counted, never guessed.
import type { Nutrients } from '../../data/types';
import { ingredientLines, isHeader, parseIngredient, trimDecimal, type ParsedIngredient } from './ingredients.ts';
import {
  addNutrients, matchText, normalize, scaleNutrients, sourceName, type FoodMatch, type RefSource, type UsdaDatabase, type UsdaFood, type UsdaNutrients,
} from './usda.ts';

/** counted: weight from the recipe or a USDA measure. estimated: involved an assumption. skipped: not in the totals. */
export type LineStatus = 'counted' | 'estimated' | 'skipped' | 'negligible';

/**
 * Your nutrition reference for an ingredient no database covers well: an Open Food Facts product, a
 * scanned barcode, an AI estimate or a typed label. Values per 100 g, plus the weight of one piece,
 * package and serving. Saved under the ingredient's normalized name so future recipes use it too.
 */
export interface IngredientRef {
  key: string;
  name: string;
  per100g: UsdaNutrients;
  unitG?: number | null;
  packageG?: number | null;
  servingG?: number | null;
  source: RefSource;
  brand?: string;
  barcode?: string;
  url?: string;
}

/** A correction for one ingredient line, stored with the recipe (the reference is copied in, so shared recipes keep it). */
export interface CalcOverride { line: string; fdcId?: number | null; grams?: number | null; excluded?: boolean; ref?: IngredientRef | null }

export function refToFood(r: IngredientRef): UsdaFood {
  const portions: UsdaFood['portions'] = {};
  if (r.unitG) portions.each = { unit: 'each', grams: r.unitG, label: `1 piece = ${fmtG(r.unitG)} g` };
  if (r.packageG) portions.package = { unit: 'package', grams: r.packageG, label: `1 package = ${fmtG(r.packageG)} g` };
  if (r.servingG) portions.serving = { unit: 'serving', grams: r.servingG, label: `1 serving = ${fmtG(r.servingG)} g` };
  return {
    fdcId: 0, description: [r.name, r.brand].filter(Boolean).join(' · '), category: 'Saved', per100g: r.per100g, portions,
    ref: { key: r.key, source: r.source, brand: r.brand, barcode: r.barcode, url: r.url },
  };
}

/** The key an ingredient line's reference is saved under: "0.25x pack Mushrooms" → "mushroom". */
export function refKeyFor(line: string): string {
  // Packaging and measure words aren't part of the name: "1 pack mushrooms" and "200 g mushrooms" share it.
  return matchText(parseIngredient(line).rest || line).split(' ').filter((w) => !KEY_NOISE.has(w)).join(' ');
}
const KEY_NOISE = new Set(['pack', 'packet', 'bag', 'box', 'punnet', 'tub', 'carton', 'jar', 'bottle', 'pouch', 'can', 'tin',
  'clove', 'slice', 'stick', 'sprig', 'stalk', 'leaf', 'head', 'piece', 'handful', 'bunch']);

/** A saved reference whose name appears in the ingredient (longest name first). */
function savedMatch(saved: IngredientRef[], name: string): IngredientRef | null {
  const text = ` ${matchText(name)} `;
  return [...saved].filter((r) => r.key).sort((a, b) => b.key.length - a.key.length)
    .find((r) => text.includes(` ${normalize(r.key)} `)) ?? null;
}

/** Ingredients that aren't counted, or are only a best guess. */
export function needsReference(l: LineResult): boolean {
  if (l.status === 'negligible') return false; // too little to matter, whatever it matched
  return (l.status === 'skipped' && l.note !== 'Left out by you') || l.match?.kind === 'guess';
}

export function missingReason(l: LineResult): string {
  if (!l.match) return 'Not found in USDA or your saved ingredients';
  if (l.match.kind === 'guess' && l.status !== 'skipped') return `Best guess: ${l.match.food.description}`;
  return l.note.split('. ')[0].replace(/\.$/, '');
}

/** What's saved on a recipe so the breakdown can be reopened exactly as it was applied. */
export interface NutritionCalcSettings { servings: number; overrides: CalcOverride[] }

export interface LineResult {
  line: string;
  match: FoodMatch | null;
  grams: number | null;
  /** How the weight was worked out, e.g. "2 cup × 125 g (USDA: 1 cup = 125 g) = 250 g". */
  gramsHow: string;
  nutrients: UsdaNutrients | null;
  status: LineStatus;
  note: string;
}

export interface CalcResult {
  lines: LineResult[];
  total: UsdaNutrients;
  servings: number;
  perServing: UsdaNutrients;
  counted: number;
  estimated: number;
  skipped: number;
  /** Seasonings, pinches and other tiny amounts left out on purpose. */
  negligible: number;
}

const ML_PER_TSP = 4.92892;
/** Foods below this (per 100 g) without an amount are left out: herbs, leafy greens, broth, water. */
export const LOW_CALORIE_KCAL = 60;
const SEASONING_WORDS = new Set([
  'salt', 'pepper', 'peppercorn', 'peppercorns', 'spice', 'spices', 'seasoning', 'seasonings', 'herb', 'herbs', 'msg',
  'paprika', 'cumin', 'cinnamon', 'nutmeg', 'oregano', 'thyme', 'basil', 'parsley', 'cilantro', 'coriander', 'dill',
  'rosemary', 'sage', 'mint', 'chive', 'chives', 'bay', 'cayenne', 'chili', 'chilli', 'turmeric', 'curry', 'masala',
  'allspice', 'cardamom', 'fennel', 'vanilla', 'extract', 'zest', 'smoke', 'togarashi', 'sumac', 'furikake', 'zaatar',
  "za'atar", 'bouillon', 'maggi', 'worcestershire', 'worcester', 'tabasco', 'garnish', 'saffron', 'anise',
  'tarragon', 'marjoram', 'fenugreek', 'ginger', 'garlic', 'flakes',
]);

/** Words that mark a line as seasoning: "salt and pepper", "liquid smoke", "chilli flakes", "seasonings". */
export function isSeasoning(line: string): boolean {
  return line.toLowerCase().split(/[^a-z']+/).some((w) => SEASONING_WORDS.has(w));
}

const SEASONING_NOTE = 'Seasoning without an amount: too little to matter, so it isn’t counted.';

/** No amount ("salt to taste", "fresh parsley"): left out for seasonings and low-calorie foods; oil, butter, sugar… stay flagged. */
function negligibleWithoutAmount(p: ParsedIngredient, food: UsdaFood, line: string): string | null {
  if (p.quantity != null) return null;
  if (isSeasoning(line) || food.category === 'Spices and Herbs') return SEASONING_NOTE;
  const kcal = food.per100g.kcal;
  if (kcal != null && kcal < LOW_CALORIE_KCAL) return `No amount, but it’s low in calories (${Math.round(kcal)} kcal per 100 g), so it isn’t counted.`;
  return null;
}

/** Something no database knows, in a tiny amount (≤ 2 tsp), or a seasoning without an amount. */
function tinyUnknown(p: ParsedIngredient, line: string): string | null {
  if (p.quantity == null) return isSeasoning(line) ? SEASONING_NOTE : null;
  const per = p.unit ? TSP_PER[p.unit] : undefined;
  if (per == null) return null;
  return p.quantity * per <= 2 + 1e-9 ? `Only ${trimDecimal(p.quantity)} ${p.unit}: too little to matter, so it isn’t counted.` : null;
}
const MASS_G: Record<string, number> = { g: 1, kg: 1000, mg: 0.001, oz: 28.3495, lb: 453.592 };
const TSP_PER: Record<string, number> = {
  tsp: 1, tbsp: 3, cup: 48, 'fl oz': 6, pint: 96, quart: 192, gallon: 768,
  ml: 1 / ML_PER_TSP, l: 1000 / ML_PER_TSP, cl: 10 / ML_PER_TSP, dl: 100 / ML_PER_TSP,
};
const MEASURE_WORDS: [string[], string][] = [
  [['clove', 'cloves'], 'clove'], [['slice', 'slices'], 'slice'], [['stick', 'sticks'], 'stick'], [['sprig', 'sprigs'], 'sprig'],
  [['stalk', 'stalks'], 'stalk'], [['leaf', 'leaves'], 'leaf'], [['head', 'heads'], 'head'], [['can', 'cans'], 'can'], [['tin', 'tins'], 'tin'],
];
const CONTAINERS = ['pack', 'packet', 'bag', 'box', 'punnet', 'tub', 'carton', 'jar', 'bottle', 'pouch'];

export function fmtG(d: number): string {
  if (d >= 100) return String(Math.round(d));
  if (d >= 10) return trimDecimal(d, 1);
  return trimDecimal(d, 2);
}

const words = (s: string) => s.toLowerCase().split(/[^a-z]+/);

function measureWord(rest: string): string | null {
  const w = words(rest);
  for (const [forms, key] of MEASURE_WORDS) if (w.some((x) => forms.includes(x))) return key;
  return null;
}

function containerWord(rest: string): string | null {
  const w = words(rest);
  return CONTAINERS.find((c) => w.some((x) => x === c || x === `${c}s` || x === `${c}es`)) ?? null;
}

interface Weight { grams: number; how: string; estimated: boolean }

/** A weight written in the line: "(14 oz)", "(650g)". */
function packageWeight(line: string): { grams: number; text: string; index: number } | null {
  const m = /\(\s*(\d+(?:[.,]\d+)?)\s*-?\s*(g|grams?|kg|oz|ounces?|lbs?|pounds?|ml)\b[^)]*\)/i.exec(line);
  if (!m) return null;
  const n = Number(m[1].replace(',', '.'));
  const u = m[2].toLowerCase();
  const per = u.startsWith('g') || u === 'ml' ? 1 : u === 'kg' ? 1000 : u.startsWith('oz') || u.startsWith('ounce') ? 28.3495 : u.startsWith('lb') || u.startsWith('pound') ? 453.592 : null;
  if (per == null || !Number.isFinite(n)) return null;
  return { grams: n * per, text: `${m[1]} ${m[2]} (from the recipe)`, index: m.index };
}

function gramsPerTsp(food: UsdaFood) {
  for (const [key, tsps] of [['tsp', 1], ['tbsp', 3], ['cup', 48], ['floz', 6]] as const) {
    const p = food.portions[key];
    if (p) return { perTsp: p.grams / tsps, portion: p };
  }
  return null;
}

function weigh(p: ParsedIngredient, food: UsdaFood, line: string): Weight | null {
  if (p.quantity == null) return null;
  const q = p.quantityEnd != null ? (p.quantity + p.quantityEnd) / 2 : p.quantity;
  const qText = fmtG(q) + (p.quantityEnd != null ? ` (middle of ${fmtG(p.quantity)}–${fmtG(p.quantityEnd)})` : '');
  const unit = p.unit;

  // 1. Plain weights.
  if (unit && MASS_G[unit] != null) {
    const g = q * MASS_G[unit];
    return { grams: g, how: unit === 'g' ? `${fmtG(g)} g` : `${qText} ${unit} = ${fmtG(g)} g`, estimated: false };
  }

  // 2. A weight written in the line. Right after the number or with a container ("1 (14 oz) can",
  //    "1 can (400 g)") it's per item; after the name ("3 chicken breasts (650 g)") it's the total.
  const pw = packageWeight(line);
  if (pw) {
    const afterNumber = /^\s*[\d\s/.,½⅓⅔¼¾⅛-]+\s*$/.test(line.slice(0, pw.index));
    const container = ['can', 'package', 'jar', 'bottle', 'stick', 'piece'].includes(unit ?? '') || containerWord(p.rest) != null;
    if (afterNumber || container) {
      const g = q * pw.grams;
      return { grams: g, how: `${qText} × ${pw.text} = ${fmtG(g)} g`, estimated: false };
    }
    if (!unit) return { grams: pw.grams, how: `${pw.text} for the whole amount`, estimated: false };
  }

  // 3. Volumes, with USDA's household measures for this food.
  if (unit && TSP_PER[unit] != null) {
    const tsps = q * TSP_PER[unit];
    const own = food.portions[unit === 'fl oz' ? 'floz' : unit];
    if (own) {
      const g = q * own.grams;
      return { grams: g, how: `${qText} ${unit} × ${fmtG(own.grams)} g (${sourceName(food)}: ${own.label}) = ${fmtG(g)} g`, estimated: false };
    }
    const vol = gramsPerTsp(food);
    if (vol) {
      const g = tsps * vol.perTsp;
      return { grams: g, how: `${qText} ${unit}, scaled from ${sourceName(food)}'s “${vol.portion.label}” = ${fmtG(g)} g`, estimated: false };
    }
    const g = tsps * ML_PER_TSP;
    return { grams: g, how: `${qText} ${unit} ≈ ${fmtG(g)} ml, assuming 1 g per ml (${sourceName(food)} has no volume measure for this food) = ${fmtG(g)} g`, estimated: true };
  }

  // 4. Pinch / dash: fractions of a teaspoon.
  if (unit === 'pinch' || unit === 'dash') {
    const own = food.portions[unit];
    if (own) {
      const g = q * own.grams;
      return { grams: g, how: `${qText} ${unit} × ${fmtG(own.grams)} g (${sourceName(food)}: ${own.label}) = ${fmtG(g)} g`, estimated: false };
    }
    const vol = gramsPerTsp(food);
    if (vol) {
      const g = q * (unit === 'pinch' ? 1 / 16 : 1 / 8) * vol.perTsp;
      return { grams: g, how: `${qText} ${unit} ≈ ${unit === 'pinch' ? '1/16' : '1/8'} tsp = ${fmtG(g)} g`, estimated: true };
    }
  }

  // 5. Countable things: cloves, slices… (also after the name: "3 garlic cloves"), or whole items ("2 eggs").
  const container = ['package', 'jar', 'bottle'].includes(unit ?? '') ? unit : containerWord(p.rest);
  if (container && food.portions.package) {
    const own = food.portions.package;
    const g = q * own.grams;
    return { grams: g, how: `${qText} ${container} × ${fmtG(own.grams)} g (${sourceName(food)}: ${own.label}) = ${fmtG(g)} g`, estimated: false };
  }
  const measure = unit ?? measureWord(p.rest);
  if (measure) {
    const key = measure === 'tin' ? 'can' : measure;
    const own = food.portions[key] ?? (key === 'can' ? food.portions.package : undefined);
    if (!own) return null;
    const g = q * own.grams;
    const vague = key === 'can' && !food.ref;
    return {
      grams: g,
      how: `${qText} ${measure} × ${fmtG(own.grams)} g (${sourceName(food)}: ${own.label}) = ${fmtG(g)} g${vague ? '. Can sizes vary; enter grams if yours is different.' : ''}`,
      estimated: vague,
    };
  }
  if (containerWord(p.rest)) return null;
  const lower = line.toLowerCase();
  const stated = /\b(extra[- ]large|jumbo)\b/.test(lower) ? 'xlarge' : /\blarge\b/.test(lower) ? 'large'
    : /\bmedium\b/.test(lower) ? 'medium' : /\bsmall\b/.test(lower) ? 'small' : null;
  const pick = (stated ? food.portions[stated] : undefined)
    ?? ['each', 'medium', 'large', 'piece', 'small', 'serving'].map((k) => food.portions[k]).find(Boolean);
  if (!pick) return null;
  const g = q * pick.grams;
  const assumed = (stated == null || pick.unit !== stated) && pick.unit !== 'each';
  return {
    grams: g,
    how: `${qText} × ${fmtG(pick.grams)} g (${sourceName(food)}: ${pick.label})${assumed ? `, size not stated so ${pick.unit} assumed` : ''} = ${fmtG(g)} g`,
    estimated: assumed,
  };
}

function skipReason(p: ParsedIngredient): string {
  if (p.quantity == null) return 'No amount given (e.g. “to taste”), so it isn’t counted. Adjust it to enter a weight.';
  const c = ['package', 'jar', 'bottle', 'bunch', 'handful'].includes(p.unit ?? '') ? p.unit : containerWord(p.rest);
  if (c) return `${c[0].toUpperCase()}${c.slice(1)} sizes vary, so it isn’t counted. Adjust it to enter grams.`;
  return `Couldn’t work out the weight of “${p.unit ?? 'one'}” for this food. Adjust it to enter grams.`;
}

export function calculateLine(db: UsdaDatabase, line: string, o?: CalcOverride, saved: IngredientRef[] = []): LineResult {
  const parsed = parseIngredient(line);
  const chosen = o?.ref ? refToFood(o.ref) : o?.fdcId != null ? db.food(o.fdcId) : undefined;
  const mine = chosen ? null : savedMatch(saved, parsed.rest || line);
  const auto: FoodMatch | null = chosen ? { food: chosen, kind: 'user' }
    : mine ? { food: refToFood(mine), kind: 'saved' }
    : db.match(parsed.rest || line);
  const base = { line, grams: null, gramsHow: '', nutrients: null };
  if (o?.excluded) return { ...base, match: auto, status: 'skipped', note: 'Left out by you' };
  // A pinch or dash of anything is too little to matter (unless you entered a weight).
  if (o?.grams == null && (parsed.unit === 'pinch' || parsed.unit === 'dash')) {
    return { ...base, match: auto, status: 'negligible', note: `A ${parsed.unit} is too little to matter, so it isn’t counted.` };
  }
  if (!auto) {
    const tiny = tinyUnknown(parsed, line);
    if (tiny) return { ...base, match: null, status: 'negligible', note: tiny };
    return { ...base, match: null, status: 'skipped', note: 'No nutrition reference found. Fix it by searching products, scanning a barcode, an AI estimate or entering the label.' };
  }

  let match: FoodMatch = auto;
  let w: Weight | null = o?.grams != null && o.grams > 0 ? { grams: o.grams, how: `${fmtG(o.grams)} g (entered by you)`, estimated: false } : weigh(parsed, auto.food, line);
  // "2 peppers": counted, but the matched food (black pepper) can't be counted. Try a variant USDA lists by the piece.
  if (!w && auto.kind !== 'user' && parsed.quantity != null && !parsed.unit && !containerWord(parsed.rest)) {
    const name = matchText(parsed.rest);
    const seen = new Set<number>();
    for (const alt of [...db.relatedCurated(name), ...db.search(name, 15)]) {
      if (seen.has(alt.fdcId)) continue;
      seen.add(alt.fdcId);
      const aw = weigh(parsed, alt, line);
      if (aw) { match = { food: alt, kind: 'guess' }; w = aw; break; }
    }
  }
  if (!w) {
    const tiny = negligibleWithoutAmount(parsed, auto.food, line);
    if (tiny) return { ...base, match: auto, status: 'negligible', note: tiny };
    return { ...base, match: auto, status: 'skipped', note: skipReason(parsed) };
  }
  const status: LineStatus = w.estimated || match.kind === 'guess' ? 'estimated' : 'counted';
  const note = match.kind === 'guess' ? 'Closest USDA food by name. Check it’s right, or adjust it to choose another.'
    : w.estimated ? 'Weight is an estimate.' : '';
  return { line, match, grams: w.grams, gramsHow: w.how, nutrients: scaleNutrients(match.food.per100g, w.grams / 100), status, note };
}

export function calculateRecipe(db: UsdaDatabase, ingredients: string, servings: number, overrides: CalcOverride[] = [], saved: IngredientRef[] = []): CalcResult {
  const byLine = new Map(overrides.map((o) => [o.line, o]));
  const lines = ingredientLines(ingredients).filter((l) => !isHeader(l)).map((l) => calculateLine(db, l, byLine.get(l), saved));
  const total = lines.reduce<UsdaNutrients>((t, l) => (l.nutrients ? addNutrients(t, l.nutrients) : t), { kcal: 0, protein: 0, carbs: 0, fat: 0 });
  const s = servings > 0 ? servings : 1;
  return {
    lines, total, servings: s, perServing: scaleNutrients(total, 1 / s),
    counted: lines.filter((l) => l.status === 'counted' || l.status === 'estimated').length,
    estimated: lines.filter((l) => l.status === 'estimated').length,
    skipped: lines.filter((l) => l.status === 'skipped').length,
    negligible: lines.filter((l) => l.status === 'negligible').length,
  };
}

/** The per-serving result in WeFit's diary format (same rounding as logged entries). */
export function toNutrients(n: UsdaNutrients): Nutrients {
  const r1 = (v: number | undefined) => (v == null ? undefined : Math.round(v * 10) / 10);
  const out: Nutrients = { kcal: Math.round(n.kcal ?? 0), protein: r1(n.protein) ?? 0, carbs: r1(n.carbs) ?? 0, fat: r1(n.fat) ?? 0 };
  if (n.fiber != null) out.fiber = r1(n.fiber);
  if (n.sugar != null) out.sugar = r1(n.sugar);
  if (n.satFat != null) out.satFat = r1(n.satFat);
  if (n.sodiumMg != null) out.sodiumMg = Math.round(n.sodiumMg);
  return out;
}
