import { useLocale } from "gt-react";

import { useClientSettings } from "~/environments/settings/clientSettings";

export function useConversationClock() {
  const locale = useLocale();
  const format = useClientSettings((settings) => settings.timestampFormat);
  const hourCycle = format === "12-hour" ? "h12" : format === "24-hour" ? "h23" : undefined;
  return { locale, hourCycle } as const;
}
