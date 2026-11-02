/**
 * Structured search tools (grep / find / ls) for the Durable coding profile.
 * Inspired by @earendil-works/pi-coding-agent@1.4.0 MIT tools of the same names;
 * reimplemented against ExecutionEnv + @exodus/workspace-search (no AgentSession).
 */
import type { Context } from "@earendil-works/chord";
import { Type } from "@earendil-works/pi-ai";
import {
  defineTool,
  type ToolExecutionApi,
  type ToolRegistration,
} from "@earendil-works/pi-durable";
import {
  findWorkspace,
  formatFindResult,
  formatGrepResult,
  formatLsResult,
  grepWorkspace,
  listWorkspaceDir,
} from "@exodus/workspace-search";
import { workspaceOpsFromEnv } from "./env-ops.js";
import type { CodingBudgetTracker } from "./budget.js";

function requireEnv(api: ToolExecutionApi): NonNullable<ToolExecutionApi["env"]> {
  if (api.env === undefined) throw new Error("No execution environment is configured");
  return api.env;
}

async function resolveSearchRoot(
  env: NonNullable<ToolExecutionApi["env"]>,
  relativeOrAbs: string | undefined,
  context: Context,
): Promise<string> {
  const target = relativeOrAbs && relativeOrAbs.length > 0 ? relativeOrAbs : ".";
  const info = await env.fileInfo(target, context);
  if (!info.ok) throw info.error;
  return info.value.path;
}

const grepSchema = Type.Object({
  pattern: Type.String({ description: "Search pattern (regex unless literal=true)" }),
  path: Type.Optional(Type.String({ description: "Directory or file to search under" })),
  glob: Type.Optional(Type.String({ description: "Glob filter for relative paths" })),
  ignoreCase: Type.Optional(Type.Boolean()),
  literal: Type.Optional(Type.Boolean()),
  context: Type.Optional(Type.Number({ description: "Context lines around each match" })),
  limit: Type.Optional(Type.Number({ description: "Max matches (default 100)" })),
});

const findSchema = Type.Object({
  pattern: Type.String({ description: "Glob pattern for file names/paths" }),
  path: Type.Optional(Type.String({ description: "Root directory" })),
  limit: Type.Optional(Type.Number({ description: "Max results (default 200)" })),
});

const lsSchema = Type.Object({
  path: Type.Optional(Type.String({ description: "Directory to list (default: .)" })),
  limit: Type.Optional(Type.Number({ description: "Max entries (default 500)" })),
});

export type SearchToolOptions = {
  readonly budget?: CodingBudgetTracker;
};

export function createGrepTool(options: SearchToolOptions = {}): ToolRegistration {
  return defineTool({
    name: "grep",
    description:
      "Search file contents for a pattern under the execution sandbox (structured; no shell). Respects path gates. Prefer over bash grep when available.",
    parameters: grepSchema,
    async execute(args, api, context) {
      options.budget?.assertWithinBudget("grep");
      const env = requireEnv(api);
      const root = await resolveSearchRoot(env, args.path, context);
      const ops = workspaceOpsFromEnv(env, context);
      const result = await grepWorkspace(ops, {
        pattern: args.pattern,
        root,
        ...(args.glob !== undefined ? { glob: args.glob } : {}),
        ...(args.ignoreCase !== undefined ? { ignoreCase: args.ignoreCase } : {}),
        ...(args.literal !== undefined ? { literal: args.literal } : {}),
        ...(args.context !== undefined ? { context: args.context } : {}),
        ...(args.limit !== undefined ? { limit: args.limit } : {}),
      });
      options.budget?.recordToolCall("grep");
      const text = formatGrepResult(result);
      return {
        output: [{ type: "text" as const, text }],
        structuredOutput: {
          matchCount: result.matches.length,
          matchLimitReached: result.matchLimitReached,
          filesScanned: result.filesScanned,
        },
      };
    },
  });
}

export function createFindTool(options: SearchToolOptions = {}): ToolRegistration {
  return defineTool({
    name: "find",
    description:
      "Find files by glob pattern under the execution sandbox (structured; no shell). Prefer over bash find when available.",
    parameters: findSchema,
    async execute(args, api, context) {
      options.budget?.assertWithinBudget("find");
      const env = requireEnv(api);
      const root = await resolveSearchRoot(env, args.path, context);
      const ops = workspaceOpsFromEnv(env, context);
      const result = await findWorkspace(ops, {
        pattern: args.pattern,
        root,
        ...(args.limit !== undefined ? { limit: args.limit } : {}),
      });
      options.budget?.recordToolCall("find");
      return {
        output: [{ type: "text" as const, text: formatFindResult(result) }],
        structuredOutput: {
          count: result.paths.length,
          resultLimitReached: result.resultLimitReached,
        },
      };
    },
  });
}

export function createLsTool(options: SearchToolOptions = {}): ToolRegistration {
  return defineTool({
    name: "ls",
    description:
      "List directory contents under the execution sandbox (structured; no shell). Prefer over bash ls when available.",
    parameters: lsSchema,
    async execute(args, api, context) {
      options.budget?.assertWithinBudget("ls");
      const env = requireEnv(api);
      const absolutePath = await resolveSearchRoot(env, args.path, context);
      const ops = workspaceOpsFromEnv(env, context);
      const result = await listWorkspaceDir(ops, {
        absolutePath,
        ...(args.limit !== undefined ? { limit: args.limit } : {}),
      });
      options.budget?.recordToolCall("ls");
      return {
        output: [{ type: "text" as const, text: formatLsResult(result) }],
        structuredOutput: {
          count: result.entries.length,
          entryLimitReached: result.entryLimitReached,
        },
      };
    },
  });
}

export function createSearchTools(options: SearchToolOptions = {}): ToolRegistration[] {
  return [createGrepTool(options), createFindTool(options), createLsTool(options)];
}

export const SEARCH_TOOL_NAMES = ["grep", "find", "ls"] as const;
export const DURABLE_CODING_TOOL_NAMES = ["read", "write", "edit", "bash"] as const;
