import { useQuery } from "@tanstack/react-query";
import { AppShell } from "./layout/AppShell";
import { queryKeys } from "./cache/keys";
import { getRuntimeClient } from "./cache/runtimeClient";
import { useUiState } from "./state/uiStore";
import { InboxPage } from "./pages/InboxPage";
import { SetupPage } from "./pages/SetupPage";
import { AgentDetailPage } from "./pages/AgentDetailPage";
import { ChatPage } from "./pages/ChatPage";
import { WorkItemsPage } from "./pages/WorkItemsPage";
import { ApprovalsPage } from "./pages/ApprovalsPage";
import { ArtifactsPage } from "./pages/ArtifactsPage";
import { AutomationPage } from "./pages/AutomationPage";
import { SettingsPage } from "./pages/SettingsPage";
import { WorkspacesPage } from "./pages/WorkspacesPage";
import { StatusChip } from "./components";

export function App(): React.ReactElement {
  const ui = useUiState();
  const client = getRuntimeClient();
  const snapshotQuery = useQuery({
    queryKey: queryKeys.snapshot,
    queryFn: () => client.fetchUiSnapshot(),
  });

  if (snapshotQuery.isLoading || !snapshotQuery.data) {
    return (
      <div style={{ padding: 24 }}>
        <StatusChip tone="pending" label="加载假数据快照…" />
      </div>
    );
  }

  const snapshot = snapshotQuery.data;

  let page: React.ReactNode;
  switch (ui.nav) {
    case "setup":
      page = <SetupPage snapshot={snapshot} />;
      break;
    case "agents":
      page = <AgentDetailPage snapshot={snapshot} />;
      break;
    case "rooms":
      page = <ChatPage snapshot={snapshot} />;
      break;
    case "work-items":
      page = <WorkItemsPage snapshot={snapshot} />;
      break;
    case "approvals":
      page = <ApprovalsPage snapshot={snapshot} />;
      break;
    case "artifacts":
      page = <ArtifactsPage snapshot={snapshot} />;
      break;
    case "automation":
      page = <AutomationPage snapshot={snapshot} />;
      break;
    case "settings":
      page = <SettingsPage snapshot={snapshot} />;
      break;
    case "workspaces":
      page = <WorkspacesPage />;
      break;
    case "inbox":
    default:
      page = <InboxPage snapshot={snapshot} />;
  }

  return <AppShell snapshot={snapshot}>{page}</AppShell>;
}
