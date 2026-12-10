import type { EnvironmentId } from "@exodus/contracts/protocol/identity";
import { SshDeviceHostConfig } from "@exodus/contracts/workspace";
import { AsyncResult } from "effect/reactivity";
import * as Schema from "effect/Schema";
import { T, useGT } from "gt-react";
import { useState, type ComponentProps, type FormEvent } from "react";

import { DeviceHostReadiness } from "./DeviceHostReadiness";
import { deviceEnvironment, useDeviceOperation } from "./deviceRuntime";
import { useAtomCommand } from "~/state/use-atom-command";
import { Button } from "~/ui/primitives/button";
import { Input } from "~/ui/primitives/input";

const quiet = { reportFailure: false };
const decodeSshHost = Schema.decodeSync(SshDeviceHostConfig);

function Field({ label, ...input }: ComponentProps<typeof Input> & { readonly label: string }) {
  return (
    <label className="grid gap-1">
      <span>{label}</span>
      <Input {...input} />
    </label>
  );
}

function sshHostDraft(values: FormData, original: SshDeviceHostConfig | null): SshDeviceHostConfig {
  const text = (name: string) => String(values.get(name) ?? "").trim();
  const id = original?.id ?? text("id");
  const label = text("label");
  return decodeSshHost({
    kind: "ssh",
    id,
    label,
    target: text("target"),
    identityFile: text("identityFile") || undefined,
    port: text("port") ? Number(text("port")) : undefined,
  });
}

function SshHostFields({ saved }: { readonly saved: SshDeviceHostConfig | null }) {
  const gt = useGT();
  return (
    <>
      <Field
        label={gt("SSH target")}
        name="target"
        required
        placeholder="user@hostname"
        defaultValue={saved?.target ?? ""}
      />
      <Field
        label={gt("SSH port")}
        name="port"
        type="number"
        min={1}
        max={65535}
        defaultValue={saved?.port}
      />
      <Field
        label={gt("Identity file on the environment host")}
        name="identityFile"
        defaultValue={saved?.identityFile ?? ""}
      />
    </>
  );
}

function useDeviceHostTest(environmentId: EnvironmentId) {
  const operation = useDeviceOperation();
  const testHost = useAtomCommand(deviceEnvironment.testHost, quiet);
  const [checked, setChecked] = useState<React.ReactNode>(null);

  function test(draft: SshDeviceHostConfig) {
    void operation.run<unknown, unknown>(async () => {
      const result = await testHost({ environmentId, input: draft });
      if (AsyncResult.isSuccess(result)) setChecked(<DeviceHostReadiness host={result.value} />);
      return result;
    });
  }

  return { ...operation, test, checked, clear: () => setChecked(null) };
}

export function DeviceHostEditor({
  environmentId,
  saved,
  disabled,
  onSave,
  onCancel,
}: {
  readonly environmentId: EnvironmentId;
  readonly saved: SshDeviceHostConfig | null;
  readonly disabled: boolean;
  readonly onSave: (host: SshDeviceHostConfig) => Promise<void>;
  readonly onCancel: () => void;
}) {
  const gt = useGT();
  const test = useDeviceHostTest(environmentId);
  const [invalid, setInvalid] = useState(false);

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (disabled) return;
    test.clear();
    setInvalid(false);
    const values = new FormData(event.currentTarget);
    const testing = (event.nativeEvent as SubmitEvent).submitter?.getAttribute("value") === "test";
    let draft: SshDeviceHostConfig;
    try {
      draft = sshHostDraft(values, saved);
    } catch {
      setInvalid(true);
      return;
    }
    if (testing) test.test(draft);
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
        <SshHostFields saved={saved} />
        <div className="flex flex-wrap gap-2">
          <Button type="submit" value="test" size="sm" variant="secondary">
            <T>Test SSH host</T>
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
