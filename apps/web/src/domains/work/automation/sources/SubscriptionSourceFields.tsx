import type { SecretRequestSource } from "@exodus/client-runtime/access";
import type {
  ExternalAccountPublic,
  ObservationSourceCatalogEntry,
} from "@exodus/contracts/observation";
import { T, msg, useMessages } from "gt-react";

import { FormRow } from "~/ui/form/FormRow";
import { Input } from "~/ui/primitives/input";
import { Switch } from "~/ui/primitives/switch";
import { CalDavSubscriptionFields } from "./CalDavSubscriptionFields";
import { EditorSelectRow, type EditorSelectOption } from "./automationEditorControls";
import {
  availableGmailAccounts,
  availableGoogleCalendarAccounts,
  availableImapAccounts,
  CALENDAR_SOURCE_KIND,
  directCalendarFields,
  googleCalendarFields,
  isCalDavDraft,
  isGoogleCalendarDraft,
  NEWS_POLL_INTERVAL_OPTIONS,
  type SourceFormPosture,
  type SubscriptionSourceDraft,
} from "./subscriptionSourceConfig";
import type { AutomationProjectOption } from "../connected/automationProjection";

export function SubscriptionSourceFields({
  posture,
  draft,
  onDraftChange,
  projects,
  showWatchProject,
  catalogEntry,
  externalAccounts = [],
  accountStatus = "idle",
  secretSources = [],
  readOnlyIdentity = false,
  disabled,
}: {
  readonly posture: SourceFormPosture;
  readonly draft: SubscriptionSourceDraft;
  readonly onDraftChange: (patch: Partial<SubscriptionSourceDraft>) => void;
  readonly projects: ReadonlyArray<AutomationProjectOption>;
  readonly showWatchProject: boolean;
  readonly catalogEntry: ObservationSourceCatalogEntry | null;
  readonly externalAccounts?: readonly ExternalAccountPublic[] | undefined;
  readonly accountStatus?: "idle" | "loading" | "ready" | "error" | "unavailable" | undefined;
  readonly secretSources?: readonly SecretRequestSource[] | undefined;
  readonly readOnlyIdentity?: boolean | undefined;
  readonly disabled: boolean;
}) {
  const t = useMessages();
  if (posture === "legacy") return null;

  if (posture === "collection-unavailable") {
    return (
      <p role="status" data-slot="observation-source-unavailable">
        <T>
          Collection is not available for this source. It stays unavailable until a connector is
          registered.
        </T>
      </p>
    );
  }

  if (posture === "mail") {
    const imap = draft.registryValues.mailProvider === "imap";
    const accounts = imap
      ? availableImapAccounts(externalAccounts)
      : availableGmailAccounts(externalAccounts);
    const accountId = draft.registryValues.accountId ?? "";
    const write = (key: string, value: string) =>
      onDraftChange({ registryValues: { ...draft.registryValues, [key]: value } });
    return (
      <div data-slot={imap ? "imap-subscription-fields" : "gmail-subscription-fields"}>
        <EditorSelectRow
          label={<T>Mail connection</T>}
          ariaLabel={t(msg("Mail connection"))}
          value={imap ? "imap" : "gmail"}
          onValueChange={(value) =>
            onDraftChange({
              registryValues: { ...draft.registryValues, mailProvider: value, accountId: "" },
            })
          }
          items={[
            { value: "gmail", label: t(msg("Gmail")) },
            { value: "imap", label: t(msg("IMAP")) },
          ]}
          disabled={disabled || readOnlyIdentity}
        />
        <EditorSelectRow
          label={imap ? <T>IMAP account</T> : <T>Gmail account</T>}
          ariaLabel={imap ? t(msg("Registered IMAP account")) : t(msg("Connected Gmail account"))}
          value={accountId}
          onValueChange={(value) => write("accountId", value)}
          items={[
            {
              value: "",
              label: imap ? t(msg("Choose an IMAP account")) : t(msg("Choose a Gmail account")),
            },
            ...(readOnlyIdentity &&
            accountId &&
            !accounts.some((item) => item.accountId === accountId)
              ? [{ value: accountId, label: accountId }]
              : []),
            ...accounts.map((account) => ({ value: account.accountId, label: account.subject })),
          ]}
          disabled={disabled || readOnlyIdentity || accountStatus !== "ready"}
        />
        {accountStatus === "loading" ? (
          <p role="status">
            <T>Loading email accounts.</T>
          </p>
        ) : null}
        {!readOnlyIdentity && accountStatus === "error" ? (
          <p role="status">
            <T>Email accounts could not be loaded. Close and reopen this editor to retry.</T>
          </p>
        ) : null}
        {!readOnlyIdentity &&
        accountStatus !== "loading" &&
        accountStatus !== "error" &&
        accounts.length === 0 ? (
          <p role="status">
            {imap ? (
              <T>Add an account under External accounts before creating this subscription.</T>
            ) : (
              <T>
                Connect Gmail in Settings → Environment monitoring → External accounts, then reopen
                this editor.
              </T>
            )}
          </p>
        ) : null}
        {imap ? (
          <FormRow
            label={<T>Mailbox</T>}
            htmlFor="imap-mailbox"
            control={
              <Input
                id="imap-mailbox"
                size="sm"
                value={draft.registryValues.mailbox ?? ""}
                onValueChange={(value) => write("mailbox", value)}
                disabled={disabled || readOnlyIdentity}
                placeholder="INBOX"
                spellCheck={false}
                autoComplete="off"
              />
            }
          />
        ) : (
          <>
            <FormRow
              label={<T>Label ID (optional)</T>}
              htmlFor="gmail-label"
              control={
                <Input
                  id="gmail-label"
                  size="sm"
                  value={draft.registryValues.label ?? ""}
                  onValueChange={(value) => write("label", value)}
                  disabled={disabled || readOnlyIdentity}
                  placeholder="INBOX"
                />
              }
            />
            <FormRow
              label={<T>Sender (optional)</T>}
              htmlFor="gmail-sender"
              control={
                <Input
                  id="gmail-sender"
                  size="sm"
                  value={draft.registryValues.sender ?? ""}
                  onValueChange={(value) => write("sender", value)}
                  disabled={disabled || readOnlyIdentity}
                />
              }
            />
          </>
        )}
        {readOnlyIdentity ? (
          <p>
            <T>
              To use a different account or filter, create a new subscription. Existing read
              permissions do not carry over.
            </T>
          </p>
        ) : (
          <p>
            <T>
              Email is a personal observation source. A Bot cannot read it unless you grant access
              separately.
            </T>
          </p>
        )}
      </div>
    );
  }

  if (posture === "workspace-files") {
    const projectItems: EditorSelectOption[] = [
      { value: "", label: t(msg("No project")) },
      ...projects.map((project) => ({ value: project.id, label: project.title })),
    ];
    return (
      <div data-slot="workspace-file-subscription-fields">
        {showWatchProject ? (
          <EditorSelectRow
            label={<T>Project</T>}
            description={<T>Optional when you also enter a managed directory.</T>}
            ariaLabel={t(msg("File watch project"))}
            value={draft.watchProjectId}
            onValueChange={(watchProjectId) => onDraftChange({ watchProjectId })}
            items={projectItems}
            disabled={disabled}
          />
        ) : null}
        <FormRow
          label={<T>Directory</T>}
          htmlFor="workspace-file-directory"
          description={
            <T>A managed project directory. Closing this form does not stop the watch.</T>
          }
          control={
            <Input
              id="workspace-file-directory"
              size="sm"
              value={draft.directory}
              onValueChange={(directory) => onDraftChange({ directory })}
              disabled={disabled}
            />
          }
        />
        <FormRow
          label={<T>Include globs</T>}
          htmlFor="workspace-file-include"
          description={<T>Comma-separated. Empty includes every file the ignore rules allow.</T>}
          control={
            <Input
              id="workspace-file-include"
              size="sm"
              value={draft.includeGlobs}
              onValueChange={(includeGlobs) => onDraftChange({ includeGlobs })}
              disabled={disabled}
            />
          }
        />
        <FormRow
          label={<T>Exclude globs</T>}
          htmlFor="workspace-file-exclude"
          control={
            <Input
              id="workspace-file-exclude"
              size="sm"
              value={draft.excludeGlobs}
              onValueChange={(excludeGlobs) => onDraftChange({ excludeGlobs })}
              disabled={disabled}
            />
          }
        />
        <FormRow
          label={<T>Honor ignore files</T>}
          htmlFor="workspace-file-ignore"
          control={
            <Switch
              id="workspace-file-ignore"
              size="sm"
              checked={draft.respectGitignore}
              onCheckedChange={(checked) => onDraftChange({ respectGitignore: checked === true })}
              disabled={disabled}
            />
          }
        />
      </div>
    );
  }

  if (posture === "news") {
    return (
      <div data-slot="news-subscription-fields">
        <FormRow
          label={<T>Feed URL</T>}
          htmlFor="news-feed-url"
          description={
            <T>An http or https RSS, Atom, or JSON feed. Credentials in the URL are rejected.</T>
          }
          control={
            <Input
              id="news-feed-url"
              size="sm"
              value={draft.feedUrl}
              onValueChange={(feedUrl) => onDraftChange({ feedUrl })}
              disabled={disabled}
            />
          }
        />
        <FormRow
          label={<T>Keywords</T>}
          htmlFor="news-keywords"
          description={<T>Comma-separated. Every keyword must appear in the item.</T>}
          control={
            <Input
              id="news-keywords"
              size="sm"
              value={draft.keywords}
              onValueChange={(keywords) => onDraftChange({ keywords })}
              disabled={disabled}
            />
          }
        />
        <FormRow
          label={<T>Title contains</T>}
          htmlFor="news-title"
          control={
            <Input
              id="news-title"
              size="sm"
              value={draft.titleIncludes}
              onValueChange={(titleIncludes) => onDraftChange({ titleIncludes })}
              disabled={disabled}
            />
          }
        />
        <EditorSelectRow
          label={<T>Poll interval</T>}
          ariaLabel={t(msg("News poll interval"))}
          value={String(draft.pollIntervalSeconds)}
          onValueChange={(next) => onDraftChange({ pollIntervalSeconds: Number(next) })}
          items={NEWS_POLL_INTERVAL_OPTIONS.map((option) => ({
            value: option.value,
            label:
              option.labelKey === "15m"
                ? t(msg("Every 15 minutes"))
                : option.labelKey === "1h"
                  ? t(msg("Every hour"))
                  : option.labelKey === "6h"
                    ? t(msg("Every 6 hours"))
                    : t(msg("Every day")),
          }))}
          disabled={disabled}
        />
        <p data-slot="news-subscription-privacy">
          <T>News is personal by default. A Bot can read it only after you grant disclosure.</T>
        </p>
      </div>
    );
  }

  const calendar = catalogEntry?.kind === CALENDAR_SOURCE_KIND;
  const googleCalendar = calendar && isGoogleCalendarDraft(catalogEntry.kind, draft);
  const calDav = calendar && isCalDavDraft(catalogEntry.kind, draft);
  const fields = googleCalendar
    ? googleCalendarFields(catalogEntry.fields)
    : calendar
      ? directCalendarFields(catalogEntry.fields, draft.registryValues.access)
      : catalogEntry?.fields;
  const visibleFields = calDav ? fields?.filter((field) => field.name === "access") : fields;
  const accounts = googleCalendar ? availableGoogleCalendarAccounts(externalAccounts) : [];
  const accountId = draft.registryValues.accountId ?? "";
  const writeField = (name: string, value: string) =>
    onDraftChange({
      registryValues: { ...draft.registryValues, [name]: value },
      ...(name === "access" && calDav && value.trim() !== "caldav"
        ? { calDavProviderId: "", calDavReferenceText: "" }
        : {}),
    });

  return (
    <div
      data-slot={
        googleCalendar
          ? "google-calendar-subscription-fields"
          : calDav
            ? "caldav-subscription-fields"
            : "registry-subscription-fields"
      }
    >
      <p role="status">
        <T>
          This connector is registered. Saving stores these fields. Collection runs only while the
          connector is active on this host.
        </T>
      </p>
      {visibleFields?.map((field) =>
        googleCalendar && field.name === "accountId" ? (
          <EditorSelectRow
            key={field.name}
            label={<T>Google Calendar account</T>}
            ariaLabel={t(msg("Connected Google Calendar account"))}
            value={accountId}
            onValueChange={(value) => writeField("accountId", value)}
            items={[
              { value: "", label: t(msg("Choose a Google Calendar account")) },
              ...(readOnlyIdentity &&
              accountId &&
              !accounts.some((item) => item.accountId === accountId)
                ? [{ value: accountId, label: accountId }]
                : []),
              ...accounts.map((account) => ({ value: account.accountId, label: account.subject })),
            ]}
            disabled={disabled || readOnlyIdentity || accountStatus !== "ready"}
          />
        ) : (
          <FormRow
            key={field.name}
            label={field.name}
            htmlFor={`registry-field-${field.name}`}
            description={field.description}
            control={
              <Input
                id={`registry-field-${field.name}`}
                size="sm"
                value={draft.registryValues[field.name] ?? ""}
                onValueChange={(value) => writeField(field.name, value)}
                required={field.required}
                disabled={disabled || ((googleCalendar || calDav) && readOnlyIdentity)}
              />
            }
          />
        ),
      )}
      {calDav ? (
        <CalDavSubscriptionFields
          draft={draft}
          sources={secretSources}
          onDraftChange={onDraftChange}
          disabled={disabled}
          windowFields={fields?.filter((field) => field.name !== "access") ?? []}
        />
      ) : null}
      {googleCalendar ? (
        <>
          {accountStatus === "loading" ? (
            <p role="status">
              <T>Loading Google Calendar accounts.</T>
            </p>
          ) : null}
          {accountStatus === "error" ? (
            <p role="status">
              <T>
                Google Calendar accounts could not be loaded. Close and reopen this editor to retry.
              </T>
            </p>
          ) : null}
          {!readOnlyIdentity &&
          accountStatus !== "loading" &&
          accountStatus !== "error" &&
          accounts.length === 0 ? (
            <p role="status">
              <T>Add an account under External accounts before creating this subscription.</T>
            </p>
          ) : null}
          {readOnlyIdentity ? (
            <p>
              <T>
                To use a different account or filter, create a new subscription. Existing read
                permissions do not carry over.
              </T>
            </p>
          ) : (
            <p>
              <T>Google Calendar is personal. A Bot can read it only after you grant disclosure.</T>
            </p>
          )}
        </>
      ) : null}
    </div>
  );
}
