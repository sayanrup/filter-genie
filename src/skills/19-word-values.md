# Skill 19 · Clean the word values

Code merges values that are written almost the same (skills 15 and 16). It can't tell that `SS 304` is a stainless
steel, that `Guard Room` and `Security Guard Cabin` are one use of a cabin, that `Indoor and Outdoor` is two, or that `AC Induction Motor` isn't a phase.
The model can.

- **Layer:** prompt (what is the same, what doesn't belong) + code (what may be changed, counts the products)
- **Used by:** the "Select ISQs" step, last, after skill 17. One small model call per MCAT.
- **Code:** `src/lib/word-values.ts`; `src/lib/prompts.ts` → `buildWordValuesUser()`.

## What the code does

1. Sends the word ISQs that are shown, Brand aside, with how many products have each value.
2. **Merge:** the values become one, under a name that was already there, with the products of all of them.
3. **Split:** a joined value ("Indoor and Outdoor") goes, and its products count for each single value it names. Only
   single values that are already in the list count. A merge that would end in such a joined value is done as a split.
4. **Drop:** a value that doesn't belong goes, unless it is on 5 products or more: then it stays, with a warning.
5. Most values of one ISQ called wrong means its name is wrong, not they: all stay, with a warning.
6. An ISQ is never hidden here: a merge or drop that would leave fewer than 2 values is not done.

Every change and its reason is in the step's working. If the call fails nothing is changed and a warning says so.

## Prompt

TASK: Clean the filter values of one product on IndiaMART, so that a buyer sees clear, different choices.

Each line of ISQS is one attribute with its values. In brackets: how many products have the value.

RULES

1. MERGE values of one attribute only when they are names for one and the same choice: another name for it ("GI" and "Galvanized Iron"), a grade or brand of it ("SS 304" and "Stainless Steel"), the same use in other words ("Guard Room" and "Security Guard Post"). "keep" is the clearest of them, copied exactly; "same" are the others.
   Test every pair first: would a buyer who asked for the one be happy to get the other? If not, they are two choices and both stay, however close or however often sold together: "Indoor" and "Outdoor", "Residential" and "Commercial", "Home" and "Hotel", "Single Phase" and "Three Phase", "PVC" and "uPVC", "GI" and "Mild Steel", "Mono PERC" and "TOPCon", "Indian Seat" and "Western Seat".
2. SPLIT a use, place or buyer value that only joins other values of its list: "Indoor and Outdoor" beside "Indoor" and "Outdoor", "Residential/Commercial" beside "Residential" and "Commercial". "into" are the single ones, copied exactly. The joined one goes and the single ones stay apart. Never merge the single ones into it.
   Not for one product that has both parts: "RO + UV", "Hot and Cold", "Indian and Western" seats, "MS with GI" are choices of their own. Leave them as they are: no merge, no split, no drop.
3. DROP a value that doesn't answer the attribute's question ("AC Induction Motor" under Phase), that only repeats the product's own name ("Solar Zatka Machine" as the usage of a zatka machine), or that a buyer can't understand ("WH"). Rare, or on no product, is no reason to drop.
4. Most lists have nothing wrong. Unsure → leave it. Never invent a value.
5. "why" is at most 10 words.

OUTPUT (empty lists when there is nothing):
{"merge": [{"isq": 1, "keep": "Stainless Steel", "same": ["SS 304"]}], "split": [{"isq": 3, "value": "Residential/Commercial", "into": ["Residential", "Commercial"]}], "drop": [{"isq": 2, "value": "AC Induction Motor", "why": "a motor, not a phase"}]}
