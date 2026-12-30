import type { DocMcat } from "./category-doc";
import type { Evidence, FilterRow } from "./filter-gen";
import type { ContextFiles } from "./mcat-context";
import { saysBoth } from "./same-value";
import { HIGH_AT, MEDIUM_AT, type ValueConfidence, type ValueLevel } from "./value-confidence";

/*
 * Brand categories from the MCAT Search Cloud (skill 15). Its "Searchable" table lists the categories a buyer can
 * move to from this one; those reached by "Apply Brand: X" are brands of this category. They go first in the Brand
 * filter, in the table's order. The brands every other input names (the filter's own values, the keywords, the
 * listings, the live ISQ and the spec audit) follow, one spelling per brand.
 */

export const SEARCH_CLOUD_FILE = "search_cloud_related_duplicate_context.md";

export interface BrandCategory {
  brand: string;
  mcat_name: string;
  mcat_id: string;
  /** Its row in the Searchable table: 1 is where a buyer is most likely to go. */
  rank: number;
}

export function parseBrandCategories(markdown: string): BrandCategory[] {
  const text = markdown.replace(/\r/g, "").split(/^## Related\b/m)[0]!;
  const table = text.split(/^## Searchable\b.*$/m)[1]?.split(/^### /m)[0] ?? "";

  // The table has the categories and their rank; each one's edge says the filter that leads there.
  const brandsOf = new Map<string, string[]>();
  for (const block of text.split(/^(?=#### )/m)) {
    const id = block.match(/^#### #\d*\s*.+?\((\d+)\)/)?.[1];
    const apply = block.match(/\*\*Root → Candidate:\*\*\s*(.+)/)?.[1];
    const brand = apply?.match(/Apply\s+Brand(?:\s+Name)?\s*:\s*([^;]+)/i)?.[1];
    if (id && brand)
      brandsOf.set(
        id,
        brand
          .split(",")
          .map((b) => b.replace(/[*_`]/g, "").trim())
          .filter(Boolean),
      );
  }

  const out: BrandCategory[] = [];
  for (const row of table.matchAll(/^\|\s*(\d+)\s*\|\s*(.+?)\s*\((\d+)\)\s*\|/gm)) {
    const [, rank, name, id] = row;
    for (const brand of brandsOf.get(id!) ?? [])
      out.push({ brand, mcat_name: name!, mcat_id: id!, rank: Number(rank) });
  }
  return out.sort((a, b) => a.rank - b.rank);
}

/** The brand categories in an MCAT's files; the file's name is written in more than one case. */
export function brandCategoriesOf(context: ContextFiles): BrandCategory[] {
  const data = context.files.find((f) => f.fileName.toLowerCase() === SEARCH_CLOUD_FILE)?.data;
  return typeof data === "string" ? parseBrandCategories(data) : [];
}

// ───────────────────────────── one spelling per brand ─────────────────────────────

/** Words a company adds after its brand's name ("Kores India Ltd", "Elgi Equipments"). */
const COMPANY_WORDS = new Set(
  (
    "and pvt private ltd limited llp inc co company corp corporation industry india enterprise group brand make " +
    "equipment electronic pneumatic machine system technology engineering international healthcare medical"
  ).split(" "),
);

const singular = (w: string) => (w.length > 3 ? w.replace(/ies$/, "y").replace(/(?<!s)s$/, "") : w);
const words = (s: string) =>
  s
    // "Dräger" is "Drager".
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .split(/[^a-z0-9]+/)
    .filter(Boolean)
    .map(singular)
    .map((w) => (w === "lakshmi" ? "laxmi" : w));

/**
 * What two spellings of one brand share: the name without case, punctuation, spaces, the company words after it
 * and the category's own words ("Godrej Currency Counting Machine" is "Godrej" under that MCAT).
 */
export function brandKey(value: string, mcat = ""): string {
  const own = new Set(words(mcat));
  const w = words(value);
  while (w.length > 1 && (COMPANY_WORDS.has(w[w.length - 1]!) || own.has(w[w.length - 1]!)))
    w.pop();
  return w.join("");
}

/** One letter added, dropped or changed. */
function oneLetterApart(a: string, b: string): boolean {
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  const rest = (s: string, skip: number) => s.slice(i + skip);
  return a.length === b.length
    ? rest(a, 1) === rest(b, 1)
    : a.length > b.length
      ? rest(a, 1) === rest(b, 0)
      : rest(a, 0) === rest(b, 1);
}

/** A misspelling of a brand category's name ("Gobblar"); only for long names, short ones differ by one letter. */
const misspells = (key: string, brand: string) =>
  brand.length >= 6 && key[0] === brand[0] && key !== brand && oneLetterApart(key, brand);

/**
 * A longer or shorter form of a brand category's name: it starts with the whole of it ("Crompton Greaves" for
 * "Crompton"), or is its first words ("Mitsubishi" for "Mitsubishi Electric"; not "Dr" for "Dr Trust").
 */
function sameStart(value: string, brand: string): boolean {
  const [a, b] = [words(value), words(brand)];
  const n = Math.min(a.length, b.length);
  if (!n || a.length === b.length || a.slice(0, n).some((w, i) => w !== b[i])) return false;
  return a.length > b.length || a.join("").length >= 4;
}

// ───────────────────────────── the Brand filter ─────────────────────────────

export const BRAND_ISQ = /^(product |preferred )?(brand|make|manufacturer)s?( name| preference)?$/i;
const LEVELS = ["High", "Medium", "Low"] as const;

/** Searches behind a brand's keyword share for that share alone to make it Medium: 100% can be a single search. */
export const STRONG_MIN_SEARCHES = 10;
/** Listings that make a brand more than one seller's word. */
export const BRAND_MIN_LISTINGS = 2;

export const BRAND_CONFIDENCE_RULE = `Brand: High = in the search cloud, the product JSON and the search keywords (Google or internal) · Medium = in two of: search cloud, product JSON, search keywords, live ISQ or spec audit; or ≥ ${HIGH_AT}% of the brand searches (on at least ${STRONG_MIN_SEARCHES}) · Low = in one of them only, or on no product (0% fill rate).`;

/** Which inputs name a brand. Google and internal keywords count as one, and so do the live ISQ and the spec audit. */
interface NamedIn {
  cloud: boolean;
  products: boolean;
  keywords: boolean;
  /** The live ISQ (input 4) or the spec audit (input 3). */
  lists: boolean;
}

/**
 * A brand's level: how many inputs agree on it. Only for Brand; other ISQs' values go by their coverage. On an MCAT
 * with products, a brand on none of them is Low, like any value (lowerUnlisted).
 */
function brandLevel(
  named: NamedIn,
  demand: number | null,
  searches: number,
  hasProducts: boolean,
): ValueLevel {
  if (hasProducts && !named.products) return "Low";
  if (named.cloud && named.products && named.keywords) return "High";
  const inputs = Object.values(named).filter(Boolean).length;
  const searched = (demand ?? 0) >= HIGH_AT && searches >= STRONG_MIN_SEARCHES;
  return inputs >= 2 || searched ? "Medium" : "Low";
}

/** A brand another input names, in that input's spelling. */
export interface OtherBrand extends ValueConfidence {
  from: "live" | "doc" | "keywords" | "listings";
}

/** What sellers and lists write in a brand field that is no brand; "Text" is the live ISQ's word for a typed answer. */
const NOT_A_BRAND =
  /^(n\s*\/?\s*a|nil|none|no|yes|any|all|others?|etc|generic|unbranded|non[- ]?branded|local|imported|indian|oem|custom\w*|standard|not .*|as per .*|for .*|any .*|all .*|made in .*|text)$/i;
const MAX_BRAND_WORDS = 4;

/**
 * Every brand the keywords, the listings, the live ISQs (input 4) and the spec audit (input 3) name. One input alone
 * is Low; `combined` gives the brand its level from all of them.
 */
export function otherBrands(
  ev: Pick<Evidence, "aggregation" | "listing">,
  live: DocMcat | null,
  doc: DocMcat | null,
): OtherBrand[] {
  const out: OtherBrand[] = [];
  const listed = (from: "live" | "doc", entry: DocMcat | null, why: string) => {
    for (const q of entry?.isqs ?? [])
      if (BRAND_ISQ.test(q.name.trim()))
        for (const value of q.values)
          out.push({ value, from, level: "Low", why, source: from, listings: 0 });
  };
  listed("live", live, "in the live ISQ (input 4)");
  listed("doc", doc, "in the spec audit (input 3)");
  for (const d of ev.aggregation?.dimensions ?? [])
    if (BRAND_ISQ.test(d.name.trim()))
      for (const v of d.values) {
        const most = Object.values(v.bySource).sort((a, b) => (b?.share ?? 0) - (a?.share ?? 0))[0];
        const demand = most?.share ?? 0;
        const searches = most?.demand ?? 0;
        out.push({
          value: v.value,
          from: "keywords",
          level: "Low",
          why: "",
          source: "data",
          listings: 0,
          demand_pct: demand,
          searches,
        });
      }
  // Sellers fill "Brand", "Make" or "Brand Name": one fill rate over all of them, so that the only listing with
  // a "Make" isn't 100%.
  const fields = (ev.listing?.fields ?? []).filter((f) => BRAND_ISQ.test(f.key.trim()));
  const filled = fields.reduce((n, f) => n + f.filled, 0);
  for (const f of fields)
    for (const [value, n] of f.all ?? f.top) {
      const fill = filled ? Math.round((n / filled) * 1000) / 10 : null;
      out.push({
        value,
        from: "listings",
        level: "Low",
        why: "",
        source: "listing",
        listings: n,
        fill_pct: fill,
      });
    }
  return out.filter(
    (b) =>
      b.value.trim() &&
      !NOT_A_BRAND.test(b.value.trim()) &&
      b.value.trim().split(/\s+/).length <= MAX_BRAND_WORDS + 2,
  );
}

/** "sailent Air compressor" → "Sailent": without the category's own words at the end. */
function brandLabel(value: string, mcat: string): string {
  const own = new Set(words(mcat));
  const parts = value.trim().split(/\s+/);
  while (parts.length > 1 && words(parts[parts.length - 1]!).every((w) => own.has(w))) parts.pop();
  const label = parts.join(" ");
  return label === label.toLowerCase() ? label.replace(/(^|\s)\S/g, (c) => c.toUpperCase()) : label;
}

/** The filter's own label, spaced as most sellers write it ("3M", not "3 M"). */
function spaced(label: string, others: OtherBrand[], mcat: string): string {
  const close = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");
  const said = new Map<string, { value: string; most: number; n: number }>();
  for (const o of others) {
    if (o.from !== "listings" || close(o.value) !== close(label)) continue;
    const key = o.value.trim().toLowerCase();
    const at = said.get(key) ?? { value: o.value.trim(), most: 0, n: 0 };
    const n = o.listings ?? 0;
    said.set(key, {
      value: n > at.most ? o.value.trim() : at.value,
      most: Math.max(n, at.most),
      n: at.n + n,
    });
  }
  const best = [...said.values()].sort((a, b) => b.n - a.n)[0];
  const own = said.get(label.trim().toLowerCase())?.n ?? 0;
  return best && best.n > own ? brandLabel(best.value, mcat) : label;
}

/** Every word is the category's or a company word: "Air Compressor" in a brand field names no brand. */
function namesNoBrand(value: string, mcat: string): boolean {
  const own = new Set(words(mcat));
  return words(value).every((w) => own.has(w) || COMPANY_WORDS.has(w));
}

const total = (
  list: ValueConfidence[],
  pick: (v: ValueConfidence) => number | null | undefined,
) => {
  const found = list.map(pick).filter((n): n is number => typeof n === "number");
  return found.length
    ? Math.min(100, Math.round(found.reduce((a, b) => a + b, 0) * 10) / 10)
    : null;
};
const larger = (a: number | null, b: number | null) =>
  a === null ? b : b === null ? a : Math.max(a, b);

/**
 * One brand from all its spellings: the shares added together, and its level from the inputs that name it. The filter's own values
 * and the raw keyword and listing brands measure the same data, so one of the two sums counts, not both. A level
 * given earlier isn't kept: it doesn't say which inputs it stood on.
 */
function combined(
  value: string,
  own: ValueConfidence[],
  others: OtherBrand[],
  isq: string,
  hasProducts: boolean,
  cloud?: BrandCategory,
): ValueConfidence {
  const list = [...own, ...others];
  const demand = larger(
    total(own, (v) => v.demand_pct),
    total(others, (v) => v.demand_pct),
  );
  const count = (l: ValueConfidence[]) => l.reduce((n, v) => n + (v.listings ?? 0), 0);
  const listings = Math.max(count(own), count(others));
  // The raw listing brands have the right fill rate (all the brand fields); the filter's own, only its field.
  const fill = total(count(own) > count(others) ? own : others, (v) => v.fill_pct);
  const searches = others.reduce((n, v) => n + (v.searches ?? 0), 0);
  const lists = new Set(
    others.filter((o) => o.from === "live" || o.from === "doc").map((o) => o.why),
  );
  const named: NamedIn = {
    cloud: Boolean(cloud),
    products: listings > 0,
    keywords: demand !== null,
    lists:
      lists.size > 0 ||
      own.some((v) => v.source === "live" || v.source === "doc" || v.in_doc || v.lifted),
  };
  const evidence = [
    demand !== null
      ? `${demand}% of the keyword demand for ${isq} (${searches} search${searches === 1 ? "" : "es"})`
      : "",
    fill !== null ? `${fill}% of the listings that fill ${isq} (${listings})` : "",
    demand === null && fill === null && cloud ? "not seen in the keywords or listings" : "",
    ...lists,
  ].filter(Boolean);
  const also = [...new Set(list.map((v) => v.value).filter((v) => v !== value))];
  return {
    value,
    level: brandLevel(named, demand, searches, hasProducts),
    why: [
      cloud ? `brand category in the search cloud: ${cloud.mcat_name} (${cloud.mcat_id})` : "",
      ...(evidence.length ? evidence : [list[0]?.why ?? ""]),
      also.length ? `also written: ${also.join(", ")}` : "",
    ]
      .filter(Boolean)
      .join(" · "),
    fill_pct: fill,
    listings,
    demand_pct: demand,
    searches,
    source: cloud ? "search" : (own[0]?.source ?? others[0]?.source ?? "data"),
  };
}

/**
 * Builds the Brand filter's list: the brand categories first, then the brands the other inputs name, merged under
 * one spelling each. A brand from the other inputs is shown when it was shown before, or on more than one seller's
 * word (2 listings, real keyword demand, the live ISQ or the audit); the rest stay in `values`.
 * Each one's level comes from how many inputs name it (brandLevel) and doesn't decide whether it is shown.
 * With a brand category the filter is shown whatever its tier was, and is made when there is none (two brands or
 * more). Without one its tier decides, as for any ISQ.
 * Returns a note for the run, or null when there is nothing to do.
 */
export function applyBrandCategories(
  filters: FilterRow[],
  brands: BrandCategory[],
  mcat: string,
  others: OtherBrand[] = [],
  /** The MCAT has products, so a brand on none of them has a fill rate of zero, not an unknown one. */
  hasProducts = false,
): string | null {
  const top: { key: string; from: BrandCategory }[] = [];
  for (const b of brands) {
    const key = brandKey(b.brand, mcat);
    if (key && !top.some((t) => t.key === key)) top.push({ key, from: b });
  }
  const named = others.filter((o) => !namesNoBrand(o.value, mcat));
  const existing = filters.find((x) => BRAND_ISQ.test(x.name.trim()));
  if (!top.length && !(existing && named.length)) return null;

  const isq = existing?.name ?? "Brand";
  const known = new Map((existing?.value_confidence ?? []).map((v) => [v.value, v]));
  const own = (existing?.values ?? [])
    .filter((v) => !NOT_A_BRAND.test(v.trim()) && !namesNoBrand(v, mcat))
    .map(
      (value): ValueConfidence =>
        known.get(value) ?? { value, level: "Low", why: "from the Brand filter", source: "data" },
    );
  const shownBefore = new Set(existing?.selected_values ?? []);

  // Each value's brand: a brand category with the same name, else one it misspells or is another form of, else
  // its own name.
  // "Ingersoll Rand (IR)" says that "Ingersoll Rand" and "IR" are one brand.
  const short = new Map<string, string>();
  for (const v of [...own, ...named]) {
    const both = saysBoth(v.value);
    if (both) short.set(brandKey(both.short), brandKey(both.words, mcat));
  }
  const keyOf = (value: string) => {
    const said = brandKey(saysBoth(value)?.words ?? value, mcat);
    const key = short.get(said) || said || value;
    const hit = top.find((t) => t.key === key) ?? top.find((t) => misspells(key, t.key));
    if (hit) return hit.key;
    // Its longest match, and only when one brand category fits: "Eaton" and "Eaton Vickers" are two.
    const near = top.filter((t) => sameStart(value, t.from.brand));
    const longer = near.filter((t) => words(t.from.brand).length > words(value).length);
    if (near.length > 1 && longer.length) return key;
    return near.sort((a, b) => b.key.length - a.key.length)[0]?.key ?? key;
  };
  const groups = new Map<string, { own: ValueConfidence[]; others: OtherBrand[] }>();
  const groupOf = (value: string) => {
    const key = keyOf(value);
    if (!groups.has(key)) groups.set(key, { own: [], others: [] });
    return groups.get(key)!;
  };
  for (const v of own) groupOf(v.value).own.push(v);
  for (const v of named) groupOf(v.value).others.push(v);

  const first = top.map(({ key, from }): ValueConfidence => {
    const same = groups.get(key);
    groups.delete(key);
    return combined(from.brand, same?.own ?? [], same?.others ?? [], isq, hasProducts, from);
  });

  const share = (v: ValueConfidence) => Math.max(v.demand_pct ?? 0, v.fill_pct ?? 0);
  const rest = [...groups.values()]
    .map((g) => {
      const label = g.own[0]
        ? spaced(g.own[0].value, g.others, mcat)
        : brandLabel(g.others[0]!.value, mcat);
      const vc = combined(label, g.own, g.others, isq, hasProducts);
      const backed =
        ((vc.listings ?? 0) >= BRAND_MIN_LISTINGS && (vc.fill_pct ?? 0) >= MEDIUM_AT) ||
        (vc.demand_pct ?? 0) >= MEDIUM_AT ||
        g.others.some((o) => o.from === "live" || o.from === "doc");
      const shown = g.own.some((v) => shownBefore.has(v.value)) || backed;
      return { vc, shown, added: !g.own.length };
    })
    .sort(
      (a, b) =>
        Number(b.shown) - Number(a.shown) ||
        LEVELS.indexOf(a.vc.level) - LEVELS.indexOf(b.vc.level) ||
        share(b.vc) - share(a.vc),
    );
  const showing = [...first, ...rest.filter((r) => r.shown).map((r) => r.vc)];
  if (!existing && showing.length < 2) return null;

  const f: FilterRow = existing ?? {
    rank: filters.length + 1,
    tier: "Tier 1",
    name: "Brand",
    ui_pattern: "multi-select checkboxes",
    values: [],
    confidence: "High",
    rationale:
      "Brands with their own category in the MCAT Search Cloud, and those the other inputs name.",
    linked_listing_spec: null,
    linked_dimension: null,
    added_from: "search",
  };
  if (!existing) filters.push(f);
  const all = [...first, ...rest.map((r) => r.vc)];
  f.values = all.map((v) => v.value);
  f.value_confidence = all;
  f.brand_list = true;
  if (first.length) f.search_brands = first.map((v) => v.value);
  f.selected_values = showing.map((v) => v.value);

  // As isEligible (select-isqs.ts): Tier 1 High or Medium, Tier 2 High. Search cloud brands show it whatever it is.
  const eligible =
    (f.tier === "Tier 1" && f.confidence !== "Low") ||
    (f.tier === "Tier 2" && f.confidence === "High");
  const raised = !eligible && first.length > 0;
  if (raised) f.tier = "Tier 1";
  f.selected = (eligible || raised) && showing.length >= 2;
  if (f.selected) {
    delete f.select_note;
    // A filter the check had moved to display only can be picked from again.
    if (/display/i.test(f.ui_pattern)) f.ui_pattern = "multi-select checkboxes";
  }

  const added = rest.filter((r) => r.shown && r.added).map((r) => r.vc.value);
  return (
    `${f.name}: ` +
    [
      first.length
        ? `${first.length} brand categor${first.length === 1 ? "y" : "ies"} from the search cloud put first (${f.search_brands!.join(", ")})`
        : "",
      added.length ? `added from the other inputs: ${added.join(", ")}` : "",
      existing ? "" : "the filter was added from them",
      raised ? "raised to Tier 1 so it is shown" : "",
    ]
      .filter(Boolean)
      .join("; ") +
    "."
  );
}
