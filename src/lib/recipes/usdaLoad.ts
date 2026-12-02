// Downloads the USDA data (public/nutrition, ~1 MB, compressed by Hosting) the first time a
// recipe's nutrition is calculated, and keeps it for the rest of the session.
import { parseUsda, type UsdaDatabase } from './usda';

let pending: Promise<UsdaDatabase> | null = null;

export function loadUsda(): Promise<UsdaDatabase> {
  if (!pending) {
    const base = `${import.meta.env.BASE_URL}nutrition/`;
    const get = async (name: string) => {
      const res = await fetch(base + name);
      if (!res.ok) throw new Error(`Couldn't load the USDA food data (${res.status})`);
      return res.text();
    };
    pending = Promise.all([get('foods.tsv'), get('aliases.tsv')]).then(([f, a]) => parseUsda(f, a));
    pending.catch(() => { pending = null; }); // allow a retry after a network error
  }
  return pending;
}
