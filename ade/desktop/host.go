package main

import (
	"bufio"
	"embed"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"time"
)

//go:embed staged
var payload embed.FS

func sameOrigin(raw, origin string) bool {
	candidate, err := url.Parse(raw)
	if err != nil || candidate.Scheme != "http" || candidate.User != nil || candidate.Opaque != "" {
		return false
	}
	host := candidate.Host
	if host == "127.0.0.1" && origin == "http://127.0.0.1:80" {
		return true // WebViews omit the default HTTP port when serializing a URL.
	}
	return "http://"+host == origin
}

func loopbackOrigin(raw string) bool {
	u, err := url.Parse(raw)
	if err != nil || u.User != nil || u.Path != "" || u.RawQuery != "" || u.Fragment != "" || !sameOrigin(raw, raw) || u.Hostname() != "127.0.0.1" {
		return false
	}
	port, err := strconv.Atoi(u.Port())
	return err == nil && port > 0 && port <= 65535 && strconv.Itoa(port) == u.Port()
}

type workbench struct {
	origin, dir string
	cmd         *exec.Cmd
	stdin       io.WriteCloser
	done        chan struct{}
}

func stageEmbedded(dir string) error {
	assets, err := fs.Sub(payload, "staged")
	if err != nil {
		return err
	}
	return fs.WalkDir(assets, ".", func(path string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		file := filepath.Join(dir, filepath.FromSlash(path))
		if d.IsDir() {
			return os.MkdirAll(file, 0700)
		}
		info, err := fs.ReadFile(assets, path)
		if err != nil {
			return err
		}
		return os.WriteFile(file, info, 0600)
	})
}
func startWorkbench(repos []string) (_ *workbench, retErr error) {
	deps := inspectDesktop(os.Environ(), desktopFallback(), false)
	if deps.Node.Problem != "" {
		return nil, errors.New(deps.Node.Problem)
	}
	if deps.Git.Problem != "" {
		return nil, errors.New(deps.Git.Problem)
	}
	dir, err := os.MkdirTemp("", "vagrant-mygo-")
	if err != nil {
		return nil, err
	}
	defer func() {
		if retErr != nil {
			os.RemoveAll(dir)
		}
	}()
	if err := stageEmbedded(dir); err != nil {
		return nil, err
	}
	path := filepath.Join(dir, "ade", "desktop", "sidecar.mjs")
	cmd := exec.Command(deps.Node.Path, append([]string{path}, repos...)...)
	cmd.Dir = dir
	cmd.Env = deps.Env
	cmd.Stderr = os.Stderr
	in, err := cmd.StdinPipe()
	if err != nil {
		return nil, err
	}
	out, err := cmd.StdoutPipe()
	if err != nil {
		in.Close()
		return nil, err
	}
	if err = cmd.Start(); err != nil {
		in.Close()
		out.Close()
		return nil, err
	}
	w := &workbench{dir: dir, cmd: cmd, stdin: in, done: make(chan struct{})}
	ready := make(chan string, 1)
	go func() {
		defer close(w.done)
		reader := bufio.NewReaderSize(out, 4096)
		line, err := reader.ReadSlice('\n')
		var info struct {
			Origin string `json:"origin"`
		}
		if err != nil || json.Unmarshal(line, &info) != nil || !loopbackOrigin(info.Origin) {
			ready <- ""
		} else {
			ready <- info.Origin
		}
		io.Copy(io.Discard, reader)
		cmd.Wait()
	}()
	select {
	case w.origin = <-ready:
	case <-time.After(10 * time.Second):
	}
	if w.origin == "" {
		w.close()
		return nil, fmt.Errorf("Vagrant 工作台未启动。请确认选择的是可信 Git 仓库，且 Git 和 Node.js 可用。")
	}
	return w, nil
}
func (w *workbench) close() {
	if w == nil {
		return
	}
	w.stdin.Close()
	select {
	case <-w.done:
	case <-time.After(2 * time.Second):
		w.cmd.Process.Kill()
		<-w.done
	}
	os.RemoveAll(w.dir)
}
