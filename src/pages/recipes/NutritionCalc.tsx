// "Calculate from ingredients": recipe nutrition from USDA FoodData Central with a per-ingredient
// breakdown and sources. Opened from the editor's Nutrition panel, the recipe page and the
// "Log to diary" dialog; read-only for friends' recipes.
import { useEffect, useMemo, useState } from 'react';
import { updateRecipe } from '../../data/recipes';
import type { Nutrients, Recipe, RecipeSnapshot } from '../../data/types';
import { ErrorLine, Meter, Modal, NumInput, Seg, Spinner, useToast } from '../../components/ui';
import { useMe } from '../../hooks/useSession';
import { roundForDisplay, servingsNumber, transformIngredient } from '../../lib/recipes/ingredients';
import {
  calculateRecipe, fmtG, missingReason, needsReference, toNutrients, type CalcOverride, type IngredientRef, type LineResult, type NutritionCalcSettings,
} from '../../lib/recipes/nutritionCalc';
import { foodUrl, sourceName, USDA_CITATION, type UsdaDatabase, type UsdaFood, type UsdaNutrients } from '../../lib/recipes/usda';
import { useIngredientRefs } from './data';
import { FindNutrition } from './FindNutrition';
import { loadUsda } from '../../lib/recipes/usdaLoad';
import { fmtNum } from '../../lib/units';

/** How the per-serving numbers on a recipe were obtained, in words. */
export function nutritionSourceLabel(src: RecipeSnapshot['perServingSource']): string {
  switch (src) {
    case 'usda': return 'calculated from ingredients (USDA data)';
    case 'ai': return 'AI estimate';
    case 'recipe': return 'from the recipe’s page, not checked';
    case 'manual': return 'entered by hand';
    default: return '';
  }
}

const g1 = (v: number | undefined) => (v == null ? '–' : v >= 10 ? String(Math.round(v)) : roundForDisplay(Math.round(v * 10) / 10));

/** Opens the calculation for one of your recipes and saves the result on it. */
export function CalcNutritionButton({ recipe, size = 'sm', label = '🧮 Calculate from ingredients', className = 'btn' }: {
  recipe: Recipe; size?: 'sm' | ''; label?: string; className?: string;
}) {
  const { uid } = useMe();
  const toast = useToast();
  const [open, setOpen] = useState(false);
  if (!recipe.ingredients.trim()) return null;
  return (
    <>
      <button type="button" className={`${className}${size ? ` ${size}` : ''}`} onClick={() => setOpen(true)}>{label}</button>
      {open && (
        <CalcNutritionModal recipe={recipe} editable onClose={() => setOpen(false)}
          onApply={(perServing, nutritionCalc) => {
            updateRecipe(uid, recipe.id, { perServing, perServingSource: 'usda', nutritionCalc });
            toast(`${fmtNum(perServing.kcal)} kcal per serving, calculated from USDA data`);
          }} />
      )}
    </>
  );
}

export function CalcNutritionModal({ recipe, editable, onApply, onClose }: {
  recipe: RecipeSnapshot;
  /** Lets you adjust ingredients and apply the result. Off for friends' recipes. */
  editable: boolean;
  onApply?: (perServing: Nutrients, settings: NutritionCalcSettings) => void;
  onClose: () => void;
}) {
  const [db, setDb] = useState<UsdaDatabase | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const recipeServings = servingsNumber(recipe.servings);
  const [servings, setServings] = useState<number | ''>(recipe.nutritionCalc?.servings ?? recipeServings ?? 1);
  const [overrides, setOverrides] = useState<CalcOverride[]>(recipe.nutritionCalc?.overrides ?? []);
  const [fixing, setFixing] = useState<string | null>(null);
  const { uid } = useMe();
  const library = useIngredientRefs(uid);
  // Your saved references apply to your own recipes; a friend's recipe carries its own (copied into its overrides).
  const saved: IngredientRef[] = useMemo(() => (editable ? library.data : []), [editable, library.data]);
  const [view, setView] = useState<'serving' | 'total'>('serving');

  useEffect(() => {
    let live = true;
    setError(null);
    loadUsda().then((d) => live && setDb(d), (e: Error) => live && setError(e.message));
    return () => { live = false; };
  }, [attempt]);

  const result = useMemo(
    () => (db ? calculateRecipe(db, recipe.ingredients, Number(servings) || 1, overrides, saved) : null),
    [db, recipe.ingredients, servings, overrides, saved],
  );

  const setOverride = (o: CalcOverride | null, line: string) =>
    setOverrides((list) => [...list.filter((x) => x.line !== line), ...(o ? [o] : [])]);

  const apply = () => {
    if (!result || !onApply) return;
    // Keep only corrections for lines that are still in the recipe.
    const lines = new Set(result.lines.map((l) => l.line));
    const kept = overrides.filter((o) => lines.has(o.line));
    // Copy references matched from your library into the recipe, so friends see the same numbers.
    const fromLibrary = result.lines
      .filter((l) => l.match?.kind === 'saved' && !kept.some((o) => o.line === l.line))
      .map((l) => ({ line: l.line, ref: saved.find((r) => r.key === l.match!.food.ref?.key) ?? null }))
      .filter((o) => o.ref);
    onApply(toNutrients(result.perServing), { servings: result.servings, overrides: [...kept, ...fromLibrary] });
    onClose();
  };

  return (
    <Modal title="Nutrition from ingredients" onClose={onClose}>
      {error ? (
        <div className="col">
          <ErrorLine>{error}</ErrorLine>
          <button className="btn" onClick={() => setAttempt((a) => a + 1)}>Try again</button>
        </div>
      ) : !result ? (
        <div className="row small muted"><Spinner /> Loading USDA food data…</div>
      ) : result.lines.length === 0 ? (
        <div className="warn-box">Add ingredients with amounts first, e.g. “2 cups flour”.</div>
      ) : (
        <div className="col gap2">
          <div className="row" style={{ gap: 8 }}>
            <span className="grow">Servings</span>
            <div style={{ width: 110 }}><NumInput value={servings} onChange={(v) => setServings(v === '' ? '' : Math.max(v, 0))} ariaLabel="Servings" /></div>
          </div>
          {!recipeServings && !recipe.nutritionCalc && (
            <div className="small muted" style={{ marginTop: -8 }}>The recipe doesn’t say how many servings it makes; set it here.</div>
          )}

          <div className="col" style={{ gap: 8 }}>
            <Seg<'serving' | 'total'> block value={view} onChange={setView}
              options={[{ v: 'serving', l: 'Per serving' }, { v: 'total', l: 'Whole recipe' }]} />
            <NutrientGrid n={view === 'serving' ? result.perServing : result.total} big />
          </div>

          <div className="small">
            Counted {result.counted} of {result.lines.length - result.negligible} ingredients{result.estimated > 0 ? `, ${result.estimated} with estimated amounts` : ''}
            {result.negligible > 0 ? ` · ${result.negligible} tiny amount${result.negligible === 1 ? '' : 's'} (seasonings, pinches) left out on purpose` : ''}.
          </div>
          <MissingRefs lines={result.lines} editable={editable} onFix={setFixing} />

          <CalorieShares lines={result.lines} div={view === 'serving' ? result.servings : 1} />

          {recipe.perServing && recipe.perServingSource !== 'usda' && (
            <div className="panel" style={{ padding: '10px 12px' }}>
              <div className="small muted">On the recipe now · {nutritionSourceLabel(recipe.perServingSource)}</div>
              <div className="small"><b>{fmtNum(recipe.perServing.kcal)} kcal</b> · protein {fmtNum(recipe.perServing.protein)} g · carbs {fmtNum(recipe.perServing.carbs)} g · fat {fmtNum(recipe.perServing.fat)} g</div>
            </div>
          )}

          <div>
            <div className="flabel" style={{ marginBottom: 4 }}>Per ingredient · {view === 'serving' ? 'per serving' : 'whole recipe'}</div>
            <p className="small muted" style={{ margin: 0 }}>
              Each ingredient is matched to a food in USDA FoodData Central, its amount is converted to grams, and USDA’s
              nutrients per 100 g are scaled to that weight. Everything is added up and divided by the servings.
              No AI is involved: the values come straight from USDA’s published data.
            </p>
          </div>
          <div className="list panel">
            {result.lines.map((l) => (
              <BreakdownLine key={l.line} l={l} editable={editable}
                div={view === 'serving' ? result.servings : 1} totalKcal={result.total.kcal ?? 0}
                changed={overrides.some((o) => o.line === l.line)} onFix={() => setFixing(l.line)} />
            ))}
          </div>

          <details>
            <summary className="small" style={{ cursor: 'pointer' }}>Sources and limits</summary>
            <div className="col small" style={{ gap: 6, marginTop: 8 }}>
              <div>{USDA_CITATION}</div>
              {result.lines.some((l) => l.match?.food.ref && l.status !== 'skipped') && (
                <div>Products: Open Food Facts contributors, <a href="https://world.openfoodfacts.org" target="_blank" rel="noreferrer noopener">openfoodfacts.org</a> (Open Database License). AI estimates and values you typed are labelled as such.</div>
              )}
              <div className="col" style={{ gap: 2 }}>
                {[...new Map(result.lines.filter((l) => l.status !== 'skipped' && l.match).map((l) => [l.match!.food.ref?.key ?? l.match!.food.fdcId, l.match!.food])).values()]
                  .map((f) => <FoodLink key={f.ref?.key ?? f.fdcId} f={f} />)}
              </div>
              <ul className="muted" style={{ margin: 0, paddingLeft: 18 }}>
                <li>Values are for the raw ingredients. Water lost in cooking, oil absorbed when frying and liquid poured off aren’t accounted for.</li>
                <li>Cups and spoons use USDA’s weight for each food (1 cup of flour = 125 g); how you fill a cup changes this.</li>
                <li>Sizes that aren’t stated are taken as USDA’s medium, and can sizes vary; both are marked as estimates.</li>
                <li>Ingredients without an amount (“salt to taste”) aren’t counted unless you enter a weight.</li>
                <li>USDA values are averages; brands differ, so check a product’s label when it matters.</li>
              </ul>
            </div>
          </details>

          {fixing && db && (
            <FindNutrition line={fixing} recipeName={recipe.name} servings={recipe.servings} db={db} saved={saved}
              current={overrides.find((o) => o.line === fixing)}
              onDone={(o) => setOverride(o, fixing)} onClose={() => setFixing(null)} />
          )}

          {editable ? (
            <div className="row">
              <button className="btn" onClick={onClose}>Cancel</button>
              <span className="grow" />
              <button className="btn primary" onClick={apply} disabled={result.counted === 0 || !servings}>Use these values</button>
            </div>
          ) : (
            <button className="btn" onClick={onClose}>Close</button>
          )}
        </div>
      )}
    </Modal>
  );
}

/** The ingredient line with its amount for one serving when [div] is the number of servings ("6 eggs" ÷ 4 → "1 ½ eggs"). */
function amountFor(line: string, div: number): string {
  return div === 1 ? line : transformIngredient(line, 1 / div);
}

const MISSING_KEYS: [keyof UsdaNutrients, string][] = [['sugar', 'sugar'], ['fiber', 'fiber'], ['satFat', 'saturated fat'], ['sodiumMg', 'sodium']];

function scaleBy(n: UsdaNutrients, f: number): UsdaNutrients {
  const out: UsdaNutrients = {};
  for (const k of Object.keys(n) as (keyof UsdaNutrients)[]) if (n[k] != null) out[k] = n[k]! * f;
  return out;
}

/** All eight nutrients WeFit tracks, in a compact grid. */
function NutrientGrid({ n, big }: { n: UsdaNutrients; big?: boolean }) {
  const cells: [string, string, string?][] = [
    [fmtNum(n.kcal ?? 0), 'kcal'],
    [`${g1(n.protein)} g`, 'protein', 'var(--protein)'],
    [`${g1(n.carbs)} g`, 'carbs', 'var(--carbs)'],
    [`${g1(n.fat)} g`, 'fat', 'var(--fat)'],
    [`${g1(n.sugar)} g`, 'sugar'],
    [`${g1(n.fiber)} g`, 'fiber'],
    [`${g1(n.satFat)} g`, 'sat. fat'],
    [n.sodiumMg == null ? '–' : `${Math.round(n.sodiumMg)} mg`, 'sodium'],
  ];
  return (
    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: big ? '10px 8px' : '4px 8px' }}>
      {cells.map(([v, label, color]) => (
        <div key={label} style={{ minWidth: 0 }}>
          <div style={{ fontWeight: 600, fontSize: big ? 18 : 13, color }}>{v}</div>
          <div className="small muted" style={{ fontSize: big ? 12 : 11 }}>{label}</div>
        </div>
      ))}
    </div>
  );
}

/** Which ingredients the calories come from, biggest first. */
function CalorieShares({ lines, div }: { lines: LineResult[]; div: number }) {
  const counted = lines.filter((l) => l.nutrients && (l.nutrients.kcal ?? 0) > 0)
    .sort((a, b) => (b.nutrients!.kcal ?? 0) - (a.nutrients!.kcal ?? 0));
  const total = counted.reduce((t, l) => t + (l.nutrients!.kcal ?? 0), 0);
  if (counted.length < 2 || total <= 0) return null;
  return (
    <div>
      <div className="flabel" style={{ marginBottom: 6 }}>Where the calories come from</div>
      <div className="col" style={{ gap: 6 }}>
        {counted.map((l) => {
          const kcal = l.nutrients!.kcal ?? 0;
          return (
            <div key={l.line}>
              <div className="row small" style={{ gap: 8 }}>
                <span className="grow trunc">{amountFor(l.line, div)}</span>
                <span className="nowrap"><b>{fmtNum(kcal / div)}</b> kcal · {Math.round((kcal / total) * 100)}%</span>
              </div>
              <Meter value={kcal} max={total} color="var(--primary)" />
            </div>
          );
        })}
      </div>
    </div>
  );
}

function FoodLink({ f }: { f: UsdaFood }) {
  const url = foodUrl(f);
  const label = f.ref ? sourceName(f) : `USDA #${f.fdcId}`;
  return (
    <span>{f.description} {url ? <a href={url} target="_blank" rel="noreferrer noopener">{label} ↗</a> : <span className="muted">({label})</span>}</span>
  );
}

/** Ingredients that aren't counted or are only a best guess, with why, and Fix. */
function MissingRefs({ lines, editable, onFix }: { lines: LineResult[]; editable: boolean; onFix: (line: string) => void }) {
  const missing = lines.filter(needsReference);
  if (!missing.length) return null;
  const guesses = missing.some((l) => l.status !== 'skipped');
  return (
    <div className="warn-box col" style={{ gap: 8 }}>
      <b>{missing.length} ingredient{missing.length === 1 ? ' needs' : 's need'} a nutrition reference</b>
      <div className="small">
        {editable ? 'Search a product database, scan the barcode, ask AI or type in the label. ' : ''}
        Until then {missing.length === 1 ? 'it adds' : 'they add'} nothing to the totals{guesses ? ' (best guesses are counted but may be wrong)' : ''}.
      </div>
      {missing.map((l) => (
        <div key={l.line} className="row" style={{ gap: 8 }}>
          <div className="grow" style={{ minWidth: 0 }}>
            <div className="small"><b style={{ fontWeight: 600 }}>{l.line}</b></div>
            <div className="small muted">{missingReason(l)}</div>
          </div>
          {editable && <button type="button" className="btn sm primary" onClick={() => onFix(l.line)}>Fix</button>}
        </div>
      ))}
    </div>
  );
}

const STATUS: Record<LineResult['status'], [string, string]> = {
  counted: ['Counted', 'ok'], estimated: ['Estimate', 'warn'], skipped: ['Not counted', 'bad'], negligible: ['Too small to count', 'muted'],
};

function BreakdownLine({ l, editable, changed, onFix, div, totalKcal }: {
  l: LineResult; editable: boolean; changed: boolean; onFix: () => void;
  /** Divide the ingredient's amounts by this (the servings for per-serving view, 1 for the whole recipe). */
  div: number; totalKcal: number;
}) {
  const [label, cls] = STATUS[l.status];
  const n: UsdaNutrients | null = l.nutrients;
  return (
    <div style={{ padding: '10px 12px' }}>
      <div className="row top" style={{ gap: 8 }}>
        <div className="grow">
          <b style={{ fontWeight: 600 }}>{amountFor(l.line, div)}</b>
          {div !== 1 && amountFor(l.line, div) !== l.line && <div className="small faint">Whole recipe: {l.line}</div>}
        </div>
        <span className={`pill ${cls}`}>{label}</span>
      </div>
      {l.match && (
        <div className="small" style={{ marginTop: 4 }}>
          <FoodLink f={l.match.food} />
          <div className="faint">{l.match.kind === 'curated' ? 'Matched by WeFit’s ingredient list' : l.match.kind === 'guess' ? 'Closest USDA food by name' : l.match.kind === 'saved' ? 'Your saved ingredient' : 'Chosen by you'}</div>
        </div>
      )}
      {l.gramsHow && (div !== 1 && l.grams != null ? (
        <div style={{ marginTop: 4 }}>
          <div className="small"><b style={{ fontWeight: 500 }}>Weight per serving: {fmtG(l.grams / div)} g</b></div>
          <div className="small faint">Whole recipe: {l.gramsHow}</div>
        </div>
      ) : <div className="small" style={{ marginTop: 4 }}>Weight: {l.gramsHow}</div>)}
      {n && (
        <div style={{ marginTop: 6 }}>
          <NutrientGrid n={scaleBy(n, 1 / div)} />
          {totalKcal > 0 && (
            <div className="small muted" style={{ marginTop: 4 }}>{Math.round(((n.kcal ?? 0) / totalKcal) * 100)}% of the recipe’s calories</div>
          )}
          {l.match?.food.per100g.kcal != null && l.grams != null && (
            <div className="small faint">
              {roundForDisplay(l.match.food.per100g.kcal)} kcal per 100 g × {fmtG(l.grams)} g ÷ 100{div !== 1 ? ` ÷ ${roundForDisplay(div)} servings` : ''} = {fmtNum((n.kcal ?? 0) / div)} kcal.
              The other nutrients are scaled the same way from {l.match.food.ref ? 'its' : 'USDA’s'} values per 100 g.
            </div>
          )}
          {MISSING_KEYS.some(([k]) => l.match!.food.per100g[k] == null) && (
            <div className="small faint">Not reported{l.match!.food.ref ? '' : ' by USDA'} for this food: {MISSING_KEYS.filter(([k]) => l.match!.food.per100g[k] == null).map(([, t]) => t).join(', ')}.</div>
          )}
        </div>
      )}
      {l.note && <div className={`small ${cls}`} style={{ marginTop: 4 }}>{l.note}</div>}
      {editable && (
        <button type="button" className="btn ghost sm" style={{ paddingLeft: 0, marginTop: 2 }} onClick={onFix}>
          {needsReference(l) ? 'Fix' : changed ? 'Change (changed)' : 'Change'}
        </button>
      )}
    </div>
  );
}

/**
 * One line telling how many ingredients have a nutrition reference, with Fix for the rest. Shown under
 * the ingredients in the editor (new, imported, edited recipes) and on your own recipe's page.
 */
export function NutritionCoverage({ recipe, onFix }: { recipe: RecipeSnapshot; onFix: () => void }) {
  const { uid } = useMe();
  const library = useIngredientRefs(uid);
  const [db, setDb] = useState<UsdaDatabase | null>(null);
  useEffect(() => {
    let live = true;
    if (recipe.ingredients.trim()) loadUsda().then((d) => live && setDb(d), () => undefined);
    return () => { live = false; };
  }, [recipe.ingredients]);
  const res = useMemo(
    () => (db ? calculateRecipe(db, recipe.ingredients, 1, recipe.nutritionCalc?.overrides ?? [], library.data) : null),
    [db, recipe.ingredients, recipe.nutritionCalc, library.data],
  );
  if (!res || res.lines.length === 0) return null;
  const missing = res.lines.filter(needsReference).length;
  const total = res.lines.length - res.negligible;
  const tiny = res.negligible > 0 ? ` (${res.negligible} seasoning${res.negligible === 1 ? '' : 's'} too small to count)` : '';
  if (!missing) return <div className="small ok">✓ All {total} ingredients that matter have a nutrition reference{tiny}</div>;
  return (
    <div className="row small" style={{ gap: 8, flexWrap: 'wrap' }}>
      <span className="bad grow">{total - missing} of {total} ingredients have a nutrition reference · {missing} missing{tiny}</span>
      <button type="button" className="btn sm" onClick={onFix}>Fix {missing === 1 ? 'it' : `${missing}`}</button>
    </div>
  );
}
