import { T, useGT } from "gt-react";
import { useState } from "react";

import { AutosaveStatus, type AutosaveState } from "~/ui/form/AutosaveStatus";
import {
  ArrowClockwise,
  Check,
  GoogleLogo,
  Lock,
  PencilSimple,
  SignOut,
  UploadSimple,
} from "~/ui/icons";
import { Button } from "~/ui/primitives/button";
import { ActivityHeatmap } from "./ActivityHeatmap";
import {
  formatCountValue,
  formatHandle,
  formatTokenCount,
  resolveInitials,
  UNKNOWN_METRIC,
  type ActivityHeatmapMode,
  type ReplyStylePreference,
  type UserProfileData,
  type UserProfilePatch,
} from "./settingsTypes";
import "./personalCenter.css";

export interface PersonalCenterSectionProps {
  readonly profile: UserProfileData;
  readonly autosaveStatus?: AutosaveState;
  readonly autosaveError?: string;
  readonly defaultEditing?: boolean;
  readonly defaultHeatmapMode?: ActivityHeatmapMode;
  readonly onUpdateProfile?: ((patch: UserProfilePatch) => void) | undefined;
  readonly onUploadAvatar?: (() => void) | undefined;
  readonly avatarUploading?: boolean | undefined;
  readonly avatarError?: string | null | undefined;
  readonly onSyncGoogleAvatar?: (() => void) | undefined;
  readonly onSignInGoogle?: (() => void) | undefined;
  readonly onSignOutGoogle?: (() => void) | undefined;
  readonly onConfigureGoogleClient?: (() => void) | undefined;
  readonly googleSignInNotice?: string | null | undefined;
  readonly googleSignInPhase?:
    | "idle"
    | "loading"
    | "unavailable"
    | "waiting"
    | "cancelled"
    | "error"
    | undefined;
  readonly googleSignInPending?: boolean | undefined;
}

type ProfileActions = Pick<
  PersonalCenterSectionProps,
  | "onSignInGoogle"
  | "onSignOutGoogle"
  | "onSyncGoogleAvatar"
  | "onUploadAvatar"
  | "onUpdateProfile"
  | "onConfigureGoogleClient"
  | "googleSignInNotice"
  | "googleSignInPhase"
  | "googleSignInPending"
>;

function AccountActions({
  profile,
  onSignInGoogle,
  onSignOutGoogle,
  onSyncGoogleAvatar,
  onConfigureGoogleClient,
  googleSignInNotice,
  googleSignInPhase = "idle",
  googleSignInPending,
}: Pick<PersonalCenterSectionProps, "profile"> & ProfileActions) {
  const account = profile.googleAccount;
  if (!account.signedIn) {
    return (
      <div data-slot="personal-google-sign-in">
        <Button size="xs" variant="secondary" disabled={!onSignInGoogle} onClick={onSignInGoogle}>
          <GoogleLogo size={14} weight="regular" aria-hidden="true" />
          <T>Sign in with Google</T>
        </Button>
        {googleSignInPending ? (
          <span data-google-sign-in="waiting" data-slot="personal-account-status" role="status">
            <T>Waiting for Google sign-in…</T>
          </span>
        ) : null}
        {googleSignInNotice ? (
          <span
            data-google-sign-in={googleSignInPhase}
            data-slot="personal-account-status"
            role={googleSignInPhase === "error" ? "alert" : "status"}
          >
            {googleSignInNotice}
          </span>
        ) : null}
        {onConfigureGoogleClient ? (
          <details data-slot="personal-google-advanced">
            <summary>
              <T>Advanced</T>
            </summary>
            <Button size="xs" variant="ghost-muted" onClick={onConfigureGoogleClient}>
              <T>Google client ID</T>
            </Button>
          </details>
        ) : null}
      </div>
    );
  }
  return (
    <div data-slot="personal-google-group">
      <span data-slot="personal-account-status">
        <GoogleLogo size={14} weight="regular" aria-hidden="true" />
        <T>Signed in with Google</T>
      </span>
      <div data-slot="personal-account-actions">
        {account.photoUrl && account.photoUrl !== profile.avatarUrl && onSyncGoogleAvatar ? (
          <Button size="xs" variant="ghost-muted" onClick={onSyncGoogleAvatar}>
            <ArrowClockwise size={13} weight="regular" aria-hidden="true" />
            <T>Sync Google photo</T>
          </Button>
        ) : null}
        {onSignOutGoogle ? (
          <Button size="xs" variant="ghost-muted" onClick={onSignOutGoogle}>
            <SignOut size={13} weight="regular" aria-hidden="true" />
            <T>Sign out</T>
          </Button>
        ) : null}
      </div>
    </div>
  );
}

function ProfileAvatar({
  profile,
  onUploadAvatar,
  avatarUploading,
}: Pick<PersonalCenterSectionProps, "profile" | "onUploadAvatar" | "avatarUploading">) {
  const gt = useGT();
  const account = profile.googleAccount.signedIn ? profile.googleAccount : undefined;
  const url = profile.avatarUrl || account?.photoUrl;
  const [failedUrl, setFailedUrl] = useState<string>();
  return (
    <div data-slot="personal-avatar-shell" data-uploading={avatarUploading ? "" : undefined}>
      {url && url !== failedUrl ? (
        <img src={url} alt="" data-slot="personal-avatar-image" onError={() => setFailedUrl(url)} />
      ) : (
        <span aria-hidden="true" data-slot="personal-avatar-monogram">
          {resolveInitials(profile.displayName || account?.displayName || "")}
        </span>
      )}
      {onUploadAvatar ? (
        <button
          type="button"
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

// The text measures the field in both modes, including wrapped lines and IME input.
function InlineField({
  label,
  value,
  display = value,
  placeholder,
  onChange,
  multiline = false,
}: {
  label: string;
  value: string;
  display?: string;
  placeholder?: string;
  onChange?: ((value: string) => void) | undefined;
  multiline?: boolean;
}) {
  const fieldProps = {
    "aria-label": label,
    value,
    placeholder,
    "data-slot": "personal-field-control",
    onChange: (event: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) =>
      onChange?.(event.currentTarget.value),
  };
  return (
    <span data-slot="personal-field" data-editable={onChange ? "" : undefined}>
      <span data-slot="personal-field-text" aria-hidden={onChange ? true : undefined}>
        {display || placeholder}
        {multiline ? "\u200b" : ""}
      </span>
      {onChange && (multiline ? <textarea {...fieldProps} rows={1} /> : <input {...fieldProps} />)}
    </span>
  );
}

function ProfileHero({
  profile,
  onUpdateProfile,
  onUploadAvatar,
  avatarUploading,
  avatarError,
}: Pick<
  PersonalCenterSectionProps,
  "profile" | "onUpdateProfile" | "onUploadAvatar" | "avatarUploading" | "avatarError"
>) {
  const gt = useGT();
  const email = profile.googleAccount.signedIn && profile.googleAccount.email;
  const handle = formatHandle(profile.handle);
  return (
    <header data-slot="personal-hero">
      <ProfileAvatar
        profile={profile}
        onUploadAvatar={onUploadAvatar}
        avatarUploading={avatarUploading}
      />
      {avatarUploading ? (
        <span data-slot="personal-avatar-feedback" role="status">
          <T>Updating avatar…</T>
        </span>
      ) : avatarError ? (
        <span data-slot="personal-avatar-error" role="alert">
          {avatarError}
        </span>
      ) : null}
      <h1 data-slot="personal-name">
        <InlineField
          label={gt("Display name")}
          value={profile.displayName}
          placeholder={gt("Personal profile")}
          onChange={onUpdateProfile && ((displayName) => onUpdateProfile({ displayName }))}
        />
      </h1>
      <div data-slot="personal-subtitle">
        {(handle || onUpdateProfile) && (
          <InlineField
            label={gt("Handle")}
            value={profile.handle}
            display={handle}
            placeholder={gt("@handle")}
            onChange={onUpdateProfile && ((value) => onUpdateProfile({ handle: value }))}
          />
        )}
        {email && (
          <span>
            {(handle || onUpdateProfile) && " · "}
            {email}
          </span>
        )}
      </div>
    </header>
  );
}

function ProfileStats({ stats }: Pick<UserProfileData, "stats">) {
  const gt = useGT();
  const days = (count: number | null) =>
    count === null ? UNKNOWN_METRIC : gt("{count} d", { count: formatCountValue(count) });
  const tokensLabel = stats.tokensWindowLabel ?? gt("Tokens (90d)");
  const metrics = [
    [gt("Joined"), stats.joinedAt ?? UNKNOWN_METRIC],
    [gt("Days together"), days(stats.daysTogether)],
    [gt("Current streak"), days(stats.currentStreakDays)],
    [gt("Conversations"), formatCountValue(stats.conversationCount)],
    [tokensLabel, formatTokenCount(stats.totalTokens)],
  ] as const;
  return (
    <div data-slot="personal-stats-container">
      <dl aria-label={gt("Personal summary")} data-slot="personal-stats-strip">
        {metrics.map(([label, value]) => (
          <div key={label} data-slot="personal-stat-item">
            <dt data-slot="personal-stat-label">{label}</dt>
            <dd data-slot="personal-stat-value">{value}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

function Preferences({
  preferences,
  onUpdateProfile,
}: Pick<UserProfileData, "preferences"> & Pick<ProfileActions, "onUpdateProfile">) {
  const gt = useGT();
  const styles: Record<ReplyStylePreference, string> = {
    concise: gt("Concise"),
    balanced: gt("Balanced"),
    detailed: gt("Detailed"),
  };
  return (
    <div data-slot="personal-preferences-strip">
      {(["language", "replyStyle", "workingHours"] as const).map((key) => {
        const label = {
          language: gt("Preferred language"),
          replyStyle: gt("Reply style"),
          workingHours: gt("Working hours"),
        }[key];
        return (
          <div key={key} data-slot="personal-preference-item">
            <span>{label}</span>
            {key === "replyStyle" ? (
              <span data-slot="personal-field" data-editable={onUpdateProfile ? "" : undefined}>
                <span data-slot="personal-field-text">{styles[preferences.replyStyle]}</span>
                {onUpdateProfile && (
                  <select
                    data-slot="personal-field-control"
                    aria-label={label}
                    value={preferences.replyStyle}
                    onChange={(event) =>
                      onUpdateProfile({
                        preferences: {
                          replyStyle: event.currentTarget.value as ReplyStylePreference,
                        },
                      })
                    }
                  >
                    {Object.entries(styles).map(([value, name]) => (
                      <option key={value} value={value}>
                        {name}
                      </option>
                    ))}
                  </select>
                )}
              </span>
            ) : (
              <InlineField
                label={label}
                value={preferences[key]}
                placeholder={onUpdateProfile ? gt("Add") : UNKNOWN_METRIC}
                onChange={
                  onUpdateProfile && ((value) => onUpdateProfile({ preferences: { [key]: value } }))
                }
              />
            )}
          </div>
        );
      })}
    </div>
  );
}

export function PersonalCenterSection({
  profile,
  defaultEditing = false,
  defaultHeatmapMode,
  autosaveStatus = "idle",
  autosaveError,
  avatarUploading,
  avatarError,
  ...actions
}: PersonalCenterSectionProps) {
  const gt = useGT();
  const [editing, setEditing] = useState(defaultEditing);
  const update = editing ? actions.onUpdateProfile : undefined;
  const canEdit = Boolean(actions.onUpdateProfile || actions.onUploadAvatar);
  return (
    <div data-slot="personal-center" data-editing={editing ? "" : undefined}>
      <div data-slot="personal-action-bar">
        <AccountActions profile={profile} {...actions} />
        <div data-slot="personal-action-trailing">
          <span data-slot="personal-account-status">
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
      <ProfileHero
        profile={profile}
        onUpdateProfile={update}
        onUploadAvatar={editing ? actions.onUploadAvatar : undefined}
        avatarUploading={avatarUploading}
        avatarError={avatarError}
      />
      <ProfileStats stats={profile.stats} />
      <section aria-label={gt("About me")} data-slot="personal-about">
        <div data-slot="personal-section-header">
          <h2 data-slot="personal-section-title">
            <T>About me</T>
          </h2>
          <div data-slot="settings-page-status">
            <AutosaveStatus
              status={autosaveStatus}
              {...(autosaveError === undefined ? {} : { errorMessage: autosaveError })}
            />
            {autosaveStatus === "saved" && autosaveError ? (
              <span data-slot="autosave-status-detail" role="status">
                {autosaveError}
              </span>
            ) : null}
          </div>
        </div>
        <div data-slot="personal-bio">
          <InlineField
            label={gt("Bio")}
            value={profile.bio}
            placeholder={gt("Short introduction")}
            multiline
            onChange={update && ((bio) => update({ bio }))}
          />
        </div>
        <Preferences preferences={profile.preferences} onUpdateProfile={update} />
      </section>
      <ActivityHeatmap
        days={profile.activityDays}
        totalLabel={profile.activityTotalLabel}
        defaultMode={defaultHeatmapMode}
      />
    </div>
  );
}
