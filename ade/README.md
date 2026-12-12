# Vagrant / Pi Workbench

Vagrant uses a Git worktree as the unit of work. Each task has a branch, a
working copy, a resumable Pi conversation, and a reviewable Git patch. People
start sessions explicitly, can stop them, and decide what gets committed.

## Start

Requirements: Node.js 22+, Git, and [Pi](https://github.com/earendil-works/pi).
The checked runtime uses Pi 1.10.0 and the RPC `agent_settled` event. Install and
configure Pi yourself using its [provider setup](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/providers.md).
The workbench does not receive or store API keys itself; Pi uses your own
configured provider. A model provider can receive prompts and any repository
content the model reads, so only use suitable repositories and providers.

From the Vagrant checkout:

```sh
node ade/server.mjs /path/to/your/repository
```

Open http://127.0.0.1:4312. Create a workspace from a branch/tag/commit, enter a
task, then inspect the changes in **变更审阅**. You can keep several user-started
tasks running at once (four workers by default). When satisfied, use **提交已审阅改动**
to commit the snapshot to the workspace branch. Git needs a configured author
name and email. Vagrant does not push, merge, or open PRs itself.

- `VAGRANT_PI_BIN`: path to the Pi binary, default `pi` on PATH.
- `VAGRANT_PI_MODEL`: optional Pi model selector, e.g. a configured `provider/model`.
- `VAGRANT_ADE_HOME`: private state directory; defaults under `~/.vagrant-ade/`.
  Keep it outside your repository and use a separate directory per repository.
- `PORT`: local port, default 4312. Use the exact `127.0.0.1` URL printed at startup.

## What it takes from other products

- [Orca worktrees](https://github.com/stablyai/orca/blob/main/docs/site/content/docs/model/worktrees.mdx):
  worktree-first navigation; each task scopes its session and changes.
- [GitButler](https://github.com/gitbutlerapp/gitbutler):
  reviewing before publishing is a first-class interaction. Vagrant previews
  one complete worktree snapshot here, not hunk staging or virtual branches.
- [Pi RPC](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/rpc.md):
  structured streaming, resumable per-workspace sessions, and stop controls
  instead of scraping a terminal pane. Runs settle before entering review.

## Safety and scope

The server is for a **trusted single-user computer** and listens on loopback.
A worktree is Git isolation, not a filesystem sandbox. Run only trusted local
repositories and Pi configurations under an appropriately restricted account.
The launcher disables shell tools, extensions, MCP, skills, prompt templates,
and repository context-file loading. Review commits one exact snapshot and
rejects stale changes; it rejects pre-staged changes rather than replacing them.
The app does not run tests suggested by a model automatically. Keep server and
state off the public network. Do not run two workbench processes against the
same state directory.

This branch rewrites the primary entry point and keeps the legacy Next.js
app available via `pnpm dev:legacy`. The new runtime does not migrate the old
project database. Not shipped here: native desktop packaging, SSH and cloud
workspaces, embedded terminal/editor/preview, multiple repository tabs, and
first-class PR/issue management. Full Orca parity is not claimed.

## Verify

```sh
node --test ade/test/*.test.mjs
node ade/test/real-pi-smoke.mjs
```

The first suite uses a deterministic CLI fixture. The second exercises the
actual installed Pi binary against an isolated, synthetic repository and a
local model-protocol fixture; it does not use real provider credentials.
