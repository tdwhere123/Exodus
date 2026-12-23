import { ConversationId, EnvironmentId } from "@exodus/contracts/protocol/identity";
import type { Atom } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";

vi.mock("~/environments/primaryEnvironment", async () => {
  const { Atom } = await import("effect/reactivity");
  return { primaryEnvironmentIdAtom: Atom.make(null) };
});
vi.mock("~/connection/catalog", async () => {
  const { Atom } = await import("effect/reactivity");
  return { environmentCatalog: { stateAtom: Atom.family(() => Atom.make({ _tag: "Initial" })) } };
});
vi.mock("~/environments/access", async () => {
  const { Atom } = await import("effect/reactivity");
  return { environmentSession: { verifiedSessionAtom: Atom.family(() => Atom.make(null)) } };
});

import { environmentCatalog } from "~/connection/catalog";
import { environmentSession } from "~/environments/access";
import { primaryEnvironmentIdAtom } from "~/environments/primaryEnvironment";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { startInteractionSession } from "~/routes/-coordinators/interactionSession";
import { defaultInteractionTargetStore as store } from "~/domains/interaction/target/interactionTargetStore";

it("waits for local authentication and isolates the draft on revocation and host replacement", () => {
  const host = EnvironmentId.make("local");
  const conversation = ConversationId.make("main");
  const primary = primaryEnvironmentIdAtom as Atom.Writable<EnvironmentId | null>;
  const connection = environmentCatalog.stateAtom(host) as unknown as Atom.Writable<unknown>;
  const verified = environmentSession.verifiedSessionAtom(
    host,
  ) as unknown as Atom.Writable<unknown>;
  const session = { authenticated: true, permissions: ["orchestration:operate"] };
  const stop = startInteractionSession();
  try {
    appAtomRegistry.set(primary, host);
    appAtomRegistry.set(connection, { _tag: "Success", value: { phase: "connected" } });
    appAtomRegistry.set(verified, session);
    expect(store.canSend(host)).toBe(false);
    appAtomRegistry.set(verified, { ...session, localSubjectId: "owner" });
    expect(store.canSend(host)).toBe(true);
    store.setDraftText(conversation, "local note");
    appAtomRegistry.set(connection, {
      _tag: "Success",
      value: { phase: "blocked", lastFailure: { reason: "authentication" } },
    });
    expect(store.getSession()).toBe("unauthenticated");
    expect(store.getDraft(conversation)).toBeUndefined();
    appAtomRegistry.set(verified, null);
    appAtomRegistry.set(connection, { _tag: "Success", value: { phase: "connected" } });
    expect(store.getDraft(conversation)).toBeUndefined();
    appAtomRegistry.set(verified, {
      ...session,
      localSubjectId: "owner",
      permissions: ["orchestration:read"],
    });
    expect(store.canSend(host)).toBe(false);
    expect(store.getDraft(conversation)?.text).toBe("local note");
    appAtomRegistry.set(primary, EnvironmentId.make("remote"));
    expect(store.getDraft(conversation)).toBeUndefined();
  } finally {
    stop();
    store.setSession("unknown");
  }
});

it("keeps the draft owner while the connection is down and drops it on revocation (E35)", () => {
  const host = EnvironmentId.make("local");
  const conversation = ConversationId.make("main");
  const primary = primaryEnvironmentIdAtom as Atom.Writable<EnvironmentId | null>;
  const connection = environmentCatalog.stateAtom(host) as unknown as Atom.Writable<unknown>;
  const verified = environmentSession.verifiedSessionAtom(
    host,
  ) as unknown as Atom.Writable<unknown>;
  const stop = startInteractionSession();
  try {
    appAtomRegistry.set(primary, host);
    appAtomRegistry.set(connection, { _tag: "Success", value: { phase: "connected" } });
    appAtomRegistry.set(verified, {
      authenticated: true,
      localSubjectId: "owner",
      permissions: ["orchestration:operate"],
    });
    store.setDraftText(conversation, "offline draft");
    appAtomRegistry.set(verified, null);
    appAtomRegistry.set(connection, {
      _tag: "Success",
      value: { phase: "offline", lastFailure: null },
    });
    expect(store.getSession()).toMatchObject({ localSubjectId: "owner" });
    expect(store.getDraft(conversation)?.text).toBe("offline draft");
    appAtomRegistry.set(connection, {
      _tag: "Success",
      value: { phase: "blocked", lastFailure: { reason: "authentication" } },
    });
    expect(store.getSession()).toBe("unauthenticated");
  } finally {
    stop();
    store.setSession("unknown");
  }
});
