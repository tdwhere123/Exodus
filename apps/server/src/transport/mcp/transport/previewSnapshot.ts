/* oxlint-disable exodus/no-raw-mcp-registration -- MCP HTTP transport owns Effect's McpServer registration; McpToolAccess still wraps every handler layer. */
import { OrchestratorMcpFailure } from "@exodus/contracts/protocol/mcp";
import { PreviewAutomationError } from "@exodus/contracts/workspace";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import { McpSchema, McpServer, Tool } from "effect/ai";

import * as ServerConfig from "../../../platform/config/ServerConfig.ts";
import * as ThreadManagementService from "../../../execution/engine/threads/ThreadManagementService.ts";
import { advertisedJsonSchema } from "../server/advertisedJsonSchema.ts";
import * as McpInvocationContext from "../../../protocol/command/McpInvocationContext.ts";
import * as PreviewAutomationBroker from "../../../workspace/preview/session/PreviewAutomationBroker.ts";
import {
  PreviewSnapshotTool,
  PreviewSnapshotToolkit,
} from "../toolkits/environment/preview/tools.ts";
import { cutText, decodeAsAdvertised, parameterValidationMessage } from "./specialTools.ts";

/** Claude Code spills oversized results to files, losing locators; bound both text and its preferred structuredContent. */
export const MAX_SNAPSHOT_TEXT_BYTES = 20_000;
const MAX_SNAPSHOT_VISIBLE_TEXT_CHARS = 8_000;
// Page text and the ARIA tree both shrink to this before either drops below it.
const SNAPSHOT_TEXT_FLOOR_CHARS = 2_000;
const MAX_SNAPSHOT_LOG_ENTRIES = 40;
const MAX_SNAPSHOT_LOG_TEXT_CHARS = 500;
const MAX_SNAPSHOT_IDENTIFIER_CHARS = 2_048;

const encodeJsonText = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const utf8Length = (text: string) => Buffer.byteLength(text, "utf8");

const cutEntryStrings = <A>(entry: A): A =>
  typeof entry === "object" && entry !== null
    ? (Object.fromEntries(
        Object.entries(entry).map(([key, value]) => [
          key,
          typeof value === "string" ? cutText(value, MAX_SNAPSHOT_LOG_TEXT_CHARS) : value,
        ]),
      ) as A)
    : entry;

const hasLongString = (entry: unknown, max: number) =>
  typeof entry === "object" &&
  entry !== null &&
  Object.values(entry).some((value) => typeof value === "string" && value.length > max);

type SnapshotMetadata = {
  readonly url: string;
  readonly title: string;
  readonly visibleText: string;
  readonly consoleEntries: ReadonlyArray<unknown>;
  readonly networkEntries: ReadonlyArray<unknown>;
  readonly actionTimeline: ReadonlyArray<unknown>;
  readonly [key: string]: unknown;
};

const halveToFloor = (chars: number) =>
  chars > SNAPSHOT_TEXT_FLOOR_CHARS
    ? Math.max(SNAPSHOT_TEXT_FLOOR_CHARS, Math.floor(chars / 2))
    : Math.floor(chars / 2);

const boundSnapshotMetadata = (metadata: SnapshotMetadata) => {
  const omitted: Array<string> = [];
  const { accessibilityTree, ...withoutTree } = metadata;
  const ariaTree = typeof accessibilityTree === "string" ? accessibilityTree : undefined;
  if (accessibilityTree !== undefined && ariaTree === undefined) {
    omitted.push("accessibilityTree (use preview_evaluate)");
  }
  const tail = <A>(entries: ReadonlyArray<A>, label: string) => {
    if (entries.length > MAX_SNAPSHOT_LOG_ENTRIES) {
      omitted.push(`${entries.length - MAX_SNAPSHOT_LOG_ENTRIES} older ${label}`);
    }
    const kept = entries.slice(-MAX_SNAPSHOT_LOG_ENTRIES);
    if (kept.some((entry) => hasLongString(entry, MAX_SNAPSHOT_LOG_TEXT_CHARS))) {
      omitted.push(`${label} text after ${MAX_SNAPSHOT_LOG_TEXT_CHARS} characters`);
    }
    return kept.map(cutEntryStrings);
  };
  if (
    metadata.url.length > MAX_SNAPSHOT_IDENTIFIER_CHARS ||
    metadata.title.length > MAX_SNAPSHOT_IDENTIFIER_CHARS
  ) {
    omitted.push(`url or title after ${MAX_SNAPSHOT_IDENTIFIER_CHARS} characters`);
  }
  const bounded = {
    ...withoutTree,
    url: cutText(metadata.url, MAX_SNAPSHOT_IDENTIFIER_CHARS),
    title: cutText(metadata.title, MAX_SNAPSHOT_IDENTIFIER_CHARS),
    consoleEntries: tail(metadata.consoleEntries, "console entries"),
    networkEntries: tail(metadata.networkEntries, "network entries"),
    actionTimeline: tail(metadata.actionTimeline, "action timeline entries"),
  };

  // Per-field character caps can still exceed the total byte ceiling.
  const shedOrder = ["actionTimeline", "networkEntries", "consoleEntries"] as const;
  const lists: Record<(typeof shedOrder)[number], ReadonlyArray<unknown>> = {
    consoleEntries: bounded.consoleEntries,
    networkEntries: bounded.networkEntries,
    actionTimeline: bounded.actionTimeline,
  };
  const dropped: Record<(typeof shedOrder)[number], number> = {
    consoleEntries: 0,
    networkEntries: 0,
    actionTimeline: 0,
  };
  let visibleTextChars = Math.min(metadata.visibleText.length, MAX_SNAPSHOT_VISIBLE_TEXT_CHARS);
  let ariaTreeChars = Math.min(ariaTree?.length ?? 0, 20_000);
  const value = () => ({
    ...bounded,
    ...(ariaTree === undefined ? {} : { accessibilityTree: cutText(ariaTree, ariaTreeChars) }),
    visibleText: cutText(metadata.visibleText, visibleTextChars),
    ...lists,
  });
  let text = encodeJsonText(value());
  while (utf8Length(text) > MAX_SNAPSHOT_TEXT_BYTES) {
    // Logs shed first, oldest first. Below the floors, the locator-bearing tree goes last.
    const key =
      shedOrder.find((candidate) => lists[candidate].length > 0) ??
      (visibleTextChars > SNAPSHOT_TEXT_FLOOR_CHARS
        ? "visibleText"
        : ariaTreeChars > SNAPSHOT_TEXT_FLOOR_CHARS
          ? "accessibilityTree"
          : visibleTextChars > 0
            ? "visibleText"
            : ariaTreeChars > 0
              ? "accessibilityTree"
              : undefined);
    if (key === undefined) break;
    if (key === "visibleText") {
      visibleTextChars = halveToFloor(visibleTextChars);
    } else if (key === "accessibilityTree") {
      ariaTreeChars = halveToFloor(ariaTreeChars);
    } else {
      const keep = Math.floor(lists[key].length / 2);
      dropped[key] += lists[key].length - keep;
      lists[key] = keep === 0 ? [] : lists[key].slice(-keep);
    }
    text = encodeJsonText(value());
  }
  if (visibleTextChars < metadata.visibleText.length) {
    omitted.push(
      `visibleText after ${visibleTextChars} characters (use preview_evaluate for more)`,
    );
  }
  if (ariaTree !== undefined && ariaTreeChars < ariaTree.length) {
    omitted.push(`accessibilityTree after ${ariaTreeChars} characters`);
  }
  for (const key of shedOrder) {
    if (dropped[key] > 0) {
      omitted.push(`${dropped[key]} of ${bounded[key].length} ${key}`);
    }
  }
  return { value: value(), text, omitted };
};

export class PreviewScreenshotSaveError extends Schema.TaggedError<PreviewScreenshotSaveError>()(
  "PreviewScreenshotSaveError",
  {
    screenshotPath: Schema.String,
    stage: Schema.Literals(["create_directory", "write_file"]),
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Could not save preview screenshot to ${this.screenshotPath}.`;
  }
}

const MAX_SCREENSHOT_SITE_SLUG_LENGTH = 40;

const screenshotSiteSlug = (rawUrl: string): string => {
  try {
    const slug = new URL(rawUrl).hostname
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, MAX_SCREENSHOT_SITE_SLUG_LENGTH)
      .replace(/-+$/g, "");
    return slug || "site";
  } catch {
    return "site";
  }
};

export const saveScreenshot = Effect.fn("McpHttpServer.saveScreenshot")(function* (
  pageUrl: string,
  data: Uint8Array,
) {
  if (data.byteLength === 0) {
    return yield* new OrchestratorMcpFailure({
      code: "invalid_request",
      message: "Preview snapshot did not contain requested PNG pixels.",
    });
  }
  const config = yield* ServerConfig.ServerConfig;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const millis = yield* Clock.currentTimeMillis;
  const random = yield* SecureRandom.SecureRandom;
  const unique = (yield* random.uuidV4()).slice(0, 8);
  const fileName = `browser-screenshot-${screenshotSiteSlug(pageUrl)}-${millis.toString(36)}-${unique}.png`;
  const screenshotPath = path.join(config.browserArtifactsDir, fileName);
  yield* fileSystem
    .makeDirectory(config.browserArtifactsDir, { recursive: true })
    .pipe(
      Effect.mapError(
        (cause) =>
          new PreviewScreenshotSaveError({ screenshotPath, stage: "create_directory", cause }),
      ),
    );
  yield* fileSystem
    .writeFile(screenshotPath, data)
    .pipe(
      Effect.mapError(
        (cause) => new PreviewScreenshotSaveError({ screenshotPath, stage: "write_file", cause }),
      ),
    );
  return screenshotPath;
});

const isOrchestratorMcpFailure = Schema.is(OrchestratorMcpFailure);
const isPreviewAutomationError = Schema.is(PreviewAutomationError);
const isPreviewScreenshotSaveError = Schema.is(PreviewScreenshotSaveError);

const previewSnapshotFailure = Effect.fn("previewSnapshotFailure")(function <E>(
  cause: Cause.Cause<E>,
) {
  if (Cause.hasInterrupts(cause) || cause.reasons.some(Cause.isDieReason)) {
    return Effect.failCause(cause).pipe(Effect.orDie);
  }
  const failures = cause.reasons.filter(Cause.isFailReason);
  const firstFailure = failures[0]?.error;
  const errorTag =
    typeof firstFailure === "object" &&
    firstFailure !== null &&
    "_tag" in firstFailure &&
    typeof firstFailure._tag === "string"
      ? firstFailure._tag
      : "PreviewSnapshotError";
  // Preview errors contain server-authored recovery guidance, never page output.
  const message =
    isPreviewAutomationError(firstFailure) ||
    isPreviewScreenshotSaveError(firstFailure) ||
    isOrchestratorMcpFailure(firstFailure)
      ? firstFailure.message
      : parameterValidationMessage(firstFailure);
  const result = new McpSchema.CallToolResult({
    isError: true,
    structuredContent: {
      error: {
        _tag: errorTag,
        operation: "snapshot",
        failureCount: failures.length,
        ...(isPreviewScreenshotSaveError(firstFailure)
          ? { stage: firstFailure.stage, screenshotPath: firstFailure.screenshotPath }
          : {}),
        ...(message === undefined ? {} : { message }),
      },
    },
    // Some clients show only the text content and others only structuredContent, so both carry it.
    content: [{ type: "text", text: `Preview snapshot failed: ${message ?? `${errorTag}.`}` }],
  });
  return Effect.logWarning("preview snapshot failed", {
    operation: "snapshot",
    errorTag,
    failureCount: failures.length,
  }).pipe(Effect.as(result));
});

type CapturedSnapshot = SnapshotMetadata & {
  readonly url: string;
  readonly screenshot: {
    readonly mimeType?: "image/png";
    readonly data?: string;
    readonly width: number;
    readonly height: number;
  };
  readonly fullScreenshot?: { readonly data: string };
};

const advertisedPreviewSnapshotTool = (tool: typeof PreviewSnapshotTool) =>
  new McpSchema.Tool({
    name: tool.name,
    description: Tool.getDescription(tool),
    inputSchema: advertisedJsonSchema(tool),
    annotations: {
      ...Context.getOption(tool.annotations, Tool.Title).pipe(
        Option.map((title) => ({ title })),
        Option.getOrUndefined,
      ),
      readOnlyHint: Context.get(tool.annotations, Tool.Readonly),
      destructiveHint: Context.get(tool.annotations, Tool.Destructive),
      idempotentHint: Context.get(tool.annotations, Tool.Idempotent),
      openWorldHint: Context.get(tool.annotations, Tool.OpenWorld),
    },
  });

export const registerPreviewSnapshot = Effect.fn("McpHttpServer.registerPreviewSnapshot")(
  function* () {
    const server = yield* McpServer.McpServer;
    const broker = yield* PreviewAutomationBroker.PreviewAutomationBroker;
    const threads = yield* ThreadManagementService.ThreadManagementService;
    const saveServices = yield* Effect.context<
      ServerConfig.ServerConfig | FileSystem.FileSystem | Path.Path | SecureRandom.SecureRandom
    >();
    const built = yield* decodeAsAdvertised(PreviewSnapshotToolkit);
    const tool = PreviewSnapshotTool;
    yield* server.addTool({
      tool: advertisedPreviewSnapshotTool(tool),
      annotations: tool.annotations,
      handle: (payload) =>
        Effect.withFiber((fiber) => {
          const invocation = Context.getUnsafe(
            fiber.context,
            McpInvocationContext.McpInvocationContext,
          );
          return built.handle("preview_snapshot", payload).pipe(
            Stream.unwrap,
            Stream.run(Sink.last()),
            Effect.flatMap(
              Effect.fromOption(
                () =>
                  new OrchestratorMcpFailure({
                    code: "orchestration_error",
                    message: "Preview snapshot returned no result.",
                  }),
              ),
            ),
            Effect.provideService(PreviewAutomationBroker.PreviewAutomationBroker, broker),
            Effect.provideService(ThreadManagementService.ThreadManagementService, threads),
            Effect.provideService(McpInvocationContext.McpInvocationContext, invocation),
            Effect.flatMap(({ encodedResult }) =>
              Effect.gen(function* () {
                const snapshot = encodedResult as CapturedSnapshot;
                const { screenshot, fullScreenshot, ...page } = snapshot;
                const includeImage = payload?.includeImage === true;
                const needsPixels = payload?.save === true || includeImage;
                if (needsPixels && (screenshot.mimeType !== "image/png" || !screenshot.data)) {
                  return yield* new OrchestratorMcpFailure({
                    code: "invalid_request",
                    message: "Preview snapshot did not contain requested PNG pixels.",
                  });
                }
                const png =
                  needsPixels && screenshot.data
                    ? new Uint8Array(Buffer.from(screenshot.data, "base64"))
                    : undefined;
                const screenshotPath =
                  payload?.save === true && png
                    ? yield* saveScreenshot(
                        snapshot.url,
                        fullScreenshot
                          ? new Uint8Array(Buffer.from(fullScreenshot.data, "base64"))
                          : png,
                      )
                    : undefined;
                // Providers replay images on later requests, and some reject them; include images only when requested.
                if (screenshotPath !== undefined && !includeImage) {
                  const saved = {
                    url: cutText(snapshot.url, MAX_SNAPSHOT_IDENTIFIER_CHARS),
                    screenshotPath,
                  };
                  return new McpSchema.CallToolResult({
                    isError: false,
                    structuredContent: saved,
                    content: [{ type: "text", text: encodeJsonText(saved) }],
                  });
                }
                const metadata = {
                  ...page,
                  screenshot: {
                    mimeType: "image/png" as const,
                    width: screenshot.width,
                    height: screenshot.height,
                  },
                  ...(screenshotPath === undefined ? {} : { screenshotPath }),
                };
                const bounded = boundSnapshotMetadata(metadata);
                return new McpSchema.CallToolResult({
                  isError: false,
                  structuredContent:
                    bounded.omitted.length === 0
                      ? bounded.value
                      : { ...bounded.value, omitted: bounded.omitted },
                  content: [
                    {
                      type: "text",
                      text: encodeJsonText({
                        url: cutText(snapshot.url, MAX_SNAPSHOT_IDENTIFIER_CHARS),
                      }),
                    },
                    { type: "text", text: bounded.text },
                    ...(bounded.omitted.length === 0
                      ? []
                      : [
                          {
                            type: "text" as const,
                            text: `Snapshot text was bounded. Omitted: ${bounded.omitted.join("; ")}.`,
                          },
                        ]),
                    ...(includeImage && png
                      ? [{ type: "image" as const, data: png, mimeType: "image/png" as const }]
                      : []),
                  ],
                });
              }),
            ),
            Effect.provide(saveServices),
            Effect.matchCauseEffect({
              onFailure: previewSnapshotFailure,
              onSuccess: Effect.succeed,
            }),
          );
        }),
    });
  },
);
