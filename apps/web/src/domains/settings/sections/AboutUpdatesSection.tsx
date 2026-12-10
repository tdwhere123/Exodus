import type { DesktopBridge, DesktopUpdateState } from "@exodus/contracts/host";
import { T, Var } from "gt-react";
import { useEffect, useRef, useState } from "react";

import { APP_STAGE_LABEL, APP_VERSION } from "~/host/branding";
import { FormRow } from "~/ui/form/FormRow";
import { Button } from "~/ui/primitives/button";
import { withUiCleanup } from "~/ui/withUiCleanup";
import { SettingsGroup } from "../fields/SettingsFields";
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

const hasBridge = (v: UpdateBridge | null): v is UpdateBridge =>
  v !== null &&
  typeof v.getUpdateState === "function" &&
  typeof v.onUpdateState === "function" &&
  typeof v.checkForUpdate === "function";

const canCheck = (s: DesktopUpdateState | null | undefined) =>
  s?.enabled === true &&
  s.status !== "disabled" &&
  s.status !== "checking" &&
  s.status !== "downloading";

function useUpdateObservation(bridge: UpdateBridge | null) {
  const active = useRef<UpdateSession | null>(null);
  const readGen = useRef(0);
  const [obs, setObs] = useState<{
    bridge: UpdateBridge;
    state: DesktopUpdateState | null;
    readFailed: boolean;
  } | null>(null);
  const [act, setAct] = useState<{ bridge: UpdateBridge; notice: CheckNotice | "checking" } | null>(
    null,
  );

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- Subscribe to the native updater, which also changes through the application menu; release that subscription when this section closes.
  useEffect(() => {
    if (!bridge) return;
    const publish = (state: DesktopUpdateState) => (
      (session.latest = state),
      setObs({ bridge, state, readFailed: false })
    );
    const read = async () => {
      const myGen = readGen.current + 1;
      readGen.current = myGen;
      const rev = session.revision;
      const cur = () =>
        active.current === session && myGen === readGen.current && rev === session.revision;
      try {
        const state = await bridge.getUpdateState();
        if (cur()) publish(state);
      } catch {
        if (cur()) setObs({ bridge, state: null, readFailed: true });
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
    let unsub: (() => void) | undefined;
    try {
      unsub = bridge.onUpdateState((state) => {
        if (active.current !== session) return;
        session.revision++;
        publish(state);
        setAct((c) => (c?.notice === "checking" ? c : null));
      });
    } catch {
      // Older bridges may only expose one-shot reads.
    }
    session.read();
    return () => ((active.current = null), unsub?.());
  }, [bridge]);

  const check = async () => {
    const s = active.current;
    if (!s || s.bridge !== bridge || s.checking || !canCheck(s.latest)) return;
    s.checking = true;
    setAct({ bridge: s.bridge, notice: "checking" });
    const rev = s.revision;
    let notice: CheckNotice | null = null;
    return withUiCleanup(
      async () => {
        try {
          const res = await s.bridge.checkForUpdate();
          if (active.current !== s || s.revision !== rev) return;
          s.latest = res.state;
          setObs({ bridge: s.bridge, state: res.state, readFailed: false });
          if (!res.checked) notice = "not-started";
        } catch {
          if (s.revision === rev) notice = "failed";
        }
      },
      () => (
        (s.checking = false),
        active.current === s && setAct(notice ? { bridge: s.bridge, notice } : null)
      ),
    );
  };

  const retryRead = () => {
    const s = active.current;
    if (s && s.bridge === bridge) {
      setObs(null);
      s.read();
    }
  };

  return {
    state: obs?.bridge === bridge ? obs.state : null,
    readFailed: obs?.bridge === bridge && obs.readFailed,
    notice: act?.bridge === bridge ? act.notice : null,
    check,
    retryRead,
  };
}

function desktopStatus(s: DesktopUpdateState) {
  if (!s.enabled || s.status === "disabled")
    return s.message || <T>This desktop build cannot check for updates.</T>;
  if (s.errorContext === "download") return <T>The download did not finish.</T>;
  if (s.errorContext === "install") return <T>The update could not be installed.</T>;
  if (s.status === "available")
    return s.availableVersion ? (
      <T>
        Version <Var>{s.availableVersion}</Var> is available.
      </T>
    ) : (
      <T>An update is available.</T>
    );
  if (s.status === "downloaded")
    return s.downloadedVersion ? (
      <T>
        Version <Var>{s.downloadedVersion}</Var> has been downloaded.
      </T>
    ) : (
      <T>An update has been downloaded.</T>
    );
  switch (s.status) {
    case "checking":
      return <T>Checking for updates…</T>;
    case "up-to-date":
      return <T>You’re up to date.</T>;
    case "downloading":
      return <T>Downloading update…</T>;
    case "error":
      return <T>Could not check for updates. Try again.</T>;
    default:
      return <T>Check for a newer desktop version.</T>;
  }
}

function updateStatus(
  isDesktop: boolean,
  dev: boolean,
  bridge: UpdateBridge | null,
  v: ReturnType<typeof useUpdateObservation>,
) {
  if (!isDesktop) return <T>Open the desktop app to check for updates.</T>;
  if (dev) return <T>Updates are disabled in development builds.</T>;
  if (!bridge) return <T>This desktop build cannot check for updates.</T>;
  if (v.readFailed) return <T>Could not read the desktop update status.</T>;
  if (v.notice === "checking") return <T>Checking for updates…</T>;
  if (v.notice === "failed") return <T>Could not check for updates. Try again.</T>;
  if (v.notice === "not-started") return <T>The update check did not start. Try again.</T>;
  return v.state === null ? <T>Reading desktop update status…</T> : desktopStatus(v.state);
}

export interface AboutUpdatesSectionProps {
  readonly appVersion?: string | undefined;
  readonly serverVersion?: string | null | undefined;
  /** The test fixture uses the same updater contract as the isolated desktop renderer. */
  readonly bridge?: UpdateBridge | null | undefined;
  readonly development?: boolean | undefined;
}

const IS_DEV = APP_STAGE_LABEL === "Dev";

export function AboutUpdatesSection({
  appVersion = APP_VERSION,
  serverVersion,
  bridge: injectedBridge,
  development = IS_DEV,
}: AboutUpdatesSectionProps) {
  const native =
    injectedBridge === undefined
      ? typeof window === "undefined"
        ? null
        : (window.desktopBridge ?? null)
      : injectedBridge;
  const bridge = hasBridge(native) ? native : null;
  const view = useUpdateObservation(bridge);
  const canShow = !development && view.state?.enabled && view.state.status !== "disabled";
  const blocked = view.notice === "checking" || !canCheck(view.state);

  return (
    <SettingsGroup title={<T>Version & updates</T>}>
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
        description={
          <span role="status">{updateStatus(native !== null, development, bridge, view)}</span>
        }
        control={
          canShow || (!development && view.readFailed) ? (
            <Button
              type="button"
              size="xs"
              variant="secondary"
              aria-disabled={view.readFailed ? undefined : blocked}
              onClick={() => (view.readFailed ? view.retryRead() : !blocked && void view.check())}
            >
              {view.readFailed ? <T>Retry</T> : <T>Check for updates</T>}
            </Button>
          ) : null
        }
      />
    </SettingsGroup>
  );
}
