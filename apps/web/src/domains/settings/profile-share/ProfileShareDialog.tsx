import type { BotLook } from "@exodus/contracts/bot";
import { T, useGT } from "gt-react";
import { useRef, useState } from "react";

import { loadActivities, separateHead, usesActivity } from "~/assets/avatars/portraitActions";
import { portraitMedia, resolveBotPortrait } from "~/assets/avatars/portraitMedia";
import { paintPortrait } from "~/assets/avatars/portraitPaint";
import lake from "~/assets/paintings/lake.webp";
import { Copy, DownloadSimple } from "~/ui/icons";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "~/ui/overlays/dialog";
import { Button } from "~/ui/primitives/button";
import { Checkbox } from "~/ui/primitives/checkbox";
import { Input } from "~/ui/primitives/input";
import { drawProfileCard } from "./profileCard";
import { formatCountValue, formatTokenCount, type UserProfileData } from "../settingsTypes";

interface Props {
  profile: UserProfileData;
  partner: { name: string; messages?: number; avatar?: string | null } | undefined;
  windowDays: number | undefined;
  onClose: () => void;
}

// A catalog URL fragment identifies the outfit. Drawing the image alone
// would export the unedited sitter, even when the selected outfit is visible.
async function paintCompanion(look: BotLook) {
  const sheet = usesActivity(look) ? await loadActivities().catch(() => undefined) : undefined;
  const still = new Image();
  still.src = portraitMedia(look, !!sheet && separateHead(look.id)).still;
  await still.decode();
  const face = document.createElement("canvas");
  face.height = face.width = 244;
  paintPortrait(face, still, look, 60, sheet);
  return face;
}

export function ProfileShareDialog({ profile, partner, windowDays, onClose }: Props) {
  const gt = useGT();
  const canvas = useRef<HTMLCanvasElement>(null);
  const [painting, setPainting] = useState<HTMLImageElement | null>(null);
  const [portrait, setPortrait] = useState<HTMLImageElement | null>(null);
  const [partnerPortrait, setPartnerPortrait] = useState<{
    avatar: string;
    image: HTMLCanvasElement | HTMLImageElement | null;
  }>();
  const [title, setTitle] = useState(gt("My days with Exodus"));
  const [feedback, setFeedback] = useState("");
  const [options, setOptions] = useState({
    identity: false,
    activity: true,
    conversations: true,
    tokens: false,
    companion: false,
  });
  const { stats, activityDays, displayName } = profile;
  // Never fetch an account photo or an arbitrary external URL to compose a local export.
  const avatar = profile.avatarUrl?.startsWith("data:image/") ? profile.avatarUrl : null;
  const resolvedPartner = resolveBotPortrait(partner?.avatar, "headshot");
  const partnerAvatar =
    resolvedPartner?.src ?? (partner?.avatar?.startsWith("data:image/") ? partner.avatar : null);
  function loadPartner(image: HTMLImageElement) {
    if (!partnerAvatar) return;
    const avatar = partnerAvatar;
    if (!resolvedPartner?.customized) {
      setPartnerPortrait({ avatar, image });
      return;
    }
    void paintCompanion(resolvedPartner.look).then(
      (face) => {
        if (image.isConnected) setPartnerPortrait({ avatar, image: face });
      },
      () => {
        if (image.isConnected) setPartnerPortrait({ avatar, image });
      },
    );
  }
  const choices = [
    [
      "identity",
      avatar ? gt("Name and avatar") : gt("Display name"),
      !!displayName.trim() || !!avatar,
    ],
    ["activity", gt("Daily activity"), activityDays.length > 0],
    ["conversations", gt("Conversations"), stats.conversationCount !== null],
    ["tokens", gt("Token usage"), stats.totalTokens !== null],
    ["companion", gt("Most frequent companion"), !!partner?.messages && !!windowDays],
  ] as const;
  const days = options.activity ? activityDays : [];
  const metrics = [];
  if (days.length) {
    metrics.push({
      label: gt("Active days"),
      value: formatCountValue(days.filter((d) => d.count > 0).length),
    });
    if (stats.currentStreakDays !== null) {
      metrics.push({
        label: gt("Current streak"),
        value: gt("{count} d", { count: formatCountValue(stats.currentStreakDays) }),
      });
    }
  }
  if (options.conversations && stats.conversationCount !== null) {
    metrics.push({ label: gt("Conversations"), value: formatCountValue(stats.conversationCount) });
  }
  if (options.tokens && stats.totalTokens !== null) {
    metrics.push({
      label: stats.tokensWindowLabel ?? gt("Tokens (90d)"),
      value: formatTokenCount(stats.totalTokens),
    });
  }
  const companion =
    options.companion && partner?.messages && windowDays
      ? {
          label: gt("Most frequent companion · {days}d", { days: String(windowDays) }),
          value: partner.name,
          detail: gt("{count} messages sent", { count: formatCountValue(partner.messages) }),
          portrait: partnerPortrait?.avatar === partnerAvatar ? partnerPortrait.image : null,
        }
      : null;
  const card = {
    title: title.trim() || gt("My conversations"),
    name: options.identity ? displayName.trim() : "",
    portrait: options.identity && avatar && portrait?.src === avatar ? portrait : null,
    days,
    total: formatCountValue(days.reduce((sum, d) => sum + d.count, 0)),
    totalLabel: gt("Messages sent"),
    metrics,
    companion,
  };
  const loadingPartner =
    !!companion && !!partnerAvatar && partnerPortrait?.avatar !== partnerAvatar;
  const summary = [
    card.title,
    card.name,
    days.length ? card.totalLabel + " " + card.total : "",
    ...metrics.map((m) => m.label + " " + m.value),
    companion && [companion.label, companion.value, companion.detail].join(" "),
  ]
    .filter(Boolean)
    .join(" · ");

  async function output(copy: boolean) {
    const source = canvas.current;
    if (!source) return;
    try {
      const png = new Promise<Blob>((resolve, reject) =>
        source.toBlob((blob) => (blob ? resolve(blob) : reject(new Error("PNG"))), "image/png"),
      );
      if (copy) {
        await navigator.clipboard.write([new ClipboardItem({ "image/png": png })]);
        setFeedback(gt("Image copied"));
      } else {
        const url = URL.createObjectURL(await png);
        const link = document.createElement("a");
        link.href = url;
        link.download = "exodus.png";
        link.click();
        window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
      }
    } catch {
      setFeedback(copy ? gt("Could not copy. Try saving the image.") : gt("Could not save image."));
    }
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogPopup className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>
            <T>Share profile</T>
          </DialogTitle>
          <DialogDescription>
            <T>Only the preview is saved. Nothing is posted online.</T>
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <div className="grid min-w-0 items-start gap-5 sm:grid-cols-[minmax(0,1.55fr)_minmax(0,1fr)]">
            <img hidden src={lake} alt="" onLoad={(e) => setPainting(e.currentTarget)} />
            {options.identity && avatar && (
              <img
                key={avatar}
                hidden
                src={avatar}
                alt=""
                onLoad={(e) => setPortrait(e.currentTarget)}
              />
            )}
            {companion && partnerAvatar && (
              <img
                key={partnerAvatar}
                hidden
                src={partnerAvatar}
                alt=""
                onLoad={(e) => loadPartner(e.currentTarget)}
                onError={() => setPartnerPortrait({ avatar: partnerAvatar, image: null })}
              />
            )}
            <canvas
              role="img"
              aria-label={summary}
              className="mx-auto w-full max-w-[360px] rounded-2xl shadow-(--ex-shadow-raised)"
              ref={(element) => {
                canvas.current = element;
                if (element) drawProfileCard(element, painting, card);
              }}
            />
            <div className="grid gap-3 text-(length:--ex-text-ui)">
              <label className="grid gap-2">
                <T>Card title</T>
                <Input
                  value={title}
                  maxLength={40}
                  onChange={(e) => {
                    setTitle(e.target.value);
                    setFeedback("");
                  }}
                />
              </label>
              {choices.map(
                ([key, label, available]) =>
                  available && (
                    <label key={key} className="flex min-h-8 cursor-pointer items-center gap-2">
                      <Checkbox
                        checked={options[key]}
                        onCheckedChange={(checked) => {
                          setOptions({ ...options, [key]: checked });
                          setFeedback("");
                        }}
                      />
                      {label}
                    </label>
                  ),
              )}
              <span role="status" className="text-(--ex-text-muted)">
                {feedback}
              </span>
            </div>
          </div>
        </DialogPanel>
        <DialogFooter>
          {typeof ClipboardItem !== "undefined" &&
            typeof navigator.clipboard?.write === "function" && (
              <Button
                disabled={loadingPartner}
                variant="ghost-muted"
                onClick={() => void output(true)}
              >
                <Copy size={16} aria-hidden="true" />
                <T>Copy image</T>
              </Button>
            )}
          <Button disabled={loadingPartner} onClick={() => void output(false)}>
            <DownloadSimple size={16} aria-hidden="true" />
            <T>Save image</T>
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
