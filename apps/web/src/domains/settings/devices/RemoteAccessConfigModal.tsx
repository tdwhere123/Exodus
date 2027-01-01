import type {
  RemoteAccessMode,
  RemoteAccessStatus,
  UpdateRemoteAccessInput,
} from "@exodus/contracts/host";
import { T, useGT } from "gt-react";
import { useState, type FormEvent } from "react";

import {
  Dialog,
  DialogClose,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "~/ui/overlays/dialog";
import { Button } from "~/ui/primitives/button";
import { Input } from "~/ui/primitives/input";

export function RemoteAccessConfigModal({
  open,
  onOpenChange,
  status,
  onSave,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly status: RemoteAccessStatus | null;
  readonly onSave: (
    input: UpdateRemoteAccessInput,
  ) => Promise<{ readonly ok: true } | { readonly ok: false; readonly message: string }>;
}) {
  const gt = useGT();
  const initialMode: RemoteAccessMode = status?.mode ?? "disabled";
  const initialHost = status?.namedHostname ?? "";
  const [prevOpen, setPrevOpen] = useState(open);
  const [mode, setMode] = useState<RemoteAccessMode>(initialMode);
  const [namedHostname, setNamedHostname] = useState(initialHost);
  const [namedToken, setNamedToken] = useState("");
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);

  if (open !== prevOpen) {
    setPrevOpen(open);
    if (open) {
      setMode(status?.mode ?? "disabled");
      setNamedHostname(status?.namedHostname ?? "");
      setNamedToken("");
      setFeedback(null);
    }
  }

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setFeedback(null);
    const payload: UpdateRemoteAccessInput = {
      mode,
      ...(mode === "named" ? { namedHostname: namedHostname.trim() } : {}),
      ...(mode === "named" && namedToken.trim().length > 0
        ? { namedToken: namedToken.trim() }
        : {}),
    };
    void onSave(payload).then(
      (res) => {
        setBusy(false);
        if (res.ok) {
          setNamedToken("");
          onOpenChange(false);
        } else {
          setFeedback(res.message);
        }
      },
      () => {
        setBusy(false);
        setFeedback(gt("Could not update remote access. Try again."));
      },
    );
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogPopup>
        <DialogHeader>
          <DialogTitle>
            <T>Configure remote access</T>
          </DialogTitle>
          <DialogDescription>
            <T>
              Use a Cloudflare tunnel hosted by this computer to provide a secure public HTTPS
              address. Access starts after verification.
            </T>
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={handleSubmit}>
          <DialogPanel>
            <div className="flex flex-col gap-3">
              {status && !status.cloudflaredInstalled ? (
                <div
                  role="status"
                  className="rounded-(--ex-radius-row) bg-(--ex-well-bg) p-3 text-xs text-(--ex-text-muted)"
                >
                  <T>
                    cloudflared is not installed on this host. Install it first: on macOS, run brew
                    install cloudflared; on Windows, run winget install Cloudflare.cloudflared; on
                    Linux, use Cloudflare's official installation packages.
                  </T>
                </div>
              ) : null}

              <div
                className="flex flex-col gap-2"
                role="radiogroup"
                aria-label={gt("Remote access mode")}
              >
                <button
                  type="button"
                  role="radio"
                  aria-checked={mode === "disabled"}
                  data-slot="add-device-perm-pill"
                  className="flex flex-col items-start gap-0.5 rounded-(--ex-radius-row) px-3 py-2.5 text-left"
                  onClick={() => setMode("disabled")}
                >
                  <span className="text-sm font-medium">
                    <T>Off</T>
                  </span>
                  <span className="text-xs text-(--ex-text-muted)">
                    <T>Local network or Tailscale only</T>
                  </span>
                </button>

                <button
                  type="button"
                  role="radio"
                  aria-checked={mode === "quick"}
                  data-slot="add-device-perm-pill"
                  className="flex flex-col items-start gap-0.5 rounded-(--ex-radius-row) px-3 py-2.5 text-left"
                  onClick={() => setMode("quick")}
                >
                  <span className="text-sm font-medium">
                    <T>Free temporary public access (Quick Tunnel)</T>
                  </span>
                  <span className="text-xs text-(--ex-text-muted)">
                    <T>A temporary HTTPS address without an account or domain</T>
                  </span>
                </button>

                <button
                  type="button"
                  role="radio"
                  aria-checked={mode === "named"}
                  data-slot="add-device-perm-pill"
                  className="flex flex-col items-start gap-0.5 rounded-(--ex-radius-row) px-3 py-2.5 text-left"
                  onClick={() => setMode("named")}
                >
                  <span className="text-sm font-medium">
                    <T>Your own domain (Named Tunnel)</T>
                  </span>
                  <span className="text-xs text-(--ex-text-muted)">
                    <T>Use your Cloudflare Tunnel token and a fixed HTTPS domain</T>
                  </span>
                </button>
              </div>

              {mode === "named" ? (
                <div className="flex flex-col gap-2.5 pt-1">
                  <Input
                    value={namedHostname}
                    onValueChange={setNamedHostname}
                    placeholder={gt("Public HTTPS domain (e.g. https://exodus.example.com)")}
                    aria-label={gt("Public HTTPS domain")}
                    disabled={busy}
                  />
                  <Input
                    type="password"
                    value={namedToken}
                    onValueChange={setNamedToken}
                    placeholder={
                      status?.hasNamedToken
                        ? gt("The token is stored encrypted. Leave blank to keep it.")
                        : gt("Paste Cloudflare Tunnel token")
                    }
                    aria-label={gt("Cloudflare Tunnel Token")}
                    disabled={busy}
                  />
                </div>
              ) : null}

              {status?.state === "connected" && status.publicUrl ? (
                <div className="rounded-(--ex-radius-row) bg-(--ex-well-bg) px-3 py-2 text-xs text-(--ex-text-muted)">
                  {gt("Verified public address: {origin}", { origin: status.publicUrl })}
                </div>
              ) : status?.error ? (
                <div role="alert" className="text-xs text-(--ex-danger)">
                  {status.error}
                </div>
              ) : null}

              {feedback ? (
                <p role="alert" className="text-xs text-(--ex-danger)">
                  {feedback}
                </p>
              ) : null}
            </div>
          </DialogPanel>
          <DialogFooter>
            <DialogClose render={<Button type="button" variant="ghost" />}>
              <T>Cancel</T>
            </DialogClose>
            <Button type="submit" variant="default" disabled={busy}>
              {busy ? <T>Applying…</T> : <T>Save and apply</T>}
            </Button>
          </DialogFooter>
        </form>
      </DialogPopup>
    </Dialog>
  );
}
