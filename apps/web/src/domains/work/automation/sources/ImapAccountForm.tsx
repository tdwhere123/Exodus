import { secretRequestReference, type SecretRequestSource } from "@exodus/client-runtime/access";
import {
  ExternalAccountImapCreateRequest,
  IMAP_CONNECTOR_KIND,
} from "@exodus/contracts/observation";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { T, msg, useMessages } from "gt-react";
import { useState } from "react";

import { FormRow } from "~/ui/form/FormRow";
import { Button } from "~/ui/primitives/button";
import { Input } from "~/ui/primitives/input";
import { EditorSelectRow } from "./automationEditorControls";
import { makeExternalAccountId } from "./externalAccountModel";

type ImapAccountCreate = typeof ExternalAccountImapCreateRequest.Type;
const decode = Schema.decodeUnknownOption(ExternalAccountImapCreateRequest);

export function ImapAccountForm({
  sources,
  disabled,
  onRegister,
}: {
  readonly sources: readonly SecretRequestSource[];
  readonly disabled: boolean;
  readonly onRegister: (request: ImapAccountCreate) => Promise<boolean>;
}) {
  const t = useMessages();
  const [label, setLabel] = useState("");
  const [host, setHost] = useState("");
  const [user, setUser] = useState("");
  const [providerId, setProviderId] = useState("");
  const [referenceText, setReferenceText] = useState("");
  const provider = sources.find((item) => item.id === providerId);
  const reference = provider ? secretRequestReference(provider, referenceText) : undefined;
  const fields = {
    connectorKind: IMAP_CONNECTOR_KIND,
    subject: label.trim(),
    hostname: host.trim().toLowerCase(),
    user: user.trim(),
    passwordReference: reference,
  };
  const valid = Option.isSome(decode({ ...fields, accountId: "imap-preview" }));
  const invalidReference = provider && referenceText.trim().length > 0 && reference === undefined;

  async function register() {
    if (disabled || !valid) return;
    const request = decode({ ...fields, accountId: makeExternalAccountId(IMAP_CONNECTOR_KIND) });
    if (Option.isNone(request)) return;
    if (await onRegister(request.value)) {
      setLabel("");
      setHost("");
      setUser("");
      setProviderId("");
      setReferenceText("");
    }
  }

  return (
    <div data-slot="imap-account-form" className="flex flex-col gap-3">
      {sources.length === 0 ? (
        <p role="status">
          <T>Add a supported secret provider in Settings before registering an IMAP account.</T>
        </p>
      ) : (
        <>
          <FormRow
            label={<T>IMAP account label</T>}
            htmlFor="imap-account-label"
            control={
              <Input
                id="imap-account-label"
                size="sm"
                autoComplete="off"
                maxLength={256}
                value={label}
                onValueChange={setLabel}
                disabled={disabled}
              />
            }
          />
          <FormRow
            label={<T>IMAP hostname</T>}
            htmlFor="imap-account-host"
            description={
              <T>Use the mail server hostname only. Exodus connects with TLS on port 993.</T>
            }
            control={
              <Input
                id="imap-account-host"
                size="sm"
                autoComplete="off"
                spellCheck={false}
                maxLength={253}
                value={host}
                onValueChange={setHost}
                disabled={disabled}
              />
            }
          />
          <FormRow
            label={<T>IMAP username</T>}
            htmlFor="imap-account-user"
            control={
              <Input
                id="imap-account-user"
                size="sm"
                autoComplete="off"
                maxLength={320}
                value={user}
                onValueChange={setUser}
                disabled={disabled}
              />
            }
          />
          <EditorSelectRow
            label={<T>Secret provider</T>}
            ariaLabel={t(msg("IMAP secret provider"))}
            value={providerId}
            onValueChange={(next) => {
              setProviderId(next);
              setReferenceText("");
            }}
            items={[
              { value: "", label: t(msg("Choose a secret provider")) },
              ...sources.map((source) => ({ value: source.id, label: source.label })),
            ]}
            disabled={disabled}
          />
          {provider ? (
            <FormRow
              label={<T>App password reference</T>}
              htmlFor="imap-account-reference"
              description={
                <T>
                  Use the reference from your secret provider. Do not paste the password itself.
                </T>
              }
              control={
                <Input
                  id="imap-account-reference"
                  size="sm"
                  type="password"
                  autoComplete="off"
                  spellCheck={false}
                  maxLength={1024}
                  placeholder={provider.referencePlaceholder}
                  aria-invalid={Boolean(invalidReference)}
                  value={referenceText}
                  onValueChange={setReferenceText}
                  disabled={disabled}
                />
              }
            />
          ) : null}
          {invalidReference ? <p role="status">{provider.invalidReferenceMessage}</p> : null}
          <div>
            <Button
              type="button"
              size="sm"
              disabled={disabled || !valid}
              onClick={() => void register()}
            >
              <T>Register IMAP account</T>
            </Button>
          </div>
        </>
      )}
    </div>
  );
}
