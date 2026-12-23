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
	regroupWorld     = "Headless NARwhal Regroup"
	regroupRideWorld = "Headless NARwhal Ride"
	regroupCharm     = "narwhal_together:regroup_charm"
	regroupReady     = "NARwhal QA ready"
)

type regroupVisit struct {
	role, actionBar string
	lastTitle       string
	charmID         int32
	hotbarSlot      byte
	crafter         *regroupCrafter
	rider           *patrolVisit
	hand            protocol.ItemInstance
	inventory       *packet.ContainerOpen
	requestedSlot   bool
	runtimeID       uint64
	position        mgl32.Vec3
	ready, sent     bool
	teleported      bool
}

func newRegroupVisit(data minecraft.GameData, role, world string) (regroupVisit, error) {
	if requireInteractiveWorld(data, world) != nil || data.PlayerPermissions != 1 {
		return regroupVisit{}, errors.New("Regroup requires its dedicated loopback Survival world and member permission")
	}
	var charmID int32
	items := map[string]int32{}
	for _, item := range data.Items {
		items[item.Name] = int32(item.RuntimeID)
		if item.Name == regroupCharm {
			charmID = int32(item.RuntimeID)
		}
	}
	if charmID == 0 || items["mushroom_yorkie:padded_vest"] == 0 || items["cops_robbers:vehicle_controls"] == 0 {
		return regroupVisit{}, errors.New("all three Bedrock add-ons must be in the client item registry")
	}
	visit := regroupVisit{role: role, charmID: charmID, runtimeID: data.EntityRuntimeID, position: data.PlayerPosition}
	if world == regroupCraftWorld && role == "guest" {
		visit.hotbarSlot = regroupCraftSlot
		visit.crafter = newRegroupCrafter(items)
	}
	if world == regroupRideWorld && role == "guest" {
		visit.rider = &patrolVisit{role: role, playerID: data.EntityUniqueID,
			runtimeID: data.EntityRuntimeID, position: data.PlayerPosition}
	}
	return visit, nil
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
	if v.crafter != nil {
		v.crafter.observe(pk)
	}
	if v.rider != nil {
		v.rider.observe(pk)
	}
	switch data := pk.(type) {
	case *packet.ContainerOpen:
		if v.requestedSlot && data.WindowID == protocol.WindowIDInventory {
			v.inventory = data
		}
	case *packet.InventoryContent:
		if data.WindowID == protocol.WindowIDInventory && len(data.Content) > int(v.hotbarSlot) {
			v.hand = data.Content[v.hotbarSlot]
		}
	case *packet.InventorySlot:
		if data.WindowID == protocol.WindowIDInventory && data.Slot == uint32(v.hotbarSlot) {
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
			if c := v.crafter; c != nil {
				slots, _ := c.ingredientSlots()
				fmt.Fprintf(os.Stderr, "Regroup crafting stalled: recipe=%t table=%d ingredients=%d opened=%t workbench=%t requested=%t accepted=%t\n",
					c.recipe != nil, c.tableID, len(slots), c.opened, c.workbench != nil, c.requested, c.accepted)
			}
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
					if v.crafter != nil {
						proof["craftedCharm"] = v.crafter.accepted
					}
					if v.rider != nil {
						proof["cruiser"] = fmt.Sprint(v.rider.car.actorID)
						proof["boardedCruiser"] = v.sent
						proof["dismountedCruiser"] = v.rider.seat == protocol.EntityLinkRemove
					}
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
			if v.ready && v.crafter != nil {
				if err := v.crafter.advance(v, conn, input); err != nil {
					return err
				}
			}
			if v.rider != nil {
				v.rider.stepTicks++
				if err := v.rider.controlRequest(conn, input); err != nil {
					return err
				}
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
				v.hand.Stack.Count == 1 && v.hand.StackNetworkID != 0 && (v.crafter == nil || v.crafter.workbench == nil) &&
				(v.rider == nil || v.rider.seat == protocol.EntityLinkRider) {
				if err := v.closeInventory(conn); err != nil {
					return err
				}
				fmt.Fprintf(os.Stderr, "Regroup guest sent Use for the server-issued charm at %v\n", v.position)
				if err := conn.WritePacket(&packet.MobEquipment{EntityRuntimeID: v.runtimeID, NewItem: v.hand,
					InventorySlot: v.hotbarSlot, HotBarSlot: v.hotbarSlot}); err != nil {
					return err
				}
				action := &protocol.UseItemTransactionData{
					ActionType: protocol.UseItemActionClickAir, TriggerType: protocol.TriggerTypePlayerInput,
					HeldItem: v.hand, HotBarSlot: int32(v.hotbarSlot), Position: v.position, ClientPrediction: protocol.ClientPredictionSuccess,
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

func (v *regroupVisit) closeInventory(conn *minecraft.Conn) error {
	if v.inventory == nil {
		return nil
	}
	close := &packet.ContainerClose{WindowID: v.inventory.WindowID, ContainerType: v.inventory.ContainerType}
	v.inventory = nil
	return conn.WritePacket(close)
}
