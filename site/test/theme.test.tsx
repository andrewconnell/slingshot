// @vitest-environment happy-dom
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { applyTheme, currentTheme, readStoredTheme, systemTheme, THEME_STORAGE_KEY, useTheme } from "../src/lib/theme";
import { mount, stubMatchMedia } from "./dom";

function Probe() {
  const { theme, toggle } = useTheme();
  return (
    <button type="button" onClick={toggle}>
      {theme}
    </button>
  );
}

beforeEach(() => {
  localStorage.clear();
  document.documentElement.className = "";
});
afterEach(() => vi.restoreAllMocks());

describe("theme helpers", () => {
  it("reads only light or dark from storage", () => {
    expect(readStoredTheme()).toBeNull();
    localStorage.setItem(THEME_STORAGE_KEY, "dark");
    expect(readStoredTheme()).toBe("dark");
    localStorage.setItem(THEME_STORAGE_KEY, "purple");
    expect(readStoredTheme()).toBeNull();
  });

  it("treats unavailable storage as no pick", () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("denied");
    });
    expect(readStoredTheme()).toBeNull();
  });

  it("follows the system and sets the dark class on <html>", () => {
    stubMatchMedia(true);
    expect(systemTheme()).toBe("dark");
    applyTheme("dark");
    expect(currentTheme()).toBe("dark");
    applyTheme("light");
    expect(document.documentElement.classList.contains("dark")).toBe(false);
  });
});

describe("useTheme", () => {
  it("starts from the class the inline script set", () => {
    stubMatchMedia(false);
    document.documentElement.classList.add("dark");
    const { container, unmount } = mount(<Probe />);
    expect(container.textContent).toBe("dark");
    unmount();
  });

  it("toggles, stores the pick, and keeps it when the system changes", () => {
    const media = stubMatchMedia(false);
    const { container, unmount } = mount(<Probe />);
    expect(container.textContent).toBe("light");
    act(() => container.querySelector("button")?.click());
    expect(container.textContent).toBe("dark");
    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe("dark");
    expect(document.documentElement.classList.contains("dark")).toBe(true);
    act(() => media.setDark(false));
    expect(container.textContent).toBe("dark");
    unmount();
  });

  it("follows the system until the visitor picks", () => {
    const media = stubMatchMedia(false);
    const { container, unmount } = mount(<Probe />);
    act(() => media.setDark(true));
    expect(container.textContent).toBe("dark");
    expect(document.documentElement.classList.contains("dark")).toBe(true);
    unmount();
  });

  it("still toggles when storage refuses the write", () => {
    stubMatchMedia(false);
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("quota");
    });
    const { container, unmount } = mount(<Probe />);
    act(() => container.querySelector("button")?.click());
    expect(container.textContent).toBe("dark");
    unmount();
  });
});
