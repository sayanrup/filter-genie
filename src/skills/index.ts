/*
 * Skill registry. Every prompt the app sends is assembled from these markdown files:
 *   system prompt = base.md  +  the "## Prompt" section of each skill listed for that stage.
 * Edit a single .md file to change one layer's behaviour; the "View prompts" panel shows the result.
 */
import base from "./base.md?raw";
import s01 from "./01-parse-keyword-files.md?raw";
import s02 from "./02-derive-specs-from-keywords.md?raw";
import s03 from "./03-demand-aggregation.md?raw";
import s04 from "./04-parse-product-json.md?raw";
import s05 from "./05-listing-spec-profile.md?raw";
import s06 from "./06-context-and-ranking.md?raw";
import s07 from "./07-filter-design-brief.md?raw";
import s08 from "./08-scoring-and-tiering.md?raw";
import s09 from "./09-filter-options-and-ui.md?raw";
import s10 from "./10-rationale-and-output.md?raw";
import s11 from "./11-output-validation.md?raw";
import s12 from "./12-mcat-scope.md?raw";
import s13 from "./13-mcat-labelling.md?raw";
import s14 from "./14-numeric-ranges.md?raw";
import s15 from "./15-select-isqs.md?raw";
import s16 from "./16-same-value.md?raw";
import s17 from "./17-number-check.md?raw";
import s18 from "./18-value-lists.md?raw";
import s19 from "./19-word-values.md?raw";

export interface SkillDoc {
  id: string;
  file: string;
  title: string;
  markdown: string;
  prompt: string;
}

/** The text under "## Prompt", up to the next level-2 heading. HTML comments are dropped. */
export function promptSection(md: string): string {
  const lines = md.replace(/<!--[\s\S]*?-->/g, "").split(/\r?\n/);
  const start = lines.findIndex((l) => /^##\s+prompt\s*$/i.test(l.trim()));
  if (start === -1) return "";
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((l) => /^##\s+/.test(l));
  return (end === -1 ? rest : rest.slice(0, end)).join("\n").trim();
}

function doc(id: string, file: string, markdown: string): SkillDoc {
  const title = markdown.match(/^#\s+(.+)$/m)?.[1]?.trim() ?? file;
  return { id, file, title, markdown, prompt: promptSection(markdown) };
}

export const SKILLS = {
  base: doc("base", "base.md", base),
  parseKeywords: doc("parseKeywords", "01-parse-keyword-files.md", s01),
  deriveSpecs: doc("deriveSpecs", "02-derive-specs-from-keywords.md", s02),
  aggregation: doc("aggregation", "03-demand-aggregation.md", s03),
  parseProducts: doc("parseProducts", "04-parse-product-json.md", s04),
  listingProfile: doc("listingProfile", "05-listing-spec-profile.md", s05),
  contextRanking: doc("contextRanking", "06-context-and-ranking.md", s06),
  designBrief: doc("designBrief", "07-filter-design-brief.md", s07),
  scoring: doc("scoring", "08-scoring-and-tiering.md", s08),
  options: doc("options", "09-filter-options-and-ui.md", s09),
  output: doc("output", "10-rationale-and-output.md", s10),
  validation: doc("validation", "11-output-validation.md", s11),
  mcatScope: doc("mcatScope", "12-mcat-scope.md", s12),
  mcatLabelling: doc("mcatLabelling", "13-mcat-labelling.md", s13),
  numericRanges: doc("numericRanges", "14-numeric-ranges.md", s14),
  selectIsqs: doc("selectIsqs", "15-select-isqs.md", s15),
  sameValue: doc("sameValue", "16-same-value.md", s16),
  numberCheck: doc("numberCheck", "17-number-check.md", s17),
  valueLists: doc("valueLists", "18-value-lists.md", s18),
  wordValues: doc("wordValues", "19-word-values.md", s19),
} satisfies Record<string, SkillDoc>;

export type SkillId = keyof typeof SKILLS;

export type StageId =
  "label" | "fields" | "design" | "ranges" | "spelling" | "lists" | "numbers" | "words" | "select";

/** Which skill docs make up each stage's system prompt, in order (base.md is always first). */
export const STAGES: Record<StageId, { title: string; skills: SkillId[] }> = {
  label: { title: "Keyword term labelling", skills: ["deriveSpecs"] },
  fields: { title: "Listing field mapping", skills: ["parseProducts"] },
  design: {
    title: "Master prompt — filter design",
    skills: [
      "designBrief",
      "parseKeywords",
      "aggregation",
      "contextRanking",
      "listingProfile",
      "scoring",
      "options",
      "output",
    ],
  },
  ranges: { title: "Numeric ranges — lower and upper bounds", skills: ["numericRanges"] },
  spelling: { title: "Look-alike values — which are misspellings", skills: ["sameValue"] },
  lists: { title: "Numeric ISQs — write their value lists", skills: ["valueLists"] },
  numbers: { title: "Numeric values — which make no sense", skills: ["numberCheck"] },
  words: { title: "Word values — one choice each", skills: ["wordValues"] },
  select: { title: "Category document — pair ISQs and values", skills: ["selectIsqs"] },
};

const DIVIDER = "\n\n---\n\n";

/**
 * Skills added to a stage only when a subcategory is run MCAT by MCAT (see skill 12). They are placed
 * right after the stage's opening skill, so the rest of the method is read with the scope in mind.
 */
export const MCAT_SKILLS: Partial<Record<StageId, SkillId[]>> = {
  label: ["mcatLabelling"],
  design: ["mcatScope"],
};

export function stageSkills(
  stage: StageId,
  exclude: SkillId[] = [],
  include: SkillId[] = [],
): SkillDoc[] {
  const [first, ...rest] = STAGES[stage].skills.filter((id) => !exclude.includes(id));
  const ids = first ? [first, ...include, ...rest] : include;
  return [SKILLS.base, ...ids.map((id) => SKILLS[id])];
}

export function composeSystemPrompt(
  stage: StageId,
  exclude: SkillId[] = [],
  include: SkillId[] = [],
): string {
  return stageSkills(stage, exclude, include)
    .map((s) => s.prompt)
    .filter(Boolean)
    .join(DIVIDER);
}
