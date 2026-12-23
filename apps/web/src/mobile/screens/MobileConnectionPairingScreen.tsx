import { useState } from "react";
import { ArrowLeft } from "@phosphor-icons/react";
import { useGT } from "gt-react";

/**
 * Paste an existing pairing link (exodus://pair?pairingUrl=... or the pairing URL itself)
 * and connect through the existing connectPairing path. Shown from 设备与连接 in the
 * packaged Android shell, which has no primary host of its own.
 */
export function MobileConnectionPairingScreen({
  onBack,
  onSubmitPairingLink,
}: {
  readonly onBack: () => void;
  readonly onSubmitPairingLink: (link: string) => Promise<string | null>;
}) {
  const gt = useGT();
  const [link, setLink] = useState("");
  const [status, setStatus] = useState<
    | { readonly kind: "idle" }
    | { readonly kind: "pairing" }
    | { readonly kind: "paired" }
    | { readonly kind: "error"; readonly message: string }
  >({ kind: "idle" });

  const submit = async () => {
    setStatus({ kind: "pairing" });
    const error = await onSubmitPairingLink(link);
    setStatus(error === null ? { kind: "paired" } : { kind: "error", message: error });
  };

  return (
    <div data-mobile-slot="screen" data-stage="desk-wash">
      <header data-mobile-slot="top-bar">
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
        <div data-mobile-slot="screen-title">{gt("设备与连接")}</div>
        <span style={{ width: 38 }} />
      </header>
      <main
        data-mobile-slot="screen-body"
        style={{ padding: "8px 16px", display: "flex", flexDirection: "column", gap: 12 }}
      >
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
