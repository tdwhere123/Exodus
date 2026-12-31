import { ArrowLeft } from "@phosphor-icons/react";
import type { EnvironmentId } from "@exodus/contracts/protocol/identity";
import { useGT } from "gt-react";
import { useEffect, useRef, useState } from "react";

import { Button } from "~/ui/primitives/button";
import { MobileQrScannerModal } from "../components/MobileQrScannerModal";
import { describeMobilePairingHost } from "../mobilePairing";
import type { MobileWorkspaceViewData } from "../mobileState";

/**
 * 设备与连接 pairing screen. Supports scanning QR codes or pasting unified
 * `exodus-pair-v1:...` keys / pairing links; pairing starts when user submits.
 */
export function MobileConnectionPairingScreen({
  onBack,
  onSubmitPairingLink,
  initialLink = "",
  environments,
  selectedEnvironmentId,
  onSelectEnvironment,
  hostConnectionState,
  onRetryConnection,
}: {
  readonly onBack: () => void;
  readonly onSubmitPairingLink: (link: string) => Promise<string | null>;
  readonly initialLink?: string | undefined;
  readonly environments?: MobileWorkspaceViewData["environments"];
  readonly selectedEnvironmentId?: EnvironmentId | null | undefined;
  readonly hostConnectionState?: MobileWorkspaceViewData["hostConnectionState"];
  readonly onRetryConnection?: (() => void) | undefined;
  readonly onSelectEnvironment?: ((environmentId: EnvironmentId) => void) | undefined;
}) {
  const gt = useGT();
  const [link, setLink] = useState(initialLink);
  const [appliedInitialLink, setAppliedInitialLink] = useState(initialLink);
  const [scannerOpen, setScannerOpen] = useState(false);
  if (initialLink !== appliedInitialLink) {
    setAppliedInitialLink(initialLink);
    setLink(initialLink);
  }
  const [status, setStatus] = useState<
    | { readonly kind: "idle" }
    | { readonly kind: "pairing" }
    | { readonly kind: "paired" }
    | { readonly kind: "error"; readonly message: string }
  >({ kind: "idle" });
  const requestSeq = useRef(0);
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- invalidate stale view callbacks without claiming to undo host registration.
  useEffect(
    () => () => {
      requestSeq.current += 1;
    },
    [],
  );
  const host = describeMobilePairingHost(link);

  const submit = async (overrideLink?: string) => {
    const target = (overrideLink ?? link).trim();
    if (target.length === 0 || status.kind === "pairing") return;
    const seq = ++requestSeq.current;
    setStatus({ kind: "pairing" });
    const error = await onSubmitPairingLink(target).catch(() =>
      gt("Pairing result is unconfirmed. Check saved hosts before retrying."),
    );
    if (seq !== requestSeq.current) return;
    if (error === null) {
      setStatus({ kind: "paired" });
      return;
    }
    setStatus({ kind: "error", message: error });
  };

  return (
    <div data-mobile-slot="screen" data-stage="desk-wash">
      <header data-mobile-part="header">
        <Button variant="ghost" size="sm" onClick={onBack} disabled={status.kind === "pairing"}>
          <ArrowLeft size={16} aria-hidden="true" />
          {gt("返回")}
        </Button>
        <div data-mobile-part="header-title">{gt("设备与连接")}</div>
        <span />
      </header>
      <main data-mobile-slot="linen-stage" data-mobile-part="stage-sheet-scroll">
        {onRetryConnection && hostConnectionState !== "connected" ? (
          <section aria-label={gt("Host connection status")} data-mobile-slot="paper-card">
            <p role="status" data-mobile-slot="body">
              {hostConnectionState === "connecting"
                ? gt("正在连接主机…")
                : gt("The host is offline. Reconnect to a saved host.")}
            </p>
            <Button
              variant="secondary"
              disabled={hostConnectionState === "connecting" || status.kind === "pairing"}
              onClick={onRetryConnection}
            >
              {gt("Reconnect")}
            </Button>
          </section>
        ) : null}
        {environments && environments.length > 0 && onSelectEnvironment ? (
          <section aria-label={gt("已保存的主机")} data-mobile-part="section-gap">
            <div data-mobile-slot="kicker" data-mobile-part="kicker-pad-md">
              {gt("已保存的主机")}
            </div>
            {environments.map((entry) => (
              <Button
                key={entry.environmentId}
                variant="outline"
                aria-pressed={entry.environmentId === selectedEnvironmentId}
                disabled={status.kind === "pairing"}
                onClick={() => onSelectEnvironment(entry.environmentId)}
              >
                {entry.label} · {entry.connected ? gt("在线") : gt("离线")}
              </Button>
            ))}
          </section>
        ) : null}
        <section aria-label={gt("配对密钥或链接")}>
          <div data-mobile-slot="kicker" data-mobile-part="kicker-pad-md">
            {gt("扫码或粘贴配对密钥")}
          </div>
          <div data-mobile-slot="paper-card" data-mobile-part="pairing-card">
            <Button
              type="button"
              variant="secondary"
              disabled={status.kind === "pairing"}
              onClick={() => setScannerOpen(true)}
            >
              {gt("扫码连接")}
            </Button>
            <textarea
              aria-label={gt("配对密钥或链接")}
              placeholder={gt("粘贴配对密钥（exodus-pair-v1:...）或配对链接")}
              value={link}
              disabled={status.kind === "pairing"}
              rows={3}
              data-mobile-part="pairing-textarea"
              onChange={(event) => setLink(event.target.value)}
            />
            {host !== null ? (
              <div data-mobile-slot="meta" data-pairing-host={host}>
                {gt("目标主机：{host}", { host })}
              </div>
            ) : null}
            <button
              type="button"
              disabled={status.kind === "pairing" || link.trim().length === 0}
              data-mobile-part="pairing-submit"
              onClick={() => void submit()}
            >
              {status.kind === "pairing" ? gt("验证并连接中…") : gt("连接")}
            </button>
          </div>
          {status.kind === "pairing" ? (
            <p role="status" data-mobile-slot="meta">
              {gt("Verifying and saving the host. Going back does not undo completed pairing.")}
            </p>
          ) : null}
        </section>
        {status.kind === "paired" ? (
          <div role="status" data-mobile-slot="kicker">
            {gt("已安全验证并保存该主机，将在启动时自动重连。")}
          </div>
        ) : null}
        {status.kind === "error" ? (
          <div role="alert" data-mobile-slot="kicker">
            {status.message}
          </div>
        ) : null}
      </main>
      <MobileQrScannerModal
        open={scannerOpen}
        onClose={() => setScannerOpen(false)}
        onScan={(value) => {
          setScannerOpen(false);
          setLink(value);
          void submit(value);
        }}
      />
    </div>
  );
}
