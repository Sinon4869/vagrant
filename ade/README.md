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

From the Vagrant checkout, prepare the [shadcn workbench](ui/README.md):

```sh
npm --prefix ade/ui ci
npm --prefix ade/ui run build
```

Then run:

```sh
node ade/server.mjs /path/to/your/repository /path/to/another/repository
```

Open http://127.0.0.1:4312. Create a workspace from a branch/tag/commit, enter a
task, then inspect the changes in **变更审阅**. You can keep several user-started
tasks running at once (four workers by default). When satisfied, use **提交已审阅改动**
to commit the snapshot to the workspace branch. Git needs a configured author
name and email. Vagrant does not push, merge, or open PRs itself.

- `VAGRANT_PI_BIN`: path to the Pi binary, default `pi` on PATH.
- `VAGRANT_PI_MODEL`: optional Pi model selector, e.g. a configured `provider/model`.
- `VAGRANT_ADE_HOME`: private state directory; defaults under `~/.vagrant-ade/`.
  Keep it outside configured repositories. Workspaces and sessions are stored in separate repository subdirectories. A legacy custom directory with state.json is still accepted for its single repository.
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
app available via `pnpm dev:legacy`. It does not migrate the legacy Next.js
database. Consult the [Orca capability checklist](PARITY.md) for verified
coverage and remaining gaps.

## Developer desktop launcher

The same workbench can run in a desktop window (requires Node.js and Electron's
supported OS dependencies):

```sh
npm ci --prefix ade/desktop
npm --prefix ade/desktop start -- /path/to/repository
```

With no repository argument, the launcher opens a folder picker. It grants no
native APIs to the web renderer, denies new windows and browser permission
requests, and does not allow navigation out of its own loopback service.
This is a development launcher, not a signed installer or a native mobile app.

## Terminal handoff

Stop the Pi run or wait for it to finish, then choose **切到 Pi 终端**.
The workbench releases the session and copies a command to open the
same Pi session file. Close the external Pi session before returning control.
Run the command on the same machine that hosts the workbench. The human shell
pane is not exposed to Pi. Linux uses a real PTY when util-linux script is
available; on other hosts the pane is a labeled, line-oriented Bash pipe.
The browser pane does not emulate full-screen TUIs. Set `VAGRANT_DISABLE_TERMINAL=1` when you do not need it.

## CLI and user-managed remote host

Run `node ade/cli.mjs help`. To commit from the CLI, first run `diff ID`
and explicitly pass the returned review stamp to `commit ID STAMP MESSAGE`.

On a trusted host where Vagrant, Git and Pi are already configured, run the
following **on that host** using the paths that exist there:

```sh
PORT=4312 node ade/server.mjs /path/to/repository
```

On your development computer, connect with your existing SSH account:

```sh
ssh -N -L 127.0.0.1:4312:127.0.0.1:4312 your-host
```

Open `http://127.0.0.1:4312` on your development computer. Keep the port
local-only on both ends and use the same number in the tunnel. Do not put the
service directly on the internet or behind a public reverse proxy: it assumes
a trusted single-user machine. This recipe does not create servers, open public
ports, store SSH keys or verify the remote environment. Mobile access requires
an authorized local route and is not an app or push-notification integration.

## Local design capture extension

A separate Chromium developer extension is in `ade/design-extension`.
It is not preinstalled. If you choose to load this reviewed source as an
unpacked local extension, open your own localhost preview and invoke it only
on the current tab. Select one element, reopen the popup, then copy its
selector, size and allowed CSS values. It has no background access, network
transfer, form-field capture or agent-controlled browser actions. This is
not a replacement for Orca's integrated browser and live inspector.

## Verify

```sh
node --test ade/test/*.test.mjs
node ade/test/real-pi-smoke.mjs
```

The test suite exercises both the HTTP workflow and deterministic local fixtures. The second exercises the
actual installed Pi binary against an isolated, synthetic repository and a
local model-protocol fixture; it does not use real provider credentials.
