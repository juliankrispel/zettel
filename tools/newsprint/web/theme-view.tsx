import type { ThemePreference } from "./theme.ts";

const GLYPHS: Readonly<Record<ThemePreference, string>> = {
  system: "◐",
  light: "☼",
  dark: "☾",
};

export const ThemeControlView = ({ preference, label, onCycle }: {
  readonly preference: ThemePreference;
  readonly label: string;
  readonly onCycle: () => void;
}) => <button
  type="button"
  id="theme-toggle"
  data-theme-toggle
  data-theme-preference={preference}
  aria-label={label}
  title={label}
  onClick={onCycle}
>
  <span data-theme-glyph aria-hidden="true">{GLYPHS[preference]}</span>
</button>;
