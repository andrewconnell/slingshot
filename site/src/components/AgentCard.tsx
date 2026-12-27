import type { AgentRunbook } from "../content/types";
import { CopyButton } from "./CopyButton";
import { Icon } from "./Icon";
import { InlineText } from "./InlineText";

/**
 * The agent path of the quick start: what to hand an agent, and the
 * runbook link. `title` replaces the card's own heading.
 */
export function AgentCard({ agent, title = agent.title }: { agent: AgentRunbook; title?: string }) {
  return (
    <aside aria-labelledby="agent-runbook-title" className="rounded-2xl border border-border-subtle bg-card p-5 sm:p-6">
      <div className="flex items-center gap-3">
        <span className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-chip text-accent">
          <Icon name="bot" className="size-5.5" />
        </span>
        <h3 id="agent-runbook-title" className="text-lg font-semibold tracking-tight">
          {title}
        </h3>
      </div>
      <p className="mt-3 leading-relaxed text-muted">
        <InlineText text={agent.text} />
      </p>
      <div className="mt-4 flex items-start rounded-xl border border-border-subtle bg-chip py-1 pr-1 pl-3.5">
        <p className="min-w-0 flex-1 py-2 font-mono text-[13px] leading-relaxed wrap-anywhere">{agent.prompt}</p>
        <CopyButton value={agent.prompt} label="Copy agent prompt" event="site/copy_agent_prompt" className="ml-1" />
      </div>
      <a
        href={agent.runbook.href}
        className="mt-4 inline-flex min-h-10 items-center gap-2 rounded-lg text-[15px] font-semibold underline decoration-accent decoration-2 underline-offset-4 hover:decoration-accent-hover"
      >
        {agent.runbook.label}
        <Icon name="arrow-right" className="size-4" />
      </a>
    </aside>
  );
}
