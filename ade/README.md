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
coverage and remaining gaps, and the [strategy and benchmarks](STRATEGY.md)
for the ongoing roadmap.

## MyGo desktop preview

The desktop preview uses MyGo's system WebView and native repository picker. It
keeps the same shadcn UI and Node.js runtime. See the [desktop build and smoke
guide](desktop/README.md).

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

On a trusted host where Vagrant, Git and Pi are already configured, run
the workbench on loopback. If the local SSH forward uses a different port,
explicitly name that one additional loopback port on the server:

```sh
PORT=4312 VAGRANT_SSH_LOCAL_PORT=14312 node ade/server.mjs /path/to/repository
```

On your development computer, use an existing authorized SSH account and a
host key you've verified through a trusted source. SSH will reject an unknown
or changed key with these options:

```sh
ssh -N -o ExitOnForwardFailure=yes -o StrictHostKeyChecking=yes \
  -L 127.0.0.1:14312:127.0.0.1:4312 your-host
```

Open `http://127.0.0.1:14312` locally in the browser, or
`VagrantADE --connect http://127.0.0.1:14312` to load the same workbench in MyGo.
`VagrantADE --check-connection http://127.0.0.1:14312` checks reachability
and the workbench protocol without starting a GUI or accessing a repository.
If both ends use the same port, omit `VAGRANT_SSH_LOCAL_PORT`. Only the server's
own loopback endpoint and the one explicitly configured loopback port are
accepted. The tunnel does not change the workbench's bind address.

Keep both ends local-only. Do not put the service directly on the internet or
behind a public reverse proxy: it assumes a trusted single-user machine.
MyGo does not manage SSH credentials, install a remote server, or authenticate
the host itself. SSH verifies the host key; the workbench health check merely
verifies that the configured endpoint speaks Vagrant's protocol.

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

### 将项目测试绑定到候选快照

在运行 ADE 的同一台电脑上，先停止 Pi、退出人工交接，再运行：

```bash
node ade/cli.mjs list
node ade/cli.mjs test <工作区ID> "单元测试" -- npm test
```

CLI 在指定候选工作区运行你明确输入的命令，最长 10 分钟；不经 shell 自动展开，
不会自动运行仓库配置或代理建议的测试。只对可信项目执行。命令输出留在本机终端，
工作台保存标签、退出码、耗时和 Git 快照。代码在运行前后不一致、运行中断或超时，
都不会产生通过／失败记录；记录后的代码改动会把旧结果标为过期。
刷新验证结果，或重新生成候选对照，即可看到同一版本的 Git 检查和项目测试。
这是本机测试记录，不是远程 CI 证明；忽略文件、依赖和运行环境不包含在 Git 快照中。

### 验证后提交

shadcn 工作台默认要求当前快照的 Git 补丁检查及本机项目测试均通过，才允许提交。
未运行、失败、过期或项目测试仍在执行时，验证提交不会创建提交，也不会更改当前分支。
对纯文档等无需项目测试的改动，可明确取消勾选；这个例外只适用于当前审阅版本。
这仅约束工作台的验证提交，不替代仓库 CI 或 Git 分支保护，提交也不会推送。

CLI 可使用同一约束：

```bash
node ade/cli.mjs check <工作区ID>
node ade/cli.mjs test <工作区ID> "单元测试" -- npm test
node ade/cli.mjs diff <工作区ID>
node ade/cli.mjs commit <工作区ID> <审阅印记> --verified "fix: resolve the issue"
```

### 任务进度卡

在桌面工作台点「编辑进度」，可标记待办、进行中、受阻、待审阅、已完成；写下交接说明，
或置顶工作区。侧栏可按阶段筛选，置顶优先，其余工作区按最近活动排序。任务阶段和 Pi 执行状态分开。
卡片不会改变 Git、启动 Pi 或把说明加入对话。参考 [Orca 的工作区进度记录](https://orca.dev/docs/cli/worktree-checkpoints)。

命令行连接已经启动的受信任工作台（默认本机 4312）：

```sh
node ade/cli.mjs card ID
node ade/cli.mjs card-set ID REVISION blocked "等待确认测试环境" --pin
```

先读取最新 revision，写入会拒绝旧版本，避免覆盖另一端的更新。同一个工作台数据目录只由一个运行实例负责。
不要把密钥或密码写入交接说明。

### 批量归档和恢复

在侧栏开启「批量管理」，勾选同一仓库、处于同一归档状态的工作区，再核对确认名单。
一次最多 30 个；归档只改变可见性与可编辑状态，保留 Git 分支、未提交文件、会话和进度卡。
开启「显示已归档」可批量恢复。遇到正在运行的 Pi、打开的人工终端、状态在另一端改变，
或恢复时文件夹已不在，整批拒绝，不会只做一半。

```sh
node ade/cli.mjs archive-batch ID1 ID2
node ade/cli.mjs restore-batch ID1 ID2
```

### 查看 GitHub PR 的 CI

先在运行工作台的可信主机安装并登录官方 GitHub CLI，且仓库的 origin 是单一 GitHub.com 地址。
在「变更审阅 → GitHub 查询」选择 PR、填编号，点击「查询 CI」。工作台先读取该 PR 的当前 head
提交，再只读查询同一 SHA 的 [Check runs](https://docs.github.com/en/rest/checks/runs) 和
[Commit statuses](https://docs.github.com/en/rest/commits/statuses)。不上传工作区文件、差异或提示词，
也不自动查询、重跑检查或改动 PR。

界面列出 CI 对应的远端提交、本地 HEAD、查询时间以及通过、失败、运行中等状态。即使本地 HEAD
相同，未提交改动也不算被 CI 覆盖。每类最多列出 30 条；不可用、格式不符或分页未全都会明确标注。
fork 的检查仅限目标仓库可见范围。CI 不代表满足合并规则，也不会替代本机快照验证。

### SSH 隧道短暂断开时

浏览器或 MyGo 工作台的会话区会显示重连状态。只要运行 Vagrant 的主机和 Pi 进程仍在线，
连接恢复后会从最后收到的事件序号补发输出，更新任务状态和改动预览，不会自动重发上一次提示。
如果断开期间事件超出服务端保留范围，工作台会明确提示，并展示当前保留的记录。
重新建立 SSH 隧道仍由操作者负责；关闭浏览器不会停止跑在主机上的 Pi。
短时重连会恢复同一人工终端的输出；超过终端自身的断连保留期限后，旧终端会关闭。
真实 OpenSSH 回环测试覆盖了 Pi 和终端接回，但没有验证不同机器、睡眠唤醒或内嵌网页浏览器。
本机制不负责跨机器迁移，也不能让一个已停止运行的 Pi 进程继续原任务。
