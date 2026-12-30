/* eslint-disable @typescript-eslint/no-explicit-any -- model replies are untyped JSON and are normalised field by field */
import {
  aggregate,
  dimensionCandidates,
  flattenListing,
  heuristicFieldMap,
  mineTerms,
  LISTING_SAMPLE,
  NO_UNIT,
  normalizeQuery,
  numberLabels,
  profileListings,
  sampleRows,
  THIN_LISTINGS,
  SELLER_CITY,
  SOURCE_LABEL,
  specSummary,
  termsForModel,
  toKeywordTable,
  unitGroups,
  type Aggregation,
  type DimensionStats,
  type KeywordTable,
  type ListingField,
  type ListingProfile,
  type PriceStats,
  type Row,
  type TermLabel,
  type TermMining,
  type TermStat,
  type DimensionCandidates,
  type UnitGroup,
} from "./data";
import {
  ContextLimitError,
  addUsage,
  chatJson,
  type ChatMessage,
  type LlmSettings,
  type Usage,
} from "./llm";
import {
  DOC_MATCH_SYSTEM,
  FIELD_MAP_SYSTEM,
  LABEL_RETRY_NOTE,
  NUMBER_CHECK_SYSTEM,
  VALUE_LISTS_SYSTEM,
  WORD_VALUES_SYSTEM,
  buildWordValuesUser,
  buildValueListsUser,
  SPELLING_SYSTEM,
  TERM_LABEL_SYSTEM,
  TERM_LABEL_SYSTEM_MCAT,
  designSystemFor,
  BUDGETS,
  buildDesignUser,
  formatLakh,
  type PromptBudget,
  buildDocMatchUser,
  buildFieldMapUser,
  buildNumberCheckUser,
  buildSpellingUser,
  buildTermLabelUser,
} from "./prompts";
import {
  applyLists,
  settled,
  completed,
  hiddenList,
  listQuestions,
  parseLists,
  problemsOf,
  type ValueList,
} from "./value-lists";
import { applyNumberCheck, numberQuestions, parseNumberCheck } from "./number-check";
import { applyWordValues, wordQuestions } from "./word-values";
import { parseRespellings, respell, spellingSuspects, type Respellings } from "./same-value";
import { countSearches } from "./search-share";
import { applyShowRules } from "./show-rules";
import type { DimensionSpec, ValueRange } from "./ranges";
import {
  docContextText,
  docEntryFor,
  docFromAuditMarkdown,
  measurementPairs,
  parseCategoryDoc,
  parseDocPairs,
  rankingText,
  type DocMcat,
} from "./category-doc";
import {
  checkSelection,
  figureUnitOf,
  isExcludedIsq,
  isqsNeedingDoc,
  promoteBacked,
  PLACE_NAME,
  PRICE_NAME,
  selectIsqs,
  topUp,
} from "./select-isqs";
import type { ContextComparison } from "./compare";
import { markInputs, type IsqInput, type McatInput } from "./input-usage";
import {
  MIN_MCAT_KEYWORDS,
  describeKeywordSelection,
  mcatIdentity,
  nameTokens,
  rowsTaggedFor,
  selectMcatKeywords,
  splitByMcat,
  withMcatIdentity,
  type KeywordSelection,
  type McatScope,
} from "./mcats";
import { valueConfidence, type ValueConfidence } from "./value-confidence";
import { MCAT_SKILLS, type SkillId, type StageId } from "@/skills";

export type { McatScope };

export * from "./llm";

export type Tier = "Tier 1" | "Tier 2" | "Tier 3";
export type Confidence = "High" | "Medium" | "Low";

export interface FilterRow {
  rank: number;
  tier: Tier;
  name: string;
  ui_pattern: string;
  values: string[];
  confidence: Confidence;
  rationale: string;
  sources?: string[];
  coverage_pct?: number | null;
  top_value_share_pct?: number | null;
  listing_fill_pct?: number | null;
  needs_new_isq?: boolean;
  isq_note?: string | null;
  /**
   * Only on results saved before skill 15: the model no longer suggests values (the category document
   * supplies what the data lacks), and they are no longer shown.
   * Option values the model suggests adding to the seller form when this filter needs a new ISQ ("PEB",
   * "Modular", "LGSF"): the values of the red note, shown as "AI suggested" beside the real ones. Not in
   * `values`, so they carry no confidence, range or fill rate.
   */
  ai_values?: string[];
  /**
   * Skill 15: whether this ISQ is finally shown (Tier 1 when High or Medium, Tier 2 only when High, at least
   * two High / Medium values, …), and when it isn't, why. Absent on results from before that step.
   */
  selected?: boolean;
  select_note?: string;
  /**
   * Shown because the MCAT had too few ISQs (skill 15, fillThin): its values come from the live ISQ in input 4
   * ("live") or the category document ("doc"), whatever the model's tier for it was.
   */
  added_from?: "live" | "doc" | "search";
  /** Brand filter only: the values that are brand categories in the search cloud, first in `values` (skill 15). */
  search_brands?: string[];
  /** Brand filter only: its values were put together from every input that names brands (skill 15). */
  brand_list?: boolean;
  /** The values shown for this ISQ, at most 6: High, then Medium, each by fill rate, then keyword share; numbers listed smallest first (topValues). */
  selected_values?: string[];
  /** The category document's ISQ this one used, for thin values or as a measurement's reference. */
  doc_isq?: string;
  /** Every input for this ISQ: used (and for what), silent on it, or not found for the MCAT. */
  inputs?: IsqInput[];
  /** A measurement ISQ's one unit ("ft", "sq ft"): every value is written in it. */
  unit?: string;
  /** The resolved evidence keys this filter is linked to (set by attachEvidence, never the model's
   *  raw string) — lets the UI show the exact dimension/spec rows this filter's numbers came from. */
  linked_dimension?: string | null;
  linked_listing_spec?: string | null;
  /**
   * High / Medium / Low per option, from the share of keyword demand or listings it holds (set in the
   * check step, so a saved result keeps it). Absent when the filter has no linked evidence.
   */
  value_confidence?: ValueConfidence[];
  /**
   * Lower and upper bound of each numeric option ("5,001 - 10,000 sq ft" → 5001 … 10000), from the ranges
   * step (skill 14). Absent on filters that aren't numeric and on results saved before that step existed.
   */
  ranges?: ValueRange[];
  /**
   * For a filter whose values are sizes with several numbers ("10x12 ft"): one slider per axis, each with a
   * lower and upper limit in one unit (skill 14). Set instead of `ranges`.
   */
  dimensions?: DimensionSpec;
  /**
   * When the exact values of a numeric filter ("2.5 m", "4 Meter", "5 m") were folded into ranges or turned
   * into buckets ("Less than 2.5 m", "2.5 to 4 m", …), the exact values that were replaced.
   */
  exact_values?: string[];
}

export interface FilterResult {
  category_name?: string;
  /**
   * The MCAT's id and name, from the product file (or a spec audit in the context), and its primary PMCAT.
   * Set on a multi-MCAT run's results, and on a single run when the inputs name exactly one MCAT.
   */
  mcat_id?: string;
  mcat_name?: string;
  /** Multi-MCAT runs: the subcategory the MCAT belongs to, when the product file names it. */
  subcat_id?: string;
  subcat_name?: string;
  pmcat?: { id?: string; name: string };
  total_keywords_analyzed?: number;
  /** Every input: what it held for this MCAT, or that it wasn't found (input-usage.ts). */
  inputs?: McatInput[];
  /** The names of the inputs nothing was found in for this MCAT. */
  inputs_not_found?: string[];
  filters: FilterRow[];
  interaction_rules?: string[];
  blockers?: string[];
}

export interface PipelineInputs {
  serpRows: Row[];
  internalRows: Row[];
  context: string;
  specs: string;
  listingRows: Row[];
  /** Listing data is a demo sample: keep low-fill filters and flag them instead of dropping them. */
  demoListings?: boolean;
  /** Ask for UI patterns, option values and interaction rules (default on). Off = filters + tiers only. */
  uiDesign?: boolean;
  /**
   * When the listings hold several MCATs (a group each), run them one by one (default on). Off = the
   * groups are read together as one category.
   */
  separateMcats?: boolean;
  /** Set on the inputs of one MCAT's run (by splitByMcat): which MCAT it is and what its evidence is. */
  mcat?: McatScope;
  /** Set when `specs` is the MCAT's live ISQs in their seller-form order, not a category manager's ranking. */
  rankingFrom?: "live-isqs";
}

export type { StageId };

export type StepId = "prepare" | "label" | "fields" | "design" | "check" | "select";
export type StepStatus = "pending" | "running" | "done" | "skipped" | "error";

export interface StepStat {
  label: string;
  value: string | number;
}

export interface StepSplit {
  title: string;
  unit: string;
  code: number;
  model: number;
  /** Not labelled by either: in scope, but the model left it out. */
  none: number;
  /** Lower-demand terms beyond the scope, not part of the bar (not sent to the model). */
  outside: number;
}

/** How many of the highest-demand terms the labelling step works on (matches the model's term cap). */
const LABEL_SCOPE = 150;

/**
 * Labelling work by owner over the top LABEL_SCOPE terms by demand (the ones the step actually works
 * on), counted per term and per unit of search demand. Lower-demand terms beyond that are not part
 * of the split; they're reported separately as `outside`.
 */
function labelSplit(mining: TermMining | null, modelLabels: TermLabel[]): StepSplit[] {
  if (!mining) return [];
  const byModel = new Set(modelLabels.map((l) => l.term));
  const terms: StepSplit = {
    title: `Terms (top ${LABEL_SCOPE} by demand)`,
    unit: "terms",
    code: 0,
    model: 0,
    none: 0,
    outside: 0,
  };
  const demand: StepSplit = {
    title: `Search demand (top ${LABEL_SCOPE} terms)`,
    unit: "demand",
    code: 0,
    model: 0,
    none: 0,
    outside: 0,
  };
  const demandOf = (t: TermStat) =>
    Object.values(t.bySource).reduce((s, x) => s + (x?.demand ?? 0), 0);
  // mining.terms is already ranked by demand share, highest first.
  mining.terms.forEach((t, i) => {
    if (i >= LABEL_SCOPE) {
      terms.outside++;
      demand.outside += demandOf(t);
      return;
    }
    const who = byModel.has(t.term) ? "model" : "none";
    terms[who]++;
    demand[who] += demandOf(t);
  });
  return [terms, demand];
}

/**
 * The terms nobody labelled, highest search demand first, with why: never sent to the model (past its
 * term or unit cap), or sent but the model gave no label. Shown in the label step's "See the working".
 */
function unlabelledReport(
  mining: TermMining | null,
  sent: TermStat[],
  units: UnitGroup[],
  modelLabels: TermLabel[],
): string {
  if (!mining) return "";
  const sentSet = new Set(sent.map((t) => t.term));
  const sentUnits = new Set(units.map((u) => u.unit));
  for (const t of mining.terms) if (t.number && sentUnits.has(t.number.unit)) sentSet.add(t.term);
  const labelled = new Set(modelLabels.map((l) => l.term));
  const rows = mining.terms
    .filter((t) => !labelled.has(t.term))
    .map((t) => ({
      term: t.term,
      demand: Object.values(t.bySource).reduce((s, x) => s + (x?.demand ?? 0), 0),
      why: sentSet.has(t.term) ? "sent, model gave no label" : "not sent (over the cap)",
    }))
    .sort((a, b) => b.demand - a.demand);
  if (!rows.length) return "";
  const notSent = rows.filter((r) => r.why.startsWith("not sent")).length;
  return [
    `Left unlabelled (${rows.length}): ${notSent} not sent to the model, ${rows.length - notSent} sent but not labelled`,
    "term | search demand | why",
    ...rows.map((r) => `${r.term} | ${r.demand.toLocaleString()} | ${r.why}`),
  ].join("\n");
}

export interface Step {
  id: StepId;
  label: string;
  /** What the step does, in one or two plain sentences. */
  description: string;
  status: StepStatus;
  detail?: string;
  /** Wall-clock time of the step. */
  ms?: number;
  /** Model calls made by this step (0 = code only). */
  calls?: number;
  usage?: Usage;
  /** The model answer came from this session's cache (no cost). */
  cached?: boolean;
  stats?: StepStat[];
  /** Who did the work: how much of something was handled by code, by the model, or by neither. */
  split?: StepSplit[];
  /** What went into the step: the prompt sent, or a summary of the data read. */
  input?: string;
  /** What came out: the model's answer, or a summary of what code produced. */
  output?: string;
}

export interface PromptRecord {
  id: string;
  title: string;
  /** Skill-doc stage whose composed system prompt this call uses. */
  stage?: StageId;
  /** Extra skills in that prompt (the MCAT-scope skills, in multi-MCAT runs). */
  include?: SkillId[];
  messages: ChatMessage[];
}

export interface Evidence {
  category: string | null;
  tables: KeywordTable[];
  mining: TermMining | null;
  labels: TermLabel[];
  aggregation: Aggregation | null;
  listing: ListingProfile | null;
}

export interface PipelineRun {
  result: FilterResult;
  evidence: Evidence;
  warnings: string[];
  usage: Usage;
  calls: number;
  prompts: PromptRecord[];
  /** Only on results saved before the without-context run was dropped: the same run without the context. */
  withoutContext?: PipelineRun;
  /** Only on those older results: how alike the with- and without-context filters are. */
  comparison?: ContextComparison;
}

export const INITIAL_STEPS: Step[] = [
  {
    id: "prepare",
    label: "Read & total the data",
    description:
      "Reads every input, finds the keyword and listing columns, mines search terms and groups the numbers typed in them by the word after them (150 cc, 60 V). No model involved.",
    status: "pending",
  },
  {
    id: "label",
    label: "Label keyword terms",
    description:
      "Sends the mined terms to the model, which maps each one to a dimension and value using the category's own spec names, and says once per unit word what its numbers measure.",
    status: "pending",
  },
  {
    id: "fields",
    label: "Merge listing spec names",
    description:
      "Asks the model which listing spec names are synonyms or not specs at all, so fill rates are counted once per real spec. Skipped when code can map everything.",
    status: "pending",
  },
  {
    id: "design",
    label: "Design the filter panel",
    description:
      "The master prompt: demand tables, context, ranking and listing fill rates go in; ranked, tiered filters linked to their evidence come out.",
    status: "pending",
  },
  {
    id: "check",
    label: "Check & fix the output",
    description:
      "Code fills in coverage, share and fill rates from the evidence links, then enforces the tier rules and cleans options. No repair call.",
    status: "pending",
  },
  {
    id: "select",
    label: "Select ISQs & values",
    description:
      "Cleans measurements to one unit and one count of numbers (from the category document when the data's own are poor), removes duplicate values, tops up thin ISQs from the document, keeps only High / Medium values, then picks the ISQs: Tier 1 when High or Medium, and Tier 2 only when High. A final check verifies every rule.",
    status: "pending",
  },
];

/** Prompt messages as readable text for the "See the working" panel. */
export function messagesText(messages: ChatMessage[]): string {
  return messages.map((m) => `── ${m.role} ──\n${m.content}`).join("\n\n");
}

// ───────────────────────────── deterministic prep ─────────────────────────────

export interface Prepared {
  tables: KeywordTable[];
  mining: TermMining | null;
  /** The terms the model labels one by one (the top ones by demand). */
  modelTerms: TermStat[];
  /** The number terms grouped by unit word: the model says once per unit what its numbers measure. */
  units: UnitGroup[];
  flatListings: Record<string, string>[];
  /** Code-only field roles / canonical spec names for every source field. */
  fieldMap: Map<string, string>;
  specs: ReturnType<typeof specSummary>;
  /** The category's own dimension names (ranking + listing specs) for keyword labelling. */
  dims: DimensionCandidates;
  context: string;
  /** Set when this run covers one MCAT of a subcategory (the keyword files are common to all MCATs). */
  mcat: McatScope | null;
}

export function prepare(inputs: PipelineInputs): Prepared {
  const who = inputs.mcat ?? mcatIdentity(inputs.listingRows, inputs.context);
  // The keyword files are common to all MCATs: one MCAT works only on the keywords about it, so the terms,
  // labels, coverage and shares below are all that MCAT's own. A file that tags each keyword with its MCAT
  // (SERP exports have an MCAT ID column) is cut by that column; the others by words (selectMcatKeywords).
  // Either way a broader MCAT also gets the keywords of the siblings that are a kind of it when they say its
  // whole name ("maruti car price" is Maruti Car's and Cars'), in any subcategory (see kindOf() in mcats.ts).
  const tables: KeywordTable[] = [];
  const untagged: KeywordTable[] = [];
  const selection: KeywordSelection[] = [];
  for (const [source, rows] of [
    ["internal", inputs.internalRows],
    ["serp", inputs.serpRows],
  ] as const) {
    const all = toKeywordTable(rows, source);
    if (!all?.rows.length) continue;
    const tagged = rowsTaggedFor(rows, who, Boolean(inputs.mcat), inputs.mcat?.matcher);
    if (!tagged) {
      untagged.push(all);
      continue;
    }
    const mine = toKeywordTable(tagged, source);
    const n = mine?.rows.length ?? 0;
    const used = inputs.mcat ? n >= MIN_MCAT_KEYWORDS : n > 0;
    if (mine && used) tables.push(mine);
    selection.push({
      source,
      selected: n,
      total: all.rows.length,
      demandPct: Math.round(((mine?.totalDemand ?? 0) / Math.max(all.totalDemand, 1)) * 1000) / 10,
      used,
      byColumn: true,
    });
  }
  const picked = inputs.mcat ? selectMcatKeywords(untagged, inputs.mcat) : null;
  tables.push(...(picked ? picked.tables : untagged));
  selection.push(...(picked?.selection ?? []));
  // Keep the sources in one order (internal search, then SERP) however they were picked.
  tables.sort((a, b) => Number(a.source === "serp") - Number(b.source === "serp"));
  selection.sort((a, b) => Number(a.source === "serp") - Number(b.source === "serp"));
  // The category's own name words: only these can be core words, so "price" or a city never is.
  const names = [who?.name, who?.pmcat?.name].flatMap((n) => (n ? nameTokens(n) : []));
  const mining = tables.length ? mineTerms(tables, undefined, names) : null;
  const flatListings = sampleRows(inputs.listingRows).map((r) => flattenListing(r));
  const fieldMap = heuristicFieldMap(flatListings);
  return {
    tables,
    mining,
    modelTerms: mining ? termsForModel(mining) : [],
    units: mining ? unitGroups(mining) : [],
    flatListings,
    fieldMap,
    specs: specSummary(flatListings, fieldMap),
    dims: dimensionCandidates(
      inputs.specs,
      flatListings.length ? profileListings(flatListings, fieldMap) : null,
    ),
    context: inputs.context,
    mcat: inputs.mcat ? { ...inputs.mcat, keywordSelection: selection } : null,
  };
}

/** The field-mapping call only helps when there are at least two specs that might be synonyms. */
const needsFieldCall = (prep: Prepared) => prep.specs.length >= 2;

/** Fewer terms than this and an empty answer can be a genuine "nothing to label". */
const EMPTY_LABEL_MIN_TERMS = 10;

function labelMessages(
  prep: Prepared,
  budget: PromptBudget = BUDGETS.normal,
  note = "",
): ChatMessage[] {
  return [
    { role: "system", content: prep.mcat ? TERM_LABEL_SYSTEM_MCAT : TERM_LABEL_SYSTEM },
    {
      role: "user",
      content: buildTermLabelUser(
        prep.modelTerms,
        prep.mining!,
        prep.dims,
        prep.context,
        budget,
        prep.mcat,
        prep.units,
      ).concat(note ? "\n\n" + note : ""),
    },
  ];
}

function fieldMessages(prep: Prepared, budget: PromptBudget = BUDGETS.normal): ChatMessage[] {
  return [
    { role: "system", content: FIELD_MAP_SYSTEM },
    { role: "user", content: buildFieldMapUser(prep.specs, prep.flatListings.length, budget) },
  ];
}

/**
 * Run a model step with the normal prompt budget; if the provider says the prompt is too long,
 * rebuild it with the compact budget and try once more.
 */
async function withBudget<T>(
  run: (budget: PromptBudget) => Promise<T>,
  onCompact: () => void,
): Promise<T> {
  try {
    return await run(BUDGETS.normal);
  } catch (err) {
    if (!(err instanceof ContextLimitError)) throw err;
    onCompact();
    try {
      return await run(BUDGETS.compact);
    } catch (err2) {
      if (!(err2 instanceof ContextLimitError)) throw err2;
      throw new Error(
        `${err2.message} Even the compact prompt doesn't fit this model's context window. Pick a model with a larger context (e.g. Gemini 3.1 Flash Lite or DeepSeek V4.1 Flash), or shorten the context document.`,
      );
    }
  }
}

const STEP_NAME = {
  label: "keyword-labelling",
  fields: "spec-merging",
  design: "master (filter design)",
  select: "category-document pairing",
} as const;

/**
 * The category document (skill 15), pasted or uploaded as JSON into input 3 (or input 4): this run's MCAT in
 * it. The JSON is kept out of the model's prompt (it is only for thin ISQs and measurements), so that input is
 * emptied; audit markdown in input 3 stays as it is and its "Buyer Attracting Seller Specs" table is read from it.
 * With the document in input 3, JSON in input 4 (the live ISQs) becomes this MCAT's ranking: its ISQ names in order.
 */
function withCategoryDoc(inputs: PipelineInputs): {
  inputs: PipelineInputs;
  doc: DocMcat | null;
  /** This MCAT's live ISQs (input 4 as JSON beside the document): cluttered text ISQs take their values. */
  live: DocMcat | null;
  note: string | null;
} {
  const who = inputs.mcat
    ? { id: inputs.mcat.id, name: inputs.mcat.name }
    : mcatIdentity(inputs.listingRows, inputs.context);
  // The document is looked for in input 3 first, then in input 4: wherever it was pasted, it is recognised
  // by what it holds (MCATs with their ISQs and values), and that input is then not read as text.
  const inContext = parseCategoryDoc(inputs.context);
  const specsJson = parseCategoryDoc(inputs.specs);
  const inSpecs = inContext ? null : specsJson;
  const list = inContext ?? inSpecs;
  const label =
    `${who?.name ?? ""}${who?.id ? ` (MCAT ID ${who.id})` : ""}`.trim() || "this run's MCAT";
  // Input 3 is the document and input 4 is JSON too (the live ISQs, say): input 4 is this MCAT's ranking, as
  // its ISQ names in order, so the model and the ranking reader see a plain ranked list, not JSON.
  const ranked = inContext && specsJson ? docEntryFor(specsJson, who) : null;
  const rankingNote =
    inContext && specsJson && !ranked?.isqs.length
      ? `Ranking: input 4 lists ${specsJson.length} MCAT(s) but no ISQs for ${label}, so this run has no ranking.`
      : null;
  const specs =
    inContext && specsJson
      ? { specs: ranked ? rankingText(ranked) : "", rankingFrom: "live-isqs" as const }
      : {};
  if (!list)
    return { inputs, doc: docFromAuditMarkdown(inputs.context, who), live: null, note: null };
  const doc = docEntryFor(list, who);
  const docNote = doc
    ? null
    : `Category document: input ${inContext ? 3 : 4} lists ${list.length} MCAT(s) but not ${label}, so its thin ISQs and measurements were not checked against it.`;
  return {
    // The document's notes on this MCAT (why buyers choose its specs) are the context the design step reads.
    inputs: {
      ...inputs,
      ...(inContext ? { context: docContextText(inputs.context, who), ...specs } : { specs: "" }),
    },
    doc,
    live: ranked?.isqs.length ? ranked : null,
    note: [docNote, rankingNote].filter(Boolean).join(" ") || null,
  };
}

const COMPACT_NOTE = (step: string) =>
  `The ${step} prompt was too long for this model, so it was re-sent in compact form (shorter context excerpt, fewer values and specs).`;

/** Prompts as they'd be sent, before any model call (for the "View prompts" panel). */
export function previewPrompts(rawInputs: PipelineInputs): PromptRecord[] {
  // Several MCATs in the listings: every MCAT gets its own set of calls, so preview (and cost) all of them.
  const slices = splitByMcat(rawInputs);
  if (slices.length > 1)
    return slices.flatMap((s) =>
      previewPrompts(s.inputs).map((p) => ({ ...p, title: `${s.name} · ${p.title}` })),
    );
  const { inputs, doc } = withCategoryDoc(rawInputs);

  const prep = prepare(inputs);
  const include = prep.mcat ? MCAT_SKILLS : null;
  const out: PromptRecord[] = [];
  if (prep.modelTerms.length || prep.units.length) {
    out.push({
      id: "label",
      stage: "label",
      ...(include?.label ? { include: include.label } : {}),
      title: "1 · Label keyword terms",
      messages: labelMessages(prep),
    });
  }
  if (needsFieldCall(prep)) {
    out.push({
      id: "fields",
      stage: "fields",
      title: "2 · Merge listing spec names",
      messages: fieldMessages(prep),
    });
  }
  out.push({
    id: "design",
    stage: "design",
    ...(include?.design ? { include: include.design } : {}),
    title: "3 · Master prompt — design the filter panel",
    messages: [
      {
        role: "system",
        content: designSystemFor(inputs.uiDesign !== false, Boolean(prep.mcat)),
      },
      {
        role: "user",
        content: buildDesignUser({
          category: null,
          tables: prep.tables,
          mining: prep.mining,
          // The dimension tables need the terms labelled in step 1, so the preview shows the raw terms.
          aggregation: null,
          context: inputs.context,
          specs: inputs.specs,
          ...(inputs.rankingFrom ? { rankingFrom: inputs.rankingFrom } : {}),
          ...(inputs.rankingFrom ? { rankingFrom: inputs.rankingFrom } : {}),
          listing: prep.flatListings.length
            ? profileListings(prep.flatListings, prep.fieldMap)
            : null,
          demoListings: Boolean(inputs.demoListings),
          uiDesign: inputs.uiDesign !== false,
          mcat: prep.mcat,
        }).concat(
          prep.mining
            ? "\n\n[Preview: at run time the raw terms above are replaced by dimension tables built from the terms labelled in step 1.]"
            : "",
        ),
      },
    ],
  });
  if (doc?.isqs.length)
    out.push({
      id: "select",
      stage: "select",
      title: "4 · Category document — pair ISQs and values",
      messages: [
        { role: "system", content: DOC_MATCH_SYSTEM },
        {
          role: "user",
          content: `[Preview: at run time this lists the ISQs (at most ${MAX_FILTERS}) that are measurements or have one High value or none, with their values, and the category document's ${doc.isqs.length} ISQs for ${doc.name || "this MCAT"}:]\n${doc.isqs.map((q) => `${q.name}: ${q.values.join(" | ")}`).join("\n")}`,
        },
      ],
    });
  return out;
}

// ───────────────────────────── stage caches ─────────────────────────────

/*
 * Labelling and field mapping depend only on the keyword / listing data, not on the context doc or
 * ranking. Re-running Generate after editing those reuses the earlier answers instead of paying again.
 */
const stageCache = new Map<string, unknown>();

function cacheKey(settings: LlmSettings, messages: ChatMessage[]) {
  return `${settings.provider}|${settings.baseUrl}|${settings.model}\n${messages.map((m) => m.content).join("\n")}`;
}

function remember(key: string, value: unknown) {
  stageCache.set(key, value);
  // Room for a few MCATs' worth of answers (up to three calls each) at once.
  if (stageCache.size > 120) stageCache.delete(stageCache.keys().next().value as string);
}

// ───────────────────────────── parsing model answers ─────────────────────────────

/**
 * {"dimensions": {"Material": {"PUF": ["puf","puff"]}}} → labels (older [[term, dim, value]] also accepted). The
 * model's term is written the way the sent terms were ("Near me" → "near-me", "10 x 12" → "10x12") before it is
 * matched, so a label isn't lost over spacing or case.
 */
export function parseLabels(data: any, known: Set<string>): TermLabel[] {
  const out: TermLabel[] = [];
  const push = (term: unknown, dimension: unknown, value: unknown) => {
    if (typeof term !== "string" || typeof dimension !== "string" || typeof value !== "string")
      return;
    const t = normalizeQuery(term);
    // One term, one label (rule 4): a term listed twice ("near" under two cities) keeps its first.
    if (known.has(t) && dimension.trim() && value.trim() && !out.some((l) => l.term === t))
      out.push({ term: t, dimension: dimension.trim(), value: value.trim() });
  };
  const dims = data?.dimensions;
  if (dims && typeof dims === "object" && !Array.isArray(dims)) {
    for (const [dim, values] of Object.entries(dims as Record<string, unknown>)) {
      if (!values || typeof values !== "object") continue;
      for (const [value, terms] of Object.entries(values as Record<string, unknown>)) {
        for (const term of Array.isArray(terms) ? terms : [terms]) push(term, dim, value);
      }
    }
  }
  if (Array.isArray(data?.labels)) {
    for (const l of data.labels) {
      if (Array.isArray(l)) push(l[0], l[1], l[2]);
      else push(l?.term, l?.dimension, l?.value);
    }
  }
  return out;
}

/** `short`'s letters appear in `long` in order: "l" in "ltr", "v" in "volt". */
const inOrder = (short: string, long: string) => {
  let i = 0;
  for (const c of long) if (c === short[i]) i++;
  return i === short.length;
};

/** At most one letter changed, added or dropped. */
/** Letters changed, added or dropped to turn `a` into `b`. */
function editDistance(a: string, b: string): number {
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++)
      cur[j] = Math.min(
        prev[j]! + 1,
        cur[j - 1]! + 1,
        prev[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
    prev = cur;
  }
  return prev[b.length]!;
}

/**
 * The model's unit is the typed word in its standard spelling, not another unit: one inside the other ("ltr" /
 * "L", "v" / "volt"), or the same first letter and at most two letters off ("dack" / "Deck", "litter" / "Litre").
 * "cc" / "kg" is neither.
 */
const respelled = (a: string, b: string) =>
  inOrder(a, b) || inOrder(b, a) || (a[0] === b[0] && editDistance(a, b) <= 2);

/**
 * {"units": {"cc": {"dimension": "Engine Displacement", "unit": "cc"}}} → what each unit word's numbers measure.
 * Only units that were sent count. The unit may be respelled ("v" → "V", "ltr" → "L", "dack" → "Deck") or
 * left out when the word isn't one ("2024 model" → "2024"), but not swapped for another ("cc" → "kg" falls back to
 * "cc"); sizes typed without a unit get none.
 */
export function parseUnits(
  data: any,
  groups: UnitGroup[],
): Map<string, { dimension: string; unit: string }> {
  const out = new Map<string, { dimension: string; unit: string }>();
  const sent = new Set(groups.map((g) => g.unit));
  const units = data?.units;
  if (!units || typeof units !== "object" || Array.isArray(units)) return out;
  const letters = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{M}]/gu, "");
  for (const [key, v] of Object.entries(units as Record<string, any>)) {
    const typed = key.trim() === NO_UNIT ? "" : key.trim().toLowerCase();
    const dimension = typeof v?.dimension === "string" ? v.dimension.trim() : "";
    if (!sent.has(typed) || out.has(typed) || !dimension) continue;
    const written = typeof v?.unit === "string" ? v.unit.trim() : null;
    const a = letters(written ?? "");
    // Another unit than the word typed is never taken, and the answer is dropped: "160 white" → "cc" or
    // "150 cc" → "kg" would write the numbers in a unit nobody typed, or under the wrong word. A word typed in
    // another script is taken in its Latin spelling ("केवी" → "kV").
    if (written !== null && a && /[a-z]/.test(typed) && !respelled(a, typed)) continue;
    const unit = written === null ? typed : !a ? "" : written;
    out.set(typed, { dimension, unit: typed ? unit : "" });
  }
  // Typos of one unit under one dimension ("deck", "dack", "dec") are written the way the highest-demand one is,
  // whether or not the model fixed each: one unit, one spelling. Groups come highest demand first.
  const first = new Map<string, string>();
  for (const g of groups) {
    const u = out.get(g.unit);
    if (!u?.unit) continue;
    const dim = u.dimension.toLowerCase();
    const main = first.get(dim);
    if (main === undefined) first.set(dim, u.unit);
    else if (sameUnit(letters(u.unit), letters(main)) || sameUnit(g.unit, letters(main)))
      u.unit = main;
  }
  return out;
}

/**
 * Two spellings of one unit, strictly: the same first letter and one letter off ("dec" / "deck", "try" / "tray",
 * "fit" / "ft"), two for longer words ("litter" / "litre") or when the last letter is the same too ("ft" / "feet" /
 * "foot"). One-letter units and pairs like "kw" / "kva", "sqft" / "ft", "mm" / "m" stay apart.
 */
const sameUnit = (a: string, b: string) => {
  if (a.length < 2 || b.length < 2 || a[0] !== b[0]) return false;
  const d = editDistance(a, b);
  return d <= (Math.min(a.length, b.length) <= 3 ? 1 : 2) || (a.at(-1) === b.at(-1) && d <= 2);
};

/**
 * Apply {"merge": {...}, "drop": [...]} from the model on top of the code-only field map. Two names a listing
 * fills with different values are two attributes, not one written two ways ("Material: MS" and "Insulation
 * Material: PUF" on one cabin): such a name is left out of the merge. The seller's city is the code's own.
 */
export function applySpecMerges(
  fieldMap: Map<string, string>,
  data: any,
  flat: Record<string, string>[] = [],
): { map: Map<string, string>; changes: number } {
  // Per spec name (lower case), each listing's value.
  const values = new Map<string, Map<number, string>>();
  flat.forEach((rec, i) => {
    for (const [k, v] of Object.entries(rec)) {
      const role = fieldMap.get(k)?.toLowerCase();
      if (!role || role.startsWith("@")) continue;
      let byListing = values.get(role);
      if (!byListing) values.set(role, (byListing = new Map()));
      if (!byListing.has(i)) byListing.set(i, v.trim().toLowerCase());
    }
  });
  // One value written two ways is still one value: "220V" / "220 V", "Horizontal" / "Horizontally Cylindrical".
  const sameValue = (x: string, y: string) => {
    const [a, b] = [x, y].map((s) => s.replace(/[^\p{L}\p{N}]/gu, ""));
    const short = a!.length < b!.length ? a! : b!;
    return a === b || (short.length >= 3 && (a!.includes(b!) || b!.includes(a!)));
  };
  const apart = (a: string, b: string) => {
    const va = values.get(a);
    const vb = values.get(b);
    if (!va || !vb) return false;
    let differ = 0;
    for (const [i, v] of va) if (vb.has(i) && !sameValue(vb.get(i)!, v)) differ++;
    return differ > 0 && differ * 10 >= Math.min(va.size, vb.size);
  };

  // The listings' own spec names, as written: a merge keeps one of them (sellers' ISQ names, which later
  // steps match to the category document and live ISQs by name), never a new name.
  const written = new Map<string, string>();
  for (const role of fieldMap.values())
    if (!role.startsWith("@")) written.set(role.toLowerCase(), role);
  const rename = new Map<string, string>();
  let changes = 0;
  const merge = data?.merge && typeof data.merge === "object" ? data.merge : {};
  for (const [target, sources] of Object.entries(merge as Record<string, unknown>)) {
    if (!target.trim() || !Array.isArray(sources)) continue;
    // Most-filled name first; each next one joins only if no name already in the group is apart from it.
    const names = sources
      .filter((s): s is string => typeof s === "string" && written.has(s.toLowerCase()))
      .map((s) => s.toLowerCase())
      .sort((a, b) => (values.get(b)?.size ?? 0) - (values.get(a)?.size ?? 0));
    const group: string[] = [];
    for (const name of names) if (!group.some((g) => apart(g, name))) group.push(name);
    // The model's name when it is one of the listings' names, else the group's most-filled name.
    const keep = written.get(target.trim().toLowerCase()) ?? written.get(group[0] ?? "");
    if (keep) for (const name of group) rename.set(name, keep);
  }
  for (const d of Array.isArray(data?.drop) ? data.drop : [])
    if (typeof d === "string") rename.set(d.toLowerCase(), "@ignore");

  const map = new Map<string, string>();
  for (const [key, role] of fieldMap) {
    const next =
      role.startsWith("@") || role === SELLER_CITY
        ? role
        : (rename.get(role.toLowerCase()) ?? role);
    if (next !== role) changes++;
    map.set(key, next);
  }
  return { map, changes };
}

/**
 * Spec names the merge renamed, old (lower case) → new: only names whose every source field went to one other
 * spec name ("Scooter Brand" → "Brand"); a dropped or split name keeps its own.
 */
export function specRenames(
  before: Map<string, string>,
  after: Map<string, string>,
): Map<string, string> {
  const to = new Map<string, Set<string>>();
  for (const [key, role] of before) {
    if (role.startsWith("@")) continue;
    const next = after.get(key) ?? role;
    let set = to.get(role.toLowerCase());
    if (!set) to.set(role.toLowerCase(), (set = new Set()));
    set.add(next);
  }
  const out = new Map<string, string>();
  for (const [role, set] of to) {
    const [next] = set;
    if (set.size === 1 && !next!.startsWith("@") && next!.toLowerCase() !== role)
      out.set(role, next!);
  }
  return out;
}

// ───────────────────────────── normalise, link evidence, fix ─────────────────────────────

const TIER_ALIASES: Record<string, Tier> = { "1": "Tier 1", "2": "Tier 2", "3": "Tier 3" };

interface RawLinks {
  dimension: string | null;
  listing_spec: string | null;
  backing: string[];
}

/**
 * The design prompt's own rules (skills 08, 10, 12), checked on the model's answer before code fixes anything:
 * across thousands of MCATs, a panel that broke one says so in its warnings instead of waiting to be read.
 */
export function designChecks(
  result: FilterResult,
  links: RawLinks[],
  mcat: { name: string; siblings: string[] } | null,
): string[] {
  const out: string[] = [];
  const f = result.filters;
  if (f.length > 6) out.push(`${f.length} filters returned; the limit is 6.`);
  const t1 = f.filter((x) => x.tier === "Tier 1").length;
  if (t1 < 3 || t1 > 4) out.push(`Tier 1 has ${t1} filter(s); it should have 3–4.`);
  for (const x of f.filter((x) => isExcludedIsq(x.name)))
    out.push(`"${x.name}" is a price or location filter, which the panel never has.`);
  const others = new Set((mcat?.siblings ?? []).map(norm));
  for (const x of f.filter((x) => others.has(norm(x.name))))
    out.push(`"${x.name}" is the name of another MCAT, not a filter of this one.`);
  // One attribute, one filter (skill 08 step 2).
  for (const key of ["dimension", "listing_spec"] as const) {
    const seen = new Map<string, string>();
    links.forEach((l, i) => {
      const v = l[key] ? norm(l[key]!) : "";
      if (!v || !f[i]) return;
      const first = seen.get(v);
      if (first) out.push(`"${first}" and "${f[i]!.name}" both stand for "${l[key]}".`);
      else seen.set(v, f[i]!.name);
    });
  }
  links.forEach((l, i) => {
    if (f[i] && !l.dimension && !l.listing_spec && !l.backing.length)
      out.push(
        `"${f[i]!.name}" is linked to no evidence (no dimension, listing spec, context or ranking).`,
      );
  });
  const named = (text: string) => f.some((x) => text.toLowerCase().includes(x.name.toLowerCase()));
  for (const r of (result.interaction_rules ?? []).filter((r) => !named(r)))
    out.push(`Interaction rule names no filter of this panel: "${r.slice(0, 80)}".`);
  const blockers = result.blockers ?? [];
  for (const x of f.filter(
    (x) => x.needs_new_isq && !blockers.some((b) => b.toLowerCase().includes(x.name.toLowerCase())),
  ))
    out.push(`"${x.name}" needs a new ISQ but no blocker names it.`);
  return out;
}

function normalizeResult(raw: any): { result: FilterResult; links: RawLinks[] } {
  const list: any[] = Array.isArray(raw?.filters) ? raw.filters : [];
  const links: RawLinks[] = [];
  const filters: FilterRow[] = list.map((f: any, i: number) => {
    const tierDigit = String(f?.tier ?? "").match(/[123]/)?.[0] ?? "2";
    const conf = String(f?.confidence ?? "").toLowerCase();
    links.push({
      dimension: typeof f?.dimension === "string" && f.dimension.trim() ? f.dimension.trim() : null,
      listing_spec:
        typeof f?.listing_spec === "string" && f.listing_spec.trim() ? f.listing_spec.trim() : null,
      backing: Array.isArray(f?.backing) ? f.backing.map(String) : [],
    });
    return {
      rank: Number(f?.rank) || i + 1,
      tier: TIER_ALIASES[tierDigit]!,
      name: String(f?.name ?? "").trim(),
      ui_pattern: String(f?.ui_pattern ?? "").trim(),
      values: Array.isArray(f?.values)
        ? f.values.map((v: unknown) => String(v).trim()).filter(Boolean)
        : [],
      confidence: conf.startsWith("h") ? "High" : conf.startsWith("l") ? "Low" : "Medium",
      rationale: String(f?.rationale ?? "").trim(),
      needs_new_isq: Boolean(f?.needs_new_isq),
      isq_note: f?.isq_note ? String(f.isq_note) : null,
      // "suggested_values" is no longer asked for or read: what the data lacks comes from the category
      // document (skill 15), not from the model.
    };
  });
  const result: FilterResult = {
    filters,
    interaction_rules: Array.isArray(raw?.interaction_rules)
      ? raw.interaction_rules.map(String)
      : [],
    blockers: Array.isArray(raw?.blockers) ? raw.blockers.map(String) : [],
  };
  if (raw?.category_name) result.category_name = String(raw.category_name);
  return { result, links };
}

// Letters and digits of any script: a spec or value written in Hindi has a name too.
const norm = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");

const OTHER_FLOOR_PCT = 3; // values below this share of a dimension fold into "Other" (never for Location)
const MAX_DEFAULT_OPTIONS = 8;

/** "1000-5000" style listing-price buckets in Indian format, sized to the real distribution in D. */
function priceRanges(price: PriceStats): string[] {
  const { min, p25, median, p75, max } = price;
  const cuts = [...new Set([min, p25, median, p75, max])].sort((a, b) => a - b);
  if (cuts.length < 2) return [];
  const unit = price.unit ? `/${price.unit}` : "";
  const ranges: string[] = [`Under ${formatLakh(cuts[0]!)}${unit}`];
  for (let i = 0; i < cuts.length - 1; i++)
    ranges.push(`${formatLakh(cuts[i]!)} – ${formatLakh(cuts[i + 1]!)}${unit}`);
  ranges.push(`Above ${formatLakh(cuts[cuts.length - 1]!)}${unit}`);
  return ranges;
}

/**
 * "Values" and "ui_pattern" the model no longer has to write out: both follow deterministically
 * from evidence code already holds (the dimension's own values, the listing spec's common values,
 * tier, and whether the filter is Price/Location). The model may still send "values" itself to
 * override this — e.g. to merge near-duplicates or phrase a range — see attachEvidence().
 */
function deriveOptions(
  f: FilterRow,
  dim: DimensionStats | undefined,
  spec: ListingField | undefined,
  price: PriceStats | null,
  isPrice: boolean,
  isPlace: boolean,
): { values: string[]; ui_pattern: string } {
  if (f.tier === "Tier 3") {
    return { values: (spec?.top ?? []).slice(0, 4).map(([v]) => v), ui_pattern: "display only" };
  }
  if (isPrice) {
    return {
      values: price ? priceRanges(price) : [],
      ui_pattern: "range slider with presets",
    };
  }
  if (isPlace) {
    const fromSpec = (spec?.top ?? []).map(([v]) => v);
    const fromDim = (dim?.values ?? []).map((v) => v.value);
    return {
      values: [...new Set([...fromDim, ...fromSpec])].slice(0, 10),
      ui_pattern: "location search",
    };
  }

  // Options from both sides: what buyers typed (the keyword dimension's values, by share of its demand) and
  // what sellers list (the spec's values, by share of the listings that fill it). A value only the keywords
  // name may have no listing to show; one only listings use is still a real choice. One option written two
  // ways keeps the keyword's label and the larger share; the biggest MAX_DEFAULT_OPTIONS stay, the rest
  // fold into "Other".
  const options = new Map<string, { label: string; share: number }>();
  const offer = (label: string, share: number) => {
    const k = norm(label).replace(/s$/, "");
    if (!k) return;
    // A seller's typo of an option already there is that option ("Gaurd Room" / "Guard Room"); options whose
    // numbers differ never are ("Model A1" / "Model A2").
    const same =
      options.get(k) ??
      [...options].find(
        ([o]) =>
          k.length >= 6 &&
          o[0] === k[0] &&
          o.replace(/\D/g, "") === k.replace(/\D/g, "") &&
          editDistance(o, k) <= (Math.min(o.length, k.length) >= 8 ? 2 : 1),
      )?.[1];
    if (same) same.share = Math.max(same.share, share);
    else options.set(k, { label, share });
  };
  if (dim?.values.length) {
    const demandOf = (v: (typeof dim.values)[number]) =>
      Math.max(...Object.values(v.bySource).map((b) => b?.demand ?? 0), 0);
    const total = dim.values.reduce((s, v) => s + demandOf(v), 0);
    for (const v of dim.values) offer(v.value, total > 0 ? (demandOf(v) / total) * 100 : 0);
  }
  if (spec?.filled) for (const [v, n] of spec.all ?? spec.top) offer(v, (n / spec.filled) * 100);
  const ranked = [...options.values()].sort((a, b) => b.share - a.share);
  const kept = ranked.filter((o) => o.share >= OTHER_FLOOR_PCT).slice(0, MAX_DEFAULT_OPTIONS);
  let values = kept.map((o) => o.label);
  if (kept.length < ranked.length) values = [...values, "Other"];
  const numeric = values.length > 0 && values.every((v) => /^\d+(\.\d+)?\s*[a-z%]*$/i.test(v));
  const ui_pattern =
    values.length <= 1
      ? "display only"
      : numeric
        ? "range buckets"
        : values.length <= 4
          ? "single-select"
          : "multi-select checkboxes";
  return { values, ui_pattern };
}

/**
 * Fill coverage / top-value share / fill % / sources from the evidence rows the model linked to.
 * Numbers come from code, never from the model. Falls back to matching the filter name.
 */
export function attachEvidence(
  result: FilterResult,
  links: RawLinks[],
  aggregation: Aggregation | null,
  listing: ListingProfile | null,
  demoListings = false,
  uiDesign = true,
): string[] {
  const notes: string[] = [];
  const dims = new Map((aggregation?.dimensions ?? []).map((d) => [norm(d.name), d]));
  const specs = new Map((listing?.fields ?? []).map((f) => [norm(f.key), f]));
  result.filters.forEach((f, i) => {
    const link = links[i] ?? { dimension: null, listing_spec: null, backing: [] };
    let dim = link.dimension ? dims.get(norm(link.dimension)) : undefined;
    if (link.dimension && !dim && aggregation)
      notes.push(
        `"${f.name}" pointed at a keyword dimension "${link.dimension}" that isn't in the evidence; link cleared.`,
      );
    dim ??= dims.get(norm(f.name));
    let spec = link.listing_spec ? specs.get(norm(link.listing_spec)) : undefined;
    if (link.listing_spec && !spec && listing)
      notes.push(
        `"${f.name}" pointed at a listing spec "${link.listing_spec}" that isn't in the evidence; link cleared.`,
      );
    spec ??= specs.get(norm(f.name));
    // Location filters are served by the seller-city field, whatever the filter is called.
    const isPlace = PLACE_NAME.test(`${f.name} ${link.dimension ?? ""}`);
    if (!spec && isPlace)
      spec = (listing?.fields ?? []).find((x) => /\b(city|location)\b/i.test(x.key));
    // Price comes from the listings' price field, not from a spec.
    const isPrice = PRICE_NAME.test(`${f.name} ${link.dimension ?? ""}`);

    // "values"/"ui_pattern" are no longer asked of the model (fewer output tokens, faster runs):
    // code derives them from the same evidence the model linked to. A model that still sends its
    // own non-empty values is respected as an override (e.g. a merged/renamed option list).
    // The values are always filled in; only the UI pattern belongs to "Include UI design".
    if (f.values.length === 0) {
      const derived = deriveOptions(f, dim, spec, listing?.price ?? null, isPrice, isPlace);
      f.values = derived.values;
      if (uiDesign) f.ui_pattern = derived.ui_pattern;
    }

    const sources: string[] = [];
    if (dim) {
      let best: { coverage: number; topShare: number } | null = null;
      for (const [src, st] of Object.entries(dim.bySource)) {
        if (!st) continue;
        sources.push(src);
        if (!best || st.coverage > best.coverage) best = st;
      }
      f.coverage_pct = best?.coverage ?? null;
      f.top_value_share_pct = best?.topShare ?? null;
    } else {
      f.coverage_pct = null;
      f.top_value_share_pct = null;
    }
    f.listing_fill_pct = spec ? spec.fillPct : null;
    f.linked_dimension = dim?.name ?? null;
    f.linked_listing_spec = spec?.key ?? null;
    // Low supply is kept visible, never silently dropped: make sure the rationale says so.
    if (listing && !isPrice && f.tier !== "Tier 3" && !/fill/i.test(f.rationale)) {
      const where = demoListings ? "sample listings" : "listings";
      if (!spec) f.rationale += ` (not captured in ${where} — needs an ISQ field)`;
      else if (spec.fillPct < 30)
        f.rationale += ` (only ${spec.fillPct}% of ${where} fill this — needs ISQ push)`;
    }
    if (spec) sources.push("listings");
    for (const b of link.backing) if (b === "context" || b === "ranking") sources.push(b);
    f.sources = sources;
  });
  return notes;
}

const MAX_OPTIONS = 12;
/** Filters shown in a panel, across all tiers: more than this is noise for a buyer (and for a reviewer). */
export const MAX_FILTERS = 6;
/** Always-visible filters: the 3–4 buyers shortlist with (skill 08). */
const MAX_TIER1 = 4;
/** AI-suggested ISQ values shown beside a filter's real values (see `FilterRow.ai_values`). */
const MAX_AI_VALUES = 6;

/**
 * Deterministic fixes instead of a second (full-price) model call. Returns a note per change so
 * nothing changes silently, plus warnings for what can't be fixed in code.
 */
export function fixResult(
  r: FilterResult,
  uiDesign = true,
): { fixes: string[]; warnings: string[] } {
  const fixes: string[] = [];
  const warnings: string[] = [];
  const confScore: Record<string, number> = { High: 0, Medium: 1, Low: 2 };
  const byTier = (t: Tier) => r.filters.filter((f) => f.tier === t).sort((a, b) => a.rank - b.rank);

  // Price and seller location are never ISQs (skill 15): out before the tier counts, so they take no slot.
  r.filters = r.filters.filter((f) => {
    if (!isExcludedIsq(f.name)) return true;
    fixes.push(`Removed "${f.name}": price and location are not shown as ISQs.`);
    return false;
  });

  // Duplicates (same normalised name) — keep the first.
  const seen = new Set<string>();
  r.filters = r.filters.filter((f) => {
    const k = norm(f.name);
    if (!k) {
      fixes.push("Removed a filter with no name.");
      return false;
    }
    if (seen.has(k)) {
      fixes.push(`Removed a duplicate "${f.name}".`);
      return false;
    }
    seen.add(k);
    return true;
  });

  // The options (ISQ values) are checked whether or not "Include UI design" is on; only the UI
  // pattern and interaction rules are tied to it.
  for (const f of r.filters) {
    const junk = f.values.filter((v) => v.length < 2 || /^\d+(\.\d+)?$/.test(v));
    if (junk.length) {
      f.values = f.values.filter((v) => !junk.includes(v));
      fixes.push(`"${f.name}": dropped options that aren't labels (${junk.join(", ")}).`);
    }
    const unique = [...new Map(f.values.map((v) => [v.toLowerCase(), v])).values()];
    if (unique.length !== f.values.length) f.values = unique;
    if (f.values.length > MAX_OPTIONS) {
      const hasOther = f.values.some((v) => /^other/i.test(v));
      f.values = [...f.values.filter((v) => !/^other/i.test(v)).slice(0, MAX_OPTIONS - 1), "Other"];
      fixes.push(
        `"${f.name}": kept the top ${MAX_OPTIONS - 1} options${hasOther ? "" : ' and added "Other"'}.`,
      );
    }
    if (f.tier !== "Tier 3" && f.values.length < 2) {
      f.tier = "Tier 3";
      f.ui_pattern = "display only";
      fixes.push(`"${f.name}" had fewer than 2 options, so it moved to Tier 3 (display only).`);
    }
    if (!uiDesign) f.ui_pattern = f.tier === "Tier 3" ? "display only" : "";
    else if (f.tier === "Tier 3" && !/display/i.test(f.ui_pattern)) f.ui_pattern = "display only";
    if (
      !/\d/.test(f.rationale) &&
      !/context|interview|ranking|ranked|\bCM\b|listing/i.test(f.rationale)
    )
      warnings.push(`The rationale for "${f.name}" cites no evidence.`);
  }

  // Tier 1 size: 3–4, as the design prompt asks (skill 08).
  const t1 = byTier("Tier 1");
  if (t1.length > MAX_TIER1) {
    for (const f of t1.slice(MAX_TIER1)) f.tier = "Tier 2";
    fixes.push(
      `Tier 1 had ${t1.length} filters; moved ${t1
        .slice(MAX_TIER1)
        .map((f) => `"${f.name}"`)
        .join(", ")} to Tier 2.`,
    );
  } else if (t1.length < 3) {
    const pool = byTier("Tier 2").sort(
      (a, b) => (confScore[a.confidence] ?? 1) - (confScore[b.confidence] ?? 1) || a.rank - b.rank,
    );
    const promote = pool.slice(0, 3 - t1.length);
    for (const f of promote) f.tier = "Tier 1";
    if (promote.length)
      fixes.push(
        `Tier 1 had ${t1.length} filter(s); promoted ${promote.map((f) => `"${f.name}"`).join(", ")} from Tier 2.`,
      );
  }

  // At most MAX_FILTERS in all: the best tier first, then the model's own rank within a tier.
  if (r.filters.length > MAX_FILTERS) {
    const order: Record<Tier, number> = { "Tier 1": 0, "Tier 2": 1, "Tier 3": 2 };
    const ranked = [...r.filters].sort((a, b) => order[a.tier] - order[b.tier] || a.rank - b.rank);
    const dropped = ranked.slice(MAX_FILTERS);
    const keep = new Set(ranked.slice(0, MAX_FILTERS));
    r.filters = r.filters.filter((f) => keep.has(f));
    fixes.push(
      `Kept the top ${MAX_FILTERS} of ${ranked.length} filters; left out ${dropped
        .map((f) => `"${f.name}" (${f.tier})`)
        .join(", ")}.`,
    );
  }

  // Renumber ranks 1…n per tier, keeping the model's order (promoted filters go last in Tier 1).
  for (const t of ["Tier 1", "Tier 2", "Tier 3"] as Tier[]) {
    const inTier = r.filters.filter((f) => f.tier === t);
    const original = new Map(inTier.map((f) => [f, f.rank]));
    inTier.sort((a, b) => original.get(a)! - original.get(b)!).forEach((f, i) => (f.rank = i + 1));
  }

  // Values the model suggests adding to the seller form (the red "needs a new ISQ" note): shown as AI
  // suggestions beside the real values, never mixed into them. Only for a filter that needs a new ISQ,
  // without duplicates of an existing value, at most MAX_AI_VALUES.
  for (const f of r.filters) {
    if (!f.ai_values?.length) continue;
    const have = new Set(f.values.map(norm));
    const fresh = f.needs_new_isq
      ? f.ai_values.filter((v) => !have.has(norm(v)) && have.add(norm(v)))
      : [];
    if (fresh.length) f.ai_values = fresh.slice(0, MAX_AI_VALUES);
    else delete f.ai_values;
  }

  // Every ISQ gap gets a blocker.
  r.blockers ??= [];
  for (const f of r.filters.filter((x) => x.needs_new_isq)) {
    if (!r.blockers.some((b) => b.toLowerCase().includes(f.name.toLowerCase()))) {
      r.blockers.push(
        `${f.name}: ${f.isq_note || "not captured on listings — add it to the seller form."}`,
      );
      fixes.push(`Added a blocker for "${f.name}" (needs a new ISQ).`);
    }
  }
  return { fixes, warnings };
}

// ───────────────────────────── run ─────────────────────────────

interface RunHooks {
  onStep: (id: StepId, patch: Partial<Step>) => void;
  signal?: AbortSignal;
  /**
   * Re-run from this step: model answers for this step and the ones after it are asked for again;
   * earlier steps reuse their cached answers. Default "prepare" with the cache on (a normal run).
   */
  from?: StepId;
}

const pctOf = (n: number, d: number) => (d ? `${Math.round((n / d) * 100)}%` : "–");

export async function runPipeline(
  settings: LlmSettings,
  rawInputs: PipelineInputs,
  hooks: RunHooks,
): Promise<PipelineRun> {
  const { onStep, signal } = hooks;
  // Input 3 as the category document: this MCAT's entry, used only by the select step (skill 15).
  const { inputs, doc, live, note: docNote } = withCategoryDoc(rawInputs);
  const from = hooks.from;
  // Re-running from a step asks the model afresh for that step (from "prepare": for every step).
  // Labelling and spec merging don't depend on each other; the design step is always asked afresh
  // unless the re-run starts at the check step.
  const fresh = (id: "label" | "fields") => from === id || from === "prepare";
  // Small tasks don't need reasoning; the design step gets real reasoning room (skill 08 is a
  // 7-step method applied per candidate, and a richer rationale needs room to think it through).
  const opts = (maxTokens: number, reasoning: "off" | "low" | "medium") =>
    signal ? { maxTokens, reasoning, signal } : { maxTokens, reasoning };
  let usage: Usage = {};
  let calls = 0;
  const prompts: PromptRecord[] = [];
  const warnings: string[] = docNote ? [docNote] : [];

  const started: Partial<Record<StepId, number>> = {};
  const step = (id: StepId, status: StepStatus, patch: Partial<Step> = {}) => {
    const now = performance.now();
    if (status === "running") started[id] = now;
    const ms =
      status !== "running" && started[id] !== undefined
        ? Math.round(now - started[id]!)
        : undefined;
    onStep(id, { status, ...(ms !== undefined ? { ms } : {}), ...patch });
  };

  // 1 · deterministic prep
  step("prepare", "running");
  const prep = prepare(inputs);
  const kwCount = prep.tables.reduce((s, t) => s + t.rows.length, 0);
  const numberCount = prep.units.reduce((s, u) => s + u.amounts.length, 0);
  // A run of several MCATs says this in each MCAT's notes (splitByMcat).
  if (!prep.mcat && prep.flatListings.length && prep.flatListings.length < THIN_LISTINGS)
    warnings.push(
      `Listings: only ${prep.flatListings.length} listing(s), so fill rates and common values are rough.`,
    );
  if (prep.mcat) {
    warnings.push(...prep.mcat.notes);
    const sel = prep.mcat.keywordSelection ?? [];
    for (const k of sel.filter((x) => !x.used && x.total > 0))
      warnings.push(
        `Keywords: only ${k.selected} of the ${k.total.toLocaleString()} ${SOURCE_LABEL[k.source]} keywords are about ${prep.mcat.name} (fewer than ${MIN_MCAT_KEYWORDS}), so that file was left out for it.`,
      );
    if (sel.length && !prep.tables.length)
      warnings.push(
        `No keywords are about ${prep.mcat.name}, so this panel rests on its listings, context and ranking alone; the keyword evidence (A) is absent.`,
      );
  }
  {
    const bySource = (src: string) => prep.tables.find((t) => t.source === src)?.rows.length ?? 0;
    const stats: StepStat[] = [];
    if (kwCount) {
      if (bySource("internal"))
        stats.push({ label: "internal keywords", value: bySource("internal") });
      if (bySource("serp")) stats.push({ label: "SERP keywords", value: bySource("serp") });
      stats.push(
        { label: "terms mined", value: prep.mining?.terms.length ?? 0 },
        { label: "terms for the model", value: prep.modelTerms.length },
        { label: "number terms", value: numberCount },
        { label: "unit words", value: prep.units.length },
      );
    }
    if (prep.flatListings.length)
      stats.push(
        { label: "listings", value: prep.flatListings.length },
        { label: "spec fields", value: prep.specs.length },
      );
    stats.push(
      { label: "dimension names", value: prep.dims.ranking.length + prep.dims.listing.length },
      { label: "context chars", value: inputs.context.length },
    );
    const inputLines = [
      ...(prep.mcat
        ? [
            `MCAT: ${prep.mcat.name} (siblings: ${prep.mcat.siblings.join(", ")}) · ${prep.mcat.listings} listings of its own`,
            `keywords picked for this MCAT from the common files: ${prep.mcat.keywordSelection?.length ? describeKeywordSelection(prep.mcat.keywordSelection) : "no keyword files"}`,
          ]
        : []),
      ...prep.tables.map(
        (t) =>
          `${t.source} keywords: ${t.rows.length} rows · query column "${t.queryColumn ?? "?"}" · demand "${t.demandMetric ?? "none"}" · action "${t.actionMetric ?? "none"}"${t.rateMetrics.length ? ` · rates ${t.rateMetrics.join(", ")}` : ""}`,
      ),
      `context document: ${inputs.context.length.toLocaleString()} characters`,
      `spec ranking: ${inputs.specs.trim() ? inputs.specs.trim().split(/\n/).length + " line(s)" : "none"}`,
      `listings: ${inputs.listingRows.length} row(s)${inputs.listingRows.length > LISTING_SAMPLE ? ` (${LISTING_SAMPLE} taken evenly across them)` : ""}`,
    ];
    const outputLines = [
      prep.mining ? `Core category words: ${prep.mining.coreTerms.join(", ") || "none"}` : "",
      prep.units.length
        ? `Numbers by unit word, for the model to say what each unit measures (${prep.units.length}):\n${prep.units
            .map(
              (u) =>
                `  ${u.unit || NO_UNIT}: ${u.amounts.slice(0, 8).join(", ")}${u.amounts.length > 8 ? ", …" : ""} · e.g. "${u.example}"`,
            )
            .join("\n")}`
        : "",
      prep.modelTerms.length
        ? `Terms left for the model (${prep.modelTerms.length}): ${prep.modelTerms
            .slice(0, 40)
            .map((t) => t.term)
            .join(", ")}${prep.modelTerms.length > 40 ? ", …" : ""}`
        : "",
      prep.dims.ranking.length
        ? `Dimensions from the ranking: ${prep.dims.ranking.join(", ")}`
        : "",
      prep.dims.listing.length
        ? `Dimensions from listing specs: ${prep.dims.listing
            .slice(0, 30)
            .map((d) => `${d.name} (${d.fillPct}%)`)
            .join(", ")}`
        : "",
      prep.specs.length
        ? `Spec fields detected (${prep.specs.length}):\n${prep.specs
            .slice(0, 40)
            .map((sp) => `  ${sp.spec} · filled ${sp.fillPct}% · e.g. ${sp.samples.join(", ")}`)
            .join("\n")}`
        : "",
    ].filter(Boolean);
    step("prepare", "done", {
      calls: 0,
      detail: [
        kwCount
          ? `${kwCount.toLocaleString()} keywords · ${prep.mining?.terms.length ?? 0} terms mined · ${prep.units.length} unit words`
          : "no keywords",
        prep.flatListings.length ? `${prep.flatListings.length} listings` : "",
      ]
        .filter(Boolean)
        .join(" · "),
      stats,
      input: inputLines.join("\n"),
      output: outputLines.join("\n\n"),
    });
  }

  /**
   * One model step: reuses this session's cached answer when allowed, and re-sends the prompt in
   * compact form if the provider says it's too long for the model.
   */
  const ask = async (
    id: "label" | "fields" | "design" | "select",
    title: string,
    build: (budget: PromptBudget) => ChatMessage[],
    maxTokens: number,
    reasoning: "off" | "low" | "medium",
    reuse: boolean,
    include: SkillId[] = [],
    /** Judges what is given: the same input should give the same answer. */
    cold = id === "label" || id === "fields",
  ) => {
    let compact = false;
    const out = await withBudget(
      async (budget) => {
        const messages = build(budget);
        onStep(id, { input: messagesText(messages) });
        const key = cacheKey(settings, messages);
        const hit = reuse ? stageCache.get(key) : undefined;
        if (hit !== undefined) return { data: hit, cached: true, usage: {} as Usage, messages };
        // Labelling and merging sort what is given rather than write anything new: the same input should
        // give the same answer, so they run cold.
        const temperature = cold ? { temperature: 0 } : {};
        const res = await chatJson<unknown>(settings, messages, {
          ...opts(maxTokens, reasoning),
          ...temperature,
        });
        usage = addUsage(usage, res.usage);
        calls++;
        remember(key, res.data);
        return { data: res.data, cached: false, usage: res.usage, messages };
      },
      () => {
        compact = true;
        warnings.push(COMPACT_NOTE(STEP_NAME[id]));
      },
    );
    prompts.push({
      id,
      stage: id,
      ...(include.length ? { include } : {}),
      title,
      messages: out.messages,
    });
    return { ...out, compact };
  };
  const compactTag = (c: boolean) => (c ? " · compact prompt" : "");

  // 2 + 3 · labelling and spec-name merging run in parallel
  const labelTask = async (): Promise<{ labels: TermLabel[]; category: string | null }> => {
    const mining = prep.mining;
    if (!mining || (prep.modelTerms.length === 0 && prep.units.length === 0)) {
      step("label", "skipped", {
        calls: 0,
        detail: mining ? "no terms to label" : "no keyword data",
        split: labelSplit(mining, []),
      });
      return { labels: [], category: null };
    }
    const known = new Set(prep.modelTerms.map((t) => t.term));
    // The terms the model labelled, and every number term of the units it named.
    const labelsOf = (data: unknown) => {
      const words = parseLabels(data, known);
      const units = parseUnits(data, prep.units);
      return { words, units, labels: [...words, ...numberLabels(mining, units)] };
    };
    step("label", "running");
    try {
      const include = MCAT_SKILLS.label && prep.mcat ? MCAT_SKILLS.label : [];
      const maxTokens = Math.min(2500, 400 + prep.modelTerms.length * 10 + prep.units.length * 25);
      let attempt = await ask(
        "label",
        "1 · Label keyword terms",
        (b) => labelMessages(prep, b),
        maxTokens,
        "off",
        !fresh("label"),
        include,
      );
      let got = labelsOf(attempt.data);
      let stepUsage = attempt.usage;
      let calls = attempt.cached ? 0 : 1;
      let retried = false;
      // An empty answer for a list this long is a failure, not a verdict: never keep it for reuse,
      // and ask once more with a firmer instruction.
      if (!got.labels.length && prep.modelTerms.length >= EMPTY_LABEL_MIN_TERMS) {
        stageCache.delete(cacheKey(settings, attempt.messages));
        retried = true;
        attempt = await ask(
          "label",
          "1 · Label keyword terms (second try)",
          (b) => labelMessages(prep, b, LABEL_RETRY_NOTE),
          maxTokens,
          "off",
          false,
          include,
        );
        stepUsage = addUsage(stepUsage, attempt.usage);
        calls += 1;
        got = labelsOf(attempt.data);
        if (!got.labels.length) stageCache.delete(cacheKey(settings, attempt.messages));
      }
      const { data, compact } = attempt;
      const { labels, words, units } = got;
      const cached = attempt.cached && !retried;
      const none = labels.length === 0 && prep.modelTerms.length >= EMPTY_LABEL_MIN_TERMS;
      if (none)
        warnings.push(
          `Term labelling: the model labelled none of the ${prep.modelTerms.length} keyword terms${retried ? ", even when asked a second time" : ""}, so no keyword demand could be grouped and the keyword evidence is missing. Open "See the working" on that step to read its reply.`,
        );
      else if (retried)
        warnings.push("Term labelling: the first answer labelled nothing; the second try worked.");
      const dims = new Set(labels.map((l) => l.dimension));
      const category = (data as any)?.category_name;
      step("label", none ? "error" : "done", {
        calls,
        cached,
        usage: stepUsage,
        detail: `${words.length} of ${prep.modelTerms.length} terms labelled · ${units.size} of ${prep.units.length} unit words${none ? " · the model labelled none" : ""}${retried && !none ? " · second try" : ""}${cached ? " · reused (no cost)" : ""}${compactTag(compact)}`,
        stats: [
          { label: "terms sent", value: prep.modelTerms.length },
          { label: "labelled", value: words.length },
          { label: "left unlabelled", value: prep.modelTerms.length - words.length },
          { label: "labelled share", value: pctOf(words.length, prep.modelTerms.length) },
          { label: "unit words sent", value: prep.units.length },
          { label: "unit words labelled", value: units.size },
          { label: "dimensions used", value: dims.size },
          ...(typeof category === "string" && category
            ? [{ label: "category", value: category }]
            : []),
        ],
        split: labelSplit(mining, labels),
        output: [
          JSON.stringify(data, null, 2),
          unlabelledReport(mining, prep.modelTerms, prep.units, labels),
        ]
          .filter(Boolean)
          .join("\n\n"),
      });
      return {
        labels,
        category: typeof category === "string" ? category : null,
      };
    } catch (err) {
      if ((err as Error).name === "AbortError") throw err;
      warnings.push(
        `Term labelling failed (${(err as Error).message}); no keyword terms were labelled, so the keyword evidence is missing.`,
      );
      step("label", "error", {
        detail: "no terms labelled",
        split: labelSplit(mining, []),
        output: [(err as Error).message, unlabelledReport(mining, prep.modelTerms, prep.units, [])]
          .filter(Boolean)
          .join("\n\n"),
      });
      return { labels: [], category: null };
    }
  };

  const profileStats = (profile: ListingProfile): StepStat[] => [
    { label: "specs kept", value: profile.fields.length },
    {
      label: "filled on ≥ 50%",
      value: profile.fields.filter((f) => f.fillPct >= 50).length,
    },
    { label: "priced listings", value: profile.price?.n ?? 0 },
  ];
  const profileText = (profile: ListingProfile) =>
    `Listing spec profile (${profile.count} listings):\n${profile.fields
      .slice(0, 40)
      .map(
        (f) =>
          `  ${f.key} · filled ${f.fillPct}% · ${f.distinct} values · ${f.top
            .slice(0, 5)
            .map(([v]) => v)
            .join(", ")}`,
      )
      .join("\n")}`;

  // The listing spec names after the merge (step 3); the keyword labels (step 2) are renamed the same way.
  let specMap = prep.fieldMap;
  const fieldTask = async (): Promise<ListingProfile | null> => {
    if (prep.flatListings.length === 0) {
      step("fields", "skipped", { calls: 0, detail: "no listings" });
      return null;
    }
    if (!needsFieldCall(prep)) {
      const profile = profileListings(prep.flatListings, prep.fieldMap);
      step("fields", "skipped", {
        calls: 0,
        detail: "mapped by code",
        stats: profileStats(profile),
        output: profileText(profile),
      });
      return profile;
    }
    step("fields", "running");
    try {
      const {
        data,
        cached,
        usage: stepUsage,
        compact,
      } = await ask(
        "fields",
        "2 · Merge listing spec names",
        (b) => fieldMessages(prep, b),
        1000,
        "off",
        !fresh("fields"),
      );
      const { map, changes } = applySpecMerges(prep.fieldMap, data, prep.flatListings);
      specMap = map;
      const profile = profileListings(prep.flatListings, map);
      step("fields", "done", {
        calls: cached ? 0 : 1,
        cached,
        usage: stepUsage,
        detail: `${profile.fields.length} specs · ${changes} field(s) merged or dropped${cached ? " · reused (no cost)" : ""}${compactTag(compact)}`,
        stats: [
          { label: "spec names sent", value: prep.specs.length },
          { label: "merged or dropped", value: changes },
          ...profileStats(profile),
        ],
        output: `${JSON.stringify(data, null, 2)}\n\n${profileText(profile)}`,
      });
      return profile;
    } catch (err) {
      if ((err as Error).name === "AbortError") throw err;
      warnings.push(
        `Spec-name merging failed (${(err as Error).message}); the code-only field mapping was used.`,
      );
      step("fields", "error", { detail: "used code mapping", output: (err as Error).message });
      return profileListings(prep.flatListings, prep.fieldMap);
    }
  };

  const [labelled, listing] = await Promise.all([labelTask(), fieldTask()]);
  const { category } = labelled;
  // Step 2 named its dimensions after the listing specs as they were before step 3 merged them: a dimension
  // whose spec was renamed ("Scooter Brand" → "Brand") takes the new name, so demand and fill rate stay joined.
  const renames = specRenames(prep.fieldMap, specMap);
  const labels = renames.size
    ? labelled.labels.map((l) => ({
        ...l,
        dimension: renames.get(l.dimension.toLowerCase()) ?? l.dimension,
      }))
    : labelled.labels;
  const aggregation = labels.length ? aggregate(prep.tables, labels) : null;
  const evidence: Evidence = {
    category,
    tables: prep.tables,
    mining: prep.mining,
    labels,
    aggregation,
    listing,
  };

  // 4 · design
  const uiDesign = inputs.uiDesign !== false;
  const designMessages = (budget: PromptBudget): ChatMessage[] => [
    { role: "system", content: designSystemFor(uiDesign, Boolean(prep.mcat)) },
    {
      role: "user",
      content: buildDesignUser({
        category,
        tables: prep.tables,
        mining: prep.mining,
        aggregation,
        context: inputs.context,
        specs: inputs.specs,
        listing,
        demoListings: Boolean(inputs.demoListings),
        uiDesign,
        budget,
        mcat: prep.mcat,
      }),
    },
  ];
  step("design", "running");
  // The design answer is only reused when re-running from the check step.
  const {
    data: designData,
    cached: designCached,
    usage: designUsage,
    compact: designCompact,
  } = await ask(
    "design",
    "3 · Master prompt — design the filter panel",
    designMessages,
    // No model-authored options/UI pattern (skill 09) frees up room that goes toward reasoning
    // depth instead: richer, multi-part rationale and more specific interaction rules (skill 10)
    // read better than a terse answer, so this is sized generously rather than minimised.
    uiDesign ? 3200 : 2200,
    "medium",
    from === "check" || from === "select",
    MCAT_SKILLS.design && prep.mcat ? MCAT_SKILLS.design : [],
  );
  const { result, links } = normalizeResult(designData);
  if (result.filters.length === 0) {
    step("design", "error", {
      detail: "no filters returned",
      output: JSON.stringify(designData, null, 2),
    });
    throw new Error("The model returned no filters. Try again or pick another model.");
  }
  const tierN = (t: Tier) => result.filters.filter((f) => f.tier === t).length;
  const breaks = designChecks(result, links, prep.mcat);
  warnings.push(...breaks.map((b) => `Design check: ${b}`));
  step("design", "done", {
    calls: designCached ? 0 : 1,
    cached: designCached,
    usage: designUsage,
    detail: `${result.filters.length} filters proposed${breaks.length ? ` · ${breaks.length} rule break(s)` : ""}${designCached ? " · reused (no cost)" : ""}${compactTag(designCompact)}`,
    stats: [
      { label: "filters", value: result.filters.length },
      { label: "rule breaks", value: breaks.length },
      { label: "Tier 1", value: tierN("Tier 1") },
      { label: "Tier 2", value: tierN("Tier 2") },
      { label: "Tier 3", value: tierN("Tier 3") },
      { label: "linked to a dimension", value: links.filter((l) => l.dimension).length },
      { label: "linked to a listing spec", value: links.filter((l) => l.listing_spec).length },
      { label: "evidence tables sent", value: aggregation?.dimensions.length ?? 0 },
    ],
    output: JSON.stringify(designData, null, 2),
  });

  // 5 · link evidence and fix in code (no second model call)
  step("check", "running");
  const linkNotes = attachEvidence(
    result,
    links,
    aggregation,
    listing,
    inputs.demoListings,
    inputs.uiDesign !== false,
  );
  const { fixes, warnings: left } = fixResult(result, inputs.uiDesign !== false);
  if (inputs.uiDesign === false) result.interaction_rules = [];
  // After the fixes, so the confidence matches the options that are actually shown. Stored on the
  // filter, so a saved result keeps it without the evidence.
  for (const f of result.filters) {
    const vc = valueConfidence(f, evidence);
    if (vc?.length) f.value_confidence = vc;
  }
  warnings.push(...fixes.map((f) => `Auto-fixed: ${f}`), ...linkNotes, ...left);
  step("check", "done", {
    calls: 0,
    detail: fixes.length ? `${fixes.length} auto-fix(es)` : "all checks passed",
    stats: [
      { label: "auto-fixes", value: fixes.length },
      { label: "evidence notes", value: linkNotes.length },
      { label: "open warnings", value: left.length },
      {
        label: "with coverage",
        value: result.filters.filter((f) => f.coverage_pct != null).length,
      },
      {
        label: "with fill rate",
        value: result.filters.filter((f) => f.listing_fill_pct != null).length,
      },
      { label: "needs new ISQ", value: result.filters.filter((f) => f.needs_new_isq).length },
    ],
    input: `${result.filters.length} filters from the design step, with ${links.length} evidence link(s).`,
    output:
      [
        fixes.length
          ? `Auto-fixes:\n${fixes.map((f) => `  • ${f}`).join("\n")}`
          : "No fixes needed.",
        linkNotes.length ? `Evidence notes:\n${linkNotes.map((f) => `  • ${f}`).join("\n")}` : "",
        left.length ? `Still open:\n${left.map((f) => `  • ${f}`).join("\n")}` : "",
      ]
        .filter(Boolean)
        .join("\n\n") +
      `\n\nFinal filters:\n${result.filters
        .map(
          (f) =>
            `  ${f.tier} #${f.rank} ${f.name}${f.coverage_pct != null ? ` · coverage ${f.coverage_pct}%` : ""}${f.listing_fill_pct != null ? ` · filled ${f.listing_fill_pct}%` : ""}`,
        )
        .join("\n")}`,
  });

  // 6 · select the ISQs and values that are shown (skill 15): measurements cleaned to one unit, duplicates
  // removed, thin ISQs topped up, High / Medium values only, then the tier rules and a check of all of it.
  // One small call pairs the ISQs that need it with the category document. The bounds step is switched off.
  step("select", "running");
  {
    const mcatName = prep.mcat?.name ?? doc?.name ?? result.category_name ?? "";
    // Reuse the cached answers unless this step or an earlier one it depends on is being run again.
    const reuse = from !== "select" && from !== "prepare";
    let stepCalls = 0;
    let stepUsage: Usage = {};

    // Misspelt values first ("Satan" is "Satin", skill 16), so the pairing below sees them put right.
    const suspects = spellingSuspects(result.filters);
    let spelling: Respellings = new Map();
    if (suspects.length) {
      try {
        const out = await ask(
          "select",
          "4 · Look-alike values — which are misspellings",
          () => [
            { role: "system", content: SPELLING_SYSTEM },
            { role: "user", content: buildSpellingUser(mcatName, suspects) },
          ],
          Math.min(1500, 200 + suspects.length * 40),
          "off",
          reuse,
        );
        spelling = parseRespellings(out.data, suspects);
        stepUsage = addUsage(stepUsage, out.usage);
        stepCalls += out.cached ? 0 : 1;
      } catch (err) {
        if ((err as Error).name === "AbortError") throw err;
        warnings.push(
          `Misspelt values: the check failed (${(err as Error).message}), so ${suspects.length} look-alike pair(s) were left as they are.`,
        );
      }
    }
    const respelt: string[] = [];
    for (const [i, map] of spelling) {
      const f = result.filters[i]!;
      f.values = f.values.map((v) => respell(v, map));
      respelt.push(`"${f.name}": ${[...map].map(([a, b]) => `${a} → ${b}`).join(", ")}`);
    }

    // A Tier 2 or 3 ISQ with 2 values in the spec audit and on 2+ products each goes to Tier 1, before the pairing below.
    const uiDesign = inputs.uiDesign !== false;
    const moved = promoteBacked(result.filters, evidence, doc, spelling, uiDesign);

    const need = doc?.isqs.length ? isqsNeedingDoc(result.filters) : [];
    // Measurements are paired with the document in code: by name, or a figure by its unit ("cc"); only the rest
    // (text ISQs) need the model.
    const unitOf = (f: FilterRow) => figureUnitOf(f, evidence);
    const sure = doc ? measurementPairs(need, doc, unitOf) : new Map();
    const toAsk = need.filter((f) => !sure.has(f));
    let data: unknown = null;
    let cached = false;
    let compact = false;
    let failedCall = "";
    if (doc && toAsk.length) {
      try {
        const out = await ask(
          "select",
          "4 · Category document — pair ISQs and values",
          () => [
            { role: "system", content: DOC_MATCH_SYSTEM },
            { role: "user", content: buildDocMatchUser(prep.mcat?.name ?? doc.name, toAsk, doc) },
          ],
          Math.min(1800, 300 + toAsk.length * 150),
          "off",
          reuse,
        );
        ({ data, cached, compact } = out);
        stepUsage = addUsage(stepUsage, out.usage);
        stepCalls += cached ? 0 : 1;
      } catch (err) {
        if ((err as Error).name === "AbortError") throw err;
        // Code still pairs identical names and values, so the step isn't lost.
        failedCall = (err as Error).message;
        warnings.push(
          `Category document: the pairing call failed (${failedCall}); only names and values that are the same in both were paired.`,
        );
      }
    }
    const pairs = doc ? parseDocPairs(data, need, doc, unitOf) : [];
    const report = selectIsqs(result.filters, evidence, pairs, prep.dims.ranking, live, {
      mcat: mcatName,
      mcatId: prep.mcat?.id || doc?.id || undefined,
      doc,
      spelling,
      brands: doc?.brands,
    });
    report.notes.unshift(...moved);

    // The lists of numbers, doors and temperatures are written by the model (skill 18); code checks each one.
    const lists = listQuestions(result.filters, evidence);
    if (lists.length) {
      try {
        const good: ValueList[] = [];
        let left = lists;
        let problems: string[] = [];
        for (let turn = 0; turn < 3 && left.length; turn++) {
          const asked = left;
          const again = problems.length
            ? `\n\nYour last answer broke these rules. Answer again for the attributes above:\n${problems.map((x) => `- ${x}`).join("\n")}`
            : "";
          const out = await ask(
            "select",
            "4 · Numeric ISQs — write their value lists",
            () => [
              { role: "system", content: VALUE_LISTS_SYSTEM },
              {
                role: "user",
                content: buildValueListsUser(mcatName, asked, live, doc) + again,
              },
            ],
            2500,
            "off",
            reuse,
            [],
            true,
          );
          stepUsage = addUsage(stepUsage, out.usage);
          stepCalls += out.cached ? 0 : 1;
          const answer = parseLists(out.data, asked) ?? [];
          problems = [];
          left = [];
          for (const q of asked) {
            const given = answer.filter((l) => l.filter === q.filter);
            const mine = turn === 2 ? given.map(settled) : given;
            const wrong = mine.length
              ? mine.flatMap((l) => problemsOf(l, q, live, doc, turn === 2))
              : [`"${q.filter.name}": no answer.`];
            if (wrong.length) {
              problems.push(...wrong);
              left.push(q);
            } else good.push(...(turn === 2 ? mine.map((l) => completed(l, q)) : mine));
          }
        }
        good.push(...left.flatMap((q) => hiddenList(q.filter)));
        report.notes.push(
          ...applyLists(result.filters, good, lists, evidence.listing).map(
            (x) => `AI value list: ${x}`,
          ),
        );
        report.notes.push(...topUp(result.filters, evidence, live, doc, mcatName));
        warnings.push(...problems.map((x) => `AI value list not used: ${x}`));
        report.selected = result.filters.filter((f) => f.selected).length;
        report.total = result.filters.length;
        report.failed = checkSelection(result.filters);
      } catch (err) {
        if ((err as Error).name === "AbortError") throw err;
        warnings.push(
          `AI value lists: the call failed (${(err as Error).message}), so the values are as code picked them.`,
        );
      }
    }

    // Last, the numbers themselves (skill 17): the model names those that make no sense, code removes them.
    const questions = numberQuestions(result.filters);
    if (questions.length) {
      try {
        const out = await ask(
          "select",
          "4 · Numeric values — which make no sense",
          () => [
            { role: "system", content: NUMBER_CHECK_SYSTEM },
            { role: "user", content: buildNumberCheckUser(mcatName, questions) },
          ],
          900,
          "off",
          reuse,
          [],
          true,
        );
        stepUsage = addUsage(stepUsage, out.usage);
        stepCalls += out.cached ? 0 : 1;
        const checked = applyNumberCheck(parseNumberCheck(out.data, questions));
        report.notes.push(...checked.notes.map((x) => `AI number check: ${x}`));
        warnings.push(...checked.warnings.map((x) => `AI number check: ${x}`));
        if (checked.notes.length) report.failed = checkSelection(result.filters);
      } catch (err) {
        if ((err as Error).name === "AbortError") throw err;
        warnings.push(
          `AI number check: the call failed (${(err as Error).message}), so no number was removed.`,
        );
      }
    }

    // Then the words (skill 19): values that are one choice, that don't belong.
    const wordy = wordQuestions(result.filters);
    if (wordy.length) {
      try {
        const out = await ask(
          "select",
          "4 · Word values — one choice each",
          () => [
            { role: "system", content: WORD_VALUES_SYSTEM },
            { role: "user", content: buildWordValuesUser(mcatName, wordy) },
          ],
          900,
          "off",
          reuse,
          [],
          true,
        );
        stepUsage = addUsage(stepUsage, out.usage);
        stepCalls += out.cached ? 0 : 1;
        const cleaned = applyWordValues(out.data, wordy, evidence.listing, mcatName);
        report.notes.push(...cleaned.notes.map((x) => `AI word check: ${x}`));
        warnings.push(...cleaned.warnings.map((x) => `AI word check: ${x}`));
      } catch (err) {
        if ((err as Error).name === "AbortError") throw err;
        warnings.push(
          `AI word check: the call failed (${(err as Error).message}), so no word value was changed.`,
        );
      }
    }
    // The lists are final: every value's keyword share is counted from the searches themselves.
    report.notes.push(...countSearches(result.filters, evidence));
    // Last of all, on the final counts: which values are High, and which ISQs help no buyer choose.
    report.notes.push(
      ...applyShowRules(result.filters, { products: evidence.listing?.count ?? 0, live }),
    );
    report.selected = result.filters.filter((f) => f.selected).length;
    report.failed = checkSelection(result.filters);
    warnings.push(...report.warnings, ...report.failed.map((x) => `Check failed: ${x}`));
    const shown = result.filters.filter((f) => f.selected);
    step("select", report.failed.length ? "error" : "done", {
      calls: stepCalls,
      cached,
      usage: stepUsage,
      detail: `${report.selected} of ${report.total} ISQs shown · ${shown.reduce((n, f) => n + (f.selected_values?.length ?? 0), 0)} values${doc ? ` · category document used on ${report.usedDoc}` : " · no category document for this MCAT"}${report.failed.length ? ` · ${report.failed.length} check(s) failed` : " · all checks passed"}${failedCall ? " · pairing call failed" : ""}${cached ? " · reused (no cost)" : ""}${compactTag(compact)}`,
      stats: [
        { label: "ISQs shown", value: report.selected },
        { label: "not shown", value: report.total - report.selected },
        { label: "moved to Tier 1", value: moved.length },
        {
          label: "values shown",
          value: shown.reduce((n, f) => n + (f.selected_values?.length ?? 0), 0),
        },
        { label: "measurements paired by code", value: sure.size },
        { label: "sent to the model for pairing", value: toAsk.length },
        { label: "paired with the document", value: pairs.length },
        { label: "used the document", value: report.usedDoc },
        { label: "checks failed", value: report.failed.length },
      ],
      input: doc
        ? `Category document for ${doc.name || "this MCAT"} (${doc.isqs.length} ISQs):\n${doc.isqs.map((q) => `  ${q.name}: ${q.values.join(" | ")}`).join("\n")}`
        : (docNote ?? "No category document in input 3 for this MCAT."),
      output: [
        `Shown:\n${shown.map((f) => `  ${f.tier} · ${f.confidence} · ${f.name}${f.unit ? ` [${f.unit}]` : ""}: ${(f.selected_values ?? []).map((v) => `${v} (${f.value_confidence?.find((c) => c.value === v)?.level[0] ?? "-"})`).join(", ")}`).join("\n") || "  (none)"}`,
        `Not shown:\n${
          result.filters
            .filter((f) => !f.selected)
            .map((f) => `  ${f.tier} · ${f.confidence} · ${f.name} — ${f.select_note ?? ""}`)
            .join("\n") || "  (none)"
        }`,
        pairs.length
          ? `Paired with the category document:\n${pairs.map((p) => `  ${p.filter.name} ↔ ${p.isq.name}`).join("\n")}`
          : "",
        suspects.length
          ? `Look-alike words asked about: ${suspects.map((s) => `${s.a} / ${s.b}`).join(", ")}\nMisspelt: ${respelt.join("; ") || "none"}`
          : "",
        report.notes.length
          ? `What was changed:\n${report.notes.map((x) => `  • ${x}`).join("\n")}`
          : "",
        report.failed.length
          ? `Check failed:\n${report.failed.map((x) => `  • ${x}`).join("\n")}`
          : "Check: every rule holds.",
        data ? JSON.stringify(data, null, 2) : failedCall,
      ]
        .filter(Boolean)
        .join("\n\n"),
    });
  }

  // A multi-MCAT run is named after its MCAT, not after whatever the model made of the shared keywords.
  if (prep.mcat) {
    result.category_name = prep.mcat.name;
    result.mcat_name = prep.mcat.name;
    if (prep.mcat.id) result.mcat_id = prep.mcat.id;
    if (prep.mcat.pmcat) result.pmcat = prep.mcat.pmcat;
    if (prep.mcat.subcat?.id) result.subcat_id = prep.mcat.subcat.id;
    if (prep.mcat.subcat?.name) result.subcat_name = prep.mcat.subcat.name;
  } else {
    if (!result.category_name && category) result.category_name = category;
    // A single-MCAT run still says which MCAT it is, when the product file or a spec audit names one.
    Object.assign(
      result,
      withMcatIdentity(result, mcatIdentity(inputs.listingRows, inputs.context)),
    );
  }
  result.total_keywords_analyzed = kwCount;
  markInputs(result, {
    evidence,
    doc,
    live,
    selection: prep.mcat?.keywordSelection,
    products: listing?.count ?? prep.flatListings.length,
  });
  return { result, evidence, warnings, usage, calls, prompts };
}

// ───────────────────────────── cost estimate ─────────────────────────────

export interface RunEstimate {
  calls: number;
  inputTokens: number;
  outputTokens: number;
}

/**
 * Tokens a run will use with the current inputs: prompt sizes from the real prompts (≈ 4 chars/token),
 * output from how much each step writes back (grouped labels, merges, ~120 tokens per filter).
 */
export function estimateRun(prompts: PromptRecord[]): RunEstimate {
  let inputTokens = 0;
  let outputTokens = 0;
  for (const p of prompts) {
    const chars = p.messages.reduce((n, m) => n + m.content.length, 0);
    inputTokens += Math.ceil(chars / 4);
    const userLines = (p.messages[1]?.content.match(/\n/g) ?? []).length;
    if (p.id === "label") outputTokens += 60 + userLines * 7;
    else if (p.id === "fields") outputTokens += 40 + userLines * 4;
    else if (p.id === "design")
      // No model-authored options/UI pattern (skill 09), but rationale is now 2-3 sentences with
      // three required parts, interaction_rules are more detailed, and the model has room for a
      // brief reasoning pass per candidate (skill 08) — sized for that, not for minimum output.
      outputTokens += p.messages[1]?.content.includes("UI DESIGN IS SWITCHED OFF") ? 1400 : 2200;
  }
  // The pairing prompt is a placeholder before the run: its real message also lists the ISQs that need the
  // category document with their values, and the answer is one short pair per ISQ.
  if (prompts.some((p) => p.id === "select")) {
    inputTokens += 400;
    outputTokens += 350;
  }
  // The design step's evidence grows once step 1's labels are added.
  if (prompts.some((p) => p.id === "label")) inputTokens += 600;
  return { calls: prompts.length, inputTokens, outputTokens };
}
