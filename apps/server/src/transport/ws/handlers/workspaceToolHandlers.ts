import { DeviceOperationError } from "@exodus/contracts/workspace";
import { FormatConversionError, type FormatConversionRequest } from "@exodus/contracts/content";
import { WS_METHODS } from "@exodus/contracts/protocol/rpc";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type { RpcGroup } from "effect/rpc";

import type { AuthenticatedSession } from "../../../access/session/EnvironmentAuth.ts";
import { PhysicalResourceAdmission } from "../../../host/admission/resourceAdmission.ts";
import { requiredScopeForDeviceList } from "../../../access/policy/PolicyEngine.ts";
import {
  convertAuthorized,
  probeConverters,
} from "../../../content/conversion/FormatConversion.ts";
import { authorizedProjectRoots } from "../../../content/conversion/pathAccess.ts";
import { defaultHomeDirectory } from "../../../platform/sqlite/backup/BackupRestore.ts";
import * as DeviceService from "../../../workspace/device/service/DeviceService.ts";
import * as WorkspaceFileSystem from "../../../workspace/files/fs/WorkspaceFileSystem.ts";
import type * as ServerBrowser from "../../../workspace/preview/browser/ServerBrowser.ts";
import * as PreviewManager from "../../../workspace/preview/session/Manager.ts";
import * as PortScanner from "../../../workspace/preview/session/PortScanner.ts";
import * as ProjectService from "../../../workspace/project/store/ProjectService.ts";
import { threadWorkspaceRoot } from "../../../workspace/project/worktrees/threadWorkspaceRoot.ts";
import {
  authorizeScopedEffect,
  type ServerSystemDevicePreviewRpcGroup,
} from "../session/rpcSessionSetup.ts";
import { subscribeDiscoveredLocalServersStream } from "../streams/subscriptionBridges.ts";

type WorkspaceToolHandlers = Partial<
  RpcGroup.HandlersFrom<RpcGroup.Rpcs<typeof ServerSystemDevicePreviewRpcGroup>>
>;

export interface WorkspacePreviewRpcDependencies {
  readonly currentSession: AuthenticatedSession;
  readonly serverBrowser: ServerBrowser.ServerBrowser["Service"];
  readonly reportProfiles: ServerBrowser.ProfileReporter;
}

export const makeWorkspacePreviewHandlers = Effect.fn("ws.handlers.workspacePreview")(function* (
  deps: WorkspacePreviewRpcDependencies,
) {
  const projects = yield* ProjectService.ProjectService;
  const deviceService = yield* DeviceService.DeviceService;
  const previewManager = yield* PreviewManager.PreviewManager;
  const portDiscovery = yield* PortScanner.PortDiscovery;

  return {
    [WS_METHODS.previewOpen]: (input) => previewManager.open(input),
    [WS_METHODS.previewResize]: (input) => previewManager.resize(input),
    [WS_METHODS.previewAdjust]: (input) => previewManager.adjust(input),
    [WS_METHODS.previewClose]: (input) => previewManager.close(input),
    [WS_METHODS.previewList]: (input) => previewManager.list(input),
    [WS_METHODS.previewClearProfile]: (input) => deps.serverBrowser.clearProfile(input.profileId),
    [WS_METHODS.previewReportProfiles]: (input) => deps.reportProfiles(input),
    [WS_METHODS.previewReportStatus]: (input) => previewManager.reportStatus(input),
    [WS_METHODS.subscribePreviewEvents]: (_input) => previewManager.events,
    [WS_METHODS.deviceConfigure]: (input) => deviceService.configure(input),
    [WS_METHODS.deviceTestHost]: (input) => deviceService.testHost(input),
    [WS_METHODS.deviceEasAccount]: (input) => deviceService.easAccount(input),
    [WS_METHODS.deviceSimlockIdentity]: (input) => deviceService.simlockIdentity(input),
    [WS_METHODS.deviceList]: (input) =>
      input.inspectOnly && !input.updateTool && !input.development
        ? deviceService.inspect
        : authorizeScopedEffect(
            deps.currentSession.scopes,
            requiredScopeForDeviceList(input),
            input.development
              ? deviceService.develop(
                  input.development,
                  projects.listShells().pipe(
                    Effect.map((rows) =>
                      rows
                        .filter((row) => !row.archivedAt)
                        .map(({ id, title, workspaceRoot }) => ({
                          id,
                          title,
                          root: workspaceRoot,
                        })),
                    ),
                    Effect.mapError(
                      (cause) =>
                        new DeviceOperationError({
                          operation: "projects",
                          reason: "request_failed",
                          cause,
                        }),
                    ),
                  ),
                )
              : input.updateTool
                ? deviceService.updateTool(input.updateTool)
                : input.retryHostId
                  ? deviceService.retryHost(input.retryHostId)
                  : deviceService.list,
          ),
    [WS_METHODS.deviceOpen]: (input) =>
      threadWorkspaceRoot(input.threadId).pipe(
        Effect.flatMap((workspaceRoot) => deviceService.open(input, { workspaceRoot })),
      ),
    [WS_METHODS.deviceClose]: (input) => deviceService.close(input),
    [WS_METHODS.deviceShutdown]: (input) => deviceService.shutdown(input),
    [WS_METHODS.deviceDetail]: (input) => deviceService.detail(input),
    [WS_METHODS.deviceAction]: (input) => deviceService.action(input),
    [WS_METHODS.subscribeDeviceState]: (_input) => DeviceService.stateStream(deviceService),
    [WS_METHODS.previewStopLocalServer]: (input) => portDiscovery.stopServer(input),
    [WS_METHODS.subscribeDiscoveredLocalServers]: (input) =>
      subscribeDiscoveredLocalServersStream(input, portDiscovery),
  } satisfies WorkspaceToolHandlers;
});

export const workspaceConversionHandlers = Effect.fn("ws.handlers.workspaceConversion")(function* (
  projectService: ProjectService.ProjectService["Service"],
) {
  const admission = yield* Effect.serviceOption(PhysicalResourceAdmission);
  return {
    [WS_METHODS.contentConvert]: Effect.fn("ws.content.convert")(function* (
      input: FormatConversionRequest,
    ) {
      const files = yield* WorkspaceFileSystem.WorkspaceFileSystem;
      const projects = yield* projectService.listShells().pipe(
        Effect.mapError(
          () =>
            new FormatConversionError({
              code: "CONVERSION_FAILED",
              detail: "Authorized projects could not be read.",
            }),
        ),
      );
      return yield* convertAuthorized({
        claimedRoot: input.workspaceRoot,
        authorizedRoots: authorizedProjectRoots(projects),
        homeDir: defaultHomeDirectory(),
        sourceRelativePath: input.sourceRelativePath,
        outputRelativePath: input.outputRelativePath,
        from: input.from,
        to: input.to,
        inline: input.inline,
        sheetName: input.sheetName,
        acceptedLosses: input.acceptedLosses,
        open: (workspaceRoot, relativePath) => {
          const denied = () =>
            new FormatConversionError({
              code: "PATH_DENIED",
              detail: "The path is not inside an authorized project.",
            });
          const isTooLarge = Schema.is(WorkspaceFileSystem.WorkspaceFileTooLargeError);
          const alreadyExists = Schema.is(WorkspaceFileSystem.WorkspaceFileAlreadyExistsError);
          return files.openBoundedBytes({ cwd: workspaceRoot, relativePath }).pipe(
            Effect.mapError(() => denied()),
            Effect.map((handle) => ({
              read: (maxBytes: number) =>
                handle.read(maxBytes).pipe(
                  Effect.mapError((cause) =>
                    isTooLarge(cause)
                      ? new FormatConversionError({
                          code: "TOO_LARGE",
                          detail: `The source is larger than ${cause.maxBytes} bytes.`,
                        })
                      : denied(),
                  ),
                ),
              create: (body: Uint8Array) =>
                handle.create(body).pipe(
                  Effect.mapError((cause) =>
                    alreadyExists(cause)
                      ? new FormatConversionError({
                          code: "CONVERSION_FAILED",
                          detail: "The output file already exists.",
                        })
                      : new FormatConversionError({
                          code: "CONVERSION_FAILED",
                          detail: "The converted file could not be written.",
                        }),
                  ),
                ),
            })),
          );
        },
      }).pipe((conversion) =>
        Option.isSome(admission)
          ? Effect.provideService(conversion, PhysicalResourceAdmission, admission.value)
          : conversion,
      );
    }),
    [WS_METHODS.contentProbeConverters]: (_input) => probeConverters(),
  } satisfies WorkspaceToolHandlers;
});
