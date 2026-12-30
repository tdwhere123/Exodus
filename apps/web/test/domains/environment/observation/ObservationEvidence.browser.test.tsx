import { emptyObservationProjectionState } from "@exodus/client-runtime/observation";
import { ObservationEvent, ObservationSubscription } from "@exodus/contracts/observation";
import { EnvironmentId } from "@exodus/contracts/protocol/identity";
import * as Schema from "effect/Schema";
import { GTProvider } from "gt-react";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { ObservationResourceBody } from "~/domains/environment/observation/ObservationResourceView";
import { projectObservationResource } from "~/domains/environment/observation/observationViewModel";
import { useMatterChange, useMatterRead } from "~/domains/work/matter/matterQueries";
import { useEnvironmentScope } from "~/environments/access";
import { createSpaceStore, SpaceStoreContext } from "~/space/spaceStore";
import { EXODUS_VIEW_MANIFESTS } from "~/space/exodusViewManifests";
import { render } from "../../../render";
import "~/index.css";

vi.mock(import("~/domains/work/matter/matterQueries"));
vi.mock(import("~/environments/access"), { spy: true });

const decodeSubscription = Schema.decodeSync(ObservationSubscription);
const decodeEvent = Schema.decodeSync(ObservationEvent);

it("queries only the selected feed event and retains the choice through conflicts at narrow width", async () => {
  const environmentId = EnvironmentId.make("feed");
  const now = "2026-12-14T03:56:00.000Z";
  const subscription = decodeSubscription({
    subscriptionId: "feed-sub",
    sourceKind: "external.news",
    targetKey: "https://example.com/feed.xml",
    credentialScopeKey: "fixture",
    filterDigest: "all",
    ownerKind: "user_private",
    ownerId: "user",
    projectId: null,
    exclusiveBotId: null,
    schedule: null,
    nextDueAt: null,
    status: "active",
    version: 1,
    createdAt: now,
    updatedAt: now,
  });
  const events = ["first", "second"].map((name) =>
    decodeEvent({
      eventId: "event:" + name,
      subscriptionId: subscription.subscriptionId,
      dedupeKey: name,
      sourceRef: { sourceId: "source:" + name, revision: 7 },
      occurredAt: name === "first" ? "2026-12-14T03:55:00.000Z" : now,
      receivedAt: now,
      relayReceivedAt: null,
      summaryTitle: "Private observation event",
      createdAt: now,
      payload: { redacted: true, ownerKind: "user_private" },
    }),
  );
  const projection = projectObservationResource(
    {
      status: "ready",
      error: null,
      state: {
        ...emptyObservationProjectionState,
        subscriptions: { [subscription.subscriptionId]: subscription },
      },
    },
    subscription.subscriptionId,
  );
  const source = events[1]!.sourceRef;
  const title = "Matter".repeat(64);
  let version = 1;
  let linked = false;
  let dataUpdatedAt = 1;
  let rejected = false;
  let allowed = true;
  const refresh = vi.fn();
  vi.mocked(useEnvironmentScope).mockReturnValue(true);
  vi.mocked(useMatterRead).mockImplementation((_id, input) => ({
    data:
      input?.action === "list"
        ? {
            kind: "list",
            items: [
              {
                matterId: "A",
                version,
                title,
                status: "active",
                updatedAt: now,
                questions: [],
                outputs: [],
              },
            ],
          }
        : input?.action === "evidenceMatters" && allowed
          ? { kind: "evidenceMatters", items: linked ? [{ matterId: "A", title, version }] : [] }
          : { kind: "unavailable" },
    isSuccess: true,
    isPending: false,
    dataUpdatedAt,
    error: null,
    failure: null,
    refresh,
  }));
  const unlinkReply = Promise.withResolvers<void>();
  const change = vi.fn<ReturnType<typeof useMatterChange>>();
  vi.mocked(useMatterChange).mockImplementation((_id, fail) => {
    change.mockImplementation(async (input) => {
      if (input.action === "unlinkEvidence") {
        await unlinkReply.promise;
        fail?.("unknown");
        return null;
      }
      if (version === 1) {
        version++;
        fail?.("version_conflict");
        return null;
      }
      if (!rejected) {
        rejected = true;
        fail?.("target_invalidated");
        return null;
      }
      linked = true;
      return { matterId: "A", version: ++version };
    });
    return change;
  });
  const store = createSpaceStore({ storage: null, viewManifests: EXODUS_VIEW_MANIFESTS });
  using open = vi.spyOn(store, "addViewToResources").mockReturnValue(true);
  const view = () => (
    <GTProvider locale="en" translations={{ en: {} }}>
      <SpaceStoreContext value={store}>
        <div style={{ width: 280, display: "flex" }}>
          <ObservationResourceBody
            visible
            projection={projection}
            feed={{ environmentId, focused: undefined }}
            supportedModes={[]}
            historyItems={events}
            historyStatus="ready"
            historyError={null}
            hasNewerPage={false}
            hasOlderPage={false}
            onNewerPage={vi.fn()}
            onOlderPage={vi.fn()}
            bringNotice={null}
            onBringIntoConversation={vi.fn()}
          />
        </div>
      </SpaceStoreContext>
    </GTProvider>
  );
  await using screen = await render(view());
  expect(useMatterRead).not.toHaveBeenCalled();
  expect(screen.getByText("Private observation event").elements()).toHaveLength(2);
  const second = screen.getByRole("button", { name: "Related matters" }).nth(1);
  const history = second.element().closest('[data-slot="observation-history"]')!;
  expect(Array.from(history.querySelectorAll("time"), (time) => time.dateTime)).toEqual(
    events.map((event) => event.occurredAt),
  );
  expect(history.scrollWidth).toBeLessThanOrEqual(history.clientWidth);
  await second.click();
  expect(useMatterRead).toHaveBeenCalledWith(environmentId, { action: "evidenceMatters", source });
  expect(useMatterRead).not.toHaveBeenCalledWith(environmentId, { action: "list", history: false });
  const start = screen.getByRole("button", { name: "Link to a matter" });
  await start.click();
  await screen.getByRole("button", { name: "Cancel" }).click();
  expect(change).not.toHaveBeenCalled();
  await start.click();
  await screen.getByText("Select a matter to link immediately").click();
  const picker = screen.getByRole("group");
  const choice = picker.getByRole("button", { name: title, exact: true });
  await choice.click();
  expect(change).toHaveBeenCalledTimes(1);
  await expect
    .element(screen.getByRole("button", { name: "Confirm link" }))
    .not.toBeInTheDocument();
  const review = screen.getByRole("alert").getByRole("button", {
    name: `Review ${title} · v1 → v2`,
    exact: true,
  });
  await expect.element(review).toBeEnabled();
  const selection = page.elementLocator(picker.element().querySelector("summary")!);
  await expect.element(selection).toHaveTextContent(title);
  await selection.click();
  await choice.click();
  await expect
    .element(screen.getByRole("alert"))
    .toHaveTextContent(
      "Check access to the source and matter. If the matter is full, remove an item first.",
    );
  await expect.element(review).not.toBeInTheDocument();
  await expect.element(choice).toBeVisible();
  await choice.click();
  expect(change.mock.calls.map(([input]) => input)).toEqual(
    [1, 2, 2].map((expectedVersion) => ({
      action: "linkEvidence",
      matterId: "A",
      source,
      expectedVersion,
      requestId: expect.any(String),
    })),
  );
  expect(refresh).toHaveBeenCalled();
  const related = screen.getByRole("button", { name: title, exact: true });
  await related.click();
  expect(open).toHaveBeenCalledWith({ kind: "matter", matterId: "A" });
  const panel = related.element().closest('[data-slot="matter-evidence"]')!;
  expect(panel.scrollWidth).toBeLessThanOrEqual(panel.clientWidth);
  const unlink = screen.getByRole("button", { name: "Unlink " + title });
  await unlink.click();
  await expect.element(unlink).toBeDisabled();
  await expect.element(start).toBeDisabled();
  unlinkReply.resolve();
  expect(change).toHaveBeenLastCalledWith({
    action: "unlinkEvidence",
    matterId: "A",
    source,
    expectedVersion: 3,
    requestId: expect.any(String),
  });
  await expect.element(unlink).not.toBeInTheDocument();
  await expect.element(start).not.toBeInTheDocument();
  await screen.getByRole("button", { name: "Refresh" }).click();
  expect(change).toHaveBeenCalledTimes(4);
  linked = false;
  version++;
  dataUpdatedAt++;
  await screen.rerender(view());
  await expect.element(related).not.toBeInTheDocument();
  await expect.element(start).toBeEnabled();
  expect(change).toHaveBeenCalledTimes(4);
  await start.click();
  await screen.getByText("Select a matter to link immediately").click();
  await choice.click();
  await expect.element(related).toBeVisible();
  expect(change).toHaveBeenCalledTimes(5);
  expect(change).toHaveBeenLastCalledWith({
    action: "linkEvidence",
    matterId: "A",
    source,
    expectedVersion: 4,
    requestId: expect.any(String),
  });
  allowed = false;
  await screen.rerender(view());
  await expect.element(related).not.toBeInTheDocument();
  await expect
    .element(screen.getByRole("button", { name: "Link to a matter" }))
    .not.toBeInTheDocument();
});
