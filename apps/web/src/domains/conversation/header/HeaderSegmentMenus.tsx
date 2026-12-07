import { T, useGT, Var } from "gt-react";

import { ArrowClockwise, Check, Clock, FolderSimple, Lock, Plus, SignOut } from "~/ui/icons";
import {
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuItemDetail,
  MenuItemLabel,
  MenuSeparator,
  MenuSub,
  MenuSubPopup,
  MenuSubTrigger,
} from "~/ui/overlays/menu";

import type {
  ConversationHeaderProjection,
  HeaderProjectOption,
  HeaderRestorableSegment,
} from "./headerTypes";

function RestorableSegmentMenuItems({
  segments,
  onRestore,
}: {
  readonly segments: readonly HeaderRestorableSegment[];
  readonly onRestore: (segment: HeaderRestorableSegment) => void;
}) {
  const gt = useGT();
  return (
    <>
      {segments.map((segment) => (
        <MenuItem key={segment.bindingId} onClick={() => onRestore(segment)}>
          <Clock size={14} aria-hidden="true" />
          <MenuItemLabel>
            {segment.projectTitle ? (
              <T>
                Segment #<Var>{segment.generation}</Var> (<Var>{segment.projectTitle}</Var>)
              </T>
            ) : (
              <T>
                Segment #<Var>{segment.generation}</Var> (Personal)
              </T>
            )}
          </MenuItemLabel>
          {segment.requiresGrantPrompt ? (
            <MenuItemDetail aria-label={gt("Requires project access")}>
              <Lock size={12} aria-hidden="true" />
            </MenuItemDetail>
          ) : null}
        </MenuItem>
      ))}
    </>
  );
}

export function HeaderProjectMenuItems({
  projection,
  actionPending,
  onSelectProject,
  onReturnToProjectless,
}: {
  readonly projection: ConversationHeaderProjection;
  readonly actionPending: boolean;
  readonly onSelectProject: (option: HeaderProjectOption) => void;
  readonly onReturnToProjectless: () => void;
}) {
  const gt = useGT();
  const hasProject = projection.currentProject !== null;
  const disabled = !projection.canManageSegments || actionPending;

  return (
    <>
      <MenuGroup>
        <MenuGroupLabel>
          <T>Project</T>
        </MenuGroupLabel>
        {projection.projectOptions.length === 0 ? (
          <MenuItem disabled>
            <MenuItemLabel>
              <T>No projects available</T>
            </MenuItemLabel>
          </MenuItem>
        ) : (
          projection.projectOptions.map((option) => (
            <MenuItem
              key={option.projectId}
              aria-current={option.isCurrent ? "true" : undefined}
              disabled={disabled}
              onClick={() => onSelectProject(option)}
            >
              <FolderSimple size={14} aria-hidden="true" />
              <MenuItemLabel title={option.title}>{option.title}</MenuItemLabel>
              {option.isCurrent ? (
                <MenuItemDetail aria-label={gt("Current project")}>
                  <Check size={13} aria-hidden="true" />
                </MenuItemDetail>
              ) : option.requiresGrantPrompt ? (
                <MenuItemDetail aria-label={gt("Requires project access")}>
                  <Lock size={12} aria-hidden="true" />
                </MenuItemDetail>
              ) : null}
            </MenuItem>
          ))
        )}
      </MenuGroup>
      {hasProject ? (
        <>
          <MenuSeparator />
          <MenuItem disabled={disabled} onClick={onReturnToProjectless}>
            <SignOut size={14} aria-hidden="true" />
            <MenuItemLabel>
              <T>Return to personal (no project)</T>
            </MenuItemLabel>
          </MenuItem>
        </>
      ) : null}
    </>
  );
}

export function HeaderSegmentMenuItems({
  projection,
  actionPending,
  onOpenNewSegment,
  onRestoreSegment,
  onOpenRestartDialog,
}: {
  readonly projection: ConversationHeaderProjection;
  readonly actionPending: boolean;
  readonly onOpenNewSegment: () => void;
  readonly onRestoreSegment: (segment: HeaderRestorableSegment) => void;
  readonly onOpenRestartDialog: () => void;
}) {
  return (
    <MenuGroup>
      <MenuGroupLabel>
        <T>Segment</T>
      </MenuGroupLabel>
      <MenuItem
        disabled={!projection.canManageSegments || actionPending}
        onClick={onOpenNewSegment}
      >
        <Plus size={14} aria-hidden="true" />
        <MenuItemLabel>
          <T>Open new segment without prior turns</T>
        </MenuItemLabel>
      </MenuItem>

      {projection.restorableSegments.length > 0 ? (
        <MenuSub>
          <MenuSubTrigger disabled={!projection.canManageSegments || actionPending}>
            <Clock size={14} aria-hidden="true" />
            <MenuItemLabel>
              <T>Restore segment</T>
            </MenuItemLabel>
          </MenuSubTrigger>
          <MenuSubPopup>
            <RestorableSegmentMenuItems
              segments={projection.restorableSegments}
              onRestore={onRestoreSegment}
            />
          </MenuSubPopup>
        </MenuSub>
      ) : null}

      <MenuItem disabled={!projection.canRestart || actionPending} onClick={onOpenRestartDialog}>
        <ArrowClockwise size={14} aria-hidden="true" />
        <MenuItemLabel>
          <T>Restart segment…</T>
        </MenuItemLabel>
      </MenuItem>
    </MenuGroup>
  );
}
