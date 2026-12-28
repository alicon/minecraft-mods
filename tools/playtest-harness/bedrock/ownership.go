package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/go-gl/mathgl/mgl32"
	"github.com/sandertv/gophertunnel/minecraft"
	"github.com/sandertv/gophertunnel/minecraft/protocol"
	"github.com/sandertv/gophertunnel/minecraft/protocol/packet"
)

const (
	ownershipWorld     = "Headless Mushroom Meadow"
	ownershipWalkWorld = "Headless Mushroom Reciprocal Walk"
	daycareWorld       = "Headless Mushroom Daycare"
	ownershipDog       = "mushroom_yorkie:mushroom_yorkie"
	ownershipEgg       = "mushroom_yorkie:adoption_tag"
	ownershipHarness   = "mushroom_yorkie:yorkie_harness"
	ownershipBall      = "mushroom_yorkie:yorkie_ball"
)

type ownershipCue struct {
	Stage  string  `json:"stage"`
	Action string  `json:"action"`
	Dog    string  `json:"dog"`
	Slot   byte    `json:"slot"`
	X      float32 `json:"x"`
	Z      float32 `json:"z"`
}

type ownershipActor struct {
	runtimeID uint64
	position  mgl32.Vec3
}

type ownershipVisit struct {
	role             string
	daycare          bool
	walkInterruption bool
	sneaking         bool
	cueTicks         int
	deathReported    bool
	deathTicks       int
	respawnRequested bool
	respawnReady     bool
	respawn          []*packet.Respawn
	runtimeID        uint64
	position         mgl32.Vec3
	teleported       bool
	itemIDs          map[string]int32
	items            [9]protocol.ItemInstance
	knownInventory   bool
	inventory        *packet.ContainerOpen
	patchID          uint32
	patch            protocol.BlockPos
	dogs             map[int64]ownershipActor
	cue              ownershipCue
	requested        bool
	sent             bool
	feedback         []string
	actions          []string
}

func newOwnershipVisit(data minecraft.GameData, role, world string) (ownershipVisit, error) {
	if requireInteractiveWorld(data, world) != nil || data.PlayerPermissions != 1 {
		return ownershipVisit{}, errors.New("Mushroom ownership requires its dedicated loopback Survival world")
	}
	ids := make(map[string]int32)
	for _, item := range data.Items {
		ids[item.Name] = int32(item.RuntimeID)
	}
	if ids[ownershipEgg] == 0 || ids[ownershipHarness] == 0 || ids["minecraft:lead"] == 0 {
		return ownershipVisit{}, errors.New("the required Mushroom adoption and harness items are unavailable")
	}
	if world == daycareWorld && ids[ownershipBall] == 0 {
		return ownershipVisit{}, errors.New("the disposable daycare world does not register the Yorkie Ball")
	}
	v := ownershipVisit{role: role, daycare: world == daycareWorld, runtimeID: data.EntityRuntimeID, position: data.PlayerPosition,
		walkInterruption: world == ownershipWalkWorld, itemIDs: ids, dogs: make(map[int64]ownershipActor), patch: protocol.BlockPos{53, 100, 58}}
	if role == "guest" {
		v.patch[0] = 59
	}
	return v, nil
}

func (v *ownershipVisit) observe(pk packet.Packet) {
	switch data := pk.(type) {
	case *packet.DeathInfo:
		if v.walkInterruption {
			v.deathReported = true
			fmt.Fprintf(os.Stderr, "Meadow %s received native death %s\n", v.role, data.Cause)
		}
	case *packet.ActorEvent:
		if v.walkInterruption && data.EntityRuntimeID == v.runtimeID && data.EventType == packet.ActorEventDeath {
			v.deathReported = true
		}
	case *packet.Respawn:
		if v.walkInterruption && v.deathReported && (data.EntityRuntimeID == 0 || data.EntityRuntimeID == v.runtimeID) {
			v.respawn = append(v.respawn, data)
			fmt.Fprintf(os.Stderr, "Meadow %s received respawn state %d for runtime %d at %v\n",
				v.role, data.State, data.EntityRuntimeID, data.Position)
		}
	case *packet.AddActor:
		if data.EntityType == ownershipDog {
			v.dogs[data.EntityUniqueID] = ownershipActor{runtimeID: data.EntityRuntimeID, position: data.Position}
		}
	case *packet.RemoveActor:
		delete(v.dogs, data.EntityUniqueID)
	case *packet.MoveActorAbsolute:
		for id, dog := range v.dogs {
			if dog.runtimeID == data.EntityRuntimeID {
				dog.position = data.Position
				v.dogs[id] = dog
			}
		}
	case *packet.MoveActorDelta:
		for id, dog := range v.dogs {
			if dog.runtimeID == data.EntityRuntimeID {
				for axis, coordinate := range []protocol.Optional[float32]{data.PositionX, data.PositionY, data.PositionZ} {
					if value, present := coordinate.Value(); present {
						dog.position[axis] = value
					}
				}
				v.dogs[id] = dog
			}
		}
	case *packet.UpdateBlock:
		if data.Layer == 0 && data.Position == v.patch {
			v.rememberPatch(data.NewBlockRuntimeID)
		}
	case *packet.UpdateSubChunkBlocks:
		for _, block := range data.Blocks {
			if block.BlockPos == v.patch {
				v.rememberPatch(block.BlockRuntimeID)
			}
		}
	case *packet.UpdateBlockSynced:
		if data.Layer == 0 && data.Position == v.patch {
			v.rememberPatch(data.NewBlockRuntimeID)
		}
	case *packet.MovePlayer:
		if data.EntityRuntimeID == v.runtimeID {
			v.position = data.Position
			v.teleported = v.teleported || data.Mode == packet.MoveModeTeleport
		}
	case *packet.CorrectPlayerMovePrediction:
		if data.PredictionType == packet.PredictionTypePlayer {
			v.position = data.Position
		}
	case *packet.InventoryContent:
		if data.WindowID == protocol.WindowIDInventory {
			copy(v.items[:], data.Content)
			v.knownInventory = len(data.Content) >= len(v.items)
			if v.requested && !v.sent {
				fmt.Fprintf(os.Stderr, "Meadow %s inventory update %s (known=%t actual=%d)\n",
					v.role, v.cue.Stage, v.knownInventory, v.items[v.cue.Slot].Stack.NetworkID)
			}
		}
	case *packet.InventorySlot:
		if data.WindowID == protocol.WindowIDInventory && data.Slot < uint32(len(v.items)) {
			v.items[data.Slot] = data.NewItem
		}
	case *packet.ContainerOpen:
		if data.WindowID == protocol.WindowIDInventory {
			v.inventory = data
		}
	case *packet.SetTitle:
		if data.ActionType != packet.TitleActionSetActionBar && data.ActionType != packet.TitleActionActionbarTextObject {
			return
		}
		if raw, has := strings.CutPrefix(data.Text, "Meadow QA "); has {
			var cue ownershipCue
			if json.Unmarshal([]byte(raw), &cue) == nil && cue != v.cue &&
				cue.X >= 45 && cue.X <= 75 && cue.Z >= 49 && cue.Z <= 85 && int(cue.Slot) < len(v.items) {
				v.cue, v.requested, v.sent = cue, false, false
				v.cueTicks = 0
				fmt.Fprintf(os.Stderr, "Meadow %s received %s, patch %d, selected item %d\n",
					v.role, cue.Stage, v.patchID, v.items[cue.Slot].Stack.NetworkID)
			}
			return
		}
		var title regroupTitle
		if json.Unmarshal([]byte(data.Text), &title) != nil {
			return
		}
		for _, part := range title.RawText {
			if strings.HasPrefix(part.Translate, "mushroom.") {
				v.feedback = append(v.feedback, part.Translate)
				if v.daycare && strings.HasPrefix(part.Translate, "mushroom.fetch.") {
					fmt.Fprintf(os.Stderr, "Daycare %s received %s\n", v.role, part.Translate)
				}
			}
		}
	}
}

func (v *ownershipVisit) rememberPatch(blockID uint32) {
	v.patchID = blockID
	fmt.Fprintf(os.Stderr, "Meadow %s received adoption patch %d\n", v.role, blockID)
}

func (v *ownershipVisit) perform(conn *minecraft.Conn, input *packet.PlayerAuthInput) error {
	cue := v.cue
	direction := mgl32.Vec3{cue.X - v.position[0], 0, cue.Z - v.position[2]}
	if cue.Action == "walk" && direction.Len() > 0.65 {
		aimGatherInput(input, direction)
		moveForward(input)
		input.Delta = direction.Normalize().Mul(0.15)
		v.position = v.position.Add(input.Delta)
		return nil
	}
	if v.sent {
		return nil
	}
	var item string
	switch cue.Action {
	case "adopt":
		item = ownershipEgg
	case "harness":
		item = ownershipHarness
	case "lead":
		item = "minecraft:lead"
	case "throw":
		if !v.daycare || direction.Len() < 2 {
			return nil
		}
		item = ownershipBall
		aimGatherInput(input, direction)
	case "touch", "release":
	case "crouch-touch":
		if !v.walkInterruption || v.cueTicks < 4 {
			return nil
		}
	default:
		return nil
	}
	if !v.requested {
		v.requested = true
		if err := conn.WritePacket(&packet.Interact{ActionType: packet.InteractActionOpenInventory}); err != nil {
			return err
		}
		return conn.WritePacket(&packet.InventoryTransaction{TransactionData: &protocol.MismatchTransactionData{}})
	}
	held := v.items[cue.Slot]
	if !v.knownInventory || held.Stack.NetworkID != v.itemIDs[item] {
		return nil
	}
	var dog ownershipActor
	if cue.Action == "adopt" {
		if v.patchID == 0 {
			return nil
		}
	} else if cue.Action != "throw" {
		id, err := strconv.ParseInt(cue.Dog, 10, 64)
		if err != nil {
			return err
		}
		dog = v.dogs[id]
		if dog.runtimeID == 0 || dog.position.Sub(v.position).Len() > 4 {
			return nil
		}
	}
	if v.inventory != nil {
		closePacket := &packet.ContainerClose{WindowID: v.inventory.WindowID, ContainerType: v.inventory.ContainerType}
		if err := conn.WritePacket(closePacket); err != nil {
			return err
		}
		v.inventory = nil
	}
	if err := conn.WritePacket(&packet.MobEquipment{EntityRuntimeID: v.runtimeID, NewItem: held,
		InventorySlot: cue.Slot, HotBarSlot: cue.Slot}); err != nil {
		return err
	}
	v.sent = true
	v.actions = append(v.actions, cue.Stage)
	fmt.Fprintf(os.Stderr, "Meadow %s input %s (%s) at %v\n", v.role, cue.Action, cue.Stage, v.position)
	if cue.Action == "adopt" {
		click := mgl32.Vec3{0.5, 1, 0.5}
		target := mgl32.Vec3{float32(v.patch[0]), float32(v.patch[1]), float32(v.patch[2])}.Add(click)
		aimGatherInput(input, target.Sub(v.position))
		input.InputData.Set(packet.InputFlagPerformItemInteraction)
		input.ItemInteractionData = protocol.Option(protocol.UseItemTransactionData{
			ActionType: protocol.UseItemActionClickBlock, TriggerType: protocol.TriggerTypePlayerInput,
			BlockPosition: v.patch, BlockFace: 1, HotBarSlot: int32(cue.Slot), HeldItem: held,
			Position: v.position, ClickedPosition: click, BlockRuntimeID: v.patchID,
			ClientPrediction: protocol.ClientPredictionSuccess,
		})
		return nil
	}
	if cue.Action == "throw" {
		return conn.WritePacket(&packet.InventoryTransaction{TransactionData: &protocol.UseItemTransactionData{
			ActionType: protocol.UseItemActionClickAir, TriggerType: protocol.TriggerTypePlayerInput,
			HotBarSlot: int32(cue.Slot), HeldItem: held, Position: v.position, ClientPrediction: protocol.ClientPredictionSuccess,
		}})
	}
	aimGatherInput(input, dog.position.Add(mgl32.Vec3{0, 0.3}).Sub(v.position))
	return conn.WritePacket(&packet.InventoryTransaction{TransactionData: &protocol.UseItemOnEntityTransactionData{
		TargetEntityRuntimeID: dog.runtimeID, ActionType: protocol.UseItemOnEntityActionInteract,
		HotBarSlot: int32(cue.Slot), HeldItem: held, Position: v.position, ClickedPosition: mgl32.Vec3{0, 0.3},
	}})
}

func (v *ownershipVisit) applyCrouch(input *packet.PlayerAuthInput) {
	crouched := v.cue.Action == "crouch-touch" || v.cue.Action == "crouch"
	if crouched {
		input.InputData.Set(packet.InputFlagSneakDown)
		input.InputData.Set(packet.InputFlagSneaking)
		input.InputData.Set(packet.InputFlagSneakCurrentRaw)
	}
	if crouched && !v.sneaking {
		input.InputData.Set(packet.InputFlagStartSneaking)
		input.InputData.Set(packet.InputFlagSneakPressedRaw)
	} else if !crouched && v.sneaking {
		input.InputData.Set(packet.InputFlagStopSneaking)
		input.InputData.Set(packet.InputFlagSneakReleasedRaw)
	}
	v.sneaking = crouched
}

func (v *ownershipVisit) advanceRespawn(conn *minecraft.Conn) error {
	v.deathTicks++
	if v.deathTicks < 12 {
		return nil
	}
	for _, state := range v.respawn {
		switch state.State {
		case packet.RespawnStateSearchingForSpawn:
			if v.respawnRequested {
				continue
			}
			if err := conn.WritePacket(&packet.Respawn{EntityRuntimeID: v.runtimeID, Position: state.Position,
				State: packet.RespawnStateClientReadyToSpawn}); err != nil {
				return err
			}
			v.respawnRequested = true
			fmt.Fprintf(os.Stderr, "Meadow %s accepted the native respawn offer\n", v.role)
		case packet.RespawnStateReadyToSpawn:
			if v.respawnRequested && !v.respawnReady {
				if err := conn.WritePacket(&packet.PlayerAction{EntityRuntimeID: v.runtimeID, ActionType: protocol.PlayerActionRespawn}); err != nil {
					return err
				}
				v.respawnReady = true
				v.position = state.Position
				fmt.Fprintf(os.Stderr, "Meadow %s pressed respawn at the server's offered position %v\n", v.role, v.position)
			}
		}
	}
	v.respawn = nil
	return conn.Flush()
}

func (v *ownershipVisit) play(ctx context.Context, conn *minecraft.Conn, proof map[string]any) error {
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
			return fmt.Errorf("meadow %s timed out at %s: patch=%d dogs=%d position=%v", v.role, v.cue.Stage, v.patchID, len(v.dogs), v.position)
		case err := <-failure:
			return fmt.Errorf("meadow %s read at %s: %w", v.role, v.cue.Stage, err)
		case pk := <-packets:
			v.observe(pk)
		case <-ticker.C:
			if v.deathReported && !v.respawnReady {
				if err := v.advanceRespawn(conn); err != nil {
					return err
				}
				tick++
				continue
			}
			if v.cue.Action == "done" {
				visible := make([]string, 0, len(v.dogs))
				for id := range v.dogs {
					visible = append(visible, strconv.FormatInt(id, 10))
				}
				sort.Strings(visible)
				proof["role"], proof["member"], proof["dogs"] = v.role, true, visible
				proof["actions"], proof["feedback"] = v.actions, v.feedback
				if v.walkInterruption {
					proof["playerID"] = fmt.Sprint(conn.GameData().EntityUniqueID)
					proof["uuid"] = conn.IdentityData().Identity
					proof["deathReported"], proof["respawnRequested"], proof["respawnReady"] = v.deathReported, v.respawnRequested, v.respawnReady
				}
				return nil
			}
			tick++
			v.cueTicks++
			input := walkInput(tick)
			if v.walkInterruption {
				v.applyCrouch(input)
			}
			if v.teleported {
				input.InputData.Set(packet.InputFlagHandledTeleport)
				v.teleported = false
			}
			input.Position = v.position
			if err := v.perform(conn, input); err != nil {
				return err
			}
			input.Position = v.position
			if err := conn.WritePacket(input); err != nil {
				return err
			}
			if err := conn.Flush(); err != nil {
				return err
			}
		}
	}
}
