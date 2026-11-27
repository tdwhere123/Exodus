import { OrchestratorMcpFailure } from "@exodus/contracts/protocol/mcp";
import * as Effect from "effect/Effect";

import * as HtmlRender from "../../../../../content/artifact/HtmlRender.ts";
import * as McpToolAccess from "../../../access/McpToolAccess.ts";
import { loadCaller } from "../../../access/threadAccess.ts";
import { HtmlPreviewToolkit, HtmlRenderToolkit, type HtmlToolkit } from "./tools.ts";

const INVALID_PAGE_ERRORS = new Set([
  "HtmlRenderFileError",
  "HtmlRenderFileTooLargeError",
  "HtmlRenderImagesNotFoundError",
  "HtmlRenderImageTooLargeError",
  "HtmlRenderPageTooLargeError",
  "HtmlRenderViewportHeightError",
]);

const toFailure = (error: { readonly _tag: string; readonly message: string }) =>
  new OrchestratorMcpFailure({
    code:
      error._tag === "HtmlRenderPathDeniedError"
        ? "capability_denied"
        : INVALID_PAGE_ERRORS.has(error._tag)
          ? "invalid_request"
          : "orchestration_error",
    message: error.message,
  });

const pageInput = Effect.fn("HtmlToolkit.pageInput")(function* (input: {
  readonly html?: string | undefined;
  readonly path?: string | undefined;
}) {
  const source =
    input.html !== undefined && input.path === undefined
      ? { html: input.html }
      : input.path !== undefined && input.html === undefined
        ? { path: input.path }
        : undefined;
  if (source === undefined) {
    return yield* new OrchestratorMcpFailure({
      code: "invalid_request",
      message: "Pass exactly one of html or path.",
    });
  }
  const { scope, limits } = yield* loadCaller();
  if (!scope.thread) {
    return yield* new OrchestratorMcpFailure({
      code: "thread_credential_required",
      message: "HTML rendering requires a calling thread.",
    });
  }
  return {
    source,
    caller: {
      threadId: scope.thread.threadId,
      fullAccess: limits.runtimeMode === "full-access",
      ...(scope.thread.execution === undefined ? {} : { executionCredential: scope.thread }),
    },
  };
});

const handlers = {
  html_preview: McpToolAccess.readsAsCaller((input) =>
    Effect.gen(function* () {
      const htmlRender = yield* HtmlRender.HtmlRender;
      const { source, caller } = yield* pageInput(input);
      const { png, ...preview } = yield* htmlRender
        .preview({ ...source, caller, width: input.width, appearance: input.appearance })
        .pipe(Effect.mapError(toFailure));
      return {
        ...preview,
        screenshot: {
          mimeType: "image/png" as const,
          data: png,
          width: preview.width,
          height: preview.capturedHeight,
        },
      };
    }),
  ),
  html_render: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const htmlRender = yield* HtmlRender.HtmlRender;
      const { source, caller } = yield* pageInput(input);
      const reference = yield* htmlRender
        .publish({ ...source, ...caller, title: input.title, height: input.height })
        .pipe(Effect.mapError(toFailure));
      return {
        htmlRender: reference,
        message:
          "Shown to the reader above your reply. Don't mention or describe the page; reply with only what it doesn't already say.",
      };
    }),
  ),
} satisfies McpToolAccess.Handlers<typeof HtmlToolkit.tools>;

export const layerPreview = McpToolAccess.toLayer(HtmlPreviewToolkit, {
  html_preview: handlers.html_preview,
});

export const layerRender = McpToolAccess.toLayer(HtmlRenderToolkit, {
  html_render: handlers.html_render,
});
