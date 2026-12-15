import { T } from "gt-react";
import { useState } from "react";

import { FormRow } from "~/ui/form/FormRow";
import { Button } from "~/ui/primitives/button";
import { Input } from "~/ui/primitives/input";

/** The custom redirect flow is opt-in. The desktop callback never renders a URL or code field. */
export function ManualAuthorization({
  url,
  busy,
  onComplete,
  onCancel,
}: {
  readonly url: string;
  readonly busy: boolean;
  readonly onComplete: (code: string) => Promise<void>;
  readonly onCancel: () => void;
}) {
  const [code, setCode] = useState("");
  return (
    <div data-slot="external-account-authorization">
      <p className="wrap-anywhere">
        <T>Open this sign-in URL, then paste the returned code. The token is not shown here.</T>
      </p>
      <p className="wrap-anywhere">{url}</p>
      <FormRow
        label={<T>Authorization code</T>}
        htmlFor="external-account-code"
        control={
          <Input
            id="external-account-code"
            size="sm"
            value={code}
            onValueChange={setCode}
            autoComplete="off"
          />
        }
      />
      <Button
        type="button"
        size="sm"
        disabled={busy || code.trim().length === 0}
        onClick={() => void onComplete(code.trim())}
      >
        <T>Complete sign-in</T>
      </Button>
      <Button size="sm" variant="ghost" disabled={busy} onClick={onCancel}>
        <T>Cancel</T>
      </Button>
    </div>
  );
}
