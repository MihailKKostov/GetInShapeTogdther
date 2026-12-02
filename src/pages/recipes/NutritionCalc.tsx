// "Calculate from ingredients": recipe nutrition from USDA FoodData Central with a per-ingredient
// breakdown and sources. Opened from the editor's Nutrition panel, the recipe page and the
// "Log to diary" dialog; read-only for friends' recipes.
import { useEffect, useMemo, useState } from 'react';
import { updateRecipe } from '../../data/recipes';
import type { Nutrients, Recipe, RecipeSnapshot } from '../../data/types';
import { ErrorLine, Meter, Modal, NumInput, Seg, Spinner, Toggle, useToast } from '../../components/ui';
import { useMe } from '../../hooks/useSession';
import { parseIngredient, roundForDisplay, servingsNumber, transformIngredient } from '../../lib/recipes/ingredients';
import {
  calculateRecipe, fmtG, toNutrients, type CalcOverride, type LineResult, type NutritionCalcSettings,
} from '../../lib/recipes/nutritionCalc';
import { matchText, USDA_CITATION, usdaUrl, type UsdaDatabase, type UsdaFood, type UsdaNutrients } from '../../lib/recipes/usda';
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
  const [adjusting, setAdjusting] = useState<string | null>(null);
  const [view, setView] = useState<'serving' | 'total'>('serving');

  useEffect(() => {
    let live = true;
    setError(null);
    loadUsda().then((d) => live && setDb(d), (e: Error) => live && setError(e.message));
    return () => { live = false; };
  }, [attempt]);

  const result = useMemo(
    () => (db ? calculateRecipe(db, recipe.ingredients, Number(servings) || 1, overrides) : null),
    [db, recipe.ingredients, servings, overrides],
  );

  const setOverride = (o: CalcOverride | null, line: string) =>
    setOverrides((list) => [...list.filter((x) => x.line !== line), ...(o ? [o] : [])]);

  const apply = () => {
    if (!result || !onApply) return;
    // Keep only corrections for lines that are still in the recipe.
    const lines = new Set(result.lines.map((l) => l.line));
    onApply(toNutrients(result.perServing), { servings: result.servings, overrides: overrides.filter((o) => lines.has(o.line)) });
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
            Counted {result.counted} of {result.lines.length} ingredients{result.estimated > 0 ? `, ${result.estimated} with estimated amounts` : ''}.
          </div>
          {result.skipped > 0 && (
            <div className="warn-box">
              {result.skipped} ingredient{result.skipped === 1 ? ' isn’t' : 's aren’t'} in the totals, so the real values are higher.
              {editable ? ' Use Adjust below to enter a weight or choose a food.' : ''}
            </div>
          )}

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
              <BreakdownLine key={l.line} l={l} editable={editable} db={db!}
                div={view === 'serving' ? result.servings : 1} totalKcal={result.total.kcal ?? 0}
                override={overrides.find((o) => o.line === l.line)}
                open={adjusting === l.line} onToggle={() => setAdjusting(adjusting === l.line ? null : l.line)}
                onChange={(o) => { setOverride(o, l.line); setAdjusting(null); }} />
            ))}
          </div>

          <details>
            <summary className="small" style={{ cursor: 'pointer' }}>Sources and limits</summary>
            <div className="col small" style={{ gap: 6, marginTop: 8 }}>
              <div>{USDA_CITATION}</div>
              <div className="col" style={{ gap: 2 }}>
                {[...new Map(result.lines.filter((l) => l.status !== 'skipped' && l.match).map((l) => [l.match!.food.fdcId, l.match!.food])).values()]
                  .map((f) => <FoodLink key={f.fdcId} f={f} />)}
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
  return (
    <span>{f.description} <a href={usdaUrl(f.fdcId)} target="_blank" rel="noreferrer noopener">USDA #{f.fdcId} ↗</a></span>
  );
}

const STATUS: Record<LineResult['status'], [string, string]> = {
  counted: ['Counted', 'ok'], estimated: ['Estimate', 'warn'], skipped: ['Not counted', 'bad'],
};

function BreakdownLine({ l, editable, db, override, open, onToggle, onChange, div, totalKcal }: {
  l: LineResult; editable: boolean; db: UsdaDatabase; override?: CalcOverride;
  open: boolean; onToggle: () => void; onChange: (o: CalcOverride | null) => void;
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
          <div className="faint">{l.match.kind === 'curated' ? 'Matched by WeFit’s ingredient list' : l.match.kind === 'guess' ? 'Closest USDA food by name' : 'Chosen by you'}</div>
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
              The other nutrients are scaled the same way from USDA’s values per 100 g.
            </div>
          )}
          {MISSING_KEYS.some(([k]) => l.match!.food.per100g[k] == null) && (
            <div className="small faint">Not reported by USDA for this food: {MISSING_KEYS.filter(([k]) => l.match!.food.per100g[k] == null).map(([, t]) => t).join(', ')}.</div>
          )}
        </div>
      )}
      {l.note && <div className={`small ${cls}`} style={{ marginTop: 4 }}>{l.note}</div>}
      {editable && (
        <button type="button" className="btn ghost sm" style={{ paddingLeft: 0, marginTop: 2 }} onClick={onToggle} aria-expanded={open}>
          {open ? 'Close' : override ? 'Adjust (changed)' : 'Adjust'}
        </button>
      )}
      {open && <AdjustLine l={l} db={db} override={override} onChange={onChange} />}
    </div>
  );
}

function AdjustLine({ l, db, override, onChange }: { l: LineResult; db: UsdaDatabase; override?: CalcOverride; onChange: (o: CalcOverride | null) => void }) {
  const [q, setQ] = useState(() => matchText(parseIngredient(l.line).rest || l.line));
  const [food, setFood] = useState<UsdaFood | null>(override?.fdcId != null ? db.food(override.fdcId) ?? null : null);
  const [grams, setGrams] = useState<number | ''>(override?.grams ?? '');
  const [excluded, setExcluded] = useState(!!override?.excluded);
  const results = useMemo(() => (q.trim().length >= 2 ? db.search(q, 8) : []), [db, q]);
  return (
    <div className="col" style={{ gap: 8, marginTop: 6, padding: 10, borderRadius: 8, background: 'var(--soft)' }}>
      <div className="small">Food: <b>{food?.description ?? `${l.match?.food.description ?? 'none'} (automatic)`}</b></div>
      <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search USDA foods" aria-label="Search USDA foods" />
      <div className="list">
        {results.map((f) => (
          <button key={f.fdcId} type="button" className="li small" style={{ padding: '6px 8px', fontWeight: food?.fdcId === f.fdcId ? 600 : 400, color: food?.fdcId === f.fdcId ? 'var(--primary)' : undefined }}
            onClick={() => setFood(f)}>{f.description}</button>
        ))}
        {q.trim().length >= 2 && results.length === 0 && <div className="small muted" style={{ padding: 6 }}>No USDA foods match “{q}”.</div>}
      </div>
      <label className="f"><span>Weight in grams (blank = from the recipe)</span><NumInput value={grams} onChange={setGrams} unit="g" /></label>
      <Toggle on={excluded} onChange={setExcluded} label={<span className="small">Leave this ingredient out</span>} />
      <div className="row" style={{ gap: 6 }}>
        {override && <button type="button" className="btn sm" onClick={() => onChange(null)}>Reset</button>}
        <span className="grow" />
        <button type="button" className="btn sm primary"
          onClick={() => onChange({ line: l.line, fdcId: food?.fdcId ?? null, grams: grams === '' || grams <= 0 ? null : grams, excluded })}>Done</button>
      </div>
    </div>
  );
}
