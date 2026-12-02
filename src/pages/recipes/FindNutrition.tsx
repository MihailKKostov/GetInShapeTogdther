// "Find nutrition" for one recipe ingredient with no (or a wrong) nutrition reference: search packaged
// products on Open Food Facts, scan a barcode, pick a USDA food, ask AI, or type in the label.
// Used from the nutrition breakdown in the editor (new, imported, edited recipes) and on the recipe page.
import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { saveIngredientRef } from '../../data/recipes';
import type { Food } from '../../data/types';
import { BarcodeScanner } from '../../components/BarcodeScanner';
import { useAiSettings } from '../../components/PhotoTab';
import { ErrorLine, Modal, NumInput, Seg, Spinner } from '../../components/ui';
import { useMe } from '../../hooks/useSession';
import { analyzeFoodText } from '../../lib/foodPhoto';
import { lookupBarcode, searchProducts, type ProductHit } from '../../lib/foodSearch';
import { parseIngredient } from '../../lib/recipes/ingredients';
import { calculateLine, fmtG, refKeyFor, refToFood, type CalcOverride, type IngredientRef } from '../../lib/recipes/nutritionCalc';
import { matchText, sourceName, type RefSource, type UsdaDatabase, type UsdaFood, type UsdaNutrients } from '../../lib/recipes/usda';
import { fmtNum } from '../../lib/units';

type Tab = 'products' | 'scan' | 'usda' | 'ai' | 'manual';
type Candidate = { kind: 'usda'; food: UsdaFood } | { kind: 'ref'; ref: IngredientRef; gramsHint?: number; note?: string };

const offUrl = (code: string) => `https://world.openfoodfacts.org/product/${code}`;

/** WeFit's per-100 g food (from Open Food Facts) → a reference. */
function refFromFood(f: Food, source: RefSource, extra: Partial<IngredientRef> = {}): IngredientRef {
  const n = f.per100;
  const code = f.id.startsWith('off:') ? f.id.slice(4) : '';
  return {
    key: '', name: f.name, brand: f.brand, source, barcode: code || undefined, url: code ? offUrl(code) : undefined,
    per100g: { kcal: n.kcal, protein: n.protein, carbs: n.carbs, fat: n.fat, fiber: n.fiber, sugar: n.sugar, satFat: n.satFat, sodiumMg: n.sodiumMg },
    packageG: f.packageG ?? null, servingG: f.servingG ?? null, ...extra,
  };
}

export function FindNutrition({ line, recipeName, servings, db, saved, current, onDone, onClose }: {
  line: string; recipeName: string; servings: string; db: UsdaDatabase; saved: IngredientRef[];
  current?: CalcOverride;
  /** A new correction for the line, or null to go back to automatic. */
  onDone: (o: CalcOverride | null) => void;
  onClose: () => void;
}) {
  const { uid } = useMe();
  const base = useMemo(() => matchText(parseIngredient(line).rest || line), [line]);
  const status = useMemo(() => calculateLine(db, line, current, saved), [db, line, current, saved]);
  const [tab, setTab] = useState<Tab>('products');
  const [cand, setCand] = useState<Candidate | null>(null);
  const [manualSeed, setManualSeed] = useState<Partial<IngredientRef> | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  const finish = (o: CalcOverride | null) => { onDone(o); onClose(); };
  const toManual = (seed: Partial<IngredientRef>, why: string) => { setManualSeed(seed); setMessage(why); setCand(null); setTab('manual'); };

  const pickProduct = async (code: string, source: RefSource, hit?: ProductHit) => {
    setMessage(null);
    const f = await lookupBarcode(code).catch(() => null);
    if (f) setCand({ kind: 'ref', ref: refFromFood({ ...f, packageG: f.packageG ?? hit?.packageG }, source) });
    else toManual({ name: hit?.name ?? (base[0]?.toUpperCase() ?? '') + base.slice(1), brand: hit?.brand, barcode: code, url: offUrl(code), packageG: hit?.packageG, source },
      hit ? `Open Food Facts has “${hit.name}” but no nutrition for it yet. Copy the values from the package label.`
        : `Barcode ${code} isn’t in Open Food Facts yet. Enter the values from the label.`);
  };

  return (
    <Modal title="Find nutrition" onClose={onClose}>
      <div className="col gap2">
        <div>
          <b>{line}</b>
          <div className="small muted">{status.match ? `Now: ${status.match.food.description}${status.grams != null ? ` · ${fmtG(status.grams)} g` : ''}` : status.note}</div>
        </div>
        {!cand && status.match && !current?.excluded && (
          <KeepWeight food={status.match.food} initial={current?.grams ?? status.grams ?? null} onSave={(g) => {
            const f = status.match!.food;
            const ref = f.ref ? (current?.ref ?? saved.find((r) => r.key === f.ref!.key) ?? null) : null;
            finish(ref ? { line, ref, grams: g } : { line, fdcId: f.fdcId, grams: g });
          }} />
        )}
        <Seg<Tab> block value={tab} onChange={(t) => { setTab(t); setCand(null); setMessage(null); }}
          options={[{ v: 'products', l: 'Products' }, { v: 'scan', l: 'Scan' }, { v: 'usda', l: 'USDA' }, { v: 'ai', l: 'AI' }, { v: 'manual', l: 'Manual' }]} />
        {message && <div className="warn-box">{message}</div>}
        {cand ? (
          <Confirm cand={cand} line={line} db={db} saved={saved} current={current} onBack={() => setCand(null)}
            onUse={(o, remember) => {
              if (o.ref && remember) saveIngredientRef(uid, o.ref);
              finish(o);
            }} />
        ) : tab === 'products' ? <ProductsTab initial={base} onPick={(h) => pickProduct(h.code, 'off', h)} />
          : tab === 'scan' ? <BarcodeScanner onCode={async (c) => { await pickProduct(c, 'scan'); return null; }} />
          : tab === 'usda' ? <UsdaTab db={db} initial={base} onPick={(f) => setCand({ kind: 'usda', food: f })} />
          : tab === 'ai' ? <AiTab line={line} recipeName={recipeName} servings={servings} onResult={(c) => setCand(c)} />
          : <ManualTab seed={manualSeed} base={base} onUse={(ref) => setCand({ kind: 'ref', ref })} />}
        <div className="row" style={{ borderTop: '1px solid var(--line)', paddingTop: 10 }}>
          <button type="button" className="btn sm" onClick={() => finish({ line, excluded: true })}>Leave it out</button>
          <span className="grow" />
          {current && <button type="button" className="btn sm" onClick={() => finish(null)}>Reset to automatic</button>}
        </div>
      </div>
    </Modal>
  );
}

function KeepWeight({ food, initial, onSave }: { food: UsdaFood; initial: number | null; onSave: (g: number) => void }) {
  const [g, setG] = useState<number | ''>(initial != null ? Math.round(initial * 10) / 10 : '');
  return (
    <div className="panel" style={{ padding: '10px 12px' }}>
      <div className="small"><b>Matched to {food.description}</b></div>
      <div className="small muted">If that’s right and only the amount is missing, enter how much you use. Otherwise pick another source below.</div>
      <div className="row" style={{ marginTop: 6 }}>
        <div className="grow"><NumInput value={g} onChange={setG} unit="g" ariaLabel="Weight in grams" /></div>
        <button type="button" className="btn primary" disabled={!g || g <= 0} onClick={() => g && onSave(g)}>Save weight</button>
      </div>
    </div>
  );
}

function Confirm({ cand, line, db, saved, current, onBack, onUse }: {
  cand: Candidate; line: string; db: UsdaDatabase; saved: IngredientRef[]; current?: CalcOverride;
  onBack: () => void; onUse: (o: CalcOverride, remember: boolean) => void;
}) {
  const isRef = cand.kind === 'ref';
  const [piece, setPiece] = useState<number | ''>(isRef ? cand.ref.unitG ?? '' : '');
  const [pack, setPack] = useState<number | ''>(isRef ? cand.ref.packageG ?? '' : '');
  const [remember, setRemember] = useState(true);
  const key = refKeyFor(line) || `recipe-${Date.now()}`;
  const ref: IngredientRef | null = isRef ? { ...cand.ref, key, unitG: piece || null, packageG: pack || null } : null;
  const preview = calculateLine(db, line, ref ? { line, ref } : { line, fdcId: (cand as { food: UsdaFood }).food.fdcId }, saved);
  const hint = isRef ? cand.gramsHint : undefined;
  const [grams, setGrams] = useState<number | ''>(() => {
    const g = current?.grams ?? preview.grams ?? hint;
    return g != null ? Math.round(g * 10) / 10 : '';
  });
  const food = ref ? refToFood(ref) : (cand as { food: UsdaFood }).food;
  const n = food.per100g;
  const auto = preview.grams != null && grams !== '' && Math.abs(grams - preview.grams) < 0.05;
  return (
    <div className="col" style={{ gap: 10 }}>
      <div className="panel" style={{ padding: '10px 12px' }}>
        <b>{food.description}</b>
        <div className="small muted">{ref ? sourceName(food) : `USDA FoodData Central #${food.fdcId}`}{ref?.url ? <> · <a href={ref.url} target="_blank" rel="noreferrer noopener">product page ↗</a></> : null}</div>
        <div className="small">Per 100 g: {per100Text(n)}</div>
        {isRef && cand.note && <div className="small muted">AI’s assumption: {cand.note}</div>}
      </div>
      {isRef && (
        <div className="fgrid">
          <label className="f"><span>One piece (g)</span><NumInput value={piece} onChange={setPiece} unit="g" /></label>
          <label className="f"><span>One package (g)</span><NumInput value={pack} onChange={setPack} unit="g" /></label>
        </div>
      )}
      <label className="f"><span>Weight of “{line}”</span><NumInput value={grams} onChange={setGrams} unit="g" /></label>
      <div className="small muted" style={{ marginTop: -6 }}>
        {auto ? `Worked out from the recipe: ${preview.gramsHow}`
          : hint != null && preview.grams == null ? 'AI’s estimate for the amount in the recipe. Change it if you know better.'
            : preview.grams == null ? 'The recipe’s amount can’t be weighed automatically; enter grams.'
              : `Your weight (worked out from the recipe would be ${fmtG(preview.grams)} g).`}
      </div>
      {isRef && (
        <label className="row small" style={{ gap: 8 }}>
          <input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} style={{ width: 'auto' }} />
          Remember for future recipes with “{refKeyFor(line)}”
        </label>
      )}
      <div className="row">
        <button type="button" className="btn" onClick={onBack}>Back</button>
        <span className="grow" />
        <button type="button" className="btn primary" disabled={!grams || grams <= 0}
          onClick={() => {
            // Keep the weight automatic when it matches the recipe, so scaling the recipe later still works.
            const g = auto ? null : (grams || null);
            onUse(ref ? { line, ref, grams: g } : { line, fdcId: food.fdcId, grams: g }, remember);
          }}>Use for this ingredient</button>
      </div>
    </div>
  );
}

function ProductsTab({ initial, onPick }: { initial: string; onPick: (h: ProductHit) => Promise<void> }) {
  const [q, setQ] = useState(initial);
  const [hits, setHits] = useState<ProductHit[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const run = async () => {
    if (q.trim().length < 2) return;
    setBusy('search'); setErr(null);
    try { setHits(await searchProducts(q.trim())); } catch (e) { setErr(`Couldn’t search Open Food Facts (${(e as Error).message}).`); }
    setBusy(null);
  };
  return (
    <div className="col">
      <div className="small muted">Packaged products from <a href="https://world.openfoodfacts.org" target="_blank" rel="noreferrer noopener">Open Food Facts</a>, a free product database. Tap one to use its label values.</div>
      <div className="row">
        <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Product or brand" aria-label="Product or brand"
          onKeyDown={(e) => { if (e.key === 'Enter') run(); }} />
        <button type="button" className="btn" onClick={run} disabled={busy != null}>Search</button>
      </div>
      {busy === 'search' && <div className="small muted row"><Spinner /> Searching…</div>}
      <ErrorLine>{err}</ErrorLine>
      {hits && hits.length === 0 && <div className="small muted">No products found for “{q}”. Try the brand name, or scan the barcode.</div>}
      {hits && hits.length > 0 && (
        <div className="list panel">
          {hits.map((h) => (
            <button key={h.code} type="button" className="li" disabled={busy != null}
              onClick={async () => { setBusy(h.code); await onPick(h); setBusy(null); }}>
              <div className="main">
                <div className="name">{h.name}</div>
                <div className="sub">{[h.brand, h.packageG ? `${fmtG(h.packageG)} g` : null, `barcode ${h.code}`].filter(Boolean).join(' · ')}</div>
              </div>
              {busy === h.code && <Spinner />}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function UsdaTab({ db, initial, onPick }: { db: UsdaDatabase; initial: string; onPick: (f: UsdaFood) => void }) {
  const [q, setQ] = useState(initial);
  const results = useMemo(() => (q.trim().length >= 2 ? db.search(q, 20) : []), [db, q]);
  return (
    <div className="col">
      <div className="small muted">Whole foods and ingredients from USDA FoodData Central.</div>
      <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search USDA foods" aria-label="Search USDA foods" />
      {q.trim().length >= 2 && results.length === 0 && <div className="small muted">No USDA foods match “{q}”.</div>}
      <div className="list panel">
        {results.map((f) => (
          <button key={f.fdcId} type="button" className="li" onClick={() => onPick(f)}>
            <div className="main"><div className="name">{f.description}</div><div className="sub">{f.per100g.kcal != null ? `${fmtNum(f.per100g.kcal)} kcal per 100 g` : ''}</div></div>
          </button>
        ))}
      </div>
    </div>
  );
}

function AiTab({ line, recipeName, servings, onResult }: { line: string; recipeName: string; servings: string; onResult: (c: Candidate) => void }) {
  const { key, model } = useAiSettings();
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  if (!key) {
    return (
      <div className="col">
        <div className="small muted">AI estimates typical values when no database has the ingredient. It uses your own OpenAI key.</div>
        <Link className="btn" to="/settings#ai">Set up AI estimates</Link>
      </div>
    );
  }
  const run = async () => {
    setBusy(true); setErr(null);
    try {
      const res = await analyzeFoodText(
        `One ingredient of the recipe "${recipeName}"${servings ? ` (serves ${servings})` : ''}, as bought, for the exact amount written: ${line}`,
        { key, model },
      );
      const items = res.items.filter((i) => i.grams > 0);
      if (!items.length) throw new Error(res.note || 'Couldn’t estimate this ingredient');
      const grams = items.reduce((s, i) => s + i.grams, 0);
      const sum = (k: 'kcal' | 'protein' | 'carbs' | 'fat' | 'fiber') => items.reduce((s, i) => s + (i[k] ?? 0), 0) / grams * 100;
      const per100g: UsdaNutrients = { kcal: sum('kcal'), protein: sum('protein'), carbs: sum('carbs'), fat: sum('fat'), fiber: sum('fiber') };
      onResult({
        kind: 'ref', gramsHint: grams, note: res.note,
        ref: { key: '', name: items.length === 1 ? items[0].name : matchText(parseIngredient(line).rest || line), per100g, source: 'ai' },
      });
    } catch (e) { setErr((e as Error).message); }
    setBusy(false);
  };
  return (
    <div className="col">
      <div className="small muted">AI estimates typical values when no database has the ingredient. It’s a best guess: check it against a label when you can.</div>
      <button type="button" className="btn soft" onClick={run} disabled={busy}>{busy ? <><Spinner /> Estimating…</> : `✨ Estimate “${line}” with AI`}</button>
      <ErrorLine>{err}</ErrorLine>
    </div>
  );
}

const MANUAL_FIELDS: [keyof UsdaNutrients | 'salt', string][] = [
  ['kcal', 'Calories (kcal)'], ['protein', 'Protein (g)'], ['carbs', 'Carbs (g)'], ['sugar', 'of which sugars (g)'],
  ['fiber', 'Fiber (g)'], ['fat', 'Fat (g)'], ['satFat', 'of which saturated (g)'], ['sodiumMg', 'Sodium (mg)'], ['salt', '…or salt (g)'],
];

function ManualTab({ seed, base, onUse }: { seed: Partial<IngredientRef> | null; base: string; onUse: (r: IngredientRef) => void }) {
  const [name, setName] = useState(seed?.name ?? (base ? base[0].toUpperCase() + base.slice(1) : ''));
  const [perServing, setPerServing] = useState(false);
  const [servingG, setServingG] = useState<number | ''>(seed?.servingG ?? '');
  const [v, setV] = useState<Partial<Record<string, number | ''>>>({});
  const per = perServing ? Number(servingG) || 0 : 100;
  return (
    <div className="col">
      <div className="small muted">Copy the nutrition label. Labels list values per 100 g or per serving; set which below.</div>
      <label className="f"><span>Name</span><input value={name} onChange={(e) => setName(e.target.value)} /></label>
      <Seg<'100' | 'serving'> value={perServing ? 'serving' : '100'} onChange={(x) => setPerServing(x === 'serving')}
        options={[{ v: '100', l: 'Per 100 g' }, { v: 'serving', l: 'Per serving' }]} />
      {perServing && <label className="f"><span>Serving size</span><NumInput value={servingG} onChange={setServingG} unit="g" /></label>}
      <div className="fgrid">
        {MANUAL_FIELDS.map(([k, label]) => (
          <label key={k} className="f"><span>{label}</span><NumInput value={v[k] ?? ''} onChange={(x) => setV((s) => ({ ...s, [k]: x }))} /></label>
        ))}
      </div>
      <button type="button" className="btn primary" disabled={!name.trim() || v.kcal === '' || v.kcal == null || per <= 0}
        onClick={() => {
          const f = 100 / per;
          const val = (k: string) => (v[k] === '' || v[k] == null ? undefined : Number(v[k]) * f);
          const salt = val('salt');
          onUse({
            key: '', name: name.trim(), source: seed?.source ?? 'manual', brand: seed?.brand, barcode: seed?.barcode, url: seed?.url,
            packageG: seed?.packageG ?? null, servingG: perServing ? per : seed?.servingG ?? null,
            per100g: {
              kcal: val('kcal'), protein: val('protein'), carbs: val('carbs'), sugar: val('sugar'), fiber: val('fiber'),
              fat: val('fat'), satFat: val('satFat'), sodiumMg: val('sodiumMg') ?? (salt != null ? (salt / 2.5) * 1000 : undefined),
            },
          });
        }}>Use these values</button>
    </div>
  );
}

function per100Text(n: UsdaNutrients): string {
  return [
    n.kcal != null ? `${fmtNum(n.kcal)} kcal` : null, n.protein != null ? `protein ${fmtG(n.protein)} g` : null,
    n.carbs != null ? `carbs ${fmtG(n.carbs)} g` : null, n.fat != null ? `fat ${fmtG(n.fat)} g` : null,
    n.sodiumMg != null ? `sodium ${fmtNum(n.sodiumMg)} mg` : null,
  ].filter(Boolean).join(' · ');
}
