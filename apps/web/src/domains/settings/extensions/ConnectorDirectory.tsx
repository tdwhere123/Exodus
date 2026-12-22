import type { BotId } from "@exodus/contracts/protocol/identity";
import type { ExternalMcpInventory } from "~/domains/work/automation/sources/ExternalAccountsPanel";
import { Button } from "~/ui/primitives/button";
import type { Bots } from "./DocumentAuthoring";
import { McpAssignmentRow, SOURCES, KindMark } from "./ExtensionInventory";
import type { EnvironmentId } from "@exodus/contracts/protocol/identity";
import { T, msg, useGT, useMessages } from "gt-react";
import { ExternalMcpHost } from "~/domains/work/automation/sources/ExternalAccountsPanel";
import { ConnectorIcon } from "~/ui/brand/ConnectorIcon";
import { Link, CaretRight, ArrowSquareOut } from "~/ui/icons";
import { connectorCatalog, type ConnectorPreset } from "./connectorCatalog";

function ConnectorMark({ item }: { item: ConnectorPreset }) {
  return (
    <span data-view-mark="" data-connector={item.id} data-family={item.category} aria-hidden="true">
      <ConnectorIcon service={item.id} fallback={Link} size="1.12em" weight="fill" />
    </span>
  );
}

function ConnectorDetails({
  item,
  environmentId,
}: {
  item: ConnectorPreset;
  environmentId: EnvironmentId | null;
}) {
  const t = useMessages();
  return (
    <article data-official-view="">
      <header>
        <ConnectorMark item={item} />
        <div>
          <h2 tabIndex={-1} data-extension-detail-heading="">
            {item.name}
          </h2>
          <p>
            <T>Connector</T> · {new URL(item.endpoint).hostname}
          </p>
        </div>
        <a data-connector-docs="" href={item.docs} target="_blank" rel="noreferrer noopener">
          <T>Official guide</T>
          <ArrowSquareOut size={14} />
        </a>
      </header>
      <div data-view-picture="">
        <div data-audience-paper="">
          <strong>{item.name}</strong>
          <p>{t(item.description)}</p>
        </div>
      </div>
      <div data-view-info="">
        <strong>
          <T>Connection</T>
        </strong>
        <p>
          <bdi>{item.endpoint}</bdi>
        </p>
      </div>
      <div data-view-info="">
        <strong>
          <T>Access</T>
        </strong>
        <p>
          {item.auth === "oauth" ? (
            <T>This service requires OAuth. Sign-in is not available in Exodus yet.</T>
          ) : item.auth === "public" ? (
            <T>Public documentation. No account required.</T>
          ) : (
            <T>
              Choose a Bearer credential reference from your secret provider. Check the service
              before granting individual tools.
            </T>
          )}
        </p>
      </div>
      {item.auth !== "oauth" &&
        (environmentId ? (
          <ExternalMcpHost key={item.id} environmentId={environmentId} preset={item} />
        ) : (
          <p>
            <T>Managing MCP services requires host settings access.</T>
          </p>
        ))}
    </article>
  );
}

type Props =
  | { selected: ConnectorPreset; environmentId: EnvironmentId | null }
  | {
      selected?: never;
      matches: (terms: readonly string[]) => boolean;
      compact: boolean;
      onBrowse: () => void;
      onOpen: (preset: ConnectorPreset) => void;
    };
export function ConnectorDirectory(props: Props) {
  const t = useMessages();
  const gt = useGT();
  if (props.selected)
    return <ConnectorDetails item={props.selected} environmentId={props.environmentId} />;
  const results = connectorCatalog.filter((item) =>
    props.matches([
      item.name,
      item.category,
      item.endpoint,
      t(item.description),
      gt("Connectors"),
      "MCP",
    ]),
  );
  if (!results.length) return null;
  results.sort((a, b) => Number(a.auth === "oauth") - Number(b.auth === "oauth"));
  const list = props.compact ? results.slice(0, 6) : results;
  return (
    <section data-market-group="">
      <h2>
        {props.compact ? (
          <button type="button" onClick={props.onBrowse} data-extension-origin="group:connectors">
            <T>Connectors</T>
            <CaretRight size={14} />
          </button>
        ) : (
          <T>Connectors</T>
        )}
      </h2>
      <div data-market-grid="">
        {list.map((item) => (
          <button
            type="button"
            key={item.id}
            data-market-item=""
            data-extension-origin={"connector:" + item.id}
            onClick={() => props.onOpen(item)}
          >
            <ConnectorMark item={item} />
            <span data-extension-item-copy="">
              <strong>{item.name}</strong>
              <span>{t(item.description)}</span>
            </span>
            {item.auth === "oauth" ? (
              <span data-connector-auth="">
                <T>OAuth</T>
              </span>
            ) : (
              <CaretRight size={14} aria-hidden="true" />
            )}
          </button>
        ))}
      </div>
    </section>
  );
}

type McpService = ExternalMcpInventory["services"][number];
export function InstalledConnectorDetail({
  mcp,
  id,
  manage,
}: {
  mcp: ExternalMcpInventory | undefined;
  id: string;
  manage: () => void;
}) {
  const gt = useGT();
  const t = useMessages();
  if (mcp?.busy || mcp?.error)
    return (
      <article data-extension-detail="" data-kind="mcp">
        <KindMark kind="mcp" />
        <div>
          <h2 tabIndex={-1} data-extension-detail-heading="">
            {t(SOURCES.mcp.title)}
          </h2>
          {mcp.error ? (
            <p role="alert">{mcp.error}</p>
          ) : (
            <p role="status">
              <T>Checking host settings…</T>
            </p>
          )}
          {mcp.error && (
            <Button size="sm" variant="secondary" onClick={mcp.refresh}>
              {gt("Retry")}
            </Button>
          )}
        </div>
      </article>
    );
  const item = mcp?.services.find((service) => service.serverId === id);
  return (
    <article data-extension-detail="" data-kind="mcp">
      <KindMark kind="mcp" />
      <div>
        <span data-extension-type="">{t(SOURCES.mcp.category)}</span>
        <h2 tabIndex={-1} data-extension-detail-heading="">
          {item?.name ?? gt("Extension unavailable")}
        </h2>
        {!item ? (
          <p>
            <T>The Host no longer reports this extension.</T>
          </p>
        ) : (
          <>
            <div data-view-picture="">
              <div data-audience-paper="">
                <p data-extension-endpoint="">{item.endpoint}</p>
              </div>
            </div>
            <p>
              {item.status}
              {item.toolCount !== null
                ? " · " + t(msg("{count} advertised tools"), { count: item.toolCount })
                : ""}
            </p>
            <p>
              <T>Finding tools does not authorize a neighbor to run them.</T>
            </p>
            <div data-extension-detail-actions="">
              {mcp && (
                <Button size="sm" variant="secondary" onClick={manage}>
                  {gt("Open MCP connections")}
                </Button>
              )}
            </div>
          </>
        )}
      </div>
    </article>
  );
}

export function McpShelf({
  canManageMcp,
  mcp,
  bots,
  selectedBot,
  matches,
  open,
  manage,
}: {
  canManageMcp: boolean;
  mcp: ExternalMcpInventory | undefined;
  bots: Bots;
  selectedBot: BotId | null;
  matches: (terms: readonly string[]) => boolean;
  open: (service: McpService) => void;
  manage: () => void;
}) {
  const gt = useGT();
  const t = useMessages();
  const services =
    mcp?.services.filter(
      (service) =>
        (!selectedBot || service.botIds.includes(selectedBot)) &&
        matches([service.name, service.endpoint, t(SOURCES.mcp.category)]),
    ) ?? [];
  return (
    <section aria-label={t(SOURCES.mcp.category)} data-extension-shelf="">
      <div data-extension-shelf-header="">
        <h2>{t(SOURCES.mcp.category)}</h2>
        {canManageMcp && (
          <Button
            variant="ghost-muted"
            size="xs"
            onClick={manage}
            data-extension-origin="mcp-manage"
          >
            {gt("Open MCP connections")}
          </Button>
        )}
      </div>
      {!canManageMcp ? (
        <p>
          <T>Managing MCP services requires host settings access.</T>
        </p>
      ) : mcp?.busy ? (
        <p role="status">
          <T>Checking host settings…</T>
        </p>
      ) : mcp?.error ? (
        <div data-extension-inline-error="">
          <p role="alert">{mcp.error}</p>
          <Button size="xs" variant="secondary" onClick={mcp.refresh}>
            {gt("Retry")}
          </Button>
        </div>
      ) : services.length > 0 ? (
        <ul>
          {services.map((service) => (
            <McpAssignmentRow
              key={service.serverId + ":" + service.version}
              service={service}
              bots={bots}
              onOpen={() => open(service)}
            />
          ))}
        </ul>
      ) : (
        <p>
          {mcp?.services.length
            ? gt("No matching extensions.")
            : gt("No MCP services configured on this host.")}
        </p>
      )}
    </section>
  );
}
