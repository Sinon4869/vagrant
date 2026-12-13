package main

import (
	"fmt"
	"io"
	"net/http"
	"os"
	"strings"
	"time"

	"github.com/egoist/mygo"
)

func main() {
	args := os.Args[1:]
	remote := ""
	if len(args) > 0 && (args[0] == "--connect" || args[0] == "--check-connection") {
		if len(args) != 2 || !loopbackOrigin(args[1]) {
			fmt.Fprintln(os.Stderr, "Usage: VagrantADE --connect | --check-connection http://127.0.0.1:PORT")
			os.Exit(2)
		}
		remote = args[1]
		if args[0] == "--check-connection" {
			if err := checkRemote(remote); err != nil {
				fmt.Fprintln(os.Stderr, err)
				os.Exit(1)
			}
			fmt.Println("PASS: Vagrant ADE is available through the local tunnel")
			return
		}
	}
	if len(args) > 0 && args[0] == "--doctor" {
		if len(args) > 2 || (len(args) == 2 && args[1] != "--json") {
			fmt.Fprintln(os.Stderr, "Usage: VagrantADE --doctor [--json]")
			os.Exit(2)
		}
		os.Exit(doctor(os.Stdout, len(args) == 2))
	}
	if len(args) > 0 && args[0] == "--smoke" {
		if err := smoke(args[1:]); err != nil {
			fmt.Fprintln(os.Stderr, err)
			os.Exit(1)
		}
		return
	}
	mygo.App.SetName("Vagrant ADE")
	if !mygo.App.RequestSingleInstanceLock() {
		return
	}
	var win *mygo.Window
	var work *workbench
	defer func() { work.close() }()
	mygo.App.OnSecondInstance(func(_ []string, _ string) {
		if win != nil {
			win.Focus()
		}
	})
	mygo.App.WhenReady(func() {
		origin := remote
		if remote != "" {
			if err := checkRemote(remote); err != nil {
				showError(err)
				return
			}
		} else {
			repos := args
			var err error
			if len(repos) == 0 {
				repos, err = mygo.Dialog.Open(mygo.OpenDialogOptions{Title: "选择可信的 Git 仓库", Directory: true, Multiple: true})
				if err != nil {
					showError(err)
					return
				}
				if len(repos) == 0 {
					mygo.App.Quit()
					return
				}
			}
			work, err = startWorkbench(repos)
			if err != nil {
				showError(err)
				return
			}
			origin = work.origin
		}
		title := "Vagrant ADE"
		if remote != "" {
			title += " · SSH"
		}
		win = mygo.NewWindow(mygo.WindowOptions{Title: title, URL: "about:blank", Width: 1280, Height: 820})
		page := win.Page()
		page.SetWindowOpenHandler(func(_ mygo.WindowOpenRequest) *mygo.WindowOptions { return nil })
		page.OnWillNavigate(func(e *mygo.NavigateEvent) {
			if !sameOrigin(e.URL, origin) {
				e.PreventDefault()
			}
		})
		page.LoadURL(origin)
	})
	if err := mygo.App.Run(); err != nil {
		fmt.Fprintln(os.Stderr, err)
		work.close()
		os.Exit(1)
	}
}
func showError(err error) {
	fmt.Fprintln(os.Stderr, err)
	mygo.Dialog.Message(mygo.MessageOptions{Title: "Vagrant ADE", Message: err.Error()})
	mygo.App.Quit()
}
func smoke(repos []string) error {
	if len(repos) == 0 {
		return fmt.Errorf("Usage: VagrantADE --smoke /path/to/trusted-test-repo")
	}
	w, err := startWorkbench(repos)
	if err != nil {
		return err
	}
	defer w.close()
	client := http.Client{Timeout: 5 * time.Second, Transport: &http.Transport{}}
	for _, path := range []string{"/", "/api/state"} {
		res, err := client.Get(w.origin + path)
		if err != nil {
			return err
		}
		body, err := io.ReadAll(io.LimitReader(res.Body, 1<<20))
		res.Body.Close()
		if err != nil || res.StatusCode != 200 {
			return fmt.Errorf("Desktop startup failed: %s", path)
		}
		want := "ui-assets/"
		if path == "/api/state" {
			want = "repositories"
		}
		if !strings.Contains(string(body), want) {
			return fmt.Errorf("Unexpected desktop response: %s", path)
		}
	}
	fmt.Println("PASS: embedded Vagrant runtime starts and serves shadcn on loopback")
	return nil
}
