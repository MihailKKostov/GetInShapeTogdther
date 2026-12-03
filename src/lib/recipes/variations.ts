// Recipe variations (same rules as RecipeMan): a variation is a recipe based on another ("base")
// recipe. It has its own name, rating, favourite and cooking history; every other part either
// follows the base recipe or is changed in the variation. Parts are stored in full on the variation,
// so everything that reads recipes (diary, plan, groceries, sharing) keeps working, and the followed
// parts are copied again whenever the base recipe changes. Variations can't have variations.
import type { Recipe, RecipeSnapshot } from '../../data/types';
import { calculateRecipe, toNutrients, type IngredientRef } from './nutritionCalc.ts';
import { servingsNumber } from './ingredients.ts';
import type { UsdaDatabase } from './usda.ts';

export type Part =
  | 'photo' | 'photos' | 'description' | 'ingredients' | 'directions' | 'notes' | 'nutrition'
  | 'servings' | 'times' | 'difficulty' | 'source' | 'categories';

export const PARTS: { part: Part; label: string; fields: (keyof Recipe)[] }[] = [
  { part: 'photo', label: 'Photo', fields: ['imageUrl', 'imagePath'] },
  { part: 'photos', label: 'More photos', fields: ['photos'] },
  { part: 'description', label: 'Description', fields: ['description'] },
  { part: 'ingredients', label: 'Ingredients', fields: ['ingredients'] },
  { part: 'directions', label: 'Directions', fields: ['directions'] },
  { part: 'notes', label: 'Notes', fields: ['notes'] },
  { part: 'nutrition', label: 'Nutrition', fields: ['nutrition', 'perServing', 'perServingSource', 'nutritionCalc'] },
  { part: 'servings', label: 'Servings', fields: ['servings'] },
  { part: 'times', label: 'Times', fields: ['prepTime', 'cookTime', 'totalTime'] },
  { part: 'difficulty', label: 'Difficulty', fields: ['difficulty'] },
  { part: 'source', label: 'Source', fields: ['source', 'sourceUrl'] },
  { part: 'categories', label: 'Categories', fields: ['categories'] },
];

export const partLabel = (p: Part) => PARTS.find((x) => x.part === p)?.label ?? p;

type Partial2 = Partial<Recipe>;

/** Comparable form of a field: trims text, ignores photo storage paths' absence, orders categories. */
function norm(k: keyof Recipe, v: unknown): string {
  if (v == null || v === '') return '';
  if (typeof v === 'string') return v.trim();
  if (k === 'categories' && Array.isArray(v)) return JSON.stringify([...v].sort());
  if (k === 'photos' && Array.isArray(v)) return JSON.stringify(v.map((p: { url: string }) => p.url));
  return JSON.stringify(v, Object.keys(v as object).sort());
}

export function sameField(k: keyof Recipe, a: unknown, b: unknown): boolean {
  if (k === 'perServing' || k === 'nutritionCalc') return JSON.stringify(sortDeep(a ?? null)) === JSON.stringify(sortDeep(b ?? null));
  return norm(k, a) === norm(k, b);
}

function sortDeep(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(sortDeep);
  if (v && typeof v === 'object') return Object.fromEntries(Object.keys(v).sort().filter((k) => (v as Record<string, unknown>)[k] !== undefined).map((k) => [k, sortDeep((v as Record<string, unknown>)[k])]));
  return v;
}

/**
 * The parts in which a variation differs from its base. Nutrition counts as changed whenever the
 * ingredients or servings are, because the base's per-serving values wouldn't fit the variation.
 */
export function changedParts(base: Partial2, v: Partial2): Part[] {
  const changed = new Set<Part>();
  for (const { part, fields } of PARTS) {
    // The main photo is compared by its URL (the storage path just comes with it).
    const fs = part === 'photo' ? (['imageUrl'] as (keyof Recipe)[]) : fields;
    if (fs.some((f) => !sameField(f, base[f], v[f]))) changed.add(part);
  }
  if (changed.has('ingredients') || changed.has('servings')) changed.add('nutrition');
  return PARTS.map((p) => p.part).filter((p) => changed.has(p));
}

/** The fields of a variation that should be updated to follow its base (only what actually differs). */
export function inheritPatch(base: Partial2, v: Partial2): Partial2 {
  const own = new Set(v.overrides ?? []);
  const patch: Record<string, unknown> = {};
  for (const { part, fields } of PARTS) {
    if (own.has(part)) continue;
    for (const f of fields) if (!sameField(f, base[f], v[f])) patch[f] = base[f] ?? null;
  }
  return patch as Partial2;
}

/** A new, unsaved variation of a recipe: everything follows the base until it's edited. */
export function newVariation(base: Recipe): RecipeSnapshot & Pick<Recipe, 'parentId' | 'overrides' | 'rating' | 'favorite' | 'imagePath'> {
  const { id: _id, createdAt: _c, updatedAt: _u, lastCookedAt: _l, rating: _r, favorite: _f, sharedFrom: _s, parentId: _p, overrides: _o, ...rest } = base;
  return { ...rest, name: `${base.name} (variation)`, parentId: base.id, overrides: [], rating: 0, favorite: false };
}

/**
 * When a variation's ingredients or servings differ from the base and its nutrition was calculated
 * from the ingredients (USDA), work it out again for the variation. Returns null when not needed.
 */
export function ownNutrition(db: UsdaDatabase, v: Partial2, changed: Part[], saved: IngredientRef[] = []): Pick<Recipe, 'perServing' | 'nutritionCalc'> | null {
  if (!changed.includes('ingredients') && !changed.includes('servings')) return null;
  if (v.perServingSource !== 'usda' || !v.ingredients) return null;
  const servings = servingsNumber(v.servings) ?? v.nutritionCalc?.servings ?? 1;
  const overrides = v.nutritionCalc?.overrides ?? [];
  const result = calculateRecipe(db, v.ingredients, servings, overrides, saved);
  const lines = new Set(result.lines.map((l) => l.line));
  return {
    perServing: toNutrients(result.perServing),
    nutritionCalc: { servings: result.servings, overrides: overrides.filter((o) => lines.has(o.line)) },
  };
}

/** Group a library: base id → its variations, sorted by name. */
export function variationsByBase<T extends Pick<Recipe, 'id' | 'name' | 'parentId'>>(recipes: T[]): Map<string, T[]> {
  const ids = new Set(recipes.map((r) => r.id));
  const out = new Map<string, T[]>();
  for (const r of recipes) {
    if (!r.parentId || !ids.has(r.parentId)) continue;
    out.set(r.parentId, [...(out.get(r.parentId) ?? []), r]);
  }
  for (const l of out.values()) l.sort((a, b) => a.name.localeCompare(b.name));
  return out;
}

/** A variation whose base recipe is in the library (a missing base makes it a standalone recipe). */
export function isVariation(r: Pick<Recipe, 'parentId'>, ids: Set<string>): boolean {
  return !!r.parentId && ids.has(r.parentId);
}
