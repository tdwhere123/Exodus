import { T, useGT, useMessages } from "gt-react";
import type { KeyboardEvent } from "react";

import { CaretDown, Check } from "~/ui/icons";
import { Spinner } from "~/ui/layout/spinner";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "~/ui/overlays/menu";
import type { GitCommitSubmitPayload } from "../workbench/gitWorkbenchTypes";
import { resolveCommitPrimaryAction } from "./commitAction";

import "./commit-composer.css";

export interface CommitComposerProps {
  readonly message: string;
  readonly onMessageChange: (message: string) => void;
  readonly amend: boolean;
  readonly onAmendChange: (amend: boolean) => void;
  readonly stagedCount: number;
  readonly unstagedCount: number;
  readonly hasConflicts?: boolean | undefined;
  readonly isCommitting?: boolean | undefined;
  readonly onSubmit?: ((payload: GitCommitSubmitPayload) => void) | undefined;
}

export function CommitComposer({
  message,
  onMessageChange,
  amend,
  onAmendChange,
  stagedCount,
  unstagedCount,
  hasConflicts = false,
  isCommitting = false,
  onSubmit,
}: CommitComposerProps) {
  const gt = useGT();
  const resolveMessage = useMessages();
  const action = resolveCommitPrimaryAction(
    {
      stagedCount,
      unstagedCount,
      message,
      amend,
      hasConflicts,
      isCommitting,
    },
    resolveMessage,
  );

  const submitCommit = () => {
    if (action.disabled || !onSubmit) return;
    onSubmit({
      message: message.trim(),
      amend: action.amend,
      stageAll: action.stageAllBeforeCommit,
    });
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (
      !event.nativeEvent.isComposing &&
      !event.repeat &&
      (event.metaKey || event.ctrlKey) &&
      event.key === "Enter"
    ) {
      event.preventDefault();
      submitCommit();
    }
  };

  return (
    <div data-slot="git-commit-composer">
      <div data-slot="git-commit-input-wrap" data-replicated-value={`${message}\n`}>
        <textarea
          data-slot="git-commit-textarea"
          rows={2}
          value={message}
          disabled={isCommitting}
          placeholder={amend ? gt("Amend commit message") : gt("Commit message")}
          aria-label={gt("Commit message")}
          onChange={(event) => onMessageChange(event.target.value)}
          onKeyDown={handleKeyDown}
        />
      </div>

      <div data-slot="git-commit-actions">
        <button
          type="button"
          data-slot="git-commit-primary"
          disabled={action.disabled || !onSubmit}
          onClick={submitCommit}
        >
          {isCommitting ? <Spinner size="xs" aria-hidden="true" /> : null}
          <span>{action.label}</span>
        </button>

        <AmendMenu amend={amend} onAmendChange={onAmendChange} isCommitting={isCommitting} />
      </div>
    </div>
  );
}

function AmendMenu({
  amend,
  onAmendChange,
  isCommitting,
}: Pick<CommitComposerProps, "amend" | "onAmendChange" | "isCommitting">) {
  const gt = useGT();
  return (
    <Menu>
      <MenuTrigger
        render={
          <button
            type="button"
            data-slot="git-commit-split-trigger"
            disabled={isCommitting}
            aria-label={gt("More commit options")}
          />
        }
      >
        <CaretDown size={12} aria-hidden="true" />
      </MenuTrigger>
      <MenuPopup align="end" sideOffset={4}>
        <MenuItem onClick={() => onAmendChange(!amend)}>
          <span className="flex-1">
            <T>Amend last commit</T>
          </span>
          {amend ? <Check size={13} aria-hidden="true" /> : null}
        </MenuItem>
      </MenuPopup>
    </Menu>
  );
}
