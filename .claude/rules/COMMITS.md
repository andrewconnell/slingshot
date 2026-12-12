# Commit Message Issue References

Commits that are part of tracked work must reference their GitHub issue in the footer, so history stays traceable back to the issue.

## Rule

Before committing, determine whether the change belongs to a tracked issue — infer it from the branch name, the current task/plan being executed, an explicitly mentioned issue number, or the work item being implemented. If it does, add a footer trailer:

- `related #NNN` — the commit contributes to the issue but doesn't, by itself, resolve it. Use this for most commits in multi-commit work.
- `closes #NNN` / `fixes #NNN` — **only** when this commit on its own fully resolves the issue and nothing else is needed to close it. (These auto-close when the commit reaches the default branch.)

One trailer per issue if a commit legitimately spans more than one.

Place the trailer(s) in the footer, below the Conventional-Commit body but before the `Co-Authored-By` line:

```
feat(redirect): serve the root destination

- redirect `/` to the domain's root destination
- fall back to the plain 404 page when none is set

related #22
```

## Scope — tag per commit, not per branch

A single branch often mixes issue work with unrelated chores (tooling, docs, config). Only add a reference to the commits that actually belong to the issue; leave unrelated commits unreferenced.

## When there is no issue

If the work isn't tracked by an issue (ad-hoc fix, incidental chore), don't invent a reference. If you're unsure whether an issue exists for the work, ask rather than guessing a number.
