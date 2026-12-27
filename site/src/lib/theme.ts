import { useCallback, useEffect, useState } from "react";
import { trackEvent } from "./analytics";

export type Theme = "light" | "dark";

/** localStorage key. index.html reads the same key before first paint. */
export const THEME_STORAGE_KEY = "theme";

const DARK_QUERY = "(prefers-color-scheme: dark)";

export function readStoredTheme(): Theme | null {
  try {
    const value = localStorage.getItem(THEME_STORAGE_KEY);
    return value === "light" || value === "dark" ? value : null;
  } catch {
    return null;
  }
}

export function systemTheme(): Theme {
  return window.matchMedia(DARK_QUERY).matches ? "dark" : "light";
}

export function applyTheme(theme: Theme): void {
  document.documentElement.classList.toggle("dark", theme === "dark");
}

/** The theme currently on <html>, which the inline script in index.html set. */
export function currentTheme(): Theme {
  if (typeof document === "undefined") return "light"; // prerender or tests
  return document.documentElement.classList.contains("dark") ? "dark" : "light";
}

/**
 * Follows the system preference until the visitor picks a theme.
 * An explicit pick is stored and wins from then on.
 */
export function useTheme(): { theme: Theme; toggle: () => void } {
  // The prerendered HTML cannot know the visitor's theme, so the first
  // render is always "light" (matching the server), and the effect below
  // reads the class the inline script set. Anything that must be right on
  // the first frame (the toggle icon) switches with the `dark:` variant.
  const [theme, setTheme] = useState<Theme>("light");

  useEffect(() => {
    setTheme(currentTheme());
  }, []);

  useEffect(() => {
    const media = window.matchMedia(DARK_QUERY);
    const onChange = () => {
      if (readStoredTheme()) return;
      const next = systemTheme();
      applyTheme(next);
      setTheme(next);
    };
    media.addEventListener("change", onChange);
    return () => media.removeEventListener("change", onChange);
  }, []);

  const toggle = useCallback(() => {
    const next: Theme = currentTheme() === "dark" ? "light" : "dark";
    applyTheme(next);
    try {
      localStorage.setItem(THEME_STORAGE_KEY, next);
    } catch {
      // Storage can be unavailable (private mode, sandboxed frames). The toggle still works for this visit.
    }
    setTheme(next);
    trackEvent("site/theme_toggle", { theme: next });
  }, []);

  return { theme, toggle };
}
