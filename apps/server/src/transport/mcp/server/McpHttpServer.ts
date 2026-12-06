import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import { HttpEffect, HttpServerRequest, HttpServerResponse } from "effect/http";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import { McpSchema, McpServer, Tool, Toolkit } from "effect/ai";
import { MCP_TOOL_EXPOSURE_HEADER } from "@exodus/provider-core/server/mcpSession";

import packageJson from "../../../../package.json" with { type: "json" };
import * as ExecutionPermitHttp from "../../http/auth/ExecutionPermitHttp.ts";
import { layer as layerExodusHandlers } from "../exodus/handlers.ts";
import { ExodusToolkit } from "../exodus/tools.ts";
import { FileDraftToolkit, layerFileDraftHandlers } from "../exodus/fileDraft.ts";
import {
  buildToolCatalog,
  EXODUS_DIRECT_TOOLS_HEADER,
  isExodusExecutionKind,
  isToolCallableByPolicy,
  isToolListedByPolicy,
  listDirectToolNamesForSession,
  parseMcpToolExposureMode,
  TOOL_SEARCH_NAME,
  validateToolCatalogEntry,
  type ExodusToolCatalog,
  type ToolExposureSessionContext,
} from "../../../access/tool-policy/toolExposurePolicy.ts";
import * as HtmlRender from "../../../content/artifact/HtmlRender.ts";
import { MCP_HTTP_PATH } from "../../../platform/http/httpCors.ts";
import * as MilestoneEvents from "../../../execution/engine/milestones/MilestoneEvents.ts";
import * as ThreadCommandExecutor from "../../../execution/engine/commit/ThreadCommandExecutor.ts";
import { advertisedJsonSchema } from "./advertisedJsonSchema.ts";
import * as McpInvocationContext from "../../../protocol/command/McpInvocationContext.ts";
import * as McpToolAccess from "../access/McpToolAccess.ts";
import * as McpToolExposure from "../access/McpToolExposure.ts";
import * as McpWebhookTransport from "../transport/McpWebhookTransport.ts";
import * as OrchestratorMcpService from "../services/OrchestratorMcpService.ts";
import * as ThreadMetadataMcpService from "../services/ThreadMetadataMcpService.ts";
import * as WorktreeMcpService from "../services/WorktreeMcpService.ts";
import * as AttachmentHandlers from "../toolkits/content/attachment/handlers.ts";
import { AttachmentToolkit } from "../toolkits/content/attachment/tools.ts";
import * as DeviceHandlers from "../toolkits/environment/device/handlers.ts";
import { DeviceStandardToolkit } from "../toolkits/environment/device/tools.ts";
import * as EnvironmentHandlers from "../toolkits/environment/environment/handlers.ts";
import { EnvironmentToolkit } from "../toolkits/environment/environment/tools.ts";
import * as HtmlHandlers from "../toolkits/content/html/handlers.ts";
import { HtmlRenderToolkit } from "../toolkits/content/html/tools.ts";
import * as IssuesHandlers from "../toolkits/workspace/issues/handlers.ts";
import { IssuesToolkit } from "../toolkits/workspace/issues/tools.ts";
import * as MessageHandlers from "../toolkits/communication/message/handlers.ts";
import { MessageToolkit } from "../toolkits/communication/message/tools.ts";
import * as OrchestratorHandlers from "../toolkits/communication/orchestrator/handlers.ts";
import { OrchestratorToolkit } from "../toolkits/communication/orchestrator/tools.ts";
import * as RemoteHostHandlers from "../toolkits/environment/remoteHost/handlers.ts";
import { RemoteHostToolkit } from "../toolkits/environment/remoteHost/tools.ts";
import * as PreviewHandlers from "../toolkits/environment/preview/handlers.ts";
import { PreviewStandardToolkit } from "../toolkits/environment/preview/tools.ts";
import * as PreviewControlsHandlers from "../toolkits/environment/previewControls/handlers.ts";
import { PreviewControlsToolkit } from "../toolkits/environment/previewControls/tools.ts";
import * as ProjectHandlers from "../toolkits/workspace/project/handlers.ts";
import { ProjectToolkit } from "../toolkits/workspace/project/tools.ts";
import * as PullRequestsHandlers from "../toolkits/workspace/pullRequests/handlers.ts";
import { PullRequestsToolkit } from "../toolkits/workspace/pullRequests/tools.ts";
import * as ThemeHandlers from "../toolkits/environment/theme/handlers.ts";
import { ThemeToolkit } from "../toolkits/environment/theme/tools.ts";
import * as ThreadHandlers from "../toolkits/communication/thread/handlers.ts";
import { ThreadToolkit } from "../toolkits/communication/thread/tools.ts";
import * as ToolSearchHandlers from "../toolkits/communication/toolSearch/handlers.ts";
import { ToolSearchToolkit } from "../toolkits/communication/toolSearch/tools.ts";
import * as WorkflowHandlers from "../toolkits/communication/workflow/handlers.ts";
import { WorkflowToolkit } from "../toolkits/communication/workflow/tools.ts";
import * as WorktreeHandlers from "../toolkits/workspace/worktree/handlers.ts";
import { WorktreeToolkit } from "../toolkits/workspace/worktree/tools.ts";
import { layerMcpAuthMiddleware, mcpProtocols } from "../transport/httpAuth.ts";
import { registerPreviewSnapshot } from "../transport/previewSnapshot.ts";
import {
  decodeAsAdvertised,
  imageToolRegistration,
  registerDeviceScreenshot,
  registerHtmlPreview,
  withToolSpans,
} from "../transport/specialTools.ts";

export { McpClientAuthenticator } from "../transport/httpAuth.ts";
export {
  MAX_SNAPSHOT_TEXT_BYTES,
  PreviewScreenshotSaveError,
} from "../transport/previewSnapshot.ts";

const isToolEnabledInCurrentRequest = (annotations: Context.Context<never>): boolean => {
  const enabledWhen = Context.getOrUndefined(annotations, McpSchema.EnabledWhen);
  return enabledWhen === undefined || enabledWhen({ protocolVersion: "", capabilities: {} });
};

const cachedServerCatalogs = new WeakMap<
  McpServer.McpServer["Service"],
  {
    readonly registeredTools: ReadonlyArray<McpServer.McpServer["Service"]["tools"][number]>;
    readonly catalog: ExodusToolCatalog;
  }
>();

const getValidatedServerToolCatalog = (
  server: McpServer.McpServer["Service"],
): ExodusToolCatalog => {
  const currentTools = server.tools;
  const cached = cachedServerCatalogs.get(server);
  if (
    cached !== undefined &&
    cached.registeredTools.length === currentTools.length &&
    cached.registeredTools.every((entry, index) => entry === currentTools[index])
  ) {
    return cached.catalog;
  }
  const snapshot = [...currentTools];
  const catalog = buildToolCatalog(
    snapshot.map(({ tool, annotations }) => ({
      name: tool.name,
      description: tool.description ?? "",
      annotations,
    })),
  );
  cachedServerCatalogs.set(server, { registeredTools: snapshot, catalog });
  return catalog;
};

const withValidatedToolRegistration = Effect.fn("McpHttpServer.withValidatedToolRegistration")(
  function* <A, E, R>(registration: Effect.Effect<A, E, R>) {
    const server = yield* McpServer.McpServer;
    const validatedServer = McpServer.McpServer.of({
      ...server,
      addTool: Effect.fn("McpHttpServer.validatedAddTool")((options) => {
        try {
          const existingNames = new Set(server.tools.map(({ tool }) => tool.name));
          validateToolCatalogEntry(existingNames, {
            name: options.tool.name,
            description: options.tool.description ?? "",
            annotations: options.annotations,
          });
        } catch (error) {
          return Effect.die(error);
        }
        return server.addTool(options);
      }),
    });
    return yield* registration.pipe(Effect.provideService(McpServer.McpServer, validatedServer));
  },
);

const validatedImageToolRegistration = <Tools extends Record<string, Tool.Any>, A, E, R, EX, RX>(
  register: Effect.Effect<A, E, R>,
  handlers: McpToolAccess.HandlersLayer<Tools, EX, RX>,
) => imageToolRegistration(withValidatedToolRegistration(register), handlers);

/** `McpServer.registerToolkit` advertises the full codec schema; agents get the compact one. */
const withAdvertisedSchemas = Effect.fn("McpHttpServer.withAdvertisedSchemas")(function* <
  Tools extends Record<string, Tool.Any>,
  A,
  E,
  R,
>(toolkit: Toolkit.Toolkit<Tools>, registration: Effect.Effect<A, E, R>) {
  const server = yield* McpServer.McpServer;
  const tools: Record<string, Tool.Any> = toolkit.tools;
  const advertisingServer = McpServer.McpServer.of({
    ...server,
    addTool: Effect.fn("McpServer.addTool")(function (options) {
      const tool = tools[options.tool.name];
      return server.addTool(
        tool === undefined
          ? options
          : {
              ...options,
              tool: new McpSchema.Tool({
                ...options.tool,
                inputSchema: advertisedJsonSchema(tool),
              }),
            },
      );
    }),
  });
  return yield* registration.pipe(Effect.provideService(McpServer.McpServer, advertisingServer));
});

/** Hands each call the services its registration was built with; the request's own still win. */
const provideRegistrationServices = <Services>() =>
  McpServer.middleware<{ provides: Services }>()(
    Effect.map(
      Effect.context<Services>(),
      (services) => (effect) =>
        Effect.updateContext(effect, (request: Context.Context<never>) =>
          Context.merge(services, request),
        ),
    ),
  );

/**
 * Tools declare their handler services as request-level dependencies. Those
 * built with the server are provided here; `McpInvocationContext` is left to
 * the transport, whose auth middleware resolves it per request.
 */
export const toolkitRegistration = <Tools extends Record<string, Tool.Any>, EX, RX>(
  toolkit: Toolkit.Toolkit<Tools>,
  handlers: McpToolAccess.HandlersLayer<Tools, EX, RX>,
) =>
  Layer.effectDiscard(
    Effect.suspend(() => {
      try {
        buildToolCatalog(
          Object.values(toolkit.tools).map((tool) => ({
            name: tool.name,
            description: Tool.getDescription(tool),
            annotations: tool.annotations,
          })),
        );
      } catch (error) {
        return Effect.die(error);
      }
      return withValidatedToolRegistration(
        withToolSpans(
          withAdvertisedSchemas(toolkit, McpServer.registerToolkit(decodeAsAdvertised(toolkit))),
        ),
      );
    }),
  ).pipe(
    Layer.provide(
      provideRegistrationServices<
        Exclude<Tool.Requirements<Tools[keyof Tools]>, McpInvocationContext.McpInvocationContext>
      >().layer,
    ),
    Layer.provide(McpServer.McpServer.layer),
    Layer.provide(McpToolAccess.HandlersLayer.layer(handlers)),
  );

export const layerHtmlToolkit = Layer.mergeAll(
  toolkitRegistration(HtmlRenderToolkit, HtmlHandlers.layerRender),
  validatedImageToolRegistration(registerHtmlPreview(), HtmlHandlers.layerPreview),
).pipe(Layer.provide(HtmlRender.layer));

const layerPreviewStandardToolkitRegistration = toolkitRegistration(
  PreviewStandardToolkit,
  PreviewHandlers.layerStandard,
);

const layerPreviewSnapshotRegistration = validatedImageToolRegistration(
  registerPreviewSnapshot(),
  PreviewHandlers.layerSnapshot,
);

export const layerPreviewToolkit = Layer.mergeAll(
  layerPreviewStandardToolkitRegistration,
  layerPreviewSnapshotRegistration,
);

export const layerOrchestratorToolkit = toolkitRegistration(
  OrchestratorToolkit,
  OrchestratorHandlers.layer,
).pipe(Layer.provide(OrchestratorMcpService.layer), Layer.provide(ThreadMetadataMcpService.layer));

export const layerThreadToolkit = toolkitRegistration(ThreadToolkit, ThreadHandlers.layer);
const layerWorkflowToolkit = toolkitRegistration(WorkflowToolkit, WorkflowHandlers.layer);

const layerMessageToolkit = toolkitRegistration(MessageToolkit, MessageHandlers.layer);
export const layerExodusToolkit = toolkitRegistration(ExodusToolkit, layerExodusHandlers);
export const layerFileDraftToolkit = toolkitRegistration(FileDraftToolkit, layerFileDraftHandlers);
const layerRemoteHostToolkit = toolkitRegistration(RemoteHostToolkit, RemoteHostHandlers.layer);

const layerWorktreeToolkitRegistration = toolkitRegistration(
  WorktreeToolkit,
  WorktreeHandlers.layer,
).pipe(Layer.provide(WorktreeMcpService.layer));

const layerPreviewControlsRegistration = toolkitRegistration(
  PreviewControlsToolkit,
  PreviewControlsHandlers.layer,
);

const layerEnvironmentToolkit = toolkitRegistration(
  EnvironmentToolkit,
  EnvironmentHandlers.layer,
).pipe(Layer.provide(ThreadCommandExecutor.layer));

const layerThemeToolkit = toolkitRegistration(ThemeToolkit, ThemeHandlers.layer).pipe(
  Layer.provide(ThreadCommandExecutor.layer),
);

export const layerProjectRegistration = toolkitRegistration(ProjectToolkit, ProjectHandlers.layer);

export const layerAttachmentToolkit = toolkitRegistration(
  AttachmentToolkit,
  AttachmentHandlers.layer,
);

export const layerPullRequestsToolkit = toolkitRegistration(
  PullRequestsToolkit,
  PullRequestsHandlers.layer,
);

const layerIssuesToolkit = toolkitRegistration(IssuesToolkit, IssuesHandlers.layer);

const layerDeviceStandardToolkitRegistration = toolkitRegistration(
  DeviceStandardToolkit,
  DeviceHandlers.layerStandard,
);

const layerDeviceScreenshotRegistration = validatedImageToolRegistration(
  registerDeviceScreenshot(),
  DeviceHandlers.layerScreenshot,
);

export const layerDeviceToolkit = Layer.mergeAll(
  layerDeviceStandardToolkitRegistration,
  layerDeviceScreenshotRegistration,
);

/**
 * `McpServer` for in-process calls, which provide `McpInvocationContext`
 * around `callTool` as the auth middleware does for each /mcp request.
 */
export const layerInProcessMcpServer = McpServer.middleware<{
  provides: McpInvocationContext.McpInvocationContext;
}>()(
  (effect) =>
    Effect.flatMap(
      Effect.serviceOption(McpInvocationContext.McpInvocationContext),
      Option.match({
        onNone: () => Effect.die("Provide McpInvocationContext around the in-process MCP call."),
        onSome: (scope) =>
          Effect.provideService(effect, McpInvocationContext.McpInvocationContext, scope),
      }),
    ),
  { global: true },
).pipe(Layer.provideMerge(McpServer.McpServer.layer));

const layerExecutionToolCeiling = McpServer.visibility(
  Effect.gen(function* () {
    const server = yield* McpServer.McpServer;
    // Untraced: runs once per tool on every tools/list and tools/call check.
    return Effect.fnUntraced(function* ({ method, target }: McpServer.MiddlewareOptions) {
      if (method !== "tools/list" && method !== "tools/call") return true;
      const scope = Option.getOrUndefined(
        yield* Effect.serviceOption(McpInvocationContext.McpInvocationContext),
      );
      const session = yield* McpToolExposure.resolveToolExposureSession(scope, {
        deferredToolSearchEnabled: true,
      });
      return isToolCallableByPolicy(getValidatedServerToolCatalog(server), session, target);
    });
  }),
  { global: true },
);

export const layerMcpTransport = <RA, RE, RR>(registrations: Layer.Layer<RA, RE, RR>) =>
  McpServer.layerHttp({
    name: "Exodus",
    version: packageJson.version,
    path: MCP_HTTP_PATH,
    protocols: mcpProtocols,
    allowSessionTermination: true,
    registrations: Layer.merge(registrations, layerExecutionToolCeiling),
  }).pipe(Layer.provide(layerMcpAuthMiddleware));

/** Every tool the Exodus MCP server advertises. AgentContextBudget.test.ts measures this set. */
export const layerTools = Layer.mergeAll(
  layerPreviewToolkit,
  layerOrchestratorToolkit,
  layerThreadToolkit,
  layerWorkflowToolkit,
  layerAttachmentToolkit,
  layerProjectRegistration,
  layerEnvironmentToolkit,
  layerThemeToolkit,
  layerPreviewControlsRegistration,
  layerWorktreeToolkitRegistration,
  layerPullRequestsToolkit,
  layerIssuesToolkit,
  layerDeviceToolkit,
  layerHtmlToolkit,
  layerMessageToolkit,
  layerExodusToolkit,
  layerFileDraftToolkit,
  layerRemoteHostToolkit,
);

const layerToolExposure = Layer.effect(
  McpToolExposure.McpToolExposure,
  Effect.gen(function* () {
    const server = yield* McpServer.McpServer;
    return McpToolExposure.createToolExposureService({
      getCatalog: () => getValidatedServerToolCatalog(server),
      // Search finds only what this caller could list; these predicates read the request's scope.
      isToolEnabledForRequest: (toolName) => {
        const registered = server.tools.find(({ tool }) => tool.name === toolName);
        return registered !== undefined && isToolEnabledInCurrentRequest(registered.annotations);
      },
      announceListChanged: () => server.notifications["notifications/tools/list_changed"]({}),
    });
  }),
);

const attachDirectToolsHeaderIfHttp = (
  server: McpServer.McpServer["Service"],
  catalog: ExodusToolCatalog,
  taggedRequests: WeakSet<object>,
  session: ToolExposureSessionContext,
) =>
  Effect.sync(() => {
    const fiber = Fiber.getCurrent();
    if (fiber === undefined) return;
    const request = Context.getOrUndefined(fiber.context, HttpServerRequest.HttpServerRequest);
    if (request === undefined || taggedRequests.has(request)) return;
    taggedRequests.add(request);
    const eligibleNames = server.tools
      .filter(({ annotations }) => isToolEnabledInCurrentRequest(annotations))
      .map(({ tool }) => tool.name);
    const directNames = listDirectToolNamesForSession(catalog, session, eligibleNames);
    HttpEffect.appendPreResponseHandlerUnsafe(fiber.context, (_req, response) =>
      Effect.succeed(
        HttpServerResponse.setHeader(response, EXODUS_DIRECT_TOOLS_HEADER, directNames.join(",")),
      ),
    );
  });

/**
 * Applies session-scoped progressive disclosure across deferred HTTP clients,
 * Pi bridge catalog negotiation, and search-off direct-only listing.
 */
const layerDeferredListing = McpServer.visibility(
  Effect.gen(function* () {
    const server = yield* McpServer.McpServer;
    const exposure = yield* McpToolExposure.McpToolExposure;
    const taggedDirectHeaderRequests = new WeakSet<object>();
    // Untraced: it runs once per tool on every list request.
    return Effect.fnUntraced(function* ({ method, target, headers }: McpServer.MiddlewareOptions) {
      if (method !== "tools/list") return true;
      const scope = Option.getOrUndefined(
        yield* Effect.serviceOption(McpInvocationContext.McpInvocationContext),
      );
      const mode = parseMcpToolExposureMode(headers[MCP_TOOL_EXPOSURE_HEADER]);
      const session = yield* McpToolExposure.resolveToolExposureSession(scope, {
        deferredToolSearchEnabled: mode === "deferred" || mode === "catalog",
      });
      const catalog = getValidatedServerToolCatalog(server);
      if (mode === "catalog" || mode === "direct") {
        yield* attachDirectToolsHeaderIfHttp(server, catalog, taggedDirectHeaderRequests, session);
      }
      const providerSessionId = scope?.thread?.providerSessionId;
      if (
        mode === "deferred" &&
        providerSessionId === undefined &&
        !isExodusExecutionKind(session.kind)
      ) {
        return target !== TOOL_SEARCH_NAME;
      }
      const isDeferredLoaded =
        providerSessionId !== undefined && exposure.isToolLoaded(providerSessionId, target);
      return isToolListedByPolicy(catalog, session, target, { mode, isDeferredLoaded });
    });
  }),
  { global: true },
);

/** Outside layerTools: the clients its budget measures never list `tool_search`. */
export const layerToolSearch = Layer.mergeAll(
  toolkitRegistration(ToolSearchToolkit, ToolSearchHandlers.layer),
  layerDeferredListing,
).pipe(Layer.provide(layerToolExposure));

/**
 * A webhook subscription belongs to the outside client's session. Its id is the same for the
 * session's whole life, and a client signs in again rather than refreshing a token, so a new
 * sign-in is a new principal whose subscriptions the old session's end does not touch.
 */
const webhookPrincipal = Effect.serviceOption(McpInvocationContext.McpInvocationContext).pipe(
  Effect.flatMap((scope) => {
    const client = Option.getOrUndefined(scope)?.client;
    return client === undefined
      ? Effect.fail(
          new McpSchema.Forbidden({
            message: "Webhook delivery needs an outside client's sign-in",
          }),
        )
      : Effect.succeed(client.sessionId);
  }),
);

/** Webhooks reach public addresses only, through a client pinned to the address it checked. */
const layerWebhookTransport = Layer.unwrap(
  Effect.gen(function* () {
    const transport = McpWebhookTransport.make(yield* McpWebhookTransport.allowedHosts);
    return Layer.merge(
      Layer.succeed(McpServer.CallbackGuard, {
        allowsPlaintext: transport.allowsPlaintext,
        check: Effect.fn("McpHttpServer.webhookCallbackCheck")(function* (url: URL) {
          return yield* transport
            .check(url)
            .pipe(Effect.mapError((error) => new McpServer.CallbackRejected(error)));
        }),
      }),
      transport.layerClient,
    );
  }).pipe(Effect.orDie),
);

/**
 * Milestones as MCP events (SEP-3415) for outside clients to poll, stream or receive by webhook.
 * Protocol-level, so no thread lists them.
 */
export const layerMilestoneEvents = Layer.effectDiscard(
  Effect.gen(function* () {
    const annotations = Context.make(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromThreads);
    const events = yield* MilestoneEvents.make;
    for (const options of events.threads) {
      yield* McpServer.registerEvent({ ...options, annotations });
    }
    for (const options of events.workflows) {
      yield* McpServer.registerEvent({ ...options, annotations });
    }
  }),
).pipe(
  Layer.provide(McpServer.layerEventWebhooks({ principal: webhookPrincipal })),
  Layer.provide(layerWebhookTransport),
);

export const layer = Layer.merge(
  layerMcpTransport(Layer.mergeAll(layerTools, layerToolSearch, layerMilestoneEvents)),
  ExecutionPermitHttp.layer,
);
