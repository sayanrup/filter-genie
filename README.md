# Filter Genie — Search Filter Generator

Filter Genie turns category research into a ranked, tiered set of **search-page filters** for a B2B
marketplace (IndiaMART-style): which filters (ISQs) to show, in what order, with which values, how sure it
is about each value, and which specs belong on the listing card instead.

It works per **MCAT**. Give it one MCAT's data, or a whole subcategory's product file, and every MCAT in it
gets its own filters.

![How one Generate works: five optional inputs feed six steps (read and total, label keywords, merge spec names, design the filter panel, check and fix, select ISQs and values) that produce the filter table, value confidence, selected ISQs, exports and saved results](docs/images/workflow.svg)

**The rule behind every step:** the model never does arithmetic, and it only sees what code can't decide on
its own. Code reads the files, counts demand, computes fill rates, writes option lists and enforces the tier
rules. The model is asked for judgement only: what a search term means, which spec names are the same spec,
and which filters matter and why.

For how each step works in detail, see **[documentation.md](documentation.md)**.

---

## Contents

- [Quick start](#quick-start)
- [Inputs](#inputs)
- [Using the app](#using-the-app)
- [How a run works](#how-a-run-works)
- [Architecture](#architecture)
- [Outputs and exports](#outputs-and-exports)
- [Saved results](#saved-results)
- [Models and cost](#models-and-cost)
- [Skill docs: the prompts](#skill-docs-the-prompts)
- [Helper scripts](#helper-scripts)
- [Development](#development)

---

## Quick start

```sh
npm i
npm run dev      # http://localhost:8080
```

Open the page, pick a model and paste your key (OpenRouter, Groq or the IndiaMART LiteLLM gateway), load
any inputs, and press **Generate**.

Settings go in `.env.local`, which git ignores. All of them are optional:

| Variable                                                                                             | What it enables                                                                                                                           |
| ---------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| `VITE_FIREBASE_API_KEY`, `VITE_FIREBASE_PROJECT_ID` (`VITE_FIREBASE_DATABASE_ID` if not `(default)`) | The shared "View saved results" list in Firestore. Without them, saved results stay in this browser only                                  |
| `GETISQ_TOKEN`                                                                                       | The live-ISQ API behind "Fetch inputs 3 & 4" and `/api/mcat-isq`                                                                          |
| `VITE_GATEWAY_KEY_ABHIJAY`                                                                           | Pre-fills a LiteLLM gateway key in the model picker. Anything starting with `VITE_` is bundled into the page, so every visitor can see it |

The IndiaMART APIs (Spec Audit and live ISQs) only answer **on the IndiaMART network**, so "Fetch inputs 3 &
4" works when the app runs there (`npm run dev`), not on the hosted site.

## Inputs

Every input is optional. Drop a file or paste text into any of them.

| #   | Input                    | Typical source                                                                                   |
| --- | ------------------------ | ------------------------------------------------------------------------------------------------ |
| 1   | Google SERP keywords     | Search Console export: query, clicks, impressions, position                                      |
| 2   | Internal search keywords | Site-search report: keyword, pageviews, enquiries, calls, CTR                                    |
| 3   | Category context         | Buyer/seller notes, or the **Seller & Buyer Spec Audit** JSON (MCATs with their ISQs and values) |
| 4   | ISQ ranking              | The category manager's ranked specs, or **live ISQs** as JSON, used in their order               |
| 5   | Product listings         | JSON / CSV / XLSX export; nested ISQ spec arrays are fine; top-28 files, several picked at once  |

**Inputs 3 and 4 can be fetched for you.** Once the product file (input 5) is loaded, **Fetch inputs 3 & 4**
takes its MCAT ids, gets each MCAT's Spec Audit and live ISQs from the IndiaMART APIs, and fills both inputs.
You can also download what it fetched.

## Using the app

1. **Pick a model.** Choose OpenRouter, Groq or LiteLLM in the model picker and paste the key. Groq's free
   tier costs nothing and is good for testing prompt changes.
2. **Load inputs.** Drop files into any of the 5 inputs, or use **Fetch inputs 3 & 4**. A product file with
   several MCATs makes the page list them before you run, with how many keywords each one got.
3. **Check the prompts (optional).** **View prompts** shows each step's assembled prompt, the skill files it
   came from, and the data that will be sent. The button bar shows a live cost estimate.
4. **Generate.** Each step gets a card with its status, time, model calls, tokens and ₹ cost. **See the
   working** opens the exact input and output of that step.
5. **Re-run from a step.** **Re-run from here** asks the model again for that step and everything after it,
   and reuses the cached answers above it. Re-running step 4 costs one call; re-running step 5 costs nothing.
6. **Save and export.** **Save results** keeps the run in this browser and the shared list. The export
   buttons download the filters in several formats (see [Outputs and exports](#outputs-and-exports)).

### A subcategory: several MCATs in one Generate

If the product file holds more than one MCAT, Generate designs each MCAT's filters in its own run, one at a
time. One MCAT failing doesn't stop the rest. A switch reads them together as one category instead. The
product file can be:

- a JSON array of wrappers, one per MCAT (`[{"input_mcat": {"id": "13467", "name": "Diesel Generator"}, "primary_pmcat": {...}, "products": [...]}, ...]`);
- a JSON object with one array per MCAT; or
- a table with an `mcat` column.

| Input                    | What each MCAT gets                                                                                                                                                                                                                                                                                                                                        |
| ------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Product listings         | **Its own listings.** Fill rates, common values and prices come from these alone (up to 5,000 rows per MCAT)                                                                                                                                                                                                                                               |
| SERP + internal keywords | **Only the keywords about it.** The files are shared, but code gives each keyword to the MCAT whose name it covers best, and also to every broader MCAT it is a kind of ("cummins diesel generator" counts for Cummins Diesel Generator _and_ Diesel Generator). An MCAT with fewer than 10 such keywords in a file runs without that file, with a warning |
| Context, ISQ ranking     | Shared, unless a line is just an MCAT's name (`## Portable Cabins`), which starts that MCAT's own section. Fetched Spec Audits and live ISQs are already per MCAT                                                                                                                                                                                          |

Results show one card per MCAT. **Save** stores the whole subcategory as one saved result, and **Export all
MCATs** gives one workbook or JSON for all of them.

## How a run works

Every Generate runs the same 6 steps per MCAT (see the diagram at the top):

| Step | Card name                | Runs as                      | Skill files                        | Skipped when                                                 |
| ---- | ------------------------ | ---------------------------- | ---------------------------------- | ------------------------------------------------------------ |
| 1    | Read & total the data    | Code                         | 01, 02, 04, 12 (code parts)        | Never                                                        |
| 2    | Label keyword terms      | One model call + code checks | 02 (+13)                           | No keywords, or nothing left to label                        |
| 3    | Merge listing spec names | One model call + code checks | 04, 05                             | No listings, or fewer than 2 spec names                      |
| 4    | Design the filter panel  | Master prompt + code checks  | 07, 12, 01, 03, 06, 05, 08, 09, 10 | Never                                                        |
| 5    | Check & fix the output   | Code                         | 09, 11                             | Never                                                        |
| 6    | Select ISQs & values     | Code + up to two small calls | 15                                 | The call is skipped when nothing needs the category document |

- **Steps 2 and 3 run in parallel.** Price words, places and sizes are labelled by code for free; only the
  top 150 remaining search terms go to the model.
- **Step 4 judges, it doesn't count.** The master prompt picks the filters, their tier and rank, how
  confident it is and why, and links each one to evidence rows. It writes no numbers and no option lists.
- **Step 5 fills everything in from the evidence.** It adds coverage, top-value share and listing fill %,
  builds the options and the UI pattern, and enforces the rules:
  - at most 6 filters, with 3–4 in Tier 1;
  - real options, and Tier 3 is display-only;
  - every value gets a **High / Medium / Low** confidence.

  Every fix is listed as a warning, so nothing changes silently.

- **Step 6 decides what is shown.** It cleans values (`MS` = `Mild Steel`; junk like `Other` goes), gives
  measurements one unit by pairing them with the category document, and keeps every Tier 1 High or Medium ISQ and
  every Tier 2 High one, with their High and Medium values.

**Order of evidence.** Filters start from what buyers search (keyword dimensions), are checked against the
category context and the ISQ ranking, and only then against listing fill rates. The dimension names used to
label keywords come from the category itself (the ranking, the spec names sellers fill in, the context), so
demand, ranking and fill rates all line up on the same names.

## Architecture

![Architecture: the browser page runs the inputs, the pipeline with its code, prompts and LLM client, the results and saved results. Two app server routes, /api/mcat-context and /api/mcat-isq, call the IndiaMART MCAT context and getisq APIs. The LLM client calls OpenRouter, Groq or the IndiaMART LiteLLM gateway directly, and saved results go to Firebase Firestore](docs/images/architecture.svg)

It's a **TanStack Start + React** app, built with Lovable.

- **The pipeline runs in the browser.** One function, `runPipeline()` in `src/lib/filter-gen.ts`, runs the 6
  steps and reports each step's status, input, output, tokens and cost to the page. The LLM client calls
  the model provider straight from the browser with your own key.
- **Two small server routes** reach the IndiaMART APIs, so the ISQ token stays on the server:

| Route                                | Calls                                                              | Returns                                                                                     |
| ------------------------------------ | ------------------------------------------------------------------ | ------------------------------------------------------------------------------------------- |
| `GET /api/mcat-context?mcat_id=<id>` | `glrapi.imutils.com/r/product/mcatskillcontext`                    | The MCAT's Seller & Buyer Spec Audit as JSON, or markdown with `&format=markdown` (input 3) |
| `GET /api/mcat-isq?mcat_id=<id>`     | `leads.imutils.com/wservce/buyleads/getisq/` (with `GETISQ_TOKEN`) | The MCAT's live ISQs: `{mcat_id, status, isqs: [{name, values}]}` (input 4)                 |

- **Saved results** go to this browser's storage and, when Firebase is set up, a shared Firestore
  collection (see [Saved results](#saved-results)).

### Code map

| Path                                                    | What                                                                                                   |
| ------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| `src/routes/index.tsx`                                  | The page: inputs, model picker, Generate, results, saved results                                       |
| `src/routes/api/mcat-context.ts`, `mcat-isq.ts`         | Server routes for inputs 3 and 4                                                                       |
| `src/lib/filter-gen.ts`                                 | The pipeline: the 6 steps, caching, re-run from a step, auto-fixes, cost estimate                      |
| `src/lib/data.ts`                                       | Parsing, column detection, term mining, demand totals, listing flattening and profiling                |
| `src/lib/prompts.ts`                                    | Builds each step's user message (the data blocks) and prompt budgets                                   |
| `src/lib/mcats.ts`, `run-mcats.ts`, `use-mcat-plan.ts`  | Splitting a subcategory into MCATs, picking each MCAT's keywords, running them                         |
| `src/lib/category-doc.ts`                               | Reading the category document / Spec Audit (MCATs, ISQs, values)                                       |
| `src/lib/value-confidence.ts`                           | High / Medium / Low confidence per value                                                               |
| `src/lib/select-isqs.ts`, `quantity.ts`                 | Final ISQ and value selection (step 6), units and measurements                                         |
| `src/lib/llm.ts`                                        | Model client: OpenRouter, Groq, LiteLLM; JSON mode, reasoning budget, price routing, retries, timeouts |
| `src/lib/mcat-context.ts`, `getisq.ts`                  | Clients for the two IndiaMART APIs                                                                     |
| `src/lib/saved-store.ts`                                | Saved results in Firestore (REST, gzip + base64 per entry)                                             |
| `src/lib/export.ts`, `export-xlsx.ts`, `import-xlsx.ts` | Markdown, Excel and JSON exports; reading an Excel export back                                         |
| `src/components/`                                       | Input panel, "Fetch inputs 3 & 4", step cards, filter table, demo search page, model picker            |
| `src/skills/`                                           | The skill docs (prompts) and their registry                                                            |

## Outputs and exports

- **Filter table:** tier, rank, name, UI pattern, options, confidence, rationale, supporting sources,
  coverage %, top-value share %, listing fill % (filled in by code) and ISQ gaps.
- **Value confidence:** High / Medium / Low on every value, with where it came from.
- **Selected ISQs:** the ISQs and values that are finally shown. An MCAT with no ISQ to show is left out.
- **See it on a page:** a demo search page. Tier 1 is in the filter bar, Tier 2 under "More filters", and
  Tier 3 specs on the product cards.
- **Evidence:** the demand tables and the listing spec profile the master prompt received.
- **Warnings:** every automatic fix, and anything code couldn't fix.

| Button                                       | File                                                                                                                                                                                                                                                          |
| -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Export CSV                                   | The filter table                                                                                                                                                                                                                                              |
| ISQs + confidence (.json)                    | Every MCAT's ISQs and values, each with its confidence                                                                                                                                                                                                        |
| **Selected ISQs (.json)**                    | Only what is shown, compact, one MCAT per line: `{"subcat_id", "subcat_name", "mcat_id", "mcat_name", "isqs": [{"name", "tier", "isq_conf", "values", "conf"}]}`. `conf` has one letter per value: `"HM"` means the first value is High and the second Medium |
| Export all MCATs (.xlsx / .json)             | Multi-MCAT runs: a summary, one flat sheet of every filter, and a sheet per MCAT                                                                                                                                                                              |
| Download .md / .xlsx / .json (saved results) | A saved run, in full                                                                                                                                                                                                                                          |

## Saved results

**Save results** keeps the run in this browser. When the Firebase variables are set, it also goes to the
shared **View saved results** list that everyone opening the site sees. A multi-MCAT run is saved as **one
entry for the whole subcategory**: open it to get every MCAT's card back.

- **Storage.** Saved results live in the Firestore collection `saved_runs`, reached through Firestore's REST
  API. Each entry is one gzip + base64 string to stay under Firestore's 1 MiB document limit. If it's still
  too big, the keyword and listing files are dropped first, then all inputs, keeping the results.
- **The list.** The page loads the **newest 110** entries (`LIST_LIMIT` in `src/lib/saved-store.ts`). Each
  is about 250 KB, so a long list takes a moment to load.
- **Rules.** `firestore.rules` lets anyone read, create and delete, but not update. A re-save is a new entry.
  To publish the rules: Firebase console → Firestore Database → Rules → Publish.

To file a downloaded run in a folder on your machine: `npx tsx scripts/save-local.ts <file.json|file.xlsx>`
→ `saved-results/<category>-<date>/`.

## Models and cost

A typical run is **3–4 model calls and about 5–9k input / 3k output tokens per MCAT**: well under ₹0.20 on
the default model, or free on Groq. The button bar shows a live estimate for your current inputs.

**OpenRouter presets** (price per million tokens, in / out):

| Preset                | Price         | Notes                                                 |
| --------------------- | ------------- | ----------------------------------------------------- |
| Qwen 3.8 Flash        | $0.03 / $0.13 | Default, cheapest                                     |
| DeepSeek V4 Flash     | $0.07 / $0.14 |                                                       |
| DeepSeek V4.1 Flash   | $0.15 / $0.60 | Best results so far                                   |
| GLM 5.3 Flash         | $0.15 / $0.50 |                                                       |
| Gemini 3.1 Flash Lite | $0.25 / $1.50 | Long context, fast; about $0.005 per MCAT in practice |

**Groq** (free tier, rate-limited instead of billed; Groq changes this lineup on its own schedule, so check
console.groq.com/docs/models if a preset stops working):

| Preset       | Notes                                  |
| ------------ | -------------------------------------- |
| GPT-OSS 120B | Strongest free option                  |
| GPT-OSS 20B  | Fastest, lighter judgement             |
| Qwen 3.6 27B | Alternative if GPT-OSS is rate-limited |

**IndiaMART LiteLLM gateway** (`https://imllm.intermesh.net/v1`): only the models your gateway key was
granted work, and the model id must match exactly.

### What keeps the cost down

| Saving                     | How                                                                                                            |
| -------------------------- | -------------------------------------------------------------------------------------------------------------- |
| No arithmetic by the model | Code totals everything; the model gets compact tables, not raw rows                                            |
| Fewer terms to label       | Price words, places and sizes are labelled by code; only the top 150 other terms go to the model               |
| No option lists to write   | Filters return evidence links; code fills the numbers, options and UI pattern                                  |
| Field mapping mostly free  | Rules handle ids, URLs, names, prices, units and spec names; the model only merges synonyms                    |
| No repair call             | Tier limits, option clean-up, display-only and ISQ blockers are fixed in code                                  |
| Reuse                      | Labelling and merge answers are cached for the session; editing only the context and re-running costs one call |
| Cheapest routing           | OpenRouter requests use `provider.sort = price`; reasoning is off for steps 2–3 and medium for step 4          |
| Stable prompt prefix       | System prompts come first and don't change between runs, so prompt caching bills repeats at the cached rate    |
| Relevant context only      | A long context doc is cut to the ~4,500 characters about this category's specs                                 |

If a provider rejects an optional parameter (JSON mode, reasoning, routing), the call is retried once without
it. Stuck calls time out and retry on another provider.

## Skill docs: the prompts

Every prompt is assembled from small markdown files in `src/skills/`, one per layer of the task, so you can
improve one layer without touching the others:

```
system prompt for a step = base.md + the "## Prompt" section of each skill doc listed for that step
```

| File                               | Layer                                                                             | Used in                                                                                |
| ---------------------------------- | --------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| `base.md`                          | Shared context and ground rules                                                   | Every model call                                                                       |
| `01-parse-keyword-files.md`        | Reading keyword exports, demand and action metrics                                | Step 4                                                                                 |
| `02-derive-specs-from-keywords.md` | Mining terms from keywords; code auto-labels, the model labels the rest           | Step 2                                                                                 |
| `03-demand-aggregation.md`         | Coverage, top-value share, generic share                                          | Step 4                                                                                 |
| `04-parse-product-json.md`         | Flattening product JSON; field rules; merging spec synonyms                       | Step 3                                                                                 |
| `05-listing-spec-profile.md`       | Fill rates, common values, price distribution                                     | Steps 3, 4                                                                             |
| `06-context-and-ranking.md`        | Reading the context and the ISQ ranking                                           | Step 4                                                                                 |
| `07-filter-design-brief.md`        | Master prompt role and goal                                                       | Step 4                                                                                 |
| `08-scoring-and-tiering.md`        | Scoring, confidence, tiers, ordering                                              | Step 4                                                                                 |
| `09-filter-options-and-ui.md`      | Option lists and UI pattern (code only now)                                       | Step 5                                                                                 |
| `10-rationale-and-output.md`       | Rationale, rules, blockers, JSON schema, worked example                           | Step 4                                                                                 |
| `11-output-validation.md`          | Code checks and automatic fixes (no prompt)                                       | Step 5                                                                                 |
| `12-mcat-scope.md`                 | One MCAT of a subcategory; keywords are shared by all MCATs                       | Step 4, multi-MCAT runs                                                                |
| `13-mcat-labelling.md`             | Whose qualifiers to label when keywords cover several MCATs                       | Step 2, multi-MCAT runs                                                                |
| `14-numeric-ranges.md`             | Lower and upper bounds for numeric values                                         | Range display in code (`ranges.ts`); its prompt isn't called by the current steps      |
| `15-select-isqs.md`                | Pairing ISQs with the category document; what is shown                            | Step 6                                                                                 |
| `16-same-value.md`                 | One option written twice: other word forms, misspellings                          | Step 6, only when two values look alike                                                |
| `18-value-lists.md`                | AI prompt that writes the value lists of numeric, door and temperature ISQs       | Step 6, after the values are picked: one call per MCAT, a second when a rule is broken |
| `19-word-values.md`                | AI prompt that joins spellings of one word value, splits "A and B", drops misfits | Step 6, last: one small call per MCAT                                                  |
| `17-number-check.md`               | Numbers that make no sense for the product                                        | Step 6, last, only when a shown ISQ holds numbers                                      |

Each skill doc has a short header (what the layer does and which code implements it), a
`## What the code does` section for deterministic layers, and a `## Prompt` section: the **only** part sent
to the model. The step → skill mapping is `STAGES` in `src/skills/index.ts`. To add a skill, create the
`.md`, import it in `index.ts` and list it under a step.

## Helper scripts

| Command                                               | What it does                                                               |
| ----------------------------------------------------- | -------------------------------------------------------------------------- |
| `npx tsx scripts/fetch-mcat-context.ts <ids or list>` | Pulls each MCAT's Spec Audit into one JSON for input 3 (IndiaMART network) |
| `npx tsx scripts/fetch-isq.ts <ids or list>`          | Pulls each MCAT's live ISQs and options for input 4 (needs `GETISQ_TOKEN`) |
| `npx tsx scripts/save-local.ts <file.json>`           | Files a downloaded run into `saved-results/<category>-<date>/`             |
| `npx tsx scripts/import-published.ts <file.xlsx>`     | Adds an Excel export to the published results list                         |
| `npx tsx scripts/import-published-md.ts <file.md>`    | The same, from a saved `.md`                                               |

The fetch scripts read MCAT lists through `scripts/mcat-list.ts`: ids, the MCAT list copied from the app, or
a JSON with `mcats`.

## Development

This project is built with [Lovable](https://lovable.dev). Continue in the
[Lovable editor](https://lovable.dev/projects/e81429cb-a496-4fd1-9755-593892d3f10b), or locally:

```sh
npm i
npm run dev      # http://localhost:8080
npm run lint
npm run build
```

Commits pushed to the connected branch sync back to Lovable, so keep that branch working and never
force-push it or rewrite its history.

Deeper reading: **[documentation.md](documentation.md)** covers every step, how a skill becomes a model call,
a glossary and troubleshooting.
