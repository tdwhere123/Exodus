import type { BindingId, ThreadId } from "@exodus/contracts/protocol/identity";
import * as Context from "effect/Context";

export class MainQuestionContinuationBinding extends Context.Reference<
  | { readonly bindingId: BindingId; readonly generation: number; readonly threadId: ThreadId }
  | undefined
>("@exodus/server/execution/binding/MainQuestionContinuationBinding", {
  defaultValue: () => undefined,
}) {}
