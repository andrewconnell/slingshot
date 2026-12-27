import type { CodeSnippet } from "../content/types";
import { CopyButton } from "./CopyButton";

export function CodeBlock({ code }: { code: CodeSnippet }) {
  return (
    <div className="overflow-hidden rounded-xl border border-border-subtle bg-card">
      <div className="flex items-center justify-between border-b border-border-subtle py-1 pr-1 pl-4">
        <span className="font-mono text-xs text-muted">{code.language ?? "code"}</span>
        <CopyButton value={code.value} label={`Copy ${code.language ?? "code"} snippet`} />
      </div>
      <pre tabIndex={0} className="overflow-x-auto px-4 py-3.5 font-mono text-[13px] leading-relaxed text-content">
        <code>{code.value}</code>
      </pre>
    </div>
  );
}
