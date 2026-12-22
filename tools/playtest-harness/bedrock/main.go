package main

import (
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"net"
	"os"
	"time"

	"github.com/df-mc/go-nethernet"
	"github.com/sandertv/gophertunnel/minecraft"
	"github.com/sandertv/gophertunnel/minecraft/protocol"
	"github.com/sandertv/gophertunnel/minecraft/protocol/login"
	"github.com/sandertv/gophertunnel/minecraft/protocol/packet"
)

func run() error {
	guest := flag.Bool("guest", false, "use a second stable guest on disposable loopback BDS only")
	port := flag.Int("bds-port", 0, "port of a disposable loopback Bedrock dedicated server")
	realm := flag.Int("test-realm-id", 0, "numeric ID of the designated test Realm")
	setup := flag.Bool("setup-realm-login", false, "interactively provision the macOS QA account")
	carry := flag.Int("carry-visit", 0, "carry and disconnect (1) or rejoin and set down (2) on disposable loopback BDS")
	teammate := flag.String("teammate-role", "", "play owner, helper, or bystander in the disposable loopback BDS teammate fixture")
	gather := flag.Bool("teammate-gather", false, "exercise gathering on the tagged disposable teammate layout")
	delivery := flag.String("teammate-delivery", "", "exercise handoff or owner departure (handoff, absent) on disposable loopback BDS")
	walk := flag.Bool("walk-forward", false, "send a short forward input sequence on disposable BDS")
	forwardTicks := flag.Uint64("forward-ticks", 20, "number of forward-input ticks (1 to 20)")
	hold := flag.Duration("hold-open", 0, "hold the disposable BDS connection open for up to 30 seconds after spawn")
	flag.Parse()
	if *gather && *teammate == "" {
		return errors.New("-teammate-gather requires a disposable teammate role")
	}
	if *delivery != "" && (!*gather || (*delivery != "handoff" && *delivery != "absent")) {
		return errors.New("-teammate-delivery requires the disposable gathering role and handoff or absent")
	}
	if *teammate != "" && (*port <= 0 || *realm != 0 || *setup || *guest || *carry != 0 || *walk || *hold != 0 || !validTeammateRole(*teammate)) {
		return errors.New("-teammate-role requires owner, helper, or bystander and only a disposable loopback BDS port")
	}
	if *carry != 0 && (*realm != 0 || *setup || *port <= 0 || *walk || *hold != 0 || *carry < 1 || *carry > 2) {
		return errors.New("-carry-visit requires a disposable loopback BDS and visit 1 or 2")
	}
	if *guest && (*realm != 0 || *setup || *port <= 0) {
		return errors.New("-guest requires disposable loopback BDS")
	}
	if *walk && *port <= 0 {
		return errors.New("-walk-forward requires a disposable loopback BDS")
	}
	if *forwardTicks < 1 || *forwardTicks > 20 || (!*walk && *forwardTicks != 20) {
		return errors.New("-forward-ticks requires -walk-forward and a value from 1 to 20")
	}
	if *hold < 0 || *hold > 30*time.Second || (*hold > 0 && *port <= 0) {
		return errors.New("-hold-open requires a disposable loopback BDS and a duration up to 30 seconds")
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
		d := minecraft.Dialer{
			IdentityData: login.IdentityData{DisplayName: "PicklesBot", Identity: "bb853193-b7fb-461f-9e20-c46d4ef0171f"},
			// Keep the same local profile across separate loopback visits.
			ClientData: login.ClientData{SelfSignedID: "eebc65f2-f066-4876-aa1d-18fb2a40c494"},
		}
		if *guest || *teammate == "owner" {
			d.IdentityData = login.IdentityData{DisplayName: "PoppyGuest", Identity: "47a9ed12-565a-47d7-8750-11d7c8283936"}
			d.ClientData.SelfSignedID = "637f4ae6-80bd-462f-808b-a0e28ec26043"
		}
		if *teammate == "bystander" {
			d.IdentityData = login.IdentityData{DisplayName: "CloverVisitor", Identity: "c56a237c-159c-4a2c-a6b2-054db9ec1155"}
			d.ClientData.SelfSignedID = "f8c4fafc-b7d1-41ed-b3fb-c0222eaa4019"
		}
		conn, err = d.DialContextNetwork(ctx, minecraft.NetherNet{Dialer: nethernet.Dialer{AllowIdentitylessServer: true}}, fmt.Sprintf("http://127.0.0.1:%d", *port))
		if err != nil {
			return fmt.Errorf("loopback BDS join: %w", err)
		}
	}
	var observePacket func(packet.Packet)
	var session teammateSession
	if *teammate != "" {
		session.runtimeID = conn.GameData().EntityRuntimeID
		session.position = conn.GameData().PlayerPosition
		if *gather {
			session.gather, err = newGatherTask(conn.GameData())
			if err != nil {
				conn.Close()
				return err
			}
			if (conn.GameData().WorldName == deliveryWorld) != (*delivery != "") {
				conn.Close()
				return errors.New("the dedicated Bedrock fixture does not match the selected task")
			}
			if *delivery != "" {
				session.delivery = newDeliveryTask(*delivery, *teammate, session.gather.oakLogID)
			}
		}
		observePacket = session.observe
	}
	observation, err := observe(ctx, conn, route, observePacket)
	if err == nil && *teammate != "" {
		err = session.visit(ctx, conn, *teammate, observation)
	}
	if err == nil && *carry != 0 {
		err = carryVisit(ctx, conn, *guest, *carry, observation)
	}
	if err == nil && *walk {
		err = walkForward(ctx, conn, *forwardTicks)
	}
	if err == nil && *hold > 0 {
		err = holdConnection(ctx, conn, *hold)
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

func holdConnection(ctx context.Context, conn *minecraft.Conn, duration time.Duration) error {
	deadline := time.Now().Add(duration)
	if limit, ok := ctx.Deadline(); ok && limit.Before(deadline) {
		deadline = limit
	}
	if err := conn.SetReadDeadline(deadline); err != nil {
		return err
	}
	for {
		if _, err := conn.ReadPacket(); err != nil {
			var timeout net.Error
			if errors.As(err, &timeout) && timeout.Timeout() && !time.Now().Before(deadline) {
				return ctx.Err()
			}
			return fmt.Errorf("hold loopback BDS connection: %w", err)
		}
	}
}

func observe(ctx context.Context, conn *minecraft.Conn, route string, observePacket func(packet.Packet)) (map[string]any, error) {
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
		if observePacket != nil {
			observePacket(p)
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
