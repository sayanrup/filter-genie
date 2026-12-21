# Skill 16 · One option written twice

Two values of one ISQ that mean the same are one option. Skill 15 already joins spellings on its list, plurals
and short forms; this one joins what is left.

- **Layer:** code (forms and order; finding look-alikes) + prompt (which look-alikes are misspellings)
- **Used by:** the "Select ISQs" step, before the pairing call. One small model call per MCAT, and only when two
  values of an ISQ hold words that look alike.
- **Code:** `src/lib/same-value.ts` → `variantKey()`, `spellingSuspects()`, `parseRespellings()`;
  `src/lib/select-isqs.ts` → `mergeVariants()`; `src/lib/prompts.ts` → `buildSpellingUser()`.

## What the code does

1. **Same words, another form or order** is one value: `Wall Mount` / `Wall Mounted`, `Alloy Steel` /
   `Steel Alloy`, `Landscape Developing Services` / `Landscape Development Service`. The stronger one stays and
   their numbers are added. Kept apart: a single word and its -ing form (`Plate` / `Plating`), order that is the
   meaning (`Water to Air` / `Air to Water`, `SS Top with MS Frame` / `MS Top with SS Frame`), and values with several numbers in another order.
2. **Look-alike words** (1 letter apart, or 2 in a word of 6 or more, same first letter) are only suspects:
   `Satin` / `Satan` is a misspelling, `Slitting` / `Slotting` and `Hotel` / `Hostel` are not. The model decides.
   Short forms and codes (`LDPE` / `LLDPE`), measurements, and ISQs whose values are names (Brand, Make,
   Manufacturer, Model, Series) are never asked about: two look-alike brands can both be real.
3. A word the model calls misspelt is put right in the ISQ's values and in the data they are scored on, so
   `Satan` counts for `Satin`. If the call fails, nothing is respelt and a warning says so.

## Prompt

TASK: Say which of these look-alike words are misspellings.

Each line of PAIRS has two words from the values of one ISQ (a product attribute), each with the value it is in.

RULES

1. Misspelt: one word is a typing or spelling mistake for the other, so a buyer would see one option twice ("Polyster" for "Polyester", "Satan" for "Satin" as a fabric). A regional spelling of the same word counts too ("Analogue" / "Analog").
2. Not misspelt: two real words that mean different things, however close ("Slitting" / "Slotting", "Hotel" / "Hostel", "Aerobic" / "Anaerobic", "Male" / "Female"), and two different brands, models, chemicals or codes.
3. Judge by the ISQ and the product: a word that makes no sense there is the mistake. Unsure → leave the pair out.
4. "right" is the correct word of the pair, "wrong" the other one, both copied exactly.

OUTPUT (only the misspelt pairs; [] when there are none):
{"misspelt": [{"id": 1, "wrong": "Satan", "right": "Satin"}]}
