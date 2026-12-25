import {
  EMPTY_ENVIRONMENT_THREAD_STATE,
  type EnvironmentThreadState,
} from "@exodus/client-runtime/execution";
import {
  CommandId,
  MessageId,
  PositiveInt,
  RunAttemptId,
  RunId,
  type ThreadId,
} from "@exodus/contracts/protocol/identity";
import { ProjectionCursor } from "@exodus/contracts/protocol/projection";
import type { CommandEnvelope } from "@exodus/contracts/protocol/command";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { defaultInteractionTargetStore as store } from "~/domains/interaction/target/interactionTargetStore";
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
  ROOM_1,
  THREAD_ADA,
  THREAD_ROOM_ADA,
} from "./mobileConversation.fixture";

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

const runId = RunId.make("run-1");
const attempt = RunAttemptId.make("attempt-1");
function Composer({
  room = true,
  paused = false,
  online = true,
}: {
  room?: boolean;
  paused?: boolean;
  online?: boolean;
}) {
  const threadId = room ? THREAD_ROOM_ADA : THREAD_ADA;
  const domainState = {
    ...makeDomainFixture(),
    cursor: ProjectionCursor.make({ streamId: "live", sequence: 1 }),
    executionRuns: {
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
  const { composer, controls, setComposerDraft, sendMessage } = useMobileComposer({
    target,
    domainState,
    environmentId: ENV_ID,
    primaryEnvironmentId: ENV_ID,
    online,
  });
  return (
    <div data-mobile-slot="root" data-exodus-shell="">
      <MobileDynamicComposer
        controls={controls}
        value={composer.draftText}
        placeholder="Draft"
        canSend={composer.canSend}
        onChange={setComposerDraft}
        onSend={sendMessage}
        sendPhase={composer.sendPhase}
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

it.each([true, false])(
  "stops the projected attempt even with a draft and hides stale controls offline (room %s)",
  async (room) => {
    using _session = await composerSession();
    await using screen = await render(<Composer room={room} />);
    await screen.getByRole("textbox").fill("Next question");
    const stop = screen.getByRole("button", { name: /Stop|停止/ });
    await expect.element(stop).toBeVisible();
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
  const chip = screen.getByRole("button", { name: /notes.txt/ });
  await expect.element(chip).toBeVisible();
  const file = store.getDraft(CONV_ROOM)?.attachments[0];
  expect(file?.name).toBe("notes.txt");
  await expect.element(screen.getByRole("button", { name: /仅记录|Record only/ })).toBeDisabled();
  await chip.click();
  expect(store.getDraft(CONV_ROOM)?.attachments ?? []).toEqual([]);
  expect(store.getDraftAttachmentUploads().has(file!.id)).toBe(false);
  await expect.element(chip).not.toBeInTheDocument();
});
