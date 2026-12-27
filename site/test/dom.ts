import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";

// React warns unless the environment says it supports act()
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** Mounts a tree into a fresh container, inside act(). */
export function mount(node: ReactNode): { container: HTMLElement; root: Root; unmount: () => void } {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  act(() => root.render(node));
  return {
    container,
    root,
    unmount: () => {
      act(() => root.unmount());
      container.remove();
    },
  };
}

/** A matchMedia stub whose (prefers-color-scheme: dark) answer a test can flip. */
export function stubMatchMedia(initialDark: boolean): { setDark: (dark: boolean) => void } {
  let dark = initialDark;
  const listeners = new Set<() => void>();
  window.matchMedia = ((query: string) => ({
    get matches() {
      return query.includes("dark") ? dark : false;
    },
    media: query,
    addEventListener: (_: string, fn: () => void) => listeners.add(fn),
    removeEventListener: (_: string, fn: () => void) => listeners.delete(fn),
  })) as unknown as typeof window.matchMedia;
  return {
    setDark(next: boolean) {
      dark = next;
      for (const fn of listeners) fn();
    },
  };
}
