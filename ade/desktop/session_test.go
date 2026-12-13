package main

import (
	"bytes"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestPackagedDesktopPiSessionWithReducedPath(t *testing.T) {
	node, pi := os.Getenv("VAGRANT_TEST_NODE"), os.Getenv("VAGRANT_TEST_PI")
	if node == "" || pi == "" {
		t.Skip("set VAGRANT_TEST_NODE and VAGRANT_TEST_PI to installed executables for the real-Pi local fixture")
	}
	git, err := exec.LookPath("git")
	if err != nil {
		t.Fatal(err)
	}
	root := t.TempDir()
	repo, cfg := filepath.Join(root, "repo with spaces"), filepath.Join(root, "pi")
	for _, dir := range []string{repo, cfg} {
		if err := os.Mkdir(dir, 0700); err != nil {
			t.Fatal(err)
		}
	}
	for _, args := range [][]string{{"init", "-qb", "main"}, {"-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "-c", "commit.gpgsign=false", "commit", "--allow-empty", "-qm", "fixture"}} {
		cmd := exec.Command(git, args...)
		cmd.Dir = repo
		if b, err := cmd.CombinedOutput(); err != nil {
			t.Fatalf("git: %v: %s", err, b)
		}
	}

	// The official Pi executable speaks to this temporary model only.
	model := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/v1/chat/completions" {
			http.NotFound(w, r)
			return
		}
		w.Header().Set("Content-Type", "text/event-stream")
		_, _ = io.WriteString(w, "data: {\"id\":\"fixture\",\"object\":\"chat.completion.chunk\",\"created\":1,\"model\":\"fixture\",\"choices\":[{\"index\":0,\"delta\":{\"role\":\"assistant\",\"content\":\"Desktop fixture reply.\"},\"finish_reason\":null}]}\n\ndata: {\"id\":\"fixture\",\"object\":\"chat.completion.chunk\",\"created\":1,\"model\":\"fixture\",\"choices\":[{\"index\":0,\"delta\":{},\"finish_reason\":\"stop\"}]}\n\ndata: [DONE]\n\n")
	}))
	defer model.Close()

	config, err := json.Marshal(map[string]any{"providers": map[string]any{"fixture": map[string]any{
		"baseUrl": model.URL + "/v1", "api": "openai-completions", "apiKey": "fixture-local-only",
		"models": []map[string]any{{"id": "fixture", "name": "Local Fixture", "reasoning": false, "input": []string{"text"}, "cost": map[string]int{"input": 0, "output": 0, "cacheRead": 0, "cacheWrite": 0}, "contextWindow": 16000, "maxTokens": 1024}},
	}}})
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(cfg, "models.json"), config, 0600); err != nil {
		t.Fatal(err)
	}
	t.Setenv("PATH", filepath.Dir(git)+string(os.PathListSeparator)+"/usr/bin"+string(os.PathListSeparator)+"/bin")
	t.Setenv("HOME", root)
	t.Setenv("PI_CODING_AGENT_DIR", cfg)
	t.Setenv("VAGRANT_NODE_BIN", node)
	t.Setenv("VAGRANT_PI_BIN", pi)
	t.Setenv("VAGRANT_PI_MODEL", "fixture/fixture")
	t.Setenv("VAGRANT_ADE_HOME", filepath.Join(root, "state"))
	t.Setenv("VAGRANT_DISABLE_TERMINAL", "1")
	w, err := startWorkbench([]string{repo})
	if err != nil {
		t.Fatal(err)
	}
	defer w.close()
	client := &http.Client{Timeout: 5 * time.Second, Transport: &http.Transport{}}
	var key string
	request := func(path, payload string, status int) []byte {
		t.Helper()
		method := "GET"
		if payload != "" {
			method = "POST"
		}
		r, err := http.NewRequest(method, w.origin+path, bytes.NewBufferString(payload))
		if err != nil {
			t.Fatal(err)
		}
		if method == "POST" {
			r.Header.Set("Origin", w.origin)
			r.Header.Set("Content-Type", "application/json")
			r.Header.Set("X-ADE-Token", key)
		}
		res, err := client.Do(r)
		if err != nil {
			t.Fatal(err)
		}
		defer res.Body.Close()
		b, err := io.ReadAll(res.Body)
		if err != nil || res.StatusCode != status {
			t.Fatalf("%s: want %d, got %d (%v): %s", path, status, res.StatusCode, err, b)
		}
		return b
	}
	if !strings.Contains(string(request("/", "", 200)), "/ui-assets/") {
		t.Fatal("embedded production UI not served")
	}
	var state struct{ Key, PiProblem string }
	if err := json.Unmarshal(request("/api/state", "", 200), &state); err != nil || state.Key == "" || state.PiProblem != "" {
		t.Fatalf("unready state: %v / %q", err, state.PiProblem)
	}
	key = state.Key
	var workspace struct{ ID string }
	if err := json.Unmarshal(request("/api/workspaces", `{"title":"Packaged smoke","ref":"HEAD"}`, 201), &workspace); err != nil || workspace.ID == "" {
		t.Fatalf("could not create worktree: %v", err)
	}
	path := "/api/workspaces/" + workspace.ID
	request(path+"/prompt", `{"message":"Reply from this synthetic model only."}`, http.StatusAccepted)
	var detail []byte
	for deadline := time.Now().Add(15 * time.Second); time.Now().Before(deadline); time.Sleep(75 * time.Millisecond) {
		detail = request(path, "", 200)
		if bytes.Contains(detail, []byte(`"status":"review"`)) && bytes.Contains(detail, []byte("Desktop fixture reply.")) {
			return
		}
	}
	t.Fatalf("Pi session did not complete: %s", detail)
}
