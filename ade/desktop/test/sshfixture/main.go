// Loopback-only SSH fixture. Accepts one ephemeral client key and only forwards
// to the supplied loopback workbench. Intentionally does not implement sessions.
package main

import (
	"bytes"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/json"
	"errors"
	"io"
	"log"
	"net"
	"os"
	"strconv"
	"strings"
	"time"

	"golang.org/x/crypto/ssh"
)

type forwardRequest struct {
	Host       string
	Port       uint32
	ClientHost string
	ClientPort uint32
}

func main() {
	if len(os.Args) != 3 {
		log.Fatal("usage: sshfixture loopback-workbench-port authorized-key-file")
	}
	targetPort, err := strconv.ParseUint(os.Args[1], 10, 16)
	if err != nil || targetPort == 0 {
		log.Fatal("invalid fixture workbench port")
	}
	keyBytes, err := os.ReadFile(os.Args[2])
	if err != nil {
		log.Fatal(err)
	}
	authorized, _, _, _, err := ssh.ParseAuthorizedKey(keyBytes)
	if err != nil {
		log.Fatal(err)
	}
	_, hostKey, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		log.Fatal(err)
	}
	host, err := ssh.NewSignerFromKey(hostKey)
	if err != nil {
		log.Fatal(err)
	}
	config := &ssh.ServerConfig{
		PublicKeyCallback: func(meta ssh.ConnMetadata, key ssh.PublicKey) (*ssh.Permissions, error) {
			if meta.User() != "fixture" || !bytes.Equal(authorized.Marshal(), key.Marshal()) {
				return nil, errors.New("fixture client key rejected")
			}
			return nil, nil
		},
	}
	config.AddHostKey(host)
	listener, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		log.Fatal(err)
	}
	defer listener.Close()
	addr := listener.Addr().(*net.TCPAddr)
	if err := json.NewEncoder(os.Stdout).Encode(map[string]any{"port": addr.Port, "hostKey": strings.TrimSpace(string(ssh.MarshalAuthorizedKey(host.PublicKey())))}); err != nil {
		log.Fatal(err)
	}
	go func() {
		_, _ = io.Copy(io.Discard, os.Stdin)
		_ = listener.Close()
	}()
	for {
		raw, err := listener.Accept()
		if err != nil {
			return
		}
		go serveConn(raw, config, uint32(targetPort))
	}
}

func serveConn(raw net.Conn, cfg *ssh.ServerConfig, target uint32) {
	defer raw.Close()
	_ = raw.SetDeadline(time.Now().Add(5 * time.Second))
	conn, channels, requests, err := ssh.NewServerConn(raw, cfg)
	if err != nil {
		return
	}
	_ = raw.SetDeadline(time.Time{})
	defer conn.Close()
	go ssh.DiscardRequests(requests)
	for channel := range channels {
		var request forwardRequest
		if channel.ChannelType() != "direct-tcpip" || ssh.Unmarshal(channel.ExtraData(), &request) != nil ||
			request.Host != "127.0.0.1" || request.Port != target {
			_ = channel.Reject(ssh.Prohibited, "fixture forwards only to its workbench")
			continue
		}
		go func(ch ssh.NewChannel) {
			upstream, err := net.DialTimeout("tcp4", net.JoinHostPort("127.0.0.1", strconv.FormatUint(uint64(target), 10)), time.Second)
			if err != nil {
				_ = ch.Reject(ssh.ConnectionFailed, "fixture workbench unavailable")
				return
			}
			defer upstream.Close()
			stream, reqs, err := ch.Accept()
			if err != nil {
				return
			}
			defer stream.Close()
			go ssh.DiscardRequests(reqs)
			done := make(chan struct{})
			go func() {
				defer close(done)
				_, _ = io.Copy(upstream, stream)
				_ = upstream.(*net.TCPConn).CloseWrite()
			}()
			_, _ = io.Copy(stream, upstream)
			_ = stream.Close()
			_ = upstream.Close()
			<-done
		}(channel)
	}
}
