package main

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"strings"
	"time"

	"github.com/sandertv/gophertunnel/minecraft"
	"github.com/sandertv/gophertunnel/minecraft/protocol"
	"github.com/sandertv/gophertunnel/minecraft/protocol/packet"
)

const regroupCycleWorld = "Headless NARwhal Cycle"

type cycleMember struct {
	Name  string `json:"name"`
	UUID  string `json:"uuid"`
	ID    string `json:"id"`
	Added bool   `json:"added"`
}

type cycleFeedback struct {
	Key  string `json:"key"`
	Name string `json:"name,omitempty"`
}

type cycleCue struct {
	Action string `json:"action"`
	Stage  string `json:"stage"`
}

type regroupCycleVisit struct {
	base       *regroupVisit
	player     string
	selfID     string
	selfUUID   string
	startDim   int32
	pendingDim *packet.ChangeDimension
	dimensions []int32
	roster     map[string]cycleMember
	players    []cycleMember
	feedback   []cycleFeedback
	cued       cycleCue
	sent       []string
}

func newRegroupCycleVisit(base *regroupVisit, conn *minecraft.Conn) regroupCycleVisit {
	data, identity := conn.GameData(), conn.IdentityData()
	return regroupCycleVisit{base: base, player: identity.DisplayName, selfID: fmt.Sprint(data.EntityUniqueID),
		selfUUID: identity.Identity, startDim: data.Dimension, roster: make(map[string]cycleMember)}
}

func cyclePlayer(name string) bool {
	return name == "NarwhalGuest" || name == "NarwhalHost" || name == "NarwhalPeer"
}

func (v *regroupCycleVisit) observe(pk packet.Packet) {
	v.base.observe(pk)
	switch message := pk.(type) {
	case *packet.ChangeDimension:
		v.pendingDim = message
		v.base.position = message.Position
	case *packet.PlayerList:
		for _, entry := range message.Entries {
			key := entry.UUID.String()
			if entry.ActionType == protocol.PlayerListActionRemove {
				if member, ok := v.roster[key]; ok {
					member.Added = false
					v.players = append(v.players, member)
					delete(v.roster, key)
				}
			} else if entry.ActionType == protocol.PlayerListActionAdd && cyclePlayer(entry.Username) {
				member := cycleMember{entry.Username, key, fmt.Sprint(entry.EntityUniqueID), true}
				if v.roster[key] != member {
					v.players = append(v.players, member)
					v.roster[key] = member
				}
			}
		}
	case *packet.SetTitle:
		if message.ActionType != packet.TitleActionSetActionBar && message.ActionType != packet.TitleActionActionbarTextObject {
			return
		}
		if payload, ok := strings.CutPrefix(message.Text, "NARwhal Cycle "); ok {
			var cue cycleCue
			if json.Unmarshal([]byte(payload), &cue) == nil && (cue.Action == "use" || cue.Action == "done") {
				v.cued = cue
			}
			return
		}
		var title regroupTitle
		if json.Unmarshal([]byte(message.Text), &title) != nil {
			return
		}
		for _, part := range title.RawText {
			key, recognized := strings.CutPrefix(part.Translate, "message.narwhal_together.")
			if !recognized {
				continue
			}
			row := cycleFeedback{Key: key}
			var with regroupTitle
			if json.Unmarshal(part.With, &with) == nil && len(with.RawText) == 1 {
				row.Name = with.RawText[0].Text
			}
			v.feedback = append(v.feedback, row)
		}
	}
}

func (v *regroupCycleVisit) acknowledgeDimension(conn *minecraft.Conn) error {
	message := v.pendingDim
	if message == nil {
		return nil
	}
	for _, payload := range []packet.Packet{
		&packet.ServerBoundLoadingScreen{Type: packet.LoadingScreenTypeStart, LoadingScreenID: message.LoadingScreenID},
		&packet.PlayerAction{EntityRuntimeID: v.base.runtimeID, ActionType: protocol.PlayerActionDimensionChangeDone},
		&packet.ServerBoundLoadingScreen{Type: packet.LoadingScreenTypeEnd, LoadingScreenID: message.LoadingScreenID},
	} {
		if err := conn.WritePacket(payload); err != nil {
			return err
		}
	}
	v.dimensions = append(v.dimensions, message.Dimension)
	v.pendingDim = nil
	fmt.Fprintf(os.Stderr, "Regroup cycle %s acknowledged dimension %d at %v\n", v.player, message.Dimension, message.Position)
	return nil
}

func (v *regroupCycleVisit) useCharm(conn *minecraft.Conn) error {
	base := v.base
	if v.cued.Action != "use" || v.cued.Stage == "" {
		return nil
	}
	for _, step := range v.sent {
		if step == v.cued.Stage {
			return nil
		}
	}
	if base.hand.Stack.NetworkID != base.charmID || base.hand.Stack.Count != 1 || base.hand.StackNetworkID == 0 {
		if base.requestedSlot {
			return nil
		}
		base.requestedSlot = true
		if err := conn.WritePacket(&packet.Interact{ActionType: packet.InteractActionOpenInventory}); err != nil {
			return err
		}
		return conn.WritePacket(&packet.InventoryTransaction{TransactionData: &protocol.MismatchTransactionData{}})
	}
	if err := base.closeInventory(conn); err != nil {
		return err
	}
	if err := conn.WritePacket(&packet.MobEquipment{EntityRuntimeID: base.runtimeID, NewItem: base.hand}); err != nil {
		return err
	}
	action := &protocol.UseItemTransactionData{
		ActionType: protocol.UseItemActionClickAir, TriggerType: protocol.TriggerTypePlayerInput,
		HeldItem: base.hand, Position: base.position, ClientPrediction: protocol.ClientPredictionSuccess,
	}
	v.sent = append(v.sent, v.cued.Stage)
	fmt.Fprintf(os.Stderr, "Regroup cycle %s sent %s at %v\n", v.player, v.cued.Stage, base.position)
	return conn.WritePacket(&packet.InventoryTransaction{TransactionData: action})
}

func (v *regroupCycleVisit) play(ctx context.Context, conn *minecraft.Conn, proof map[string]any) error {
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	deadline, _ := ctx.Deadline()
	if err := conn.SetReadDeadline(deadline); err != nil {
		return err
	}
	packets, failure := teammatePackets(ctx, conn)
	ticker := time.NewTicker(50 * time.Millisecond)
	defer ticker.Stop()
	var tick uint64
	for {
		select {
		case <-ctx.Done():
			return fmt.Errorf("Regroup cycle %s stopped at %s: %w", v.player, v.cued.Stage, ctx.Err())
		case err := <-failure:
			return fmt.Errorf("Regroup cycle %s read at %s: %w", v.player, v.cued.Stage, err)
		case pk := <-packets:
			v.observe(pk)
		case <-ticker.C:
			if v.cued.Action == "done" {
				proof["role"], proof["member"], proof["name"] = v.base.role, true, v.player
				proof["playerID"], proof["uuid"], proof["startDimension"] = v.selfID, v.selfUUID, v.startDim
				proof["dimensions"], proof["players"], proof["feedback"], proof["actions"] = v.dimensions, v.players, v.feedback, v.sent
				proof["retainedCharm"] = v.base.hand.Stack.NetworkID == v.base.charmID && v.base.hand.Stack.Count == 1
				return nil
			}
			if err := v.acknowledgeDimension(conn); err != nil {
				return err
			}
			tick++
			input := walkInput(tick)
			input.Position = v.base.position
			if v.base.teleported {
				input.InputData.Set(packet.InputFlagHandledTeleport)
				v.base.teleported = false
			}
			if err := conn.WritePacket(input); err != nil {
				return err
			}
			if err := v.useCharm(conn); err != nil {
				return err
			}
			if err := conn.Flush(); err != nil {
				return err
			}
		}
	}
}
