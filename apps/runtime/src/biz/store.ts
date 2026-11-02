import type { DatabaseSync } from "node:sqlite";
import * as agents from "./agent-registry.js";
import * as entities from "./entities.js";
import * as journal from "./journal.js";
import * as maps from "./maps.js";
import * as messages from "./messages.js";
import type { WorkOutcome } from "@exodus/contracts";
import type {
  ApprovalStatus,
  AttemptStatus,
  RoomKind,
  SessionMapStatus,
  WorkItemStatus,
} from "./types.js";

/** Domain facade over the independent business SQLite. */
export class BizStore {
  constructor(
    readonly db: DatabaseSync,
    readonly dbPath: string,
  ) {}

  close(): void {
    this.db.close();
  }

  createRoom(input: { roomId: string; kind: RoomKind; title?: string | null }) {
    return entities.createRoom(this.db, input);
  }
  ensureRoom(input: { roomId: string; kind: RoomKind; title?: string | null }) {
    return entities.ensureRoom(this.db, input);
  }
  getRoom(roomId: string) {
    return entities.getRoom(this.db, roomId);
  }
  listRooms(opts?: Parameters<typeof entities.listRooms>[1]) {
    return entities.listRooms(this.db, opts);
  }
  createWorkItem(input: {
    workItemId: string;
    title: string;
    goal: unknown;
    acceptance?: unknown;
    roomId?: string | null;
    status?: WorkItemStatus;
    assigneeAgentId?: string | null;
    waitingReason?: string | null;
  }) {
    return entities.createWorkItem(this.db, input);
  }
  getWorkItem(workItemId: string) {
    return entities.getWorkItem(this.db, workItemId);
  }
  updateWorkItemStatus(
    workItemId: string,
    status: WorkItemStatus,
    opts?: Parameters<typeof entities.updateWorkItemStatus>[3],
  ) {
    return entities.updateWorkItemStatus(this.db, workItemId, status, opts);
  }
  updateWorkItem(
    workItemId: string,
    patch: Parameters<typeof entities.updateWorkItem>[2],
  ) {
    return entities.updateWorkItem(this.db, workItemId, patch);
  }
  bumpAssignmentEpoch(workItemId: string) {
    return entities.bumpAssignmentEpoch(this.db, workItemId);
  }
  assignWorkItem(workItemId: string, assigneeAgentId: string | null) {
    return entities.assignWorkItem(this.db, workItemId, assigneeAgentId);
  }
  listWorkItems() {
    return entities.listWorkItems(this.db);
  }
  createAttempt(input: {
    attemptId: string;
    workItemId: string;
    agentId: string;
    configRevision: string;
    status?: AttemptStatus;
    piConversationId?: string | null;
    assignmentEpoch?: number;
  }) {
    return entities.createAttempt(this.db, input);
  }
  getAttempt(attemptId: string) {
    return entities.getAttempt(this.db, attemptId);
  }
  listAttemptsByWorkItem(workItemId: string) {
    return entities.listAttemptsByWorkItem(this.db, workItemId);
  }
  updateAttemptStatus(
    attemptId: string,
    status: AttemptStatus,
    opts?: Parameters<typeof entities.updateAttemptStatus>[3],
  ) {
    return entities.updateAttemptStatus(this.db, attemptId, status, opts);
  }
  applyNativeAbort(
    attemptId: string,
    opts?: Parameters<typeof entities.applyNativeAbort>[2],
  ) {
    return entities.applyNativeAbort(this.db, attemptId, opts);
  }
  applyWorkOutcome(outcome: WorkOutcome) {
    return entities.applyWorkOutcome(this.db, outcome);
  }
  createApproval(input: {
    approvalId: string;
    actionKind: string;
    targetSummary: string;
    workItemId?: string | null;
    attemptId?: string | null;
    expiresAt?: string | null;
  }) {
    return entities.createApproval(this.db, input);
  }
  getApproval(approvalId: string) {
    return entities.getApproval(this.db, approvalId);
  }
  decideApproval(
    approvalId: string,
    status: Exclude<ApprovalStatus, "pending">,
    note?: string | null,
  ) {
    return entities.decideApproval(this.db, approvalId, status, note);
  }
  listApprovalsByStatus(status: ApprovalStatus) {
    return entities.listApprovalsByStatus(this.db, status);
  }

  upsertSessionMap(input: {
    logicalSessionId: string;
    piConversationId: string;
    roomId?: string | null;
    status?: SessionMapStatus;
    note?: string | null;
  }) {
    return maps.upsertSessionMap(this.db, input);
  }
  getSessionMap(logicalSessionId: string) {
    return maps.getSessionMap(this.db, logicalSessionId);
  }
  getSessionMapByPi(piConversationId: string) {
    return maps.getSessionMapByPi(this.db, piConversationId);
  }
  upsertTaskMap(input: {
    workItemId: string;
    attemptId: string;
    piTaskId: string;
    configRevision: string;
    piConversationId?: string | null;
    status?: SessionMapStatus;
    note?: string | null;
  }) {
    return maps.upsertTaskMap(this.db, input);
  }
  getTaskMap(workItemId: string, attemptId: string) {
    return maps.getTaskMap(this.db, workItemId, attemptId);
  }
  getTaskMapByPi(piTaskId: string) {
    return maps.getTaskMapByPi(this.db, piTaskId);
  }

  commitBusinessIntent(
    intent: Parameters<typeof journal.commitBusinessIntent>[1],
    hooks?: Parameters<typeof journal.commitBusinessIntent>[2],
  ) {
    return journal.commitBusinessIntent(this.db, intent, hooks);
  }
  getMessage(messageId: string) {
    return journal.getMessage(this.db, messageId);
  }
  listMessagesPage(
    roomId: string,
    opts?: Parameters<typeof journal.listMessagesPage>[2],
  ) {
    return journal.listMessagesPage(this.db, roomId, opts);
  }
  countMessages(roomId?: string) {
    return journal.countMessages(this.db, roomId);
  }
  listOutboxForMessage(messageId: string) {
    return journal.listOutboxForMessage(this.db, messageId);
  }
  listPendingOutbox() {
    return journal.listPendingOutbox(this.db);
  }
  getOutbox(deliveryId: string) {
    return journal.getOutbox(this.db, deliveryId);
  }
  countOutboxByStatus() {
    return journal.countOutboxByStatus(this.db);
  }
  markOutbox(
    deliveryId: string,
    input: Parameters<typeof journal.markOutbox>[2],
  ) {
    return journal.markOutbox(this.db, deliveryId, input);
  }

  // --- persistent agent registry ---
  createAgent(input: Parameters<typeof agents.createAgent>[1]) {
    return agents.createAgent(this.db, input);
  }
  getAgent(agentId: string) {
    return agents.getAgent(this.db, agentId);
  }
  listAgents(opts?: Parameters<typeof agents.listAgents>[1]) {
    return agents.listAgents(this.db, opts);
  }
  updateAgent(input: Parameters<typeof agents.updateAgent>[1]) {
    return agents.updateAgent(this.db, input);
  }
  archiveAgent(agentId: string) {
    return agents.archiveAgent(this.db, agentId);
  }
  restoreAgent(agentId: string) {
    return agents.restoreAgent(this.db, agentId);
  }
  setDefaultAgent(agentId: string) {
    return agents.setDefaultAgent(this.db, agentId);
  }
  ensureDefaultAgent(opts?: Parameters<typeof agents.ensureDefaultAgent>[1]) {
    return agents.ensureDefaultAgent(this.db, opts);
  }
  getDefaultAgent() {
    return agents.getDefaultAgent(this.db);
  }
  getAgentConfigRevision(agentId: string, revision: number) {
    return agents.getConfigRevision(this.db, agentId, revision);
  }
  resolveAgentConfigAtRevision(agentId: string, revision: number) {
    return agents.resolveAgentConfigAtRevision(this.db, agentId, revision);
  }
  effectiveEnabledSkillIds(agentId: string, revision?: number) {
    return agents.effectiveEnabledSkillIds(this.db, agentId, revision);
  }

  // --- room messages (host-bound, idempotent) ---
  postRoomMessage(
    hostActor: Parameters<typeof messages.postRoomMessage>[1],
    cmd: Parameters<typeof messages.postRoomMessage>[2],
  ) {
    return messages.postRoomMessage(this.db, hostActor, cmd);
  }
  getRoomMessage(messageId: string) {
    return messages.getRoomMessage(this.db, messageId);
  }
  listRoomMessages(
    roomId: string,
    opts?: Parameters<typeof messages.listRoomMessages>[2],
  ) {
    return messages.listRoomMessages(this.db, roomId, opts);
  }
  getMessageDeliveryAck(messageId: string) {
    return messages.getMessageDeliveryAck(this.db, messageId);
  }
}
