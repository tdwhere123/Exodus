import { RequestId, EnvironmentId, RunId } from "@exodus/contracts/protocol/identity";
import type { ExecutionRun } from "@exodus/contracts/execution";
import { GTProvider } from "gt-react";
import * as DateTime from "effect/DateTime";
import { expect, it, vi } from "vite-plus/test";
import { act, render } from "../../../render";
import { resolveExodusThemeAttributes } from "~/ui/theme";
import { applyReducedMotionPreference } from "~/appearance/themeRuntime";
import {
  projectedNeighborReaction,
  type MainPortraitReactionSource,
} from "~/domains/relations/avatar/neighborReactions";
import { ConversationHeader } from "~/domains/conversation/header/ConversationHeader";
import { MobileCompanionIslandBar } from "~/mobile/components/MobileNavigationChrome";
import { defaultInteractionTargetStore as store } from "~/domains/interaction/target/interactionTargetStore";
import {
  buildComposerSendEnvelope,
  createDefaultQueueState,
} from "~/domains/interaction/composer/composerSendState";
import { getComposerSendScope } from "@exodus/client-runtime/conversation/composer";
import { MAIN_TARGET, CONV_MAIN } from "../../interaction/composer/composer.test-fixtures";
import "~/mobile/mobileScreens.css";
import "~/mobile/mobileR10.css";
import "~/ui/tokens.css";

const environmentId = EnvironmentId.make("portrait-reaction-browser");
const scope = getComposerSendScope(environmentId, CONV_MAIN);
const time = DateTime.makeUnsafe("2026-01-01T00:00:00Z");
function run(status: ExecutionRun["status"], id = "run-1") {
  return {
    id: RunId.make(id),
    status,
    startedAt: time,
    completedAt: status === "completed" ? time : null,
  };
}
function source(
  runs: MainPortraitReactionSource["runs"] = [],
  attentionIds: readonly string[] | null = [],
  bindingKey = "actual-main",
): MainPortraitReactionSource {
  return { sendScope: scope, bindingKey, runs, attentionIds };
}
function scene(
  platform: "desktop" | "mobile",
  input: MainPortraitReactionSource | null,
  hidden = false,
  welcome = false,
) {
  return (
    <GTProvider locale="en" translations={{ en: {} }}>
      <div
        {...resolveExodusThemeAttributes("ember")}
        style={{ width: 390, minHeight: 300 }}
        inert={hidden}
      >
        {platform === "mobile" ? (
          <MobileCompanionIslandBar
            botName="Mira"
            botAvatar="mira"
            statusText="Replying"
            portraitActivity="thinking"
            portraitReactionSource={input}
            hidePortrait={welcome}
            onLeftClick={() => {}}
            onIslandClick={() => {}}
          />
        ) : (
          <div data-timeline-source-status={welcome ? "valid-empty" : "ready"}>
            <ConversationHeader
              subject={{ kind: "bot", name: "Mira", avatar: "mira" }}
              companionStatus="Replying"
              portraitActivity="thinking"
              portraitReactionSource={input}
            />
          </div>
        )}
      </div>
    </GTProvider>
  );
}
const currentReaction = (root: HTMLElement) =>
  root
    .getAnimations({ subtree: true })
    .find((animation) => animation.id.startsWith("exodus-neighbor-"));
function freeze(id: string) {
  const requestId = RequestId.make(id);
  const queueState = createDefaultQueueState(MAIN_TARGET);
  const built = buildComposerSendEnvelope({
    target: MAIN_TARGET,
    requestId,
    text: "Hello",
    queueState,
  });
  if (built.kind !== "ready") throw new Error("Expected real frozen receipt input");
  expect(
    store.setFrozenSubmission(scope, {
      envelope: built.envelope,
      conversationId: CONV_MAIN,
      submittedDraft: store.getDraft(CONV_MAIN),
      activeRunPresent: false,
      pausedQueue: queueState.pausedQueue,
      heldQueueDisposition: built.heldQueueDisposition,
      steered: false,
    }),
  ).toEqual({ ok: true });
  return requestId;
}
function accept(requestId: RequestId) {
  store.setComposerSendState(
    scope,
    { phase: "accepted_running", requestId },
    {
      requestId,
      messageId: `message-${requestId}`,
      text: "Hello",
      attachments: [],
    },
  );
}

it("recognizes only exact observed completion and new actionable requests, never stale or interrupted runs", () => {
  for (const status of ["interrupted", "failed", "cancelled", "rolled_back"] as const) {
    expect(projectedNeighborReaction(source([run("running")]), source([run(status)]))).toBeNull();
  }
  expect(projectedNeighborReaction(null, source([run("completed")], ["old"]))).toBeNull();
  expect(
    projectedNeighborReaction(
      source([run("completed")], ["old"]),
      source([run("completed")], ["old"]),
    ),
  ).toBeNull();
  expect(
    projectedNeighborReaction(source([run("running")]), source([run("completed", "different")])),
  ).toBeNull();
  expect(
    projectedNeighborReaction(
      source([run("running")]),
      source([run("completed")], [], "different-binding"),
    ),
  ).toBeNull();
  expect(projectedNeighborReaction(source([run("waiting")]), source([run("completed")]))).toBe(
    "done",
  );
  expect(projectedNeighborReaction(source([], null), source([], ["old"]))).toBeNull();
  expect(projectedNeighborReaction(source([], ["old"]), source([], ["old", "new"]))).toBe(
    "curious",
  );
  expect(
    projectedNeighborReaction(source([run("running")]), source([run("completed")], ["new"])),
  ).toBe("curious");
});

it.each(["desktop", "mobile"] as const)(
  "uses a single real visual reaction owner on %s",
  async (platform) => {
    using visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
    applyReducedMotionPreference(false);
    const previousSession = store.getSession();
    store.setSession({ environmentId, localSubjectId: "portrait-reaction-test", canSend: true });
    try {
      const historical = source([run("completed", "historic")], ["historic"]);
      await using screen = await render(scene(platform, historical), { router: false });
      const reaction = () => currentReaction(screen.container);
      const portrait = screen.container.querySelector('[data-slot="portrait-stage"]');
      expect(portrait).not.toBeNull();
      expect(reaction()).toBeUndefined();
      let requestId!: RequestId;
      await act(() => {
        requestId = freeze("new-send");
      });
      expect(reaction()).toBeUndefined();
      await act(() => {
        accept(requestId);
      });
      const ack = reaction()!;
      expect(ack.id).toBe("exodus-neighbor-ack");
      expect(ack.effect?.getTiming().duration).toBe(420);
      await act(() => {
        accept(requestId);
      });
      expect(reaction()).toBe(ack);
      await screen.rerender(scene(platform, source([run("running")], ["historic"])));
      await screen.rerender(scene(platform, source([run("completed")], ["historic"])));
      const done = reaction()!;
      expect(ack.playState).toBe("idle");
      expect(done.id).toBe("exodus-neighbor-done");
      expect(done.effect?.getTiming().duration).toBe(600);
      await screen.rerender(
        scene(platform, source([run("completed")], ["historic", "new-question"])),
      );
      const curious = reaction()!;
      expect(done.playState).toBe("idle");
      expect(curious.id).toBe("exodus-neighbor-curious");
      expect(curious.effect?.getTiming().duration).toBe(520);
      await screen.rerender(
        scene(platform, source([run("completed")], ["historic", "new-question"])),
      );
      expect(reaction()).toBe(curious);
      await act(() => {
        accept(freeze("next-live-send"));
      });
      const nextAck = reaction()!;
      expect(nextAck.id).toBe("exodus-neighbor-ack");
      expect(nextAck).not.toBe(ack);
      expect(screen.container.querySelector('[data-slot="portrait-stage"]')).toBe(portrait);
      expect(curious.playState).toBe("idle");
      await act(() => {
        visibility.mockReturnValue("hidden");
        document.dispatchEvent(new Event("visibilitychange"));
      });
      expect(nextAck.playState).toBe("idle");
      await screen.rerender(
        scene(
          platform,
          source([run("completed")], ["historic", "new-question", "hidden-document"]),
        ),
      );
      expect(reaction()).toBeUndefined();
      await act(() => {
        visibility.mockReturnValue("visible");
        document.dispatchEvent(new Event("visibilitychange"));
      });
      await screen.rerender(
        scene(
          platform,
          source([run("completed")], ["historic", "new-question", "hidden-document"]),
        ),
      );
      expect(reaction()).toBeUndefined();
      await screen.rerender(
        scene(platform, source([run("completed")], ["historic", "new-question"], "another-main")),
      );
      expect(reaction()).toBeUndefined();

      await screen.rerender(
        scene(platform, source([run("running", "stop")], [], "another-main"), true),
      );
      await screen.rerender(
        scene(
          platform,
          source([run("interrupted", "stop")], ["hidden-question"], "another-main"),
          true,
        ),
      );
      expect(reaction()).toBeUndefined();
      await screen.rerender(
        scene(platform, source([run("interrupted", "stop")], ["hidden-question"], "another-main")),
      );
      expect(reaction()).toBeUndefined();

      await screen.rerender(scene(platform, source([], [], "fresh-main"), false, true));
      await act(() => {
        accept(freeze("welcome-send"));
      });
      expect(reaction()).toBeUndefined(); // welcome already owns its spatial handoff
      await screen.rerender(scene(platform, source([], [], "fresh-main")));
      await act(() => {
        const onlyPhase = freeze("no-correlated-handoff");
        store.setComposerSendState(scope, { phase: "accepted_running", requestId: onlyPhase });
      });
      expect(reaction()).toBeUndefined();
      await act(() => {
        freeze("unknown-send");
        expect(store.markFrozenSubmissionUnknown(scope)).toEqual({ ok: true });
      });
      expect(reaction()).toBeUndefined();
      await act(() => {
        applyReducedMotionPreference(true);
      });
      await screen.rerender(scene(platform, source([], ["reduced-question"], "fresh-main")));
      await act(() => {
        accept(freeze("reduced-send"));
      });
      expect(reaction()).toBeUndefined();
    } finally {
      store.setComposerSendState(scope, { phase: "idle" });
      store.setSession(previousSession ?? "unknown");
      applyReducedMotionPreference(false);
    }
  },
);
