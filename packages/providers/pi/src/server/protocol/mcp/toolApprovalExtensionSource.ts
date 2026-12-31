// The hook and the registered tool share one consumable approval, including queued calls.
export const NATIVE_TOOL_APPROVAL_SOURCE = `
type ProjectOperation = { id: string; path: string; tool: string; summary?:string; requestId?: string; personalReadScope?: {scopeId: string; revision: number; rootDigest: string} };
type ProjectPermit = { operation: ProjectOperation; root: string; personalRead?: boolean; verifyFile?: ReturnType<typeof captureFileApproval> };
const AsyncStorage = process.getBuiltinModule?.("node:async_hooks").AsyncLocalStorage;
const projectScope = AsyncStorage && new AsyncStorage<ProjectPermit>();
const pendingScopes = new Map<string, ProjectPermit>();

function requiresProjectApproval(tool: string) {
  return SHELL_TOOLS.has(tool) || FILE_CHANGE_TOOLS.has(tool);
}

// This opaque reference never opens an OS path. The Host binds it to this live Run and verifies the receipt.
function turnAttachmentId(tool: string, input: { path?: unknown }) {
  if (!guard?.documentWorker || tool !== "read" || typeof input.path !== "string") return;
  return /^attachment:([a-z0-9_-]{1,160})$/i.exec(input.path)?.[1];
}
function workspaceReadTarget(tool: string, input: { path?: unknown; file_path?: unknown }, cwd: string) {
  if (turnAttachmentId(tool, input)) return;
  const raw = input.path ?? input.file_path ?? ".";
  if (typeof raw !== "string") throw new Error("Invalid path.");
  const target = assertAllowedNativePath(resolveNativeInput(raw, cwd), cwd, tool, allowedSkills);
  // A skill outside the workspace uses its own admitted root.
  return isWithin(canonicalToolPath(cwd), target) ? target : undefined;
}

function registerNative(pi: ExtensionAPI, tool: Parameters<ExtensionAPI["registerTool"]>[0]) {
  pi.registerTool({ ...tool, async execute(...args) {
    const scope = pendingScopes.get(args[0]);
    pendingScopes.delete(args[0]);
    if (!canInvokeBridgeTool(tool.name)) throw new Error(CAPABILITY_NOTE);
    const invoke = async () => {
      if (!READ_ONLY_TOOLS.has(tool.name)) return tool.execute(...args);
      const path = scope?.operation.path ?? workspaceReadTarget(
        tool.name, args[1], args[4]?.cwd || process.cwd(),
      );
      // Recheck the same target across queueing and execution without opening a grant request.
      const verify = () => guard!.resource({
        action: "filesystem", tool: tool.name, path, operation: scope?.operation,
      }, args[2]);
      await verify();
      const result = await tool.execute(...args);
      await verify();
      return result;
    };
    if (!scope) {
      if (requiresProjectApproval(tool.name)) throw new Error("Missing project approval for " + tool.name + ".");
      return invoke();
    }
    if (!projectScope || scope.operation.tool !== tool.name ||
        (scope.operation.summary && scope.operation.summary !== toolInputSummary(args[1])))
      throw new Error("Invalid project approval.");
    scope.verifyFile?.();
    return projectScope.run(scope, invoke);
  } });
}
`;

// An accident warning for common direct commands. Programs can perform other
// operations internally, so this is never used to authorize or classify a tool.
const SHELL_LOSS_WARNING = String.raw`
function risksLocalDataLoss(tool: string, input: unknown): boolean {
  if (!SHELL_TOOLS.has(tool) || !input || typeof input !== "object" || !("command" in input) ||
      typeof input.command !== "string") return false;
  return input.command.split(/(?:\r?\n|&&|\|\||;|\|)/).some((part) => {
    const command = part.trim().replace(/^(?:sudo|command)\s+/, "");
    if (tool === "powershell" && /^(?:remove-item|rm|ri|del|erase|rd|rmdir)\s/i.test(command)) {
      return !/(?:^|\s)-whatif(?:\s|$)/i.test(command);
    }
    if (/^(?:\/(?:usr\/)?bin\/)?(?:rm|rmdir|unlink)\s/.test(command)) return true;
    if (!/^git(?:\.exe)?\s/i.test(command)) return false;
    const words = command.match(/(?:[^\s"']+|"[^"]*"|'[^']*')+/g) ?? [];
    let index = 1;
    while (words[index]?.startsWith("-")) {
      index += /^(?:-C|-c|--git-dir|--work-tree|--namespace|--config-env)$/.test(words[index]) ? 2 : 1;
    }
    const operands = words.slice(index + 1);
    const separator = operands.indexOf("--");
    const args = separator < 0 ? operands : operands.slice(0, separator);
    if (args.includes("--help") || args.includes("-h")) return false;
    switch (words[index]) {
      case "reset": return args.includes("--hard");
      case "clean": return !args.some((arg) => arg === "--dry-run" || /^-[a-zA-Z]*n/.test(arg)) &&
        args.some((arg) => arg === "--force" || /^-[a-zA-Z]*f/.test(arg));
      case "branch": return args.includes("-D") || (args.includes("--delete") && args.includes("--force"));
      case "restore": return !args.some((arg) => arg === "--staged" || arg === "-S") ||
        args.includes("--worktree") || args.includes("-W");
      case "checkout": return args.includes("--force") || args.includes("-f") ||
        (separator >= 0 && separator + 1 < operands.length) || args.includes(".") || args.includes("./");
      default: return false;
    }
  });
}
`;

// Inlined in the managed Pi extension, within the authenticated session.
export const TOOL_APPROVAL_EXTENSION_SOURCE = `
${SHELL_LOSS_WARNING}
pi.on("tool_call", async (event, ctx) => {
  if (event.toolCallId) pendingScopes.delete(event.toolCallId);
  if (!canInvokeBridgeTool(event.toolName)) {
    return { block: true, reason: CAPABILITY_NOTE };
  }
  if (!allows(event.toolName)) {
    return { block: true, reason: event.toolName + " is outside the Pi tool ceiling." };
  }
  const checkNativePath = () =>
    requiresGuard && !turnAttachmentId(event.toolName, event.input) && (READ_ONLY_TOOLS.has(event.toolName) || FILE_CHANGE_TOOLS.has(event.toolName))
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
    (blocked || requiresProjectApproval(event.toolName))
  ) {
    if (!event.toolCallId || !projectScope)
      return blocked ?? { block: true, reason: "Missing project operation identity." };
    try {
      const cwd = ctx.cwd || process.cwd();
      const raw =
        SHELL_TOOLS.has(event.toolName) ? "." : (event.input.path ?? event.input.file_path ?? ".");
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
          if (decision.personalReadScope !== undefined) operation.personalReadScope = decision.personalReadScope;
          scope = { operation, root: decision.root, verifyFile, personalRead: decision.personalReadScope !== undefined };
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
      registeredManagedShellTools.has(event.toolName) ||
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
        path = workspaceReadTarget(event.toolName, input, cwd);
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
  const lossWarning = risksLocalDataLoss(event.toolName, event.input);
  if (mode === "full-access" && !lossWarning) return checkProjectFile();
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
  const detail = toolInputSummary(event.input);
  const approved = await ctx.ui.confirm(\`Allow \${event.toolName}?\`, lossWarning
    ? "This command can delete files or discard changes.\\n" + (ctx.cwd || process.cwd()) + "\\n" + detail
    : detail, {
    signal: ctx.signal,
  });
  if (!approved) {
    return { block: true, reason: \`\${event.toolName} was declined in Exodus.\` };
  }
  return checkProjectFile();
});
`;
