import type { MediaReference } from "@exodus/client-runtime/media-reference";
import type { AssetResource } from "@exodus/contracts/content";
import type { EnvironmentId, ThreadId } from "@exodus/contracts/protocol/identity";
import type { FileBackedComposerAttachment } from "./composerImages";

export type MediaActionsSource = {
  readonly reference?: MediaReference;
  readonly name: string;
  readonly mimeType: string;
  readonly sourceIdentifier?: string;
} & (
  | { readonly uri: string }
  | { readonly attachment: FileBackedComposerAttachment }
  | {
      readonly environmentId: EnvironmentId;
      readonly threadId?: ThreadId;
      readonly resource: AssetResource;
    }
);
