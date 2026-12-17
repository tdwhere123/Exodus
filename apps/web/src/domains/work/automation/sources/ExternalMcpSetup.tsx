import { previewMcpImport } from "@exodus/client-runtime/observation";
import type { ProjectId } from "@exodus/contracts/protocol/identity";
import type { ExternalMcpChange } from "@exodus/contracts/protocol/mcp";
import { T, msg, useMessages } from "gt-react";
import { useState } from "react";
import { Button } from "~/ui/primitives/button";
import { Textarea } from "~/ui/primitives/textarea";
import { EditorSelectRow } from "./automationEditorControls";

type Project = { readonly id: ProjectId; readonly title: string; readonly workspaceRoot: string };
type Draft = Pick<ExternalMcpChange, "serverId" | "expectedVersion" | "change">;

export function ExternalMcpSetup({
  projects,
  disabled,
  configure,
}: {
  readonly projects: readonly Project[];
  readonly disabled: boolean;
  readonly configure: (draft: Draft) => Promise<boolean>;
}) {
  const t = useMessages();
  const [json, setJson] = useState("");
  const [projectId, setProjectId] = useState("");
  const [preview, setPreview] = useState<ReturnType<typeof previewMcpImport> | null>(null);
  const [configured, setConfigured] = useState<readonly string[]>([]);
  const project = projects.find((item) => item.id === projectId);
  function reset() {
    setPreview(null);
    setConfigured([]);
  }
  return (
    <section className="grid gap-3" aria-label={t(msg("Import MCP configuration"))}>
      <p>
        <T>
          Preview pasted mcpServers JSON before saving. Configuration, discovery, and Bot
          permissions are separate steps. Credentials and unmanaged commands require manual
          configuration.
        </T>
      </p>
      <EditorSelectRow
        label={<T>Project for CodeGraph</T>}
        ariaLabel={t(msg("Project for CodeGraph"))}
        value={projectId}
        onValueChange={(value) => {
          setProjectId(value);
          reset();
        }}
        items={[
          { value: "", label: t(msg("Choose a project")) },
          ...projects.map((item) => ({ value: item.id, label: item.title })),
        ]}
        disabled={disabled}
      />
      <Button
        size="sm"
        variant="secondary"
        disabled={disabled || !project}
        onClick={() => {
          if (!project) return;
          setJson("");
          setConfigured([]);
          setPreview(
            previewMcpImport(
              JSON.stringify({
                mcpServers: {
                  codegraph: {
                    command: "codegraph",
                    args: [
                      "serve",
                      "--mcp",
                      "--no-watch",
                      "--no-telemetry",
                      "--path",
                      project.workspaceRoot,
                    ],
                  },
                },
              }),
              project,
            ),
          );
        }}
      >
        <T>Preview project CodeGraph</T>
      </Button>
      <Textarea
        aria-label={t(msg("MCP configuration JSON"))}
        value={json}
        disabled={disabled}
        autoComplete="off"
        spellCheck={false}
        maxLength={65536}
        onChange={(event) => {
          setJson(event.target.value);
          reset();
        }}
      />
      <Button
        size="sm"
        variant="secondary"
        disabled={disabled || !json}
        onClick={() => {
          setPreview(previewMcpImport(json, project));
          setJson("");
          setConfigured([]);
        }}
      >
        <T>Preview import</T>
      </Button>
      {preview?.kind === "invalid" && (
        <p role="alert">
          <T>Invalid MCP configuration. Paste a supported mcpServers JSON document.</T>
        </p>
      )}
      {preview?.kind === "preview" && (
        <>
          <p>
            <T>
              Only supported entries can be saved. The host resolves the trusted CodeGraph
              executable and requires an existing project index.
            </T>
          </p>
          {preview.entries.length === 0 && (
            <p role="status">
              <T>No MCP entries found.</T>
            </p>
          )}
          <ul>
            {preview.entries.map((entry, index) => (
              <li key={entry.name} className="grid gap-2 py-2">
                <strong>
                  {entry.kind === "ready"
                    ? entry.name
                    : t(msg("Unsupported entry {number}"), { number: index + 1 })}
                </strong>
                {entry.kind === "blocked" ? (
                  <p>
                    <T>
                      Cannot import this entry. Configure it manually without exposing credentials.
                    </T>
                  </p>
                ) : (
                  <>
                    <p>
                      {entry.draft.change.kind === "configureCodeGraph" ? (
                        <T>Project CodeGraph</T>
                      ) : (
                        <>
                          <T>Anonymous HTTPS service</T> ·{" "}
                          {new URL(entry.draft.change.endpoint).origin}
                        </>
                      )}
                    </p>
                    <Button
                      size="sm"
                      disabled={disabled || configured.includes(entry.name)}
                      onClick={async () => {
                        if (await configure(entry.draft))
                          setConfigured((current) => [...current, entry.name]);
                      }}
                    >
                      <T>Confirm configuration</T>
                    </Button>
                    {configured.includes(entry.name) && (
                      <p role="status">
                        <T>
                          Configuration accepted. Refresh the service, check discovery, then grant
                          specific tools to a Bot.
                        </T>
                      </p>
                    )}
                  </>
                )}
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}
