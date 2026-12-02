// USDA FoodData Central (SR Legacy) foods for calculating recipe nutrition from ingredients.
// Ported from RecipeMan (nutrition/FoodDatabase.kt). Pure functions: the data files are passed in
// as text, so this runs the same in the browser and in tests. See loadUsda() in usdaLoad.ts.
//
// Data: U.S. Department of Agriculture, Agricultural Research Service. FoodData Central: SR Legacy
// (April 2018). https://fdc.nal.usda.gov/ — public domain. Built by tools/build_usda_dataset.py.

/** Nutrients per 100 g (foods) or absolute (ingredients, totals). undefined = not reported by USDA. */
export interface UsdaNutrients {
  kcal?: number;
  protein?: number;
  fat?: number;
  satFat?: number;
  carbs?: number;
  fiber?: number;
  sugar?: number;
  sodiumMg?: number;
}

export const USDA_KEYS: (keyof UsdaNutrients)[] = ['kcal', 'protein', 'fat', 'satFat', 'carbs', 'fiber', 'sugar', 'sodiumMg'];

/** A USDA household measure: grams in one unit, with USDA's wording ("1 cup, chopped = 160 g"). */
export interface Portion { unit: string; grams: number; label: string }

export interface UsdaFood {
  fdcId: number;
  description: string;
  category: string;
  per100g: UsdaNutrients;
  portions: Record<string, Portion>;
  /** Set for your own references (product, barcode, AI, typed label); absent for USDA foods. */
  ref?: { key: string; source: RefSource; brand?: string; barcode?: string; url?: string };
}

export type RefSource = 'off' | 'scan' | 'ai' | 'manual';

/** Who a food's values come from, as shown in explanations. */
export function sourceName(f: UsdaFood): string {
  switch (f.ref?.source) {
    case undefined: return 'USDA';
    case 'off': return 'Open Food Facts';
    case 'scan': return `Open Food Facts (barcode ${f.ref.barcode ?? ''})`;
    case 'ai': return 'AI estimate';
    default: return 'entered by you';
  }
}

/** Link for a food: its USDA page, or the product page for Open Food Facts references. */
export const foodUrl = (f: UsdaFood): string | null => (f.ref ? f.ref.url || null : usdaUrl(f.fdcId));

export type MatchKind = 'curated' | 'guess' | 'user' | 'saved';
export interface FoodMatch { food: UsdaFood; kind: MatchKind }

export const usdaUrl = (fdcId: number) => `https://fdc.nal.usda.gov/food-details/${fdcId}/nutrients`;
export const USDA_CITATION = 'U.S. Department of Agriculture, Agricultural Research Service. FoodData Central: SR Legacy (April 2018). fdc.nal.usda.gov. Public domain.';

export function scaleNutrients(n: UsdaNutrients, f: number): UsdaNutrients {
  const out: UsdaNutrients = {};
  for (const k of USDA_KEYS) if (n[k] != null) out[k] = n[k]! * f;
  return out;
}

export function addNutrients(a: UsdaNutrients, b: UsdaNutrients): UsdaNutrients {
  const out: UsdaNutrients = { ...a };
  for (const k of USDA_KEYS) if (b[k] != null) out[k] = (out[k] ?? 0) + b[k]!;
  return out;
}

const PREFERRED_CATEGORIES = new Set([
  'Vegetables and Vegetable Products', 'Fruits and Fruit Juices', 'Spices and Herbs', 'Dairy and Egg Products',
  'Cereal Grains and Pasta', 'Legumes and Legume Products', 'Fats and Oils', 'Nut and Seed Products',
]);
const STOP_WORDS = new Set(['and', 'or', 'of', 'the', 'a', 'with', 'for', 'in', 'to', 'fresh', 'chopped', 'diced', 'sliced', 'minced']);
const SIZE_WORDS = /\b(large|medium|small|extra|jumbo|optional|heaped|heaping|level|scant|generous|about|approx|approximately)\b/g;

function singular(w: string): string {
  if (w.length <= 3) return w;
  if (w.endsWith('ies')) return `${w.slice(0, -3)}y`;
  if (w.endsWith('oes')) return w.slice(0, -2);
  if (w.endsWith('ches') || w.endsWith('shes') || w.endsWith('sses')) return w.slice(0, -2);
  if (w.endsWith('ss') || w.endsWith('us') || w.endsWith('is')) return w;
  if (w.endsWith('s')) return w.slice(0, -1);
  return w;
}

export function normalize(s: string): string {
  return s.toLowerCase().replace(/[^a-zà-ÿ0-9%' -]/g, ' ').split(/[\s-]+/).filter(Boolean).map(singular).join(' ');
}

/** Text used for matching: lower case, no parentheses, the first of "a or b", nothing after a comma. */
export function matchText(name: string): string {
  let t = name.toLowerCase().replace(/\([^)]*\)/g, ' ');
  t = t.split(',')[0].split(';')[0].split(' or ')[0].split(' for ')[0].split(' to taste')[0];
  return normalize(t.replace(SIZE_WORDS, ' '));
}

function tokens(s: string): string[] {
  return s.toLowerCase().replace(/,/g, ' , ').replace(/[^a-z0-9%, ]/g, ' ').split(/\s+/).filter(Boolean).map((t) => (t === ',' ? t : singular(t)));
}

export class UsdaDatabase {
  readonly foods: UsdaFood[];
  private byId = new Map<number, UsdaFood>();
  private aliasList: [string, number][];
  private tokenized: [UsdaFood, Set<string>, Set<string>][];
  private aliases: [string, number][];

  constructor(foods: UsdaFood[], aliases: [string, number][]) {
    this.foods = foods;
    this.aliases = aliases;
    for (const f of foods) this.byId.set(f.fdcId, f);
    this.aliasList = aliases.map(([n, id]) => [normalize(n), id] as [string, number])
      .filter(([, id]) => this.byId.has(id))
      .sort((a, b) => b[0].length - a[0].length);
    this.tokenized = foods.map((f) => {
      const words = tokens(f.description);
      const comma = words.indexOf(',');
      return [f, new Set(comma < 0 ? words : words.slice(0, comma)), new Set(words.filter((w) => w !== ','))];
    });
  }

  food(id: number): UsdaFood | undefined { return this.byId.get(id); }

  /** The USDA food for an ingredient name (already without amount and unit). */
  match(ingredientName: string): FoodMatch | null {
    const text = matchText(ingredientName);
    if (!text) return null;
    const padded = ` ${text} `;
    for (const [alias, id] of this.aliasList) {
      if (padded.includes(` ${alias} `)) return { food: this.byId.get(id)!, kind: 'curated' };
    }
    const best = this.search(text, 1)[0];
    return best ? { food: best, kind: 'guess' } : null;
  }

  /**
   * Curated foods whose name contains [name] as a word, in list order: "pepper" gives black pepper,
   * then red/bell/green peppers. Used to find a variant USDA lists by the piece.
   */
  relatedCurated(name: string): UsdaFood[] {
    const n = normalize(name);
    if (!n) return [];
    const out: UsdaFood[] = [];
    for (const [alias, id] of this.aliases) {
      const f = this.byId.get(id);
      if (f && ` ${normalize(alias)} `.includes(` ${n} `) && !out.includes(f)) out.push(f);
    }
    return out;
  }

  /** Word search over USDA descriptions, best first. Every word must match: a wrong food is worse than none. */
  search(query: string, limit = 30): UsdaFood[] {
    const q = tokens(query).filter((t) => t !== ',' && !STOP_WORDS.has(t));
    if (!q.length) return [];
    const scored: [UsdaFood, number][] = [];
    outer: for (const [food, first, all] of this.tokenized) {
      let score = 0;
      for (const t of q) {
        if (first.has(t)) score += 3;
        else if (all.has(t)) score += 1;
        else if (t.length >= 5 && [...first].some((w) => w.startsWith(t))) score += 2;
        else if (t.length >= 5 && [...all].some((w) => w.startsWith(t))) score += 0.5;
        else continue outer;
      }
      if (all.has('raw')) score += 0.6;
      if (PREFERRED_CATEGORIES.has(food.category)) score += 0.4;
      score -= all.size * 0.08;
      scored.push([food, score]);
    }
    return scored.sort((a, b) => b[1] - a[1]).slice(0, limit).map(([f]) => f);
  }
}

/** Parses the bundled files: foods.tsv and aliases.tsv (formats documented in tools/build_usda_dataset.py). */
export function parseUsda(foodsTsv: string, aliasesTsv: string): UsdaDatabase {
  const num = (s: string) => (s === '' ? undefined : Number(s));
  const foods: UsdaFood[] = [];
  for (const line of foodsTsv.split('\n')) {
    const c = line.split('\t');
    if (c.length < 13) continue;
    // Columns: id, description, category, kcal, protein, fat, satFat, carbs, fiber, sugars, sodium, cholesterol, portions
    const portions: Record<string, Portion> = {};
    for (const p of c[12].split(';')) {
      const [unit, g, label = ''] = p.split('|');
      if (unit && g && Number.isFinite(Number(g))) portions[unit] = { unit, grams: Number(g), label };
    }
    foods.push({
      fdcId: Number(c[0]), description: c[1], category: c[2],
      per100g: { kcal: num(c[3]), protein: num(c[4]), fat: num(c[5]), satFat: num(c[6]), carbs: num(c[7]), fiber: num(c[8]), sugar: num(c[9]), sodiumMg: num(c[10]) },
      portions,
    });
  }
  const aliases = aliasesTsv.split('\n').map((l) => l.split('\t')).filter((p) => p.length === 2).map(([n, id]) => [n, Number(id)] as [string, number]);
  return new UsdaDatabase(foods, aliases);
}
