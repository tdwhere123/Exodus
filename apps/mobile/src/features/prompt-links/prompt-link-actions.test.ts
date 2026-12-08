import { parseNewThreadLink, promptLinkAppPath } from "@exodus/shared/promptLinks";
import { expect, it, vi } from "vite-plus/test";

import { tryCopyTextWithHaptic } from "../../lib/copyTextWithHaptic";
import { copyPromptLink } from "./prompt-link-actions";

vi.mock("../../components/ui/Dialog", () => ({ alert: vi.fn() }));
vi.mock("../../lib/copyTextWithHaptic", () => ({
  tryCopyTextWithHaptic: vi.fn(async () => true),
}));
vi.mock("../../state/use-composer-drafts", () => ({}));

it("copies an Exodus prompt link without putting the draft in an upstream website URL", async () => {
  const prompt = "我的草稿 & notes?";
  await copyPromptLink(prompt);
  const [link, options] = vi.mocked(tryCopyTextWithHaptic).mock.calls[0]!;
  expect(link).toMatch(/^exodus:\/\/new\?prompt=/);
  expect(options).toEqual({ target: "prompt link" });
  expect(promptLinkAppPath(link)).toBe("/new" + new URL(link).search);
  expect(parseNewThreadLink(new URL(link).search)).toMatchObject({
    ok: true,
    value: { kind: "new", prompt: { text: prompt } },
  });
});
