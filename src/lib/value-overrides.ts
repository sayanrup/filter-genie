import type { FilterRow } from "./filter-gen";
import { holdsAmount } from "./quantity";
import { ON_NO_PRODUCT, type ValueLevel } from "./value-confidence";

/*
 * Value levels set by hand. They win over every rule, the zero fill rate one too (lowerUnlisted), for the one MCAT and
 * ISQ they name, and the value says so (`set_by_hand`, and its `why`). A value the run didn't find isn't added.
 */
interface ValueOverride {
  mcat_id: string;
  /** Used when the run doesn't know the MCAT's id. */
  mcat: string;
  isq: string;
  value: string;
  level: ValueLevel;
}

export const VALUE_OVERRIDES: ValueOverride[] = [
  { mcat_id: "1056", mcat: "Air Compressor", isq: "Tank Capacity", value: "300 L", level: "High" },
];

const norm = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
/** The same value, in any spelling of its unit ("300 Ltr" is "300 L"). */
const same = (a: string, b: string) =>
  norm(a) === norm(b) || (holdsAmount(a, b) && holdsAmount(b, a));

/** Sets the levels above on an MCAT's filters, in place. Runs after the rules and before the top values are picked. */
export function applyOverrides(filters: FilterRow[], mcat: { id?: string; name?: string }): void {
  for (const o of VALUE_OVERRIDES) {
    if (mcat.id ? mcat.id !== o.mcat_id : norm(mcat.name ?? "") !== norm(o.mcat)) continue;
    for (const f of filters)
      if (norm(f.name) === norm(o.isq) && f.value_confidence)
        f.value_confidence = f.value_confidence.map((v) => {
          if (!same(v.value, o.value)) return v;
          const said = v.why
            .split(" · ")
            .filter((part) => part !== ON_NO_PRODUCT && !part.endsWith("by hand"));
          return {
            ...v,
            level: o.level,
            set_by_hand: true,
            why: [`set to ${o.level} by hand`, ...said].filter(Boolean).join(" · "),
          };
        });
  }
}
