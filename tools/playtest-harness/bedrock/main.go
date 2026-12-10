package main

import (
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"os"
	"time"

	"github.com/df-mc/go-nethernet"
	"github.com/sandertv/gophertunnel/minecraft"
	"github.com/sandertv/gophertunnel/minecraft/protocol"
	"github.com/sandertv/gophertunnel/minecraft/protocol/login"
	"github.com/sandertv/gophertunnel/minecraft/protocol/packet"
)

func run() error {
	port := flag.Int("bds-port", 0, "port of a disposable loopback Bedrock dedicated server")
	realm := flag.Int("test-realm-id", 0, "numeric ID of the designated test Realm")
	setup := flag.Bool("setup-realm-login", false, "interactively provision the macOS QA account")
	walk := flag.Bool("walk-forward", false, "send a short forward input sequence on disposable BDS")
	flag.Parse()
	if *walk && *port <= 0 {
		return errors.New("-walk-forward requires a disposable loopback BDS")
	}
	if *setup && *port == 0 && *realm == 0 && flag.NArg() == 0 {
		ctx, cancel := context.WithTimeout(context.Background(), 10*time.Minute)
		defer cancel()
		return setupRealmLogin(ctx)
	}
	if *setup || (*port > 0) == (*realm > 0) || *port < 0 || *port > 65535 || *realm < 0 || flag.NArg() != 0 {
		return errors.New("select one target: -bds-port PORT or -test-realm-id ID")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 90*time.Second)
	defer cancel()
	var conn *minecraft.Conn
	var err error
	route := "loopback NetherNet"
	if *realm > 0 {
		var stop func()
		conn, route, stop, err = connectRealm(ctx, *realm)
		if err != nil {
			return err
		}
		defer stop()
	} else {
		d := minecraft.Dialer{IdentityData: login.IdentityData{DisplayName: "PicklesBot", Identity: "bb853193-b7fb-461f-9e20-c46d4ef0171f"}}
		conn, err = d.DialContextNetwork(ctx, minecraft.NetherNet{Dialer: nethernet.Dialer{AllowIdentitylessServer: true}}, fmt.Sprintf("http://127.0.0.1:%d", *port))
		if err != nil {
			return fmt.Errorf("loopback BDS join: %w", err)
		}
	}
	observation, err := observe(ctx, conn, route)
	if err == nil && *walk {
		err = walkForward(ctx, conn)
	}
	closeErr := conn.Close()
	if err != nil {
		return err
	}
	if closeErr != nil {
		return fmt.Errorf("disconnect: %w", closeErr)
	}
	return json.NewEncoder(os.Stdout).Encode(observation)
}

func observe(ctx context.Context, conn *minecraft.Conn, route string) (map[string]any, error) {
	if err := conn.DoSpawnContext(ctx); err != nil {
		return nil, fmt.Errorf("spawn: %w", err)
	}
	if err := conn.WritePacket(&packet.ServerBoundLoadingScreen{Type: packet.LoadingScreenTypeEnd}); err != nil {
		return nil, err
	}
	deadline, _ := ctx.Deadline()
	if limit := time.Now().Add(25 * time.Second); limit.Before(deadline) {
		deadline = limit
	}
	if err := conn.SetReadDeadline(deadline); err != nil {
		return nil, err
	}
	for {
		p, err := conn.ReadPacket()
		if err != nil {
			return nil, fmt.Errorf("observe terrain: %w", err)
		}
		if chunk, ok := p.(*packet.LevelChunk); ok {
			d := conn.GameData()
			return map[string]any{
				"world": d.WorldName, "dimension": d.Dimension, "chunk": chunk.Position,
				"route": route, "protocol": protocol.CurrentProtocol, "gameVersion": protocol.CurrentVersion,
			}, nil
		}
	}
}

func main() {
	if err := run(); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}
