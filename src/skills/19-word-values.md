# Skill 19 · Clean the word values

Code merges values that are written almost the same (skills 15 and 16). It can't tell that `Indoor and Outdoor` is two,
or that `AC Induction Motor` isn't a phase. The model can.

**Different values stay apart.** `Gas` and `LPG`, `Commercial` and `Hotel`, `Automatic` and `Fully Automatic` are never
made one, here or anywhere else. **One value is not shown twice:** `LPG` and `LPG Gas`, `Mild Steel` and `MS Steel`,
`Cardiac` and `Cardiac Imaging` are one.

- **Layer:** prompt (what is the same, what doesn't belong) + code (what may be changed, counts the products)
- **Used by:** the "Select ISQs" step, last, after skill 17. One small model call per MCAT.
- **Code:** `src/lib/word-values.ts`; `src/lib/prompts.ts` → `buildWordValuesUser()`.

## What the code does

1. Sends the word ISQs that are shown, Brand aside, with how many products have each value.
2. **Merge:** only the same words written differently (`Ss` and `Stainless Steel`, `Foot` and `Foot Operated`) become
   one, under a name that was already there, with the products of all of them. Code checks every pair (`sameOption()`
   in `select-isqs.ts`); a pair of different words is kept apart, and the step's working says so. The model's word is
   taken for one thing code can't see: a value that is another with words after it (`Spices` and `Spice Grinding`,
   `Conical` and `Conical Flask`, `saysMore()`). The one on more products stays. Words before it make a kind
   (`Galvanized` and `Hot Dip Galvanized`), and so does a number (`SS 304`): those stay apart whatever the model says.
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

1. MERGE values of one attribute only when a buyer who picks either one wants exactly the same products: a short form and its words ("SS" and "Stainless Steel"), another spelling or plural ("Corrugated Box" and "Corrugated Boxes"), or a word added after it that says nothing new ("Foot" and "Foot Operated", "LPG" and "LPG Gas", "Cardiac" and "Cardiac Imaging", "Spices" and "Spice Grinding"). "keep" is the clearest of them, copied exactly; "same" are the others.
   Never merge a value with another kind of it, or with a thing made of it ("Aluminium" and "Aluminium Composite Panel", "Food" and "Food Packaging"). They are separate choices and all stay: "Automatic", "Semi Automatic" and "Fully Automatic"; "SS 304" and "Stainless Steel"; "Gas" and "LPG"; "Commercial" and "Hotel"; "Plastic" and "ABS"; "Indoor" and "Outdoor"; "Single Phase" and "Three Phase".
2. SPLIT a use, place or buyer value that only joins other values of its list: "Indoor and Outdoor" beside "Indoor" and "Outdoor", "Residential/Commercial" beside "Residential" and "Commercial". "into" are the single ones, copied exactly. The joined one goes and the single ones stay apart. Never merge the single ones into it.
   Not for one product that has both parts: "RO + UV", "Hot and Cold", "Indian and Western" seats, "MS with GI" are choices of their own. Leave them as they are: no merge, no split, no drop.
3. DROP a value that doesn't answer the attribute's question ("AC Induction Motor" under Phase), that only repeats the product's own name ("Solar Zatka Machine" as the usage of a zatka machine), or that a buyer can't understand ("WH"). Rare, or on no product, is no reason to drop.
4. Most lists have nothing wrong. Unsure → leave it. Never invent a value.
5. "why" is at most 10 words.

OUTPUT (empty lists when there is nothing):
{"merge": [{"isq": 1, "keep": "Stainless Steel", "same": ["SS"]}], "split": [{"isq": 3, "value": "Residential/Commercial", "into": ["Residential", "Commercial"]}], "drop": [{"isq": 2, "value": "AC Induction Motor", "why": "a motor, not a phase"}]}
