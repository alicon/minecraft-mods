package main

import (
	"context"
	"errors"
	"fmt"
	"os"
	"regexp"
	"strings"
	"time"

	"github.com/go-gl/mathgl/mgl32"
	"github.com/google/uuid"
	"github.com/sandertv/gophertunnel/minecraft"
	"github.com/sandertv/gophertunnel/minecraft/protocol/packet"
)

const (
	interactiveWorld       = "Headless teammate session"
	interactiveLumberWorld = "Headless teammate lumber session"
	interactiveReady       = "Mushroom QA interactive teammate ready"
	dismissRequest         = "Pickles, dismiss"
	dismissReply           = "I'll head out."
	woodHelpRequest        = "Pickles, help with wood"
)

var ownerNamePattern = regexp.MustCompile(`^[A-Za-z0-9_](?:[A-Za-z0-9_ ]{0,18}[A-Za-z0-9_])?$`)

func validSessionOwner(name string) bool {
	return ownerNamePattern.MatchString(name) && !strings.EqualFold(name, teammateHelper)
}

func validSessionProbe(role, ownerName string, ownerUUID uuid.UUID) bool {
	return role == "" || (ownerName == teammateOwner && ownerUUID == teammateOwnerUUID &&
		(interactiveOwnerProbe(role) || interactiveBystanderProbe(role)))
}

func interactiveBystanderProbe(role string) bool {
	return role == "bystander" || role == "watcher-visitor"
}

func interactiveOwnerProbe(role string) bool {
	switch role {
	case "owner-first", "owner-return", "watcher-owner", "watcher-return", "watcher-staging-owner", "watcher-lumber-owner", "watcher-supervised-owner", "watcher-death-owner":
		return true
	}
	return false
}

func requireInteractiveWorld(data minecraft.GameData, world string) error {
	if data.WorldName != world || data.Dimension != 0 || data.WorldGameMode != 0 ||
		(data.PlayerGameMode != 0 && data.PlayerGameMode != 5) {
		return errors.New("interactive teammate requires its dedicated loopback Survival world")
	}
	return nil
}

func teammatePackets(ctx context.Context, conn *minecraft.Conn) (<-chan packet.Packet, <-chan error) {
	packets := make(chan packet.Packet, 64)
	failure := make(chan error, 1)
	go func() {
		for {
			pk, err := conn.ReadPacket()
			if err != nil {
				failure <- err
				return
			}
			select {
			case packets <- pk:
			case <-ctx.Done():
				return
			}
		}
	}()
	return packets, failure
}

func inInteractiveMeadow(position mgl32.Vec3) bool {
	// Keep a margin around the dedicated flat platform and reject dimension or height changes.
	return position[0] >= 49 && position[0] <= 94 && position[1] >= 100 && position[1] <= 104 &&
		position[2] >= 49 && position[2] <= 110
}

func (s *teammateSession) interactiveCommand(sender, message string, tick uint64) (string, bool) {
	if !s.ready || !s.policy.ownerPresent || sender != s.ownerName {
		return "", false
	}
	request := teammateRequest(message)
	if request == "help with wood" {
		return s.requestWatcherWood(), false
	}
	if s.watcher != nil {
		switch request {
		case "follow me":
			s.cancelWatcherMove()
			s.clearWatcherIntent()
			s.watcher.granted = true
		case "stop", "dismiss":
			s.cancelWatcherMove()
			s.clearWatcherIntent()
			s.watcher.granted = false
		case "gather a log":
			s.clearWatcherIntent()
		}
	}
	if request == "dismiss" {
		s.policy.until = 0
		s.cancelLumber()
		return dismissReply, true
	}
	if s.gather != nil {
		if reply := s.lumberCommand(request, tick); reply != "" {
			return reply, false
		}
	}
	return s.policy.ownerCommand(message, tick), false
}

func interactiveProbeInput(role string, tick uint64) (walk bool, message string, done bool) {
	switch role {
	case "owner-first":
		switch tick {
		case 25, 90:
			return false, followRequest, false
		case 64:
			return false, stopRequest, false
		}
		return tick >= 30 && tick <= 85 || tick >= 94 && tick <= 117, "", tick >= 118
	case "owner-return":
		if tick == 35 {
			return false, followRequest, false
		}
		if tick == 70 {
			return false, dismissRequest, false
		}
		return tick >= 5 && tick <= 24 || tick >= 39 && tick <= 66, "", tick >= 95
	case "bystander":
		switch tick {
		case 8:
			return false, followRequest, false
		case 52, 144:
			return false, dismissRequest, false
		}
		return false, "", tick >= 280
	case "watcher-owner":
		switch tick {
		case 65, 285:
			return false, followRequest, false
		case 185:
			return false, stopRequest, false
		}
		return false, "", tick >= 385
	case "watcher-return":
		if tick == 95 {
			return false, followRequest, false
		}
		if tick == 195 {
			return false, dismissRequest, false
		}
		return false, "", tick >= 220
	case "watcher-staging-owner":
		switch tick {
		case 30, 190:
			return false, followRequest, false
		case 138:
			return false, stopRequest, false
		case 389:
			return false, dismissRequest, false
		}
		return false, "", tick >= 420
	case "watcher-visitor":
		switch tick {
		case 10, 45:
			return false, woodHelpRequest, false
		case 80:
			return false, stopRequest, false
		}
		return false, "", tick >= 128
	}
	return false, "", false
}

func (s *teammateSession) interactiveVisit(ctx context.Context, conn *minecraft.Conn, probe, observationPath, actionPath string, supervised bool, evidence map[string]any) error {
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	requests, err := openWatcherActions(ctx, actionPath)
	if err != nil {
		return fmt.Errorf("open private watcher actions: %w", err)
	}
	if requests != nil {
		s.watcher = &watcherActions{supervised: supervised}
	}
	if err := conn.SetReadDeadline(time.Time{}); err != nil {
		return err
	}
	packets, failure := teammatePackets(ctx, conn)
	ticker := time.NewTicker(50 * time.Millisecond)
	defer ticker.Stop()
	var tick, elapsed uint64
	var deathProbe *teammateDeathProbe
	if probe == "watcher-death-owner" {
		deathProbe = &teammateDeathProbe{}
	}
	for {
		select {
		case <-ctx.Done():
			if probe == "" && elapsed > 0 {
				evidence["reason"] = "session time limit"
				return nil
			}
			return ctx.Err()
		case err := <-failure:
			return fmt.Errorf("observe interactive teammate session: %w", err)
		case pk := <-packets:
			s.observe(pk)
			if deathProbe != nil {
				deathProbe.observe(pk)
			}
			if msg, ok := pk.(*packet.Text); probe == "" && ok && msg.TextType == packet.TextTypeChat {
				reply, dismiss := s.interactiveCommand(teammateChatSender(msg.SourceName), msg.Message, elapsed)
				if err := sendTeammateChat(conn, reply); err != nil {
					return err
				}
				if dismiss {
					evidence["reason"] = "owner dismissed helper"
					if s.delivery != nil {
						evidence["delivery"] = s.delivery.receipt()
						evidence["startBreak"] = s.gather.startCount
						evidence["abortBreak"] = s.gather.abortCount
					}
					return conn.Flush()
				}
			}
		case request := <-requests:
			request.Result <- s.handleWatcher(conn, request, elapsed)
		case <-ticker.C:
			tick++
			input := walkInput(tick)
			if s.ready {
				elapsed++
				if probe == "" {
					if elapsed == 1 {
						fmt.Fprintln(os.Stderr, "PICKLES_SESSION_READY")
					}
					reply, err := s.interactiveStep(conn, input, elapsed)
					if err != nil {
						return err
					}
					s.stepWatcherMove(input, elapsed)
					if err := sendTeammateChat(conn, reply); err != nil {
						return err
					}
				} else {
					walk, message, done := interactiveProbeInput(probe, elapsed)
					if s.gather != nil && (!strings.HasPrefix(probe, "watcher-") || probe == "watcher-lumber-owner" || probe == "watcher-supervised-owner") {
						walk, message, done = s.lumberProbeInput(probe, elapsed, input)
					}
					if deathProbe != nil {
						message, done, err = deathProbe.step(conn, input, s.gather, elapsed)
						if err != nil {
							return err
						}
					}
					if walk {
						moveForward(input)
						s.position = s.position.Add(input.Delta)
					}
					if err := sendTeammateChat(conn, message); err != nil {
						return err
					}
					if done {
						evidence["role"], evidence["transcript"], evidence["dog"] = probe, s.transcript, fmt.Sprint(s.dogEntityID)
						if s.delivery != nil {
							evidence["delivery"] = s.delivery.receipt()
						}
						return conn.Flush()
					}
				}
			}
			input.Position = s.position
			if err := conn.WritePacket(input); err != nil {
				return err
			}
			if err := conn.Flush(); err != nil {
				return err
			}
			if s.ready && observationPath != "" && (elapsed == 1 || elapsed%10 == 0) {
				observation := s.watchObservation(conn.GameData().WorldName, time.Now())
				if err := observation.publish(observationPath); err != nil {
					fmt.Fprintln(os.Stderr, "Could not publish private teammate observation:", err)
					observationPath = ""
				}
			}
			if !s.ready && tick > 400 {
				return errors.New("did not receive the disposable interactive fixture readiness message")
			}
		}
	}
}
