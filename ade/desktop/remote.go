package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"time"
)

func checkRemote(origin string) error {
	if !loopbackOrigin(origin) {
		return errors.New("只能连接到本机 SSH 转发地址：http://127.0.0.1:端口")
	}
	transport := &http.Transport{DisableKeepAlives: true}
	defer transport.CloseIdleConnections()
	client := &http.Client{
		Transport:     transport,
		Timeout:       4 * time.Second,
		CheckRedirect: func(_ *http.Request, _ []*http.Request) error { return http.ErrUseLastResponse },
	}
	res, err := client.Get(origin + "/api/health")
	if err != nil {
		return fmt.Errorf("无法连接 %s。请确认 SSH 隧道和远端 Vagrant 已启动。", origin)
	}
	defer res.Body.Close()
	var health struct {
		Protocol string
		Version  int
	}
	if res.StatusCode != http.StatusOK || json.NewDecoder(io.LimitReader(res.Body, 1024)).Decode(&health) != nil || health.Protocol != "vagrant-ade" || health.Version != 1 {
		return fmt.Errorf("%s 没有返回受支持的 Vagrant 工作台响应。请检查转发端口及远端版本。", origin)
	}
	return nil
}
