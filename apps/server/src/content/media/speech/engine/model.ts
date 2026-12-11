import type { EnvironmentSpeechModel } from "@exodus/contracts/content";

export type SpeechModel = {
  readonly id: string;
  readonly revision: string;
  readonly name: string;
  readonly description: string;
  readonly filename: string;
  readonly size: number;
  readonly sha256: string;
  readonly languages: readonly string[];
  readonly accuracy: number;
  readonly speed: number;
  readonly benchmark: NonNullable<EnvironmentSpeechModel["benchmark"]>;
  readonly recommended: boolean;
  readonly supportsStreaming: boolean;
  readonly supportsLanguageDetection: boolean;
  readonly supportsTranslation: boolean;
};

let cachedModelsPromise: Promise<readonly SpeechModel[]> | undefined;

/** Loads and normalizes the bundled speech catalog on first use instead of at server boot. */
export function loadSpeechModels(): Promise<readonly SpeechModel[]> {
  if (cachedModelsPromise !== undefined) return cachedModelsPromise;
  const loading = import("./catalog.json", { with: { type: "json" } }).then(
    ({ default: catalog }) =>
      catalog.models.map((model) => ({
        ...model,
        accuracy: 0,
        speed: 0,
      })),
    (error) => {
      if (cachedModelsPromise === loading) cachedModelsPromise = undefined;
      throw error;
    },
  );
  cachedModelsPromise = loading;
  return loading;
}

export const DEFAULT_SPEECH_MODEL_ID = "handy-computer/parakeet-unified-en-0.6b-gguf";

export const findSpeechModel = (
  models: readonly SpeechModel[],
  modelId: string,
): SpeechModel | undefined => models.find((model) => model.id === modelId);

export const getSpeechModel = async (modelId: string): Promise<SpeechModel | undefined> =>
  findSpeechModel(await loadSpeechModels(), modelId);

export { effectiveSpeechLanguage } from "@exodus/shared/speech";
