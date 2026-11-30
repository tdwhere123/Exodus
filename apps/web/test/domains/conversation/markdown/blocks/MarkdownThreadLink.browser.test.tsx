import "../../conversation.test.css";
import { EnvironmentId, ThreadId } from "@exodus/contracts/protocol/identity";
import { render } from "../../../../render";
import { expect, it, vi } from "vite-plus/test";

import { MarkdownHostContext } from "~/domains/conversation/markdown/pipeline/markdownHostContext";
import { MarkdownThreadLink } from "~/domains/conversation/markdown/blocks/MarkdownThreadLink";

const ENV_ID = EnvironmentId.make("env-1");
const THREAD_ID = ThreadId.make("thread-9");

it("renders plain chip fallback without a host thread link renderer", async () => {
  await using screen = await render(
    <MarkdownThreadLink
      environmentId={ENV_ID}
      link={{ environmentId: ENV_ID, threadId: THREAD_ID }}
      label="Release review"
    />,
  );
  await expect.element(screen.getByText("Release review", { exact: true })).toBeVisible();

  await screen.rerender(
    <MarkdownThreadLink
      environmentId={ENV_ID}
      link={{ environmentId: ENV_ID, threadId: THREAD_ID }}
      label={null}
    />,
  );
  await expect.element(screen.getByText("Thread", { exact: true })).toBeVisible();
});

it("forwards thread link props to MarkdownHostContext.renderThreadLink or renderLink override", async () => {
  const hostRenderer = vi.fn(
    ({ label, link }: { label: string | null; link: { threadId: ThreadId } }) => (
      <a href={`#${link.threadId}`}>{label ?? "Host thread"}</a>
    ),
  );

  await using screen = await render(
    <MarkdownHostContext value={{ renderThreadLink: hostRenderer }}>
      <MarkdownThreadLink
        environmentId={ENV_ID}
        threadRef={{ environmentId: ENV_ID, threadId: ThreadId.make("parent") }}
        link={{ environmentId: ENV_ID, threadId: THREAD_ID }}
        label="Design doc"
      />
    </MarkdownHostContext>,
  );

  await expect.element(screen.getByRole("link", { name: "Design doc" })).toBeVisible();
  expect(hostRenderer).toHaveBeenCalledExactlyOnceWith({
    environmentId: ENV_ID,
    threadRef: { environmentId: ENV_ID, threadId: ThreadId.make("parent") },
    link: { environmentId: ENV_ID, threadId: THREAD_ID },
    label: "Design doc",
  });
});
