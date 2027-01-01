import { T, useGT } from "gt-react";
import { useState, useSyncExternalStore } from "react";

import lake from "~/assets/paintings/lake.webp";
import { NeighborAvatar } from "~/domains/relations/avatar/NeighborAvatar";
import { getI18nSnapshot, subscribeI18n } from "~/i18n/runtime";
import { CaretRight, Check, Lock, PencilSimple, UploadSimple } from "~/ui/icons";
import { Button } from "~/ui/primitives/button";
import { ActivityHeatmap } from "./ActivityHeatmap";
import { ProfileShareDialog } from "./profile-share/ProfileShareDialog";
import { UserAvatar } from "./profile/UserAvatar";
import { UserProfileEditor } from "./profile/UserProfileEditor";
import type { SettingsSurfaceProps } from "./settingsSurfaceProps";
import { formatCountValue, formatHandle, formatTokenCount, UNKNOWN_METRIC } from "./settingsTypes";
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
>;

export function ProfileAvatar({
  profile,
  avatarUploading,
  onUploadAvatar,
}: Pick<PersonalSettingsProps, "profile" | "avatarUploading" | "onUploadAvatar">) {
  return (
    <UserAvatar
      avatar={profile.avatarUrl}
      displayName={profile.displayName}
      className="mb-2"
      uploading={avatarUploading}
      onUploadAvatar={onUploadAvatar}
    />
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
  profileLoaded = true,
  profileError,
  onRetryProfile,
  ...actions
}: PersonalSettingsProps & {
  readonly profileLoaded?: boolean | undefined;
  readonly profileError?: string | undefined;
  readonly onRetryProfile?: (() => void) | undefined;
}) {
  const { locale } = useSyncExternalStore(subscribeI18n, getI18nSnapshot, getI18nSnapshot);
  const canEdit = Boolean(actions.onUpdateProfile || actions.onUploadAvatar);
  const [editing, setEditing] = useState(defaultEditing && canEdit);

  return (
    <div
      className="grid min-w-0 gap-6 wrap-anywhere"
      data-slot="account-settings"
      data-editing={editing ? "" : undefined}
    >
      <div className={ROW_CLS} data-slot="personal-action-bar">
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

      <UserProfileEditor
        mode="account"
        value={profile}
        locale={locale.startsWith("zh") ? "zh" : "en"}
        editable={editing && profileLoaded}
        avatarUploading={avatarUploading}
        avatarError={avatarError}
        onChange={actions.onUpdateProfile}
        onUploadAvatar={actions.onUploadAvatar}
      />
      {!profileLoaded && !profileError ? (
        <div role="status">
          <T>Loading…</T>
        </div>
      ) : null}
      {profileError ? (
        <div role="alert">
          {profileError}
          {onRetryProfile ? (
            <Button type="button" variant="ghost-muted" onClick={onRetryProfile}>
              <T>Retry</T>
            </Button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
