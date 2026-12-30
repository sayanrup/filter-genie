import { aggregate, type DimensionValue, type KeywordSource } from "./data";
import type { Evidence, FilterRow } from "./filter-gen";
import { BRAND_ISQ } from "./search-brands";
import { holdsSize, isTemperatureName, parseQuantity, parseTemperature } from "./quantity";
import { levelFor, topValues, type ValueConfidence, type ValueLevel } from "./value-confidence";
import { coversAmount, spread } from "./value-lists";

/*
 * The keyword share of every value, counted from the searches themselves once the lists are final. The steps that
 * write a list again (skills 15 to 19) match searches to its values too, but miss some: "8 x 8" for "8 x 8 ft",
 * "4" for "Four Door". Brand has a count of its own (search-brands.ts).
 */

const norm = (s: string | null | undefined) =>
  (s ?? "")
    .toLowerCase()
    .replace(/aluminum/g, "aluminium")
    // The point of a figure stays: 1.5 W is not 15 W.
    .replace(/(?!(?<=\d)\.\d)[^\p{L}\p{N}]/gu, "")
    .replace(/s$/, "");

/** Other spellings a value's evidence was added up from, as its `why` names them. */
export function spellings(v: Pick<ValueConfidence, "value" | "why">): Set<string> {
  const also = v.why.match(/also written: ([^·]+)/)?.[1]?.split(", ") ?? [];
  const merged = [...v.why.matchAll(/counted with "([^"]+)"/g)].map((m) => m[1]!);
  // "… · with MS, GI": values the word check joined into this one.
  const joined = [...v.why.matchAll(/(?:^| · )with ([^·]+)/g)].flatMap((m) =>
    m[1]!.trim().split(", "),
  );
  return new Set([v.value, ...also, ...merged, ...joined].map(norm));
}

const COUNTS: [RegExp, string][] = [
  [/\b(single|one)\b/gi, "1"],
  [/\b(double|two)\b/gi, "2"],
  [/\b(triple|three)\b/gi, "3"],
  [/\bfour\b/gi, "4"],
];
/** "Four Door" is "4 Doors", "3 Phase" is "Three Phase". */
const words = (s: string) =>
  COUNTS.reduce((t, [re, n]) => t.replace(re, n), s)
    .toLowerCase()
    .replace(/aluminum/g, "aluminium")
    .replace(/\bseater/g, "seat")
    .split(/[^\p{L}\p{N}.]+/u)
    .filter(Boolean)
    .map((w) => (w.length > 3 ? w.replace(/s$/, "") : w));

type Said = Pick<ValueConfidence, "value" | "why">;

/** The same words, with or without the ISQ's own: "Flat" is "Flat Roof" under Roof Type. */
function sameWords(isq: string, v: Said, listed: string): boolean {
  if (spellings(v).has(norm(listed))) return true;
  const own = new Set(words(isq));
  const key = (s: string) => {
    const said = words(s).filter((w) => !own.has(w));
    // The order of figures counts: "4 x 6 ft" is not "6 x 4 ft".
    return (/\d/.test(s) && said.length > 2 ? said : [...new Set(said)].sort()).join(" ");
  };
  return key(v.value) !== "" && key(v.value) === key(listed);
}

/** Whether what an input lists, or a search names, is this value: the same words, or an amount or size it covers. */
export function saysValue(isq: string, v: Said, listed: string): boolean {
  if (sameWords(isq, v, listed)) return true;
  if (isTemperatureName(isq)) {
    const [a, b] = [parseTemperature(v.value), parseTemperature(listed)];
    return Boolean(a && b && a.range === b.range && String(a.nums) === String(b.nums));
  }
  return coversAmount(v.value, listed) || holdsSize(v.value, listed);
}

const isSize = (s: string) => parseQuantity(s)?.kind === "dims";
/** Dimensions of searches that are never about a size. */
const NOT_A_SIZE = /\b(price|location|brand)\b/i;
const ISQ = "\u0000isq";
const OTHER = "\u0000other ";

type Shares = NonNullable<ValueConfidence["keyword_shares"]>;
const sharesOf = (by: DimensionValue["bySource"]): Shares =>
  Object.fromEntries(
    Object.entries(by).flatMap(([src, b]) =>
      b?.share ? [[src as KeywordSource, { share: b.share, demand: b.demand }]] : [],
    ),
  );
const highest = (s: Shares) => Math.max(...Object.values(s).map((x) => x.share));

/**
 * The share (%) of the searches about an ISQ that name each of its values, per keyword file. The searches about it are
 * those labelled with its dimension and, for an ISQ of sizes, every search that gives a size: "4x4x7 feet" may have been
 * labelled as a height. A search counts for one value: the one that says it word for word, else the narrowest that
 * covers it, or of two the one on the most products.
 */
export function searchShares(
  f: FilterRow,
  vc: ValueConfidence[],
  ev: Pick<Evidence, "tables" | "labels">,
): Map<string, Shares> {
  const isBrand = Boolean(f.brand_list);
  const sizes = !isBrand && vc.some((v) => isSize(v.value));
  const linked = norm(f.linked_dimension);
  const wide = new Map(vc.map((v) => [v.value, spread(v.value)]));
  const byProducts = [...vc].sort((a, b) => (b.listings ?? 0) - (a.listings ?? 0));
  const inOrder = [...byProducts].sort((a, b) =>
    wide.get(a.value) === wide.get(b.value) ? 0 : wide.get(a.value)! - wide.get(b.value)!,
  );
  let found = false;
  const labels = ev.labels.map((l) => {
    const about =
      (linked && norm(l.dimension) === linked) ||
      (isBrand && BRAND_ISQ.test(l.dimension.trim())) ||
      (sizes && isSize(l.value) && !NOT_A_SIZE.test(l.dimension));
    if (!about) return l;
    // A brand's spellings are all named in its evidence (search-brands.ts).
    const v = isBrand
      ? vc.find((x) => spellings(x).has(norm(l.value)))
      : (byProducts.find((x) => sameWords(f.name, x, l.value)) ??
        inOrder.find((x) => saysValue(f.name, x, l.value)));
    found ||= Boolean(v);
    return { ...l, dimension: ISQ, value: v ? v.value : OTHER + l.value };
  });
  const out = new Map<string, Shares>();
  if (!found) return out;
  const dim = aggregate(ev.tables, labels).dimensions.find((d) => d.name === ISQ);
  for (const x of dim?.values ?? []) {
    if (x.value.startsWith(OTHER)) continue;
    const shares = sharesOf(x.bySource);
    if (Object.keys(shares).length) out.set(x.value, shares);
  }
  return out;
}

const RANK: Record<ValueLevel, number> = { High: 0, Medium: 1, Low: 2 };
const better = (a: ValueLevel, b: ValueLevel) => (RANK[a] <= RANK[b] ? a : b);
const DEMAND = /^[\d.]+% of the keyword demand/;

/** The level a value has with another keyword share: by its numbers, keeping what it was raised by. */
function levelWith(v: ValueConfidence, demand_pct: number | null, products: boolean): ValueLevel {
  // On no product it is Low, whatever its searches.
  if (v.set_by_hand || (products && !v.listings)) return v.level;
  const by = (share: number | null) => levelFor(share, v.fill_pct ?? null, v.listings ?? 0);
  const now = by(demand_pct);
  if (v.level === by(v.demand_pct ?? null)) return now;
  if (v.lifted) return now === "Low" ? "Medium" : "High";
  return better(now, v.level);
}

/** A value with its share in each file; the higher one reads as the share it is judged by, to the decimal. */
function withShares(v: ValueConfidence, shares: Shares | undefined): ValueConfidence {
  const { keyword_shares: _, ...rest } = v;
  if (!shares) return rest;
  const top = highest(shares);
  const near = v.demand_pct && Math.abs(v.demand_pct - top) < 0.25 ? v.demand_pct : top;
  return {
    ...rest,
    keyword_shares: Object.fromEntries(
      Object.entries(shares).map(([src, x]) => [src, x.share === top ? { ...x, share: near } : x]),
    ),
  };
}

/** The searches the model gave a value by meaning: those of its dimension that hold the share it was given. */
function matchedByMeaning(f: FilterRow, share: number, ev: Pick<Evidence, "aggregation">) {
  const by = ev.aggregation?.dimensions
    .find((d) => norm(d.name) === norm(f.linked_dimension))
    ?.values.find((x) => Object.values(x.bySource).some((b) => b?.share === share))?.bySource;
  return by && sharesOf(by);
}

/**
 * Puts the counted shares on every value, in place, and what follows from them: its evidence, its level and which
 * values an ISQ shows. A value in words that no search names word for word keeps the share the model matched by meaning
 * ("Steel" with "MS"); a figure is only what is written. Returns a line per value whose share changed.
 */
export function countSearches(
  filters: FilterRow[],
  ev: Pick<Evidence, "tables" | "labels" | "aggregation" | "listing">,
): string[] {
  const notes: string[] = [];
  if (!ev.tables.length) return notes;
  const products = Boolean(ev.listing?.count);
  for (const f of filters) {
    if (!f.value_confidence?.length) continue;
    const isBrand = Boolean(f.brand_list) || BRAND_ISQ.test(f.name.trim());
    const shares = searchShares(f, f.value_confidence, ev);
    let changed = false;
    const counted = f.value_confidence.map((had) => {
      const mine = shares.get(had.value);
      const was = had.demand_pct || null;
      const v = withShares(had, mine ?? (was ? matchedByMeaning(f, was, ev) : undefined));
      if (isBrand) return v;
      const now = mine ? highest(mine) : /\d/.test(v.value) ? null : was;
      // The same share, added up from rounded parts.
      if (now === was || (now && was && Math.abs(now - was) < 0.25)) return v;
      changed = true;
      if (!now) delete v.keyword_shares;
      const level = levelWith(v, now, products);
      notes.push(
        `${f.name} "${v.value}": keyword share ${was ?? "none"} → ${now ?? "none"}${level === v.level ? "" : `, ${v.level} → ${level}`}`,
      );
      const said = v.why
        .split(" · ")
        .filter((t) => !DEMAND.test(t) && !t.startsWith("Not seen in"));
      const why = [...(now ? [`${now}% of the keyword demand`] : []), ...said].join(" · ");
      return { ...v, demand_pct: now, level, why };
    });
    f.value_confidence = counted;
    if (changed && f.selected) f.selected_values = topValues(f, counted);
  }
  return notes;
}
