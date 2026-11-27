import type { ProviderDriverKind } from "@exodus/contracts/protocol/identity";
import type { ProviderReplayTranscript } from "@exodus/contracts/execution";

/** Pi sessions already carry runtime instructions in the recorded transcript. */
export function materializeReplayTranscriptRuntimeInstructions(
  transcript: ProviderReplayTranscript,
  _runtime: { readonly driver: ProviderDriverKind; readonly model: string },
): ProviderReplayTranscript {
  return transcript;
}
