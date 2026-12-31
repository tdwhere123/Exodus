// Read-only observation inside the pinned provider's transport. No request stream is
// cloned or consumed and no content, digest, tool name or file path leaves the process.
export const PI_CONTEXT_PAYLOAD_SOURCE = String.raw`
const MAX_MEASURED_CHARS = 2 * 1024 * 1024;
let latestObservation;
const nativeSummaries = new Map();
const signature = text => createHash("sha256").update(text).digest("hex");
function rememberSummary(m) {
  if (m?.role !== "compactionSummary" && m?.role !== "branchSummary") return;
  if (typeof m.summary !== "string" || m.summary.length > MAX_MEASURED_CHARS || nativeSummaries.size >= 16) return;
  nativeSummaries.set(m.timestamp, { length: m.summary.length, digest: signature(m.summary) });
}
function noteNormalizedSummary(m, sums) {
  const ref = nativeSummaries.get(m?.timestamp);
  if (!ref || m.role !== "user" || !Array.isArray(m.content) || m.content.length !== 1) return;
  const text = m.content[0]?.text;
  // Require Pi's actual normalized message *and* a matching native typed source.
  // A pasted <summary> tag on its own does not prove a compaction.
  if (typeof text !== "string" || text.length > MAX_MEASURED_CHARS) return;
  const marker = "<summary>\n";
  const offset = text.indexOf(marker);
  if (offset < 0) return;
  const inner = text.slice(offset + marker.length, offset + marker.length + ref.length);
  if (signature(inner) === ref.digest) sums.add(signature(text));
}
function noteInputSource(m, observation) {
  if (m?.role === "toolResult" && m.toolName === "read" && m.isError === false &&
      typeof m.toolCallId === "string" && m.toolCallId.length <= 512 && observation.fileReads.size < 256)
    observation.fileReads.add(m.toolCallId);
  if (nativeSummaries.size) noteNormalizedSummary(m, observation.summaries);
}
function measureProviderPayload(raw, summaries, modelId, fileReads) {
  // Unknown encodings, oversized requests, incremental continuations and external
  // references cannot be measured completely. Never count base64 as model tokens.
  if (raw instanceof Uint8Array && raw.byteLength <= MAX_MEASURED_CHARS) raw = new TextDecoder().decode(raw);
  if (typeof raw !== "string" || raw.length > MAX_MEASURED_CHARS) return;
  const p = JSON.parse(raw);
  if (!p || p.previous_response_id || p.conversation || p.cachedContent ||
      (modelId && p.model !== undefined && p.model !== modelId)) return;
  const messages = p.messages ?? p.input ?? p.contents;
  if (!Array.isArray(messages)) return;
  const lengths = {};
  const add = (key, text) => { if (typeof text === "string" && text.length) lengths[key] = (lengths[key] ?? 0) + text.length; };
  const resultKind = id => fileReads?.has(id) ? "files" : "toolResults";
  const content = (parts, kind) => {
    if (typeof parts === "string") {
      const isSummary = kind === "messages" && summaries.size > 0 && parts.includes("<summary>") && summaries.has(signature(parts));
      add(isSummary ? "summary" : kind, parts);
      return;
    }
    if (!Array.isArray(parts)) return;
    for (const block of parts) {
      if (!block) continue;
      if (block.type === "tool_result") { content(block.content, block.is_error ? "toolResults" : resultKind(block.tool_use_id)); continue; }
      if (block.type === "tool_use") { add("messages", JSON.stringify(block.input)); continue; }
      if (block.type === "document" && block.source?.type === "text") { add("files", block.source.data); continue; }
      if (block.functionResponse) { add(resultKind(block.functionResponse.id), JSON.stringify(block.functionResponse.response)); continue; }
      if (block.functionCall) { add("messages", JSON.stringify(block.functionCall)); continue; }
      if (typeof block.text === "string") { content(block.text, kind); continue; }
      if (typeof block.thinking === "string") add("messages", block.thinking);
    }
  };
  content(p.system ?? p.instructions ?? p.systemInstruction?.parts, "system");
  if (Array.isArray(p.tools)) add("toolDefinitions", JSON.stringify(p.tools));
  for (const m of messages) {
    if (!m || typeof m !== "object") continue;
    if (m.type === "function_call_output") { content(m.output, resultKind(m.call_id)); continue; }
    if (m.type === "function_call") { add("messages", m.arguments); continue; }
    const kind = m.role === "system" || m.role === "developer" ? "system" :
      m.role === "tool" || m.role === "function" ? resultKind(m.tool_call_id) :
      ["assistant", "user", "model"].includes(m.role) ? "messages" : "unknown";
    content(m.content ?? m.parts, kind);
    if (Array.isArray(m.tool_calls)) add("messages", JSON.stringify(m.tool_calls));
  }
  // Rough text-only estimates, intentionally independent of provider usage. Do not
  // estimate missing binary/media/framing tokens by subtracting unrelated numbers.
  return Object.fromEntries(Object.entries(lengths).map(([key, length]) => [key, Math.ceil(length / 4)]));
}

function beginObservation(prepared) {
  latestObservation = undefined;
  const sessionId = prepared.options?.sessionId;
  if (typeof sessionId !== "string" || !sessionId || typeof prepared.model?.id !== "string" ||
      !["openai-completions","openai-responses","azure-openai-responses","anthropic-messages","google-generative-ai"].includes(prepared.model.api)) return;
  const observation = { sessionId, modelId: prepared.model.id, model: prepared.model.provider + "/" + prepared.model.id,
    startedAtMs: Date.now(), sequence: 0, summaries: new Set(), fileReads: new Set() };
  latestObservation = observation;
  return observation;
}

function captureHttpInput(observation, sequence, body, response) {
  if (observation !== latestObservation || observation.sequence !== sequence || !response.ok) return;
  try { observation.estimatedTokens = measureProviderPayload(body, observation.summaries, observation.modelId, observation.fileReads); }
  catch { /* telemetry must never change a provider call */ }
}

function associateResult(observation, stream) {
  if (observation && typeof stream?.result === "function") {
    void stream.result().then(message => {
      observation.fileReads.clear();
      observation.summaries.clear();
      if (latestObservation !== observation || observation.estimatedTokens === undefined ||
          message?.role !== "assistant" || observation.model !== message.provider + "/" + message.model ||
          !["stop", "length", "toolUse"].includes(message.stopReason)) return;
      // The native agent loop appends this exact object to the SessionManager.
      observation.assistant = new WeakRef(message);
    }).catch(() => {});
  }
  return stream;
}

function observedRequestFor(session) {
  const o = latestObservation;
  if (!o?.assistant || session.sessionId !== o.sessionId ||
      o.model !== session.model?.provider + "/" + session.model?.id) return;
  const leaf = session.sessionManager.getLeafEntry();
  const message = leaf?.message;
  // Reject compaction, branch moves, unaccepted tool/retry phases and copied/resumed
  // entries, even if their usage counters, model and timestamps happen to coincide.
  if (!message || leaf.type !== "message" || message !== o.assistant.deref()) return;
  const { input, cacheRead, cacheWrite } = message.usage ?? {};
  const valid = n => Number.isSafeInteger(n) && n >= 0;
  const inputTotal = valid(input) && valid(cacheRead) && valid(cacheWrite) ? input + cacheRead + cacheWrite : undefined;
  // Pi can represent missing usage from compatible services as an all-zero record.
  const hasUsage = valid(inputTotal) && inputTotal > 0;
  return { runId: context.runId, bindingId: context.bindingId, bindingGeneration: context.bindingGeneration,
    startedAtMs: o.startedAtMs, leafId: leaf.id,
    snapshot: { basis: "provider_payload", model: o.model, estimatedTokens: o.estimatedTokens,
      ...(hasUsage ? { reportedInputTokens: inputTotal, cachedInputTokens: cacheRead } : {}) } };
}
`;
