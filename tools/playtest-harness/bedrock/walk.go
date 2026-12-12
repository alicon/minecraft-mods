package main

import (
	"context"
	"fmt"
	"time"

	"github.com/sandertv/gophertunnel/minecraft"
	"github.com/sandertv/gophertunnel/minecraft/protocol"
	"github.com/sandertv/gophertunnel/minecraft/protocol/packet"
)

func walkInput(tick uint64) *packet.PlayerAuthInput {
	input := &packet.PlayerAuthInput{
		Tick:             tick,
		InputData:        protocol.NewInputFlags(packet.InputFlagCount),
		InputMode:        packet.InputModeMouse,
		PlayMode:         packet.PlayModeNormal,
		InteractionModel: packet.InteractionModelCrosshair,
	}
	input.CameraOrientation[2] = 1
	return input
}

func moveForward(input *packet.PlayerAuthInput) {
	input.InputData.Set(packet.InputFlagUp)
	input.MoveVector[1] = 1
	input.AnalogueMoveVector[1] = 1
	input.RawMoveVector[1] = 1
	input.Delta[2] = 0.18
}

// walkForward sends normal Bedrock player inputs with a predicted position on flat ground.
// The disposable server checks the actual avatar location independently.
func walkForward(ctx context.Context, conn *minecraft.Conn, walkTicks uint64) error {
	position := conn.GameData().PlayerPosition
	ticker := time.NewTicker(50 * time.Millisecond)
	defer ticker.Stop()
	for tick := uint64(1); tick <= walkTicks+10; tick++ {
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-ticker.C:
		}
		input := walkInput(tick)
		if tick > 5 && tick <= walkTicks+5 {
			moveForward(input)
			position[2] += input.Delta[2]
		}
		input.Position = position
		if err := conn.WritePacket(input); err != nil {
			return fmt.Errorf("send forward input: %w", err)
		}
		if err := conn.Flush(); err != nil {
			return fmt.Errorf("flush forward input: %w", err)
		}
	}
	return nil
}
