import { ArrowLeft } from "@phosphor-icons/react";
import { useState } from "react";
import { useGT } from "gt-react";

import { describeMobilePairingHost } from "../mobilePairing";
import type { MobileWorkspaceViewData } from "../mobileState";
import type { EnvironmentId } from "@exodus/contracts/protocol/identity";
import { Button } from "~/ui/primitives/button";

/**
 * 设备与连接 pairing screen. A deep link only fills in the link; pairing via
 * connectPairing starts when the user taps 连接.
 */
export function MobileConnectionPairingScreen({
  onBack,
  onSubmitPairingLink,
  initialLink = "",
  environments,
  selectedEnvironmentId,
  onSelectEnvironment,
}: {
  readonly onBack: () => void;
  readonly onSubmitPairingLink: (link: string) => Promise<string | null>;
  readonly initialLink?: string | undefined;
  readonly environments?: MobileWorkspaceViewData["environments"];
  readonly selectedEnvironmentId?: EnvironmentId | null | undefined;
  readonly onSelectEnvironment?: ((environmentId: EnvironmentId) => void) | undefined;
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
      <header data-mobile-part="header">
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
        <div data-mobile-part="header-title">{gt("设备与连接")}</div>
        <span />
      </header>

      <main data-mobile-slot="linen-stage" data-mobile-part="stage-sheet-scroll">
        {environments && environments.length > 0 && onSelectEnvironment ? (
          <section aria-label={gt("已保存的主机")}>
            {environments.map((entry) => (
              <Button
                key={entry.environmentId}
                variant="outline"
                aria-pressed={entry.environmentId === selectedEnvironmentId}
                onClick={() => onSelectEnvironment(entry.environmentId)}
              >
                {entry.label} · {entry.connected ? gt("在线") : gt("离线")}
              </Button>
            ))}
          </section>
        ) : null}
        <section aria-label={gt("配对链接")}>
          <div data-mobile-slot="kicker" data-mobile-part="kicker-pad-md">
            {gt("配对链接")}
          </div>
          <div data-mobile-slot="paper-card" data-mobile-part="pairing-card">
            <textarea
              aria-label={gt("配对链接")}
              placeholder={gt("粘贴配对链接")}
              value={link}
              rows={3}
              data-mobile-part="pairing-textarea"
              onChange={(event) => setLink(event.target.value)}
            />
            {host !== null ? (
              <div data-mobile-slot="meta" data-pairing-host={host}>
                {gt("主机：{host}", { host })}
              </div>
            ) : null}
            <button
              type="button"
              disabled={status.kind === "pairing" || link.trim().length === 0}
              data-mobile-part="pairing-submit"
              onClick={() => void submit()}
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
