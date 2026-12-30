import { isTemperatureName, parseQuantity } from "./quantity";

/**
 * Two values of one ISQ that are one option written twice (skill 16):
 *  - the same words in another form or order ("Wall Mount" / "Wall Mounted", "Alloy Steel" / "Steel Alloy"):
 *    variantKey(), code only;
 *  - a misspelling ("Satan" / "Satin"): code finds words that look alike (spellingSuspects()), and the model says
 *    which are misspellings. Code can't: "Slitting" / "Slotting" and "Hotel" / "Hostel" are one letter apart too.
 */

// ───────────────────────────── the same words in another form ─────────────────────────────

/** Words whose order is the meaning: "Water to Air" is not "Air to Water", nor "SS Top with MS Frame" its reverse. */
const ORDERED = /\b(to|from|in|on|under|over|by|with|x|vs)\b|[<>→]/i;
const FILLER = new Set(["and", "the", "of", "for"]);

/** A word without its -ing, -ed or -ment ending: "mounted", "mounting" and "mount" are "mount". */
export function fold(word: string): string {
  if (!/^[a-z]+$/.test(word)) return word;
  let w = word;
  if (/ment$/.test(w) && w.length >= 9) w = w.slice(0, -4);
  else if (/ing$/.test(w) && w.length >= 7) w = w.slice(0, -3);
  else if (/ed$/.test(w) && w.length >= 6) w = w.slice(0, -2);
  // "wrapped" → "wrap"; "pressed" and "drilled" keep the pair their own word has.
  if (w !== word && /([^aeiousl])\1$/.test(w)) w = w.slice(0, -1);
  return w.length >= 5 && w.endsWith("e") ? w.slice(0, -1) : w;
}

/**
 * One key for a text value however it is worded: endings dropped, and words in any order. `tokens` are the value's
 * words with spellings and plurals already unified (valueTokens). null when the value can't be compared this way.
 */
export function variantKey(value: string, tokens: string[]): string | null {
  const raw = value.split(/[^A-Za-z0-9.]+/).filter((t) => t && !FILLER.has(t.toLowerCase()));
  const words = tokens.filter((t) => !FILLER.has(t));
  if (!words.length) return null;
  // One word: "Pressed" is "Press", but "Plating" is not "Plate" (a process and a thing).
  const folded = words.length === 1 && /(ing|ment)$/.test(words[0]!) ? words : words.map(fold);
  // Order matters around "to" / "x", with several numbers ("Class 1 Type 2"), and when a word is said twice
  // ("GO / NO - GO" is not "NO - GO").
  const repeated = new Set(raw.map((t) => t.toLowerCase())).size < raw.length;
  const numbers = words.filter((t) => /\d/.test(t)).length;
  if (repeated) return `=${value.toLowerCase().replace(/\s+/g, " ").trim()}`;
  if (ORDERED.test(value) || numbers >= 2) return folded.join(" ");
  return [...folded].sort().join(" ");
}

// ───────────────────────────── a short form and its words ─────────────────────────────

const isCaps = (t: string) => /^[A-Z]{2,6}$/.test(t.trim());
/** The letters of a short form are in the words, in order, and both start with the same one. */
const spells = (short: string, words: string) => {
  const w = words.toLowerCase().replace(/[^a-z]/g, "");
  let at = 0;
  for (const c of short.trim().toLowerCase()) {
    const i = w.indexOf(c, at);
    if (i < 0 || (at === 0 && i > 0)) return false;
    at = i + 1;
  }
  return true;
};

/**
 * A value that is a short form and its words: "MBBR (Moving Bed Biofilm Reactor)", "Polyester (PET)". The letters are in
 * the words, in order; in "Rubber (NBR)" they aren't, as that is one kind of rubber.
 */
export function saysBoth(value: string): { short: string; words: string } | null {
  const m = value.trim().match(/^([^()]+?)\s*\(([^()]+)\)$/);
  if (!m) return null;
  const [short, words] = isCaps(m[1]!) ? [m[1]!, m[2]!] : [m[2]!.trim(), m[1]!];
  return isCaps(short) && !isCaps(words) && !/\d/.test(words) && spells(short, words)
    ? { short, words }
    : null;
}

// ───────────────────────────── misspellings ─────────────────────────────

/** Two words of one ISQ that may be one word misspelt. */
export interface SpellingSuspect {
  /** The ISQ's position in the list given to spellingSuspects(). */
  filter: number;
  isq: string;
  a: string;
  b: string;
  /** A value each word is in, for the model to judge by. */
  aIn: string;
  bIn: string;
}

/** Per ISQ (its position): misspelt word (lower case) → the right one. */
export type Respellings = Map<number, Map<string, string>>;

/** At most this many pairs are asked about in one MCAT. */
export const MAX_SUSPECTS = 40;

/** Letters to change, add, drop or swap to turn a into b (stops counting above `max`). */
export function editDistance(a: string, b: string, max = 3): number {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  const d: number[][] = Array.from({ length: a.length + 1 }, (_, i) => [i]);
  for (let j = 0; j <= b.length; j++) d[0]![j] = j;
  for (let i = 1; i <= a.length; i++)
    for (let j = 1; j <= b.length; j++) {
      const same = a[i - 1] === b[j - 1] ? 0 : 1;
      let n = Math.min(d[i - 1]![j]! + 1, d[i]![j - 1]! + 1, d[i - 1]![j - 1]! + same);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1])
        n = Math.min(n, d[i - 2]![j - 2]! + 1);
      d[i]![j] = n;
    }
  return d[a.length]![b.length]!;
}

/** Words of a value that can be misspelt: letters only, 4 or more, not a short form or code ("LDPE", "HMI"). */
const spellable = (value: string) =>
  value
    .split(/[\s/,&+()|-]+/)
    .filter((w) => /^[A-Za-z]{4,}$/.test(w) && !(w === w.toUpperCase() && w.length <= 5));

/** ISQs whose values are names: two look-alike brands can both be real ("Imanib" / "Imatinib"), so none is asked about. */
export const NAMES_ISQ = /\b(brands?|makes?|manufacturers?|models?|series|part numbers?)\b/i;

/** Look-alike words among each ISQ's own values. Measurements ("10 ft") are left alone. */
export function spellingSuspects(isqs: { name: string; values: string[] }[]): SpellingSuspect[] {
  const out: SpellingSuspect[] = [];
  isqs.forEach((q, filter) => {
    // A temperature's words are spellings of its unit ("Degree C", "DegreeC"), which parseTemperature reads.
    if (NAMES_ISQ.test(q.name) || isTemperatureName(q.name)) return;
    const words = new Map<string, { word: string; value: string }>();
    for (const value of q.values) {
      if (parseQuantity(value)) continue;
      for (const word of spellable(value))
        if (!words.has(word.toLowerCase())) words.set(word.toLowerCase(), { word, value });
    }
    const list = [...words.entries()];
    list.forEach(([a, x], i) => {
      for (const [b, y] of list.slice(i + 1)) {
        // The same word in another form is variantKey's; two words of one value are both meant.
        if (a[0] !== b[0] || x.value === y.value || fold(a) === fold(b)) continue;
        if ([`${a}s`, `${a}es`].includes(b) || [`${b}s`, `${b}es`].includes(a)) continue;
        const longest = Math.max(a.length, b.length);
        if (editDistance(a, b) > (longest >= 6 ? 2 : 1)) continue;
        out.push({ filter, isq: q.name, a: x.word, b: y.word, aIn: x.value, bIn: y.value });
      }
    });
  });
  return out.slice(0, MAX_SUSPECTS);
}

/** The model's answer as respellings: only a pair it was asked about, and only one of that pair's own two words. */
export function parseRespellings(data: unknown, suspects: SpellingSuspect[]): Respellings {
  const out: Respellings = new Map();
  const list = (data as { misspelt?: unknown } | null)?.misspelt;
  if (!Array.isArray(list)) return out;
  for (const item of list) {
    const rec = item as { id?: unknown; wrong?: unknown; right?: unknown } | null;
    const s = suspects[Number(rec?.id) - 1];
    if (!s) continue;
    const wrong = String(rec?.wrong ?? "").toLowerCase();
    const right = String(rec?.right ?? "").toLowerCase();
    const [a, b] = [s.a.toLowerCase(), s.b.toLowerCase()];
    if (!((wrong === a && right === b) || (wrong === b && right === a))) continue;
    const map = out.get(s.filter) ?? new Map<string, string>();
    map.set(wrong, right === a ? s.a : s.b);
    out.set(s.filter, map);
  }
  // "Sarten" → "Satan" → "Satin": follow each to its end; a loop is no answer.
  for (const map of out.values())
    for (const from of [...map.keys()]) {
      const seen = new Set([from]);
      let to = map.get(from)!;
      while (map.has(to.toLowerCase()) && !seen.has(to.toLowerCase())) {
        seen.add(to.toLowerCase());
        to = map.get(to.toLowerCase())!;
      }
      if (seen.has(to.toLowerCase())) map.delete(from);
      else map.set(from, to);
    }
  return out;
}

/** A value with its misspelt words put right ("Knitted Polyster" → "Knitted Polyester"). */
export const respell = (value: string, map: Map<string, string> | undefined) =>
  map?.size ? value.replace(/[A-Za-z]+/g, (w) => map.get(w.toLowerCase()) ?? w) : value;
