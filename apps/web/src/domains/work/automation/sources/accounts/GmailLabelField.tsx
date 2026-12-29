import type {
  ExternalAccountListGmailLabelsResponse,
  ExternalAccountPublic,
} from "@exodus/contracts/observation";
import { T, msg, useMessages } from "gt-react";
import { useEffect, useRef, useState } from "react";
import { useGmailLabelQuery } from "~/domains/environment/observation/observationQueries";
import { FormRow } from "~/ui/form/FormRow";
import { Button } from "~/ui/primitives/button";
import { Input } from "~/ui/primitives/input";
import { EditorSelectRow } from "../automationEditorControls";

const labelsPerPage = 100;

interface LabelControlProps {
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly disabled: boolean;
}

function GmailLabelSelect({
  labels,
  value,
  onChange,
  disabled,
}: LabelControlProps & {
  readonly labels: (typeof ExternalAccountListGmailLabelsResponse.Type)["labels"];
}) {
  const t = useMessages();
  const [{ search, offset, pinned }, setPage] = useState({ search: "", offset: 0, pinned: value });
  const term = search.trim().toLowerCase();
  const matches = term
    ? labels.filter(
        ({ name, id }) => name.toLowerCase().includes(term) || id.toLowerCase().includes(term),
      )
    : labels;
  const visible = matches.slice(offset, offset + labelsPerPage);
  // Pin the selection for the lifetime of this page. Removing it during a selection
  // changes Base UI's mounted option list before the new value is committed.
  if (pinned && !visible.some(({ id }) => id === pinned))
    visible.push(labels.find(({ id }) => id === pinned) ?? { id: pinned, name: pinned });
  const names = new Set<string>();
  const duplicates = new Set<string>();
  for (const { name } of labels) {
    if (names.has(name)) duplicates.add(name);
    names.add(name);
  }
  return (
    <>
      {labels.length > labelsPerPage && (
        <FormRow
          label={<T>Search</T>}
          htmlFor="gmail-label-search"
          control={
            <Input
              id="gmail-label-search"
              type="search"
              size="sm"
              disabled={disabled}
              value={search}
              onValueChange={(next) => setPage({ search: next, offset: 0, pinned: value })}
            />
          }
        />
      )}
      <EditorSelectRow
        label={<T>Gmail label</T>}
        ariaLabel={t(msg("Gmail label"))}
        items={[
          { value: "", label: t(msg("Any label")) },
          ...visible.map(({ id, name }) => ({
            value: id,
            label: duplicates.has(name) ? `${name} · ${id}` : name,
          })),
        ]}
        value={value}
        onValueChange={onChange}
        disabled={disabled}
      />
      {matches.length > labelsPerPage && (
        <div className="flex items-center justify-end gap-2">
          <Button
            type="button"
            size="sm"
            variant="secondary"
            disabled={disabled || offset === 0}
            onClick={() => setPage({ search, offset: offset - labelsPerPage, pinned: value })}
          >
            <T>Previous page</T>
          </Button>
          <span>
            {offset / labelsPerPage + 1} / {Math.ceil(matches.length / labelsPerPage)}
          </span>
          <Button
            type="button"
            size="sm"
            variant="secondary"
            disabled={disabled || offset + labelsPerPage >= matches.length}
            onClick={() => setPage({ search, offset: offset + labelsPerPage, pinned: value })}
          >
            <T>Next page</T>
          </Button>
        </div>
      )}
    </>
  );
}

export function GmailLabelField({
  account,
  value,
  onChange,
  disabled,
}: LabelControlProps & { readonly account: ExternalAccountPublic | undefined }) {
  const query = useGmailLabelQuery();
  const request = useRef<AbortController | null>(null);
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- cancel the account-bound RPC on close, account switch or grant revision change.
  useEffect(() => () => request.current?.abort(), []);
  const [result, setResult] = useState<Awaited<ReturnType<typeof query>> | "loading">();
  const revision = account?.gmailGrantRevision;
  const labels =
    result &&
    result !== "loading" &&
    result.gmailGrantRevision === revision &&
    result.accountId === account?.accountId
      ? result.labels
      : undefined;
  if (labels?.length)
    return (
      <GmailLabelSelect labels={labels} value={value} onChange={onChange} disabled={disabled} />
    );
  return (
    <>
      <FormRow
        label={<T>Label ID (optional)</T>}
        htmlFor="gmail-label"
        control={
          <Input
            id="gmail-label"
            size="sm"
            value={value}
            onValueChange={onChange}
            disabled={disabled}
            placeholder="INBOX"
          />
        }
      />
      {account && revision != null && !disabled && (
        <Button
          type="button"
          variant="secondary"
          disabled={result === "loading"}
          onClick={async () => {
            const controller = new AbortController();
            request.current = controller;
            setResult("loading");
            const reply = await query(
              { accountId: account.accountId, gmailGrantRevision: revision },
              controller.signal,
            );
            if (!controller.signal.aborted)
              setResult(
                reply?.accountId === account.accountId && reply.gmailGrantRevision === revision
                  ? reply
                  : null,
              );
          }}
        >
          <T>Load Gmail labels</T>
        </Button>
      )}
      {result === null && (
        <p role="alert">
          <T>Could not load labels. Check the account and try again.</T>
        </p>
      )}
      {labels?.length === 0 && (
        <p role="status">
          <T>No labels returned.</T>
        </p>
      )}
    </>
  );
}
