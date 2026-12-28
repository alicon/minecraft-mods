package main

import (
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"log/slog"
	"net"
	"os"
	"time"

	"github.com/df-mc/go-nethernet"
	"github.com/google/uuid"
	"github.com/pion/ice/v4"
	"github.com/pion/webrtc/v4"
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
	petOwnership := flag.String("pet-ownership-role", "", "play owner or guest in the dedicated loopback Mushroom ownership fixture")
	petDaycare := flag.Bool("pet-daycare", false, "play fetch with another owner in the disposable Mushroom daycare fixture")
	patrol := flag.String("patrol-role", "", "play driver or passenger in the dedicated loopback Cops patrol fixture")
	regroupCraft := flag.Bool("regroup-craft", false, "craft the Regroup Charm on the dedicated disposable crafting layout")
	regroupRide := flag.Bool("regroup-ride", false, "regroup from a Cops cruiser on the dedicated disposable layout")
	regroupCycle := flag.Bool("regroup-cycle", false, "exercise the private three-member Regroup cycle")
	regroup := flag.String("regroup-role", "", "play host or guest in the disposable Bedrock Regroup fixture")
	carry := flag.Int("carry-visit", 0, "carry and disconnect (1) or rejoin and set down (2) on disposable loopback BDS")
	teammate := flag.String("teammate-role", "", "play owner, helper, or bystander in the disposable loopback BDS teammate fixture")
	gather := flag.Bool("teammate-gather", false, "exercise gathering on the tagged disposable teammate layout")
	delivery := flag.String("teammate-delivery", "", "exercise handoff or owner departure (handoff, absent) on disposable loopback BDS")
	sessionOwner := flag.String("session-owner", "", "player name allowed to direct PicklesBot in a disposable Bedrock session")
	sessionOwnerID := flag.String("session-owner-id", "", "Bedrock login UUID of the session owner")
	sessionProbe := flag.String("session-probe", "", "drive an independent owner-first, owner-return, or bystander test client")
	sessionSeconds := flag.Int("session-seconds", 900, "maximum disposable session time, 30 to 1200 seconds")
	sessionLumber := flag.Bool("session-lumber", false, "allow harvesting the marked oak in the disposable lumber session")
	sessionObservation := flag.String("session-observation", "", "write read-only teammate observation inside the private job")
	sessionActions := flag.String("session-actions", "", "accept approved watcher chat over a private Unix socket")
	sessionSupervised := flag.Bool("session-supervised", false, "require a native owner request for supervised watcher gathering")
	walk := flag.Bool("walk-forward", false, "send a short forward input sequence on disposable BDS")
	forwardTicks := flag.Uint64("forward-ticks", 20, "number of forward-input ticks (1 to 20)")
	hold := flag.Duration("hold-open", 0, "hold the disposable BDS connection open for up to 30 seconds after spawn")
	flag.Parse()
	if *petDaycare && *petOwnership == "" {
		return errors.New("-pet-daycare requires a disposable Mushroom ownership role")
	}
	if *regroupCraft && *regroup == "" {
		return errors.New("-regroup-craft requires a disposable Regroup role")
	}
	if *regroupRide && (*regroup == "" || *regroupCraft) {
		return errors.New("-regroup-ride requires its own disposable Regroup role")
	}
	if *regroupCycle && (*regroup == "" || *regroupRide || *regroupCraft) {
		return errors.New("-regroup-cycle requires its own disposable Regroup role")
	}
	interactive := *sessionOwner != "" || *sessionOwnerID != "" || *sessionProbe != "" || *sessionLumber || *sessionObservation != "" || *sessionActions != "" || *sessionSupervised
	if *regroup != "" && ((*regroup != "host" && *regroup != "guest" && !(*regroupCycle && *regroup == "peer")) || *port <= 0 || *realm != 0 || *setup ||
		*guest || *carry != 0 || *teammate != "" || *gather || *delivery != "" || *walk || *hold != 0 || interactive) {
		return errors.New("-regroup-role requires host or guest and an exclusive disposable loopback BDS port")
	}
	if *patrol != "" && ((*patrol != "driver" && *patrol != "passenger") || *port <= 0 || *realm != 0 || *setup ||
		*guest || *carry != 0 || *teammate != "" || *gather || *delivery != "" || *walk || *hold != 0 || interactive || *regroup != "") {
		return errors.New("-patrol-role requires driver or passenger and an exclusive disposable loopback BDS port")
	}
	if *petOwnership != "" && ((*petOwnership != "owner" && *petOwnership != "guest") || *port <= 0 || *realm != 0 || *setup ||
		*guest || *carry != 0 || *teammate != "" || *gather || *delivery != "" || *walk || *hold != 0 || interactive || *regroup != "" || *patrol != "") {
		return errors.New("-pet-ownership-role requires owner or guest and an exclusive disposable loopback BDS port")
	}
	var ownerUUID uuid.UUID
	if interactive {
		var err error
		ownerUUID, err = uuid.Parse(*sessionOwnerID)
		if err != nil || !validSessionOwner(*sessionOwner) || ownerUUID == uuid.Nil || *port <= 0 || *realm != 0 || *setup ||
			*guest || *carry != 0 || *teammate != "" || *gather || *delivery != "" || *walk || *hold != 0 ||
			*sessionSeconds < 30 || *sessionSeconds > 1200 || !validSessionProbe(*sessionProbe, *sessionOwner, ownerUUID) ||
			(*sessionObservation != "" && *sessionProbe != "") ||
			(*sessionActions != "" && (*sessionObservation == "" || *sessionOwner != teammateOwner || ownerUUID != teammateOwnerUUID)) ||
			(*sessionSupervised && (!*sessionLumber || *sessionActions == "")) {
			return errors.New("the interactive teammate requires a named owner and UUID, a loopback BDS port, and an exclusive session mode")
		}
	}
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
	duration := 90 * time.Second
	if *patrol != "" || *petOwnership != "" {
		duration = 115 * time.Second
	}
	if interactive {
		duration = time.Duration(*sessionSeconds) * time.Second
	}
	ctx, cancel := context.WithTimeout(context.Background(), duration)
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
		if interactive || *guest || *regroup != "" || *patrol != "" || *petOwnership != "" {
			d.ErrorLog = slog.New(slog.NewTextHandler(os.Stderr, nil))
		}
		if *guest || *teammate == "owner" || interactiveOwnerProbe(*sessionProbe) {
			d.IdentityData = login.IdentityData{DisplayName: "PoppyGuest", Identity: "47a9ed12-565a-47d7-8750-11d7c8283936"}
			d.ClientData.SelfSignedID = "637f4ae6-80bd-462f-808b-a0e28ec26043"
		}
		if *teammate == "bystander" || interactiveBystanderProbe(*sessionProbe) {
			d.IdentityData = login.IdentityData{DisplayName: "CloverVisitor", Identity: "c56a237c-159c-4a2c-a6b2-054db9ec1155"}
			d.ClientData.SelfSignedID = "f8c4fafc-b7d1-41ed-b3fb-c0222eaa4019"
		}
		if *regroup == "host" {
			d.IdentityData = login.IdentityData{DisplayName: "NarwhalHost", Identity: "9a8cff66-c805-4b8c-bf80-976ecc3c6901"}
			d.ClientData.SelfSignedID = "f5dfbc49-5148-4b5e-b669-a32c852ff98b"
		} else if *regroup == "guest" {
			d.IdentityData = login.IdentityData{DisplayName: "NarwhalGuest", Identity: "0dd4a253-0aee-4549-9b0c-84e450f9849e"}
			d.ClientData.SelfSignedID = "1b7d18f3-c3ff-4f7d-bca8-beee177ad299"
		} else if *regroup == "peer" {
			d.IdentityData = login.IdentityData{DisplayName: "NarwhalPeer", Identity: "287608f6-4ec7-475e-b3a0-e5698257d831"}
			d.ClientData.SelfSignedID = "699fabbc-0b82-4e7f-ac65-86c77e8a6452"
		}
		if *patrol == "driver" {
			d.IdentityData = login.IdentityData{DisplayName: "PatrolDriver", Identity: "ef21e5ac-1e5b-4fd6-84fe-cede42e20ab5"}
			d.ClientData.SelfSignedID = "643deec4-db9a-412e-927f-cdbf86fece49"
		} else if *patrol == "passenger" {
			d.IdentityData = login.IdentityData{DisplayName: "PatrolPassenger", Identity: "ca539513-00fc-4c2b-bf28-15afce436007"}
			d.ClientData.SelfSignedID = "b7810ea2-5df7-4db7-a29b-83e9124ad852"
		}
		if *petOwnership == "owner" {
			d.IdentityData = login.IdentityData{DisplayName: "MeadowOwner", Identity: "384ecc93-ce5b-49d8-9bce-e2347fbd6494"}
			d.ClientData.SelfSignedID = "375671e9-8c4c-4ad3-8f65-e874eeb5bcea"
		} else if *petOwnership == "guest" {
			d.IdentityData = login.IdentityData{DisplayName: "MeadowGuest", Identity: "d1ffd32f-c08b-477e-8c1c-c6a53209c281"}
			d.ClientData.SelfSignedID = "c2519ee5-bc44-44c0-8e7f-935be74a93f8"
		}
		native := nethernet.Dialer{AllowIdentitylessServer: true}
		if interactive || *regroup != "" || *patrol != "" || *petOwnership != "" {
			var local webrtc.SettingEngine
			local.SetICEMulticastDNSMode(ice.MulticastDNSModeDisabled)
			local.SetIncludeLoopbackCandidate(true)
			local.SetIPFilter(func(ip net.IP) bool {
				return ip.IsLoopback() || ip.Equal(net.IPv4(198, 18, 0, 44))
			})
			native.API = webrtc.NewAPI(webrtc.WithSettingEngine(local))
		}
		conn, err = d.DialContextNetwork(ctx, minecraft.NetherNet{Dialer: native}, fmt.Sprintf("http://127.0.0.1:%d", *port))
		if err != nil {
			return fmt.Errorf("loopback BDS join: %w", err)
		}
	}
	var observePacket func(packet.Packet)
	var session teammateSession
	var regroupClient regroupVisit
	var cycleClient regroupCycleVisit
	var patrolClient patrolVisit
	var ownershipClient ownershipVisit
	if *petOwnership != "" {
		world := ownershipWorld
		if *petDaycare {
			world = daycareWorld
		} else if conn.GameData().WorldName == ownershipWalkWorld {
			world = ownershipWalkWorld
		}
		ownershipClient, err = newOwnershipVisit(conn.GameData(), *petOwnership, world)
		if err != nil {
			conn.Close()
			return err
		}
		observePacket = ownershipClient.observe
	}
	if *patrol != "" {
		patrolClient, err = newPatrolVisit(conn.GameData(), *patrol)
		if err != nil {
			conn.Close()
			return err
		}
		observePacket = patrolClient.observe
	}
	if *regroup != "" {
		world := regroupWorld
		if *regroupCraft {
			world = regroupCraftWorld
		}
		if *regroupRide {
			world = regroupRideWorld
		}
		data := conn.GameData()
		if *regroupCycle {
			world = regroupCycleWorld
			cycleClient = newRegroupCycleVisit(&regroupClient, conn)
			if data.Dimension == packet.DimensionNether {
				// The returning peer may load at its saved Nether location.
				data.Dimension = packet.DimensionOverworld
			}
		}
		regroupClient, err = newRegroupVisit(data, *regroup, world)
		if err != nil {
			conn.Close()
			return err
		}
		observePacket = regroupClient.observe
		if *regroupCycle {
			observePacket = cycleClient.observe
		}
	}
	if interactive {
		world := interactiveWorld
		if *sessionLumber {
			world = interactiveLumberWorld
		}
		if err := requireInteractiveWorld(conn.GameData(), world); err != nil {
			conn.Close()
			return err
		}
		session = newTeammateSession(conn.GameData(), *sessionOwner, ownerUUID)
		session.interactive = true
		session.captureChat = *sessionProbe != ""
		if *sessionLumber {
			session.gather, err = newGatherTask(conn.GameData())
			if err != nil {
				conn.Close()
				return err
			}
			role := "helper"
			if interactiveOwnerProbe(*sessionProbe) {
				role = "owner"
			} else if interactiveBystanderProbe(*sessionProbe) {
				role = "bystander"
			}
			session.delivery = newDeliveryTask("interactive", role, session.gather.oakLogID)
		}
		observePacket = session.observe
	} else if *teammate != "" {
		session = newTeammateSession(conn.GameData(), teammateOwner, teammateOwnerUUID)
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
	if err == nil && interactive {
		err = session.interactiveVisit(ctx, conn, *sessionProbe, *sessionObservation, *sessionActions, *sessionSupervised, observation)
	}
	if err == nil && *petOwnership != "" {
		err = ownershipClient.play(ctx, conn, observation)
	}
	if err == nil && *patrol != "" {
		err = patrolClient.play(ctx, conn, observation)
	}
	if err == nil && *regroupCycle {
		err = cycleClient.play(ctx, conn, observation)
	} else if err == nil && *regroup != "" {
		err = regroupClient.useAndObserve(ctx, conn, observation)
	}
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
