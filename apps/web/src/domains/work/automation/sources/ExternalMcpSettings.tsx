import { createExternalMcpCommands } from "@exodus/client-runtime/observation";
import { useAtomValue } from "@effect/atom-react";
import { configuredSecretSources, type SecretRequestSource } from "@exodus/client-runtime/access";
import { selectActiveBots } from "@exodus/client-runtime/bot";
import { RequestId, type BotId, type EnvironmentId } from "@exodus/contracts/protocol/identity";
import type { ExternalMcpChange, ExternalMcpServer } from "@exodus/contracts/protocol/mcp";
import { T, msg, useMessages } from "gt-react";
import { useEffect, useEffectEvent, useRef, useState, type ReactNode } from "react";

import { connectionAtomRuntime } from "~/connection/runtime";
import { useExodusDomainProjection } from "~/environments/exodus";
import { serverEnvironment } from "~/environments/server";
import { randomUUID } from "~/host/identity/clientIds";
import { useAtomCommand } from "~/rpc/atomHooks";
import { FormRow } from "~/ui/form/FormRow";
import { FormSection } from "~/ui/form/FormSection";
import { useStableCallback } from "~/ui/hooks/useStableCallback";
import { RevealDisclosure } from "~/ui/motion/RevealDisclosure";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/ui/overlays/tooltip";
import { Button } from "~/ui/primitives/button";
import { Checkbox } from "~/ui/primitives/checkbox";
import { withUiCleanup } from "~/ui/withUiCleanup";
import { EditorSelectRow } from "./automationEditorControls";
import { ExternalMcpForm } from "./ExternalMcpForm";
import { ExternalMcpSetup } from "./ExternalMcpSetup";
import { useProjects } from "~/environments/entities";

const { listServers, changeServer } = createExternalMcpCommands(connectionAtomRuntime);

type Bot = { readonly botId: BotId; readonly name: string };
type Edit = (
  server: ExternalMcpServer | undefined,
  change: ExternalMcpChange["change"],
  requestId?: RequestId,
) => Promise<boolean>;
const statuses = {
  unchecked: msg("Saved · not checked"),
  available: msg("Discovery succeeded"),
  unavailable: msg("Could not discover tools"),
  authorization_required: msg("Check the credential reference"),
  expired: msg("Discovery expired · check again"),
  disconnected: msg("Disconnected"),
} satisfies Record<ExternalMcpServer["state"], unknown>;

export interface ExternalMcpInventory {
  readonly services: readonly {
    readonly serverId: string;
    readonly name: string;
    readonly endpoint: string;
    readonly state: ExternalMcpServer["state"];
    readonly status: string;
    readonly botIds: readonly BotId[];
    readonly toolCount: number | null;
    readonly tools: readonly string[];
    readonly version: number;
    readonly assign: (botId: BotId, tools: readonly string[]) => Promise<boolean>;
  }[];
  readonly error: string | null;
  readonly busy: boolean;
  readonly refresh: () => void;
}

type ServiceSelection = {
  readonly preset?: Pick<ExternalMcpServer, "name" | "endpoint"> | undefined;
  readonly serviceId?: string | undefined;
};
function useMcpServers(environmentId: EnvironmentId) {
  const t = useMessages();
  const read = useAtomCommand(listServers, { reportFailure: false });
  const write = useAtomCommand(changeServer, { reportFailure: false });
  const [servers, setServers] = useState<readonly ExternalMcpServer[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(true);
  const active = useRef<AbortController | null>(null);

  async function sync(input?: ExternalMcpChange): Promise<boolean> {
    if (active.current) return false;
    const operation = new AbortController();
    active.current = operation;
    const { signal } = operation;
    setBusy(true);
    setError(null);
    return withUiCleanup(
      async () => {
        const result = input ? await write({ environmentId, input }, { signal }) : null;
        if (signal.aborted) return false;
        // Always read back the Host, including conflicts and uncertain write outcomes.
        const current = await read({ environmentId, input: {} }, { signal });
        if (signal.aborted) return false;
        if (current._tag !== "Success") {
          setServers([]);
          setError(
            result?._tag === "Success"
              ? t(msg("The host accepted the change. Refresh to confirm the current MCP services."))
              : t(msg("Could not refresh MCP services. Check the host and retry.")),
          );
          return result?._tag === "Success";
        }
        setServers(current.value.servers);
        if (result?._tag === "Failure") {
          setError(
            t(msg("The host did not confirm this change. Review the current service and retry.")),
          );
          return false;
        }
        return true;
      },
      () => {
        if (active.current === operation) {
          active.current = null;
          setBusy(false);
        }
      },
    );
  }
  const refresh = useEffectEvent(() => void sync());
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- cancel stale reads/writes on host switch, never carry settings across environments
  useEffect(() => {
    refresh();
    return () => {
      active.current?.abort();
      active.current = null;
    };
  }, []);
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- refresh time-limited host discovery rather than inferring grants locally
  useEffect(() => {
    if (busy) return;
    const now = Date.now();
    const next = Math.min(
      ...servers.flatMap((server) =>
        (server.pendingCalls ?? [])
          .map((call) => Date.parse(call.expiresAt))
          .filter((expiry) => expiry > now),
      ),
      ...servers.flatMap((server) =>
        server.validUntil && Date.parse(server.validUntil) > now
          ? [Date.parse(server.validUntil)]
          : [],
      ),
    );
    if (!Number.isFinite(next)) return;
    const timer = window.setTimeout(refresh, next - now + 1);
    return () => window.clearTimeout(timer);
  }, [servers, busy]);
  const refreshInventory = useStableCallback(() => void sync());
  return { servers, sync, busy, error, refreshInventory };
}

export function ExternalMcpHost({
  preset,
  serviceId,
  environmentId,
  title,
  renderInventory,
}: ServiceSelection & {
  readonly environmentId: EnvironmentId;
  readonly title?: ReactNode;
  readonly renderInventory?: (inventory: ExternalMcpInventory) => ReactNode;
}) {
  const projects = useProjects().filter(
    (project) => project.environmentId === environmentId && !project.isScratch,
  );
  const { servers, sync, busy, error, refreshInventory } = useMcpServers(environmentId);
  const t = useMessages();
  if (renderInventory) {
    return renderInventory({
      services: servers.map(({ serverId, version, name, endpoint, state, tools, grants }) => ({
        version,
        tools,
        assign: (botId, selected) =>
          sync({
            requestId: RequestId.make(randomUUID()),
            serverId,
            expectedVersion: version,
            change: {
              kind: "grant",
              botId,
              tools: selected,
              delegatedWorkers: false,
              automation: false,
            },
          }),
        botIds: grants.filter((g) => g.tools.length > 0).map((g) => g.botId),
        serverId,
        name,
        endpoint,
        state,
        status: t(statuses[state]),
        toolCount: state === "available" ? tools.length : null,
      })),
      error,
      busy,
      refresh: refreshInventory,
    });
  }
  return (
    <ExternalMcpManagement
      setup={
        !preset && !serviceId ? (
          <ExternalMcpSetup
            projects={projects}
            disabled={busy}
            configure={(draft) => sync({ ...draft, requestId: RequestId.make(randomUUID()) })}
          />
        ) : undefined
      }
      preset={preset}
      serviceId={serviceId}
      environmentId={environmentId}
      title={title}
      servers={servers}
      error={error}
      busy={busy}
      refresh={() => void sync()}
      edit={(server, change, requestId) =>
        sync({
          requestId: requestId ?? RequestId.make(randomUUID()),
          serverId: server?.serverId ?? randomUUID(),
          expectedVersion: server?.version ?? 0,
          change,
        })
      }
    />
  );
}

function ExternalMcpManagement({
  environmentId,
  ...section
}: Omit<Parameters<typeof ExternalMcpSection>[0], "bots" | "sources"> & {
  readonly environmentId: EnvironmentId;
}) {
  const t = useMessages();
  const config = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const sources = config ? configuredSecretSources(config.settings.secretProviders, t) : [];
  const bots = selectActiveBots(useExodusDomainProjection(environmentId, ["bots"]).state).filter(
    (bot) => bot.deletionBarrierAt === null,
  );
  return <ExternalMcpSection {...section} bots={bots} sources={sources} />;
}

export function ExternalMcpSection({
  setup,
  preset,
  serviceId,
  title,
  servers,
  bots,
  sources,
  error,
  busy,
  refresh,
  edit,
}: ServiceSelection & {
  readonly setup?: ReactNode;
  readonly title?: ReactNode;
  readonly servers: readonly ExternalMcpServer[];
  readonly bots: readonly Bot[];
  readonly sources: readonly SecretRequestSource[];
  readonly error: string | null;
  readonly busy: boolean;
  readonly refresh: () => void;
  readonly edit: Edit;
}) {
  const [adding, setAdding] = useState(false);
  const visible = servers.filter((server) =>
    preset
      ? new URL(server.endpoint).href === new URL(preset.endpoint).href
      : !serviceId || server.serverId === serviceId,
  );
  const canAdd = !serviceId && (!preset || (!visible.length && !error));
  return (
    <FormSection
      title={title ?? <T>External MCP services</T>}
      description={
        <T>
          Check a service, then choose which tools each Bot may use. Grants apply to new runs. Check
          again when discovery expires.
        </T>
      }
      action={
        <div className="flex flex-wrap gap-2">
          <Button type="button" size="sm" variant="ghost-muted" disabled={busy} onClick={refresh}>
            <T>Refresh</T>
          </Button>
          {canAdd && (
            <Button
              type="button"
              size="sm"
              variant="secondary"
              disabled={busy || adding}
              onClick={() => setAdding(true)}
            >
              {preset ? <T>Configure connection</T> : <T>Add service</T>}
            </Button>
          )}
        </div>
      }
    >
      {error ? (
        <p role="alert">{error}</p>
      ) : busy ? (
        <p role="status">
          <T>Checking host settings…</T>
        </p>
      ) : !visible.length && !adding && !preset ? (
        <p>
          <T>No MCP services configured on this host.</T>
        </p>
      ) : null}
      {setup}
      <RevealDisclosure open={adding && canAdd}>
        <ExternalMcpForm
          server={undefined}
          preset={preset}
          sources={sources}
          disabled={busy}
          cancel={() => setAdding(false)}
          save={(change) =>
            void edit(undefined, change).then((ok) => {
              if (ok) setAdding(false);
            })
          }
        />
      </RevealDisclosure>
      {visible.map((server) => (
        <McpRow
          key={server.serverId}
          server={server}
          bots={bots}
          sources={sources}
          disabled={busy}
          edit={edit}
        />
      ))}
    </FormSection>
  );
}

type McpRowProps = {
  readonly server: ExternalMcpServer;
  readonly bots: readonly Bot[];
  readonly sources: readonly SecretRequestSource[];
  readonly disabled: boolean;
  readonly edit: Edit;
};
type ServiceActions = Omit<McpRowProps, "sources">;

function PendingCalls({ server, bots, disabled, edit }: ServiceActions) {
  const t = useMessages();
  return (
    <>
      {(server.pendingCalls ?? []).map((call) => (
        <section key={call.requestId} className="grid gap-2 py-3">
          <strong>
            {server.name} · {call.tool}
          </strong>
          <p>
            {bots.find((b) => b.botId === call.botId)?.name ?? call.botId} ·{" "}
            {call.caller === "automation"
              ? t(msg("Automation"))
              : call.caller === "delegated"
                ? t(msg("Delegated Worker"))
                : t(msg("Bot"))}
          </p>
          <pre dir="ltr" className="max-h-40 overflow-auto whitespace-pre-wrap wrap-anywhere">
            {call.argumentsJson}
          </pre>
          <div className="flex gap-2">
            {[true, false].map((approve) => (
              <Button
                key={String(approve)}
                size="xs"
                disabled={disabled}
                variant={approve ? "default" : "secondary"}
                onClick={() => void edit(server, { kind: "decideCall", approve }, call.requestId)}
              >
                {approve ? <T>Allow once</T> : <T>Decline</T>}
              </Button>
            ))}
          </div>
        </section>
      ))}
    </>
  );
}

function ToolPermissions({
  server,
  bots,
  disabled,
  edit,
  botId,
  setBotId,
}: ServiceActions & { botId: string; setBotId: (id: string) => void }) {
  const t = useMessages();
  const bot = bots.find((b) => b.botId === botId);
  const grant = server.grants.find((g) => g.botId === bot?.botId);
  const granted = grant?.tools ?? [];
  return server.tools.length === 0 ? (
    <p>
      <T>No tools were advertised.</T>
    </p>
  ) : (
    <div className="flex flex-col gap-2">
      <EditorSelectRow
        label={<T>Tool permissions</T>}
        ariaLabel={t(msg("MCP tool permissions for {name}"), { name: server.name })}
        value={bot?.botId ?? ""}
        onValueChange={setBotId}
        items={[
          { value: "", label: t(msg("Choose a Bot")) },
          ...bots.map((b) => ({ value: b.botId, label: b.name })),
        ]}
        disabled={disabled || bots.length === 0}
      />
      <p role="status">
        {bot
          ? t(msg("{name} · {count} of {total} tools allowed"), {
              name: bot.name,
              count: server.tools.filter((tool) => granted.includes(tool)).length,
              total: server.tools.length,
            })
          : t(msg("Select a Bot to see its tool permissions."))}
      </p>
      {grant && granted.length > 0 && (
        <div className="grid gap-2 py-2">
          {(["delegatedWorkers", "automation", "askEveryTime"] as const).map((key) => (
            <label key={key} className="flex items-center gap-2">
              <Checkbox
                disabled={disabled}
                checked={grant[key] ?? key === "delegatedWorkers"}
                onCheckedChange={(checked) =>
                  void edit(server, { kind: "grant", ...grant, [key]: checked })
                }
              />
              {key === "delegatedWorkers"
                ? t(msg("Delegated Workers"))
                : key === "automation"
                  ? t(msg("Automations"))
                  : t(msg("Ask before every call"))}
            </label>
          ))}
        </div>
      )}
      <ul className="max-h-60 space-y-2 overflow-y-auto">
        {server.tools.map((tool) => (
          <li key={tool} className="flex items-center gap-2 break-all">
            {bot ? (
              <Checkbox
                aria-label={tool}
                disabled={disabled}
                checked={granted.includes(tool)}
                onCheckedChange={(checked) =>
                  void edit(server, {
                    delegatedWorkers: false,
                    automation: false,
                    ...grant,
                    kind: "grant",
                    botId: bot.botId,
                    tools: checked ? [...granted, tool] : granted.filter((name) => name !== tool),
                  })
                }
              />
            ) : null}
            {tool}
          </li>
        ))}
      </ul>
    </div>
  );
}

function McpRow({ server, bots, sources, disabled, edit }: McpRowProps) {
  const t = useMessages();
  const [editing, setEditing] = useState(false);
  const [botId, setBotId] = useState("");
  const actions = { server, bots, disabled, edit };
  const connected = server.state !== "disconnected";
  const projectBound = !!server.localProjectId && connected;
  const editReason = projectBound
    ? t(msg("Local CodeGraph connections use the selected project and cannot be edited."))
    : undefined;
  return (
    <div data-slot="external-mcp-service">
      <PendingCalls {...actions} />
      <FormRow
        label={server.name}
        description={
          <>
            <span className="break-all">{server.endpoint}</span>
            {" · "}
            <span role="status">{t(statuses[server.state])}</span>
          </>
        }
        control={
          <div className="flex flex-wrap gap-2">
            {connected ? (
              <Button
                type="button"
                size="sm"
                variant="secondary"
                disabled={disabled || editing}
                onClick={() => void edit(server, { kind: "check" })}
              >
                <T>Check service</T>
              </Button>
            ) : null}
            {editReason ? (
              <Tooltip>
                <TooltipTrigger render={<span className="inline-flex" tabIndex={0} />}>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost-muted"
                    disabled
                    aria-description={editReason}
                  >
                    {connected ? <T>Edit</T> : <T>Reconnect</T>}
                  </Button>
                </TooltipTrigger>
                <TooltipPopup>{editReason}</TooltipPopup>
              </Tooltip>
            ) : (
              <Button
                type="button"
                size="sm"
                variant="ghost-muted"
                disabled={disabled || editing || projectBound}
                onClick={() =>
                  server.localProjectId
                    ? void edit(server, {
                        kind: "configureCodeGraph",
                        name: server.name,
                        projectId: server.localProjectId,
                      })
                    : setEditing(true)
                }
              >
                {connected ? <T>Edit</T> : <T>Reconnect</T>}
              </Button>
            )}
            {connected ? (
              <Button
                type="button"
                size="sm"
                variant="ghost-muted"
                disabled={disabled || editing}
                onClick={() => void edit(server, { kind: "disconnect" })}
              >
                <T>Disconnect</T>
              </Button>
            ) : null}
          </div>
        }
      />
      <RevealDisclosure open={editing}>
        <ExternalMcpForm
          key={server.version}
          server={server}
          sources={sources}
          disabled={disabled}
          cancel={() => setEditing(false)}
          save={(change) =>
            void edit(server, change).then((ok) => {
              if (ok) setEditing(false);
            })
          }
        />
      </RevealDisclosure>
      {!editing && server.state === "available" ? (
        <ToolPermissions {...actions} botId={botId} setBotId={setBotId} />
      ) : null}
    </div>
  );
}
