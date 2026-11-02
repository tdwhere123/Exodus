import { ErrorCode } from "@exodus/contracts";

export const SKILL_ERROR_KINDS = Object.freeze([
  "path_escape",
  "size_exceeded",
  "missing_entry",
  "missing_resource",
  "invalid_frontmatter",
  "not_enabled",
  "not_found",
  "attempt_pin_mismatch",
  "not_pinned",
] as const);
export type SkillErrorKind = (typeof SKILL_ERROR_KINDS)[number];

export class SkillError extends Error {
  readonly kind: SkillErrorKind;
  readonly code: (typeof ErrorCode)[keyof typeof ErrorCode];

  constructor(
    kind: SkillErrorKind,
    code: (typeof ErrorCode)[keyof typeof ErrorCode],
    message: string,
  ) {
    super(message);
    this.name = "SkillError";
    this.kind = kind;
    this.code = code;
  }
}

export function skillError(
  kind: SkillErrorKind,
  code: (typeof ErrorCode)[keyof typeof ErrorCode],
  message: string,
): SkillError {
  return new SkillError(kind, code, message);
}
