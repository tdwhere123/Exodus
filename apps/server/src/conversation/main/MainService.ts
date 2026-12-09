import type { ChatAttachment, OrchestrationMessageContext } from "@exodus/contracts/content";
import {
  EntityVersion,
  type RunAttemptId,
  type RunId,
  type Bot,
  type BotId,
  type PiModelSelection,
  type RequestId,
} from "@exodus/contracts/protocol/identity";
import type { BotModelReadiness } from "@exodus/contracts/bot";
import type {
  CommandEnvelope,
  CommandError,
  CommandReceipt,
} from "@exodus/contracts/protocol/command";
import {
  MainClearQueueCommand,
  MainResumeQueueCommand,
  MainUpdateModelCommand,
  MainUpdateModelPayload,
  MainUpdateModelResult,
  toMainBindingView,
  type MainBindingView,
  type MainCommand,
  type MainHeldQueueDisposition,
  type MainQueueMutationResult,
  type MainClearQueuePayload,
  type MainClearQueueResult,
  type MainResumeQueuePayload,
  type MainResumeQueueResult,
  type MainSendResult,
  type MainStopRunResult,
} from "@exodus/contracts/conversation";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { uuidV4Unsafe } from "effect/crypto/SecureRandom";
import * as SqlClient from "effect/sql/SqlClient";

import { ManagedProjectFolders } from "../../workspace/project/store/ManagedProjectFolders.ts";
import { ProviderRegistry } from "../../execution/provider/registry/ProviderRegistry.ts";
import { CommandDispatcher } from "../../protocol/command/CommandDispatcher.ts";
import { evaluateBotModelReadiness } from "../../bot/readiness/botModelReadiness.ts";
import { readBotById } from "../../bot/identity/botStore.ts";
import { ExodusRuntimeAdapter } from "./ExodusRuntimeAdapter.ts";
import { MainCommandError } from "./mainControl.ts";
import {
  hasActiveProjectGrantInTx,
  readCurrentMainBindingInTx,
  readMainConversationInTx,
} from "./mainStore.ts";

export interface MainStateView {
  readonly bot: Bot;
  readonly conversationId: string;
  readonly binding: MainBindingView | null;
  readonly modelReadiness: BotModelReadiness;
  readonly activeProjectGrant: boolean;
}

export type MainCommandTag = MainCommand["command"];

export class MainService extends Context.Service<
  MainService,
  {
    readonly getState: (botId: BotId) => Effect.Effect<MainStateView | null, CommandError>;
    readonly dispatch: <E extends CommandEnvelope>(
      envelope: E,
    ) => Effect.Effect<CommandReceipt<E["command"]>, CommandError>;
    readonly resumeQueue: (
      input: MainResumeQueuePayload & { readonly requestId?: RequestId },
    ) => Effect.Effect<
      { readonly receipt: CommandReceipt; readonly result: MainResumeQueueResult },
      MainCommandError
    >;
    readonly clearQueue: (
      input: MainClearQueuePayload & { readonly requestId?: RequestId },
    ) => Effect.Effect<
      { readonly receipt: CommandReceipt; readonly result: MainClearQueueResult },
      MainCommandError
    >;
    readonly send: (input: {
      readonly requestId?: RequestId;
      readonly expectedVersion?: number | null;
      readonly botId: BotId;
      readonly text: string;
      readonly attachments?: ReadonlyArray<ChatAttachment>;
      readonly composerContext?: OrchestrationMessageContext;
      readonly heldQueueDisposition?: MainHeldQueueDisposition;
      readonly steerTargetRunId?: RunId;
    }) => Effect.Effect<
      { readonly receipt: CommandReceipt; readonly result: MainSendResult },
      MainCommandError
    >;
    readonly stopRun: (input: {
      readonly requestId?: RequestId;
      readonly botId: BotId;
      readonly runId: RunId;
      readonly expectedVersion: RunAttemptId;
      readonly reason?: string;
    }) => Effect.Effect<
      { readonly receipt: CommandReceipt; readonly result: MainStopRunResult },
      MainCommandError
    >;
    readonly editQueuedItem: (input: {
      readonly requestId?: RequestId;
      readonly botId: BotId;
      readonly runId: RunId;
      readonly expectedRevision: number;
      readonly text: string;
    }) => Effect.Effect<
      { readonly receipt: CommandReceipt; readonly result: MainQueueMutationResult },
      MainCommandError
    >;
    readonly cancelQueuedItem: (input: {
      readonly requestId?: RequestId;
      readonly botId: BotId;
      readonly runId: RunId;
      readonly expectedRevision: number;
    }) => Effect.Effect<
      { readonly receipt: CommandReceipt; readonly result: MainQueueMutationResult },
      MainCommandError
    >;
    readonly promoteQueuedItemToSteer: (input: {
      readonly requestId?: RequestId;
      readonly botId: BotId;
      readonly queuedRunId: RunId;
      readonly targetRunId: RunId;
      readonly expectedRevision: number;
    }) => Effect.Effect<
      { readonly receipt: CommandReceipt; readonly result: MainQueueMutationResult },
      MainCommandError
    >;
    readonly updateModel: (input: {
      readonly requestId?: RequestId;
      readonly expectedVersion: number | null;
      readonly botId: BotId;
      readonly defaultModel: PiModelSelection;
    }) => Effect.Effect<
      { readonly receipt: CommandReceipt; readonly result: MainUpdateModelResult },
      MainCommandError
    >;
  }
>()("@exodus/server/conversation/main/MainService") {}

const makeRequestId = (explicit?: RequestId) => explicit ?? (`main-${uuidV4Unsafe()}` as RequestId);

const mapCommandErrorToMainError = (error: CommandError) =>
  new MainCommandError({
    reason:
      error._tag === "permission_denied"
        ? "project_grant_required"
        : error._tag === "version_conflict"
          ? "version_conflict"
          : error._tag === "configuration_unavailable"
            ? "configuration_unavailable"
            : error._tag === "request_conflict"
              ? "request_conflict"
              : "target_invalidated",
    commandError: error,
  });

const decodeUpdateModelPayload = Schema.decodeUnknownEffect(MainUpdateModelPayload);
const decodeUpdateModelResult = Schema.decodeUnknownEffect(MainUpdateModelResult);

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const runtime = yield* ExodusRuntimeAdapter;
  const commandDispatcher = yield* CommandDispatcher;
  const providerRegistry = yield* Effect.serviceOption(ProviderRegistry);
  const managedFolders = yield* Effect.serviceOption(ManagedProjectFolders);

  const getState: MainService["Service"]["getState"] = Effect.fn("ExodusMainService.getState")(
    function* (botId) {
      const read = yield* Effect.gen(function* () {
        const bot = yield* readBotById(botId);
        if (bot === undefined) return null;
        const conversation = yield* readMainConversationInTx(bot.botId);
        if (conversation === undefined) return null;
        const bindingRow = yield* readCurrentMainBindingInTx(conversation.conversationId);
        const activeProjectGrant =
          bindingRow === undefined || bindingRow.projectId === null
            ? false
            : yield* hasActiveProjectGrantInTx(bot.botId, bindingRow.projectId);
        return { bot, conversation, bindingRow, activeProjectGrant };
      }).pipe(
        Effect.provideService(SqlClient.SqlClient, sql),
        Effect.mapError(() => ({ _tag: "internal_fault" }) as const),
      );
      if (read === null) return null;
      const providers = Option.isSome(providerRegistry)
        ? yield* providerRegistry.value.getProviders
        : [];
      const readiness = evaluateBotModelReadiness(
        read.bot,
        providers,
        read.bindingRow?.cwd ?? null,
      );
      let bindingView: MainBindingView | null = null;
      if (read.bindingRow !== undefined) {
        let isScratch = false;
        if (read.bindingRow.projectId !== null && Option.isSome(managedFolders)) {
          isScratch = yield* managedFolders.value.isScratchProject(read.bindingRow.projectId);
        }
        bindingView = toMainBindingView(
          { ...read.bindingRow, version: read.bindingRow.pointerVersion },
          () => isScratch,
        );
      }
      return {
        bot: read.bot,
        conversationId: read.conversation.conversationId,
        binding: bindingView,
        modelReadiness: readiness,
        activeProjectGrant: read.activeProjectGrant,
      };
    },
  );

  const send: MainService["Service"]["send"] = Effect.fn("ExodusMainService.send")(
    function* (input) {
      return yield* runtime.admitMainSend({
        requestId: makeRequestId(input.requestId),
        expectedVersion:
          input.expectedVersion == null ? null : EntityVersion.make(input.expectedVersion),
        command: "main.send",
        payload: {
          botId: input.botId,
          text: input.text,
          ...(input.attachments === undefined ? {} : { attachments: [...input.attachments] }),
          ...(input.composerContext === undefined
            ? {}
            : { composerContext: input.composerContext }),
          ...(input.heldQueueDisposition === undefined
            ? {}
            : { heldQueueDisposition: input.heldQueueDisposition }),
          ...(input.steerTargetRunId === undefined
            ? {}
            : { steerTargetRunId: input.steerTargetRunId }),
        },
      });
    },
  );

  const stopRun: MainService["Service"]["stopRun"] = Effect.fn("ExodusMainService.stopRun")(
    function* (input) {
      return yield* runtime.stopMainRun({
        requestId: makeRequestId(input.requestId),
        command: "main.stopRun",
        payload: {
          botId: input.botId,
          runId: input.runId,
          expectedVersion: input.expectedVersion,
          ...(input.reason === undefined ? {} : { reason: input.reason }),
        },
      });
    },
  );

  const editQueuedItem: MainService["Service"]["editQueuedItem"] = Effect.fn(
    "ExodusMainService.editQueuedItem",
  )(function* (input) {
    return yield* runtime.editMainQueuedItem({
      requestId: makeRequestId(input.requestId),
      command: "main.editQueuedItem",
      payload: {
        botId: input.botId,
        runId: input.runId,
        expectedRevision: input.expectedRevision,
        text: input.text,
      },
    });
  });

  const cancelQueuedItem: MainService["Service"]["cancelQueuedItem"] = Effect.fn(
    "ExodusMainService.cancelQueuedItem",
  )(function* (input) {
    return yield* runtime.cancelMainQueuedItem({
      requestId: makeRequestId(input.requestId),
      command: "main.cancelQueuedItem",
      payload: {
        botId: input.botId,
        runId: input.runId,
        expectedRevision: input.expectedRevision,
      },
    });
  });

  const promoteQueuedItemToSteer: MainService["Service"]["promoteQueuedItemToSteer"] = Effect.fn(
    "ExodusMainService.promoteQueuedItemToSteer",
  )(function* (input) {
    return yield* runtime.promoteMainQueuedItemToSteer({
      requestId: makeRequestId(input.requestId),
      command: "main.promoteQueuedItemToSteer",
      payload: {
        botId: input.botId,
        queuedRunId: input.queuedRunId,
        targetRunId: input.targetRunId,
        expectedRevision: input.expectedRevision,
      },
    });
  });

  const updateModel: MainService["Service"]["updateModel"] = Effect.fn(
    "ExodusMainService.updateModel",
  )(function* (input) {
    const decodedPayload = yield* decodeUpdateModelPayload({
      botId: input.botId,
      defaultModel: input.defaultModel,
    }).pipe(Effect.mapError(() => mapCommandErrorToMainError({ _tag: "target_invalidated" })));
    const receipt = yield* commandDispatcher
      .dispatch({
        requestId: makeRequestId(input.requestId),
        expectedVersion:
          input.expectedVersion == null ? null : EntityVersion.make(input.expectedVersion),
        command: MainUpdateModelCommand,
        payload: decodedPayload,
      })
      .pipe(Effect.mapError(mapCommandErrorToMainError));
    if (receipt.outcome.kind === "error") {
      return yield* mapCommandErrorToMainError(receipt.outcome.error);
    }
    const decoded = yield* decodeUpdateModelResult(receipt.outcome.value).pipe(
      Effect.mapError(() => mapCommandErrorToMainError({ _tag: "internal_fault" })),
    );
    return { receipt, result: decoded };
  });

  const dispatchImpl = Effect.fn("ExodusMainService.dispatch")((envelope: CommandEnvelope) =>
    commandDispatcher.dispatch(envelope),
  );
  const dispatch: MainService["Service"]["dispatch"] = <E extends CommandEnvelope>(envelope: E) =>
    dispatchImpl(envelope).pipe(Effect.map((receipt) => receipt as CommandReceipt<E["command"]>));

  return MainService.of({
    getState,
    dispatch,
    send,
    stopRun,
    editQueuedItem,
    cancelQueuedItem,
    promoteQueuedItemToSteer,
    resumeQueue: Effect.fn("MainService.resumeQueue")(({ requestId, ...payload }) =>
      runtime.resumeMainQueue({
        requestId: makeRequestId(requestId),
        command: MainResumeQueueCommand,
        payload,
      }),
    ),
    clearQueue: Effect.fn("MainService.clearQueue")(({ requestId, ...payload }) =>
      runtime.clearMainQueue({
        requestId: makeRequestId(requestId),
        command: MainClearQueueCommand,
        payload,
      }),
    ),
    updateModel,
  });
});

export const layer = Layer.effect(MainService, make);
