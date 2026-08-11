# Issue tracker: local Markdown and Zettel records

Work for this repository is tracked in its existing local planning artifacts under `docs/`, not in GitHub Issues and not in a parallel `.scratch/` tracker.

## Conventions

- Follow the board, roadmap, spec, plan, or finding named by the current task. Common homes include `docs/task-board.md`, `docs/roadmap.zettel`, `docs/superpowers/specs/`, and `docs/superpowers/plans/`.
- Do not invent a new tracker or duplicate a task into another artifact. If no destination is named and the existing documents do not make ownership clear, ask which record owns the work.
- Treat ordinary Markdown files as repository documents and edit them in the task's dedicated worktree.
- Treat every `.zettel` directory as an append-only collaborative record. Read and write it only through the `zettel` CLI, using a fresh session seat and the workflow in `AGENTS.md`.
- Never use `gh issue`, GitHub labels, or pull requests as the repository's issue database.

## When a skill says “publish to the issue tracker”

Publish into the existing local artifact that owns the feature. For a Zettel record, append through the CLI; for a Markdown plan or board, update that file. Ask before creating a new tracking artifact when ownership is ambiguous.

## When a skill says “fetch the relevant ticket”

Read the referenced Markdown file, or use `zettel read <dir>` plus `zettel read <dir> --comments` for a Zettel record.
