import { randomUUID } from "~/host/identity/clientIds";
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
export const isAbsoluteBackupPath = (p: string) =>
  p.startsWith("/") || /^[a-z]:[\\/]|^\\\\[^\\]/iu.test(p);
export const createArchivePath = (dir: string) =>
  `${dir.replace(/[\\/]+$/u, "")}${dir.startsWith("/") ? "/" : "\\"}Exodus-${randomUUID()}.exodus-backup.tar.gz`;
