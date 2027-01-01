import { Check } from "@phosphor-icons/react";
import { AnimatePresence, motion } from "motion/react";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { useGT } from "gt-react";

import { NeighborAvatar } from "~/domains/relations/avatar/NeighborAvatar";
import { ExodusWordmark } from "~/ui/brand/ExodusWordmark";
import {
  CRISP_TRANSITION,
  INSTANT_TRANSITION,
  useExodusReducedMotion,
} from "~/ui/motion/motionTokens";
import { MobileQrScannerModal } from "../components/MobileQrScannerModal";
import { describeMobilePairingHost } from "../mobilePairing";
import type { MobileBotSummary } from "../mobileState";

type OnboardingPhase =
  | { readonly kind: "idle" }
  | { readonly kind: "connecting"; readonly hostLabel: string | null }
  | { readonly kind: "paired"; readonly hostLabel: string }
  | { readonly kind: "error"; readonly message: string; readonly lastLink: string };

export function MobileOnboardingPairingScreen({
  initialLink = "",
  bots,
  workspaceName,
  onSubmitPairingLink,
  onComplete,
}: {
  readonly initialLink?: string | undefined;
  readonly bots: ReadonlyArray<Pick<MobileBotSummary, "id" | "name" | "avatar">>;
  readonly workspaceName: string;
  readonly onSubmitPairingLink: (link: string) => Promise<string | null>;
  readonly onComplete: () => void;
}) {
  const gt = useGT();
  const reduced = useExodusReducedMotion();
  const [phase, setPhase] = useState<OnboardingPhase>({ kind: "idle" });
  const [pasteToggled, setPasteToggled] = useState(false);
  const [linkDraft, setLinkDraft] = useState<string | null>(null);
  const [appliedInitialLink, setAppliedInitialLink] = useState(initialLink);
  if (initialLink !== appliedInitialLink) {
    setAppliedInitialLink(initialLink);
    setLinkDraft(null);
  }
  const [scannerOpen, setScannerOpen] = useState(false);
  const [timerRevealed, setTimerRevealed] = useState(reduced);
  const requestSeqRef = useRef(0);
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- invalidates only presentation callbacks when this screen unmounts; it cannot undo host registration.
  useEffect(
    () => () => {
      requestSeqRef.current += 1;
    },
    [],
  );

  const hasInitialLink = initialLink.trim().length > 0;
  const link = linkDraft ?? initialLink;
  const pasteOpen = pasteToggled || hasInitialLink;
  const revealed = timerRevealed || hasInitialLink;

  // Smooth wordmark settle from center upward to reveal onboarding controls.
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- brief entrance reveal timer on first launch
  useEffect(() => {
    if (revealed) return;
    const timer = window.setTimeout(() => setTimerRevealed(true), 240);
    return () => window.clearTimeout(timer);
  }, [revealed]);

  const completePairing = useEffectEvent(onComplete);

  // Auto-enter workspace briefly after pairing completes.
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- short post-pairing confirmation delay before entering workspace
  useEffect(() => {
    if (phase.kind !== "paired") return;
    const timer = window.setTimeout(
      () => {
        completePairing();
      },
      reduced ? 200 : 1100,
    );
    return () => window.clearTimeout(timer);
  }, [phase.kind, reduced]);

  const previewHost = describeMobilePairingHost(link);

  const submitPairing = async (candidate?: string) => {
    const target = (candidate ?? link).trim();
    if (target.length === 0 || phase.kind === "connecting") return;
    const seq = requestSeqRef.current + 1;
    requestSeqRef.current = seq;
    const hostLabel = describeMobilePairingHost(target);
    setPhase({ kind: "connecting", hostLabel });
    const error = await onSubmitPairingLink(target).catch(() =>
      gt("Pairing result is unconfirmed. Check saved hosts before retrying."),
    );
    if (requestSeqRef.current !== seq) return;
    if (error !== null) {
      setPhase({ kind: "error", message: error, lastLink: target });
      return;
    }
    setPhase({
      kind: "paired",
      hostLabel: hostLabel ?? workspaceName,
    });
  };

  const companionAvatars = bots.slice(0, 3);

  return (
    <div data-mobile-slot="screen" data-stage="paper" data-mobile-screen="00-onboarding-pairing">
      <main data-mobile-part="onboarding-stage">
        <motion.div
          layout={!reduced}
          data-mobile-part="onboarding-brand"
          initial={reduced ? false : { y: 44, opacity: 0.85 }}
          animate={revealed ? { y: 0, opacity: 1 } : { y: 44, opacity: 0.95 }}
          transition={reduced ? INSTANT_TRANSITION : CRISP_TRANSITION}
        >
          <ExodusWordmark size="display" />
        </motion.div>

        <AnimatePresence mode="wait" initial={false}>
          {phase.kind === "idle" && revealed ? (
            <motion.div
              key="onboarding-idle"
              data-mobile-part="onboarding-body"
              initial={reduced ? { opacity: 0 } : { opacity: 0, y: 12 }}
              animate={{ opacity: 1, y: 0 }}
              exit={reduced ? { opacity: 0 } : { opacity: 0, y: -8 }}
              transition={reduced ? INSTANT_TRANSITION : CRISP_TRANSITION}
            >
              <p data-mobile-part="onboarding-subtitle">{gt("Connect to your host")}</p>

              <button
                type="button"
                data-mobile-part="onboarding-primary-btn"
                onClick={() => setScannerOpen(true)}
              >
                {gt("Scan to pair")}
              </button>

              <button
                type="button"
                data-mobile-part="onboarding-text-btn"
                aria-expanded={pasteOpen}
                onClick={() => setPasteToggled((prev) => !prev)}
              >
                {gt("Paste pairing key")}
              </button>

              <AnimatePresence initial={false}>
                {pasteOpen ? (
                  <motion.div
                    key="onboarding-paste-box"
                    data-mobile-part="onboarding-paste-box"
                    initial={reduced ? { opacity: 0 } : { opacity: 0, y: 8 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={reduced ? { opacity: 0 } : { opacity: 0, y: 6 }}
                    transition={reduced ? INSTANT_TRANSITION : CRISP_TRANSITION}
                  >
                    <textarea
                      aria-label={gt("Pairing key or link")}
                      placeholder={gt("Paste an exodus-pair-v1:... key or pairing link")}
                      value={link}
                      rows={3}
                      data-mobile-part="onboarding-paste-input"
                      onChange={(event) => setLinkDraft(event.target.value)}
                    />
                    {previewHost ? (
                      <div data-mobile-slot="meta" data-mobile-part="onboarding-host-hint">
                        {gt("Target host: {host}", { host: previewHost })}
                      </div>
                    ) : null}
                    <button
                      type="button"
                      data-mobile-part="onboarding-primary-btn"
                      disabled={link.trim().length === 0}
                      onClick={() => void submitPairing()}
                    >
                      {gt("Connect")}
                    </button>
                  </motion.div>
                ) : null}
              </AnimatePresence>
            </motion.div>
          ) : phase.kind === "connecting" ? (
            <motion.div
              key="onboarding-connecting"
              data-mobile-part="onboarding-body"
              initial={reduced ? { opacity: 0 } : { opacity: 0, y: 10 }}
              animate={{ opacity: 1, y: 0 }}
              exit={reduced ? { opacity: 0 } : { opacity: 0, y: -8 }}
              transition={reduced ? INSTANT_TRANSITION : CRISP_TRANSITION}
            >
              <div
                data-mobile-part="onboarding-progress-track"
                role="progressbar"
                aria-label={gt("Connection progress")}
              >
                <div data-mobile-part="onboarding-progress-fill" />
              </div>
              <p role="status" data-mobile-part="onboarding-status-text">
                {phase.hostLabel
                  ? gt("Connecting to {host}…", { host: phase.hostLabel })
                  : gt("Connecting to host…")}
              </p>
              <p data-mobile-slot="meta">
                {gt(
                  "Verifying and saving the host. Please wait for the result; leaving does not undo completed pairing.",
                )}
              </p>
            </motion.div>
          ) : phase.kind === "paired" ? (
            <motion.div
              key="onboarding-paired"
              data-mobile-part="onboarding-body"
              initial={reduced ? { opacity: 0 } : { opacity: 0, scale: 0.96 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0 }}
              transition={reduced ? INSTANT_TRANSITION : CRISP_TRANSITION}
            >
              <div data-mobile-part="onboarding-avatar-row">
                {companionAvatars.length > 0 ? (
                  companionAvatars.map((bot, idx) => (
                    <div
                      key={bot.id}
                      data-mobile-part="onboarding-avatar-item"
                      data-featured={companionAvatars.length === 1 || idx === 1}
                    >
                      <NeighborAvatar
                        name={bot.name}
                        avatar={bot.avatar}
                        variant="headshot"
                        size={companionAvatars.length === 1 || idx === 1 ? 56 : 40}
                        decorative
                      />
                    </div>
                  ))
                ) : (
                  <NeighborAvatar
                    name={phase.hostLabel}
                    avatar={null}
                    variant="headshot"
                    size={56}
                    decorative
                  />
                )}
              </div>

              <div role="status" data-mobile-part="onboarding-done-badge">
                <Check size={15} weight="bold" />
                <span>{gt("Pairing complete")}</span>
              </div>
              <div data-mobile-part="onboarding-host-name">{phase.hostLabel}</div>
              <p data-mobile-part="onboarding-entering">{gt("Entering workspace →")}</p>
            </motion.div>
          ) : phase.kind === "error" ? (
            <motion.div
              key="onboarding-error"
              data-mobile-part="onboarding-body"
              initial={reduced ? { opacity: 0 } : { opacity: 0, y: 10 }}
              animate={{ opacity: 1, y: 0 }}
              exit={reduced ? { opacity: 0 } : { opacity: 0, y: -8 }}
              transition={reduced ? INSTANT_TRANSITION : CRISP_TRANSITION}
            >
              <p role="alert" data-mobile-part="onboarding-error-title">
                {phase.message}
              </p>
              <button
                type="button"
                data-mobile-part="onboarding-primary-btn"
                onClick={() => void submitPairing(phase.lastLink)}
              >
                {gt("Retry")}
              </button>
              <button
                type="button"
                data-mobile-part="onboarding-text-btn"
                onClick={() => setScannerOpen(true)}
              >
                {gt("Scan again")}
              </button>
              <button type="button" data-mobile-part="onboarding-text-btn" onClick={onComplete}>
                {gt("Enter workspace to check connection")}
              </button>
            </motion.div>
          ) : null}
        </AnimatePresence>
      </main>

      <MobileQrScannerModal
        open={scannerOpen}
        onClose={() => setScannerOpen(false)}
        onScan={(value) => {
          setScannerOpen(false);
          setLinkDraft(value);
          void submitPairing(value);
        }}
      />
    </div>
  );
}
