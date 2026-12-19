import { T, useGT } from "gt-react";
import { useState } from "react";

import lake from "~/assets/paintings/lake.webp";
import { NeighborAvatar } from "~/domains/relations/avatar/NeighborAvatar";
import { FormRow } from "~/ui/form/FormRow";
import { Input } from "~/ui/primitives/input";
import { Textarea } from "~/ui/primitives/textarea";
import { SettingsGroup, SettingsSegmentedRow } from "./fields/SettingsFields";
import {
  ArrowClockwise,
  CaretRight,
  Check,
  GoogleLogo,
  Lock,
  PencilSimple,
  SignOut,
  UploadSimple,
} from "~/ui/icons";
import { Button } from "~/ui/primitives/button";
import { ActivityHeatmap } from "./ActivityHeatmap";
import { ProfileShareDialog } from "./profile-share/ProfileShareDialog";
import type { SettingsSurfaceProps } from "./settingsSurfaceProps";
import {
  formatCountValue,
  formatHandle,
  formatTokenCount,
  resolveInitials,
  UNKNOWN_METRIC,
  type ReplyStylePreference,
} from "./settingsTypes";
import "./settings.css";

const ROW_CLS = "flex flex-wrap items-center gap-1.5";
const STATUS_CLS = `${ROW_CLS} text-(length:--ex-text-caption) leading-(--ex-leading-caption) text-(--ex-text-muted)`;

type PersonalSettingsProps = Pick<
  SettingsSurfaceProps,
  | "profile"
  | "defaultEditing"
  | "defaultHeatmapMode"
  | "onUpdateProfile"
  | "onUploadAvatar"
  | "avatarUploading"
  | "avatarError"
  | "onSyncGoogleAvatar"
  | "onSignInGoogle"
  | "onSignOutGoogle"
  | "onConfigureGoogleClient"
  | "googleSignInNotice"
  | "googleSignInPhase"
  | "googleSignInPending"
>;

export function ProfileAvatar({
  profile,
  avatarUploading,
  onUploadAvatar,
}: Pick<PersonalSettingsProps, "profile" | "avatarUploading" | "onUploadAvatar">) {
  const gt = useGT();
  const [failedUrl, setFailedUrl] = useState<string>();
  const signedAccount = profile.googleAccount.signedIn ? profile.googleAccount : undefined;
  const avatarUrl = profile.avatarUrl || signedAccount?.photoUrl;
  return (
    <div
      className={`group/avatar relative mb-2 grid aspect-square place-items-center overflow-hidden rounded-full border-0 bg-(--ex-surface-subtle) ${avatarUploading ? "opacity-72" : ""}`}
      data-slot="personal-avatar-shell"
      data-uploading={avatarUploading ? "" : undefined}
    >
      {avatarUrl && avatarUrl !== failedUrl ? (
        <img
          src={avatarUrl}
          referrerPolicy="no-referrer"
          alt=""
          className="h-full w-full object-cover"
          data-slot="personal-avatar-image"
          onError={() => setFailedUrl(avatarUrl)}
        />
      ) : (
        <span
          className="text-(length:--ex-text-display) font-medium text-(--ex-accent)"
          aria-hidden="true"
          data-slot="personal-avatar-monogram"
        >
          {resolveInitials(profile.displayName || signedAccount?.displayName || "")}
        </span>
      )}
      {onUploadAvatar ? (
        <button
          type="button"
          className="absolute inset-0 grid cursor-pointer place-items-center border-0 text-(--ex-text) opacity-0 transition-opacity duration-(--ex-duration-micro) ease-(--ex-ease-crisp) group-hover/avatar:opacity-100 focus-visible:opacity-100"
          data-slot="personal-avatar-upload"
          aria-label={avatarUploading ? gt("Uploading avatar") : gt("Upload avatar")}
          disabled={avatarUploading}
          onClick={onUploadAvatar}
        >
          <UploadSimple size={18} weight="regular" aria-hidden="true" />
        </button>
      ) : null}
    </div>
  );
}

export function PersonalCenterSection({
  profile,
  defaultHeatmapMode,
  onOpenAccount,
  onOpenUsage,
  usage,
}: PersonalSettingsProps &
  Pick<SettingsSurfaceProps, "usage"> & {
    readonly onOpenAccount?: () => void;
    readonly onOpenUsage?: () => void;
  }) {
  const gt = useGT();
  const handle = formatHandle(profile.handle);
  const [sharing, setSharing] = useState(false);
  const partners = [...(usage?.botDetails ?? [])]
    .filter(([, bot]) => bot.messages !== undefined)
    .sort(([, a], [, b]) => (b.messages ?? 0) - (a.messages ?? 0) || a.name.localeCompare(b.name))
    .slice(0, 5);
  const days = (count: number | null) =>
    count === null ? UNKNOWN_METRIC : gt("{count} d", { count: formatCountValue(count) });
  const metrics = [
    [gt("First record"), profile.stats.joinedAt ?? UNKNOWN_METRIC],
    [gt("Days together"), days(profile.stats.daysTogether)],
    [gt("Current streak"), days(profile.stats.currentStreakDays)],
    [gt("Conversations"), formatCountValue(profile.stats.conversationCount)],
    [
      profile.stats.tokensWindowLabel ?? gt("Tokens (90d)"),
      formatTokenCount(profile.stats.totalTokens),
    ],
  ] as const;

  return (
    <div className="grid min-w-0 wrap-anywhere" data-slot="personal-center">
      <header
        className="grid min-w-0 justify-items-center gap-1 text-center"
        data-slot="personal-hero"
      >
        <img data-slot="personal-landscape" src={lake} alt="" />
        <ProfileAvatar profile={profile} />
        <h1
          className="m-0 max-w-full text-(length:--ex-text-display) leading-(--ex-leading-display) font-medium tracking-(--ex-tracking-display)"
          data-slot="personal-name"
        >
          {profile.displayName.trim() || gt("Personal profile")}
        </h1>
        {handle && (
          <span className={STATUS_CLS} data-slot="personal-subtitle">
            {handle}
          </span>
        )}
        {profile.bio.trim() && (
          <p
            className="mt-2 mb-0 max-w-prose text-(length:--ex-text-ui) leading-(--ex-leading-body) whitespace-pre-wrap text-(--ex-text)"
            data-slot="personal-bio"
          >
            {profile.bio}
          </p>
        )}
        <div className="mt-2 flex flex-wrap justify-center gap-1">
          {onOpenAccount && (
            <Button size="xs" variant="ghost-muted" onClick={onOpenAccount}>
              <PencilSimple size={13} weight="regular" aria-hidden="true" />
              <T>Edit profile</T>
            </Button>
          )}
          <Button size="xs" variant="ghost-muted" onClick={() => setSharing(true)}>
            <UploadSimple size={14} aria-hidden="true" />
            <T>Share profile</T>
          </Button>
        </div>
        {sharing && (
          <ProfileShareDialog
            profile={profile}
            partner={partners[0]?.[1]}
            windowDays={usage?.windowDays}
            onClose={() => setSharing(false)}
          />
        )}
      </header>
      <div className="min-w-0" data-slot="personal-stats-container">
        <dl
          aria-label={gt("Personal summary")}
          className="m-0 grid grid-cols-5 items-stretch border-0 py-3.5 tabular-nums"
          data-slot="personal-stats-strip"
        >
          {metrics.map(([label, value]) => (
            <div
              key={label}
              className="flex min-w-0 flex-col-reverse justify-end gap-1 text-center wrap-anywhere"
              data-slot="personal-stat-item"
            >
              <dt
                className="text-(length:--ex-text-caption) leading-(--ex-leading-caption) text-(--ex-text-muted)"
                data-slot="personal-stat-label"
              >
                {label}
              </dt>
              <dd
                className="m-0 text-(length:--ex-text-ui) leading-(--ex-leading-ui) font-medium text-(--ex-text) tabular-nums"
                data-slot="personal-stat-value"
              >
                {value}
              </dd>
            </div>
          ))}
        </dl>
      </div>

      {profile.activityDays.length === 0 ? (
        <p className={STATUS_CLS} data-slot="personal-activity-unavailable">
          <T>Activity data unavailable</T>
        </p>
      ) : (
        <ActivityHeatmap
          days={profile.activityDays}
          totalLabel={profile.activityTotalLabel}
          defaultMode={defaultHeatmapMode}
        />
      )}
      {partners.length > 0 && (
        <section data-slot="frequent-partners">
          <h2 className="m-0 text-(length:--ex-text-ui) font-medium">
            <T>Often in conversation</T>
          </h2>
          <ul>
            {partners.map(([id, bot]) => (
              <li key={id}>
                <NeighborAvatar name={bot.name} avatar={bot.avatar} size={38} />
                <div className="min-w-0">
                  <div className="truncate">{bot.name}</div>
                  <span>
                    {gt("{count} messages sent", { count: formatCountValue(bot.messages ?? null) })}
                  </span>
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}
      {onOpenUsage && (
        <div className="justify-self-center">
          <Button size="xs" variant="ghost-muted" onClick={onOpenUsage}>
            <T>View usage</T>
            <CaretRight size={12} aria-hidden="true" />
          </Button>
        </div>
      )}
    </div>
  );
}

export function AccountSettingsSection({
  profile,
  defaultEditing = true,
  avatarUploading,
  avatarError,
  ...actions
}: PersonalSettingsProps) {
  const gt = useGT();
  const canEdit = Boolean(actions.onUpdateProfile || actions.onUploadAvatar);
  const [editing, setEditing] = useState(defaultEditing && canEdit);
  const update = editing ? actions.onUpdateProfile : undefined;
  const account = profile.googleAccount;
  const email = account.signedIn ? account.email : undefined;
  const handle = formatHandle(profile.handle);
  const googlePhase = actions.googleSignInPhase ?? "idle";

  const replyStyles: Record<ReplyStylePreference, string> = {
    concise: gt("Concise"),
    balanced: gt("Balanced"),
    detailed: gt("Detailed"),
  };
  const renderStatus = (phase: string, role: "status" | "alert", text: React.ReactNode) => (
    <span
      className={STATUS_CLS}
      data-google-sign-in={phase}
      data-slot="personal-account-status"
      role={role}
    >
      {text}
    </span>
  );

  return (
    <div
      className="grid min-w-0 gap-6 wrap-anywhere"
      data-slot="account-settings"
      data-editing={editing ? "" : undefined}
    >
      <div className={ROW_CLS} data-slot="personal-action-bar">
        {!account.signedIn ? (
          <div className={STATUS_CLS} data-slot="personal-google-sign-in">
            {account.linkState === "profile_only" ? (
              <T>Saved Google profile only. Sign in to link it to this local account.</T>
            ) : account.linkState === "unlinked" ? (
              <T>Google is not linked to this local account.</T>
            ) : null}
            <Button
              size="xs"
              variant="secondary"
              disabled={
                !actions.onSignInGoogle || googlePhase === "loading" || actions.googleSignInPending
              }
              onClick={actions.onSignInGoogle}
            >
              <GoogleLogo size={14} weight="regular" aria-hidden="true" />
              {googlePhase === "configure" ? (
                <T>Set up Google sign-in</T>
              ) : googlePhase === "error" ? (
                <T>Retry Google sign-in</T>
              ) : (
                <T>Sign in with Google</T>
              )}
            </Button>
            {actions.googleSignInPending
              ? renderStatus("waiting", "status", <T>Waiting for Google sign-in…</T>)
              : null}
            {actions.googleSignInNotice
              ? renderStatus(
                  googlePhase,
                  googlePhase === "error" ? "alert" : "status",
                  actions.googleSignInNotice,
                )
              : null}
            {actions.onConfigureGoogleClient &&
            googlePhase !== "configure" &&
            googlePhase !== "loading" &&
            !actions.googleSignInPending ? (
              <details data-slot="personal-google-advanced">
                <summary>
                  <T>Advanced</T>
                </summary>
                <Button size="xs" variant="ghost-muted" onClick={actions.onConfigureGoogleClient}>
                  <T>Google client ID</T>
                </Button>
              </details>
            ) : null}
          </div>
        ) : (
          <div className={ROW_CLS} data-slot="personal-google-group">
            <span className={STATUS_CLS} data-slot="personal-account-status">
              <GoogleLogo size={14} weight="regular" aria-hidden="true" />
              <T>Signed in with Google</T>
              {account.linkState === "linked" ? (
                <T>Linked to this local account</T>
              ) : account.linkState ? (
                <T>Not linked to this local account</T>
              ) : (
                <T>Link status unknown</T>
              )}
            </span>
            <div className={ROW_CLS} data-slot="personal-account-actions">
              {account.photoUrl &&
              account.photoUrl !== profile.avatarUrl &&
              actions.onSyncGoogleAvatar ? (
                <Button size="xs" variant="ghost-muted" onClick={actions.onSyncGoogleAvatar}>
                  <ArrowClockwise size={13} weight="regular" aria-hidden="true" />
                  <T>Sync Google photo</T>
                </Button>
              ) : null}
              {actions.onSignOutGoogle ? (
                <Button size="xs" variant="ghost-muted" onClick={actions.onSignOutGoogle}>
                  <SignOut size={13} weight="regular" aria-hidden="true" />
                  {account.linkState === "linked" ? <T>Sign out and unlink</T> : <T>Sign out</T>}
                </Button>
              ) : null}
            </div>
          </div>
        )}
        <div
          className="ms-auto flex flex-wrap items-center gap-3"
          data-slot="personal-action-trailing"
        >
          <span className={STATUS_CLS} data-slot="personal-account-status">
            <Lock size={13} weight="regular" aria-hidden="true" />
            <T>Local only</T>
          </span>
          <Button
            size="xs"
            variant={editing ? "secondary" : "ghost-muted"}
            disabled={!canEdit}
            aria-pressed={editing}
            onClick={() => setEditing(!editing)}
          >
            {editing ? (
              <Check size={13} weight="regular" aria-hidden="true" />
            ) : (
              <PencilSimple size={13} weight="regular" aria-hidden="true" />
            )}
            {editing ? <T>Done</T> : <T>Edit</T>}
          </Button>
        </div>
      </div>

      <header className="flex flex-wrap items-center gap-5" data-slot="account-identity">
        <ProfileAvatar
          profile={profile}
          avatarUploading={avatarUploading}
          {...(editing && actions.onUploadAvatar ? { onUploadAvatar: actions.onUploadAvatar } : {})}
        />
        {avatarUploading ? (
          <span
            className="text-(length:--ex-text-caption) leading-(--ex-leading-caption) text-(--ex-text-muted)"
            data-slot="personal-avatar-feedback"
            role="status"
          >
            <T>Updating avatar…</T>
          </span>
        ) : avatarError ? (
          <span
            className="text-(length:--ex-text-caption) leading-(--ex-leading-caption) text-(--ex-error)"
            data-slot="personal-avatar-error"
            role="alert"
          >
            {avatarError}
          </span>
        ) : null}
        <div className="grid min-w-0 flex-1 gap-3">
          <label className="grid min-w-0 gap-1.5">
            <T>Display name</T>
            {update ? (
              <Input
                size="sm"
                aria-label={gt("Display name")}
                value={profile.displayName}
                placeholder={gt("Personal profile")}
                onChange={(event) => update({ displayName: event.currentTarget.value })}
              />
            ) : (
              <span>{profile.displayName}</span>
            )}
          </label>
          <label className="grid min-w-0 gap-1.5">
            <T>Handle</T>
            {update ? (
              <Input
                size="sm"
                aria-label={gt("Handle")}
                value={profile.handle}
                placeholder={gt("@handle")}
                onChange={(event) => update({ handle: event.currentTarget.value })}
              />
            ) : (
              <span>{handle || UNKNOWN_METRIC}</span>
            )}
          </label>
          {email && <span className={STATUS_CLS}>{email}</span>}
        </div>
      </header>
      <section className="grid min-w-0 gap-3" aria-label={gt("About me")}>
        <h2 className="m-0 text-(length:--ex-text-ui) font-medium">
          <T>About me</T>
        </h2>
        {update ? (
          <Textarea
            size="sm"
            rows={3}
            aria-label={gt("Bio")}
            value={profile.bio}
            placeholder={gt("Short introduction")}
            onChange={(event) => update({ bio: event.currentTarget.value })}
          />
        ) : (
          <p className="m-0 whitespace-pre-wrap">{profile.bio || UNKNOWN_METRIC}</p>
        )}
      </section>
      <SettingsGroup title={<T>Communication preferences</T>}>
        <FormRow
          label={gt("Preferred language")}
          control={
            update ? (
              <Input
                size="sm"
                aria-label={gt("Preferred language")}
                value={profile.preferences.language}
                placeholder={gt("Add")}
                onChange={(event) =>
                  update({ preferences: { language: event.currentTarget.value } })
                }
              />
            ) : (
              profile.preferences.language || UNKNOWN_METRIC
            )
          }
        />
        <SettingsSegmentedRow<ReplyStylePreference>
          label={gt("Reply style")}
          value={profile.preferences.replyStyle}
          items={[
            ["concise", replyStyles.concise],
            ["balanced", replyStyles.balanced],
            ["detailed", replyStyles.detailed],
          ]}
          disabled={!update}
          onValueChange={(replyStyle) => update?.({ preferences: { replyStyle } })}
        />
        <FormRow
          label={gt("Working hours")}
          control={
            update ? (
              <Input
                size="sm"
                aria-label={gt("Working hours")}
                value={profile.preferences.workingHours}
                placeholder={gt("Add")}
                onChange={(event) =>
                  update({ preferences: { workingHours: event.currentTarget.value } })
                }
              />
            ) : (
              profile.preferences.workingHours || UNKNOWN_METRIC
            )
          }
        />
      </SettingsGroup>
    </div>
  );
}
