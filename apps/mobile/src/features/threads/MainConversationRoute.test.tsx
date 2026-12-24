import { RegistryContext, useAtomValue as mockedUseAtomValue } from "@effect/atom-react";
import type { MainHeldQueueDisposition } from "@exodus/contracts/conversation";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";
import * as Option from "effect/Option";
import { act, useSyncExternalStore, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

type Frozen = {
  requestId: string;
  expectedVersion: number | null;
  heldQueueDisposition?: MainHeldQueueDisposition;
};
type Draft = { text: string; mainSend?: Frozen };
type ThreadView = {
  status: string;
  queuePause?: { version: number; hold: unknown };
  held: number;
};

const h = vi.hoisted(() => ({
  drafts: new Map<string, Draft>(),
  listeners: new Set<() => void>(),
  calls: { claim: 0, flush: 0 },
  ids: 0,
  dispatched: [] as Array<{ requestId: string; payload: Record<string, unknown> }>,
  reply: null as null | (() => unknown),
  projection: null as unknown,
  thread: null as unknown,
  session: null as unknown,
  verified: null as unknown,
  transport: null as unknown,
  bindingThread: "thread-main",
}));

const notify = () => h.listeners.forEach((listener) => listener());
const draftOf = (key: string): Draft => h.drafts.get(key) ?? { text: "" };
const setDraft = (key: string, draft: Draft) => {
  h.drafts.set(key, draft);
  notify();
};

vi.mock("react-native", () => ({
  Platform: { OS: "ios" },
  View: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  TextInput: (props: {
    accessibilityLabel: string;
    value: string;
    editable?: boolean;
    onChangeText: (value: string) => void;
  }) => (
    <input
      aria-label={props.accessibilityLabel}
      value={props.value}
      disabled={props.editable === false}
      onChange={(event) => props.onChangeText(event.target.value)}
    />
  ),
  KeyboardAvoidingView: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
}));
vi.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
vi.mock("@legendapp/list/react-native", () => ({ LegendList: () => null }));
vi.mock("../../native/NativeScrollViewMarker", () => ({ NativeScrollView: () => null }));
vi.mock("../../components/ui/AppText", () => ({
  AppText: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
}));
vi.mock("../../components/ui/Button", () => ({
  Button: (props: {
    label: string;
    disabled?: boolean;
    loading?: boolean;
    onPress: () => void;
  }) => (
    <button disabled={Boolean(props.disabled || props.loading)} onClick={props.onPress}>
      {props.label}
    </button>
  ),
}));
vi.mock("../../lib/uuid", () => ({ uuidv4: () => "request-" + ++h.ids }));
vi.mock("../../connection/runtime", () => ({ connectionAtomRuntime: {} }));
vi.mock("@exodus/client-runtime/protocol/projection", async () => {
  const { Atom } = await import("effect/reactivity");
  const projection = Atom.make(null as unknown).pipe(Atom.keepAlive);
  h.projection = projection;
  return {
    getExodusEnvironmentStreams: () => ({
      domainProjection: () => projection,
      dispatchCommand: {},
    }),
  };
});
vi.mock("@exodus/client-runtime/bot", () => ({
  selectMainBot: () => ({ botId: "bot-main", name: "Main Bot" }),
}));
vi.mock("@exodus/client-runtime/conversation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@exodus/client-runtime/conversation")>()),
  selectMainSendEligibility: () => ({
    eligible: true,
    botId: "bot-main",
    projectId: null,
    modelReadiness: null,
    binding: { status: "valid", threadId: h.bindingThread, version: 4 },
  }),
}));
vi.mock("../../state/session", async () => {
  const { Atom } = await import("effect/reactivity");
  const session = Atom.make(null as unknown).pipe(Atom.keepAlive);
  const verified = Atom.make(null as unknown).pipe(Atom.keepAlive);
  const transport = Atom.make(null as unknown).pipe(Atom.keepAlive);
  h.session = session;
  h.verified = verified;
  h.transport = transport;
  return {
    environmentSession: {
      sessionStateAtom: () => session,
      verifiedSessionAtom: () => verified,
      transportSessionAtom: () => transport,
    },
    sessionHasScope: () => true,
    useEnvironmentScope: () => true,
  };
});
vi.mock("../../state/threads", async () => {
  const { Atom } = await import("effect/reactivity");
  const thread = Atom.family((_key: string) => Atom.make(null as unknown).pipe(Atom.keepAlive));
  h.thread = thread;
  return {
    environmentThreads: {
      stateAtom: (_environmentId: string, threadId: string) => thread(threadId),
    },
    useEnvironmentThread: (_environmentId: string, threadId: string | null) => {
      const state = mockedUseAtomValue(
        thread(threadId ?? "none") as Atom.Atom<AsyncResult.AsyncResult<unknown>>,
      );
      return AsyncResult.getOrElse(state, () => ({ status: "empty", data: Option.none() }));
    },
  };
});
vi.mock("../../state/use-atom-command", () => ({
  useAtomCommand: () => async (value: { input: Record<string, unknown> }) => {
    const { maySend: _, ...envelope } = value.input;
    h.dispatched.push({
      requestId: envelope.requestId as string,
      payload: envelope.payload as Record<string, unknown>,
    });
    return h.reply!();
  },
}));
vi.mock("../../state/use-composer-drafts", async () => {
  const { Atom } = await import("effect/reactivity");
  const subscribe = (listener: () => void) => {
    h.listeners.add(listener);
    return () => h.listeners.delete(listener);
  };
  return {
    composerDraftsLoadedAtom: Atom.make(true),
    useComposerDraft: (key: string) =>
      useSyncExternalStore(
        subscribe,
        () => draftOf(key),
        () => draftOf(key),
      ),
    getComposerDraftSnapshot: (key: string) => draftOf(key),
    setComposerDraftText: (key: string, text: string) => {
      const current = draftOf(key);
      if (current.mainSend !== undefined) return;
      setDraft(key, { ...current, text });
    },
    claimMainSend: (key: string, next: Frozen) => {
      h.calls.claim += 1;
      const current = draftOf(key);
      const attempt = current.mainSend ?? next;
      if (current.mainSend === undefined) setDraft(key, { ...current, mainSend: attempt });
      return { text: current.text, ...attempt };
    },
    flushComposerDrafts: async () => {
      h.calls.flush += 1;
    },
    settleMainSend: (key: string, requestId: string, accepted: boolean) => {
      const current = draftOf(key);
      if (current.mainSend?.requestId !== requestId) return;
      setDraft(key, accepted ? { text: "" } : { text: current.text });
    },
  };
});

import { MainConversationRoute } from "./MainConversationRoute";
vi.mock("../../state/atom-registry", () => ({
  get appAtomRegistry() {
    return registry;
  },
}));

const environmentId = "env-main";
const draftKey = environmentId + ":main:" + JSON.stringify(["subject-1", "bot-main"]);

const setAtom = (atom: unknown, value: unknown) =>
  registry.set(atom as Atom.Writable<unknown>, value);

const threadAtom = (id = "thread-main") => (h.thread as (key: string) => unknown)(id);

function setThread(view: ThreadView, id = "thread-main") {
  setAtom(
    threadAtom(id),
    AsyncResult.success({
      status: view.status,
      data:
        view.status === "live" || view.status === "cached"
          ? Option.some({
              messages: [],
              runs: Array.from({ length: view.held }, () => ({ status: "queued" })),
              thread: view.queuePause === undefined ? {} : { queuePause: view.queuePause },
            })
          : Option.none(),
    }),
  );
}
const pausedThread = (version: number, held: number): ThreadView => ({
  status: "live",
  queuePause: { version, hold: { reason: "user_stop" } },
  held,
});

let registry: AtomRegistry.AtomRegistry;
let root: Root;
let container: HTMLDivElement;

const button = (label: string) =>
  [...container.querySelectorAll("button")].find((entry) => entry.textContent === label);
const input = () => container.querySelector("input")!;
const click = async (label: string) => {
  const target = button(label);
  expect(target, label).toBeDefined();
  await act(async () => {
    target!.click();
  });
};
const cardText = () => container.textContent ?? "";

beforeEach(async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  h.drafts.clear();
  h.calls = { claim: 0, flush: 0 };
  h.ids = 0;
  h.dispatched = [];
  h.bindingThread = "thread-main";
  h.reply = () => AsyncResult.success({ outcome: { kind: "success" } });
  registry = AtomRegistry.make();
  const proof = {
    authenticated: true,
    localSubjectId: "subject-1",
    scopes: ["orchestration:read", "orchestration:operate"],
  };
  setAtom(h.session, AsyncResult.success(proof));
  setAtom(h.verified, proof);
  setAtom(h.transport, AsyncResult.success(Option.some({})));
  setAtom(h.projection, AsyncResult.success({}));
  setThread({ status: "live", held: 0 });
  setDraft(draftKey, { text: "hello main" });
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () =>
    root.render(
      <RegistryContext value={registry}>
        <MainConversationRoute
          route={{ key: "main", name: "Main", params: { environmentId } } as never}
        />
      </RegistryContext>,
    ),
  );
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  registry.dispose();
});

describe("MainConversationRoute paused queue", () => {
  it("shows the choice card without locking the draft, and Cancel keeps it editable", async () => {
    await act(async () => setThread(pausedThread(2, 2)));
    await click("Send");

    expect(cardText()).toContain("The queue is paused (2 held).");
    expect(h.dispatched).toEqual([]);
    expect(h.calls).toEqual({ claim: 0, flush: 0 });
    expect(draftOf(draftKey)).toEqual({ text: "hello main" });
    expect(input().disabled).toBe(false);
    expect(button("Send")!.disabled).toBe(true);

    await click("Cancel");
    expect(cardText()).not.toContain("The queue is paused");
    expect(button("Cancel")).toBeUndefined();
    expect(input().disabled).toBe(false);
    expect(button("Send")!.disabled).toBe(false);
    expect(draftOf(draftKey)).toEqual({ text: "hello main" });
  });

  it("refreshes the held count on the card when it changes within the same pause version", async () => {
    await act(async () => setThread(pausedThread(2, 2)));
    await click("Send");
    expect(cardText()).toContain("(2 held)");
    await act(async () => setThread(pausedThread(2, 5)));
    expect(cardText()).toContain("(5 held)");
  });

  it("sends resume_then_send with the card's pause version when Resume is chosen", async () => {
    await act(async () => setThread(pausedThread(3, 1)));
    await click("Send");
    await click("Resume queue and send");
    expect(h.dispatched).toHaveLength(1);
    expect(h.dispatched[0]!.payload.heldQueueDisposition).toEqual({
      action: "resume_then_send",
      expectedPauseVersion: 3,
    });
    expect(cardText()).not.toContain("The queue is paused");
  });

  it("sends clear_and_send with the card's pause version only when Clear is chosen", async () => {
    await act(async () => setThread(pausedThread(4, 1)));
    await click("Send");
    expect(h.dispatched).toEqual([]);
    await click("Clear queue and send");
    expect(h.dispatched.map((entry) => entry.payload.heldQueueDisposition)).toEqual([
      { action: "clear_and_send", expectedPauseVersion: 4 },
    ]);
  });

  it("waits for the projection when the Host refuses for a pause it does not show yet", async () => {
    await act(async () => setThread({ status: "cached", held: 0 }));
    h.reply = () =>
      AsyncResult.success({
        outcome: { kind: "error", error: { _tag: "configuration_unavailable" } },
      });
    await click("Send");
    expect(cardText()).toContain("Waiting for the latest queue state");
    expect(cardText()).not.toContain("did not accept");
    expect(button("Send")!.disabled).toBe(true);

    h.reply = () => AsyncResult.success({ outcome: { kind: "success" } });
    await act(async () => setThread(pausedThread(7, 3)));
    expect(cardText()).toContain("The paused queue changed (3 held).");
    await click("Resume queue and send");
    expect(h.dispatched[1]!.payload.heldQueueDisposition).toEqual({
      action: "resume_then_send",
      expectedPauseVersion: 7,
    });
  });

  it("re-reads the queue from the latest binding when the Host refuses", async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    h.reply = () =>
      gate.then(() =>
        AsyncResult.success({
          outcome: { kind: "error", error: { _tag: "configuration_unavailable" } },
        }),
      );
    await click("Send");
    expect(h.dispatched).toHaveLength(1);
    // The Main binding moves to another thread while the request is in flight.
    await act(async () => {
      h.bindingThread = "thread-next";
      // The thread the send started on now shows a pause; the new binding's thread does not.
      setThread(pausedThread(5, 2), "thread-main");
      setThread({ status: "cached", held: 0 }, "thread-next");
      setAtom(h.projection, AsyncResult.success({ revision: 1 }));
    });
    await act(async () => {
      release();
      await gate;
    });
    expect(cardText()).toContain("Waiting for the latest queue state");
    expect(cardText()).not.toContain("held)");
    expect(button("Resume queue and send")).toBeUndefined();
  });

  it("closes the waiting state on Cancel and keeps the draft editable", async () => {
    await act(async () => setThread({ status: "cached", held: 0 }));
    h.reply = () =>
      AsyncResult.success({
        outcome: { kind: "error", error: { _tag: "configuration_unavailable" } },
      });
    await click("Send");
    expect(cardText()).toContain("Waiting for the latest queue state");
    expect(button("Send")!.disabled).toBe(true);
    await click("Cancel");
    expect(cardText()).not.toContain("Waiting for the latest queue state");
    expect(button("Cancel")).toBeUndefined();
    expect(input().disabled).toBe(false);
    expect(button("Send")!.disabled).toBe(false);
    expect(draftOf(draftKey)).toEqual({ text: "hello main" });
  });

  it("stops waiting and reports the refusal when the queue becomes unbound", async () => {
    await act(async () => setThread({ status: "cached", held: 0 }));
    h.reply = () =>
      AsyncResult.success({ outcome: { kind: "error", error: { _tag: "version_conflict" } } });
    await click("Send");
    expect(cardText()).toContain("Waiting for the latest queue state");
    await act(async () => setThread({ status: "deleted", held: 0 }));
    expect(cardText()).not.toContain("Waiting for the latest queue state");
    expect(cardText()).toContain("The Host did not accept this message.");
    expect(button("Cancel")).toBeUndefined();
    expect(input().disabled).toBe(false);
    expect(draftOf(draftKey)).toEqual({ text: "hello main" });
  });

  it("does not wait when the Host refuses and the live projection shows no pause", async () => {
    for (const tag of ["version_conflict", "configuration_unavailable"]) {
      h.reply = () => AsyncResult.success({ outcome: { kind: "error", error: { _tag: tag } } });
      await click("Send");
      expect(cardText()).not.toContain("Waiting for the latest queue state");
      expect(cardText()).toContain("The Host did not accept this message.");
      expect(button("Send")!.disabled).toBe(false);
    }
    expect(draftOf(draftKey)).toEqual({ text: "hello main" });
  });

  it("stops waiting when the projection becomes live and still shows no pause", async () => {
    await act(async () => setThread({ status: "cached", held: 0 }));
    h.reply = () =>
      AsyncResult.success({ outcome: { kind: "error", error: { _tag: "version_conflict" } } });
    await click("Send");
    expect(cardText()).toContain("Waiting for the latest queue state");
    await act(async () => setThread({ status: "live", held: 0 }));
    expect(cardText()).not.toContain("Waiting for the latest queue state");
    expect(cardText()).toContain("The Host did not accept this message.");
    expect(button("Send")!.disabled).toBe(false);
    expect(draftOf(draftKey)).toEqual({ text: "hello main" });
  });

  it("releases a legacy unconfirmed request on a request conflict and asks again", async () => {
    await act(async () => setThread(pausedThread(4, 2)));
    await act(async () =>
      setDraft(draftKey, {
        text: "hello main",
        mainSend: { requestId: "legacy-1", expectedVersion: 4 },
      }),
    );
    h.reply = () =>
      AsyncResult.success({ outcome: { kind: "error", error: { _tag: "request_conflict" } } });
    await click("Retry");
    expect(h.dispatched[0]!.requestId).toBe("legacy-1");
    expect(draftOf(draftKey)).toEqual({ text: "hello main" });
    expect(cardText()).toContain("The paused queue changed (2 held).");
    h.reply = () => AsyncResult.success({ outcome: { kind: "success" } });
    await click("Resume queue and send");
    expect(h.dispatched[1]!.requestId).not.toBe("legacy-1");
    expect(h.dispatched[1]!.payload.heldQueueDisposition).toEqual({
      action: "resume_then_send",
      expectedPauseVersion: 4,
    });
  });

  it("replays an unconfirmed paused send with its frozen disposition", async () => {
    await act(async () => setThread(pausedThread(2, 1)));
    await click("Send");
    const { Cause } = await import("effect");
    h.reply = () => AsyncResult.failure(Cause.fail(new Error("socket closed")));
    await click("Resume queue and send");
    expect(draftOf(draftKey).mainSend?.heldQueueDisposition).toEqual({
      action: "resume_then_send",
      expectedPauseVersion: 2,
    });
    expect(button("Retry")).toBeDefined();
    expect(button("Retry")!.disabled).toBe(false);
    expect(button("Resume queue and send")).toBeUndefined();
    expect(button("Clear queue and send")).toBeUndefined();
    h.reply = () => AsyncResult.success({ outcome: { kind: "success" } });
    await click("Retry");
    expect(h.dispatched).toHaveLength(2);
    expect(h.dispatched[1]).toEqual(h.dispatched[0]);
  });
});
