import { z } from "zod";

/**
 * Branded business IDs. agentId is a durable collaborator identity —
 * not a model name, session id, or Worker id (§5).
 */
type Brand<T, B extends string> = T & { readonly __brand: B };

function brandedString<B extends string>(brand: B) {
  return z.string().min(1).transform((v) => v as Brand<string, B>);
}

export const ProfileIdSchema = brandedString("ProfileId");
export type ProfileId = z.infer<typeof ProfileIdSchema>;

export const AgentIdSchema = brandedString("AgentId");
export type AgentId = z.infer<typeof AgentIdSchema>;

export const WorkspaceIdSchema = brandedString("WorkspaceId");
export type WorkspaceId = z.infer<typeof WorkspaceIdSchema>;

export const RoomIdSchema = brandedString("RoomId");
export type RoomId = z.infer<typeof RoomIdSchema>;

export const MessageIdSchema = brandedString("MessageId");
export type MessageId = z.infer<typeof MessageIdSchema>;

export const WorkItemIdSchema = brandedString("WorkItemId");
export type WorkItemId = z.infer<typeof WorkItemIdSchema>;

export const AttemptIdSchema = brandedString("AttemptId");
export type AttemptId = z.infer<typeof AttemptIdSchema>;

export const WorkerIdSchema = brandedString("WorkerId");
export type WorkerId = z.infer<typeof WorkerIdSchema>;

export const ArtifactIdSchema = brandedString("ArtifactId");
export type ArtifactId = z.infer<typeof ArtifactIdSchema>;

export const ApprovalIdSchema = brandedString("ApprovalId");
export type ApprovalId = z.infer<typeof ApprovalIdSchema>;

export const RoutineIdSchema = brandedString("RoutineId");
export type RoutineId = z.infer<typeof RoutineIdSchema>;
