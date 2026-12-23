package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"time"

	"github.com/go-gl/mathgl/mgl32"
	"github.com/sandertv/gophertunnel/minecraft"
	"github.com/sandertv/gophertunnel/minecraft/protocol"
	"github.com/sandertv/gophertunnel/minecraft/protocol/packet"
)

const (
	regroupWorld = "Headless NARwhal Regroup"
	regroupCharm = "narwhal_together:regroup_charm"
	regroupReady = "NARwhal QA ready"
)

type regroupVisit struct {
	role, actionBar string
	lastTitle       string
	charmID         int32
	hand            protocol.ItemInstance
	inventory       *packet.ContainerOpen
	requestedSlot   bool
	runtimeID       uint64
	position        mgl32.Vec3
	ready, sent     bool
	teleported      bool
}

func newRegroupVisit(data minecraft.GameData, role string) (regroupVisit, error) {
	if requireInteractiveWorld(data, regroupWorld) != nil || data.PlayerPermissions != 1 {
		return regroupVisit{}, errors.New("Regroup requires its dedicated loopback Survival world and member permission")
	}
	var charmID int32
	items := map[string]bool{}
	for _, item := range data.Items {
		items[item.Name] = true
		if item.Name == regroupCharm {
			charmID = int32(item.RuntimeID)
		}
	}
	if charmID == 0 || !items["mushroom_yorkie:padded_vest"] || !items["cops_robbers:vehicle_controls"] {
		return regroupVisit{}, errors.New("all three Bedrock add-ons must be in the client item registry")
	}
	return regroupVisit{
		role: role, charmID: charmID, runtimeID: data.EntityRuntimeID, position: data.PlayerPosition,
	}, nil
}

type regroupTitle struct {
	RawText []struct {
		Text      string          `json:"text"`
		Translate string          `json:"translate"`
		With      json.RawMessage `json:"with"`
	} `json:"rawtext"`
}

func (title regroupTitle) confirms(key, name string) bool {
	for _, part := range title.RawText {
		if part.Translate != "message.narwhal_together."+key {
			continue
		}
		var substitution regroupTitle
		if json.Unmarshal(part.With, &substitution) == nil && len(substitution.RawText) == 1 &&
			substitution.RawText[0].Text == name {
			return true
		}
	}
	return false
}

func (title regroupTitle) ready(raw string) bool {
	return raw == regroupReady || len(title.RawText) == 1 && title.RawText[0].Text == regroupReady
}

func (v *regroupVisit) observe(pk packet.Packet) {
	switch data := pk.(type) {
	case *packet.ContainerOpen:
		if v.requestedSlot && data.WindowID == protocol.WindowIDInventory {
			v.inventory = data
		}
	case *packet.InventoryContent:
		if data.WindowID == protocol.WindowIDInventory && len(data.Content) > 0 {
			v.hand = data.Content[0]
		}
	case *packet.InventorySlot:
		if data.WindowID == protocol.WindowIDInventory && data.Slot == 0 {
			v.hand = data.NewItem
		}
	case *packet.MovePlayer:
		if data.EntityRuntimeID == v.runtimeID {
			v.position = data.Position
			v.teleported = data.Mode == packet.MoveModeTeleport || v.teleported
		}
	case *packet.CorrectPlayerMovePrediction:
		if data.PredictionType == packet.PredictionTypePlayer {
			v.position = data.Position
		}
	case *packet.SetTitle:
		if data.ActionType != packet.TitleActionSetActionBar && data.ActionType != packet.TitleActionActionbarTextObject {
			return
		}
		if data.Text != v.lastTitle {
			fmt.Fprintf(os.Stderr, "Regroup %s action bar: %q\n", v.role, data.Text)
			v.lastTitle = data.Text
		}
		var title regroupTitle
		_ = json.Unmarshal([]byte(data.Text), &title)
		v.ready = v.ready || title.ready(data.Text)
		if v.role == "host" && title.confirms("arrived", "NarwhalGuest") ||
			v.role == "guest" && v.sent && title.confirms("teleported", "NarwhalHost") {
			v.actionBar = data.Text
		}
	}
}

func (v *regroupVisit) useAndObserve(ctx context.Context, conn *minecraft.Conn, proof map[string]any) error {
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	limit := 55 * time.Second
	if v.role == "guest" {
		limit = 20 * time.Second
	}
	if err := conn.SetReadDeadline(time.Now().Add(limit)); err != nil {
		return err
	}
	packets, failure := teammatePackets(ctx, conn)
	ticker := time.NewTicker(50 * time.Millisecond)
	defer ticker.Stop()
	var completeAt time.Time
	var tick uint64
	for {
		select {
		case <-ctx.Done():
			return ctx.Err()
		case err := <-failure:
			return fmt.Errorf("Regroup %s read (ready=%t sent=%t slotItem=%d stackID=%d): %w", v.role, v.ready, v.sent, v.hand.Stack.NetworkID, v.hand.StackNetworkID, err)
		case pk := <-packets:
			v.observe(pk)
			if v.actionBar != "" && completeAt.IsZero() {
				completeAt = time.Now().Add(time.Second)
			}
		case now := <-ticker.C:
			if !completeAt.IsZero() && now.After(completeAt) {
				proof["role"], proof["actionBar"], proof["usedCharm"] = v.role, v.actionBar, v.sent
				proof["position"], proof["member"] = v.position, true
				if v.role == "guest" {
					proof["retainedCharm"] = v.hand.Stack.NetworkID == v.charmID && v.hand.Stack.Count == 1
				}
				return nil
			}
			tick++
			input := walkInput(tick)
			input.Position = v.position
			if v.teleported {
				input.InputData.Set(packet.InputFlagHandledTeleport)
				v.teleported = false
			}
			if err := conn.WritePacket(input); err != nil {
				return err
			}
			if v.role == "guest" && v.ready && !v.requestedSlot {
				v.requestedSlot = true
				if err := conn.WritePacket(&packet.Interact{ActionType: packet.InteractActionOpenInventory}); err != nil {
					return err
				}
				// Read authoritative inventory before selecting the prepared charm.
				if err := conn.WritePacket(&packet.InventoryTransaction{TransactionData: &protocol.MismatchTransactionData{}}); err != nil {
					return err
				}
			} else if v.role == "guest" && v.ready && !v.sent && v.hand.Stack.NetworkID == v.charmID &&
				v.hand.Stack.Count == 1 && v.hand.StackNetworkID != 0 {
				if v.inventory != nil {
					if err := conn.WritePacket(&packet.ContainerClose{WindowID: v.inventory.WindowID, ContainerType: v.inventory.ContainerType}); err != nil {
						return err
					}
				}
				fmt.Fprintf(os.Stderr, "Regroup guest sent Use for the server-issued charm at %v\n", v.position)
				if err := conn.WritePacket(&packet.MobEquipment{EntityRuntimeID: v.runtimeID, NewItem: v.hand}); err != nil {
					return err
				}
				action := &protocol.UseItemTransactionData{
					ActionType: protocol.UseItemActionClickAir, TriggerType: protocol.TriggerTypePlayerInput,
					HeldItem: v.hand, Position: v.position, ClientPrediction: protocol.ClientPredictionSuccess,
				}
				if err := conn.WritePacket(&packet.InventoryTransaction{TransactionData: action}); err != nil {
					return err
				}
				v.sent = true
			}
			if err := conn.Flush(); err != nil {
				return err
			}
		}
	}
}
