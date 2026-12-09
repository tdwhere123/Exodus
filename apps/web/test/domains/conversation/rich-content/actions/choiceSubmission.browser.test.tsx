import { RichComponentId, RichViewId, type RichViewActionReceipt } from "@exodus/contracts/content";
import { EntityVersion } from "@exodus/contracts/protocol/identity";
import { GTProvider } from "gt-react";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";
import { render } from "../../../../render";
import { RichChoiceChecklistCard } from "~/domains/conversation/rich-content/actions/RichChoiceChecklistCard";
import { RichOptionCompareCard } from "~/domains/conversation/rich-content/actions/RichOptionCompareCard";
import type { RichServerActionHandler } from "~/domains/conversation/rich-content/actions/richActionState";

it.each(["option_compare", "choice_checklist"] as const)(
  "%s waits for a matching receipt and retries the same action with a fresh request",
  async (kind) => {
    const calls = vi.fn<RichServerActionHandler>();
    const first = Promise.withResolvers<void>();
    calls
      .mockImplementationOnce(() => first.promise)
      .mockImplementation(({ envelope }) => ({
        status: "committed",
        receipt: {
          actionId: envelope.actionId,
          actionKind: envelope.actionKind,
          viewId: envelope.viewId,
          componentId: envelope.componentId,
          sourceVersion: envelope.sourceVersion,
          status: "committed",
          continuation: null,
          acceptedAt: "2026-12-08T00:00:00.000Z" as RichViewActionReceipt["acceptedAt"],
        },
      }));
    const continued = vi.fn();
    const shared = {
      viewId: RichViewId.make(`view-choice-lifecycle-${kind}`),
      sourceVersion: EntityVersion.make(1),
      onSubmitAction: calls,
      onContinueWithSelection: continued,
    };
    const componentId = RichComponentId.make("choice");
    const options = [
      { optionId: "a", label: "Alpha" },
      { optionId: "b", label: "Beta" },
    ];
    const isCompare = kind === "option_compare";
    await using screen = await render(
      <GTProvider locale="en" translations={{ en: {} }}>
        {isCompare ? (
          <RichOptionCompareCard
            {...shared}
            component={{ kind: "option_compare", componentId, options }}
          />
        ) : (
          <RichChoiceChecklistCard
            {...shared}
            component={{ kind: "choice_checklist", componentId, selectionMode: "single", options }}
          />
        )}
      </GTProvider>,
    );
    await screen.getByText("Beta", { exact: true }).click();
    const name = isCompare ? "Select and continue" : "Continue with this selection";
    const submit = screen.getByRole("button", { name, exact: true });
    const button = submit.element() as HTMLButtonElement;
    button.focus();
    await userEvent.keyboard("{Enter}");
    expect(calls).toHaveBeenCalledTimes(1);
    expect(button.disabled).toBe(true);
    button.click();
    expect(calls).toHaveBeenCalledTimes(1);
    first.resolve();
    await expect
      .element(screen.getByText("Could not confirm this response was saved"))
      .toBeVisible();
    expect(continued).not.toHaveBeenCalled();
    await submit.click();
    await expect.poll(() => continued.mock.calls.length).toBe(1);
    const firstCall = calls.mock.calls[0]?.[0];
    const retry = calls.mock.calls[1]?.[0];
    if (!firstCall || !retry) throw new Error("Expected both submit attempts");
    expect(retry.envelope).toEqual(firstCall.envelope);
    expect(retry.requestId).not.toBe(firstCall.requestId);
    expect(continued).toHaveBeenCalledWith(
      expect.objectContaining({
        actionKind: "continue_with_selection",
        payload: { selectedOptionIds: ["b"] },
      }),
    );
  },
);
