// Inlined in the managed Pi extension, within the authenticated session.
export const TOOL_APPROVAL_EXTENSION_SOURCE = `
pi.on("tool_call", async (event, ctx) => {
  if (event.toolCallId) pendingScopes.delete(event.toolCallId);
  if (!canInvokeBridgeTool(event.toolName)) {
    return { block: true, reason: CAPABILITY_NOTE };
  }
  if (!allows(event.toolName)) {
    return { block: true, reason: event.toolName + " is outside the Pi tool ceiling." };
  }
  const checkNativePath = () =>
    requiresGuard && (READ_ONLY_TOOLS.has(event.toolName) || FILE_CHANGE_TOOLS.has(event.toolName))
      ? protectedNativeToolCall(
          event.input,
          ctx.cwd || process.cwd(),
          event.toolName,
          allowedSkills,
        )
      : undefined;
  const blocked = checkNativePath();
  if (blocked && blocked.reason !== WORKSPACE_OUTSIDE_DENIAL) return blocked;
  let scope: ProjectPermit | undefined;
  if (
    requiresGuard &&
    (blocked || FILE_CHANGE_TOOLS.has(event.toolName) || event.toolName === "bash")
  ) {
    if (!event.toolCallId || !projectScope)
      return blocked ?? { block: true, reason: "Missing project operation identity." };
    try {
      const cwd = ctx.cwd || process.cwd();
      const raw =
        event.toolName === "bash" ? "." : (event.input.path ?? event.input.file_path ?? ".");
      if (typeof raw !== "string") throw new Error("Invalid path.");
      const path = assertNotProtectedHostPath(resolveNativeInput(raw, cwd), cwd, event.toolName);
      const operation: ProjectOperation = {
        id: NodeCrypto.randomUUID(),
        tool: event.toolName,
        path,
        ...(READ_ONLY_TOOLS.has(event.toolName) ? {} : { summary: toolInputSummary(event.input) }),
      };
      const verifyFile = FILE_CHANGE_TOOLS.has(event.toolName) ? captureFileApproval(path) : undefined;
      for (;;) {
        ctx.signal?.throwIfAborted();
        const decision = await guard!.resource({ action: "project", operation }, ctx.signal);
        if (decision.status === 200 && decision.root && isWithin(decision.root, path)) {
          scope = { operation, root: decision.root, verifyFile };
          break;
        }
        if (decision.status !== 202 || !decision.requestId) throw new Error("Missing approval.");
        operation.requestId = decision.requestId;
        await NodeTimers.setTimeout(600, undefined, { signal: ctx.signal });
      }
    } catch {
      return { block: true, reason: "Project access was declined or is no longer available." };
    }
  }
  if (
    event.toolName.startsWith(TOOL_PREFIX) &&
    catalog.length > 0 &&
    !discoveryEnabled &&
    !isDeclaredDirectTool(event.toolName.slice(TOOL_PREFIX.length))
  ) {
    return {
      block: true,
      reason: event.toolName + " is disabled because tool discovery is inactive.",
    };
  }
  const verifyOperation = async () => {
    // Unknown native/extension tools have no trusted effect classification. The host
    // refuses them under a location lock; MCP tools retain their own domain admission.
    if (
      !requiresGuard ||
      event.toolName === "bash" ||
      isRegisteredBridgeTool(event.toolName, registeredBridgeTools) ||
      (event.toolName === "tool_search" && hasTrustedToolSearch())
    )
      return;
    try {
      const input = event.input as { path?: unknown; file_path?: unknown; content?: unknown; edits?: unknown };
      const cwd = ctx.cwd || process.cwd();
      const change = FILE_CHANGE_TOOLS.has(event.toolName);
      let path = scope?.operation.path;
      if (change && typeof input.path === "string") {
        path = assertAllowedNativePath(resolveNativeInput(input.path, cwd), cwd, event.toolName, allowedSkills);
        scope?.verifyFile?.();
      } else if (!scope && READ_ONLY_TOOLS.has(event.toolName)) {
        const raw = input.path ?? input.file_path ?? ".";
        if (typeof raw !== "string") throw new Error("Invalid path.");
        const target = assertAllowedNativePath(resolveNativeInput(raw, cwd), cwd, event.toolName, allowedSkills);
        // Skill files have their own admitted roots, not a workspace grant.
        if (isWithin(canonicalToolPath(cwd), target)) path = target;
      }
      const intent = change && path && fileIntent(event.toolCallId, event.toolName, input);
      await guard!.resource(
        {
          action: "filesystem",
          tool: event.toolName,
          operation: scope?.operation,
          ...(intent ? { file: { ...intent, phase: "preview" } } : {}),
          ...(path === undefined ? {} : { path }),
        },
        ctx.signal,
      );
    } catch {
      return (
        checkNativePath() ?? { block: true, reason: "Project file access was denied by Exodus." }
      );
    }
    return checkNativePath();
  };
  const checkProjectFile = async () => {
    if (!scope || !projectScope) return verifyOperation();
    const result = await projectScope.run(scope, verifyOperation);
    if (!result) {
      pendingScopes.set(event.toolCallId, scope);
      ctx.signal?.addEventListener("abort", () => pendingScopes.delete(event.toolCallId), {
        once: true,
      });
    }
    return result;
  };
  if (
    event.toolName === TOOL_PREFIX + "exodus_request_project_access" &&
    isRegisteredBridgeTool(event.toolName, registeredBridgeTools)
  )
    return checkProjectFile();
  // The project card already displayed this exact call and collected a decision.
  if (scope?.operation.requestId && scope.operation.summary) return checkProjectFile();
  const mode = runtimeMode();
  if (mode === "full-access") return checkProjectFile();
  if (
    isRegisteredBridgeTool(event.toolName, registeredPersonaTools) ||
    (event.toolName === "tool_search"
      ? hasTrustedToolSearch()
      : READ_ONLY_TOOLS.has(event.toolName)) ||
    isRegisteredBridgeTool(event.toolName, readOnlyMcpTools)
  )
    return checkProjectFile();
  if (mode === "auto-accept-edits" && FILE_CHANGE_TOOLS.has(event.toolName)) {
    return checkProjectFile();
  }
  const approved = await ctx.ui.confirm(\`Allow \${event.toolName}?\`, toolInputSummary(event.input), {
    signal: ctx.signal,
  });
  if (!approved) {
    return { block: true, reason: \`\${event.toolName} was declined in Exodus.\` };
  }
  return checkProjectFile();
});
`;
