import { createFileRoute } from "@tanstack/react-router";
import { useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { InputPanel } from "@/components/InputPanel";
import { McatContextLoader } from "@/components/McatContextLoader";
import { McatInputsFetcher } from "@/components/McatInputsFetcher";
import {
  SOURCE_LABEL,
  describeKeywordTable,
  capRows,
  fileToRows,
  flattenListing,
  heuristicFieldMap,
  specSummary,
  textToRows,
  toKeywordTable,
  type Row,
} from "@/lib/data";
import { ModelPicker } from "@/components/ModelPicker";
import {
  DEFAULT_BASE_URLS,
  INITIAL_STEPS,
  MODEL_PRESETS,
  fetchGatewayModels,
  fetchKeyBalance,
  type KeyBalance,
  RUN_BUDGET_INR,
  type ModelPreset,
  USD_TO_INR,
  chat,
  EST_RUN_TOKENS,
  estimateRun,
  previewPrompts,
  runCostInr,
  runPipeline,
  type FilterRow,
  type LlmSettings,
  type PipelineInputs,
  type PipelineRun,
  type PromptRecord,
  type Provider,
  type Step,
  type StepId,
} from "@/lib/filter-gen";
import { SKILLS, stageSkills } from "@/skills";
import { StepCards, type StepView } from "@/components/StepCards";
import { isHiddenMcat, McatNav, McatPanel, McatPlan, type McatState } from "@/components/McatPanel";
import {
  describeKeywordSelection,
  mcatIdentity,
  selectMcatKeywords,
  splitByMcat,
  withMcatIdentity,
  type McatSlice,
} from "@/lib/mcats";
import { runMcats } from "@/lib/run-mcats";
import { useMcatPlan } from "@/lib/use-mcat-plan";
import { SearchPreview } from "@/components/SearchPreview";
import { FilterTable } from "@/components/FilterTable";
import { Similarity } from "@/components/ContextCompare";
import { resultHasDesign, type ContextComparison } from "@/lib/compare";
import {
  addShared,
  listShared,
  removeShared,
  sharedStorageEnabled,
  withoutRows,
  type Stored,
} from "@/lib/saved-store";
import publishedResults from "@/data/published-results.json";
import {
  downloadMcatWorkbook,
  downloadWorkbook,
  isqJson,
  selectedIsqJson,
  type McatResult,
} from "@/lib/export-xlsx";
import { buildFullMarkdown, buildMarkdown, slugify, type InputBundle } from "@/lib/export";

// Read from the gitignored .env.local so the key never lands in the repo (which syncs to Lovable).
const SAVED_GATEWAY_KEY: string = import.meta.env["VITE_GATEWAY_KEY_ABHIJAY"] ?? "";

export const Route = createFileRoute("/")({
  head: () => ({
    meta: [
      { title: "Search Filter Generator — turn keyword data into filter specs" },
      {
        name: "description",
        content:
          "Drop or paste keyword, context and listing data and get a tiered, evidence-backed set of search page filters, powered by your own OpenRouter or LiteLLM key.",
      },
      { property: "og:title", content: "Search Filter Generator" },
      {
        property: "og:description",
        content:
          "Turn SERP keywords, internal search data and category research into a ranked, tiered set of recommended search filters.",
      },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary_large_image" },
    ],
  }),
  component: Index,
});

type Status = { kind: "ok" | "error" | "busy"; message: string } | null;

/** MCATs generated at once in a multi-MCAT run (each already runs its labelling and spec merge in parallel). */
const MCAT_CONCURRENCY = 2;

const STORAGE_KEY = "filter-gen-settings";

const SAVED_KEY = "filter-gen-saved";

type Tab = "table" | "preview" | "evidence" | "raw";
type Device = "desktop" | "mobile";

interface SavedRun {
  id: string;
  name: string;
  savedAt: string;
  model: string;
  result: PipelineRun["result"];
  inputs: InputBundle;
  tab?: Tab;
  device?: Device;
  /** Set when a category context was given: the same run without it, and how alike they are. */
  withoutResult?: PipelineRun["result"];
  comparison?: ContextComparison;
  /** What else the run produced, so a reopened result shows the same warnings, cost and step results. */
  warnings?: string[];
  usage?: PipelineRun["usage"];
  calls?: number;
  steps?: Step[];
  /**
   * A subcategory saved as one entry: every MCAT's result, in the order they were run. `result` above is
   * then the first MCAT's, and `inputs` is the whole run's inputs, kept once.
   */
  subcat_id?: string;
  subcat_name?: string;
  mcats?: SavedMcat[];
}

/** One MCAT inside a saved subcategory: what its run produced. */
interface SavedMcat {
  name: string;
  result: PipelineRun["result"];
  warnings?: string[];
  usage?: PipelineRun["usage"];
  calls?: number;
  steps?: Step[];
}

/** Longest step output kept in a saved run (the design step's reply is already in `result`). */
const SAVED_STEP_OUTPUT_CHARS = 4000;
const SAVED_MCAT_STEP_OUTPUT_CHARS = 1000;

/** A finished step for saving: no prompt text (it's rebuilt from the inputs) and a capped output. */
function stepsForSave(steps: StepView[], maxOutput = SAVED_STEP_OUTPUT_CHARS): Step[] {
  return steps.map(({ startedAt: _startedAt, input: _input, output, ...rest }) => ({
    ...rest,
    ...(output
      ? {
          output:
            output.length > maxOutput
              ? `${output.slice(0, maxOutput)}\n[… cut to keep the saved run small]`
              : output,
        }
      : {}),
  }));
}

const EMPTY_BUNDLE: InputBundle = { serp: "", internal: "", context: "", specs: "", products: "" };

/** Results published with the site (src/data/published-results.json): everyone sees them, none can be deleted. */
const PUBLISHED = publishedResults as unknown as SavedRun[];

function rowsFromBundle(json: string): Row[] | null {
  if (!json) return null;
  try {
    const parsed = JSON.parse(json);
    return Array.isArray(parsed) ? (parsed as Row[]) : null;
  } catch {
    return null;
  }
}

/**
 * Gives results their MCAT's id and name, read from a run's inputs (the product file's MCAT tags, or a
 * spec audit in the context), for runs that didn't keep them: saved before the id was recorded, or
 * single-category runs from before. The product file is parsed once, on the first result that needs it.
 */
function identifier(inputs: InputBundle | undefined) {
  let rows: Row[] | null = null;
  return (result: PipelineRun["result"], name?: string): PipelineRun["result"] => {
    if (result.mcat_id || !inputs) return result;
    rows ??= rowsFromBundle(inputs.products) ?? [];
    return withMcatIdentity(result, mcatIdentity(rows, inputs.context, name));
  };
}

/** A saved run as MCAT results (one, or one per MCAT of a saved subcategory), each with its MCAT id. */
function savedItems(entry: SavedRun): McatResult[] {
  const id = identifier(entry.inputs);
  return entry.mcats?.length
    ? entry.mcats.map((m) => ({ name: m.name, result: id(m.result, m.name) }))
    : [{ name: entry.name, result: id(entry.result) }];
}

/** "isq-confidence-portable-cabin-135712.xlsx", or "isq-confidence-subcat-729-5-mcats.csv" for several. */
function isqFileName(items: McatResult[], ext: string) {
  const one = items.length === 1 ? items[0]! : null;
  const subcat = items[0]?.result.subcat_id;
  const base = one
    ? `${slugify(one.result.mcat_name || one.name || one.result.category_name || "category")}${one.result.mcat_id ? `-${one.result.mcat_id}` : ""}`
    : `${subcat ? `subcat-${subcat}-` : ""}${items.length}-mcats`;
  return `isq-confidence-${base}.${ext}`;
}

/** Every MCAT with its ISQs and their values, each with its confidence and the MCAT id and name, as JSON. */
function downloadIsqs(items: McatResult[]) {
  if (!items.length) return;
  download(isqFileName(items, "json"), "application/json", isqJson(items));
}

/** Only the ISQs and values the select step shows (skill 15), compact: id, name, ISQs, values, confidence letters. */
function downloadSelectedIsqs(items: McatResult[]) {
  if (!items.length) return;
  download(
    isqFileName(items, "json").replace(/^isq-confidence-/, "isq-values-"),
    "application/json",
    selectedIsqJson(items),
  );
}

/** A saved run only keeps the result and inputs; evidence is recomputed on the next Generate. */
function runFromSaved(
  entry: Pick<SavedRun, "result" | "warnings" | "usage" | "calls" | "withoutResult" | "comparison">,
): PipelineRun {
  const plain = (result: PipelineRun["result"]): PipelineRun => ({
    result,
    evidence: {
      category: null,
      tables: [],
      mining: null,
      labels: [],
      aggregation: null,
      listing: null,
    },
    warnings: [],
    usage: {},
    calls: 0,
    prompts: [],
  });
  return {
    ...plain(entry.result),
    warnings: entry.warnings ?? [],
    usage: entry.usage ?? {},
    calls: entry.calls ?? 0,
    ...(entry.withoutResult && entry.comparison
      ? { withoutContext: plain(entry.withoutResult), comparison: entry.comparison }
      : {}),
  };
}

/**
 * The website's runs plus this browser's. A run the website stored without its inputs (too large)
 * gets them back from the browser's copy, and runs only this browser has (the website couldn't take
 * them) are kept instead of being wiped by the website's list.
 */
function mergeSaved(local: SavedRun[], shared: SavedRun[]): SavedRun[] {
  const localById = new Map(local.map((s) => [s.id, s]));
  const sharedIds = new Set(shared.map((s) => s.id));
  const fromShared = shared.map((s) => {
    const mine = localById.get(s.id);
    if (!mine?.inputs) return s;
    if (!s.inputs) return { ...s, inputs: mine.inputs };
    // Rows dropped on the website but still held here: restore just those, keep the rest.
    return {
      ...s,
      inputs: {
        ...s.inputs,
        serp: s.inputs.serp || mine.inputs.serp,
        internal: s.inputs.internal || mine.inputs.internal,
        products: s.inputs.products || mine.inputs.products,
      },
    };
  });
  return newestFirst([...fromShared, ...local.filter((s) => !sharedIds.has(s.id))]);
}

/** Saved runs in descending order of when they were saved: the newest on top. */
function newestFirst(list: SavedRun[]): SavedRun[] {
  return [...list].sort((a, b) => b.savedAt.localeCompare(a.savedAt));
}

/** `limit`: rows kept (per MCAT for listings); keyword files keep every row (Infinity). */
function safeRows(text: string, limit?: number): Row[] {
  try {
    return textToRows(text, limit);
  } catch {
    return [];
  }
}

function copy(text: string) {
  void navigator.clipboard?.writeText(text);
}

function download(name: string, type: string, body: string) {
  const blob = new Blob([body], { type });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  URL.revokeObjectURL(a.href);
}

function toCsv(result: PipelineRun["result"]) {
  const filters: FilterRow[] = result.filters;
  const esc = (v: unknown) => `"${String(v ?? "").replace(/"/g, '""')}"`;
  const head = [
    "mcat_id",
    "mcat_name",
    "tier",
    "rank",
    "name",
    "ui_pattern",
    "values",
    "confidence",
    "rationale",
    "sources",
    "coverage_pct",
    "top_value_share_pct",
    "listing_fill_pct",
    "needs_new_isq",
    "isq_note",
    "inputs_used",
    "inputs_not_found",
  ];
  const rows = filters.map((f) =>
    [
      result.mcat_id,
      result.mcat_name ?? result.category_name,
      f.tier,
      f.rank,
      f.name,
      f.ui_pattern,
      f.values.join(" | "),
      f.confidence,
      f.rationale,
      (f.sources ?? []).join(" | "),
      f.coverage_pct,
      f.top_value_share_pct,
      f.listing_fill_pct,
      f.needs_new_isq,
      f.isq_note,
      (f.inputs ?? [])
        .filter((i) => i.status === "used")
        .map((i) => i.name)
        .join(" | "),
      (result.inputs_not_found ?? []).join(" | "),
    ]
      .map(esc)
      .join(","),
  );
  return [head.join(","), ...rows].join("\n");
}

function Index() {
  const [settings, setSettings] = useState<LlmSettings>({
    provider: "openrouter",
    apiKey: "",
    baseUrl: DEFAULT_BASE_URLS.openrouter,
    model: MODEL_PRESETS[0]!.id,
  });
  const [remember, setRemember] = useState(false);
  const [testStatus, setTestStatus] = useState<Status>(null);

  const [serpText, setSerpText] = useState("");
  const [internalText, setInternalText] = useState("");
  const [contextText, setContextText] = useState("");
  const [specsText, setSpecsText] = useState("");
  const [productsText, setProductsText] = useState("");
  // Off: listings are real, so a low fill rate counts. Tick it for a demo sample (low-fill filters are kept and flagged).
  const [demoListings, setDemoListings] = useState(false);
  const [uiDesign, setUiDesign] = useState(true);

  const [serpFile, setSerpFile] = useState<Row[] | null>(null);
  const [internalFile, setInternalFile] = useState<Row[] | null>(null);
  const [productsFile, setProductsFile] = useState<Row[] | null>(null);

  const [serpStatus, setSerpStatus] = useState<Status>(null);
  const [internalStatus, setInternalStatus] = useState<Status>(null);
  const [productsStatus, setProductsStatus] = useState<Status>(null);

  const [showPrompt, setShowPrompt] = useState(false);
  const [showSkills, setShowSkills] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [singleSteps, setSteps] = useState<StepView[]>([]);
  const [singleRun, setRun] = useState<PipelineRun | null>(null);
  // A product file with several MCATs: one run each. `mcats` is empty for an ordinary single-category run.
  const [mcats, setMcats] = useState<McatState[]>([]);
  const [pickedMcat, setActiveMcat] = useState(0);
  const [separateMcats, setSeparateMcats] = useState(true);
  // An MCAT with no filter to show is hidden, so the first one that has some is on screen in its place.
  const picked = mcats[pickedMcat];
  const firstShown = mcats.findIndex((m) => !isHiddenMcat(m));
  const activeMcat = picked && isHiddenMcat(picked) && firstShown >= 0 ? firstShown : pickedMcat;
  const activeState = mcats[activeMcat];
  const selectMcat = (i: number) => {
    setActiveMcat(i);
    setVariant("with");
  };
  // Everything below reads the MCAT on screen, so one code path shows either kind of run.
  const steps = mcats.length ? (activeState?.steps ?? []) : singleSteps;
  const baseRun = mcats.length ? (activeState?.run ?? null) : singleRun;
  // Which result is on screen: the normal run, the same run without context, or their comparison.
  const [variant, setVariant] = useState<"with" | "without" | "similar">("with");
  const [tab, setTab] = useState<Tab>("table");
  const [device, setDevice] = useState<Device>("desktop");
  const [saved, setSaved] = useState<SavedRun[]>([]);
  const [showSaved, setShowSaved] = useState(false);
  const [saveNote, setSaveNote] = useState("");
  // Shared storage: null = not checked yet, "" = working, otherwise why it isn't.
  const [sharedError, setSharedError] = useState<string | null>(null);
  const [savedLine, setSavedLine] = useState("");
  const abortRef = useRef<AbortController | null>(null);
  const resultRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    try {
      const raw = localStorage.getItem(SAVED_KEY);
      if (raw) setSaved(newestFirst(JSON.parse(raw)));
    } catch {
      /* storage unavailable or malformed */
    }
    // The website's shared list is used when it is set up, merged with this browser's copy.
    if (!sharedStorageEnabled) {
      setSharedError("VITE_FIREBASE_API_KEY / VITE_FIREBASE_PROJECT_ID aren't set");
      return;
    }
    listShared<SavedRun>()
      .then((list) => {
        setSharedError("");
        // Read the browser's copy again: it holds the full inputs of runs the website only kept
        // in part, and the runs the website couldn't store at all.
        let local: SavedRun[] = [];
        try {
          const raw = localStorage.getItem(SAVED_KEY);
          if (raw) local = JSON.parse(raw);
        } catch {
          /* storage unavailable or malformed */
        }
        const merged = mergeSaved(local, list);
        setSaved(merged);
        try {
          localStorage.setItem(SAVED_KEY, JSON.stringify(merged));
        } catch {
          /* cache only */
        }
      })
      .catch((err: Error) => setSharedError(err.message));
  }, []);

  useEffect(() => {
    try {
      const saved = localStorage.getItem(STORAGE_KEY);
      if (saved) {
        setSettings((prev) => ({ ...prev, ...JSON.parse(saved) }));
        setRemember(true);
      }
    } catch {
      /* storage unavailable or malformed */
    }
  }, []);

  useEffect(() => {
    try {
      if (remember) localStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
      else localStorage.removeItem(STORAGE_KEY);
    } catch {
      /* storage unavailable */
    }
  }, [remember, settings]);

  const inputs: PipelineInputs = useMemo(
    () => ({
      serpRows: serpFile ?? safeRows(serpText, Infinity),
      internalRows: internalFile ?? safeRows(internalText, Infinity),
      context: contextText,
      specs: specsText,
      listingRows: productsFile ?? safeRows(productsText),
      demoListings,
      uiDesign,
      separateMcats,
    }),
    [
      serpFile,
      serpText,
      internalFile,
      internalText,
      contextText,
      specsText,
      productsFile,
      productsText,
      demoListings,
      uiDesign,
      separateMcats,
    ],
  );

  const serpDetail = useMemo(
    () => describeKeywordTable(toKeywordTable(inputs.serpRows, "serp")),
    [inputs.serpRows],
  );
  const internalDetail = useMemo(
    () => describeKeywordTable(toKeywordTable(inputs.internalRows, "internal")),
    [inputs.internalRows],
  );
  const productsDetail = useMemo(() => {
    if (!inputs.listingRows.length) return "";
    const flat = inputs.listingRows.slice(0, 500).map((r) => flattenListing(r));
    const specs = specSummary(flat, heuristicFieldMap(flat), 1000, 0);
    const groups = new Set(inputs.listingRows.map((r) => r["_group"]).filter(Boolean)).size;
    return [
      `${inputs.listingRows.length.toLocaleString()} listings`,
      groups > 1 ? `${groups} groups` : "",
      `${specs.length} spec fields detected (${specs.filter((s) => s.fillPct >= 30).length} filled on ≥30%)`,
    ]
      .filter(Boolean)
      .join(" · ");
  }, [inputs.listingRows]);

  const hasInput = Boolean(
    inputs.serpRows.length ||
    inputs.internalRows.length ||
    contextText.trim() ||
    specsText.trim() ||
    inputs.listingRows.length,
  );

  // Deferred so typing stays smooth while the preview/estimate recomputes.
  const deferredInputs = useDeferredValue(inputs);
  // The MCATs in the product file, whether or not they are run separately (the switch must stay visible).
  const mcatSlices = useMemo(
    () => splitByMcat({ ...deferredInputs, separateMcats: true }),
    [deferredInputs],
  );
  const splitting = separateMcats && mcatSlices.length > 1;
  // A file of one MCAT isn't split, but inputs 3 and 4 can still be fetched for it.
  const onlyMcat = useMemo(
    () => (mcatSlices.length ? null : mcatIdentity(deferredInputs.listingRows, "")),
    [mcatSlices.length, deferredInputs.listingRows],
  );
  const fetchableMcats = (
    mcatSlices.length
      ? mcatSlices.map((s) => s.inputs.mcat)
      : onlyMcat
        ? [{ ...onlyMcat, listings: deferredInputs.listingRows.length }]
        : []
  ).flatMap((m) =>
    m?.id
      ? [
          {
            id: m.id,
            name: m.name ?? m.id,
            listings: m.listings ?? 0,
            ...(m.pmcat ? { pmcat: m.pmcat.name } : {}),
          },
        ]
      : [],
  );
  // Per MCAT, the keywords picked for it from the common files, and the cost of the whole run. Worked out
  // one MCAT at a time in the background so a big product file doesn't freeze the page.
  const mcatPlan = useMcatPlan(
    mcatSlices,
    deferredInputs.serpRows,
    deferredInputs.internalRows,
    splitting,
  );
  const mcatKeywordLines = mcatPlan.keywords;
  // Many MCATs: only the MCAT on screen is previewed (the prompts of all of them are the estimate's job).
  const previewMcat = splitting
    ? (mcatSlices[Math.min(activeMcat, mcatSlices.length - 1)] ?? null)
    : null;
  const previewRecords = useMemo(
    () =>
      !hasInput
        ? []
        : splitting
          ? previewMcat && showPrompt
            ? previewPrompts(previewMcat.inputs).map((p) => ({
                ...p,
                title: `${previewMcat.name} · ${p.title}`,
              }))
            : []
          : previewPrompts(deferredInputs),
    [deferredInputs, hasInput, splitting, previewMcat, showPrompt],
  );
  const promptRecords: PromptRecord[] = !showPrompt
    ? []
    : baseRun?.prompts.length
      ? baseRun.prompts
      : previewRecords;
  // With a category context the run is repeated without it (labelling + design; the rest is cached).
  const estimate = useMemo(() => {
    if (splitting) {
      // Until every MCAT is worked through, the rest count as an average run each.
      const left = mcatSlices.length - mcatPlan.progress;
      const e = mcatPlan.estimate;
      return {
        calls: e.calls + left * 3,
        inputTokens: e.inputTokens + left * EST_RUN_TOKENS.input,
        outputTokens: e.outputTokens + left * EST_RUN_TOKENS.output,
      };
    }
    if (!previewRecords.length)
      return { calls: 3, inputTokens: EST_RUN_TOKENS.input, outputTokens: EST_RUN_TOKENS.output };
    const withoutCtx = deferredInputs.context.trim()
      ? previewPrompts({ ...deferredInputs, context: "" }).filter((r) => r.id !== "fields")
      : [];
    return estimateRun([...previewRecords, ...withoutCtx]);
  }, [previewRecords, deferredInputs, splitting, mcatSlices.length, mcatPlan]);

  const [balance, setBalance] = useState<KeyBalance | null>(null);
  const [balanceError, setBalanceError] = useState("");
  const [balanceBusy, setBalanceBusy] = useState(false);

  // Keeps the balance on screen: fetched automatically whenever the gateway key/address changes,
  // and again after each run (spend changes). A failed refresh keeps the last known balance.
  const refreshBalance = useRef<() => void>(() => {});
  useEffect(() => {
    if (settings.provider !== "litellm" || !settings.apiKey.trim()) {
      setBalance(null);
      setBalanceError("");
      return;
    }
    let cancelled = false;
    const load = () => {
      setBalanceBusy(true);
      fetchKeyBalance(settings)
        .then((b) => {
          if (cancelled) return;
          setBalance(b);
          setBalanceError("");
        })
        .catch((e: Error) => !cancelled && setBalanceError(e.message))
        .finally(() => !cancelled && setBalanceBusy(false));
    };
    refreshBalance.current = load;
    const t = setTimeout(load, 500);
    return () => {
      cancelled = true;
      clearTimeout(t);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only key, address and provider matter
  }, [settings.provider, settings.apiKey, settings.baseUrl]);
  useEffect(() => {
    if (!loading) refreshBalance.current();
  }, [loading]);
  const [gatewayModels, setGatewayModels] = useState<ModelPreset[]>([]);
  const allPresets = useMemo(
    () => [
      ...gatewayModels,
      ...MODEL_PRESETS.filter((m) => !(m.provider === "litellm" && gatewayModels.length)),
    ],
    [gatewayModels],
  );
  const preset = allPresets.find((m) => m.id === settings.model);
  const estINR =
    preset && preset.costKnown !== false
      ? runCostInr(preset, estimate.inputTokens, estimate.outputTokens).toFixed(2)
      : null;
  const providerPresets = allPresets.filter((m) => m.provider === settings.provider);

  function setProvider(provider: Provider) {
    setSettings((prev) => ({
      ...prev,
      provider,
      baseUrl: DEFAULT_BASE_URLS[provider],
      // A model id from one provider is meaningless (and will 404 or auth-fail) against another
      // provider's endpoint, so switching providers falls back to that provider's first preset.
      model: MODEL_PRESETS.find((m) => m.provider === provider)?.id ?? prev.model,
    }));
    setTestStatus(null);
  }

  /** `limit`: rows kept (per MCAT for listings); keyword files keep every row (Infinity). */
  async function loadFile(
    file: File,
    setRows: (r: Row[] | null) => void,
    setStatus: (s: Status) => void,
    limit?: number,
  ) {
    setStatus({ kind: "busy", message: `Reading ${file.name}…` });
    try {
      const rows = await fileToRows(file, limit);
      if (!rows.length) throw new Error("No rows found in this file.");
      setRows(rows);
      setStatus({
        kind: "ok",
        message: `Loaded ${rows.length.toLocaleString()} rows from ${file.name}`,
      });
    } catch (err) {
      setRows(null);
      setStatus({ kind: "error", message: (err as Error).message });
    }
  }

  /** Input 5 takes several files at once (one per MCAT, say); their listings are read as one file. */
  async function loadProductFiles(files: File[]) {
    if (files.length === 1) return loadFile(files[0]!, setProductsFile, setProductsStatus);
    setProductsStatus({ kind: "busy", message: `Reading ${files.length} files…` });
    let reading = "";
    try {
      const all: Row[] = [];
      for (const file of files) {
        reading = file.name;
        for (const row of await fileToRows(file)) all.push(row);
      }
      const rows = capRows(all);
      if (!rows.length) throw new Error("No rows found in these files.");
      setProductsFile(rows);
      setProductsStatus({
        kind: "ok",
        message: `Loaded ${rows.length.toLocaleString()} rows from ${files.length} files`,
      });
    } catch (err) {
      setProductsFile(null);
      setProductsStatus({ kind: "error", message: `${reading}: ${(err as Error).message}` });
    }
  }

  async function loadGatewayModels() {
    setTestStatus({ kind: "busy", message: "Loading models for this key…" });
    refreshBalance.current();
    try {
      const models = await fetchGatewayModels(settings);
      if (!models.length) throw new Error("The gateway returned no models for this key.");
      setGatewayModels(models);
      const priced = models.filter((m) => m.costKnown).length;
      setTestStatus({
        kind: "ok",
        message: `${models.length} models available · ${priced} with published prices`,
      });
    } catch (err) {
      setTestStatus({ kind: "error", message: (err as Error).message });
    }
  }

  async function testConnection() {
    if (!settings.apiKey) {
      setTestStatus({ kind: "error", message: "Enter a key first." });
      return;
    }
    setTestStatus({ kind: "busy", message: "Testing…" });
    try {
      const { content } = await chat(
        settings,
        [
          { role: "system", content: "Reply with exactly: OK" },
          { role: "user", content: "ping" },
        ],
        { maxTokens: 10 },
      );
      setTestStatus({
        kind: "ok",
        message: `Connected — ${settings.model} replied "${content.trim().slice(0, 24)}"`,
      });
    } catch (err) {
      setTestStatus({ kind: "error", message: (err as Error).message });
    }
  }

  async function generate(from?: StepId) {
    setError("");
    if (!hasInput) {
      setError("Add at least one input above — any single one is enough.");
      return;
    }
    if (!settings.apiKey) {
      setError("Enter your API key first.");
      return;
    }
    // Several MCATs in the product file: one run each.
    const slices = splitByMcat(inputs);
    if (slices.length > 1) {
      await generateMcats(slices, from);
      return;
    }
    const controller = new AbortController();
    abortRef.current = controller;
    setLoading(true);
    setMcats([]);
    setRun(null);
    setSteps(INITIAL_STEPS.map((s) => ({ ...s })));
    try {
      const result = await runPipeline(settings, inputs, {
        signal: controller.signal,
        ...(from ? { from } : {}),
        onStep: (id, patch) =>
          setSteps((prev) =>
            prev.map((s) =>
              s.id === id
                ? {
                    ...s,
                    ...patch,
                    ...(patch.status === "running" ? { startedAt: Date.now() } : {}),
                  }
                : s,
            ),
          ),
      });
      setRun(result);
      setVariant("with");
      setSavedLine("");
      setTab("table");
    } catch (err) {
      setError((err as Error).name === "AbortError" ? "Stopped." : (err as Error).message);
      setSteps((prev) => prev.map((s) => (s.status === "running" ? { ...s, status: "error" } : s)));
    } finally {
      setLoading(false);
      abortRef.current = null;
    }
  }

  /**
   * One run per MCAT, two at a time. Generate redoes every MCAT; re-running from a step redoes only
   * the MCAT on screen and keeps the others. A failed MCAT doesn't stop the rest.
   */
  async function generateMcats(slices: McatSlice[], from?: StepId) {
    const controller = new AbortController();
    abortRef.current = controller;
    setLoading(true);
    const only =
      from && mcats.length > 1 ? slices.findIndex((s) => s.name === activeState?.name) : -1;
    const blank = (s: McatSlice): McatState => ({
      name: s.name,
      inputs: s.inputs,
      status: "waiting",
      steps: INITIAL_STEPS.map((x) => ({ ...x })),
      run: null,
      error: "",
    });
    const before = new Map(mcats.map((m) => [m.name, m]));
    setMcats(
      slices.map((s, i) => (only < 0 || i === only ? blank(s) : (before.get(s.name) ?? blank(s)))),
    );
    setActiveMcat(only >= 0 ? only : 0);
    setRun(null);
    setSteps([]);
    setSavedLine("");
    const toRun = only >= 0 ? [slices[only]!] : slices;
    // Index in the run -> index in the list on screen.
    const at = (i: number) => (only >= 0 ? only : i);
    const update = (i: number, fn: (m: McatState) => McatState) =>
      setMcats((cur) => cur.map((m, j) => (j === at(i) ? fn(m) : m)));
    try {
      await runMcats(settings, toRun, {
        signal: controller.signal,
        concurrency: MCAT_CONCURRENCY,
        ...(from ? { from } : {}),
        onStart: (i) => update(i, (m) => ({ ...m, status: "running" })),
        onStep: (i, id, patch) =>
          update(i, (m) => ({
            ...m,
            steps: m.steps.map((s) =>
              s.id === id
                ? {
                    ...s,
                    ...patch,
                    ...(patch.status === "running" ? { startedAt: Date.now() } : {}),
                  }
                : s,
            ),
          })),
        onDone: (i, run) => update(i, (m) => ({ ...m, status: "done", run })),
        onError: (i, err) =>
          update(i, (m) => ({
            ...m,
            status: "error",
            error: err.name === "AbortError" ? "Stopped." : err.message,
            steps: m.steps.map((s) => (s.status === "running" ? { ...s, status: "error" } : s)),
          })),
      });
      // Stop leaves the MCATs that hadn't started: say so rather than leaving them "Waiting".
      setMcats((cur) =>
        cur.map((m) =>
          m.status === "waiting" || m.status === "running"
            ? { ...m, status: "error", error: "Stopped before it finished." }
            : m,
        ),
      );
      setVariant("with");
      setTab("table");
    } finally {
      setLoading(false);
      abortRef.current = null;
    }
  }

  /** Inputs in the saved-run format: rows as JSON strings, docs as text. */
  function bundleOf(i: PipelineInputs): InputBundle {
    const rows = (r: Row[]) => (r.length ? JSON.stringify(r) : "");
    return {
      serp: rows(i.serpRows),
      internal: rows(i.internalRows),
      context: i.context,
      specs: i.specs,
      products: rows(i.listingRows),
    };
  }
  const currentBundle = () => bundleOf(inputs);

  /**
   * Keeps the list in this browser. When the browser's quota is hit, the newest run is stored without
   * its keyword/listing files (context and ISQ ranking stay). Says what was kept for the newest run.
   */
  function persistSaved(next: SavedRun[], fresh = 1): "full" | "no-rows" | "failed" {
    setSaved(next);
    try {
      localStorage.setItem(SAVED_KEY, JSON.stringify(next));
      return "full";
    } catch {
      /* over the quota: retry without the newest runs' big files */
    }
    try {
      localStorage.setItem(
        SAVED_KEY,
        JSON.stringify(next.map((s, i) => (i < fresh ? withoutRows(s) : s))),
      );
      return "no-rows";
    } catch {
      return "failed";
    }
  }

  function downloadMarkdown(entry: SavedRun) {
    if (entry.mcats?.length) {
      // One section per MCAT; the inputs are in the .json download.
      const md = entry.mcats
        .map((m) =>
          buildMarkdown({
            name: m.name,
            savedAt: entry.savedAt,
            model: entry.model,
            inputs: EMPTY_BUNDLE,
            device: entry.device ?? "desktop",
            result: m.result,
          }),
        )
        .join("\n\n---\n\n");
      download(`${slugify(entry.name)}-${entry.savedAt.slice(0, 10)}.md`, "text/markdown", md);
      return;
    }
    const common = {
      name: entry.name,
      savedAt: entry.savedAt,
      model: entry.model,
      inputs: entry.inputs ?? EMPTY_BUNDLE,
      device: entry.device ?? "desktop",
    };
    const md =
      entry.withoutResult && entry.comparison
        ? buildFullMarkdown({
            ...common,
            result: entry.result,
            withoutResult: entry.withoutResult,
            comparison: entry.comparison,
          })
        : buildMarkdown({ ...common, result: entry.result });
    download(`${slugify(entry.name)}-${entry.savedAt.slice(0, 10)}.md`, "text/markdown", md);
  }

  /** The same content as an Excel workbook: filters with / without context, rules, and similarity. */
  function downloadExcel(entry: SavedRun) {
    const items = savedItems(entry);
    if (entry.mcats?.length) {
      downloadMcatWorkbook(`${slugify(entry.name)}-${entry.savedAt.slice(0, 10)}.xlsx`, items);
      return;
    }
    downloadWorkbook(`${slugify(entry.name)}-${entry.savedAt.slice(0, 10)}.xlsx`, {
      result: items[0]!.result,
      ...(entry.withoutResult ? { withoutResult: entry.withoutResult } : {}),
      ...(entry.comparison ? { comparison: entry.comparison } : {}),
    });
  }

  /** The whole saved run as JSON: results with per-value confidence, and the inputs. Nothing is cut. */
  function downloadJson(entry: SavedRun) {
    download(
      `${slugify(entry.name)}-${entry.savedAt.slice(0, 10)}.json`,
      "application/json",
      JSON.stringify(entry, null, 2),
    );
  }

  /**
   * Saves what Generate produced in this browser (and the website). A multi-MCAT run is saved as ONE entry for
   * its subcategory (named by the subcat id): open it to get the MCAT cards back, and click an MCAT to see its
   * filters and values. Every save is kept as its own entry (save a subcategory twice and you get two); delete
   * the ones you don't want from the saved list. Nothing is downloaded: the saved list has the download buttons.
   */
  function saveResult() {
    const stamp = Date.now();
    // MCATs with no result (failed, stopped, or never started) have nothing to save: say so.
    const finished = mcats.length > 1 ? mcats.filter((m) => m.run) : [];
    const unsaved = mcats.length > 1 ? mcats.filter((m) => !m.run).map((m) => m.name) : [];
    const unsavedNote = unsaved.length ? ` Not saved, no result: ${unsaved.join(", ")}.` : "";
    let entry: SavedRun;
    if (mcats.length > 1) {
      if (!finished.length) return;
      const first = finished[0]!.run!.result;
      const subcatId = first.subcat_id ?? "";
      const subcatName = first.subcat_name ?? "";
      entry = {
        id: `${stamp}`,
        name:
          subcatId || subcatName
            ? `${subcatName || "Subcategory"}${subcatId ? ` (subcat ${subcatId})` : ""}`
            : `${finished.length} MCATs`,
        savedAt: new Date(stamp).toISOString(),
        model: settings.model,
        result: first,
        inputs: currentBundle(),
        tab,
        device,
        ...(subcatId ? { subcat_id: subcatId } : {}),
        ...(subcatName ? { subcat_name: subcatName } : {}),
        mcats: finished.map((m) => ({
          name: m.name,
          result: m.run!.result,
          warnings: m.run!.warnings,
          usage: m.run!.usage,
          calls: m.run!.calls,
          // Smaller outputs than a single run's: a subcategory holds many MCATs in one saved entry.
          ...(m.steps.length ? { steps: stepsForSave(m.steps, SAVED_MCAT_STEP_OUTPUT_CHARS) } : {}),
        })),
      };
    } else {
      if (!baseRun) return;
      entry = {
        id: `${stamp}`,
        name: baseRun.result.category_name || "Untitled category",
        savedAt: new Date(stamp).toISOString(),
        model: settings.model,
        result: baseRun.result,
        inputs: currentBundle(),
        tab,
        device,
        warnings: baseRun.warnings,
        usage: baseRun.usage,
        calls: baseRun.calls,
        ...(steps.length ? { steps: stepsForSave(steps) } : {}),
        ...(baseRun.withoutContext && baseRun.comparison
          ? { withoutResult: baseRun.withoutContext.result, comparison: baseRun.comparison }
          : {}),
      };
    }
    const entries: SavedRun[] = [entry];
    const local = persistSaved([entry, ...saved], 1);
    const what = entry.mcats
      ? `"${entry.name}" with ${entry.mcats.length} MCATs (${entry.mcats.map((m) => m.name).join(", ")})`
      : entry.withoutResult
        ? `"${entry.name}": with and without context, plus how similar`
        : `"${entry.name}"`;
    // Say what didn't fit, so a saved run that comes back without its files isn't a surprise.
    const localNote =
      local === "no-rows"
        ? " The keyword and listing files didn't fit in this browser's storage; the context and ISQ ranking were kept."
        : local === "failed"
          ? " This browser's storage is full, so it isn't kept here — download it from the saved list to keep it."
          : "";
    const notes = localNote + unsavedNote;
    if (sharedStorageEnabled) {
      setSaveNote(`Saving ${what} to the website…`);
      Promise.allSettled(entries.map((e) => addShared(e)))
        .then((settled) => {
          const failed = settled.filter((s): s is PromiseRejectedResult => s.status === "rejected");
          const stored: Stored[] = settled.flatMap((s) =>
            s.status === "fulfilled" ? [s.value] : [],
          );
          const why = failed.length ? (failed[0]!.reason as Error).message : "";
          if (failed.length) setSharedError(why);
          else setSharedError("");
          if (failed.length === settled.length) {
            setSaveNote(
              `Saved on this device only — the website couldn't store it (${why}).${notes}`,
            );
          } else if (failed.length) {
            setSaveNote(
              `Saved ${what} on this device; ${failed.length} of ${settled.length} couldn't be stored on the website (${why}).${notes}`,
            );
          } else {
            const siteNote = stored.includes("results-only")
              ? " The inputs were too big for the website; only the results were kept."
              : stored.includes("no-rows")
                ? " The keyword and listing files were too big for the website; the context and ISQ ranking were kept."
                : "";
            setSaveNote(`Saved ${what} — everyone with the link can open it.${siteNote}${notes}`);
          }
        })
        .finally(() => setTimeout(() => setSaveNote(""), 12000));
    } else {
      setSaveNote(`Saved ${what} on this device.${notes}`);
      setTimeout(() => setSaveNote(""), notes ? 12000 : 3500);
    }
  }

  function openSaved(entry: SavedRun) {
    const i = entry.inputs ?? EMPTY_BUNDLE;
    const restored = (json: string): Status =>
      json ? { kind: "ok", message: "Restored from a saved run" } : null;
    setSerpFile(rowsFromBundle(i.serp));
    setSerpText("");
    setSerpStatus(restored(i.serp));
    setInternalFile(rowsFromBundle(i.internal));
    setInternalText("");
    setInternalStatus(restored(i.internal));
    setContextText(i.context);
    setSpecsText(i.specs);
    setProductsFile(rowsFromBundle(i.products));
    setProductsText("");
    setProductsStatus(restored(i.products));
    if (entry.mcats?.length) {
      // A saved subcategory: the MCAT cards come back, each with its own result; the product file's own
      // split gives every MCAT its inputs again (for re-runs and the next save).
      const base: PipelineInputs = {
        serpRows: rowsFromBundle(i.serp) ?? [],
        internalRows: rowsFromBundle(i.internal) ?? [],
        context: i.context,
        specs: i.specs,
        listingRows: rowsFromBundle(i.products) ?? [],
        demoListings,
        uiDesign,
        separateMcats: true,
      };
      const slices = splitByMcat(base);
      const id = identifier(i);
      setSeparateMcats(true);
      setMcats(
        entry.mcats.map((m) => ({
          name: m.name,
          inputs: slices.find((x) => x.name === m.name)?.inputs ?? { ...base, listingRows: [] },
          status: "done",
          steps: m.steps ?? [],
          run: runFromSaved({ ...m, result: id(m.result, m.name) }),
          error: "",
        })),
      );
      setActiveMcat(0);
      setRun(null);
      setSteps([]);
    } else {
      setMcats([]);
      setRun(runFromSaved({ ...entry, result: identifier(i)(entry.result) }));
      setSteps(entry.steps ?? []);
    }
    setVariant("with");
    setError("");
    setSavedLine(`Saved ${new Date(entry.savedAt).toLocaleString()} · ${entry.model}`);
    setDevice(entry.device ?? "desktop");
    setTab(entry.tab === "evidence" ? "table" : (entry.tab ?? "table"));
    setShowSaved(false);
  }

  function deleteSaved(id: string) {
    persistSaved(saved.filter((s) => s.id !== id));
    if (sharedStorageEnabled)
      removeShared(id).catch((err: Error) =>
        setSaveNote(`Couldn't delete it on the website (${err.message})`),
      );
  }

  /** Empties this browser's copy of the saved list. The website's shared copies are not touched. */
  function clearLocalSaved() {
    if (!window.confirm(`Remove all ${saved.length} saved results from this browser?`)) return;
    setSaved([]);
    try {
      localStorage.removeItem(SAVED_KEY);
    } catch {
      /* storage unavailable */
    }
    setSaveNote(
      sharedStorageEnabled
        ? "Cleared this browser's saved results. Results saved on the website stay there and come back on reload; use Delete to remove one."
        : "Cleared this browser's saved results.",
    );
    setTimeout(() => setSaveNote(""), 8000);
  }

  function clearAll() {
    setSerpText("");
    setInternalText("");
    setContextText("");
    setSpecsText("");
    setProductsText("");
    setSerpFile(null);
    setInternalFile(null);
    setProductsFile(null);
    setSerpStatus(null);
    setInternalStatus(null);
    setProductsStatus(null);
    setMcats([]);
    setActiveMcat(0);
    setRun(null);
    setSteps([]);
    setError("");
    setShowPrompt(false);
  }

  const run = variant === "without" && baseRun?.withoutContext ? baseRun.withoutContext : baseRun;
  const result = run?.result ?? null;
  const tierCount = (tier: string) => result?.filters.filter((f) => f.tier === tier).length ?? 0;

  const hasEvidence = Boolean(run && (run.evidence.tables.length || run.evidence.listing));
  const hasDesign = resultHasDesign(result);

  // A one-line rollup so trust/gaps in a run are visible without reading every row.
  const filterSummary = useMemo(() => {
    if (!result?.filters.length) return null;
    const fs = result.filters;
    const byConfidence = { High: 0, Medium: 0, Low: 0 } as Record<string, number>;
    let needsIsq = 0;
    let noEvidence = 0;
    for (const f of fs) {
      byConfidence[f.confidence] = (byConfidence[f.confidence] ?? 0) + 1;
      if (f.needs_new_isq) needsIsq++;
      if (f.tier !== "Tier 3" && !f.linked_dimension && !f.linked_listing_spec) noEvidence++;
    }
    return { total: fs.length, byConfidence, needsIsq, noEvidence };
  }, [result]);

  const usageLine = useMemo(() => {
    if (!run) return "";
    if (savedLine) return savedLine;
    const { prompt_tokens: pin, completion_tokens: pout } = run.usage;
    let cost = "";
    if (preset?.tier === "FREE") {
      cost = " · free";
    } else if (preset && pin && pout) {
      const usd = (preset.inputCost * pin) / 1e6 + (preset.outputCost * pout) / 1e6;
      cost = ` · ~$${usd.toFixed(5)} (₹${(usd * USD_TO_INR).toFixed(2)})`;
    }
    return `${settings.model} · ${run.calls} call${run.calls === 1 ? "" : "s"} · in ${pin ?? "?"} tok · out ${pout ?? "?"} tok${cost}`;
  }, [run, preset, settings.model, savedLine]);

  // Calls, tokens and cost across every finished MCAT of a multi-MCAT run.
  const mcatTotals = useMemo(() => {
    const runs = mcats.flatMap((m) => (m.run ? [m.run] : []));
    if (!runs.length) return "";
    const calls = runs.reduce((n, r) => n + r.calls, 0);
    const pin = runs.reduce((n, r) => n + (r.usage.prompt_tokens ?? 0), 0);
    const pout = runs.reduce((n, r) => n + (r.usage.completion_tokens ?? 0), 0);
    let cost = "";
    if (preset?.tier === "FREE") cost = " · free";
    else if (preset && pin && pout) {
      const usd = (preset.inputCost * pin) / 1e6 + (preset.outputCost * pout) / 1e6;
      cost = ` · ~$${usd.toFixed(5)} (₹${(usd * USD_TO_INR).toFixed(2)})`;
    }
    return `${calls} calls · in ${pin} tok · out ${pout} tok${cost}`;
  }, [mcats, preset]);
  const finishedMcats = mcats.flatMap((m) =>
    m.run
      ? [
          {
            name: m.name,
            result: m.run.result,
            listings: m.inputs.listingRows.length,
            keywords: mcatKeywordLines?.lines[m.name] ?? "",
          },
        ]
      : [],
  );
  /** The result on screen with its MCAT id and name (read from the inputs when the run didn't set them). */
  const currentResult = () =>
    result && !result.mcat_id
      ? withMcatIdentity(result, mcatIdentity(inputs.listingRows, inputs.context))
      : result;
  /** The run on screen for the ISQ download: every finished MCAT, or the one result. */
  const currentItems = (): McatResult[] => {
    if (mcats.length > 1) return finishedMcats;
    const r = currentResult();
    return r ? [{ name: r.category_name ?? "", result: r }] : [];
  };

  const allPromptsText = promptRecords
    .map((p) =>
      [
        `##### ${p.title}`,
        ...p.messages.map((m) => `--- ${m.role.toUpperCase()} ---\n${m.content}`),
      ].join("\n\n"),
    )
    .join("\n\n\n");

  return (
    <main className="mx-auto max-w-6xl px-5 py-8">
      <header className="mb-7">
        <div className="flex flex-wrap items-start gap-3">
          <div>
            <p className="label-caps mb-1">Category research → search UX</p>
            <h1 className="text-3xl font-bold">Search Filter Generator</h1>
          </div>
          <button
            type="button"
            onClick={() => setShowSaved((v) => !v)}
            className="ml-auto rounded-lg border border-border bg-card px-4 py-2 text-sm font-medium transition-colors hover:bg-accent"
          >
            {showSaved
              ? "Hide saved results"
              : `View saved results (${saved.length + PUBLISHED.length})`}
          </button>
        </div>
        <p className="mt-2 max-w-2xl text-sm text-muted-foreground">
          Add whatever data you have — keywords, research notes, spec rankings, listings. Every
          field is optional, and each one takes a dropped file or pasted text. The numbers are
          totalled in your browser; the model labels and judges them, and you get a ranked, tiered
          set of filters with the evidence behind each one.
        </p>
      </header>

      {showSaved ? (
        <section className="panel mb-5 p-4">
          {PUBLISHED.length ? (
            <div className="mb-4">
              <h2 className="font-display mb-1 text-sm font-semibold">Published results</h2>
              <p className="mb-2 text-[11px] text-muted-foreground">
                Published with the site: everyone sees these, and they can't be deleted.
              </p>
              <ul className="divide-y divide-border">
                {PUBLISHED.map((s) => (
                  <li key={s.id} className="flex flex-wrap items-center gap-2 py-2">
                    <div className="min-w-0">
                      <div className="truncate text-sm font-semibold">{s.name}</div>
                      <div className="font-mono text-[11px] text-muted-foreground">
                        {new Date(s.savedAt).toLocaleDateString()} · {s.result.filters.length}{" "}
                        filters
                        {s.withoutResult ? " · with + without context" : ""}
                      </div>
                    </div>
                    <div className="ml-auto flex gap-2">
                      <button
                        type="button"
                        onClick={() => openSaved(s)}
                        className="rounded-md border border-border bg-secondary px-3 py-1.5 text-xs font-semibold hover:bg-accent"
                      >
                        Open
                      </button>
                      <button
                        type="button"
                        onClick={() => downloadMarkdown(s)}
                        className="rounded-md border border-border px-3 py-1.5 text-xs font-medium hover:bg-accent"
                      >
                        Download .md
                      </button>
                      <button
                        type="button"
                        onClick={() => downloadExcel(s)}
                        className="rounded-md border border-border px-3 py-1.5 text-xs font-medium hover:bg-accent"
                      >
                        Download .xlsx
                      </button>
                      <button
                        type="button"
                        onClick={() => downloadIsqs(savedItems(s))}
                        title="Each MCAT with its ISQs and their values, with confidence, as JSON"
                        className="rounded-md border border-border px-3 py-1.5 text-xs font-medium hover:bg-accent"
                      >
                        ISQs .json
                      </button>
                      <button
                        type="button"
                        onClick={() => downloadSelectedIsqs(savedItems(s))}
                        title="Only the ISQs and values that are shown, compact, as JSON"
                        className="rounded-md border border-border px-3 py-1.5 text-xs font-medium hover:bg-accent"
                      >
                        Selected .json
                      </button>
                    </div>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
          <div className="mb-1 flex items-center gap-2">
            <h2 className="font-display text-sm font-semibold">Saved results</h2>
            {saved.length ? (
              <button
                type="button"
                onClick={clearLocalSaved}
                className="ml-auto rounded-md border border-border px-3 py-1 text-xs font-medium text-destructive hover:bg-danger-soft"
              >
                Clear all (this browser)
              </button>
            ) : null}
          </div>
          <p
            className={`mb-2 text-[11px] ${sharedError === "" ? "text-success" : sharedError ? "text-warning" : "text-muted-foreground"}`}
          >
            {sharedError === ""
              ? "Shared: saved on the website, everyone with the link sees these."
              : sharedError
                ? `Not shared: the website's storage failed (${sharedError}). Saves stay in this browser only.`
                : "Checking the website's shared storage…"}
          </p>
          {saved.length === 0 ? (
            <p className="text-xs text-muted-foreground">
              Nothing saved yet. Generate filters, then use “Save results”. Saved results are kept
              in this browser, newest first.
            </p>
          ) : (
            <ul className="divide-y divide-border">
              {saved.map((s) => (
                <li key={s.id} className="flex flex-wrap items-center gap-2 py-2">
                  <div className="min-w-0">
                    <div className="truncate text-sm font-semibold">{s.name}</div>
                    <div className="font-mono text-[11px] text-muted-foreground">
                      {new Date(s.savedAt).toLocaleString()} ·{" "}
                      {s.mcats
                        ? `${s.mcats.length} MCATs · ${s.mcats.reduce((n, m) => n + m.result.filters.length, 0)} filters`
                        : `${s.result.filters.length} filters`}{" "}
                      · {s.model}
                      {s.withoutResult ? " · with + without context" : ""}
                    </div>
                  </div>
                  <div className="ml-auto flex gap-2">
                    <button
                      type="button"
                      onClick={() => openSaved(s)}
                      className="rounded-md border border-border bg-secondary px-3 py-1.5 text-xs font-semibold hover:bg-accent"
                    >
                      Open
                    </button>
                    <button
                      type="button"
                      onClick={() => downloadMarkdown(s)}
                      className="rounded-md border border-border px-3 py-1.5 text-xs font-medium hover:bg-accent"
                    >
                      Download .md
                    </button>
                    <button
                      type="button"
                      onClick={() => downloadExcel(s)}
                      className="rounded-md border border-border px-3 py-1.5 text-xs font-medium hover:bg-accent"
                    >
                      Download .xlsx
                    </button>
                    <button
                      type="button"
                      onClick={() => downloadIsqs(savedItems(s))}
                      title="Each MCAT with its ISQs and their values, with confidence, as JSON"
                      className="rounded-md border border-border px-3 py-1.5 text-xs font-medium hover:bg-accent"
                    >
                      ISQs .json
                    </button>
                    <button
                      type="button"
                      onClick={() => downloadSelectedIsqs(savedItems(s))}
                      title="Only the ISQs and values that are shown, compact, as JSON"
                      className="rounded-md border border-border px-3 py-1.5 text-xs font-medium hover:bg-accent"
                    >
                      Selected .json
                    </button>
                    <button
                      type="button"
                      onClick={() => downloadJson(s)}
                      className="rounded-md border border-border px-3 py-1.5 text-xs font-medium hover:bg-accent"
                    >
                      Download .json
                    </button>
                    <button
                      type="button"
                      onClick={() => deleteSaved(s.id)}
                      className="rounded-md border border-border px-3 py-1.5 text-xs font-medium text-destructive hover:bg-danger-soft"
                    >
                      Delete
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>
      ) : null}

      {/* Connection */}
      <section className="panel mb-5 p-4">
        <div className="mb-3 flex flex-wrap items-center gap-2">
          <h2 className="font-display text-sm font-semibold">Your AI key</h2>
          <div className="ml-auto inline-flex rounded-lg border border-border bg-secondary p-0.5">
            {(["openrouter", "groq", "litellm"] as Provider[]).map((p) => (
              <button
                key={p}
                type="button"
                onClick={() => setProvider(p)}
                className={`rounded-md px-3 py-1 text-xs font-semibold transition-colors ${
                  settings.provider === p
                    ? "bg-card text-foreground shadow-sm"
                    : "text-muted-foreground hover:text-foreground"
                }`}
              >
                {p === "openrouter" ? "OpenRouter" : p === "groq" ? "Groq" : "LiteLLM"}
              </button>
            ))}
          </div>
        </div>

        <div className="grid gap-3 sm:grid-cols-2">
          <div>
            <label className="label-caps mb-1 block" htmlFor="api-key">
              {settings.provider === "openrouter"
                ? "OpenRouter key"
                : settings.provider === "groq"
                  ? "Groq key"
                  : "LiteLLM key"}
            </label>
            <input
              id="api-key"
              type="password"
              className="field"
              placeholder={
                settings.provider === "openrouter"
                  ? "sk-or-v1-…"
                  : settings.provider === "groq"
                    ? "gsk_…"
                    : "sk-…"
              }
              value={settings.apiKey}
              onChange={(e) => setSettings((s) => ({ ...s, apiKey: e.target.value }))}
            />
          </div>
          <div>
            <label className="label-caps mb-1 block" htmlFor="base-url">
              Server address
            </label>
            <input
              id="base-url"
              type="text"
              className="field"
              value={settings.baseUrl}
              onChange={(e) => setSettings((s) => ({ ...s, baseUrl: e.target.value }))}
            />
          </div>
          <div className="sm:col-span-2">
            <label className="label-caps mb-1 block" htmlFor="model">
              Model
            </label>
            <ModelPicker
              id="model"
              value={settings.model}
              models={providerPresets}
              onChange={(model) => setSettings((s) => ({ ...s, model }))}
            />
          </div>
        </div>

        <div className="mt-3 flex flex-wrap items-center gap-3">
          <button
            type="button"
            onClick={testConnection}
            className="rounded-md border border-border bg-secondary px-3 py-1.5 text-xs font-semibold text-secondary-foreground transition-colors hover:bg-accent"
          >
            Test connection
          </button>
          {settings.provider === "litellm" && SAVED_GATEWAY_KEY ? (
            <button
              type="button"
              onClick={() => setSettings((s) => ({ ...s, apiKey: SAVED_GATEWAY_KEY }))}
              className="rounded-md border border-border bg-secondary px-3 py-1.5 text-xs font-semibold text-secondary-foreground transition-colors hover:bg-accent"
            >
              Use Abhijay Rawat's key
            </button>
          ) : null}
          {settings.provider === "litellm" ? (
            <button
              type="button"
              onClick={loadGatewayModels}
              className="rounded-md border border-border bg-secondary px-3 py-1.5 text-xs font-semibold text-secondary-foreground transition-colors hover:bg-accent"
            >
              Load my models
            </button>
          ) : null}
          <label className="flex items-center gap-2 text-xs text-muted-foreground">
            <input
              type="checkbox"
              checked={remember}
              onChange={(e) => setRemember(e.target.checked)}
            />
            Remember on this device
          </label>
          {testStatus ? (
            <span
              className={`text-xs ${
                testStatus.kind === "error"
                  ? "text-destructive"
                  : testStatus.kind === "ok"
                    ? "text-success"
                    : "text-muted-foreground"
              }`}
            >
              {testStatus.message}
            </span>
          ) : null}
        </div>

        {settings.provider === "litellm" && (balance || balanceError || balanceBusy) ? (
          <div className="mt-3 rounded-md border border-border bg-secondary/60 px-3 py-2 text-xs">
            <div className="font-semibold">
              {balance?.alias ?? "Gateway key"}
              {!balance && balanceBusy ? (
                <span className="ml-2 font-normal text-muted-foreground">checking balance…</span>
              ) : null}
              {balanceError ? (
                <span className="ml-2 font-normal text-destructive">
                  {balanceError}{" "}
                  <button
                    type="button"
                    className="underline"
                    onClick={() => refreshBalance.current()}
                  >
                    retry
                  </button>
                </span>
              ) : null}
              {balance && balance.remaining !== null ? (
                <span
                  className={`ml-2 font-mono ${balance.remaining < 2 ? "text-destructive" : "text-success"}`}
                >
                  ${balance.remaining.toFixed(2)} left (~₹
                  {(balance.remaining * USD_TO_INR).toFixed(0)})
                </span>
              ) : null}
            </div>
            {balance ? (
              <div className="mt-0.5 font-mono text-[11px] text-muted-foreground">
                ${balance.spend.toFixed(2)} spent
                {balance.maxBudget !== null
                  ? ` of $${balance.maxBudget.toFixed(2)}`
                  : " · no budget cap"}
                {balance.rpmLimit ? ` · ${balance.rpmLimit} req/min` : ""}
                {balance.tpmLimit ? ` · ${balance.tpmLimit.toLocaleString()} tokens/min` : ""}
                {balance.expires ? ` · expires ${balance.expires.slice(0, 10)}` : ""}
              </div>
            ) : null}
            <div className="mt-0.5 text-[11px] text-muted-foreground">
              Models marked ✓ estimate under ₹{RUN_BUDGET_INR} per run. Prices are public list
              prices (the gateway hides its own), so treat them as estimates; your dashboard is the
              source of truth.
            </div>
          </div>
        ) : null}
        {settings.provider === "litellm" ? (
          <p className="mt-2 text-[11px] text-muted-foreground">
            IndiaMART LLM Gateway (<span className="font-mono">imllm.intermesh.net/v1</span>): paste
            your gateway access key and use a model name your key was granted, exactly as given.
          </p>
        ) : null}
        {settings.provider === "groq" ? (
          <p className="mt-2 text-[11px] text-muted-foreground">
            Free tier, no cost per token (rate-limited instead) — get a key at{" "}
            <span className="font-mono">console.groq.com/keys</span>. Good for testing prompt
            changes quickly without spending anything.
          </p>
        ) : null}
      </section>

      {/* Model price strip */}
      <div className="mb-5 flex gap-2 overflow-x-auto pb-1">
        {providerPresets.map((m) => {
          const active = m.id === settings.model;
          const free = m.tier === "FREE";
          return (
            <button
              key={m.id}
              type="button"
              onClick={() => setSettings((s) => ({ ...s, model: m.id }))}
              className={`min-w-40 shrink-0 rounded-lg border p-3 text-left transition-colors ${
                active
                  ? "border-primary bg-primary-soft"
                  : "border-border bg-card hover:border-primary/50"
              }`}
            >
              <div className="flex items-center gap-1.5">
                {m.tier ? (
                  <span
                    className={`rounded px-1.5 py-px text-[9px] font-bold uppercase tracking-wider ${
                      m.tier === "DEFAULT"
                        ? "bg-success-soft text-success"
                        : m.tier === "BETTER"
                          ? "bg-warning-soft text-warning"
                          : m.tier === "FREE"
                            ? "bg-success-soft text-success"
                            : "bg-primary-soft text-primary"
                    }`}
                  >
                    {m.tier}
                  </span>
                ) : null}
                <span className="text-xs font-semibold">{m.name}</span>
              </div>
              {m.costKnown === false ? (
                <div className="mt-1 font-mono text-[11px] text-muted-foreground">
                  price not published
                </div>
              ) : free ? (
                <div className="mt-1 font-mono text-[11px] text-muted-foreground">
                  no per-token cost
                </div>
              ) : (
                <>
                  <div className="mt-1 font-mono text-[11px] text-muted-foreground">
                    ${m.inputCost} in · ${m.outputCost} out
                  </div>
                  <div className="font-mono text-[11px] font-semibold">
                    ~₹{runCostInr(m, estimate.inputTokens, estimate.outputTokens).toFixed(2)}/run
                    {runCostInr(m, estimate.inputTokens, estimate.outputTokens) <= RUN_BUDGET_INR
                      ? " ✓"
                      : ""}
                  </div>
                </>
              )}
            </button>
          );
        })}
      </div>

      {/* Inputs */}
      <div className="grid gap-4 md:grid-cols-2">
        <InputPanel
          step={1}
          title="Google SERP keywords"
          hint="Search Console queries with clicks, impressions and position."
          accept=".xlsx,.csv,.tsv,.txt"
          placeholder={"query,clicks,impressions,position\n<search query>,120,5400,6.2\n…"}
          text={serpText}
          onTextChange={(v) => {
            setSerpText(v);
            setSerpFile(null);
            setSerpStatus(null);
          }}
          onFile={(f) => loadFile(f, setSerpFile, setSerpStatus, Infinity)}
          status={serpStatus}
          detail={serpDetail}
        />
        <InputPanel
          step={2}
          title="Internal search keywords"
          hint="Search-bar queries with pageviews, CTR, conversion and enquiry metrics."
          accept=".xlsx,.csv,.tsv,.txt"
          placeholder={"keyword,pageviews,enquiries\n<search query>,400,90\n…"}
          text={internalText}
          onTextChange={(v) => {
            setInternalText(v);
            setInternalFile(null);
            setInternalStatus(null);
          }}
          onFile={(f) => loadFile(f, setInternalFile, setInternalStatus, Infinity)}
          status={internalStatus}
          detail={internalDetail}
        />
        <InputPanel
          step={3}
          title="Category context document"
          hint="Buyer interview notes, display attributes, spec audits. Or the category document as JSON (saved-results/mcat-context.json): it is then used only to top up thin ISQs and to check measurements, per MCAT."
          accept=".txt,.md,.csv,.json"
          placeholder="Paste the category context document here…"
          text={contextText}
          onTextChange={setContextText}
          onFile={async (f) => setContextText(await f.text())}
          source={
            <McatContextLoader
              onLoad={(md) =>
                setContextText((t) => (t.trim() ? `${t.trimEnd()}\n\n---\n\n${md}` : md))
              }
            />
          }
          tall
        />
        <InputPanel
          step={4}
          title="Spec importance ranking"
          hint="The category manager's ranked spec list or tiers. Or JSON with each MCAT's ISQs (saved-results/…isqforupload.json): with the category document in input 3, each MCAT's ISQs, in their order, are its ranking."
          accept=".txt,.md,.csv,.json"
          placeholder={
            "Green (top): 1-<spec>, 2-<spec>, 3-<spec>\nYellow (mid): 4-<spec>, 5-<spec>\nPurple (low): 6-<spec>, 7-<spec>"
          }
          text={specsText}
          onTextChange={setSpecsText}
          onFile={async (f) => setSpecsText(await f.text())}
          tall
        />
        <InputPanel
          step={5}
          title="Product listings"
          hint="Any export shape (JSON, CSV, XLSX). Nested specs are flattened, field names are mapped to clean specs, and fill rates are measured across all listings."
          accept=".json,.csv,.xlsx"
          placeholder="Paste listings JSON or CSV here…"
          text={productsText}
          onTextChange={(v) => {
            setProductsText(v);
            setProductsFile(null);
            setProductsStatus(null);
          }}
          onFile={(f) => loadFile(f, setProductsFile, setProductsStatus)}
          onFiles={loadProductFiles}
          status={productsStatus}
          detail={productsDetail}
          className="md:col-span-2"
        />
      </div>

      <McatInputsFetcher
        mcats={fetchableMcats}
        subcatId={mcatSlices[0]?.inputs.mcat?.subcat?.id ?? onlyMcat?.subcat?.id}
        hasInputs={Boolean(contextText.trim() || specsText.trim())}
        onFetched={(context, specs) => {
          setContextText(context);
          setSpecsText(specs);
        }}
      />

      {mcatSlices.length > 1 ? (
        <McatPlan
          slices={mcatSlices}
          separate={separateMcats}
          onSeparateChange={setSeparateMcats}
          hasKeywords={Boolean(inputs.serpRows.length || inputs.internalRows.length)}
          keywordLines={mcatKeywordLines?.lines ?? {}}
          keywordCheck={
            mcatKeywordLines && mcatPlan.done
              ? { withKeywords: mcatKeywordLines.withKeywords, top: mcatKeywordLines.top }
              : null
          }
        />
      ) : null}

      <label className="mt-3 flex items-start gap-2 text-xs text-muted-foreground">
        <input
          type="checkbox"
          className="mt-0.5"
          checked={demoListings}
          onChange={(e) => setDemoListings(e.target.checked)}
        />
        <span>
          <strong className="text-foreground">Listings are a demo sample</strong> — keep filters
          with low listing fill rates in their tier and flag the fill rate in the rationale, instead
          of demoting them.
        </span>
      </label>

      <label className="mt-2 flex items-start gap-2 text-xs text-muted-foreground">
        <input
          type="checkbox"
          className="mt-0.5"
          checked={uiDesign}
          onChange={(e) => setUiDesign(e.target.checked)}
        />
        <span>
          <strong className="text-foreground">Include UI design</strong> — a UI pattern for each
          filter and the interaction rules. Untick for a shorter, cheaper answer. The ISQ values
          (with their confidence) are always included.
        </span>
      </label>

      {/* Actions */}
      <div className="mt-5 flex flex-wrap items-center gap-2">
        {loading ? (
          <button
            type="button"
            onClick={() => abortRef.current?.abort()}
            className="rounded-lg bg-destructive px-5 py-2.5 text-sm font-semibold text-destructive-foreground transition-opacity hover:opacity-90"
          >
            Stop
          </button>
        ) : (
          <button
            type="button"
            onClick={() => void generate()}
            className="rounded-lg bg-primary px-5 py-2.5 text-sm font-semibold text-primary-foreground transition-opacity hover:opacity-90"
          >
            {splitting
              ? `Generate filters for ${mcatSlices.length} MCATs`
              : "Generate filter recommendations"}
          </button>
        )}
        <button
          type="button"
          onClick={() => setShowPrompt((v) => !v)}
          className="rounded-lg border border-border bg-card px-4 py-2.5 text-sm font-medium transition-colors hover:bg-accent"
        >
          {showPrompt ? "Hide prompts" : "View prompts"}
        </button>
        <button
          type="button"
          onClick={() =>
            result &&
            download(
              "filter-recommendations.json",
              "application/json",
              JSON.stringify(result, null, 2),
            )
          }
          disabled={!result}
          className="rounded-lg border border-border bg-card px-4 py-2.5 text-sm font-medium transition-colors hover:bg-accent disabled:opacity-40"
        >
          Export JSON
        </button>
        <button
          type="button"
          onClick={() =>
            result &&
            download("filter-recommendations.csv", "text/csv", toCsv(currentResult() ?? result))
          }
          disabled={!result}
          className="rounded-lg border border-border bg-card px-4 py-2.5 text-sm font-medium transition-colors hover:bg-accent disabled:opacity-40"
        >
          Export CSV
        </button>
        <button
          type="button"
          onClick={() => downloadIsqs(currentItems())}
          disabled={!result && !finishedMcats.length}
          title="Each MCAT (ID and name) with its ISQs and their values, each with its confidence, as JSON"
          className="rounded-lg border border-border bg-card px-4 py-2.5 text-sm font-medium transition-colors hover:bg-accent disabled:opacity-40"
        >
          ISQs + confidence (.json)
        </button>
        <button
          type="button"
          onClick={() => downloadSelectedIsqs(currentItems())}
          disabled={!result && !finishedMcats.length}
          title="Only the ISQs and values that are shown (Tier 1 High / Medium, Tier 2 High), with the values they show, compact: MCAT ID and name, ISQs, values and their confidence as H / M letters"
          className="rounded-lg border border-border bg-card px-4 py-2.5 text-sm font-medium transition-colors hover:bg-accent disabled:opacity-40"
        >
          Selected ISQs (.json)
        </button>
        {mcats.length > 1 && finishedMcats.length > 0 ? (
          <>
            <button
              type="button"
              onClick={() =>
                downloadMcatWorkbook(
                  `filter-recommendations-${finishedMcats.length}-mcats.xlsx`,
                  finishedMcats,
                )
              }
              className="rounded-lg border border-border bg-card px-4 py-2.5 text-sm font-medium transition-colors hover:bg-accent"
            >
              Export all MCATs (.xlsx)
            </button>
            <button
              type="button"
              onClick={() =>
                download(
                  `filter-recommendations-${finishedMcats.length}-mcats.json`,
                  "application/json",
                  JSON.stringify(
                    {
                      mcats: finishedMcats.map((m) => ({
                        name: m.name,
                        mcat_id: m.result.mcat_id,
                        pmcat: m.result.pmcat,
                        result: m.result,
                      })),
                    },
                    null,
                    2,
                  ),
                )
              }
              className="rounded-lg border border-border bg-card px-4 py-2.5 text-sm font-medium transition-colors hover:bg-accent"
            >
              Export all MCATs (.json)
            </button>
          </>
        ) : null}
        <button
          type="button"
          onClick={clearAll}
          className="rounded-lg border border-border bg-card px-4 py-2.5 text-sm font-medium transition-colors hover:bg-accent"
        >
          Clear all
        </button>
        {preset ? (
          <span className="font-mono text-[11px] text-muted-foreground">
            {preset.tier === "FREE" ? "free" : `~₹${estINR}/run`} · {estimate.calls} model call
            {estimate.calls === 1 ? "" : "s"} · ~{(estimate.inputTokens / 1000).toFixed(1)}k in /{" "}
            {(estimate.outputTokens / 1000).toFixed(1)}k out tokens
            {splitting && !mcatPlan.done
              ? ` · counting MCAT ${mcatPlan.progress} of ${mcatSlices.length}…`
              : ""}
          </span>
        ) : null}
      </div>

      {showPrompt ? (
        <section className="panel mt-4 p-4">
          <div className="mb-1 flex flex-wrap items-center gap-2">
            <h2 className="label-caps">
              {run
                ? `Prompts sent in the last run${mcats.length > 1 && activeState ? ` — ${activeState.name}` : ""}`
                : "Prompts (preview from your current inputs)"}
            </h2>
            <button
              type="button"
              onClick={() => copy(allPromptsText)}
              className="ml-auto rounded border border-border px-2 py-1 text-[11px] font-medium hover:bg-accent"
            >
              Copy all prompts
            </button>
            <button
              type="button"
              onClick={() => setShowSkills((v) => !v)}
              className="rounded border border-border px-2 py-1 text-[11px] font-medium hover:bg-accent"
            >
              {showSkills ? "Hide skill docs" : "Skill docs"}
            </button>
          </div>
          <p className="mb-3 text-[11px] leading-relaxed text-muted-foreground">
            Each system prompt is assembled from{" "}
            <code className="font-mono">src/skills/base.md</code> plus the “## Prompt” section of
            the skill docs listed under it. Edit one skill file to change one layer.
          </p>

          {showSkills ? (
            <div className="mb-4 grid gap-2">
              {Object.values(SKILLS).map((s) => (
                <details key={s.id} className="rounded-md border border-border bg-card">
                  <summary className="cursor-pointer px-3 py-2 text-xs font-semibold">
                    {s.title}{" "}
                    <span className="font-mono font-normal text-muted-foreground">
                      · src/skills/{s.file}
                    </span>
                  </summary>
                  <pre className="max-h-72 overflow-auto whitespace-pre-wrap border-t border-border p-3 font-mono text-[11px] leading-relaxed">
                    {s.markdown}
                  </pre>
                </details>
              ))}
            </div>
          ) : null}

          <div className="grid gap-4">
            {promptRecords.map((p, pi) => (
              <div key={`${p.id}-${pi}`} className="rounded-lg border border-border p-3">
                <div className="mb-2 flex flex-wrap items-center gap-2">
                  <h3 className="font-display text-sm font-semibold">{p.title}</h3>
                  {p.stage ? (
                    <div className="flex flex-wrap gap-1">
                      {stageSkills(
                        p.stage,
                        p.stage === "design" && !uiDesign ? ["options"] : [],
                        p.include ?? [],
                      ).map((s) => (
                        <span
                          key={s.id}
                          className="rounded bg-primary-soft px-1.5 py-px font-mono text-[10px] text-primary"
                          title={s.title}
                        >
                          {s.file}
                        </span>
                      ))}
                    </div>
                  ) : null}
                </div>
                {p.messages.map((m, mi) => (
                  <div key={mi} className="mt-2">
                    <div className="mb-1 flex items-center gap-2">
                      <span className="label-caps">
                        {m.role === "system"
                          ? "System prompt"
                          : m.role === "user"
                            ? "Data sent"
                            : "Model reply"}
                      </span>
                      <span className="font-mono text-[10px] text-muted-foreground">
                        ~{Math.round(m.content.length / 4).toLocaleString()} tok
                      </span>
                      <button
                        type="button"
                        onClick={() => copy(m.content)}
                        className="ml-auto rounded border border-border px-2 py-0.5 text-[10px] font-medium hover:bg-accent"
                      >
                        Copy
                      </button>
                    </div>
                    <pre className="max-h-64 overflow-auto whitespace-pre-wrap rounded-md bg-secondary p-3 font-mono text-[11px] leading-relaxed">
                      {m.content}
                    </pre>
                  </div>
                ))}
              </div>
            ))}
          </div>
        </section>
      ) : null}

      {error ? (
        <div className="mt-4 rounded-lg bg-danger-soft px-4 py-3 text-sm text-destructive">
          {error}
        </div>
      ) : null}

      {mcats.length > 1 ? (
        <McatPanel items={mcats} active={activeMcat} onSelect={selectMcat} totals={mcatTotals} />
      ) : null}

      {steps.length ? (
        <StepCards
          steps={steps}
          preset={preset}
          busy={loading}
          onRerun={(from) => void generate(from)}
        />
      ) : null}

      {baseRun?.comparison ? (
        <section className="mt-6">
          <div className="mb-3 flex flex-wrap items-center gap-2">
            <h2 className="font-display text-base font-semibold">Result</h2>
            <div className="flex gap-1 rounded-lg bg-secondary p-1">
              {(
                [
                  ["with", `With context (${baseRun.result.filters.length})`],
                  [
                    "without",
                    `Without context (${baseRun.withoutContext?.result.filters.length ?? 0})`,
                  ],
                  ["similar", `How similar (${baseRun.comparison.overlapPct}%)`],
                ] as const
              ).map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  onClick={() => setVariant(id)}
                  className={`rounded-md px-3 py-1.5 text-sm font-medium transition-colors ${
                    variant === id
                      ? "bg-card text-primary shadow-sm"
                      : "text-muted-foreground hover:text-foreground"
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
            {saveNote ? <span className="ml-auto text-xs text-success">{saveNote}</span> : null}
            <button
              type="button"
              onClick={saveResult}
              className=" rounded-lg border border-border px-3 py-1.5 text-xs font-medium transition-colors hover:bg-secondary"
            >
              Save results
            </button>
          </div>
          {variant === "similar" ? <Similarity cmp={baseRun.comparison} /> : null}
        </section>
      ) : null}

      {run && result && variant !== "similar" ? (
        <section ref={resultRef} className={baseRun?.comparison ? "mt-2" : "mt-6"}>
          <div className="mb-4 flex flex-wrap gap-3">
            {[
              { label: "Total filters", value: result.filters.length, tone: "" },
              { label: "Tier 1", value: tierCount("Tier 1"), tone: "text-success" },
              { label: "Tier 2", value: tierCount("Tier 2"), tone: "text-warning" },
              { label: "Tier 3 (display)", value: tierCount("Tier 3"), tone: "text-destructive" },
              ...(result.total_keywords_analyzed
                ? [{ label: "Keywords analysed", value: result.total_keywords_analyzed, tone: "" }]
                : []),
              ...(run.evidence.listing
                ? [{ label: "Listings profiled", value: run.evidence.listing.count, tone: "" }]
                : []),
            ].map((s) => (
              <div key={s.label} className="panel min-w-32 flex-1 px-4 py-3">
                <div className={`font-display text-2xl font-bold ${s.tone}`}>
                  {s.value.toLocaleString()}
                </div>
                <div className="text-[11px] text-muted-foreground">{s.label}</div>
              </div>
            ))}
          </div>

          {result.category_name ? (
            <p className="mb-3 text-sm">
              Category: <strong>{result.category_name}</strong>
              {result.mcat_id ? (
                <span className="ml-2 font-mono text-xs text-muted-foreground">
                  MCAT ID {result.mcat_id}
                  {result.pmcat ? ` · PMCAT ${result.pmcat.name}` : ""}
                  {result.subcat_name || result.subcat_id
                    ? ` · Subcat ${result.subcat_id ?? ""} ${result.subcat_name ?? ""}`
                    : ""}
                </span>
              ) : null}
            </p>
          ) : null}

          {run.warnings.length ? (
            <div className="mb-4 rounded-lg bg-warning-soft px-4 py-3 text-xs text-warning-foreground">
              <strong className="mb-1 block">Check these before using the output</strong>
              <ul className="list-disc pl-4 leading-relaxed">
                {run.warnings.map((w, i) => (
                  <li key={i}>{w}</li>
                ))}
              </ul>
            </div>
          ) : null}

          {filterSummary ? (
            <div className="mb-4 flex flex-wrap items-center gap-x-4 gap-y-1.5 rounded-lg border border-border bg-card px-4 py-2.5 text-xs">
              <span className="text-muted-foreground">
                <strong className="text-foreground">{filterSummary.total}</strong> filters
              </span>
              <span className="h-3 w-px bg-border" />
              {(["High", "Medium", "Low"] as const).map((c) =>
                filterSummary.byConfidence[c] ? (
                  <span key={c} className="flex items-center gap-1">
                    <span
                      className={`size-1.5 rounded-full ${
                        c === "High"
                          ? "bg-success"
                          : c === "Medium"
                            ? "bg-warning"
                            : "bg-destructive"
                      }`}
                    />
                    <strong>{filterSummary.byConfidence[c]}</strong>
                    <span className="text-muted-foreground">{c.toLowerCase()} confidence</span>
                  </span>
                ) : null,
              )}
              {filterSummary.needsIsq ? (
                <>
                  <span className="h-3 w-px bg-border" />
                  <span className="text-destructive">
                    <strong>{filterSummary.needsIsq}</strong> need{" "}
                    {filterSummary.needsIsq === 1 ? "s" : ""} a new ISQ
                  </span>
                </>
              ) : null}
              {filterSummary.noEvidence ? (
                <>
                  <span className="h-3 w-px bg-border" />
                  <span className="text-muted-foreground">
                    <strong className="text-foreground">{filterSummary.noEvidence}</strong> with no
                    linked evidence
                  </span>
                </>
              ) : null}
            </div>
          ) : null}

          <div className="mb-3 flex flex-wrap items-center gap-1 border-b-2 border-border">
            {(["table", "preview", "evidence", "raw"] as const)
              .filter((t) => t !== "evidence" || hasEvidence)
              .filter((t) => t !== "preview" || hasDesign)
              .map((t) => (
                <button
                  key={t}
                  type="button"
                  onClick={() => setTab(t)}
                  className={`-mb-0.5 border-b-2 px-4 py-2 text-sm font-medium transition-colors ${
                    tab === t
                      ? "border-primary text-primary"
                      : "border-transparent text-muted-foreground hover:text-foreground"
                  }`}
                >
                  {t === "table"
                    ? "Filter table"
                    : t === "preview"
                      ? "See it on a page"
                      : t === "evidence"
                        ? "Evidence"
                        : "Raw JSON"}
                </button>
              ))}
            <div
              className={`mb-2 ml-auto flex items-center gap-2 ${baseRun?.comparison ? "hidden" : ""}`}
            >
              {saveNote ? <span className="text-xs text-success">{saveNote}</span> : null}
              {mcats.length > 1 ? (
                <McatNav items={mcats} active={activeMcat} onSelect={selectMcat} />
              ) : null}
              <button
                type="button"
                onClick={saveResult}
                className="rounded-lg bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground transition-opacity hover:opacity-90"
              >
                {finishedMcats.length > 1
                  ? `Save all ${finishedMcats.length} MCATs`
                  : "Save results"}
              </button>
            </div>
          </div>

          {tab === "table" ? (
            <FilterTable result={result} evidence={run.evidence} hasDesign={hasDesign} />
          ) : tab === "preview" && hasDesign ? (
            <SearchPreview result={result} initialDevice={device} onDeviceChange={setDevice} />
          ) : tab === "evidence" && hasEvidence ? (
            <EvidenceView run={run} />
          ) : (
            <pre className="panel max-h-[28rem] overflow-auto p-4 font-mono text-[11px] whitespace-pre-wrap">
              {JSON.stringify(result, null, 2)}
            </pre>
          )}

          {usageLine ? (
            <p className="mt-2 font-mono text-[11px] text-muted-foreground">{usageLine}</p>
          ) : null}

          {mcats.length > 1 ? (
            <div className="mt-4 flex justify-end">
              {/* After a long table: go on to the next MCAT and come back to the top of its result. */}
              <McatNav
                items={mcats}
                active={activeMcat}
                onSelect={(i) => {
                  selectMcat(i);
                  resultRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
                }}
              />
            </div>
          ) : null}
        </section>
      ) : null}
    </main>
  );
}

function EvidenceView({ run }: { run: PipelineRun }) {
  const { tables, aggregation, listing, mining, labels } = run.evidence;
  const fmt = (n: number) => Math.round(n).toLocaleString("en-IN");
  return (
    <div className="grid gap-4">
      <p className="text-xs text-muted-foreground">
        These tables were computed in your browser and are exactly what the master prompt received.
        The model only labelled the keyword terms ({labels.length} of {mining?.terms.length ?? 0})
        and mapped listing fields.
      </p>

      {tables.length ? (
        <div className="panel p-4">
          <h3 className="label-caps mb-2">Keyword sources</h3>
          <ul className="grid gap-1 font-mono text-[11px]">
            {tables.map((t) => (
              <li key={t.source}>
                <strong>{SOURCE_LABEL[t.source]}</strong> — {describeKeywordTable(t)} · total{" "}
                {fmt(t.totalDemand)} {t.demandMetric ?? "keywords"}
                {aggregation
                  ? ` · ${aggregation.genericShare[t.source] ?? 0}% generic (no qualifier)`
                  : ""}
              </li>
            ))}
          </ul>
          {mining?.coreTerms.length ? (
            <p className="mt-2 text-[11px] text-muted-foreground">
              Core category words: {mining.coreTerms.join(", ")}
            </p>
          ) : null}
        </div>
      ) : null}

      {aggregation?.dimensions.map((d) => (
        <div key={d.name} className="panel overflow-x-auto p-4">
          <div className="mb-2 flex flex-wrap items-baseline gap-x-4 gap-y-1">
            <h3 className="font-display text-sm font-semibold">{d.name}</h3>
            {tables.map((t) =>
              d.bySource[t.source] ? (
                <span key={t.source} className="font-mono text-[11px] text-muted-foreground">
                  {SOURCE_LABEL[t.source]}: coverage {d.bySource[t.source]!.coverage}% · top value{" "}
                  {d.bySource[t.source]!.topShare}%
                </span>
              ) : null,
            )}
          </div>
          <table className="w-full border-collapse text-xs">
            <thead>
              <tr>
                <th className="label-caps border-b border-border px-2 py-1.5 text-left">Value</th>
                {tables.map((t) => (
                  <th
                    key={t.source}
                    className="label-caps border-b border-border px-2 py-1.5 text-right"
                    colSpan={t.actionMetric ? 3 : 2}
                  >
                    {SOURCE_LABEL[t.source]}
                  </th>
                ))}
              </tr>
              <tr className="text-[10px] text-muted-foreground">
                <th />
                {tables.map((t) => [
                  <th key={`${t.source}-d`} className="px-2 py-1 text-right font-normal">
                    {t.demandMetric ?? "kws"}
                  </th>,
                  <th key={`${t.source}-s`} className="px-2 py-1 text-right font-normal">
                    share
                  </th>,
                  t.actionMetric ? (
                    <th key={`${t.source}-a`} className="px-2 py-1 text-right font-normal">
                      {t.actionMetric}
                    </th>
                  ) : null,
                ])}
              </tr>
            </thead>
            <tbody>
              {d.values.slice(0, 20).map((v) => (
                <tr key={v.value} className="border-b border-border last:border-0">
                  <td className="px-2 py-1.5">{v.value}</td>
                  {tables.map((t) => {
                    const b = v.bySource[t.source];
                    return [
                      <td key={`${t.source}-d`} className="px-2 py-1.5 text-right font-mono">
                        {b ? fmt(b.demand) : "–"}
                      </td>,
                      <td key={`${t.source}-s`} className="px-2 py-1.5 text-right font-mono">
                        {b ? `${b.share}%` : "–"}
                      </td>,
                      t.actionMetric ? (
                        <td key={`${t.source}-a`} className="px-2 py-1.5 text-right font-mono">
                          {b ? fmt(b.action) : "–"}
                        </td>
                      ) : null,
                    ];
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ))}

      {listing ? (
        <div className="panel overflow-x-auto p-4">
          <h3 className="label-caps mb-2">
            Listing spec profile · {listing.count} listings
            {listing.mapped ? "" : " (raw field names)"}
          </h3>
          {listing.price ? (
            <p className="mb-2 font-mono text-[11px] text-muted-foreground">
              Price ({listing.price.n} priced
              {listing.price.unit ? `, per ${listing.price.unit}` : ""}): min ₹
              {fmt(listing.price.min)} · p25 ₹{fmt(listing.price.p25)} · median ₹
              {fmt(listing.price.median)} · p75 ₹{fmt(listing.price.p75)} · max ₹
              {fmt(listing.price.max)}
            </p>
          ) : null}
          <table className="w-full border-collapse text-xs">
            <thead>
              <tr>
                {["Spec", "Filled", "Distinct", "Most common values"].map((h) => (
                  <th key={h} className="label-caps border-b border-border px-2 py-1.5 text-left">
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {listing.fields.map((f) => (
                <tr key={f.key} className="border-b border-border align-top last:border-0">
                  <td className="px-2 py-1.5" title={f.sources.join(", ")}>
                    {f.key}
                  </td>
                  <td
                    className={`px-2 py-1.5 font-mono ${f.fillPct >= 60 ? "text-success" : f.fillPct >= 30 ? "text-warning" : "text-destructive"}`}
                  >
                    {f.fillPct}%
                  </td>
                  <td className="px-2 py-1.5 font-mono">{f.distinct}</td>
                  <td className="px-2 py-1.5 text-muted-foreground">
                    {f.top.map(([v, n]) => `${v} (${n})`).join(", ")}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
    </div>
  );
}
