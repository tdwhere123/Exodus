import type { ObservationEvent, ObservationSubscription } from "@exodus/contracts/observation";
import {
  ConversationId,
  EntityVersion,
  ObservationEventId,
  ObservationSubscriptionId,
} from "@exodus/contracts/protocol/identity";
import { GTProvider, initializeGT } from "gt-react";
import { describe, expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import ObservationResourceView, {
  ObservationResourceBody,
} from "~/domains/environment/observation/ObservationResourceView";
import { bringObservationIntoConversation } from "~/domains/environment/observation/observationViewModel";
import { createInteractionTargetStore } from "~/domains/interaction/target/interactionTargetStore";
import { AppAtomRegistryProvider } from "~/rpc/atomRegistry";
import { render } from "../../../render";

initializeGT({ defaultLocale: "en", locales: ["en"], loadTranslations: async () => ({}) });

const FIXED_ISO = "2026-11-30T10:00:00.000Z";
const SUBSCRIPTION_ID = ObservationSubscriptionId.make("sub-news");
const EVENT_ID = ObservationEventId.make("evt-news");
const CONVERSATION_ID = ConversationId.make("conv-current");

const subscription = {
  subscriptionId: SUBSCRIPTION_ID,
  sourceKind: "external.news",
  targetKey: "https://example.com/feed.xml",
  credentialScopeKey: "user:news",
  filterDigest: "news:v1:digest",
  ownerKind: "user_private",
  ownerId: "user",
  projectId: null,
  exclusiveBotId: null,
  schedule: null,
  nextDueAt: null,
  status: "active",
  version: EntityVersion.make(1),
  createdAt: FIXED_ISO,
  updatedAt: FIXED_ISO,
} as ObservationSubscription;

const event = {
  eventId: EVENT_ID,
  subscriptionId: SUBSCRIPTION_ID,
  summaryTitle: "Launch window",
  payload: { _tag: "rate_limited", reason: "slow down" },
} as unknown as ObservationEvent;

describe("Observation resource view", () => {
  it("shows coverage, a history gap, private-source copy, and a non-authorizing clue", async () => {
    const store = createInteractionTargetStore({ storage: null });
    store.setExplicitTarget({ conversationId: CONVERSATION_ID }, "user-select");
    store.setDraftText(CONVERSATION_ID, "Draft");
    const setExplicitTarget = vi.spyOn(store, "setExplicitTarget");
    const onNewerPage = vi.fn();

    await using _screen = await render(
      <GTProvider locale="en" translations={{ en: {} }}>
        <ObservationResourceBody
          visible
          projection={{
            subscription,
            coverageMode: "history_gap",
            hasHistoryGap: true,
            gapReason: "The feed was offline",
            coveredFromAt: FIXED_ISO,
            coveredThroughAt: FIXED_ISO,
            lastSyncAt: FIXED_ISO,
            intervals: [],
            clues: [
              {
                correlationId: "corr-1",
                eventId: EVENT_ID,
                targetKind: "conversation",
                targetId: CONVERSATION_ID,
                summaryTitle: "Launch window",
              },
            ],
            failure: { tag: "auth_failed", reason: "HTTP 401" },
            focusedTitle: "Launch window",
          }}
          supportedModes={["push_stream", "latest_snapshot"]}
          historyItems={[event]}
          historyStatus="ready"
          historyError={null}
          hasNewerPage
          hasOlderPage={false}
          onNewerPage={onNewerPage}
          onOlderPage={vi.fn()}
          bringNotice={null}
          onBringIntoConversation={(item) => {
            bringObservationIntoConversation(store, {
              subscriptionId: item.subscriptionId,
              eventId: item.eventId,
              label: item.summaryTitle,
              excerpt: item.summaryTitle,
            });
          }}
        />
      </GTProvider>,
    );

    await expect.element(page.getByText("History gap:", { exact: false })).toBeVisible();
    await expect.element(page.getByText("The feed was offline", { exact: false })).toBeVisible();
    await expect
      .element(page.getByText("This is a personal source", { exact: false }))
      .toBeVisible();
    await expect
      .element(page.getByText("This link does not grant access", { exact: false }))
      .toBeVisible();
    await expect.element(page.getByText("Sign-in failed", { exact: false })).toBeVisible();
    await expect
      .element(page.getByText("The saved cursor uses the latest snapshot", { exact: false }))
      .toBeVisible();
    await expect.element(page.getByText("Rate limited")).toBeVisible();

    await page.getByRole("button", { name: "Bring into the current conversation" }).click();
    expect(setExplicitTarget).not.toHaveBeenCalled();
    expect(store.getActiveTarget()).toEqual({ conversationId: CONVERSATION_ID });
    expect(store.getDraft(CONVERSATION_ID)?.selection?.resource).toMatchObject({
      kind: "observation",
      subscriptionId: SUBSCRIPTION_ID,
      eventId: EVENT_ID,
    });
    expect(store.getDraft(CONVERSATION_ID)?.text).toBe("Draft");

    await page.getByRole("button", { name: "Next page" }).click();
    expect(onNewerPage).toHaveBeenCalledOnce();
    expect(page.getByRole("button", { name: "Previous page" }).element().hasAttribute("disabled")).toBe(
      true,
    );
  });

  it("unmounts the observation view without a subscription pause control", async () => {
    const screen = await render(
      <GTProvider locale="en" translations={{ en: {} }}>
        <AppAtomRegistryProvider>
          <ObservationResourceView
            resource={{ kind: "observation", subscriptionId: SUBSCRIPTION_ID }}
            container="sheet"
            visible
          />
        </AppAtomRegistryProvider>
      </GTProvider>,
    );
    await expect
      .element(page.getByText("Closing this view does not stop the subscription."))
      .toBeVisible();
    screen.unmount();
  });
});
