import type { EnvironmentId } from "@exodus/contracts/protocol/identity";
import {
  EasDeviceHostConfig,
  SimlockDeviceHostConfig,
  SshDeviceHostConfig,
  type DeviceHostConfig,
} from "@exodus/contracts/workspace";
import { AsyncResult } from "effect/reactivity";
import * as Schema from "effect/Schema";
import { T, useGT } from "gt-react";
import { useState, type ComponentProps, type FormEvent } from "react";

import { DeviceHostReadiness } from "./DeviceHostReadiness";
import { deviceEnvironment, useDeviceOperation } from "./deviceRuntime";
import { useAtomCommand } from "~/state/use-atom-command";
import { Button } from "~/ui/primitives/button";
import { Input } from "~/ui/primitives/input";

type HostKind = DeviceHostConfig["kind"];
const quiet = { reportFailure: false };
const decodeSshHost = Schema.decodeSync(SshDeviceHostConfig);
const decodeEasHost = Schema.decodeSync(EasDeviceHostConfig);
const decodeSimlockHost = Schema.decodeSync(SimlockDeviceHostConfig);

function Field({ label, ...input }: ComponentProps<typeof Input> & { readonly label: string }) {
  return (
    <label className="grid gap-1">
      <span>{label}</span>
      <Input {...input} />
    </label>
  );
}

function hostDraft(
  kind: HostKind,
  values: FormData,
  original: DeviceHostConfig | null,
): DeviceHostConfig {
  const text = (name: string) => String(values.get(name) ?? "").trim();
  const id = original?.id ?? text("id");
  const label = text("label");
  if (kind === "ssh") {
    return decodeSshHost({
      kind,
      id,
      label,
      target: text("target"),
      identityFile: text("identityFile") || undefined,
      port: text("port") ? Number(text("port")) : undefined,
    });
  }
  if (kind === "eas") {
    return decodeEasHost({
      ...(original?.kind === "eas" ? original : {}),
      kind,
      id,
      label,
      appId: text("appId") || undefined,
      accessToken: text("credential") || (original?.kind === "eas" ? original.accessToken : ""),
    });
  }
  return decodeSimlockHost({
    ...(original?.kind === "simlock" ? original : {}),
    kind,
    id,
    label,
    gatewayUrl: text("gatewayUrl"),
    agentToken: text("credential") || (original?.kind === "simlock" ? original.agentToken : ""),
  });
}

function HostFields({
  kind,
  saved,
}: {
  readonly kind: HostKind;
  readonly saved: DeviceHostConfig | null;
}) {
  const gt = useGT();
  return kind === "ssh" ? (
    <>
      <Field
        label={gt("SSH target")}
        name="target"
        required
        placeholder="user@hostname"
        defaultValue={saved?.kind === "ssh" ? saved.target : ""}
      />
      <Field
        label={gt("SSH port")}
        name="port"
        type="number"
        min={1}
        max={65535}
        defaultValue={saved?.kind === "ssh" ? saved.port : undefined}
      />
      <Field
        label={gt("Identity file on the environment host")}
        name="identityFile"
        defaultValue={saved?.kind === "ssh" ? saved.identityFile : ""}
      />
    </>
  ) : (
    <>
      {kind === "eas" ? (
        <Field
          label={gt("Expo project ID")}
          name="appId"
          defaultValue={saved?.kind === "eas" ? saved.appId : ""}
        />
      ) : (
        <Field
          label={gt("Simlock gateway origin")}
          name="gatewayUrl"
          type="url"
          required
          defaultValue={saved?.kind === "simlock" ? saved.gatewayUrl : ""}
        />
      )}
      <Field
        label={kind === "eas" ? gt("Expo access token") : gt("Simlock agent token")}
        name="credential"
        type="password"
        autoComplete="new-password"
      />
      <p className="text-sm text-muted-foreground">
        <T>Leave the token empty to keep the saved credential or use the host credential.</T>
      </p>
    </>
  );
}

function useDeviceHostTest(environmentId: EnvironmentId, saved: DeviceHostConfig | null) {
  const gt = useGT();
  const operation = useDeviceOperation();

  const testHost = useAtomCommand(deviceEnvironment.testHost, quiet);
  const easAccount = useAtomCommand(deviceEnvironment.easAccount, quiet);
  const simlockIdentity = useAtomCommand(deviceEnvironment.simlockIdentity, quiet);

  const [checked, setChecked] = useState<React.ReactNode>(null);
  function test(draft: DeviceHostConfig, token: string) {
    const present = <A, E>(
      result: AsyncResult.AsyncResult<A, E>,
      render: (value: A) => React.ReactNode,
    ) => {
      if (AsyncResult.isSuccess(result)) setChecked(render(result.value));
      return result;
    };

    void operation.run<unknown, unknown>(async () => {
      if (draft.kind === "ssh") {
        return present(await testHost({ environmentId, input: draft }), (host) => (
          <DeviceHostReadiness host={host} />
        ));
      }
      if (draft.kind === "eas") {
        return present(
          await easAccount({
            environmentId,
            input: token ? { accessToken: token } : saved ? { hostId: saved.id } : {},
          }),
          (account) => (
            <div role="status">
              <p>{gt("Signed in as {name}", { name: account.signedInAs })}</p>
              <ul>
                {account.apps.map((app) => (
                  <li key={app.id}>
                    {app.fullName} · {app.id}
                  </li>
                ))}
              </ul>
            </div>
          ),
        );
      }
      return present(
        await simlockIdentity({
          environmentId,
          input: {
            gatewayUrl: draft.gatewayUrl,
            ...(token
              ? { agentToken: token }
              : saved?.kind === "simlock" &&
                  new URL(saved.gatewayUrl).origin === new URL(draft.gatewayUrl).origin
                ? { hostId: saved.id }
                : {}),
          },
        }),
        (identity) => (
          <p role="status">
            {gt("Signed in as {name} on {gateway}", {
              name: identity.signedInAs,
              gateway: identity.gatewayUrl,
            })}
          </p>
        ),
      );
    });
  }
  return { ...operation, test, checked, clear: () => setChecked(null) };
}

export function DeviceHostEditor({
  environmentId,
  kind,
  saved,
  disabled,
  onSave,
  onCancel,
}: {
  readonly environmentId: EnvironmentId;
  readonly kind: HostKind;
  readonly saved: DeviceHostConfig | null;
  readonly disabled: boolean;
  readonly onSave: (host: DeviceHostConfig) => Promise<void>;
  readonly onCancel: () => void;
}) {
  const gt = useGT();
  const test = useDeviceHostTest(environmentId, saved);
  const [invalid, setInvalid] = useState(false);

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (disabled) return;
    test.clear();
    setInvalid(false);
    const values = new FormData(event.currentTarget);
    const token = String(values.get("credential") ?? "").trim();
    const testing = (event.nativeEvent as SubmitEvent).submitter?.getAttribute("value") === "test";
    let draft: DeviceHostConfig;
    try {
      draft = hostDraft(kind, values, saved);
    } catch {
      setInvalid(true);
      return;
    }
    if (testing) test.test(draft, token);
    else void onSave(draft);
  };

  return (
    <form
      className="space-y-3"
      onSubmit={submit}
      onChange={() => {
        test.clear();
        setInvalid(false);
      }}
    >
      <fieldset disabled={disabled || test.pending} className="space-y-2">
        {!saved && (
          <Field label={gt("Host ID")} name="id" required pattern="[A-Za-z0-9][A-Za-z0-9_\\-]*" />
        )}
        <Field label={gt("Host name")} name="label" required defaultValue={saved?.label} />
        <HostFields kind={kind} saved={saved} />
        <div className="flex flex-wrap gap-2">
          <Button type="submit" value="test" size="sm" variant="secondary">
            {kind === "ssh" ? (
              <T>Test SSH host</T>
            ) : kind === "eas" ? (
              <T>Check Expo account</T>
            ) : (
              <T>Check Simlock identity</T>
            )}
          </Button>
          <Button type="submit" size="sm">
            <T>Save host</T>
          </Button>
          <Button type="button" size="sm" variant="ghost" onClick={onCancel}>
            <T>Cancel</T>
          </Button>
        </div>
      </fieldset>
      {invalid && (
        <p role="alert">
          <T>Check the host ID, address, and port. The ID “local” is reserved.</T>
        </p>
      )}
      {test.pending && (
        <p role="status">
          <T>Checking device host…</T>
        </p>
      )}
      {test.error && <p role="alert">{test.error}</p>}
      {test.checked}
    </form>
  );
}
