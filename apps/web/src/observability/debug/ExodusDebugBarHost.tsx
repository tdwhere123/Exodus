import { isExodusDebugBarEnabled } from "./debugGate";
import { ExodusDebugBar } from "./ExodusDebugBar";
import { useExodusDebugInspector } from "./useExodusDebugInspector";

export function ExodusDebugBarHost() {
  if (!isExodusDebugBarEnabled()) {
    return null;
  }
  return <ConnectedExodusDebugBar />;
}

function ConnectedExodusDebugBar() {
  const controller = useExodusDebugInspector();
  return <ExodusDebugBar controller={controller} defaultExpanded={false} />;
}
