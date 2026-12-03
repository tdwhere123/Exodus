import { emptyDomainProjectionState } from "@exodus/client-runtime/protocol/projection";
import { RequestId } from "@exodus/contracts/protocol/identity";
import { expect, it, vi } from "vite-plus/test";

import { render } from "../../../render";
import { AttentionWorkspace } from "~/domains/work/attention/AttentionResourceView";
import { projectAttention } from "~/domains/work/attention/attentionController";
import { attentionThread, bindingFor, emptyObservation, runtimeRequest } from "./attentionFixtures";

vi.mock("~/state/exodus", () => ({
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
