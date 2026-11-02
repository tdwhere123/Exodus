/**
 * CodingProfile: Durable Extension bundle for software-development work.
 * Mounts on the sole Pi Durable Conversation/Task chain — no second Agent Loop,
 * SessionManager, rpc mode, or background Scheduler.
 */
import {
  createCodingTools,
  type ReadToolOptions,
} from "@earendil-works/pi-durable/tools";
import {
  defineExtension,
  section,
  type Extension,
  type ToolRegistration,
} from "@earendil-works/pi-durable";
import type { LoadedSkill } from "../../skills/types.js";
import { createCodingBudgetTracker, type CodingBudgetLimits } from "./budget.js";
import {
  CODING_SECTION_ORDER,
  loadProjectAgentsFiles,
  loadPromptTemplates,
  renderProjectAgentsSection,
  renderPromptTemplateSection,
  renderSkillAdsSection,
  skillAdsFromEnabled,
  type CodingContextBundle,
  type LoadProjectAgentsOptions,
} from "./context-priority.js";
import {
  createSearchTools,
  DURABLE_CODING_TOOL_NAMES,
  SEARCH_TOOL_NAMES,
} from "./search-tools.js";

export type CodingProfileOptions = {
  /** Workspace root for AGENTS* discovery (must be inside allowedRoots). */
  readonly workspaceRoot: string;
  /** Conversation cwd (defaults to workspaceRoot). */
  readonly cwd?: string;
  /** Roots that resource loads must stay inside. */
  readonly allowedRoots: readonly string[];
  /** Prompt template directories (optional; each must be inside allowedRoots). */
  readonly promptRoots?: readonly string[];
  /** Already-resolved enabled skills (EX-027); ads only. */
  readonly enabledSkills?: readonly LoadedSkill[];
  /** Soft tool-call budget (not Policy). */
  readonly budget?: CodingBudgetLimits;
  /** Forwarded to Durable createCodingTools (e.g. image processor). */
  readonly readToolOptions?: ReadToolOptions;
  /**
   * When false, omit Durable read/write/edit/bash (tests that only need search).
   * Default true.
   */
  readonly includeDurableCodingTools?: boolean;
  /** When false, omit grep/find/ls. Default true. */
  readonly includeSearchTools?: boolean;
};

export type CodingProfile = {
  readonly extension: Extension;
  readonly toolNames: readonly string[];
  readonly context: CodingContextBundle;
  readonly budget: ReturnType<typeof createCodingBudgetTracker>;
  readonly sectionOrder: typeof CODING_SECTION_ORDER;
};

export const CODING_PROFILE_EXTENSION_NAME = "exodus.coding-profile";

/**
 * Build the CodingProfile extension + resolved resource bundle.
 * Tools still require Policy admission (012) and ExecutionEnv (013) at invoke time.
 */
export function createCodingProfile(options: CodingProfileOptions): CodingProfile {
  const cwd = options.cwd ?? options.workspaceRoot;
  const agentsOpts: LoadProjectAgentsOptions = {
    workspaceRoot: options.workspaceRoot,
    cwd,
    allowedRoots: options.allowedRoots,
  };
  const agentsFiles = loadProjectAgentsFiles(agentsOpts);
  const skillAds = skillAdsFromEnabled(options.enabledSkills ?? []);
  const promptTemplates = loadPromptTemplates({
    promptRoots: options.promptRoots ?? [],
    allowedRoots: options.allowedRoots,
  });
  const context: CodingContextBundle = {
    agentsFiles,
    skillAds,
    promptTemplates,
  };

  const budget = createCodingBudgetTracker(options.budget ?? {});
  const tools: ToolRegistration[] = [];

  if (options.includeDurableCodingTools !== false) {
    const codingExt = createCodingTools(options.readToolOptions ?? {});
    tools.push(...(codingExt.tools ?? []));
  }
  if (options.includeSearchTools !== false) {
    tools.push(...createSearchTools({ budget }));
  }

  const agentsText = renderProjectAgentsSection(agentsFiles);
  const skillsText = renderSkillAdsSection(skillAds);
  const promptsText = renderPromptTemplateSection(promptTemplates);

  const sections = [
    section(
      "exodus_identity",
      () =>
        "You are an Exodus coding agent on the Pi Durable runtime. Follow authorization, Policy, and ExecutionEnv boundaries. Prefer structured grep/find/ls over shell search when available.",
    ),
  ];
  if (agentsText) {
    sections.push(section("project_agents", () => agentsText));
  }
  if (skillsText) {
    sections.push(section("skill_ads", () => skillsText));
  }
  if (promptsText) {
    sections.push(section("prompt_templates", () => promptsText));
  }

  const extension = defineExtension({
    name: CODING_PROFILE_EXTENSION_NAME,
    tools,
    sections,
  });

  const toolNames = tools.map((t) => t.name);
  return {
    extension,
    toolNames,
    context,
    budget,
    sectionOrder: CODING_SECTION_ORDER,
  };
}

/** Manifest of tools/resources for docs and eval. */
export function codingProfileManifest(profile: CodingProfile): {
  extensionName: string;
  durableCodingTools: readonly string[];
  searchTools: readonly string[];
  selectedTools: readonly string[];
  sectionOrder: readonly string[];
  agentsFiles: readonly string[];
  skillAds: readonly string[];
  promptTemplates: readonly string[];
  budgetLimits: CodingBudgetLimits;
} {
  return {
    extensionName: CODING_PROFILE_EXTENSION_NAME,
    durableCodingTools: DURABLE_CODING_TOOL_NAMES,
    searchTools: SEARCH_TOOL_NAMES,
    selectedTools: profile.toolNames,
    sectionOrder: [...profile.sectionOrder],
    agentsFiles: profile.context.agentsFiles.map((f) => f.relativePath),
    skillAds: profile.context.skillAds.map((s) => s.name),
    promptTemplates: profile.context.promptTemplates.map((t) => t.name),
    budgetLimits: profile.budget.limits,
  };
}

export type { CodingBudgetLimits };
