import { useDiffPanelModel } from "./useDiffPanelModel";
import type { DiffPanelProps } from "./diffPanelProps";
import { DiffScopeControls } from "./diff/panel/DiffScopeControls";
import { DiffDisplayControls } from "./diff/panel/DiffDisplayControls";
import { DiffPanelBody } from "./diff/panel/DiffPanelBody";

export function DiffPanel(props: DiffPanelProps) {
  const model = useDiffPanelModel(props);
  const header = (
    <>
      <DiffScopeControls {...model.scopeControls} />
      <DiffDisplayControls {...model.displayControls} />
    </>
  );
  const body = <DiffPanelBody {...model.body} />;
  return props.renderShell ? (
    props.renderShell(header, body)
  ) : (
    <div className="flex h-full min-w-0 flex-col bg-(--ex-canvas)">
      <div className="@container/diff-header flex h-10 shrink-0 items-center gap-2 border-b border-(--ex-border) px-3">
        {header}
      </div>
      {body}
    </div>
  );
}
