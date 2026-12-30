import type { Evidence, FilterRow } from "./filter-gen";
import { parseDocPairs, type DocMcat, type DocPair } from "./category-doc";
import {
  axisOf,
  conform,
  COUNT_NOUN,
  countedInBrackets,
  countsFor,
  dominantShape,
  figuresIn,
  formatQuantity,
  inNumberOrder,
  isTemperatureName,
  parseTemperature,
  plainAmount,
  readQuantity,
  unitSpelling,
  amountKey,
  CELSIUS,
  holdsAmount,
  holdsSize,
  isSpatial,
  KIND_PLURAL,
  kindName,
  MEASURE_PLURAL,
  measureKind,
  parseQuantity,
  quantityKey,
  type MeasureKind,
  type Quantity,
  type QuantityShape,
} from "./quantity";
import { fold, NAMES_ISQ, respell, type Respellings, saysBoth, variantKey } from "./same-value";
import { applyBrandCategories, BRAND_ISQ, type BrandCategory, otherBrands } from "./search-brands";
import {
  type CountOnProducts,
  levelFor,
  lowerUnlisted,
  MAX_SHOWN_VALUES,
  MEDIUM_AT,
  topValues,
  type ValueConfidence,
  type ValueLevel,
} from "./value-confidence";
import { applyOverrides } from "./value-overrides";

/*
 * Skill 15 · which ISQs and which of their values are finally shown. Runs after the check step, all in code
 * (one small model call before it pairs ISQs with the category document, see category-doc.ts):
 *
 *   values   1. measurements (Area, Size, Length, Width, Height…, and machine figures: Capacity, Output, Power,
 *               Weight, Volume in kg/hr, L, kW…) get one spelling, one unit and one count of
 *               numbers (a Length or Width is one; an Area or Size one, two or three, as the category document
 *               writes it). When the document has the same measurement, the ISQ's values ARE the document's
 *               (paired by name, in code; nothing of ours is added, the data only scores them). Without one,
 *               ours stay, minus what isn't a number with a unit or is in another unit
 *            2. no duplicates: spellings, short and full forms ("MS" / "Mild Steel (MS)") and a word that says nothing
 *               ("Foot" / "Foot Operated") are one value. Different words never are: "Automatic", "Semi Automatic" and
 *               "Fully Automatic" are three. "Analog+Digital" beside "Analog" and "Digital" counts under both, and a
 *               general word beside several of its kinds goes unless it is on more products than they are
 *            3. thin ISQ (one High value or none): listing values the keywords missed, then the category
 *               document: a Medium / Low value of ours that it lists goes up a level, and up to 3 of its own
 *               values are added (at the level the data gives them, Medium at the least)
 *            4. the top 6 values are shown (topValues): High first, then Medium, each by fill rate, then by keyword
 *               share, then numbers from smallest to largest; a value of more than 6 words (brackets not counted) is a seller's sentence and never kept
 *   ISQs     0. first of all: a Tier 2 or Tier 3 ISQ with at least 2 values that are both in the spec audit and on
 *               2 products or more each moves to Tier 1 (promoteBacked)
 *            5. Tier 1 when High or Medium, Tier 2 only when High; never Tier 3, Price or Location
 *            6. the tier decides, but an ISQ with 0 or 1 values to show is not shown; two ISQs for one attribute
 *               are both shown
 *            7. every Tier 1 High or Medium ISQ and every Tier 2 High one is shown; no cap on how many
 *            8. at the very end of the run, on the final values: one in both the buyer ISQ and the products is High, any
 *               other needs more than 1 product for it; a Tier 1 ISQ shows no Low value; an ISQ with one value on
 *               nearly every product is not shown (show-rules.ts)
 *   check    9. every rule above is verified on the result; a failure is a warning
 */

/** An ISQ is thin with this many High values or fewer. */
export const THIN_HIGH = 1;
/** A thin ISQ is topped up to this many High / Medium values, with at most MAX_ADDED new ones. */
export const THIN_TARGET = 4;
export const MAX_ADDED = 3;
/** A value on this many products, and on COMMON_FILL % of those that fill the spec, is never missing (addCommon). */
export const COMMON_LISTINGS = 3;
export const COMMON_FILL = 10;
/** A value the category document doesn't list needs this many listings (or Medium keyword demand) to stay. */
export const MIN_VOUCH_LISTINGS = 2;
/** A measurement ISQ with fewer good values than this takes the category document's instead. */
export const MIN_GOOD_MEASURES = 3;
/** An ISQ needs this many values to be shown at all. */
export const MIN_VALUES = 2;
/** A Tier 2 or 3 ISQ moves to Tier 1 with this many values in the spec audit and on products (promoteBacked)… */
export const MIN_BACKED = 2;
/** …each on this many products: on one, it is one seller's wording. */
export const MIN_BACKED_PRODUCTS = 2;
/** Values taken from a category document that lists more than this are cut to it (fewest). */
export const MAX_DOC_VALUES = 12;
/** A value longer than this many words is a seller's sentence, not an option ("Truck and Trailer Roof Sealing…"). */
export const MAX_VALUE_WORDS = 6;

// Whole words only: "Capacity" and "Electricity" are not places.
export const PRICE_NAME = /\b(price|budget|cost)\b/i;
export const PLACE_NAME = /\b(city|location|near ?me)\b/i;
/** Price and seller location are never ISQs here. */
export const isExcludedIsq = (name: string) => PRICE_NAME.test(name) || PLACE_NAME.test(name);

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");
const isOther = (v: string) => /^other\b/i.test(v.trim());
/** "0 Birds": no option at all. */
const ZERO = /^0+(\.0+)?( [a-z]+)?$/i;
/** Not a value a buyer could pick: catch-alls and "ask us" answers sellers type into a spec. */
const JUNK =
  /^(others?|all( types?)?|any( types?)?|etc\.?|n\.?a\.?|n\/a|none|nil|not applicable|various|multiple|custom(i[sz]ed?)?|customer|costomer|as ?(per|par)\b.*|on (request|demand)|available|text)$/i;
/** Not one option but a choice or a span of them: "Large or Small", "Both Thick or Thin". */
const VAGUE = /\bor\b|^both\b/i;
/** Words in a value, not counting what is in brackets: "0.5 inch (12 mm)" is 2 words. */
const wordCount = (v: string) =>
  v
    .replace(/\([^)]*\)/g, " ")
    .trim()
    .split(/\s+/)
    .filter(Boolean).length;
const tooLong = (v: string) => wordCount(v) > MAX_VALUE_WORDS;
const isJunk = (v: string) =>
  isOther(v) ||
  JUNK.test(v.trim().replace(/\s+/g, " ")) ||
  ZERO.test(v.trim()) ||
  VAGUE.test(v.trim()) ||
  tooLong(v);
const round1 = (n: number) => Math.round(n * 10) / 10;
const LEVEL_RANK: Record<ValueLevel, number> = { High: 0, Medium: 1, Low: 2 };
const lift = (l: ValueLevel): ValueLevel => (l === "Low" ? "Medium" : "High");

// ───────────────────────────── text values: one key per meaning ─────────────────────────────

const SPELLING: [RegExp, string][] = [
  [/\baluminum\b/g, "aluminium"],
  [/\bfiber/g, "fibre"],
  [/\b(galvan|anod|steril|pulver|vulcan|custom)is(ed|ing|ation)\b/g, "$1iz$2"],
  [/\bcolour/g, "color"],
  [/\bgrey\b/g, "gray"],
  [/\bmould/g, "mold"],
  [/\bpre[\s-]*fab(ricated)?\b/g, "prefabricated"],
  [/\bwooden\b/g, "wood"],
  [/\brectangle\b/g, "rectangular"],
  [/\bflavour/g, "flavor"],
  [/\bautomated\b/g, "automatic"],
  [/\bauto\b/g, "automatic"],
  [/\bfull[\s-]+automatic\b/g, "fully automatic"],
  [/\b(hours?|hrs?)\b/g, "hr"],
  [/\bpoly[\s-]+(propylene|ethylene|ester|urethane|carbonate|styrene)\b/g, "poly$1"],
  [/\bozoni?[sz]?ation\b/g, "ozone"],
  [/\bpaint(ed)?[\s-]+coat(ed|ing)\b/g, "painted"],
  // GI is iron with a zinc coat, and a battery is always DC and electric: the second word says it again.
  [/\bgi[\s-]+coat(ed|ing)\b/g, "gi"],
  [/\b(dc[\s-]+battery|battery[\s-]+(dc|electric))\b/g, "battery"],
  [/\b(circle|circular)\b/g, "round"],
  [/\bautomobiles?\b/g, "automotive"],
  [/\banalogue\b/g, "analog"],
  [/\bscrewed\b/g, "threaded"],
  [/\bhand[\s-]+operated\b/g, "manual"],
  [/\b(pre[\s-]*owned|second[\s-]*hand)\b/g, "used"],
  [/\bpharma\b/g, "pharmaceutical"],
  [/\bgr\b\.?\s*(?=\d)/g, "grade "],
  [/\bcaterers?\b/g, "catering"],
  [/\bclear\b/g, "transparent"],
  [/\blifts?\b/g, "elevator"],
  [/(\S)\s+(contact|wetted)\s+parts?\b/g, "$1"],
];
/** The levels of an Automation Grade: always options of their own, also when the MCAT's name says one of them. */
const AUTOMATION_LEVEL = /^((fully|semi)[\s-]*)?automatic$/i;
/** "Analog + Digital + Many More Output Types": the seller's list goes on, and so does nothing after it. */
const OPEN_TAIL = /[\s,+&/]*(\band\s+)?\bmany\s+more\b.*$|\s*([,+&/]|\band\b)\s*more\b.*$/i;
/** Without that tail. Not with a figure in it: "5 Seater and More" is an amount. */
const closed = (label: string) => {
  const t = /\d/.test(label) ? "" : label.replace(OPEN_TAIL, "").trim();
  return t || label;
};
/** The value is already written the standard way (none of the respellings above applies to it). */
const standardSpelling = (label: string) => {
  const l = label.toLowerCase();
  return SPELLING.every(([re, to]) => l.replace(re, to) === l);
};
/** Short forms and what they stand for, so "MS", "Mild Steel" and "MS (Mild Steel)" are one value. */
const stem = (t: string) =>
  t.length > 3 && t.endsWith("s") && !t.endsWith("ss") ? t.slice(0, -1) : t;
/** Number words as numbers: "Three Phase" is "3 Phase", "Single Door" is "1 Door". */
const NUMBER_WORD: Record<string, string> = {
  one: "1",
  single: "1",
  two: "2",
  double: "2",
  dual: "2",
  twin: "2",
  three: "3",
  triple: "3",
  four: "4",
  five: "5",
  six: "6",
};

/** Short forms → their words ("ms" → mild steel), found in an ISQ's own values (shortForms). */
export type ShortForms = Record<string, string[]>;

/**
 * Short forms every seller uses, for telling whether two values are the same one: "MS Steel" is "Mild Steel" and
 * "LPG Gas" is "LPG". The ISQ's own values come first (shortForms); these fill in what they don't spell out.
 */
const COMMON_SHORTS: ShortForms = Object.fromEntries(
  Object.entries({
    ms: "mild steel",
    ss: "stainless steel",
    gi: "galvanized iron",
    ci: "cast iron",
    pp: "polypropylene",
    pe: "polyethylene",
    hdpe: "high density polyethylene",
    ldpe: "low density polyethylene",
    pu: "polyurethane",
    ptfe: "polytetrafluoroethylene",
    pvc: "polyvinyl chloride",
    frp: "fibre reinforced plastic",
    lpg: "liquefied petroleum gas",
    cng: "compressed natural gas",
    png: "piped natural gas",
    ro: "reverse osmosis",
    uv: "ultraviolet",
    stp: "sewage treatment plant",
    etp: "effluent treatment plant",
  }).map(([short, words]) => [short, words.split(" ")]),
);

/**
 * The words of a value with spellings unified, number words as numbers, short forms written out (those the ISQ's
 * own values spell out, see shortForms), plurals dropped and repeats removed.
 */
export function valueTokens(value: string, shorts: ShortForms = {}): string[] {
  // "SS304" is "SS 304": a short form or word run into its number.
  let s = closed(value)
    .toLowerCase()
    .replace(/([a-z])(\d)/g, "$1 $2")
    .replace(/(\d)([a-z]{2,})/g, "$1 $2");
  for (const [re, to] of SPELLING) s = s.replace(re, to);
  const out: string[] = [];
  for (const raw of s.split(/[^a-z0-9.]+/).filter((t) => t && t !== "etc"))
    for (const t of shorts[raw] ?? [NUMBER_WORD[raw] ?? stem(raw)])
      if (!out.includes(t)) out.push(t);
  return out;
}

/**
 * The short forms an ISQ's own values spell out, so "MS" and "Mild Steel (MS)" are one value. No list: a short
 * form counts when the data writes it beside its words ("Mild Steel (MS)"), or as a value of its own whose
 * letters are another value's initials ("MS" beside "Mild Steel", "BLDC" beside "Brushless DC").
 */
export function shortForms(labels: string[]): ShortForms {
  const out: ShortForms = {};
  const initials = (t: string[]) => t.map((w) => w[0]).join("");
  const fulls = labels
    .map((l) => valueTokens(l.replace(/\([^)]*\)/g, " ")))
    .filter((t) => t.length >= 2 && t.every((w) => /^[a-z]/.test(w)));
  for (const label of labels) {
    const own = label.trim();
    const both = saysBoth(own);
    if (both) out[both.short.toLowerCase()] ??= valueTokens(both.words);
    const candidates = [
      ...[...own.matchAll(/\(([A-Za-z]{2,6})\)/g)].map((m) => m[1]!),
      ...(/^[A-Z]{2,6}$/.test(own) ? [own] : []),
      // "SS 304" beside "Stainless Steel": a short form run on by its grade.
      ...[...own.matchAll(/^([A-Z]{2,6})(?=[ -]?\d)/g)].map((m) => m[1]!),
    ];
    for (const c of candidates) {
      const short = c.toLowerCase();
      const full = fulls.find((t) => initials(t) === short);
      if (full && !out[short]) out[short] = full;
    }
  }
  return out;
}

/** A text value as shown: spaces and a trailing full stop tidied, and an all-lowercase one capitalised. */
/** Words written small in a value: joining words and units ("Kg", "Hr" would look wrong). */
const SMALL_WORDS =
  /^(and|or|of|for|with|to|in|on|per|x|kg|kgs|gm|gms|ltr|ltrs|lit|ml|mm|cm|ft|hr|hrs|min|lph|lpd|tph|tpd|rpm|psi|bar|inch)$/i;

/** Four or more consonants on end with at most a vowel around them: letters read out one by one ("LLDPE", "UHMWPE"). */
const UNSAYABLE = /^[AEIOU]?[B-DF-HJ-NP-TV-XZ]{4,}E?$/;

/**
 * One way of writing a value: spaces and trailing punctuation tidied, and each word capitalised the same way —
 * "FULLY AUTOMATED" → "Fully Automated", "Line type" → "Line Type", "Stainless Steel(SS)" → "Stainless Steel (SS)".
 * Short forms stay as written ("SS", "PUF", "HP"), as do joining words and units ("kg/hr").
 */
function tidy(label: string): string {
  const t = closed(label)
    .replace(/\s+/g, " ")
    .replace(/(\S)\(/g, "$1 (")
    .replace(/\s*[.,;]+$/, "")
    .replace(/\s+etc$/i, "")
    // "SS 304 Contact Parts" under Material is SS 304.
    .replace(/(\S)\s+(contact|wetted)\s+parts?$/i, "$1")
    .trim();
  return t.replace(/\p{L}+/gu, (word, at: number) => {
    if (at > 0 && SMALL_WORDS.test(word)) return word.toLowerCase();
    // "Ss" and "uv" are short forms too.
    if (Object.hasOwn(COMMON_SHORTS, word.toLowerCase())) return word.toUpperCase();
    // A long word in capitals is shouting, not a short form ("AUTOMATED"); a short one is a short form ("SS"), and so
    // is one nobody could say ("LLDPE", "MSFRP").
    if (word === word.toUpperCase())
      return word.length > 4 && !UNSAYABLE.test(word)
        ? word[0] + word.slice(1).toLowerCase()
        : word;
    // Mixed case is deliberate ("kW", "iBake").
    if (/\p{Lu}/u.test(word.slice(1))) return word;
    return word[0]!.toUpperCase() + word.slice(1);
  });
}

/** Two text values with the same key are the same value ("Green House" = "Greenhouse", "Steels" = "Steel"). */
export const valueKey = (value: string, shorts: ShortForms = {}) =>
  valueTokens(value, shorts).join("");

/** Words that add nothing to a value: "Foot Operated" is "Foot", "Industrial Use" is "Industrial". */
const SAYS_NOTHING = new Set(
  "type kind style use used usage application purpose operated operation driven powered base based approved certified certification industry industries sector"
    .split(" ")
    .map((t) => fold(stem(t))),
);

/**
 * One key for a value without the words that say nothing in this ISQ: those above, the ISQ's own ("Single Phase" is
 * "Single" under Phase) and the product's own name ("Screw Compressor" is "Screw" under Screw Air Compressor, "Curd
 * Incubator" is "Incubator" under Curd Making Machines).
 */
function plainKey(value: string, isq: string, mcat: string, shorts: ShortForms = {}) {
  const words = (s: string) =>
    s
      .toLowerCase()
      .split(/[^a-z]+/)
      .filter(Boolean)
      .map((t) => fold(stem(t)));
  const said = [...SAYS_NOTHING, ...words(isq)];
  // Its short form stands for both, however sellers spell that out ("Moving Bed…" and "Mixed Bed…" are both "MBBR").
  const all = valueTokens(saysBoth(value)?.short ?? value, { ...COMMON_SHORTS, ...shorts });
  // "All Namkeen" for a Namkeen product is "Namkeen"; "All Geared" is a kind.
  const named = [...said, ...words(mcat)];
  if (all[0] === "all" && all.length > 1 && all.slice(1).every((t) => named.includes(fold(t))))
    all.shift();
  // Made of the product's name alone, only its last word goes: "Screw Compressor" is "Screw", not nothing.
  // Of two options joined in one, neither is only the product's name: "Cardiac+Multipara" for a Cardiac Monitor.
  const joined = value.split(JOINS).filter(Boolean).length > 1;
  for (const name of joined ? [[]] : [words(mcat), words(mcat).slice(-1), []]) {
    const left = all.filter((t) => ![...said, ...name].includes(fold(t)));
    const key = left.length ? variantKey(value, left) : null;
    if (key) return key;
  }
  return variantKey(value, all);
}

/** The short forms two values spell out for each other, however they are capitalised ("Ss" / "Stainless Steel"). */
function shortsOfTwo(a: string, b: string): ShortForms {
  const short = (v: string) => (/^[a-z]{2,6}$/i.test(v.trim()) ? [v.trim().toUpperCase()] : []);
  return shortForms([a, b, ...short(a), ...short(b)]);
}

/** The same option written in two ways, and not two options with a word in common ("LPG" / "Oxy LPG"). */
export function sameOption(a: string, b: string, isq: string, mcat = ""): boolean {
  const shorts = shortsOfTwo(a, b);
  const [x, y] = [plainKey(a, isq, mcat, shorts), plainKey(b, isq, mcat, shorts)];
  return valueKey(a, shorts) === valueKey(b, shorts) || (x !== null && x === y);
}

/**
 * One value is the other with words after it: "Cardiac" / "Cardiac Imaging", "Spices" / "Spice Grinding". Whether they
 * are one option only the model can say (skill 19). Words before it always make a kind ("Hot Dip Galvanized"), and so do
 * a number and a second option ("Acrylic & Metal").
 */
export function saysMore(a: string, b: string): boolean {
  const shorts = { ...COMMON_SHORTS, ...shortsOfTwo(a, b) };
  const [x, y] = [a, b]
    .map((v) => valueTokens(v, shorts).map(fold))
    .sort((p, q) => p.length - q.length) as [string[], string[]];
  if (/[/+&,]/.test(a + b) || !x.length || x.length === y.length) return false;
  const rest = y.slice(x.length);
  return (
    x.every((t, i) => t === y[i]) &&
    !rest.some((t) => /\d/.test(t) || JOINERS.has(t) || NOT_A_KIND.has(t))
  );
}

const JOINERS = new Set(["with", "and", "cum", "plus", "or"]);
/** Words that make another option of the one they stand before: "Semi Automatic" is no kind of "Automatic". */
const NOT_A_KIND = new Set(["semi", "fully", "half", "non", "not", "no", "without"]);

/**
 * `a` is the generic form of `b`: all of a's words stand together inside b ("Steel" in "Mild Steel", "Wood" in
 * "Pine Wood"). A combination ("MS With GI", "FRP And PVC", "GI / MS Sheet") is not a kind of its parts, nor is
 * "Semi Automatic" or "Fully Automatic" one of "Automatic", or "Non Refrigerated" of "Refrigerated".
 */
export function isGenericOf(a: string, b: string, shorts: ShortForms = {}): boolean {
  const ta = valueTokens(a, shorts);
  if (valueTokens(b, shorts).some((t) => NOT_A_KIND.has(t) && !ta.includes(t))) return false;
  return isInside(a, b, shorts);
}

/** All of a's words stand together inside b, whatever the others make of them. */
function isInside(a: string, b: string, shorts: ShortForms = {}): boolean {
  const ta = valueTokens(a, shorts);
  const tb = valueTokens(b, shorts);
  if (!ta.length || ta.length >= tb.length) return false;
  if (/[/+&,]/.test(b) || tb.some((t) => JOINERS.has(t))) return false;
  for (let i = 0; i + ta.length <= tb.length; i++)
    if (ta.every((t, j) => tb[i + j] === t)) return true;
  return false;
}

// ───────────────────────────── ISQ names: one key per attribute ─────────────────────────────

const NAME_SYNONYMS: Record<string, string> = {
  usage: "use",
  application: "use",
  purpose: "use",
  enduse: "use",
  dimension: "size",
};
const NAME_FILLER = new Set(["type", "kind", "of", "the", "and", "end", "category", "for"]);

function nameTokens(name: string): string[] {
  const out: string[] = [];
  for (const raw of name
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean)) {
    const s = stem(raw);
    const t = NAME_SYNONYMS[s] ?? s;
    if (!NAME_FILLER.has(t) && !out.includes(t)) out.push(t);
  }
  return out;
}

// ───────────────────────────── evidence: what the data says about a value ─────────────────────────────

interface Group {
  /** Share (%) of the keyword dimension's demand, per source, summed over the spellings in the group. */
  demand: Record<string, number>;
  listings: number;
}

interface Sources {
  /** Every raw spelling in the keyword dimension and the listing spec, with its numbers. */
  raws: { label: string; demand: Record<string, number>; listings: number }[];
  filled: number;
  dim: string | null;
  spec: string | null;
}

/**
 * How this ISQ's values write their units (unitSpelling). Sellers' "m²" and "m³" arrive as "m": under an Area "2 m" is
 * 2 sq m, and beside values in m³ "100 m/day" is 100 m³/day.
 */
function unitWriter(name: string, labels: string[]): (label: string) => string {
  if (isTemperatureName(name)) return (label) => label;
  const cubic = labels.some((l) => /\d (lakh )?m³/.test(unitSpelling(l)));
  const area = measureKind(name) === "area";
  // A solar panel's "550 Wp" is its "550 W": one of the two when an ISQ has both.
  const watts =
    measureKind(name) === "power" || labels.some((l) => /\d k?W$/.test(unitSpelling(l)));
  return (label) => {
    const t = watts ? unitSpelling(label).replace(/(\d k?W)p$/, "$1") : unitSpelling(label);
    if (cubic) return t.replace(/((?:\d|lakh) )m(?=$|\/)/, "$1m³");
    return area ? t.replace(/^([\d. -]+ )m$/, "$1sq m") : t;
  };
}

function sourcesOf(
  f: FilterRow,
  ev: Pick<Evidence, "aggregation" | "listing">,
  spelling?: Map<string, string>,
): Sources {
  const dim = f.linked_dimension
    ? ev.aggregation?.dimensions.find((d) => norm(d.name) === norm(f.linked_dimension!))
    : undefined;
  const spec = f.linked_listing_spec
    ? ev.listing?.fields.find((x) => norm(x.key) === norm(f.linked_listing_spec!))
    : undefined;
  const raws: Sources["raws"] = [];
  const write = unitWriter(f.name, [
    ...f.values,
    ...(dim?.values ?? []).map((v) => v.value),
    ...(spec?.all ?? spec?.top ?? []).map(([v]) => v),
  ]);
  for (const v of dim?.values ?? []) {
    const demand: Record<string, number> = {};
    for (const [src, b] of Object.entries(v.bySource)) if (b) demand[src] = b.share;
    raws.push({ label: write(respell(v.value, spelling)), demand, listings: 0 });
  }
  for (const [label, n] of spec?.all ?? spec?.top ?? [])
    raws.push({ label: write(respell(label, spelling)), demand: {}, listings: n });
  return { raws, filled: spec?.filled ?? 0, dim: dim?.name ?? null, spec: spec?.key ?? null };
}

function groupBy(src: Sources, keyOf: (label: string) => string | null): Map<string, Group> {
  const groups = new Map<string, Group>();
  for (const r of src.raws) {
    const key = keyOf(r.label);
    if (!key) continue;
    const g = groups.get(key) ?? { demand: {}, listings: 0 };
    for (const [s, share] of Object.entries(r.demand)) g.demand[s] = (g.demand[s] ?? 0) + share;
    g.listings += r.listings;
    groups.set(key, g);
  }
  return groups;
}

/** A value's products written another way count for it too: "C" for "C Curve" under Trip Curve Type (mergeVariants' key). */
function countForms(w: Work, values: string[]) {
  const plain = (v: string) => plainKey(v, w.f.name, w.mcat, w.shorts);
  const own = new Map<string, string>();
  const keys = new Set<string>();
  for (const v of values) {
    const key = w.keyOf(v);
    const p = plain(v);
    if (!key) continue;
    keys.add(key);
    if (p && !own.has(p)) own.set(p, key);
  }
  for (const r of w.src.raws) {
    const key = w.keyOf(r.label);
    const to = own.get(plain(r.label) ?? "");
    const g = key ? w.groups.get(key) : undefined;
    if (!key || !g || !to || keys.has(key)) continue;
    const at = w.groups.get(to) ?? { demand: {}, listings: 0 };
    for (const [s, share] of Object.entries(g.demand)) at.demand[s] = (at.demand[s] ?? 0) + share;
    at.listings += g.listings;
    w.groups.set(to, at);
    w.groups.delete(key);
  }
}

type Scored = Omit<ValueConfidence, "value">;

/** The usual rule (skill 09), on a value's whole group: High ≥ 20% of demand or of filled listings, Medium ≥ 5%. */
function score(g: Group | undefined, src: Sources): Scored {
  const demandPct =
    g && Object.keys(g.demand).length
      ? Math.min(100, round1(Math.max(...Object.values(g.demand))))
      : null;
  const fillPct =
    g && g.listings > 0 && src.filled
      ? Math.min(100, round1((g.listings / src.filled) * 100))
      : null;
  const parts: string[] = [];
  if (demandPct !== null) parts.push(`${demandPct}% of the keyword demand for ${src.dim}`);
  if (fillPct !== null)
    parts.push(`${fillPct}% of the listings that fill ${src.spec} (${g!.listings})`);
  if (!parts.length)
    return {
      level: "Low",
      why: "Not seen in the keyword or listing data",
      fill_pct: null,
      listings: 0,
      demand_pct: null,
      source: "data",
    };
  return {
    level: levelFor(demandPct, fillPct, g?.listings ?? 0),
    why: parts.join(" · "),
    fill_pct: fillPct,
    listings: g?.listings ?? 0,
    demand_pct: demandPct,
    source: "data",
  };
}

// ───────────────────────────── one ISQ's values ─────────────────────────────

interface Item {
  key: string;
  vc: ValueConfidence;
  /** The filter's own values (as they were) that became this item: what the document pairs are keyed by. */
  origs: string[];
}

interface Work {
  f: FilterRow;
  eligible: boolean;
  measure: MeasureKind | null;
  shape: QuantityShape | null;
  /** The MCAT's name, when known. */
  mcat: string;
  /** The short forms this ISQ's own values spell out ("SS" for "Stainless Steel"). */
  shorts: ShortForms;
  /** The shape came from the category document's ISQ (so its values can replace or add to ours). */
  docShaped: boolean;
  src: Sources;
  groups: Map<string, Group>;
  keyOf: (label: string) => string | null;
  labelOf: (label: string) => string;
  /** Measurements: a value as a quantity of this ISQ's shape, or why it isn't one. */
  fit: ((label: string) => Quantity | string) | null;
  items: Item[];
  pair: DocPair | null;
  /** Set when this ISQ was folded into another one for the same attribute. */
  mergedInto: string | null;
  usedDoc: boolean;
  /** A measurement whose values were taken from the category document: nothing else is added to them. */
  fromDoc: boolean;
  /** Values the category document didn't vouch for (validate): not added back from the listings. */
  rejected: Set<string>;
  /** The values the live ISQ (input 4) lists under this ISQ's name (isAsked). */
  asked: string[];
  /** The live ISQ (input 4) whose values this text ISQ took because its own mixed figures with words. */
  fromLive: string | null;
  /** A count ISQ ("Number of Trays"): its values are compared by number, so "10", "10 Tray", "10 trays" are one. */
  count: Count | null;
  /** A figure's unit as its ISQ writes it ("cc", "kVA"): how its values and its unit are shown. */
  unitShown: string | null;
  notes: string[];
  warnings: string[];
}

/**
 * Tier 1 when High or Medium, Tier 2 only when High; never Price or Location. A Brand filter with brands from the
 * search cloud is shown whatever its confidence (applyBrandCategories puts it in Tier 1).
 */
export function isEligible(f: FilterRow): boolean {
  if (isExcludedIsq(f.name)) return false;
  if (f.tier === "Tier 1") return f.confidence !== "Low" || Boolean(f.search_brands?.length);
  return f.tier === "Tier 2" && f.confidence === "High";
}

/**
 * Shown as an ISQ: every Tier 1 High or Medium ISQ and every Tier 2 High one with at least MIN_VALUES values
 * to show, and nothing else (never Price or Location). The "Shown" tag, the "N ISQs shown" count and the "Selected
 * ISQs (.json)" download all use this, so a result saved under earlier rules reads the same way.
 */
export function isShown(f: FilterRow): boolean {
  return isEligible(f) && (f.selected_values ?? f.values ?? []).length >= MIN_VALUES;
}

/** An MCAT none of whose filters is shown is hidden: in the list of MCATs and in the "Selected ISQs" download. */
export const hasNothingToShow = (filters: FilterRow[]): boolean => !filters.some(isShown);

const sorted = (items: Item[]) =>
  [...items].sort(
    (a, b) =>
      LEVEL_RANK[a.vc.level] - LEVEL_RANK[b.vc.level] ||
      (b.vc.fill_pct ?? -1) - (a.vc.fill_pct ?? -1) ||
      (b.vc.demand_pct ?? -1) - (a.vc.demand_pct ?? -1),
  );

/**
 * The unit outside the table an ISQ's numbers are in, and how to write it. First from the keyword dimension the ISQ
 * is linked to: its values are the labelling model's (step 2), which said once per unit word what its numbers
 * measure, so "125 cc", "150 cc" under Engine Displacement are its call that cc measures it, in its spelling.
 * Without such a dimension, from the ISQ's own values. Either way most of them must be numbers in that one unit.
 */
function figureUnit(src: Sources, base: string[]): { unit: string; spelled: string } | null {
  const unitOf = (labels: string[]) => {
    const n = new Map<string, number>();
    for (const label of labels) {
      const q = parseQuantity(label);
      if (q?.kind === "figure") n.set(q.unit, (n.get(q.unit) ?? 0) + 1);
    }
    const [unit, count] = [...n].sort((a, b) => b[1] - a[1])[0] ?? [];
    return unit && count && count >= Math.max(2, labels.length * 0.6) ? unit : null;
  };
  const dimension = src.raws.filter((r) => Object.keys(r.demand).length).map((r) => r.label);
  const unit = (dimension.length ? unitOf(dimension) : null) ?? unitOf(base);
  if (!unit) return null;
  // Its spelling from everything written in it: the model's and the sellers' ("v" and "V" → "V").
  const written = new Map<string, number>();
  for (const label of [...dimension, ...base, ...src.raws.map((r) => r.label)]) {
    if (parseQuantity(label)?.unit !== unit) continue;
    const w = label.match(/(\p{L}[\p{L}\p{M}.]*(?:\s?\/\s?\p{L}+)?)\s*$/u)?.[1];
    if (w) written.set(w, (written.get(w) ?? 0) + 1);
  }
  const spelled =
    [...written].sort((a, b) => spellingRank(a[0]) - spellingRank(b[0]) || b[1] - a[1])[0]?.[0] ??
    unit;
  return { unit, spelled };
}

/**
 * Which of a unit's spellings to show: one with capitals inside it says the most ("kVA", "mAh"), then all
 * capitals ("V", "GSM"), then lower case ("cc"); a capital first letter only is a sentence's habit ("Cc").
 */
function spellingRank(unit: string): number {
  const letters = unit.replace(/[^\p{L}]/gu, "");
  if (/\p{Lu}/u.test(letters.slice(1)) && /\p{Ll}/u.test(letters)) return 0;
  if (letters === letters.toUpperCase() && letters !== letters.toLowerCase()) return 1;
  if (letters === letters.toLowerCase()) return 2;
  return 3;
}

/** A figure ISQ's unit ("cc"): what its category document ISQ is paired by, whatever the names. */
export function figureUnitOf(
  f: FilterRow,
  ev: Pick<Evidence, "aggregation" | "listing">,
): string | null {
  const w = buildWork(f, ev, null);
  return w.measure === "figure" ? (w.shape?.unit ?? null) : null;
}

function buildWork(
  f: FilterRow,
  ev: Pick<Evidence, "aggregation" | "listing">,
  pair: DocPair | null,
  /** Misspelt words of this ISQ → the right ones (skill 16): its data is read with them put right. */
  spelling?: Map<string, string>,
  mcat = "",
  live: DocMcat | null = null,
): Work {
  const src = sourcesOf(f, ev, spelling);
  const base = f.values.map((v) => v.trim()).filter((v) => v && !isJunk(v));
  // "MS" and "Mild Steel (MS)" are one value when this ISQ's own values say so.
  const shorts = shortForms([...base, ...src.raws.map((r) => r.label)]);
  // A brand is a name, not an amount: "3M" is no 3 metres.
  const write = BRAND_ISQ.test(f.name.trim())
    ? (label: string) => label
    : unitWriter(f.name, [...base, ...src.raws.map((r) => r.label)]);
  const read = (label: string) =>
    measureKind(f.name) === "temperature" ? parseTemperature(label) : parseQuantity(write(label));
  const w: Work = {
    f,
    eligible: isEligible(f),
    measure: null,
    shape: null,
    mcat,
    shorts,
    docShaped: false,
    src,
    groups: new Map(),
    // An amount is one value in any of its units: "1000 mm" and "1 m", "550 Watt" and "550 W".
    keyOf: (label) => amountKey(write(label)) ?? (valueKey(write(label), shorts) || null),
    labelOf: (label) => write(tidy(label)),
    fit: null,
    items: [],
    pair,
    mergedInto: null,
    usedDoc: false,
    fromDoc: false,
    rejected: new Set(),
    asked: (live?.isqs ?? [])
      .filter((q) => namesMatch(q.name, f.name))
      .flatMap((q) => q.values.filter((v) => !isJunk(v))),
    fromLive: null,
    count: null,
    unitShown: null,
    notes: [],
    warnings: [],
  };

  // 1 · a measurement ISQ: its name says so, and enough of its values really are quantities. Or its numbers are
  // in one unit outside the table ("125 cc", "10 kVA"): what the labelling model wrote for its keyword dimension,
  // or most of its own values. A count ISQ ("Number of Trays", "4 Trays") stays a count.
  let measure = measureKind(f.name);
  const parsed = base.map(read);
  const fig = measure === "temperature" ? null : figureUnit(src, base.map(write));
  if (fig) {
    const fits = parsed.filter((q) => q && countsFor(q, measure ?? "size")).length;
    const counting = !measure && countOf(f.name, [...base, ...src.raws.map((r) => r.label)]);
    if (!counting && (!measure || (!isSpatial(measure) && fits < base.length * 0.3)))
      measure = "figure";
  }
  w.unitShown = fig?.spelled ?? null;
  const quantities = (labels: string[], weight: (label: string) => number) =>
    labels.flatMap((label) => {
      const q = read(label);
      return q ? [{ q, weight: weight(label) }] : [];
    });
  let docShape =
    measure && pair
      ? dominantShape(
          quantities(pair.isq.values, () => 1),
          measure,
        )
      : null;
  // A figure takes the document's values only in its own unit: a document in another unit says nothing of it.
  if (measure === "figure" && docShape && docShape.unit !== fig?.unit) docShape = null;
  const counted = parsed.filter((q) => q && countsFor(q, measure ?? "size")).length;
  // Temperatures come from the live ISQ or the document only: temperaturesFromLists.
  if (measure === "temperature") docShape = null;
  // The category document's ISQ makes an area, length or size a measurement whatever our own values look like.
  // A machine figure needs at least one number of its own too, so "Output" holding "Single", "Dual" stays text.
  const docMakesIt = Boolean(docShape) && (isSpatial(measure ?? "size") || counted > 0);
  if (measure && (docMakesIt || (base.length && counted / base.length >= 0.3))) {
    if (pair && !docShape && measure !== "temperature") {
      w.notes.push(
        `"${f.name}": the category document's "${pair.isq.name}" doesn't hold ${MEASURE_PLURAL[measure]}, so it wasn't used.`,
      );
      w.pair = null;
    }
    const weightOf = new Map<string, number>();
    for (const r of src.raws) {
      const share = Math.max(
        0,
        ...Object.values(r.demand),
        src.filled ? (r.listings / src.filled) * 100 : 0,
      );
      weightOf.set(r.label, Math.max(weightOf.get(r.label) ?? 0, share));
    }
    const ownShape = dominantShape(
      quantities(
        [...new Set([...base, ...src.raws.map((r) => r.label)])],
        (l) => 1 + (weightOf.get(l) ?? 0),
      ),
      measure,
    );
    const shape = docShape ?? ownShape;
    if (shape) {
      w.measure = measure;
      w.shape = shape;
      w.docShaped = Boolean(docShape);
      const axis = axisOf(f.name);
      const fit = (label: string): Quantity | string => {
        const q = read(label);
        return q ? conform(q, shape, axis) : "not a number with a unit";
      };
      w.fit = fit;
      w.keyOf = (label) => {
        const q = fit(label);
        return typeof q === "string" ? null : quantityKey(q);
      };
      const spell = (unit: string) => (unit === fig?.unit ? fig.spelled : unit);
      w.labelOf = (label) => {
        const q = fit(label);
        return typeof q === "string" ? label : write(formatQuantity(q, spell));
      };
      const dropped = base.flatMap((v) => {
        const q = fit(v);
        return typeof q === "string" ? [`${v} (${q})`] : [];
      });
      if (dropped.length)
        w.notes.push(
          `"${f.name}": left out ${dropped.join(", ")}; its values are ${shape.kind === "dims" ? `${shape.axes} numbers (${shape.axes === 2 ? "length x width" : "length x width x height"})` : `one number (${kindName(shape.kind)})`} in ${shape.unit}${docShape ? `, as in the category document's "${pair!.isq.name}"` : ""}.`,
        );
    }
  }

  // A count ISQ compares its values by number and writes them one way: "10", "10 Tray", "10 trays" are "10 Trays";
  // "Single Flavour" is "1 Flavor". A sum ("2+1 Flavour") and anything that isn't a count keep their own key.
  if (!w.measure) {
    const count = countOf(f.name, [...base, ...src.raws.map((r) => r.label)]);
    if (count) applyCount(w, count);
  }

  // 2 · one item per meaning, scored on everything the data holds under any of its spellings.
  w.groups = groupBy(src, w.keyOf);
  if (!w.measure && !w.count && !isBrandIsq(f)) countForms(w, base);
  const merged: string[] = [];
  for (const v of base) {
    const key = w.keyOf(v);
    if (!key) continue;
    const seen = w.items.find((it) => it.key === key);
    if (seen) {
      seen.origs.push(v);
      if (w.labelOf(v) !== seen.vc.value || !w.measure) merged.push(`${v} = ${seen.vc.value}`);
      continue;
    }
    w.items.push({
      key,
      origs: [v],
      vc: { value: w.labelOf(v), ...score(w.groups.get(key), src) },
    });
  }
  if (merged.length) w.notes.push(`"${f.name}": merged duplicates (${merged.join("; ")}).`);
  // Of the spellings that became one text value, show the one the data uses most; on a tie, the standard one
  // ("PUF" rather than "Puff").
  if (!w.measure && !w.count) {
    const same = (a: string, b: string) => write(a).toLowerCase() === write(b).toLowerCase();
    const used = (label: string) =>
      src.raws
        .filter((r) => same(r.label, label))
        .reduce((n, r) => n + r.listings + Math.max(0, ...Object.values(r.demand)), 0);
    for (const it of w.items) {
      if (it.origs.length < 2) continue;
      const best = [...it.origs].sort(
        (a, b) => used(b) - used(a) || Number(standardSpelling(b)) - Number(standardSpelling(a)),
      )[0]!;
      it.vc.value = w.labelOf(best);
    }
  }

  // A measurement's exact value inside one of its ranges is that range ("1000 L" beside "500 - 1000 L"): the range
  // already counts it (inRange), so it goes rather than overlap.
  // A temperature range is what one product runs across, not a group of settings: -40 °C stays beside -45 to -35 °C.
  if (w.measure && w.measure !== "temperature" && w.fit && !w.fromDoc) {
    const quantity = (it: Item) => {
      const q = w.fit!(it.vc.value);
      return typeof q === "object" ? q : null;
    };
    const ranges = w.items.map(quantity).filter((q): q is Quantity => Boolean(q?.range));
    const covered = w.items.filter((it) => {
      const q = quantity(it);
      if (!q || q.range || q.kind === "dims") return false;
      const n = q.nums[0]!;
      return ranges.some((r) =>
        r.range === "upto"
          ? n <= r.nums[0]!
          : r.range === "above"
            ? n >= r.nums[0]!
            : n >= r.nums[0]! && n <= r.nums[1]!,
      );
    });
    if (covered.length && covered.length < w.items.length) {
      w.items = w.items.filter((it) => !covered.includes(it));
      w.notes.push(
        `"${f.name}": left out ${covered.map((it) => it.vc.value).join(", ")}: inside a range it also shows.`,
      );
    }
  }

  // 3 · a measurement ISQ takes its values straight from the category document whenever the document has the
  // same measurement: the document's values, as written there (one spelling only), nothing of our own added.
  // The data only says how strong each one is. Without a matching document ISQ, ours stay, cleaned.
  const isRange = (it: Item) => {
    const q = w.fit?.(it.vc.value);
    return typeof q === "object" && q.range !== "";
  };
  const few = w.items.length < MIN_GOOD_MEASURES;
  const mixed = w.items.some(isRange) && !w.items.every(isRange);
  const why = few
    ? `only ${w.items.length} good value(s) in the data (${w.items.map((it) => it.vc.value).join(", ") || "none"})`
    : f.needs_new_isq
      ? "the model flagged it as needing work"
      : mixed
        ? `its values mix exact numbers and ranges (${w.items.map((it) => it.vc.value).join(", ")})`
        : "";
  if (w.measure && w.docShaped && w.pair && w.eligible) {
    const fromDoc: Item[] = [];
    for (const v of w.pair.isq.values) {
      if (isJunk(v)) continue;
      const key = w.keyOf(v);
      if (!key || fromDoc.some((it) => it.key === key)) continue;
      const own = w.items.find((it) => it.key === key);
      fromDoc.push({ key, origs: own?.origs ?? [], vc: docValue(w, w.labelOf(v), key) });
    }
    if (fromDoc.length >= MIN_VALUES) {
      const ours = w.items.map((it) => it.vc.value);
      const kept = fewest(fromDoc);
      w.notes.push(
        `"${f.name}": values taken from the category document's "${w.pair.isq.name}" (${kept.map((it) => it.vc.value).join(", ")})${kept.length < fromDoc.length ? `, ${kept.length} of its ${fromDoc.length}: those the data holds, then spread over the rest` : ""}${ours.length ? `; the data had ${ours.join(", ")}` : ""}.`,
      );
      w.items = kept;
      w.usedDoc = true;
      w.fromDoc = true;
    }
  } else if (w.measure && w.measure !== "temperature" && (few || mixed) && w.eligible) {
    w.warnings.push(
      `"${f.name}": ${why}, and the category document has no matching ISQ to take values from.`,
    );
  }

  mergeVariants(w);
  splitJoined(w);
  dropGenerics(w);
  return w;
}

/**
 * Text ISQs: values with the same words in another form or order are one ("Wall Mount" / "Wall Mounted", skill 16),
 * and so are two that differ by a word that says nothing ("Foot" / "Foot Operated", plainKey) and two that are written
 * the same. The stronger one stays (the first on a tie) and their numbers are added. Different words are never one
 * value: "Iron" and "Cast Iron", "Automatic" and "Semi Automatic" both stay.
 */
function mergeVariants(w: Work) {
  if (w.measure) return;
  const kept = new Map<string, Item>();
  const done: string[] = [];
  for (const it of [...w.items]) {
    const value = it.vc.value;
    const key = plainKey(value, w.f.name, w.mcat, w.shorts) ?? value.toLowerCase();
    const first = kept.get(key);
    if (!first) {
      kept.set(key, it);
      continue;
    }
    const stronger =
      LEVEL_RANK[it.vc.level] - LEVEL_RANK[first.vc.level] || shareOf(first) - shareOf(it);
    const [keep, drop] = stronger < 0 ? [it, first] : [first, it];
    absorb(w, keep, drop);
    kept.set(key, keep);
    w.items = w.items.filter((x) => x !== drop);
    done.push(`${drop.vc.value} counted as ${keep.vc.value}`);
  }
  if (done.length)
    w.notes.push(`"${w.f.name}": the same value in another form: ${done.join("; ")}.`);
}

/**
 * A document that lists every exact size (34 engine capacities, 30 kVA ratings) is cut to MAX_DOC_VALUES: the
 * values the data holds (by their share), then the others evenly spread over the list, in the document's order.
 */
function fewest(items: Item[]): Item[] {
  if (items.length <= MAX_DOC_VALUES) return items;
  const share = (it: Item) => Math.max(it.vc.fill_pct ?? 0, it.vc.demand_pct ?? 0);
  const held = items.filter((it) => share(it) > 0).sort((a, b) => share(b) - share(a));
  const keep = new Set(held.slice(0, MAX_DOC_VALUES));
  const rest = items.filter((it) => !keep.has(it));
  const room = MAX_DOC_VALUES - keep.size;
  for (let i = 0; i < room; i++) keep.add(rest[Math.floor((i * rest.length) / room)]!);
  return items.filter((it) => keep.has(it));
}

/**
 * A value taken from the category document: the level the data gives it (a range is scored on the exact values
 * inside it), and Medium at the least, so a value the data doesn't hold is still shown.
 */
function docValue(w: Work, value: string, key: string): ValueConfidence {
  const s = score(inRange(w, value) ?? w.groups.get(key), w.src);
  return {
    value,
    ...s,
    level: s.level === "Low" ? "Medium" : s.level,
    why: `${s.level === "Low" && s.listings === 0 && s.demand_pct === null ? "" : `${s.why} · `}from the category document's ${w.pair!.isq.name}`,
    source: "doc",
  };
}

/**
 * A range ("401 - 600 sq ft", "Above 1000 sq ft"): everything the data holds as an exact value inside it, so the
 * range is scored on the listings and searches it really covers. undefined for a value that isn't a range.
 */
function inRange(w: Work, value: string): Group | undefined {
  const q = w.fit?.(value);
  if (typeof q !== "object" || !q.range || q.kind === "dims") return undefined;
  const [a, b] = q.nums as [number, number | undefined];
  const inside = (n: number) =>
    q.range === "upto" ? n <= a : q.range === "above" ? n > a : n >= a && n <= (b ?? a);
  const g: Group = { demand: {}, listings: 0 };
  for (const r of w.src.raws) {
    const rq = w.fit!(r.label);
    if (typeof rq !== "object" || rq.kind === "dims") continue;
    // The same range written in the data, or an exact value inside it.
    const same = rq.range !== "" && quantityKey(rq) === quantityKey(q);
    if (!same && (rq.range !== "" || !inside(rq.nums[0]!))) continue;
    for (const [src, share] of Object.entries(r.demand))
      g.demand[src] = (g.demand[src] ?? 0) + share;
    g.listings += r.listings;
  }
  return g;
}

const shareOf = (it: Item) => Math.max(it.vc.fill_pct ?? 0, it.vc.demand_pct ?? 0);

/** `drop` is the same value as `keep`: its numbers are added to keep's, and the level is worked out again. */
function absorb(w: Work, keep: Item, drop: Item) {
  const listings = (keep.vc.listings ?? 0) + (drop.vc.listings ?? 0);
  const fill =
    listings && w.src.filled ? Math.min(100, round1((listings / w.src.filled) * 100)) : null;
  const demand =
    keep.vc.demand_pct == null && drop.vc.demand_pct == null
      ? null
      : Math.min(100, round1((keep.vc.demand_pct ?? 0) + (drop.vc.demand_pct ?? 0)));
  const level = [levelFor(demand, fill, listings), keep.vc.level, drop.vc.level].sort(
    (a, b) => LEVEL_RANK[a] - LEVEL_RANK[b],
  )[0]!;
  keep.vc = {
    ...keep.vc,
    level,
    fill_pct: fill,
    listings,
    demand_pct: demand,
    why: `${keep.vc.why} · counted with "${drop.vc.value}"`,
  };
  keep.origs.push(...drop.origs);
}

/** What joins two options in one value: "Analog+Digital", "PPGI / PPGL", "MS and SS". Not "with": "MS with GI" is one. */
const JOINS = /\s*[/+&,|]\s*|\s+(?:and|plus)\s+/i;

/** "Anti Fog Anti Scratch" as the two values of its list it is made of, each of 2 words or more; else null. */
function apart(w: Work, it: Item): string[] | null {
  const plain = (s: string) =>
    s
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter(Boolean)
      .join(" ");
  const all = plain(it.vc.value);
  const others = w.items
    .filter((x) => x !== it && plain(x.vc.value).includes(" "))
    .map((x) => x.vc.value);
  for (const a of others)
    for (const b of others) if (a !== b && all === `${plain(a)} ${plain(b)}`) return [a, b];
  return null;
}

/**
 * Text ISQs: a value that only joins others of its list ("Analog+Digital" beside "Analog" and "Digital") is no option
 * of its own. It goes, and its products count under each. One written with "+", "&" or "and" stays when it is on as
 * many products as one of its parts, and more than 1: then it is sold as a thing of its own ("RO + UV"). Two values of
 * several words each may have nothing between them ("Anti Fog Anti Scratch"). Written with "/" beside only one of its
 * parts ("LLDPE / Roto" beside "LLDPE"), the other part becomes a value; when that part is cut short ("Wall / Floor
 * Mounted"), it is only counted under the one there, if that is on more products. The document's and the live ISQ's own
 * options stay.
 */
function splitJoined(w: Work) {
  if (w.measure) return;
  const keyOf = (value: string) => plainKey(value, w.f.name, w.mcat, w.shorts);
  const done: string[] = [];
  const more: string[] = [];
  for (const it of [...w.items]) {
    if (it.vc.source === "doc" || it.vc.source === "live") continue;
    const said = apart(w, it) ?? it.vc.value.split(JOINS).filter(Boolean);
    if (said.length < 2) continue;
    const parts = said.map((p) => w.items.find((x) => x !== it && keyOf(x.vc.value) === keyOf(p)));
    const into = [...new Set(parts)].filter((x) => x !== undefined);
    const missing = said.filter((_, i) => !parts[i]);
    if (!into.length || (missing.length ? isBrandIsq(w.f) : into.length < parts.length)) continue;
    const products = it.vc.listings ?? 0;
    const either = /[/,|]/.test(it.vc.value);
    if (missing.length) {
      const length = (s: string) => s.split(/\s+/).length;
      const whole = missing.every(
        (p) =>
          !isJunk(p) &&
          (/^[A-Z]{2,6}$/.test(p) || into.every((x) => length(p) >= length(x.vc.value))),
      );
      // "1310/1490/1550 nm": numbers aren't options of their own.
      if (!either || !products || missing.some((p) => !/[a-z]{2}/i.test(p))) continue;
      if (!whole && into.some((x) => products > (x.vc.listings ?? 0))) continue;
      if (whole)
        for (const p of missing) {
          const key = w.keyOf(p);
          if (!key || w.items.some((x) => x.key === key)) continue;
          const g = w.groups.get(key) ?? { demand: {}, listings: 0 };
          const both = {
            ...g,
            listings: Math.min(g.listings + products, w.src.filled || Infinity),
          };
          w.items.push({ key, origs: [], vc: { value: w.labelOf(p), ...score(both, w.src) } });
          more.push(p);
        }
    }
    if (!either && products > 1 && into.some((x) => products >= (x.vc.listings ?? 0))) continue;
    for (const x of into) {
      if (!products) break;
      const listings = Math.min((x.vc.listings ?? 0) + products, w.src.filled || Infinity);
      const fill = w.src.filled ? round1((listings / w.src.filled) * 100) : null;
      const by = levelFor(x.vc.demand_pct ?? null, fill, listings);
      const rest = x.vc.why
        .split(" · ")
        .filter((t) => !/of the listings that fill |^on no product|^Not seen in/.test(t));
      x.vc = {
        ...x.vc,
        level: LEVEL_RANK[by] < LEVEL_RANK[x.vc.level] ? by : x.vc.level,
        listings,
        fill_pct: fill,
        why: [
          ...rest,
          `${fill}% of the listings that fill ${w.src.spec ?? w.f.name} (${listings})`,
          `${it.vc.value} counted under each`,
        ].join(" · "),
      };
    }
    w.items = w.items.filter((x) => x !== it);
    w.rejected.add(it.key);
    done.push(`${it.vc.value} counted under ${into.map((x) => x.vc.value).join(" and ")}`);
  }
  if (done.length) w.notes.push(`"${w.f.name}": joined values: ${done.join("; ")}.`);
  if (more.length) w.notes.push(`"${w.f.name}": added from the joined values: ${more.join(", ")}.`);
}

/** Does the live ISQ list this value? Read when asked, as a count or a measurement has keys of its own by then. */
const isAsked = (w: Work, key: string) => w.asked.some((v) => w.keyOf(v) === key);

/** Is the general word on more products (with no products: more searched) than the specific ones together? */
const leads = (
  a: Pick<ValueConfidence, "listings" | "demand_pct">,
  specifics: Pick<ValueConfidence, "listings" | "demand_pct">[],
) => {
  const sum = (of: (v: (typeof specifics)[number]) => number) =>
    specifics.reduce((n, v) => n + of(v), 0);
  const listings = sum((v) => v.listings ?? 0);
  return a.listings || listings
    ? (a.listings ?? 0) > listings
    : (a.demand_pct ?? 0) > sum((v) => v.demand_pct ?? 0);
};

/** A general word and one of its kinds, a number aside: "Single" is not what "2 in 1" and "5 in 1" are kinds of. */
const isKind = (general: string, kind: string, shorts?: ShortForms) =>
  valueTokens(general, shorts).some((t) => /[a-z]/.test(t)) && isGenericOf(general, kind, shorts);

/** The kinds that make this value a general word that goes (dropGenerics), or null when it stays. */
function generalOf(w: Work, it: Pick<Item, "key" | "vc">): ValueConfidence[] | null {
  if (it.vc.listings && isAsked(w, it.key)) {
    it.vc.in_live = true;
    return null;
  }
  const kinds = w.items
    .filter((b) => b.key !== it.key && isKind(it.vc.value, b.vc.value, w.shorts))
    .map((b) => b.vc);
  return kinds.length < 2 || leads(it.vc, kinds) ? null : kinds;
}

/**
 * Text ISQs: a general word beside several of its kinds ("Wood" beside "Pine Wood" and "Teak Wood") goes, as the kinds
 * are the real options, unless it is on more products than they are together ("Foam" on 5, "PE Foam" and "Acrylic
 * Foam" on 1 each), or the buyer ISQ lists it and a product has it: then buyers pick it as it is ("Glass" on 7). Beside
 * one kind only, both stay: they are two values.
 */
function dropGenerics(w: Work) {
  if (w.measure) return;
  const done: string[] = [];
  for (const a of [...w.items]) {
    const kinds = generalOf(w, a);
    if (!kinds) continue;
    w.items = w.items.filter((x) => x !== a);
    w.rejected.add(a.key);
    done.push(
      `${a.vc.value} dropped (${kinds.map((v) => v.value).join(", ")} are the specific ones)`,
    );
  }
  if (done.length) w.notes.push(`"${w.f.name}": general beside specific: ${done.join("; ")}.`);
}

/**
 * The ISQ's name says it holds this value: "Powder Coated" answers "Coating" better than "Material", and "Fully
 * Automatic" answers "Automation Grade" better than "Machine Type".
 */
export function nameFits(isq: string, value: string): boolean {
  if (/\bautomation\b/i.test(isq) && /\b(automatic|manual)\b/i.test(value)) return true;
  const own = new Set(nameTokens(isq).map(fold));
  return valueTokens(value).some((t) => t !== "machine" && own.has(fold(t)));
}

const strong = (w: Work) => w.items.filter((it) => it.vc.level !== "Low");
const highs = (w: Work) => w.items.filter((it) => it.vc.level === "High");

/** Is this ISQ thin (so the category document may be used on it)? */
const isThin = (w: Work) => highs(w).length <= THIN_HIGH;

/** Does the category document list this value? null for an ISQ that isn't checked against it (validate). */
function docLists(w: Work): ((key: string, value: string) => boolean) | null {
  if (!w.eligible || w.mergedInto || w.measure || w.fromDoc || !w.pair) return null;
  if (BRAND_ISQ.test(w.f.name.trim())) return null;
  const doc = w.pair.isq.values.filter((v) => !isJunk(v));
  if (!doc.length) return null;
  const keys = new Set(doc.map((v) => w.keyOf(v)));
  return (key, value) => keys.has(key) || doc.some((d) => isInside(value, d) || isInside(d, value));
}

/**
 * Text ISQs paired with the category document: every value is checked against the document's. One it lists (the
 * same value, or a more general or more specific form of it) is marked `in_doc`. One it doesn't list stays only
 * when the data vouches for it: MEDIUM_AT % of the keyword demand, or MIN_VOUCH_LISTINGS listings. What is left is
 * one seller's wording ("Sailent Air Compressor" under Compressor Type), and goes. One that the live ISQ (input 4)
 * lists and a product has stays too: it is High (show-rules.ts). Brands have their own list.
 */
function validate(w: Work) {
  const listed = docLists(w);
  if (!listed) return;
  const { isq, values } = w.pair!;
  const vouched = (demand: number | null | undefined, listings: number | undefined) =>
    (demand ?? 0) >= MEDIUM_AT || (listings ?? 0) >= MIN_VOUCH_LISTINGS;

  const out: Item[] = [];
  let found = 0;
  for (const it of w.items) {
    const ok = it.origs.some((o) => values.has(o)) || listed(it.key, it.vc.value);
    it.vc = { ...it.vc, in_doc: ok };
    if (ok) found++;
    else if (!vouched(it.vc.demand_pct, it.vc.listings) && !(it.vc.listings && isAsked(w, it.key)))
      out.push(it);
  }
  // The listings can't bring back, or add, a value neither side vouches for.
  for (const r of w.src.raws) {
    const key = w.keyOf(r.label);
    if (!key || listed(key, r.label)) continue;
    const s = score(w.groups.get(key), w.src);
    if (!vouched(s.demand_pct, s.listings) && !isAsked(w, key)) w.rejected.add(key);
  }
  if (found) w.usedDoc = true;
  if (out.length) w.items = w.items.filter((it) => !out.includes(it));
  w.notes.push(
    `"${w.f.name}": checked against the category document's "${isq.name}": ${found} value(s) listed there${out.length ? `; left out ${out.map((it) => it.vc.value).join(", ")}: not listed, and on fewer than ${MIN_VOUCH_LISTINGS} listings with little keyword demand` : ""}.`,
  );
}

/** 3 · thin ISQ: listing values the keywords missed, then the category document (lift, then add). */
function boost(w: Work) {
  if (!w.eligible || w.mergedInto || w.fromDoc || !isThin(w)) return;
  const lifted: string[] = [];
  const pair = w.pair && (!w.measure || w.docShaped) ? w.pair : null;

  if (pair) {
    const docKeys = new Map<string, string>();
    for (const v of pair.isq.values) {
      const key = w.keyOf(v);
      if (key && !docKeys.has(key)) docKeys.set(key, w.labelOf(v));
    }
    for (const it of w.items) {
      if (it.vc.level === "High" || it.vc.source === "doc") continue;
      const paired = it.origs.map((o) => pair.values.get(o)).find(Boolean);
      const found = docKeys.get(it.key) ?? (paired ? w.labelOf(paired) : undefined);
      if (!found) continue;
      // Our wording stays when the document's adds a figure ours doesn't have: "Electric" is not
      // "0.5 kW Electric", which is one of several ratings the document wrote into one value. It also stays when
      // the document's is no option (over MAX_VALUE_WORDS, junk): "Stainless Steel" isn't its whole sentence.
      const docLabel =
        isJunk(found) || (!w.measure && hasFigure(found) && !hasFigure(it.vc.value))
          ? it.vc.value
          : found;
      const to = lift(it.vc.level);
      lifted.push(
        `${it.vc.value}${docLabel !== it.vc.value ? ` → ${docLabel}` : ""} (${it.vc.level} → ${to})`,
      );
      it.vc = {
        ...it.vc,
        value: docLabel,
        level: to,
        why: `${it.vc.why} · listed in the category document's ${pair.isq.name}`,
        lifted: true,
        in_doc: true,
      };
      w.usedDoc = true;
    }
    // Two of our spellings the document writes one way ("3 Phase" and "Three Phase" → "Three Phase") are one value.
    const byLabel = new Map<string, Item>();
    for (const it of [...w.items]) {
      const k = valueKey(it.vc.value);
      const keep = byLabel.get(k);
      if (!keep) {
        byLabel.set(k, it);
        continue;
      }
      absorb(w, keep, it);
      w.items = w.items.filter((x) => x !== it);
    }
  }

  let room = Math.min(MAX_ADDED, Math.max(0, THIN_TARGET - strong(w).length));
  const added: string[] = [];
  // What sellers fill comes in beside a value it has a word in common with; the document's own only fills gaps.
  const fits = (label: string, key: string, sold = false) =>
    !w.items.some(
      (it) =>
        it.key === key ||
        (!w.measure &&
          (sameOption(label, it.vc.value, w.f.name, w.mcat) ||
            (!sold && (isGenericOf(label, it.vc.value) || isGenericOf(it.vc.value, label))))),
    );

  // Real data first: what sellers fill that the keywords didn't name, when it is at least Medium.
  if (room > 0) {
    const fromListings: Item[] = [];
    for (const r of w.src.raws) {
      if (r.listings <= 0) continue;
      const key = w.keyOf(r.label);
      if (!key || isJunk(r.label) || w.rejected.has(key)) continue;
      if (fromListings.some((it) => it.key === key)) continue;
      const s = score(w.groups.get(key), w.src);
      if (s.level === "Low") continue;
      fromListings.push({
        key,
        origs: [],
        vc: { value: w.labelOf(r.label), ...s, source: "listing" },
      });
    }
    for (const it of sorted(fromListings)) {
      if (room <= 0) break;
      if (!fits(it.vc.value, it.key, true) || (!w.measure && generalOf(w, it))) continue;
      w.items.push(it);
      added.push(`${it.vc.value} (${it.vc.level}, on listings)`);
      room--;
    }
  }
  if (room > 0 && pair) {
    for (const v of pair.isq.values) {
      if (room <= 0) break;
      if (isJunk(v)) continue;
      const key = w.keyOf(v);
      const label = w.labelOf(v);
      // A document value already paired with one of ours is that value, not a new one.
      if (!key || !fits(label, key) || [...pair.values.values()].includes(v)) continue;
      const vc = docValue(w, label, key);
      w.items.push({ key, origs: [], vc });
      added.push(`${label} (${vc.level}, category document)`);
      w.usedDoc = true;
      room--;
    }
  }
  if (lifted.length)
    w.notes.push(`"${w.f.name}" was thin: the category document confirmed ${lifted.join(", ")}.`);
  if (added.length) w.notes.push(`"${w.f.name}" was thin: added ${added.join(", ")}.`);
}

/**
 * Text ISQs that aren't thin: a value many products have and the list doesn't ("Ethernet" on 4 of 17) is added, at the
 * level the data gives it. Which 6 are shown is decided as always (topValues). Not one that only says the product's name.
 */
function addCommon(w: Work) {
  if (!w.eligible || w.mergedInto || w.measure || w.count || w.fromDoc || w.fromLive) return;
  if (isBrandIsq(w.f) || NAMES_ISQ.test(w.f.name) || !w.items.length) return;
  const product = new Set(valueTokens(w.mcat).map(fold));
  const added: string[] = [];
  for (const r of [...w.src.raws].sort((a, b) => b.listings - a.listings)) {
    if (added.length >= MAX_ADDED) break;
    const key = w.keyOf(r.label);
    if (!key || isJunk(r.label) || hasFigure(r.label) || w.rejected.has(key)) continue;
    const s = score(w.groups.get(key), w.src);
    if ((s.listings ?? 0) < COMMON_LISTINGS || (s.fill_pct ?? 0) < COMMON_FILL) continue;
    if (valueTokens(r.label).every((t) => product.has(fold(t)))) continue;
    const it: Item = {
      key,
      origs: [],
      vc: { value: w.labelOf(r.label), ...s, source: "listing" },
    };
    const there = w.items.some(
      (x) => x.key === key || sameOption(it.vc.value, x.vc.value, w.f.name, w.mcat),
    );
    if (there || generalOf(w, it)) continue;
    w.items.push(it);
    added.push(`${it.vc.value} (${s.listings})`);
  }
  if (added.length)
    w.notes.push(`"${w.f.name}": added what many products have: ${added.join(", ")}.`);
}

// ───────────────────────────── 4 · a text ISQ that mixes figures with words ─────────────────────────────

/** A value with a number and a unit in it ("1 HP", "0.5 kW Electric"); counts like "2 Seater" have none. */
const hasFigure = (v: string) => figuresIn(v).length > 0;

/**
 * This ISQ in the live ISQs (input 4): the same name (ignoring filler words like "Type"), one name inside the
 * other, or else the one live ISQ that shares the most values with it (a tie is none).
 */
function liveFor(w: Work, live: DocMcat): DocMcat["isqs"][number] | null {
  const mine = nameTokens(w.f.name).join(" ");
  const named = live.isqs.find((q) => nameTokens(q.name).join(" ") === mine);
  if (named) return named;
  const own = new Set(nameTokens(w.f.name));
  const inside = live.isqs.filter((q) => {
    const t = nameTokens(q.name);
    return (
      t.length > 0 &&
      own.size > 0 &&
      (t.every((x) => own.has(x)) || [...own].every((x) => t.includes(x)))
    );
  });
  if (inside.length === 1) return inside[0]!;
  const keys = new Set(w.items.map((it) => it.key));
  const scored = live.isqs
    .map((q) => ({ q, n: q.values.filter((v) => keys.has(w.keyOf(v) ?? "")).length }))
    .filter((x) => x.n >= 2)
    .sort((a, b) => b.n - a.n);
  return scored[0] && scored[0].n !== scored[1]?.n ? scored[0].q : null;
}

/** A name that counts something: "Number of Trays", "No. of Decks", "Capacity (Trays)", "Tray Count". */
const COUNT_NAME = /\b(number|no|nos|count|capacity)\b/i;
const COUNT_FILLER = new Set([
  "number",
  "no",
  "nos",
  "count",
  "capacity",
  "of",
  "the",
  "per",
  "and",
]);
/** Number words a count can be written with: "Single Flavour" is 1 flavour, "Double Trolley" 2 trolleys. */
const NUMBER_WORDS: Record<string, number> = {
  one: 1,
  single: 1,
  two: 2,
  double: 2,
  dual: 2,
  twin: 2,
  three: 3,
  triple: 3,
  four: 4,
  five: 5,
  six: 6,
};
/** "24 Tray", "Single Flavour", "2+1 Flavour": a number (or number word, or a sum) and a noun. */
const COUNT_VALUE = /^(\d+(?:\.\d+)?|\d+\s*\+\s*\d+|[a-z]+)\s+([a-z]+)$/i;
/** A count word without its plural or its British spelling: "Flavours" and "Flavor" are one, "Trays" is "tray". */
const countStem = (word: string) => {
  const s = stem(word.toLowerCase()).replace(/our$/, "or");
  return COUNT_SYNONYMS[s] ?? s;
};
/** Words sellers use for one counted thing: "4 Seater" is 4 seats, "Two Lamp" 2 lights, "33 Cavity" 33 cubes. */
const COUNT_SYNONYMS: Record<string, string> = {
  seater: "seat",
  lamp: "light",
  storey: "floor",
  cavity: "cube",
  cavitie: "cube",
  grid: "cube",
};

interface Count {
  stem: string;
  singular: string;
  plural: string;
  /** The name states the noun, so a bare "5" is 5 of it. */
  bare: boolean;
}

/**
 * The noun a name states it counts: "Number of Trays", "No. of Decks", "Capacity (Trays)", "Tray Count", or a
 * thing a machine has a number of ("Tray Capacity", "Trolley Capacity": COUNT_NOUN).
 */
function namedNoun(name: string): string | null {
  const measure = measureKind(name);
  if (measure && isSpatial(measure)) return null;
  return (
    name.match(/\b(?:number|no\.?|nos\.?)\s+of\s+([a-z]+)/i)?.[1] ??
    countedInBrackets(name)?.split(/\s+/).pop() ??
    name.match(/\b([a-z]+)\s+count\b/i)?.[1] ??
    name.match(/^([a-z]+s)\s+per\s+[a-z]+$/i)?.[1] ??
    name.match(COUNT_NOUN)?.[0] ??
    null
  );
}

/** A value as a count of the noun: its number, or null for a sum ("2+1 Flavour"), which is kept as written. */
function countIn(value: string, count: Count): { n: number | null } | null {
  const v = value.trim();
  if (count.bare && /^\d+$/.test(v)) return { n: Number(v) };
  // The ground floor is one: "G+1" has 2 floors.
  if (count.stem === "floor") {
    if (/^ground floor( only)?$/i.test(v)) return { n: 1 };
    const above = unitSpelling(v).match(/^G\+(\d+)$/)?.[1];
    if (above) return { n: Number(above) + 1 };
  }
  const m = v.match(COUNT_VALUE);
  if (!m || countStem(m[2]!) !== count.stem) return null;
  const num = m[1]!.toLowerCase();
  if (num.includes("+")) return { n: null };
  if (/^\d/.test(num)) return { n: Number(num) };
  return num in NUMBER_WORDS ? { n: NUMBER_WORDS[num]! } : null;
}

const makeCount = (word: string, bare: boolean): Count => {
  const plural = /s$/i.test(word)
    ? word
    : /[^aeiou]y$/i.test(word)
      ? word.replace(/y$/i, "ies")
      : `${word}s`;
  // "Lanes" → "Lane", "Boxes" → "Box", "Trays" → "Tray".
  const singular = /[^aeiou]ies$/i.test(plural)
    ? plural.replace(/ies$/i, "y")
    : /(s|x|z|ch|sh)es$/i.test(plural)
      ? plural.slice(0, -2)
      : plural.slice(0, -1);
  return { stem: countStem(word), singular, plural, bare };
};

/** A count ISQ compares its values by number and writes them one way ("10", "10 tray" → "10 Trays"). */
function applyCount(w: Work, count: Count) {
  w.count = count;
  // Floors are written the way this ISQ's data writes them: "G+1" when it has any such value.
  const ground =
    count.stem === "floor" &&
    [...w.f.values, ...w.src.raws.map((r) => r.label)].some((l) =>
      /^G\+[1-9]/.test(unitSpelling(l)),
    );
  w.keyOf = (label) => {
    const n = countIn(label, count)?.n;
    return n != null ? `#${n} ${count.stem}` : valueKey(label) || null;
  };
  w.labelOf = (label) => {
    const n = countIn(label, count)?.n;
    if (ground && n != null && n > 1) return `G+${n - 1}`;
    return n != null ? `${n} ${n === 1 ? count.singular : count.plural}` : tidy(label);
  };
}

/**
 * A live ISQ's or the category document's values as this ISQ's items: in the list's order and wording (one
 * spelling: "4 Tray" is "4 Trays" in a count ISQ), each scored on the data (a range on the values inside it) and
 * Medium at the least. The list is someone's choice of options, so nothing in it is dropped as a duplicate.
 */
function listItems(w: Work, values: string[], source: "live" | "doc", from: string): Item[] {
  const items: Item[] = [];
  for (const v of values) {
    if (isJunk(v)) continue;
    const key = w.keyOf(v);
    if (!key || items.some((it) => it.key === key)) continue;
    const own = w.items.find((it) => it.key === key);
    const label = w.labelOf(v);
    const s = score(inRange(w, label) ?? w.groups.get(key), w.src);
    items.push({
      key,
      origs: own?.origs ?? [],
      vc: {
        value: label,
        ...s,
        level: s.level === "Low" ? "Medium" : s.level,
        why: `${s.level === "Low" && s.listings === 0 && s.demand_pct === null ? "" : `${s.why} · `}from ${from}`,
        source,
      },
    });
  }
  return items;
}

/**
 * What a count ISQ counts: the noun its name states ("Capacity (Trays)", which also makes a bare "5" a count), or
 * else the name word most of its values count ("Size" no, "Tray Capacity" with "4 Tray", "6 Trays" yes). Written
 * as the name has it ("Tray" / "Trays"). null when the name isn't a count or fewer than two values are.
 */
function countOf(name: string, labels: string[]): Count | null {
  const named = namedNoun(name);
  if (named) {
    const c = makeCount(named, true);
    if (labels.filter((l) => countIn(l, c)).length >= 2) return c;
  }
  if (!COUNT_NAME.test(name)) return null;
  let best: { word: string; n: number } | null = null;
  for (const word of name.match(/[a-z]+/gi) ?? []) {
    if (word.length < 3 || COUNT_FILLER.has(word.toLowerCase())) continue;
    const c = makeCount(word, false);
    const n = labels.filter((l) => countIn(l, c)).length;
    if (n >= 2 && (!best || n > best.n)) best = { word, n };
  }
  return best ? makeCount(best.word, false) : null;
}

/** An ISQ that says what powers or heats the machine: "Power Source", "Fuel Type", "Heating Source". */
const SOURCE_NAME =
  /\b(power|fuel|energy|heating|heat)\s*(source|type|medium)\b|\bfuel\b|\bheating\s*method\b/i;
/** What powers or heats a machine. A value of a source ISQ without one of these is something else. */
const SOURCE_WORD =
  /\b(electric\w*|gas|lpg|png|cng|lng|diesel|petrol|gasoline|kerosene|wood|coal|charcoal|biomass|pellets?|solar|steam|induction|oil|manual|hand|engine|motor|battery|generator|hydraulic|pneumatic|tractor|pto|thermic)\b/i;
/** Sources an MCAT's name can fix: an "Electric Rotary Rack Oven" is electric. */
const ENERGY_WORD = /\b(electric|gas|lpg|diesel|petrol|wood|coal|solar|steam|induction)\b/gi;

/**
 * A text ISQ that holds two attributes keeps only its own (values a buyer would choose between):
 * - the MCAT itself is not one of its options: "Dough Mixers" under the Dough Mixers MCAT's Mixer Type;
 * - values that mix figures with words ("0.5 kW Electric", "Gas", "1 HP", "20 kW" under Power Source);
 * - a count ISQ with values that aren't counts ("Conical Rounder" and "10 Kg/Hour" among "24 Tray", "40 Trays"),
 *   or whose name counts something its values don't ("Tray Capacity" holding kg/hr);
 * - a power or fuel source ISQ with values that aren't sources ("Liner", "Milking Cluster" beside "Electric").
 * With the live ISQ in input 4, such an ISQ takes the live ISQ's values, scored on the data and Medium at the
 * least. Without one, what doesn't belong goes: the figures when words are most of the values (when figures are
 * most, it is left as it is, with a warning); a count ISQ's other values when counts are at least two thirds; a
 * count ISQ whose values are all figures has nothing left; a source ISQ's non-sources. Last, a source the MCAT's
 * name fixes ("Electric Rotary Rack Oven") leaves only the values that have it; fewer than 2, and the ISQ isn't
 * shown — the MCAT's name already says it.
 */
function declutter(w: Work, live: DocMcat | null, mcat: string) {
  if (!w.eligible || w.mergedInto || w.measure) return;
  const list = (items: Item[]) => items.map((it) => it.vc.value).join(", ");

  // The buyer form asks Yes / No ("Nitrogen Flushing") and ours come from another spec ("Packaging Type"): no answers.
  const asks = live ? liveFor(w, live) : null;
  const yesNo = (v: string) => /^(yes|no)\b/i.test(v.trim());
  const answers = (asks?.values ?? []).filter((v) => !isOther(v));
  const about = new Set(nameTokens(w.f.name));
  if (
    answers.length &&
    answers.every(yesNo) &&
    w.src.spec &&
    !nameTokens(w.src.spec).some((t) => about.has(t)) &&
    !w.items.some((it) => yesNo(it.vc.value))
  ) {
    w.notes.push(
      `"${w.f.name}": left out ${list(w.items)}: the buyer form asks Yes / No, and these come from ${w.src.spec}.`,
    );
    w.items = [];
    return;
  }

  // The MCAT itself is not one of its options.
  const mcatTokens = new Set(valueTokens(mcat));
  // Nor is "Label" under Label Type, for Screen Printed Labels.
  const kindOf = valueTokens(/^(.+?)\s+types?$/i.exec(w.f.name.trim())?.[1] ?? "");
  const itself = w.items.filter((it) => {
    const t = valueTokens(it.vc.value);
    if (AUTOMATION_LEVEL.test(it.vc.value.trim()) || !t.every((x) => mcatTokens.has(x)))
      return false;
    return t.length >= 2 || (t.length === 1 && t.join(" ") === kindOf.join(" "));
  });
  if (itself.length) {
    w.items = w.items.filter((it) => !itself.includes(it));
    w.notes.push(`"${w.f.name}": left out ${list(itself)}: that is the MCAT itself.`);
  }

  const figures = w.items.filter((it) => hasFigure(it.vc.value));
  const words = w.items.filter((it) => !hasFigure(it.vc.value));
  const mixed = figures.length > 0 && words.length > 0;
  const kept = mixed && words.length >= figures.length ? words : w.items;
  const count = w.count;
  const counts = count ? kept.filter((it) => countIn(it.vc.value, count)) : [];
  const strays = count ? kept.filter((it) => !countIn(it.vc.value, count)) : [];
  // Counts must be a clear majority before anything else in a count ISQ is called a stray.
  const strayCounts = Boolean(count) && strays.length > 0 && counts.length >= 2 * strays.length;
  const noun = namedNoun(w.f.name);
  const wrongUnit = Boolean(noun) && !count && figures.length > 0 && words.length === 0;
  const source = SOURCE_NAME.test(w.f.name) && w.items.some((it) => SOURCE_WORD.test(it.vc.value));
  const nonSources = source ? kept.filter((it) => !SOURCE_WORD.test(it.vc.value)) : [];

  if (mixed || strayCounts || wrongUnit || nonSources.length) {
    const why = [
      mixed ? `figures (${list(figures)}) with words (${list(words)})` : "",
      strayCounts
        ? `${count!.plural.toLowerCase()} (${list(counts)}) with other things (${list(strays)})`
        : "",
      wrongUnit ? `figures (${list(figures)}) under a name that counts ${noun!.toLowerCase()}` : "",
      nonSources.length ? `things that aren't power or fuel sources (${list(nonSources)})` : "",
    ]
      .filter(Boolean)
      .join(", and ");
    const isq = live ? liveFor(w, live) : null;
    if (isq) {
      // A name that counts something writes the live counts one way too ("2 Tray" → "2 Trays").
      if (!w.count && noun) applyCount(w, makeCount(noun, true));
      const items = listItems(w, isq.values, "live", `the live ISQ ${isq.name}`);
      if (items.length >= MIN_VALUES) {
        w.notes.push(
          `"${w.f.name}": its values mixed ${why}, so they were taken from the live ISQ "${isq.name}" (input 4): ${list(items)}.`,
        );
        w.items = items;
        w.fromLive = isq.name;
        fixedSource(w, mcat);
        return;
      }
    }

    // Without a live ISQ: what doesn't belong goes.
    if (mixed) {
      // One word among a capacity's figures ("Small" beside "5 m³", "10 m³", "100 m³") isn't one of them.
      const plain = words.filter((it) => !/\d/.test(it.vc.value));
      if (plain.length === 1 && figures.length >= 3 && measureKind(w.f.name)) {
        w.items = w.items.filter((it) => it !== plain[0]);
        w.notes.push(`"${w.f.name}": left out ${list(plain)}: its other values are figures.`);
        return;
      }
      if (words.length < figures.length && !wrongUnit) {
        w.warnings.push(
          `"${w.f.name}" mixes figures (${list(figures)}) with words (${list(words)}), and input 4 has no live ISQ for it to take values from.`,
        );
        return;
      }
      const kinds = [
        ...new Set(
          figures.flatMap((it) =>
            figuresIn(it.vc.value).map((q) => KIND_PLURAL[q.kind as keyof typeof KIND_PLURAL]),
          ),
        ),
      ];
      w.items = words;
      w.notes.push(
        `"${w.f.name}": left out ${list(figures)}: ${kinds.join(" and ")}, not ${w.f.name} values.`,
      );
    }
    if (wrongUnit) {
      w.items = [];
      w.notes.push(
        `"${w.f.name}": its values (${list(figures)}) are figures, but its name counts ${noun!.toLowerCase()}, so it isn't shown.`,
      );
    }
    if (strayCounts) {
      w.items = w.items.filter((it) => !strays.includes(it));
      w.notes.push(
        `"${w.f.name}": left out ${list(strays)}: not numbers of ${count!.plural.toLowerCase()}.`,
      );
    }
    if (nonSources.length) {
      w.items = w.items.filter((it) => !nonSources.includes(it));
      w.notes.push(`"${w.f.name}": left out ${list(nonSources)}: not power or fuel sources.`);
    }
  }
  fixedSource(w, mcat);
}

/**
 * A source the MCAT's name fixes: under an "Electric Rotary Rack Oven", a power source without "Electric" ("Gas",
 * "Wood") contradicts the MCAT and goes. With fewer than 2 values left the ISQ isn't shown: the name says it.
 */
function fixedSource(w: Work, mcat: string) {
  if (!SOURCE_NAME.test(w.f.name)) return;
  const fixed = [...new Set((mcat.match(ENERGY_WORD) ?? []).map((x) => x.toLowerCase()))];
  if (!fixed.length) return;
  const has = (v: string) => fixed.some((x) => new RegExp(`\\b${x}`, "i").test(v));
  const against = w.items.filter((it) => !has(it.vc.value));
  if (!against.length) return;
  w.items = w.items.filter((it) => has(it.vc.value));
  w.notes.push(
    `"${w.f.name}": left out ${against.map((it) => it.vc.value).join(", ")}: the MCAT's name says ${fixed.join(" / ")}${w.items.length < MIN_VALUES ? ", so this ISQ isn't shown" : ""}.`,
  );
}

/**
 * Numeric values are listed smallest first: a measurement by its numbers ("4 x 4 ft" before "4 x 6 ft" before
 * "10 x 10 ft"; a range by where it starts, "Up to …" first and "Above …" last), and text values that all begin
 * with a number ("2 Seater", "10 Seater", "1 BHK") by that number. Other values keep the order given (best first).
 */
function inOrder(w: Work, items: Item[]): Item[] {
  const byNumbers = (keyed: { it: Item; at: number[] }[]) =>
    keyed
      .map((k, i) => ({ ...k, i }))
      .sort((a, b) => {
        for (let j = 0; j < Math.max(a.at.length, b.at.length); j++) {
          // A value with fewer numbers that is otherwise equal comes first ("500" before "500 - 1000").
          const d = (a.at[j] ?? -Infinity) - (b.at[j] ?? -Infinity);
          if (d) return d;
        }
        return a.i - b.i;
      })
      .map((k) => k.it);
  if (w.measure === "temperature") {
    const sorted = inNumberOrder(items.map((it) => it.vc.value));
    return sorted ? sorted.map((v) => items.find((it) => it.vc.value === v)!) : items;
  }
  if (w.fit) {
    const keyed: { it: Item; at: number[] }[] = [];
    for (const it of items) {
      const q = w.fit(it.vc.value);
      if (typeof q !== "object") break;
      keyed.push({
        it,
        at:
          q.range === "upto"
            ? [-1, q.nums[0]!]
            : q.range === "above"
              ? [q.nums[0]!, Infinity]
              : q.nums,
      });
    }
    if (keyed.length === items.length) return byNumbers(keyed);
  }
  const lead = items.map((it) => it.vc.value.match(/^\s*(\d+(?:\.\d+)?)/)?.[1]);
  if (items.length > 1 && lead.every((n) => n !== undefined))
    return byNumbers(items.map((it, i) => ({ it, at: [Number(lead[i])] })));
  return items;
}

/** A number of something ("6 Seater", "36 Tray"), or a figure with a unit. */
const startsWithNumber = (v: string) => /^\d/.test(v.trim());

/**
 * Last, the numbers of a numeric ISQ that don't belong beside the others:
 * - a count of something else: "36 Tray" under Number of Baskets, "150 L" under Number of Seats (when most values
 *   are such figures, the ISQ is left with too few to show);
 * - one value of another quantity: "60 Ah" among amperes, "50 Hz" among volts;
 * - overlaps: an exact value inside a range, or two ranges that cross ("10 - 25 kW" and "10 - 50 kW"). The kind the
 *   list has more of stays (ranges or exact values); of two crossing ranges, the stronger.
 * Never leaves an ISQ that could be shown with fewer than MIN_VALUES, except in the first case.
 */
function sortOutNumbers(w: Work) {
  if (!w.eligible || w.mergedInto || w.measure === "temperature") return;
  const drop = (out: Item[], why: string, least = MIN_VALUES) => {
    if (!out.length || w.items.length - out.length < least) return;
    w.items = w.items.filter((it) => !out.includes(it));
    w.notes.push(`"${w.f.name}": left out ${out.map((it) => it.vc.value).join(", ")}: ${why}.`);
  };
  const noun = w.count?.stem ?? (namedNoun(w.f.name) ? countStem(namedNoun(w.f.name)!) : null);
  if (!w.measure && noun) {
    const count = w.count ?? makeCount(noun, true);
    // "5001 - 10000" and "3-Room Complex" are of the same thing; a "1 BHK" has rooms.
    const counts = (v: string) => {
      const words = (v.match(/[a-z]+/gi) ?? []).filter((x) => !/^(to|and|above|below)$/i.test(x));
      return (
        !words.length ||
        words.some(
          (x) => countStem(x) === count.stem || (count.stem === "room" && /^bhk$/i.test(x)),
        )
      );
    };
    const others = w.items.filter(
      (it) => startsWithNumber(it.vc.value) && !countIn(it.vc.value, count) && !counts(it.vc.value),
    );
    const figures = others.filter((it) => hasFigure(it.vc.value));
    if (figures.length > w.items.length / 2)
      drop(figures, `figures, but the name counts ${count.plural.toLowerCase()}`, 0);
    else if (w.items.filter((it) => countIn(it.vc.value, count)).length >= MIN_VALUES)
      drop(others, `not numbers of ${count.plural.toLowerCase()}`);
  }

  const amounts = () =>
    w.items.flatMap((it) => {
      const a = plainAmount(it.vc.value);
      return a ? [{ it, ...a }] : [];
    });
  if (!w.measure) {
    const kinds = new Map<string, Item[]>();
    for (const a of amounts()) kinds.set(a.kind, [...(kinds.get(a.kind) ?? []), a.it]);
    const [most, ...rest] = [...kinds.values()].sort((a, b) => b.length - a.length);
    if (most && most.length >= 3)
      drop(
        rest.filter((k) => k.length === 1 && most.length >= 3).flat(),
        "another quantity than the other values",
      );
  }

  const list = amounts();
  const ranges = list.filter((a) => a.range);
  const exact = list.filter((a) => !a.range);
  const inside = (e: (typeof list)[number], r: (typeof list)[number]) =>
    // "Above 1000 L" starts after 1000 L.
    e.kind === r.kind && (r.high === Infinity ? e.low > r.low : e.low >= r.low && e.low <= r.high);
  const cross = (a: (typeof list)[number], b: (typeof list)[number]) =>
    a !== b && a.kind === b.kind && a.low < b.high && b.low < a.high;
  const why = "it overlaps another value";
  // As many of each: the ranges, unless they overlap one another too.
  const tidyRanges = !ranges.some((a) => ranges.some((b) => cross(a, b)));
  if (ranges.length > exact.length || (ranges.length === exact.length && tidyRanges))
    drop(
      exact.filter((e) => ranges.some((r) => inside(e, r))).map((a) => a.it),
      why,
    );
  else
    drop(
      ranges.filter((r) => exact.some((e) => inside(e, r))).map((a) => a.it),
      why,
    );
  // "Up to 100 W" and "Up to 250 W" are limits, not groups: they may nest.
  const kept = ranges.filter((r) => w.items.includes(r.it) && r.low > 0 && r.high < Infinity);
  const out = new Set<Item>();
  for (const a of kept)
    for (const b of kept) {
      if (out.has(a.it) || out.has(b.it)) continue;
      if (cross(a, b)) out.add(sorted([a.it, b.it])[1]!);
    }
  drop([...out], why);
}

/**
 * One scale and one rate in a text ISQ: beside "8 kV" and "12 kV", "13000 V" is 13 kV; beside "2 m³/day" and
 * "3 m³/day", "5 m³" is a day's too.
 */
function sameScale(w: Work) {
  if (w.measure || w.count) return;
  const rename = (it: Item, value: string) => {
    if (it.vc.value !== value) it.vc = { ...it.vc, value };
  };
  for (const [small, big] of [
    ["V", "kV"],
    ["W", "kW"],
  ]) {
    const re = new RegExp(`^(\\d+)000 ${small}( [AD]C)?$`);
    if (w.items.filter((it) => new RegExp(`\\d ${big}$`).test(it.vc.value)).length < 2) continue;
    for (const it of w.items) rename(it, it.vc.value.replace(re, `$1 ${big}$2`));
  }
  for (const unit of ["m³", "kg"]) {
    const daily = w.items.filter((it) => it.vc.value.endsWith(` ${unit}/day`)).length;
    if (daily < 2) continue;
    for (const it of w.items) {
      const value = it.vc.value.replace(new RegExp(`(\\d ${unit})$`), "$1/day");
      const twin = w.items.find((x) => x !== it && x.vc.value === value);
      if (twin) {
        absorb(w, twin, it);
        w.items = w.items.filter((x) => x !== it);
      } else rename(it, value);
    }
  }
}

/**
 * A temperature ISQ takes its values from the live ISQ (input 4) or, when that has none, the category document
 * (input 3), never from the products: sellers' temperatures are too loosely typed. The products only say how common
 * each one is. With temperatures in neither, the ISQ has no values left and isn't shown. One that holds words only
 * ("Freezer Only") isn't a list of temperatures and stays as it is.
 */
function temperaturesFromLists(w: Work, live: DocMcat | null, doc: DocMcat | null) {
  if (!w.eligible || !isTemperatureName(w.f.name)) return;
  const shape: QuantityShape = { kind: "temperature", unit: CELSIUS, axes: 1 };
  const fit = (label: string) => {
    const q = parseTemperature(label);
    return q ? conform(q, shape) : "not a temperature";
  };
  const key = (label: string) => {
    const q = fit(label);
    return typeof q === "string" ? null : quantityKey(q);
  };
  const lists = [
    ...(live?.isqs ?? []).map((isq) => ({ isq, from: "live" as const })),
    ...(doc?.isqs ?? []).map((isq) => ({ isq, from: "doc" as const })),
  ].filter(
    ({ isq }) =>
      isTemperatureName(isq.name) &&
      new Set(isq.values.map(key).filter(Boolean)).size >= MIN_VALUES,
  );
  const list = lists[0];
  if (!list && w.measure !== "temperature") return;

  w.measure = "temperature";
  w.shape = shape;
  w.fit = fit;
  w.keyOf = key;
  w.labelOf = (label) => {
    const q = fit(label);
    return typeof q === "string" ? label : formatQuantity(q);
  };
  w.count = null;
  w.groups = groupBy(w.src, key);
  // Nothing is added to them from the listings (boost).
  w.fromDoc = true;
  w.pair = null;
  if (!list) {
    w.items = [];
    w.notes.push(
      `"${w.f.name}": not shown: neither the live ISQs nor the category document has temperatures for it, and the products' aren't used.`,
    );
    return;
  }
  const { isq, from } = list;
  const label =
    from === "live" ? `the live ISQ ${isq.name}` : `the category document's ${isq.name}`;
  w.items = fewest(listItems(w, isq.values, from, label));
  if (from === "doc") {
    w.pair = { filter: w.f, isq, values: new Map() };
    w.usedDoc = true;
  }
  w.notes.push(
    `"${w.f.name}": values taken from ${label}: ${w.items.map((it) => it.vc.value).join(", ")}.`,
  );
}

/**
 * A lone warm temperature among cold ones ("40 C" beside "-40 °C" and "-30 °C") lost its minus or is the room's: it
 * isn't what the freezer reaches.
 */
function lostMinus(w: Work) {
  if (w.measure !== "temperature") return;
  const at = (it: Item) => parseTemperature(it.vc.value)?.nums ?? [];
  const cold = w.items.filter((it) => at(it)[0]! <= -10);
  const warm = w.items.filter((it) => at(it).length === 1 && at(it)[0]! >= 18);
  if (!warm.length || cold.length < 2 || cold.length + warm.length < w.items.length * 0.6) return;
  w.items = w.items.filter((it) => !warm.includes(it));
  w.notes.push(
    `"${w.f.name}": left out ${warm.map((it) => it.vc.value).join(", ")}: the other temperatures are far below zero.`,
  );
}

/** 4 · the values that can be shown: High and Medium. Which of them are, and in what order: topValues, at the end. */
const shown = (w: Work): Item[] => ordered(w, strong(w));

/**
 * Values in their display order: a live ISQ's in its own order, the rest best first; either way, values that
 * all begin with a number go smallest first ("1 Tray", "2 Trays", "4 Trays").
 */
function ordered(w: Work, items: Item[]): Item[] {
  return inOrder(w, w.fromLive ? w.items.filter((it) => items.includes(it)) : sorted(items));
}

// ───────────────────────────── the MCAT's ISQs ─────────────────────────────

const TIER_RANK: Record<string, number> = { "Tier 1": 0, "Tier 2": 1, "Tier 3": 2 };

/** Better ISQ first: tier, confidence, the model's rank, and last of all the place in the spec ranking (input 4). */
function better(a: Work, b: Work, ranking: string[]): number {
  const place = (w: Work) => {
    const i = ranking.findIndex((n) => norm(n) === norm(w.f.name));
    return i === -1 ? ranking.length : i;
  };
  return (
    (TIER_RANK[a.f.tier] ?? 9) - (TIER_RANK[b.f.tier] ?? 9) ||
    LEVEL_RANK[a.f.confidence] - LEVEL_RANK[b.f.confidence] ||
    a.f.rank - b.f.rank ||
    place(a) - place(b)
  );
}

export interface SelectReport {
  /** ISQs shown, of how many. */
  selected: number;
  total: number;
  /** What was changed, in plain words (shown in the step's working). */
  notes: string[];
  /** Things a reviewer should look at. */
  warnings: string[];
  /** Rules that did not hold on the result (should be empty). */
  failed: string[];
  /** ISQs that used the category document. */
  usedDoc: number;
}

/**
 * The eligible ISQs the category document is needed for: measurements (it says their unit and shape), and every
 * text ISQ (its values are checked against the document's, and a thin one may be added to). Brand has its own list.
 */
export function isqsNeedingDoc(filters: FilterRow[]): FilterRow[] {
  return filters.filter((f) => isEligible(f) && !BRAND_ISQ.test(f.name.trim()));
}

/**
 * The spec audit's values (`listed`) that at least MIN_BACKED_PRODUCTS products have, in any spelling. A product's value
 * counts for one of them only, so two spellings of it, or two ranges that both hold it, are never two values.
 */
function backedValues(w: Work, listed: string[]): { key: string; label: string }[] {
  const options = listed.flatMap((v) => {
    const key = isJunk(v) ? null : w.keyOf(v);
    return key ? [{ key, label: w.labelOf(v) }] : [];
  });
  const products = new Map<string, number>();
  for (const r of w.src.raws) {
    if (r.listings <= 0 || isJunk(r.label)) continue;
    const key = w.keyOf(r.label);
    const hit =
      options.find((o) => o.key === key) ??
      options.find((o) => holdsAmount(o.label, r.label) || holdsSize(o.label, r.label));
    if (hit) products.set(hit.key, (products.get(hit.key) ?? 0) + r.listings);
  }
  const all = [...products]
    .filter(([, n]) => n >= MIN_BACKED_PRODUCTS)
    .map(([key]) => options.find((o) => o.key === key)!);
  // "Steel" beside "Mild Steel" is one value, not two.
  return all.filter((a) => !all.some((b) => b !== a && isGenericOf(a.label, b.label)));
}

/**
 * Moves a Tier 2 or Tier 3 filter to Tier 1 when at least MIN_BACKED of its values are in the spec audit (input 3) and
 * in the product JSON (input 5), both, each on MIN_BACKED_PRODUCTS products or more. Runs before the audit is paired and
 * the values are picked, so a moved filter is cleaned, checked and shown like any Tier 1 one. It goes after the filters
 * already in Tier 1 (Tier 2 ones first), and none of them moves down. In place; returns a note per moved filter.
 */
export function promoteBacked(
  filters: FilterRow[],
  ev: Pick<Evidence, "aggregation" | "listing">,
  doc: DocMcat | null,
  spelling?: Respellings,
  /** Off: filters carry no UI pattern (filter-gen's "Include UI design"). */
  uiDesign = true,
): string[] {
  if (!doc?.isqs.length || doc.live || !ev.listing?.count) return [];
  // Tier 1 filters are paired with the audit first, so a lower one can't move up on a list that is theirs.
  const order = filters
    .filter((f) => !isExcludedIsq(f.name))
    .sort((a, b) => TIER_RANK[a.tier]! - TIER_RANK[b.tier]! || a.rank - b.rank);
  const pairs = parseDocPairs(null, order, doc, (f) => figureUnitOf(f, ev));
  const listOf = new Map(pairs.map((p) => [p.filter, p.isq]));
  const notes: string[] = [];
  let rank = Math.max(0, ...order.filter((f) => f.tier === "Tier 1").map((f) => f.rank));
  for (const f of order) {
    const isq = listOf.get(f);
    if (f.tier === "Tier 1" || !isq) continue;
    const w = buildWork(f, ev, null, spelling?.get(filters.indexOf(f)));
    const backed = backedValues(w, isq.values);
    if (backed.length < MIN_BACKED) continue;
    // One the filter left out is one of its values again: a rare one, or any past the 4 a Tier 3 filter holds.
    const missing = backed.filter((o) => !w.items.some((it) => it.key === o.key));
    f.values = [...f.values, ...missing.map((o) => o.label)];
    // A Tier 3 filter was "display only"; now it is one to pick from.
    if (!uiDesign) f.ui_pattern = "";
    else if (/display/i.test(f.ui_pattern))
      f.ui_pattern = f.values.length <= 4 ? "single-select" : "multi-select checkboxes";
    const why = `${backed.map((o) => o.label).join(", ")} are in the spec audit's "${isq.name}" and on ${MIN_BACKED_PRODUCTS} or more products each`;
    notes.push(`"${f.name}" moved from ${f.tier} to Tier 1: ${why}.`);
    f.rationale += ` (moved from ${f.tier} to Tier 1: ${why})`;
    f.tier = "Tier 1";
    f.rank = ++rank;
  }
  for (const tier of ["Tier 2", "Tier 3"])
    filters
      .filter((f) => f.tier === tier)
      .sort((a, b) => a.rank - b.rank)
      .forEach((f, i) => (f.rank = i + 1));
  return notes;
}

/**
 * Applies the rules in the header comment to an MCAT's filters, in place: `values` and `value_confidence`
 * become the cleaned, de-duplicated set (all levels, best first), `selected_values` the ones shown, and
 * `selected` / `select_note` say whether the ISQ is shown and why not.
 */
export function selectIsqs(
  filters: FilterRow[],
  ev: Pick<Evidence, "aggregation" | "listing">,
  pairs: DocPair[],
  ranking: string[] = [],
  /** This MCAT's live ISQs (input 4 as JSON): where a text ISQ mixing figures with words takes its values. */
  liveIsqs: DocMcat | null = null,
  /** The MCAT's name (for values that are the MCAT itself, or contradict it) and its category document. */
  opts: {
    mcat?: string | undefined;
    /** Its id, for the levels set by hand (value-overrides.ts). */
    mcatId?: string | undefined;
    doc?: DocMcat | null;
    /** Misspelt words per ISQ, by its position in `filters` (skill 16). */
    spelling?: Respellings;
    /** The MCAT's brand categories from the search cloud: they head the Brand filter. */
    brands?: BrandCategory[] | undefined;
  } = {},
): SelectReport {
  const pairOf = new Map(pairs.map((p) => [p.filter, p]));
  const works = filters.map((f, i) =>
    buildWork(
      f,
      ev,
      isEligible(f) ? (pairOf.get(f) ?? null) : null,
      opts.spelling?.get(i),
      opts.mcat,
      liveIsqs,
    ),
  );
  const notes: string[] = [];
  const warnings: string[] = [];

  // Every Tier 1 / Tier 2 High ISQ is shown, so two ISQs for one attribute ("Size", "Dimensions") both are: they
  // are not merged. A value under both stays under the one where it is stronger (below). Best ISQ first.
  const live = works.filter((w) => w.eligible).sort((a, b) => better(a, b, ranking));

  for (const w of works) temperaturesFromLists(w, liveIsqs, opts.doc ?? null);
  for (const w of works) lostMinus(w);
  for (const w of works) validate(w);
  for (const w of works) boost(w);
  for (const w of works) addCommon(w);
  for (const w of works) declutter(w, liveIsqs, opts.mcat ?? "");
  // Again: the document, the listings and the live ISQ may have added a value in another form.
  for (const w of works) {
    mergeVariants(w);
    splitJoined(w);
  }
  for (const w of works) {
    lostMinus(w);
    sameScale(w);
    sortOutNumbers(w);
  }
  // Values added since the check (from the listings or the document) say whether the document lists them too.
  for (const w of works) {
    const listed = docLists(w);
    if (listed)
      for (const it of w.items)
        it.vc.in_doc ??= it.vc.source === "doc" || listed(it.key, it.vc.value);
  }

  // A value shown under two ISQs stays under the one whose name says it, else the one where it is stronger (text only).
  const shownOf = new Map(works.map((w) => [w, shown(w)]));
  const text = live.filter((w) => !w.mergedInto && !w.measure);
  for (let i = 0; i < text.length; i++)
    for (const other of text.slice(i + 1)) {
      const a = text[i]!;
      for (const it of [...shownOf.get(a)!]) {
        const twin = shownOf.get(other)!.find((x) => x.key === it.key);
        if (!twin) continue;
        const fits = (w: Work) => Number(nameFits(w.f.name, it.vc.value));
        const better = fits(other) - fits(a) || shareOf(twin) - shareOf(it);
        const loser = better > 0 ? a : other;
        shownOf.set(
          loser,
          shownOf.get(loser)!.filter((x) => x.key !== it.key),
        );
        loser.items = loser.items.filter((x) => x.key !== it.key);
        notes.push(
          `${it.vc.value} was under both "${a.f.name}" and "${other.f.name}": kept under "${loser === a ? other.f.name : a.f.name}".`,
        );
      }
    }

  // 5–7 · which ISQs are shown: every Tier 1 High or Medium ISQ and every Tier 2 High one, and nothing
  // else — not whether another ISQ holds the same attribute — and there is no cap on how many. One left with
  // fewer than MIN_VALUES values to show isn't shown (below, once its values are known).
  const reason = new Map<Work, string>();
  for (const w of works) {
    const f = w.f;
    if (isExcludedIsq(f.name)) reason.set(w, "Price and location are not ISQs");
    else if (f.tier === "Tier 3")
      reason.set(w, "Tier 3 (shown on the listing card, not as an ISQ)");
    else if (f.tier === "Tier 2" && f.confidence !== "High")
      reason.set(w, `Tier 2 with ${f.confidence} confidence (only High is picked from Tier 2)`);
    else if (f.tier === "Tier 1" && f.confidence === "Low")
      reason.set(w, "Tier 1 with Low confidence (only High and Medium are picked from Tier 1)");
  }

  // Write the result back onto the filters.
  for (const w of works) {
    const f = w.f;
    const all = ordered(w, w.items);
    f.values = all.map((it) => it.vc.value);
    if (all.length) f.value_confidence = all.map((it) => it.vc);
    else delete f.value_confidence;
    // Its High and Medium values; an ISQ with none of those still shows what it has (Low), not nothing.
    const showing = shownOf.get(w)!;
    f.selected_values = (showing.length ? showing : ordered(w, w.items)).map((it) => it.vc.value);
    // An ISQ with 0 or 1 values left to show isn't a filter a buyer can use: not shown.
    const n = f.selected_values.length;
    if (!reason.has(w) && n < MIN_VALUES)
      reason.set(
        w,
        `Only ${n} value${n === 1 ? "" : "s"} left to show (needs at least ${MIN_VALUES})`,
      );
    f.selected = !reason.has(w);
    if (reason.has(w)) f.select_note = reason.get(w)!;
    else delete f.select_note;
    if (w.usedDoc && w.pair) f.doc_isq = w.pair.isq.name;
    else delete f.doc_isq;
    if (w.shape) f.unit = w.measure === "figure" ? (w.unitShown ?? w.shape.unit) : w.shape.unit;
    // AI-suggested values are no longer used: what the data lacks comes from the category document.
    delete f.ai_values;
    notes.push(...w.notes);
    if (f.selected) warnings.push(...w.warnings);
  }

  fillThin(filters, ev, liveIsqs, opts.doc ?? null, opts.mcat ?? "", notes);
  const brandNote = applyBrandCategories(
    filters,
    opts.brands ?? [],
    opts.mcat ?? "",
    otherBrands(ev, liveIsqs, opts.doc ?? null),
    Boolean(ev.listing?.count),
  );
  if (brandNote) notes.push(brandNote);

  lowerUnlisted(filters, ev.listing?.count ?? 0, onProducts(ev.listing));
  applyOverrides(filters, { id: opts.mcatId ?? "", name: opts.mcat ?? "" });
  for (const f of filters)
    if (f.selected_values) f.selected_values = topValues(f, f.value_confidence);

  const failed = checkSelection(filters);
  return {
    selected: filters.filter((f) => f.selected).length,
    total: filters.length,
    notes,
    warnings,
    failed,
    usedDoc: works.filter((w) => w.usedDoc && w.f.selected).length,
  };
}

/**
 * 8 · the check: every rule, verified on the finished filters. Returns one line per rule that doesn't hold
 * (none when all is well), so a slip in the steps above can't pass silently.
 */
/**
 * Counts the listings that have a value in another unit ("4500 mm" for "4.5 m") or as a kind of it ("Axial Piston"
 * for "Piston"), so that only a value on no product at all counts as a fill rate of zero. Brands have their own merge.
 */
export function onProducts(listing: Evidence["listing"]): CountOnProducts {
  return (f, value) => {
    if (f.brand_list || !f.linked_listing_spec) return null;
    const spec = listing?.fields.find((x) => norm(x.key) === norm(f.linked_listing_spec!));
    if (!spec?.filled) return null;
    // A temperature is on a product only as itself: its values were already counted in every spelling.
    if (f.unit === CELSIUS) return null;
    const on = (has: (raw: string) => boolean) => {
      const listings = (spec.all ?? spec.top)
        .filter(([raw]) => has(raw))
        .reduce((n, [, k]) => n + k, 0);
      const fill_pct = Math.min(100, round1((listings / spec.filled) * 100));
      return listings ? { listings, fill_pct, spec: spec.key } : null;
    };
    const bySize = on((raw) => holdsSize(value, raw));
    if (bySize) return { ...bySize, size: true };
    return on((raw) => holdsAmount(value, raw) || isGenericOf(value, raw));
  };
}

/** An MCAT that shows fewer ISQs than this is given more where it can be (fillThin). */
export const MIN_SHOWN_ISQS = 3;

/** Two ISQ names for one attribute: the same name words, or one name's words inside the other's. */
export function namesMatch(a: string, b: string): boolean {
  const ta = nameTokens(a);
  const tb = nameTokens(b);
  if (!ta.length || !tb.length) return false;
  const [small, large] = ta.length <= tb.length ? [ta, tb] : [tb, ta];
  return small.every((t) => large.includes(t));
}

/**
 * An MCAT that shows fewer than MIN_SHOWN_ISQS ISQs is given more: an ISQ of the model's that may be shown (isEligible)
 * but was left with too few values takes the values of the live ISQ (input 4) it matches, else of the category
 * document's, scored on the data and Medium at the least. It is marked `added_from`, and its note says why. A list
 * with no such ISQ isn't used: a new ISQ for it would be Tier 1 with Low confidence, which isn't shown.
 */
function fillThin(
  filters: FilterRow[],
  ev: Pick<Evidence, "aggregation" | "listing">,
  live: DocMcat | null,
  doc: DocMcat | null,
  mcat: string,
  notes: string[],
) {
  let need = MIN_SHOWN_ISQS - filters.filter((f) => f.selected).length;
  if (need <= 0) return;
  const taken = filters.filter((f) => f.selected).map((f) => f.name);
  const hidden = (name: string) => filters.find((f) => !f.selected && namesMatch(f.name, name));
  const order = [
    ...(live?.isqs ?? []).map((q) => ({ q, from: "live" as const })),
    ...(doc?.isqs ?? []).map((q) => ({ q, from: "doc" as const })),
  ].filter(({ q }) => !isExcludedIsq(q.name));
  const added: string[] = [];
  for (const { q, from } of order) {
    if (need <= 0) break;
    if (taken.some((n) => namesMatch(n, q.name))) continue;
    // One the model put in Tier 3, or gave too low a confidence, stays hidden: that is its call.
    const row = hidden(q.name);
    if (!row || !isEligible(row)) continue;
    const values = q.values.filter((v) => !isJunk(v));
    if (values.length < MIN_VALUES) continue;
    const spec =
      row.linked_listing_spec ??
      ev.listing?.fields.find((x) => norm(x.key) === norm(q.name))?.key ??
      null;
    const probe: FilterRow = {
      rank: row.rank,
      tier: row.tier,
      name: row.name,
      ui_pattern: values.length <= 4 ? "single-select" : "multi-select checkboxes",
      values,
      confidence: row.confidence,
      rationale: row.rationale,
      linked_listing_spec: spec,
      linked_dimension: row.linked_dimension ?? null,
    };
    const w = buildWork(probe, ev, null);
    const label =
      from === "live" ? `the live ISQ "${q.name}"` : `the category document's "${q.name}"`;
    w.items = listItems(w, values, from, label);
    // A source the MCAT's name fixes still holds ("Electric Rotary Rack Oven": no "Gas").
    fixedSource(w, mcat);
    if (w.items.length < MIN_VALUES) continue;
    // Another ISQ already shows these values (the document's "Flavour Configuration" beside "Number of Flavors").
    const shownKeys = new Set(
      filters
        .filter((f) => f.selected)
        .flatMap((f) => (f.selected_values ?? []).map((v) => valueKey(v))),
    );
    if (w.items.filter((it) => shownKeys.has(valueKey(it.vc.value))).length >= 2) continue;
    // A live ISQ keeps its own order; the document's values are listed best first.
    if (from === "live") w.fromLive = q.name;
    const all = ordered(w, w.items);
    row.values = all.map((it) => it.vc.value);
    row.value_confidence = all.map((it) => it.vc);
    row.selected_values = shown(w).map((it) => it.vc.value);
    row.selected = true;
    row.ui_pattern = probe.ui_pattern;
    row.added_from = from;
    row.isq_note = `Added: ${mcat || "this MCAT"} showed fewer than ${MIN_SHOWN_ISQS} ISQs, so this one is taken from ${label}.`;
    if (spec) row.linked_listing_spec = spec;
    if (w.shape) row.unit = w.shape.unit;
    else delete row.unit;
    delete row.select_note;
    taken.push(row.name);
    added.push(`${row.name} (from ${label})`);
    need--;
  }
  if (added.length)
    notes.push(
      `${mcat || "This MCAT"} showed fewer than ${MIN_SHOWN_ISQS} ISQs: added ${added.join(", ")}.`,
    );
}

/**
 * fillThin again, for an MCAT whose temperature ISQ was hidden after the selection (skill 18): that list isn't one to
 * add back. Returns what was added.
 */
export function topUp(
  filters: FilterRow[],
  ev: Pick<Evidence, "aggregation" | "listing">,
  live: DocMcat | null,
  doc: DocMcat | null,
  mcat: string,
): string[] {
  const notes: string[] = [];
  const had = new Set(filters.filter((f) => f.selected));
  const others = (list: DocMcat | null) =>
    list && { ...list, isqs: list.isqs.filter((q) => !isTemperatureName(q.name)) };
  fillThin(filters, ev, others(live), others(doc), mcat, notes);
  const added = filters.filter((f) => f.selected && !had.has(f));
  lowerUnlisted(added, ev.listing?.count ?? 0, onProducts(ev.listing));
  for (const f of added) f.selected_values = topValues(f, f.value_confidence);
  return notes;
}

const isBrandIsq = (f: FilterRow) => Boolean(f.brand_list) || BRAND_ISQ.test(f.name.trim());

export function checkSelection(filters: FilterRow[]): string[] {
  const failed: string[] = [];
  const picked = filters.filter((f) => f.selected);

  for (const f of picked) {
    const name = `"${f.name}"`;
    const values = f.selected_values ?? [];
    const level = new Map((f.value_confidence ?? []).map((c) => [c.value, c.level]));
    if (isExcludedIsq(f.name)) failed.push(`${name} is a price or location ISQ but is shown.`);
    if (f.tier === "Tier 3") failed.push(`${name} is Tier 3 but is shown.`);
    if (f.tier === "Tier 2" && f.confidence !== "High")
      failed.push(`${name} is Tier 2 with ${f.confidence} confidence but is shown.`);
    if (f.tier === "Tier 1" && !isEligible(f) && !isExcludedIsq(f.name))
      failed.push(`${name} is Tier 1 with Low confidence but is shown.`);
    if (values.length < MIN_VALUES)
      failed.push(`${name} is shown with ${values.length} value(s) (at least ${MIN_VALUES}).`);
    if (values.length > MAX_SHOWN_VALUES)
      failed.push(`${name} shows ${values.length} values (at most ${MAX_SHOWN_VALUES}).`);
    // A Low value beside High or Medium ones is one on no product (lowerUnlisted), a size found on a few by length and
    // width only (by_size), or a brand; and it never takes the place of a High or Medium one.
    const low = values.filter((v) => level.get(v) !== "High" && level.get(v) !== "Medium");
    const onProduct = new Set(
      (f.value_confidence ?? [])
        .filter((c) => (c.listings ?? 0) > 0 && !c.by_size)
        .map((c) => c.value),
    );
    const weak = low.filter((v) => onProduct.has(v));
    if (!f.brand_list && weak.length && low.length < values.length)
      failed.push(`${name} shows values that aren't High or Medium: ${weak.join(", ")}.`);
    if (f.tier === "Tier 1" && low.length && !isBrandIsq(f)) {
      const mine = low.filter((v) => !f.value_confidence?.find((c) => c.value === v)?.set_by_hand);
      if (level.size && mine.length)
        failed.push(`${name} is Tier 1 but shows Low values: ${mine.join(", ")}.`);
    }
    const left = f.values.filter(
      (v) => !values.includes(v) && (level.get(v) === "High" || level.get(v) === "Medium"),
    );
    if (low.length && left.length)
      failed.push(`${name} shows Low values but leaves out ${left.join(", ")}.`);
    const long = values.filter(tooLong);
    if (long.length)
      failed.push(`${name} shows values longer than ${MAX_VALUE_WORDS} words: ${long.join(", ")}.`);

    // Measurements: every value a quantity, all of one kind, one unit and the same count of numbers; a
    // Length, Width or Height is always one number.
    if (f.unit) {
      const shapes = new Set<string>();
      for (const v of values) {
        const q = readQuantity(v, f.unit);
        if (!q) failed.push(`${name}: "${v}" is not a number with a unit.`);
        else {
          shapes.add(`${q.kind}|${q.unit}|${q.kind === "dims" ? q.nums.length : 1}`);
          if (measureKind(f.name) === "length" && q.kind === "dims")
            failed.push(`${name}: "${v}" has ${q.nums.length} numbers, but this ISQ takes one.`);
        }
      }
      if (shapes.size > 1)
        failed.push(`${name} mixes units or kinds of measurement: ${values.join(", ")}.`);
    }

    // No duplicates: the same value twice, or (text) a general word beside several of its kinds (dropGenerics).
    const measured = Boolean(f.unit);
    const keys = values.map((v) => {
      const q = measured ? readQuantity(v, f.unit) : null;
      return q ? quantityKey(q) : (amountKey(v) ?? valueKey(v));
    });
    const words = !measured && !f.brand_list && !isBrandIsq(f);
    const twice = values.filter(
      (v, i) =>
        keys.indexOf(keys[i]!) !== i ||
        (words && values.slice(0, i).some((x) => sameOption(x, v, f.name))),
    );
    if (twice.length) failed.push(`${name} shows a value twice: ${twice.join(", ")}.`);
    // A live ISQ's or the document's own options are a list someone made, not duplicates ("Automatic" beside
    // "Semi Automatic").
    const listed = new Set(
      (f.value_confidence ?? [])
        .filter((c) => c.source === "live" || c.source === "doc" || c.in_live)
        .map((c) => c.value),
    );
    const vc = (value: string) => f.value_confidence?.find((c) => c.value === value) ?? {};
    if (!measured && !f.brand_list)
      for (const a of values) {
        const kinds = values.filter((b) => b !== a && isKind(a, b));
        if (kinds.length >= 2 && !listed.has(a) && !leads(vc(a), kinds.map(vc)))
          failed.push(`${name} shows "${a}" beside the more specific ${kinds.join(", ")}.`);
      }
  }

  // No value under two text ISQs.
  const seen = new Map<string, string>();
  for (const f of picked) {
    if (f.unit) continue;
    for (const v of f.selected_values ?? []) {
      const k = valueKey(v);
      if (seen.has(k) && seen.get(k) !== f.name)
        failed.push(`"${v}" is shown under both "${seen.get(k)}" and "${f.name}".`);
      seen.set(k, f.name);
    }
  }
  return [...new Set(failed)];
}
