const emptyLocales: readonly string[] = [];
let locales = emptyLocales;
let availability: Promise<boolean> | null = null;

export function readAppleSpeechLocales() {
  return locales;
}

export function rememberAppleSpeechLocales(next: readonly string[]) {
  locales = next.length === 0 ? emptyLocales : next.slice();
}

/** Asks the desktop bridge which locales macOS Speech can transcribe. False when it cannot. */
export function appleSpeechAvailability(): Promise<boolean> {
  availability ??= probeAppleSpeech();
  return availability;
}

async function probeAppleSpeech(): Promise<boolean> {
  const bridge = typeof window === "undefined" ? undefined : window.desktopBridge?.appleSpeech;
  if (!bridge) {
    rememberAppleSpeechLocales([]);
    return false;
  }
  try {
    const supported = await bridge.supportedLocales();
    const next = Array.isArray(supported)
      ? supported.filter((locale): locale is string => typeof locale === "string" && locale !== "")
      : [];
    rememberAppleSpeechLocales(next);
    return next.length > 0;
  } catch {
    rememberAppleSpeechLocales([]);
    return false;
  }
}

export function resetAppleSpeechAvailabilityForTests() {
  availability = null;
  locales = emptyLocales;
}

function supportsAppleSpeechLocale(available: readonly string[], locale: string) {
  const language = locale.toLowerCase().split("-")[0];
  return available.some((candidate) => candidate.toLowerCase().split("-")[0] === language);
}

export function resolveAppleSpeechLocale(
  available: readonly string[],
  preference: string,
  system: readonly string[],
) {
  if (supportsAppleSpeechLocale(available, preference)) return preference;
  return system.find((locale) => supportsAppleSpeechLocale(available, locale)) ?? system[0];
}
