import type { EnvironmentId } from "@exodus/contracts/protocol/identity";
import type {
  DeviceHostSummary,
  DeviceListInput,
  DeviceServiceState,
  DeviceSession,
} from "@exodus/contracts/workspace";
import { T, useGT } from "gt-react";
import { useState } from "react";
import { ensureLocalApi } from "~/host/localApi";
import { useAtomCommand } from "~/rpc/atomHooks";
import { Button } from "~/ui/primitives/button";
import { deviceEnvironment, useDeviceOperation } from "./deviceRuntime";

type Request = NonNullable<DeviceListInput["development"]>;

export function DeviceDevelopment({
  environmentId,
  host,
  session,
}: {
  readonly environmentId: EnvironmentId;
  readonly host: DeviceHostSummary;
  readonly session?: DeviceSession | undefined;
}) {
  const gt = useGT();
  const list = useAtomCommand(deviceEnvironment.list, { reportFailure: false });
  const operation = useDeviceOperation();
  const [report, setReport] = useState<DeviceServiceState["development"]>();
  const [image, setImage] = useState("");
  const [name, setName] = useState("");
  const [scheme, setScheme] = useState("");
  const [projectId, setProjectId] = useState("");
  const [result, setResult] = useState("");
  const project = report?.projects.find((p) => p.id === projectId);
  const hostId = host.id;
  const send = (development: Request, confirmation?: string) => {
    setResult("");
    void operation.run(
      async () => {
        if (confirmation && !(await ensureLocalApi().dialogs.confirm(confirmation))) return null;
        return list({ environmentId, input: { development } });
      },
      (state) => {
        if (development.type === "probe") {
          setReport(state.development);
          setImage("");
          setProjectId("");
        } else
          setResult(
            development.type === "create"
              ? gt("Virtual device created. Refresh devices to open it.")
              : gt("Android confirmed app launch."),
          );
      },
    );
  };
  const launch = (type: "install" | "restart", expo = false) => {
    if (!session || !project) return;
    const target = { root: project.root, device: session.deviceId };
    send(
      {
        type,
        hostId,
        deviceId: session.deviceId,
        threadId: session.threadId,
        openedAt: session.openedAt,
        ...(expo ? { expoScheme: scheme } : {}),
        projectId: project.id,
        root: project.root,
        confirmed: true,
      },
      expo
        ? gt(
            "Restart the development build from {root} on {device} using {scheme} and load code from the host Metro server on port 8081? Only continue if you started that server.",
            { ...target, scheme },
          )
        : type === "install"
          ? gt(
              "Install or replace the debug APK from {root} on {device}, stop the app and launch it?",
              target,
            )
          : gt(
              "Stop and relaunch the installed app identified by the debug APK in {root} on {device}?",
              target,
            ),
    );
  };
  return (
    <div className="space-y-2 text-xs wrap-anywhere">
      <p>
        <T>
          In Android Studio → SDK Manager, install Platform-Tools, Build-Tools, Emulator,
          Command-line Tools (latest) and a system image. Set ANDROID_HOME and enable
          virtualization. On Linux, check access to /dev/kvm.
        </T>
      </p>
      <p>
        <T>
          For iOS, connect a Mac with Xcode and install an iOS runtime in Xcode → Settings →
          Components. Create a simulator in Window → Devices and Simulators.
        </T>
      </p>
      <Button
        variant="secondary"
        size="sm"
        disabled={operation.pending}
        onClick={() => {
          setReport(undefined);
          send({ type: "probe", hostId });
        }}
      >
        <T>Check development environment</T>
      </Button>
      {report && (
        <>
          <dl className="grid grid-cols-[auto_1fr] gap-x-3">
            <dt>SDK</dt>
            <dd>{report.sdk ?? gt("Unavailable")}</dd>
            {(
              [
                ["ADB", report.adb],
                ["Emulator", report.emulator],
                ["avdmanager", report.manager],
                ["Build-Tools (aapt)", report.buildTools],
                ...(report.kvm === null ? [] : [["/dev/kvm", report.kvm] as const]),
                [gt("Virtualization"), report.acceleration],
              ] as const
            ).map(([label, ok]) => (
              <div className="contents" key={label}>
                <dt>{label}</dt>
                <dd>{ok === null ? gt("Unknown") : ok ? gt("Available") : gt("Unavailable")}</dd>
              </div>
            ))}
            <dt>iOS</dt>
            <dd>{report.ios || gt("Unavailable")}</dd>
          </dl>
          {!report.images.length ? (
            <p>
              <T>No installed Android system images found.</T>
            </p>
          ) : (
            <fieldset disabled={operation.pending} className="flex flex-wrap gap-2">
              <select
                aria-label={gt("System image")}
                className="max-w-full rounded border p-1"
                value={image}
                onChange={(e) => setImage(e.target.value)}
              >
                <option value="">{gt("System image")}</option>
                {report.images.map((id) => (
                  <option key={id}>{id}</option>
                ))}
              </select>
              <input
                className="min-w-0 rounded border p-1"
                aria-label={gt("Virtual device name")}
                placeholder={gt("Virtual device name")}
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
              <Button
                size="sm"
                variant="secondary"
                disabled={
                  !image ||
                  !report.adb ||
                  !report.manager ||
                  !report.emulator ||
                  !/^[A-Za-z][A-Za-z0-9_-]{0,63}$/.test(name)
                }
                onClick={() =>
                  send(
                    { type: "create", hostId, image, name, confirmed: true },
                    gt(
                      "Create {name} on {host} with installed image {image}? This writes a new AVD to disk.",
                      { name, host: host.label, image },
                    ),
                  )
                }
              >
                <T>Create virtual device</T>
              </Button>
            </fieldset>
          )}
          {session?.platform === "android" && host.kind === "local" && (
            <>
              <p>
                <T>
                  Use a prebuilt android/app/build/outputs/apk/debug/app-debug.apk in the project
                  root or apps/mobile. For Expo Fast Refresh, start Metro separately and connect the
                  development build. No project scripts run here.
                </T>
              </p>
              <select
                aria-label={gt("Mobile project")}
                className="max-w-full rounded border p-1"
                value={projectId}
                onChange={(e) => setProjectId(e.target.value)}
              >
                <option value="">{gt("Mobile project")}</option>
                {report.projects.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.title} · {p.root}
                  </option>
                ))}
              </select>
              <div className="flex flex-wrap gap-1">
                <Button
                  size="sm"
                  disabled={!project || operation.pending || !report.adb || !report.buildTools}
                  onClick={() => launch("install")}
                >
                  <T>Install and run</T>
                </Button>
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={!project || operation.pending || !report.adb || !report.buildTools}
                  onClick={() => launch("restart")}
                >
                  <T>Restart app</T>
                </Button>
                {/^emulator-[0-9]+$/.test(session.deviceId) && (
                  <>
                    <input
                      className="min-w-0 rounded border p-1"
                      aria-label={gt("Expo URL scheme")}
                      placeholder={gt("Expo URL scheme")}
                      value={scheme}
                      onChange={(e) => setScheme(e.target.value)}
                    />
                    <Button
                      size="sm"
                      variant="secondary"
                      disabled={
                        !project ||
                        operation.pending ||
                        !report.adb ||
                        !report.buildTools ||
                        !/^[a-z][a-z0-9+.-]{0,63}$/.test(scheme)
                      }
                      onClick={() => launch("restart", true)}
                    >
                      <T>Connect to Metro</T>
                    </Button>
                  </>
                )}
              </div>
            </>
          )}
        </>
      )}
      {operation.pending && (
        <p role="status">
          <T>Waiting for the device host…</T>
        </p>
      )}
      {operation.error && <p role="alert">{operation.error}</p>}
      {result && <p role="status">{result}</p>}
    </div>
  );
}
