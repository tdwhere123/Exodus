import { makeSetBotVoiceProfileEnvelope } from "@exodus/client-runtime/bot";
import { AuthOrchestrationOperateScope } from "@exodus/contracts/access";
import type { CommandEnvelope } from "@exodus/contracts/protocol/command";
import type { Bot, EnvironmentId } from "@exodus/contracts/protocol/identity";
import { newExodusRequestId } from "~/environments/exodus";
import { useEnvironmentPresentation } from "~/environments/environments";
import { useEnvironmentScope } from "~/environments/access";
import type { BotVoiceSettingsProps } from "../botConfigTypes";

export function useBotVoiceSettings(
  environmentId: EnvironmentId,
  bot: Bot,
  open: boolean,
  saving: boolean,
  runCmd: (field: string, envelope: CommandEnvelope) => Promise<boolean>,
): BotVoiceSettingsProps {
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const { presentation } = useEnvironmentPresentation(environmentId);
  const connected = presentation?.connection.phase === "connected";
  const disabled = !connected || !canOperate || bot.lifecycle !== "active";
  return {
    profile: bot.voiceProfile ?? null,
    disabled,
    saving,
    onSave: (voiceProfile) => {
      if (!open || disabled || saving) return;
      void runCmd(
        "voiceProfile",
        makeSetBotVoiceProfileEnvelope({
          botId: bot.botId,
          expectedVersion: bot.version,
          requestId: newExodusRequestId(),
          voiceProfile,
        }),
      );
    },
  };
}
