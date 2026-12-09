import { RICH_UI_COMPONENT_KINDS } from "@exodus/contracts/content";

/** The standalone Pi extension maps MCP results to model blocks, script results, and tool schemas. */
export const MCP_TOOL_RESULT_EXTENSION_SOURCE = `\
function jsonSchemaToTypebox(schema: Record<string, unknown> | undefined) {
  const unsafe = (Type as { Unsafe?: (value: unknown) => unknown }).Unsafe;
  if (typeof unsafe === "function" && schema !== undefined) {
    // Zero-argument MCP tools may omit "properties", which some OpenAI-compatible
    // servers reject. Declare it, as Pi does for its own MCP tools.
    return unsafe({
      ...schema,
      type: schema.type ?? "object",
      ...(schema.properties === undefined ? { properties: {} } : {}),
    });
  }
  return Type.Object({}, { additionalProperties: true });
}

type ModelContent =
  | { type: "text"; text: string }
  | { type: "image"; data: string; mimeType: string };

function mcpModelContent(result: unknown): ModelContent[] {
  if (result === null || result === undefined) return [];
  if (typeof result !== "object") return [{ type: "text", text: String(result) }];
  const record = result as {
    readonly content?: ReadonlyArray<{
      readonly type?: string;
      readonly text?: string;
      readonly data?: string;
      readonly mimeType?: string;
    }>;
    readonly structuredContent?: unknown;
  };
  const content: ModelContent[] = [];
  if (Array.isArray(record.content)) {
    for (const part of record.content) {
      if (part?.type === "text" && typeof part.text === "string") {
        content.push({ type: "text", text: part.text });
      } else if (part?.type === "image" && typeof part.data === "string" && typeof part.mimeType === "string") {
        content.push({ type: "image", data: part.data, mimeType: part.mimeType });
      }
    }
  }
  // Structured output belongs to scripts. Only use it as model text when
  // the server supplied no model-facing blocks, matching Pi's native MCP tools.
  if (content.length === 0) {
    content.push({ type: "text", text: JSON.stringify(record.structuredContent ?? result) });
  }
  return content;
}

// Project only a successful Host echo of the same components this call supplied.
const richKinds = new Set<string>(${JSON.stringify(RICH_UI_COMPONENT_KINDS)});
function richCreateModelContent(result: JsonValue | undefined, args: Record<string, unknown>): ModelContent[] | undefined {
  if (!result || typeof result !== "object" || Array.isArray(result) || result.isError !== false ||
      !Array.isArray(result.content) || result.content.length !== 1) return;
  const body = result.structuredContent;
  const block = result.content[0];
  if (!body || typeof body !== "object" || Array.isArray(body) ||
      !block || typeof block !== "object" || Array.isArray(block) || block.type !== "text") return;
  const { components, ...receipt } = body;
  const view = receipt.view;
  if (Object.keys(receipt).length !== 5 || receipt.status !== "active" || receipt.degradedCount !== 0 ||
      typeof receipt.viewId !== "string" || !receipt.viewId || receipt.version !== 1 ||
      !view || typeof view !== "object" || Array.isArray(view) || Object.keys(view).length !== 5 ||
      view.status !== receipt.status || view.viewId !== receipt.viewId || view.sourceVersion !== receipt.version ||
      typeof view.conversationId !== "string" || !view.conversationId ||
      !(view.title === null || typeof view.title === "string") ||
      !Array.isArray(components) || components.length === 0 ||
      !components.every(c => c && typeof c === "object" && !Array.isArray(c) &&
        typeof c.kind === "string" && richKinds.has(c.kind)) ||
      !NodeUtil.isDeepStrictEqual(components, args.components, { skipPrototype: true }) || block.text !== JSON.stringify(body)) return;
  return [{ type: "text", text: JSON.stringify(receipt) }];
}

function mcpScriptResult(result: JsonValue | undefined) {
  if (typeof result !== "object" || result === null || Array.isArray(result)) return result;
  const { _meta: _ignored, ...scriptResult } = result;
  return scriptResult;
}

function mcpOutputSchema(tool: McpTool) {
  return jsonSchemaToTypebox({
    type: "object",
    properties: {
      content: { type: "array", items: { type: "object" } },
      ...(tool.outputSchema === undefined ? {} : { structuredContent: tool.outputSchema }),
      isError: { type: "boolean" },
      _meta: { type: "object" },
    },
    required: ["content"],
  });
}

function isMcpToolError(result: unknown): boolean {
  return (
    typeof result === "object" &&
    result !== null &&
    "isError" in result &&
    result.isError === true
  );
}`;
