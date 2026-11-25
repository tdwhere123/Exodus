/** Inherited by jobs to keep them attributed to the thread that launched them. */
export const AGENT_THREAD_ENV = "EXODUS_THREAD_ID";

const HOST_ENV_PREFIXES = ["EXODUS", "T3CODE", "T3_MCP", "T3_PI", "T3_ACP", "T3_WORKTREE"];
const LEGACY_PROJECT_ROOT = ["T3", "PROJECT", "ROOT"].join("_");

export function scrubSubprocessEnvironment(environment: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return Object.fromEntries(
    Object.entries(environment).filter(([key]) => {
      const upper = key.toUpperCase();
      return (
        upper !== LEGACY_PROJECT_ROOT &&
        !HOST_ENV_PREFIXES.some((prefix) => upper.startsWith(`${prefix}_`))
      );
    }),
  );
}
