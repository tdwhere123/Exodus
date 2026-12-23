import "../domains/conversation/conversation.test.css";
import { scopeProjectRef } from "@exodus/client-runtime/protocol/identity";
import { RegistryContext } from "@effect/atom-react";
import { EnvironmentId, ProjectId, ThreadId } from "@exodus/contracts/protocol/identity";
import { GTProvider } from "gt-react";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

const assetStateSpy = vi.fn((..._args: unknown[]) => ({
  _tag: "Success" as const,
  url: "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==",
}));

vi.mock("~/assets/assetUrls", () => ({
  useAssetUrlState: (...args: unknown[]) => assetStateSpy(...args),
  useAssetUrlRefresh: () => async () => null,
}));

import ChatMarkdown from "~/domains/conversation/markdown/blocks/ChatMarkdown";
import { TimelineMessage } from "~/domains/conversation/timeline/message/TimelineMessage";
import { environmentSnapshotAtom } from "~/environments/shell";
import { environmentProjects } from "~/environments/workspace/projects";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { EnvironmentMarkdownProvider } from "~/shell/markdown/EnvironmentMarkdownProvider";
import { defaultSpaceStore } from "~/space/spaceStore";
import { timelineItem } from "../domains/conversation/timeline/timeline.test-fixtures";
import { render } from "../render";

const ENV_ID = EnvironmentId.make("env-pkg-f");
const PROJECT_ID = ProjectId.make("proj-pkg-f");
const SCRATCH_PROJECT_ID = ProjectId.make("proj-scratch-internal");
const THREAD_ID = ThreadId.make("thread:binding-one");

describe("EnvironmentMarkdownProvider + TimelineMessage real integration (CG-11 / MC-01)", () => {
  it("renders relative workspace images and opens file reference chips in workspace panel for project sessions", async () => {
    assetStateSpy.mockClear();
    using _cleanup = { [Symbol.dispose]: () => vi.restoreAllMocks() };
    const openResourceSpy = vi
      .spyOn(defaultSpaceStore, "openResourceInTemporaryLayer")
      .mockImplementation(() => true);

    const origGet = appAtomRegistry.get.bind(appAtomRegistry);
    const snapshotAtom = environmentSnapshotAtom(ENV_ID);
    const projectAtom = environmentProjects.projectAtom(scopeProjectRef(ENV_ID, PROJECT_ID));
    vi.spyOn(appAtomRegistry, "get").mockImplementation(((atom: unknown) => {
      if (atom === snapshotAtom) {
        return {
          threads: [{ id: THREAD_ID, projectId: PROJECT_ID }],
          projects: [],
        };
      }
      if (atom === projectAtom) {
        return {
          id: PROJECT_ID,
          workspaceRoot: "/work/repo",
          isScratch: false,
        };
      }
      return origGet(atom as never);
    }) as typeof appAtomRegistry.get);

    const row = {
      ...timelineItem("msg-project", 1, undefined, {
        type: "assistant_message",
        text: "See ![Diagram](docs/diagram.png) and [app.ts](src/app.ts:42).",
      }),
      projectId: PROJECT_ID,
      runLocation: {
        acceptedCwd: "/work/repo",
      },
    };

    await using screen = await render(
      <GTProvider locale="en" translations={{ en: {} }}>
        <RegistryContext.Provider value={appAtomRegistry}>
          <EnvironmentMarkdownProvider>
            <TimelineMessage
              row={row}
              visible
              latestKey={undefined}
              environmentId={ENV_ID}
              selectedCommittedTurn={null}
              selectionConversationId={undefined}
            />
          </EnvironmentMarkdownProvider>
        </RegistryContext.Provider>
      </GTProvider>,
    );

    // 1. Relative workspace image resolved via real EnvironmentMarkdownProvider -> EnvironmentAssetMedia
    await vi.waitFor(() => {
      const img = screen.container.querySelector("img");
      expect(img).not.toBeNull();
      expect(img?.getAttribute("alt")).toBe("Diagram");
    });
    expect(assetStateSpy).toHaveBeenCalledWith(
      ENV_ID,
      expect.objectContaining({
        _tag: "media-file",
        path: "/work/repo/docs/diagram.png",
      }),
      undefined,
    );

    // 2. File reference chip renders as primary action link and opens file panel with revealLine
    const chip = screen.container.querySelector("a.chat-markdown-file-link") as HTMLElement;
    expect(chip).not.toBeNull();
    await userEvent.click(chip);
    expect(openResourceSpy).toHaveBeenCalledWith({
      kind: "file",
      projectId: PROJECT_ID,
      path: "src/app.ts",
      revealLine: 42,
    });
  });

  it("blocks file panel opening for real project-less scratch sessions (isScratch: true) and opens accessible menu instead", async () => {
    assetStateSpy.mockClear();
    using _cleanup = { [Symbol.dispose]: () => vi.restoreAllMocks() };
    const openResourceSpy = vi
      .spyOn(defaultSpaceStore, "openResourceInTemporaryLayer")
      .mockImplementation(() => true);

    const origGet = appAtomRegistry.get.bind(appAtomRegistry);
    const snapshotAtom = environmentSnapshotAtom(ENV_ID);
    const scratchProjectAtom = environmentProjects.projectAtom(
      scopeProjectRef(ENV_ID, SCRATCH_PROJECT_ID),
    );
    vi.spyOn(appAtomRegistry, "get").mockImplementation(((atom: unknown) => {
      if (atom === snapshotAtom) {
        return {
          threads: [{ id: THREAD_ID, projectId: SCRATCH_PROJECT_ID }],
          projects: [],
        };
      }
      if (atom === scratchProjectAtom) {
        return {
          id: SCRATCH_PROJECT_ID,
          workspaceRoot: "/home/box/.exodus/scratch/s1",
          isScratch: true,
        };
      }
      return origGet(atom as never);
    }) as typeof appAtomRegistry.get);

    const row = {
      ...timelineItem("msg-projectless", 2, undefined, {
        type: "assistant_message",
        text: "See ![Diagram](docs/diagram.png) and [notes.md](/tmp/notes.md).",
      }),
      projectId: null,
      runLocation: {
        acceptedCwd: "/home/box/.exodus/scratch/s1",
      },
    };

    await using screen = await render(
      <GTProvider locale="en" translations={{ en: {} }}>
        <RegistryContext.Provider value={appAtomRegistry}>
          <EnvironmentMarkdownProvider>
            <TimelineMessage
              row={row}
              visible
              latestKey={undefined}
              environmentId={ENV_ID}
              selectedCommittedTurn={null}
              selectionConversationId={undefined}
            />
            <ChatMarkdown
              cwd="/home/box/.exodus/scratch/s1"
              threadRef={{ environmentId: ENV_ID, threadId: THREAD_ID }}
              environmentId={ENV_ID}
              text="[scratch.ts](scratch.ts)"
            />
          </EnvironmentMarkdownProvider>
        </RegistryContext.Provider>
      </GTProvider>,
    );

    // Project-less TimelineMessage keeps cwd={undefined}: relative image must NOT probe workspace assets
    expect(assetStateSpy).not.toHaveBeenCalled();
    expect(screen.container.querySelector("img")).toBeNull();

    // Neither TimelineMessage host link nor direct ChatMarkdown with scratch project opens the workspace file panel
    expect(screen.container.querySelectorAll("a.chat-markdown-file-link")).toHaveLength(0);
    const chipButtons = screen.container.querySelectorAll(
      'button.chat-markdown-file-link[aria-haspopup="menu"]',
    );
    expect(chipButtons.length).toBe(2);

    await userEvent.click(chipButtons[0] as HTMLElement);
    await vi.waitFor(() => {
      expect(document.querySelector('[role="menu"]')).not.toBeNull();
    });
    await expect.element(page.getByRole("menuitem", { name: "Copy full path" })).toBeVisible();
    expect(openResourceSpy).not.toHaveBeenCalled();
  });
});
