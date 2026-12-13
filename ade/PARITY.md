# Vagrant / Orca parity checklist

Reference: [Orca feature inventory](https://github.com/stablyai/orca) and
[worktree model](https://github.com/stablyai/orca/blob/main/docs/site/content/docs/model/worktrees.mdx).
Vagrant keeps Pi as its first-class agent, uses an independent implementation,
and does not claim equivalence to the complete Orca distribution.

| Product surface | This branch | Exit check before calling it equivalent |
| --- | --- | --- |
| Project/workspace navigation | Multiple explicitly configured local Git repositories; workspace filter; separate worktrees and branches; bulk creation; all-or-nothing reversible archive/restore within the selected repository; pinned workspace cards with task phase and plain-text handoff notes in the desktop workbench and CLI. | Import existing worktrees, user-defined task groups and cross-host switcher. |
| Pi chat and direct terminal | Pi RPC events, cancel, restart, and explicit handoff to the same saved session; a user-operated shell pane. | Test session handoff on macOS and Linux; full terminal resize/TUI and accessibility parity. |
| Editor and explorer | Workspace-scoped file listing/search/editor; concurrent writes guarded by revision. | Full language UI, highlights, code intelligence, image/PDF previews, and editing ergonomics parity. |
| Review, Git, PR | Per-file diff, anchored comments, local commit gated by reviewed tree, draft text, explicit read-only GitHub PR and issue lookups, plus check runs and commit statuses bound to the selected PR head. | Live provider login, PR creation/update, publishing, action reruns, live verification and review comment feedback, plus partial staging. |
| Remote | Loopback-only browser and MyGo access over user-managed SSH. An encrypted OpenSSH loopback fixture checks pinned host identity, running Pi and terminal recovery, and missed-output replay after manually recreating the tunnel. | Native host pairing, automatic SSH tunnel reconnection, host failover, fleet administration, and provisioned cloud environments. |
| UI automation and design | Optional Chromium source extension captures a manually selected localhost element’s selector and styles. No agent-controlled browser actions. | Safe workspace-scoped browser preview and user-driven element/style inspection. |
| Parallel coordination | Users can start several isolated Pi workspaces and create task batches. | Managed coordination, dependency/status tracking, result comparison and explicit approval gates for follow-on runs. |
| Command line | Explicit local repo/list/create/status/diff/prompt/stop/commit commands. | CLI parity for all UI actions and an audited integration boundary. |
| Native apps and events | Responsive local web interface and a MyGo desktop preview with the system WebView. | Signed desktop and mobile apps, device pairing, push alerts, mobile emulator, dictation, usage/account UI. |
| Integrations and plugins | No new external grants or background agent runs. | Approved Slack/Linear/GitHub adapters, trusted plugin mechanism, and bounded trigger workflows with owner controls. |

A checked test fixture verifies repository/workspace behavior; do not confuse it
with end-to-end verification against a user's credentials, remote machine,
mobile app or live provider. Keep those test results separate.

逐项实现和验收以 [全功能对齐目标](ORCA-GOAL.md) 为准。上表只概括主要产品面。
