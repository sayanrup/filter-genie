/*
 * Measurements in ISQ values (skill 15): Area, Size, Length, Width, Height and the like, and machine figures —
 * Capacity, Output, Power, Weight, Volume. A value is read as a quantity — a length ("20 ft"), an area
 * ("500 sq ft"), a size of 2–3 axes ("10 x 12 ft"), a weight ("50 kg"), a volume ("500 L"), a power rating
 * ("5 kW", "2 HP"), a rate ("100 kg/hr", "500 L/day") or a range of one of those ("Up to 500 sq ft",
 * "50 - 100 kg/hr", "Above 1000 sq ft") — and written back in one spelling, so "20ft", "20 Feet" and "20 FT." are
 * one value. Anything that isn't a quantity ("as per requirement", "1 BHK", "Other") is not one, and the
 * measurement check drops it. Units are never converted: a value in another unit than its ISQ's ("2 HP" under
 * kW, "6500 kg/day" under kg/hr) is left out, not recalculated.
 */

export type QuantityKind =
  | "length"
  | "area"
  | "dims"
  | "weight"
  | "volume"
  | "power"
  | "rate"
  | "temperature"
  | "figure"
  | "bare";
export type QuantityRange = "" | "upto" | "above" | "between";

/** The kind a unit gives a single number. */
type UnitKind = Exclude<QuantityKind, "dims" | "bare">;

export interface Quantity {
  /** "bare" is a number with no unit ("20"): it takes its ISQ's kind and unit. */
  kind: QuantityKind;
  /**
   * "ft", "m", "mm", "cm", "inch", "sq ft", "sq m", "acre", "sq yd", "hectare", "kg", "g", "ton", "L", "ml",
   * "kW", "HP", "W", a rate such as "kg/hr", "L/day" or "pcs/min", or "" when none is written.
   */
  unit: string;
  /** The axes of a size, the one number of a single quantity, or the low and high end of a range. */
  nums: number[];
  range: QuantityRange;
}

const NUM = String.raw`\d+(?:\.\d+)?`;
const AREA_UNIT = String.raw`sq\.?\s*(?:ft|feet|foot|fts)\.?|sqft|sft|square\s*(?:feet|foot|ft)|sq\.?\s*(?:mtrs?|met(?:er|re)s?|mt|m)\.?|sqmtr?|sqmt|sqm|square\s*met(?:er|re)s?|acres?|hectares?|sq\.?\s*(?:yards?|yds?)|square\s*yards?|gaj`;
const LENGTH_UNIT = String.raw`ft\.?|feet|foot|fts|'|mm|cm|mtrs?\.?|met(?:er|re)s?|m|inch(?:es)?|in|"`;
const WEIGHT_UNIT = String.raw`kgs?|kilo(?:gram)?s?|grams?|gms?|g|tonnes?|tons?`;
const VOLUME_UNIT = String.raw`ltrs?|lit(?:re|er)s?|lit|lt|l|ml|millilit(?:re|er)s?`;
const POWER_UNIT = String.raw`kw|kilowatts?|hp|horse\s*power|watts?|w`;
const COUNT_UNIT = String.raw`pcs|pieces?|nos`;
const TIME_UNIT = String.raw`min(?:ute)?s?|h|hrs?|hours?|shifts?|days?`;
/** "kg/hr", "L per day", "pcs/min", and the short forms LPH, LPD, TPH, TPD. */
const RATE_UNIT = String.raw`(?:${WEIGHT_UNIT}|${VOLUME_UNIT}|${COUNT_UNIT})\s*(?:\/|per)\s*(?:${TIME_UNIT})|lph|lpd|tph|tpd`;
/**
 * Any other unit a seller or buyer writes after a number: "cc", "kVA", "GSM", "mAh", "V", "Tray". There is no
 * list of these: which of them measure something is the labelling model's call (step 2), and step 6 reads that
 * from the keyword dimension the ISQ is linked to. A word in any script counts.
 */
const OTHER_UNIT = String.raw`\p{L}[\p{L}\p{M}.]{0,11}(?:\s?\/\s?\p{L}{1,6})?`;
const UNIT = `(?:${RATE_UNIT}|${AREA_UNIT}|${LENGTH_UNIT}|${WEIGHT_UNIT}|${VOLUME_UNIT}|${POWER_UNIT}|${OTHER_UNIT})`;

const UNIT_LABELS: [RegExp, string, UnitKind][] = [
  [/^(sq\.?\s*(ft|feet|foot|fts)\.?|sqft|sft|square\s*(feet|foot|ft))$/, "sq ft", "area"],
  [
    /^(sq\.?\s*(mtrs?|met(er|re)s?|mt|m)\.?|sqmtr?|sqmt|sqm|square\s*met(er|re)s?)$/,
    "sq m",
    "area",
  ],
  [/^acres?$/, "acre", "area"],
  [/^hectares?$/, "hectare", "area"],
  [/^(sq\.?\s*(yards?|yds?)|square\s*yards?|gaj)$/, "sq yd", "area"],
  [/^(ft\.?|feet|foot|fts|')$/, "ft", "length"],
  [/^mm$/, "mm", "length"],
  [/^cm$/, "cm", "length"],
  [/^(mtrs?\.?|met(er|re)s?|m)$/, "m", "length"],
  [/^(inch(es)?|in|")$/, "inch", "length"],
  [/^(kgs?|kilo(gram)?s?)$/, "kg", "weight"],
  [/^(grams?|gms?|g)$/, "g", "weight"],
  [/^(tonnes?|tons?)$/, "ton", "weight"],
  [/^(ltrs?|lit(re|er)s?|lit|lt|l)$/, "L", "volume"],
  [/^(ml|millilit(re|er)s?)$/, "ml", "volume"],
  [/^(kw|kilowatts?)$/, "kW", "power"],
  [/^(hp|horse ?power)$/, "HP", "power"],
  [/^(watts?|w)$/, "W", "power"],
  [/^(pcs|pieces?|nos)$/, "pcs", "rate"],
];

const TIME_LABELS: [RegExp, string][] = [
  [/^min(ute)?s?$/, "min"],
  [/^(h|hrs?|hours?)$/, "hr"],
  [/^shifts?$/, "shift"],
  [/^days?$/, "day"],
];

const SHORT_RATES: Record<string, string> = {
  lph: "L/hr",
  lpd: "L/day",
  tph: "ton/hr",
  tpd: "ton/day",
};

/** A rate's one spelling ("Kg Per Hour" → "kg/hr"), or null when the text isn't a rate. */
function rateOf(u: string): string | null {
  if (SHORT_RATES[u]) return SHORT_RATES[u]!;
  const m = u.match(/^(.+?) ?(?:\/|per) ?(.+)$/);
  if (!m) return null;
  const base = UNIT_LABELS.find(
    ([re, , kind]) => re.test(m[1]!) && (kind === "weight" || kind === "volume" || kind === "rate"),
  );
  const time = TIME_LABELS.find(([re]) => re.test(m[2]!));
  return base && time ? `${base[1]}/${time[1]}` : null;
}

/** A unit of the table above (with its one spelling and kind), "" for none, null for anything else. */
function tableUnit(raw: string | undefined): { unit: string; kind: UnitKind } | null | "" {
  const u = (raw ?? "").trim().replace(/\s+/g, " ");
  if (!u) return "";
  const rate = rateOf(u);
  if (rate) return { unit: rate, kind: "rate" };
  // "pcs" alone is a count, not a rate: only "pcs/hr" and the like are quantities.
  for (const [re, unit, kind] of UNIT_LABELS)
    if (re.test(u)) return kind === "rate" ? null : { unit, kind };
  return null;
}

/** Words that sit after a number but are no unit: range and size words. */
const NOT_UNIT = /^(x|to|or|and|per|up|upto|above|below|under|over|only|min|max|plus|nos?)$/;

/** Another unit's one key: lower case, no dots, no plural "s" ("Trays" → "tray", "KVA" → "kva", "c.c." → "cc"). */
export const unitKey = (raw: string): string => {
  const u = raw.toLowerCase().replace(/[.\s]/g, "");
  // A rate's time is written one way: "km/h", "Km/Hr" and "km/hour" are "km/hr".
  const slash = u.indexOf("/");
  if (slash > 0) {
    const time = u.slice(slash + 1);
    const t = TIME_LABELS.find(([re]) => re.test(time))?.[1] ?? time;
    return `${unitKey(u.slice(0, slash))}/${t}`;
  }
  // "Cavities" and "Cavity".
  if (u.length >= 6 && u.endsWith("ies")) return `${u.slice(0, -3)}y`;
  return u.length >= 4 && u.endsWith("s") && !u.endsWith("ss") ? u.slice(0, -1) : u;
};

function unitOf(raw: string | undefined): { unit: string; kind: UnitKind } | null | "" {
  const known = tableUnit(raw);
  if (known !== null) return known;
  const u = (raw ?? "").trim();
  return new RegExp(`^${OTHER_UNIT}$`, "u").test(u) &&
    !NOT_UNIT.test(u.toLowerCase().split("/")[0]!)
    ? { unit: unitKey(u), kind: "figure" }
    : null;
}

const UPTO = String.raw`(?:up\s*to|upto|under|below|less\s*than|within|max(?:imum)?\.?|<=?|≤)`;
const ABOVE = String.raw`(?:above|over|more\s*than|greater\s*than|min(?:imum)?\.?|>=?|≥)`;
const AND_UP = String.raw`(?:\+|and\s*above|&\s*above|or\s*more|onwards)`;

// "u": a unit can be a word in any script.
const RE_UPTO = new RegExp(`^${UPTO}\\s*(${NUM})\\s*(${UNIT})?$`, "u");
const RE_ABOVE = new RegExp(`^${ABOVE}\\s*(${NUM})\\s*(${UNIT})?$`, "u");
const RE_AND_UP = new RegExp(`^(${NUM})\\s*(${UNIT})?\\s*${AND_UP}$`, "u");
/** "2500+ sq ft": the plus before the unit. */
const RE_PLUS = new RegExp(`^(${NUM})\\s*\\+\\s*(${UNIT})?$`, "u");
const RE_BETWEEN = new RegExp(
  `^(${NUM})\\s*(${UNIT})?\\s*(?:-|–|—|to)\\s*(${NUM})\\s*(${UNIT})?$`,
  "u",
);
const RE_DIMS = new RegExp(
  `^(${NUM})\\s*(${UNIT})?\\s*x\\s*(${NUM})\\s*(${UNIT})?(?:\\s*x\\s*(${NUM})\\s*(${UNIT})?)?$`,
  "u",
);
const RE_SINGLE = new RegExp(`^(${NUM})\\s*(${UNIT})?$`, "u");

/** One unit for a quantity written with several ("10 ft x 12 ft"): they must agree; blanks take the others'. */
function oneUnit(raw: (string | undefined)[]): { unit: string; kind: UnitKind | "" } | null {
  let out: { unit: string; kind: UnitKind | "" } = { unit: "", kind: "" };
  for (const r of raw) {
    const u = unitOf(r);
    if (u === null) return null;
    if (u === "") continue;
    if (out.unit && out.unit !== u.unit) return null;
    out = u;
  }
  return out;
}

/** A value as a quantity, or null when it isn't one. */
export function parseQuantity(text: string): Quantity | null {
  let t = text
    .toLowerCase()
    // Commas inside a number go, in thousands ("5,000") and in the Indian lakh form ("1,00,000").
    .replace(/(\d),(?=\d{2,3}(?!\d))/g, "$1")
    .replace(/[×*]/g, "x")
    .replace(/\s+/g, " ")
    .trim();
  // "25 ft (7.5 m)" is 25 ft; "Size (10 x 10 ft)" is 10 x 10 ft.
  const paren = t.match(/^(.*?)\s*\(([^)]*)\)\s*$/);
  if (paren) {
    const [, outside = "", inside = ""] = paren;
    t = /\d/.test(outside) ? outside.trim() : /\d/.test(inside) ? inside.trim() : t;
  }
  t = t.replace(/\.$/, "").trim();
  if (!/\d/.test(t)) return null;

  const single = (
    m: RegExpMatchArray | null,
    range: QuantityRange,
  ): Quantity | null | undefined => {
    if (!m) return undefined;
    const u = oneUnit([m[2]]);
    if (!u) return null;
    return { kind: u.kind || "bare", unit: u.unit, nums: [Number(m[1])], range };
  };
  for (const [re, range] of [
    [RE_UPTO, "upto"],
    [RE_ABOVE, "above"],
    [RE_AND_UP, "above"],
    [RE_PLUS, "above"],
  ] as const) {
    const q = single(t.match(re), range);
    if (q !== undefined) return q;
  }

  const between = t.match(RE_BETWEEN);
  if (between) {
    const u = oneUnit([between[2], between[4]]);
    const lo = Number(between[1]);
    const hi = Number(between[3]);
    if (!u || hi <= lo) return null;
    return { kind: u.kind || "bare", unit: u.unit, nums: [lo, hi], range: "between" };
  }

  const dims = t.match(RE_DIMS);
  if (dims) {
    const u = oneUnit([dims[2], dims[4], dims[6]]);
    // A size is made of lengths: "10 x 10 sq ft" or "2 x 50 kg" is not one.
    if (!u || (u.kind && u.kind !== "length")) return null;
    const nums = [dims[1], dims[3], dims[5]].filter((n) => n !== undefined).map(Number);
    return { kind: "dims", unit: u.unit, nums, range: "" };
  }

  const one = single(t.match(RE_SINGLE), "");
  return one ?? null;
}

const fmt = (n: number) => String(Math.round(n * 100) / 100);

/**
 * The one spelling of a quantity: "10 x 12 ft", "20 ft", "Up to 500 sq ft", "500 - 1000 sq ft", "Above 1000 sq ft".
 * `spell` writes a unit outside the table the way its ISQ writes it ("kva" → "kVA").
 */
export function formatQuantity(q: Quantity, spell?: (unit: string) => string): string {
  const written = q.kind === "figure" && spell ? spell(q.unit) : q.unit;
  const unit = written ? ` ${written}` : "";
  // "-22 - -18" can't be read, so temperatures have "to".
  if (q.kind === "temperature") {
    const [low, high] = q.nums;
    const side = { upto: low! < 0 ? "Below " : "Up to ", above: "Above ", between: "", "": "" };
    return `${side[q.range]}${fmt(low!)}${high === undefined ? "" : ` to ${fmt(high)}`}${unit}`;
  }
  if (q.range === "upto") return `Up to ${fmt(q.nums[0]!)}${unit}`;
  if (q.range === "above") return `Above ${fmt(q.nums[0]!)}${unit}`;
  if (q.range === "between") return `${fmt(q.nums[0]!)} - ${fmt(q.nums[1]!)}${unit}`;
  return `${q.nums.map(fmt).join(" x ")}${unit}`;
}

/** Two values are the same quantity when their keys are equal. */
export const quantityKey = (q: Quantity) =>
  `${q.kind}|${q.range}|${q.unit}|${q.nums.map(fmt).join("x")}`;

// ───────────────────────────── temperatures ─────────────────────────────

/** The one unit temperatures are shown in. Fahrenheit isn't converted: it isn't read as a temperature. */
export const CELSIUS = "°C";
const TEMPERATURE_NAME = /\btemp(erature)?s?\b/i;
const NOT_A_TEMPERATURE = /\b(colou?r|control\w*|sensor|display|gauge|type|mode|duty)\b/i;
/** An ISQ that holds temperatures: "Temperature Range", not "Colour Temperature" or "Temperature Control". */
export const isTemperatureName = (name: string) =>
  TEMPERATURE_NAME.test(name) && !NOT_A_TEMPERATURE.test(name);

/**
 * A value of a temperature ISQ, however it is typed: "-40 Degree C", "−40C" and "-40" are -40 °C; "-18C TO -22 deg",
 * "-18 ~ -22" and "-22 to -18" are -22 to -18 °C (coldest first). Words around it go ("Freezer -18 to -23", "Air
 * Temp = -35"). "Up to -20" is a freezer that reaches -20 °C; "less than -18" and "-18 and below" are Below -18 °C.
 * null for two ranges in one value, another scale, or no number.
 */
export function parseTemperature(text: string): Quantity | null {
  let t = text
    .toLowerCase()
    .replace(/[−–—]/g, "-")
    .replace(/\bat ambient.*$/, "");
  if (/°\s*f\b|\d\s*f\b|fahren|kelvin|\d\s*k\b/.test(t)) return null;
  // "(-) 18 To 22": the minus is for both.
  const bothBelow = /\(-\)/.test(t);
  t = t
    .replace(/\(-\)/g, "-")
    .replace(/\bminus\s*/g, "-")
    .replace(/[()*]/g, " ")
    .replace(
      /(?:°|'|\bdeg(?:ree)?s?\.?|(?<=\d\s?)deg(?:ree)?s?\.?)\s*(?:cel[sc]ius|celcius|c\b)?/g,
      " ",
    )
    .replace(/\bdegreec\b|\bdegc\b|\bcel[sc]ius\b|\bc\b|(?<=\d\s?)c\b/g, " ")
    .replace(/<\s*-+/g, "< -")
    .replace(/([+-])\s+(?=\d)/g, (m, sign: string, at: number, s: string) =>
      // "2 - 8" is a range; "- 18" and "to - 26" are below zero.
      /\d\s*$/.test(s.slice(0, at)) ? m : sign,
    )
    .replace(/\s+/g, " ")
    .trim();
  const m = t.match(
    /^([^\d+-]*)([+-]?\d+(?:\.\d+)?)(?:\s*(to|~|\/|-)?\s*([+-]?\d+(?:\.\d+)?))?\s*([a-z &]*)$/,
  );
  if (!m) return null;
  const [, before = "", first, joint, second, after = ""] = m;
  if (
    after &&
    !/^(class|fixed|max(imum)?|min(imum)?|(and|&|or) (below|above|less|lower|more|up))$/.test(after)
  )
    return null;
  const q = (nums: number[], range: QuantityRange): Quantity => ({
    kind: "temperature",
    unit: CELSIUS,
    nums,
    range,
  });
  const a = Number(first);
  if (second !== undefined) {
    if (!joint && !/^[+-]/.test(second)) return null;
    let b = Number(second);
    // "+2 C -20 C": the minus is the second number's, not a dash between them.
    if (joint === "-" && /\d -\d/.test(t)) b = -b;
    // "-18-22" and "-18 to 22" on a freezer: the second minus was left out. "-10 to 40" is 50 degrees wide: as typed.
    const near = a <= -10 && b > -a && b + a <= 12;
    if (a < 0 && b > 0 && !second.startsWith("+") && (bothBelow || joint === "-" || near)) b = -b;
    return a === b ? q([a], "") : q([Math.min(a, b), Math.max(a, b)], "between");
  }
  if (/<|\b(below|under|less than|lower than)\b/.test(before) || /below|less|lower/.test(after))
    return q([a], "upto");
  if (/>|\b(above|over|more than|min)\b/.test(before) || /above|more|up|min/.test(after))
    return q([a], "above");
  if (/\bup ?to\b|\bmax\b/.test(before) || /max/.test(after)) return q([a], a < 0 ? "" : "upto");
  return q([a], "");
}

/** A value of an ISQ in this unit as a quantity: temperatures are read their own way. */
export const readQuantity = (text: string, unit: string | undefined): Quantity | null =>
  unit === CELSIUS ? parseTemperature(text) : parseQuantity(text);

// ───────────────────────────── one spelling per unit ─────────────────────────────

const UNIT_SPELLINGS: [string, string][] = [
  ["k\\.?wh|kilowatt hours?", "kWh"],
  ["kwp", "kWp"],
  ["k\\.?w|kilowatts?", "kW"],
  ["watts?\\s?peak|wp", "Wp"],
  ["wh", "Wh"],
  ["watts?|wts?|w", "W"],
  ["kva", "kVA"],
  ["kv", "kV"],
  ["v(?:olts?)?\\s?dc", "V DC"],
  ["v(?:olts?)?\\s?ac", "V AC"],
  ["volts?|v", "V"],
  ["mah", "mAh"],
  ["ah", "Ah"],
  ["amps?|amperes?|a", "A"],
  ["hp", "HP"],
  ["hours?|hrs?|h", "hr"],
  ["ltrs?|lit(?:re|er)s?|l", "L"],
  ["ml", "ml"],
  ["kgs?", "kg"],
  ["mm", "mm"],
  ["cm", "cm"],
  ["cum|cbm|cubic\\s?met(?:er|re)s?|m3", "m³"],
  ["mtrs?|met(?:er|re)s?|m", "m"],
  ["feet|foot|ft", "ft"],
  ["inch(?:es)?|in", "inch"],
  ["hz", "Hz"],
  ["gsm", "GSM"],
  ["psi", "PSI"],
  ["stars?", "Star"],
  ["bhk", "BHK"],
  ["phase|ph", "Phase"],
  ["acres?", "acre"],
];
const N = String.raw`\d+(?:\.\d+)?(?:\/\d+)?`;
const ANY_UNIT = UNIT_SPELLINGS.map(([re]) => re).join("|");
const PER = String.raw`(?:\s*(?:\/|per)\s*(24\s*h(?:ou)?rs?|hours?|hrs?|h|days?|min(?:ute)?s?))?`;
/** A value that is a number, a range or two numbers, with a unit and maybe a word or two after it. */
const RE_UNIT_VALUE = new RegExp(
  `^((?:${UPTO}|${ABOVE})\\s*)?(${N})\\s*(${ANY_UNIT})?(?:\\s*(-|to|\\/)\\s*(${N}))?\\s*(lakhs?\\s)?(${ANY_UNIT})${PER}(?:\\s+class)?((?:\\s+[a-z(+][^\\d]*)?)$`,
  "i",
);
const spelled = (unit: string) =>
  UNIT_SPELLINGS.find(([re]) => new RegExp(`^(?:${re})$`, "i").test(unit.trim()))?.[1] ?? unit;

/**
 * A text value with its unit written one way: "550 Watt" is "550 W", "10Kw" "10 kW", "12V/24V" "12/24 V", "1/4 in"
 * "1/4 inch", "21 to 30 kg/24 hrs" "21 - 30 kg/day". Codes too: "IP 67" is "IP67", "G Plus 1" "G+1". The unit is
 * respelt, never converted. Anything else is returned as it is.
 */
export function unitSpelling(text: string): string {
  const t = text
    .replace(/[−–—]/g, "-")
    .replace(/³/g, "3")
    .replace(/(\d),(?=\d{2,3}(?!\d))/g, "$1")
    .replace(/(?:\/|\bper\b)\s*24\s*h(?:ou)?rs?\b/gi, "/day")
    .replace(/^can be used (?=up ?to)/i, "")
    .replace(/\s+/g, " ")
    .trim();
  // "30 M (100 ft)": both are written the same way.
  const both = t.match(/^([^()]*\d[^()]*?) ?\(([^()]*\d[^()]*)\)$/);
  if (both) return `${unitSpelling(both[1]!)} (${unitSpelling(both[2]!)})`;
  if (/^ip ?\d{2}(\s*\/\s*ip ?\d{2})*$/i.test(t))
    return t
      .toUpperCase()
      .replace(/IP /g, "IP")
      .replace(/\s*\/\s*/g, " / ");
  const floors = t.match(
    /^(?:g|ground)\s*(?:\+|plus)\s*(\d+)(?:\s*(?:floors?|store?ys?|stories))?$/i,
  );
  if (floors) return `G+${floors[1]}`;
  if (/%\s+class$/i.test(t)) return t.replace(/\s+class$/i, "");
  const m = t.match(RE_UNIT_VALUE);
  if (!m) return text;
  const [, side, first, unitA, joint, second, lakh, unitB = "", per, rest = ""] = m;
  const unit = spelled(unitB);
  // "600 W to 1 kW" has two units: as it is.
  if (unitA && (!second || spelled(unitA) !== unit)) return text;
  const time = per ? (/^(24|d)/i.test(per) ? "/day" : /^h/i.test(per) ? "/hr" : "/min") : "";
  const above = side && new RegExp(`^${ABOVE}`, "i").test(side.trim());
  // "Up to 250-300 kW" is up to 300 kW.
  if (side && second && joint !== "/")
    return `${above ? `Above ${first}` : `Up to ${second}`} ${unit}${time}${rest}`;
  const range = second ? (joint === "/" ? `/${second}` : ` - ${second}`) : "";
  const under = side && /below|under|less|<(?!=)/i.test(side);
  const word = !side ? "" : above ? "Above " : under ? "Below " : "Up to ";
  return `${word}${first}${range} ${lakh ? "lakh " : ""}${unit}${time}${rest}`;
}

/** A number or range with only its unit, as an amount that compares ("1000 mm" and "1 m"); null for anything else. */
export function plainAmount(
  text: string,
): { kind: string; low: number; high: number; range: boolean } | null {
  // "30 m (100 ft)" is 30 m.
  const m = unitSpelling(text)
    .replace(/ \([^()]*\d[^()]*\)$/, "")
    .match(
      /^(Up to |Below |Above )?(\d+(?:\.\d+)?)(?: - (\d+(?:\.\d+)?))? ([a-zA-Z³ ]+(?:\/(?:day|hr|min))?)$/,
    );
  if (!m) return null;
  const { kind, size, known } = orderUnit(m[4]!.toLowerCase().replace("³", "3").replace(" ", ""));
  if (!known) return null;
  const at = (n: string) => Math.round(Number(n) * size * 1e6) / 1e6;
  const low = at(m[2]!);
  if (m[3]) return { kind, low, high: at(m[3]), range: true };
  if (m[1])
    return {
      kind,
      low: m[1] === "Above " ? low : 0,
      high: m[1] === "Above " ? Infinity : low,
      range: true,
    };
  return { kind, low, high: low, range: false };
}

/** One key for the same amount in any of its units; null when the value is more than an amount. */
export function amountKey(text: string): string | null {
  const a = plainAmount(text);
  return a && `${a.kind}|${a.range ? "r" : ""}|${a.low}|${a.high}`;
}

// ───────────────────────────── is this amount on a product? ─────────────────────────────

/** Units of one kind, each with its size in the kind's base unit; spellings on the left are matched whole. */
const SCALES: [RegExp, string, number][] = [
  [/^mm$/, "length", 0.001],
  [/^cm$/, "length", 0.01],
  [/^(m|mtrs?|met(er|re)s?)$/, "length", 1],
  [/^(ft|feet|foot|')$/, "length", 0.3048],
  [/^(in|inch(es)?|")$/, "length", 0.0254],
  [/^(g|gms?|grams?)$/, "weight", 0.001],
  [/^(kgs?|kilo(gram)?s?)$/, "weight", 1],
  // "TR" is an air conditioner's ton: under one spec "5 TR" and "5 Ton" are the same rating.
  [/^(t|mt|tr|tons?|tonnes?)$/, "weight", 1000],
  [/^ml$/, "volume", 0.001],
  [/^(l|lt|lit|ltrs?|lit(er|re)s?)$/, "volume", 1],
  [/^(m3|cum|cbm|cubicmet(er|re)s?)$/, "cubic", 1],
  [/^(w|watts?)$/, "power", 0.001],
  [/^(kw|kilowatts?)$/, "power", 1],
  [/^(v|volts?|vac)$/, "volt", 1],
];
const PER_HOUR: [RegExp, number][] = [
  [/^min(ute)?s?$/, 60],
  [/^(h|hrs?|hours?)$/, 1],
];
const RE_AMOUNT = new RegExp(
  `^(?:(${UPTO})|(${ABOVE}))?\\s*(${NUM})\\s*([a-z"'][a-z0-9 ./]*?)?(?:\\s*(?:-|–|—|to)\\s*(${NUM})\\s*([a-z"'][a-z0-9 ./]*)?)?$`,
);

/** A number or range in its kind's base unit; kind "" when it has no unit. null when it is neither. */
function amountOf(text: string): { kind: string; low: number; high: number } | null {
  const t = text
    .toLowerCase()
    .replace(/(\d),(?=\d{2,3}(?!\d))/g, "$1")
    .replace(/³/g, "3")
    .replace(/\s*\bper\b\s*/g, "/")
    .trim();
  const m = t.match(RE_AMOUNT);
  if (!m) return null;
  const [, upto, above, first, unitA, second, unitB] = m;
  const u = (unitB ?? unitA ?? "").replace(/[\s.]/g, "").replace(/^(l|t)p(m|h)$/, "$1/$2");
  const [head = "", time] = u.split("/");
  const scale = SCALES.find(([re]) => re.test(head));
  const hours = time ? PER_HOUR.find(([re]) => re.test(time === "m" ? "min" : time)) : undefined;
  const size = (scale?.[2] ?? 1) * (hours?.[1] ?? 1);
  const kind = (scale?.[1] ?? unitKey(head)) + (time ? `/${hours ? "hr" : time}` : "");
  const a = Number(first) * size;
  if (second) return { kind, low: a, high: Number(second) * size };
  return { kind, low: above ? a : upto ? 0 : a, high: above ? Infinity : a };
}

/**
 * Whether a product with `listed` has the amount `value`: the same number in any unit of its kind ("4500 mm" is
 * "4.5 m"), or one inside it when it is a range ("50 cum" in "30 - 84 m3/hr": sellers leave the "per hour" out). A
 * number with no unit is in the value's own. Only says that a value is on a product; units shown are never converted.
 */
export function holdsAmount(value: string, listed: string): boolean {
  const a = amountOf(value);
  const b = amountOf(listed);
  if (!a || !b) return false;
  if (!b.kind) {
    // Compared as written: the value without its unit's size.
    const own = amountOf(value.replace(/[a-z"'³/].*$/i, "").trim());
    return Boolean(own && a.low === a.high && b.low === b.high && own.low === b.low);
  }
  const cubic = a.kind.startsWith("cubic") && (a.kind === "cubic" || b.kind === "cubic");
  if (a.kind !== b.kind && !(cubic && b.kind.startsWith("cubic"))) return false;
  const slack = 1e-6 * Math.max(1, b.low);
  return b.low >= a.low - slack && b.high <= a.high + slack;
}

/** A size's sides in metres, or as written when it has no unit; null when the text isn't a size. */
function sidesOf(text: string): { sides: number[]; unit: boolean } | null {
  const q = parseQuantity(text);
  if (q?.kind !== "dims") return null;
  const scale = SCALES.find(([re]) => re.test(q.unit))?.[2];
  return { sides: q.nums.map((n) => n * (scale ?? 1)), unit: scale !== undefined };
}

/**
 * Whether a product with `listed` has the size `value`. When only one of the two gives a height, they are compared on
 * length and width: sellers write "20 x 10 ft" for a "20 x 10 x 8.5 ft" cabin. Two different heights are two sizes, and
 * so are "20 x 10" and "10 x 20". A size in brackets counts too: "6x3 m (20x10 ft)" is also 20 x 10 ft.
 */
export function holdsSize(value: string, listed: string): boolean {
  const a = sidesOf(value);
  if (!a) return false;
  return [listed, listed.match(/\(([^)]*)\)\s*$/)?.[1] ?? ""].some((text) => {
    const b = sidesOf(text);
    if (!b) return false;
    // A product's size with no unit is in the value's own: compared as written.
    const own = b.unit ? a.sides : (parseQuantity(value)?.nums ?? []);
    if (b.unit && !a.unit) return false;
    const n = Math.min(own.length, b.sides.length);
    return own.slice(0, n).every((x, i) => Math.abs(x - b.sides[i]!) <= 1e-6 * Math.max(1, x));
  });
}

// ───────────────────────────── numbers in order ─────────────────────────────

/** Units that only the order needs, beside SCALES: how many of the base unit one is. */
const ORDER_UNITS: [RegExp, string, number][] = [
  [/^(wp|watts?p)$/, "power", 0.001],
  [/^kwp$/, "power", 1],
  [/^mwp?$/, "power", 1000],
  [/^(hp|horsepower)$/, "power", 0.7457],
  [/^(vdc|vac)$/, "volt", 1],
  [/^kv$/, "volt", 1000],
  [/^wh$/, "energy", 0.001],
  [/^kwh$/, "energy", 1],
  [/^mwh$/, "energy", 1000],
  [/^va$/, "apparent power", 0.001],
  [/^kva$/, "apparent power", 1],
  [/^mah$/, "charge", 0.001],
  [/^ah$/, "charge", 1],
  [/^(a|amps?|amperes?)$/, "current", 1],
  [/^(h|hrs?|hours?)$/, "hours", 1],
  [/^c$/, "temperature", 1],
];

const WORD_NUMBERS: Record<string, number> = {
  single: 1,
  one: 1,
  double: 2,
  dual: 2,
  two: 2,
  triple: 3,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
};

const SIGNED = String.raw`[+-]?\s*\d+(?:\.\d+)?`;
/** What follows a number: no digit, but for "m3"; a hyphen only before a letter ("half-cut"). */
const TAIL = String.raw`(?:m3|[^\d+-]|-(?=[a-z]))*?`;
const AND_DOWN = String.raw`(?:and|&|or)\s*(?:below|less|lower)`;
const RE_ORDER = new RegExp(
  `^(?:(${UPTO})|(${ABOVE}))?\\s*(${SIGNED})\\s*-?(${TAIL})(?:(?:-|/|to)\\s*(${SIGNED})\\s*(${TAIL}))?(?:(${AND_UP})|(${AND_DOWN}))?$`,
);
/** "IP65", "SS 304 Grade", "R-134A", "FKG 1200C": letters, a number, and words or letters with no digit. */
const RE_CODE = /^([a-z][a-z .&-]*?)[ -]*(\d+(?:\.\d+)?)(?:[a-z]*)(?:\s[^\d]*)?$/;

/** A unit's kind and size, for ordering. Words that are no known unit are things counted: "2 Doors", "Double Lid". */
function orderUnit(raw: string): { kind: string; size: number; known: boolean } {
  const find = (text: string) => {
    const u = text.replace(/[\s.]/g, "").replace(/^(l|t)p(m|h|d)$/, "$1/$2");
    const [head = "", time] = u.split("/");
    const unit = [...SCALES, ...ORDER_UNITS].find(([re]) => re.test(head));
    const hours = !time
      ? undefined
      : /^(d|days?)$/.test(time)
        ? 1 / 24
        : PER_HOUR.find(([re]) => re.test(time === "m" ? "min" : time))?.[1];
    const area = unit ? null : tableUnit(text.trim());
    return {
      kind:
        (unit?.[1] ?? (area ? area.unit : time ? unitKey(head) : head && "count")) +
        (time ? `/${hours ? "hr" : unitKey(time)}` : ""),
      size: (unit?.[2] ?? 1) * (hours ?? 1),
      known: Boolean(unit || area),
    };
  };
  const whole = find(raw);
  // "5 Watt LED Bulbs" and "380 V Three Phase" are watts and volts.
  const first = raw.trim().split(/\s+/)[0] ?? "";
  if (whole.known || first === raw.trim()) return whole;
  const start = find(first);
  return start.known ? start : whole;
}

interface Order {
  /** What it is a number of: only values of one kind are compared. "" is a number with no unit. */
  kind: string;
  size: number;
  /** The figures to compare, one after another, as they are read. */
  nums: number[];
}

function numberOf(t: string): (Order & { known: boolean }) | null {
  const dims = parseQuantity(t);
  if (dims?.kind === "dims") {
    const { size } = orderUnit(dims.unit);
    return { kind: "size", size, nums: dims.nums, known: true };
  }
  const m = t.match(RE_ORDER);
  if (!m || /\d\s*x\s*\d/.test(t)) return null;
  const [, upto, above, first, unitA = "", second, unitB = "", andUp, andDown] = m;
  const a = orderUnit(unitA);
  const b = orderUnit(unitB);
  const num = (s: string) => Number(s.replace(/\s/g, ""));
  const x = num(first!);
  if (second) {
    if (unitA.trim() && unitB.trim() && a.kind !== b.kind) return null;
    const { kind, size, known } = unitB.trim() ? b : a;
    // "600 W to 1 kW": the first number has a unit of its own.
    return { kind, size, known, nums: [unitA.trim() ? (x * a.size) / size : x, num(second)] };
  }
  // At one number: "Up to 5", then "5", then "5 - 10", then "Above 5".
  const end = upto || andDown ? -Infinity : above || andUp ? Infinity : x;
  return { kind: a.kind, size: a.size, known: a.known, nums: [x, end] };
}

/** Where a value stands among numbers, or null when it isn't one. */
function orderOf(text: string): Order | null {
  let t = text
    .toLowerCase()
    .replace(/[−–—]/g, "-")
    .replace(/\s*~\s*/g, " to ")
    .replace(/(\d),(?=\d{2,3}(?!\d))/g, "$1")
    .replace(/³/g, "3")
    .replace(/cubic\s*met(?:er|re)s?/g, "m3")
    .replace(/°|\bdeg(?:ree)?s?(?=\s|c\b|$)|(?<=\d)deg(?:ree)?s?/g, " ")
    .replace(/\bcel[sc]ius\b/g, "c")
    .replace(/\bc\s+c\b/g, "c")
    .replace(/\s*\bper\b\s*/g, "/")
    .replace(/\/\s*24\s*h(?:ou)?rs?\b/g, "/day")
    .replace(/\bv\s+(dc|ac)\b/g, "v$1")
    .replace(/\b(around|about|approx\.?)\s+/g, "")
    .replace(/\s+class$/, "")
    .replace(/\bstainless\s+steel(?=\s*\d)/g, "ss")
    .replace(/\s+/g, " ")
    .trim();
  // "30 m (100 ft)" is 30 m; "(-2 to 12 c)" and "Full SS (SS 304)" are what is in the brackets.
  const inner = t.match(/^([^()]*)\(([^()]*)\)$/);
  if (inner) t = (/\d/.test(inner[1]!) || !/\d/.test(inner[2]!) ? inner[1]! : inner[2]!).trim();
  // "G+1" and "Ground + 1 Storey" have two floors; "Set of 6" is six pieces.
  t = t
    .replace(/^(?:g|ground)\s*(?:\+|plus)\s*(\d+).*$/, (_, n) => `${Number(n) + 1} floor`)
    .replace(/^ground floor(?: only)?$/, "1 floor")
    .replace(/^(?:set|pack) of (\d+)$/, "$1 piece");
  const word = t.match(/^([a-z]+)(?:[ -](.*))?$/);
  if (word && Object.hasOwn(WORD_NUMBERS, word[1]!) && !/\d/.test(word[2] ?? ""))
    t = `${WORD_NUMBERS[word[1]!]} ${word[2] ?? ""}`.trim();
  t = t.replace(
    /(\d+(?:\.\d+)?)(?:\s*-\s*(\d+(?:\.\d+)?))?\s*lakhs?\b/g,
    (_, lo, hi) => `${Number(lo) * 1e5}${hi ? `-${Number(hi) * 1e5}` : ""}`,
  );
  // Workshop fractions: "3/8 inch", "1 1/2 HP". "12/24 V" is two voltages, not a fraction.
  t = t.replace(/(?:(\d+)[ -])?\b(\d+)\/(2|4|8|16|32|64)\b/g, (m, whole, a, b) =>
    Number(a) < Number(b) ? String(Number(whole ?? 0) + Number(a) / Number(b)) : m,
  );

  const plain = numberOf(t);
  if (plain) return plain;
  const ratio = t.match(/^(\d+)\s*:\s*(\d+)$/);
  if (ratio) return { kind: "ratio", size: 1, nums: [Number(ratio[1]), Number(ratio[2])] };
  // "6061 T6": an alloy and its temper.
  const alloy = t.match(/^(\d{4})[ -]?([a-z])(\d+)$/);
  if (alloy)
    return { kind: `code ${alloy[2]}`, size: 1, nums: [Number(alloy[1]), Number(alloy[3])] };
  // Codes go by their number under one prefix; "R22 / R407C" by the first, then the second.
  const codes = t.split("/").map((c) => c.trim().match(RE_CODE));
  if (codes.every(Boolean)) {
    const prefix = new Set(codes.map((c) => c![1]!.replace(/[^a-z]/g, "")));
    // Words before a real measure are not a code: "Max Load 5 kg", "Freezer Below -17 C".
    const measure = codes.length === 1 ? numberOf(t.replace(/^[^\d]*(?=\d)/, "")) : null;
    if (prefix.size === 1 && !(measure?.known && /\s/.test(t)))
      return { kind: `code ${[...prefix][0]}`, size: 1, nums: codes.map((c) => Number(c![2])) };
  }
  // Words before the number: "Freezer -18 to -23 C", "Can be used up to 300 kW". Only with a unit that is known.
  const from = t.search(new RegExp(`(?:\\b(?:${UPTO}|${ABOVE})\\s*)?(?<![a-z\\d])[+-]?\\d`));
  const rest = from > 0 ? numberOf(t.slice(from).trim()) : null;
  return rest?.known ? rest : null;
}

/**
 * The values with their numbers from smallest to largest, by the first figure as it is read, then the second: numbers,
 * ranges, "Up to" and "Above" values, sizes, temperatures, codes with one prefix ("IP44", "IP65") and number words
 * ("Single", "Double"). Units of one kind compare ("800 W" before "1 kW"). Values that can't be compared are kept
 * apart: the largest group of one kind first, then the others, then the words in the order given, and "Other" last.
 * null when no two values can be compared.
 */
export function inNumberOrder(values: string[]): string[] | null {
  const rows = values.map((v, i) => ({ v, i, o: orderOf(v) }));
  // Sellers' "m³" often comes as "m": beside a value in m3 it is one.
  const cubic = rows.some((r) => r.o?.kind.startsWith("cubic"));
  if (cubic)
    for (const r of rows)
      if (r.o && [1, 60, 1 / 24].includes(r.o.size))
        r.o.kind = r.o.kind.replace(/^length/, "cubic");
  // "12000 m3" beside "500 m3/day" is a day's too.
  const rate = rows.find((r) => r.o?.kind.endsWith("/hr"))?.o;
  if (rate) {
    const per = /\/\s*(?:d|days?|24\s*h)|per\s*day/i.test(rows.find((r) => r.o === rate)!.v)
      ? 1 / 24
      : 1;
    for (const r of rows)
      if (r.o && `${r.o.kind}/hr` === rate.kind)
        Object.assign(r.o, { kind: rate.kind, size: r.o.size * per });
  }
  // A number with no unit is in the others' unit when they share one.
  const units = rows.flatMap((r) => (r.o?.kind ? [r.o] : []));
  const one = new Set(units.map((o) => `${o.kind}|${o.size}`)).size === 1 ? units[0]! : null;
  if (one && !/^(size|ratio|code [a-z]{4})/.test(one.kind))
    for (const r of rows)
      if (r.o && !r.o.kind) Object.assign(r.o, { kind: one.kind, size: one.size });

  const groups = new Map<string, { v: string; i: number; k: number[] }[]>();
  for (const { v, i, o } of rows)
    if (o)
      groups.set(o.kind, [
        ...(groups.get(o.kind) ?? []),
        { v, i, k: o.nums.map((n) => n * o.size) },
      ]);
  const sorted = [...groups.values()].sort((a, b) => b.length - a.length || a[0]!.i - b[0]!.i);
  if ((sorted[0]?.length ?? 0) < 2) return null;
  const compare = (a: number[], b: number[]) => {
    for (let n = 0; n < Math.max(a.length, b.length); n++) {
      const x = a[n] ?? -Infinity;
      const y = b[n] ?? -Infinity;
      // Two figures apart in rounding only are the same one; an open end is not a figure.
      const same =
        Number.isFinite(x) && Number.isFinite(y) && Math.abs(x - y) <= 1e-9 * Math.abs(x);
      if (x !== y && !same) return x < y ? -1 : 1;
    }
    return 0;
  };
  const words = rows.filter((r) => !r.o).map((r) => r.v);
  const isOther = (v: string) => /^other\b/i.test(v.trim());
  return [
    ...sorted.flatMap((g) => g.sort((a, b) => compare(a.k, b.k) || a.i - b.i).map((r) => r.v)),
    ...words.filter((v) => !isOther(v)),
    ...words.filter(isOther),
  ];
}

/** Times larger or smaller, and degrees away, from every other value: far enough to be a slip. */
const FAR_TIMES = 10;
const FAR_DEGREES = 20;

/**
 * Whether a value stands apart from the others of its ISQ, by its figures: another kind of unit than they share
 * ("50 Hz" among volts), 10 times away from each of them ("50000 W" among 10 - 30 W), or 20 °C away. A percentage and
 * a star rating have a fixed scale, where no such distance is needed.
 */
export function standsApart(value: string, others: string[]): boolean {
  const own = orderOf(value);
  const rows = others.flatMap((v) => orderOf(v) ?? []);
  if (!own || rows.length < 2) return false;
  if (/%|\bstars?\b/i.test(value)) return true;
  const same = rows.filter((o) => o.kind === own.kind);
  if (!same.length) return Boolean(own.kind) && new Set(rows.map((o) => o.kind)).size === 1;
  const figures = (o: Order) => o.nums.filter(Number.isFinite).map((n) => n * o.size);
  const times = (a: number, b: number) =>
    a > 0 && b > 0 ? Math.max(a / b, b / a) : a === b ? 1 : Infinity;
  const mine = figures(own);
  return same.every((o) => {
    const theirs = figures(o);
    // A size is wrong by one side: "20 x 8000 ft" beside "20 x 8 ft".
    if (own.kind === "size")
      return mine.some((n, i) => theirs[i] !== undefined && times(n, theirs[i]!) >= FAR_TIMES);
    const [low, high] = [Math.min(...theirs), Math.max(...theirs)];
    if (mine.some((n) => n >= low && n <= high)) return false;
    const pairs = mine.flatMap((a) => theirs.map((b) => [a, b] as const));
    return own.kind === "temperature"
      ? pairs.every(([a, b]) => Math.abs(a - b) > FAR_DEGREES)
      : pairs.every(([a, b]) => times(a, b) >= FAR_TIMES);
  });
}

/**
 * What a measurement ISQ holds, from its name: an area, one length, or a size (which can be either, or axes);
 * or a machine figure — a capacity (a rate, a volume or a weight), a weight, a volume or a power rating.
 */
export type MeasureKind =
  | "area"
  | "length"
  | "size"
  | "capacity"
  | "weight"
  | "volume"
  | "power"
  | "temperature"
  /** A number in one unit outside the table ("125 cc", "10 kVA"), found from the data, not the name. */
  | "figure";

const AREA_NAME = /\barea\b/i;
const LENGTH_NAME = /\b(length|width|breadth|height|thickness|diameter|depth|span)\b/i;
const SIZE_NAME = /\b(size|dimensions?)\b/i;
const CAPACITY_NAME = /\b(capacity|output|throughput)\b/i;
const POWER_NAME = /\b(power|wattage)\b/i;
const WEIGHT_NAME = /\b(weight|load)\b/i;
const VOLUME_NAME = /\bvolume\b/i;
/** A machine-figure word that names a choice, not a number: "Power Source", "Power Supply", "Load Type". */
const NOT_A_FIGURE =
  /\b(type|source|supply|mode|method|grade|material|phase|system|backup|factor)\b/i;

/**
 * The brackets of a name say what is counted: "Capacity (Trays)", "Capacity (People)". Brackets with a unit or a
 * time ("Capacity (kg/hr)", "Capacity (Litres)", "Output (per hour)") don't: those are figures.
 */
export function countedInBrackets(name: string): string | null {
  const inner = name.match(/\(([^)]*)\)/)?.[1]?.trim();
  if (!inner || !/^[a-z ]+$/i.test(inner)) return null;
  const words = inner.toLowerCase().split(/\s+/);
  const unitish = (w: string) =>
    Boolean(tableUnit(w)) ||
    orderUnit(w).known ||
    /^(per|or|min|minutes?|hrs?|hours?|shifts?|days?|wattage|voltage|current|power)$/.test(w);
  return words.some(unitish) ? null : inner;
}

/**
 * Things a machine has a number of, so a name with one counts them: "Tray Capacity" is how many trays, never kg/hr;
 * likewise decks, trolleys, burners, seats, heads, moulds, nozzles, flavours. A container is not one of them: a
 * "Tank Capacity" or "Bowl Capacity" is a volume.
 */
export const COUNT_NOUN =
  /\b(trays?|decks?|trolleys?|burners?|seats?|beds?|persons?|people|heads?|moulds?|molds?|nozzles?|outlets?|flavou?rs?|stations?|lanes?|cavit(y|ies)|wheels?|rolls?|doors?|compartments?|pans?|racks?|shelf|shelves|cylinders?|pistons?)\b/i;

export function measureKind(name: string): MeasureKind | null {
  if (isTemperatureName(name)) return "temperature";
  if (AREA_NAME.test(name)) return "area";
  if (LENGTH_NAME.test(name)) return "length";
  if (SIZE_NAME.test(name)) return "size";
  if (NOT_A_FIGURE.test(name) || countedInBrackets(name) || COUNT_NOUN.test(name)) return null;
  if (CAPACITY_NAME.test(name)) return "capacity";
  if (POWER_NAME.test(name)) return "power";
  if (WEIGHT_NAME.test(name)) return "weight";
  if (VOLUME_NAME.test(name)) return "volume";
  return null;
}

/** An area, length or size: the measurements made of feet and metres, as opposed to machine figures. */
export const isSpatial = (measure: MeasureKind) =>
  measure === "area" || measure === "length" || measure === "size";

/** The shape every value of a measurement ISQ must have: one kind, one unit, and for sizes one number of axes. */
export interface QuantityShape {
  kind: Exclude<QuantityKind, "bare">;
  unit: string;
  axes: number;
}

const KIND_NAME: Record<Exclude<QuantityKind, "bare">, string> = {
  length: "a length",
  area: "an area",
  dims: "a size",
  weight: "a weight",
  volume: "a volume",
  power: "a power rating",
  rate: "a rate",
  temperature: "a temperature",
  figure: "a figure",
};

/** "a length", "an area", "a rate"…: what a value of this kind is, for notes. */
export const kindName = (kind: Exclude<QuantityKind, "bare">) => KIND_NAME[kind];

/** "lengths", "power ratings"…: values of this kind, for notes. */
export const KIND_PLURAL: Record<Exclude<QuantityKind, "bare">, string> = {
  length: "lengths",
  area: "areas",
  dims: "sizes",
  weight: "weights",
  volume: "volumes",
  power: "power ratings",
  rate: "rates",
  temperature: "temperatures",
  figure: "figures",
};

/**
 * The figures inside a text value: each number with a unit in it ("0.5 kW Electric" → 0.5 kW, "Up to 200 kg
 * per batch" → 200 kg). Counts and codes are not figures: "2 Seater", "4 Trays", "SS 304", "G+1", "3 Phase".
 */
export function figuresIn(text: string): Quantity[] {
  const out: Quantity[] = [];
  for (const m of text.matchAll(/\d+(?:[.,]\d+)?\s*[a-z"']+(?:\s*(?:\/|per)\s*[a-z]+)?/gi)) {
    // Longest first: "100 kg/hr" before "100 kg".
    const words = m[0];
    const q = parseQuantity(words) ?? parseQuantity(words.replace(/\s*(?:\/|per)\s*[a-z]+$/i, ""));
    // A number with another word ("3 Phase", "4 Trays") is a count or a code here, not a figure.
    if (q && q.kind !== "bare" && q.kind !== "figure") out.push(q);
  }
  return out;
}

/** What an ISQ of this measure holds, plural, for notes: "areas", "capacities". */
export const MEASURE_PLURAL: Record<MeasureKind, string> = {
  area: "areas",
  length: "lengths",
  size: "sizes",
  capacity: "capacities",
  weight: "weights",
  volume: "volumes",
  power: "power ratings",
  temperature: "temperatures",
  figure: "figures",
};

/**
 * How many numbers a value may have, by what the ISQ is: a Length, Width or Height is always one number; an
 * Area or a Size is one ("500 sq ft"), two ("20 x 10 ft") or three ("20 x 10 x 8 ft"), whichever the category
 * document (or, without one, the data) uses.
 */
const ALLOWED: Record<MeasureKind, QuantityKind[]> = {
  area: ["area", "dims"],
  length: ["length"],
  size: ["dims", "length", "area"],
  capacity: ["rate", "volume", "weight"],
  weight: ["weight"],
  volume: ["volume"],
  power: ["power"],
  temperature: ["temperature"],
  figure: ["figure"],
};

/**
 * A quantity counts towards an ISQ being this measurement: a bare number always; for an area, length or size any
 * length, area or size (a size under Length gives one axis); for a machine figure only the kinds it takes.
 */
export function countsFor(q: Quantity, measure: MeasureKind): boolean {
  if (q.kind === "bare") return true;
  if (isSpatial(measure)) return q.kind === "length" || q.kind === "area" || q.kind === "dims";
  return ALLOWED[measure].includes(q.kind);
}

/** Which number of a size a one-number ISQ is: Length the first, Width the second, Height the third. */
export function axisOf(name: string): number | undefined {
  if (/\blength\b/i.test(name)) return 0;
  if (/\b(width|breadth)\b/i.test(name)) return 1;
  if (/\bheight\b/i.test(name)) return 2;
  return undefined;
}

/**
 * The commonest shape among quantities (each with a weight), restricted to what the ISQ's name allows. Values
 * with no unit count towards their kind but never decide the unit. null when nothing fits.
 */
export function dominantShape(
  items: { q: Quantity; weight: number }[],
  measure: MeasureKind,
): QuantityShape | null {
  const totals = new Map<string, { shape: QuantityShape; weight: number }>();
  for (const { q, weight } of items) {
    if (q.kind === "bare" || !q.unit || !ALLOWED[measure].includes(q.kind)) continue;
    const shape: QuantityShape = {
      kind: q.kind,
      unit: q.unit,
      axes: q.kind === "dims" ? q.nums.length : 1,
    };
    const key = `${shape.kind}|${shape.unit}|${shape.axes}`;
    const t = totals.get(key) ?? { shape, weight: 0 };
    t.weight += weight;
    totals.set(key, t);
  }
  let best: { shape: QuantityShape; weight: number } | null = null;
  for (const t of totals.values()) if (!best || t.weight > best.weight) best = t;
  return best?.shape ?? null;
}

/**
 * A quantity made to fit its ISQ's shape, or the reason it can't: a value with no unit takes the ISQ's; a
 * 3-axis size keeps its first two axes when the ISQ's sizes are length x width; a size under a one-number ISQ
 * gives the number of that axis (`axis`); another unit or kind doesn't fit.
 */
export function conform(q: Quantity, shape: QuantityShape, axis?: number): Quantity | string {
  // A whole size under Length, Width or Height ("20 x 10 ft" under Length) gives that one number.
  if (
    shape.kind === "length" &&
    q.kind === "dims" &&
    axis !== undefined &&
    q.nums[axis] !== undefined
  ) {
    if (q.unit && q.unit !== shape.unit) return `in ${q.unit}, not ${shape.unit}`;
    return { kind: "length", unit: shape.unit, nums: [q.nums[axis]!], range: "" };
  }
  if (shape.kind === "dims") {
    if (q.kind !== "dims") return "not a size";
    if (q.unit && q.unit !== shape.unit) return `in ${q.unit}, not ${shape.unit}`;
    if (q.nums.length < shape.axes) return `${q.nums.length} axes, not ${shape.axes}`;
    return { ...q, unit: shape.unit, nums: q.nums.slice(0, shape.axes) };
  }
  if (q.kind === "dims") return `a size, not ${KIND_NAME[shape.kind]}`;
  if (q.kind !== "bare" && q.kind !== shape.kind)
    return `${KIND_NAME[q.kind]}, not ${KIND_NAME[shape.kind]}`;
  if (q.unit && q.unit !== shape.unit) return `in ${q.unit}, not ${shape.unit}`;
  return { ...q, kind: shape.kind, unit: shape.unit };
}
