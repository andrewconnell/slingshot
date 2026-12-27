import { trackEvent, type EventName } from "../lib/analytics";
import { useCopy } from "../lib/useCopy";
import { Icon } from "./Icon";

interface CopyButtonProps {
  value: string;
  /** What is being copied, for screen readers: "Copy install command". */
  label: string;
  className?: string;
  /** The analytics event a successful copy sends, if any. */
  event?: EventName | undefined;
}

export function CopyButton({ value, label, className = "", event }: CopyButtonProps) {
  const { state, copy } = useCopy();
  const done = state === "copied";
  return (
    <button
      type="button"
      onClick={() => copy(value, event && (() => trackEvent(event)))}
      className={`inline-flex size-9 shrink-0 items-center justify-center rounded-lg text-muted transition-colors hover:bg-chip hover:text-content ${className}`}
      aria-label={label}
      title={label}
    >
      <Icon name={done ? "check" : "copy"} className={`size-4.5 ${done ? "text-status-green" : ""}`} />
      <span className="sr-only" aria-live="polite">
        {state === "copied" ? "Copied" : state === "failed" ? "Copy failed" : ""}
      </span>
    </button>
  );
}
