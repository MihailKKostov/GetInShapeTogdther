// Recipe variations: what a variation changes, what it keeps following, and its own calculated nutrition.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseUsda } from '../src/lib/recipes/usda.ts';
import { calculateRecipe, toNutrients } from '../src/lib/recipes/nutritionCalc.ts';
import { changedParts, inheritPatch, newVariation, ownNutrition, variationsByBase } from '../src/lib/recipes/variations.ts';
import type { Recipe } from '../src/data/types.ts';

const dir = new URL('../public/nutrition/', import.meta.url);
const db = parseUsda(readFileSync(new URL('foods.tsv', dir), 'utf8'), readFileSync(new URL('aliases.tsv', dir), 'utf8'));

function recipe(over: Partial<Recipe> = {}): Recipe {
  return {
    id: 'base', name: 'Chili', description: '', ingredients: '500 g beef\n1 can beans', directions: 'Brown the beef.\nSimmer 30 minutes.',
    notes: 'Freezes well.', nutrition: '', perServing: null, perServingSource: null, nutritionCalc: null, servings: '4',
    prepTime: '10 mins', cookTime: '40 mins', totalTime: '', difficulty: '', source: '', sourceUrl: '', imageUrl: 'https://x/chili.jpg',
    imagePath: 'users/u/recipes/a.jpg', photos: [], categories: ['Dinner'], rating: 5, favorite: true, lastCookedAt: 123, ...over,
  };
}

test('a new variation follows everything but has its own name, rating and favourite', () => {
  const v = newVariation(recipe());
  assert.equal(v.name, 'Chili (variation)');
  assert.equal(v.parentId, 'base');
  assert.equal(v.rating, 0);
  assert.equal(v.favorite, false);
  assert.equal('lastCookedAt' in v, false);
  assert.equal(v.imageUrl, 'https://x/chili.jpg');
  assert.deepEqual(changedParts(recipe(), v), []);
});

test('changed parts; ingredient or servings changes also mean own nutrition', () => {
  const base = recipe();
  assert.deepEqual(changedParts(base, { ...newVariation(base), notes: 'Add smoked paprika.' }), ['notes']);
  assert.deepEqual(changedParts(base, { ...newVariation(base), ingredients: '2 cups lentils\n1 can beans' }), ['ingredients', 'nutrition']);
  assert.deepEqual(changedParts(base, { ...newVariation(base), servings: '6' }), ['nutrition', 'servings']);
  assert.deepEqual(changedParts(base, { ...newVariation(base), categories: ['Dinner', 'Vegetarian'], cookTime: '1 hour' }), ['times', 'categories']);
  // Whitespace and category order don't count as changes.
  assert.deepEqual(changedParts({ ...base, categories: ['A', 'B'] }, { ...newVariation(base), categories: ['B', 'A'], notes: ' Freezes well. ' }), []);
});

test('base changes reach a variation except in the parts it changed', () => {
  const v: Recipe = { ...(newVariation(recipe()) as Recipe), id: 'v', ingredients: '2 cups lentils', overrides: ['ingredients', 'nutrition'] };
  const base = recipe({ directions: 'New steps.', ingredients: '600 g beef', categories: ['Dinner', 'Lunch'], imageUrl: 'https://x/new.jpg', imagePath: 'p2' });
  const patch = inheritPatch(base, v);
  assert.equal(patch.directions, 'New steps.');
  assert.deepEqual(patch.categories, ['Dinner', 'Lunch']);
  assert.equal(patch.imageUrl, 'https://x/new.jpg');
  assert.equal(patch.imagePath, 'p2');
  assert.equal('ingredients' in patch, false);
  assert.equal('name' in patch, false);
  assert.equal('rating' in patch, false);
  assert.deepEqual(inheritPatch(recipe(), newVariation(recipe()) as Recipe), {});
});

test('calculated nutrition is worked out again for a variation with other ingredients or servings', () => {
  const ingredients = '100 g butter\n200 g flour';
  const base = calculateRecipe(db, ingredients, 2);
  const v: Partial<Recipe> = {
    ingredients: '50 g butter\n200 g flour', servings: '2', perServingSource: 'usda',
    perServing: toNutrients(base.perServing), nutritionCalc: { servings: 2, overrides: [{ line: '200 g flour', grams: 210 }, { line: '100 g butter', excluded: true }] },
  };
  const own = ownNutrition(db, v, ['ingredients', 'nutrition'])!;
  assert.ok(own.perServing!.kcal < toNutrients(base.perServing).kcal - 150, `${own.perServing!.kcal}`);
  // Corrections for lines no longer in the recipe are dropped; the rest are kept.
  assert.deepEqual(own.nutritionCalc!.overrides.map((o) => o.line), ['200 g flour']);
  const doubled = ownNutrition(db, { ...v, servings: '4' }, ['servings', 'nutrition'])!;
  assert.ok(Math.abs(doubled.perServing!.kcal * 2 - own.perServing!.kcal) <= 1);
  // Not calculated from ingredients, or nothing relevant changed: left alone.
  assert.equal(ownNutrition(db, { ...v, perServingSource: 'ai' }, ['ingredients']), null);
  assert.equal(ownNutrition(db, v, ['notes']), null);
});

test('library grouping ignores variations whose base is gone', () => {
  const list = [
    { id: 'a', name: 'Lasagne', parentId: null }, { id: 'b', name: 'Veggie lasagne', parentId: 'a' },
    { id: 'c', name: 'Cheesy lasagne', parentId: 'a' }, { id: 'd', name: 'Orphan', parentId: 'zzz' },
  ];
  const m = variationsByBase(list);
  assert.deepEqual(m.get('a')!.map((x) => x.name), ['Cheesy lasagne', 'Veggie lasagne']);
  assert.equal(m.has('zzz'), false);
});
