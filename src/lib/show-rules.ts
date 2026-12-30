import type { DocMcat } from "./category-doc";
import type { FilterRow } from "./filter-gen";
import { listsFor } from "./input-usage";
import { BRAND_ISQ } from "./search-brands";
import { saysValue } from "./search-share";
import { MIN_VALUES, nameFits, valueKey } from "./select-isqs";
import { HIGH_MIN_LISTINGS, topValues, type ValueConfidence } from "./value-confidence";

/*
 * The last rules before an MCAT's ISQs are shown, on its final values and their final counts. In code only.
 *   1. A value that both the buyer ISQ (input 4) and the product JSON (input 5) have is High, from 1 product up. Any
 *      other value needs more than 1 product to be High.
 *   2. A value in words shown under two ISQs stays under the one whose name says it ("Powder Coated" under Coating,
 *      "Fully Automatic" under Automation Grade), else the one where more products or searches have it.
 *   3. A Tier 1 ISQ shows no Low value. They stay on it, not shown; with fewer than 2 others it isn't shown at all.
 *   4. An ISQ with one value on nearly every product, and next to nothing on the others, isn't shown: picking that
 *      value changes nothing, and the others lead to almost no products.
 * A value on no product is Low (value-confidence.ts); a Tier 2 ISQ still shows it when there is room for it.
 * Brand has rules of its own (search-brands.ts) and is left as it is, and so is a value whose level was set by hand.
 */

/** One value on more than this share (%) of the products… */
export const ONE_SIDED_TOP = 80;
/** …and each of the others on about 5% of them, at most this share: the ISQ doesn't help a buyer choose. */
export const ONE_SIDED_REST = 6;

const isBrand = (f: FilterRow) => Boolean(f.brand_list) || BRAND_ISQ.test(f.name.trim());

/** Rule 1 for one value. */
function levelled(v: ValueConfidence, inBuyerIsq: boolean): ValueConfidence {
  const products = v.listings ?? 0;
  // On enough products and High already, or on none (Low): nothing to change.
  if (v.set_by_hand || !products || (v.level === "High" && products >= HIGH_MIN_LISTINGS)) return v;
  const said = (why: string) => [v.why, why].filter(Boolean).join(" · ");
  const on = `${products} product${products === 1 ? "" : "s"}`;
  if (inBuyerIsq)
    return { ...v, level: "High", why: said(`in the live ISQ (buyer form) and on ${on}, so High`) };
  if (v.level !== "High") return v;
  return { ...v, level: "Medium", why: said(`only on ${on}, so Medium`) };
}

/** The value that makes an ISQ one-sided (rule 4), or null. */
function oneSided(f: FilterRow): ValueConfidence | null {
  const by = new Map((f.value_confidence ?? []).map((v) => [v.value, v]));
  const [top, ...rest] = (f.selected_values ?? [])
    .flatMap((v) => by.get(v) ?? [])
    .sort((a, b) => (b.fill_pct ?? 0) - (a.fill_pct ?? 0));
  if (!top || (top.fill_pct ?? 0) <= ONE_SIDED_TOP) return null;
  return rest.every((v) => (v.fill_pct ?? 0) <= ONE_SIDED_REST) ? top : null;
}

/** Takes values off an ISQ; the next best ones move up into the places left. */
function without(f: FilterRow, gone: Set<string>) {
  f.values = f.values.filter((v) => !gone.has(v));
  f.value_confidence = (f.value_confidence ?? []).filter((v) => !gone.has(v.value));
  f.selected_values = (f.selected_values ?? []).filter((v) => !gone.has(v));
  f.selected_values = topValues(f, f.value_confidence);
}

/** Rule 2: later steps can write two different values the same way ("Brazing Torch" as "Brazing"). */
function onlyOnce(filters: FilterRow[]): string[] {
  const notes: string[] = [];
  const text = filters.filter((f) => f.selected && !f.unit && !isBrand(f));
  const share = (f: FilterRow, value: string) => {
    const v = f.value_confidence?.find((x) => x.value === value);
    return Math.max(v?.fill_pct ?? 0, v?.demand_pct ?? 0);
  };
  text.forEach((a, i) => {
    for (const b of text.slice(i + 1))
      for (const mine of [...(a.selected_values ?? [])]) {
        const twin = b.selected_values?.find((v) => valueKey(v) === valueKey(mine));
        if (!twin) continue;
        const fits = (f: FilterRow) => Number(nameFits(f.name, mine));
        const better = fits(b) - fits(a) || share(b, twin) - share(a, mine);
        const [keep, lose, value] = better > 0 ? [b, a, mine] : [a, b, twin];
        without(lose, new Set([value]));
        notes.push(
          `${value} was under both "${a.name}" and "${b.name}": kept under "${keep.name}".`,
        );
      }
  });
  return notes;
}

/** Rule 3: the Low values a Tier 1 ISQ was showing, now taken off what is shown. */
function hideLow(f: FilterRow): string[] {
  if (f.tier !== "Tier 1" || !f.selected || isBrand(f)) return [];
  const low = new Set(
    (f.value_confidence ?? [])
      .filter((v) => v.level === "Low" && !v.set_by_hand)
      .map((v) => v.value),
  );
  const gone = (f.selected_values ?? []).filter((v) => low.has(v));
  if (gone.length) f.selected_values = f.selected_values!.filter((v) => !low.has(v));
  return gone;
}

/**
 * Applies the rules above to an MCAT's filters, in place, and says what changed. Only for an MCAT with products:
 * without them a value's products are unknown, not none.
 */
export function applyShowRules(
  filters: FilterRow[],
  given: { products: number; live: DocMcat | null },
): string[] {
  const notes: string[] = [];
  if (!given.products) return notes;
  for (const f of filters) {
    if (!f.value_confidence?.length || isBrand(f)) continue;
    const lists = listsFor(f, given.live);
    f.value_confidence = f.value_confidence.map((v) =>
      levelled(
        v,
        lists.some((q) => q.values.some((x) => saysValue(f.name, v, x))),
      ),
    );
    // A value that is High now is shown, before the Medium and Low ones.
    if (f.selected) f.selected_values = topValues(f, f.value_confidence);
  }
  notes.push(...onlyOnce(filters));
  for (const f of filters) {
    if (!f.selected || isBrand(f)) continue;
    const low = hideLow(f);
    if (low.length) notes.push(`"${f.name}": Low, so not shown in Tier 1: ${low.join(", ")}.`);
    const n = f.selected_values?.length ?? 0;
    const top = n < MIN_VALUES ? null : oneSided(f);
    if (n >= MIN_VALUES && !top) continue;
    f.select_note = top
      ? `${top.value} is on ${top.fill_pct}% of the products and every other value on ${ONE_SIDED_REST}% or less, so it doesn't help a buyer choose`
      : `Only ${n} value${n === 1 ? "" : "s"} left to show (needs at least ${MIN_VALUES})${low.length ? `: the others are Low, which Tier 1 doesn't show` : ""}`;
    f.selected = false;
    // isShown goes by the shown values, so none may stay.
    f.selected_values = [];
    notes.push(`"${f.name}": not shown. ${f.select_note}.`);
  }
  return notes;
}
