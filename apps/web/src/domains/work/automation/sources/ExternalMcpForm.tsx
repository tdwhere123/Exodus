import { secretRequestReference, type SecretRequestSource } from "@exodus/client-runtime/access";
import type { ExternalMcpChange, ExternalMcpServer } from "@exodus/contracts/protocol/mcp";
import { T, msg, useMessages } from "gt-react";
import { useId, useState } from "react";

import { FormRow } from "~/ui/form/FormRow";
import { Button } from "~/ui/primitives/button";
import { Input } from "~/ui/primitives/input";
import { EditorSelectRow } from "./automationEditorControls";

type Configure = Extract<ExternalMcpChange["change"], { kind: "configure" }>;

function BearerReference({
  source,
  disabled,
  text,
  setText,
  invalid,
}: {
  source: SecretRequestSource;
  disabled: boolean;
  text: string;
  setText: (value: string) => void;
  invalid: boolean;
}) {
  const id = useId();
  return (
    <>
      <FormRow
        label={<T>Bearer token reference</T>}
        htmlFor={id + "-reference"}
        description={<T>Enter a reference from your secret provider, not the token itself.</T>}
        control={
          <Input
            id={id + "-reference"}
            size="sm"
            disabled={disabled}
            type="password"
            autoComplete="off"
            placeholder={source.referencePlaceholder}
            maxLength={1024}
            spellCheck={false}
            aria-invalid={invalid}
            value={text}
            onValueChange={setText}
          />
        }
      />
      {invalid ? <p role="status">{source.invalidReferenceMessage}</p> : null}
    </>
  );
}

type FormProps = {
  readonly preset?: Pick<ExternalMcpServer, "name" | "endpoint"> | undefined;
  readonly server: ExternalMcpServer | undefined;
  readonly sources: readonly SecretRequestSource[];
  readonly disabled: boolean;
  readonly save: (change: Configure) => void;
  readonly cancel: () => void;
};

export function ExternalMcpForm({ server, preset, sources, disabled, save, cancel }: FormProps) {
  const t = useMessages();
  const id = useId();
  const [name, setName] = useState(server?.name ?? preset?.name ?? "");
  const [endpoint, setEndpoint] = useState(server?.endpoint ?? preset?.endpoint ?? "");
  const [sourceId, setSourceId] = useState<string>(server?.credentialProvider ?? "");
  const [text, setText] = useState("");
  const source = sources.find((provider) => provider.id === sourceId);
  // Never silently downgrade an unavailable credential source to anonymous access.
  const credential = sourceId === "" ? null : source && secretRequestReference(source, text);
  const url = URL.parse(endpoint.trim());
  const validEndpoint =
    url && url.protocol === "https:" && !url.username && !url.password && !url.search && !url.hash;
  return (
    <div data-slot="external-mcp-form" className="flex flex-col gap-3">
      {server && server.state !== "disconnected" ? (
        <p role="note">
          <T>
            Saving changes clears the previous tool permissions. Check the service again after
            saving.
          </T>
        </p>
      ) : null}
      <FormRow
        label={<T>Service name</T>}
        htmlFor={id + "-name"}
        control={
          <Input
            id={id + "-name"}
            size="sm"
            maxLength={120}
            disabled={disabled}
            autoComplete="off"
            value={name}
            onValueChange={setName}
          />
        }
      />
      <FormRow
        label={<T>MCP endpoint</T>}
        htmlFor={id + "-endpoint"}
        description={<T>Use the HTTPS endpoint, without credentials or query parameters.</T>}
        control={
          <Input
            id={id + "-endpoint"}
            size="sm"
            disabled={disabled}
            readOnly={!!preset}
            type="url"
            maxLength={2048}
            autoComplete="off"
            spellCheck={false}
            aria-invalid={endpoint.length > 0 && !validEndpoint}
            value={endpoint}
            onValueChange={setEndpoint}
          />
        }
      />
      <EditorSelectRow
        label={<T>Secret provider</T>}
        ariaLabel={t(msg("MCP secret provider"))}
        value={sourceId}
        onValueChange={(next) => {
          setSourceId(next);
          setText("");
        }}
        items={[
          { value: "", label: t(msg("No authentication")) },
          ...sources.map((s) => ({ value: s.id, label: s.label })),
        ]}
        disabled={disabled}
      />
      {sources.length === 0 && (
        <p className="text-xs text-(--ex-text-muted)">
          <T>
            No secret provider is configured on this host. Configure one first to use Bearer
            authentication.
          </T>
        </p>
      )}
      {source ? (
        <BearerReference
          source={source}
          disabled={disabled}
          text={text}
          setText={setText}
          invalid={text.length > 0 && !credential}
        />
      ) : sourceId ? (
        <p role="alert">
          <T>Choose an available secret provider.</T>
        </p>
      ) : null}
      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          size="sm"
          disabled={disabled || !validEndpoint || !name.trim() || credential === undefined}
          onClick={() => {
            if (validEndpoint && name.trim() && credential !== undefined) {
              save({ kind: "configure", name: name.trim(), endpoint: endpoint.trim(), credential });
            }
          }}
        >
          <T>Save service</T>
        </Button>
        <Button type="button" size="sm" variant="ghost-muted" disabled={disabled} onClick={cancel}>
          <T>Cancel</T>
        </Button>
      </div>
    </div>
  );
}
