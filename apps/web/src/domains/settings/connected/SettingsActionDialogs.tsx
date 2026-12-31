import { pairingPermissions } from "@exodus/contracts/access";
import type { ServerProvider } from "@exodus/contracts/host";
import type { EnvironmentId } from "@exodus/contracts/protocol/identity";
import { T, useGT, Var } from "gt-react";
import { useEffect, useState, type FormEvent, type ReactNode } from "react";

import { useCopyToClipboard } from "~/ui/hooks/useCopyToClipboard";
import { ArrowClockwise, Check, Copy, DeviceMobile, Monitor } from "~/ui/icons";
import { PairingQrCode } from "../devices/PairingQrCode";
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
import { InsetGroup } from "~/ui/form/InsetGroup";
import { SettingsSelectRow, SettingsSwitchRow } from "../fields/SettingsFields";
import { pairingInput } from "./controllers/pairing";
import type { UnifiedPairingMode } from "@exodus/shared/remote";

function Modal(p: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: ReactNode;
  description: ReactNode;
  onSubmit?: (e: FormEvent) => void;
  submitLabel?: ReactNode;
  submitDisabled?: boolean;
  feedback?: string | null;
  feedbackRole?: "alert" | "status";
  doneVariant?: "ghost" | "default";
  children: ReactNode;
}) {
  const role = p.feedbackRole ?? "alert";
  const body = (
    <>
      <DialogPanel>
        <div className="flex flex-col gap-3">
          {p.children}
          {p.feedback ? (
            <p
              role={role}
              className={`text-xs ${role === "status" ? "text-(color:--ex-text-muted)" : "text-(color:--ex-error)"}`}
            >
              {p.feedback}
            </p>
          ) : null}
        </div>
      </DialogPanel>
      <DialogFooter>
        <DialogClose
          render={
            <Button
              type="button"
              size="sm"
              variant={p.onSubmit ? "ghost" : (p.doneVariant ?? "ghost")}
            />
          }
        >
          {p.onSubmit ? <T>Cancel</T> : <T>Done</T>}
        </DialogClose>
        {p.onSubmit ? (
          <Button type="submit" size="sm" disabled={p.submitDisabled}>
            {p.submitLabel}
          </Button>
        ) : null}
      </DialogFooter>
    </>
  );
  return (
    <Dialog open={p.open} onOpenChange={p.onOpenChange}>
      <DialogPopup>
        <DialogHeader>
          <DialogTitle>{p.title}</DialogTitle>
          <DialogDescription>{p.description}</DialogDescription>
        </DialogHeader>
        {p.onSubmit ? (
          <form className="contents" onSubmit={p.onSubmit}>
            {body}
          </form>
        ) : (
          body
        )}
      </DialogPopup>
    </Dialog>
  );
}

export type ProviderInstanceCompactionOverride =
  | "default"
  | "onReturn"
  | "beforeCacheExpires"
  | "off";

export function ProviderConfigDialog(p: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly environmentId: EnvironmentId | null;
  readonly provider: ServerProvider | null;
  readonly idleCompactionOverride?: ProviderInstanceCompactionOverride | undefined;
  readonly onToggleEnabled: (provider: ServerProvider, enabled: boolean) => Promise<void> | void;
  readonly onChangeIdleCompaction?:
    | ((provider: ServerProvider, mode: ProviderInstanceCompactionOverride) => Promise<void> | void)
    | undefined;
}) {
  const gt = useGT();
  const [busy, setBusy] = useState(false);
  const provider = p.provider;
  if (!provider) return null;
  const displayName = provider.displayName ?? provider.driver;
  const run = (fn: () => Promise<void> | void) => {
    setBusy(true);
    void Promise.resolve(fn()).finally(() => setBusy(false));
  };

  return (
    <Modal
      open={p.open}
      onOpenChange={p.onOpenChange}
      title={
        <T>
          Configure <Var>{displayName}</Var>
        </T>
      }
      description={provider.message ?? gt("Manage runtime availability and instance defaults.")}
    >
      <InsetGroup>
        <SettingsSwitchRow
          label={<T>Enable provider</T>}
          description={<T>Allow this runtime to serve models on the active host.</T>}
          checked={provider.enabled}
          disabled={busy || !p.environmentId}
          switchAriaLabel={gt("Enable {name}", { name: displayName })}
          onCheckedChange={(c) => run(() => p.onToggleEnabled(provider, c))}
        />
        {p.onChangeIdleCompaction ? (
          <SettingsSelectRow<ProviderInstanceCompactionOverride>
            label={<T>Idle compaction override</T>}
            description={<T>Override the host compaction policy for this provider instance.</T>}
            ariaLabel={gt("Idle compaction override")}
            triggerSlot="select-trigger"
            value={p.idleCompactionOverride ?? "default"}
            disabled={busy || !p.environmentId}
            options={[
              ["default", <T key="default">Use host default</T>],
              ["onReturn", <T key="onReturn">When you return</T>],
              ["beforeCacheExpires", <T key="beforeCacheExpires">Before cache expires</T>],
              ["off", <T key="off">Never</T>],
            ]}
            onValueChange={(mode) => run(() => p.onChangeIdleCompaction!(provider, mode))}
          />
        ) : null}
      </InsetGroup>
      <div className="flex items-center justify-between gap-3 rounded-(--ex-radius-card) bg-(--ex-well-bg) px-3.5 py-2.5 text-xs text-(color:--ex-text-muted)">
        <span>
          <T>
            Driver: <Var>{provider.driver}</Var> · Models: <Var>{provider.models.length}</Var>
          </T>
        </span>
        {provider.version ? <span data-slot="settings-mono-value">{provider.version}</span> : null}
      </div>
    </Modal>
  );
}

export interface IssuedPairingCredential {
  readonly credential: string;
  readonly expiresAt: string;
  readonly expiresAtMs?: number;
  readonly pairingUrl: string | null;
  readonly unifiedKey?: string | null;
  readonly mode?: UnifiedPairingMode;
}

type PermissionPreset = "view" | "approve" | "full";

function formatCountdown(remainingMs: number): string {
  const totalSec = Math.max(0, Math.floor(remainingMs / 1000));
  const min = Math.floor(totalSec / 60);
  const sec = totalSec % 60;
  return `${String(min).padStart(2, "0")}:${String(sec).padStart(2, "0")}`;
}

export function PairNewClientDialog(p: {
  readonly canOperate: boolean;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly onIssueCredential: (
    label: string,
    operate: boolean,
    mode?: UnifiedPairingMode,
  ) => Promise<
    | ({ readonly ok: true } & IssuedPairingCredential)
    | { readonly ok: false; readonly message: string }
  >;
}) {
  const gt = useGT();
  const [mode, setMode] = useState<UnifiedPairingMode>("client");
  const [perm, setPerm] = useState<PermissionPreset>("view");
  const [label, setLabel] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [issued, setIssued] = useState<IssuedPairingCredential | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const { copyToClipboard, isCopied } = useCopyToClipboard();
  const CopyIcon = isCopied ? Check : Copy;

  const operate = perm !== "view" && p.canOperate;

  const issue = async (
    nextMode: UnifiedPairingMode,
    nextPerm: PermissionPreset,
    nextLabel: string,
  ) => {
    const nextOperate = nextPerm !== "view" && p.canOperate;
    setBusy(true);
    setError(null);
    try {
      const out = await p.onIssueCredential(nextLabel.trim(), nextOperate, nextMode);
      if (out.ok) {
        setIssued(out);
        setNowMs(Date.now());
      } else {
        setError(out.message);
      }
    } catch {
      setError(gt("无法生成配对密钥，请稍后重试。"));
    } finally {
      setBusy(false);
    }
  };

  const { open, onIssueCredential, canOperate } = p;
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- requests a fresh 5-minute one-time pairing credential from the host when opened or when mode/permission changes.
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    const nextOperate = perm !== "view" && canOperate;
    void onIssueCredential("", nextOperate, mode).then(
      (out) => {
        if (cancelled) return;
        if (out.ok) {
          setIssued(out);
          setError(null);
          setNowMs(Date.now());
        } else {
          setError(out.message);
        }
      },
      () => {
        if (!cancelled) setError(gt("无法生成配对密钥，请稍后重试。"));
      },
    );
    return () => {
      cancelled = true;
    };
  }, [open, mode, perm, canOperate, onIssueCredential, gt]);

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- owns a 1-second countdown interval timer while the modal is open.
  useEffect(() => {
    if (!p.open || !issued?.expiresAtMs) return;
    const id = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [p.open, issued?.expiresAtMs]);

  const activeKey = issued?.unifiedKey ?? issued?.pairingUrl ?? issued?.credential ?? "";
  const remainingMs = issued?.expiresAtMs ? Math.max(0, issued.expiresAtMs - nowMs) : null;
  const isExpired = remainingMs !== null && remainingMs <= 0;

  // Keep pairingInput/pairingPermissions referenced cleanly for scope metadata consistency.
  void pairingPermissions(pairingInput(label, operate));

  return (
    <Modal
      open={p.open}
      onOpenChange={p.onOpenChange}
      title={<T>添加设备</T>}
      description={
        mode === "peer" ? (
          <T>在另一台电脑或服务器上粘贴此密钥，即可建立跨机协作连接。</T>
        ) : (
          <T>用手机扫码，或在另一台电脑粘贴下方配对密钥即可连接本机。</T>
        )
      }
      doneVariant="default"
      feedback={error}
    >
      {/* Dual Mode Tabs */}
      <div data-slot="add-device-modes" role="tablist" aria-label={gt("设备类型")}>
        <button
          type="button"
          role="tab"
          data-slot="add-device-mode-tab"
          aria-selected={mode === "client"}
          onClick={() => setMode("client")}
        >
          <DeviceMobile size={15} weight="regular" aria-hidden="true" />
          <span>
            <T>手机 / 电脑</T>
          </span>
        </button>
        <button
          type="button"
          role="tab"
          data-slot="add-device-mode-tab"
          aria-selected={mode === "peer"}
          onClick={() => setMode("peer")}
        >
          <Monitor size={15} weight="regular" aria-hidden="true" />
          <span>
            <T>远端电脑 / 服务器</T>
          </span>
        </button>
      </div>

      {/* Permission Pills */}
      <div className="flex flex-col gap-1.5">
        <div className="text-xs font-medium text-(--ex-text)">
          <T>允许对方</T>
        </div>
        <div data-slot="add-device-perms" role="radiogroup" aria-label={gt("允许对方")}>
          <button
            type="button"
            role="radio"
            data-slot="add-device-perm-pill"
            aria-checked={perm === "view"}
            onClick={() => setPerm("view")}
          >
            <T>仅查看</T>
          </button>
          <button
            type="button"
            role="radio"
            data-slot="add-device-perm-pill"
            aria-checked={perm === "approve"}
            disabled={!p.canOperate}
            onClick={() => setPerm("approve")}
          >
            <T>执行前需我批准</T>
          </button>
          <button
            type="button"
            role="radio"
            data-slot="add-device-perm-pill"
            aria-checked={perm === "full"}
            disabled={!p.canOperate}
            onClick={() => setPerm("full")}
          >
            <T>完全访问</T>
          </button>
        </div>
      </div>

      {/* Real QR Code + Unified Pairing Key */}
      <div data-slot="add-device-pair-grid">
        <div data-slot="add-device-qr-box">
          <div className="text-xs font-medium text-(--ex-text)">
            <T>扫描二维码</T>
          </div>
          <div data-slot="add-device-qr-frame">
            {activeKey ? (
              <PairingQrCode value={activeKey} size={156} label={gt("配对二维码")} />
            ) : (
              <div className="flex h-[156px] w-[156px] items-center justify-center text-xs text-(--ex-text-muted)">
                {busy ? <T>生成中…</T> : <T>暂无二维码</T>}
              </div>
            )}
          </div>
          <div className="flex items-center gap-2 text-xs text-(--ex-text-muted)">
            <span>
              {remainingMs !== null ? (
                isExpired ? (
                  <T>已失效</T>
                ) : (
                  <T>
                    <Var>{formatCountdown(remainingMs)}</Var> 后失效
                  </T>
                )
              ) : issued ? (
                <T>
                  有效期至 <Var>{issued.expiresAt}</Var>
                </T>
              ) : null}
            </span>
            <Button
              type="button"
              size="xs"
              variant="ghost"
              disabled={busy}
              onClick={() => void issue(mode, perm, label)}
            >
              <ArrowClockwise size={12} weight="regular" aria-hidden="true" />
              <T>刷新</T>
            </Button>
          </div>
        </div>

        <div data-slot="add-device-key-box">
          <div className="text-xs font-medium text-(--ex-text)">
            <T>配对密钥</T>
          </div>
          <code data-slot="add-device-key-well" data-testid="unified-pairing-key">
            {activeKey || (busy ? gt("正在生成一次性配对密钥…") : gt("点击刷新生成密钥"))}
          </code>
          <Button
            type="button"
            size="sm"
            variant="default"
            disabled={!activeKey || busy}
            onClick={() => copyToClipboard(activeKey, undefined)}
          >
            <CopyIcon size={13} weight="regular" aria-hidden="true" />
            {isCopied ? <T>已复制</T> : <T>复制密钥</T>}
          </Button>
          <Input
            value={label}
            onValueChange={setLabel}
            placeholder={gt("设备备注（可选，例如：我的手机）")}
            aria-label={gt("设备备注")}
            disabled={busy}
          />
        </div>
      </div>
    </Modal>
  );
}
