// @vitest-environment happy-dom
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CopyButton } from "../src/components/CopyButton";
import { useCopy } from "../src/lib/useCopy";
import { mount } from "./dom";

function Probe({ text }: { text: string }) {
  const { state, copy } = useCopy(1000);
  return (
    <button type="button" onClick={() => copy(text)}>
      {state}
    </button>
  );
}

const flush = () => act(async () => {});

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  Object.defineProperty(navigator, "clipboard", { value: undefined, configurable: true });
});

function setClipboard(writeText: ((t: string) => Promise<void>) | undefined) {
  Object.defineProperty(navigator, "clipboard", { value: writeText ? { writeText } : undefined, configurable: true });
}

describe("useCopy", () => {
  it("copies with the async clipboard API and resets after the delay", async () => {
    const writeText = vi.fn(async () => {});
    setClipboard(writeText);
    const { container, unmount } = mount(<Probe text="npx thing" />);
    act(() => container.querySelector("button")?.click());
    await flush();
    expect(writeText).toHaveBeenCalledWith("npx thing");
    expect(container.textContent).toBe("copied");
    act(() => vi.advanceTimersByTime(1000));
    expect(container.textContent).toBe("idle");
    unmount();
  });

  it("reports a failed copy", async () => {
    setClipboard(async () => {
      throw new Error("denied");
    });
    const { container, unmount } = mount(<Probe text="x" />);
    act(() => container.querySelector("button")?.click());
    await flush();
    expect(container.textContent).toBe("failed");
    unmount();
  });

  it("falls back to a hidden textarea and execCommand", async () => {
    setClipboard(undefined);
    const exec = vi.fn(() => true);
    (document as unknown as { execCommand: typeof exec }).execCommand = exec;
    const { container, unmount } = mount(<Probe text="fallback" />);
    act(() => container.querySelector("button")?.click());
    await flush();
    expect(exec).toHaveBeenCalledWith("copy");
    expect(container.textContent).toBe("copied");
    expect(document.querySelector("textarea")).toBeNull();
    unmount();
  });

  it("reports failure when the fallback cannot copy", async () => {
    setClipboard(undefined);
    (document as unknown as { execCommand: () => boolean }).execCommand = () => false;
    const { container, unmount } = mount(<Probe text="x" />);
    act(() => container.querySelector("button")?.click());
    await flush();
    expect(container.textContent).toBe("failed");
    unmount();
  });
});

describe("CopyButton", () => {
  it("labels the button and announces the result", async () => {
    setClipboard(async () => {});
    const { container, unmount } = mount(<CopyButton value="v" label="Copy install command" />);
    const button = container.querySelector("button") as HTMLButtonElement;
    expect(button.getAttribute("aria-label")).toBe("Copy install command");
    act(() => button.click());
    await flush();
    expect(container.querySelector('[aria-live="polite"]')?.textContent).toBe("Copied");
    unmount();
  });

  it("announces a failure", async () => {
    setClipboard(async () => {
      throw new Error("no");
    });
    const { container, unmount } = mount(<CopyButton value="v" label="Copy" />);
    act(() => container.querySelector("button")?.click());
    await flush();
    expect(container.querySelector('[aria-live="polite"]')?.textContent).toBe("Copy failed");
    unmount();
  });
});
