import type { FilterRow } from "./filter-gen";
import { standsApart } from "./quantity";
import { MIN_VALUES } from "./select-isqs";
import { topValues } from "./value-confidence";

/*
 * The last check of the values shown (skill 17): the model says which numbers make no sense for the product, and one
 * goes only when its figures say so too (standsApart). The others are left for a person to look at. Nothing is ever
 * added or changed.
 */

/** A value on this many products stays, whatever the model says. */
export const KEEP_LISTINGS = 3;
/** Values of one ISQ that are sent: the shown ones and those next in line. */
const MAX_SENT = 12;

export interface NumberQuestion {
  filter: FilterRow;
  values: { value: string; products: number | null }[];
}

/** The shown ISQs that hold numbers (at least half of their values), Brand aside. */
export function numberQuestions(filters: FilterRow[]): NumberQuestion[] {
  return filters.flatMap((filter) => {
    const shown = filter.selected_values ?? [];
    if (!filter.selected || filter.brand_list || !shown.length) return [];
    if (shown.filter((v) => /\d/.test(v)).length * 2 < shown.length) return [];
    if (/\b(model|series|brand|make)\b/i.test(filter.name)) return [];
    const by = new Map((filter.value_confidence ?? []).map((c) => [c.value, c.listings ?? 0]));
    const values = [...new Set([...shown, ...filter.values])]
      .filter((v) => /\d/.test(v))
      .slice(0, MAX_SENT)
      .map((value) => ({ value, products: by.get(value) ?? null }));
    return [{ filter, values }];
  });
}

const without = (values: string[], value: string) => values.filter((v) => v !== value);
const sentence = (s: string) => s.replace(/\.+$/, "");

export interface WrongNumber {
  filter: FilterRow;
  value: string;
  why: string;
}

/** The model's answer, checked: only values that were sent count. */
export function parseNumberCheck(data: unknown, questions: NumberQuestion[]): WrongNumber[] {
  const list = (data as { wrong?: unknown } | null)?.wrong;
  if (!Array.isArray(list)) return [];
  const out: WrongNumber[] = [];
  for (const item of list) {
    const rec = item as { isq?: unknown; value?: unknown; why?: unknown } | null;
    const value = String(rec?.value ?? "").trim();
    // The model names an ISQ by its number or by its name.
    const name = String(rec?.isq ?? "")
      .replace(/^\d+\.\s*/, "")
      .trim()
      .toLowerCase();
    const q =
      questions[Number(rec?.isq) - 1] ??
      questions.find((x) => x.filter.name.trim().toLowerCase() === name);
    if (!q?.values.some((v) => v.value === value)) continue;
    if (out.some((w) => w.filter === q.filter && w.value === value)) continue;
    out.push({ filter: q.filter, value, why: sentence(String(rec?.why ?? "").trim()) });
  }
  return out;
}

/** Removes, in place, the wrong values whose figures stand apart; the rest are kept, with a warning when shown. */
export function applyNumberCheck(wrong: WrongNumber[]): { notes: string[]; warnings: string[] } {
  const notes: string[] = [];
  const warnings: string[] = [];
  for (const { filter: f, value, why } of wrong) {
    const listings = f.value_confidence?.find((c) => c.value === value)?.listings ?? 0;
    const kept =
      listings >= KEEP_LISTINGS
        ? `it is on ${listings} products`
        : f.values.length <= MIN_VALUES
          ? "the ISQ would have too few values"
          : !standsApart(value, without(f.values, value))
            ? "it is not far from the other values"
            : "";
    if (kept) {
      // Not worth a look when it isn't shown.
      if (f.selected_values?.includes(value))
        warnings.push(`"${f.name}": is ${value} right? ${why}. Kept: ${kept}.`);
      continue;
    }
    f.values = without(f.values, value);
    if (f.value_confidence)
      f.value_confidence = f.value_confidence.filter((c) => c.value !== value);
    const left = without(f.selected_values ?? [], value);
    // Too few strong ones left: the ISQ's other values are shown too.
    f.selected_values = topValues(
      { ...f, selected_values: left.length < MIN_VALUES ? f.values : left },
      f.value_confidence,
    );
    notes.push(`"${f.name}": removed ${value}: ${why}.`);
  }
  return { notes, warnings };
}
