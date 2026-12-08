import type { ServerProvider } from "@exodus/contracts/host";
import type { BotId, ConversationId, ProjectId } from "@exodus/contracts/protocol/identity";
import {
  replaceTextRange,
  serializeComposerFileLink,
  type ComposerTrigger,
} from "@exodus/shared/composerTrigger";
import { normalizeSearchQuery } from "@exodus/shared/searchRanking";
import { msg } from "gt-react";

import { m } from "~/i18n/messages";

import {
  buildUnifiedMentionCandidates,
  extractStructuredMentions,
  type BotMentionCandidate,
  type BotMentionSource,
  type FileMentionCandidate,
  type FileMentionSource,
} from "../controls/composerMentions";
import { serializeBotMention } from "../editor/doc/botMention";
import type { InteractionTargetStore } from "../target/interactionTargetStore";

export interface ComposerSlashCommandSource {
  readonly command: string;
  readonly label?: string | undefined;
  readonly description?: string | undefined;
}

export interface ComposerSlashCommandCandidate {
  readonly kind: "slash-command";
  readonly command: string;
  readonly label: string;
  readonly description?: string | undefined;
}

export interface ComposerSkillSource {
  readonly name: string;
  readonly label?: string | undefined;
  readonly description?: string | undefined;
}

export interface ComposerSkillCandidate {
  readonly kind: "skill";
  readonly name: string;
  readonly label: string;
  readonly description?: string | undefined;
}

export interface ComposerPullRequestSource {
  readonly number: number;
  readonly title: string;
  readonly reference?: string | undefined;
}

export interface ComposerPullRequestCandidate {
  readonly kind: "pull-request";
  readonly number: number;
  readonly title: string;
  readonly reference: string;
}

// A shortcut for a human selecting visible Room participants, never a runtime wildcard.
const MAX_ROOM_MENTION_SHORTCUT_SIZE = 32;
type AllRoomMembersCandidate = {
  readonly kind: "room-all";
  readonly members: readonly Pick<BotMentionSource, "botId" | "name">[];
};

export type ComposerTriggerCandidate =
  | AllRoomMembersCandidate
  | BotMentionCandidate
  | FileMentionCandidate
  | ComposerSlashCommandCandidate
  | ComposerSkillCandidate
  | ComposerPullRequestCandidate;

const DEFAULT_SLASH_COMMAND_SPECS = [
  { command: "clear", label: "/clear", description: msg("Start a fresh session") },
  { command: "fork", label: "/fork", description: msg("Branch from this point") },
  { command: "model", label: "/model", description: msg("Switch model or effort") },
  { command: "plan", label: "/plan", description: msg("Draft a plan first") },
  { command: "default", label: "/default", description: msg("Return to default mode") },
] as const;

function getDefaultComposerSlashCommands(): ReadonlyArray<ComposerSlashCommandSource> {
  return DEFAULT_SLASH_COMMAND_SPECS.map((entry) => ({
    command: entry.command,
    label: entry.label,
    description: m(entry.description),
  }));
}

function matchesQuery(fields: ReadonlyArray<string | undefined>, query: string): boolean {
  const normalized = normalizeSearchQuery(query.normalize("NFC"));
  if (normalized.length === 0) return true;
  return fields.some((field) => field?.normalize("NFC").toLowerCase().includes(normalized));
}

export function deriveComposerSlashCommandsFromProviders(
  providers: ReadonlyArray<ServerProvider> | undefined,
): readonly ComposerSlashCommandSource[] {
  const byCommand = new Map<string, ComposerSlashCommandSource>();
  for (const command of getDefaultComposerSlashCommands()) {
    byCommand.set(command.command, command);
  }
  for (const provider of providers ?? []) {
    if (!provider.enabled) continue;
    for (const command of provider.slashCommands ?? []) {
      const normalized = command.name.replace(/^\//, "").trim();
      if (!normalized || normalized === "side" || byCommand.has(normalized)) continue;
      byCommand.set(normalized, {
        command: normalized,
        label: `/${normalized}`,
        description: command.description,
      });
    }
  }
  return [...byCommand.values()];
}

export function buildComposerTriggerCandidates(input: {
  readonly trigger: ComposerTrigger | null;
  readonly bots: ReadonlyArray<BotMentionSource>;
  readonly paths: ReadonlyArray<FileMentionSource>;
  readonly activeRoomMemberBotIds?: ReadonlyArray<BotId> | undefined;
  readonly projectId: ProjectId | string | null;
  readonly slashCommands?: ReadonlyArray<ComposerSlashCommandSource> | undefined;
  readonly skills?: ReadonlyArray<ComposerSkillSource> | undefined;
  readonly pullRequests?: ReadonlyArray<ComposerPullRequestSource> | undefined;
}): readonly ComposerTriggerCandidate[] {
  const { trigger } = input;
  if (trigger === null) return [];

  if (trigger.kind === "path") {
    const candidates = buildUnifiedMentionCandidates({
      bots: input.bots,
      paths: input.paths,
      projectId: input.projectId,
      query: trigger.query,
    });
    if (
      !input.activeRoomMemberBotIds ||
      !matchesQuery(["all", "everyone", "所有人", "全体成员"], trigger.query)
    )
      return candidates;
    const ids = [...new Set(input.activeRoomMemberBotIds)];
    // Never present a partial or unbounded roster as "everyone".
    if (ids.length === 0 || ids.length > MAX_ROOM_MENTION_SHORTCUT_SIZE) return candidates;
    const byId = new Map(
      input.bots.filter((bot) => bot.lifecycle === "active").map((bot) => [bot.botId, bot]),
    );
    const members = ids.flatMap((id) => byId.get(id) ?? []);
    if (members.length !== ids.length) return candidates;
    const firstFile = candidates.findIndex((item) => item.kind === "file");
    const position = firstFile === -1 ? candidates.length : firstFile;
    return [
      ...candidates.slice(0, position),
      { kind: "room-all", members },
      ...candidates.slice(position),
    ];
  }

  if (trigger.kind === "slash-command") {
    const commands = input.slashCommands ?? getDefaultComposerSlashCommands();
    return commands
      .filter((item) => matchesQuery([item.command, item.label, item.description], trigger.query))
      .slice(0, 12)
      .map((item): ComposerSlashCommandCandidate => ({
        kind: "slash-command",
        command: item.command,
        label: item.label ?? `/${item.command}`,
        ...(item.description === undefined ? {} : { description: item.description }),
      }));
  }

  if (trigger.kind === "skill") {
    const skills = input.skills ?? [];
    return skills
      .filter((item) => matchesQuery([item.name, item.label, item.description], trigger.query))
      .slice(0, 12)
      .map((item): ComposerSkillCandidate => ({
        kind: "skill",
        name: item.name,
        label: item.label ?? `$${item.name}`,
        ...(item.description === undefined ? {} : { description: item.description }),
      }));
  }

  const pullRequests = input.pullRequests ?? [];
  return pullRequests
    .filter((item) =>
      matchesQuery([String(item.number), item.title, item.reference], trigger.query),
    )
    .slice(0, 12)
    .map((item): ComposerPullRequestCandidate => ({
      kind: "pull-request",
      number: item.number,
      title: item.title,
      reference: item.reference ?? `#${item.number}`,
    }));
}

export function applyComposerTriggerSelection(input: {
  readonly store: InteractionTargetStore;
  readonly conversationId: ConversationId;
  readonly text: string;
  readonly trigger: ComposerTrigger;
  readonly candidate: ComposerTriggerCandidate;
}): { readonly text: string; readonly cursor: number } {
  let token: string;
  switch (input.candidate.kind) {
    case "room-all": {
      // Insert the exact named recipients so the user can review or remove each before sending.
      // Ignore the replaced trigger when deduplicating against existing structured mentions.
      const existing = new Set(
        extractStructuredMentions(
          input.text.slice(0, input.trigger.rangeStart) +
            " " +
            input.text.slice(input.trigger.rangeEnd),
          "room",
        ).mentionedBotIds,
      );
      token = input.candidate.members
        .filter(({ botId }) => !existing.has(botId))
        .map(({ botId, name }) => serializeBotMention({ botId, label: name }))
        .join(" ");
      break;
    }
    case "bot":
      token = serializeBotMention({
        botId: input.candidate.botId,
        label: input.candidate.name,
      });
      break;
    case "file":
      token = serializeComposerFileLink(input.candidate.path);
      break;
    case "slash-command":
      token = `/${input.candidate.command}`;
      break;
    case "skill":
      token = `$${input.candidate.name}`;
      break;
    case "pull-request":
      token = input.candidate.reference;
      break;
  }
  const replaced = replaceTextRange(
    input.text,
    input.trigger.rangeStart,
    input.trigger.rangeEnd,
    token.length === 0 ? "" : `${token} `,
  );
  input.store.setDraftText(input.conversationId, replaced.text);
  return replaced;
}
