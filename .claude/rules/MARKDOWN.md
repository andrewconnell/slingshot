# Writing Markdown

## Ordered lists

Number every item of an ordered list `1.` and let the renderer count. Never number the items by hand (`1.`, `2.`, `3.`).

```markdown
1. Create the project
1. Add the dependency
1. Run the build
```

Inserting, removing or reordering an item then never means renumbering the rest, and the diff shows only the line that changed. This applies to every markdown file in the repo: articles and other content, docs, specs, ADRs, README and CLAUDE.md files.
