import type {
  RemoteAccessMode,
  RemoteAccessStatus,
  UpdateRemoteAccessInput,
} from "@exodus/contracts/host";
import { T, useGT, Var } from "gt-react";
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
        setFeedback(gt("更新远程访问配置失败，请稍后重试。"));
      },
    );
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogPopup>
        <DialogHeader>
          <DialogTitle>
            <T>配置远程访问</T>
          </DialogTitle>
          <DialogDescription>
            <T>通过本机托管的 Cloudflare 隧道建立安全公网 HTTPS 入口，测通后自动生效。</T>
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
                  {status.installHint ??
                    gt("本机尚未安装 cloudflared，请先安装后再开启公网隧道。")}
                </div>
              ) : null}

              <div
                className="flex flex-col gap-2"
                role="radiogroup"
                aria-label={gt("远程访问模式")}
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
                    <T>关闭</T>
                  </span>
                  <span className="text-xs text-(--ex-text-muted)">
                    <T>仅在局域网或 Tailscale 网络内访问本机</T>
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
                    <T>免费临时公网（Quick Tunnel）</T>
                  </span>
                  <span className="text-xs text-(--ex-text-muted)">
                    <T>免账号、免域名，一键开启临时 HTTPS 地址</T>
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
                    <T>自有域名（Named Tunnel）</T>
                  </span>
                  <span className="text-xs text-(--ex-text-muted)">
                    <T>使用你自己的 Cloudflare Tunnel Token 与固定 HTTPS 域名</T>
                  </span>
                </button>
              </div>

              {mode === "named" ? (
                <div className="flex flex-col gap-2.5 pt-1">
                  <Input
                    value={namedHostname}
                    onValueChange={setNamedHostname}
                    placeholder={gt("公开 HTTPS 域名（例如 https://exodus.example.com）")}
                    aria-label={gt("公开 HTTPS 域名")}
                    disabled={busy}
                  />
                  <Input
                    type="password"
                    value={namedToken}
                    onValueChange={setNamedToken}
                    placeholder={
                      status?.hasNamedToken
                        ? gt("Tunnel Token 已加密保存，留空保持不变")
                        : gt("粘贴 Cloudflare Tunnel Token")
                    }
                    aria-label={gt("Cloudflare Tunnel Token")}
                    disabled={busy}
                  />
                </div>
              ) : null}

              {status?.state === "connected" && status.publicUrl ? (
                <div className="rounded-(--ex-radius-row) bg-(--ex-well-bg) px-3 py-2 text-xs text-(--ex-text-muted)">
                  <T>
                    当前已测通公网地址：<Var>{status.publicUrl}</Var>
                  </T>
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
              <T>取消</T>
            </DialogClose>
            <Button type="submit" variant="default" disabled={busy}>
              {busy ? <T>应用中…</T> : <T>保存并应用</T>}
            </Button>
          </DialogFooter>
        </form>
      </DialogPopup>
    </Dialog>
  );
}
