package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"strings"
	"time"

	"github.com/go-gl/mathgl/mgl32"
	"github.com/sandertv/gophertunnel/minecraft"
	"github.com/sandertv/gophertunnel/minecraft/protocol"
	"github.com/sandertv/gophertunnel/minecraft/protocol/packet"
)

const patrolWorld = "Headless Cops Patrol"

type patrolInstruction struct {
	Action string  `json:"action"`
	Stage  string  `json:"stage"`
	X      float32 `json:"x"`
	Z      float32 `json:"z"`
}

type patrolVehicle struct {
	runtimeID uint64
	actorID   int64
	position  mgl32.Vec3
}

type patrolVisit struct {
	role           string
	playerID       int64
	runtimeID      uint64
	position       mgl32.Vec3
	teleported     bool
	controlsID     int32
	controls       protocol.ItemInstance
	inventory      *packet.ContainerOpen
	car            patrolVehicle
	seat           byte
	instruction    patrolInstruction
	stepTicks      int
	requested      bool
	feedback       []string
	actions        []string
	driverTicks    int
	passengerTicks int
}

func newPatrolVisit(data minecraft.GameData, role string) (patrolVisit, error) {
	if requireInteractiveWorld(data, patrolWorld) != nil || data.PlayerPermissions != 1 {
		return patrolVisit{}, errors.New("patrol requires its dedicated loopback Survival world and member permission")
	}
	for _, item := range data.Items {
		if item.Name == "cops_robbers:vehicle_controls" {
			return patrolVisit{role: role, playerID: data.EntityUniqueID, runtimeID: data.EntityRuntimeID,
				position: data.PlayerPosition, controlsID: int32(item.RuntimeID)}, nil
		}
	}
	return patrolVisit{}, errors.New("the joined world does not register the patrol controls")
}

func (p *patrolVisit) observeLink(link protocol.EntityLink) {
	if link.RiderEntityUniqueID == p.playerID && link.RiddenEntityUniqueID == p.car.actorID {
		p.seat = link.Type
	}
}

func (p *patrolVisit) observe(pk packet.Packet) {
	switch data := pk.(type) {
	case *packet.AddActor:
		if data.EntityType == "cops_robbers:police_cruiser" {
			p.car = patrolVehicle{runtimeID: data.EntityRuntimeID, actorID: data.EntityUniqueID, position: data.Position}
			for _, link := range data.EntityLinks {
				p.observeLink(link)
			}
		}
	case *packet.SetActorLink:
		p.observeLink(data.EntityLink)
	case *packet.MoveActorAbsolute:
		if data.EntityRuntimeID == p.car.runtimeID {
			p.car.position = data.Position
		}
	case *packet.MoveActorDelta:
		if data.EntityRuntimeID == p.car.runtimeID {
			for axis, coordinate := range []protocol.Optional[float32]{data.PositionX, data.PositionY, data.PositionZ} {
				if value, present := coordinate.Value(); present {
					p.car.position[axis] = value
				}
			}
		}
	case *packet.MovePlayer:
		if data.EntityRuntimeID == p.runtimeID {
			p.position = data.Position
			p.teleported = p.teleported || data.Mode == packet.MoveModeTeleport
		}
	case *packet.CorrectPlayerMovePrediction:
		if data.PredictionType == packet.PredictionTypePlayer {
			p.position = data.Position
		}
	case *packet.ContainerOpen:
		if data.WindowID == protocol.WindowIDInventory {
			p.inventory = data
		}
	case *packet.InventoryContent:
		if data.WindowID == protocol.WindowIDInventory && len(data.Content) > 0 {
			p.controls = data.Content[0]
		}
	case *packet.InventorySlot:
		if data.WindowID == protocol.WindowIDInventory && data.Slot == 0 {
			p.controls = data.NewItem
		}
	case *packet.SetTitle:
		if data.ActionType != packet.TitleActionSetActionBar && data.ActionType != packet.TitleActionActionbarTextObject {
			return
		}
		if raw, has := strings.CutPrefix(data.Text, "Patrol QA "); has {
			var instruction patrolInstruction
			if json.Unmarshal([]byte(raw), &instruction) == nil && instruction != p.instruction &&
				instruction.X >= -10 && instruction.X <= 58 && instruction.Z >= -10 && instruction.Z <= 48 {
				p.instruction, p.stepTicks, p.requested = instruction, 0, false
			}
			return
		}
		var title regroupTitle
		if json.Unmarshal([]byte(data.Text), &title) == nil {
			for _, part := range title.RawText {
				if strings.HasPrefix(part.Translate, "cops_robbers.") {
					p.feedback = append(p.feedback, part.Translate)
				}
			}
		}
	}
}

func (p *patrolVisit) controlRequest(conn *minecraft.Conn, input *packet.PlayerAuthInput) error {
	action := p.instruction.Action
	if p.requested || (action != "board" && action != "use" && action != "leave") {
		return nil
	}
	var wire packet.Packet
	switch action {
	case "board":
		if p.car.runtimeID == 0 || p.car.position.Sub(p.position).Len() > 4 {
			return nil
		}
		if err := conn.WritePacket(&packet.MobEquipment{EntityRuntimeID: p.runtimeID, InventorySlot: 1, HotBarSlot: 1}); err != nil {
			return err
		}
		aimGatherInput(input, p.car.position.Add(mgl32.Vec3{0, 0.8}).Sub(p.position))
		wire = &packet.InventoryTransaction{TransactionData: &protocol.UseItemOnEntityTransactionData{
			TargetEntityRuntimeID: p.car.runtimeID, ActionType: protocol.UseItemOnEntityActionInteract,
			HotBarSlot: 1, Position: p.position, ClickedPosition: mgl32.Vec3{0, 0.6},
		}}
	case "use":
		if p.controls.Stack.NetworkID != p.controlsID || p.controls.Stack.Count != 1 {
			if p.stepTicks == 1 {
				if err := conn.WritePacket(&packet.Interact{ActionType: packet.InteractActionOpenInventory}); err != nil {
					return err
				}
				return conn.WritePacket(&packet.InventoryTransaction{TransactionData: &protocol.MismatchTransactionData{}})
			}
			return nil
		}
		if p.inventory != nil {
			if err := conn.WritePacket(&packet.ContainerClose{WindowID: p.inventory.WindowID, ContainerType: p.inventory.ContainerType}); err != nil {
				return err
			}
			p.inventory = nil
		}
		if err := conn.WritePacket(&packet.MobEquipment{EntityRuntimeID: p.runtimeID, NewItem: p.controls}); err != nil {
			return err
		}
		wire = &packet.InventoryTransaction{TransactionData: &protocol.UseItemTransactionData{
			ActionType: protocol.UseItemActionClickAir, TriggerType: protocol.TriggerTypePlayerInput,
			HeldItem: p.controls, Position: p.position, ClientPrediction: protocol.ClientPredictionSuccess,
		}}
	case "leave":
		if p.seat == protocol.EntityLinkRemove || p.car.runtimeID == 0 {
			return nil
		}
		wire = &packet.Interact{ActionType: packet.InteractActionLeaveVehicle, TargetEntityRuntimeID: p.car.runtimeID,
			Position: protocol.Option(p.position)}
	}
	p.requested = true
	p.actions = append(p.actions, p.instruction.Stage)
	fmt.Fprintf(os.Stderr, "Patrol %s input %s (%s) at %v\n", p.role, p.instruction.Action, p.instruction.Stage, p.position)
	return conn.WritePacket(wire)
}

func (p *patrolVisit) move(input *packet.PlayerAuthInput) {
	stage := p.instruction
	var start mgl32.Vec3
	switch stage.Action {
	case "steer":
		if p.seat != protocol.EntityLinkPassenger || p.stepTicks > 20 {
			return
		}
		p.passengerTicks++
		aimGatherInput(input, mgl32.Vec3{1, 0, 0})
		moveForward(input)
		input.Delta = mgl32.Vec3{}
		return
	case "drive":
		if p.seat != protocol.EntityLinkRider || p.role != "driver" {
			return
		}
		start = p.car.position
	case "walk":
		if p.seat != protocol.EntityLinkRemove {
			return
		}
		start = p.position
	default:
		return
	}
	direction := mgl32.Vec3{stage.X - start[0], 0, stage.Z - start[2]}
	if direction.Len() < 0.55 {
		return
	}
	direction = direction.Normalize()
	aimGatherInput(input, direction)
	moveForward(input)
	if stage.Action == "drive" {
		p.driverTicks++
		input.Delta = mgl32.Vec3{}
		return
	}
	input.Delta = direction.Mul(0.15)
	p.position = p.position.Add(input.Delta)
}

func (p *patrolVisit) play(ctx context.Context, conn *minecraft.Conn, proof map[string]any) error {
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
			return fmt.Errorf("patrol %s timed out at %s seat %d car %v position %v", p.role, p.instruction.Stage, p.seat, p.car.position, p.position)
		case err := <-failure:
			return fmt.Errorf("patrol %s read at %s: %w", p.role, p.instruction.Stage, err)
		case pk := <-packets:
			p.observe(pk)
		case <-ticker.C:
			if p.instruction.Action == "done" {
				proof["role"], proof["member"], proof["car"] = p.role, true, fmt.Sprint(p.car.actorID)
				proof["feedback"], proof["actions"] = p.feedback, p.actions
				proof["driverTicks"], proof["passengerTicks"] = p.driverTicks, p.passengerTicks
				return nil
			}
			tick++
			p.stepTicks++
			input := walkInput(tick)
			if p.teleported {
				input.InputData.Set(packet.InputFlagHandledTeleport)
				p.teleported = false
			}
			p.move(input)
			input.Position = p.position
			if err := p.controlRequest(conn, input); err != nil {
				return err
			}
			if err := conn.WritePacket(input); err != nil {
				return err
			}
			if err := conn.Flush(); err != nil {
				return err
			}
		}
	}
}
