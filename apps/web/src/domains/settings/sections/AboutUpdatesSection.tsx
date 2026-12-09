import type { DesktopBridge, DesktopUpdateState } from "@exodus/contracts/host";
import { T, Var } from "gt-react";
import { useEffect, useRef, useState, type ReactNode } from "react";

import { withUiCleanup } from "~/ui/withUiCleanup";
import { APP_STAGE_LABEL, APP_VERSION } from "~/host/branding";
import { FormRow } from "~/ui/form/FormRow";
import { FormSection } from "~/ui/form/FormSection";
import { InsetGroup } from "~/ui/form/InsetGroup";
import { Button } from "~/ui/primitives/button";
import { SettingsJumpTarget } from "../navigation/SettingsJumpTarget";

type UpdateBridge = Pick<DesktopBridge, "getUpdateState" | "onUpdateState" | "checkForUpdate">;
type CheckNotice = "failed" | "not-started";

interface UpdateSession {
  readonly bridge: UpdateBridge;
  latest: DesktopUpdateState | null;
  revision: number;
  checking: boolean;
  read(): void;
}

interface UpdateObservation {
  readonly bridge: UpdateBridge;
  readonly state: DesktopUpdateState | null;
  readonly readFailed: boolean;
}

function hasUpdateBridge(value: UpdateBridge | null): value is UpdateBridge {
  return (
    value !== null &&
    typeof value.getUpdateState === "function" &&
    typeof value.onUpdateState === "function" &&
    typeof value.checkForUpdate === "function"
  );
}

function canCheck(state: DesktopUpdateState | null | undefined): boolean {
  return (
    state?.enabled === true &&
    state.status !== "disabled" &&
    state.status !== "checking" &&
    state.status !== "downloading"
  );
}

function useDesktopUpdateObservation(bridge: UpdateBridge | null) {
  const active = useRef<UpdateSession | null>(null);
  const [observation, setObservation] = useState<UpdateObservation | null>(null);
  const [action, setAction] = useState<{
    readonly bridge: UpdateBridge;
    readonly notice: CheckNotice | "checking";
  } | null>(null);

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- Subscribe to the native updater, which also changes through the application menu; release that subscription when this section closes.
  useEffect(() => {
    if (!bridge) return;
    const reads = { generation: 0 };
    const publish = (state: DesktopUpdateState) => {
      session.latest = state;
      setObservation({ bridge, state, readFailed: false });
    };
    const read = async () => {
      const generation = ++reads.generation;
      const revision = session.revision;
      const current = () =>
        active.current === session &&
        generation === reads.generation &&
        revision === session.revision;
      try {
        const state = await bridge.getUpdateState();
        if (current()) publish(state);
      } catch {
        if (current()) setObservation({ bridge, state: null, readFailed: true });
      }
    };
    const session: UpdateSession = {
      bridge,
      latest: null,
      revision: 0,
      checking: false,
      read: () => void read(),
    };
    active.current = session;
    let unsubscribe: (() => void) | undefined;
    try {
      unsubscribe = bridge.onUpdateState((state) => {
        if (active.current !== session) return;
        session.revision++;
        publish(state);
        setAction((current) => (current?.notice === "checking" ? current : null));
      });
    } catch {
      // An older bridge may only provide one-shot reads; the check also returns a snapshot.
    }
    session.read();
    return () => {
      active.current = null;
      unsubscribe?.();
    };
  }, [bridge]);

  const check = async () => {
    const session = active.current;
    if (!session || session.bridge !== bridge || session.checking || !canCheck(session.latest))
      return;
    session.checking = true;
    setAction({ bridge: session.bridge, notice: "checking" });
    const revision = session.revision;
    let notice: CheckNotice | null = null;
    return withUiCleanup(
      async () => {
        try {
          const result = await session.bridge.checkForUpdate();
          if (active.current !== session || session.revision !== revision) return;
          session.latest = result.state;
          setObservation({ bridge: session.bridge, state: result.state, readFailed: false });
          if (!result.checked) notice = "not-started";
        } catch {
          if (session.revision === revision) notice = "failed";
        }
      },
      () => {
        session.checking = false;
        if (active.current === session)
          setAction(notice ? { bridge: session.bridge, notice } : null);
      },
    );
  };

  const retryRead = () => {
    const session = active.current;
    if (!session || session.bridge !== bridge) return;
    setObservation(null);
    session.read();
  };

  return {
    state: observation?.bridge === bridge ? (observation?.state ?? null) : null,
    readFailed: observation?.bridge === bridge && observation?.readFailed === true,
    notice: action?.bridge === bridge ? (action?.notice ?? null) : null,
    check,
    retryRead,
  };
}

function desktopStatus(state: DesktopUpdateState): ReactNode {
  if (!state.enabled || state.status === "disabled") {
    return state.message || <T>This desktop build cannot check for updates.</T>;
  }

  // Native download/install may have been initiated elsewhere; this panel only observes it.
  if (state.errorContext === "download") return <T>The download did not finish.</T>;
  if (state.errorContext === "install") return <T>The update could not be installed.</T>;

  switch (state.status) {
    case "checking":
      return <T>Checking for updates…</T>;
    case "up-to-date":
      return <T>You’re up to date.</T>;
    case "available":
      return state.availableVersion ? (
        <T>
          Version <Var>{state.availableVersion}</Var> is available.
        </T>
      ) : (
        <T>An update is available.</T>
      );
    case "downloading":
      return <T>Downloading update…</T>;
    case "downloaded":
      return state.downloadedVersion ? (
        <T>
          Version <Var>{state.downloadedVersion}</Var> has been downloaded.
        </T>
      ) : (
        <T>An update has been downloaded.</T>
      );
    case "error":
      return <T>Could not check for updates. Try again.</T>;
    default:
      return <T>Check for a newer desktop version.</T>;
  }
}

function updateStatus(
  isDesktop: boolean,
  development: boolean,
  bridge: UpdateBridge | null,
  { state, readFailed, notice }: ReturnType<typeof useDesktopUpdateObservation>,
): ReactNode {
  if (!isDesktop) return <T>Open the desktop app to check for updates.</T>;
  if (development) return <T>Updates are disabled in development builds.</T>;
  if (!bridge) return <T>This desktop build cannot check for updates.</T>;
  if (readFailed) return <T>Could not read the desktop update status.</T>;
  if (notice === "checking") return <T>Checking for updates…</T>;
  if (notice === "failed") return <T>Could not check for updates. Try again.</T>;
  if (notice === "not-started") return <T>The update check did not start. Try again.</T>;
  if (state === null) return <T>Reading desktop update status…</T>;
  return desktopStatus(state);
}

export interface AboutUpdatesSectionProps {
  readonly appVersion?: string | undefined;
  readonly serverVersion?: string | null | undefined;
  /** The test fixture uses the same updater contract as the isolated desktop renderer. */
  readonly bridge?: UpdateBridge | null | undefined;
  readonly development?: boolean | undefined;
}

const IS_DEVELOPMENT_BUILD = APP_STAGE_LABEL === "Dev";

export function AboutUpdatesSection({
  appVersion = APP_VERSION,
  serverVersion,
  bridge: injectedBridge,
  development = IS_DEVELOPMENT_BUILD,
}: AboutUpdatesSectionProps) {
  const native =
    injectedBridge === undefined
      ? typeof window === "undefined"
        ? null
        : (window.desktopBridge ?? null)
      : injectedBridge;
  const bridge = hasUpdateBridge(native) ? native : null;
  const view = useDesktopUpdateObservation(bridge);
  const canShowAction = !development && view.state?.enabled && view.state.status !== "disabled";
  const actionBlocked = view.notice === "checking" || !canCheck(view.state);
  const status = updateStatus(native !== null, development, bridge, view);

  return (
    <FormSection title={<T>Version & updates</T>}>
      <InsetGroup>
        <FormRow
          label={<T>Application version</T>}
          description={
            native === null ? (
              <T>Web</T>
            ) : development ? (
              <T>Desktop development build</T>
            ) : view.state && view.state.appArch !== "other" ? (
              <T>
                Desktop · <Var>{view.state.appArch}</Var>
              </T>
            ) : (
              <T>Desktop</T>
            )
          }
          control={
            <span data-slot="settings-mono-value">{view.state?.currentVersion || appVersion}</span>
          }
        />
        {serverVersion ? (
          <FormRow
            label={<T>Connected server version</T>}
            control={<span data-slot="settings-mono-value">{serverVersion}</span>}
          />
        ) : null}
        <FormRow
          label={
            <SettingsJumpTarget id="check-updates">
              <T>Desktop updates</T>
            </SettingsJumpTarget>
          }
          description={<span role="status">{status}</span>}
          control={
            canShowAction || (!development && view.readFailed) ? (
              <Button
                type="button"
                size="xs"
                variant="secondary"
                aria-disabled={view.readFailed ? undefined : actionBlocked}
                onClick={() => {
                  if (view.readFailed) view.retryRead();
                  else if (!actionBlocked) void view.check();
                }}
              >
                {view.readFailed ? <T>Retry</T> : <T>Check for updates</T>}
              </Button>
            ) : null
          }
        />
      </InsetGroup>
    </FormSection>
  );
}
