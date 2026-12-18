package main

import (
	"context"
	"fmt"
	"math"
	"time"

	"github.com/sandertv/gophertunnel/minecraft"
	"github.com/sandertv/gophertunnel/minecraft/protocol"
	"github.com/sandertv/gophertunnel/minecraft/protocol/packet"
)

// Each client acts on the Yorkie it actually received from the disposable server.
// Leave time between inputs so the observer can check guest refusal and the owner's release.
func carryControls(visit int, guest bool, tick uint64) (sneak, use, walk bool) {
	if guest {
		// On rejoin the owner has carried Mushroom a few blocks down the meadow.
		return tick >= 35 && tick < 49, tick == 42, visit == 2 && tick >= 12 && tick < 22
	}
	if visit == 1 {
		// Sit, wait for the guest, lift, stand and walk. Disconnect while carrying.
		return tick >= 62 && tick < 78, tick == 22 || tick == 69, tick >= 89 && tick <= 108
	}
	// Lift the seated dog again. Stand, crouch to set down, then ask him to follow.
	return tick >= 64 && tick < 77 || tick >= 104 && tick < 114, tick == 69 || tick == 126, false
}

func carryVisit(ctx context.Context, conn *minecraft.Conn, guest bool, visit int, observation map[string]any) error {
	// The client spawns in the air. Idle for ten input ticks to land.
	if err := walkForward(ctx, conn, 0); err != nil {
		return err
	}
	data := conn.GameData()
	position := data.PlayerPosition
	var dog *packet.AddActor
	for dog == nil {
		pk, err := conn.ReadPacket()
		if err != nil {
			return fmt.Errorf("locate Mushroom: %w", err)
		}
		switch q := pk.(type) {
		case *packet.AddActor:
			if q.EntityType == "mushroom_yorkie:mushroom_yorkie" {
				dog = q
			}
		case *packet.MovePlayer:
			if q.EntityRuntimeID == data.EntityRuntimeID {
				position = q.Position
			}
		case *packet.CorrectPlayerMovePrediction:
			position = q.Position
		}
	}
	observation["dog"] = fmt.Sprint(dog.EntityUniqueID)
	aim := dog.Position.Sub(position)
	aim[1] += 0.25
	yaw := float32(math.Atan2(float64(-aim[0]), float64(aim[2])) * 180 / math.Pi)
	pitch := float32(math.Atan2(float64(-aim[1]), math.Hypot(float64(aim[0]), float64(aim[2]))) * 180 / math.Pi)
	ticker := time.NewTicker(50 * time.Millisecond)
	defer ticker.Stop()
	previous := false
	duration := uint64(150)
	if !guest && visit == 1 {
		duration = 120
	} // The guest witnesses the owner's disconnect.
	const emptySlot = 8 // Adoption may put the field guide in the selected slot.
	for tick := uint64(1); tick <= duration; tick++ {
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-ticker.C:
		}
		sneak, use, walk := carryControls(visit, guest, tick)
		input := walkInput(10 + tick)
		if walk {
			moveForward(input)
			position[2] += input.Delta[2]
		} else {
			input.Yaw, input.HeadYaw, input.InteractYaw = yaw, yaw, yaw
			input.Pitch, input.InteractPitch = pitch, pitch
			input.CameraOrientation = aim.Normalize()
		}
		if sneak {
			input.InputData.Set(packet.InputFlagSneakDown)
			input.InputData.Set(packet.InputFlagSneaking)
			input.InputData.Set(packet.InputFlagSneakCurrentRaw)
		}
		if sneak && !previous {
			input.InputData.Set(packet.InputFlagStartSneaking)
			input.InputData.Set(packet.InputFlagSneakPressedRaw)
		}
		if !sneak && previous {
			input.InputData.Set(packet.InputFlagStopSneaking)
			input.InputData.Set(packet.InputFlagSneakReleasedRaw)
		}
		previous = sneak
		input.Position = position
		if err := conn.WritePacket(input); err != nil {
			return err
		}
		if tick == 10 {
			if err := conn.WritePacket(&packet.MobEquipment{EntityRuntimeID: data.EntityRuntimeID, InventorySlot: emptySlot, HotBarSlot: emptySlot}); err != nil {
				return err
			}
		}
		if use {
			txn := &protocol.UseItemOnEntityTransactionData{
				TargetEntityRuntimeID: dog.EntityRuntimeID, ActionType: protocol.UseItemOnEntityActionInteract,
				HotBarSlot: emptySlot, Position: position,
			}
			txn.ClickedPosition[1] = 0.25
			if err := conn.WritePacket(&packet.InventoryTransaction{TransactionData: txn}); err != nil {
				return err
			}
		}
		if err := conn.Flush(); err != nil {
			return err
		}
	}
	return nil
}
