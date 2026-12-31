import { type SegmentCommand, SegmentSwitchProjectCommand } from "@exodus/contracts/conversation";
import type {
  BindingId,
  BotId,
  ConversationId,
  EntityVersion,
  ProjectId,
} from "@exodus/contracts/protocol/identity";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import { hasUnsafeHandoffReplay } from "../handoff/handoffEvidence.ts";
import { readSegmentProjectInTx } from "../segment/segmentStore.ts";
import {
  canonicalLocalWorkLocation,
  checkWorkLocationSwitchInTx,
  readWorkLocationPolicyInTx,
} from "../../workspace/location/workLocationPolicy.ts";
import {
  assertMainMatterInTx,
  hasActiveProjectGrantInTx,
  type MainBindingRow,
  type readCurrentMainBindingInTx,
  readMainSegmentInTx,
} from "./mainStore.ts";

const invalid = { _tag: "target_invalidated" } as const;
const unavailable = { _tag: "configuration_unavailable" } as const;

export interface MainContextSelection {
  readonly sourceBindingId: BindingId;
  readonly pointerVersion: EntityVersion;
  readonly targetBindingId: BindingId;
  readonly targetVersion: EntityVersion;
}

interface TopicScopeRow {
  readonly bindingId: BindingId | null;
  readonly matterId: string | null;
  readonly projectId: ProjectId | null;
  readonly environmentId: string;
  readonly projectCwd: string | null;
}

function isCurrentTopicScope(current: MainBindingRow, scope: TopicScopeRow): boolean {
  if (current.matterId === null) {
    return scope.matterId === null && scope.bindingId === current.bindingId;
  }
  return (
    scope.matterId === current.matterId &&
    scope.projectId === current.projectId &&
    scope.environmentId === current.environmentId &&
    (current.projectId === null || scope.projectCwd === current.cwd)
  );
}

const resolveTopicScopeTargetInTx = Effect.fn("MainContext.resolveTopicScope")(function* (
  current: MainBindingRow,
  scope: TopicScopeRow,
  purpose: "resume" | "lookup",
) {
  const candidate =
    scope.matterId === null && scope.bindingId !== null
      ? yield* readMainSegmentInTx(current.conversationId, current.botId, {
          bindingId: scope.bindingId,
        })
      : undefined;
  if (scope.matterId === null && candidate === undefined) return undefined;
  const selected = yield* selectMainContextInTx(
    current.conversationId,
    current.botId,
    candidate !== undefined
      ? candidate
      : {
          projectId: scope.projectId,
          matterId: scope.matterId,
          cwd: scope.projectCwd ?? undefined,
        },
    candidate ?? "latest",
  );
  const target = selected.selectedBinding;
  if (
    target === undefined ||
    selected.replaceBinding ||
    target.bindingId === current.bindingId ||
    (target.projectId !== null &&
      !(yield* hasActiveProjectGrantInTx(current.botId, target.projectId)))
  )
    return undefined;
  if (purpose === "resume") {
    yield* assertMainMatterInTx(target.matterId);
    yield* checkWorkLocationSwitchInTx(current.conversationId, target.bindingId);
  } else if (target.matterId !== null) {
    const sql = yield* SqlClient.SqlClient;
    const [readable] = yield* sql`SELECT 1 FROM exodus_matters
      WHERE matter_id=${target.matterId} AND (status IN ('active','ongoing') OR
        (manager_bot_id=${current.botId} AND status IN ('paused','completed')))`;
    if (!readable) return undefined;
  }
  return target.bindingId;
});

// Match the user's own words without widening the source segment's history scope.
// Neither snippets nor candidate identities return to the requesting model.
export const findMainContextByTopicInTx = Effect.fn("MainContext.findByTopic")(function* (
  current: MainBindingRow,
  text: string,
  topic: string,
  purpose: "resume" | "lookup" = "resume",
) {
  const needle = topic.trim();
  if (!needle || !text.toLowerCase().includes(needle.toLowerCase())) return undefined;
  const sql = yield* SqlClient.SqlClient;
  const scopes = yield* sql<TopicScopeRow>`
    SELECT DISTINCT
      CASE WHEN b.matter_id IS NULL THEN b.binding_id ELSE NULL END AS bindingId,
      b.matter_id AS matterId,
      b.project_id AS projectId,
      b.environment_id AS environmentId,
      CASE WHEN b.project_id IS NULL THEN NULL ELSE b.cwd END AS projectCwd
    FROM exodus_execution_bindings b
    WHERE b.bot_id=${current.botId} AND b.conversation_id=${current.conversationId}
      AND b.kind='bot_main' AND b.environment_id='local' AND b.status='valid'
      AND b.binding_id<>${current.bindingId}
      AND EXISTS (
        SELECT 1 FROM exodus_messages m
        JOIN exodus_source_refs ref ON ref.source_id='main-message:' || m.message_id
          AND ref.native_scope_id=m.thread_id AND ref.native_id=m.message_id
        WHERE m.thread_id=b.thread_id AND m.role='user' AND ref.author_kind='user'
          AND ref.deleted_at IS NULL AND ref.publication_status='committed'
          AND instr(lower(json_extract(m.payload_json,'$.text')),lower(${needle}))>0
      )`;
  let match: BindingId | undefined;
  for (const scope of scopes) {
    if (isCurrentTopicScope(current, scope)) continue;
    const resolved = yield* resolveTopicScopeTargetInTx(current, scope, purpose).pipe(
      Effect.catchTags({
        target_invalidated: () => Effect.undefined,
        permission_denied: () => Effect.undefined,
        configuration_unavailable: () => Effect.undefined,
      }),
    );
    if (resolved === undefined) continue;
    if (match !== undefined) return undefined;
    match = resolved;
  }
  return match;
});

// Omission keeps the current focus. Explicit null selects everyday conversation.
function resolveMatter(current: MainBindingRow | undefined, requested: string | null | undefined) {
  return requested === undefined ? (current?.matterId ?? null) : requested;
}

// Only a scope lookup can choose the latest segment. A pinned segment (or a
// deliberate fresh start) must never silently fall back to another one.
const selectMainContextInTx = Effect.fn("MainContext.select")(function* (
  conversationId: ConversationId,
  botId: BotId,
  scope: { projectId: ProjectId | null; matterId: string | null; cwd: string | undefined },
  selection: "latest" | MainBindingRow | undefined,
) {
  const { projectId, matterId, cwd } = scope;
  const selectedBinding =
    selection === "latest"
      ? yield* readMainSegmentInTx(conversationId, botId, {
          projectId,
          matterId,
          ...(cwd === undefined ? {} : { cwd }),
        })
      : selection;
  if (
    selectedBinding !== undefined &&
    (selectedBinding.botId !== botId ||
      selectedBinding.conversationId !== conversationId ||
      selectedBinding.matterId !== matterId ||
      selectedBinding.environmentId !== "local" ||
      selectedBinding.projectId !== projectId ||
      (cwd !== undefined && selectedBinding.cwd !== cwd))
  ) {
    return yield* Effect.fail(invalid);
  }
  const replaceBinding =
    selectedBinding !== undefined &&
    (selectedBinding.status === "invalidated" ||
      (yield* hasUnsafeHandoffReplay(selectedBinding.bindingId)));
  return { selectedBinding, replaceBinding };
});

export const resolveMainSendTargetInTx = Effect.fn("MainContext.sendTarget")(function* (
  conversationId: ConversationId,
  botId: BotId,
  current: Effect.Success<ReturnType<typeof readCurrentMainBindingInTx>>,
  requestedMatter: string | null | undefined,
  transfer?: MainContextSelection,
) {
  if (transfer) {
    if (
      !current ||
      current.status !== "valid" ||
      current.botId !== botId ||
      current.environmentId !== "local" ||
      current.bindingId !== transfer.sourceBindingId ||
      (current.projectId !== null &&
        !(yield* hasActiveProjectGrantInTx(botId, current.projectId))) ||
      current.pointerVersion !== transfer.pointerVersion ||
      current.bindingId === transfer.targetBindingId
    )
      return yield* Effect.fail(invalid);
    const target = yield* readMainSegmentInTx(conversationId, botId, {
      bindingId: transfer.targetBindingId,
    });
    if (
      !target ||
      target.version !== transfer.targetVersion ||
      (target.projectId !== null && !(yield* hasActiveProjectGrantInTx(botId, target.projectId)))
    )
      return yield* Effect.fail(invalid);
    yield* assertMainMatterInTx(target.matterId);
    yield* checkWorkLocationSwitchInTx(conversationId, target.bindingId).pipe(
      Effect.mapError(() => invalid),
    );
    const selected = yield* selectMainContextInTx(conversationId, botId, target, target);
    if (selected.replaceBinding) return yield* Effect.fail(invalid);
    return { ...selected, targetMatterId: target.matterId };
  }
  const targetMatterId = resolveMatter(current, requestedMatter);
  yield* assertMainMatterInTx(targetMatterId);
  if (
    current !== undefined &&
    (current.botId !== botId ||
      current.conversationId !== conversationId ||
      current.environmentId !== "local")
  ) {
    return yield* Effect.fail(invalid);
  }
  const target = yield* selectMainContextInTx(
    conversationId,
    botId,
    {
      projectId: current?.projectId ?? null,
      matterId: targetMatterId,
      cwd: current?.cwd,
    },
    requestedMatter === undefined ? current : "latest",
  );
  return { ...target, targetMatterId };
});

export const resolveMainSegmentTargetInTx = Effect.fn("MainContext.segmentTarget")(function* (
  conversationId: ConversationId,
  current: MainBindingRow | undefined,
  command: SegmentCommand,
) {
  const { botId } = command.payload;
  const projectCommand =
    command.command === "segment.switchProject" || command.command === "segment.openNew"
      ? command
      : undefined;
  const restored =
    command.command === "segment.restore"
      ? yield* readMainSegmentInTx(conversationId, botId, command.payload)
      : undefined;
  if (command.command === "segment.restore" && restored === undefined)
    return yield* Effect.fail(invalid);
  if (projectCommand === undefined && restored === undefined && current === undefined) {
    return yield* Effect.fail(invalid);
  }
  const projectId =
    projectCommand !== undefined
      ? projectCommand.payload.projectId
      : restored !== undefined
        ? restored.projectId
        : current!.projectId;
  const selectedMatter =
    command.command === "segment.switchProject" ? command.payload.matterId : undefined;
  const explicitMatter = selectedMatter !== undefined;
  if (explicitMatter && projectId !== (current?.projectId ?? null))
    return yield* Effect.fail(invalid);
  const matterId = restored ? restored.matterId : resolveMatter(current, selectedMatter);
  const returning = restored !== undefined && matterId !== (current?.matterId ?? null);
  if (returning) {
    if (!current) return yield* Effect.fail(invalid);
    const sql = yield* SqlClient.SqlClient;
    const [receipt] = yield* sql`SELECT 1 FROM exodus_main_context_transfers
      WHERE (status='admitted' AND source_binding_id=${restored.bindingId}
        AND target_binding_id=${current.bindingId})
        OR (status='stopped' AND source_binding_id=${current.bindingId}
        AND target_binding_id=${restored.bindingId}) LIMIT 1`;
    if (!receipt) return yield* Effect.fail(invalid);
  }
  if (
    (explicitMatter && current !== undefined && current.environmentId !== "local") ||
    (restored !== undefined && restored.environmentId !== "local")
  )
    return yield* Effect.fail(unavailable);
  yield* assertMainMatterInTx(matterId);
  const grant = projectId === null || (yield* hasActiveProjectGrantInTx(botId, projectId));
  // Selecting a matter never requests a new project grant or changes the work location.
  if ((explicitMatter || returning) && !grant)
    return yield* Effect.fail({ _tag: "permission_denied" } as const);
  const requiresProjectMetadata =
    projectId !== null && (grant || command.command === SegmentSwitchProjectCommand);
  const project = requiresProjectMetadata ? yield* readSegmentProjectInTx(projectId) : undefined;
  if (requiresProjectMetadata && project === undefined) return yield* Effect.fail(unavailable);
  const targetCwd = explicitMatter
    ? current?.cwd
    : (project?.cwd ??
      (current?.projectId === projectId && current.environmentId === "local"
        ? current.cwd
        : undefined));
  const resumeLatest =
    command.command === "segment.switchProject" && command.payload.createNew !== true && grant;
  const { selectedBinding, replaceBinding } = yield* selectMainContextInTx(
    conversationId,
    botId,
    { projectId, matterId, cwd: restored === undefined ? targetCwd : project?.cwd },
    restored ?? (resumeLatest ? "latest" : undefined),
  );
  const existing = replaceBinding ? undefined : selectedBinding;
  if (returning && !existing) return yield* Effect.fail(invalid);
  const unsafe = replaceBinding ? selectedBinding : undefined;
  const cwd = existing?.cwd ?? targetCwd;
  const locationPolicy = yield* readWorkLocationPolicyInTx(conversationId);
  if (locationPolicy.locked === 1) {
    // Refuse before scratch provisioning or opening a replacement thread. The pointer write
    // repeats this check in its transaction, closing races with another window locking it.
    if (
      cwd === undefined ||
      locationPolicy.environmentId !== "local" ||
      (yield* canonicalLocalWorkLocation(cwd)) !== locationPolicy.canonicalCwd
    )
      return yield* Effect.fail({ _tag: "permission_denied" } as const);
  }
  return { projectId, matterId, cwd, grant, project, existing, unsafe };
});
