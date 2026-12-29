import { emptyDomainProjectionState } from "@exodus/client-runtime/protocol/projection";
import {
  BotId,
  EntityVersion,
  EnvironmentId,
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
import { MatterWorkResults } from "~/domains/work/matter/MatterWorkResults";
import {
  type OpenMatter,
  useMatterChange,
  useMatterRead,
} from "~/domains/work/matter/matterQueries";
import { useExodusDispatchCommand, useExodusDomainProjection } from "~/environments/exodus";
import { render } from "../../../render";

vi.mock(import("~/environments/exodus"), { spy: true });
vi.mock(import("~/domains/work/matter/matterQueries"));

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

function setup() {
  vi.mocked(useExodusDomainProjection).mockReturnValue({
    status: "ready",
    error: null,
    state: {
      ...emptyDomainProjectionState,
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

it("sends only handwritten text to the selected Bot and replays the identical unknown request", async () => {
  const dispatch = setup().mockRejectedValue(new Error("lost receipt"));
  await using screen = await render(<Compose />, { router: false });
  await screen.getByRole("button", { name: "Ask a Bot in Main" }).click();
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
  const ui = (
    <GTProvider locale="en" translations={{ en: {} }}>
      <MatterWorkResults
        environmentId={environmentId}
        card={matter.card}
        canEdit
        busy={false}
        onBusy={vi.fn()}
      />
    </GTProvider>
  );
  return { ui, change, read };
}

it("reads an archived attempt through its last pinned page before acknowledging that result", async () => {
  const { ui, change, read } = review([attempt]);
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
