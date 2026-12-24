import { RegistryContext, useAtomValue } from "@effect/atom-react";
import type { TerminalSessionState } from "@exodus/client-runtime/workspace";
import type { ResolvedKeybindingsConfig } from "@exodus/contracts/content";
import type { EnvironmentId } from "@exodus/contracts/protocol/identity";
import type { TerminalResourceRef } from "@exodus/contracts/protocol/resource-ref";
import { getTerminalLabel } from "@exodus/shared/terminalLabels";
import { AsyncResult, Atom } from "effect/reactivity";
import { T, useGT, Var } from "gt-react";
import { useContext, useEffect, useRef, useState } from "react";
import {
  KeepAliveTerminalSurface,
  type TerminalSurfaceConnection,
} from "~/domains/environment/terminal/KeepAliveTerminalSurface";
import {
  attachUserShellTerminal,
  createTerminalSurfaceConnection,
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
import { createViewRef } from "~/space/spaceLayout";
import { applyDockCommandToLayout } from "~/space/dock/dockCommands";
import { SpaceStoreContext } from "~/space/spaceStore";
import { primaryServerKeybindingsAtom } from "~/environments/server";
import { resolveShortcutCommand } from "~/shortcuts/keybindings";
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
import type { TerminalSurface, TerminalTheme } from "./terminalSurface";
import { ArrowClockwise, DotsThree, TerminalWindow, WarningCircle } from "~/ui/icons";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "~/ui/layout/empty";
import { Spinner } from "~/ui/layout/spinner";
import { Menu, MenuItem, MenuPopup, MenuSeparator } from "~/ui/overlays/menu";
import { Button } from "~/ui/primitives/button";
import { useClientSettings } from "~/environments/settings/clientSettings";
import { TerminalCloseConfirmDialog } from "~/space/connected-panel/terminalCloseConfirmation";
import {
  TerminalCloseUnknownState,
  TerminalClosingState,
  useTerminalTermination,
  type TerminalCloseCheckResult,
} from "./terminalTermination";
import "./terminal-view.css";

export type TerminalWorkspaceStatus =
  | "connecting"
  | "live"
  | "closing"
  | "close_unknown"
  | "exited"
  | "unavailable"
  | "error";

export type TerminalUnavailableReason = "shell_directory" | "disconnected" | "missing_environment";

export interface ConnectedTerminalWorkspaceProps {
  readonly resource: TerminalResourceRef;
  readonly visible: boolean;
  readonly status: TerminalWorkspaceStatus;
  readonly label?: string;
  readonly keybindings?: ResolvedKeybindingsConfig;
  readonly exitCode?: number | null;
  readonly exitSignal?: number | null;
  readonly errorMessage?: string | null;
  readonly unavailableReason?: TerminalUnavailableReason | null;
  readonly fontFamily: string;
  readonly fontSize: number;
  readonly getTheme?: (element: HTMLElement) => TerminalTheme;
  readonly connect:
    | ((
        mount: HTMLDivElement,
        signal: AbortSignal,
      ) => TerminalSurfaceConnection | Promise<TerminalSurfaceConnection>)
    | null;
  readonly onClear?: () => void;
  readonly checkingCloseStatus?: boolean | undefined;
  readonly closeCheckResult?: TerminalCloseCheckResult | undefined;
  readonly onCheckCloseStatus?: () => void;
  readonly onReconnect?: () => void;
  readonly onRestart?: () => void;
  readonly onTerminate?: () => void;
  readonly onInterrupt?: () => void;
  readonly readOnly?: boolean;
  readonly className?: string;
}

function statusFromSession(
  sessionStatus: TerminalSessionState["status"] | undefined,
  hasError: string | null,
): TerminalWorkspaceStatus {
  if (sessionStatus === "exited" || sessionStatus === "closed") return "exited";
  if (hasError) return "error";
  if (sessionStatus === "running") return "live";
  if (sessionStatus === "error") return "error";
  return "connecting";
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
  const confirmClose = useClientSettings((settings) => settings.confirmTerminalClose);
  const [confirming, setConfirming] = useState(false);
  const store = useContext(SpaceStoreContext);
  const [menu, setMenu] = useState<{
    x: number;
    y: number;
    revision: number;
    canSplit: boolean;
  } | null>(null);
  const { identityKey } = createViewRef(props.resource);
  const split = (edge: "right" | "bottom", revision?: number) =>
    store.applyDockCommand({ kind: "split-terminal", identityKey, edge }, revision);
  const canClear = props.onClear && (props.status === "live" || props.status === "connecting");
  const canTerminate =
    props.onTerminate &&
    props.status !== "unavailable" &&
    props.status !== "exited" &&
    props.status !== "closing";
  const canRestart = props.onRestart && (props.status === "exited" || props.status === "error");
  const canInterrupt = props.status === "live" && props.onInterrupt;
  const hasActions = canClear || canInterrupt || canTerminate || canRestart;
  function openMenu(x: number, y: number) {
    const { effectiveLayout, revision } = store.getSnapshot();
    const canSplit =
      applyDockCommandToLayout(
        effectiveLayout,
        {
          kind: "split-terminal",
          identityKey,
          edge: "right",
        },
        store.registry,
      ) !== null;
    if (canSplit || hasActions) setMenu({ x, y, revision, canSplit });
  }
  if (menu && !props.visible) setMenu(null);
  if (confirming && (!props.visible || !canTerminate)) setConfirming(false);
  return (
    <section
      aria-label={gt("Terminal workspace: {label}", { label: displayLabel })}
      data-slot="terminal-resource-view"
      data-status={props.status}
      data-visible={props.visible ? "true" : "false"}
      className={props.className}
      onKeyDownCapture={(event) => {
        if (!props.visible || event.nativeEvent.isComposing || menu) return;
        if (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) {
          event.preventDefault();
          event.stopPropagation();
          const bounds = event.currentTarget.getBoundingClientRect();
          openMenu(bounds.left + 16, bounds.top + 16);
          return;
        }
        if (!props.keybindings) return;
        const command = resolveShortcutCommand(event.nativeEvent, props.keybindings, {
          context: { terminalFocus: true, terminalOpen: true },
        });
        if (command !== "terminal.split" && command !== "terminal.splitVertical") return;
        event.preventDefault();
        event.stopPropagation();
        if (!event.repeat) split(command === "terminal.split" ? "right" : "bottom");
      }}
      onContextMenu={(event) => {
        if (!props.visible || event.shiftKey) return;
        event.preventDefault();
        event.stopPropagation();
        openMenu(event.clientX, event.clientY);
      }}
    >
      {menu && props.visible && (
        <Menu
          open
          onOpenChange={(open) => {
            if (!open) setMenu(null);
          }}
        >
          <MenuPopup
            anchor={{ getBoundingClientRect: () => new DOMRect(menu.x, menu.y, 0, 0) }}
            align="start"
            width="content"
          >
            {menu.canSplit && (
              <>
                <MenuItem onClick={() => split("right", menu.revision)}>
                  {gt("Split right")}
                </MenuItem>
                <MenuItem onClick={() => split("bottom", menu.revision)}>
                  {gt("Split down")}
                </MenuItem>
              </>
            )}
            {menu.canSplit && hasActions && <MenuSeparator />}
            {canClear && <MenuItem onClick={props.onClear}>{gt("Clear")}</MenuItem>}
            {canRestart && <MenuItem onClick={props.onRestart}>{gt("Restart")}</MenuItem>}
            {canInterrupt && (
              <MenuItem onClick={props.onInterrupt}>
                <T>Interrupt terminal process</T>
              </MenuItem>
            )}
            {canTerminate && (
              <MenuItem
                variant="destructive"
                onClick={() => (confirmClose ? setConfirming(true) : props.onTerminate?.())}
              >
                {gt("Terminate session")}
              </MenuItem>
            )}
          </MenuPopup>
        </Menu>
      )}

      <TerminalCloseConfirmDialog
        open={confirming && Boolean(canTerminate) && props.visible}
        label={displayLabel}
        onOpenChange={setConfirming}
        onConfirm={() => props.onTerminate?.()}
      />
      <div data-slot="terminal-stage">
        {props.status !== "unavailable" && (
          <button
            type="button"
            data-slot="terminal-actions-trigger"
            aria-label={gt("Terminal actions")}
            aria-haspopup="menu"
            aria-expanded={Boolean(menu)}
            onClick={(event) => {
              const rect = event.currentTarget.getBoundingClientRect();
              openMenu(rect.left, rect.bottom + 4);
            }}
          >
            <DotsThree size={16} weight="bold" aria-hidden="true" />
          </button>
        )}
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
        ) : props.status === "close_unknown" ? (
          <TerminalCloseUnknownState
            checking={props.checkingCloseStatus}
            checkResult={props.closeCheckResult}
            errorMessage={props.errorMessage}
            onReconnect={props.onReconnect}
            onCheckCloseStatus={props.onCheckCloseStatus}
            onTerminate={props.onTerminate}
          />
        ) : props.connect === null && props.status === "closing" ? (
          <TerminalClosingState />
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
              readOnly={
                Boolean(props.readOnly) || props.status === "exited" || props.status === "closing"
              }
              fontFamily={props.fontFamily}
              fontSize={props.fontSize}
              getTheme={props.getTheme ?? resolveTerminalThemeFromTokens}
              connect={props.connect}
            />
          </div>
        )}

        {props.status === "closing" && props.connect !== null && (
          <div data-slot="terminal-state-banner" role="status">
            <div data-slot="terminal-state-banner-copy">
              <Spinner size="xs" />
              <span>
                <T>Closing terminal session…</T>
              </span>
            </div>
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
  const domainProjection = useExodusDomainProjection(environmentId, [
    "bots",
    "conversations",
    "bindings",
    "currentBindings",
    "rooms",
    "roomMembers",
    "forks",
  ]);
  const activeTarget = useActiveInteractionTarget();
  const quietThreadShells = useQuietThreadShells();
  const projects = useProjects();
  const fonts = useTerminalFontPreferences();
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);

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
  const closeTerminal = useAtomCommand(terminalEnvironment.close, {
    label: "terminal terminate",
    reportFailure: false,
  });
  const observeTerminal = useAtomCommand(terminalEnvironment.observeSnapshot, {
    label: "terminal observe",
    reportFailure: false,
  });

  const livePreliminary = resolveTerminalWorkspaceTarget({
    environmentId,
    resource: props.resource,
    knownSessions,
    domainState: domainProjection.state,
    domainLoading: domainProjection.status === "loading",
    activeConversationId: activeTarget?.conversationId ?? null,
    quietThreadShells,
    projects,
  });
  const [frozenPreliminary, setFrozenPreliminary] = useState(livePreliminary);
  if (props.visible && frozenPreliminary !== livePreliminary) {
    setFrozenPreliminary(livePreliminary);
  }
  const preliminary = props.visible ? livePreliminary : frozenPreliminary;
  const shellDirectory = useHostUserShellDirectory(
    preliminary.kind === "user-shell" ? environmentId : null,
  );
  const resolution = resolveShownTerminal(preliminary, shellDirectory);

  const targetKey =
    environmentId !== null && resolution.kind === "resolved"
      ? JSON.stringify([environmentId, resolution.threadId, resolution.terminalId])
      : null;
  const [commandErrorRecord, setCommandErrorRecord] = useState<{
    readonly key: string;
    readonly message: string;
  } | null>(null);
  const commandError =
    targetKey !== null && commandErrorRecord?.key === targetKey ? commandErrorRecord.message : null;
  const setTargetCommandError = (message: string | null, key = targetKey) => {
    if (message === null || key === null) {
      setCommandErrorRecord(null);
      return;
    }
    setCommandErrorRecord({ key, message });
  };
  const terminationTarget =
    environmentId !== null && resolution.kind === "resolved" && targetKey !== null
      ? {
          key: targetKey,
          environmentId,
          threadId: resolution.threadId,
          terminalId: resolution.terminalId,
        }
      : null;
  const termination = useTerminalTermination({
    target: terminationTarget,
    closeTerminal,
    observeTerminal,
    onCloseFailed: (message, failedTargetKey) => setTargetCommandError(message, failedTargetKey),
    messages: {
      timedOut: gt("Termination request timed out."),
      stillRunning: gt("Termination timed out. The original session is still running."),
      unableToConfirm: gt("Could not verify whether the terminal exited."),
    },
  });

  const attachInput =
    resolution.kind === "resolved" &&
    (termination.phase.kind === "idle" ||
      (termination.phase.kind === "closing" && !termination.phase.fromUnknown))
      ? resolution.attachInput
      : null;
  const currentAttached = useAttachedTerminalStatus({ registry, environmentId, attachInput });
  const knownSessionStatus =
    resolution.kind === "resolved" ? (resolution.knownSession?.state.status ?? null) : null;
  const hostConfirmedEnded =
    currentAttached?.status === "closed" ||
    ((termination.phase.kind === "closing" || termination.phase.kind === "unknown") &&
      (currentAttached?.status === "exited" ||
        knownSessionStatus === "closed" ||
        knownSessionStatus === "exited"));
  const effectiveTerminationPhase = hostConfirmedEnded
    ? ({ kind: "exited" } as const)
    : termination.phase;
  const shouldConfirmExited = termination.phase.kind !== "exited" && hostConfirmedEnded;
  const confirmExitedEffect = useStableCallback(() => {
    termination.confirmExited();
  });
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- syncs host-confirmed terminal exit into termination state and aborts pending close/observe timers
  useEffect(() => {
    if (targetKey !== null && shouldConfirmExited) confirmExitedEffect();
  }, [confirmExitedEffect, shouldConfirmExited, targetKey]);
  const liveSurfaceRef = useRef<TerminalSurface | null>(null);
  const registerLiveSurface = useStableCallback((surface: TerminalSurface | null) => {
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
  const effectiveStatus: TerminalWorkspaceStatus =
    effectiveTerminationPhase.kind === "exited"
      ? "exited"
      : effectiveTerminationPhase.kind === "closing"
        ? "closing"
        : effectiveTerminationPhase.kind === "unknown"
          ? "close_unknown"
          : statusFromSession(effectiveSessionStatus, effectiveError);
  const displayError =
    effectiveTerminationPhase.kind === "unknown"
      ? effectiveTerminationPhase.message
      : effectiveError;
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
    const restartTargetKey = targetKey;
    if (environmentId === null || !effectiveCwd) {
      setTargetCommandError(
        gt("Unable to restart terminal without a workspace directory."),
        restartTargetKey,
      );
      return;
    }
    termination.reset();
    setTargetCommandError(null);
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
        setTargetCommandError(gt("Failed to restart terminal session."), restartTargetKey);
      }
    });
  };

  const handleTerminate = () => {
    setTargetCommandError(null);
    termination.terminate();
  };
  const handleReconnect = () => {
    setTargetCommandError(null);
    termination.reset();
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
      key={JSON.stringify([environmentId, resolution.threadId, resolution.terminalId])}
      status={effectiveStatus}
      label={effectiveLabel}
      keybindings={keybindings}
      exitCode={exitCode}
      exitSignal={exitSignal}
      errorMessage={displayError}
      checkingCloseStatus={
        effectiveTerminationPhase.kind === "unknown"
          ? effectiveTerminationPhase.checking
          : undefined
      }
      closeCheckResult={
        effectiveTerminationPhase.kind === "unknown"
          ? effectiveTerminationPhase.checkResult
          : undefined
      }
      onCheckCloseStatus={termination.checkStatus}
      onReconnect={handleReconnect}
      fontFamily={fonts.fontFamily}
      fontSize={fonts.fontSize}
      connect={connect}
      onClear={handleClear}
      {...(effectiveCwd ? { onRestart: handleRestart } : {})}
      onTerminate={handleTerminate}
      {...(interruptOffer.kind === "process" ? { onInterrupt: interruptTerminal } : {})}
    />
  );
}
