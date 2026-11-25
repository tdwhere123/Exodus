import * as Schema from "effect/Schema";

const decodeHeaders = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Record(Schema.String, Schema.String)),
);

export const proxyConfig = (environment = process.env) => {
  const baseUrl = environment.EXODUS_EVAL_BASE_URL?.trim();
  if (!baseUrl) {
    throw new Error("Set EXODUS_EVAL_BASE_URL to the eval API base URL, including any API path.");
  }
  const parsed = URL.parse(baseUrl);
  if (
    !parsed ||
    !/^https?:\/\//i.test(baseUrl) ||
    parsed.username ||
    parsed.password ||
    parsed.search ||
    parsed.hash
  ) {
    throw new Error(
      "EXODUS_EVAL_BASE_URL must be an absolute HTTP(S) URL without credentials, a query, or a fragment.",
    );
  }

  const extraHeaders = environment.EXODUS_EVAL_HEADERS_JSON;
  let headers: Headers;
  try {
    headers = new Headers(extraHeaders === undefined ? undefined : decodeHeaders(extraHeaders));
  } catch {
    throw new Error(
      "EXODUS_EVAL_HEADERS_JSON must be a JSON object of valid HTTP header names and string values.",
    );
  }
  const apiKey = environment.EXODUS_EVAL_API_KEY?.trim();
  if (apiKey) {
    try {
      headers.set("Authorization", `Bearer ${apiKey}`);
    } catch {
      throw new Error("EXODUS_EVAL_API_KEY must be a valid bearer token.");
    }
  }
  return { url: parsed.href.replace(/\/+$/, ""), headers: Object.fromEntries(headers) };
};
