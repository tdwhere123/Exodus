import type {
  BackupCreateRequest,
  BackupManageRequest,
  BackupManageResult,
  BackupCreateResult,
  BackupVerifyRequest,
  BackupVerifyResult,
} from "@exodus/contracts/host";

export interface BackupSettingsActions {
  readonly manage?: (input: BackupManageRequest) => Promise<BackupManageResult>;
  readonly pickFolder?: () => Promise<string | null>;
  readonly openCompanionFiles?: () => void;
  readonly revealArchive?: (path: string) => Promise<void>;
  readonly create: (request: BackupCreateRequest) => Promise<BackupCreateResult>;
  readonly verify: (request: BackupVerifyRequest) => Promise<BackupVerifyResult>;
}
