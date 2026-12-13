import { T, useGT } from "gt-react";

import { CaretDown, Check, GitBranch } from "~/ui/icons";
import { SegmentedControl } from "~/ui/navigation/SegmentedControl";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "~/ui/overlays/menu";
import type { GitBranchItem, GitBranchScope } from "../workbench/gitWorkbenchTypes";

export interface BranchFilterBarProps {
  readonly scope: GitBranchScope;
  readonly onScopeChange: (scope: GitBranchScope) => void;
  readonly branches: ReadonlyArray<GitBranchItem>;
  readonly selectedBranch: string | null;
  readonly onSelectBranch: (branchName: string | null) => void;
}

export function BranchFilterBar({
  scope,
  onScopeChange,
  branches,
  selectedBranch,
  onSelectBranch,
}: BranchFilterBarProps) {
  const gt = useGT();
  const visibleBranches = branches.filter((branch) => branch.kind === scope);
  const triggerLabel = selectedBranch ?? gt("All branches");

  return (
    <div data-slot="git-branch-filter-bar">
      <SegmentedControl<GitBranchScope>
        variant="text"
        ariaLabel={gt("Branch scope")}
        size="sm"
        items={[
          { id: "local", label: <T>Local</T> },
          { id: "remote", label: <T>Remote</T> },
        ]}
        value={scope}
        onValueChange={onScopeChange}
      />

      <Menu>
        <MenuTrigger
          render={
            <button
              type="button"
              data-slot="git-branch-dropdown-trigger"
              aria-label={gt("Filter by branch")}
            />
          }
        >
          <GitBranch size={12} weight="regular" aria-hidden="true" />
          <span data-slot="git-branch-dropdown-label">{triggerLabel}</span>
          <CaretDown size={11} aria-hidden="true" />
        </MenuTrigger>
        <MenuPopup align="end" sideOffset={4}>
          <MenuItem onClick={() => onSelectBranch(null)}>
            <span className="flex-1">
              <T>All branches</T>
            </span>
            {selectedBranch === null ? <Check size={13} aria-hidden="true" /> : null}
          </MenuItem>
          {visibleBranches.length > 0 ? <MenuSeparator /> : null}
          {visibleBranches.map((branch) => {
            const active = selectedBranch === branch.name;
            return (
              <MenuItem
                key={`${branch.kind}:${branch.name}`}
                onClick={() => onSelectBranch(branch.name)}
              >
                <GitBranch size={13} weight="regular" aria-hidden="true" />
                <span className="min-w-0 flex-1 truncate">{branch.name}</span>
                {branch.isCurrent ? (
                  <span data-slot="git-branch-current-tag">
                    <T>current</T>
                  </span>
                ) : null}
                {active ? <Check size={13} aria-hidden="true" /> : null}
              </MenuItem>
            );
          })}
        </MenuPopup>
      </Menu>
    </div>
  );
}
