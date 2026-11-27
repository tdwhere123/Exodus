import type {
  OrchestrationV2ContextHandoff,
  OrchestrationV2ProviderThread,
  ExecutionSnapshot,
} from "@exodus/contracts/execution";
import type { SourceRevisionRef } from "@exodus/contracts/source";
import * as ProviderAdapter from "@exodus/provider-core/server/ProviderAdapter";
import { ContextHandoffBudgetError } from "@exodus/provider-core/server/failure";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import {
  historyCost,
  renderHistory,
  selectHistory,
} from "@exodus/provider-core/server/handoffBudget";

import { SourceAuthorization } from "../../exodus/authorization/SourceAuthorization.ts";
import type { ContextReferenceMaterial } from "../../exodus/context/contextMaterial.ts";
import { ExodusTurnPrepareError } from "../../exodus/context/turnContext.ts";
import {
  bindExodusTurnSession,
  type getExodusTurnServices,
} from "../../exodus/context/turnSession.ts";
import {
  reserveHandoffDelivery,
  settleHandoffDelivery,
  type PreparedHandoff,
} from "../../exodus/handoff/handoffEvidence.ts";
import { prepareSegmentHandoffDelivery } from "../../exodus/handoff/handoffService.ts";

export function protectedSegmentDelivery(
  services: Effect.Success<ReturnType<typeof getExodusTurnServices>>,
  snapshot:
    | (ExecutionSnapshot & { readonly explicitSources?: ReadonlyArray<SourceRevisionRef> })
    | undefined,
  { threadId, runId }: Pick<ProviderAdapter.ProviderAdapterV2TurnInput, "threadId" | "runId">,
) {
  type Session = ProviderAdapter.ProviderAdapterV2SessionRuntime;
  const bind = (
    session: Session,
    delivery: { readonly protectedReferences: ReadonlyArray<ContextReferenceMaterial> },
    excludedHistory: boolean,
  ) =>
    bindExodusTurnSession(session, {
      services,
      snapshot,
      threadId,
      references: excludedHistory
        ? [
            ...delivery.protectedReferences,
            { category: "handoff_summary", author: { kind: "system" }, text: "" },
          ]
        : delivery.protectedReferences,
    });
  const { authorization, sql, fileSystem, path } = services;
  if (snapshot === undefined || authorization === undefined || sql === undefined) {
    return { options: {}, bind, accepted: Effect.void };
  }
  let handoffs: ReadonlyArray<PreparedHandoff> = [];
  const references = Effect.gen(function* () {
    const caller = yield* authorization.readLiveCallerByThread(threadId);
    if (
      caller?.bindingId !== snapshot.bindingId ||
      (caller.kind !== "bot_main" && caller.kind !== "bot_fork")
    ) {
      return [];
    }
    let deliver = prepareSegmentHandoffDelivery(caller, runId, snapshot).pipe(
      Effect.provideService(SqlClient.SqlClient, sql),
      Effect.provideService(SourceAuthorization, authorization),
    );
    if (fileSystem !== undefined) {
      deliver = deliver.pipe(Effect.provideService(FileSystem.FileSystem, fileSystem));
    }
    if (path !== undefined) {
      deliver = deliver.pipe(Effect.provideService(Path.Path, path));
    }
    const prepared = yield* deliver;
    handoffs = prepared.handoffs;
    return prepared.references;
  });
  const guardSession = (session: Session) => {
    const guard = (start: typeof session.startTurn) =>
      Effect.fn("SegmentHandoff.guardReplay")(function* (turn: Parameters<typeof start>[0]) {
        if (turn.assembledContext !== undefined) {
          const startError = (cause: unknown) =>
            new ProviderAdapter.ProviderAdapterTurnStartError({
              driver: session.driver,
              threadId,
              providerThreadId: turn.providerThread.id,
              runId,
              cause,
            });
          const permitted = yield* reserveHandoffDelivery(
            snapshot.bindingId,
            runId,
            turn.assembledContext.assemblyId,
            handoffs,
          ).pipe(Effect.provideService(SqlClient.SqlClient, sql), Effect.mapError(startError));
          if (!permitted) {
            return yield* startError(
              new ExodusTurnPrepareError({ reason: "unsafe_handoff_replay" }),
            );
          }
        }
        return yield* start(turn);
      });
    return {
      ...session,
      startTurn: guard(session.startTurn),
      ...(session.compactThread === undefined
        ? {}
        : { compactThread: guard(session.compactThread) }),
    };
  };
  const accepted = Effect.suspend(() => settleHandoffDelivery(runId, handoffs)).pipe(
    Effect.provideService(SqlClient.SqlClient, sql),
    Effect.catchCause((cause) =>
      Effect.logWarning("Failed to record accepted Exodus handoff delivery", { runId, cause }),
    ),
  );
  return {
    options: { prepareProtectedReferences: references },
    bind: (session: Session, ...args: [Parameters<typeof bind>[1], boolean]) =>
      bind(guardSession(session), ...args),
    accepted,
  };
}

// A first word with a second slash is a path, not a command.
const SLASH_COMMAND = /^\s*\/[^\s/]+(?:\s|$)/u;

/** Providers only run a native command that opens the prompt, so its turn defers inline context to the next one. */
export const isSlashCommandMessage = (message: {
  readonly role: string;
  readonly text: string;
}): boolean => message.role === "user" && SLASH_COMMAND.test(message.text);

/** The provider prompt for a turn that carries inline context ahead of the user's text. */
export const withInlineContext = (context: string, userText: string): string =>
  context === "" ? userText : `${context}\n\nUser message:\n${userText}`;

const emptyDelivery = {
  context: "",
  delivered: Effect.void,
  unsent: Effect.void,
  inlineHandoffs: [],
  excludedUnverifiedHistory: false,
  protectedReferences: [] as ReadonlyArray<ContextReferenceMaterial>,
};

interface HandoffDeliveryInput<InjectError, PersistError, BudgetError, AuthorizationError> {
  readonly handoffs: ReadonlyArray<OrchestrationV2ContextHandoff>;
  readonly providerThread: OrchestrationV2ProviderThread;
  readonly budget: number | Effect.Effect<number, BudgetError>;
  readonly deferInline?: boolean;
  readonly requireSourceAuthorization?: boolean;
  readonly prepareProtectedReferences?: Effect.Effect<
    ReadonlyArray<ContextReferenceMaterial>,
    AuthorizationError
  >;
  readonly alreadyDeliveredItemIds: ReadonlySet<string>;
  readonly inject?: (
    history: ProviderAdapter.ProviderAdapterV2HistoricalContext,
  ) => Effect.Effect<boolean, InjectError>;
  readonly persist: (handoff: OrchestrationV2ContextHandoff) => Effect.Effect<void, PersistError>;
}

/** Persist around injection; ambiguous delivery requires a fresh native thread. Call unsent if refused before prompt consumption. */
export const deliverContextHandoffs = Effect.fn("orchestrationV2.deliverContextHandoffs")(
  function* <I = never, P = never, B = never, A = never>(input: HandoffDeliveryInput<I, P, B, A>) {
    const nativeThreadId = input.providerThread.nativeThreadRef?.nativeId ?? undefined;
    const pending = input.handoffs.filter(
      (handoff) =>
        nativeThreadId === undefined ||
        handoff.delivery?.nativeThreadId !== nativeThreadId ||
        handoff.delivery.status === "pending",
    );
    if (input.requireSourceAuthorization) {
      const protectedReferences = input.deferInline
        ? []
        : yield* input.prepareProtectedReferences ?? Effect.succeed([]);
      return {
        ...emptyDelivery,
        protectedReferences,
        excludedUnverifiedHistory: pending.length > 0,
      };
    }
    if (pending.length === 0 || (input.deferInline && input.inject === undefined))
      return emptyDelivery;
    const budget = typeof input.budget === "number" ? input.budget : yield* input.budget;
    let coverage = pending
      .map(
        (handoff) =>
          `Context handoff (${handoff.strategy === "fork_delta_summary" ? "merge_back / fork_delta_summary" : handoff.strategy}):\n${
            handoff.history?.coverage ??
            `From thread ${handoff.threadId}, runs ${handoff.coveredRunOrdinals.from}-${handoff.coveredRunOrdinals.to}. Recover history with exodus_thread_read, view=activity, afterPosition=-1; paginate with afterPosition=nextPosition, and use itemId/textOffset for long items.`
          }`,
      )
      .join("\n");
    if (historyCost([], coverage) > Math.min(4_000, budget / 2)) {
      const strategies = Array.from(new Set(pending.map((handoff) => handoff.strategy)));
      coverage = `Context handoff (${strategies.join(", ")}). ${pending.length} handoff records; detailed coverage references omitted. Recover an omitted item only when the request needs it, with exodus_thread_read({threadId:"${input.providerThread.appThreadId ?? pending[0]!.threadId}",view:"activity",itemId:"<omitted item ID>",maxCharsPerItem:4000}); continue long text with textOffset=nextTextOffset until null. Follow fork/handoff source references in activity. Items included below need no read.`;
    }
    const seen = new Set(input.alreadyDeliveredItemIds);
    const messages = pending
      .flatMap((handoff) => handoff.history?.messages ?? [])
      .filter((message) => {
        if (seen.has(message.itemId)) return false;
        seen.add(message.itemId);
        return true;
      });
    const oldContext = pending
      .filter((handoff) => handoff.history === undefined)
      .map((handoff) => handoff.summaryText)
      .join("\n\n");
    const fullCoverage =
      oldContext && historyCost([], `${coverage}\n${oldContext}`) + 512 <= budget
        ? `${coverage}\n${oldContext}`
        : coverage;
    const selected = selectHistory({
      messages,
      coverage: fullCoverage,
      omittedItems: pending.reduce((sum, handoff) => sum + (handoff.history?.omittedItems ?? 0), 0),
      omittedItemIds: pending.flatMap((handoff) => handoff.history?.omittedItemIds ?? []),
      budget,
    });
    if (historyCost(selected.messages, selected.context) > budget) {
      if (input.deferInline) return emptyDelivery;
      return yield* new ContextHandoffBudgetError();
    }
    const omittedItemIds = new Set(selected.omittedItemIds);
    const persist = (status: "pending" | "injected" | "inline") =>
      Effect.forEach(
        pending,
        (handoff) =>
          input.persist({
            ...handoff,
            ...(nativeThreadId === undefined
              ? {}
              : {
                  delivery: {
                    nativeThreadId,
                    status,
                    omittedItemIds: [
                      ...(handoff.history?.omittedItemIds ?? []),
                      ...(handoff.history?.messages ?? [])
                        .filter((message) => omittedItemIds.has(message.itemId))
                        .map((message) => message.itemId),
                    ],
                    itemIds: selected.messages
                      .filter((message) =>
                        handoff.history?.messages.some(
                          (candidate) => candidate.itemId === message.itemId,
                        ),
                      )
                      .map((message) => message.itemId),
                  },
                }),
          }),
        { discard: true },
      );
    if (input.inject !== undefined && nativeThreadId !== undefined) {
      if (
        pending.some(
          (handoff) =>
            handoff.delivery?.nativeThreadId === nativeThreadId &&
            handoff.delivery.status === "pending",
        )
      ) {
        return yield* new ContextHandoffDeliveryUncertainError();
      }
      yield* persist("pending");
      const injected = yield* input.inject({
        messages: selected.messages,
        context: selected.context,
      });
      if (injected) {
        yield* persist("injected");
        return emptyDelivery;
      }
    } else {
      yield* persist("pending");
    }
    if (input.deferInline) {
      // Compaction cannot carry inline transcripts; retain for the next turn if native injection is unsupported.
      yield* Effect.forEach(pending, input.persist, { discard: true });
      return emptyDelivery;
    }
    return {
      context: renderHistory(selected.messages, selected.context),
      delivered: persist("inline"),
      unsent: Effect.forEach(pending, input.persist, { discard: true }),
      inlineHandoffs: pending,
      excludedUnverifiedHistory: false,
      protectedReferences: emptyDelivery.protectedReferences,
    };
  },
);

export class ContextHandoffDeliveryUncertainError extends Schema.TaggedError<ContextHandoffDeliveryUncertainError>()(
  "ContextHandoffDeliveryUncertainError",
  {},
) {
  override get message() {
    return "Historical context delivery is uncertain; replace the native thread before retrying.";
  }
}
