import type { ComposerContextClipboardFragment } from "@exodus/contracts/content";
import { EnvironmentId, ThreadId } from "@exodus/contracts/protocol/identity";
import {
  COMPOSER_CONTEXT_CLIPBOARD_MIME,
  encodeComposerContextFragment,
} from "@exodus/shared/composerContextClipboard";
import { threadContextRecord } from "@exodus/shared/composerContextReferences";
import { formatThreadLink, hostedThreadLink } from "@exodus/shared/threadLinks";
import { describe, expect, it } from "vite-plus/test";

import { importPastedComposerText } from "~/domains/interaction/editor/composerInlineTokenPaste";

const thread = {
  environmentId: EnvironmentId.make("env-1"),
  threadId: ThreadId.make("thread-1"),
};
function threadCopyPayload(title: string, hostedOrigin: string) {
  const record = threadContextRecord(thread, title);
  return {
    value: hostedOrigin === "" ? formatThreadLink(thread) : hostedThreadLink(thread, hostedOrigin),
    fragment: {
      version: 1,
      source: { environmentId: thread.environmentId },
      records: [record],
    } satisfies ComposerContextClipboardFragment,
  };
}
const clipboard = (data: Record<string, string>) => ({
  getData: (type: string) => data[type] ?? "",
});
const chip = (title: string) =>
  `[${title}](t3-context://v1/thread/${threadContextRecord(thread, title).contextId})`;

/** Imports every record it is offered, as the composer does for a thread its agent can read. */
const importAll =
  (imported: Array<ComposerContextClipboardFragment>) =>
  (fragment: ComposerContextClipboardFragment) => {
    imported.push(fragment);
    return new Map(fragment.records.map((record) => [record.contextId, record.contextId]));
  };

describe("importPastedComposerText", () => {
  it.each([
    ["https://app.t3.codes", "https://app.t3.codes/threads/env-1/thread-1"],
    ["", "<t3-thread://v2/env-1/thread-1>"],
  ])("pastes a copied thread link back as its chip with hosted origin %j", (origin, href) => {
    const target = threadCopyPayload("Fix the login flow", origin);
    expect(target.value).toBe(href);
    const imported: Array<ComposerContextClipboardFragment> = [];
    const text = importPastedComposerText(
      clipboard({
        "text/plain": `See ${target.value}`,
        [COMPOSER_CONTEXT_CLIPBOARD_MIME]: encodeComposerContextFragment(target.fragment)!,
      }),
      importAll(imported),
    );
    expect(text).toBe(`See ${chip("Fix the login flow")}`);
    expect(imported.map((fragment) => fragment.records)).toEqual([target.fragment.records]);
  });

  it("makes a chip of a v2 link pasted without T3's clipboard format", () => {
    const text = importPastedComposerText(
      clipboard({ "text/plain": "[Login](t3-thread://v2/env-1/thread-1)" }),
      importAll([]),
    );
    expect(text).toBe(chip("Login"));
  });

  it("keeps the link when the composer cannot take the thread", () => {
    const pasted = "https://app.t3.codes/threads/env-1/thread-1";
    expect(importPastedComposerText(clipboard({ "text/plain": pasted }), () => new Map())).toBe(
      pasted,
    );
  });

  it("imports CRLF and CR clipboard text with LF line breaks", () => {
    expect(
      importPastedComposerText(clipboard({ "text/plain": "x\r\n\r\ny\rz" }), () => new Map()),
    ).toBe("x\n\ny\nz");
  });
});
