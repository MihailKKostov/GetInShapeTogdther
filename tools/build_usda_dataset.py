#!/usr/bin/env python3
"""
Builds the nutrition data WeFit uses to calculate recipe nutrition, from USDA FoodData Central.
(Shared with the RecipeMan Android app, which bundles the same files.)

Source: USDA, Agricultural Research Service. FoodData Central, SR Legacy (April 2018).
        https://fdc.nal.usda.gov/  (public domain, CC0 1.0)

Usage:
    curl -LO https://fdc.nal.usda.gov/fdc-datasets/FoodData_Central_sr_legacy_food_csv_2018-04.zip
    unzip FoodData_Central_sr_legacy_food_csv_2018-04.zip -d sr
    python3 tools/build_usda_dataset.py sr/FoodData_Central_sr_legacy_food_csv_2018-04

Writes public/nutrition/foods.tsv (plain text; Firebase Hosting compresses it in transit):
    fdc_id  description  category  kcal  protein  fat  saturated_fat  carbs  fiber  sugars  sodium_mg  cholesterol_mg  portions
(nutrients per 100 g; empty = not reported by USDA; portions = "unit|grams per unit|USDA wording" joined by ";")
and public/nutrition/aliases.tsv:
    ingredient name  fdc_id
"""
import csv
import os
import re
import sys
from collections import defaultdict

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT_DIR = os.path.join(ROOT, "public", "nutrition")
ALIASES = os.path.join(ROOT, "tools", "usda_aliases.tsv")

# Whole dishes rather than cooking ingredients; leaving them out avoids odd matches.
EXCLUDED_CATEGORIES = {
    "Fast Foods", "Restaurant Foods", "Baby Foods", "American Indian/Alaska Native Foods",
    "Meals, Entrees, and Side Dishes",
}

NUTRIENTS = [  # (USDA nutrient id, column)
    ("1008", "kcal"), ("1003", "protein"), ("1004", "fat"), ("1258", "saturated_fat"),
    ("1005", "carbs"), ("1079", "fiber"), ("2000", "sugars"), ("1093", "sodium_mg"), ("1253", "cholesterol_mg"),
]

# USDA portion wording -> unit key used by the app.
UNIT_WORDS = [
    (r"^(cups?)\b", "cup"),
    (r"^(tbsp|tablespoons?)\b", "tbsp"),
    (r"^(tsp|teaspoons?)\b", "tsp"),
    (r"^fl oz\b", "floz"),
    (r"^(extra large|jumbo)\b", "xlarge"),
    (r"^large\b", "large"),
    (r"^medium\b", "medium"),
    (r"^small\b", "small"),
    (r"^cloves?\b", "clove"),
    (r"^slices?\b", "slice"),
    (r"^sticks?\b", "stick"),
    (r"^pats?\b", "pat"),
    (r"^dash\b", "dash"),
    (r"^pinch\b", "pinch"),
    (r"^cans?\b", "can"),
    (r"^(package|pkg)\b", "package"),
    (r"^heads?\b", "head"),
    (r"^sprigs?\b", "sprig"),
    (r"^(leaf|leaves)\b", "leaf"),
    (r"^(each|whole|item|fruit)\b", "each"),
    (r"^nlea serving\b", "serving"),
    (r"^(piece|pieces)\b", "piece"),
    (r"^(stalk|stalks)\b", "stalk"),
    (r"^(bunch)\b", "bunch"),
    (r"^(breast|thigh|fillet|filet|chop|link|strip)\b", "each"),
    (r"^(pepper|onion|banana|lemon|lime|carrot|potato|tomato|egg|avocado|apple|orange)\b", "each"),
]


def rows(d, name):
    with open(os.path.join(d, name), encoding="utf-8") as f:
        yield from csv.DictReader(f)


def portion_key(text):
    t = text.strip().lower()
    for pattern, key in UNIT_WORDS:
        if re.match(pattern, t):
            return key
    return None


def clean(s):
    return s.replace("\t", " ").replace("\n", " ").strip()


def main(src):
    categories = {r["id"]: r["description"] for r in rows(src, "food_category.csv")}
    units = {r["id"]: r["name"] for r in rows(src, "measure_unit.csv")}
    foods = {}
    for r in rows(src, "food.csv"):
        cat = categories.get(r["food_category_id"], "")
        if cat in EXCLUDED_CATEGORIES:
            continue
        foods[r["fdc_id"]] = {"description": r["description"], "category": cat}

    wanted = dict(NUTRIENTS)
    values = defaultdict(dict)
    for r in rows(src, "food_nutrient.csv"):
        if r["fdc_id"] in foods and r["nutrient_id"] in wanted:
            values[r["fdc_id"]][wanted[r["nutrient_id"]]] = r["amount"]

    portions = defaultdict(dict)
    for r in rows(src, "food_portion.csv"):
        fid = r["fdc_id"]
        if fid not in foods:
            continue
        try:
            amount = float(r["amount"] or 1) or 1.0
            grams = float(r["gram_weight"])
        except ValueError:
            continue
        unit = units.get(r["measure_unit_id"], "")
        wording = " ".join(x for x in [unit if unit not in ("undetermined", "") else "", r["modifier"] or r["portion_description"]] if x).strip()
        key = portion_key(wording)
        if key and key not in portions[fid] and grams > 0:
            label = f'{r["amount"]} {wording} = {r["gram_weight"]} g'
            portions[fid][key] = (grams / amount, clean(label))

    os.makedirs(OUT_DIR, exist_ok=True)
    cols = [c for _, c in NUTRIENTS]
    with open(os.path.join(OUT_DIR, "foods.tsv"), "w", encoding="utf-8") as out:
        for fid in sorted(foods, key=int):
            f = foods[fid]
            p = ";".join(f"{k}|{g:.4g}|{label.replace(';', ',').replace('|', '/')}" for k, (g, label) in portions[fid].items())
            out.write("\t".join([fid, clean(f["description"]), f["category"]] + [values[fid].get(c, "") for c in cols] + [p]) + "\n")

    by_description = {f["description"]: fid for fid, f in foods.items()}
    resolved, missing = [], []
    with open(ALIASES, encoding="utf-8") as f:
        for line in f:
            line = line.rstrip("\n")
            if not line or line.startswith("#"):
                continue
            name, desc = line.split("\t")
            fid = by_description.get(desc)
            if fid is None:
                missing.append((name, desc))
            else:
                resolved.append((name, fid))
    if missing:
        print("These alias descriptions don't exist in SR Legacy:", file=sys.stderr)
        for name, desc in missing:
            words = [w for w in re.split(r"\W+", desc.lower()) if len(w) > 2][:3]
            hints = [d for d in by_description if all(w in d.lower() for w in words[:2])][:4]
            print(f"  {name!r}: {desc!r}\n     maybe: {hints}", file=sys.stderr)
        sys.exit(1)
    with open(os.path.join(OUT_DIR, "aliases.tsv"), "w", encoding="utf-8") as out:
        for name, fid in resolved:
            out.write(f"{name}\t{fid}\n")
    print(f"{len(foods)} foods, {sum(len(p) for p in portions.values())} portions, {len(resolved)} aliases")


if __name__ == "__main__":
    main(sys.argv[1])
