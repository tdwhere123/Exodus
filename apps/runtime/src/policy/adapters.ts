/**
 * Channel adapters (hidden / nested / MCP stub / Worker). Each MUST call
 * runAuthorizedTool — holding a raw executor must not expand privilege.
 * Skill/MCP must not widen grants; they only name a channel.
 */

import type { PolicyAuthority } from "./authority.js";
import type { AuditSink } from "./audit.js";
import type { ToolCatalog } from "./catalog.js";
import {
  runAuthorizedTool,
  type AuthorizedRunResult,
  type ToolExecutor,
} from "./run-authorized.js";
import type { CallerBinding } from "./types.js";

export type AdapterContext = {
  authority: PolicyAuthority;
  catalog: ToolCatalog;
  caller: CallerBinding;
  audit?: AuditSink;
};

async function throughGate<TArgs, TResult>(
  ctx: AdapterContext,
  channel: string,
  toolName: string,
  args: TArgs,
  execute: ToolExecutor<TArgs, TResult>,
): Promise<AuthorizedRunResult<TResult>> {
  const opts: {
    toolName: string;
    caller: CallerBinding;
    channel: string;
    args: TArgs;
    execute: ToolExecutor<TArgs, TResult>;
    audit?: AuditSink;
  } = {
    toolName,
    caller: ctx.caller,
    channel,
    args,
    execute,
  };
  if (ctx.audit) opts.audit = ctx.audit;
  return runAuthorizedTool(ctx.authority, ctx.catalog, opts);
}

/** Hidden tools are invisible on list surfaces but still require admission to run. */
export function invokeHiddenTool<TArgs, TResult>(
  ctx: AdapterContext,
  toolName: string,
  args: TArgs,
  execute: ToolExecutor<TArgs, TResult>,
): Promise<AuthorizedRunResult<TResult>> {
  return throughGate(ctx, "hidden", toolName, args, execute);
}

/** Nested/sub tool calls re-enter the same gate (no parent-call privilege bleed). */
export function invokeNestedTool<TArgs, TResult>(
  ctx: AdapterContext,
  toolName: string,
  args: TArgs,
  execute: ToolExecutor<TArgs, TResult>,
): Promise<AuthorizedRunResult<TResult>> {
  return throughGate(ctx, "nested", toolName, args, execute);
}

/**
 * MCP adapter stub — real MCP bridge is out of scope.
 * Even a stub entrypoint must not execute without admission.
 */
export function invokeViaMcpAdapter<TArgs, TResult>(
  ctx: AdapterContext,
  toolName: string,
  args: TArgs,
  execute: ToolExecutor<TArgs, TResult>,
): Promise<AuthorizedRunResult<TResult>> {
  return throughGate(ctx, "mcp-adapter", toolName, args, execute);
}

/** Worker entry — uses caller.principalKind worker binding; still gated. */
export function invokeViaWorker<TArgs, TResult>(
  ctx: AdapterContext,
  toolName: string,
  args: TArgs,
  execute: ToolExecutor<TArgs, TResult>,
): Promise<AuthorizedRunResult<TResult>> {
  if (ctx.caller.principalKind !== "worker") {
    // Force worker channel to carry a worker principal; do not silently upgrade.
    return throughGate(
      { ...ctx, caller: { ...ctx.caller, principalKind: "worker" } },
      "worker",
      toolName,
      args,
      execute,
    );
  }
  return throughGate(ctx, "worker", toolName, args, execute);
}

/**
 * Skill channel adapter — skills supply instructions/materials only.
 * Invocations still require the same admission gate; channel name alone grants nothing.
 */
export function invokeViaSkill<TArgs, TResult>(
  ctx: AdapterContext,
  toolName: string,
  args: TArgs,
  execute: ToolExecutor<TArgs, TResult>,
): Promise<AuthorizedRunResult<TResult>> {
  return throughGate(ctx, "skill", toolName, args, execute);
}

