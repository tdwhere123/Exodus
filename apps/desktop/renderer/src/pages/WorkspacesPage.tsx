import { Panel, Badge } from "../components";

export function WorkspacesPage(): React.ReactElement {
  return (
    <Panel title="工作区（假数据）">
      <p>
        <Badge>假数据</Badge> 工作区列表仅作 IA 占位；绑定与同步属后续波次，不在本原型接线。
      </p>
      <ul>
        <li>review-only/workspace-a</li>
        <li>review-only/workspace-b</li>
      </ul>
    </Panel>
  );
}
