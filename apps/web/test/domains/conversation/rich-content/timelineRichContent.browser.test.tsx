import type { RichReplayedView } from "@exodus/contracts/content";
import {
  RichActionId,
  RichComponentId,
  RichViewId,
  type RichChoiceChecklistComponent,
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
import { GTProvider } from "gt-react";
import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

const mocked = vi.hoisted(() => ({
  nextRequest: 0,
  listViews: vi.fn(),
  replayView: vi.fn(),
  dispatch: vi.fn(),
}));

vi.mock("~/assets/assetUrls", () => ({
  useAssetUrlState: () => ({ _tag: "Pending" }),
  useAssetUrlRefresh: () => vi.fn(async () => null),
}));
vi.mock("~/environments/exodus", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/environments/exodus")>()),
  exodusStreams: { richContentList: {}, richContentReplay: {} },
  newExodusRequestId: () => `fixture-request-${++mocked.nextRequest}`,
  useExodusDomainProjection: vi.fn(),
  useExodusObservationProjection: vi.fn(),
  useExodusDispatchCommand: () => mocked.dispatch,
}));
vi.mock("~/rpc/atomHooks", () => ({
  useAtomCommand: () => (target: { readonly input?: { readonly viewId?: string } }) =>
    target.input && "viewId" in target.input ? mocked.replayView(target) : mocked.listViews(target),
}));

import { act, render } from "../../../render";
import ChatMarkdown from "~/domains/conversation/markdown/blocks/ChatMarkdown";
import { RichChoiceChecklistCard } from "~/domains/conversation/rich-content/actions/RichChoiceChecklistCard";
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
    components: [
      {
        kind: "metric_compare",
        componentId: `metric-${viewId}` as RichReplayedView["components"][number]["componentId"],
        items: [{ label: "Score", value: metricValue }],
      },
    ],
    referencedSources: [],
    status: "active",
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
  return {
    [Symbol.dispose]: () => {
      mocked.listViews.mockReset();
      mocked.replayView.mockReset();
    },
  };
}

it("keeps the replayed table usable while a reply streams, then drops it when replay is withdrawn", async () => {
  const tableView = {
    ...makeView("schedule", "Schedule", ""),
    components: [
      {
        kind: "table" as const,
        componentId: RichComponentId.make("schedule-table"),
        columns: [{ key: "task", label: "Task" }],
        rows: [{ cells: { task: "Planning" } }, { cells: { task: "Review" } }],
      },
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
  await screen.getByRole("button", { name: "Filter table rows" }).click();
  const search = screen.getByRole("searchbox", { name: "Filter table rows" });
  await search.fill("Plan");
  const input = search.element() as HTMLInputElement;
  input.setSelectionRange(1, 3);
  // The reply moves before the card while the assistant is still writing.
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
  it("replays a newly observed exodus_ui viewId on demand and renders live without remount, while settling unpersisted viewIds once", async () => {
    using _fixture = richViewsFixture();
    const registry = registerDefaultRichContent(createRichContentRegistry());
    const liveView = makeView("view-live-2", "Live Latency Report", "12ms");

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

    // A live exodus_ui tool item arrives after initial load.
    const liveRow = makeExodusUiRow("view-live-2");
    await screen.rerender(<LiveRichContentHarness rows={[liveRow]} registry={registry} />);

    // While host replay is in flight, card shows loading (not unavailable).
    await expect.element(screen.getByText("Loading interactive view")).toBeVisible();
    expect(mocked.replayView).toHaveBeenCalledTimes(1);
    expect(screen.container.textContent).not.toContain("Interactive view unavailable");

    // Once host replay returns the persisted view, it renders live without remounting.
    await act(() => {
      resolveLiveReplay({ _tag: "Success", value: { kind: "ready", view: liveView } });
    });
    await expect.element(screen.getByText("Live Latency Report")).toBeVisible();
    await expect.element(screen.getByText("12ms")).toBeVisible();

    // An unpersisted viewId attempts replay once and settles to unavailable without looping.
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
    components: [
      {
        kind: "degraded",
        componentId: RichComponentId.make("incomplete-table"),
        originalKind: "table",
        reason: "invalid_schema",
      },
      {
        kind: "degraded",
        componentId: RichComponentId.make("incomplete-options"),
        originalKind: "option_compare",
        reason: "invalid_schema",
      },
      {
        kind: "table",
        componentId: RichComponentId.make("complete-table"),
        columns: [{ key: "schedule", label: "安排" }],
        rows: [{ cells: { schedule: "周五更新" } }],
      },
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

it("continues with the non-default choice in a saved receipt that arrives after mount", async () => {
  const component: RichChoiceChecklistComponent = {
    kind: "choice_checklist",
    componentId: RichComponentId.make("quality-checklist"),
    selectionMode: "single",
    options: [
      { optionId: "default", label: "Default path", selected: true },
      { optionId: "saved", label: "Saved path" },
    ],
  };
  const viewId = RichViewId.make("choice-late-receipt");
  const sourceVersion = EntityVersion.make(1);
  const onSubmitAction = vi.fn();
  const renderCard = (persistedReceipt?: RichViewActionReceipt) => (
    <GTProvider locale="en" translations={{ en: {} }}>
      <RichChoiceChecklistCard
        component={component}
        viewId={viewId}
        sourceVersion={sourceVersion}
        persistedReceipt={persistedReceipt}
        onSubmitAction={onSubmitAction}
      />
    </GTProvider>
  );
  await using screen = await render(renderCard());
  await expect.element(screen.getByText("Default path")).toBeVisible();

  await screen.rerender(
    renderCard({
      actionId: RichActionId.make("previous-save"),
      viewId,
      componentId: component.componentId,
      sourceVersion,
      actionKind: "choice_submit",
      status: "committed",
      acceptedAt: ISO_NOW as RichViewActionReceipt["acceptedAt"],
      submittedSelection: ["saved"],
      continuation: null,
    }),
  );

  await expect.element(screen.getByText("Selection saved")).toBeVisible();
  await expect.element(screen.getByText("Saved path", { exact: true })).toBeVisible();
  expect(onSubmitAction).not.toHaveBeenCalled();

  await screen.getByRole("button", { name: "Continue with this selection" }).click();
  expect(onSubmitAction).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      envelope: expect.objectContaining({
        actionKind: "continue_with_selection",
        payload: { selectedOptionIds: ["saved"] },
      }),
    }),
  );
});

it("keeps the draft and retries the same action when a rich form loses its acknowledgement", async () => {
  mocked.dispatch.mockReset().mockResolvedValue({ _tag: "Failure" });
  const formView: RichReplayedView = {
    ...makeView("view-form-retry", "Draft", "1"),
    components: [
      {
        kind: "form",
        componentId: RichComponentId.make("form-retry"),
        title: "Test form",
        fields: [{ fieldKind: "text", label: "Project name", name: "project", required: true }],
      },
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
  await screen.rerender(<div>Reconnecting</div>);
  await screen.rerender(renderForm());
  await expect.element(field).toHaveValue("上海项目");

  await screen.getByRole("button", { name: "Submit", exact: true }).click();
  expect(mocked.dispatch).toHaveBeenCalledTimes(2);
  expect(mocked.dispatch.mock.calls[0]).toEqual(mocked.dispatch.mock.calls[1]);
  mocked.dispatch.mockReset();
});

it.each(["ordinary", "model-authored keys"])(
  "returns keyboard focus to the first invalid rich form field with %s without losing the draft",
  async (mode) => {
    const generated = mode === "model-authored keys";
    const projectKey = generated ? "amount" : "project";
    const ownerKey = generated ? "amount-help" : "owner";
    const notesKey = generated ? "review note" : "notes";
    const componentId = RichComponentId.make("form-keyboard-validation");
    const formView: RichReplayedView = {
      ...makeView("view-form-keyboard-validation", "Plan details", "1"),
      components: [
        {
          kind: "form",
          componentId,
          title: "Plan details",
          fields: [
            {
              fieldKind: "text",
              label: "Project name",
              name: projectKey,
              required: true,
              ...(generated ? { helpText: "Provide a project name." } : {}),
            },
            { fieldKind: "text", label: "Owner name", name: ownerKey, required: true },
            ...Array.from({ length: 6 }, (_, index) => ({
              fieldKind: "text" as const,
              label: `Milestone ${index + 1}`,
              name: `milestone-${index + 1}`,
            })),
            {
              fieldKind: "text",
              label: "Notes",
              name: notesKey,
              ...(generated ? { helpText: "A draft note." } : {}),
            },
          ],
        },
      ],
    };
    mocked.dispatch
      .mockReset()
      .mockImplementation(
        async (
          _environmentId,
          command: { payload: { envelope: RichViewServerActionEnvelope } },
        ) => {
          const envelope = command.payload.envelope;
          if (envelope.actionKind !== "form_submit") return { _tag: "Failure" as const };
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

    const form = screen.getByRole("form", { name: "Plan details" });
    const project = form.getByRole("textbox", { name: "Project name" });
    const owner = form.getByRole("textbox", { name: "Owner name" });
    const notes = form.getByRole("textbox", { name: /^Notes/ });
    const submit = form.getByRole("button", { name: "Submit", exact: true });
    const viewport = screen.getByTestId("rich-form-viewport").element();

    await notes.fill("Keep the existing draft.");
    const focusSubmit = () => (submit.element() as HTMLElement).focus();
    focusSubmit();
    expect(project.element().getBoundingClientRect().bottom).toBeLessThanOrEqual(
      viewport.getBoundingClientRect().top,
    );

    await userEvent.keyboard("{Enter}");
    await expect.element(project).toHaveAttribute("aria-invalid", "true");
    await expect.element(project).toHaveAccessibleDescription(/This field is required\./);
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
    await expect.element(owner).toHaveAccessibleDescription("This field is required.");
    if (generated) await expect.element(notes).toHaveAccessibleDescription("A draft note.");
    expect(mocked.dispatch).not.toHaveBeenCalled();
    await userEvent.keyboard("Mira");
    await expect.element(owner).toHaveValue("Mira");

    focusSubmit();
    await userEvent.keyboard("{Enter}");
    await expect.element(form.getByText("Submitted", { exact: true })).toBeVisible();
    expect(mocked.dispatch).toHaveBeenCalledExactlyOnceWith(
      ENV_ID,
      expect.objectContaining({
        payload: {
          envelope: expect.objectContaining({
            actionKind: "form_submit",
            componentId,
            payload: {
              values: expect.objectContaining({
                [projectKey]: "Exodus",
                [ownerKey]: "Mira",
                [notesKey]: "Keep the existing draft.",
              }),
            },
          }),
        },
      }),
    );
  },
);

const evidenceRegistry = registerDefaultRichContent(createRichContentRegistry());
function evidenceView(id: string, version = 1): RichReplayedView {
  return {
    ...makeView(id, "Evidence", "1"),
    sourceVersion: EntityVersion.make(version),
    components: [
      {
        kind: "form",
        componentId: RichComponentId.make("record"),
        fields: [{ fieldKind: "text", label: "Answer", name: "value", required: true }],
      },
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

it("keeps a disconnected server form readable but makes submission unavailable", async () => {
  mocked.dispatch.mockReset();
  await using screen = await render(evidenceCard(evidenceView("evidence-offline"), null));
  await expect.element(screen.getByRole("button", { name: "Submit", exact: true })).toBeDisabled();
  await expect.element(screen.getByText("Connect to submit this card.")).toBeVisible();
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
