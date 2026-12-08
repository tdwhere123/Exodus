import type {
  DesktopBridge,
  DesktopWindowsBackendMode as BackendMode,
  DesktopWindowsBackendModeInput as BackendChoice,
  DesktopWslState,
} from "@exodus/contracts/host";
import { T, Var, useGT } from "gt-react";
import { useEffect, useRef, useState } from "react";

import { FormRow } from "~/ui/form/FormRow";
import { FormSection } from "~/ui/form/FormSection";
import { InsetGroup } from "~/ui/form/InsetGroup";
import { SegmentedControl } from "~/ui/navigation/SegmentedControl";
import { Button } from "~/ui/primitives/button";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "~/ui/primitives/select";

export type WindowsBackendSettingsState = Pick<
  DesktopWslState,
  | "mode"
  | "distro"
  | "platformSupported"
  | "effectiveBackend"
  | "effectiveDistro"
  | "legacyDual"
  | "preflightError"
  | "distros"
>;

type BackendPort = Pick<DesktopBridge, "getWslState" | "setWindowsBackendMode">;

export function localWindowsBackendPort(): BackendPort | null {
  if (typeof window === "undefined") return null;
  const bridge = window.desktopBridge;
  return bridge &&
    typeof bridge.getWslState === "function" &&
    typeof bridge.setWindowsBackendMode === "function"
    ? bridge
    : null;
}

interface BackendObservation {
  readonly port: BackendPort;
  readonly state: WindowsBackendSettingsState | null;
}

export function WindowsBackendSettingsConnection({ port }: { readonly port: BackendPort | null }) {
  const [observation, setObservation] = useState<BackendObservation | null>(null);
  const current = useRef<symbol | null>(null);
  const retryRead = useRef<(() => void) | null>(null);

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- reads the local desktop backend choice from its owning IPC bridge; discard a stale read when the panel closes or the bridge changes
  useEffect(() => {
    if (!port) return;
    const read = () => {
      const request = Symbol();
      current.current = request;
      const observe = (state: WindowsBackendSettingsState | null) => {
        if (current.current === request) setObservation({ port, state });
      };
      const requestState = async () => port.getWslState();
      void requestState().then(observe, () => observe(null));
    };
    retryRead.current = read;
    read();
    return () => {
      current.current = null;
      retryRead.current = null;
    };
  }, [port]);

  if (!port || observation?.port !== port) return null;
  if (!observation.state) {
    return (
      <FormSection title={<T>Windows backend</T>}>
        <InsetGroup>
          <FormRow
            label={<T>Backend status unavailable</T>}
            description={<T>Exodus could not read the backend settings from this device.</T>}
            control={
              <Button
                size="xs"
                variant="ghost-muted"
                onClick={() => {
                  setObservation(null);
                  retryRead.current?.();
                }}
              >
                <T>Try again</T>
              </Button>
            }
          />
        </InsetGroup>
      </FormSection>
    );
  }
  return (
    <WindowsBackendSettings
      state={observation.state}
      onApply={async (choice) => {
        const request = current.current;
        const result = await port.setWindowsBackendMode(choice);
        if (request !== null && current.current === request) {
          // A scheduled restart is not a new live backend. Keep the current readback until relaunch.
          if (!result.restartScheduled) setObservation({ port, state: result.state });
        }
        return result;
      }}
    />
  );
}

interface WindowsBackendSettingsProps {
  readonly state: WindowsBackendSettingsState;
  readonly onApply: (choice: BackendChoice) => Promise<{ readonly restartScheduled: boolean }>;
}

// The draft is scoped to the loaded preference, not to the guessed result of the next launch.
export function WindowsBackendSettings(props: WindowsBackendSettingsProps) {
  if (!props.state.platformSupported) return null;
  return (
    <BackendControls key={JSON.stringify([props.state.mode, props.state.distro])} {...props} />
  );
}

const defaultDistroValue = "";

function BackendControls({ state, onApply }: WindowsBackendSettingsProps) {
  const gt = useGT();
  const [choice, setChoice] = useState<BackendChoice>({ mode: state.mode, distro: state.distro });
  const [status, setStatus] = useState<"idle" | "saving" | "restarting" | "failed">("idle");
  const pending = useRef(false);
  const hasWsl2 = state.distros.some((distro) => distro.version === 2);
  const distros = state.distros.filter((distro) => distro.version === 2);
  const unavailableDistro =
    choice.distro !== null && !distros.some((distro) => distro.name === choice.distro);
  const blocked = status === "saving" || status === "restarting";
  const request = { mode: choice.mode, distro: choice.mode === "wsl2" ? choice.distro : null };
  const changed =
    request.mode !== state.mode || (request.mode === "wsl2" && request.distro !== state.distro);
  const canApply =
    changed && !blocked && (choice.mode !== "wsl2" || (hasWsl2 && !unavailableDistro));

  const apply = async () => {
    if (!canApply || pending.current) return;
    pending.current = true;
    setStatus("saving");
    try {
      const result = await onApply(request);
      if (result.restartScheduled) {
        setStatus("restarting");
        return;
      }
      pending.current = false;
      setStatus("idle");
    } catch {
      pending.current = false;
      setStatus("failed");
    }
  };

  const activeLabel =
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
    );

  return (
    <FormSection
      title={<T>Windows backend</T>}
      description={<T>Choose where Exodus runs conversations and tools on this computer.</T>}
    >
      <InsetGroup>
        <FormRow label={<T>Backend for this launch</T>} control={activeLabel} />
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
        <FormRow
          label={<T>Backend for this device</T>}
          description={
            hasWsl2 ? (
              <T>Automatic uses a registered WSL2 distribution when available.</T>
            ) : state.preflightError ? (
              <T>WSL2 availability could not be confirmed.</T>
            ) : (
              <T>No WSL2 distribution is registered. Automatic uses Windows.</T>
            )
          }
          control={
            <SegmentedControl<BackendMode>
              ariaLabel={gt("Backend for this device")}
              items={[
                { id: "auto", label: <T>Automatic</T>, disabled: blocked },
                { id: "wsl2", label: <T>WSL2</T>, disabled: blocked || !hasWsl2 },
                { id: "windows", label: <T>Windows</T>, disabled: blocked },
              ]}
              value={choice.mode}
              onValueChange={(mode) => {
                setChoice({ mode, distro: mode === "wsl2" ? state.distro : null });
                setStatus("idle");
              }}
            />
          }
        />
        {choice.mode === "wsl2" && hasWsl2 ? (
          <FormRow
            label={<T>WSL2 distribution</T>}
            description={
              unavailableDistro ? (
                <T>Choose an installed WSL2 distribution to continue.</T>
              ) : undefined
            }
            control={
              <Select
                value={choice.distro ?? defaultDistroValue}
                disabled={blocked}
                onValueChange={(distro) => {
                  if (distro === null) return;
                  setChoice({ mode: "wsl2", distro: distro || null });
                  setStatus("idle");
                }}
              >
                <SelectTrigger size="sm" aria-label={gt("WSL2 distribution")}>
                  <SelectValue>{choice.distro ?? <T>Automatic selection</T>}</SelectValue>
                </SelectTrigger>
                <SelectPopup>
                  <SelectItem value={defaultDistroValue}>
                    <T>Automatic selection</T>
                  </SelectItem>
                  {distros.map((distro) => (
                    <SelectItem key={distro.name} value={distro.name}>
                      {distro.name}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
            }
          />
        ) : null}
        <FormRow
          label={<T>Apply backend change</T>}
          description={
            status === "failed" ? (
              <span role="alert">
                <T>Could not change the backend. Check the selected environment and try again.</T>
              </span>
            ) : status === "restarting" ? (
              <span role="status">
                <T>Exodus is restarting.</T>
              </span>
            ) : (
              <T>
                The change takes effect when Exodus restarts. Windows and WSL2 use separate local
                data.
              </T>
            )
          }
          control={
            <Button size="xs" variant="secondary" disabled={!canApply} onClick={() => void apply()}>
              <T>Apply and restart</T>
            </Button>
          }
        />
      </InsetGroup>
    </FormSection>
  );
}
