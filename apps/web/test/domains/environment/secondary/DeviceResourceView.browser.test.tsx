import { EnvironmentId, ThreadId } from "@exodus/contracts/protocol/identity";
import type { DeviceServiceState, DeviceControlSnapshot } from "@exodus/contracts/workspace";
import type { DeviceStreamEvents } from "@exodus/client-runtime/workspace/device";
import { AsyncResult, Atom } from "effect/reactivity";
import { useSyncExternalStore } from "react";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import DeviceHostsSettings from "~/domains/environment/device/DeviceHostsSettings";
import DeviceResourceView from "~/domains/environment/secondary/DeviceResourceView";
import { EXODUS_VIEW_MANIFESTS } from "~/space/exodusViewManifests";
import { resourcePanes } from "~/space/spaceLayout";
import { createSpaceStore, defaultSpaceStore } from "~/space/spaceStore";
import "~/index.css";
import { act, render } from "../../../render";

const controls = vi.hoisted(() => ({
  operation: true,
  controlSnapshot: { devices: [] } as DeviceControlSnapshot,
  confirm: vi.fn(),
  configure: vi.fn(),
  testHost: vi.fn(),
  list: vi.fn(),
  open: vi.fn(),
  take: vi.fn(),
  close: vi.fn(),
  shutdown: vi.fn(),
  action: vi.fn(),
  persist: vi.fn(),
  refresh: vi.fn(),
  client: {
    start: vi.fn(),
    stop: vi.fn(),
    setMjpegImage: vi.fn(),
    sendTouch: vi.fn(),
    sendKey: vi.fn(),
    pressButton: vi.fn(),
  },
  stream: vi.fn(),
}));

vi.mock("~/rpc/atomHooks", () => ({
  useAtomCommand: (command: typeof controls.open) => command,
}));
vi.mock("~/environments/workspace/collaboration", () => ({
  workspaceCollaboration: {
    takeDeviceControl: controls.take,
    releaseDeviceControl: controls.close,
    interruptTakeover: controls.open,
    reviewDraftProposal: controls.action,
  },
  useWriterLeaseSnapshot: () => null,
  useDraftProposalSnapshot: () => null,
  useDeviceControlSnapshot: () => useSyncExternalStore(subscribe, () => controls.controlSnapshot),
}));
vi.mock("~/host/localApi", () => ({
  ensureLocalApi: () => ({ dialogs: { confirm: controls.confirm } }),
}));
vi.mock("~/environments/access", async (original) => ({
  ...(await original<typeof import("~/environments/access")>()),
  authEnvironment: { accessChanges: () => "auth" },
  useEnvironmentScope: () => useSyncExternalStore(subscribe, () => controls.operation),
}));
vi.mock("~/environments/environments", async (original) => ({
  ...(await original<typeof import("~/environments/environments")>()),
  usePrimaryEnvironmentId: () => environmentId,
}));
vi.mock("~/environments/exodus", async (original) => ({
  ...(await original<typeof import("~/environments/exodus")>()),
  useExodusDomainProjection: () => ({ state: {} }),
}));
vi.mock("~/domains/environment/preview/previewSessionAdapter", () => ({
  resolveCandidateThreadIds: () => [threadId],
}));
vi.mock("~/environments/server", async (original) => {
  const actual = await original<typeof import("~/environments/server")>();
  const settings = Atom.make({
    enableDeviceSupport: true,
    enableAgentDeviceAccess: false,
    deviceHosts: [],
    easDeviceHosts: [],
    simlockDeviceHosts: [],
    simlockDeviceHostsEnabled: false,
  });
  return {
    ...actual,
    serverEnvironment: {
      ...actual.serverEnvironment,
      settingsValueAtom: () => settings,
      updateSettings: controls.persist,
    },
  };
});
vi.mock("~/domains/environment/device/deviceRuntime", async (original) => ({
  ...(await original<typeof import("~/domains/environment/device/deviceRuntime")>()),
  deviceEnvironment: {
    ...controls,
    detailQuery: () => "detail",
  },
  deviceStreamAccess: () => () => "access",
  useDeviceState: () => {
    const snapshot = useSyncExternalStore(subscribe, () =>
      controls.operation || canRead ? state : null,
    );
    return {
      connected: true,
      canRead: snapshot !== null,
      state: snapshot,
      error: null,
      refresh: controls.refresh,
    };
  },
}));
vi.mock("~/rpc/environmentQuery", async (original) => ({
  ...(await original<typeof import("~/rpc/environmentQuery")>()),
  useEnvironmentQuery: (query: string) => ({
    data:
      query === "auth"
        ? { type: "snapshot", payload: { clientSessions: [{ sessionId: "self", current: true }] } }
        : query === "access"
          ? access
          : { foregroundApp: { id: "example.android" }, settings: { appearance: "dark" } },
    error: null,
    isSuccess: true,
    isPending: false,
    refresh: controls.refresh,
  }),
}));
vi.mock("@exodus/client-runtime/workspace/device", async (original) => ({
  ...(await original<typeof import("@exodus/client-runtime/workspace/device")>()),
  createDeviceStreamClient: controls.stream,
}));

const environmentId = EnvironmentId.make("device-env");
const threadId = ThreadId.make("device-thread");
const resource = { kind: "device", hostId: "local", deviceId: "emulator-5554" } as const;
const access = {
  httpBase: "http://device.invalid",
  wsBase: "ws://device.invalid",
  query: {},
  credentials: true,
};
const session = {
  threadId,
  hostId: resource.hostId,
  deviceId: resource.deviceId,
  platform: "android",
  openedAt: "2026-12-04T00:00:00.000Z",
} as const;
const host = {
  id: resource.hostId,
  label: "Workspace host",
  kind: "local",
  hubInstalled: true,
  agentDeviceInstalled: false,
  platforms: [
    { platform: "ios", available: false, reason: "iOS Simulator requires Xcode on macOS." },
    { platform: "android", available: true },
  ],
} as const;
const inventory = {
  hosts: [host],
  hostStatuses: { local: { status: "ready" } },
  hostStatus: "ready",
  devices: [
    {
      id: resource.deviceId,
      hostId: resource.hostId,
      platform: "android",
      name: "Android test emulator",
      version: "15",
      physical: false,
      booted: false,
    },
  ],
  sessions: [],
  onboardingCompleted: true,
  agentAccessEnabled: false,
  supportsEasHosts: false,
  supportsSimlockHosts: false,
  hubBasePath: "/api/device-hub",
  revision: 1,
} satisfies DeviceServiceState;
let state: DeviceServiceState;
let canRead: boolean;
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};
const publish = () => {
  for (const listener of listeners) listener();
};
const view = (visible = true) => (
  <div style={{ height: 720, width: 420 }}>
    <DeviceResourceView resource={resource} container="resources" visible={visible} />
  </div>
);

function resetDeviceFixture() {
  vi.resetAllMocks();
  state = inventory;
  canRead = true;
  controls.operation = true;
  controls.controlSnapshot = { devices: [] };
  controls.confirm.mockResolvedValue(false);
  for (const command of [
    controls.configure,
    controls.list,
    controls.close,
    controls.shutdown,
    controls.action,
    controls.persist,
  ]) {
    command.mockResolvedValue(AsyncResult.success(undefined));
  }
  controls.open.mockResolvedValue(AsyncResult.success(session));
  controls.take.mockResolvedValue(
    AsyncResult.success({
      devices: [
        { deviceId: resource.deviceId, hostId: resource.hostId, controllerId: "self", epoch: 1 },
      ],
    }),
  );
  controls.stream.mockImplementation(
    (_target, frame: HTMLCanvasElement, events: DeviceStreamEvents) => ({
      ...controls.client,
      start: () => {
        controls.client.start();
        events.onScreen({ width: 320, height: 640, orientation: "portrait" });
        const context = frame.getContext("2d");
        context?.fillRect(0, 0, 2, 2);
        events.onStatus("streaming");
        events.onInputConnected(true);
      },
    }),
  );
}

it("keeps the release action after a controlled device goes offline", async () => {
  resetDeviceFixture();
  state = {
    ...inventory,
    devices: [{ ...inventory.devices[0]!, booted: true }],
    sessions: [session],
  };
  controls.close.mockResolvedValue(
    AsyncResult.success({
      devices: [
        { deviceId: resource.deviceId, hostId: resource.hostId, controllerId: null, epoch: 2 },
      ],
    }),
  );
  await using screen = await render(view(), { router: false });
  await screen.getByRole("button", { name: "Start manual control" }).click();
  state = { ...inventory, devices: [], sessions: [] };
  await act(publish);
  await expect.element(screen.getByRole("button", { name: "Exit manual control" })).toBeVisible();
  await screen.getByRole("button", { name: "Exit manual control" }).click();
  expect(controls.close).toHaveBeenCalledWith({
    environmentId,
    input: {
      hostId: resource.hostId,
      deviceId: resource.deviceId,
    },
  });
  expect(controls.shutdown).not.toHaveBeenCalled();
  await expect
    .element(screen.getByRole("button", { name: "Start manual control" }))
    .not.toBeInTheDocument();
});

it("offers release when reopened with a held seat and no stream or device inventory", async () => {
  resetDeviceFixture();
  state = { ...inventory, devices: [], sessions: [] };
  controls.controlSnapshot = {
    devices: [
      { deviceId: resource.deviceId, hostId: resource.hostId, controllerId: "self", epoch: 3 },
    ],
  };
  controls.close.mockResolvedValue(
    AsyncResult.success({
      devices: [
        { deviceId: resource.deviceId, hostId: resource.hostId, controllerId: null, epoch: 4 },
      ],
    }),
  );
  await using screen = await render(view(), { router: false });
  await screen.getByRole("button", { name: "Exit manual control" }).click();
  expect(controls.close).toHaveBeenCalledWith({
    environmentId,
    input: {
      hostId: resource.hostId,
      deviceId: resource.deviceId,
    },
  });
  expect(controls.stream).not.toHaveBeenCalled();
});

it("uses host readiness, inventory and the active conversation, then opens a projected session", async () => {
  resetDeviceFixture();
  await using screen = await render(view(), { router: false });
  await expect.element(screen.getByText(/requires Xcode on macOS/)).toBeVisible();
  await expect
    .element(screen.getByRole("combobox", { name: "Choose device" }))
    .toHaveTextContent("Android test emulator · 15 · Workspace host");
  await screen.getByRole("button", { name: "Refresh devices" }).click();
  expect(controls.list).toHaveBeenCalledWith({ environmentId, input: {} });
  await screen.getByRole("button", { name: "Open session" }).click();
  expect(controls.open).not.toHaveBeenCalled();
  controls.confirm.mockResolvedValue(true);
  await screen.getByRole("button", { name: "Open session" }).click();
  expect(controls.open).toHaveBeenCalledWith({
    environmentId,
    input: { hostId: resource.hostId, deviceId: resource.deviceId, threadId, platform: "android" },
  });
  expect(controls.stream).not.toHaveBeenCalled();
  state = {
    ...inventory,
    devices: [{ ...inventory.devices[0]!, booted: true }],
    sessions: [session],
  };
  await act(publish);
  await screen.getByRole("button", { name: "Device details" }).click();
  await expect.element(screen.getByText("example.android")).toBeVisible();
  await screen.getByRole("button", { name: "Use light appearance" }).click();
  expect(controls.action).toHaveBeenCalledWith({
    environmentId,
    input: {
      hostId: resource.hostId,
      deviceId: resource.deviceId,
      type: "setAppearance",
      value: "light",
    },
  });
});

it("dispatches frames and input, reconnects, and separates view closure, session closure, and power off", async () => {
  resetDeviceFixture();
  state = {
    ...inventory,
    devices: [{ ...inventory.devices[0]!, booted: true }],
    sessions: [session],
  };
  using closeView = vi.spyOn(defaultSpaceStore, "closeView");
  await using screen = await render(view(), { router: false });
  const panel = screen.getByRole("group", { name: "Live device screen" });
  await expect.element(panel).toBeVisible();
  expect(panel.element().getBoundingClientRect().height).toBeGreaterThan(550);
  const canvas = screen.container.querySelector("canvas");
  expect(canvas?.getContext("2d")?.getImageData(0, 0, 1, 1).data[3]).toBe(255);
  expect(controls.stream).toHaveBeenCalledWith(
    expect.objectContaining({
      platform: "android",
      deviceId: resource.deviceId,
      access: { ...access, query: { hostId: resource.hostId } },
    }),
    canvas,
    expect.any(Object),
    expect.any(Function),
  );
  expect(controls.stream.mock.calls[0]?.[0].videoOnly).toBe(true);
  await panel.click();
  expect(controls.client.sendTouch).not.toHaveBeenCalled();
  await screen.getByRole("button", { name: "Start manual control" }).click();
  await expect.element(screen.getByRole("button", { name: "Home" })).toBeVisible();
  controls.client.start.mockClear();
  controls.client.stop.mockClear();
  await panel.click();
  await userEvent.keyboard("a");
  const rect = panel.element().getBoundingClientRect();
  panel.element().dispatchEvent(
    new WheelEvent("wheel", {
      deltaY: 120,
      clientX: rect.x + rect.width / 2,
      clientY: rect.y + rect.height / 2,
      cancelable: true,
    }),
  );
  await expect
    .poll(() => controls.client.sendTouch.mock.calls.filter(([phase]) => phase === "end").length)
    .toBe(2);
  await screen.getByRole("button", { name: "Home" }).click();
  expect(controls.client.sendTouch).toHaveBeenCalledWith(
    "begin",
    expect.any(Number),
    expect.any(Number),
  );
  expect(controls.client.sendTouch).toHaveBeenCalledWith(
    "end",
    expect.any(Number),
    expect.any(Number),
  );
  expect(controls.client.sendKey).toHaveBeenCalledWith(
    expect.objectContaining({ key: "a" }),
    "down",
  );
  expect(controls.client.pressButton).toHaveBeenCalledWith("home");
  await screen.getByRole("button", { name: "Reconnect screen" }).click();
  expect(controls.client.stop).toHaveBeenCalledTimes(1);
  expect(controls.client.start).toHaveBeenCalledTimes(1);
  await screen.getByRole("button", { name: "Close view" }).click();
  expect(closeView).toHaveBeenCalledWith("resources", expect.any(String));
  await screen.rerender(view(false));
  expect(controls.client.stop).toHaveBeenCalledTimes(2);
  expect(controls.close).not.toHaveBeenCalled();
  expect(controls.shutdown).not.toHaveBeenCalled();

  await screen.rerender(view());
  controls.confirm.mockResolvedValueOnce(true);
  await screen.getByRole("button", { name: "Close session" }).click();
  await screen.getByRole("button", { name: "Device details" }).click();
  expect(controls.close).toHaveBeenCalledWith({
    environmentId,
    input: { threadId, hostId: resource.hostId, deviceId: resource.deviceId, shutdown: false },
  });
  await screen.getByRole("button", { name: "Power off device" }).click();
  expect(controls.confirm).toHaveBeenCalledWith(expect.stringContaining("Power off"), {
    variant: "destructive",
  });
  expect(controls.shutdown).not.toHaveBeenCalled();
  controls.confirm.mockResolvedValue(true);
  await screen.getByRole("button", { name: "Power off device" }).click();
  expect(controls.shutdown).toHaveBeenCalledWith({
    environmentId,
    input: { hostId: resource.hostId, deviceId: resource.deviceId, platform: "android" },
  });
  await expect.element(screen.getByRole("button", { name: /float/i })).not.toBeInTheDocument();
});

it("surfaces denied commands, drops input on operate revocation, and stops media on read revocation", async () => {
  resetDeviceFixture();
  state = {
    ...inventory,
    devices: [{ ...inventory.devices[0]!, booted: true }],
    sessions: [session],
  };
  controls.close.mockResolvedValue(AsyncResult.fail(new Error("Device operation denied")));
  await using screen = await render(view(), { router: false });
  await screen.getByRole("button", { name: "Start manual control" }).click();
  controls.client.stop.mockClear();
  controls.confirm.mockResolvedValueOnce(true);
  await screen.getByRole("button", { name: "Close session" }).click();
  await expect.element(screen.getByRole("alert")).toHaveTextContent("Device operation denied");
  controls.operation = false;
  await act(publish);
  await expect
    .element(screen.getByText("This connection lacks permission to operate devices."))
    .toBeVisible();
  await expect
    .element(screen.getByRole("button", { name: "Close session" }))
    .not.toBeInTheDocument();
  expect(controls.client.stop).toHaveBeenCalledOnce();
  expect(controls.stream).toHaveBeenLastCalledWith(
    expect.objectContaining({ videoOnly: true }),
    expect.any(HTMLCanvasElement),
    expect.any(Object),
    expect.any(Function),
  );
  canRead = false;
  await act(publish);
  await expect
    .element(screen.getByText("This connection lacks permission to view devices."))
    .toBeVisible();
  expect(controls.client.stop).toHaveBeenCalledTimes(2);
});

it("configures device support and tests and saves SSH hosts", async () => {
  resetDeviceFixture();
  controls.testHost.mockResolvedValue(AsyncResult.success({ ...host, kind: "ssh" }));
  await using screen = await render(
    <DeviceHostsSettings
      environmentId={environmentId}
      store={defaultSpaceStore}
      onOpenView={vi.fn()}
    />,
    { router: false },
  );
  await screen.getByRole("switch", { name: "Agent device access" }).click();
  expect(controls.configure).toHaveBeenCalledWith({
    environmentId,
    input: { agentAccessEnabled: true },
  });
  await screen.getByRole("button", { name: "Add SSH host" }).click();
  await screen.getByLabelText("Host ID").fill("remote");
  await screen.getByLabelText("Host name").fill("Remote host");
  await screen.getByLabelText("SSH target").fill("user@remote.invalid");
  await screen.getByRole("button", { name: "Test SSH host" }).click();
  expect(controls.testHost).toHaveBeenCalledWith({
    environmentId,
    input: expect.objectContaining({ kind: "ssh", target: "user@remote.invalid" }),
  });
  await screen.getByRole("button", { name: "Save host" }).click();
  expect(controls.persist).toHaveBeenCalledWith({
    environmentId,
    input: {
      patch: {
        deviceHosts: [expect.objectContaining({ id: "remote", target: "user@remote.invalid" })],
      },
    },
  });
});

it("keeps a listed device unavailable when the host reports missing platform tools", async () => {
  resetDeviceFixture();
  state = {
    ...inventory,
    hosts: [
      {
        ...host,
        platforms: [
          {
            platform: "android",
            available: false,
            reason: "Android SDK tools were not found on this host.",
          },
        ],
      },
    ],
  };
  await using screen = await render(view(), { router: false });
  await expect.element(screen.getByText(/Android SDK tools were not found/)).toBeVisible();
  await expect
    .element(screen.getByRole("button", { name: "Open session" }))
    .not.toBeInTheDocument();
  expect(controls.open).not.toHaveBeenCalled();
  expect(controls.stream).not.toHaveBeenCalled();
});

it("opens a discovered device in Space only when the optional view is enabled", async () => {
  resetDeviceFixture();
  const store = createSpaceStore({ storage: null, viewManifests: EXODUS_VIEW_MANIFESTS });
  const onOpenView = vi.fn();
  using _cleanup = { [Symbol.dispose]: () => store.dispose() };
  await using screen = await render(
    <DeviceHostsSettings environmentId={environmentId} store={store} onOpenView={onOpenView} />,
    { router: false },
  );
  const open = screen.getByRole("button", { name: "Open device view" });
  await expect.element(open).not.toBeInTheDocument();
  expect(store.registry.getLoadState("device").status).toBe("idle");
  await act(() => store.setViewKindEnabled("device", true));
  await open.click();
  expect(
    resourcePanes(store.getSnapshot().effectiveLayout.resources)[0]?.views[0]?.resource,
  ).toEqual(resource);
  expect(onOpenView).toHaveBeenCalledOnce();
  expect(controls.open).not.toHaveBeenCalled();
});

it("keeps project installation behind confirmation and binds it to the projected Android session", async () => {
  resetDeviceFixture();
  state = {
    ...inventory,
    devices: [{ ...inventory.devices[0]!, booted: true }],
    sessions: [session],
  };
  controls.list.mockResolvedValueOnce(
    AsyncResult.success({
      ...state,
      development: {
        sdk: "/sdk",
        adb: true,
        manager: true,
        emulator: true,
        buildTools: true,
        kvm: false,
        acceleration: false,
        ios: null,
        images: [],
        projects: [{ id: "mobile", title: "Mobile", root: "/workspace" }],
      },
    }),
  );
  await using screen = await render(view(), { router: false });
  await screen.getByRole("button", { name: "Development environment" }).click();
  await screen.getByRole("button", { name: "Check development environment" }).click();
  expect(controls.list).toHaveBeenCalledWith({
    environmentId,
    input: { development: { type: "probe", hostId: resource.hostId } },
  });
  await screen.getByRole("combobox", { name: "Mobile project" }).selectOptions("mobile");
  const install = screen.getByRole("button", { name: "Install and run" });
  await install.click();
  expect(controls.list).toHaveBeenCalledOnce();
  controls.confirm.mockResolvedValueOnce(true);
  await install.click();
  expect(controls.list).toHaveBeenLastCalledWith({
    environmentId,
    input: {
      development: {
        type: "install",
        hostId: resource.hostId,
        deviceId: resource.deviceId,
        threadId,
        openedAt: session.openedAt,
        projectId: "mobile",
        root: "/workspace",
        confirmed: true,
      },
    },
  });
  await expect.element(screen.getByText("Android confirmed app launch.")).toBeVisible();
});
