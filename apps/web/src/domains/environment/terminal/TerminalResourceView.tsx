import { RegistryContext, useAtomValue } from "@effect/atom-react";
import type { TerminalSessionState } from "@exodus/client-runtime/workspace";
import type { EnvironmentId } from "@exodus/contracts/protocol/identity";
import type { TerminalResourceRef } from "@exodus/contracts/protocol/resource-ref";
import { getTerminalLabel } from "@exodus/shared/terminalLabels";
import { AsyncResult, Atom } from "effect/reactivity";
import { T, useGT, Var } from "gt-react";
import { useContext, useRef, useState, type ReactNode } from "react";
import {
  KeepAliveTerminalSurface,
  type TerminalSurfaceConnection,
} from "~/domains/environment/terminal/KeepAliveTerminalSurface";
import {
  attachUserShellTerminal,
  createTerminalSurfaceConnection,
  formatShellLabel,
  resolveTerminalWorkspaceTarget,
  useAttachedTerminalStatus,
  type TerminalWorkspaceResolution,
} from "~/domains/environment/terminal/terminalSessionAdapter";
import {
  resolveTerminalThemeFromTokens,
  useTerminalFontPreferences,
} from "~/domains/environment/terminal/terminalTheme";
import { useActiveInteractionTarget } from "~/domains/interaction/target/useInteractionTarget";
import { useStableCallback } from "~/ui/hooks/useStableCallback";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import type { ViewProps } from "~/space/viewRegistry";
import { useProjects, useQuietThreadShells } from "~/environments/entities";
import { useExodusDomainProjection } from "~/environments/exodus";
import { usePrimaryEnvironmentId } from "~/environments/environments";
import { filesystemEnvironment } from "~/environments/workspace/filesystem";
import {
  terminalEnvironment,
  useKnownTerminalSessions,
} from "~/environments/workspace/terminalSessions";
import { useAtomCommand } from "~/rpc/atomHooks";
import {
  TERMINAL_INTERRUPT,
  terminalInterruptOffer,
  terminalThreadActivity,
} from "./terminalTakeover";
import type { GhosttyTheme } from "./ghostty/core";
import type { GhosttyTerminalSurface } from "./ghostty/surface";
import { ArrowClockwise, Square, TerminalWindow, Trash, WarningCircle } from "~/ui/icons";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "~/ui/layout/empty";
import { Spinner } from "~/ui/layout/spinner";
import { Tooltip, TooltipPopup, TooltipProvider, TooltipTrigger } from "~/ui/overlays/tooltip";
import { Button } from "~/ui/primitives/button";
import "./terminal-view.css";

export type TerminalWorkspaceStatus = "connecting" | "live" | "exited" | "unavailable" | "error";

export type TerminalUnavailableReason = "shell_directory" | "disconnected" | "missing_environment";

export interface ConnectedTerminalWorkspaceProps {
  readonly resource: TerminalResourceRef;
  readonly visible: boolean;
  readonly status: TerminalWorkspaceStatus;
  readonly label?: string;
  readonly shellLabel?: string | null;
  readonly exitCode?: number | null;
  readonly exitSignal?: number | null;
  readonly errorMessage?: string | null;
  readonly unavailableReason?: TerminalUnavailableReason | null;
  readonly fontFamily: string;
  readonly fontSize: number;
  readonly getTheme?: (element: HTMLElement) => GhosttyTheme;
  readonly connect:
    | ((
        mount: HTMLDivElement,
        signal: AbortSignal,
      ) => TerminalSurfaceConnection | Promise<TerminalSurfaceConnection>)
    | null;
  readonly onClear?: () => void;
  readonly onRestart?: () => void;
  readonly onTerminate?: () => void;
  readonly takeover?: ReactNode;
  readonly readOnly?: boolean;
  readonly className?: string;
}

function statusFromSession(
  sessionStatus: TerminalSessionState["status"] | undefined,
  hasError: string | null,
): TerminalWorkspaceStatus {
  if (hasError && sessionStatus === "error") return "error";
  if (sessionStatus === "running") return "live";
  if (sessionStatus === "exited" || sessionStatus === "closed") return "exited";
  if (sessionStatus === "error") return "error";
  return "connecting";
}

function TerminalStatusText(props: { readonly status: TerminalWorkspaceStatus }) {
  switch (props.status) {
    case "live":
      return <T>Live</T>;
    case "connecting":
      return <T>Connecting</T>;
    case "exited":
      return <T>Exited</T>;
    case "unavailable":
      return <T>Unavailable</T>;
    case "error":
      return <T>Error</T>;
  }
}

function TerminalUnavailableNotice(props: {
  readonly reason: TerminalUnavailableReason;
  readonly onRetry?: () => void;
}) {
  return (
    <div data-slot="terminal-centered-state">
      <Empty>
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <TerminalWindow />
          </EmptyMedia>
          <EmptyTitle>
            <T>Terminal session unavailable</T>
          </EmptyTitle>
          <EmptyDescription>
            {props.reason === "missing_environment" ? (
              <T>Connect to an environment to open a terminal.</T>
            ) : props.reason === "shell_directory" ? (
              <T>The host could not open your home directory.</T>
            ) : (
              <T>This terminal session has ended.</T>
            )}
          </EmptyDescription>
        </EmptyHeader>
        {props.onRetry && (
          <Button variant="secondary" size="sm" onClick={props.onRetry}>
            <ArrowClockwise />
            <T>Retry</T>
          </Button>
        )}
      </Empty>
    </div>
  );
}

/**
 * Pure presentation and keep-alive host for a terminal resource workspace.
 * Hiding or unmounting never sends a PTY terminate/close command.
 */
export function ConnectedTerminalWorkspace(props: ConnectedTerminalWorkspaceProps) {
  const gt = useGT();
  const displayLabel = props.label ?? getTerminalLabel(props.resource.terminalId);
  const canClear =
    Boolean(props.onClear) && (props.status === "live" || props.status === "connecting");
  const canTerminate =
    Boolean(props.onTerminate) && props.status !== "unavailable" && props.status !== "exited";
  const showRestart =
    Boolean(props.onRestart) && (props.status === "exited" || props.status === "error");

  return (
    <TooltipProvider delay={180}>
      <section
        aria-label={gt("Terminal workspace: {label}", { label: displayLabel })}
        data-slot="terminal-resource-view"
        data-status={props.status}
        data-visible={props.visible ? "true" : "false"}
        className={props.className}
      >
        <header data-slot="terminal-utility-bar">
          <div data-slot="terminal-identity">
            <TerminalWindow data-slot="terminal-title-icon" size={14} aria-hidden="true" />
            <span data-slot="terminal-title-text">{displayLabel}</span>
            {props.shellLabel && <span data-slot="terminal-shell-label">{props.shellLabel}</span>}
            <span data-slot="terminal-status-pill" role="status">
              <span data-slot="terminal-status-dot" data-status={props.status} aria-hidden="true" />
              <TerminalStatusText status={props.status} />
            </span>
          </div>

          <div data-slot="terminal-actions">
            {showRestart && (
              <Tooltip>
                <TooltipTrigger
                  render={
                    <Button
                      variant="secondary"
                      size="xs"
                      onClick={props.onRestart}
                      aria-label={gt("Restart")}
                    />
                  }
                >
                  <ArrowClockwise />
                  <span data-slot="terminal-action-label">
                    <T>Restart</T>
                  </span>
                </TooltipTrigger>
                <TooltipPopup>
                  <T>Start a fresh shell in this workspace</T>
                </TooltipPopup>
              </Tooltip>
            )}

            <Tooltip>
              <TooltipTrigger
                render={
                  <Button
                    variant="ghost-muted"
                    size="xs"
                    disabled={!canClear}
                    onClick={props.onClear}
                    aria-label={gt("Clear")}
                  />
                }
              >
                <Trash />
                <span data-slot="terminal-action-label">
                  <T>Clear</T>
                </span>
              </TooltipTrigger>
              <TooltipPopup>
                <T>Clear terminal output buffer</T>
              </TooltipPopup>
            </Tooltip>

            <Tooltip>
              <TooltipTrigger
                render={
                  <Button
                    variant="ghost-destructive"
                    size="xs"
                    disabled={!canTerminate}
                    onClick={props.onTerminate}
                    aria-label={gt("Terminate session")}
                  />
                }
              >
                <Square />
                <span data-slot="terminal-action-label">
                  <T>Terminate session</T>
                </span>
              </TooltipTrigger>
              <TooltipPopup>
                <T>End the shell process</T>
              </TooltipPopup>
            </Tooltip>
          </div>
        </header>

        {props.takeover ?? null}

        <div data-slot="terminal-stage">
          {props.status === "unavailable" ? (
            <TerminalUnavailableNotice
              reason={props.unavailableReason ?? "disconnected"}
              {...(props.onRestart ? { onRetry: props.onRestart } : {})}
            />
          ) : props.connect === null && props.status === "error" ? (
            <div data-slot="terminal-centered-state">
              <Empty>
                <EmptyHeader>
                  <EmptyMedia variant="icon">
                    <WarningCircle />
                  </EmptyMedia>
                  <EmptyTitle>
                    <T>Terminal error</T>
                  </EmptyTitle>
                  <EmptyDescription>
                    {props.errorMessage ?? gt("Unable to start terminal session.")}
                  </EmptyDescription>
                </EmptyHeader>
                {props.onRestart && (
                  <Button variant="secondary" size="sm" onClick={props.onRestart}>
                    <ArrowClockwise />
                    <T>Restart</T>
                  </Button>
                )}
              </Empty>
            </div>
          ) : props.connect === null && props.status === "exited" ? (
            <div data-slot="terminal-centered-state" role="status">
              <Empty>
                <EmptyHeader>
                  <EmptyMedia variant="icon">
                    <TerminalWindow />
                  </EmptyMedia>
                  <EmptyTitle>
                    <T>Session exited.</T>
                  </EmptyTitle>
                  <EmptyDescription>
                    {props.exitCode !== null && props.exitCode !== undefined ? (
                      <T>
                        Session exited with code <Var>{props.exitCode}</Var>.
                      </T>
                    ) : props.exitSignal !== null && props.exitSignal !== undefined ? (
                      <T>
                        Session terminated by signal <Var>{props.exitSignal}</Var>.
                      </T>
                    ) : (
                      <T>This terminal session has ended.</T>
                    )}
                  </EmptyDescription>
                </EmptyHeader>
                {props.onRestart && (
                  <Button variant="secondary" size="sm" onClick={props.onRestart}>
                    <ArrowClockwise />
                    <T>Restart</T>
                  </Button>
                )}
              </Empty>
            </div>
          ) : props.connect === null ? (
            <div data-slot="terminal-centered-state">
              <Empty>
                <EmptyHeader>
                  <EmptyMedia variant="icon">
                    <Spinner size="md" />
                  </EmptyMedia>
                  <EmptyTitle>
                    <T>Connecting terminal</T>
                  </EmptyTitle>
                  <EmptyDescription>
                    <T>Opening shell…</T>
                  </EmptyDescription>
                </EmptyHeader>
              </Empty>
            </div>
          ) : (
            <div data-slot="terminal-surface-host">
              <KeepAliveTerminalSurface
                resource={props.resource}
                visible={props.visible}
                readOnly={Boolean(props.readOnly) || props.status === "exited"}
                fontFamily={props.fontFamily}
                fontSize={props.fontSize}
                getTheme={props.getTheme ?? resolveTerminalThemeFromTokens}
                connect={props.connect}
              />
            </div>
          )}

          {props.status === "exited" && props.connect !== null && (
            <div data-slot="terminal-state-banner" role="status">
              <div data-slot="terminal-state-banner-copy">
                <TerminalWindow size={14} aria-hidden="true" />
                <span>
                  {props.exitCode !== null && props.exitCode !== undefined ? (
                    <T>
                      Session exited with code <Var>{props.exitCode}</Var>.
                    </T>
                  ) : props.exitSignal !== null && props.exitSignal !== undefined ? (
                    <T>
                      Session terminated by signal <Var>{props.exitSignal}</Var>.
                    </T>
                  ) : (
                    <T>Session exited.</T>
                  )}
                </span>
              </div>
              {props.onRestart && (
                <Button variant="secondary" size="xs" onClick={props.onRestart}>
                  <ArrowClockwise />
                  <T>Restart</T>
                </Button>
              )}
            </div>
          )}

          {props.status === "error" && props.connect !== null && (
            <div data-slot="terminal-state-banner" data-tone="error" role="alert">
              <div data-slot="terminal-state-banner-copy">
                <WarningCircle size={14} aria-hidden="true" />
                <span>{props.errorMessage ?? gt("Terminal session failed.")}</span>
              </div>
              {props.onRestart && (
                <Button variant="secondary" size="xs" onClick={props.onRestart}>
                  <ArrowClockwise />
                  <T>Restart</T>
                </Button>
              )}
            </div>
          )}
        </div>
      </section>
    </TooltipProvider>
  );
}

const NO_HOME_DIRECTORY = Atom.make(AsyncResult.initial<never, never>(false));

function useHostUserShellDirectory(environmentId: EnvironmentId | null): {
  readonly directory: string | null;
  readonly pending: boolean;
  readonly failed: boolean;
} {
  const result = useAtomValue(
    environmentId === null
      ? NO_HOME_DIRECTORY
      : filesystemEnvironment.browse({
          environmentId,
          input: { partialPath: "~" },
        }),
  );
  if (result._tag === "Success") {
    const directory = result.value.parentPath.replace(/[\\/]+$/, "");
    return { directory, pending: false, failed: false };
  }
  if (result._tag === "Failure") {
    return { directory: null, pending: false, failed: true };
  }
  return { directory: null, pending: environmentId !== null, failed: false };
}

type ShownTerminalResolution = Exclude<
  TerminalWorkspaceResolution,
  { readonly kind: "user-shell" }
>;

function resolveShownTerminal(
  preliminary: TerminalWorkspaceResolution,
  shell: { readonly directory: string | null; readonly pending: boolean; readonly failed: boolean },
): ShownTerminalResolution {
  if (preliminary.kind !== "user-shell") return preliminary;
  if (shell.directory) {
    const attached = attachUserShellTerminal({
      threadId: preliminary.threadId,
      terminalId: preliminary.terminalId,
      label: preliminary.label,
      directory: shell.directory,
    });
    if (attached.kind === "resolved" || attached.kind === "unavailable") return attached;
  } else if (shell.failed) {
    return { kind: "unavailable", reason: "shell_directory", label: preliminary.label };
  }
  return { kind: "connecting", label: preliminary.label };
}

/** Production terminal resource view registered with the Space view registry. */
export default function TerminalResourceView(props: ViewProps<"terminal">) {
  const gt = useGT();
  const registry = useContext(RegistryContext) ?? appAtomRegistry;
  const environmentId = usePrimaryEnvironmentId();
  const knownSessions = useKnownTerminalSessions({ environmentId, threadId: null });
  const domainProjection = useExodusDomainProjection(environmentId);
  const activeTarget = useActiveInteractionTarget();
  const quietThreadShells = useQuietThreadShells();
  const projects = useProjects();
  const fonts = useTerminalFontPreferences();

  const openTerminal = useAtomCommand(terminalEnvironment.open, "terminal open");
  const writeTerminal = useAtomCommand(terminalEnvironment.write, {
    label: "terminal write",
    reportFailure: false,
  });
  const resizeTerminal = useAtomCommand(terminalEnvironment.resize, {
    label: "terminal resize",
    reportFailure: false,
  });
  const clearTerminal = useAtomCommand(terminalEnvironment.clear, "terminal clear");
  const closeTerminal = useAtomCommand(terminalEnvironment.close, "terminal terminate");

  const preliminary = resolveTerminalWorkspaceTarget({
    environmentId,
    resource: props.resource,
    knownSessions,
    domainState: domainProjection.state,
    domainLoading: domainProjection.status === "loading",
    activeConversationId: activeTarget?.conversationId ?? null,
    quietThreadShells,
    projects,
  });
  const shellDirectory = useHostUserShellDirectory(
    preliminary.kind === "user-shell" ? environmentId : null,
  );
  const resolution = resolveShownTerminal(preliminary, shellDirectory);

  const attachInput = resolution.kind === "resolved" ? resolution.attachInput : null;
  const currentAttached = useAttachedTerminalStatus({ registry, environmentId, attachInput });

  const [commandError, setCommandError] = useState<string | null>(null);
  const liveSurfaceRef = useRef<GhosttyTerminalSurface | null>(null);
  const registerLiveSurface = useStableCallback((surface: GhosttyTerminalSurface | null) => {
    liveSurfaceRef.current = surface;
  });

  const connect =
    environmentId !== null && attachInput !== null
      ? createTerminalSurfaceConnection({
          environmentId,
          attachInput,
          registry,
          writeTerminal,
          resizeTerminal,
          clearTerminal,
          registerLiveSurface,
          visible: props.visible,
          getTheme: resolveTerminalThemeFromTokens,
        })
      : null;

  if (resolution.kind === "unavailable") {
    return (
      <ConnectedTerminalWorkspace
        resource={props.resource}
        visible={props.visible}
        status="unavailable"
        label={resolution.label}
        unavailableReason={resolution.reason}
        fontFamily={fonts.fontFamily}
        fontSize={fonts.fontSize}
        connect={null}
      />
    );
  }

  if (resolution.kind === "connecting") {
    return (
      <ConnectedTerminalWorkspace
        resource={props.resource}
        visible={props.visible}
        status="connecting"
        label={resolution.label}
        fontFamily={fonts.fontFamily}
        fontSize={fonts.fontSize}
        connect={null}
      />
    );
  }

  const sessionState = resolution.knownSession?.state ?? null;
  const effectiveSessionStatus = currentAttached?.status ?? sessionState?.status;
  const effectiveError = commandError ?? currentAttached?.error ?? sessionState?.error ?? null;
  const effectiveStatus: TerminalWorkspaceStatus = effectiveError
    ? "error"
    : statusFromSession(effectiveSessionStatus, effectiveError);
  const effectiveLabel =
    currentAttached?.label && currentAttached.label.trim().length > 0
      ? currentAttached.label
      : resolution.label;
  const effectiveCwd = currentAttached?.cwd ?? resolution.cwd;
  const exitCode = currentAttached?.exitCode ?? sessionState?.summary?.exitCode ?? null;
  const exitSignal = currentAttached?.exitSignal ?? sessionState?.summary?.exitSignal ?? null;

  const handleClear = () => {
    if (environmentId === null) return;
    liveSurfaceRef.current?.resetAndWrite("");
    void clearTerminal({
      environmentId,
      input: { threadId: resolution.threadId, terminalId: resolution.terminalId },
    });
  };

  const handleRestart = () => {
    if (environmentId === null || !effectiveCwd) {
      setCommandError(gt("Unable to restart terminal without a workspace directory."));
      return;
    }
    setCommandError(null);
    void openTerminal({
      environmentId,
      input: {
        threadId: resolution.threadId,
        terminalId: resolution.terminalId,
        cwd: effectiveCwd,
        worktreePath: resolution.worktreePath,
      },
    }).then((result) => {
      if (result._tag === "Failure") {
        setCommandError(gt("Failed to restart terminal session."));
      }
    });
  };

  const handleTerminate = () => {
    if (environmentId === null) return;
    void closeTerminal({
      environmentId,
      input: {
        threadId: resolution.threadId,
        terminalId: resolution.terminalId,
      },
    });
  };

  const threadRunActive = terminalThreadActivity(quietThreadShells, resolution.threadId).active;
  const interruptOffer = terminalInterruptOffer({
    sessionLive: effectiveStatus === "live",
    threadRunActive,
  });
  const interruptTerminal = () => {
    if (environmentId === null || interruptOffer.kind !== "process") return;
    void writeTerminal({
      environmentId,
      input: {
        threadId: resolution.threadId,
        terminalId: resolution.terminalId,
        data: TERMINAL_INTERRUPT,
        binary: true,
      },
    });
  };

  return (
    <ConnectedTerminalWorkspace
      resource={props.resource}
      visible={props.visible}
      status={effectiveStatus}
      label={effectiveLabel}
      shellLabel={formatShellLabel(effectiveCwd, null)}
      exitCode={exitCode}
      exitSignal={exitSignal}
      errorMessage={effectiveError}
      fontFamily={fonts.fontFamily}
      fontSize={fonts.fontSize}
      connect={connect}
      onClear={handleClear}
      {...(effectiveCwd ? { onRestart: handleRestart } : {})}
      onTerminate={handleTerminate}
      {...(interruptOffer.kind === "process"
        ? {
            takeover: (
              <div data-slot="terminal-process-interrupt" role="status">
                <span>
                  <T>This interrupts the current terminal process. It does not pause the Bot.</T>
                </span>
                <Button variant="secondary" size="xs" onClick={interruptTerminal}>
                  <T>Interrupt terminal process</T>
                </Button>
              </div>
            ),
          }
        : {})}
    />
  );
}
