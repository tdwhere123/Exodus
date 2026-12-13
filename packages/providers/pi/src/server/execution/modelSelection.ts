import type { ModelSelection } from "@exodus/contracts/execution";
import type { AgentRuntimeSessionError } from "@exodus/provider-core/server/AgentRuntimeProtocol";
import { getModelSelectionStringOptionValue } from "@exodus/shared/model";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";

import { PI_EXODUS_SERVICE_TIER_COMMAND } from "../protocol/mcpExtensionSource.ts";
import { PI_STANDARD_SERVICE_TIER } from "../session/modelCapabilities.ts";
import {
  findReportedPiModel,
  resolvePiModelSlug,
  piRecordField as recordField,
  piRecordNonNegativeInteger as nonNegativeInteger,
  piRecordString as recordString,
  type PiRpcError,
  type PiRpcRecord,
  type PiRpcTimeoutError,
} from "../protocol/rpc.ts";

// Inherit Pi's configured defaultProvider/defaultModel without calling set_model.
const PI_INHERIT_MODEL_SLUG = "default";
const PI_THINKING_LEVELS = new Set(["off", "minimal", "low", "medium", "high", "xhigh", "max"]);

export interface PiSelectionState {
  appliedModel: string | null;
  appliedThinking: string | null;
  baselineModel: { provider: string; modelId: string } | null;
  baselineThinking: string | null;
  contextWindow: number | null;
  readonly modelContextWindows: Map<string, number>;
  discoveredModels: ReadonlyArray<unknown> | null;
  // Extensions can reload without notice. Resend a chosen tier every turn, and clear it
  // for Standard when an earlier tier may still be set.
  serviceTierMayBeSet: boolean;
}

export function createPiSelectionState(): PiSelectionState {
  return {
    appliedModel: null,
    appliedThinking: null,
    baselineModel: null,
    baselineThinking: null,
    contextWindow: null,
    modelContextWindows: new Map(),
    discoveredModels: null,
    serviceTierMayBeSet: false,
  };
}

type PiSelectionRequest = (
  record: PiRpcRecord,
) => Effect.Effect<unknown, PiRpcError | PiRpcTimeoutError | AgentRuntimeSessionError>;

interface PiSelectionContext {
  readonly request: PiSelectionRequest;
  readonly protocolError: (detail: string) => AgentRuntimeSessionError;
  readonly publishModel: (model: string, updatedAt: DateTime.Utc) => Effect.Effect<void>;
}

export function getModelContextWindow(state: PiSelectionState, model: string): number | undefined {
  const slug =
    model === PI_INHERIT_MODEL_SLUG
      ? state.baselineModel === null
        ? undefined
        : `${state.baselineModel.provider}/${state.baselineModel.modelId}`
      : model;
  return slug === undefined ? undefined : state.modelContextWindows.get(slug);
}

function rememberModelContextWindow(state: PiSelectionState, model: unknown): number | null {
  const provider = recordString(model, "provider");
  const id = recordString(model, "id");
  const capacity = nonNegativeInteger(model, "contextWindow");
  if (provider !== undefined && id !== undefined && capacity !== undefined && capacity > 0) {
    state.modelContextWindows.set(`${provider}/${id}`, capacity);
    return capacity;
  }
  return null;
}

// Discovery and selection share the registering, configuring, or starting operation's span.
const discoverModels = Effect.fnUntraced(function* (
  request: PiSelectionRequest,
  state: PiSelectionState,
) {
  const modelsData = yield* request({ type: "get_available_models" }).pipe(
    Effect.orElseSucceed(() => undefined),
  );
  const models = recordField(modelsData, "models");
  if (Array.isArray(models)) {
    for (const model of models) rememberModelContextWindow(state, model);
    state.discoveredModels = models;
  }
});

export const captureSelectionBaseline = Effect.fnUntraced(function* (
  request: PiSelectionRequest,
  state: PiSelectionState,
  stateData: unknown,
) {
  if (state.discoveredModels === null) yield* discoverModels(request, state);
  const model = recordField(stateData, "model");
  state.contextWindow = rememberModelContextWindow(state, model);
  // Capture the defaults before applying any selections, so they can be restored later.
  if (state.baselineModel === null && state.appliedModel === null) {
    const provider = recordString(model, "provider");
    const modelId = recordString(model, "id");
    if (provider !== undefined && modelId !== undefined) {
      state.baselineModel = { provider, modelId };
    }
  }
  if (state.baselineThinking === null && state.appliedThinking === null) {
    state.baselineThinking = recordString(stateData, "thinkingLevel") ?? null;
    state.appliedThinking = state.baselineThinking;
  }
});

export const applySelection = Effect.fnUntraced(function* (
  { request, protocolError, publishModel }: PiSelectionContext,
  state: PiSelectionState,
  modelSelection: ModelSelection,
) {
  const thinking = getModelSelectionStringOptionValue(modelSelection, "thinking");
  // pi.setModel and /preset can change the model without an RPC event.
  // Confirm cached selections against Pi before skipping them.
  const modelCached =
    modelSelection.model !== PI_INHERIT_MODEL_SLUG && modelSelection.model === state.appliedModel;
  let modelDrifted = false;
  if (modelCached || (thinking !== undefined && thinking === state.appliedThinking)) {
    const piState = yield* request({ type: "get_state" });
    const stateModel = recordField(piState, "model");
    const piModel = `${recordString(stateModel, "provider")}/${recordString(stateModel, "id")}`;
    modelDrifted = modelCached && piModel !== state.appliedModel;
    state.appliedThinking = recordString(piState, "thinkingLevel") ?? null;
  }
  if (modelSelection.model === PI_INHERIT_MODEL_SLUG) {
    if (state.appliedModel !== null && state.baselineModel !== null) {
      const restoredModel = yield* request({ type: "set_model", ...state.baselineModel });
      state.appliedThinking = null;
      state.contextWindow = rememberModelContextWindow(state, restoredModel);
      state.appliedModel = null;
      const updatedAt = yield* DateTime.now;
      yield* publishModel(PI_INHERIT_MODEL_SLUG, updatedAt);
    }
    if (
      thinking === undefined &&
      state.baselineThinking !== null &&
      state.appliedThinking !== state.baselineThinking
    ) {
      yield* request({ type: "set_thinking_level", level: state.baselineThinking });
      state.appliedThinking = state.baselineThinking;
    }
  } else if (modelDrifted || modelSelection.model !== state.appliedModel) {
    // Extensions and models.json edits can add providers after the first discovery.
    if (findReportedPiModel(modelSelection.model, state.discoveredModels) === undefined) {
      yield* discoverModels(request, state);
    }
    const parsed = resolvePiModelSlug(modelSelection.model, state.discoveredModels);
    if (parsed === null) {
      return yield* protocolError(
        `Pi model '${modelSelection.model}' must use provider/model format`,
      );
    }
    const selectedModel = yield* request({
      type: "set_model",
      provider: parsed.provider,
      modelId: parsed.modelId,
    });
    // Pi resets thinking to the target model's configured default on set_model.
    state.appliedThinking = null;
    state.contextWindow =
      rememberModelContextWindow(state, selectedModel) ??
      getModelContextWindow(state, modelSelection.model) ??
      null;
    state.appliedModel = modelSelection.model;
    const updatedAt = yield* DateTime.now;
    yield* publishModel(modelSelection.model, updatedAt);
  }
  if (
    thinking !== undefined &&
    thinking !== state.appliedThinking &&
    PI_THINKING_LEVELS.has(thinking)
  ) {
    yield* request({ type: "set_thinking_level", level: thinking });
    state.appliedThinking = thinking;
  }
  const requestedTier = getModelSelectionStringOptionValue(modelSelection, "serviceTier");
  const serviceTier =
    requestedTier === undefined || requestedTier === PI_STANDARD_SERVICE_TIER
      ? null
      : requestedTier;
  if (serviceTier !== null || state.serviceTierMayBeSet) {
    state.serviceTierMayBeSet = true;
    const result = yield* request({
      type: "prompt",
      message: `/${PI_EXODUS_SERVICE_TIER_COMMAND} ${serviceTier ?? ""}`.trimEnd(),
    });
    // Pi before 0.99 acknowledges a handled extension command without a disposition.
    const disposition = recordString(result, "disposition");
    if (disposition !== undefined && disposition !== "handled") {
      return yield* protocolError("Exodus's Pi extension did not apply the service tier");
    }
    state.serviceTierMayBeSet = serviceTier !== null;
  }
});
