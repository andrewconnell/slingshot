import { useId, useRef, useState, type KeyboardEvent } from "react";
import type { EventName } from "../lib/analytics";
import { CopyButton } from "./CopyButton";

export interface CommandTab {
  /** Tab label, such as "Terminal" or "Agent". */
  label: string;
  value: string;
  /** "command" and "snippet" stay on one line and scroll, and a command shows a "$"; "prompt" wraps like prose. */
  kind: "command" | "snippet" | "prompt";
  /** Copy button label for screen readers. */
  copyLabel: string;
  /** The analytics event a successful copy sends. */
  event?: EventName;
}

function Chip({ tab }: { tab: CommandTab }) {
  const oneLine = tab.kind !== "prompt";
  return (
    <div className="flex items-start rounded-xl border border-border-strong bg-card py-1 pr-1 pl-4 text-left">
      {tab.kind === "command" && (
        <span aria-hidden="true" data-markdown-ignore="" className="mt-2 mr-3 shrink-0 font-mono text-sm leading-6 text-muted select-none">
          $
        </span>
      )}
      <code
        // a long line scrolls sideways, so keyboard users must be able to reach it
        {...(oneLine ? { tabIndex: 0 } : {})}
        className={`min-w-0 flex-1 py-2 font-mono text-sm leading-6 text-content ${
          oneLine ? "overflow-x-auto whitespace-nowrap [scrollbar-width:none]" : "whitespace-normal wrap-anywhere"
        }`}
      >
        {tab.value}
      </code>
      <CopyButton value={tab.value} label={tab.copyLabel} event={tab.event} className="ml-2" />
    </div>
  );
}

/**
 * A copyable command chip. With more than one tab it becomes a small tab set,
 * with arrow-key navigation between tabs.
 */
export function CommandChip({ tabs, className = "" }: { tabs: CommandTab[]; className?: string }) {
  const [active, setActive] = useState(0);
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  const id = useId();

  if (tabs.length === 0) return null;
  if (tabs.length === 1) return <div className={className}><Chip tab={tabs[0]} /></div>;

  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    const keys: Record<string, number> = { ArrowRight: 1, ArrowLeft: -1 };
    if (event.key === "Home" || event.key === "End" || event.key in keys) {
      event.preventDefault();
      const next =
        event.key === "Home" ? 0 : event.key === "End" ? tabs.length - 1 : (active + keys[event.key] + tabs.length) % tabs.length;
      setActive(next);
      refs.current[next]?.focus();
    }
  };

  return (
    <div className={className}>
      <div role="tablist" aria-label="Ways to start" className="mb-2 inline-flex rounded-lg border border-border-subtle bg-surface p-0.5">
        {tabs.map((tab, i) => (
          <button
            key={tab.label}
            ref={(el) => {
              refs.current[i] = el;
            }}
            type="button"
            role="tab"
            id={`${id}-tab-${i}`}
            aria-selected={i === active}
            aria-controls={`${id}-panel`}
            tabIndex={i === active ? 0 : -1}
            onClick={() => setActive(i)}
            onKeyDown={onKeyDown}
            className={`min-h-9 rounded-md px-3.5 text-sm font-medium transition-colors ${
              i === active ? "bg-card text-content shadow-sm" : "text-muted hover:text-content"
            }`}
          >
            {tab.label}
          </button>
        ))}
      </div>
      <div role="tabpanel" id={`${id}-panel`} aria-labelledby={`${id}-tab-${active}`}>
        <Chip tab={tabs[active]} />
      </div>
    </div>
  );
}
