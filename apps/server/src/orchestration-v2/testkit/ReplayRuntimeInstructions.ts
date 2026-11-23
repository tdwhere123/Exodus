import type { ProviderDriverKind, ProviderReplayTranscript } from "@t3tools/contracts";

/** Pi sessions already carry runtime instructions in the recorded transcript. */
export function materializeReplayTranscriptRuntimeInstructions(
  transcript: ProviderReplayTranscript,
  _runtime: { readonly driver: ProviderDriverKind; readonly model: string },
): ProviderReplayTranscript {
  return transcript;
}
