# Superpowers Workflow Conventions

Project-specific overrides for the `superpowers:*` skills (brainstorming, writing-plans, executing-plans, using-git-worktrees, subagent-driven-development, etc.).

These are **project instructions** and therefore take precedence over the defaults baked into any superpowers skill. When a skill's built-in behavior conflicts with a rule below, follow the rule below.

## Issue number is required

Every branch, plan, and spec produced by a superpowers workflow is tied to a GitHub issue. Determine the issue number the same way `COMMITS.md` does — from the branch name, the task being executed, or an explicitly mentioned number.

If the work has no tracked issue, **stop and ask** rather than inventing a number or falling back to a bare date. Don't guess.

Throughout this file, `###` is the issue number **zero-padded to three digits** — `3` → `003`, `72` → `072`, `142` → `142`. Pad it even when the number is already short; `issue-72-` and `issue72-` are both wrong. When work spans several issues, join the padded numbers with `.` in ascending order: `issue-022.097.118.119-`.

## 1. Plan & spec filenames

When a skill generates a plan or spec markdown file, prefix the filename with the issue number **and** the date, overriding any skill default that uses a bare date prefix:

```
issue-###-YYYYMMDD-<slug>.md
```

- `YYYYMMDD` — the date the file is created
- Example: `issue-142-20260708-comment-rewrite-tooling.md`

**Specs MUST end with a `-design` suffix; plans MUST NOT.** A plan and its spec otherwise share an identical basename and differ only by directory, which makes bare-filename references ambiguous and easy to mis-resolve:

```
docs/superpowers/plans/issue-142-20260708-comment-rewrite-tooling.md
docs/superpowers/specs/issue-142-20260708-comment-rewrite-tooling-design.md
```

Apply the suffix even when the slug already contains the word "design".

## 2. Always execute plans in a worktree

Plan execution (`executing-plans`, `subagent-driven-development`) MUST happen in an isolated git worktree — never directly in the primary working directory. Invoke `using-git-worktrees` to create it before starting execution, even when the skill treats the worktree as optional.

Worktrees live under `.claude/worktrees/` to match existing repo layout.

## 3. Always work on an issue-prefixed branch

All superpowers work happens on a dedicated branch named:

```
issue-###-<slug>
```

- Example: `issue-142-comment-rewrite-tooling`
- Never commit superpowers work directly to `main` or to a long-running integration branch.

### Base branch

The `issue-###-` prefix governs the branch **name**, not what it branches **from**. Per `CLAUDE.md` → *Branching Strategy*, branch all work — feature and content — from `main`:

```bash
git worktree add .claude/worktrees/issue-###-<slug> \
  -b issue-###-<slug> main
```

## 4. Plans never reach `main`

See ADR [0004](../../docs/adrs/0004-superpowers-plans-never-reach-main.md).

A plan is a working file for the PR that executes it. The spec holds the what and why, ADRs hold the decisions, and the PR holds the how — so once the PR lands, the plan has nothing left to say, and a stale copy on `main` only pollutes searches with drifted paths and snippets.

- `/squash-merge` deletes the PR's plan file(s) from the branch as its last step before merging. The plan stays recoverable from the PR's commits.
- ADRs and specs link to the PR that landed the work, never to a plan path: `- PR: [#NNN](https://github.com/andrewconnell/slingshot/pull/NNN)`. When the work landed without a PR, link the issue instead.
- Specs are kept. Only `docs/superpowers/plans/` is purged.
