import { useAtomMount } from "@effect/atom-react";
import { makeMainSendEnvelope, selectMainSendTarget } from "@exodus/client-runtime/conversation";
import { selectActiveBots, selectMainBot } from "@exodus/client-runtime/bot";
import {
  AuthFilesystemReadScope,
  AuthFilesystemWriteScope,
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
} from "@exodus/contracts/access";
import type { EnvironmentId } from "@exodus/contracts/protocol/identity";
import { sessionDeniesScope } from "@exodus/client-runtime/access";
import * as Option from "effect/Option";
import { AsyncResult, Atom } from "effect/reactivity";
import { T } from "gt-react";
import { useContext } from "react";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { environmentSession, sessionHasScope, useEnvironmentScope } from "~/environments/access";
import { useProjects } from "~/environments/entities";
import { usePrimaryEnvironmentId } from "~/environments/environments";
import {
  newExodusRequestId,
  useExodusDispatchCommand,
  useExodusDomainProjection,
} from "~/environments/exodus";
import { useFilesystemReadAccess } from "~/environments/workspace/filesystem";
import { projectEnvironment } from "~/environments/workspace/projects";
import { useAtomCommand } from "~/rpc/atomHooks";
import { SpaceStoreContext } from "~/space/spaceStore";
import { useViewAvailability } from "~/space/layout/useViewAvailability";
import { PROJECT_FILES_ROOT_PATH, type ViewProps } from "~/space/viewRegistry";
import { DailyFiles } from "./DailyFiles";
import "./daily-files.css";

const draftScopes = [
  AuthFilesystemReadScope,
  AuthFilesystemWriteScope,
  AuthOrchestrationReadScope,
  AuthOrchestrationOperateScope,
] as const;
const dailyDraftAccess = Atom.family((environmentId: EnvironmentId | null) =>
  Atom.make((get): { subject: string | null } | null => {
    if (!environmentId) return null;
    const prior = Option.getOrNull(get.self<{ subject: string | null } | null>());
    const session = get(environmentSession.sessionStateAtom(environmentId));
    if (draftScopes.some((scope) => sessionDeniesScope(session, scope))) return null;
    // A transport outage is not revocation; hide the editor but retain its authorized draft.
    if (!draftScopes.every((scope) => sessionHasScope(session, scope))) return prior;
    const subject = AsyncResult.getOrElse(session, () => null)?.localSubjectId ?? null;
    return prior !== null && prior.subject === subject ? prior : { subject };
  }),
);

export default function DailyFilesView({ visible, resource }: ViewProps<"daily-files">) {
  const store = useContext(SpaceStoreContext);
  const { enabled: filesEnabled } = useViewAvailability("file");
  const environmentId = usePrimaryEnvironmentId();
  const { state } = useExodusDomainProjection(environmentId, [
    "bots",
    "conversations",
    "currentBindings",
  ]);
  const files = useFilesystemReadAccess(environmentId);
  const read = useEnvironmentScope(environmentId, AuthOrchestrationReadScope);
  const write = useEnvironmentScope(environmentId, AuthFilesystemWriteScope);
  const operate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const projects = useProjects();
  const command = useAtomCommand(projectEnvironment.workbenchDocuments);
  const dispatch = useExodusDispatchCommand({ reportFailure: false });
  // Keep the authority alive across the first read/create RPC, before a draft can subscribe.
  const authority = dailyDraftAccess(environmentId);
  useAtomMount(authority);
  if (!environmentId || files.isPending)
    return (
      <section data-slot="daily-files">
        <div data-slot="daily-state">
          <p role="status">
            <T>Loading files…</T>
          </p>
        </div>
      </section>
    );
  if (
    !files.canReadFiles ||
    !read ||
    (resource.delivery && resource.delivery.environmentId !== environmentId)
  )
    return (
      <section data-slot="daily-files">
        <div data-slot="daily-state">
          <p role="alert">
            <T>This connection cannot read documents.</T>
          </p>
        </div>
      </section>
    );
  const main = selectMainBot(state);
  const bots = selectActiveBots(state)
    .filter((b) => b.deletionBarrierAt === null)
    .toSorted((a, b) => Number(b.botId === main?.botId) - Number(a.botId === main?.botId));
  return (
    <DailyFiles
      key={environmentId}
      initialBotId={resource.botId}
      deliverySource={resource.delivery}
      ask={async (target, text) => {
        const response = await dispatch(
          environmentId,
          makeMainSendEnvelope({
            requestId: newExodusRequestId(),
            ...selectMainSendTarget(state, target.ownerBotId),
            text,
            editorDisclosure: target,
          }),
        );
        if (response._tag === "Failure") return "unknown";
        const outcome = response.value.outcome;
        return outcome.kind === "success"
          ? "accepted"
          : outcome.error._tag === "unknown_outcome"
            ? "unknown"
            : "denied";
      }}
      environmentId={environmentId}
      visible={visible}
      canWrite={write && operate}
      draftAccess={{
        current: () => appAtomRegistry.get(authority),
        subscribe: (check) => appAtomRegistry.subscribe(authority, check),
      }}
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
