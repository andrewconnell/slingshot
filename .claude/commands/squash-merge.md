---
description: Squash-merge a GitHub PR using the repo's title + related-footer convention (with cross-repo autolinks).
argument-hint: <pr-number | owner/repo#number | pr-url> [extra related refs…]
---
# SQUASH-MERGE A PULL REQUEST

Squash-merge a pull request following this repo's established convention: a title that carries the PR number, and a `related` footer listing every issue and PR the work traces back to — using GitHub's cross-repo autolink form for references that live in a *different* repo than the one being merged.

## INPUTS

Parse `$ARGUMENTS`:

- **PR identifier** (required): a bare number (`217`), a fully-qualified ref (`owner/other-repo#116`), or a PR URL. A bare number targets **this** repo (the `nameWithOwner` from `gh repo view --json nameWithOwner`); a qualified ref / URL names the repo explicitly.
- **Extra related refs** (optional): any additional `#NNN` or `owner/repo#NNN` the user wants in the footer.

If no PR identifier is given, resolve the PR for the **current branch** (`gh pr view --json number,url`). If that fails, ask the user for the PR.

## CONVENTIONS

Manual work that cannot be done from the repo belongs in the PR body under one of two headings, so this command can find it deterministically:

```markdown
## Before merge
- [ ] gh variable set EXAMPLE_VARIABLE --body 'value'

## After merge
- [ ] gh variable delete OLD_VARIABLE
```

Prefix an item with `🚨 MERGE BLOCKER` when skipping it breaks the next deploy. Checked items (`- [x]`) are treated as already done and skipped.

A PR without these headings still works — step 8 falls back to the plan/spec file, the commit bodies, the linked issues, and inference over the diff — but those sources are fuzzier. Prefer the headings.

## INSTRUCTIONS

1. **Resolve** the target `<repo>` and `<num>`. Resolve **this** repo once with `gh repo view --json nameWithOwner -q .nameWithOwner` and refer to it as `<this-repo>` below. Fetch context: `gh pr view <num> --repo <repo> --json title,body,url,commits,state,mergeable,headRefName,closingIssuesReferences,files`. Abort with a clear message if the PR is not `OPEN` or not `MERGEABLE`.

1. **Compose the squash title** — exactly:

   ```text
   <PR title> (PR #<num>)
   ```

   e.g. `feat: add link expiry (PR #204)`. Do **not** invent or reword the PR title itself.

1. **Check the version impact** — but only when `<repo>` is `<this-repo>`. `scripts/which-units.mts` reads *this* repo's release config and has no notion of another repo's units — for any other repo, skip this step entirely and report "version impact: n/a — different repo" in the confirmation instead.

   The squash title is what release-please reads, so it decides the version bump. Nothing else in this command fetches, and the PR's branch may not exist in the local clone, so fetch the PR's head ref first, then run the check against it:

   ```bash
   git fetch -q origin "pull/<num>/head" main
   node scripts/which-units.mts \
     --base "origin/main" \
     --head FETCH_HEAD \
     --title "<PR title>"
   ```

   The `main` refresh matters: without it, a stale local `origin/main` moves the merge-base back and pulls unrelated commits into the diff, so the advisor can report units the PR never touched.

   Pass the **PR title without** the `(PR #<num>)` suffix — the suffix does not affect parsing, but keeping the input clean avoids confusion.

   Fold the result into step 9's confirmation block. Then **sanity-check the level against the diff** and speak up if it looks wrong:

   - a `fix:` that adds a new endpoint, MCP tool, CLI command, or config option is a `feat:`
   - a change to a Worker's request/response behavior, a removed CLI flag or MCP tool parameter, or a changed D1 schema that breaks existing data is breaking → needs `!`
   - `refactor:`, `chore:`, `style:`, `test:`, `ci:` and `build:` do **not** bump (`docs:` does not either). That is usually right, but flag it when the change actually alters behavior.

   Advise only — never block the merge on this. If the level looks wrong, the fix is to retitle the PR before merging. If the check can't run for any other reason (the fetch fails, the script errors), report "version impact: unavailable" in the confirmation and proceed — the advisor's own failure must never block a merge.

1. **Gather the related refs** for the footer, de-duplicated:
   - The PR's **own number**.
   - Every `related|closes|fixes #NNN` (or `owner/repo#NNN`) trailer found in the PR body **and** in the squashed commit messages (`.commits[].messageBody`).
   - Any linked tracking issue / sub-issue you can identify from that context.
   - Any **extra refs** the user passed in `$ARGUMENTS`.

1. **Resolve each ref's state and decide its trailer.** For every ref gathered in step 4, look it up in its owning repo:

   ```bash
   gh issue view <number> --repo <owning-repo> --json number,state,title
   ```

   `gh issue view` resolves pull requests too, and a PR reports `MERGED` where an issue reports `CLOSED` — treat any `MERGED` result as "this ref is a PR, not an issue; nothing to close". If a lookup fails (404, no access), carry the ref into the footer unchanged and report it as `state unknown`. A lookup failure must never block anything.

   Also read what GitHub will auto-close on its own, from `closingIssuesReferences` in step 1's output. That field reflects closing keywords in the **PR body**, not the squash message you are composing — they are two independent close paths, and an issue closed by either is closed. An issue already listed there needs no promotion.

   Present every `OPEN` ref and ask which this PR fully resolves. Emit those as `closes <ref>`; everything else stays `related <ref>`. **Default to `related`** when the user does not say — over-closing is worse than under-closing, since reopening is manual.

   Track cross-repo refs promoted to `closes` separately: **GitHub does not auto-close across repositories**, so `closes owner/repo#N` is inert on merge. Each one is a guaranteed entry in the post-merge re-check (step 12).

1. **Apply cross-repo autolink formatting** — this is the important part:
   - A ref whose home repo **is** `<repo>` (the merge target) → bare `#NNN`.
   - A ref whose home repo is a **different** repo → fully-qualified `owner/repo#NNN` so GitHub renders it as a cross-repo autolink (a bare `#NNN` would wrongly resolve inside `<repo>`).
   - When unsure which repo a ref belongs to, verify with `gh issue view <ref> --repo <candidate>` rather than guessing.
   - Example: squashing an `owner/other-repo` PR that traces back to a `<this-repo>` issue 169 → the footer needs `related <this-repo>#169`, not `related #169`.

1. **Build the body**: a concise 1–3 line summary of what the PR does (drawn from its body/intent — do not paste the whole description), then a blank line, then one `related <ref>` trailer per line, then a blank line, then every distinct `Co-Authored-By:` trailer from the squashed commits (`.commits[].messageBody`), one per line, in the order they first appear.

   `--body` replaces the message GitHub would build, which lists each commit with its trailers, so a trailer left out here never reaches the squash commit. Match trailers without regard to case (`Co-authored-by:` counts) and drop exact duplicates. When no commit carries one, omit the block.

1. **Harvest the manual actions.** Collect every step the operator must perform by hand, deduplicating across sources. Search these four sourced channels, in precedence order — an item found in an earlier channel wins:

   1. **PR body headings** — `## Before merge` / `## After merge` and close variants (`### After the merge`, `## Post-merge`, `## Pre-merge`). Capture both prose bullets and `- [ ]` task items; skip `- [x]`.
   1. **Linked plan/spec** — any `docs/superpowers/{plans,specs}/….md` path referenced in the PR body, plus the sibling path implied by it: a linked spec `…/specs/issue-NNN-…-design.md` implies the plan `…/plans/issue-NNN-….md`, and vice versa. Also try the paths matching the issue number in the footer refs or in `<headRefName>`. The PR body often links only one of the pair, and the `🚨 MERGE BLOCKER` is as likely to live in the plan as the spec.

      These files usually exist only on the PR branch, not on the base branch, so reading them from the working directory silently fails. Fetch each from the head ref instead:

      ```bash
      gh api "repos/<repo>/contents/<path>?ref=<headRefName>" \
        --jq '.content' | base64 -d
      ```

      Pull its `Manual steps at hand-off`, `operator checklist`, and `🚨 MERGE BLOCKER` blocks. **Report any path you could not read** — a silently-dropped source is indistinguishable from a clean harvest.
   1. **Squashed commit bodies** — `.commits[].messageBody` from step 1.
   1. **Linked issue bodies** — the issues already resolved in step 5.

   Then run **one bounded inference pass** over the diff:

   ```bash
   gh pr diff <num> --repo <repo> --name-only
   gh pr diff <num> --repo <repo>
   ```

   Look for changes implying out-of-repo action: a newly referenced `vars.*` / `secrets.*` with no creation anywhere, an integration removed while its credential is left behind, a `wrangler.*` change implying a deploy or a new binding to provision. **Cap inference at 3 items.** Tag each `inferred` and phrase it as a question, never an assertion — "the diff references `vars.EXAMPLE_FOO`; does that variable exist?" — so noise stays visually separable from sourced items and is cheap to dismiss.

   **Classify** each item:

   - **🚨 blocker** — an explicit `MERGE BLOCKER` marker is present, or skipping it breaks the next deploy.
   - **⚙️ after-merge** — items found under an "after merge" heading, or that are only meaningful once the squash lands.
   - **⏳ parallel-safe** — every other **pre-merge** item. These can be run now, in another terminal, while the merge proceeds.

   **Verify** what is mechanically checkable, using **read-only commands only** — `gh variable list`, `gh secret list`, `gh repo view`, file existence. Never run the checklist item itself.

   ```bash
   gh variable list --repo <repo> --json name -q '.[].name'
   gh secret list --repo <repo> --json name -q '.[].name'
   ```

   Every verification command must be scoped to `<repo>` — an unscoped check silently verifies whichever repository the working directory happens to point at, which can fabricate a false `✓` against the wrong repo.

   Mark each item `✓` (already satisfied), `✗` (confirmed not satisfied), or `–` (no mechanical check exists). Give `✓`/`✗` a one-line evidence string. **An item with no checkable form is `–`, never `✗`** — absence of a check is not evidence of failure.

1. **Confirm before merging.** Render **one** block and take **one** approval. Merging is irreversible and outward-facing — wait for explicit approval, and re-render then re-confirm if the user changes any ref, wording, or disposition.

   Order the block most-urgent-first:

   ```text
   🚨 BLOCKERS (2)
     ✗ gh variable set EXAMPLE_ID --body 'value'
         verified: not present in `gh variable list --repo …`
     ✓ gh variable set OTHER_ID --body '…'
         verified: already exists

   ⏳ PARALLEL-SAFE (2) — run these now, in another terminal
     – create the KV namespace in the Cloudflare dashboard
         no mechanical check
     ✗ inferred: the diff references `vars.EXAMPLE_FOO`; does that variable
       exist?
         verified: not present in `gh variable list --repo …`

   SUBJECT  <subject>
   BODY     <body>
   AUTHORS  Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>

   VERSION  contributes a `minor` bump to `slingshot` (currently 1.1.0)
   ISSUES   closes #320 · related #197 · related owner/other-repo#116
            · related #212 (state unknown)
   PLANS    removes docs/superpowers/plans/issue-320-20260805-….md

   $ gh pr merge 347 --repo <this-repo> --squash \
       --subject "…" --body "…" --delete-branch

   Proceed with merge? [y/N]
   ```

   Omit any bucket that is empty rather than printing a zero count, and omit the `PLANS` line when step 10 has no plan to remove. The `AUTHORS` line repeats the `Co-Authored-By:` trailers that end the body (step 7), so a missing one shows before the merge; print `AUTHORS  none` when the commits carry none.

   Render the version impact as a contribution, never as a final version — a standing release PR may already be higher, since release-please takes the max level across all unreleased commits.

   **This gate never hard-blocks** — the same "advise only" contract the version check follows. But when a 🚨 blocker is `✗`-verified, a bare "yes" is not enough: name the unsatisfied blocker and require an explicit "merge anyway" before proceeding. A `–` blocker needs no acknowledgment; the command has no evidence either way.

1. **Remove the plan, then merge.**

    Superpowers plans never reach `main` (`.claude/rules/SUPERPOWERS.md`). Skip this removal when `<repo>` is not `<this-repo>`, or when no path in step 1's `files` matches `docs/superpowers/plans/*.md`; report the skip. Step 8 has already read the plans from the head ref, so removing them now loses nothing — they stay recoverable from the PR's commits.

    Otherwise, delete every matching plan on the PR's head branch, in one commit, and push. A PR can carry several plans. Work in the branch's worktree when one has it checked out (`git worktree list --porcelain`), else in a throwaway worktree of `origin/<headRefName>` that you remove afterwards:

    ```bash
    git rm <plan paths…>
    git commit -m "docs: remove superpowers plan" -m "related #<num>"
    git push origin HEAD:<headRefName>
    ```

    Do not add `[skip ci]` to this commit. The push makes it the PR's new head, and the required checks (`test`, `zizmor`, `actions-lock`, `package-tests`) must report on it: a skipped required check stays pending and blocks the merge. Wait for them before merging:

    ```bash
    gh pr checks <num> --repo <repo> --required --watch
    ```

    If a required check fails, stop and report.

    If the worktree is dirty, the commit fails, or the push is rejected, stop and report — do not merge with the plan still on the branch, and never force-push.

    Then merge:

    ```bash
    gh pr merge <num> --repo <repo> --squash \
      --subject "<subject>" --body "<body>" --delete-branch
    ```

    `--delete-branch` removes the remote branch and attempts the local one. It is unreliable when the branch is checked out in a worktree, so step 11 finishes the job explicitly rather than trusting it.

    Capture the squash-commit SHA — steps 12 and 13 both need it, and step 12 writes it into a public comment:

    ```bash
    gh pr view <num> --repo <repo> --json mergeCommit -q .mergeCommit.oid
    ```

1. **Clean up the local branch and worktree.** Skip this entire step unless `<repo>` is `<this-repo>` **and** the local clone has the branch — a different repo's branch does not exist here. Report each skip; never swallow one silently.

    ```bash
    git worktree list --porcelain
    ```

    Find the worktree whose `branch` is `refs/heads/<headRefName>`, then:

    - **No worktree has it checked out?** That is the common case for a branch that was never worked on in a worktree. Skip the removal and go straight to `git branch -d <headRefName>`.
    - **Dirty?** If `git -C <worktree> status --porcelain` prints anything, **skip and report**. Never force; uncommitted work is not yours to discard.
    - **Is it the current working directory, or does the cwd sit inside it?** Skip, and tell the operator to `cd` out and run `/clean_gone`. A worktree cannot remove itself.
    - **Otherwise:**

      ```bash
      git worktree remove <worktree>
      git branch -d <headRefName>
      ```

    Finally, regardless of which branches above were taken:

    ```bash
    git fetch --prune
    ```

    `git branch -d` refuses to delete unmerged work. If it refuses, report the refusal and move on — **never** reach for `-D`.

1. **Re-check the referenced issues.** Re-resolve each ref from step 5:

    ```bash
    gh issue view <number> --repo <owning-repo> --json number,state,title
    ```

    Issues GitHub auto-closed show `✓`. Anything still `OPEN` that the operator marked resolved is listed as **one batch offer** — not one prompt per issue. Every cross-repo `closes` lands here by construction, since GitHub never auto-closes across repositories.

    On approval, for each accepted issue:

    ```bash
    gh issue comment <number> --repo <owning-repo> \
      --body "Resolved by <sha> (PR #<num>)."
    gh issue close <number> --repo <owning-repo>
    ```

    Comment first, then close — the comment is the audit trail, and a close without one is a dead end for whoever reads the issue later.

1. **Report** the resulting squash-commit SHA and confirm the merge. Summarize what cleanup actually happened, including anything skipped and why ("worktree left intact — uncommitted changes"). Note if a companion PR in another repo is now unblocked (e.g. a "merge only after …" gate).

1. **Print the after-merge checklist.** Print the `⚙️ after-merge` bucket from step 8 **last**, so it is the final thing on screen and does not scroll away behind the merge output:

    ```text
    ⚙️ AFTER MERGE (1)
      – gh variable delete OLD_VARIABLE
    ```

    Render each item as a copy-pasteable command wherever the source gave one. **Never execute them.** If the bucket is empty, say so in one line rather than printing an empty heading.

## SAFETY RULES

- **Never execute a manual checklist item** on the operator's behalf. Only read-only verification commands run automatically.
- **Never `git branch -D`.** Only `-d`. A refusal is information, not an obstacle.
- **Never `git worktree remove --force`.**
- **Never remove a worktree with uncommitted changes**, or the current working directory.
- **Never hard-block a merge.** Every check here is advisory; a blocker requires acknowledgment, not compliance.
- **Skip all local cleanup** when the merge target is a different repo.
- **Never merge with a superpowers plan still on the branch** in this repo; if removing it fails, stop and report.
- **Never close an issue without asking**, and never close one the operator did not mark as resolved.

## NOTES

- This command deletes the PR's remote branch, and — only when merging in this repo — its local branch and `.claude/worktrees/` worktree, under the guards in step 11. A dirty worktree is always left intact. For bulk cleanup of branches already marked `[gone]`, use `/clean_gone`.
- Superpowers plans are working files: step 10 removes them from the PR branch so they never reach `main`. ADRs and specs link to the PR, not the plan.
- Keep the title's `(PR #<num>)` suffix even when GitHub would otherwise add its own `(#<num>)`, so the message is correct when merged via the CLI.
