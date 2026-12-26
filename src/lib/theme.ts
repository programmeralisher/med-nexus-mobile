export const THEMES = [
  { id: "light", label: "Light", classes: [] },
  { id: "black", label: "Black & white", classes: ["dark", "theme-black"] },
  { id: "dark", label: "Dark teal", classes: ["dark"] },
  { id: "blue", label: "Ocean blue", classes: ["theme-blue"] },
  { id: "purple", label: "Royal purple", classes: ["theme-purple"] },
  { id: "rose", label: "Rose", classes: ["theme-rose"] },
] as const;

export type ThemeId = (typeof THEMES)[number]["id"];

export const isThemeId = (v: unknown): v is ThemeId => THEMES.some((t) => t.id === v);

export function applyTheme(id: ThemeId): void {
  const root = document.documentElement.classList;
  root.remove(...THEMES.flatMap((t) => [...t.classes]));
  root.add(...(THEMES.find((t) => t.id === id)?.classes ?? []));
}
