import { EnvironmentId } from "@exodus/contracts/protocol/identity";
import { expect, it } from "vite-plus/test";

import {
  canUseMarkdownFileShellActions,
  hasMarkdownFilePrimaryAction,
  markdownFileCopyMenuItems,
  shouldUseMarkdownFileBrowserPrimaryAction,
} from "~/domains/conversation/markdown/blocks/MarkdownFileLink.logic";

it("builds relative and full copy menu items while keeping file line positions", () => {
  expect(
    markdownFileCopyMenuItems({
      targetPath: "/repo/src/App.tsx:42:5",
      workspaceRelativePath: "src/App.tsx",
    }),
  ).toEqual([
    {
      id: "copy-relative",
      label: "Copy relative path",
      value: "src/App.tsx:42:5",
      title: "Relative path",
    },
    {
      id: "copy-full",
      label: "Copy full path",
      value: "/repo/src/App.tsx:42:5",
      title: "Full path",
    },
  ]);

  expect(
    markdownFileCopyMenuItems({
      targetPath: "/outside/file.txt",
      workspaceRelativePath: null,
    }),
  ).toEqual([
    {
      id: "copy-full",
      label: "Copy full path",
      value: "/outside/file.txt",
      title: "Full path",
    },
  ]);
});

it("resolves primary action and shell-action availability flags cleanly", () => {
  const environmentId = EnvironmentId.make("env-1");
  expect(canUseMarkdownFileShellActions(environmentId, "local-exec", true)).toBe(true);
  expect(canUseMarkdownFileShellActions(null, "local-exec", true)).toBe(false);
  expect(canUseMarkdownFileShellActions(environmentId, "remote", true)).toBe(false);

  expect(
    hasMarkdownFilePrimaryAction({
      canOpenInEditor: false,
      canOpenInBrowser: false,
      canOpenInPanel: false,
      canOpenMedia: false,
    }),
  ).toBe(false);

  expect(
    shouldUseMarkdownFileBrowserPrimaryAction({
      canOpenInEditor: false,
      canOpenInBrowser: true,
      canOpenInPanel: false,
    }),
  ).toBe(true);

  expect(
    shouldUseMarkdownFileBrowserPrimaryAction({
      canOpenInEditor: false,
      canOpenInBrowser: true,
      canOpenInPanel: true,
    }),
  ).toBe(false);
});
