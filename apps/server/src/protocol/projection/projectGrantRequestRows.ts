import { ProjectGrantRequest } from "@exodus/contracts/access";
import * as Schema from "effect/Schema";

const decodeRequest = Schema.decodeUnknownEffect(ProjectGrantRequest);

export interface ProjectGrantRequestRow {
  readonly requestId: string;
  readonly targetKind: string;
  readonly botId: string;
  readonly projectId: string | null;
  readonly requestedWorkspaceRoot: string | null;
  readonly operation: string | null;
  readonly approvalScope: string | null;
  readonly operationBindingId: string | null;
  readonly operationRunId: string | null;
  readonly requestedAccess: string | null;
  readonly conversationId: string | null;
  readonly workItemId: string | null;
  readonly status: string;
  readonly reason: string | null;
  readonly decidedAt: string | null;
  readonly version: number;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export const projectGrantRequestColumns = `
  request_id AS requestId,
  target_kind AS targetKind,
  bot_id AS botId,
  project_id AS projectId,
  requested_workspace_root AS requestedWorkspaceRoot,
  json_extract(pending_payload_json, '$.operation.tool') AS operation,
  json_extract(pending_payload_json, '$.operation.bindingId') AS operationBindingId,
  json_extract(pending_payload_json, '$.operation.runId') AS operationRunId,
  json_extract(pending_payload_json, '$.operation.projectOnly') AS approvalScope,
  requested_access AS requestedAccess,
  conversation_id AS conversationId,
  work_item_id AS workItemId,
  status,
  reason,
  decided_at AS decidedAt,
  version,
  created_at AS createdAt,
  updated_at AS updatedAt
`;

export const decodeProjectGrantRequestRow = ({
  operationBindingId,
  operationRunId,
  ...row
}: ProjectGrantRequestRow) =>
  decodeRequest({
    ...row,
    ...(operationBindingId !== null && operationRunId !== null
      ? { operationOrigin: { bindingId: operationBindingId, runId: operationRunId } }
      : {}),
  });
