import { useCallback, useEffect, useRef, useState } from "react";

async function writeClipboard(text: string): Promise<void> {
  if (navigator.clipboard?.writeText) {
    await navigator.clipboard.writeText(text);
    return;
  }
  // Fallback for browsers or frames without the async clipboard API.
  const area = document.createElement("textarea");
  area.value = text;
  area.setAttribute("readonly", "");
  area.style.position = "fixed";
  area.style.opacity = "0";
  document.body.appendChild(area);
  area.select();
  const ok = document.execCommand("copy");
  area.remove();
  if (!ok) throw new Error("Copy failed");
}

export type CopyState = "idle" | "copied" | "failed";

/** Copies text and reports the result for 2 seconds. `onCopied` runs only when the copy worked. */
export function useCopy(resetAfterMs = 2000): { state: CopyState; copy: (text: string, onCopied?: () => void) => void } {
  const [state, setState] = useState<CopyState>("idle");
  const timer = useRef<number | undefined>(undefined);

  useEffect(() => () => window.clearTimeout(timer.current), []);

  const copy = useCallback(
    (text: string, onCopied?: () => void) => {
      writeClipboard(text)
        .then(() => {
          setState("copied");
          onCopied?.();
        })
        .catch(() => setState("failed"))
        .finally(() => {
          window.clearTimeout(timer.current);
          timer.current = window.setTimeout(() => setState("idle"), resetAfterMs);
        });
    },
    [resetAfterMs],
  );

  return { state, copy };
}
