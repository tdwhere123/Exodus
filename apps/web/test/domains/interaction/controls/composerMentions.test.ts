import { OrchestrationMessageContext } from "@exodus/contracts/content";
import { RoomMention } from "@exodus/contracts/conversation";
import { BotId, ProjectId } from "@exodus/contracts/protocol/identity";
import { serializeAssistantCitation } from "@exodus/shared/assistantCitations";
import { serializeComposerFileLink } from "@exodus/shared/composerTrigger";
import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";

import { serializeBotMention } from "~/domains/interaction/editor/doc/botMention";
import {
  buildUnifiedMentionCandidates,
  extractStructuredMentions,
  filterBotMentionCandidates,
  filterFileMentionCandidates,
  shouldSuppressSubmitForIme,
  type BotMentionSource,
} from "~/domains/interaction/controls/composerMentions";

const decodeMessageContext = Schema.decodeUnknownSync(OrchestrationMessageContext);
const decodeRoomMention = Schema.decodeUnknownSync(RoomMention);

const linId = BotId.make("bot:lin");
const adaId = BotId.make("bot:ada");
const researchId = BotId.make("bot:research");
const archivedId = BotId.make("bot:archived");
const deletingId = BotId.make("bot:deleting");
const projectId = ProjectId.make("proj:exodus");

const sampleBots: ReadonlyArray<BotMentionSource> = [
  { botId: adaId, name: "Ada", avatar: "ada", lifecycle: "active", isMain: false },
  {
    botId: archivedId,
    name: "Archived Ada",
    avatar: "clara",
    lifecycle: "archived",
    isMain: false,
  },
  { botId: deletingId, name: "Deleting Ada", avatar: null, lifecycle: "deleting", isMain: false },
  { botId: linId, name: "Lin", avatar: "lin", lifecycle: "active", isMain: true },
  { botId: researchId, name: "研究助手", avatar: null, lifecycle: "active", isMain: false },
];

describe("filterBotMentionCandidates", () => {
  it("excludes archived and deleting bots and keeps the Main Bot first", () => {
    const candidates = filterBotMentionCandidates(sampleBots, "");
    expect(candidates).toEqual([
      { kind: "bot", botId: linId, name: "Lin", avatar: "lin", isMain: true },
      { kind: "bot", botId: adaId, name: "Ada", avatar: "ada", isMain: false },
      { kind: "bot", botId: researchId, name: "研究助手", avatar: null, isMain: false },
    ]);
  });

  it("matches bot name and botId case-insensitively while preserving Main Bot priority", () => {
    expect(filterBotMentionCandidates(sampleBots, "ADA")).toEqual([
      { kind: "bot", botId: adaId, name: "Ada", avatar: "ada", isMain: false },
    ]);

    expect(filterBotMentionCandidates(sampleBots, "RESEARCH")).toEqual([
      { kind: "bot", botId: researchId, name: "研究助手", avatar: null, isMain: false },
    ]);

    expect(filterBotMentionCandidates(sampleBots, "bot:")).toEqual([
      { kind: "bot", botId: linId, name: "Lin", avatar: "lin", isMain: true },
      { kind: "bot", botId: adaId, name: "Ada", avatar: "ada", isMain: false },
      { kind: "bot", botId: researchId, name: "研究助手", avatar: null, isMain: false },
    ]);
  });
});

describe("filterFileMentionCandidates", () => {
  const paths = [
    "README.md",
    "docs/readme-notes.md",
    "apps/web/src/ui/primitives/button.tsx",
    "apps/web/src/components/ButtonGroupHelper.tsx",
    "apps/web/src/domains/interaction/controls/composerMentions.ts",
  ];

  it("returns [] when projectless even if workspace paths exist", () => {
    expect(filterFileMentionCandidates(paths, "button", { projectId: null })).toEqual([]);
    expect(filterFileMentionCandidates(paths, "button", { projectId: undefined })).toEqual([]);
    expect(filterFileMentionCandidates(paths, "button", { projectId: "   " })).toEqual([]);
    expect(filterFileMentionCandidates(paths, "button", 10, null)).toEqual([]);
    expect(filterFileMentionCandidates(null, "button")).toEqual([]);
    expect(filterFileMentionCandidates(undefined, "button")).toEqual([]);
  });

  it("ranks project-bound paths with basename prefix matches ahead of deeper substrings", () => {
    const matches = filterFileMentionCandidates(paths, "readme", { projectId });
    expect(matches.map((item) => item.path)).toEqual(["README.md", "docs/readme-notes.md"]);
    expect(matches[0]).toEqual({
      kind: "file",
      path: "README.md",
      name: "README.md",
      directory: "",
      pathKind: "file",
    });

    const buttonMatches = filterFileMentionCandidates(paths, "button", { projectId, limit: 2 });
    expect(buttonMatches.map((item) => item.path)).toEqual([
      "apps/web/src/ui/primitives/button.tsx",
      "apps/web/src/components/ButtonGroupHelper.tsx",
    ]);

    const limited = filterFileMentionCandidates(paths, "", 2);
    expect(limited).toHaveLength(2);
  });

  it("matches ComposerPathSearchEntry objects and directory path fragments", () => {
    const entries = [
      { path: "apps/web/src/domains/interaction/controls", kind: "directory" as const },
      {
        path: "apps/web/src/domains/interaction/controls/composerMentions.ts",
        kind: "file" as const,
      },
    ];
    expect(filterFileMentionCandidates(entries, "interaction/controls", { projectId })).toEqual([
      {
        kind: "file",
        path: "apps/web/src/domains/interaction/controls",
        name: "controls",
        directory: "apps/web/src/domains/interaction",
        pathKind: "directory",
      },
      {
        kind: "file",
        path: "apps/web/src/domains/interaction/controls/composerMentions.ts",
        name: "composerMentions.ts",
        directory: "apps/web/src/domains/interaction/controls",
        pathKind: "file",
      },
    ]);
  });
});

describe("buildUnifiedMentionCandidates", () => {
  const paths = ["README.md", "src/ada-helper.ts"];

  it("omits all file mentions when projectId is null", () => {
    const items = buildUnifiedMentionCandidates({
      bots: sampleBots,
      paths,
      projectId: null,
      query: "ada",
    });
    expect(items).toEqual([
      { kind: "bot", botId: adaId, name: "Ada", avatar: "ada", isMain: false },
    ]);
    expect(items.some((item) => item.kind === "file")).toBe(false);
  });

  it("merges active bot mentions and file mentions with distinct kind tags when project-bound", () => {
    const items = buildUnifiedMentionCandidates({
      bots: sampleBots,
      paths,
      projectId,
      query: "ada",
    });
    expect(items).toEqual([
      { kind: "bot", botId: adaId, name: "Ada", avatar: "ada", isMain: false },
      {
        kind: "file",
        path: "src/ada-helper.ts",
        name: "ada-helper.ts",
        directory: "src",
        pathKind: "file",
      },
    ]);
  });
});

describe("shouldSuppressSubmitForIme", () => {
  it("suppresses Enter submission during Chinese/Japanese/Korean IME composition", () => {
    expect(shouldSuppressSubmitForIme({ key: "Enter", isComposing: true, keyCode: 13 })).toBe(true);
    expect(shouldSuppressSubmitForIme({ key: "Enter", isComposing: false, keyCode: 229 })).toBe(
      true,
    );
    expect(shouldSuppressSubmitForIme({ key: "Enter", which: 229 })).toBe(true);
    expect(
      shouldSuppressSubmitForIme({
        key: "Enter",
        nativeEvent: { isComposing: true, keyCode: 13 },
      }),
    ).toBe(true);
    expect(
      shouldSuppressSubmitForIme({
        key: "Enter",
        nativeEvent: { isComposing: false, keyCode: 229 },
      }),
    ).toBe(true);
    expect(shouldSuppressSubmitForIme({ key: "Process", isComposing: false })).toBe(true);
    expect(
      shouldSuppressSubmitForIme({ key: "Enter", isComposing: false, keyCode: 13 }, true),
    ).toBe(true);
  });

  it("allows normal non-composing Enter submission", () => {
    expect(shouldSuppressSubmitForIme({ key: "Enter", isComposing: false, keyCode: 13 })).toBe(
      false,
    );
  });
});

describe("extractStructuredMentions", () => {
  it("extracts known Bot IDs, file references, RoomMentions, and OrchestrationMessageContext", () => {
    const adaToken = serializeBotMention({ botId: adaId, label: "Ada" });
    const researchToken = serializeBotMention({ botId: researchId, label: "研究助手" });
    const unknownToken = serializeBotMention({ botId: BotId.make("bot:stranger"), label: "Ghost" });
    const fileLink = serializeComposerFileLink("apps/web/src/ui/primitives/button.tsx");
    const prompt = `请 ${adaToken} 与 ${researchToken} 和 ${unknownToken} 检查 ${fileLink} 以及 @AGENTS.md`;

    const extracted = extractStructuredMentions(prompt, [linId, adaId, researchId]);
    expect(extracted.mentionedBotIds).toEqual([adaId, researchId]);
    expect(extracted.filePaths).toEqual(["apps/web/src/ui/primitives/button.tsx", "AGENTS.md"]);
    expect(extracted.plainText).toBe(
      `请 @Ada 与 @研究助手 和 ${unknownToken} 检查 button.tsx 以及 @AGENTS.md`,
    );

    expect(extracted.roomMentions).toEqual([
      { kind: "bot", botId: adaId, label: "Ada" },
      { kind: "bot", botId: researchId, label: "研究助手" },
      {
        kind: "resource",
        resourceKind: "file",
        path: "apps/web/src/ui/primitives/button.tsx",
        label: "button.tsx",
      },
      { kind: "resource", resourceKind: "file", path: "AGENTS.md", label: "AGENTS.md" },
    ]);
    for (const mention of extracted.roomMentions) {
      expect(() => decodeRoomMention(mention)).not.toThrow();
    }

    const decodedContext = decodeMessageContext(extracted.messageContext);
    expect(decodedContext.records).toHaveLength(2);
    expect(decodedContext.records.map((record) => record.kind)).toEqual(["mention", "mention"]);
  });

  it("deduplicates repeated mentions and ignores mentions inside citations", () => {
    const adaToken = serializeBotMention({ botId: adaId, label: "Ada" });
    const citationSource = serializeAssistantCitation({
      version: 1,
      environmentId: "env:local" as never,
      threadId: "thread:1" as never,
      messageId: "msg:1" as never,
      text: "Check @IGNORED.md",
      start: 0,
      end: 15,
      prefix: "",
      suffix: "",
    });
    const prompt = `${adaToken} ${adaToken} @README.md @README.md ${citationSource}`;
    const extracted = extractStructuredMentions(prompt, new Set([adaId]));
    expect(extracted.mentionedBotIds).toEqual([adaId]);
    expect(extracted.filePaths).toEqual(["README.md"]);
    expect(extracted.messageContext?.records).toHaveLength(1);
    expect(extracted.plainText).toBe(`@Ada @Ada @README.md @README.md ${citationSource}`);
  });
});
