# Skill 17 · Do the numbers make sense

Code writes every number one way and drops what isn't a quantity (skill 15). It can't tell that a number is wrong
for the product: `40 °C` as a freezer's temperature, `5000 W` for a street light among 10–100 W. The model can.

- **Layer:** prompt (which values make no sense) + code (what may be removed)
- **Used by:** the "Select ISQs" step, last. One small model call per MCAT, only when a shown ISQ holds numbers.
- **Code:** `src/lib/number-check.ts` → `numberQuestions()`, `parseNumberCheck()`, `applyNumberCheck()`;
  `src/lib/prompts.ts` → `buildNumberCheckUser()`.

## What the code does

1. Sends the numeric ISQs that are shown, each with its values and how many products have each.
2. The model only names values to remove, with a reason. It can't add, change or reorder values.
3. **A named value goes only when its figures say so too** (`standsApart()` in `quantity.ts`): another kind of unit
   than the others share (`50 Hz` among volts), 10 times away from every other value, more than 20 °C away, or a
   percentage or star rating (fixed scales). The model alone is too strict: it calls a 150 W street light wrong.
   Every other named value is kept with a warning, for a person to look at. So is one on 3 or more products, and one
   that would leave the ISQ with fewer than 2 values.
4. The next best value takes a removed one's place. Every removal and its reason is in the step's working. If the
   call fails, nothing is removed and a warning says so.

## Prompt

TASK: Find numeric values that make no sense for this product.

Each line of ISQS is one attribute of the product with its values. In brackets: how many products have the value.

RULES

1. Wrong, name it: a value the product cannot have (a freezer that reaches 40 °C, a household lamp of 5000 W); a measure of something else than the attribute (hertz under Voltage, litres under Number of Doors); a number that lost its minus, its point or a zero, seen from the other values and the product.
2. Not wrong: a value that is only rare, small, large or on no product; ranges that overlap; round numbers; a model for industry beside one for the home; a value in another unit that is right for the attribute.
3. Judge by the product and the attribute, not by the bracket. Unsure → leave it out. Most lists have nothing wrong.
4. "value" is copied exactly. "why" is at most 12 words.

OUTPUT (only wrong values; [] when there are none):
{"wrong": [{"isq": 1, "value": "40 °C", "why": "a freezer does not hold food at 40 °C"}]}
