import { EnvironmentId, ThreadId } from "@exodus/contracts/protocol/identity";
import type { DeviceServiceState } from "@exodus/contracts/workspace";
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
  confirm: vi.fn(),
  configure: vi.fn(),
  testHost: vi.fn(),
  easAccount: vi.fn(),
  simlockIdentity: vi.fn(),
  list: vi.fn(),
  open: vi.fn(),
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

vi.mock("~/state/use-atom-command", () => ({
  useAtomCommand: (command: typeof controls.open) => command,
}));
vi.mock("~/state/workspace/collaboration", () => ({
  workspaceCollaboration: {
    takeDeviceControl: controls.open,
    releaseDeviceControl: controls.close,
    interruptTakeover: controls.open,
    reviewDraftProposal: controls.action,
  },
  useWriterLeaseSnapshot: () => null,
  useDraftProposalSnapshot: () => null,
  useDeviceControlSnapshot: () => null,
}));
vi.mock("~/host/localApi", () => ({
  ensureLocalApi: () => ({ dialogs: { confirm: controls.confirm } }),
}));
vi.mock("~/state/session", async (original) => ({
  ...(await original<typeof import("~/state/session")>()),
  useEnvironmentScope: () => useSyncExternalStore(subscribe, () => controls.operation),
}));
vi.mock("~/state/environments", async (original) => ({
  ...(await original<typeof import("~/state/environments")>()),
  usePrimaryEnvironmentId: () => environmentId,
}));
vi.mock("~/state/exodus", async (original) => ({
  ...(await original<typeof import("~/state/exodus")>()),
  useExodusDomainProjection: () => ({ state: {} }),
}));
vi.mock("~/domains/environment/preview/previewSessionAdapter", () => ({
  resolveCandidateThreadIds: () => [threadId],
}));
vi.mock("~/state/server", async (original) => {
  const actual = await original<typeof import("~/state/server")>();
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
vi.mock("~/state/query", async (original) => ({
  ...(await original<typeof import("~/state/query")>()),
  useEnvironmentQuery: (query: string) => ({
    data:
      query === "access"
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
  supportsEasHosts: true,
  supportsSimlockHosts: true,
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
  <DeviceResourceView resource={resource} container="resources" visible={visible} />
);

function resetDeviceFixture() {
  vi.resetAllMocks();
  state = inventory;
  canRead = true;
  controls.operation = true;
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

it("uses host readiness, inventory and the active conversation, then opens a projected session", async () => {
  resetDeviceFixture();
  await using screen = await render(view(), { router: false });
  await expect.element(screen.getByText(/requires Xcode on macOS/)).toBeVisible();
  await expect.element(screen.getByText(/Android test emulator/)).toBeVisible();
  await screen.getByRole("button", { name: "Refresh devices" }).click();
  expect(controls.list).toHaveBeenCalledWith({ environmentId, input: {} });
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
  expect(controls.client.start).toHaveBeenCalledTimes(2);
  await screen.getByRole("button", { name: "Close view" }).click();
  expect(closeView).toHaveBeenCalledWith("resources", expect.any(String));
  await screen.rerender(view(false));
  expect(controls.client.stop).toHaveBeenCalledTimes(2);
  expect(controls.close).not.toHaveBeenCalled();
  expect(controls.shutdown).not.toHaveBeenCalled();

  await screen.rerender(view());
  await screen.getByRole("button", { name: "Close session" }).click();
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

it("configures device support, tests and saves SSH hosts, and reports cloud credential results", async () => {
  resetDeviceFixture();
  controls.testHost.mockResolvedValue(AsyncResult.success({ ...host, kind: "ssh" }));
  controls.easAccount.mockResolvedValue(
    AsyncResult.fail(new Error("No Expo credential is configured")),
  );
  controls.simlockIdentity.mockResolvedValue(
    AsyncResult.success({
      signedInAs: "test-agent",
      gatewayUrl: "https://simlock.invalid",
      tokenSource: "env",
    }),
  );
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
  await screen.getByRole("button", { name: "Add Expo host" }).click();
  await screen.getByLabelText("Host ID").fill("expo");
  await screen.getByLabelText("Host name").fill("Expo");
  await screen.getByRole("button", { name: "Check Expo account" }).click();
  await expect
    .element(screen.getByRole("alert"))
    .toHaveTextContent("No Expo credential is configured");
  await screen.getByRole("button", { name: "Add Simlock host" }).click();
  await screen.getByLabelText("Host ID").fill("simlock");
  await screen.getByLabelText("Host name").fill("Simlock");
  await screen.getByLabelText("Simlock gateway origin").fill("https://simlock.invalid");
  await screen.getByRole("button", { name: "Check Simlock identity" }).click();
  expect(controls.simlockIdentity).toHaveBeenCalledWith({
    environmentId,
    input: { gatewayUrl: "https://simlock.invalid" },
  });
  await expect.element(screen.getByText(/Signed in as test-agent/)).toBeVisible();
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
