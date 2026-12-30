import type { DocMcat } from "./category-doc";
import type { DimensionStats, KeywordSource } from "./data";
import type { Evidence, FilterResult, FilterRow } from "./filter-gen";
import type { KeywordSelection } from "./mcats";
import { BRAND_ISQ } from "./search-brands";
import { saysValue, searchShares, spellings } from "./search-share";
import { namesMatch } from "./select-isqs";
import type { ValueConfidence } from "./value-confidence";

/*
 * Which inputs an MCAT had, and which of them each ISQ and each of its values came from. Stored on the result, so
 * a saved result and its exports say it too. Input 3 is two inputs here: its search cloud and its spec audit.
 */

export type InputKey =
  "google" | "internal" | "search_cloud" | "spec_audit" | "live_isq" | "products";

export const INPUTS: { key: InputKey; name: string }[] = [
  { key: "google", name: "1 · Google keywords" },
  { key: "internal", name: "2 · Internal search keywords" },
  { key: "search_cloud", name: "3 · Context: search cloud brands" },
  { key: "spec_audit", name: "3 · Context: buyer and seller specs" },
  { key: "live_isq", name: "4 · Live ISQ" },
  { key: "products", name: "5 · Product JSON" },
];

/** One input for the MCAT: whether it was found, and what it held or why it wasn't. */
export interface McatInput {
  input: InputKey;
  name: string;
  found: boolean;
  /** Keywords, brands, ISQs or products it held for this MCAT. */
  count: number;
  note: string;
  /** % of the shown values that came from it, a value of several inputs split equally between them. */
  share_pct: number;
}

/** One input for an ISQ: used, there but silent on this ISQ, or not found for the MCAT at all. */
export interface IsqInput {
  input: InputKey;
  name: string;
  status: "used" | "not_used" | "not_found";
  /** How many of the ISQ's shown values it backs. */
  values: number;
  note: string;
}

const norm = (s: string | null | undefined) =>
  (s ?? "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]/gu, "")
    .replace(/s$/, "");
const count = (n: number, one: string, many = `${one}s`) =>
  `${n.toLocaleString("en-IN")} ${n === 1 ? one : many}`;
const KEYWORDS: [InputKey, KeywordSource][] = [
  ["google", "serp"],
  ["internal", "internal"],
];

interface Given {
  evidence: Pick<Evidence, "tables" | "labels" | "aggregation" | "listing">;
  /** This MCAT's entry of input 3 (its spec audit and brand categories) and of input 4 (its live ISQs). */
  doc: DocMcat | null;
  live: DocMcat | null;
  /** How many keywords of each file are about this MCAT, when the files are shared by several. */
  selection?: KeywordSelection[] | undefined;
  /** Products read for this MCAT. */
  products: number;
}

function mcatInputs({ evidence, doc, live, selection, products }: Given): McatInput[] {
  const held = new Map<InputKey, [number, string]>();
  for (const [key, source] of KEYWORDS) {
    const n = evidence.tables.find((t) => t.source === source)?.rows.length ?? 0;
    const sel = selection?.find((s) => s.source === source);
    held.set(key, [
      n,
      n
        ? count(n, "keyword")
        : sel?.total
          ? sel.selected
            ? `only ${count(sel.selected, "keyword")} about this MCAT, too few to use`
            : "no keywords about this MCAT in the file"
          : "no keywords given",
    ]);
  }
  const brands = new Set((doc?.brands ?? []).map((b) => norm(b.brand))).size;
  held.set("search_cloud", [
    brands,
    brands ? count(brands, "brand") : "no brands for this MCAT in its search cloud",
  ]);
  const audit = doc?.isqs.length ?? 0;
  held.set("spec_audit", [
    audit,
    audit ? count(audit, "ISQ") : "no spec audit for this MCAT in input 3",
  ]);
  const lives = live?.isqs.length ?? 0;
  held.set("live_isq", [
    lives,
    lives
      ? `${count(lives, "ISQ")}: ${live!.isqs.map((q) => q.name).join(", ")}`
      : "no live product ISQs for this MCAT in input 4",
  ]);
  held.set("products", [
    products,
    products ? count(products, "product") : "no products for this MCAT",
  ]);
  return INPUTS.map(({ key, name }) => {
    const [n, note] = held.get(key)!;
    return { input: key, name, found: n > 0, count: n, note, share_pct: 0 };
  });
}

/** The lists of input 3 or 4 that are about an ISQ: by its name, its product spec, or the pair the run made. */
export const listsFor = (f: FilterRow, from: DocMcat | null) =>
  (from?.isqs ?? []).filter(
    (q) =>
      (from!.isqs.some((x) => x.name === f.doc_isq) && q.name === f.doc_isq) ||
      norm(q.name) === norm(f.name) ||
      norm(q.name) === norm(f.linked_listing_spec) ||
      namesMatch(q.name, f.name),
  );

/** The inputs a value's evidence is from; none when only the model suggested it. */
function valueInputs(
  v: ValueConfidence,
  dims: DimensionStats[],
  f: FilterRow,
  given: Pick<Given, "doc" | "live">,
  shares: ReturnType<typeof searchShares>,
): InputKey[] {
  const on = new Set<InputKey>();
  // A list written again (skills 15 to 19) says nothing of where its values were: each input's own list does.
  if (!f.brand_list)
    for (const [key, from] of [
      ["spec_audit", given.doc],
      ["live_isq", given.live],
    ] as const)
      if (listsFor(f, from).some((q) => q.values.some((x) => saysValue(f.name, v, x)))) on.add(key);
  if (v.demand_pct != null) {
    const counted = shares.get(v.value);
    for (const [key, source] of KEYWORDS) if (counted?.[source]) on.add(key);
    const names = spellings(v);
    const all = dims.flatMap((d) => d.values);
    const named = all.filter(
      (d) => names.has(norm(d.value)) || (!f.brand_list && saysValue(f.name, v, d.value)),
    );
    // A respelt value keeps its share, which then says whose it is.
    const same = named.length
      ? named
      : counted
        ? []
        : all.filter((d) => Object.values(d.bySource).some((s) => s?.share === v.demand_pct));
    for (const [key, source] of KEYWORDS)
      if (same.some((d) => (d.bySource[source]?.keywords ?? 0) > 0)) on.add(key);
  }
  if (v.source === "search") on.add("search_cloud");
  if (v.source === "doc" || v.in_doc || v.lifted || /in the spec audit/.test(v.why))
    on.add("spec_audit");
  if (v.source === "live" || /in the live ISQ/.test(v.why)) on.add("live_isq");
  if (v.source === "listing" || (v.listings ?? 0) > 0) on.add("products");
  return INPUTS.map((i) => i.key).filter((k) => on.has(k));
}

const shownValues = (f: FilterRow): ValueConfidence[] => {
  const by = new Map((f.value_confidence ?? []).map((v) => [v.value, v]));
  return (f.selected_values ?? f.values).flatMap((v) => by.get(v) ?? []);
};

function isqInputs(f: FilterRow, had: McatInput[], dims: DimensionStats[], given: Given) {
  const isBrand = Boolean(f.brand_list) || BRAND_ISQ.test(f.name.trim());
  const shown = shownValues(f);
  const spec = given.evidence.listing?.fields.find(
    (x) => f.linked_listing_spec && norm(x.key) === norm(f.linked_listing_spec),
  );
  const rank = given.live?.isqs.findIndex((q) => namesMatch(q.name, f.name)) ?? -1;

  /** What an input says about the ISQ itself, besides its values. */
  const about = (key: InputKey): string => {
    if (key === "google" || key === "internal") {
      const source = KEYWORDS.find(([k]) => k === key)![1];
      const n = dims.reduce((s, d) => s + (d.bySource[source]?.keywords ?? 0), 0);
      return n ? `${count(n, "keyword")} name this ISQ` : "";
    }
    if (key === "spec_audit")
      return f.doc_isq
        ? `checked against its "${f.doc_isq}"`
        : f.sources?.includes("context")
          ? "helped pick this ISQ"
          : "";
    if (key === "live_isq")
      return rank >= 0
        ? `live ISQ no. ${rank + 1}`
        : f.sources?.includes("ranking")
          ? "helped rank this ISQ"
          : "";
    if (key === "products")
      return spec?.filled ? `filled on ${spec.filled} of ${given.products} products` : "";
    return "";
  };

  return had.map(({ input, name, found, note }): IsqInput => {
    const values = shown.filter((v) => v.inputs?.includes(input)).length;
    if (!found) return { input, name, status: "not_found", values: 0, note };
    const said = about(input);
    const status = values || said ? "used" : "not_used";
    const backs = values ? `${values} of ${count(shown.length, "value")}` : "";
    return {
      input,
      name,
      status,
      values,
      note:
        [backs, said].filter(Boolean).join(" · ") ||
        (input === "search_cloud" && !isBrand
          ? "only used for Brand"
          : "nothing about this ISQ in it"),
    };
  });
}

/**
 * Marks every value, every ISQ and the MCAT itself with its inputs, in place: `value_confidence[].inputs`,
 * `filters[].inputs`, and `inputs` / `inputs_not_found` on the result.
 */
export function markInputs(result: FilterResult, given: Given): void {
  const had = mcatInputs(given);
  const here = new Set(had.filter((i) => i.found).map((i) => i.input));
  const share = new Map<InputKey, number>();
  let total = 0;
  for (const f of result.filters) {
    const dims = (given.evidence.aggregation?.dimensions ?? []).filter(
      (d) =>
        (f.linked_dimension && norm(d.name) === norm(f.linked_dimension)) ||
        (f.brand_list && BRAND_ISQ.test(d.name.trim())),
    );
    if (f.value_confidence) {
      const shares = f.brand_list ? new Map() : searchShares(f, f.value_confidence, given.evidence);
      f.value_confidence = f.value_confidence.map((v) => ({
        ...v,
        inputs: valueInputs(v, dims, f, given, shares).filter((k) => here.has(k)),
      }));
    }
    f.inputs = isqInputs(f, had, dims, given);
    if (!f.selected) continue;
    for (const v of shownValues(f)) {
      total++;
      for (const k of v.inputs ?? []) share.set(k, (share.get(k) ?? 0) + 1 / v.inputs!.length);
    }
  }
  for (const i of had)
    i.share_pct = total ? Math.round(((share.get(i.input) ?? 0) / total) * 100) : 0;
  result.inputs = had;
  result.inputs_not_found = had.filter((i) => !i.found).map((i) => i.name);
}
