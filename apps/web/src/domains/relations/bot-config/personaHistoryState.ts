import type {
  BotArchiveImpact,
  BotDeletionJobProgress,
  PersonaDocumentView,
  PersonaHistoryEntry,
  PersonaHistoryQueryResponse,
} from "@exodus/contracts/bot";
import type { CommandEnvelope } from "@exodus/contracts/protocol/command";
import type { Bot, Revision } from "@exodus/contracts/protocol/identity";
import type * as Cause from "effect/Cause";
import { msg } from "gt-react";
import { m } from "~/i18n/messages";
import type { BotPersonaHistorySlice } from "./botConfigAdapter";
import { formatBotConfigFailureCause } from "./botConfigCommands";
import type { PersonaDocumentKind } from "./botConfigTypes";

export const HISTORY_PAGE_LIMIT = 10;

export const BOT_CONFIG_DOMAIN_FIELDS = [
  "bots",
  "botReadiness",
  "conversations",
  "bindings",
  "currentBindings",
  "grants",
  "projectGrantRequests",
  "managedSkills",
  "skillConfigs",
  "rooms",
  "roomMembers",
  "workItems",
  "workAttempts",
] as const;

export interface PersonaSessionState {
  readonly loading: boolean;
  readonly error: string | null;
  readonly documents: PersonaDocumentView | null;
  readonly historyByKind: Partial<Record<PersonaDocumentKind, PersonaHistoryState>>;
}

export interface LifecycleFetchState {
  readonly forLifecycle: Bot["lifecycle"] | null;
  readonly status: "idle" | "loading" | "error" | "ready";
  readonly archiveImpact: BotArchiveImpact | null;
  readonly deletionProgress: BotDeletionJobProgress | null;
  readonly error: string | null;
}

export type SaveFeedback =
  | { readonly status: "saving"; readonly requestId: CommandEnvelope["requestId"] }
  | { readonly status: "saved" }
  | { readonly status: "error"; readonly error: string };

export function initialPersonaSessionState(): PersonaSessionState {
  return { loading: true, error: null, documents: null, historyByKind: {} };
}

export function initialLifecycleFetchState(lifecycle: Bot["lifecycle"]): LifecycleFetchState {
  return {
    forLifecycle: null,
    status: lifecycle === "active" ? "loading" : "idle",
    archiveImpact: null,
    deletionProgress: null,
    error: null,
  };
}

export interface PersonaHistoryState extends BotPersonaHistorySlice {
  readonly nextBeforeRevision?: Revision;
}

function mergeHistoryEntries(
  existing: ReadonlyArray<PersonaHistoryEntry>,
  incoming: ReadonlyArray<PersonaHistoryEntry>,
): ReadonlyArray<PersonaHistoryEntry> {
  const cachedContent = new Map<number, string>();
  const byRevision = new Map<number, PersonaHistoryEntry>();
  for (const entry of existing) {
    byRevision.set(entry.revision, entry);
    if (entry.content !== undefined) cachedContent.set(entry.revision, entry.content);
  }
  for (const entry of incoming) {
    const content = cachedContent.get(entry.revision);
    byRevision.set(
      entry.revision,
      entry.content === undefined && content !== undefined ? { ...entry, content } : entry,
    );
  }
  return [...byRevision.values()].sort((a, b) => b.revision - a.revision);
}

type AtomCommandOutcome<A> =
  | { readonly _tag: "Success"; readonly value: A }
  | { readonly _tag: "Failure"; readonly cause: Cause.Cause<unknown> };

export function applyHistoryPageResult(
  previous: PersonaHistoryState | undefined,
  result: AtomCommandOutcome<PersonaHistoryQueryResponse>,
): PersonaHistoryState {
  const kept = {
    ...(previous?.loadingRevisions ? { loadingRevisions: previous.loadingRevisions } : {}),
    ...(previous?.revisionErrors ? { revisionErrors: previous.revisionErrors } : {}),
  };
  if (result._tag === "Failure") {
    return {
      ...kept,
      entries: previous?.entries ?? [],
      hasMore: previous?.hasMore ?? false,
      loading: false,
      error: formatBotConfigFailureCause(result.cause),
      ...(previous?.nextBeforeRevision === undefined
        ? {}
        : { nextBeforeRevision: previous.nextBeforeRevision }),
    };
  }
  return {
    ...kept,
    entries: mergeHistoryEntries(previous?.entries ?? [], result.value.entries),
    hasMore: result.value.hasMore ?? false,
    loading: false,
    error: null,
    ...(result.value.nextBeforeRevision === undefined
      ? {}
      : { nextBeforeRevision: result.value.nextBeforeRevision }),
  };
}

export function applyInspectResult(
  previous: PersonaHistoryState | undefined,
  revision: Revision,
  revisionRaw: string,
  result: AtomCommandOutcome<PersonaHistoryQueryResponse>,
): PersonaHistoryState {
  const base = previous ?? { entries: [] };
  const loadingRevisions = { ...base.loadingRevisions };
  delete loadingRevisions[revisionRaw];
  const revisionErrors = { ...base.revisionErrors };
  if (result._tag === "Failure") {
    revisionErrors[revisionRaw] = formatBotConfigFailureCause(result.cause);
    return { ...base, loadingRevisions, revisionErrors };
  }
  const matched = result.value.entries.find((entry) => entry.revision === revision);
  if (matched === undefined) revisionErrors[revisionRaw] = m(msg("Revision content unavailable."));
  else delete revisionErrors[revisionRaw];
  return {
    ...base,
    entries: matched === undefined ? base.entries : mergeHistoryEntries(base.entries, [matched]),
    loadingRevisions,
    revisionErrors,
  };
}
