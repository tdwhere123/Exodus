import type { EditorMaterialSummaryResponse } from "@exodus/contracts/execution";
import {
  BotId,
  EnvironmentId,
  MessageId,
  RunId,
  ThreadId,
} from "@exodus/contracts/protocol/identity";
import { GTProvider } from "gt-react";
import { expect, it, vi } from "vite-plus/test";
import { render } from "../../render";
import { EditorMaterialSummary } from "~/domains/editing/observation/EditorMaterialSummary";
import "~/index.css";

const { query, refresh, target } = vi.hoisted(() => ({
  query: vi.fn(),
  refresh: vi.fn(),
  target: vi.fn(() => ({})),
}));
vi.mock("@exodus/client-runtime/conversation/timeline", () => ({
  createTimelineCommands: () => ({ editorMaterialSummaryQuery: target }),
}));
vi.mock("@effect/atom-react", async (original) => ({
  ...(await original<typeof import("@effect/atom-react")>()),
  useAtomValue: () => 1,
}));
vi.mock("~/rpc/environmentQuery", () => ({ useEnvironmentQuery: () => query() }));

const input = { threadId: ThreadId.make("thread:question"), messageId: MessageId.make("question") };
function view() {
  return (
    <GTProvider locale="en" translations={{ en: {} }}>
      <EditorMaterialSummary environmentId={EnvironmentId.make("local")} input={{ ...input }} />
    </GTProvider>
  );
}
const data: EditorMaterialSummaryResponse = {
  kind: "summary",
  attempts: [
    {
      runId: RunId.make("run:question"),
      botId: BotId.make("reader"),
      revision: { digest: "a".repeat(64), mtimeNs: "123", byteSize: 25 },
      selection: { from: 2, to: 8 },
      selected: { name: false, selection: true, diagnostics: false },
      preparation: "prepared",
      processed: true,
      provided: "request_attached",
      modelRead: "unknown",
    },
  ],
};

it("checks only on demand and separates preparation, request attachment and unknown model reading", async () => {
  query.mockReset().mockReturnValue({ data, isPending: false, error: null, refresh });
  target.mockClear();
  await using screen = await render(view());
  expect(target).not.toHaveBeenCalled();
  await screen.getByRole("button", { name: "Check shared material" }).click();
  expect(target).toHaveBeenCalledWith(
    expect.objectContaining({
      environmentId: "local",
      input: expect.objectContaining({ threadId: "thread:question", messageId: "question" }),
    }),
    expect.any(String),
  );
  await expect.element(screen.getByText("Processed selection prepared.")).toBeVisible();
  await expect
    .element(screen.getByText("Material added to the request. Provider delivery is unconfirmed."))
    .toBeVisible();
  await expect.element(screen.getByText("Model reading is unknown.")).toBeVisible();
  expect(screen.container.textContent).not.toContain("user");
  expect(screen.container.textContent).not.toContain("run:question");
  await screen.getByRole("button", { name: "Hide material check" }).click();
  await expect.element(screen.getByText("Processed selection prepared.")).not.toBeInTheDocument();
});

it("hides previous evidence while checking again and after access is refused or the read fails", async () => {
  query.mockReturnValue({ data, isPending: false, error: null, refresh });
  await using screen = await render(view());
  await screen.getByRole("button", { name: "Check shared material" }).click();
  query.mockReturnValue({ data, isPending: true, error: null, refresh });
  await screen.rerender(view());
  await expect.element(screen.getByText("Checking shared material…")).toBeVisible();
  await expect.element(screen.getByText("Processed selection prepared.")).not.toBeInTheDocument();
  query.mockReturnValue({ data, isPending: false, error: "denied", refresh });
  await screen.rerender(view());
  await expect
    .element(screen.getByText("Material check unavailable. Refresh to check current access."))
    .toBeVisible();
  await expect.element(screen.getByText("Processed selection prepared.")).not.toBeInTheDocument();
  query.mockReturnValue({ data: { kind: "unavailable" }, isPending: false, error: null, refresh });
  await screen.rerender(view());
  await expect
    .element(
      screen.getByText("Material is no longer available with current access or file version."),
    )
    .toBeVisible();
});
