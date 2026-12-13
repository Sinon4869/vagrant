package main

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"strconv"
	"strings"
	"time"
)

type dependency struct {
	Path    string `json:"path,omitempty"`
	Version string `json:"version,omitempty"`
	Problem string `json:"problem,omitempty"`
}

type desktopDependencies struct {
	Node dependency `json:"node"`
	Git  dependency `json:"git"`
	Pi   dependency `json:"pi"`
	Env  []string   `json:"-"`
}

func cleanPath(parts ...[]string) []string {
	var out []string
	seen := map[string]bool{}
	for _, part := range parts {
		for _, dir := range part {
			if !filepath.IsAbs(dir) {
				continue
			}
			dir = filepath.Clean(dir)
			if !seen[dir] {
				seen[dir] = true
				out = append(out, dir)
			}
		}
	}
	return out
}

func envValue(env []string, key string) string {
	for i := len(env) - 1; i >= 0; i-- {
		name, value, ok := strings.Cut(env[i], "=")
		if ok && (name == key || (runtime.GOOS == "windows" && strings.EqualFold(name, key))) {
			return value
		}
	}
	return ""
}

func desktopEnv(base []string, dirs []string) []string {
	out := []string{"PATH=" + strings.Join(dirs, string(os.PathListSeparator))}
	for _, entry := range base {
		key, _, _ := strings.Cut(entry, "=")
		if runtime.GOOS == "windows" {
			key = strings.ToUpper(key)
		}
		switch key {
		case "PATH", "NODE_OPTIONS", "NODE_PATH", "VAGRANT_PI_BIN", "VAGRANT_DESKTOP_PI_PROBLEM", "VAGRANT_DESKTOP_PI_ENTRY":
		default:
			out = append(out, entry)
		}
	}
	return out
}

func desktopBin(name, override, raw string, dirs []string) dependency {
	if raw != "" {
		if !filepath.IsAbs(raw) {
			return dependency{Problem: override + " 必须是可执行文件的绝对路径。"}
		}
		bin, err := exec.LookPath(raw)
		if err != nil {
			return dependency{Problem: override + " 指定的文件不可执行。请修改路径后重启 Vagrant。"}
		}
		return dependency{Path: bin}
	}
	for _, dir := range dirs {
		if bin, err := exec.LookPath(filepath.Join(dir, name)); err == nil {
			return dependency{Path: bin}
		}
	}
	switch name {
	case "node":
		return dependency{Problem: "未找到 Node.js。请安装 Node.js 24，或用 VAGRANT_NODE_BIN 指定其绝对路径。"}
	case "git":
		return dependency{Problem: "未找到 Git。请安装 Git，或从能运行 git 的终端启动 Vagrant。"}
	default:
		return dependency{Problem: "未找到 Pi。请安装 Pi，或用 VAGRANT_PI_BIN 指定其绝对路径，然后重启 Vagrant。"}
	}
}

var desktopVersion = regexp.MustCompile(`(?m)^(?:git version |v)?([0-9]+)\.[0-9]+\.[0-9]+[^\r\n]{0,60}\r?$`)

func probeDesktopVersion(tool, name string, bin dependency, env []string, invocation ...string) dependency {
	if bin.Problem != "" {
		return bin
	}
	ctx, cancel := context.WithTimeout(context.Background(), 4*time.Second)
	defer cancel()
	if len(invocation) == 0 {
		invocation = []string{bin.Path}
	}
	cmd := exec.CommandContext(ctx, invocation[0], append(invocation[1:], "--version")...)
	cmd.Env = env
	cmd.WaitDelay = 300 * time.Millisecond
	output, err := cmd.Output()
	m := desktopVersion.FindStringSubmatch(string(output))
	if err != nil || len(m) == 0 {
		bin.Problem = fmt.Sprintf("%s 已找到，但运行 %s --version 失败或超时。请在终端确认安装后重启 Vagrant。", tool, name)
		return bin
	}
	bin.Version = strings.TrimSpace(m[0])
	major, _ := strconv.Atoi(m[1])
	if name == "node" && major < 24 {
		bin.Problem = "当前 Node.js 版本低于 24。请升级，或让 VAGRANT_NODE_BIN 指向 Node.js 24+ 的绝对路径。"
	}
	return bin
}

func inspectDesktop(base, fallback []string, probePi bool) desktopDependencies {
	dirs := cleanPath(filepath.SplitList(envValue(base, "PATH")), fallback)
	d := desktopDependencies{Node: desktopBin("node", "VAGRANT_NODE_BIN", envValue(base, "VAGRANT_NODE_BIN"), dirs)}
	// npm Pi uses /usr/bin/env node. Make it see the same Node as the desktop sidecar.
	if d.Node.Path != "" {
		dirs = cleanPath([]string{filepath.Dir(d.Node.Path)}, dirs)
	}
	d.Env = desktopEnv(base, dirs)
	d.Node = probeDesktopVersion("Node.js", "node", d.Node, d.Env)
	d.Git = probeDesktopVersion("Git", "git", desktopBin("git", "", "", dirs), d.Env)
	piOverride := envValue(base, "VAGRANT_PI_BIN")
	d.Pi = desktopBin("pi", "VAGRANT_PI_BIN", piOverride, dirs)
	js := ""
	if runtime.GOOS == "windows" {
		js = npmPiEntry(piOverride, dirs)
		if js != "" {
			d.Pi = dependency{Path: js}
		} else if !strings.EqualFold(filepath.Ext(d.Pi.Path), ".exe") {
			d.Pi = dependency{Problem: "未找到可启动的 Pi。请通过官方 npm 包安装 Pi，或指定 Pi 的 .js 入口或 .exe 路径（VAGRANT_PI_BIN）。"}
		}
	}
	// Never execute Pi during routine startup. The human-requested doctor probes it.
	if probePi && d.Node.Problem == "" {
		if js != "" {
			d.Pi = probeDesktopVersion("Pi", "pi", d.Pi, d.Env, d.Node.Path, js)
		} else {
			d.Pi = probeDesktopVersion("Pi", "pi", d.Pi, d.Env)
		}
	}
	if d.Pi.Problem == "" {
		if js != "" {
			d.Env = append(d.Env, "VAGRANT_DESKTOP_PI_ENTRY="+js)
		} else {
			d.Env = append(d.Env, "VAGRANT_PI_BIN="+d.Pi.Path)
		}
	} else {
		d.Env = append(d.Env, "VAGRANT_DESKTOP_PI_PROBLEM="+d.Pi.Problem)
	}

	return d
}

func npmPiEntry(override string, dirs []string) string {
	for _, base := range dirs {
		path := filepath.Join(base, "node_modules", "@earendil-works", "pi-coding-agent", "dist", "bundle", "cli.js")
		if override != "" {
			path = override
		}
		if filepath.IsAbs(path) && strings.EqualFold(filepath.Ext(path), ".js") {
			if info, err := os.Stat(path); err == nil && info.Mode().IsRegular() {
				return path
			}
		}
		if override != "" {
			break
		}
	}
	return ""
}

func desktopFallback() []string {
	var dirs []string
	if runtime.GOOS == "windows" {
		for _, prefix := range []string{os.Getenv("ProgramFiles"), os.Getenv("ProgramW6432"), os.Getenv("LOCALAPPDATA")} {
			if filepath.IsAbs(prefix) {
				dirs = append(dirs, filepath.Join(prefix, "nodejs"), filepath.Join(prefix, "Git", "cmd"), filepath.Join(prefix, "Programs", "Git", "cmd"))
			}
		}
		if appdata := os.Getenv("APPDATA"); filepath.IsAbs(appdata) {
			dirs = append(dirs, filepath.Join(appdata, "npm"))
		}
		return dirs
	}
	if runtime.GOOS == "darwin" {
		dirs = append(dirs, "/opt/homebrew/bin")
	}
	if home, err := os.UserHomeDir(); err == nil && filepath.IsAbs(home) {
		dirs = append(dirs, filepath.Join(home, ".local", "bin"))
	}
	return append(dirs, "/usr/local/bin", "/usr/bin", "/bin", "/usr/sbin", "/sbin")
}

func doctor(w io.Writer, asJSON bool) int {
	d := inspectDesktop(os.Environ(), desktopFallback(), true)
	if asJSON {
		if err := json.NewEncoder(w).Encode(d); err != nil {
			return 1
		}
	} else {
		for _, entry := range []struct {
			name string
			bin  dependency
		}{{"Node.js", d.Node}, {"Git", d.Git}, {"Pi", d.Pi}} {
			if entry.bin.Problem != "" {
				fmt.Fprintln(w, entry.name+": "+entry.bin.Problem)
			} else {
				fmt.Fprintf(w, "%s: %s (%s)\n", entry.name, entry.bin.Version, entry.bin.Path)
			}
		}
	}
	if d.Node.Problem != "" || d.Git.Problem != "" || d.Pi.Problem != "" {
		return 1
	}
	return 0
}
