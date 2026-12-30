import type { Evidence, FilterRow } from "./filter-gen";
import { MIN_VALUES, sameOption, saysMore } from "./select-isqs";
import { levelFor, topValues, type ValueConfidence } from "./value-confidence";

/*
 * The last look at the ISQs shown (skill 19): the model says which word values are one choice, which join two and
 * which don't belong; code decides what may change and counts the products. Different words are never made one value,
 * whatever the model says; only where one value is the other with words after it ("Cardiac" / "Cardiac Imaging") is the
 * model's word taken. An ISQ is never hidden here.
 */

/** A value on this many products isn't dropped on the model's word alone. */
export const KEEP_WORD_LISTINGS = 5;
/** Values of one ISQ that are sent: the shown ones and those next in line. */
const MAX_SENT = 12;
const RANK = { High: 3, Medium: 2, Low: 1 } as const;

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");
const round1 = (n: number) => Math.round(n * 10) / 10;

export interface WordQuestion {
  filter: FilterRow;
  values: { value: string; products: number }[];
}

const listingsOf = (f: FilterRow, value: string) =>
  f.value_confidence?.find((c) => c.value === value)?.listings ?? 0;

/** The ISQs of words that are shown, Brand aside. */
export function wordQuestions(filters: FilterRow[]): WordQuestion[] {
  return filters.flatMap((filter) => {
    const shown = filter.selected_values ?? [];
    if (!filter.selected || filter.brand_list || !shown.length) return [];
    if (/\b(brand|make)\b/i.test(filter.name)) return [];
    const numbers =
      /\b(model|series)\b/i.test(filter.name) ||
      Boolean(filter.unit) ||
      shown.filter((v) => /\d/.test(v)).length * 2 >= shown.length;
    if (numbers) return [];
    const values = [...new Set([...shown, ...filter.values])]
      .slice(0, MAX_SENT)
      .map((value) => ({ value, products: listingsOf(filter, value) }));
    return [{ filter, values }];
  });
}

/** Several values as one, with the products and searches of all of them. */
function joined(
  f: FilterRow,
  keep: string,
  same: string[],
  listing: Evidence["listing"],
): ValueConfidence | null {
  const all = [keep, ...same];
  const parts = all.flatMap((v) => (f.value_confidence ?? []).filter((c) => c.value === v));
  const own = parts.find((c) => c.value === keep);
  if (!own) return null;
  const counts = parts.map((c) => c.listings ?? 0);
  const most = Math.max(...counts);
  const sum = counts.reduce((a, b) => a + b, 0);
  const spec = listing?.fields.find((x) => norm(x.key) === norm(f.linked_listing_spec ?? ""));
  // A product may name two of them ("SS 304, Stainless Steel"): it counts once.
  const keys = all.map(norm).filter(Boolean);
  const texts = (spec?.all ?? [])
    .filter(([raw]) => keys.some((k) => norm(raw).includes(k)))
    .reduce((n, [, k]) => n + k, 0);
  const listings = Math.min(sum, Math.max(most, texts || sum), spec?.filled ?? sum);
  const fill_pct =
    listings && spec?.filled
      ? Math.min(100, round1((listings / spec.filled) * 100))
      : (own.fill_pct ?? null);
  const demands = parts.flatMap((c) => (c.demand_pct == null ? [] : [c.demand_pct]));
  const demand_pct = demands.length
    ? Math.min(100, round1(demands.reduce((a, b) => a + b, 0)))
    : (own.demand_pct ?? null);
  const level = [
    levelFor(demand_pct ?? null, fill_pct ?? null, listings),
    ...parts.map((c) => c.level),
  ]
    .filter((l) => l !== "Low" || !listings)
    .sort((a, b) => RANK[b] - RANK[a])[0];
  return {
    ...own,
    level: level ?? "Medium",
    listings,
    fill_pct,
    demand_pct,
    why: [
      ...(demand_pct == null ? [] : [`${demand_pct}% of the keyword demand`]),
      ...(listings
        ? [`${fill_pct}% of the listings that fill ${spec?.key ?? f.name} (${listings})`]
        : []),
      `with ${same.join(", ")}`,
    ].join(" · "),
  };
}

/** Words that only join the others: "Indoor and Outdoor" and "INDOOR PLUS OUTDOOR" say the same two things. */
const JOINERS = new Set(["and", "or", "plus", "cum", "with", "both"]);
const wordsOf = (s: string) =>
  new Set(
    s
      .toLowerCase()
      .split(/[^\p{L}\p{N}]+/u)
      .filter((w) => w && !JOINERS.has(w)),
  );
const sameWords = (a: Set<string>, b: Set<string>) =>
  a.size === b.size && [...a].every((w) => b.has(w));

/** The values among `others` that this one only joins ("Indoor and Outdoor": Indoor, Outdoor); else none. */
function partsOf(value: string, others: string[]): string[] {
  const all = wordsOf(value);
  const parts = others.filter((o) => {
    const w = wordsOf(o);
    return w.size > 0 && w.size < all.size && [...w].every((x) => all.has(x));
  });
  return parts.length > 1 && sameWords(new Set(parts.flatMap((o) => [...wordsOf(o)])), all)
    ? parts
    : [];
}

/** One of the single values of a joined one, with the products that say the joined one added. */
function withJoined(
  f: FilterRow,
  own: ValueConfidence,
  value: string,
  listing: Evidence["listing"],
): ValueConfidence {
  const spec = listing?.fields.find((x) => norm(x.key) === norm(f.linked_listing_spec ?? ""));
  const said = (spec?.all ?? [])
    .filter(([raw]) => sameWords(wordsOf(raw), wordsOf(value)))
    .reduce((n, [, k]) => n + k, 0);
  const more = (own.listings ?? 0) + Math.max(said, listingsOf(f, value));
  const listings = Math.min(more, spec?.filled ?? more);
  if (!listings) return own;
  const fill_pct = spec?.filled ? round1((listings / spec.filled) * 100) : (own.fill_pct ?? null);
  const level = [levelFor(own.demand_pct ?? null, fill_pct, listings), own.level].sort(
    (a, b) => RANK[b] - RANK[a],
  )[0]!;
  const rest = own.why
    .split(" · ")
    .filter((t) => !/of the listings that fill |^on no product|^Not seen in/.test(t));
  return {
    ...own,
    level,
    listings,
    fill_pct,
    why: [
      ...rest,
      `${fill_pct}% of the listings that fill ${spec?.key ?? f.name} (${listings})`,
      `${value} counted under each`,
    ].join(" · "),
  };
}

const list = (data: unknown, key: string): Record<string, unknown>[] => {
  const v = (data as Record<string, unknown> | null)?.[key];
  return Array.isArray(v) ? v.filter((x) => x && typeof x === "object") : [];
};
const text = (v: unknown) =>
  String(v ?? "")
    .trim()
    .replace(/\.+$/, "");

/** Applies the model's answer, in place; only values and ISQs that were sent count. */
export function applyWordValues(
  data: unknown,
  questions: WordQuestion[],
  listing: Evidence["listing"],
  mcat = "",
): { notes: string[]; warnings: string[] } {
  const notes: string[] = [];
  const warnings: string[] = [];
  const words = (isq: unknown) => questions[Number(isq) - 1]?.filter;
  const changed = new Set<FilterRow>();
  const remove = (f: FilterRow, gone: string[]) => {
    f.values = f.values.filter((v) => !gone.includes(v));
    f.value_confidence = (f.value_confidence ?? []).filter((c) => !gone.includes(c.value));
    f.selected_values = (f.selected_values ?? []).filter((v) => !gone.includes(v));
    changed.add(f);
  };

  /** A joined value goes; its products count for each single value it names. */
  const split = (f: FilterRow, value: string, parts: string[]) => {
    f.value_confidence = (f.value_confidence ?? []).map((c) =>
      parts.includes(c.value) ? withJoined(f, c, value, listing) : c,
    );
    if (f.selected_values?.includes(value))
      f.selected_values = [...new Set([...f.selected_values, ...parts])];
    remove(f, [value]);
    notes.push(`"${f.name}": ${value} split into ${parts.join(", ")}.`);
  };

  for (const s of list(data, "split")) {
    const f = words(s["isq"]);
    const value = String(s["value"] ?? "").trim();
    if (!f?.values.includes(value)) continue;
    const into = Array.isArray(s["into"]) ? s["into"].map((v) => String(v).trim()) : [];
    const parts = partsOf(
      value,
      f.values.filter((v) => into.includes(v)),
    );
    if (parts.length) split(f, value, parts);
  }

  for (const m of list(data, "merge")) {
    const f = words(m["isq"]);
    let keep = String(m["keep"] ?? "").trim();
    if (!f?.values.includes(keep)) continue;
    let named = [
      ...new Set(Array.isArray(m["same"]) ? m["same"].map((v) => String(v).trim()) : []),
    ].filter((v) => v !== keep && f.values.includes(v));
    // "Indoor" and "Outdoor" are never one choice called "Indoor and Outdoor".
    const parts = partsOf(keep, named);
    if (parts.length) {
      split(f, keep, parts);
      continue;
    }
    // Of "Cardiac" and "Cardiac Imaging" the one on more products stays.
    const most = named
      .filter((v) => saysMore(keep, v))
      .sort((a, b) => listingsOf(f, b) - listingsOf(f, a))[0];
    if (most && listingsOf(f, most) > listingsOf(f, keep)) {
      named = [keep, ...named.filter((v) => v !== most)];
      keep = most;
    }
    // "LPG" is not "Gas": only the same words written differently are one value, or with words after them.
    const same = named.filter((v) => sameOption(keep, v, f.name, mcat) || saysMore(keep, v));
    const apart = named.filter((v) => !same.includes(v));
    if (apart.length)
      notes.push(`"${f.name}": ${apart.join(", ")} and ${keep} kept apart: different words.`);
    if (f.values.length - same.length < MIN_VALUES) continue;
    const vc = same.length ? joined(f, keep, same, listing) : null;
    if (!vc) continue;
    const shown = [keep, ...same].some((v) => f.selected_values?.includes(v));
    f.value_confidence = f.value_confidence!.map((c) => (c.value === keep ? vc : c));
    remove(f, same);
    if (shown && !f.selected_values?.includes(keep)) f.selected_values?.push(keep);
    notes.push(`"${f.name}": ${same.join(", ")} joined with ${keep}.`);
  }

  // Most values of one ISQ called wrong: then it is the ISQ's name that doesn't fit, not its values.
  const flagged = new Map<FilterRow, string[]>();
  for (const d of list(data, "drop")) {
    const f = words(d["isq"]);
    const value = String(d["value"] ?? "").trim();
    if (f?.selected_values?.includes(value)) flagged.set(f, [...(flagged.get(f) ?? []), value]);
  }
  const misnamed = new Set(
    [...flagged]
      .filter(([f, v]) => v.length >= 3 && v.length * 2 >= (f.selected_values ?? []).length)
      .map(([f]) => f),
  );
  for (const f of misnamed)
    warnings.push(
      `"${f.name}": does the name fit? These don't answer it: ${flagged.get(f)!.join(", ")}. Kept.`,
    );

  for (const d of list(data, "drop")) {
    const f = words(d["isq"]);
    const value = String(d["value"] ?? "").trim();
    if (!f?.values.includes(value)) continue;
    // Being on no product is no reason: brands and new options start that way.
    if (misnamed.has(f) || /\bno (products?|listings?)\b/i.test(text(d["why"]))) continue;
    const n = listingsOf(f, value);
    if (n >= KEEP_WORD_LISTINGS) {
      if (f.selected_values?.includes(value))
        warnings.push(
          `"${f.name}": is ${value} right? ${text(d["why"])}. Kept: it is on ${n} products.`,
        );
      continue;
    }
    if (f.values.length <= MIN_VALUES) continue;
    remove(f, [value]);
    notes.push(`"${f.name}": removed ${value}: ${text(d["why"])}.`);
  }

  for (const f of changed)
    f.selected_values = topValues(
      {
        ...f,
        selected_values:
          (f.selected_values ?? []).length < MIN_VALUES ? f.values : (f.selected_values ?? []),
      },
      f.value_confidence,
    );
  return { notes, warnings };
}
