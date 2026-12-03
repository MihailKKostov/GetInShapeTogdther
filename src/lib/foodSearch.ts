import type { Food, Nutrients } from '../data/types';

// Open Food Facts — free, open database of packaged foods. No API key needed.
const OFF = 'https://world.openfoodfacts.org';
const FIELDS = 'code,product_name,brands,nutriments,serving_size,serving_quantity,product_quantity';

interface OffProduct {
  code?: string;
  product_name?: string;
  brands?: string;
  serving_size?: string;
  serving_quantity?: number | string;
  product_quantity?: number | string;
  nutriments?: Record<string, number | string | undefined>;
}

function num(v: unknown): number | undefined {
  const n = typeof v === 'string' ? parseFloat(v) : typeof v === 'number' ? v : NaN;
  return Number.isFinite(n) ? n : undefined;
}

function toFood(p: OffProduct): Food | null {
  const n = p.nutriments ?? {};
  let kcal = num(n['energy-kcal_100g']);
  if (kcal == null) {
    const kj = num(n['energy_100g']);
    if (kj != null) kcal = kj / 4.184;
  }
  if (kcal == null || !p.product_name) return null;
  const sodium = num(n['sodium_100g']);
  const salt = num(n['salt_100g']);
  const per100: Nutrients = {
    kcal: Math.round(kcal),
    protein: num(n['proteins_100g']) ?? 0,
    carbs: num(n['carbohydrates_100g']) ?? 0,
    fat: num(n['fat_100g']) ?? 0,
    fiber: num(n['fiber_100g']),
    sugar: num(n['sugars_100g']),
    satFat: num(n['saturated-fat_100g']),
    sodiumMg: sodium != null ? Math.round(sodium * 1000) : salt != null ? Math.round((salt / 2.5) * 1000) : undefined,
  };
  const sq = num(p.serving_quantity);
  return {
    id: `off:${p.code ?? p.product_name}`,
    source: 'off',
    name: p.product_name.trim(),
    brand: p.brands?.split(',')[0]?.trim() || undefined,
    per100,
    servingG: sq && sq > 0 ? sq : undefined,
    servingLabel: p.serving_size || undefined,
    packageG: (() => { const q = num(p.product_quantity); return q && q > 0 ? q : undefined; })(),
  };
}


// ───────────────────────── country preference (per device)

/** Countries Open Food Facts can filter by. Products from your country are listed first. */
export const PRODUCT_COUNTRIES: { id: string; label: string }[] = [
  { id: 'en:united-kingdom', label: 'United Kingdom' },
  { id: 'en:ireland', label: 'Ireland' },
  { id: 'en:united-states', label: 'United States' },
  { id: 'en:canada', label: 'Canada' },
  { id: 'en:australia', label: 'Australia' },
  { id: 'en:germany', label: 'Germany' },
  { id: 'en:france', label: 'France' },
  { id: 'en:spain', label: 'Spain' },
  { id: 'en:italy', label: 'Italy' },
  { id: 'en:netherlands', label: 'Netherlands' },
  { id: 'en:bulgaria', label: 'Bulgaria' },
  { id: 'any', label: 'Any country' },
];
const COUNTRY_KEY = 'wefit.products.country';
const REGION_TO_COUNTRY: Record<string, string> = {
  GB: 'en:united-kingdom', UK: 'en:united-kingdom', IE: 'en:ireland', US: 'en:united-states', CA: 'en:canada', AU: 'en:australia',
  DE: 'en:germany', FR: 'en:france', ES: 'en:spain', IT: 'en:italy', NL: 'en:netherlands', BG: 'en:bulgaria',
};

/** The country whose products are searched first: your choice in Settings, else guessed from the browser language (en-GB → UK). */
export function productCountry(): string {
  try {
    const saved = localStorage.getItem(COUNTRY_KEY);
    if (saved) return saved;
  } catch { /* storage unavailable */ }
  const langs = typeof navigator !== 'undefined' ? navigator.languages ?? [navigator.language] : [];
  for (const l of langs) {
    const region = l.split('-')[1]?.toUpperCase();
    if (region && REGION_TO_COUNTRY[region]) return REGION_TO_COUNTRY[region];
  }
  return 'en:united-kingdom';
}

export function setProductCountry(id: string) {
  try { localStorage.setItem(COUNTRY_KEY, id); } catch { /* storage unavailable */ }
}

export const countryLabel = (id: string) => PRODUCT_COUNTRIES.find((c) => c.id === id)?.label ?? 'Any country';

// ───────────────────────── search

/** A product from a search; its nutrition is fetched by barcode (search results don't include it). */
export interface ProductHit { code: string; name: string; brand?: string; packageG?: number; country?: boolean }

interface SearchHit { code?: string; product_name?: string; brands?: string | string[]; product_quantity?: number | string; countries?: string[] }

function toHit(p: SearchHit, country: string): ProductHit | null {
  if (!p.code || !p.product_name?.trim()) return null;
  const brand = Array.isArray(p.brands) ? p.brands.map((b) => b.replace(/^[a-z]{2}:/, '')).find(Boolean) : p.brands?.split(',')[0]?.trim();
  const qty = num(p.product_quantity);
  return {
    code: p.code, name: p.product_name.trim(), brand: brand || undefined, packageG: qty && qty > 0 ? qty : undefined,
    country: country !== 'any' && !!p.countries?.includes(country),
  };
}

async function searchService(q: string, filter: string, signal?: AbortSignal): Promise<SearchHit[]> {
  const url = `https://search.openfoodfacts.org/search?q=${encodeURIComponent(`${q}${filter}`)}&page_size=24` +
    '&fields=code,product_name,brands,product_quantity,countries';
  const res = await fetch(url, { signal });
  if (!res.ok) throw new Error(`Open Food Facts search returned ${res.status}`);
  return ((await res.json()) as { hits?: SearchHit[] }).hits ?? [];
}

/**
 * Product search (Open Food Facts' search service): products sold in your country first, then others
 * when there are few. Falls back to the classic API, which is often overloaded.
 */
export async function searchProducts(q: string, signal?: AbortSignal, country = productCountry()): Promise<ProductHit[]> {
  const term = q.trim().replace(/"/g, ' ');
  try {
    const local = country === 'any' ? [] : await searchService(term, ` countries:"${country}"`, signal);
    const all = local.length >= 8 ? [] : await searchService(term, '', signal);
    const seen = new Set<string>();
    const hits = [...local, ...all].map((h) => toHit(h, country)).filter((h): h is ProductHit => {
      if (!h || seen.has(h.code)) return false;
      seen.add(h.code);
      return true;
    });
    if (hits.length) return hits;
  } catch (e) {
    if ((e as Error)?.name === 'AbortError') throw e;
  }
  const url = `${OFF}/cgi/search.pl?search_terms=${encodeURIComponent(term)}&search_simple=1&action=process&json=1&page_size=24&fields=code,product_name,brands,product_quantity,countries_tags`;
  const res = await fetch(url, { signal });
  if (!res.ok) throw new Error(`Open Food Facts returned ${res.status}`);
  const data = (await res.json()) as { products?: (SearchHit & { countries_tags?: string[] })[] };
  return (data.products ?? []).map((p) => toHit({ ...p, countries: p.countries_tags }, country)).filter((h): h is ProductHit => h !== null);
}

/** Runs [fn] over [items] with at most [limit] at a time, keeping order. */
async function mapLimit<T, R>(items: T[], limit: number, fn: (t: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]);
    }
  }));
  return out;
}

/**
 * Packaged foods for the diary, like a calorie app's product search: matching products (your
 * country's first) with their label nutrition. Products without nutrition data are left out.
 */
export async function searchOpenFoodFacts(q: string, signal?: AbortSignal): Promise<Food[]> {
  const hits = (await searchProducts(q, signal)).slice(0, 16);
  const foods = await mapLimit(hits, 8, (h) => lookupBarcode(h.code, signal).catch((e) => {
    if ((e as Error)?.name === 'AbortError') throw e;
    return null;
  }));
  return foods.map((f, i): Food | null => (f ? { ...f, packageG: f.packageG ?? hits[i].packageG, brand: f.brand ?? hits[i].brand } : null))
    .filter((f): f is Food => f !== null);
}

export async function lookupBarcode(code: string, signal?: AbortSignal): Promise<Food | null> {
  const res = await fetch(`${OFF}/api/v2/product/${encodeURIComponent(code)}.json?fields=${FIELDS}`, { signal });
  if (!res.ok) return null;
  const data = (await res.json()) as { status?: number; product?: OffProduct };
  if (data.status !== 1 || !data.product) return null;
  return toFood({ ...data.product, code });
}

/** "1 pack (288 g)" stays as is; "1 slice" becomes "1 slice (40 g)"; "220.0g" becomes "220 g". */
export function servingText(label: string | undefined, grams: number | undefined): string {
  const l = (label ?? '').trim().replace(/(\d+)\.0+\s*g\b/gi, '$1 g').replace(/(\d)g\b/gi, '$1 g');
  const g = grams ? `${Math.round(grams * 10) / 10} g` : '';
  if (!l) return g;
  if (!g || /\d\s*g\b/i.test(l)) return l;
  return `${l} (${g})`;
}
