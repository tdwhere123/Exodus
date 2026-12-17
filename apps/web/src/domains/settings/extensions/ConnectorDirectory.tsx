import type { EnvironmentId } from "@exodus/contracts/protocol/identity";
import { T, useGT, useMessages } from "gt-react";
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
