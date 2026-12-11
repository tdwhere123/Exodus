import { EnvironmentId } from "@exodus/contracts/protocol/identity";
import type { Atom } from "effect/reactivity";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

const fixture = vi.hoisted(() => ({
  send: vi.fn<() => Promise<{ _tag: "Success" | "Failure" }>>(),
  notify: () => {},
  settings: {
    browserProfiles: [{ id: "work", name: "Work", kind: "persistent" }],
    browserDefaultProfileId: "work",
    browserRecordingFrameRate: 10,
  },
}));

vi.mock("@exodus/client-runtime/transport/rpc", () => ({ runAtomCommand: fixture.send }));
vi.mock("~/environments/workspace/collaboration", () => ({
  previewEnvironment: { reportProfiles: {} },
}));
vi.mock("~/environments/environments", async () => {
  const { Atom } = await import("effect/reactivity");
  return { environmentPresentations: { serverConfigsAtom: Atom.make(new Map()) } };
});
vi.mock("~/connection/catalog", async () => {
  const { Atom } = await import("effect/reactivity");
  return { environmentCatalog: { sessionGenerationAtom: Atom.family(() => Atom.make(0)) } };
});
vi.mock("~/environments/access", async () => {
  const { Atom } = await import("effect/reactivity");
  return {
    environmentSession: { sessionStateAtom: Atom.family(() => Atom.make(true)) },
    sessionHasScope: (allowed: boolean) => allowed,
  };
});
vi.mock("~/environments/settings/clientSettings", () => ({
  getClientSettings: () => fixture.settings,
  getClientSettingsHydratedSnapshot: () => true,
  subscribeClientSettings: (notify: () => void) => {
    fixture.notify = notify;
    return () => {
      fixture.notify = () => {};
    };
  },
  subscribeClientSettingsHydration: () => () => {},
}));

import { environmentCatalog } from "~/connection/catalog";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { environmentPresentations } from "~/environments/environments";
import { environmentSession } from "~/environments/access";
import { startBrowserProfileReporting } from "~/environments/settings/browserProfileReporter";

const env = EnvironmentId.make("test-env");
// The test owns the writable source atoms above; production supplies derived atoms.
const configs = environmentPresentations.serverConfigsAtom as unknown as Atom.Writable<
  ReadonlyMap<typeof env, { environment: { capabilities: { serverBrowser: boolean } } }>
>;
const generation = environmentCatalog.sessionGenerationAtom(env) as Atom.Writable<number>;
const grant = environmentSession.sessionStateAtom(env) as unknown as Atom.Writable<boolean>;
const setCapability = (enabled: boolean) =>
  appAtomRegistry.set(
    configs,
    new Map([[env, { environment: { capabilities: { serverBrowser: enabled } } }]]),
  );
let stop = () => {};
beforeEach(() => {
  fixture.settings = {
    browserProfiles: [{ id: "work", name: "Work", kind: "persistent" }],
    browserDefaultProfileId: "work",
    browserRecordingFrameRate: 10,
  };
  fixture.send.mockReset().mockResolvedValue({ _tag: "Success" });
  appAtomRegistry.set(generation, 1);
  appAtomRegistry.set(grant, true);
  setCapability(true);
});
afterEach(() => stop());

describe("browser profile reporting", () => {
  it("ignores equivalent settings and config churn but resends for a new session", () => {
    stop = startBrowserProfileReporting();
    expect(fixture.send).toHaveBeenCalledTimes(1);
    for (let i = 0; i < 10; i++) {
      setCapability(true);
      fixture.settings = {
        ...fixture.settings,
        browserProfiles: fixture.settings.browserProfiles.map((profile) => ({ ...profile })),
      };
      fixture.notify();
    }
    expect(fixture.send).toHaveBeenCalledTimes(1);
    appAtomRegistry.set(generation, 2);
    expect(fixture.send).toHaveBeenCalledTimes(2);
  });

  it("waits for the first established session", () => {
    appAtomRegistry.set(generation, 0);
    stop = startBrowserProfileReporting();
    expect(fixture.send).not.toHaveBeenCalled();
    appAtomRegistry.set(generation, 1);
    fixture.notify();
    expect(fixture.send).toHaveBeenCalledTimes(1);
  });

  it("only republishes to the host whose session changed", () => {
    const other = EnvironmentId.make("second-env");
    const otherGeneration = environmentCatalog.sessionGenerationAtom(
      other,
    ) as Atom.Writable<number>;
    appAtomRegistry.set(otherGeneration, 1);
    const config = { environment: { capabilities: { serverBrowser: true } } };
    appAtomRegistry.set(
      configs,
      new Map([
        [env, config],
        [other, config],
      ]),
    );
    stop = startBrowserProfileReporting();
    expect(fixture.send).toHaveBeenCalledTimes(2);
    appAtomRegistry.set(otherGeneration, 2);
    expect(fixture.send).toHaveBeenCalledTimes(3);
    expect(fixture.send).toHaveBeenLastCalledWith(
      appAtomRegistry,
      expect.anything(),
      expect.objectContaining({ environmentId: other }),
      expect.anything(),
    );
  });

  it("does not spin after failure; the next notification retries without a settings change", async () => {
    fixture.send.mockResolvedValueOnce({ _tag: "Failure" });
    stop = startBrowserProfileReporting();
    await Promise.resolve();
    expect(fixture.send).toHaveBeenCalledTimes(1);
    fixture.notify();
    expect(fixture.send).toHaveBeenCalledTimes(2);
    fixture.notify();
    expect(fixture.send).toHaveBeenCalledTimes(2);
  });

  it("does not let a superseded failure clear the new session's report", async () => {
    const first = Promise.withResolvers<{ _tag: "Failure" }>();
    fixture.send.mockReturnValueOnce(first.promise);
    stop = startBrowserProfileReporting();
    appAtomRegistry.set(generation, 2);
    fixture.notify();
    first.resolve({ _tag: "Failure" });
    await Promise.resolve();
    fixture.notify();
    expect(fixture.send).toHaveBeenCalledTimes(2);
  });

  it("does not send to a disabled or unauthorized target and resends when allowed again", () => {
    appAtomRegistry.set(grant, false);
    stop = startBrowserProfileReporting();
    expect(fixture.send).not.toHaveBeenCalled();
    appAtomRegistry.set(grant, true);
    fixture.notify();
    expect(fixture.send).toHaveBeenCalledTimes(1);
    setCapability(false);
    fixture.notify();
    expect(fixture.send).toHaveBeenCalledTimes(1);
    setCapability(true);
    fixture.notify();
    expect(fixture.send).toHaveBeenCalledTimes(2);
    appAtomRegistry.set(grant, false);
    fixture.notify();
    expect(fixture.send).toHaveBeenCalledTimes(2);
  });

  it("sends changed profile properties even when the default and frame rate stay unchanged", () => {
    stop = startBrowserProfileReporting();
    fixture.settings = {
      ...fixture.settings,
      browserProfiles: [{ id: "work", name: "Renamed", kind: "persistent" }],
    };
    fixture.notify();
    expect(fixture.send).toHaveBeenCalledTimes(2);
  });
});
