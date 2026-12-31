import type { RichReplayedView } from "@exodus/contracts/content";
import {
  RichActionId,
  RichComponentId,
  type RichViewActionReceipt,
  type RichViewServerActionEnvelope,
} from "@exodus/contracts/content";
import type { TimelineWindowItem } from "@exodus/contracts/conversation";
import {
  BindingId,
  ConversationId,
  EntityVersion,
  EnvironmentId,
  ProjectId,
  TurnItemId,
} from "@exodus/contracts/protocol/identity";
import * as Cause from "effect/Cause";
import { GTProvider } from "gt-react";
import { useEffect } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

const mocked = vi.hoisted(() => ({
  nextRequest: 0,
  listViews: vi.fn(),
  replayView: vi.fn(),
  saveView: vi.fn(),
  saveCommand: {},
  dispatch: vi.fn(),
}));

vi.mock("~/assets/assetUrls", () => ({
  useAssetUrlState: () => ({ _tag: "Pending" }),
  useAssetUrlRefresh: () => vi.fn(async () => null),
}));
vi.mock("~/environments/exodus", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/environments/exodus")>()),
  exodusStreams: {
    richContentList: {},
    richContentReplay: {},
    richContentSave: mocked.saveCommand,
  },
  newExodusRequestId: () => `fixture-request-${++mocked.nextRequest}`,
  useExodusDomainProjection: vi.fn(),
  useExodusObservationProjection: vi.fn(),
  useExodusDispatchCommand: () => mocked.dispatch,
}));
vi.mock("~/rpc/atomHooks", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/rpc/atomHooks")>()),
  useAtomCommand:
    (command: unknown) => (target: { readonly input?: { readonly viewId?: string } }) =>
      command === mocked.saveCommand
        ? mocked.saveView(target)
        : target.input && "viewId" in target.input
          ? mocked.replayView(target)
          : mocked.listViews(target),
}));

import { act, render } from "../../../render";
import ChatMarkdown from "~/domains/conversation/markdown/blocks/ChatMarkdown";
import { registerDefaultRichContent } from "~/domains/conversation/rich-content/registerDefaultRichContent";
import { createRichContentRegistry } from "~/domains/conversation/rich-content/registry/richContentRegistry";
import {
  renderTimelineRichContent,
  RichContentHost,
  useConversationRichViews,
} from "~/domains/conversation/rich-content/registry/RichContentHost";
import zh from "~/i18n/translations/zh.json";
import "~/index.css";

const ENV_ID = EnvironmentId.make("env-rich-live");
const CONV_ID = ConversationId.make("conv-rich-live");
const BINDING_ID = BindingId.make("bind-rich-live");
const PROJECT_ID = ProjectId.make("proj-rich-live");
const ISO_NOW = "2026-11-30T10:00:00.000Z";

function makeView(viewId: string, title: string, metricValue: string): RichReplayedView {
  return {
    viewId: viewId as RichReplayedView["viewId"],
    author: { kind: "system", originBindingId: BINDING_ID },
    conversationId: CONV_ID,
    roomId: null,
    workItemId: null,
    projectId: PROJECT_ID,
    sourceVersion: EntityVersion.make(1),
    title,
    state: {},
    nodes: [
      [
        "metric",
        {
          id: `metric-${viewId}` as RichComponentId,
          label: "Score",
          value: metricValue,
        },
      ],
    ],
    referencedSources: [],
    status: "active",
    savedName: null,
    pinned: false,
    reusable: false,
    savedAt: null,
    createdAt: ISO_NOW,
    updatedAt: ISO_NOW,
    deletedAt: null,
  };
}

function makeExodusUiRow(viewId: string): TimelineWindowItem {
  return {
    conversationId: CONV_ID,
    bindingId: BINDING_ID,
    projectId: PROJECT_ID,
    turnItemId: TurnItemId.make(`turn-${viewId}`),
    createdAt: ISO_NOW,
    item: {
      type: "dynamic_tool",
      toolName: "exodus_ui",
      output: { viewId },
    },
  } as unknown as TimelineWindowItem;
}

function LiveRichContentHarness({
  rows,
  registry,
}: {
  readonly rows: readonly TimelineWindowItem[];
  readonly registry: ReturnType<typeof createRichContentRegistry>;
}) {
  const richViews = useConversationRichViews(ENV_ID, CONV_ID);
  return (
    <GTProvider locale="en" translations={{ en: {} }}>
      <div>
        {rows.map((row) => (
          <div key={row.turnItemId}>
            {renderTimelineRichContent({
              row,
              environmentId: ENV_ID,
              persistedViewsById: richViews.viewsById,
              persistedViewsStatus: richViews.status,
              replayingViewIds: richViews.replayingViewIds,
              failedViewIds: richViews.failedViewIds,
              onRequestViewReplay: richViews.requestReplay,
              onSaveView: richViews.saveView,
              registry,
            })}
          </div>
        ))}
      </div>
    </GTProvider>
  );
}

function richViewsFixture() {
  mocked.listViews.mockReset();
  mocked.replayView.mockReset();
  mocked.saveView.mockReset();
  return {
    [Symbol.dispose]: () => {
      mocked.listViews.mockReset();
      mocked.replayView.mockReset();
      mocked.saveView.mockReset();
    },
  };
}

it("keeps the replayed table usable while a reply streams, then drops it when replay is withdrawn", async () => {
  const tableView: RichReplayedView = {
    ...makeView("schedule", "Schedule", ""),
    nodes: [
      [
        "table",
        {
          id: RichComponentId.make("schedule-table"),
          columns: [{ key: "task", label: "Task" }],
          rows: [
            { rowId: "r1", cells: { task: "Planning" } },
            { rowId: "r2", cells: { task: "Review" } },
          ],
          filterable: true,
          filterPlaceholder: "Filter table rows",
        },
      ],
    ],
  };
  const row = makeExodusUiRow(tableView.viewId);
  const registry = registerDefaultRichContent(createRichContentRegistry());
  const replay = vi.fn();
  mocked.dispatch.mockClear();
  const conversation = (
    text: string,
    before: boolean,
    status: "active" | "invalidated" | "missing",
    streaming = true,
  ) => {
    const card = (
      <div key={row.turnItemId}>
        {renderTimelineRichContent({
          row,
          environmentId: ENV_ID,
          registry,
          persistedViewsById: new Map(
            status === "missing" ? [] : [[tableView.viewId, { ...tableView, status }]],
          ),
          onRequestViewReplay: replay,
        })}
      </div>
    );
    const reply = <ChatMarkdown key="reply" text={text} cwd={undefined} isStreaming={streaming} />;
    return (
      <GTProvider locale="en" translations={{ en: {} }}>
        {before ? [reply, card] : [card, reply]}
      </GTProvider>
    );
  };
  await using screen = await render(conversation("First", false, "active"));
  const search = screen.getByRole("searchbox", { name: "Filter table rows" });
  await search.fill("Plan");
  const input = search.element() as HTMLInputElement;
  input.setSelectionRange(1, 3);
  for (const [text, streaming] of [
    ["First update", true],
    ["Final reply", false],
  ] as const) {
    await screen.rerender(conversation(text, true, "active", streaming));
    await expect.element(screen.getByText(text, { exact: true })).toBeVisible();
    await expect.element(search).toHaveFocus();
    expect(search.element()).toBe(input);
    expect([input.value, input.selectionStart, input.selectionEnd]).toEqual(["Plan", 1, 3]);
    await expect.element(screen.getByRole("cell", { name: "Planning" })).toBeVisible();
    await expect.element(screen.getByRole("cell", { name: "Review" })).not.toBeInTheDocument();
  }
  expect(mocked.dispatch).not.toHaveBeenCalled();
  expect(replay).not.toHaveBeenCalled();
  await screen.rerender(conversation("Final reply", true, "invalidated", false));
  await expect.element(screen.getByRole("status", { name: "View unavailable" })).toBeVisible();
  await expect.element(search).not.toBeInTheDocument();
  expect(replay).not.toHaveBeenCalled();
  await screen.rerender(conversation("Final reply", true, "missing", false));
  await expect.element(screen.getByText("Interactive view unavailable")).toBeVisible();
  await expect.element(search).not.toBeInTheDocument();
  expect(replay).toHaveBeenCalledExactlyOnceWith(tableView.viewId);
  expect(mocked.dispatch).not.toHaveBeenCalled();
});

describe("useConversationRichViews live L2 replay", () => {
  it("keeps a failed save editable, prevents duplicate writes while pending, and closes only on a saved receipt", async () => {
    using _fixture = richViewsFixture();
    const registry = registerDefaultRichContent(createRichContentRegistry());
    const view = makeView("retry-save", "Save Fixture", "1");
    const savedView = { ...view, savedName: "My view", reusable: true };
    const firstSave = Promise.withResolvers<{
      readonly _tag: "Success";
      readonly value: {
        readonly kind: "rejected";
        readonly viewId: string;
        readonly reason: string;
      };
    }>();
    mocked.listViews.mockResolvedValue({ _tag: "Success", value: { views: [view] } });
    mocked.saveView
      .mockImplementationOnce(() => firstSave.promise)
      .mockResolvedValueOnce({ _tag: "Success", value: { kind: "saved", view: savedView } })
      .mockResolvedValueOnce({ _tag: "Failure" });

    await using screen = await render(
      <LiveRichContentHarness rows={[makeExodusUiRow(view.viewId)]} registry={registry} />,
    );
    await screen.getByRole("button", { name: "Save view" }).click();
    const draft = screen.getByRole("textbox", { name: "Saved view name" });
    await draft.fill("My view");
    await screen.getByRole("checkbox", { name: "Allow cross-conversation reuse" }).click();
    const save = screen.getByRole("button", { name: "Save", exact: true });
    await save.click();
    const pin = screen.getByRole("button", { name: "Pin view" });
    await expect.element(pin).toBeDisabled();
    await expect.element(draft).toBeDisabled();
    expect(mocked.saveView).toHaveBeenCalledTimes(1);

    await act(async () => {
      firstSave.resolve({
        _tag: "Success",
        value: { kind: "rejected", viewId: view.viewId, reason: "Fixture rejection" },
      });
    });
    const error = screen.getByText("Could not save this view. Try again.", { exact: true });
    await expect.element(error).toBeVisible();
    await expect.element(draft).toHaveValue("My view");
    await expect
      .element(screen.getByRole("checkbox", { name: "Allow cross-conversation reuse" }))
      .toBeChecked();
    await save.click();
    await expect.element(draft).not.toBeInTheDocument();
    await expect.element(screen.getByText("My view", { exact: true })).toBeVisible();
    expect(mocked.saveView).toHaveBeenLastCalledWith({
      environmentId: ENV_ID,
      input: { conversationId: CONV_ID, viewId: view.viewId, savedName: "My view", reusable: true },
    });

    await pin.click();
    await expect.element(error).toBeVisible();
    await expect.element(pin).toHaveAttribute("aria-pressed", "false");
  });

  it("replays an exodus_ui card with shared matters and the current environment without a project and settles missing views once", async () => {
    using _fixture = richViewsFixture();
    const registry = registerDefaultRichContent(createRichContentRegistry());
    const title = "Shared matters and current environment";
    const liveView: RichReplayedView = {
      ...makeView("view-live-2", title, ""),
      projectId: null,
      nodes: [
        [
          "table",
          {
            id: RichComponentId.make("shared-matters"),
            columns: [
              { key: "matter", label: "Shared matter" },
              { key: "environment", label: "Current environment" },
            ],
            rows: [{ rowId: "r1", cells: { matter: "Review itinerary", environment: "Windows" } }],
          },
        ],
      ],
    };

    let resolveLiveReplay!: (value: {
      readonly _tag: "Success";
      readonly value: { readonly kind: "ready"; readonly view: RichReplayedView };
    }) => void;
    let resolveMissingReplay!: (value: {
      readonly _tag: "Success";
      readonly value: { readonly kind: "not_found"; readonly viewId: string };
    }) => void;

    mocked.listViews.mockResolvedValueOnce({ _tag: "Success", value: { views: [] } });
    mocked.replayView
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveLiveReplay = resolve;
          }),
      )
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveMissingReplay = resolve;
          }),
      );

    await using screen = await render(<LiveRichContentHarness rows={[]} registry={registry} />);
    await vi.waitFor(() => {
      expect(mocked.listViews).toHaveBeenCalledTimes(1);
    });

    const liveRow = { ...makeExodusUiRow(liveView.viewId), projectId: null };
    await screen.rerender(<LiveRichContentHarness rows={[liveRow]} registry={registry} />);

    await expect.element(screen.getByText("Loading interactive view")).toBeVisible();
    expect(mocked.replayView).toHaveBeenCalledTimes(1);
    expect(screen.container.textContent).not.toContain("Interactive view unavailable");

    await act(() => {
      resolveLiveReplay({ _tag: "Success", value: { kind: "ready", view: liveView } });
    });
    await expect.element(screen.getByText(title)).toBeVisible();
    await expect.element(screen.getByRole("cell", { name: "Review itinerary" })).toBeVisible();
    await expect.element(screen.getByRole("cell", { name: "Windows" })).toBeVisible();

    const missingRow = makeExodusUiRow("view-missing-3");
    await screen.rerender(
      <LiveRichContentHarness rows={[liveRow, missingRow]} registry={registry} />,
    );
    await expect.element(screen.getByText("Loading interactive view")).toBeVisible();
    expect(mocked.replayView).toHaveBeenCalledTimes(2);

    await act(() => {
      resolveMissingReplay({
        _tag: "Success",
        value: { kind: "not_found", viewId: "view-missing-3" },
      });
    });
    await expect.element(screen.getByText("Interactive view unavailable")).toBeVisible();
    expect(
      screen.container
        .querySelector('[data-view-id="view-missing-3"]')
        ?.getAttribute("data-view-replay-status"),
    ).toBe("unavailable");
    expect(mocked.listViews).toHaveBeenCalledTimes(1);
    expect(mocked.replayView).toHaveBeenCalledTimes(2);
  });

  it("allows a newly observed viewId to perform its bounded lookup after an initial list failure", async () => {
    using _fixture = richViewsFixture();
    const registry = registerDefaultRichContent(createRichContentRegistry());
    const recoveredView = makeView("view-after-initial-error", "Recovered After Error", "99%");

    let resolveRecovery!: (value: {
      readonly _tag: "Success";
      readonly value: { readonly kind: "ready"; readonly view: RichReplayedView };
    }) => void;

    mocked.listViews.mockResolvedValueOnce({ _tag: "Failure" });
    mocked.replayView.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveRecovery = resolve;
        }),
    );

    await using screen = await render(<LiveRichContentHarness rows={[]} registry={registry} />);
    await vi.waitFor(() => {
      expect(mocked.listViews).toHaveBeenCalledTimes(1);
    });

    const newRow = makeExodusUiRow("view-after-initial-error");
    await screen.rerender(<LiveRichContentHarness rows={[newRow]} registry={registry} />);

    await expect.element(screen.getByText("Loading interactive view")).toBeVisible();
    expect(
      screen.container
        .querySelector('[data-view-id="view-after-initial-error"]')
        ?.getAttribute("data-view-replay-status"),
    ).toBe("loading");
    expect(mocked.replayView).toHaveBeenCalledTimes(1);

    await act(() => {
      resolveRecovery({ _tag: "Success", value: { kind: "ready", view: recoveredView } });
    });
    await expect.element(screen.getByText("Recovered After Error")).toBeVisible();
    await expect.element(screen.getByText("99%")).toBeVisible();
  });

  it("distinguishes on-demand lookup failure from confirmed absence and resolves live on manual Retry", async () => {
    using _fixture = richViewsFixture();
    const registry = registerDefaultRichContent(createRichContentRegistry());
    const retriedView = makeView("view-retry-1", "Retried Live Metrics", "42ms");

    let resolveFailedLookup!: (value: { readonly _tag: "Failure" }) => void;
    let resolveRetryLookup!: (value: {
      readonly _tag: "Success";
      readonly value: { readonly kind: "ready"; readonly view: RichReplayedView };
    }) => void;

    mocked.listViews.mockResolvedValueOnce({ _tag: "Success", value: { views: [] } });
    mocked.replayView
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveFailedLookup = resolve;
          }),
      )
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveRetryLookup = resolve;
          }),
      );

    await using screen = await render(<LiveRichContentHarness rows={[]} registry={registry} />);
    await vi.waitFor(() => {
      expect(mocked.listViews).toHaveBeenCalledTimes(1);
    });

    const row = makeExodusUiRow("view-retry-1");
    await screen.rerender(<LiveRichContentHarness rows={[row]} registry={registry} />);
    await expect.element(screen.getByText("Loading interactive view")).toBeVisible();
    expect(mocked.replayView).toHaveBeenCalledTimes(1);

    await act(() => {
      resolveFailedLookup({ _tag: "Failure" });
    });
    await expect.element(screen.getByText("Could not load interactive view")).toBeVisible();
    expect(
      screen.container
        .querySelector('[data-view-id="view-retry-1"]')
        ?.getAttribute("data-view-replay-status"),
    ).toBe("error");
    expect(screen.container.textContent).not.toContain(
      "This interactive view is not available in persisted replay.",
    );
    expect(mocked.listViews).toHaveBeenCalledTimes(1);
    expect(mocked.replayView).toHaveBeenCalledTimes(1);

    await screen.getByRole("button", { name: "Retry" }).click();
    await expect.element(screen.getByText("Loading interactive view")).toBeVisible();
    expect(mocked.replayView).toHaveBeenCalledTimes(2);

    await act(() => {
      resolveRetryLookup({ _tag: "Success", value: { kind: "ready", view: retriedView } });
    });
    await expect.element(screen.getByText("Retried Live Metrics")).toBeVisible();
    await expect.element(screen.getByText("42ms")).toBeVisible();
  });
});

it("shows localized compact notices for incomplete rich previews in a narrow conversation", async () => {
  const registry = registerDefaultRichContent(createRichContentRegistry());
  const view: RichReplayedView = {
    ...makeView("saved-fallback", "已保存的回复", "12ms"),
    nodes: [
      [
        "degraded",
        {
          id: RichComponentId.make("incomplete-table"),
          originalKind: "table",
          reason: "invalid_schema",
        },
      ],
      [
        "degraded",
        {
          id: RichComponentId.make("incomplete-options"),
          originalKind: "choice",
          reason: "invalid_schema",
        },
      ],
      [
        "table",
        {
          id: RichComponentId.make("complete-table"),
          columns: [{ key: "schedule", label: "安排" }],
          rows: [{ rowId: "row-1", cells: { schedule: "周五更新" } }],
        },
      ],
    ],
  };

  const container = document.createElement("div");
  container.style.width = "420px";
  const viewIn = (locale: "en" | "zh") => (
    <GTProvider key={locale} locale={locale} translations={{ en: {}, zh }}>
      <div data-exodus-shell="" data-exodus-theme="ember">
        <RichContentHost view={view} registry={registry} />
      </div>
    </GTProvider>
  );
  await using screen = await render(viewIn("zh"), { container });

  const verifyNotices = async (tableLabel: string, compareLabel: string, hint: string) => {
    const tableNotice = screen.getByRole("status", { name: tableLabel });
    const compareNotice = screen.getByRole("status", { name: compareLabel });
    const validCell = screen.getByRole("cell", { name: "周五更新" });
    await expect.element(tableNotice).toHaveAccessibleDescription(hint);
    await expect.element(compareNotice).toHaveAccessibleDescription(hint);
    await expect.element(validCell).toBeVisible();

    const first = tableNotice.element();
    const second = compareNotice.element();
    expect(first.getBoundingClientRect().bottom).toBeLessThan(second.getBoundingClientRect().top);
    expect(second.getBoundingClientRect().bottom).toBeLessThan(
      validCell.element().getBoundingClientRect().top,
    );
    for (const notice of [first, second]) {
      const detail = notice.querySelector<HTMLElement>('[data-slot="rich-fallback-detail"]')!;
      const lineHeight = Number.parseFloat(getComputedStyle(detail).lineHeight);
      expect(lineHeight).toBeGreaterThan(0);
      expect(detail.getBoundingClientRect().height).toBeLessThanOrEqual(3 * lineHeight + 1);
      expect(detail.scrollHeight).toBeLessThanOrEqual(detail.clientHeight + 1);
      expect(notice.scrollWidth).toBeLessThanOrEqual(notice.clientWidth + 1);
      expect(getComputedStyle(notice).backgroundColor).toBe("rgba(0, 0, 0, 0)");
    }
  };

  await verifyNotices(
    "表格无法显示",
    "方案对比无法显示",
    "部分数据缺失或格式有误。可以请 Bot 改用纯文本说明。",
  );
  await screen.rerender(viewIn("en"));
  await verifyNotices(
    "Table unavailable",
    "Comparison unavailable",
    "Some data is missing or invalid. Ask the Bot to show it in plain text.",
  );
});

it("folds a persisted committed receipt into the matching @Submit button and sends continue actions", async () => {
  const buttonId = RichComponentId.make("submit-choice");
  const view: RichReplayedView = {
    ...makeView("choice-late-receipt", "Checklist", "1"),
    state: { target: "default" },
    nodes: [
      [
        "choice",
        {
          id: RichComponentId.make("quality-checklist"),
          bind: "target",
          mode: "single",
          options: [
            { optionId: "default", label: "Default path" },
            { optionId: "saved", label: "Saved path" },
          ],
        },
      ],
      [
        "button",
        {
          id: buttonId,
          label: "Continue",
          action: ["@Submit", { include: ["target"], actionKind: "continue" }],
        },
      ],
    ],
  };
  const registry = registerDefaultRichContent(createRichContentRegistry());
  mocked.dispatch.mockReset();

  const renderCard = (actionReceipts: RichViewActionReceipt[] = []) => (
    <GTProvider locale="en" translations={{ en: {} }}>
      {renderTimelineRichContent({
        row: makeExodusUiRow(view.viewId),
        environmentId: ENV_ID,
        persistedViewsById: new Map([[view.viewId, view]]),
        actionReceipts,
        registry,
      })}
    </GTProvider>
  );

  await using screen = await render(renderCard());
  await expect
    .element(screen.getByRole("radio", { name: /Default path/ }))
    .toHaveAttribute("aria-checked", "true");

  await screen.rerender(
    renderCard([
      {
        actionId: RichActionId.make("previous-save"),
        viewId: view.viewId,
        componentId: buttonId,
        sourceVersion: view.sourceVersion,
        actionKind: "continue",
        status: "committed",
        acceptedAt: ISO_NOW as RichViewActionReceipt["acceptedAt"],
        submittedValues: { target: "saved" },
        continuation: {
          kind: "user_turn_input",
          viewId: view.viewId,
          componentId: buttonId,
          summaryText: "Continuing with saved path",
        },
        continuationDispatch: "queued",
      },
    ]),
  );

  await expect.element(screen.getByText("Sent to conversation")).toBeVisible();
  await expect.element(screen.getByText("Continuing with saved path")).toBeVisible();
  expect(mocked.dispatch).not.toHaveBeenCalled();

  await screen.getByRole("button", { name: "Details" }).click();
  await expect.element(screen.getByText("saved")).toBeVisible();
});

it("keeps the draft and retries the same actionId when @Submit loses its acknowledgement", async () => {
  mocked.dispatch.mockReset().mockResolvedValue({ _tag: "Failure" });
  const formView: RichReplayedView = {
    ...makeView("view-form-retry", "Draft", "1"),
    state: { project: "" },
    nodes: [
      [
        "field",
        {
          id: RichComponentId.make("project-field"),
          name: "project",
          label: "Project name",
          fieldType: "text",
          bind: "project",
          required: true,
        },
      ],
      [
        "button",
        {
          id: RichComponentId.make("form-retry"),
          label: "Submit",
          variant: "primary",
          action: ["@Submit", { include: ["project"] }],
        },
      ],
    ],
  };
  const registry = registerDefaultRichContent(createRichContentRegistry());
  const reconcile = vi.fn();
  const renderForm = () => (
    <GTProvider locale="en" translations={{ en: {} }}>
      {renderTimelineRichContent({
        row: makeExodusUiRow(formView.viewId),
        environmentId: ENV_ID,
        persistedViewsById: new Map([[formView.viewId, formView]]),
        onReconcileActionReceipts: reconcile,
        registry,
      })}
    </GTProvider>
  );
  await using screen = await render(renderForm());

  const field = screen.getByRole("textbox", { name: "Project name" });
  await field.fill("上海项目");
  await screen.getByRole("button", { name: "Submit", exact: true }).click();
  await expect.element(screen.getByText("Could not confirm this response was saved")).toBeVisible();
  await expect.element(field).toHaveValue("上海项目");
  expect(reconcile).not.toHaveBeenCalled();

  await screen.getByRole("button", { name: "Submit", exact: true }).click();
  expect(mocked.dispatch).toHaveBeenCalledTimes(2);
  expect(mocked.dispatch.mock.calls[0]![1].payload).toEqual(
    mocked.dispatch.mock.calls[1]![1].payload,
  );
  mocked.dispatch.mockReset();
});

it("returns keyboard focus to the first invalid field without losing the draft", async () => {
  const buttonId = RichComponentId.make("form-keyboard-submit");
  const formView: RichReplayedView = {
    ...makeView("view-form-keyboard-validation", "Plan details", "1"),
    state: { project: "", owner: "", notes: "" },
    nodes: [
      [
        "stack",
        { id: RichComponentId.make("form-stack"), dir: "v", gap: "sm" },
        [
          "field",
          {
            id: RichComponentId.make("f-project"),
            name: "project",
            label: "Project name",
            fieldType: "text",
            bind: "project",
            required: true,
            helpText: "Provide a project name.",
          },
        ],
        [
          "field",
          {
            id: RichComponentId.make("f-owner"),
            name: "owner",
            label: "Owner name",
            fieldType: "text",
            bind: "owner",
            required: true,
          },
        ],
        ...Array.from(
          { length: 6 },
          (_, index) =>
            [
              "field",
              {
                id: RichComponentId.make(`f-m-${index + 1}`),
                name: `milestone-${index + 1}`,
                label: `Milestone ${index + 1}`,
                fieldType: "text",
                bind: `milestone-${index + 1}`,
              },
            ] as const,
        ),
        [
          "field",
          {
            id: RichComponentId.make("f-notes"),
            name: "notes",
            label: "Notes",
            fieldType: "text",
            bind: "notes",
            helpText: "A draft note.",
          },
        ],
        [
          "button",
          {
            id: buttonId,
            label: "Submit",
            variant: "primary",
            action: ["@Submit", { include: ["project", "owner", "notes"] }],
          },
        ],
      ],
    ],
  };
  mocked.dispatch
    .mockReset()
    .mockImplementation(
      async (_environmentId, command: { payload: { envelope: RichViewServerActionEnvelope } }) => {
        const envelope = command.payload.envelope;
        const receipt: RichViewActionReceipt = {
          actionId: envelope.actionId,
          viewId: envelope.viewId,
          componentId: envelope.componentId,
          sourceVersion: envelope.sourceVersion,
          actionKind: envelope.actionKind,
          status: "committed",
          acceptedAt: ISO_NOW as RichViewActionReceipt["acceptedAt"],
          continuation: null,
          submittedValues: envelope.payload.values,
        };
        return {
          _tag: "Success" as const,
          value: { outcome: { kind: "success" as const, value: receipt } },
        };
      },
    );
  using _dispatch = { [Symbol.dispose]: () => mocked.dispatch.mockReset() };
  const registry = registerDefaultRichContent(createRichContentRegistry());
  await using screen = await render(
    <GTProvider locale="en" translations={{ en: {} }}>
      <div data-exodus-shell="" data-exodus-theme="ember">
        <div
          data-testid="rich-form-viewport"
          style={{ maxWidth: 420, height: 260, overflowY: "auto" }}
        >
          {renderTimelineRichContent({
            row: makeExodusUiRow(formView.viewId),
            environmentId: ENV_ID,
            persistedViewsById: new Map([[formView.viewId, formView]]),
            registry,
          })}
        </div>
      </div>
    </GTProvider>,
  );

  const project = screen.getByRole("textbox", { name: /^Project name/ });
  const owner = screen.getByRole("textbox", { name: /^Owner name/ });
  const notes = screen.getByRole("textbox", { name: /^Notes/ });
  const submit = screen.getByRole("button", { name: "Submit", exact: true });
  const viewport = screen.getByTestId("rich-form-viewport").element();

  await notes.fill("Keep the existing draft.");
  const focusSubmit = () => (submit.element() as HTMLElement).focus();
  focusSubmit();
  expect(project.element().getBoundingClientRect().bottom).toBeLessThanOrEqual(
    viewport.getBoundingClientRect().top,
  );

  await userEvent.keyboard("{Enter}");
  await expect.element(project).toHaveAttribute("aria-invalid", "true");
  await expect.element(project).toHaveAccessibleDescription(/Project name is required\./);
  await expect.element(project).toHaveFocus();
  await expect
    .poll(() => {
      const { top, bottom } = project.element().getBoundingClientRect();
      const viewportBounds = viewport.getBoundingClientRect();
      return top >= viewportBounds.top - 1 && bottom <= viewportBounds.bottom + 1;
    })
    .toBe(true);
  expect(mocked.dispatch).not.toHaveBeenCalled();
  await expect.element(notes).toHaveValue("Keep the existing draft.");

  await userEvent.keyboard("Exodus");
  await expect.element(project).toHaveValue("Exodus");
  focusSubmit();
  await userEvent.keyboard("{Enter}");
  await expect.element(owner).toHaveFocus();
  await expect.element(owner).toHaveAccessibleDescription("Owner name is required.");
  expect(mocked.dispatch).not.toHaveBeenCalled();
  await userEvent.keyboard("Mira");
  await expect.element(owner).toHaveValue("Mira");

  focusSubmit();
  await userEvent.keyboard("{Enter}");
  await expect.element(screen.getByText("Submitted", { exact: true })).toBeVisible();
  expect(mocked.dispatch).toHaveBeenCalledExactlyOnceWith(
    ENV_ID,
    expect.objectContaining({
      payload: {
        envelope: expect.objectContaining({
          actionKind: "submit",
          componentId: buttonId,
          payload: expect.objectContaining({
            values: expect.objectContaining({
              project: "Exodus",
              owner: "Mira",
              notes: "Keep the existing draft.",
            }),
          }),
        }),
      },
    }),
  );
});

const evidenceRegistry = registerDefaultRichContent(createRichContentRegistry());
function evidenceView(id: string, version = 1): RichReplayedView {
  return {
    ...makeView(id, "Evidence", "1"),
    sourceVersion: EntityVersion.make(version),
    state: { value: "" },
    nodes: [
      [
        "field",
        {
          id: RichComponentId.make("answer-field"),
          name: "value",
          label: "Answer",
          fieldType: "text",
          bind: "value",
          required: true,
        },
      ],
      [
        "button",
        {
          id: RichComponentId.make("record"),
          label: "Submit",
          action: ["@Submit", { include: ["value"] }],
        },
      ],
    ],
  };
}
function evidenceCard(
  view: RichReplayedView,
  environmentId: EnvironmentId | null = ENV_ID,
  actionReceipts: RichViewActionReceipt[] = [],
) {
  return (
    <GTProvider locale="en" translations={{ en: {} }}>
      {renderTimelineRichContent({
        row: makeExodusUiRow(view.viewId),
        environmentId,
        persistedViewsById: new Map([[view.viewId, view]]),
        actionReceipts,
        registry: evidenceRegistry,
      })}
    </GTProvider>
  );
}
function evidenceReceipt(envelope: RichViewServerActionEnvelope): RichViewActionReceipt {
  return {
    actionId: envelope.actionId,
    viewId: envelope.viewId,
    componentId: envelope.componentId,
    sourceVersion: envelope.sourceVersion,
    actionKind: envelope.actionKind,
    status: "committed",
    acceptedAt: ISO_NOW as RichViewActionReceipt["acceptedAt"],
    continuation: null,
  };
}
function receiptResult(value: unknown) {
  return { _tag: "Success", value: { outcome: { kind: "success", value } } };
}

it("keeps a disconnected server action readable but makes submission unavailable", async () => {
  mocked.dispatch.mockReset();
  await using screen = await render(evidenceCard(evidenceView("evidence-offline"), null));
  await expect.element(screen.getByRole("button", { name: "Submit", exact: true })).toBeDisabled();
  await expect.element(screen.getByText("Connect to submit this action.")).toBeVisible();
  await screen.getByRole("textbox", { name: "Answer" }).fill("draft");
  expect(mocked.dispatch).not.toHaveBeenCalled();
});

it("does not fold a rich card until a matching receipt arrives, and retries the same identity", async () => {
  const form = evidenceView("evidence-match");
  let calls = 0;
  mocked.dispatch
    .mockReset()
    .mockImplementation(
      async (_env, command: { payload: { envelope: RichViewServerActionEnvelope } }) => {
        const receipt = evidenceReceipt(command.payload.envelope);
        calls++;
        return receiptResult(
          calls === 1
            ? undefined
            : calls === 2
              ? { ...receipt, actionId: RichActionId.make("other") }
              : receipt,
        );
      },
    );
  await using screen = await render(evidenceCard(form));
  const submit = screen.getByRole("button", { name: "Submit", exact: true });
  await screen.getByRole("textbox", { name: "Answer" }).fill("my answer");
  for (const _ of [0, 1]) {
    await submit.click();
    await expect
      .element(screen.getByText("Could not confirm this response was saved"))
      .toBeVisible();
    await expect.element(screen.getByRole("textbox", { name: "Answer" })).toHaveValue("my answer");
  }
  await submit.click();
  await expect.element(screen.getByText("Submitted", { exact: true })).toBeVisible();
  expect(mocked.dispatch.mock.calls[0]).toEqual(mocked.dispatch.mock.calls[1]);
  expect(mocked.dispatch.mock.calls[1]).toEqual(mocked.dispatch.mock.calls[2]);
});

it("ignores a late response and old replay receipts after a view advances its source revision", async () => {
  const pending = Promise.withResolvers<ReturnType<typeof receiptResult>>();
  mocked.dispatch.mockReset().mockReturnValue(pending.promise);
  const previous = evidenceView("evidence-revision"),
    current = evidenceView("evidence-revision", 2);
  await using screen = await render(evidenceCard(previous));
  const answer = screen.getByRole("textbox", { name: "Answer" });
  await answer.fill("old");
  await screen.getByRole("button", { name: "Submit", exact: true }).click();
  const envelope = mocked.dispatch.mock.calls[0]![1].payload
    .envelope as RichViewServerActionEnvelope;
  const old = evidenceReceipt(envelope);
  await screen.rerender(evidenceCard(current, ENV_ID, [old]));
  await expect.element(answer).toHaveValue("");
  await act(async () => pending.resolve(receiptResult(old)));
  await expect.element(screen.getByRole("button", { name: "Submit", exact: true })).toBeEnabled();
  expect(mocked.dispatch).toHaveBeenCalledTimes(1);
});

it("C5: preserves sibling card unsubmitted form on temporary background receipt refresh failure and lets the failing card retry", async () => {
  vi.useFakeTimers();
  try {
    registerDefaultRichContent();
    const viewA = evidenceView("evidence-c5-a");
    const viewB = evidenceView("evidence-c5-b");
    const rowA = makeExodusUiRow(viewA.viewId);
    const rowB = makeExodusUiRow(viewB.viewId);
    const queuedReceipt: RichViewActionReceipt = {
      actionId: RichActionId.make("act-c5-queued"),
      viewId: viewA.viewId,
      componentId: RichComponentId.make("submit-evidence-c5-a"),
      sourceVersion: viewA.sourceVersion,
      actionKind: "submit",
      status: "committed",
      acceptedAt: ISO_NOW as RichViewActionReceipt["acceptedAt"],
      continuation: null,
      continuationDispatch: "queued",
    };
    const dispatchedReceipt: RichViewActionReceipt = {
      ...queuedReceipt,
      continuationDispatch: "sent",
    };

    mocked.listViews
      .mockReset()
      .mockResolvedValueOnce({
        _tag: "Success",
        value: { views: [viewA, viewB], actionReceipts: [queuedReceipt] },
      })
      .mockResolvedValueOnce({
        _tag: "Failure",
        cause: Cause.fail({ _tag: "EnvironmentRpcUnavailableError" }),
      })
      .mockResolvedValueOnce({
        _tag: "Success",
        value: { views: [viewA, viewB], actionReceipts: [dispatchedReceipt] },
      });

    function SiblingHarness() {
      const richViews = useConversationRichViews(ENV_ID, CONV_ID);
      return (
        <div>
          <div data-testid="card-a">
            {renderTimelineRichContent({
              row: rowA,
              environmentId: ENV_ID,
              conversationId: CONV_ID,
              persistedViewsById: richViews.viewsById,
              persistedViewsStatus: richViews.status,
              actionReceipts: richViews.actionReceipts,
              onReconcileActionReceipts: richViews.reloadActionReceipts,
              replayingViewIds: richViews.replayingViewIds,
              failedViewIds: richViews.failedViewIds,
              onRequestViewReplay: richViews.requestReplay,
              onSaveView: richViews.saveView,
            })}
          </div>
          <div data-testid="card-b">
            {renderTimelineRichContent({
              row: rowB,
              environmentId: ENV_ID,
              conversationId: CONV_ID,
              persistedViewsById: richViews.viewsById,
              persistedViewsStatus: richViews.status,
              actionReceipts: richViews.actionReceipts,
              onReconcileActionReceipts: richViews.reloadActionReceipts,
              replayingViewIds: richViews.replayingViewIds,
              failedViewIds: richViews.failedViewIds,
              onRequestViewReplay: richViews.requestReplay,
              onSaveView: richViews.saveView,
            })}
          </div>
        </div>
      );
    }

    await using screen = await render(<SiblingHarness />);
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    const cardA = screen.getByTestId("card-a");
    const cardB = screen.getByTestId("card-b");
    const siblingInput = cardB.getByRole("textbox", { name: "Answer" });
    await siblingInput.fill("Unsaved sibling draft");
    await expect.element(siblingInput).toHaveValue("Unsaved sibling draft");

    // Trigger the first background refresh timer (700ms), which temporarily fails.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(750);
    });

    // Card A shows a retryable refresh error; Card B keeps its unsubmitted form input intact and shows no error.
    await expect.element(cardA.getByText("Could not refresh action status")).toBeVisible();
    expect(cardB.element().querySelector('[data-slot="rich-receipt-refresh-error"]')).toBeNull();
    await expect.element(siblingInput).toHaveValue("Unsaved sibling draft");

    // Retrying on Card A succeeds, clears the refresh error, and still preserves Card B's draft.
    await cardA.getByRole("button", { name: "Retry", exact: true }).click();
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(cardA.element().querySelector('[data-slot="rich-receipt-refresh-error"]')).toBeNull();
    await expect.element(siblingInput).toHaveValue("Unsaved sibling draft");
  } finally {
    vi.useRealTimers();
  }
});

it("C5: clears cached rich views when background refresh fails with explicit authorization revocation", async () => {
  vi.useFakeTimers();
  try {
    registerDefaultRichContent();
    const viewA = evidenceView("evidence-c5-auth");
    const rowA = makeExodusUiRow(viewA.viewId);
    const queuedReceipt: RichViewActionReceipt = {
      actionId: RichActionId.make("act-c5-auth"),
      viewId: viewA.viewId,
      componentId: RichComponentId.make("submit-evidence-c5-auth"),
      sourceVersion: viewA.sourceVersion,
      actionKind: "submit",
      status: "committed",
      acceptedAt: ISO_NOW as RichViewActionReceipt["acceptedAt"],
      continuation: null,
      continuationDispatch: "queued",
    };

    mocked.listViews
      .mockReset()
      .mockResolvedValueOnce({
        _tag: "Success",
        value: { views: [viewA], actionReceipts: [queuedReceipt] },
      })
      .mockResolvedValueOnce({
        _tag: "Failure",
        cause: Cause.fail({ _tag: "EnvironmentAuthorizationError" }),
      });

    function AuthHarness() {
      const richViews = useConversationRichViews(ENV_ID, CONV_ID);
      return (
        <div data-status={richViews.status}>
          {renderTimelineRichContent({
            row: rowA,
            environmentId: ENV_ID,
            conversationId: CONV_ID,
            persistedViewsById: richViews.viewsById,
            persistedViewsStatus: richViews.status,
            actionReceipts: richViews.actionReceipts,
            onReconcileActionReceipts: richViews.reloadActionReceipts,
          })}
        </div>
      );
    }

    await using screen = await render(<AuthHarness />);
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    await expect.element(screen.getByRole("textbox", { name: "Answer" })).toBeVisible();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(750);
    });
    await expect.element(screen.getByText("Could not load interactive view")).toBeVisible();
  } finally {
    vi.useRealTimers();
  }
});

it("single-flights concurrent reloadActionReceipts and keeps refresh error when an aborted outcome arrives", async () => {
  registerDefaultRichContent();
  const viewA = evidenceView("evidence-c5-race");
  const rowA = makeExodusUiRow(viewA.viewId);
  const queuedReceipt: RichViewActionReceipt = {
    actionId: RichActionId.make("act-c5-race"),
    viewId: viewA.viewId,
    componentId: RichComponentId.make("submit-evidence-c5-race"),
    sourceVersion: viewA.sourceVersion,
    actionKind: "submit",
    status: "committed",
    acceptedAt: ISO_NOW as RichViewActionReceipt["acceptedAt"],
    continuation: null,
    continuationDispatch: "queued",
  };

  let resolveSecondListViews!: (value: unknown) => void;
  mocked.listViews
    .mockReset()
    .mockResolvedValueOnce({
      _tag: "Success",
      value: { views: [viewA], actionReceipts: [queuedReceipt] },
    })
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveSecondListViews = resolve;
        }),
    );

  let reloadFn: (() => Promise<"ok" | "error" | "aborted">) | null = null;
  function SingleFlightHarness() {
    const richViews = useConversationRichViews(ENV_ID, CONV_ID);
    reloadFn = richViews.reloadActionReceipts;
    return (
      <div>
        {renderTimelineRichContent({
          row: rowA,
          environmentId: ENV_ID,
          conversationId: CONV_ID,
          persistedViewsById: richViews.viewsById,
          persistedViewsStatus: richViews.status,
          actionReceipts: richViews.actionReceipts,
          onReconcileActionReceipts: richViews.reloadActionReceipts,
        })}
      </div>
    );
  }

  await using screen = await render(<SingleFlightHarness />);
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
  await expect.element(screen.getByRole("textbox", { name: "Answer" })).toBeVisible();
  expect(mocked.listViews).toHaveBeenCalledTimes(1);

  const p1 = reloadFn!();
  const p2 = reloadFn!();
  expect(p1).toBe(p2);
  expect(mocked.listViews).toHaveBeenCalledTimes(2);

  resolveSecondListViews({
    _tag: "Failure",
    cause: Cause.fail(new Error("Temporary network hiccup")),
  });
  await expect(p1).resolves.toBe("error");
  await expect(p2).resolves.toBe("error");

  const reconcileMock = vi
    .fn<() => Promise<"ok" | "error" | "aborted">>()
    .mockResolvedValueOnce("error")
    .mockResolvedValueOnce("aborted");

  await using screen2 = await render(
    <div>
      {renderTimelineRichContent({
        row: rowA,
        environmentId: ENV_ID,
        conversationId: CONV_ID,
        persistedViewsById: new Map([[viewA.viewId, viewA]]),
        persistedViewsStatus: "ready",
        actionReceipts: [queuedReceipt],
        onReconcileActionReceipts: reconcileMock,
      })}
    </div>,
  );
  await expect.element(screen2.getByRole("button", { name: "Retry" })).toBeVisible();
  await screen2.getByRole("button", { name: "Retry" }).click();
  await vi.waitFor(() => expect(reconcileMock).toHaveBeenCalledTimes(2));
  await expect.element(screen2.getByRole("button", { name: "Retry" })).toBeVisible();
});

it("keeps unbound rich views distinct, sends no null-scope RPC, and discards old-scope late results", async () => {
  using _fixture = richViewsFixture();
  const delayed = Promise.withResolvers<{
    readonly _tag: "Success";
    readonly value: { readonly views: readonly RichReplayedView[] };
  }>();
  const first = makeView("old-scope", "Old Scope", "1");
  const second = makeView("new-scope", "New Scope", "2");
  mocked.listViews
    .mockImplementationOnce(() => delayed.promise)
    .mockResolvedValueOnce({ _tag: "Success", value: { views: [second] } });
  let latest: ReturnType<typeof useConversationRichViews> | null = null;
  function ScopeHarness({ conversation }: { readonly conversation: ConversationId | null }) {
    const state = useConversationRichViews(conversation ? ENV_ID : null, conversation);
    useEffect(() => {
      latest = state;
    }, [state]);
    return (
      <div data-view-status={state.status}>
        {[...state.viewsById.values()].map((view) => view.title).join(" ")}
      </div>
    );
  }
  await using screen = await render(<ScopeHarness conversation={null} />);
  expect(mocked.listViews).not.toHaveBeenCalled();
  expect(screen.container.querySelector('[data-view-status="unbound"]')).not.toBeNull();
  await screen.rerender(<ScopeHarness conversation={CONV_ID} />);
  await expect.poll(() => mocked.listViews.mock.calls.length).toBe(1);
  await screen.rerender(<ScopeHarness conversation={null} />);
  await act(() => delayed.resolve({ _tag: "Success", value: { views: [first] } }));
  expect(screen.container.textContent).not.toContain("Old Scope");
  await screen.rerender(<ScopeHarness conversation={ConversationId.make("other-conversation")} />);
  await expect.poll(() => screen.container.textContent).toContain("New Scope");
  await screen.rerender(<ScopeHarness conversation={null} />);
  expect(screen.container.textContent).not.toContain("New Scope");
  const inactive = latest as ReturnType<typeof useConversationRichViews> | null;
  expect(await inactive?.reloadActionReceipts()).toBe("aborted");
  expect(await inactive?.saveView({ viewId: second.viewId })).toBe(false);
  inactive?.requestReplay(second.viewId);
  expect(mocked.listViews).toHaveBeenCalledTimes(2);
  expect(mocked.replayView).not.toHaveBeenCalled();
  expect(mocked.saveView).not.toHaveBeenCalled();
});
