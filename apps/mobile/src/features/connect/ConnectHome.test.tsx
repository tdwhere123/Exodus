import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import * as Schema from "effect/Schema";
import * as Option from "effect/Option";
import { DomainProjectionStreamItem } from "@exodus/contracts/protocol/projection";
import { AuthOrchestrationReadScope } from "@exodus/contracts/access";
import {
  applyDomainProjectionStreamItem,
  emptyDomainProjectionState,
} from "@exodus/client-runtime/protocol/projection";
import { ConnectHome } from "./ConnectHome";

const fixture = vi.hoisted(() => ({
  command: vi.fn(),
  navigation: vi.fn(),
  subscribe: vi.fn(),
  thread: vi.fn(),
  id: vi.fn(),
  domain: {} as unknown,
  read: true,
  operate: true,
  connected: true,
  paired: true,
}));

type ViewProps = { readonly children: ReactNode; readonly testID?: string };
const container = document.createElement("section");
function View({ children, testID }: ViewProps) {
  return <div id={testID}>{children}</div>;
}
vi.mock("react-native", () => ({
  View,
  Text: View,
  ScrollView: View,
  Modal: View,
  ActivityIndicator: () => null,
  Keyboard: { dismiss: vi.fn() },
  Pressable: ({
    children,
    testID,
    onPress,
    disabled,
  }: ViewProps & { onPress: () => void; disabled: boolean }) => (
    <button id={testID} disabled={disabled} onClick={onPress}>
      {children}
    </button>
  ),
  TextInput: ({
    testID,
    value,
    editable,
    onChangeText,
  }: {
    testID: string;
    value: string;
    editable?: boolean;
    onChangeText: (value: string) => void;
  }) => (
    <textarea
      id={testID}
      value={value}
      readOnly={editable === false}
      onInput={(event) => onChangeText(event.currentTarget.value)}
    />
  ),
}));
vi.mock("react-native-safe-area-context", () => ({ SafeAreaView: View }));
vi.mock("react-native-keyboard-controller", () => ({ KeyboardAvoidingView: View }));
vi.mock("@react-navigation/native", () => ({
  useNavigation: () => ({ navigate: fixture.navigation }),
}));
vi.mock("@tabler/icons-react-native/IconArrowLeft", () => ({ default: View }));
vi.mock("@tabler/icons-react-native/IconMenu2", () => ({ default: View }));
vi.mock("@tabler/icons-react-native/IconDots", () => ({ default: View }));
vi.mock("@tabler/icons-react-native/IconUsers", () => ({ default: View }));
vi.mock("@tabler/icons-react-native/IconCheck", () => ({ default: View }));
vi.mock("@tabler/icons-react-native/IconX", () => ({ default: View }));
vi.mock("@tabler/icons-react-native/IconArrowUp", () => ({ default: View }));
vi.mock("@tabler/icons-react-native/IconDeviceDesktop", () => ({ default: View }));
vi.mock("@tabler/icons-react-native/IconPlus", () => ({ default: View }));
vi.mock("@tabler/icons-react-native/IconSettings", () => ({ default: View }));
vi.mock("@tabler/icons-react-native/IconPlayerStopFilled", () => ({ default: View }));
vi.mock("@tabler/icons-react-native/IconPlayerPlayFilled", () => ({ default: View }));
vi.mock("@tabler/icons-react-native/IconRefresh", () => ({ default: View }));
vi.mock("@legendapp/list/react-native", () => ({
  LegendList: ({
    testID,
    data,
    renderItem,
  }: {
    testID: string;
    data: { id: string }[];
    renderItem: (p: { item: unknown }) => ReactNode;
  }) => (
    <section id={testID}>
      {data.map((item) => (
        <div key={item.id}>{renderItem({ item })}</div>
      ))}
    </section>
  ),
}));
vi.mock("./ConnectStyle", () => ({
  useConnectStyle: () => ({ colors: {}, fontSize: 16 }),
  styles: {},
  Portrait: () => null,
  Notice: ({
    title,
    action,
    onPress,
  }: {
    title: string;
    action?: string;
    onPress?: () => void;
  }) => (
    <div>
      {title}
      {action && (
        <button id="action" onClick={onPress}>
          {action}
        </button>
      )}
    </div>
  ),
}));
vi.mock("../../native/NativeScrollViewMarker", () => ({ NativeScrollView: View }));
vi.mock("../../native/StackHeader", () => ({ NativeStackScreenOptions: () => null }));
vi.mock("../../lib/uuid", () => ({ uuidv4: fixture.id }));
vi.mock("../../state/entities", () => ({
  useProjects: () => [{ environmentId: "host", id: "scratch", isScratch: true }],
}));
vi.mock("../../state/threads", () => ({ useEnvironmentThread: fixture.thread }));
vi.mock("../../connection/runtime", () => ({ connectionAtomRuntime: {} }));
vi.mock("../../state/use-atom-command", () => ({ useAtomCommand: () => fixture.command }));
vi.mock("../../state/session", () => ({
  useEnvironmentScope: (_: unknown, scope: unknown) =>
    scope === AuthOrchestrationReadScope ? fixture.read : fixture.operate,
  useEnvironmentScopeDenied: () => !fixture.read,
}));
vi.mock("../../state/workspace", () => ({
  useConnectionsReady: () => true,
  useWorkspaceEnvironments: () =>
    fixture.paired
      ? [
          {
            environmentId: "host",
            environmentLabel: "Desk",
            isEnabled: true,
            connectionState: fixture.connected ? "connected" : "disconnected",
          },
        ]
      : [],
}));
vi.mock("../connection/useRetryEnvironment", () => ({ useRetryEnvironment: () => vi.fn() }));
vi.mock("@exodus/client-runtime/protocol/projection", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@exodus/client-runtime/protocol/projection")>()),
  getExodusEnvironmentStreams: () => ({ domainProjection: fixture.subscribe, dispatchCommand: {} }),
}));
vi.mock("@effect/atom-react", () => ({
  useAtomValue: (atom: unknown) =>
    atom === "projection" ? { _tag: "Success", value: fixture.domain } : { _tag: "Initial" },
}));

const time = "2026-12-13T00:00:00.000Z";
const model = { instanceId: "pi-1", model: "local/test", effort: "low" };
const roster = ["mira", "xi"];
const decodeItem = Schema.decodeUnknownSync(DomainProjectionStreamItem);
function snapshot(version = 4) {
  return applyDomainProjectionStreamItem(
    emptyDomainProjectionState,
    decodeItem({
      kind: "snapshot",
      page: 0,
      last: true,
      snapshot: {
        cursor: { streamId: "stream", sequence: version },
        bots: roster.map((botId) => ({
          botId,
          name: botId.toUpperCase(),
          avatar: null,
          identityColor: "sage",
          defaultModel: model,
          version: 1,
          createdAt: time,
          updatedAt: time,
          lifecycle: "active",
          isMain: botId === "mira",
          deletionBarrierAt: null,
        })),
        botReadiness: roster.map((botId) => ({ botId, status: "ready", model, reason: null })),
        grants: [],
        conversations: roster.map((botId) => ({
          conversationId: "main-" + botId,
          kind: "main",
          botId,
          version: 1,
          createdAt: time,
          updatedAt: time,
        })),
        bindings: [
          {
            bindingId: "binding",
            conversationId: "main-mira",
            botId: "mira",
            kind: "bot_main",
            generation: 1,
            projectId: "scratch",
            threadId: "bound",
            status: "valid",
            invalidationReason: null,
            version: 1,
            createdAt: time,
            updatedAt: time,
          },
        ],
        currentBindings: [
          {
            scope: { kind: "conversation", conversationId: "main-mira" },
            bindingId: "binding",
            version,
            updatedAt: time,
          },
        ],
        rooms: [
          {
            roomId: "reading",
            conversationId: "group",
            name: "Reading",
            coordinatorBotId: "mira",
            projectId: null,
            nextSeq: 1,
            revision: 1,
            createdAt: time,
            updatedAt: time,
          },
        ],
        roomMembers: roster.map((botId) => ({
          roomId: "reading",
          botId,
          status: "active",
          revision: 1,
          joinedAt: time,
          removedAt: null,
          updatedAt: time,
        })),
      },
    }),
  );
}
function thread(active = false, attached = false) {
  return {
    status: "live",
    error: Option.none(),
    data: Option.some({
      thread: { id: "bound" },
      runs: active ? [{ id: "run", status: "running", activeAttemptId: "attempt" }] : [],
      runtimeRequests: [],
      messages: [],
      visibleTurnItems: [
        { item: { type: "user_message", messageId: "question", text: "Hi" } },
        { item: { type: "reasoning", text: "not public" } },
        ...(attached
          ? [
              {
                item: {
                  type: "assistant_message",
                  messageId: "attached",
                  text: "",
                  attachments: [{}],
                },
              },
            ]
          : []),
        {
          item: {
            type: "assistant_message",
            messageId: "answer",
            text: "Hello",
            streaming: active,
          },
        },
      ],
    }),
  };
}
const accepted = { _tag: "Success", value: { outcome: { kind: "success" } } };
const rootOf = () => createRoot(container);
let root: ReturnType<typeof rootOf>;
const paint = async () => act(async () => root.render(<ConnectHome onWorkspace={vi.fn()} />));
const node = (id: string) => container.querySelector<HTMLElement>("#connect-" + id);
const input = () => container.querySelector<HTMLTextAreaElement>("#connect-composer")!;
const tap = async (id: string) => act(async () => node(id)!.click());
const type = async (text: string) =>
  act(async () => {
    input().value = text;
    input().dispatchEvent(new Event("input", { bubbles: true }));
  });
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  root = rootOf();
  fixture.command.mockReset().mockResolvedValue(accepted);
  fixture.thread
    .mockReset()
    .mockImplementation((_: unknown, id: string | null) =>
      id ? thread() : { status: "empty", data: Option.none(), error: Option.none() },
    );
  fixture.id.mockReset().mockReturnValueOnce("request-1").mockReturnValue("request-2");
  fixture.subscribe.mockReset().mockReturnValue("projection");
  fixture.domain = snapshot();
  fixture.read = fixture.operate = fixture.connected = fixture.paired = true;
});
afterEach(() => {
  act(() => root.unmount());
  vi.unstubAllGlobals();
});
it("pairs through the existing connection route, then opens the Host Main and sends only on tap", async () => {
  fixture.paired = false;
  await paint();
  await act(async () =>
    container
      .querySelector("button#action")!
      .dispatchEvent(new MouseEvent("click", { bubbles: true })),
  );
  expect(fixture.navigation).toHaveBeenCalledWith("ConnectionsNew");
  fixture.paired = true;
  await paint();
  expect(fixture.subscribe).toHaveBeenCalledWith({ environmentId: "host", input: {} });
  expect(fixture.thread).toHaveBeenCalledWith("host", "bound");
  expect(node("title")?.textContent).toBe("MIRA");
  expect(node("message-answer")?.textContent).toBe("Hello");
  expect(container.textContent).not.toContain("not public");
  await type("Hi from phone");
  expect(node("send")?.hasAttribute("disabled")).toBe(false);
  expect(fixture.command).not.toHaveBeenCalled();
  await tap("send");
  expect(fixture.command).toHaveBeenCalledWith({
    environmentId: "host",
    input: expect.objectContaining({
      requestId: "request-1",
      command: "main.send",
      expectedVersion: 4,
      payload: { botId: "mira", text: "Hi from phone" },
    }),
  });
  expect(input().value).toBe("");
});
it("never invents authority for a read-only or revoked pairing", async () => {
  fixture.operate = false;
  await paint();
  expect(node("message-answer")).not.toBeNull();
  expect(input()).toBeNull();
  fixture.read = false;
  await paint();
  expect(node("message-answer")).toBeNull();
  expect(node("title")?.textContent).not.toBe("MIRA");
  expect(fixture.command).not.toHaveBeenCalled();
});
it("keeps an unresolved send immutable, never replays on reconnect, and retries the same envelope", async () => {
  fixture.command.mockResolvedValueOnce({ _tag: "Failure" });
  await paint();
  await type("One delivery");
  await tap("send");
  expect(input().readOnly).toBe(true);
  fixture.connected = false;
  await paint();
  expect(input()).toBeNull();
  fixture.domain = snapshot(5);
  fixture.connected = true;
  await paint();
  expect(fixture.command).toHaveBeenCalledTimes(1);
  expect(input().value).toBe("One delivery");
  await tap("send");
  expect(fixture.command.mock.calls[1]).toEqual(fixture.command.mock.calls[0]);
  expect(fixture.id).toHaveBeenCalledTimes(1);
  expect(input().value).toBe("");
});
it("releases the draft lock if creating a request throws before dispatch", async () => {
  fixture.id
    .mockReset()
    .mockImplementationOnce(() => {
      throw new Error("randomness unavailable");
    })
    .mockReturnValue("request-2");
  await paint();
  await type("Keep the draft");
  await tap("send");
  expect(fixture.command).not.toHaveBeenCalled();
  expect(input().value).toBe("Keep the draft");
  expect(input().readOnly).toBe(false);
  await tap("send");
  expect(fixture.command).toHaveBeenCalledTimes(1);
  expect(input().value).toBe("");
});

it("retains the original envelope when dispatch throws synchronously", async () => {
  fixture.command.mockImplementationOnce(() => {
    throw new Error("dispatch did not return a receipt");
  });
  await paint();
  await type("Use the same request");
  await tap("send");
  expect(fixture.command).toHaveBeenCalledTimes(1);
  expect(input().readOnly).toBe(true);
  await tap("send");
  expect(fixture.command.mock.calls[1]).toEqual(fixture.command.mock.calls[0]);
  expect(fixture.id).toHaveBeenCalledTimes(1);
  expect(input().value).toBe("");
});

it("keeps rejected drafts local to the recipient and sends structured Room mentions", async () => {
  fixture.command.mockResolvedValueOnce({ _tag: "Success", value: { outcome: { kind: "error" } } });
  await paint();
  await type("Draft");
  await tap("send");
  expect(input().value).toBe("Draft");
  await tap("menu");
  await tap("room-reading");
  expect(input().value).toBe("");
  await tap("recipient-xi");
  await type("Read this");
  await tap("send");
  expect(fixture.command).toHaveBeenLastCalledWith({
    environmentId: "host",
    input: expect.objectContaining({
      command: "room.sendMessage",
      payload: { roomId: "reading", text: "Read this", mentions: [{ kind: "bot", botId: "xi" }] },
    }),
  });
  await tap("menu");
  await tap("main-mira");
  expect(input().value).toBe("Draft");
});
it("stops exactly the active Host attempt and leaves the draft intact", async () => {
  fixture.thread.mockReturnValue(thread(true));
  await paint();
  await type("Later");
  await tap("stop");
  expect(fixture.command).toHaveBeenCalledWith({
    environmentId: "host",
    input: expect.objectContaining({
      command: "main.stopRun",
      payload: { botId: "mira", runId: "run", expectedVersion: "attempt" },
    }),
  });
  expect(input().value).toBe("Later");
});

it("supports an unbound neighbor’s first turn without routing it to the previous thread", async () => {
  await paint();
  await tap("menu");
  await tap("main-xi");
  expect(node("title")?.textContent).toBe("XI");
  expect(node("message-answer")).toBeNull();
  expect(fixture.thread).toHaveBeenLastCalledWith("host", null);
  await type("First");
  await tap("send");
  expect(fixture.command).toHaveBeenCalledWith({
    environmentId: "host",
    input: expect.objectContaining({
      command: "main.send",
      expectedVersion: null,
      payload: { botId: "xi", text: "First" },
    }),
  });
});

it("accepts the streaming update in the same message and renders attachment-only rows", async () => {
  fixture.thread.mockReturnValue(thread(true, true));
  await paint();
  expect(node("message-attached")?.textContent).toContain("Attachment");
  expect(node("message-answer")?.textContent).toBe("Hello");
  const next = thread();
  const reply = Option.getOrThrow(next.data).visibleTurnItems.at(-1)!;
  reply.item.text = "Hello again";
  fixture.thread.mockReturnValue(next);
  await paint();
  expect(node("message-answer")?.textContent).toBe("Hello again");
  expect(container.querySelectorAll("#connect-message-answer")).toHaveLength(1);
  expect(node("stop")).toBeNull();
  expect(fixture.command).not.toHaveBeenCalled();
});

it("keeps an in-flight submit isolated across a switch and suppresses rapid duplicate taps", async () => {
  const pending = Promise.withResolvers<typeof accepted>();
  fixture.command.mockReturnValueOnce(pending.promise);
  await paint();
  await type("One");
  const send = node("send")!;
  await act(async () => {
    send.click();
    send.click();
  });
  expect(fixture.command).toHaveBeenCalledTimes(1);
  await tap("menu");
  await tap("main-xi");
  await type("Two");
  await act(async () => pending.resolve(accepted));
  expect(input().value).toBe("Two");
  await tap("menu");
  await tap("main-mira");
  expect(input().value).toBe("");
});

it("does not send against current data when the live thread is unavailable", async () => {
  fixture.thread.mockReturnValue({ ...thread(), status: "synchronizing" });
  await paint();
  await type("Later");
  await tap("send");
  expect(input().value).toBe("Later");
  expect(fixture.command).not.toHaveBeenCalled();
  expect(container.textContent).toContain("Syncing conversation");
});
