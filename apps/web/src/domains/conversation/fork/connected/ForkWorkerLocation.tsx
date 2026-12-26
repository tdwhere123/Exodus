import { createExecutionHostCommands } from "@exodus/client-runtime/host";
import { makeSetForkRemoteFocusEnvelope } from "@exodus/client-runtime/work";
import { AuthAccessReadScope, AuthOrchestrationOperateScope } from "@exodus/contracts/access";
import type { ForkProjection } from "@exodus/contracts/conversation";
import type { ExecutionHostProfile } from "@exodus/contracts/host/execution-hosts";
import type { CommandEnvelope } from "@exodus/contracts/protocol/command";
import type { EnvironmentId, ProjectId } from "@exodus/contracts/protocol/identity";
import { LOCAL_TARGET_ENVIRONMENT, type WorkTargetEnvironmentId } from "@exodus/contracts/work";
import { T, useGT } from "gt-react";
import { useState } from "react";

import { connectionAtomRuntime } from "~/connection/runtime";
import { useEnvironmentScope } from "~/environments/access";
import { useAtomCommand } from "~/rpc/atomHooks";
import { Button } from "~/ui/primitives/button";
import type { ForkDispatchInput } from "./forkOutcomes";

const hosts = createExecutionHostCommands(connectionAtomRuntime);

export interface ForkHostChoices {
  list(): Promise<readonly ExecutionHostProfile[]>;
  inspect(host: WorkTargetEnvironmentId): Promise<ExecutionHostProfile>;
}

export function useForkHostChoices(
  environmentId: EnvironmentId | null,
): ForkHostChoices | undefined {
  const list = useAtomCommand(hosts.listExecutionHosts, { reportFailure: false });
  const inspect = useAtomCommand(hosts.readExecutionHostResources, { reportFailure: false });
  const canReadHosts = useEnvironmentScope(environmentId, AuthAccessReadScope);
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  if (!environmentId || !canReadHosts || !canOperate) return undefined;
  return {
    async list() {
      const result = await list({ environmentId, input: {} });
      if (result._tag !== "Success") throw new Error("Could not list execution hosts");
      return result.value.hosts.filter(
        (host) => host.access !== "local" && host.presence !== "disabled",
      );
    },
    async inspect(host) {
      const result = await inspect({ environmentId, input: { environmentId: host } });
      if (
        result._tag !== "Success" ||
        result.value.environmentId !== host ||
        result.value.presence !== "online"
      )
        throw new Error("Could not load remote projects");
      return result.value;
    },
  };
}

type Picker =
  | { kind: "closed" | "loading" | "saving" | "confirmed" | "unavailable" | "error" }
  | { kind: "hosts"; choices: readonly ExecutionHostProfile[] }
  | { kind: "projects"; host: ExecutionHostProfile };

export function ForkWorkerLocation({
  fork,
  choices,
  dispatch,
  createRequestId,
}: {
  readonly fork: ForkProjection;
  readonly choices: ForkHostChoices | undefined;
  readonly dispatch: ((envelope: CommandEnvelope) => Promise<ForkDispatchInput>) | undefined;
  readonly createRequestId: () => string;
}) {
  const gt = useGT();
  const [picker, setPicker] = useState<Picker>({ kind: "closed" });
  const focus = fork.remoteFocus;
  const busy = picker.kind === "loading" || picker.kind === "saving" || picker.kind === "confirmed";

  async function choose(host?: WorkTargetEnvironmentId) {
    if (!choices || busy) return;
    setPicker({ kind: "loading" });
    try {
      // Listing hosts returns stubs. Read the selected host only on explicit user interaction.
      setPicker(
        host === undefined
          ? { kind: "hosts", choices: await choices.list() }
          : { kind: "projects", host: await choices.inspect(host) },
      );
    } catch {
      setPicker({ kind: "unavailable" });
    }
  }

  async function save(target: WorkTargetEnvironmentId, project: ProjectId | null) {
    if (!dispatch || busy) return;
    setPicker({ kind: "saving" });
    try {
      const envelope = makeSetForkRemoteFocusEnvelope({
        requestId: createRequestId(),
        bindingId: fork.bindingId,
        defaultTargetEnvironmentId: target,
        defaultRemoteProjectId: project,
      });
      const result = await dispatch(envelope);
      const receipt =
        result && "_tag" in result
          ? result._tag === "Success"
            ? result.value
            : undefined
          : result;
      if (
        receipt?.requestId === envelope.requestId &&
        receipt.command === envelope.command &&
        receipt.outcome.kind === "success"
      ) {
        setPicker({ kind: "confirmed" });
        return;
      }
    } catch {
      // Keep the last projected location until the command is confirmed and projected.
    }
    setPicker({ kind: "error" });
  }

  return (
    <div data-slot="fork-worker-location">
      <strong>
        <T>Default Worker location</T>
      </strong>
      <span>
        {focus
          ? [
              focus.defaultTargetEnvironmentId,
              focus.defaultRemoteProjectId ?? gt("No project"),
            ].join(" · ")
          : gt("This computer")}
      </span>
      <small>
        <T>Only Workers use this default. The Fork stays on this computer.</T>
      </small>
      {dispatch && (
        <>
          <div className="flex flex-wrap gap-1">
            {choices && (
              <Button
                size="compact"
                variant="secondary"
                disabled={busy}
                onClick={() => void choose()}
              >
                <T>Choose host</T>
              </Button>
            )}
            {focus && (
              <Button
                size="compact"
                variant="ghost-muted"
                disabled={busy}
                onClick={() => void save(LOCAL_TARGET_ENVIRONMENT, null)}
              >
                <T>Use this computer</T>
              </Button>
            )}
          </div>
          {picker.kind === "hosts" &&
            (picker.choices.length === 0 ? (
              <p role="status">
                <T>No remote hosts available.</T>
              </p>
            ) : (
              picker.choices.map((host) => (
                <Button
                  key={host.environmentId}
                  variant="secondary"
                  size="compact"
                  onClick={() => void choose(host.environmentId)}
                >
                  <span className="truncate">
                    {host.label} · {host.environmentId}
                  </span>
                </Button>
              ))
            ))}
          {picker.kind === "projects" && (
            <>
              <span>
                {picker.host.label} · {picker.host.environmentId}
              </span>
              {picker.host.projects.map((project) => (
                <Button
                  key={project.projectId}
                  size="compact"
                  variant="secondary"
                  onClick={() => void save(picker.host.environmentId, project.projectId)}
                >
                  <span className="truncate">
                    {project.title} · {project.projectId}
                  </span>
                </Button>
              ))}
              <Button
                size="compact"
                variant="ghost-muted"
                onClick={() => void save(picker.host.environmentId, null)}
              >
                <T>Use host without a default project</T>
              </Button>
            </>
          )}
          {picker.kind === "loading" && (
            <p role="status">
              <T>Loading locations…</T>
            </p>
          )}
          {picker.kind === "unavailable" && (
            <p role="alert">
              <T>Unable to load remote locations.</T>
            </p>
          )}
          {picker.kind === "error" && (
            <p role="alert">
              <T>Could not confirm the Worker location.</T>
            </p>
          )}
          {(picker.kind === "saving" || picker.kind === "confirmed") && (
            <p role="status">
              <T>Waiting for the location update…</T>
            </p>
          )}
        </>
      )}
    </div>
  );
}
