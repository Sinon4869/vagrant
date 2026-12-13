package main

import (
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
)

func fixtureBin(t *testing.T, dir, name, source string) string {
	t.Helper()
	if runtime.GOOS == "windows" {
		t.Skip("POSIX executable fixture")
	}
	if err := os.MkdirAll(dir, 0700); err != nil {
		t.Fatal(err)
	}
	bin := filepath.Join(dir, name)
	if err := os.WriteFile(bin, []byte(source), 0700); err != nil {
		t.Fatal(err)
	}
	return bin
}

func TestDesktopDependenciesUseOnePathWithoutShellInit(t *testing.T) {
	root := t.TempDir()
	system := filepath.Join(root, "system")
	local := filepath.Join(root, "package manager")
	node := fixtureBin(t, local, "node", "#!/bin/sh\n[ -z \"$NODE_OPTIONS$NODE_PATH\" ] || exit 1\ncase \"$1\" in --version) echo v24.2.0;; *) echo 1.10.0;; esac\n")
	git := fixtureBin(t, system, "git", "#!/bin/sh\necho 'git version 2.50.0'\n")
	pi := fixtureBin(t, local, "pi", "#!/usr/bin/env node\n")
	env := []string{"PATH=.:relative::" + system, "NODE_OPTIONS=ignore-me", "NODE_PATH=ignore-me", "VAGRANT_DESKTOP_PI_PROBLEM=ignore-me"}
	d := inspectDesktop(env, []string{local, system}, true)
	if d.Node.Path != node || d.Node.Version != "v24.2.0" || d.Git.Path != git || d.Git.Version != "git version 2.50.0" || d.Pi.Version != "1.10.0" || envValue(d.Env, "VAGRANT_PI_BIN") != pi {
		t.Fatalf("invalid versions and paths: %+v", d)
	}
	want := local + string(os.PathListSeparator) + system
	if got := envValue(d.Env, "PATH"); got != want {
		t.Fatalf("PATH %q, want %q", got, want)
	}
	if envValue(d.Env, "VAGRANT_DESKTOP_PI_PROBLEM") != "" || envValue(d.Env, "NODE_OPTIONS") != "" || envValue(d.Env, "NODE_PATH") != "" {
		t.Fatal("launcher-only or injected Node configuration leaked")
	}
}

func TestDesktopDependencyFailuresRemainActionable(t *testing.T) {
	dir := t.TempDir()
	node := fixtureBin(t, dir, "node", "#!/bin/sh\necho v22.0.0\n")
	fixtureBin(t, dir, "git", "#!/bin/sh\nexit 2\n")
	pi := fixtureBin(t, dir, "pi", "#!/bin/sh\nexit 3\n")
	d := inspectDesktop([]string{"VAGRANT_NODE_BIN=" + node, "VAGRANT_PI_BIN=./pi"}, []string{dir}, false)
	if !strings.Contains(d.Node.Problem, "低于 24") || !strings.Contains(d.Git.Problem, "git --version") || !strings.Contains(d.Pi.Problem, "VAGRANT_PI_BIN") {
		t.Fatalf("missing actionable failure: %+v", d)
	}
	if envValue(d.Env, "VAGRANT_PI_BIN") != "" || envValue(d.Env, "VAGRANT_DESKTOP_PI_PROBLEM") != d.Pi.Problem {
		t.Fatal("invalid Pi override should not silently fall back")
	}
	if got := inspectDesktop(nil, nil, false); got.Node.Problem == "" || got.Git.Problem == "" || got.Pi.Problem == "" {
		t.Fatalf("missing tools treated as available: %+v", got)
	}
	fixtureBin(t, dir, "node", "#!/bin/sh\necho v24.2.0\n")
	d = inspectDesktop([]string{"PATH=" + dir}, nil, false)
	if d.Pi.Path != pi || d.Pi.Version != "" || d.Pi.Problem != "" {
		t.Fatalf("ordinary startup must not execute Pi: %+v", d.Pi)
	}
	if got := inspectDesktop([]string{"PATH=" + dir}, nil, true); !strings.Contains(got.Pi.Problem, "pi --version") {
		t.Fatalf("doctor did not detect broken Pi: %+v", got.Pi)
	}
}

func TestNpmPiEntryResolvesScriptWithoutCommandWrapper(t *testing.T) {
	dir := t.TempDir()
	entry := filepath.Join(dir, "node_modules", "@earendil-works", "pi-coding-agent", "dist", "bundle", "cli.js")
	if err := os.MkdirAll(filepath.Dir(entry), 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(entry, []byte("// test-only fixture\n"), 0600); err != nil {
		t.Fatal(err)
	}
	if got := npmPiEntry("", []string{dir}); got != entry {
		t.Fatalf("npm Pi entry: %q, want %q", got, entry)
	}
	if got := npmPiEntry("pi.cmd", []string{dir}); got != "" {
		t.Fatalf("attempted to use command shell wrapper: %q", got)
	}
	if got := npmPiEntry(entry, []string{dir}); got != entry {
		t.Fatalf("explicit Pi entry: %q, want %q", got, entry)
	}
	if p := desktopVersion.FindStringSubmatch("git version 2.51.0.windows.2\r\n"); len(p) == 0 || p[1] != "2" {
		t.Fatal("Windows CRLF version was not accepted")
	}
}
