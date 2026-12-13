# Vagrant ADE：MyGo 桌面预览

用 [MyGo](https://github.com/egoist/mygo) 创建原生窗口和 Git 仓库选择器。
窗口用系统 WebView 显示现有 React/shadcn 工作台，保留 Pi、终端、审阅、候选对照和本地验证。
这轮迁移的是桌面外壳：既有 ADE 服务还跑在 Node.js 中，没有重写成 Go。

## 构建与运行

需要 Go 1.27.3+、Node.js 24、Git；使用编码助手时另需已配置的 Pi。先在仓库根目录执行：

```sh
npm --prefix ade/ui ci --ignore-scripts
npm --prefix ade/ui run build
node ade/desktop/stage.mjs
cd ade/desktop
go test ./...
go build -trimpath -o VagrantADE .
./VagrantADE /path/to/trusted-repo
```

不传仓库路径时由 MyGo 显示系统目录选择器。Go 可执行文件嵌入生产版前端及本机服务，
无需源码检出；Node.js 仍为运行依赖。可通过 VAGRANT_NODE_BIN 指定 Node.js 的绝对路径。
没有内嵌模型、Pi 或账号数据。工作台服务仅监听本机随机端口，退出应用时关闭。

桌面启动不读取 shell 配置文件。它按继承的绝对 PATH、macOS 的 /opt/homebrew/bin、
用户的 ~/.local/bin 和系统标准目录查找工具，移除相对 PATH 项。Node.js 和 Git 是启动必需项；
缺 Pi 时文件、人工终端、Git 和审阅仍可用，且工作台会提示如何配置。
非标准安装可从终端指定 VAGRANT_NODE_BIN 和 VAGRANT_PI_BIN（绝对路径），然后直接运行 VagrantADE。
仅在 shell 配置里设置变量不会让已从 Finder 打开的程序读取它。

运行 `./VagrantADE --doctor` 查看 Node.js、Git、Pi 的实际路径与版本，或加 `--json` 获取机器可读结果。
任一依赖有问题时返回状态 1。诊断用各工具的 `--version`，不连接模型账号。
Pi 命令可用并不代表模型已配置，也不代表系统原生窗口已验证。

Apple Silicon 的预览版 .app 可由 MyGo CLI 生成。在完成上面的 UI 构建和资产准备后，
在 `ade/desktop` 执行：

```sh
go run github.com/egoist/mygo/cmd/mygo@v1.0.0-beta.12 build -platform darwin/arm64 -skip-dmg -skip-notarize -o build
```

Linux 的 WebView 依赖请参阅 [MyGo 官方安装说明](https://mygo.run/zh/docs/getting-started)。
在没有图形环境时可用 `./VagrantADE --smoke /path/to/trusted-test-repo`，
验证可执行文件内嵌的服务和生产 UI 能启动。它不测试系统 WebView。Mac 交叉编译
不等于 Mac 真机启动。预览版不提供 Developer ID 签名或公证。

如需验证内嵌服务能在精简 PATH 下启动真实 Pi，而不连接付费模型，在打包资产之后、
从 `ade/desktop` 运行：

```sh
VAGRANT_TEST_NODE="$(command -v node)" VAGRANT_TEST_PI="$(command -v pi)" \
  go test -run TestPackagedDesktopPiSessionWithReducedPath -v
```

这项测试用临时仓库和本机模拟模型，覆盖内嵌生产页面、创建工作区及收到 Pi 回复。


## 连接已建立的 SSH 隧道

先按 [远程工作台](../README.md) 说明在可信主机启动 Vagrant，并用 OpenSSH 建立仅绑定
127.0.0.1 的转发。再运行：

```sh
./VagrantADE --check-connection http://127.0.0.1:14312
./VagrantADE --connect http://127.0.0.1:14312
```

此模式不启动本机 Node 或 Pi，不替你建立 SSH。打开新连接前须退出已有窗口；
关闭 MyGo 窗口不会关闭远端工作台或正在运行的 Pi。隧道中断后，手动重建同一地址和端口，
页面会补回遗漏的会话事件。原生窗口、系统睡眠和自动重建隧道没有从该测试推断为已验收。

在仓库根目录可执行真实协议回归。该测试只用本机临时端口、一次性密钥、固定目标的
SSH 测试服务，不接触任何真实账号或主机。默认用 Pi 替身；可指定官方 Pi 连接临时模型替身：

```sh
tmp="$(mktemp -d)"
(cd ade/desktop && go build -o "$tmp/vagrant-ssh-fixture" ./test/sshfixture)
VAGRANT_SSH_FIXTURE="$tmp/vagrant-ssh-fixture" VAGRANT_SSH_REAL_PI="$(command -v pi)" \
  node --test ade/desktop/test/ssh-tunnel.test.mjs
```


## GitHub 预览发布

独立开发分支的 CI 构建 macOS Apple Silicon/Intel、Windows x64/ARM64 四个便携包；
通过 Linux 回归和 macOS ARM64、Windows x64 无图形启动检查后，发布到 GitHub Releases。
预览版没有签名或公证，不会覆盖同一个提交的已有 Release。

Windows 版仍需 Node.js 24+ 和 Git for Windows；要用编码助手，按官方文档安装并配置 Pi。
Windows 可从标准 npm 全局安装位置找 Pi，也可用 VAGRANT_PI_BIN 明确指定 Pi 的 .js 入口或 .exe。
Windows 预览包不启用内置 POSIX 终端，请使用系统终端。发布时不要把交叉编译写成真机联调。
