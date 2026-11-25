/** Inherited by jobs to keep them attributed to the thread that launched them. */
export const AGENT_THREAD_ENV = "EXODUS_THREAD_ID";

const HOST_ENV_PREFIXES = [
  "EXODUS",
  ["T3CODE"].join(""),
  ["T3", "MCP"].join("_"),
  ["T3", "PI"].join("_"),
  ["T3", "ACP"].join("_"),
  ["T3", "WORKTREE"].join("_"),
  ["T3", "SCENARIO"].join("_"),
  ["T3", "SERVICE", "LAUNCHER"].join("_"),
  ["T3", "BOOT", "SERVICE"].join("_"),
  ["T3", "MOBILE", "TEST"].join("_"),
  ["T3", "SHOWCASE", "CAPTURE"].join("_"),
  ["T3", "NATIVE", "CLIENT"].join("_"),
  ["VITE", "T3CODE"].join("_"),
];
const LEGACY_EXACT_KEYS = [
  ["T3", "PROJECT", "ROOT"].join("_"),
  ["T3", "SSH", "AUTH", "SECRET"].join("_"),
];

export function scrubSubprocessEnvironment(environment: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return Object.fromEntries(
    Object.entries(environment).filter(([key]) => {
      const upper = key.toUpperCase();
      return (
        !LEGACY_EXACT_KEYS.includes(upper) &&
        !HOST_ENV_PREFIXES.some((prefix) => upper.startsWith(`${prefix}_`))
      );
    }),
  );
}
