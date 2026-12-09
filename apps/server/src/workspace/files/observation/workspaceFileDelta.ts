// @effect-diagnostics nodeBuiltinImport:off -- ignore files are resolved relative to the subscribed workspace.
import * as NodePath from "node:path";
import { ObservationInstant } from "@exodus/contracts/observation";
import type { NormalizedObservationFactInput } from "@exodus/observation-core/collector";
import * as DateTime from "effect/DateTime";
import { classifyWorkspaceFileChanges } from "./workspaceFileChanges.ts";
import {
  readIgnorePolicy,
  readWorkspaceFileEntry,
  scanWorkspaceFileRoot,
  type LiveEntry,
} from "./workspaceFileSnapshot.ts";
import {
  passesWorkspaceFileFilter,
  type CanonicalWorkspaceFileConfig,
  type WorkspaceFileEntityState,
  type IgnoreRule,
} from "./workspaceFileSource.ts";

const instant = (ms: number) =>
  ObservationInstant.make(DateTime.formatIso(DateTime.makeUnsafe(ms)));
interface WorkspaceFileDelta {
  readonly rules: ReadonlyArray<IgnoreRule>;
  readonly retryRules: boolean;
  readonly replacement: ReadonlyMap<string, WorkspaceFileEntityState> | undefined;
  readonly facts: ReadonlyArray<NormalizedObservationFactInput>;
  readonly selfWrites: ReadonlyArray<WorkspaceFileEntityState>;
  readonly at: ObservationInstant;
  readonly reason: string | null;
  readonly indexUpdates: ReadonlyMap<string, WorkspaceFileEntityState>;
  readonly inodeUpdates: ReadonlyMap<string, string>;
  readonly retain: ReadonlySet<string>;
}

// Reads one subscription's filesystem changes without writing its live index, cursor or ledger.
export const readWorkspaceFileDelta = async ({
  resolved,
  config,
  rules,
  directoryBudget,
  fileBudget,
  index,
  inodes,
  paths,
  renames,
  refreshRules,
  now,
}: {
  readonly resolved: { readonly root: string; readonly roots: ReadonlySet<string> };
  readonly config: CanonicalWorkspaceFileConfig;
  readonly rules: ReadonlyArray<IgnoreRule>;
  readonly directoryBudget: number;
  readonly fileBudget: number;
  readonly index: ReadonlyMap<string, WorkspaceFileEntityState>;
  readonly inodes: ReadonlyMap<string, string>;
  readonly paths: readonly string[];
  readonly renames: readonly { readonly from: string; readonly to: string }[];
  readonly refreshRules: boolean;
  readonly now: () => number;
}): Promise<WorkspaceFileDelta> => {
  const previous = new Map<string, WorkspaceFileEntityState>();
  for (const relativePath of new Set([
    ...paths,
    ...renames.flatMap((rename) => [rename.from, rename.to]),
  ])) {
    const state = index.get(relativePath);
    if (state !== undefined) previous.set(relativePath, state);
  }
  const live = new Map<string, LiveEntry>();
  const inodeUpdates = new Map<string, string>();
  const retain = new Set<string>();
  const candidates = new Map<string, LiveEntry>();
  let refresh = refreshRules;
  const hasRulesBelow = (dir: string) =>
    rules.some(({ directory }) => directory === dir || directory.startsWith(dir + "/"));
  for (const relativePath of paths) {
    const entry = await readWorkspaceFileEntry(resolved.root, relativePath);
    if (entry === "unreadable") {
      retain.add(relativePath);
      previous.delete(relativePath);
    } else if (entry !== "missing") {
      candidates.set(relativePath, entry);
      // A moved-in subtree can bring rules without a separate file notification.
      // Ordinary mkdir must not rehash the entire workspace.
      if (config.respectGitignore && !refresh && entry.entryKind === "directory") {
        if (hasRulesBelow(relativePath)) refresh = true;
        else {
          const detected = await readIgnorePolicy(
            NodePath.join(resolved.root, relativePath),
            directoryBudget,
          );
          refresh = !detected.complete || detected.rules.length > 0;
        }
      }
    } else if (config.respectGitignore && hasRulesBelow(relativePath)) refresh = true;
  }
  refresh = config.respectGitignore && refresh;
  const policy = refresh
    ? await readIgnorePolicy(resolved.root, directoryBudget, config)
    : { rules, complete: true };
  const nextRules = policy.rules;
  if (!policy.complete)
    return {
      rules,
      retryRules: true,
      replacement: undefined,
      facts: [],
      selfWrites: [],
      at: instant(now()),
      reason: "ignore rules could not be read completely",
      indexUpdates: new Map(),
      inodeUpdates,
      retain,
    };
  const visible = (name: string, directory: boolean) => {
    for (let i = name.indexOf("/"); i !== -1; i = name.indexOf("/", i + 1))
      if (!passesWorkspaceFileFilter(config, nextRules, name.slice(0, i), true)) return false;
    return passesWorkspaceFileFilter(config, nextRules, name, directory);
  };
  for (const [name, priorState] of previous)
    if (!visible(name, priorState.entryKind === "directory")) previous.delete(name);
  for (const [name, entry] of candidates) {
    if (!visible(name, entry.entryKind === "directory")) continue;
    live.set(name, entry);
    inodeUpdates.set(name, entry.ino);
  }
  const scanned = refresh
    ? await scanWorkspaceFileRoot(resolved.root, config, nextRules, directoryBudget, fileBudget)
    : undefined;
  const observedAtMs = now();
  const at = instant(observedAtMs);
  const classified = classifyWorkspaceFileChanges(
    previous,
    live,
    (relativePath) => inodeUpdates.get(relativePath) ?? inodes.get(relativePath),
    renames.filter((r) => visible(r.from, false) && visible(r.to, false)),
    resolved.roots,
    at,
    observedAtMs,
    true,
  );
  const complete =
    scanned !== undefined && scanned.truncated === null && scanned.unreadable.length === 0;
  const replacement =
    !complete || scanned === undefined
      ? undefined
      : classifyWorkspaceFileChanges(
          new Map([...index].filter(([name]) => scanned.entries.has(name))),
          scanned.entries,
          (name) => scanned.entries.get(name)?.ino,
          [],
          resolved.roots,
          at,
          observedAtMs,
          false,
          { seedUnseen: true, inferRenames: false },
        ).index;
  if (replacement && scanned)
    for (const [name, entry] of scanned.entries) inodeUpdates.set(name, entry.ino);

  return {
    rules: nextRules,
    retryRules: false,
    replacement,
    facts: classified.external,
    selfWrites: classified.selfWrites,
    at,
    reason:
      scanned && !complete
        ? "ignore rules changed during incomplete workspace coverage"
        : retain.size > 0
          ? "file read failed"
          : null,
    indexUpdates: classified.index,
    inodeUpdates,
    retain,
  };
};
