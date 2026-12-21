import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import { ProviderDriverKind } from "@exodus/contracts/protocol/identity";
import { AgentRuntimeSessionError } from "@exodus/provider-core/server/AgentRuntimeProtocol";
import {
  type AgentRuntimeCompleteTextInput,
  type AgentRuntimeCompleteTextResult,
} from "@exodus/provider-core/server/runtimeModelContracts";

import { TextGenerationError } from "@exodus/contracts/workspace";
import {
  getModelSelectionStringOptionValue,
  modelThinkingChoices,
  savedThinkingLevel,
} from "@exodus/shared/model";
import {
  brokenVersionDetail,
  noCompatibilityPolicy,
  type ProviderCompatibilityLookup,
} from "@exodus/provider-core/server/compatibility";
import { parseCliVersionResult } from "@exodus/provider-core/server/snapshotProbe";
import type { PiSettings } from "../../settings.ts";

import {
  makePiRpcConnection,
  type PiRpcConnection,
  piRecordField,
  piRecordString,
  resolvePiModelSlug,
} from "../protocol/rpc.ts";
import { buildPiRpcLaunch, resolvePiLaunchArgs } from "../protocol/mcpInjection.ts";
import { resolvePiLaunchCommand } from "../protocol/transportGuard.ts";
import * as TextGenerationOperations from "@exodus/provider-core/server/textGenerationOperations";
import { isPiThinkingLevel, piModelCapabilities } from "./modelCapabilities.ts";
import { runPiVersionCommand } from "./status.ts";

const PI_TIMEOUT_MS = 180_000;

const isTextGenerationError = Schema.is(TextGenerationError);

// Pi's `errorMessage` is the provider's raw response text and can echo
// credentials, so only a leading HTTP status reaches the error detail.
const piTurnErrorDetail = (errorMessage: string | undefined) => {
  const status = errorMessage?.match(/^([45]\d\d)\b/)?.[1];
  return status === undefined
    ? "Pi could not generate text: the model provider reported an error."
    : `Pi could not generate text: the model provider returned HTTP ${status}.`;
};

const encodeUnknownJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

const applyTextGenerationModel = Effect.fn("PiTextGeneration.applyModel")(function* (
  connection: PiRpcConnection,
  operation: TextGenerationOperations.Operation,
  modelSelection: import("@exodus/contracts/execution").ModelSelection,
  requestedLevel: string | undefined,
) {
  let thinking = requestedLevel;
  if (modelSelection.model !== "default") {
    const inventory = yield* connection
      .request({ type: "get_available_models" })
      .pipe(Effect.orElseSucceed(() => undefined));
    const models = piRecordField(inventory, "models");
    const parsed = resolvePiModelSlug(modelSelection.model, models);
    if (parsed === null) {
      return yield* new TextGenerationError({
        operation,
        detail: `Pi model '${modelSelection.model}' must use provider/model format.`,
      });
    }
    if (thinking !== undefined) {
      const model = Array.isArray(models)
        ? models.find(
            (entry) =>
              piRecordString(entry, "provider") === parsed.provider &&
              piRecordString(entry, "id") === parsed.modelId,
          )
        : undefined;
      const supported = modelThinkingChoices(piModelCapabilities(model, undefined)).some(
        (c) => c.id === thinking,
      );
      // Legacy values were never sent. Adopt them only with explicit inventory proof.
      if (
        !supported &&
        getModelSelectionStringOptionValue(modelSelection, "thinking") === undefined
      )
        thinking = undefined;
      else if (!supported && model !== undefined)
        return yield* new TextGenerationError({
          operation,
          detail: "This Pi model does not support the selected thinking level.",
        });
    }
    yield* connection
      .request({ type: "set_model", provider: parsed.provider, modelId: parsed.modelId })
      .pipe(
        Effect.mapError((error) =>
          error._tag === "PiRpcError" && error.operation === "set_model"
            ? new TextGenerationError({
                operation,
                detail:
                  `Pi rejected model '${modelSelection.model}': ${error.detail ?? "unknown error"}. ` +
                  "If the model comes from a Pi extension or package, text generation cannot use it because it runs Pi with --no-extensions.",
                cause: error,
              })
            : error,
        ),
      );
  }
  if (thinking !== undefined && isPiThinkingLevel(thinking)) {
    yield* connection.request({ type: "set_thinking_level", level: thinking }).pipe(
      Effect.catchTags({
        PiRpcError: () =>
          Effect.fail(
            new TextGenerationError({
              operation,
              detail: "Pi rejected the selected thinking level.",
            }),
          ),
      }),
    );
    // Some versions acknowledge the command yet clamp its value to another level.
    const state = yield* connection.request({ type: "get_state" });
    if (piRecordString(state, "thinkingLevel") !== thinking) {
      return yield* new TextGenerationError({
        operation,
        detail: "Pi did not apply the selected thinking level.",
      });
    }
  }
});

const piPromptRaw = Effect.fn("PiTextGeneration.runPrompt")(function* (input: {
  readonly operation: TextGenerationOperations.Operation;
  readonly cwd: string;
  readonly prompt: string;
  readonly modelSelection: import("@exodus/contracts/execution").ModelSelection;
  readonly piSettings: PiSettings;
  readonly environment: NodeJS.ProcessEnv;
  readonly compatibility: ProviderCompatibilityLookup;
  readonly spawner: ChildProcessSpawner.ChildProcessSpawner["Service"];
}) {
  const {
    operation,
    cwd,
    prompt,
    modelSelection,
    piSettings,
    environment,
    compatibility,
    spawner,
  } = input;
  const explicit = getModelSelectionStringOptionValue(modelSelection, "thinking");
  // Older clients wrote a synthetic low level even on the "default" alias.
  const thinking =
    modelSelection.model === "default" ? explicit : savedThinkingLevel(modelSelection);
  if (thinking !== undefined && isPiThinkingLevel(thinking)) {
    const output = yield* runPiVersionCommand(piSettings, environment, cwd).pipe(
      Effect.timeoutOption(4_000),
      Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
    );
    const version = Option.isSome(output) ? parseCliVersionResult(output.value) : null;
    const broken =
      version === null
        ? "Exodus could not determine the Pi version. Update Pi and try again."
        : brokenVersionDetail({
            name: "Pi",
            version,
            advisory: yield* compatibility(ProviderDriverKind.make("pi"), version),
          });
    if (broken !== undefined) {
      return yield* new TextGenerationError({ operation, detail: broken });
    }
  }
  const resolvedLaunchArgs = resolvePiLaunchArgs(piSettings.launchArgs);
  if (!resolvedLaunchArgs.ok) {
    return yield* new TextGenerationError({ operation, detail: resolvedLaunchArgs.message });
  }
  const launch = buildPiRpcLaunch({
    launchArgs: resolvedLaunchArgs.args,
    environment,
    mcpSession: undefined,
    extensionPath: undefined,
    ephemeral: true,
    shortLived: true,
    disableExtensions: true,
    // Background naming/content helpers must never mutate the workspace.
    disableTools: true,
  });
  const connection = yield* makePiRpcConnection({
    ...(yield* resolvePiLaunchCommand(piSettings.binaryPath, launch)),
    cwd,
  }).pipe(Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner));
  yield* applyTextGenerationModel(connection, operation, modelSelection, thinking);
  yield* connection.request({ type: "prompt", message: prompt });
  let turnError: string | undefined;
  yield* Effect.gen(function* () {
    while (true) {
      const event = yield* Queue.take(connection.events);
      if (event["type"] === "agent_settled") return;
      const message = event["message"];
      if (event["type"] === "message_end" && piRecordString(message, "role") === "assistant") {
        turnError =
          piRecordString(message, "stopReason") === "error"
            ? piTurnErrorDetail(piRecordString(message, "errorMessage"))
            : undefined;
      }
    }
  });
  if (turnError !== undefined)
    return yield* new TextGenerationError({ operation, detail: turnError });
  const data = yield* connection.request({ type: "get_last_assistant_text" });
  const text =
    typeof data === "object" &&
    data !== null &&
    typeof (data as { text?: unknown }).text === "string"
      ? (data as { text: string }).text.trim()
      : "";
  if (!text)
    return yield* new TextGenerationError({ operation, detail: "Pi returned empty output." });
  return text;
});

export const makePiTextGeneration = Effect.fn("makePiTextGeneration")(function* (
  piSettings: PiSettings,
  environment: NodeJS.ProcessEnv,
  compatibility: ProviderCompatibilityLookup = noCompatibilityPolicy,
) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;

  const runPrompt = (
    operation: TextGenerationOperations.Operation,
    cwd: string,
    prompt: string,
    modelSelection: import("@exodus/contracts/execution").ModelSelection,
  ) =>
    piPromptRaw({
      operation,
      cwd,
      prompt,
      modelSelection,
      piSettings,
      environment,
      compatibility,
      spawner,
    }).pipe(
      Effect.timeoutOption(PI_TIMEOUT_MS),
      Effect.flatMap(
        Option.match({
          onNone: () =>
            Effect.fail(new TextGenerationError({ operation, detail: "Pi request timed out." })),
          onSome: Effect.succeed,
        }),
      ),
      Effect.mapError((cause) =>
        isTextGenerationError(cause)
          ? cause
          : new TextGenerationError({ operation, detail: "Pi text generation failed.", cause }),
      ),
      Effect.scoped,
    );

  const runPiJson: TextGenerationOperations.Runner = Effect.fn("PiTextGeneration.runPiJson")(
    function* (request) {
      const text = yield* runPrompt(
        request.operation,
        request.cwd,
        request.prompt,
        request.modelSelection,
      );
      return yield* TextGenerationOperations.decodeJsonReply(request, "Pi", text);
    },
  );

  return {
    ...TextGenerationOperations.fromRunner(
      "PiTextGeneration",
      TextGenerationOperations.withoutInvestigation("Pi", runPiJson),
    ),
    completeText: Effect.fn("PiTextGeneration.completeText")(function* (
      input: AgentRuntimeCompleteTextInput,
    ): Effect.fn.Return<AgentRuntimeCompleteTextResult, AgentRuntimeSessionError> {
      const prompt = input.systemPrompt ? `${input.systemPrompt}\n\n${input.prompt}` : input.prompt;
      const result = yield* (
        input.jsonSchema
          ? runPiJson({
              operation: "generateThreadTitle",
              cwd: input.cwd,
              prompt,
              outputSchema: input.jsonSchema as never,
              modelSelection: input.modelSelection,
            }).pipe(
              Effect.map((decoded) =>
                typeof decoded === "string" ? decoded : encodeUnknownJson(decoded),
              ),
            )
          : runPrompt("generateThreadTitle", input.cwd, prompt, input.modelSelection)
      ).pipe(
        Effect.mapError(
          (cause) =>
            new AgentRuntimeSessionError({
              driver: "pi",
              operation: "completeText",
              detail: cause.detail,
              cause,
            }),
        ),
      );
      return { text: result, tokenUsage: undefined };
    }),
  };
});
