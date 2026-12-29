import type { DomainProjectionState } from "@exodus/client-runtime/protocol/projection";
import type { InteractionTargetStore } from "@exodus/client-runtime/conversation/composer";
import type { EnvironmentId } from "@exodus/contracts/protocol/identity";
import { useGT, useLocale } from "gt-react";
import { buildSwitchProjectPlan } from "~/domains/conversation/header/headerController";
import { useSegmentActions } from "~/domains/conversation/header/headerSegmentActions";
import { useMatterRead } from "~/domains/work/matter/matterQueries";
import { newExodusRequestId, useExodusDispatchCommand } from "~/environments/exodus";
import { CaretDown } from "~/ui/icons";
import {
  Menu,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuItemLabel,
  MenuPopup,
  MenuSeparator,
  MenuTrigger,
} from "~/ui/overlays/menu";
import { Button } from "~/ui/primitives/button";
import { useConversationDraft } from "../target/useInteractionTarget";
import { mainDraftConflict } from "./composerEnvelope";
import type { MainComposerTargetBinding } from "./composerTypes";

export function MainMatterMenu({
  environmentId,
  domainState,
  target,
  store,
  online,
  paused,
}: {
  environmentId: EnvironmentId;
  domainState: DomainProjectionState;
  target: MainComposerTargetBinding;
  store: InteractionTargetStore;
  online: boolean;
  paused: boolean;
}) {
  const gt = useGT();
  const zh = useLocale().startsWith("zh");
  const { botId, conversationId, expectedVersion, projectId } = target;
  const current = target.currentMatterId ?? null;
  const draft = useConversationDraft(conversationId, store);
  const conflict = mainDraftConflict(target, draft);
  const next = draft?.mainTarget?.matterId;
  // Owner titles stay on this device. Scope the query by Bot without impersonating the Bot.
  const list = useMatterRead(
    environmentId,
    online ? { action: "list", history: false } : null,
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
  const dispatch = useExodusDispatchCommand({ reportFailure: false });
  const { runPlan, actionError, actionPending, setActionError } = useSegmentActions(
    {
      domainState,
      botId,
      createRequestId: newExodusRequestId,
      onDispatchEnvelope: (envelope) => dispatch(environmentId, envelope),
      onGrantRequired: (): void => setActionError(gt("Requires project access")),
    },
    null,
  );
  const disabled = !online || actionPending || expectedVersion === undefined;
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
  return (
    <>
      <Menu key={expectedVersion}>
        <MenuTrigger render={<Button size="compact" variant="ghost-muted" />}>
          <span className="max-w-[min(8rem,24vw)] truncate">{label(current)}</span>
          {conflict ? (
            <span>{zh ? gt("草稿目标已变") : gt("Draft target changed")}</span>
          ) : next !== undefined ? (
            <span className="max-w-[min(8rem,24vw)] truncate">→ {label(next)}</span>
          ) : null}
          <CaretDown aria-hidden />
        </MenuTrigger>
        <MenuPopup side="top" align="start" className="w-[min(22rem,calc(100vw-1rem))]">
          <MenuGroup>
            <MenuGroupLabel>{zh ? gt("立即接续") : gt("Continue now")}</MenuGroupLabel>
            {choices.map((matterId) => (
              <MenuItem
                key={JSON.stringify(matterId)}
                disabled={disabled}
                onClick={() =>
                  runPlan((input) => buildSwitchProjectPlan({ ...input, projectId, matterId }))
                }
              >
                <MenuItemLabel>
                  {matterId !== null
                    ? label(matterId)
                    : zh
                      ? gt("返回日常")
                      : gt("Return to everyday chat")}
                </MenuItemLabel>
              </MenuItem>
            ))}
            {!choices.length && (
              <MenuItem disabled>
                <MenuItemLabel>
                  {list.error || !online
                    ? unavailable
                    : list.isPending
                      ? gt("Loading…")
                      : zh
                        ? gt("暂无可接续的事项")
                        : gt("No active matters")}
                </MenuItemLabel>
              </MenuItem>
            )}
          </MenuGroup>
          <MenuSeparator />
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
      {actionError && <span role="alert">{actionError}</span>}
    </>
  );
}
