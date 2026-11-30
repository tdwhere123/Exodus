import type { CommandEnvelope } from "@exodus/contracts/protocol/command";
import { RequestId } from "@exodus/contracts/protocol/identity";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { ExodusComposer } from "~/domains/interaction/composer/ExodusComposerView";
import { createInteractionTargetStore } from "~/domains/interaction/target/interactionTargetStore";
import { render } from "../../../render";
import { CONV_MAIN, MAIN_TARGET, REQ_1 } from "./composer.test-fixtures";

it("blocks Send and Enter, retries the frozen request, and permits a new ID after acknowledgement", async () => {
  const store = createInteractionTargetStore({ storage: null });
  store.setDraftText(CONV_MAIN, "Original draft");
  const freshId = RequestId.make("fresh-after-dismissal");
  const createRequestId = vi.fn().mockReturnValueOnce(REQ_1).mockReturnValueOnce(freshId);
  const dispatch = vi.fn(async (_envelope: CommandEnvelope) => ({
    kind: "unknown" as const,
    accepted: false as const,
  }));
  await using screen = await render(
    <ExodusComposer
      target={MAIN_TARGET}
      store={store}
      createRequestId={createRequestId}
      onDispatchEnvelope={dispatch}
    />,
    { router: false },
  );

  const send = screen.getByRole("button", { name: "Send", exact: true });
  const composer = screen.getByRole("textbox", { name: "Message composer" });
  await send.click();
  await expect.element(send).toBeDisabled();
  await expect.element(composer).toBeDisabled();
  (send.element() as HTMLButtonElement).click();
  await userEvent.keyboard("{Enter}");
  expect(createRequestId).toHaveBeenCalledTimes(1);

  const retry = screen.getByRole("button", { name: "Retry with same request ID" });
  await retry.click();
  expect(dispatch).toHaveBeenCalledTimes(2);
  expect(dispatch.mock.calls[1]?.[0]).toEqual(dispatch.mock.calls[0]?.[0]);
  expect(dispatch.mock.calls[1]?.[0].requestId).toBe(REQ_1);
  expect(createRequestId).toHaveBeenCalledTimes(1);

  await screen.getByRole("button", { name: "I understand. Edit as new" }).click();
  await expect.element(composer).toBeEnabled();
  await send.click();
  expect(dispatch.mock.calls[2]?.[0].requestId).toBe(freshId);
  expect(createRequestId).toHaveBeenCalledTimes(2);
});
