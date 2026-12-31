import type { InteractionTargetStore } from "@exodus/client-runtime/conversation/composer";
import type { EnvironmentId } from "@exodus/contracts/protocol/identity";
import { useGT, useLocale } from "gt-react";
import { useMatterRead } from "~/domains/work/matter/MatterTimeline";
import { CaretDown } from "~/ui/icons";
import {
  Menu,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuItemLabel,
  MenuPopup,
  MenuTrigger,
} from "~/ui/overlays/menu";
import { Button } from "~/ui/primitives/button";
import { useConversationDraft } from "./useInteractionTarget";
import { mainDraftConflict } from "../composer/composerEnvelope";
import type { MainComposerTargetBinding } from "../composer/composerTypes";

export function MainMatterMenu({
  environmentId,
  target,
  store,
  online,
  paused,
}: {
  environmentId: EnvironmentId;
  target: MainComposerTargetBinding;
  store: InteractionTargetStore;
  online: boolean;
  paused: boolean;
}) {
  const gt = useGT();
  const zh = useLocale().startsWith("zh");
  const { botId, conversationId, expectedVersion } = target;
  const current = target.currentMatterId ?? null;
  const draft = useConversationDraft(conversationId, store);
  const conflict = mainDraftConflict(target, draft);
  const next = draft?.mainTarget?.matterId;
  const needsDecision = conflict || next !== undefined;
  // Owner titles stay on this device. Scope the query by Bot without impersonating the Bot.
  const list = useMatterRead(
    environmentId,
    online && (current !== null || needsDecision) ? { action: "list", history: false } : null,
    botId,
  );
  const items =
    online && !list.error && !list.isPending && list.data?.kind === "list" ? list.data.items : [];
  const titles = new Map(items.map((card) => [card.matterId, card.title]));
  const counts = new Map<string, number>();
  for (const title of titles.values()) counts.set(title, (counts.get(title) ?? 0) + 1);
  const history = useMatterRead(
    environmentId,
    online && current && list.isSuccess && !list.isPending && !titles.has(current)
      ? { action: "list", history: true }
      : null,
    botId,
  );
  const completed =
    online && !history.error && !history.isPending && history.data?.kind === "list"
      ? history.data.items.find((card) => card.matterId === current)
      : undefined;
  const daily = zh ? gt("日常聊天") : gt("Everyday chat");
  const unavailable = gt("Matter unavailable.");
  const label = (id: string | null) => {
    if (id === null) return daily;
    const title = titles.get(id);
    if (!title) return id === current && completed ? completed.title : unavailable;
    return counts.get(title) === 1 ? title : title + " · " + id;
  };
  const disabled = !online || expectedVersion === undefined;
  const choose = (matterId: string | null | undefined) => {
    if (disabled || expectedVersion === undefined || !store.canSend(environmentId)) return;
    store.setMainDraftTarget(conversationId, draft, {
      expectedVersion,
      ...(matterId === undefined ? {} : { matterId }),
    });
  };
  const choices = [
    ...(current === null ? [] : [null]),
    ...items
      .filter((card) => card.status === "active" || card.status === "ongoing")
      .map((card) => card.matterId)
      .filter((id) => id !== current),
  ];
  // Normal routing is performed by the Bot's context-continuation tool.
  // Do not make an everyday conversation choose a mode. A current Matter is
  // informational; explicit continuation remains available in the Matter page.
  // Only a staged target or an unresolved draft boundary needs a choice here.
  if (!needsDecision) {
    return current !== null && (titles.has(current) || completed) ? (
      <span data-slot="composer-current-matter" aria-label={label(current)}>
        {label(current)}
      </span>
    ) : null;
  }
  return (
    <Menu key={expectedVersion}>
      <MenuTrigger render={<Button size="compact" variant="ghost-muted" />}>
        <span className="max-w-[min(8rem,24vw)] truncate">
          {conflict
            ? zh
              ? gt("草稿目标已变")
              : gt("Draft target changed")
            : label(next === undefined ? current : next)}
        </span>
        <CaretDown aria-hidden />
      </MenuTrigger>
      <MenuPopup side="top" align="start" className="w-[min(19rem,calc(100vw-1rem))]">
        <MenuGroup>
          <MenuGroupLabel>{gt("Next message")}</MenuGroupLabel>
          <MenuItem
            disabled={disabled || (!conflict && next === undefined)}
            onClick={() => choose(undefined)}
          >
            <MenuItemLabel>
              {zh ? gt("确认发往当前目标") : gt("Use current target")} · {label(current)}
            </MenuItemLabel>
          </MenuItem>
          {choices.map((id) => (
            <MenuItem
              key={JSON.stringify(id)}
              disabled={disabled || paused}
              onClick={() => choose(id)}
            >
              <MenuItemLabel>
                {zh ? gt("下一条发往") : gt("Next message to")} · {label(id)}
              </MenuItemLabel>
            </MenuItem>
          ))}
        </MenuGroup>
      </MenuPopup>
    </Menu>
  );
}
