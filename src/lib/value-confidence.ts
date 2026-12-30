import type { DimensionStats, KeywordSource } from "./data";
import type { Evidence, FilterRow } from "./filter-gen";
import type { InputKey } from "./input-usage";
import { inNumberOrder } from "./quantity";

export type ValueLevel = "High" | "Medium" | "Low";

export interface ValueConfidence {
  value: string;
  level: ValueLevel;
  /** Plain-words evidence for a tooltip. */
  why: string;
  /**
   * Fill rate: % of the listings that fill the linked spec and carry this value (null: on no listing).
   * Orders values within a confidence level (rankValues). Absent on results saved before it was stored.
   */
  fill_pct?: number | null;
  /** How many listings carry it. */
  listings?: number;
  /** % of the linked keyword dimension's demand this value holds (null: not in the keywords). */
  demand_pct?: number | null;
  /**
   * The same share in each keyword file (search-share.ts), with its demand: Google clicks, internal page views.
   * `demand_pct` is the higher one. A file with no search for the value is left out.
   */
  keyword_shares?: Partial<Record<KeywordSource, { share: number; demand: number }>>;
  /** How many keyword searches that share stands for. Brand values only (search-brands.ts). */
  searches?: number;
  /**
   * Where the value came from (skill 15): the filter's own values ("data"), a listing value added because the
   * ISQ was thin ("listing"), the category document ("doc"), or the live ISQ in input 4 ("live"), which a text
   * ISQ mixing figures with words takes its values from. A brand category of the search cloud is "search". Absent on results from before that step.
   */
  source?: "data" | "listing" | "doc" | "live" | "search";
  /** The category document lists this value, which raised its level by one. */
  lifted?: boolean;
  /** Checked against the category document (skill 15): true when it lists this value. */
  in_doc?: boolean;
  /** The live ISQ (input 4, the buyer form) lists this value under the same ISQ, and it is on a product. */
  in_live?: boolean;
  /** A size counted on products by its length and width, where one side gives no height (holdsSize). */
  by_size?: boolean;
  /** Its level was set by hand (value-overrides.ts), not by the rules. */
  set_by_hand?: boolean;
  /** The inputs this value came from (input-usage.ts); empty when only the model suggested it. */
  inputs?: InputKey[];
}

/**
 * The confidence of a value as shown next to it: the one stored on the filter when the run made it
 * (so saved results keep it), else computed from the evidence for results saved before it was stored.
 */
export function confidenceOf(
  filter: FilterRow,
  evidence: Pick<Evidence, "aggregation" | "listing">,
): ValueConfidence[] | null {
  if (filter.value_confidence) return filter.value_confidence;
  const vc = valueConfidence(filter, evidence);
  return vc && evidence.listing?.count ? vc.map(lowIfUnlisted) : vc;
}

/** "House (High), Toilet (Medium)": values with their confidence, for exports. */
export function valuesWithConfidence(filter: FilterRow): string[] {
  const byValue = new Map((filter.value_confidence ?? []).map((v) => [v.value, v.level]));
  // The Brand list has an order of its own: the search cloud's brands first, whatever their level.
  const ordered = filter.brand_list
    ? (filter.values ?? [])
    : numbersInOrder(rankValues(filter.values ?? [], filter.value_confidence));
  return ordered.map((v) => (byValue.has(v) ? `${v} (${byValue.get(v)})` : v));
}

/** Reverse of valuesWithConfidence(): "House (High)" → value "House", level "High". */
export function splitValueLevel(text: string): { value: string; level: ValueLevel | null } {
  const m = text.match(/^(.*\S)\s*\((High|Medium|Low)\)$/);
  return m ? { value: m[1]!, level: m[2] as ValueLevel } : { value: text, level: null };
}

/** A value holding at least this share (%) of the demand or listings is a clear leader. */
export const HIGH_AT = 20;
/** …and at least this share is a real but smaller option; below it, or unseen, is Low. */
export const MEDIUM_AT = 5;

/**
 * Products a value must be on to be High: on an MCAT with 3 listings, a value one seller typed is 33% of them, which
 * is one seller's wording, not a leader. Below this it is at most Medium, still a real option, unless the buyer ISQ
 * lists it too (show-rules.ts).
 */
export const HIGH_MIN_LISTINGS = 2;

/** An ISQ, Brand too, shows at most this many values (topValues). */
export const MAX_SHOWN_VALUES = 6;

export const VALUE_CONFIDENCE_RULE = `Value confidence: High = the value holds ≥ ${HIGH_AT}% of the keyword demand, or of the listings that fill this spec and is on more than ${HIGH_MIN_LISTINGS - 1} product; or the buyer ISQ (input 4) and the product JSON (input 5) both have it, on 1 product or more · Medium = ≥ ${MEDIUM_AT}% · Low = less than that, or not seen in your data (suggested by the model) · always Low when no product has it (0% fill rate). Shown: the top ${MAX_SHOWN_VALUES}, High first, then Medium, each by fill rate, then by keyword share. Numbers are then listed from smallest to largest.`;

// Letters and digits of any script.
const norm = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
const stem = (s: string) => norm(s).replace(/s$/, "");

/**
 * The data entries that are this value: equal ignoring case, punctuation and a plural "s". Loose
 * "contains" matching is deliberately not used, so "Site Office" never borrows the numbers of "Office".
 */
function matches<T>(items: T[], name: (t: T) => string, value: string): T[] {
  const v = stem(value);
  return v ? items.filter((t) => stem(name(t)) === v) : [];
}

const level = (share: number): ValueLevel =>
  share >= HIGH_AT ? "High" : share >= MEDIUM_AT ? "Medium" : "Low";

/**
 * The level a value's numbers give it (VALUE_CONFIDENCE_RULE): its share of the keyword demand as it is, its
 * share of the listings only when it is on enough of them. Every step that levels a value uses this.
 */
export function levelFor(
  demandPct: number | null,
  fillPct: number | null,
  listings: number,
): ValueLevel {
  const byFill = level(fillPct ?? 0);
  const fromListings = byFill === "High" && listings < HIGH_MIN_LISTINGS ? "Medium" : byFill;
  const fromDemand = level(demandPct ?? 0);
  return LEVEL_RANK[fromDemand] <= LEVEL_RANK[fromListings] ? fromDemand : fromListings;
}

/**
 * A High / Medium / Low tag for each value of a filter, from how much of the keyword demand and of
 * the listings that value actually holds. Returns null when the filter has no linked keyword
 * dimension or listing spec (nothing to measure against), e.g. a filter from context alone or a
 * saved result that doesn't carry its evidence.
 */
export function valueConfidence(
  filter: FilterRow,
  evidence: Pick<Evidence, "aggregation" | "listing">,
): ValueConfidence[] | null {
  const dim = filter.linked_dimension
    ? evidence.aggregation?.dimensions.find((d) => norm(d.name) === norm(filter.linked_dimension!))
    : undefined;
  const spec = filter.linked_listing_spec
    ? evidence.listing?.fields.find((f) => norm(f.key) === norm(filter.linked_listing_spec!))
    : undefined;
  if (!dim && !spec) return null;

  const specs = spec ? [{ key: spec.key, filled: spec.filled, values: spec.top }] : [];
  return (
    (filter.values ?? [])
      // "Other" is a catch-all bucket, not a value anyone measures.
      .filter((v) => v.trim() && norm(v) !== "other")
      .map((value) => {
        const s = scoreValue(value, dim, specs);
        return withData(s);
      })
  );
}

/** A listing spec as scoreValue() reads it: its name, how many listings fill it, and its values with counts. */
export interface SpecValues {
  key: string;
  filled: number;
  values: [string, number][];
}

/**
 * One value's confidence by the rule above, plus the share it was judged on (for ranking candidates).
 * `specs` can hold more than one listing spec: a category manager's value is also looked up under the
 * spec named like the manager's ISQ (skill 15).
 */
export function scoreValue(
  value: string,
  dim: DimensionStats | undefined,
  specs: SpecValues[],
): ValueConfidence & { share: number } {
  const parts: string[] = [];
  let best = 0;
  let top: ValueLevel = "Low";
  const raise = (l: ValueLevel) => {
    if (LEVEL_RANK[l] < LEVEL_RANK[top]) top = l;
  };
  let demandPct: number | null = null;
  let fillPct: number | null = null;
  let listings = 0;

  const dvs = dim ? matches(dim.values, (d) => d.value, value) : [];
  if (dim && dvs.length) {
    const share = Math.max(
      0,
      ...dvs.flatMap((d) => Object.values(d.bySource).map((b) => b?.share ?? 0)),
    );
    best = Math.max(best, share);
    raise(level(share));
    demandPct = share;
    parts.push(`${share}% of the keyword demand for ${dim.name}`);
  }

  for (const spec of specs) {
    const lv = matches(spec.values, ([v]) => v, value);
    if (!lv.length) continue;
    const count = lv.reduce((s, [, n]) => s + n, 0);
    const share = spec.filled ? Math.round((count / spec.filled) * 1000) / 10 : 0;
    best = Math.max(best, share);
    raise(levelFor(null, share, count));
    if (fillPct === null || share > fillPct) {
      fillPct = share;
      listings = count;
    }
    parts.push(`${share}% of the listings that fill ${spec.key} (${count})`);
  }

  const data = { fill_pct: fillPct, listings, demand_pct: demandPct };
  if (!parts.length)
    return {
      value,
      level: "Low",
      why: "Not seen in the keyword or listing data",
      share: 0,
      ...data,
    };
  return { value, level: top, why: parts.join(" · "), share: best, ...data };
}

/** A scored value as stored on a filter: its confidence and the numbers behind it, without the ranking share. */
export function withData(s: ValueConfidence): ValueConfidence {
  return {
    value: s.value,
    level: s.level,
    why: s.why,
    fill_pct: s.fill_pct ?? null,
    listings: s.listings ?? 0,
    demand_pct: s.demand_pct ?? null,
  };
}

const LEVEL_RANK: Record<ValueLevel, number> = { High: 0, Medium: 1, Low: 2 };

export const ON_NO_PRODUCT = "on no product (0% fill rate), so Low";

/** A value on none of the products is Low, whatever its keyword demand or the lists that name it. */
function lowIfUnlisted(v: ValueConfidence): ValueConfidence {
  if (v.level === "Low" || (v.listings ?? 0) > 0 || (v.fill_pct ?? 0) > 0) return v;
  return { ...v, level: "Low", why: [v.why, ON_NO_PRODUCT].filter(Boolean).join(" · ") };
}

/**
 * The listings of an ISQ's product spec that carry a value: how many, and their share (%) of those that fill it.
 * `size`: the value is a size, compared on length and width where one side gives no height (holdsSize).
 */
export type CountOnProducts = (
  f: FilterRow,
  value: string,
) => { listings: number; fill_pct: number; spec: string; size?: boolean } | null;

/**
 * A value no product has word for word may be on one in another unit or a fuller name: counted there, if so. A size is
 * counted again even when some products have it word for word, and gets the level its products give it, never a lower one.
 */
function counted(v: ValueConfidence, f: FilterRow, count: CountOnProducts): ValueConfidence {
  const had = v.listings ?? 0;
  const on = count(f, v.value);
  if (!on || (on.size ? on.listings <= had : had > 0)) return v;
  if (on.size) {
    const now = levelFor(v.demand_pct ?? null, on.fill_pct, on.listings);
    // What was said about its products before, or their absence, no longer holds.
    const said = v.why
      .split(" · ")
      .filter((t) => !/^Not seen in|of the listings that fill |^on no product/.test(t));
    return {
      ...v,
      level: LEVEL_RANK[now] < LEVEL_RANK[v.level] ? now : v.level,
      listings: on.listings,
      fill_pct: on.fill_pct,
      by_size: true,
      why: [
        ...said,
        `${on.fill_pct}% of the listings that fill ${on.spec} (${on.listings}), by length and width where no height is given`,
      ].join(" · "),
    };
  }
  const why = `${on.fill_pct}% of the listings that fill ${on.spec} (${on.listings}), in another unit or a fuller name`;
  const said = v.why === "Not seen in the keyword or listing data" ? "" : v.why;
  return {
    ...v,
    listings: on.listings,
    fill_pct: on.fill_pct,
    why: [said, why].filter(Boolean).join(" · "),
  };
}

/**
 * Applies that to every ISQ of an MCAT, Brand too, in place. Only for an MCAT with products: without them the fill
 * rate is unknown, not zero. It changes levels and removes no value. A list that was in order of level is put in order
 * again; one with an order of its own (sizes, the live ISQ's) keeps it.
 */
export function lowerUnlisted(
  filters: FilterRow[],
  products: number,
  count: CountOnProducts = () => null,
): void {
  if (!products) return;
  for (const f of filters) {
    if (!f.value_confidence) continue;
    const rank = (vc: ValueConfidence[]) => {
      const by = new Map(vc.map((v) => [v.value, LEVEL_RANK[v.level]]));
      return (value: string) => by.get(value) ?? 3;
    };
    const was = rank(f.value_confidence);
    const lowered = f.value_confidence.map((v) => lowIfUnlisted(counted(v, f, count)));
    const now = rank(lowered);
    const again = (values: string[]) =>
      !f.brand_list && !f.unit && values.every((v, i) => !i || was(values[i - 1]!) <= was(v))
        ? [...values].sort((a, b) => now(a) - now(b))
        : values;
    f.value_confidence = lowered;
    f.values = again(f.values);
  }
}
const isOther = (v: string) => /^other\b/i.test(v.trim());

/**
 * A filter's values in rank order: by confidence (High, Medium, Low), then by fill rate (share of the listings
 * that fill the spec), then by keyword demand share, then in the order they came in. Values with no confidence
 * come after the measured ones and "Other" goes last. The table and the JSON export both use this order.
 */
export function rankValues(values: string[], vc: ValueConfidence[] | null | undefined): string[] {
  const by = new Map((vc ?? []).map((c) => [c.value, c]));
  const key = (v: string) => {
    const c = by.get(v);
    return {
      group: isOther(v) ? 4 : c ? LEVEL_RANK[c.level] : 3,
      fill: c?.fill_pct ?? -1,
      demand: c?.demand_pct ?? -1,
    };
  };
  return values
    .map((v, i) => ({ v, i, k: key(v) }))
    .sort(
      (a, b) =>
        a.k.group - b.k.group || b.k.fill - a.k.fill || b.k.demand - a.k.demand || a.i - b.i,
    )
    .map((x) => x.v);
}

/** Values with numbers from smallest to largest, then the rest (inNumberOrder); as given when no two compare. */
export const numbersInOrder = (values: string[]): string[] => inNumberOrder(values) ?? values;

/**
 * The values an ISQ shows, at most MAX_SHOWN_VALUES: the High ones first, then the Medium ones, each level by fill
 * rate and, where that is the same, by keyword share (rankValues). A Low value takes a place that is left only when
 * the select step had picked it: the other Low ones are one seller's wording. The values picked that way are then
 * listed from smallest to largest when they are numbers, whatever their level; Brand is never sorted.
 */
export function topValues(
  f: Pick<FilterRow, "values" | "selected_values" | "brand_list">,
  vc: ValueConfidence[] | null | undefined,
): string[] {
  const level = new Map((vc ?? []).map((v) => [v.value, v.level]));
  const picked = f.selected_values && new Set(f.selected_values);
  const open = (f.values ?? []).filter(
    (v) => !picked || picked.has(v) || level.get(v) === "High" || level.get(v) === "Medium",
  );
  const top = rankValues(open, vc).slice(0, MAX_SHOWN_VALUES);
  return f.brand_list ? top : numbersInOrder(top);
}
