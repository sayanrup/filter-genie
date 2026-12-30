import type { DocMcat } from "./category-doc";
import type { Evidence, FilterRow } from "./filter-gen";
import {
  CELSIUS,
  holdsAmount,
  holdsSize,
  inNumberOrder,
  formatQuantity,
  isTemperatureName,
  parseQuantity,
  parseTemperature,
  plainAmount,
  readQuantity,
  unitKey,
  type Quantity,
} from "./quantity";
import { isEligible, MAX_VALUE_WORDS, MIN_VALUES, namesMatch, sameOption } from "./select-isqs";
import { levelFor, MAX_SHOWN_VALUES, rankValues, type ValueConfidence } from "./value-confidence";

/*
 * The value lists of numeric ISQs, written by the model (skill 18). Code only says which ISQs, checks what comes back
 * and counts the products; a list that breaks a rule is never used.
 */

/** One value as the products or searches have it. */
export interface DataLine {
  id: number;
  spec: string;
  value: string;
  products: number;
  /** Highest share (%) of the searches, per source. */
  searches: Record<string, number>;
}

export interface ListQuestion {
  filter: FilterRow;
  data: DataLine[];
}

const DOOR = /\b(doors?|lids?)\b/i;
/** Specs about doors that say nothing of how many there are or how they open. */
const DOOR_PART =
  /\b(locks?|lockable|handles?|materials?|finish|colou?rs?|racks?|pockets?|depth)\b/i;
/** A number first, maybe after "Up to" or "IP": not a grade or a code ("SS 304", "R134a", "Zone 1"). */
const NUMBER_FIRST =
  /^(up ?to|above|below|under|over|more than|less than|around|about|ip|g ?\+)?\s*[-+−]?\s*\d/i;
const MAX_LINES = 60;
/** On this many products, a value belongs in a list that has room. */
const MANY = 3;
const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");
/** The same value, however it is spaced: "10A" is "10 A", but "1.5 A" isn't "15 A", nor "1/2 inch" "12 inch". */
const valueKey = (s: string) => s.toLowerCase().replace(/[\s,]/g, "").replace(/[–—]/g, "-");
const isDoor = (name: string) => DOOR.test(name) && !DOOR_PART.test(name);
const isTemperature = (f: FilterRow) => f.unit === CELSIUS || isTemperatureName(f.name);

/** The ISQs of numbers, doors or temperatures that are shown, and temperature ones that found no values. */
export function listQuestions(
  filters: FilterRow[],
  ev: Pick<Evidence, "aggregation" | "listing">,
): ListQuestion[] {
  let id = 0;
  return filters.flatMap((filter) => {
    if (filter.brand_list || !isEligible(filter)) return [];
    if (/\b(model|series|brand|make)\b/i.test(filter.name)) return [];
    const temperature = isTemperature(filter);
    const door = isDoor(filter.name);
    const shown = filter.selected_values ?? [];
    const spec = ev.listing?.fields.find(
      (x) => norm(x.key) === norm(filter.linked_listing_spec ?? ""),
    );
    // Any figure among the values, or sellers who mostly type figures: the model decides whether the list is good.
    const typed = spec?.all ?? spec?.top ?? [];
    const count = (rows: [string, number][]) => rows.reduce((n, [, k]) => n + k, 0);
    const numeric =
      shown.some((v) => NUMBER_FIRST.test(v)) ||
      (typed.length > 0 &&
        count(typed.filter(([v]) => NUMBER_FIRST.test(v))) * 2 > count(typed) &&
        shown.some((v) => /\d/.test(v)));
    if (!(filter.selected ? temperature || door || numeric : temperature)) return [];
    const data: DataLine[] = [];
    const specs = (ev.listing?.fields ?? []).filter(
      (x) => norm(x.key) === norm(filter.linked_listing_spec ?? "") || (door && isDoor(x.key)),
    );
    for (const x of specs)
      for (const [value, products] of x.all ?? x.top)
        data.push({ id: 0, spec: x.key, value, products, searches: {} });
    const dim = ev.aggregation?.dimensions.find(
      (d) => norm(d.name) === norm(filter.linked_dimension ?? ""),
    );
    for (const v of dim?.values ?? []) {
      const searches: Record<string, number> = {};
      for (const [src, b] of Object.entries(v.bySource)) if (b?.share) searches[src] = b.share;
      data.push({ id: 0, spec: "Searches", value: v.value, products: 0, searches });
    }
    return [{ filter, data: data.slice(0, MAX_LINES).map((d) => ({ ...d, id: ++id })) }];
  });
}

export interface ValueList {
  filter: FilterRow;
  name: string;
  values: { value: string; ids: number[] }[];
  /** Products typed as spans: listed as whole windows, or by their highest or lowest end. */
  span?: "windows" | "highest" | "lowest" | undefined;
}

const mayRename = (f: FilterRow) => isDoor(f.name) || isTemperature(f);

const SPANS = ["windows", "highest", "lowest"] as const;
/** Whether most products that have an amount have it as a span ("0 - 100 bar"). */
function typedAsSpans(q: ListQuestion) {
  let all = 0;
  let spans = 0;
  for (const line of q.data) {
    const a = line.spec === filterSpec(q) ? amountIn(line.value) : null;
    if (!a) continue;
    all += line.products;
    if (a.range && Number.isFinite(a.high)) spans += line.products;
  }
  return spans * 2 > all;
}

/**
 * Ranges for products typed as spans, when the model didn't say which end they are of: the end that places the most
 * products, if whole spans leave more than half of them out.
 */
function endMeant(list: ValueList, q: ListQuestion): ValueList["span"] {
  if (isTemperature(q.filter) || !typedAsSpans(q)) return undefined;
  const read = list.values.map((v) => amountIn(v.value));
  if (read.length < 2 || !read.every((a) => a?.range)) return undefined;
  const held = (span: ValueList["span"]) => onProducts(confidence({ ...list, span }, q, null));
  const all = q.data.reduce((n, l) => n + (l.spec === filterSpec(q) ? l.products : 0), 0);
  if (held(undefined) * 2 >= all) return undefined;
  return held("lowest") > held("highest") ? "lowest" : "highest";
}

/** The model's lists, for the ISQs that were asked about. null when the answer can't be read. */
export function parseLists(data: unknown, questions: ListQuestion[]): ValueList[] | null {
  const lists = (data as { lists?: unknown } | null)?.lists;
  if (!Array.isArray(lists)) return null;
  return lists.flatMap((raw) => {
    const rec = raw as {
      isq?: unknown;
      name?: unknown;
      kind?: unknown;
      values?: unknown;
    } | null;
    const q = questions[Number(rec?.isq) - 1];
    if (!q || !Array.isArray(rec?.values)) return [];
    const values = rec.values.flatMap((x: { v?: unknown; ids?: unknown } | null) => {
      const value = String(x?.v ?? "").trim();
      const ids = Array.isArray(x?.ids) ? x.ids.map(Number) : [];
      // "20ft x 10ft x 8ft" is written "20 x 10 x 8 ft".
      const size = isTemperature(q.filter) ? parseTemperature(value) : parseQuantity(value);
      const known = size?.kind === "dims" || size?.kind === "temperature";
      return value ? [{ value: known ? formatQuantity(size) : value, ids }] : [];
    });
    // A value given twice is one, with the lines of both.
    const once = values.filter((v) => {
      const first = values.find((x) => x.value.toLowerCase() === v.value.toLowerCase())!;
      if (first !== v) first.ids.push(...v.ids);
      return first === v;
    });
    const said = String(rec?.name ?? "").trim() || q.filter.name;
    // Only doors and temperatures change their name: "Storage Capacity" for Capacity is still Capacity.
    const own = !mayRename(q.filter) && namesMatch(said, q.filter.name);
    const span = SPANS.find((x) => x === rec.kind && !isTemperature(q.filter) && typedAsSpans(q));
    const list: ValueList = { filter: q.filter, name: own ? q.filter.name : said, values: once };
    return [mended({ ...list, span: span ?? endMeant(list, q) }, q)];
  });
}

/** A temperature ISQ that got no usable list is hidden: the values it has are the ones that overlap. */
export const hiddenList = (filter: FilterRow): ValueList[] =>
  isTemperature(filter) ? [{ filter, name: filter.name, values: [] }] : [];

const ends = (q: Quantity): [number, number] =>
  q.range === "upto"
    ? [-Infinity, q.nums[0]!]
    : q.range === "above"
      ? [q.nums[0]!, Infinity]
      : [q.nums[0]!, q.nums[1] ?? q.nums[0]!];

/**
 * Signs and fractions as words and decimals: `1/2"` is 0.5 inch, "1-1/4 inch" 1.25 inch, "6'" 6 ft, "m^3" and "m3" m³.
 * Only inches and HP are sold in fractions: "6/8 Way" is 6 or 8, "12/24 V" two voltages.
 */
function tidy(text: string): string {
  const t = text
    .replace(/(\d)\s*(?:''|["”″])/g, "$1 inch")
    .replace(/(\d)\s*['’′](?!\w)/g, "$1 ft")
    .replace(/(\d\s*)mm(?:\^?2|²)(?!\w)/gi, "$1sq mm")
    .replace(/(\d\s*)square\s*(?=mm\b)/gi, "$1sq ")
    .replace(/(?<=[\d\s/])(nm|cm|mm|m)\^?([23])(?!\w)/gi, (_, u: string, n: string) =>
      n === "2" ? `${u}²` : `${u}³`,
    );
  if (!/\d\s*(inch(es)?|in|hp)\b/i.test(t)) return t;
  return t.replace(/(?:(\d+)[ -])?\b(\d+)\/(2|4|8|16|32|64)\b/g, (as, whole, a, b) =>
    Number(a) < Number(b) ? String(Number(whole ?? 0) + Number(a) / Number(b)) : as,
  );
}

/** The kind of a number with no unit: "21 - 40" compartments, accuracy class "0.5". */
const BARE = "~";

/**
 * An amount in any unit, also one code has no scale for ("3000 RPM", "10 bar", "60 % RH"): then its unit as written is
 * its kind. `known` is false for those: two of them in different words may still be one unit.
 */
function amountIn(raw: string) {
  const text = tidy(raw);
  const plain = plainAmount(text);
  // "230 - 24 V" is what goes in and what comes out of a transformer, not a range.
  if (plain) return plain.high < plain.low ? null : { ...plain, known: true };
  // "101 ml - 5 L", "50 kg/hr to 300 kg/hr".
  const two = text.match(/^\s*(\d[^–—~]*?[a-z³²])\s*(?:–|—|~|-|\bto\b)\s*(\d.*)$/i);
  const [from, to] = two ? [plainAmount(two[1]!), plainAmount(two[2]!)] : [];
  if (from && to && from.kind === to.kind && !from.range && !to.range && from.low < to.low)
    return { kind: from.kind, low: from.low, high: to.low, range: true, known: true };
  const m = text
    .toLowerCase()
    .replace(/(\d),(?=\d{3})/g, "$1")
    // "30% to 95% RH" says its unit twice.
    .replace(/(\d)\s*[a-z%°µ]*\s*(?:–|—|~|-|\bto\b)\s*(?=\d)/g, "$1 - ")
    .replace(/ \([^()]*\)$/, "")
    // "<75 dB at 1 m" is less than 75 dB.
    .replace(/^<\s*=?\s*/, "less than ")
    .replace(/(?<=[a-z%°µ])\s*(?:@|\bat\b).*$/, "")
    .trim()
    .match(
      /^(up ?to |above |more than |below |less than )?([-+]?\d+(?:\.\d+)?)(?: - (\d+(?:\.\d+)?))?\s*([a-z%°µ][^\d]*)?$/,
    );
  if (!m) return null;
  // Sellers mix up "kg/m²" and "kg/m³" under one attribute: they are one kind.
  const unit = (m[4] ?? "").replace(/[^a-z%°µ/]/g, "");
  const kind = `${BARE}${unit.replace(/ies$/, "y").replace(/s$/, "")}`;
  const low = Number(m[2]);
  if (m[3] && Number(m[3]) < low) return null;
  if (m[3]) return { kind, low, high: Number(m[3]), range: true, known: false };
  if (!m[1]) return { kind, low, high: low, range: false, known: false };
  return /^(above|more)/.test(m[1])
    ? { kind, low, high: Infinity, range: true, known: false }
    : { kind, low: 0, high: low, range: true, known: false };
}

/** A value as a span of numbers of one kind; null for words. */
function spanOf(value: string, temperature: boolean) {
  if (temperature) {
    const q = parseTemperature(value);
    return (
      q && { kind: CELSIUS, low: ends(q)[0], high: ends(q)[1], range: q.range !== "", known: true }
    );
  }
  return amountIn(value);
}

type Amount = NonNullable<ReturnType<typeof amountIn>>;

/** The same amount in the seller's second unit: "5 ft" of "1.5 m (5 ft)". */
const inBrackets = (text: string) => text.match(/^[^()]*\d[^()]*\(([^()]*\d[^()]*)\)\s*$/)?.[1];

/** How much one of the unit an amount is written in is: 1000 / 24 for "2 ton/day", in kg/hr. null where code has no scale. */
function unitSize(text: string): number | null {
  const a = amountIn(text);
  const figure = (
    tidy(text)
      .replace(/(\d),(?=\d)/g, "$1")
      .match(FIGURE) ?? []
  )
    .map(Number)
    .find(Boolean);
  const amount = a && [a.low, a.high].find((n) => n > 0 && Number.isFinite(n));
  return a?.known && figure && amount ? amount / figure : null;
}
/** kg and ton, mm and m are read as one; inch and mm, ton/day and kg/hr are not. */
const sameSystem = (a: number, b: number) => {
  const tens = Math.log10(a / b);
  return Math.abs(tens - Math.round(tens)) < 0.005;
};
/** The unit as it is written: "ton/day" of "1 - 2 ton/day". */
const unitText = (text: string) =>
  tidy(text)
    .replace(/\([^()]*\)\s*$/, "")
    .match(/[^\d]*$/)![0]
    .trim();

const round1 = (n: number) => Math.round(n * 10) / 10;
const FIGURE = /\d+(?:\.\d+)?/g;
const FIGURE_ONCE = /\d+(?:\.\d+)?/;
/** "Up to 449 W" before "500 - 549 W": "Up to 499 W". */
const endingBefore = (before: string, after: string) => {
  const [last, next] = [tidy(before), tidy(after)];
  const start = next.match(FIGURE)?.[0] ?? "0";
  const step = start.includes(".") ? 0.1 : 1;
  const end = String(round1(Number(start) - (/^Above/.test(next) ? 0 : step)));
  const figures = last.match(FIGURE) ?? [];
  let n = 0;
  return last.replace(FIGURE, (x) => (++n === figures.length ? end : x));
};
/** "630 - 640 W": "Above 629 W". */
const openEnded = (written: string) => {
  const value = tidy(written);
  const start = value.match(FIGURE)?.[0] ?? "0";
  const step = start.includes(".") ? 0.1 : 1;
  return `Above ${round1(Number(start) - step)}${value.replace(/^.*\d/, "")}`;
};

/** "1 - 2 ton/day" after "Up to 1 ton/day": "1.1 - 2 ton/day"; "100 - 200 L" after "Up to 100 L": "101 - 200 L". */
const startingAfter = (value: string) => {
  const [low = 0, high = 0] = (value.match(FIGURE) ?? []).map(Number);
  const step = Number.isInteger(low) && (low >= 10 || high - low >= 4) ? 1 : 0.1;
  return value.replace(FIGURE_ONCE, String(round1(low + step)));
};

/** Whether something between two ranges that follow one another has no place: 750 L after "201 - 500 L", "Above 1000 L". */
function gapBetween(a: Amount, b: Amount, next: string): boolean {
  const one = b.low / Number(next.match(FIGURE_ONCE)?.[0] ?? NaN) || 0;
  return b.low - a.high > Math.max(one * 1.001, a.high * 0.01);
}

/**
 * The list with the slips that have only one right answer put right, so they aren't sent back: a first or a last range
 * with two ends, a range that starts where the one before ends, a gap between two ranges with no product in it, and temperatures all written "Up to 200 °C", "Up to
 * 250 °C", which are the highest each machine reaches: 200 °C, 250 °C.
 */
function mended(list: ValueList, q: ListQuestion): ValueList {
  const temperature = isTemperature(list.filter);
  if (temperature) {
    const read = list.values.map((v) => parseTemperature(v.value));
    if (read.length < 2 || !read.every((t) => t?.range === "upto")) return list;
    const values = list.values.map((v, i) => ({
      ...v,
      value: formatQuantity({ ...read[i]!, range: "" }),
    }));
    return { ...list, values };
  }
  const rows = list.values.flatMap((v) => {
    const a = amountIn(v.value);
    return a?.range ? [{ ...v, a }] : [];
  });
  if (list.span === "windows" || rows.length < 2 || rows.length < list.values.length) return list;
  if (new Set(rows.map((r) => r.a.kind)).size > 1) return list;
  rows.sort((x, y) => x.a.low - y.a.low || x.a.high - y.a.high);
  // Ranges that overlap by more than an end are for the model to sort out.
  if (rows.some((r, i) => i && r.a.low < rows[i - 1]!.a.high)) return list;
  const values = rows.map(({ value: written, ids, a }, i) => {
    const value = tidy(written);
    const before = rows[i - 1]?.a;
    const last = i === rows.length - 1;
    if (!before && a.low > 0 && Number.isFinite(a.high))
      return { value: value.replace(/^.*?\d\s*[^\d]*?(?:-|–|—|\bto\b)\s*/i, "Up to "), ids };
    if (before && last && Number.isFinite(a.high))
      return {
        value:
          before.high === a.low
            ? `Above ${value.match(FIGURE)![0]} ${unitText(value)}`.trim()
            : openEnded(value),
        ids,
      };
    if (before && before.high === a.low && Number.isFinite(a.high))
      return { value: startingAfter(value), ids };
    return { value: written, ids };
  });
  if (values.some((v) => !amountIn(v.value))) return list;
  values.slice(1).forEach((next, i) => {
    const last = values[i]!;
    const [a, b] = [amountIn(last.value)!, amountIn(next.value)!];
    const empty = !q.data.some((l) => {
      const own = l.spec === filterSpec(q) ? amountIn(l.value) : null;
      return own?.kind === a.kind && own.high > a.high && own.low < b.low;
    });
    if (gapBetween(a, b, next.value) && empty && unitText(last.value) === unitText(next.value))
      last.value = endingBefore(last.value, next.value);
  });
  // The list keeps its own spelling: "m3/h" stays "m3/h".
  if (!list.values.some((v) => /[²³]/.test(v.value)))
    for (const v of values) v.value = v.value.replace(/²/g, "2").replace(/³/g, "3");
  return { ...list, values };
}

/**
 * The amounts on several products that an exact list leaves out, and the rarest value of a list that is full: there is
 * no reason to leave out what several products are, unless the list is full of commoner ones.
 */
function leftOut(list: ValueList, q: ListQuestion) {
  const values = list.values.map((v) => v.value);
  const read = values.flatMap((v) => amountIn(v) ?? []);
  // A door list answers one of two questions, so it may leave out the values of the other.
  if (mayRename(list.filter) || values.length < 2 || read.some((a) => a.range)) return [];
  const owner = ownersOf(list, q);
  const lines = q.data.filter((l) => l.spec === filterSpec(q));
  const on = (value: string) =>
    lines.reduce((n, l) => n + (owner.get(l.id) === value ? l.products : 0), 0);
  // A list that is too long is cut to the commonest.
  const kept = values
    .map((value) => ({ value, products: on(value) }))
    .sort((x, y) => y.products - x.products)
    .slice(0, MAX_SHOWN_VALUES);
  const rarest = kept.length < MAX_SHOWN_VALUES ? undefined : kept.at(-1);
  const kinds = new Map<string, number>();
  const out = new Map<string, { value: string; products: number; kind?: string; ids: number[] }>();
  for (const l of lines) {
    if (!NUMBER_FIRST.test(l.value)) continue;
    const a = amountIn(l.value);
    if (a) kinds.set(a.kind, (kinds.get(a.kind) ?? 0) + l.products);
    // "More than 32 inch" can't stand in an exact list, nor "60 - 70" in one that is full.
    if (owner.has(l.id) || (a?.range && (rarest || a.low === 0 || a.high === Infinity))) continue;
    const key = a ? `${a.kind}|${a.low}|${a.high}` : norm(l.value);
    const same = out.get(key) ?? {
      value: l.value,
      products: 0,
      ids: [],
      ...(a && { kind: a.kind }),
    };
    out.set(key, { ...same, products: same.products + l.products, ids: [...same.ids, l.id] });
  }
  const common = [...kinds].sort((x, y) => y[1] - x[1])[0]?.[0];
  const own = new Set(read.map((a) => a.kind));
  // Another measure or unit than the list's belongs elsewhere, unless it is the one most products have.
  return [...out.values()]
    .filter((x) => !x.kind || x.kind === common || own.has(x.kind))
    .filter((x) => x.products >= MANY && !(rarest && x.products <= rarest.products))
    .map((x) => ({ ...x, rarest }));
}

/**
 * The model's last answer with the common amounts it still leaves out, in the list's own unit. A list that gets too long
 * by it is cut to the commonest (applyLists).
 */
export function completed(list: ValueList, q: ListQuestion): ValueList {
  const [first] = list.values;
  const size = parseQuantity(first?.value ?? "");
  const kind = amountIn(first?.value ?? "")?.kind;
  const unit = unitText(first?.value ?? "");
  const added = leftOut(list, q).flatMap(({ value, ids }) => {
    const own = parseQuantity(value);
    if (size?.kind === "dims")
      return own?.kind === "dims" && own.unit === size.unit && own.nums.length === size.nums.length
        ? [{ value: formatQuantity(own), ids }]
        : [];
    const a = amountIn(value);
    if (!kind || a?.kind !== kind || a.range) return [];
    const [x, y] = [unitSize(value), unitSize(first!.value)];
    const figure = tidy(value).match(FIGURE_ONCE)![0];
    if (x && y ? Math.abs(x / y - 1) > 0.001 : unitKey(unitText(value)) !== unitKey(unit))
      return [];
    return [{ value: `${figure} ${unit}`.trim(), ids }];
  });
  return added.length ? { ...list, values: [...list.values, ...added] } : list;
}

/**
 * On the last try, a list of exact amounts with a stray range ("1 inch", "2 inch", "Above 2 inch") is its exact ones:
 * refused whole, the ISQ falls back to values that may be on no product. Three exact ones at least, and more than ranges.
 */
export function settled(list: ValueList): ValueList {
  if (isTemperature(list.filter)) return list;
  const exact = list.values.filter((v) => !spanOf(v.value, false)?.range);
  const ranges = list.values.length - exact.length;
  return ranges && exact.length >= 3 && exact.length > ranges ? { ...list, values: exact } : list;
}

/**
 * What is wrong with a list, in words the model can act on; none when it can be used. On the `last` try, a list that
 * only leaves out a common value or is in another unit than the products is good enough: better than none.
 */
export function problemsOf(
  list: ValueList,
  q: ListQuestion,
  live: DocMcat | null,
  doc: DocMcat | null,
  last = false,
): string[] {
  const out: string[] = [];
  const temperature = isTemperature(list.filter);
  const values = list.values.map((v) => v.value);
  const say = (text: string) => out.push(`"${list.name}": ${text}`);
  if (!mayRename(list.filter) && list.name !== list.filter.name)
    say(`the attribute is "${list.filter.name}"; keep its name and answer only that.`);
  if (values.length === 1) say("has one value; at least 2, or none.");
  if (new Set(values.map(valueKey)).size < values.length) say("has a value twice.");
  for (const v of values)
    if (v.split(/\s+/).length > MAX_VALUE_WORDS)
      say(`"${v}" is longer than ${MAX_VALUE_WORDS} words.`);
  const spans = values.flatMap((value) => {
    const s = spanOf(value, temperature);
    return s ? [{ value, ...s }] : [];
  });
  const windows = list.span === "windows";
  if (windows && spans.some((s) => !s.range || !Number.isFinite(s.high)))
    say('is of kind "windows", so every value needs a lowest and a highest number.');
  // An exact list that is too long is cut to the commonest (applyLists); ranges have to cover everything.
  if (values.length > MAX_SHOWN_VALUES && spans.some((s) => s.range))
    say(
      `has ${values.length} values; at most ${MAX_SHOWN_VALUES}. Join neighbouring ranges with few products.`,
    );
  const axes = values.flatMap((v) => {
    const size = parseQuantity(v);
    if (size?.kind !== "dims") return [];
    // Sellers leave a side at 0 when they don't fill it in.
    if (size.nums.includes(0)) say(`"${v}" has a side of 0; leave it out.`);
    return [size.nums.length];
  });
  if (new Set(axes).size > 1) say("mixes sizes with 2 and 3 numbers; use one form.");
  if (!temperature && spans.some((s) => s.range) && spans.some((s) => !s.range))
    say("mixes exact values and ranges; make them all ranges, or all exact.");
  if (!last)
    for (const { value, products, rarest } of leftOut(list, q))
      say(
        `leaves out "${value}", which is on ${products} products${rarest ? `, but has "${rarest.value}", which is on ${rarest.products}` : ""}.`,
      );
  // One unit in the list, and the one sellers type: "4 mm" to "16 mm" are no choice among 1 and 2 inch rods.
  if (!last && !temperature) {
    const read = spans
      .filter((s) => s.known)
      .flatMap((s) => {
        const size = unitSize(s.value);
        return size ? [{ ...s, size }] : [];
      });
    const first = read[0];
    const other =
      first && read.find((s) => s.kind === first.kind && !sameSystem(s.size, first.size));
    const sizes: { size: number; unit: string; products: number }[] = [];
    let all = 0;
    for (const l of q.data) {
      if (l.spec !== filterSpec(q) || !first || amountIn(l.value)?.kind !== first.kind) continue;
      const size = unitSize(l.value);
      const second = unitSize(inBrackets(l.value) ?? "");
      if (!size) continue;
      all += l.products;
      // "1.5 m (5 ft)" is typed in both.
      const at = second && read.some((s) => sameSystem(s.size, second)) ? second : size;
      const same = sizes.find((x) => sameSystem(x.size, at));
      if (same) same.products += l.products;
      else sizes.push({ size: at, unit: unitText(l.value), products: l.products });
    }
    const most = sizes.sort((x, y) => y.products - x.products)[0];
    if (other)
      say(
        `mixes "${unitText(first.value)}" and "${unitText(other.value)}"; write every value in ${most ? `"${most.unit}", the unit most sellers use` : "one unit"}.`,
      );
    else if (
      most &&
      most.products >= MANY &&
      most.products >= all * 0.6 &&
      !sameSystem(most.size, first!.size)
    )
      say(
        `is in "${unitText(first!.value)}", but ${most.products} of ${all} products are typed in "${most.unit}"; write the list in "${most.unit}".`,
      );
    const percent = spans.filter((s) => s.kind.startsWith(`${BARE}%`)).length;
    if (percent && percent < spans.length)
      say("mixes % with another measure; keep the one most products have.");
  }
  const measures = new Map<string, { unit: string; products: number }>();
  for (const l of q.data) {
    const a = l.spec === filterSpec(q) ? amountIn(l.value) : null;
    if (!a || a.kind === BARE) continue;
    const sofar = measures.get(a.kind)?.products ?? 0;
    measures.set(a.kind, { unit: unitText(l.value), products: sofar + l.products });
  }
  const main = [...measures.values()].sort((x, y) => y.products - x.products)[0];
  const [odd] = spans.flatMap((a, i) =>
    spans
      .slice(i + 1)
      .filter((b) => a.kind !== b.kind && ((a.known && b.known) || a.range || b.range))
      .map((b) => [a.value, b.value]),
  );
  if (odd)
    say(
      `"${odd[0]}" and "${odd[1]}" are in different units; keep only what is in ${main ? `"${main.unit}", which most products have` : "one of them"}.`,
    );
  spans.forEach((a, i) => {
    for (const b of spans.slice(i + 1)) {
      if (a.kind !== b.kind) continue;
      // "1000 mm" and "1 meter".
      if (!temperature && !a.range && !b.range) {
        if (a.low === b.low) say(`"${a.value}" and "${b.value}" are the same amount; keep one.`);
      }
      // Two whole windows may overlap; the same one twice may not.
      else if (windows) {
        if (a.low === b.low && a.high === b.high)
          say(`"${a.value}" and "${b.value}" are the same window.`);
      }
      // "Above 500 L" starts after 500 L; two ranges may touch only as temperatures do.
      else if (
        a.range && b.range
          ? temperature
            ? a.low < b.high && b.low < a.high
            : a.low < b.high && b.low < a.high
              ? true
              : a.high === b.low && Number.isFinite(b.high)
          : a.range !== b.range && a.low <= b.high && b.low <= a.high
      )
        say(`"${a.value}" and "${b.value}" overlap.`);
    }
  });
  // Ranges follow one another: after "201 - 500 L", "Above 1000 L" leaves 750 L with no place.
  const ranges = spans.filter((s) => s.range).sort((x, y) => x.low - y.low);
  if (!temperature && !windows)
    ranges.slice(1).forEach((next, i) => {
      const last = ranges[i]!;
      if (gapBetween(last, next, next.value))
        say(
          `"${next.value}" leaves a gap after "${last.value}". Write "${endingBefore(last.value, next.value)}" instead of "${last.value}", or add a range between them.`,
        );
    });
  // The smallest and the largest product need a place too.
  if (!temperature && !windows && ranges.length > 1 && ranges.length === spans.length) {
    if (ranges[0]!.low > 0) say(`"${ranges[0]!.value}" is the first range; start with "Up to …".`);
    if (Number.isFinite(ranges.at(-1)!.high))
      say(
        `"${ranges.at(-1)!.value}" is the last range and has an end. Write "${openEnded(ranges.at(-1)!.value)}" instead.`,
      );
  }
  // Ranges cover everything by their nature, so products left out mean another unit, or the wrong end of a window.
  if (!temperature && values.length > 1 && ranges.length === spans.length && ranges.length) {
    const own = q.data.filter((l) => {
      const kind = l.spec === filterSpec(q) ? amountIn(l.value)?.kind : undefined;
      return kind && (kind !== BARE || spans.some((s) => s.kind === BARE));
    });
    const all = own.reduce((n, l) => n + l.products, 0);
    const held = onProducts(confidence(list, q, null));
    if (all >= 5 && held * 2 < all)
      say(
        `only ${held} of ${all} products fit a value. Use the unit and the numbers sellers typed: ${own
          .slice(0, 6)
          .map((l) => l.value)
          .join(", ")}.${windows ? ' Or use kind "highest" or "lowest".' : ""}`,
      );
  }
  if (temperature && spans.length && spans.length < values.length)
    say("mixes temperatures and words; use only temperatures, or only words.");
  if (temperature) {
    const lists = [...(live?.isqs ?? []), ...(doc?.isqs ?? [])];
    const single = lists
      .filter((x) => isTemperatureName(x.name))
      .map((x) => x.values.filter((v) => parseTemperature(v)?.nums.length === 1))
      .find((x) => x.length >= 3);
    if (!values.length && single)
      say(`has no values, but there are single temperatures to use: ${single.join(", ")}.`);
    const listed = new Set(
      lists
        .flatMap((x) => x.values)
        .flatMap((v) => parseTemperature(v)?.nums ?? (v.match(/-?\d+(\.\d+)?/g) ?? []).map(Number)),
    );
    // "501 to 800 °C" is the listed "500 - 800 °C", one step after "Up to 500 °C".
    for (const v of values)
      if (
        (parseTemperature(v)?.nums ?? []).some(
          (n) => !listed.has(n) && !(n > 0 && listed.has(n - 1)),
        )
      )
        say(`"${v}" is not in LIVE ISQS or CONTEXT ISQS.`);
    if (out.length && !single)
      say("without 2 temperatures that don't overlap, use a list in words from CONTEXT ISQS.");
  }
  return out;
}

const filterSpec = (q: ListQuestion) =>
  q.data.find((d) => norm(d.spec) === norm(q.filter.linked_listing_spec ?? ""))?.spec;

const onProducts = (vc: ValueConfidence[]) => vc.reduce((n, c) => n + (c.listings ?? 0), 0);

/**
 * Whether a value covers a product's amount, also one typed with a note: "4 m (13.12 ft)" is 4 m, "12 V" is 12 V DC. A
 * product's own range may start where the one before ends: "200 - 300 L" is in "201 - 300 L".
 */
function holds(value: string, listed: string, own: Amount, span: ValueList["span"]) {
  const a = amountIn(value);
  if (!a) return false;
  if (span === "windows")
    return a.kind === own.kind && Math.abs(a.low - own.low) < 0.01 && a.high === own.high;
  const whole = own.range && Number.isFinite(own.high);
  if (span && whole) {
    const end = span === "highest" ? own.high : own.low;
    return a.kind === own.kind && end >= a.low && end <= a.high;
  }
  // A product of "up to 500 kg" is a 500 kg one.
  if (/^\s*(up ?to|less than|below|under|<)/i.test(listed) && Number.isFinite(own.high))
    return a.kind === own.kind && own.high <= a.high && own.high >= a.low && a.low !== own.high;
  if (holdsAmount(value, listed)) return true;
  const one = a.low / Number(value.match(/\d+(\.\d+)?/)?.[0] ?? NaN);
  const start = a.range && own.range && one ? a.low - one : a.low;
  return a.kind === own.kind && own.low >= start && own.high <= a.high;
}

/** Whether an amount written elsewhere (another input's list, a search) is this value or inside it. */
export function coversAmount(value: string, listed: string): boolean {
  const own = amountIn(listed);
  const a = amountIn(value);
  // 500 L is in "401 - 500 L", not in "Above 500 L".
  if (a?.high === Infinity && own?.high === a.low && own.kind === a.kind) return false;
  return holdsAmount(value, listed) || Boolean(own && holds(value, listed, own, undefined));
}

/** How wide a value's range is: 0 for one amount or for words, no end for "Above 500 L". */
export function spread(value: string): number {
  const a = amountIn(value);
  return a ? a.high - a.low : 0;
}

/** Lists that start above this are of what a machine heats to, not of what it cools to (°C). */
const HOT = 40;
/**
 * The temperature value a product belongs to, by its own figures. Single temperatures say what a machine reaches: one
 * of "-40 to -82 °C" reaches -80 °C. A range has to hold the product's whole range. null when the figures don't say.
 */
function reached(values: string[], listed: string): string | null {
  const own = parseTemperature(listed);
  if (!own) return null;
  const read = values.map((value) => ({ value, q: parseTemperature(value) }));
  if (read.some((x) => !x.q)) return null;
  const coldest = Math.min(...own.nums);
  const warmest = Math.max(...own.nums);
  // An oven, a furnace or a sleeve goes by the highest temperature: one of 50 to 700 °C reaches 700 °C.
  if (read.every((x) => Math.min(...x.q!.nums) > HOT)) {
    if (read.every((x) => x.q!.range === ""))
      return (
        read
          .filter((x) => x.q!.nums[0]! <= warmest)
          .sort((a, b) => b.q!.nums[0]! - a.q!.nums[0]!)[0]?.value ?? ""
      );
    return (
      read.find((x) => {
        const [low, high] = ends(x.q!);
        return low <= warmest && warmest <= high;
      })?.value ?? null
    );
  }
  if (read.every((x) => x.q!.range === ""))
    return (
      read.filter((x) => x.q!.nums[0]! >= coldest).sort((a, b) => a.q!.nums[0]! - b.q!.nums[0]!)[0]
        ?.value ?? ""
    );
  return (
    read.find((x) => {
      const [low, high] = ends(x.q!);
      return Math.min(low, high) <= coldest && warmest <= Math.max(low, high);
    })?.value ?? null
  );
}

/** Inches and millimetres of one trade size are never quite equal: 4 inch pipe is 100 mm, 1/2 inch is 15 mm. */
const NOMINAL = 0.06;
const NOMINAL_SAID = 0.3;
/** How far apart two single amounts of one kind typed in two systems are (0.016 for 4 inch and 100 mm); null for others. */
function apart(value: string, listed: string): number | null {
  const [a, b] = [amountIn(value), amountIn(listed)];
  const [x, y] = [unitSize(value), unitSize(listed)];
  if (!a || !b || !x || !y || a.kind !== b.kind || a.range || b.range || sameSystem(x, y))
    return null;
  return Math.abs(a.low - b.low) / Math.max(a.low, b.low);
}

/** The value a line that is no amount is written as: "900x600 mm" is 900 x 600 mm. Of several sizes, none. */
function written(list: ValueList, listed: string) {
  const same = list.values.find((v) => norm(v.value) === norm(listed));
  const sizes = same ? [] : list.values.filter((v) => holdsSize(v.value, listed));
  return same ?? (sizes.length === 1 ? sizes[0] : undefined);
}

/** The value each line belongs to, by the line's id. */
function ownersOf(list: ValueList, q: ListQuestion): Map<number, string> {
  const owner = new Map<number, string>();
  for (const line of q.data) {
    // Where both are amounts, code says which value holds it ("345 L" in "301 - 400 L"); else the model did.
    const own = isTemperature(q.filter) ? null : amountIn(line.value);
    const said = list.values.find((v) => v.ids.includes(line.id));
    const holding = own
      ? list.values.filter((v) => holds(v.value, line.value, own, list.span))
      : [];
    const second = own && !holding.length ? inBrackets(line.value) : undefined;
    const other = second ? amountIn(second) : null;
    if (other)
      holding.push(...list.values.filter((v) => holds(v.value, second!, other, list.span)));
    if (own && !holding.length) {
      const near = list.values
        .map((v) => ({ v, off: apart(v.value, line.value) ?? 1 }))
        .filter(({ v, off }) => off <= (v === said ? NOMINAL_SAID : NOMINAL))
        .sort((x, y) => Number(y.v === said) - Number(x.v === said) || x.off - y.off)[0];
      if (near) holding.push(near.v);
    }
    const at = said && holding.includes(said) ? said : holding[0];
    if (isTemperature(q.filter)) {
      const by = reached(
        list.values.map((v) => v.value),
        line.value,
      );
      // "" is a product that reaches none of the listed temperatures.
      if (by !== null) {
        if (by) owner.set(line.id, by);
        continue;
      }
    }
    // "10 m" under m³, or "50 kg" under kg/day, is in another unit as typed: the model's word counts.
    // Nor can code say which whole window is the nearest to a product's.
    const checked =
      own && list.span !== "windows" && said && amountIn(said.value)?.kind === own.kind;
    const value =
      at ?? (checked ? undefined : (said ?? (own ? undefined : written(list, line.value))));
    if (value) owner.set(line.id, value.value);
  }
  return owner;
}

/** Each value's confidence: the products and searches it covers, a line counted once. */
function confidence(
  list: ValueList,
  q: ListQuestion,
  listing: Evidence["listing"],
): ValueConfidence[] {
  const owner = ownersOf(list, q);
  // A list reads one product spec: the one most of its products come from, so no product counts twice.
  const bySpec = new Map<string, number>();
  for (const l of q.data)
    if (l.products && owner.has(l.id)) bySpec.set(l.spec, (bySpec.get(l.spec) ?? 0) + l.products);
  const spec = [...bySpec].sort((a, b) => b[1] - a[1])[0]?.[0];
  const filled = listing?.fields.find((x) => x.key === spec)?.filled ?? 0;
  return list.values.map(({ value }) => {
    const mine = q.data.filter((l) => owner.get(l.id) === value);
    const listings = mine.reduce((n, l) => n + (l.spec === spec ? l.products : 0), 0);
    const demand: Record<string, number> = {};
    for (const l of mine)
      for (const [src, share] of Object.entries(l.searches))
        demand[src] = (demand[src] ?? 0) + share;
    const demand_pct = Object.keys(demand).length
      ? Math.min(100, round1(Math.max(...Object.values(demand))))
      : null;
    const fill_pct = listings && filled ? Math.min(100, round1((listings / filled) * 100)) : null;
    const level = levelFor(demand_pct, fill_pct, listings);
    const why = [
      ...(demand_pct === null ? [] : [`${demand_pct}% of the keyword demand`]),
      ...(fill_pct === null
        ? []
        : [`${fill_pct}% of the listings that fill ${spec} (${listings})`]),
    ];
    return {
      value,
      // The list only works whole, so a value on a product is an option even when few have it.
      level: listing?.count && !listings ? "Low" : level === "Low" ? "Medium" : level,
      why: [...why, ...(listings ? [] : ["on no product, so Low"])].join(" · "),
      fill_pct,
      listings,
      demand_pct,
      source: "data" as const,
    };
  });
}

/** Without a value that only joins two others of its list: "Single/3 Phase" beside "Single Phase" and "3 Phase". */
function withoutJoined(list: ValueList): ValueList {
  const values = list.values.map((v) => ({ ...v, ids: [...v.ids] }));
  const kept = values.filter((v) => {
    const parts = v.value.split(/\s*\/\s*/).filter(Boolean);
    if (parts.length < 2) return true;
    const into = parts.map((p) =>
      values.find((x) => x !== v && !x.value.includes("/") && sameOption(p, x.value, list.name)),
    );
    if (into.some((x) => !x)) return true;
    // Its products can be had as each; a line counts once, so for the one with fewer.
    into.sort((a, b) => a!.ids.length - b!.ids.length)[0]!.ids.push(...v.ids);
    return false;
  });
  return kept.length < values.length ? { ...list, values: kept } : list;
}

/**
 * Puts the lists on their ISQs, in place. An ISQ is never split: of two lists for one, the one on the most products is
 * used. One with no list for a hidden ISQ changes nothing.
 */
export function applyLists(
  filters: FilterRow[],
  lists: ValueList[],
  questions: ListQuestion[],
  listing: Evidence["listing"],
): string[] {
  const notes: string[] = [];
  for (const q of questions) {
    const f = q.filter;
    const mine = lists.filter((l) => l.filter === f).map(withoutJoined);
    const was = (f.selected_values ?? []).join(", ");
    const original = structuredClone(f);
    const full = mine.filter((l) => l.values.length >= MIN_VALUES);
    if (mine.length && !full.length && f.selected) {
      f.selected = false;
      // isShown goes by the shown values, so none may stay.
      f.selected_values = [];
      f.select_note = "No list of values a buyer could pick one from";
      notes.push(`"${f.name}": not shown, no list a buyer could pick one value from (${was}).`);
    }
    const free = full.filter(
      (l) => !filters.some((x) => x !== f && x.selected && norm(x.name) === norm(l.name)),
    );
    const best = free
      .map((list) => ({ list, vc: confidence(list, q, listing) }))
      .sort((a, b) => onProducts(b.vc) - onProducts(a.vc))[0];
    if (best) {
      const { list, vc } = best;
      const all = list.values.map((v) => v.value);
      const values =
        all.length > MAX_SHOWN_VALUES ? rankValues(all, vc).slice(0, MAX_SHOWN_VALUES) : all;
      f.name = list.name;
      f.values = inNumberOrder(values) ?? values;
      f.selected_values = [...f.values];
      f.value_confidence = f.values.map((v) => vc.find((c) => c.value === v)!);
      f.selected = true;
      delete f.select_note;
      const unit = f.unit ?? (isTemperature(f) ? CELSIUS : undefined);
      if (unit && values.every((v) => readQuantity(v, unit)?.unit === unit)) f.unit = unit;
      else delete f.unit;
      const now = f.selected_values.join(", ");
      if (now !== was || f.name !== original.name)
        notes.push(
          `"${original.name}"${f.name === original.name ? "" : ` → "${f.name}"`}: ${now} (before: ${was || "none"}).`,
        );
    }
  }
  return notes;
}
