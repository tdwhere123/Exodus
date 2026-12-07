import { secretRequestReference, type SecretRequestSource } from "@exodus/client-runtime/access";
import type { ObservationSourceCatalogEntry } from "@exodus/contracts/observation";
import { T, msg, useMessages } from "gt-react";

import { FormRow } from "~/ui/form/FormRow";
import { Input } from "~/ui/primitives/input";
import { EditorSelectRow } from "./automationEditorControls";
import type { SubscriptionSourceDraft } from "./subscriptionSourceConfig";

export function CalDavSubscriptionFields({
  draft,
  sources,
  onDraftChange,
  disabled,
  windowFields,
}: {
  readonly draft: SubscriptionSourceDraft;
  readonly sources: readonly SecretRequestSource[];
  readonly onDraftChange: (patch: Partial<SubscriptionSourceDraft>) => void;
  readonly disabled: boolean;
  readonly windowFields: ObservationSourceCatalogEntry["fields"];
}) {
  const t = useMessages();
  const provider = sources.find((source) => source.id === draft.calDavProviderId);
  const malformed =
    provider !== undefined &&
    draft.calDavReferenceText.trim().length > 0 &&
    secretRequestReference(provider, draft.calDavReferenceText) === undefined;
  const write = (name: string, value: string) =>
    onDraftChange({ registryValues: { ...draft.registryValues, [name]: value } });
  if (draft.calDavSavedPosture === "replace") {
    return (
      <p role="status">
        <T>
          This CalDAV subscription cannot be reused. Pause or remove it and create a new personal
          subscription. Existing read permissions do not carry over.
        </T>
      </p>
    );
  }

  return (
    <>
      <FormRow
        label={<T>CalDAV calendar URL</T>}
        htmlFor="caldav-calendar-url"
        description={<T>Use the HTTPS address of a calendar, without a password in the URL.</T>}
        control={
          <Input
            id="caldav-calendar-url"
            size="sm"
            autoComplete="off"
            spellCheck={false}
            value={draft.registryValues.calendarUrl ?? ""}
            onValueChange={(value) => write("calendarUrl", value)}
            disabled={disabled || draft.calDavSavedPosture === "retained"}
          />
        }
      />
      {draft.calDavSavedPosture === "retained" ? (
        <p>
          <T>To use another CalDAV calendar or secret reference, create a new subscription.</T>
        </p>
      ) : (
        <>
          <FormRow
            label={<T>CalDAV username</T>}
            htmlFor="caldav-username"
            control={
              <Input
                id="caldav-username"
                size="sm"
                autoComplete="off"
                maxLength={128}
                value={draft.registryValues.username ?? ""}
                onValueChange={(value) => write("username", value)}
                disabled={disabled}
              />
            }
          />
          {sources.length === 0 ? (
            <p role="status">
              <T>
                Add a supported secret provider in Settings before creating a CalDAV subscription.
              </T>
            </p>
          ) : (
            <EditorSelectRow
              label={<T>Secret provider</T>}
              ariaLabel={t(msg("CalDAV secret provider"))}
              value={draft.calDavProviderId}
              onValueChange={(calDavProviderId) =>
                onDraftChange({ calDavProviderId, calDavReferenceText: "" })
              }
              items={[
                { value: "", label: t(msg("Choose a secret provider")) },
                ...sources.map((source) => ({ value: source.id, label: source.label })),
              ]}
              disabled={disabled}
            />
          )}
          {provider ? (
            <FormRow
              label={<T>App password reference</T>}
              htmlFor="caldav-reference"
              description={
                <T>
                  Use the reference from your secret provider. Do not paste the password itself.
                </T>
              }
              control={
                <Input
                  id="caldav-reference"
                  size="sm"
                  type="password"
                  autoComplete="off"
                  spellCheck={false}
                  maxLength={1024}
                  value={draft.calDavReferenceText}
                  onValueChange={(calDavReferenceText) => onDraftChange({ calDavReferenceText })}
                  placeholder={provider.referencePlaceholder}
                  aria-invalid={malformed}
                  disabled={disabled}
                />
              }
            />
          ) : null}
          {malformed ? <p role="status">{provider.invalidReferenceMessage}</p> : null}
          {windowFields.map((field) => (
            <FormRow
              key={field.name}
              label={field.name}
              htmlFor={`caldav-${field.name}`}
              description={field.description}
              control={
                <Input
                  id={`caldav-${field.name}`}
                  size="sm"
                  type="number"
                  value={draft.registryValues[field.name] ?? ""}
                  onValueChange={(value) => write(field.name, value)}
                  required={field.required}
                  disabled={disabled}
                />
              }
            />
          ))}
          <p>
            <T>CalDAV is personal. A Bot can read it only after you grant disclosure.</T>
          </p>
        </>
      )}
    </>
  );
}
