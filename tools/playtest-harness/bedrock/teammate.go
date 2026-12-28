package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"strings"
	"time"

	"github.com/go-gl/mathgl/mgl32"
	"github.com/google/uuid"
	"github.com/sandertv/gophertunnel/minecraft"
	"github.com/sandertv/gophertunnel/minecraft/protocol"
	"github.com/sandertv/gophertunnel/minecraft/protocol/packet"
)

const (
	teammateOwner     = "PoppyGuest"
	teammateHelper    = "PicklesBot"
	teammateBystander = "CloverVisitor"
	teammateReady     = "Mushroom QA teammate ready"
	followRequest     = "Pickles, follow me"
	stopRequest       = "Pickles, stop"
	followReply       = "I'll follow you."
	stopReply         = "I'll wait here."
	timeoutReply      = "I'll stay here until you ask again."
	followTicks       = 64
)

var teammateOwnerUUID = uuid.MustParse("47a9ed12-565a-47d7-8750-11d7c8283936")

type teammatePolicy struct {
	ownerPresent bool
	until        uint64
}

func (p *teammatePolicy) command(sender, message string, tick uint64) string {
	if sender != teammateOwner {
		return ""
	}
	return p.ownerCommand(message, tick)
}

func (p *teammatePolicy) ownerCommand(message string, tick uint64) string {
	if !p.ownerPresent {
		return ""
	}
	switch teammateRequest(message) {
	case "follow me":
		p.until = tick + followTicks
		return followReply
	case "stop":
		p.until = 0
		return stopReply
	}
	return ""
}

func teammateRequest(message string) string {
	words := strings.Fields(strings.ToLower(message))
	if len(words) < 2 || strings.TrimSuffix(words[0], ",") != "pickles" {
		return ""
	}
	return strings.TrimRight(strings.Join(words[1:], " "), ".!?")
}

func (p *teammatePolicy) leave() {
	p.ownerPresent = false
	p.until = 0
}

func (p *teammatePolicy) step(tick uint64) (bool, string) {
	if !p.ownerPresent || p.until == 0 {
		return false, ""
	}
	if tick >= p.until {
		p.until = 0
		return false, timeoutReply
	}
	return true, ""
}

type teammateChat struct {
	Sender  string `json:"sender"`
	Message string `json:"message"`
}

type teammateSession struct {
	policy                    teammatePolicy
	runtimeID, ownerRuntimeID uint64
	ownerEntityID             int64
	ownerDead                 bool
	dogEntityID               int64
	originalDogID             int64
	originalDogVisible        bool
	position, ownerPosition   mgl32.Vec3
	ready                     bool
	transcript                []teammateChat
	gather                    *gatherTask
	delivery                  *deliveryTask
	watcher                   *watcherActions
	ownerName                 string
	ownerUUID                 uuid.UUID
	interactive               bool
	captureChat               bool
}

func newTeammateSession(data minecraft.GameData, ownerName string, ownerUUID uuid.UUID) teammateSession {
	return teammateSession{runtimeID: data.EntityRuntimeID, position: data.PlayerPosition, ownerName: ownerName, ownerUUID: ownerUUID}
}

func validTeammateRole(role string) bool {
	return role == "owner" || role == "helper" || role == "bystander"
}

func teammateChatSender(name string) string {
	// BDS appends a formatting reset to player names in native chat packets.
	return strings.TrimSuffix(name, "§r")
}

func (s *teammateSession) ownerLeft() {
	s.ownerDead = false
	s.policy.leave()
	if s.watcher != nil {
		s.watcher.granted = false
		s.cancelWatcherMove()
		s.clearWatcherIntent()
	}
	if s.interactive {
		s.cancelLumber()
	}
}

func (s *teammateSession) observe(pk packet.Packet) {
	if s.gather != nil {
		s.gather.observe(pk)
	}
	switch data := pk.(type) {
	case *packet.AddPlayer:
		if data.UUID == s.ownerUUID && teammateChatSender(data.Username) == s.ownerName {
			allowedMode := !s.interactive || data.GameType == 0 || data.GameType == 5
			if !allowedMode || (s.interactive && s.ownerRuntimeID != 0 && s.ownerRuntimeID != data.EntityRuntimeID) {
				s.ownerLeft()
			}
			s.policy.ownerPresent = allowedMode && !s.ownerDead
			s.ownerRuntimeID = data.EntityRuntimeID
			s.ownerPosition = data.Position
		}
	case *packet.ActorEvent:
		if s.interactive && s.ownerRuntimeID != 0 && data.EntityRuntimeID == s.ownerRuntimeID {
			switch data.EventType {
			case packet.ActorEventDeath:
				if s.policy.ownerPresent {
					s.ownerLeft()
					s.ownerDead = true
				}
			case packet.ActorEventSpawnAlive:
				if s.ownerDead {
					// Respawning restores presence. All work still needs a fresh owner request.
					s.ownerDead = false
					s.policy.ownerPresent = true
				}
			}
		}
	case *packet.AddActor:
		if data.EntityType == "mushroom_yorkie:mushroom_yorkie" {
			s.dogEntityID = data.EntityUniqueID
			if s.originalDogID == 0 {
				s.originalDogID = data.EntityUniqueID
			}
			if s.originalDogID != 0 && s.originalDogID == data.EntityUniqueID {
				s.originalDogVisible = true
			}
		}
	case *packet.PlayerList:
		for _, entry := range data.Entries {
			if entry.UUID != s.ownerUUID {
				continue
			}
			if entry.ActionType == protocol.PlayerListActionRemove {
				s.ownerLeft()
			} else {
				s.ownerEntityID = entry.EntityUniqueID
			}
		}
	case *packet.RemoveActor:
		if s.originalDogID != 0 && data.EntityUniqueID == s.originalDogID {
			s.originalDogVisible = false
		}
		if s.ownerEntityID != 0 && data.EntityUniqueID == s.ownerEntityID {
			s.ownerLeft()
		}
	case *packet.MovePlayer:
		if data.EntityRuntimeID == s.runtimeID {
			s.position = data.Position
		} else if data.EntityRuntimeID == s.ownerRuntimeID {
			s.ownerPosition = data.Position
		}
	case *packet.CorrectPlayerMovePrediction:
		s.position = data.Position
	case *packet.SetTitle:
		ready := teammateReady
		if s.gather != nil {
			ready = gatherReady
		}
		if s.interactive {
			ready = interactiveReady
		}
		if data.ActionType == packet.TitleActionSetActionBar && data.Text == ready {
			s.ready = true
		}
		if data.ActionType == packet.TitleActionActionbarTextObject {
			var value struct{ Rawtext []struct{ Text string } }
			if json.Unmarshal([]byte(data.Text), &value) == nil && len(value.Rawtext) == 1 && value.Rawtext[0].Text == ready {
				s.ready = true
			}
		}
	case *packet.Text:
		if data.TextType == packet.TextTypeChat && (!s.interactive || s.captureChat) {
			s.transcript = append(s.transcript, teammateChat{Sender: teammateChatSender(data.SourceName), Message: data.Message})
		}
	}
	if s.delivery != nil {
		s.delivery.observe(pk, s)
	}
}

func sendTeammateChat(conn *minecraft.Conn, message string) error {
	if message == "" {
		return nil
	}
	return conn.WritePacket(&packet.Text{TextType: packet.TextTypeChat, SourceName: conn.IdentityData().DisplayName, Message: message})
}

func (s *teammateSession) walkTowardOwner(input *packet.PlayerAuthInput) {
	delta := s.ownerPosition.Sub(s.position)
	distance := math.Hypot(float64(delta[0]), float64(delta[2]))
	if distance <= 2.5 || distance > 16 || math.Abs(float64(delta[1])) > 2 {
		return
	}
	x, z := delta[0]/float32(distance), delta[2]/float32(distance)
	moveForward(input)
	input.Yaw = float32(math.Atan2(float64(-x), float64(z)) * 180 / math.Pi)
	input.HeadYaw, input.InteractYaw = input.Yaw, input.Yaw
	input.CameraOrientation = mgl32.Vec3{x, 0, z}
	input.Delta = mgl32.Vec3{0.18 * x, 0, 0.18 * z}
	s.position = s.position.Add(input.Delta)
}

func fixtureTeammateInput(role string, tick uint64) (bool, string) {
	if role == "bystander" && tick == 8 {
		return false, followRequest
	}
	if role != "owner" {
		return false, ""
	}
	switch tick {
	case 30, 90, 185:
		return false, followRequest
	case 64:
		return false, stopRequest
	}
	return tick >= 33 && tick <= 86 || tick >= 93 && tick <= 180 || tick >= 188 && tick <= 209, ""
}

func (s *teammateSession) visit(ctx context.Context, conn *minecraft.Conn, role string, evidence map[string]any) error {
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	if err := conn.SetReadDeadline(time.Time{}); err != nil {
		return err
	}
	packets, failure := teammatePackets(ctx, conn)
	ticker := time.NewTicker(50 * time.Millisecond)
	defer ticker.Stop()
	var tick, elapsed uint64
	end := uint64(250)
	if s.gather != nil {
		end = gatherEndTick
	}
	if s.delivery != nil {
		end = deliveryEndTick
	}
	for {
		select {
		case <-ctx.Done():
			return ctx.Err()
		case err := <-failure:
			return fmt.Errorf("observe Bedrock teammate session: %w", err)
		case pk := <-packets:
			s.observe(pk)
			if msg, ok := pk.(*packet.Text); s.ready && role == "helper" && ok && msg.TextType == packet.TextTypeChat {
				sender := teammateChatSender(msg.SourceName)
				reply := ""
				if s.delivery != nil && s.gather.collected {
					reply = s.delivery.command(s.policy.ownerPresent, sender, msg.Message, elapsed)
				} else if s.gather != nil {
					reply = s.gather.command(s.policy.ownerPresent, sender, msg.Message, elapsed)
				} else {
					reply = s.policy.command(sender, msg.Message, elapsed)
				}
				if err := sendTeammateChat(conn, reply); err != nil {
					return err
				}
			}
		case <-ticker.C:
			tick++
			input := walkInput(tick)
			if s.ready {
				elapsed++
				walk, reply := fixtureTeammateInput(role, elapsed)
				if s.gather != nil {
					reply = fixtureGatherInput(role, elapsed)
					if role == "helper" {
						reply = s.gather.step(input, elapsed, s.policy.ownerPresent, &s.position)
					}
					if s.delivery != nil {
						var err error
						reply, err = s.delivery.fixtureStep(conn, s, input, role, elapsed, reply)
						if err != nil {
							return err
						}
					}
				} else if role == "helper" {
					var follow bool
					follow, reply = s.policy.step(elapsed)
					if follow {
						s.walkTowardOwner(input)
					}
				} else if walk {
					moveForward(input)
					s.position = s.position.Add(input.Delta)
				}
				if err := sendTeammateChat(conn, reply); err != nil {
					return err
				}
			}
			input.Position = s.position
			if err := conn.WritePacket(input); err != nil {
				return err
			}
			if err := conn.Flush(); err != nil {
				return err
			}
			if !s.ready && tick > 400 {
				return errors.New("did not receive the disposable teammate fixture readiness message")
			}
			if (s.gather == nil && role == "owner" && elapsed == 210) ||
				(s.delivery != nil && s.delivery.scenario == "absent" && role == "owner" && elapsed == 230) || elapsed == end {
				evidence["role"], evidence["transcript"], evidence["dog"] = role, s.transcript, fmt.Sprint(s.dogEntityID)
				if s.gather != nil {
					evidence["gatherInputs"] = map[string]int{"start": s.gather.startCount, "abort": s.gather.abortCount,
						"serverCrack": s.gather.crackEvents}
					evidence["gatherSight"] = map[string]bool{"marker": s.gather.markerSeen, "target": s.gather.targetSeen,
						"changed": s.gather.targetChanged, "logDrop": s.gather.drop != nil, "ownPickup": s.gather.pickedUp}
				}
				if s.delivery != nil {
					evidence["delivery"] = s.delivery.receipt()
				}
				return nil
			}
		}
	}
}
