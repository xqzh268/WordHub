import type { ResolvedTheme, ThemePreference } from "@wordhub/contracts";
import type { LocalePreference } from "../../i18n";

export type ReadingFont = "serif" | "literary";
export type Prefs = {
  theme: ThemePreference;
  reading: ReadingFont;
  locale: LocalePreference;
};

export const PREFS_KEY = "wordhub.prefs";

export function loadPrefs(): Prefs {
  try {
    const raw = JSON.parse(
      localStorage.getItem(PREFS_KEY) ?? "{}",
    ) as Partial<Prefs>;
    return {
      theme:
        raw.theme === "light" || raw.theme === "dark" || raw.theme === "system"
          ? raw.theme
          : "system",
      reading: raw.reading === "literary" ? "literary" : "serif",
      locale:
        raw.locale === "zh" || raw.locale === "en" ? raw.locale : "system",
    };
  } catch {
    return { theme: "system", reading: "serif", locale: "system" };
  }
}

export function savePrefs({ theme, reading, locale }: Prefs): void {
  localStorage.setItem(PREFS_KEY, JSON.stringify({ theme, reading, locale }));
}

/** 解析主题偏好为实际主题，并同步窗口标题栏。 */
export function resolveTheme(preference: ThemePreference): ResolvedTheme {
  if (preference === "system")
    return window.matchMedia("(prefers-color-scheme: dark)").matches
      ? "dark"
      : "light";
  return preference;
}
