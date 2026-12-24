import { useState } from "react";
import { ArrowLeft } from "@phosphor-icons/react";
import { useGT } from "gt-react";

import { describeMobilePairingHost } from "../mobilePairing";

/**
 * 设备与连接 pairing screen. A deep link only fills in the link; pairing via
 * connectPairing starts when the user taps 连接. Layout follows R10 settings.
 */
export function MobileConnectionPairingScreen({
  onBack,
  onSubmitPairingLink,
  initialLink = "",
}: {
  readonly onBack: () => void;
  readonly onSubmitPairingLink: (link: string) => Promise<string | null>;
  readonly initialLink?: string | undefined;
}) {
  const gt = useGT();
  const [link, setLink] = useState(initialLink);
  const [appliedInitialLink, setAppliedInitialLink] = useState(initialLink);
  if (initialLink !== appliedInitialLink) {
    // A new deep link replaces the draft while this screen stays mounted.
    setAppliedInitialLink(initialLink);
    setLink(initialLink);
  }
  const [status, setStatus] = useState<
    | { readonly kind: "idle" }
    | { readonly kind: "pairing" }
    | { readonly kind: "paired" }
    | { readonly kind: "error"; readonly message: string }
  >({ kind: "idle" });
  const host = describeMobilePairingHost(link);

  const submit = async () => {
    setStatus({ kind: "pairing" });
    const error = await onSubmitPairingLink(link);
    setStatus(error === null ? { kind: "paired" } : { kind: "error", message: error });
  };

  return (
    <div data-mobile-slot="screen" data-stage="desk-wash">
      <header
        style={{
          height: 54,
          padding: "0 14px",
          display: "grid",
          gridTemplateColumns: "48px 1fr 48px",
          alignItems: "center",
          flexShrink: 0,
        }}
      >
        <button
          type="button"
          data-mobile-slot="glass-circle-btn"
          aria-label={gt("返回")}
          onClick={onBack}
        >
          <span data-mobile-slot="glass-circle-inner" data-slot="glass-icon-circle">
            <ArrowLeft size={18} />
          </span>
        </button>
        <div
          style={{
            textAlign: "center",
            fontSize: "calc(var(--ex-text-title) + 1px)",
            fontWeight: 600,
            color: "var(--ex-text)",
          }}
        >
          {gt("设备与连接")}
        </div>
        <span />
      </header>

      <main
        data-mobile-slot="linen-stage"
        style={{
          flex: 1,
          minHeight: 0,
          overflowY: "auto",
          margin: "2px 8px 0 8px",
          borderRadius: "26px 26px 0 0",
          padding: "18px 16px max(env(safe-area-inset-bottom, 0px), 24px) 16px",
          display: "flex",
          flexDirection: "column",
          gap: 18,
        }}
      >
        <section aria-label={gt("配对链接")}>
          <div data-mobile-slot="kicker" style={{ padding: "0 4px 8px 4px" }}>
            {gt("配对链接")}
          </div>
          <div
            data-mobile-slot="paper-card"
            style={{ padding: "12px 14px", display: "flex", flexDirection: "column", gap: 10 }}
          >
            <textarea
              aria-label={gt("配对链接")}
              placeholder={gt("粘贴配对链接")}
              value={link}
              rows={3}
              onChange={(event) => setLink(event.target.value)}
              style={{
                width: "100%",
                resize: "none",
                border: "none",
                outline: "none",
                background: "transparent",
                color: "var(--ex-text)",
                fontFamily: "var(--ex-font-mono)",
                fontSize: "var(--ex-text-caption)",
              }}
            />
            {host !== null ? (
              <div data-mobile-slot="meta" data-pairing-host={host}>
                {gt("主机：{host}", { host })}
              </div>
            ) : null}
            <button
              type="button"
              disabled={status.kind === "pairing" || link.trim().length === 0}
              onClick={() => void submit()}
              style={{
                alignSelf: "flex-end",
                minHeight: 36,
                padding: "0 16px",
                borderRadius: 999,
                border: "none",
                background: "var(--ex-accent)",
                color: "#fff",
                fontSize: "var(--ex-text-ui)",
                fontWeight: 600,
              }}
            >
              {status.kind === "pairing" ? gt("连接中") : gt("连接")}
            </button>
          </div>
        </section>
        {status.kind === "paired" ? (
          <div role="status" data-mobile-slot="kicker">
            {gt("已保存该主机，将在启动时自动重连。")}
          </div>
        ) : null}
        {status.kind === "error" ? (
          <div role="alert" data-mobile-slot="kicker">
            {status.message}
          </div>
        ) : null}
      </main>
    </div>
  );
}
