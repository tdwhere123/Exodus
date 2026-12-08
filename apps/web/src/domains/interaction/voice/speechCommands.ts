import {
  cancelEnvironmentSpeechModelDownload,
  getCloudSpeechKeys,
  getCloudSpeechModels,
  getEnvironmentSpeechModels,
  getEnvironmentSpeechStatus,
  installEnvironmentSpeechModel,
  linkEnvironmentSpeechModels,
  postProcessEnvironmentSpeech,
  prepareEnvironmentSpeechModel,
  removeEnvironmentSpeechModel,
  selectEnvironmentSpeechModel,
  setCloudSpeechKey,
  updateEnvironmentSpeechAcceleration,
  updateEnvironmentSpeechUnloadTimeout,
} from "@exodus/client-runtime/content";
import type {
  CloudSpeechKeys,
  CloudSpeechModels,
  CloudSpeechProvider,
  EnvironmentSpeechModels,
  EnvironmentSpeechPostProcessingRequest,
  EnvironmentSpeechStatus,
  SpeechAcceleration,
  SpeechModelUnloadTimeout,
} from "@exodus/contracts/content";
import type { PreparedConnection } from "@exodus/client-runtime/host/connection";

import { runEnvironmentSpeech } from "./capture/runEnvironmentSpeech";

/** The twelve speech-to-text endpoints Settings and dictation still had to call. */
export interface EnvironmentSpeechCommands {
  readonly status: () => Promise<EnvironmentSpeechStatus>;
  readonly models: () => Promise<EnvironmentSpeechModels>;
  readonly install: (modelId: string) => Promise<EnvironmentSpeechModels>;
  readonly select: (modelId: string) => Promise<EnvironmentSpeechModels>;
  readonly cancel: (modelId: string) => Promise<EnvironmentSpeechModels>;
  readonly remove: (modelId: string) => Promise<EnvironmentSpeechModels>;
  readonly link: (path: string) => Promise<EnvironmentSpeechModels>;
  readonly prepare: () => Promise<void>;
  readonly setAcceleration: (acceleration: SpeechAcceleration) => Promise<EnvironmentSpeechStatus>;
  readonly setUnloadTimeout: (
    timeout: SpeechModelUnloadTimeout,
  ) => Promise<EnvironmentSpeechStatus>;
  readonly cloudKeys: () => Promise<CloudSpeechKeys>;
  readonly setCloudKey: (provider: CloudSpeechProvider, key: string | null) => Promise<void>;
  readonly cloudModels: () => Promise<CloudSpeechModels>;
  readonly postProcess: (
    payload: EnvironmentSpeechPostProcessingRequest,
    signal: AbortSignal,
  ) => Promise<string>;
}

export function createEnvironmentSpeechCommands(
  prepared: PreparedConnection,
): EnvironmentSpeechCommands {
  return {
    status: () => runEnvironmentSpeech(getEnvironmentSpeechStatus(prepared)),
    models: () => runEnvironmentSpeech(getEnvironmentSpeechModels(prepared)),
    install: (modelId) => runEnvironmentSpeech(installEnvironmentSpeechModel(prepared, modelId)),
    select: (modelId) => runEnvironmentSpeech(selectEnvironmentSpeechModel(prepared, modelId)),
    cancel: (modelId) =>
      runEnvironmentSpeech(cancelEnvironmentSpeechModelDownload(prepared, modelId)),
    remove: (modelId) => runEnvironmentSpeech(removeEnvironmentSpeechModel(prepared, modelId)),
    link: (path) => runEnvironmentSpeech(linkEnvironmentSpeechModels(prepared, path)),
    prepare: () => runEnvironmentSpeech(prepareEnvironmentSpeechModel(prepared)),
    setAcceleration: (acceleration) =>
      runEnvironmentSpeech(updateEnvironmentSpeechAcceleration(prepared, acceleration)),
    setUnloadTimeout: (timeout) =>
      runEnvironmentSpeech(updateEnvironmentSpeechUnloadTimeout(prepared, timeout)),
    cloudKeys: () => runEnvironmentSpeech(getCloudSpeechKeys(prepared)),
    setCloudKey: (provider, key) =>
      runEnvironmentSpeech(setCloudSpeechKey(prepared, provider, key)),
    cloudModels: () => runEnvironmentSpeech(getCloudSpeechModels(prepared)),
    postProcess: (payload, signal) =>
      runEnvironmentSpeech(postProcessEnvironmentSpeech(prepared, payload), { signal }).then(
        (result) => result.text,
      ),
  };
}
