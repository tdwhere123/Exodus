import { selectActiveBots, selectMainBot } from "@exodus/client-runtime/bot";
import {
  AuthFilesystemWriteScope,
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
} from "@exodus/contracts/access";
import { T } from "gt-react";
import { useContext } from "react";
import { useEnvironmentScope } from "~/environments/access";
import { useProjects } from "~/environments/entities";
import { usePrimaryEnvironmentId } from "~/environments/environments";
import { useExodusDomainProjection } from "~/environments/exodus";
import { useFilesystemReadAccess } from "~/environments/workspace/filesystem";
import { projectEnvironment } from "~/environments/workspace/projects";
import { useAtomCommand } from "~/rpc/atomHooks";
import { SpaceStoreContext } from "~/space/spaceStore";
import { useViewAvailability } from "~/space/layout/useViewAvailability";
import { PROJECT_FILES_ROOT_PATH, type ViewProps } from "~/space/viewRegistry";
import { DailyFiles } from "./DailyFiles";

export default function DailyFilesView({ visible, resource }: ViewProps<"daily-files">) {
  const store = useContext(SpaceStoreContext);
  const { enabled: filesEnabled } = useViewAvailability("file");
  const environmentId = usePrimaryEnvironmentId();
  const { state } = useExodusDomainProjection(environmentId);
  const files = useFilesystemReadAccess(environmentId);
  const read = useEnvironmentScope(environmentId, AuthOrchestrationReadScope);
  const write = useEnvironmentScope(environmentId, AuthFilesystemWriteScope);
  const operate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const projects = useProjects();
  const command = useAtomCommand(projectEnvironment.workbenchDocuments);
  if (!environmentId || files.isPending)
    return (
      <p role="status">
        <T>Loading files…</T>
      </p>
    );
  if (!files.canReadFiles || !read)
    return (
      <p role="alert">
        <T>This connection cannot read documents.</T>
      </p>
    );
  const main = selectMainBot(state);
  const bots = selectActiveBots(state)
    .filter((b) => b.deletionBarrierAt === null)
    .toSorted((a, b) => Number(b.botId === main?.botId) - Number(a.botId === main?.botId));
  return (
    <DailyFiles
      key={environmentId}
      initialBotId={resource.botId}
      environmentId={environmentId}
      visible={visible}
      canWrite={write && operate}
      bots={bots}
      projects={
        filesEnabled
          ? projects.filter((p) => p.environmentId === environmentId && !p.isScratch)
          : []
      }
      onProject={(projectId) =>
        store.addViewToResources({
          kind: "file",
          projectId,
          path: PROJECT_FILES_ROOT_PATH,
        })
      }
      execute={async (input) => {
        const result = await command({ environmentId, input });
        return result._tag === "Success" ? result.value : null;
      }}
    />
  );
}
