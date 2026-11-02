import type { PolicyAuthority } from "./authority.js";
import { authorizeToolInvocation } from "./authorize.js";
import type { AuditSink } from "./audit.js";
import type { ToolCatalog } from "./catalog.js";
import type { AuthorizationDecision, CallerBinding } from "./types.js";

export type ToolExecutor<TArgs, TResult> = (args: TArgs) => Promise<TResult> | TResult;

export type AuthorizedRunResult<TResult> =
  | { readonly ok: true; readonly decision: Extract<AuthorizationDecision, { status: "allowed" }>; readonly result: TResult }
  | { readonly ok: false; readonly decision: Exclude<AuthorizationDecision, { status: "allowed" }> };

/**
 * Wrap a single tool execute so it cannot run without the unique admission entry.
 * Contract: once allowed, this single invoke is not mid-flight torn on later revoke;
 * the next call to runAuthorizedTool re-checks live policy.
 */
export async function runAuthorizedTool<TArgs, TResult>(
  authority: PolicyAuthority,
  catalog: ToolCatalog,
  opts: {
    toolName: string;
    caller: CallerBinding;
    channel: string;
    args: TArgs;
    execute: ToolExecutor<TArgs, TResult>;
    audit?: AuditSink;
  },
): Promise<AuthorizedRunResult<TResult>> {
  const decision = authorizeToolInvocation(
    authority,
    catalog,
    {
      toolName: opts.toolName,
      caller: opts.caller,
      channel: opts.channel,
    },
    opts.audit,
  );
  if (decision.status !== "allowed") {
    return { ok: false, decision };
  }
  const result = await opts.execute(opts.args);
  return { ok: true, decision, result };
}
