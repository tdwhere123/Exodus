import { describe, expect, it } from "vite-plus/test";
import {
  foreignSubprocessEnvironment,
  modelSubprocessEnvironment,
} from "../../testing/subprocessEnvironment.ts";
import {
  scrubNonModelSubprocessEnvironment,
  scrubSubprocessEnvironment,
} from "../../../src/host/process/subprocessEnvironment.ts";

describe("subprocess environment filtering", () => {
  const shellEnvironment = {
    PATH: "/usr/bin",
    GIT_TERMINAL_PROMPT: "0",
    GH_TOKEN: "forge-token",
    GITHUB_TOKEN: "forge-token",
    SSH_AUTH_SOCK: "/tmp/fixture-ssh.sock",
  };
  const environment = {
    ...foreignSubprocessEnvironment,
    ...modelSubprocessEnvironment,
    ...shellEnvironment,
  };

  it("keeps model credentials available to model-capable subprocesses", () => {
    expect(scrubSubprocessEnvironment(environment)).toEqual({
      ...modelSubprocessEnvironment,
      ...shellEnvironment,
    });
  });

  it("drops host and model credentials for non-model subprocesses", () => {
    expect(scrubNonModelSubprocessEnvironment(environment)).toEqual(shellEnvironment);
  });

  it("filters provider configuration case-insensitively", () => {
    const providerKeys = [
      "aws_bearer_token_bedrock",
      "aws_access_key_id",
      "aws_secret_access_key",
      "aws_session_token",
      "aws_web_identity_token_file",
      "anthropic_identity_token_file",
      "anthropic_federation_rule_id",
      "anthropic_organization_id",
      "anthropic_foundry_api_key",
      "anthropic_base_url",
      "azure_openai_base_url",
      "google_application_credentials",
      "google_cloud_api_key",
      "google_genai_use_vertexai",
      "vertex_api_key",
      "bedrock_api_key",
      "replicate_api_token",
      "voyage_api_key",
      "hf_token",
      "huggingface_api_key",
    ];
    expect(
      scrubNonModelSubprocessEnvironment({
        ...Object.fromEntries(providerKeys.map((key) => [key, "model-config"])),
        ...shellEnvironment,
      }),
    ).toEqual(shellEnvironment);
  });
});
