import {
  EMPTY_ENVIRONMENT_THREAD_STATE,
  type EnvironmentThreadState,
} from "@exodus/client-runtime/execution";
import {
  CommandId,
  EntityVersion,
  MessageId,
  NodeId,
  ProviderThreadId,
  ProviderTurnId,
  PositiveInt,
  RunAttemptId,
  RunId,
  type ThreadId,
} from "@exodus/contracts/protocol/identity";
import { ProjectionCursor } from "@exodus/contracts/protocol/projection";
import { ServerProvider } from "@exodus/contracts/host";
import * as Schema from "effect/Schema";
import { GTProvider } from "gt-react";
import {
  MobileModelPickerSheet,
  useMobileEffortOptions,
} from "~/mobile/screens/MobileModelPickerSheet";
import { currentBindingKey } from "@exodus/client-runtime/protocol/projection";
import type { CommandEnvelope } from "@exodus/contracts/protocol/command";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import {
  createInteractionTargetStore,
  defaultInteractionTargetStore as store,
} from "~/domains/interaction/target/interactionTargetStore";
import { MessageId as RoomMessageId } from "@exodus/contracts/conversation";
import { MobileDynamicComposer } from "~/mobile/components/MobileComposerChrome";
import { useMobileComposer } from "~/mobile/mobileComposer";
import { resolveMobileActiveConversation } from "~/mobile/mobileConversation";
import "~/mobile/mobileChrome.css";
import "~/mobile/mobileR10.css";
import { render } from "../render";
import { makeThreadProjectionFixture } from "../test-fixtures";
import {
  BOT_ADA,
  BOT_MIRA,
  CONV_ADA,
  CONV_ROOM,
  ENV_ID,
  makeDomainFixture,
  NOW,
  PROJECTS,
  PROVIDER_ID,
  ROOM_1,
  THREAD_ADA,
  THREAD_ROOM_ADA,
} from "./mobileConversation.fixture";

const upload = vi.hoisted(() => vi.fn());
vi.mock("~/domains/work/matter/MatterTimeline", async (original) => ({
  ...(await original<typeof import("~/domains/work/matter/MatterTimeline")>()),
  useMatterRead: () => ({
    error: null,
    isPending: false,
    isSuccess: true,
    data: {
      kind: "list",
      items: [
        { matterId: "a", title: "Survey", status: "active" },
        { matterId: "b", title: "Mapping", status: "ongoing" },
        { matterId: "c", title: "Dormant", status: "paused" },
      ],
    },
  }),
}));
vi.mock("~/domains/interaction/controls/attachments/uploadComposerAttachment", () => ({
  uploadComposerAttachment: upload,
}));
const { dispatch, threads } = vi.hoisted(() => ({
  dispatch: vi.fn(),
  threads: new Map<ThreadId, EnvironmentThreadState>(),
}));
vi.mock("~/environments/exodus", async (original) => ({
  ...(await original<typeof import("~/environments/exodus")>()),
  useExodusDispatchCommand: () => dispatch,
}));
vi.mock("~/environments/threads", async (original) => ({
  ...(await original<typeof import("~/environments/threads")>()),
  useQuietEnvironmentThreads: () => threads,
}));
const providerCatalog = vi.hoisted(() => ({
  phase: "ready" as "ready" | "unavailable" | "checking",
}));
const modelSlug = "anthropic/claude-sonnet-4.5";
const decodeProvider = Schema.decodeUnknownSync(ServerProvider);
const makeProvider = (instanceId: string, ready: boolean) =>
  decodeProvider({
    instanceId,
    driver: "pi",
    enabled: true,
    installed: true,
    version: "1.12.0",
    status: ready ? "ready" : "warning",
    auth: { status: ready ? "authenticated" : "unauthenticated" },
    checkedAt: NOW,
    models: [
      {
        slug: modelSlug,
        name: "Sonnet",
        isCustom: false,
        capabilities: {
          optionDescriptors: [
            {
              id: "thinking",
              label: "Thinking",
              type: "select",
              options: [
                { id: "medium", label: "Medium" },
                { id: "high", label: "High" },
              ],
            },
          ],
        },
      },
      { slug: "default", name: "Pi default", isCustom: false, capabilities: null },
      {
        slug: "image/generate",
        name: "Image only",
        isCustom: false,
        supportsTextGeneration: false,
        capabilities: null,
      },
    ],
    slashCommands: [],
    skills: [],
  });
vi.mock("~/environments/environments", async (original) => ({
  ...(await original<typeof import("~/environments/environments")>()),
  useEnvironmentProviders: () =>
    providerCatalog.phase === "checking"
      ? new Map()
      : new Map([
          [
            ENV_ID,
            [
              makeProvider(PROVIDER_ID, providerCatalog.phase === "ready"),
              makeProvider("another-provider", providerCatalog.phase === "ready"),
            ],
          ],
        ]),
}));

const runId = RunId.make("run-1");
const attempt = RunAttemptId.make("attempt-1");
function Composer({
  switched = false,
  room = true,
  paused = false,
  idle = false,
  online = true,
  owner = store,
  updated = false,
  showModelPicker = false,
  placeholder = "Draft",
  timelineOwnsThinking = false,
}: {
  switched?: boolean;
  owner?: typeof store;
  updated?: boolean;
  showModelPicker?: boolean;
  placeholder?: string;
  timelineOwnsThinking?: boolean;
  room?: boolean;
  paused?: boolean;
  idle?: boolean;
  online?: boolean;
}) {
  const threadId = room ? THREAD_ROOM_ADA : THREAD_ADA;
  const fixture = makeDomainFixture();
  const key = currentBindingKey({ kind: "conversation", conversationId: CONV_ADA });
  const pointer = fixture.currentBindings[key]!;
  const domainState = {
    ...fixture,
    currentBindings: {
      ...fixture.currentBindings,
      [key]: { ...pointer, version: EntityVersion.make(switched ? 9 : 8) },
    },
    bindings: {
      ...fixture.bindings,
      [pointer.bindingId]: {
        ...fixture.bindings[pointer.bindingId]!,
        matterId: switched ? "b" : "a",
      },
    },
    bots: {
      ...fixture.bots,
      [BOT_ADA]: {
        ...fixture.bots[BOT_ADA]!,
        version: EntityVersion.make(updated ? 4 : 3),
        defaultModel: {
          instanceId: PROVIDER_ID,
          model: modelSlug,
          effort: updated ? "high" : "medium",
        },
      },
    },
    cursor: ProjectionCursor.make({ streamId: "live", sequence: 1 }),
    executionRuns: idle
      ? {}
      : {
          [runId]: {
            version: 1,
            run: {
              id: runId,
              threadId,
              ordinal: 1,
              providerThreadId: null,
              userMessageId: MessageId.make("message"),
              activeAttemptId: paused ? null : attempt,
              status: paused ? ("queued" as const) : ("running" as const),
              requestedAt: DateTime.makeUnsafe(NOW),
              startedAt: null,
            },
          },
        },
  };
  const target = resolveMobileActiveConversation({
    domainState,
    activeBotId: BOT_ADA,
    activeRoomId: room ? ROOM_1 : null,
    projects: PROJECTS,
    pendingCards: [],
    runningTasks: [],
  });
  const {
    composer,
    controls,
    setComposerDraft,
    sendMessage,
    retryUnknownSend,
    dismissSendRecovery,
    selectEffort,
    models,
    modelCatalogStatus,
    defaultModelLabel,
    reasoningEffort,
    selectModel,
  } = useMobileComposer(
    {
      target,
      domainState,
      environmentId: ENV_ID,
      primaryEnvironmentId: null,
      online,
    },
    owner,
  );
  const { effortOptions, activeEffort } = useMobileEffortOptions(
    reasoningEffort,
    models.find((model) => model.isCurrent),
  );
  return (
    <div data-mobile-slot="root" data-exodus-shell="">
      {showModelPicker ? (
        <MobileModelPickerSheet
          models={models}
          catalogStatus={modelCatalogStatus}
          defaultModelLabel={defaultModelLabel}
          reasoningEffort={reasoningEffort}
          targetName="Ada"
          effortOptions={effortOptions}
          activeEffort={activeEffort}
          onCloseOverlay={() => {}}
          onSelectModel={selectModel}
          onSelectEffort={selectEffort}
        />
      ) : null}
      {!room &&
        models.map((model) => (
          <button
            type="button"
            key={model.providerId}
            aria-pressed={model.isCurrent}
            onClick={() => selectModel(model.id, model.providerId)}
          >
            {model.providerId}
          </button>
        ))}
      {!room && (
        <button type="button" onClick={() => selectEffort("high")}>
          High effort
        </button>
      )}
      <MobileDynamicComposer
        controls={controls}
        value={composer.draftText}
        placeholder={placeholder}
        roomCoordinatorHint={composer.roomCoordinatorHint}
        timelineOwnsThinking={timelineOwnsThinking}
        canSend={composer.canSend}
        onChange={setComposerDraft}
        onSend={sendMessage}
        sendPhase={composer.sendPhase}
        onRetryUnknown={retryUnknownSend}
        onDismissRecovery={dismissSendRecovery}
        canRetryUnknown={composer.canRetryUnknown}
      />
    </div>
  );
}

function liveThread(threadId: ThreadId, paused = false) {
  const fixture = makeThreadProjectionFixture();
  threads.set(threadId, {
    ...EMPTY_ENVIRONMENT_THREAD_STATE,
    status: "live",
    data: Option.some({
      ...fixture,
      providerTurns: paused
        ? []
        : [
            {
              id: ProviderTurnId.make("turn"),
              nodeId: NodeId.make("node"),
              providerThreadId: ProviderThreadId.make("provider"),
              runAttemptId: attempt,
              nativeTurnRef: null,
              ordinal: PositiveInt.make(1),
              status: "running",
              startedAt: DateTime.makeUnsafe(NOW),
              completedAt: null,
            },
          ],
      thread: {
        ...fixture.thread,
        id: threadId,
        queuePause: {
          version: PositiveInt.make(6),
          hold: paused
            ? {
                runId,
                reason: "user_stop",
                interruptCommandId: CommandId.make("stop"),
                steerClear: { status: "reconciled", messageIds: [] },
              }
            : null,
        },
      },
    }),
  });
}

async function composerSession() {
  await page.viewport(360, 640);
  store.setSession({
    environmentId: ENV_ID,
    localSubjectId: "mobile-composer-test",
    canSend: true,
  });
  upload.mockReset().mockRejectedValue(new Error("offline"));
  liveThread(THREAD_ADA);
  liveThread(THREAD_ROOM_ADA);
  dispatch.mockReset().mockImplementation(async (_environmentId, envelope: CommandEnvelope) => ({
    _tag: "Success",
    value: {
      receiptId: "mobile-receipt",
      command: envelope.command,
      requestId: envelope.requestId,
      acceptedAt: NOW,
      outcome: { kind: "success", value: { message: { messageId: "saved" }, deliveries: [] } },
    },
  }));
  return {
    [Symbol.dispose]() {
      store.clearDraft(CONV_ADA);
      store.clearDraft(CONV_ROOM);
      store.setExplicitTarget(null, "command");
      store.flushPersistence();
      store.setSession("unknown");
      threads.clear();
    },
  };
}

it("requires a new target for a stale Main draft and keeps it on conflict", async () => {
  using _session = await composerSession();
  await using screen = await render(<Composer room={false} />);
  const text = screen.getByRole("textbox");
  await text.fill("Check the lake");
  await screen.rerender(<Composer room={false} switched />);
  const send = screen.getByRole("button", { name: /发送消息|Send message/ });
  await expect.element(send).toBeDisabled();
  await screen.getByRole("button", { name: /Draft target changed|草稿目标已变/ }).click();
  await expect.element(page.getByText("Dormant")).not.toBeInTheDocument();
  await page.getByRole("menuitem", { name: /Next message to.*Survey|下一条发往.*Survey/ }).click();
  expect(dispatch).not.toHaveBeenCalled();
  dispatch.mockImplementationOnce(async (_, envelope) => ({
    _tag: "Success",
    value: {
      receiptId: "conflict",
      command: envelope.command,
      requestId: envelope.requestId,
      acceptedAt: NOW,
      outcome: { kind: "error", error: { _tag: "version_conflict" } },
    },
  }));
  await send.click();
  expect(dispatch.mock.calls[0]?.[1]).toMatchObject({
    command: "main.send",
    expectedVersion: 9,
    payload: { botId: BOT_ADA, matterId: "a", text: "Check the lake" },
  });
  await expect.element(text).toHaveValue("Check the lake");
});

it("keeps an active matter informational and sends the next message without a manual mode switch", async () => {
  using _session = await composerSession();
  await using screen = await render(<Composer room={false} />);
  await expect.element(screen.getByLabelText("Survey")).toBeVisible();
  expect(screen.container.querySelector('[data-slot="composer-current-matter"]')).not.toBeNull();
  expect(screen.container.querySelectorAll('[data-slot="menu-trigger"]')).toHaveLength(1);
  await expect.element(screen.getByRole("button", { name: "Add", exact: true })).toBeVisible();
  await screen.getByRole("textbox").fill("Continue here");
  expect(dispatch).not.toHaveBeenCalled();
  await screen.getByRole("button", { name: /发送消息|Send message/ }).click();
  expect(dispatch.mock.calls[0]?.[1]).toMatchObject({
    command: "main.send",
    expectedVersion: 8,
    payload: { botId: BOT_ADA, text: "Continue here" },
  });
  expect(dispatch.mock.calls[0]?.[1].payload).not.toHaveProperty("matterId");
});

it("does not reserve a queue strip for an idle Main", async () => {
  using _session = await composerSession();
  const idle = threads.get(THREAD_ADA)!;
  expect(Option.isSome(idle.data)).toBe(true);
  if (!Option.isSome(idle.data)) throw new Error("Expected a live thread");
  threads.set(THREAD_ADA, {
    ...idle,
    data: Option.some({ ...idle.data.value, providerTurns: [] }),
  });
  await using screen = await render(<Composer room={false} idle />);
  const queue = screen.container.querySelector<HTMLElement>('[data-mobile-part="queue-strip"]')!;
  expect(queue.querySelector('[data-mobile-part="queue-actions"]')).toBeNull();
  expect(getComputedStyle(queue).display).toBe("none");
  await expect.element(screen.getByRole("textbox")).toBeVisible();
});

it.each([true, false])(
  "stops the projected attempt even with a draft and hides stale controls offline (room %s)",
  async (room) => {
    using _session = await composerSession();
    await using screen = await render(<Composer room={room} />);
    await screen.getByRole("textbox").fill("Next question");
    const stop = screen.getByRole("button", { name: /Stop|停止/ });
    await expect.element(stop).toBeVisible();
    const queueStrip = screen.container.querySelector('[data-mobile-part="queue-strip"]')!;
    expect(getComputedStyle(queueStrip).backgroundColor).toBe("rgba(0, 0, 0, 0)");
    const actions = screen.container.querySelector('[data-mobile-part="queue-actions"]')!;
    const actionStyle = getComputedStyle(actions);
    expect(actionStyle.backgroundColor).toBe("rgba(0, 0, 0, 0)");
    expect(actionStyle.borderTopWidth).toBe("0px");
    expect(actionStyle.boxShadow).toBe("none");
    const activity = screen.container.querySelector('[data-slot="composer-activity"]')!;
    expect(activity.querySelector('[data-slot="thinking-dots"]')).not.toBeNull();
    expect(activity.querySelector('[data-slot="spinner"]')).toBeNull();
    const surface = screen.container.querySelector('[data-slot="composer-surface"]')!;
    expect(activity.getBoundingClientRect().bottom).toBeLessThanOrEqual(
      surface.getBoundingClientRect().top,
    );
    await stop.click();
    expect(dispatch).toHaveBeenCalledWith(
      ENV_ID,
      expect.objectContaining({
        command: room ? "room.stopMemberRun" : "main.stopRun",
        payload: expect.objectContaining({
          ...(room ? { roomId: ROOM_1 } : {}),
          botId: BOT_ADA,
          runId,
          expectedVersion: attempt,
        }),
      }),
    );
    await screen.rerender(<Composer room={room} online={false} />);
    await expect.element(stop).not.toBeInTheDocument();
    expect(screen.container.querySelector('[data-slot="composer-activity"]')).toBeNull();
  },
);

it("uses the observed hold version and does not resume or clear a queue by sending", async () => {
  using _session = await composerSession();
  liveThread(THREAD_ROOM_ADA, true);
  await using screen = await render(<Composer paused />);
  await screen.getByRole("textbox").fill("Next question");
  expect(
    screen.container
      .querySelector('[data-mobile-part="composer-send-btn"]')
      ?.hasAttribute("disabled"),
  ).toBe(true);
  await screen.getByRole("button", { name: /Resume|继续/ }).click();
  await screen.getByRole("button", { name: /Clear|清空/ }).click();
  for (const command of ["room.resumeMemberQueue", "room.clearMemberQueue"]) {
    expect(dispatch).toHaveBeenCalledWith(
      ENV_ID,
      expect.objectContaining({
        command,
        payload: expect.objectContaining({
          roomId: ROOM_1,
          botId: BOT_ADA,
          expectedPauseVersion: 6,
        }),
      }),
    );
  }
});

it.each([
  { room: false, width: 320 },
  { room: true, width: 390 },
  { room: true, width: 320 },
])(
  "keeps an empty Composer compact and grows only with real draft text ($room, $width)",
  async ({ room, width }) => {
    using _session = await composerSession();
    await page.viewport(width, 844);
    await using screen = await render(
      <Composer
        room={room}
        idle
        placeholder="Reply to a rather long conversation name that should never create another line of empty editor"
      />,
    );
    const surface = screen.container.querySelector<HTMLElement>('[data-slot="composer-surface"]')!;
    const editor = screen.getByRole("textbox");
    await expect.element(editor).toBeVisible();
    expect(editor.element().getAttribute("placeholder")).toBe("Message…");
    expect(editor.element().getAttribute("aria-label")).toContain("rather long conversation name");
    const initial = surface.getBoundingClientRect().height;
    expect(initial).toBeLessThanOrEqual(64);
    const send = screen.getByRole("button", { name: /Send message|发送/ });
    const inputBox = editor.element().getBoundingClientRect();
    const sendBox = send.element().getBoundingClientRect();
    expect(Math.abs(inputBox.bottom - sendBox.bottom)).toBeLessThanOrEqual(4);
    await editor.fill("One line");
    expect(surface.getBoundingClientRect().height).toBeLessThanOrEqual(64);
    await editor.fill("First line\nSecond line\nThird line");
    expect(surface.getBoundingClientRect().height).toBeGreaterThan(initial);
    await editor.fill("");
    expect(surface.getBoundingClientRect().height).toBeLessThanOrEqual(64);
    if (room) {
      const record = screen.getByRole("button", { name: /仅记录|Record only/ });
      expect(record.element().getBoundingClientRect().bottom).toBeLessThanOrEqual(
        surface.getBoundingClientRect().top,
      );
    }
  },
);

it("opens the single plus menu and uses the same native picker for images and files", async () => {
  using _session = await composerSession();
  await using screen = await render(<Composer room={false} idle />);
  const nativeInput = screen.container.querySelector<HTMLInputElement>('input[type="file"]')!;
  using click = vi.spyOn(nativeInput, "click").mockImplementation(() => {});
  const add = screen.getByRole("button", { name: "Add", exact: true });
  await add.click();
  await expect.element(screen.getByRole("menuitem", { name: "Upload image" })).toBeVisible();
  expect(click).not.toHaveBeenCalled();
  await screen.getByRole("menuitem", { name: "Upload image" }).click();
  expect(nativeInput.accept).toBe("image/*");
  expect(click).toHaveBeenCalledTimes(1);
  await add.click();
  await screen.getByRole("menuitem", { name: "Attach files" }).click();
  expect(nativeInput.accept).toBe("");
  expect(click).toHaveBeenCalledTimes(2);
});

it("does not duplicate the Main thinking marker when the reading lane owns it", async () => {
  using _session = await composerSession();
  await using screen = await render(<Composer room={false} timelineOwnsThinking />);
  await expect.element(screen.getByRole("button", { name: /Stop|停止/ })).toBeVisible();
  expect(screen.container.querySelector('[data-slot="composer-activity"]')).toBeNull();
});

it("keeps Room multi-selection on the draft and guards record-only in both directions", async () => {
  using _session = await composerSession();
  await using screen = await render(<Composer />);
  const picker = screen.getByRole("button", { name: /点名成员|Mention members/ });
  const record = screen.getByRole("button", { name: /仅记录|Record only/ });
  await picker.click();
  const ada = screen.getByRole("button", { name: /@Ada/ });
  const mira = screen.getByRole("button", { name: /@Mira/ });
  await ada.click();
  await mira.click();
  expect(store.getDraft(CONV_ROOM)?.roomRecipientBotIds).toEqual([BOT_ADA, BOT_MIRA]);
  await expect.element(record).toBeDisabled();
  await ada.click();
  await mira.click();
  await record.click();
  await expect.element(picker).toBeDisabled();
  await screen.getByRole("textbox").fill("Local note");
  await screen.getByRole("button", { name: /保存记录|Save note/ }).click();
  await expect.element(screen.getByRole("textbox")).toHaveValue("");
  expect(dispatch).toHaveBeenCalledWith(
    ENV_ID,
    expect.objectContaining({
      command: "room.sendMessage",
      payload: { roomId: ROOM_1, text: "Local note", recordOnly: true },
    }),
  );
});

it("stages a file on the captured target and removes its draft ref after an unavailable upload", async () => {
  using _session = await composerSession();
  await using screen = await render(<Composer />);
  await userEvent.upload(
    screen.container.querySelector<HTMLInputElement>('input[type="file"]')!,
    new File(["notes"], "notes.txt", { type: "text/plain" }),
  );
  const chip = screen.getByRole("button", { name: /Remove notes.txt|移除 notes.txt/ });
  await expect.element(chip).toBeVisible();
  const file = store.getDraft(CONV_ROOM)?.attachments[0];
  expect(file?.name).toBe("notes.txt");
  await expect.element(screen.getByRole("button", { name: /仅记录|Record only/ })).toBeDisabled();
  await chip.click();
  expect(store.getDraft(CONV_ROOM)?.attachments ?? []).toEqual([]);
  expect(store.getDraftAttachmentUploads().has(file!.id)).toBe(false);
  await expect.element(chip).not.toBeInTheDocument();
});

it.each([false, true])(
  "retries the retained mobile file in place without sending (room %s)",
  async (room) => {
    using _session = await composerSession();
    const conversation = room ? CONV_ROOM : CONV_ADA;
    const retryResult = Promise.withResolvers<string>();
    upload.mockRejectedValueOnce(new Error("interrupted")).mockReturnValueOnce(retryResult.promise);
    await using screen = await render(<Composer room={room} />);
    await screen.getByRole("textbox").fill("Keep this draft");
    await userEvent.upload(
      screen.container.querySelector<HTMLInputElement>('input[type="file"]')!,
      new File(["notes"], "notes.txt", { type: "text/plain" }),
    );
    const retry = screen.getByRole("button", { name: /Retry upload|重试上传/ });
    await expect.element(retry).toBeEnabled();
    const attachment = store.getDraft(conversation)!.attachments[0]!;
    const send = screen.getByRole("button", { name: /发送消息|Send message/ });
    await expect.element(send).toBeDisabled();
    await screen.rerender(<Composer room={room} online={false} />);
    await expect.element(retry).toBeDisabled();
    await screen.rerender(<Composer room={room} />);
    await retry.click();
    await expect.poll(() => upload.mock.calls.length).toBe(2);
    expect(upload.mock.calls[1]![0]).toBe(ENV_ID);
    expect(upload.mock.calls[1]![2]).toBe(upload.mock.calls[0]![2]);
    await expect.element(retry).not.toBeInTheDocument();
    await expect.element(send).toBeDisabled();
    retryResult.resolve("host-id");
    await expect.element(send).toBeEnabled();
    expect(store.getDraftAttachmentUploads().get(attachment.id)).toMatchObject({
      status: "uploaded",
      attachmentId: "host-id",
    });
    expect(store.getDraft(conversation)?.attachments).toEqual([attachment]);
    await expect.element(screen.getByRole("textbox")).toHaveValue("Keep this draft");
    expect(dispatch).not.toHaveBeenCalled();
  },
);

it("keeps retry and remove reachable for a failed second attachment on a narrow phone", async () => {
  using _session = await composerSession();
  for (const [id, name] of [
    ["first", "notes.txt"],
    ["second", "very-long-file-name-with-multiple-words.pdf"],
  ] as const) {
    store.addDraftAttachment(CONV_ADA, { id, name, mimeType: "text/plain", sizeBytes: 5 });
    const file = new File(["notes"], name);
    store.setDraftAttachmentUpload(
      CONV_ADA,
      id,
      id === "first"
        ? { status: "uploaded", attachmentId: id, environmentId: ENV_ID, file }
        : { status: "failed", file, reason: "upload" },
    );
  }
  await using screen = await render(<Composer room={false} />);
  const strip = screen.container.querySelector('[data-mobile-part~="attachments"]')!;
  expect(strip.scrollWidth).toBeLessThanOrEqual(strip.clientWidth);
  expect(strip.scrollHeight).toBeLessThanOrEqual(strip.clientHeight);
  const retry = screen.getByRole("button", { name: /Retry upload|重试上传/ });
  const remove = screen.getByRole("button", { name: /Remove very-long|移除 very-long/ });
  for (const button of [retry, remove]) {
    const rect = button.element().getBoundingClientRect();
    expect(rect.right).toBeLessThanOrEqual(window.innerWidth);
    expect(rect.height).toBeGreaterThanOrEqual(44);
  }
  await remove.click();
  expect(store.getDraft(CONV_ADA)?.attachments.map((file) => file.id)).toEqual(["first"]);
  expect(upload).not.toHaveBeenCalled();
});

it("only asks to reattach when the local file is missing", async () => {
  using _session = await composerSession();
  store.addDraftAttachment(CONV_ADA, {
    id: "lost",
    name: "missing.txt",
    sizeBytes: 5,
    mimeType: "text/plain",
  });
  await using screen = await render(<Composer room={false} />);
  await expect.element(screen.getByText(/Reattach file|请重新添加/)).toBeVisible();
  await expect
    .element(screen.getByRole("button", { name: /Retry upload|重试上传/ }))
    .not.toBeInTheDocument();
  expect(upload).not.toHaveBeenCalled();
});

it("shows a sending spinner above the mobile input, leaving the editor height unchanged", async () => {
  const view = (sending: boolean) => (
    <div data-mobile-slot="root" data-exodus-shell="">
      <MobileDynamicComposer
        value="Message"
        placeholder="Draft"
        sendPhase={sending ? "sending" : "idle"}
        onChange={() => {}}
        onSend={() => {}}
      />
    </div>
  );
  await using screen = await render(view(false));
  const surface = screen.container.querySelector('[data-slot="composer-surface"]')!;
  const height = surface.clientHeight;
  await screen.rerender(view(true));
  const spinner = screen.container.querySelector('[data-slot="spinner"]')!;
  expect(spinner.getBoundingClientRect().bottom).toBeLessThanOrEqual(
    surface.getBoundingClientRect().top,
  );
  expect(surface.clientHeight).toBe(height);
  expect(surface.querySelector('[data-slot="spinner"]')).toBeNull();
});

it("collapses an uncertain send without forgetting the original after remount and restart", async () => {
  using _session = await composerSession();
  dispatch.mockRejectedValueOnce(new Error("lost receipt"));
  await using screen = await render(<Composer room={false} />);
  await screen.getByRole("textbox").fill("Original");
  await screen.getByRole("button", { name: /发送消息|Send message/ }).click();
  await screen.getByRole("button", { name: /稍后|Later/ }).click();
  await expect
    .element(screen.getByRole("button", { name: /查看待核对消息|Review unconfirmed/ }))
    .toBeVisible();
  await expect.element(screen.getByRole("textbox")).toBeDisabled();
  const restarted = createInteractionTargetStore({ session: store.getSession()! });
  await screen.rerender(<Composer key="restart" room={false} owner={restarted} />);
  expect(dispatch).toHaveBeenCalledTimes(1);
  await screen.getByRole("button", { name: /核对并重试原消息|Check and retry original/ }).click();
  expect(dispatch.mock.calls[1]).toEqual(dispatch.mock.calls[0]);
  await expect.element(screen.getByRole("textbox")).toHaveValue("");
});

it("recovers a lost queue receipt with the frozen version when the pause no longer projects", async () => {
  using _session = await composerSession();
  liveThread(THREAD_ROOM_ADA, true);
  dispatch.mockRejectedValueOnce(new Error("lost queue receipt"));
  await using screen = await render(<Composer paused />);
  await screen.getByRole("button", { name: /Resume|继续/ }).click();
  await expect.element(screen.getByRole("button", { name: /Clear|清空/ })).toBeDisabled();
  const restarted = createInteractionTargetStore({ session: store.getSession()! });
  liveThread(THREAD_ROOM_ADA);
  await screen.rerender(<Composer key="restart" owner={restarted} />);
  await screen.getByRole("button", { name: /核对原操作|Check original action/ }).click();
  expect(dispatch.mock.calls[1]).toEqual(dispatch.mock.calls[0]);
  await expect
    .element(screen.getByRole("button", { name: /核对原操作|Check original action/ }))
    .not.toBeInTheDocument();
});

it("restores a record-only conflict, preserves the reply link and never routes to the coordinator", async () => {
  using _session = await composerSession();
  const messageId = RoomMessageId.make("original");
  store.setDraftText(CONV_ROOM, "Private note");
  store.setDraftRoomReply(CONV_ROOM, { messageId, botId: BOT_ADA });
  store.setDraftRoomRecordOnly(CONV_ROOM, true);
  const restarted = createInteractionTargetStore({ session: store.getSession()! });
  await using screen = await render(<Composer owner={restarted} />);
  const save = screen.getByRole("button", { name: /保存记录|Save note/ });
  await expect.element(save).toBeDisabled();
  await screen.getByRole("button", { name: /清除投递项|Remove delivery items/ }).click();
  await screen.rerender(<Composer key="other" owner={restarted} room={false} />);
  await screen.rerender(<Composer key="back" owner={restarted} />);
  await save.click();
  expect(dispatch).toHaveBeenCalledExactlyOnceWith(
    ENV_ID,
    expect.objectContaining({
      command: "room.sendMessage",
      payload: {
        roomId: ROOM_1,
        text: "Private note",
        recordOnly: true,
        replyToMessageId: messageId,
      },
    }),
  );
});

it("blocks Main until the accepted default model version projects", async () => {
  using _session = await composerSession();
  dispatch.mockImplementationOnce(async (_environmentId, envelope: CommandEnvelope) => ({
    _tag: "Success",
    value: {
      receiptId: "update",
      command: envelope.command,
      requestId: envelope.requestId,
      outcome: { kind: "success", value: { ...envelope.payload, version: 4 } },
    },
  }));
  await using screen = await render(<Composer room={false} />);
  const chrome = screen.container.querySelector('[data-mobile-slot="dynamic-composer"]')!;
  expect(chrome.textContent).not.toContain("Bot default");
  expect(chrome.textContent).not.toContain("No folder");
  expect(chrome.textContent).not.toContain(modelSlug);
  expect(chrome.querySelector('[data-mobile-part="queue-actions"]')).not.toBeNull();
  await screen.getByRole("textbox").fill("Next");
  await screen.getByRole("button", { name: "High effort" }).click();
  expect(dispatch).toHaveBeenCalledWith(
    ENV_ID,
    expect.objectContaining({
      command: "main.updateModel",
      expectedVersion: 3,
      payload: {
        botId: BOT_ADA,
        defaultModel: { instanceId: PROVIDER_ID, model: modelSlug, effort: "high" },
      },
    }),
  );
  const send = screen.getByRole("button", { name: /发送消息|Send message/ });
  await expect.element(send).toBeDisabled();
  await expect.element(screen.getByText(/Confirming Bot defaults|正在确认/)).toBeVisible();
  await screen.rerender(<Composer key="updated" room={false} updated showModelPicker />);
  await expect
    .element(screen.getByRole("radio", { name: /High|高/, exact: true }))
    .toHaveAttribute("aria-checked", "true");
  await expect
    .element(screen.getByText(/Confirming Bot defaults|正在确认/))
    .not.toBeInTheDocument();
  await expect.element(send).toBeEnabled();
});

it("distinguishes equal model names by provider and preserves the accepted value on rejection", async () => {
  using _session = await composerSession();
  dispatch.mockImplementationOnce(async (_environmentId, envelope: CommandEnvelope) => ({
    _tag: "Success",
    value: {
      receiptId: "rejected",
      command: envelope.command,
      requestId: envelope.requestId,
      outcome: { kind: "error", error: { _tag: "version_conflict" } },
    },
  }));
  await using screen = await render(<Composer room={false} />);
  const current = screen.getByRole("button", { name: PROVIDER_ID, exact: true });
  const alternate = screen.getByRole("button", { name: "another-provider" });
  await expect.element(current).toHaveAttribute("aria-pressed", "true");
  await expect.element(alternate).toHaveAttribute("aria-pressed", "false");
  await alternate.click();
  expect(dispatch).toHaveBeenCalledWith(
    ENV_ID,
    expect.objectContaining({
      command: "main.updateModel",
      expectedVersion: 3,
      payload: {
        botId: BOT_ADA,
        defaultModel: {
          instanceId: "another-provider",
          model: modelSlug,
          effort: "medium",
        },
      },
    }),
  );
  await expect.element(screen.getByText(/Change rejected|变更未受理/)).toBeVisible();
  await expect.element(current).toHaveAttribute("aria-pressed", "true");
  await expect.element(alternate).toHaveAttribute("aria-pressed", "false");
});

it("shows actual unavailable, checking, and recovered model catalogs without losing a draft", async () => {
  using _session = await composerSession();
  const ui = (showModelPicker = true) => (
    <GTProvider locale="en" translations={{ en: {} }}>
      <Composer room={false} showModelPicker={showModelPicker} />
    </GTProvider>
  );
  providerCatalog.phase = "unavailable";
  try {
    await using screen = await render(ui(false));
    const draft = screen.getByRole("textbox");
    await draft.fill("Keep this draft");
    const send = screen.getByRole("button", { name: "Send message" });
    await expect.element(send).toBeDisabled();
    await screen.rerender(ui());
    await expect
      .element(
        screen.getByText(
          "No models are available. Configure a provider on desktop or switch to a configured host.",
        ),
      )
      .toBeVisible();
    expect(screen.container.querySelector('[data-mobile-part="model-option"]')).toBeNull();
    expect(screen.container.querySelector('[role="radiogroup"]')).toBeNull();
    expect(screen.container.textContent).not.toContain("Pi default");
    providerCatalog.phase = "checking";
    await screen.rerender(ui());
    await expect.element(screen.getByText("Checking model availability…").first()).toBeVisible();
    providerCatalog.phase = "ready";
    await screen.rerender(ui());
    await expect
      .poll(() => screen.container.querySelectorAll('[data-mobile-part="model-option"]').length)
      .toBe(2);
    const options = screen.getByRole("radiogroup", { name: "Reasoning effort" });
    await expect.element(options.getByRole("radio", { name: "High" })).toBeEnabled();
    expect(screen.container.textContent).not.toContain("Image only");
    expect(screen.container.textContent).not.toContain("Pi default");
    await screen.rerender(ui(false));
    await expect.element(draft).toHaveValue("Keep this draft");
    await expect.element(send).toBeEnabled();
    expect(dispatch).not.toHaveBeenCalled();
  } finally {
    providerCatalog.phase = "ready";
  }
});
