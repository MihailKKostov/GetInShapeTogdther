// "Calculate from ingredients": recipe nutrition from USDA FoodData Central with a per-ingredient
// breakdown and sources. Opened from the editor's Nutrition panel, the recipe page and the
// "Log to diary" dialog; read-only for friends' recipes.
import { useEffect, useMemo, useState } from 'react';
import { updateRecipe } from '../../data/recipes';
import type { Nutrients, Recipe, RecipeSnapshot } from '../../data/types';
import { ErrorLine, Modal, NumInput, Spinner, Toggle, useToast } from '../../components/ui';
import { useMe } from '../../hooks/useSession';
import { parseIngredient, roundForDisplay, servingsNumber } from '../../lib/recipes/ingredients';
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

          <div>
            <div className="small muted" style={{ marginBottom: 4 }}>Per serving</div>
            <div className="summary-nums">
              <div><b>{fmtNum(result.perServing.kcal ?? 0)}</b><span>kcal</span></div>
              <div><b style={{ color: 'var(--protein)' }}>{g1(result.perServing.protein)} g</b><span>protein</span></div>
              <div><b style={{ color: 'var(--carbs)' }}>{g1(result.perServing.carbs)} g</b><span>carbs</span></div>
              <div><b style={{ color: 'var(--fat)' }}>{g1(result.perServing.fat)} g</b><span>fat</span></div>
              <div><b>{g1(result.perServing.fiber)} g</b><span>fiber</span></div>
            </div>
            <div className="small muted" style={{ marginTop: 4 }}>
              Sugar {g1(result.perServing.sugar)} g · saturated fat {g1(result.perServing.satFat)} g · sodium {result.perServing.sodiumMg == null ? '–' : Math.round(result.perServing.sodiumMg)} mg
            </div>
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

          {recipe.perServing && recipe.perServingSource !== 'usda' && (
            <div className="panel" style={{ padding: '10px 12px' }}>
              <div className="small muted">On the recipe now · {nutritionSourceLabel(recipe.perServingSource)}</div>
              <div className="small"><b>{fmtNum(recipe.perServing.kcal)} kcal</b> · protein {fmtNum(recipe.perServing.protein)} g · carbs {fmtNum(recipe.perServing.carbs)} g · fat {fmtNum(recipe.perServing.fat)} g</div>
            </div>
          )}

          <div>
            <div className="flabel" style={{ marginBottom: 4 }}>How it’s calculated</div>
            <p className="small muted" style={{ margin: 0 }}>
              Each ingredient is matched to a food in USDA FoodData Central, its amount is converted to grams, and USDA’s
              nutrients per 100 g are scaled to that weight. Everything is added up and divided by the servings.
            </p>
          </div>
          <div className="list panel">
            {result.lines.map((l) => (
              <BreakdownLine key={l.line} l={l} editable={editable} db={db!}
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

function FoodLink({ f }: { f: UsdaFood }) {
  return (
    <span>{f.description} <a href={usdaUrl(f.fdcId)} target="_blank" rel="noreferrer noopener">USDA #{f.fdcId} ↗</a></span>
  );
}

const STATUS: Record<LineResult['status'], [string, string]> = {
  counted: ['Counted', 'ok'], estimated: ['Estimate', 'warn'], skipped: ['Not counted', 'bad'],
};

function BreakdownLine({ l, editable, db, override, open, onToggle, onChange }: {
  l: LineResult; editable: boolean; db: UsdaDatabase; override?: CalcOverride;
  open: boolean; onToggle: () => void; onChange: (o: CalcOverride | null) => void;
}) {
  const [label, cls] = STATUS[l.status];
  const n: UsdaNutrients | null = l.nutrients;
  return (
    <div style={{ padding: '10px 12px' }}>
      <div className="row top" style={{ gap: 8 }}>
        <b className="grow" style={{ fontWeight: 600 }}>{l.line}</b>
        <span className={`pill ${cls}`}>{label}</span>
      </div>
      {l.match && (
        <div className="small" style={{ marginTop: 4 }}>
          <FoodLink f={l.match.food} />
          <div className="faint">{l.match.kind === 'curated' ? 'Matched by WeFit’s ingredient list' : l.match.kind === 'guess' ? 'Closest USDA food by name' : 'Chosen by you'}</div>
        </div>
      )}
      {l.gramsHow && <div className="small" style={{ marginTop: 4 }}>Weight: {l.gramsHow}</div>}
      {n && (
        <div className="small" style={{ marginTop: 4 }}>
          <b>{fmtNum(n.kcal ?? 0)} kcal</b> · <span style={{ color: 'var(--protein)' }}>protein {g1(n.protein)} g</span> · <span style={{ color: 'var(--carbs)' }}>carbs {g1(n.carbs)} g</span> · <span style={{ color: 'var(--fat)' }}>fat {g1(n.fat)} g</span>
          {l.match?.food.per100g.kcal != null && l.grams != null && (
            <div className="faint">= {roundForDisplay(l.match.food.per100g.kcal)} kcal per 100 g × {fmtG(l.grams)} g ÷ 100</div>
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
