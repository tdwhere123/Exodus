import { selectIsOnboardingRequired } from "@exodus/client-runtime/bot";
import {
  emptyDomainProjectionState,
  type DomainProjectionState,
} from "@exodus/client-runtime/protocol/projection";
import { ConversationId, EnvironmentId } from "@exodus/contracts/protocol/identity";
import { GTProvider } from "gt-react";
import { useRef } from "react";
import { useOnboardingWorkspaceArrival } from "~/shell/workspace/onboarding/useOnboardingWorkspaceArrival";
import { expect, it, vi } from "vite-plus/test";

import { OnboardingFlow } from "~/domains/relations/onboarding/OnboardingFlow";
import type { OnboardingCreateBotResult } from "~/domains/relations/onboarding/onboardingTypes";
import { useOnboardingCreationHandoff } from "~/shell/workspace/onboarding/useOnboardingCreationHandoff";
import {
  botId,
  mainId,
  makeWorkspaceDomainState,
} from "../domains/conversation/conversationWorkspace.test-fixtures";
import { act, render } from "../render";

const environmentId = EnvironmentId.make("onboarding-handoff");
const otherEnvironment = EnvironmentId.make("onboarding-other");
const full = makeWorkspaceDomainState();
const botOnly = { ...emptyDomainProjectionState, bots: full.bots };
const request = () => Promise.withResolvers<OnboardingCreateBotResult>();
const accepted = { ok: true, botId, conversationId: mainId } as const;

function harness() {
  const receipt = request();
  let active: ConversationId | null = null;
  let originalFocus = true;
  const focus = vi.fn((id: ConversationId) => {
    active = id;
  });
  const defaultSelect = vi.fn((id: ConversationId) => {
    active = id;
  });
  const entered = vi.fn();
  const create = vi.fn(() => receipt.promise);
  function Workspace({
    state,
    host,
    owner,
    rendered,
  }: {
    state: DomainProjectionState;
    host: EnvironmentId;
    owner: string;
    rendered?: ConversationId | undefined;
  }) {
    const handoff = useOnboardingCreationHandoff({
      environmentId: host,
      owner,
      domainState: state,
      ready: true,
      captureFocus: () => () => originalFocus,
      getActiveConversation: () => active,
      activeConversationId: active,
      focusConversation: focus,
      selectDefaultConversation: defaultSelect,
      onEntered: entered,
    });
    const required = selectIsOnboardingRequired(state);
    return required || handoff.holdCreationPresentation ? (
      <>
        <OnboardingFlow
          key={host}
          defaultStep="create"
          domainState={state}
          onboardingRequired={required || handoff.holdCreationPresentation}
          handoffPending={handoff.holdCreationPresentation}
          onCreationEvent={handoff.onCreationEvent}
          onCreateBot={create}
        />
        {handoff.preparingConversationId ? (
          <button
            type="button"
            data-preparing={handoff.preparingConversationId}
            onClick={() => rendered && handoff.onWorkspacePrepared(rendered)}
          >
            Publish mounted timeline
          </button>
        ) : null}
      </>
    ) : (
      <div data-slot="real-workspace" data-target={active}>
        Your workspace
      </div>
    );
  }
  return {
    receipt,
    focus,
    defaultSelect,
    entered,
    create,
    navigate(id: ConversationId) {
      active = id;
      originalFocus = false;
    },
    view(
      state = emptyDomainProjectionState,
      host = environmentId,
      owner = "owner-a",
      rendered?: ConversationId,
    ) {
      return (
        <GTProvider locale="en" translations={{ en: {} }}>
          <Workspace state={state} host={host} owner={owner} rendered={rendered} />
        </GTProvider>
      );
    },
  };
}

it.each(["receipt-first", "projection-first"] as const)(
  "keeps the actual creation surface until the exact Main is ready (%s)",
  async (order) => {
    const h = harness();
    await using screen = await render(h.view(), { router: false });
    await screen.getByLabelText("Name", { exact: true }).fill("Mira");
    await screen.getByRole("button", { name: "Create Bot", exact: true }).click();
    expect(h.create).toHaveBeenCalledOnce();
    const submit = screen.container.querySelector<HTMLButtonElement>(
      '[data-slot="onboarding-form"] button[type="submit"]',
    );
    expect(submit?.disabled).toBe(true);
    if (order === "receipt-first") await act(() => h.receipt.resolve(accepted));
    else await screen.rerender(h.view(botOnly));
    expect(screen.container.querySelector('[data-slot="real-workspace"]')).toBeNull();
    expect(h.focus).not.toHaveBeenCalled();
    if (order === "receipt-first") await screen.rerender(h.view(botOnly));
    else await screen.rerender(h.view(full));
    expect(screen.container.querySelector('[data-slot="real-workspace"]')).toBeNull();
    expect(h.focus).not.toHaveBeenCalled();
    if (order === "receipt-first") await screen.rerender(h.view(full));
    else await act(() => h.receipt.resolve(accepted));
    expect(h.focus).toHaveBeenCalledExactlyOnceWith(mainId);
    expect(screen.container.querySelector('[data-slot="onboarding-flow"]')).not.toBeNull();
    expect(h.entered).not.toHaveBeenCalled();
    expect(screen.container.querySelector("[data-preparing]")?.getAttribute("data-preparing")).toBe(
      mainId,
    );
    await screen.rerender(
      h.view(full, environmentId, "owner-a", ConversationId.make("stale-mounted-view")),
    );
    await screen.getByRole("button", { name: "Publish mounted timeline" }).click();
    expect(screen.container.querySelector('[data-slot="onboarding-flow"]')).not.toBeNull();
    await screen.rerender(h.view(full, environmentId, "owner-a", mainId));
    await screen.getByRole("button", { name: "Publish mounted timeline" }).click();
    await expect.element(screen.getByText("Your workspace")).toBeVisible();
    expect(
      screen.container.querySelector('[data-slot="real-workspace"]')?.getAttribute("data-target"),
    ).toBe(mainId);
    expect(h.focus).toHaveBeenCalledExactlyOnceWith(mainId);
    expect(h.entered).toHaveBeenCalledExactlyOnceWith(botId);
  },
);

it("does not focus the wrong Main or override a newer explicit conversation", async () => {
  const h = harness();
  await using screen = await render(h.view(), { router: false });
  await screen.getByLabelText("Name", { exact: true }).fill("Mira");
  await screen.getByRole("button", { name: "Create Bot", exact: true }).click();
  const other = ConversationId.make("newer-selection");
  h.navigate(other);
  await screen.rerender(h.view(full));
  await act(() =>
    h.receipt.resolve({ ...accepted, conversationId: ConversationId.make("not-this-main") }),
  );
  expect(screen.container.querySelector('[data-slot="real-workspace"]')).toBeNull();
  expect(h.focus).not.toHaveBeenCalled();
  expect(h.defaultSelect).not.toHaveBeenCalled();
  await screen.rerender(h.view(full, otherEnvironment, "owner-b"));
  expect(h.focus).not.toHaveBeenCalled();
  expect(h.entered).not.toHaveBeenCalled();
});

it("abandons the old owner on Host switch and allows a genuine failed create to be retried", async () => {
  const h = harness();
  await using screen = await render(h.view(), { router: false });
  await screen.getByLabelText("Name", { exact: true }).fill("Mira");
  await screen.getByRole("button", { name: "Create Bot", exact: true }).click();
  await screen.rerender(h.view(emptyDomainProjectionState, otherEnvironment, "owner-b"));
  await act(() => h.receipt.resolve(accepted));
  expect(h.focus).not.toHaveBeenCalled();
  expect(h.entered).not.toHaveBeenCalled();
  // A separate attempt is not blocked by the old request.
  await screen.getByLabelText("Name", { exact: true }).fill("Luna");
  h.create.mockResolvedValueOnce({ ok: false, error: "Create failed" });
  await screen.getByRole("button", { name: "Create Bot", exact: true }).click();
  await expect.element(screen.getByText("Create failed")).toBeVisible();
  await expect
    .element(screen.getByRole("button", { name: "Create Bot", exact: true }))
    .toBeEnabled();
});

it("preserves the exact prepared timeline and moves only the matching portrait once", async () => {
  const prepared = vi.fn();
  await using screen = await render(
    <ArrivalFixture preparing sourceId={mainId} status="loading" prepared={prepared} />,
    { router: false },
  );
  expect(prepared).not.toHaveBeenCalled();
  await screen.rerender(
    <ArrivalFixture
      preparing
      sourceId={ConversationId.make("other")}
      status="valid-empty"
      prepared={prepared}
    />,
  );
  expect(prepared).not.toHaveBeenCalled();
  await screen.rerender(
    <ArrivalFixture preparing sourceId={mainId} status="valid-empty" prepared={prepared} />,
  );
  await expect.poll(() => prepared.mock.calls.length).toBe(1);
  const destination = screen.container.querySelector<HTMLElement>(
    '[data-empty-kind="main"] [data-slot="neighbor-avatar-stage"]',
  )!;
  await screen.rerender(
    <ArrivalFixture preparing={false} sourceId={mainId} status="valid-empty" prepared={prepared} />,
  );
  expect(
    screen.container.querySelector('[data-empty-kind="main"] [data-slot="neighbor-avatar-stage"]'),
  ).toBe(destination);
  const animations = destination
    .getAnimations()
    .filter((animation) => animation.id === "exodus-onboarding-portrait-handoff");
  expect(animations).toHaveLength(1);
  expect(animations[0]?.effect?.getTiming().duration).toBe(400);
  expect(prepared).toHaveBeenCalledExactlyOnceWith(mainId);
});

function ArrivalFixture({
  preparing,
  sourceId,
  status,
  prepared,
}: {
  preparing: boolean;
  sourceId: ConversationId;
  status: "loading" | "valid-empty";
  prepared: (id: ConversationId) => void;
}) {
  const shellRef = useRef<HTMLDivElement>(null);
  useOnboardingWorkspaceArrival({
    shellRef,
    preparing,
    preparingConversationId: preparing ? mainId : null,
    activeConversationId: mainId,
    reducedMotion: false,
    onConversationPrepared: prepared,
  });
  return (
    <div ref={shellRef} style={{ position: "relative", width: 400, height: 400 }}>
      <div data-ex-shell-body="" style={{ position: "relative", width: 400, height: 400 }}>
        <div
          data-ex-space-workspace=""
          inert={preparing || undefined}
          style={{ visibility: preparing ? "hidden" : "visible" }}
        >
          <div
            data-slot="conversation-timeline"
            data-timeline-conversation-id={sourceId}
            data-timeline-source-status={status}
          >
            <div data-empty-kind="main" style={{ position: "absolute", left: 200, top: 150 }}>
              <div data-slot="neighbor-avatar" data-neighbor-look="mira">
                <div data-slot="neighbor-avatar-stage" style={{ width: 80, height: 80 }}>
                  Iris
                </div>
              </div>
            </div>
          </div>
        </div>
        {preparing ? (
          <div data-slot="onboarding-flow">
            <div data-slot="look-preview" style={{ position: "absolute", left: 30, top: 60 }}>
              <div data-slot="neighbor-avatar" data-variant="half-body" data-neighbor-look="mira">
                <div data-slot="neighbor-avatar-stage" style={{ width: 120, height: 120 }}>
                  Iris
                </div>
              </div>
            </div>
          </div>
        ) : null}
      </div>
    </div>
  );
}
