export type ThemeMode = "light" | "dark";

export function applyTheme(mode: ThemeMode): void {
  document.documentElement.setAttribute("data-theme", mode);
}

export function readTheme(): ThemeMode {
  const v = document.documentElement.getAttribute("data-theme");
  return v === "dark" ? "dark" : "light";
}

export function toggleTheme(): ThemeMode {
  const next = readTheme() === "dark" ? "light" : "dark";
  applyTheme(next);
  return next;
}
