import {
  currentBindingKey,
  emptyDomainProjectionState,
} from "@exodus/client-runtime/protocol/projection";
import { RegistryContext, useAtomValue } from "@effect/atom-react";
import {
  AuthOrchestrationReadScope,
  EnvironmentAuthorizationError,
} from "@exodus/contracts/access";
import { Atom, AtomRegistry } from "effect/reactivity";
import {
  BindingId,
  BotId,
  ConversationId,
  EntityVersion,
  EnvironmentId,
  PositiveInt,
  ProjectId,
  ThreadId,
  Revision,
  SourceId,
  WorkAttemptId,
  WorkItemId,
} from "@exodus/contracts/protocol/identity";
import { SourcePageCursor } from "@exodus/contracts/source";
import type { MatterQueryResult } from "@exodus/contracts/work";
import { GTProvider } from "gt-react";
import { useState } from "react";
import { expect, it, vi } from "vite-plus/test";
import { MatterDelegation, type Delegation } from "~/domains/work/matter/MatterDelegation";
import { MatterWorkResults, type ReviewPosition } from "~/domains/work/matter/MatterWorkResults";
import MatterResourceView from "~/domains/work/matter/MatterResourceView";
import { useEnvironmentScope } from "~/environments/access";
import { usePrimaryEnvironmentId } from "~/environments/environments";
import {
  type OpenMatter,
  useMatterChange,
  useMatterRead,
} from "~/domains/work/matter/matterQueries";
import { useExodusDispatchCommand, useExodusDomainProjection } from "~/environments/exodus";
import { act, render } from "../../../render";

const documents = vi.hoisted(() => vi.fn());
vi.mock("~/rpc/atomHooks", async (original) => {
  const actual = await original<typeof import("~/rpc/atomHooks")>();
  return {
    ...actual,
    useAtomCommand: (command: { label: string }) =>
      command.label === "environment-data:workspace:documents" ? documents : vi.fn(),
  };
});
vi.mock(import("~/environments/exodus"), { spy: true });
vi.mock("~/environments/entities", async (original) => ({
  ...(await original<typeof import("~/environments/entities")>()),
  useProjects: () => [],
}));
vi.mock(import("~/domains/work/matter/matterQueries"));
vi.mock(import("~/environments/access"), { spy: true });
vi.mock(import("~/environments/environments"), { spy: true });
vi.mock("@exodus/client-runtime/transport/rpc", async (original) => {
  const actual = await original<typeof import("@exodus/client-runtime/transport/rpc")>();
  const { Atom } = await import("effect/reactivity");
  const generation = Atom.make(1);
  return { ...actual, environmentSessionGenerationAtom: () => generation };
});

const environmentId = EnvironmentId.make("local");
const botId = BotId.make("mira");
const matterId = "private";
const matter: OpenMatter = {
  kind: "open",
  canRequestWork: true,
  card: {
    matterId,
    title: "Private title",
    version: 3,
    status: "active",
    updatedAt: "2026-12-16",
    questions: [],
    outputs: [],
  },
  text: {
    title: "Private title",
    goal: "Private goal",
    decisions: "",
    progress: "",
    next: "",
    questions: [],
  },
  sources: [],
  evidence: [],
  discussions: [],
  shares: [],
};

function setup(withReport = false) {
  documents.mockReset();
  const conversationId = ConversationId.make("mira-main");
  const scope = { kind: "conversation", conversationId } as const;
  const bindingId = BindingId.make("mira-current");
  vi.mocked(useExodusDomainProjection).mockReturnValue({
    status: "ready",
    error: null,
    state: {
      ...emptyDomainProjectionState,
      conversations: {
        [conversationId]: {
          kind: "main",
          conversationId,
          botId,
          version: EntityVersion.make(1),
          createdAt: "2026-12-16",
          updatedAt: "2026-12-16",
        },
      },
      currentBindings: {
        [currentBindingKey(scope)]: {
          scope,
          bindingId,
          version: EntityVersion.make(11),
          updatedAt: "2026-12-16",
        },
      },
      bindings: {
        [bindingId]: {
          bindingId,
          conversationId,
          botId,
          kind: "bot_main",
          generation: PositiveInt.make(2),
          projectId: ProjectId.make("main-location"),
          threadId: ThreadId.make("mira-thread"),
          status: "valid",
          invalidationReason: null,
          version: EntityVersion.make(2),
          createdAt: "2026-12-16",
          updatedAt: "2026-12-16",
        },
      },
      workItems: withReport
        ? {
            [attempt.workItemId]: {
              workItemId: attempt.workItemId,
              title: null,
              goal: "Survey",
              completionCondition: "Report",
              origin: {
                conversationId,
                bindingId,
                messageId: null,
                initiator: { kind: "bot", botId },
                audience: { kind: "user_private" },
              },
              responsibleBotId: botId,
              projectId: ProjectId.make("worker-location"),
              currentAttemptId: attempt.attemptId,
              result,
              artifacts: [],
              status: "completed",
              version: EntityVersion.make(1),
              createdAt: "2026-12-16",
              updatedAt: "2026-12-16",
            },
          }
        : {},
      bots: {
        [botId]: {
          botId,
          name: "Mira",
          avatar: null,
          identityColor: "default",
          defaultModel: null,
          lifecycle: "active",
          deletionBarrierAt: null,
          isMain: false,
          version: EntityVersion.make(1),
          createdAt: "2026-12-16",
          updatedAt: "2026-12-16",
        },
      },
    },
  });
  const dispatch = vi.fn();
  vi.mocked(useExodusDispatchCommand).mockReturnValue(dispatch);
  return dispatch;
}

function Compose({ current = matter }: { current?: OpenMatter }) {
  const [state, setState] = useState<Delegation | null>(null);
  const [busy, setBusy] = useState(false);
  return (
    <GTProvider locale="en" translations={{ en: {} }}>
      <MatterDelegation
        environmentId={environmentId}
        matter={current}
        state={state}
        onChange={setState}
        busy={busy}
        onBusy={setBusy}
        refresh={vi.fn()}
      />
    </GTProvider>
  );
}

it("keeps linked documents private when delegating and replays the identical unknown request", async () => {
  const dispatch = setup().mockRejectedValue(new Error("lost receipt"));
  const linked = {
    ...matter,
    card: { ...matter.card, outputs: [{ documentId: "notes", title: "Private notes" }] },
  };
  await using screen = await render(<Compose current={linked} />, { router: false });
  await screen.getByRole("button", { name: "Ask a Bot in Main" }).click();
  await expect.element(screen.getByText(/Send a new request after edits/)).toBeVisible();
  const message = screen.getByRole("textbox");
  await expect.element(message).toHaveValue("");
  await message.fill("Check the measurements");
  await expect.element(screen.getByRole("button", { name: "Send to Main" })).toBeDisabled();
  await screen.getByRole("button", { name: "Mira" }).click();
  await screen.getByRole("button", { name: "Send to Main" }).click();
  await expect.element(message).toBeDisabled();
  expect(dispatch.mock.calls[0]?.[0]).toBe(environmentId);
  const envelope = dispatch.mock.calls[0]?.[1];
  expect(envelope.command).toBe("main.send");
  expect(envelope.expectedVersion).toBe(11);
  expect(envelope.payload).toEqual({
    botId,
    text: "Check the measurements",
    matterWork: { matterId, expectedVersion: 3 },
  });
  await screen.getByRole("button", { name: "Replay request" }).click();
  expect(dispatch.mock.calls[1]?.[1]).toBe(envelope);
});

it("requires confirmation after conflict and lets the owner discard the retained draft", async () => {
  const dispatch = setup().mockImplementation(async (_, envelope) => ({
    _tag: "Success",
    value: {
      command: "main.send",
      requestId: envelope.requestId,
      outcome: { kind: "error", error: { _tag: "version_conflict" } },
    },
  }));
  await using screen = await render(<Compose current={{ ...matter, canRequestWork: false }} />, {
    router: false,
  });
  expect(screen.container.textContent).toBe("");
  await screen.rerender(<Compose />);
  await screen.getByRole("button", { name: "Ask a Bot in Main" }).click();
  await screen.getByRole("button", { name: "Mira" }).click();
  await screen.getByRole("textbox").fill("Check the measurements");
  await screen.getByRole("button", { name: "Send to Main" }).click();
  const confirm = screen.getByRole("button", { name: /Confirm the latest version/ });
  await expect.element(confirm).toBeDisabled();
  await screen.rerender(<Compose current={{ ...matter, card: { ...matter.card, version: 4 } }} />);
  await expect.element(screen.getByRole("textbox")).toHaveValue("Check the measurements");
  await confirm.click();
  await expect.element(screen.getByRole("button", { name: "Send to Main" })).toBeEnabled();
  await screen.getByRole("button", { name: "Cancel" }).click();
  expect(dispatch).toHaveBeenCalledTimes(1);
});

const result = { sourceId: SourceId.make("original"), revision: Revision.make(2) };
const next = SourcePageCursor.make("second");
const attempt = {
  attemptId: WorkAttemptId.make("first"),
  workItemId: WorkItemId.make("survey"),
  matterVersion: 1,
  ordinal: 1,
  archived: true,
  responsibleBotId: botId,
  isCurrentAttempt: false,
  result,
  unavailable: false,
  outcome: "completed",
} as const;

function review(items: Extract<MatterQueryResult, { kind: "workResults" }>["items"]) {
  setup();
  const change = vi.fn<ReturnType<typeof useMatterChange>>().mockResolvedValue({
    matterId,
    version: matter.card.version,
  });
  vi.mocked(useMatterChange).mockReturnValue(change);
  const read = vi.mocked(useMatterRead).mockReset();
  read.mockImplementation((_, input) => ({
    data:
      input?.action === "workResults"
        ? { kind: "workResults", items }
        : input?.action === "readWorkResult"
          ? {
              kind: "readWorkResult",
              page: {
                kind: "page",
                source: result,
                text: input.cursor === next ? "Last page" : "First page",
                nextCursor: input.cursor === next ? null : next,
              },
            }
          : null,
    error: null,
    failure: null,
    dataUpdatedAt: 0,
    isPending: false,
    isSuccess: true,
    refresh: vi.fn(),
  }));
  function Results() {
    const [position, onPosition] = useState<ReviewPosition>("closed");
    return (
      <GTProvider locale="en" translations={{ en: {} }}>
        <MatterWorkResults
          position={position}
          onPosition={onPosition}
          failure={null}
          onFailure={vi.fn()}
          environmentId={environmentId}
          card={matter.card}
          canEdit
          busy={false}
          onBusy={vi.fn()}
        />
      </GTProvider>
    );
  }
  return { ui: <Results />, change, read };
}

it("continues an attributed report only on request and keeps the Bot's Main location", async () => {
  const { ui } = review([attempt]);
  const dispatch = setup().mockResolvedValue(undefined);
  await using screen = await render(ui, { router: false });
  await screen.getByRole("button", { name: "Review work results" }).click();
  await screen.getByRole("button", { name: "Read original result" }).click();
  expect(dispatch).not.toHaveBeenCalled();
  await screen.getByRole("button", { name: "Continue this matter with Mira" }).click();
  expect(dispatch).toHaveBeenCalledExactlyOnceWith(
    environmentId,
    expect.objectContaining({
      command: "segment.switchProject",
      expectedVersion: 11,
      payload: { botId, projectId: "main-location", matterId },
    }),
  );
});

it("uses the result list's current attempt even when the live projection is stale", async () => {
  const { ui } = review([
    { ...attempt, archived: false },
    {
      ...attempt,
      attemptId: WorkAttemptId.make("current"),
      ordinal: 2,
      archived: false,
      isCurrentAttempt: true,
    },
  ]);
  setup(true);
  await using screen = await render(ui, { router: false });
  await screen.getByRole("button", { name: "Review work results" }).click();
  expect(
    [...screen.container.querySelectorAll('[data-slot="matter-brief"]')].map((row) =>
      row.textContent?.includes("Earlier attempt"),
    ),
  ).toEqual([true, false]);
  expect(screen.container.textContent).not.toContain("Late result · archived");
});

it("reads an archived attempt without a Bot attribution through its last pinned page before acknowledging that result", async () => {
  const { ui, change, read } = review([{ ...attempt, responsibleBotId: null }]);
  await using screen = await render(ui, { router: false });
  expect(read).not.toHaveBeenCalled();
  await screen.getByRole("button", { name: "Review work results" }).click();
  expect(read).toHaveBeenCalledWith(environmentId, { action: "workResults", matterId });
  expect(screen.container.textContent).toContain("Earlier attempt");
  expect(screen.container.textContent).not.toContain("First page");
  await screen.getByRole("button", { name: "Read original result" }).click();
  const request = { action: "readWorkResult", matterId, attemptId: attempt.attemptId, result };
  expect(read).toHaveBeenCalledWith(environmentId, { ...request, cursor: null });
  expect(screen.container.textContent).toContain("First page");
  expect(screen.container.textContent).not.toContain("Continue this matter");
  expect(screen.container.textContent).not.toContain("Mark this attempt reviewed");
  await screen.getByRole("button", { name: "Next page of result" }).click();
  expect(read).toHaveBeenCalledWith(environmentId, { ...request, cursor: next });
  expect(screen.container.textContent).toContain("Last page");
  expect(change).not.toHaveBeenCalled();
  await screen.getByRole("button", { name: "Mark this attempt reviewed" }).click();
  expect(change).toHaveBeenCalledExactlyOnceWith({
    action: "acknowledgeResult",
    requestId: expect.any(String),
    matterId,
    expectedVersion: 3,
    attemptId: attempt.attemptId,
    result,
  });
});

it("permits explicit review of a textless failure while keeping unknown and unavailable attempts blocked", async () => {
  const failure = { ...attempt, outcome: "failed", result: null } as const;
  const { ui, change, read } = review([
    failure,
    { ...failure, attemptId: WorkAttemptId.make("second"), ordinal: 2, outcome: "unknown" },
    { ...failure, attemptId: WorkAttemptId.make("third"), ordinal: 3, unavailable: true },
  ]);
  await using screen = await render(ui, { router: false });
  await screen.getByRole("button", { name: "Review work results" }).click();
  expect(screen.container.textContent).toContain("Outcome unknown");
  expect(screen.container.textContent).toContain("Result unavailable");
  expect(screen.container.textContent).not.toContain("Mark this attempt reviewed");
  await screen.getByRole("button", { name: "Check outcome" }).click();
  expect(change).not.toHaveBeenCalled();
  await screen.getByRole("button", { name: "Mark this attempt reviewed" }).click();
  expect(change).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      action: "acknowledgeResult",
      attemptId: attempt.attemptId,
      result: null,
    }),
  );
  expect(read.mock.calls.some(([, query]) => query?.action === "readWorkResult")).toBe(false);
});

it("discards a mismatched revision without exposing its text or offering review", async () => {
  const { ui, change } = review([
    { ...attempt, result: { ...result, revision: Revision.make(1) } },
  ]);
  await using screen = await render(ui, { router: false });
  await screen.getByRole("button", { name: "Review work results" }).click();
  await screen.getByRole("button", { name: "Read original result" }).click();
  await expect.element(screen.getByRole("alert")).toBeVisible();
  expect(screen.container.textContent).not.toMatch(/First page|Mark this attempt reviewed/);
  expect(change).not.toHaveBeenCalled();
});

type DetailPhase =
  | "ready"
  | "loading"
  | "offline"
  | "denied"
  | "processed"
  | "restored"
  | "revised"
  | "resultsLoading";

function ownerDetail(
  opened: OpenMatter = matter,
  items?: Extract<MatterQueryResult, { kind: "workResults" }>["items"],
) {
  const dispatch = setup();
  const change = vi.fn<ReturnType<typeof useMatterChange>>().mockResolvedValue(null);
  vi.mocked(useMatterChange).mockReturnValue(change);
  vi.mocked(useEnvironmentScope).mockReturnValue(true);
  vi.mocked(usePrimaryEnvironmentId).mockReturnValue(environmentId);
  const registry = AtomRegistry.make();
  const phase = Atom.make<DetailPhase>("ready");
  const refresh = vi.fn();
  const failure = { ...attempt, result: null, outcome: "failed" } as const;
  vi.mocked(useMatterRead).mockImplementation(function useTestRead(_, input) {
    const current = useAtomValue(phase);
    const denied = current === "denied";
    const error = denied || current === "offline";
    const pending =
      current === "loading" || (current === "resultsLoading" && input?.action === "workResults");
    return {
      data:
        pending || error
          ? null
          : input?.action === "open"
            ? current === "restored"
              ? matter
              : opened
            : input?.action === "workResults"
              ? {
                  kind: "workResults",
                  items:
                    current === "processed"
                      ? []
                      : current === "revised"
                        ? [{ ...attempt, result: { ...result, revision: Revision.make(7) } }]
                        : (items ?? [failure]),
                }
              : input?.action === "readWorkResult"
                ? {
                    kind: "readWorkResult",
                    page: {
                      kind: "page",
                      source: result,
                      text: input.cursor === next ? "Final report page" : "Initial report page",
                      nextCursor: input.cursor === next ? null : next,
                    },
                  }
                : null,
      dataUpdatedAt: 0,
      isPending: pending,
      isSuccess: !pending && !error,
      error: error ? "Cannot read matter" : null,
      failure: denied
        ? new EnvironmentAuthorizationError({
            requiredScope: AuthOrchestrationReadScope,
            message: "Access denied",
          })
        : null,
      refresh,
    };
  });
  return {
    dispatch,
    change,
    refresh,
    set: (value: DetailPhase) => registry.set(phase, value),
    ui: (
      <RegistryContext value={registry}>
        <GTProvider locale="en" translations={{ en: {} }}>
          <MatterResourceView
            resource={{ kind: "matter", matterId }}
            container="resources"
            visible
          />
        </GTProvider>
      </RegistryContext>
    ),
    [Symbol.dispose]: () => registry.dispose(),
  };
}

it("stops only the versioned work offered by the host and hides controls while refreshing", async () => {
  const payload = { workItemId: attempt.workItemId, expectedVersion: EntityVersion.make(8) };
  const other = {
    workItemId: WorkItemId.make("other"),
    expectedVersion: EntityVersion.make(3),
  };
  using detail = ownerDetail({
    ...matter,
    workControl: {
      kind: "workControl",
      items: [
        {
          workItemId: attempt.workItemId,
          attemptId: null,
          status: "waiting",
          waitingReason: "project_grant_approval",
          phase: null,
          control: "blocked",
          stop: { command: "work.cancel", payload },
        },
        {
          workItemId: other.workItemId,
          attemptId: WorkAttemptId.make("other-attempt"),
          status: "running",
          waitingReason: null,
          phase: "dispatch_unknown",
          control: "allowed",
          stop: { command: "work.cancel", payload: other },
        },
      ],
    },
  });
  detail.dispatch
    .mockRejectedValueOnce(new Error("lost"))
    .mockRejectedValueOnce(new Error("other lost"))
    .mockImplementationOnce(async (_, command) => ({
      _tag: "Success",
      value: {
        command: "work.cancel",
        requestId: command.requestId,
        outcome: { kind: "success", value: { workItem: { workItemId: payload.workItemId } } },
      },
    }));
  await using screen = await render(detail.ui, { router: false });
  await expect
    .element(screen.getByText(/Waiting for project access · New actions blocked/))
    .toBeVisible();
  await expect.element(screen.getByText(/Dispatch unknown/)).toBeVisible();
  const stopFor = (name: WorkItemId) =>
    screen.getByRole("group", { name }).getByRole("button", { name: "Stop work" });
  const stop = stopFor(payload.workItemId);
  await expect.element(stopFor(other.workItemId)).toBeEnabled();
  await stop.click();
  const command = detail.dispatch.mock.calls[0]?.[1];
  expect(command).toMatchObject({ command: "work.cancel", payload });
  await expect.element(screen.getByText(/Stop not confirmed/)).toBeVisible();
  await stopFor(other.workItemId).click();
  expect(detail.dispatch.mock.calls[1]?.[1]).toMatchObject({
    command: "work.cancel",
    payload: other,
  });
  await act(() => detail.set("loading"));
  await expect.element(stop).not.toBeInTheDocument();
  await expect.element(stopFor(other.workItemId)).not.toBeInTheDocument();
  await act(() => detail.set("ready"));
  await stop.click();
  expect(detail.dispatch.mock.calls[2]?.[1]).toBe(command);
  await expect.element(screen.getByText(/Stop request accepted/)).toBeVisible();
  await expect.element(stop).toBeDisabled();
  await expect.element(stopFor(other.workItemId)).toBeEnabled();
  expect(detail.refresh).toHaveBeenCalledTimes(3);
});

it("explains decision and pause effects and submits the current matter version", async () => {
  using detail = ownerDetail();
  await using screen = await render(detail.ui, { router: false });
  await screen.getByRole("button", { name: "Edit", exact: true }).click();
  await screen.getByRole("textbox", { name: "Decisions" }).fill("Analysis only");
  await expect.element(screen.getByText(/Changing decisions can block new actions/)).toBeVisible();
  await screen.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect.element(screen.getByText(/Pausing or completing ends collaboration/)).toBeVisible();
  await screen.getByRole("button", { name: "Pause matter" }).click();
  expect(detail.change).toHaveBeenCalledExactlyOnceWith({
    action: "status",
    status: "paused",
    matterId,
    expectedVersion: 3,
    requestId: expect.any(String),
  });
});

it("keeps a lost Main receipt through temporary failure but discards it on explicit denial", async () => {
  using detail = ownerDetail();
  detail.dispatch.mockRejectedValue(new Error("lost"));
  await using screen = await render(detail.ui, { router: false });
  const compose = screen.getByRole("button", { name: "Ask a Bot in Main" });
  await compose.click();
  await screen.getByRole("button", { name: "Mira" }).click();
  await screen.getByRole("textbox").fill("Private message");
  await screen.getByRole("button", { name: "Send to Main" }).click();
  await expect.element(screen.getByRole("button", { name: "Replay request" })).toBeVisible();
  await act(() => detail.set("offline"));
  await act(() => detail.set("ready"));
  await expect.element(screen.getByRole("textbox")).toHaveValue("Private message");
  await expect.element(screen.getByRole("button", { name: "Replay request" })).toBeVisible();
  await act(() => detail.set("denied"));
  await act(() => detail.set("ready"));
  expect(screen.container.textContent).not.toContain("Replay request");
  await compose.click();
  await expect.element(screen.getByRole("textbox")).toHaveValue("");
});

it("ignores a late Main response after access is lost and restored", async () => {
  using detail = ownerDetail();
  const late = Promise.withResolvers<unknown>();
  detail.dispatch.mockReturnValue(late.promise);
  await using screen = await render(detail.ui, { router: false });
  const compose = screen.getByRole("button", { name: "Ask a Bot in Main" });
  await compose.click();
  await screen.getByRole("button", { name: "Mira" }).click();
  await screen.getByRole("textbox").fill("Old message");
  await screen.getByRole("button", { name: "Send to Main" }).click();
  await act(() => detail.set("denied"));
  await act(() => detail.set("ready"));
  await compose.click();
  await screen.getByRole("textbox").fill("New draft");
  await act(async () => {
    late.resolve({
      _tag: "Success",
      value: {
        command: "main.send",
        requestId: detail.dispatch.mock.calls[0]?.[1].requestId,
        outcome: { kind: "error", error: { _tag: "version_conflict" } },
      },
    });
    await late.promise;
  });
  await expect.element(screen.getByRole("textbox")).toHaveValue("New draft");
  expect(detail.refresh).not.toHaveBeenCalled();
});

it.each(["unknown", "version_conflict"] as const)(
  "keeps a %s review notice through detail refresh without treating absence as success",
  async (reason) => {
    using detail = ownerDetail();
    vi.mocked(useMatterChange).mockImplementation((_, onFailure) => async () => {
      onFailure?.(reason);
      detail.set("loading");
      return null;
    });
    await using screen = await render(detail.ui, { router: false });
    await screen.getByRole("button", { name: "Review work results" }).click();
    await screen.getByRole("button", { name: "Check outcome" }).click();
    await screen.getByRole("button", { name: "Mark this attempt reviewed" }).click();
    await expect.element(screen.getByText("Loading…")).toBeVisible();
    await act(() => detail.set("ready"));
    const notice = reason === "unknown" ? "Review outcome unknown." : "The review was rejected.";
    const alert = screen.getByRole("alert");
    const pending = "Still pending. Check this attempt again.";
    const missing = "The original result is no longer listed. Review cannot be verified.";
    await expect.element(alert).toHaveTextContent(`${notice} Dismiss`);
    expect(screen.container.textContent).toContain(pending);
    expect(screen.container.textContent).not.toContain("Mark this attempt reviewed");
    await act(() => detail.set("processed"));
    await expect.element(alert).toHaveTextContent(`${notice} ${missing}Dismiss`);
    expect(screen.container.textContent).not.toContain(pending);
    expect(screen.container.textContent).toContain("No work results pending review.");
    await act(() => detail.set("denied"));
    await act(() => detail.set("ready"));
    expect(screen.container.textContent).not.toContain(notice);
    expect(screen.container.textContent).not.toContain(missing);
    expect(screen.container.textContent).not.toContain(pending);
  },
);

it("retains collaboration choices and the pinned report page through refresh, then clears on denial", async () => {
  using detail = ownerDetail(matter, [attempt]);
  await using screen = await render(detail.ui, { router: false });
  await screen.getByRole("button", { name: /Only me/ }).click();
  await screen.getByRole("button", { name: "Mira" }).click();
  await screen.getByText("Ongoing collaboration", { exact: true }).click();
  const read = screen.getByRole("checkbox", { name: "Progress", exact: true });
  await read.click();
  const append = screen.getByRole("checkbox", { name: "Append to progress" });
  await append.click();
  await screen.getByRole("button", { name: "Review work results" }).click();
  await screen.getByRole("button", { name: "Read original result" }).click();
  await screen.getByRole("button", { name: "Next page of result" }).click();
  const page = screen.getByText("Final report page");
  await expect.element(page).toBeVisible();
  for (const phase of ["resultsLoading", "loading"] as const) {
    await act(() => detail.set(phase));
    await expect.element(page).not.toBeInTheDocument();
    await expect
      .element(screen.getByRole("button", { name: "Mark this attempt reviewed" }))
      .not.toBeInTheDocument();
    await act(() => detail.set("ready"));
    await expect.element(page).toBeVisible();
    await expect.element(append).toBeChecked();
  }
  await act(() => detail.set("revised"));
  await expect.element(page).not.toBeInTheDocument();
  await act(() => detail.set("ready"));
  await expect.element(page).not.toBeInTheDocument();
  await act(() => detail.set("denied"));
  await act(() => detail.set("ready"));
  await expect.element(append).not.toBeInTheDocument();
  await expect
    .element(screen.getByRole("button", { name: "Review work results" }))
    .toHaveAttribute("aria-expanded", "false");
});

it("saves a single document link with the unsaved text and never shares it", async () => {
  using detail = ownerDetail();
  documents.mockResolvedValueOnce({
    _tag: "Success",
    value: { kind: "list", documents: [{ documentId: "plan", title: "Route notes" }] },
  });
  await using screen = await render(detail.ui, { router: false });
  await screen.getByRole("button", { name: "Edit", exact: true }).click();
  await screen.getByRole("textbox", { name: "Goal" }).fill("Plan the journey");
  await screen.getByRole("button", { name: "Choose a workbench document" }).click();
  await screen.getByRole("button", { name: "Route notes" }).click();
  await screen.getByRole("textbox", { name: "Next step" }).fill("Buy tickets");
  expect(detail.change).not.toHaveBeenCalled();
  await screen.getByRole("button", { name: "Save", exact: true }).click();
  expect(detail.change).toHaveBeenCalledExactlyOnceWith({
    action: "editText",
    matterId,
    expectedVersion: 3,
    requestId: expect.any(String),
    addDocumentId: "plan",
    text: { ...matter.text, goal: "Plan the journey", next: "Buy tickets" },
  });
  expect(detail.dispatch).not.toHaveBeenCalled();
});

it("removes one unavailable link by its original index and blocks a stale retry after recovery", async () => {
  using detail = ownerDetail({ ...matter, unavailableDocumentIndices: [4] });
  await using screen = await render(detail.ui, { router: false });
  await screen.getByRole("button", { name: "Edit", exact: true }).click();
  await screen.getByRole("button", { name: "Unlink unavailable document 5" }).click();
  const save = screen.getByRole("button", { name: "Save", exact: true });
  await save.click();
  expect(detail.change).toHaveBeenCalledExactlyOnceWith({
    action: "editText",
    matterId,
    expectedVersion: 3,
    requestId: expect.any(String),
    removeUnavailableDocumentIndex: 4,
    text: matter.text,
  });
  await act(() => detail.set("restored"));
  await expect.element(save).toBeDisabled();
  await screen.getByRole("button", { name: "Cancel document change" }).click();
  await expect.element(save).toBeEnabled();
});

it("compares the adopted version on demand and hides it when the current document becomes unreadable", async () => {
  const doc = {
    kind: "available",
    documentId: "notes",
    title: "Trip plan",
    digest: "a".repeat(64),
  } as const;
  using detail = ownerDetail(matter, [
    { ...attempt, documents: [{ kind: "unavailable" }, doc, { kind: "unavailable" }] },
  ]);
  const current = {
    _tag: "Success",
    value: {
      kind: "read",
      document: { documentId: doc.documentId },
      digest: "b".repeat(64),
      contents: "Current route",
    },
  };
  documents
    .mockResolvedValueOnce(current)
    .mockResolvedValueOnce(current)
    .mockResolvedValueOnce({
      _tag: "Success",
      value: { kind: "version", digest: doc.digest, contents: "Original route" },
    })
    .mockResolvedValueOnce({ _tag: "Success", value: { kind: "denied" } });
  await using screen = await render(detail.ui, { router: false });
  await screen.getByRole("button", { name: "Review work results" }).click();
  await expect.element(screen.getByText("Document unavailable")).toBeVisible();
  expect(documents).not.toHaveBeenCalled();
  await screen.getByText(/Trip plan.*aaaaaaaaaaaa/).click();
  await expect.element(screen.getByText("Current route")).toBeVisible();
  await expect.element(screen.getByText(/Changed since delegation/)).toBeVisible();
  await screen.getByRole("button", { name: "View adopted version" }).click();
  await expect.element(screen.getByText("Original route")).toBeVisible();
  expect(documents).toHaveBeenLastCalledWith({
    environmentId,
    input: { action: "version", documentId: doc.documentId, digest: doc.digest },
  });
  await screen.getByRole("button", { name: "View current document" }).click();
  await expect.element(screen.getByText("Could not read the document.")).toBeVisible();
  expect(screen.container.textContent).not.toContain("Original route");
});

it("unlinks only the selected readable document without replacing hidden references", async () => {
  using detail = ownerDetail({
    ...matter,
    card: { ...matter.card, outputs: [{ documentId: "route", title: "Route notes" }] },
    unavailableDocumentIndices: [0],
  });
  await using screen = await render(detail.ui, { router: false });
  await screen.getByRole("button", { name: "Edit", exact: true }).click();
  await screen.getByRole("button", { name: "Unlink Route notes" }).click();
  await screen.getByRole("button", { name: "Save", exact: true }).click();
  expect(detail.change).toHaveBeenCalledExactlyOnceWith({
    action: "editText",
    matterId,
    expectedVersion: 3,
    requestId: expect.any(String),
    removeDocumentId: "route",
    text: matter.text,
  });
  expect(documents).not.toHaveBeenCalled();
});
