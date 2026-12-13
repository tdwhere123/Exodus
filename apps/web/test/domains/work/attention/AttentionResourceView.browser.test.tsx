import { emptyDomainProjectionState } from "@exodus/client-runtime/protocol/projection";
import { EnvironmentId, RequestId } from "@exodus/contracts/protocol/identity";
import { expect, it, vi } from "vite-plus/test";

import { render } from "../../../render";
import { defaultInteractionTargetStore } from "~/domains/interaction/target/interactionTargetStore";
import { defaultSpaceStore } from "~/space/spaceStore";
import AttentionResourceView, {
  AttentionWorkspace,
} from "~/domains/work/attention/AttentionResourceView";
import {
  enqueuePendingHistoryJump,
  readPendingHistoryJump,
} from "~/domains/conversation/history/historyNavigation";
import { useAttentionController } from "~/domains/work/attention/useAttentionController";
import { projectAttention } from "~/domains/work/attention/attentionController";
import { attentionThread, bindingFor, emptyObservation, runtimeRequest } from "./attentionFixtures";

vi.mock("~/environments/exodus", () => ({
  newExodusRequestId: () => RequestId.make("answer-from-attention"),
}));
vi.mock("~/domains/work/attention/useAttentionController", () => ({
  useAttentionController: vi.fn(),
}));

it("dispatches the offered native answer and keeps the question visible when confirmation fails", async () => {
  const dispatch = vi.fn(async () => false);
  const binding = bindingFor("bot_fork");
  const question = runtimeRequest("user_input");
  const { card } = projectAttention({
    domainState: { ...emptyDomainProjectionState, bindings: { [binding.bindingId]: binding } },
    observationState: emptyObservation,
    threads: [attentionThread("bot_fork", [question])],
  });
  await using screen = await render(
    <AttentionWorkspace dispatch={dispatch} pendingItems={card.pendingItems} />,
  );
  const send = screen.getByRole("button", { name: "Send answer" });
  expect(dispatch).not.toHaveBeenCalled();
  await expect.element(send).toBeDisabled();
  await screen.getByRole("radio", { name: /Make/ }).click();
  await send.click();
  expect(dispatch).toHaveBeenCalledExactlyOnceWith({
    channel: "orchestration",
    envelope: {
      type: "runtime-request.respond",
      commandId: "answer-from-attention",
      threadId: binding.threadId,
      requestId: question.id,
      answers: { tool: "make" },
      answeredBy: { kind: "user" },
    },
  });
  await expect
    .element(screen.getByRole("alert"))
    .toHaveTextContent("The response could not be confirmed.");
  await expect.element(screen.getByText("Which build system?")).toBeInTheDocument();
});

it("requests a visible jump to the original request, not just its conversation", async () => {
  const dispatch = vi.fn(async () => false);
  const binding = bindingFor("bot_fork");
  const question = runtimeRequest("user_input");
  const environmentId = EnvironmentId.make("attention-navigation-fixture");
  const turnItemId = "turn-item:older-question";
  const projection = projectAttention({
    domainState: { ...emptyDomainProjectionState, bindings: { [binding.bindingId]: binding } },
    observationState: emptyObservation,
    threads: [
      {
        ...attentionThread("bot_fork", [question]),
        sourceItemIds: new Map([[question.id, turnItemId]]),
      },
    ],
  });
  expect(projection.card.pendingItems[0]?.sourceAnchor).toEqual({
    bindingId: binding.bindingId,
    turnItemId,
  });
  vi.mocked(useAttentionController).mockReturnValue({
    projection,
    status: "ready",
    dispatch,
    environmentId,
  });
  enqueuePendingHistoryJump(null);
  const previousTarget = defaultInteractionTargetStore.getActiveTarget();
  using open = vi
    .spyOn(defaultSpaceStore, "openResourceInTemporaryLayer")
    .mockReturnValueOnce(false);
  try {
    await using screen = await render(
      <AttentionResourceView resource={{ kind: "attention" }} container="resources" visible />,
    );
    const goToSource = screen.getByRole("button", { name: "Go to source" });
    await goToSource.click();
    expect(open).toHaveBeenCalledExactlyOnceWith(projection.card.pendingItems[0]!.item.target, {
      container: "activity",
    });
    expect(defaultInteractionTargetStore.getActiveTarget()).toBe(previousTarget);
    expect(readPendingHistoryJump(environmentId, binding.conversationId!)).toBeNull();
    await goToSource.click();
    expect(defaultInteractionTargetStore.getActiveTarget()?.conversationId).toBe(
      binding.conversationId,
    );
    expect(readPendingHistoryJump(environmentId, binding.conversationId!)).toMatchObject({
      anchor: { bindingId: binding.bindingId, turnItemId },
      intent: "source-link",
    });
    expect(dispatch).not.toHaveBeenCalled();
  } finally {
    enqueuePendingHistoryJump(null);
    defaultInteractionTargetStore.setExplicitTarget(previousTarget, "user-select");
    if (open.mock.results[1]?.value === true) defaultSpaceStore.popTemporaryLayer();
  }
});
