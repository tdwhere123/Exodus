import type {
  DesktopBridge,
  DesktopWindowsBackendMode as BackendMode,
  DesktopWindowsBackendModeInput as BackendChoice,
  DesktopWslState,
} from "@exodus/contracts/host";
import { T, useGT, Var } from "gt-react";
import { useEffect, useRef, useState } from "react";

import { FormRow } from "~/ui/form/FormRow";
import {
  SettingsActionRow,
  SettingsGroup,
  SettingsSegmentedRow,
  SettingsSelectRow,
} from "../fields/SettingsFields";
import { getDesktopBridge } from "~/platform/platformBridge";

export type WindowsBackendSettingsState = Pick<
  DesktopWslState,
  | "mode"
  | "distro"
  | "platformSupported"
  | "nativeOnlyPackage"
  | "effectiveBackend"
  | "effectiveDistro"
  | "legacyDual"
  | "preflightError"
  | "distros"
>;
type BackendPort = Pick<DesktopBridge, "getWslState" | "setWindowsBackendMode">;

export function localWindowsBackendPort(): BackendPort | null {
  if (typeof window === "undefined") return null;
  const b = getDesktopBridge();
  return b && typeof b.getWslState === "function" && typeof b.setWindowsBackendMode === "function"
    ? b
    : null;
}

export function WindowsBackendSettingsConnection({ port }: { readonly port: BackendPort | null }) {
  const [obs, setObs] = useState<{
    readonly port: BackendPort;
    readonly state: WindowsBackendSettingsState | null;
  } | null>(null);
  const current = useRef<symbol | null>(null);
  const retryRead = useRef<(() => void) | null>(null);

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- reads local desktop backend choice from IPC bridge; discard stale read when closed
  useEffect(() => {
    if (!port) return;
    const read = () => {
      const req = Symbol();
      current.current = req;
      const done = (state: WindowsBackendSettingsState | null) => {
        if (current.current === req) setObs({ port, state });
      };
      void (async () => port.getWslState())().then(done, () => done(null));
    };
    retryRead.current = read;
    read();
    return () => {
      current.current = null;
      retryRead.current = null;
    };
  }, [port]);

  if (!port || obs?.port !== port) return null;
  if (!obs.state) {
    return (
      <SettingsGroup title={<T>Windows backend</T>}>
        <SettingsActionRow
          label={<T>Backend status unavailable</T>}
          description={<T>Exodus could not read the backend settings from this device.</T>}
          variant="ghost-muted"
          actionLabel={<T>Try again</T>}
          onAction={() => (setObs(null), retryRead.current?.())}
        />
      </SettingsGroup>
    );
  }
  return (
    <WindowsBackendSettings
      state={obs.state}
      onApply={async (choice) => {
        const req = current.current;
        const res = await port.setWindowsBackendMode(choice);
        if (req !== null && current.current === req && !res.restartScheduled) retryRead.current?.();
        return res;
      }}
    />
  );
}

interface Props {
  readonly state: WindowsBackendSettingsState;
  readonly onApply: (choice: BackendChoice) => Promise<{ readonly restartScheduled: boolean }>;
}

export function WindowsBackendSettings(p: Props) {
  return p.state.platformSupported ? (
    <BackendControls key={JSON.stringify([p.state.mode, p.state.distro])} {...p} />
  ) : null;
}

function BackendControls({ state, onApply }: Props) {
  const gt = useGT();
  const [form, setForm] = useState<{
    mode: BackendMode;
    distro: string | null;
    status: "idle" | "saving" | "restarting" | "failed";
  }>({
    mode: state.mode,
    distro: state.distro,
    status: "idle",
  });
  const pending = useRef(false);
  const distros = state.distros.filter((d) => d.version === 2);
  const hasWsl2 = !state.nativeOnlyPackage && distros.length > 0;
  const blocked = form.status === "saving" || form.status === "restarting";
  const req = { mode: form.mode, distro: form.mode === "wsl2" ? form.distro : null };
  const changed =
    state.legacyDual ||
    req.mode !== state.mode ||
    (req.mode === "wsl2" && req.distro !== state.distro);
  const badDistro = form.distro !== null && !distros.some((d) => d.name === form.distro);
  const canApply = changed && !blocked && (form.mode !== "wsl2" || (hasWsl2 && !badDistro));

  const apply = async () => {
    if (!canApply || pending.current) return;
    pending.current = true;
    setForm((s) => ({ ...s, status: "saving" }));
    try {
      const res = await onApply(req);
      if (res.restartScheduled) return setForm((s) => ({ ...s, status: "restarting" }));
      pending.current = false;
      setForm((s) => ({ ...s, status: "idle" }));
    } catch {
      pending.current = false;
      setForm((s) => ({ ...s, status: "failed" }));
    }
  };

  return (
    <SettingsGroup
      title={<T>Windows backend</T>}
      description={<T>Choose where Exodus runs conversations and tools on this computer.</T>}
    >
      <FormRow
        label={<T>Backend for this launch</T>}
        description={
          state.effectiveBackend === "windows" ? (
            <T>
              On supported native Windows hosts, Bots can use authorized file tools and text skills,
              including reading, searching, and approved file edits and PowerShell runs. Worker and
              extension requests remain subject to Host admission. Executable Pi packages and custom
              Pi extensions are unavailable.
            </T>
          ) : undefined
        }
        control={
          state.effectiveBackend === "windows" ? (
            <T>Windows</T>
          ) : state.effectiveBackend === "wsl2" && state.effectiveDistro ? (
            <T>
              WSL2 (<Var>{state.effectiveDistro}</Var>)
            </T>
          ) : state.effectiveBackend === "wsl2" ? (
            <T>WSL2</T>
          ) : (
            <T>Not confirmed</T>
          )
        }
      />
      {state.preflightError ? (
        <FormRow
          label={<T>Backend startup problem</T>}
          description={<span role="alert">{state.preflightError}</span>}
        />
      ) : null}
      {state.legacyDual ? (
        <FormRow
          label={<T>Additional WSL backend</T>}
          description={
            <T>Your previous Windows and WSL setup stays configured until you change modes.</T>
          }
        />
      ) : null}
      <SettingsSegmentedRow<BackendMode>
        label={<T>Backend for this device</T>}
        ariaLabel={gt("Backend for this device")}
        description={
          state.nativeOnlyPackage ? (
            <T>This build runs on Windows only. Install the Windows + WSL2 build to use WSL2.</T>
          ) : hasWsl2 ? (
            <T>Automatic uses a registered WSL2 distribution when available.</T>
          ) : state.preflightError ? (
            <T>WSL2 availability could not be confirmed.</T>
          ) : (
            <T>No WSL2 distribution is registered. Automatic uses Windows.</T>
          )
        }
        items={[
          { id: "auto", label: <T>Automatic</T>, disabled: blocked },
          { id: "wsl2", label: <T>WSL2</T>, disabled: blocked || !hasWsl2 },
          { id: "windows", label: <T>Windows</T>, disabled: blocked },
        ]}
        value={form.mode}
        onValueChange={(mode) =>
          setForm({ mode, distro: mode === "wsl2" ? state.distro : null, status: "idle" })
        }
      />
      {form.mode === "wsl2" && hasWsl2 ? (
        <SettingsSelectRow
          label={<T>WSL2 distribution</T>}
          ariaLabel={gt("WSL2 distribution")}
          description={
            badDistro ? <T>Choose an installed WSL2 distribution to continue.</T> : undefined
          }
          triggerSlot="select-trigger"
          disabled={blocked}
          value={form.distro ?? ""}
          selectedLabel={form.distro ?? <T>Automatic selection</T>}
          options={[
            { value: "", label: <T>Automatic selection</T> },
            ...distros.map((d) => ({ value: d.name, label: d.name })),
          ]}
          onValueChange={(distro) =>
            setForm({ mode: "wsl2", distro: distro || null, status: "idle" })
          }
        />
      ) : null}
      <SettingsActionRow
        label={<T>Apply backend change</T>}
        description={
          form.status === "failed" ? (
            <span role="alert">
              <T>Could not change the backend. Check the selected environment and try again.</T>
            </span>
          ) : form.status === "restarting" ? (
            <span role="status">
              <T>Exodus is restarting.</T>
            </span>
          ) : (
            <T>
              Windows and WSL2 store data separately. Switching backends restarts Exodus without
              moving your data.
            </T>
          )
        }
        disabled={!canApply}
        actionLabel={<T>Apply and restart</T>}
        onAction={() => void apply()}
      />
    </SettingsGroup>
  );
}
