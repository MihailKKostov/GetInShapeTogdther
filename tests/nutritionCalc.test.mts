// Recipe nutrition from ingredients with the bundled USDA data (ported from RecipeMan's NutritionCalculatorTest).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseUsda } from '../src/lib/recipes/usda.ts';
import { calculateLine, calculateRecipe, missingReason, needsReference, refKeyFor, toNutrients, type IngredientRef } from '../src/lib/recipes/nutritionCalc.ts';

const dir = new URL('../public/nutrition/', import.meta.url);
const db = parseUsda(readFileSync(new URL('foods.tsv', dir), 'utf8'), readFileSync(new URL('aliases.tsv', dir), 'utf8'));
const line = (s: string) => calculateLine(db, s);
const near = (a: number | null | undefined, b: number, tol = 0.01) => assert.ok(a != null && Math.abs(a - b) <= tol, `${a} ≉ ${b}`);

test('weights from USDA household measures', () => {
  // SR Legacy 168894: 1 cup = 125 g, 364 kcal / 100 g
  const flour = line('2 cups all-purpose flour, sifted');
  assert.equal(flour.match?.food.fdcId, 168894);
  assert.equal(flour.match?.kind, 'curated');
  near(flour.grams, 250);
  near(flour.nutrients?.kcal, 910, 0.5);
  assert.equal(flour.status, 'counted');
  assert.equal(flour.gramsHow, '2 cup × 125 g (USDA: 1 cup = 125 g) = 250 g');
  // 171287: 1 large = 50 g, 143 kcal / 100 g
  const eggs = line('2 large eggs');
  near(eggs.grams, 100);
  near(eggs.nutrients?.kcal, 143, 0.5);
  near(line('1/4 cup olive oil').grams, 54);
  near(line('1 tbsp flour').grams, 7.8125, 0.001); // scaled from the cup measure
  near(line('3 cloves garlic, minced').grams, 9);
  near(line('3 garlic cloves').grams, 9);
  near(line('200 g quinoa (uncooked)').grams, 200);
  near(line('1 lb ground beef').grams, 453.592);
  near(line('1 (14 oz) can diced tomatoes').grams, 396.9, 0.1);
  near(line('15 ml (1 tbsp) olive oil').grams, 13.7, 0.1);
  near(line('2-3 cloves garlic').grams, 7.5);
});

test('sizes and estimates', () => {
  const onion = line('1 onion');
  near(onion.grams, 110);
  assert.equal(onion.status, 'estimated');
  near(line('1 large onion, diced').grams, 150);
  assert.equal(line('1 large onion, diced').status, 'counted');
  near(line('1 banana').grams, 118); // USDA medium banana, not an "NLEA serving"
});

test('real-world wording', () => {
  near(line('3 chicken breasts (650g)').grams, 650); // weight after the name is the total
  near(line('2 (400 g) cans chickpeas').grams, 800);
  assert.match(line('2 peppers').match!.food.description, /^Peppers, sweet/);
  assert.equal(line('1 tsp pepper').match!.food.description, 'Spices, pepper, black');
  const packs = line('2 packs mushrooms');
  assert.equal(packs.status, 'skipped');
  assert.match(packs.note, /^Pack sizes vary/);
  assert.equal(line('2 cans chopped tomatoes').status, 'estimated');
  assert.equal(line('1 tsp liquid smoke').match, null);
  assert.equal(line('1 tbsp Worcester sauce').match!.food.description, 'Sauce, worcestershire');
  assert.equal(line('Salt and pepper to taste').status, 'negligible');
  assert.equal(line('Optional nuts').status, 'skipped');
});

test('overrides', () => {
  near(calculateLine(db, '1 handful spinach', { line: '', grams: 30 }).grams, 30);
  const butter = calculateLine(db, '2 cups flour', { line: '', fdcId: 173410 });
  assert.equal(butter.match?.food.description, 'Butter, salted');
  assert.equal(butter.match?.kind, 'user');
  near(butter.grams, 454); // USDA: 1 cup butter = 227 g
  assert.equal(calculateLine(db, '2 cups flour', { line: '', excluded: true }).status, 'skipped');
});

test('totals, servings and the diary format', () => {
  const r = calculateRecipe(db, 'Dough:\n2 cups all-purpose flour\n2 large eggs\nSalt to taste', 4,
    [{ line: 'Salt to taste', grams: 5 }]);
  assert.equal(r.lines.length, 3); // the heading isn't an ingredient
  near(r.total.kcal, 1053, 1);
  near(r.perServing.kcal, 263.25, 0.5);
  assert.equal(r.counted, 3);
  assert.equal(r.skipped, 0);
  const n = toNutrients(r.perServing);
  assert.equal(n.kcal, 263);
  assert.equal(typeof n.protein, 'number');
  assert.ok(n.sodiumMg! > 400); // 5 g salt ≈ 1938 mg sodium, ÷ 4
});

test('search requires every word', () => {
  assert.equal(db.search('lentils', 5)[0].description, 'Lentils, raw');
  assert.deepEqual(db.search('picantina'), []);
});

test('tiny amounts are left out, calorie-dense ones stay flagged', () => {
  for (const l of ['Salt and pepper to taste', 'Pinch of sweet paprika', '1 pinch sugar', 'Fresh parsley', 'Liquid smoke',
    'MSG', 'Togarashi', 'Seasonings', 'Cumin', 'Water', '1 tsp Picantina', '2 tsp zorblax']) {
    const r = line(l);
    assert.equal(r.status, 'negligible', l);
    assert.equal(r.nutrients, null, l);
    assert.ok(!needsReference(r), l);
  }
  for (const l of ['Little oil', '0.5x Oil', 'Butter for greasing', 'Tortilla crisps', '2 tbsp zorblax powder', 'Optional nuts']) {
    assert.equal(line(l).status, 'skipped', l);
  }
  assert.equal(line('1 tsp paprika').status, 'counted');
  assert.equal(calculateLine(db, 'Pinch of salt', { line: '', grams: 1 }).status, 'counted');
  const r = calculateRecipe(db, '2 cups flour\nSalt to taste\nLittle oil', 1);
  assert.deepEqual([r.counted, r.negligible, r.skipped], [1, 1, 1]);
});

test('saved references: found automatically, packages countable, sources named', () => {
  const picantina: IngredientRef = { key: 'picantina', name: 'Picantina', per100g: { kcal: 250, protein: 8, carbs: 40, fat: 5, sodiumMg: 18000 }, source: 'off', brand: 'Picantina', url: 'https://world.openfoodfacts.org/product/1' };
  const mushrooms: IngredientRef = { key: 'mushroom', name: 'Mushrooms, sliced', per100g: { kcal: 22 }, packageG: 250, source: 'scan', barcode: '123' };
  const saved = [picantina, mushrooms];

  const missing = calculateLine(db, '2 tbsp Picantina');
  assert.equal(missing.match, null);
  assert.ok(needsReference(missing));
  assert.equal(missingReason(missing), 'Not found in USDA or your saved ingredients');

  const p = calculateLine(db, '1 tsp Picantina', undefined, saved);
  assert.equal(p.match?.kind, 'saved');
  assert.equal(p.status, 'estimated'); // no volume measure → 1 g/ml assumed
  assert.match(p.gramsHow, /Open Food Facts has no volume measure/);
  assert.ok(!needsReference(p));

  const m = calculateLine(db, '0.25x pack Mushrooms', undefined, saved);
  near(m.grams, 62.5);
  assert.equal(m.status, 'counted');
  assert.match(m.gramsHow, /Open Food Facts \(barcode 123\): 1 package = 250 g/);
  assert.ok(needsReference(calculateLine(db, '0.25x pack Mushrooms'))); // without it: pack size unknown

  assert.equal(calculateLine(db, '200 g mushrooms', undefined, saved).match?.kind, 'saved');
  // A reference copied into the recipe (as shared recipes carry it) works without the library.
  const inline = calculateLine(db, '2 tsp spice mix', { line: '2 tsp spice mix', ref: picantina });
  assert.equal(inline.match?.kind, 'user');
  assert.equal(refKeyFor('0.25x pack Mushrooms'), 'mushroom');
  assert.equal(refKeyFor('3 garlic cloves'), 'garlic');
  assert.equal(refKeyFor('1 tsp Picantina'), 'picantina');

  const r = calculateRecipe(db, '2 cups all-purpose flour\n1 tsp Picantina\n2 tbsp zorblax powder', 2, [], saved);
  assert.deepEqual(r.lines.filter(needsReference).map((l) => l.line), ['2 tbsp zorblax powder']);
});
