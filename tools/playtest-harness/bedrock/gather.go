package main

import (
	"errors"
	"math"

	"github.com/go-gl/mathgl/mgl32"
	"github.com/sandertv/gophertunnel/minecraft"
	"github.com/sandertv/gophertunnel/minecraft/protocol"
	"github.com/sandertv/gophertunnel/minecraft/protocol/packet"
)

const (
	gatherWorld     = "Headless teammate logging"
	gatherReady     = "Mushroom QA tagged oak log ready"
	gatherMarker    = "Mushroom QA gather target"
	gatherRequest   = "Pickles, gather a log"
	gatherReply     = "I'll gather one oak log."
	gatherStopReply = "I'll stop gathering."
	gatherDoneReply = "I collected one oak log."
	gatherLimit     = 125
	gatherEndTick   = 250
)

// This dedicated test has one harvestable block. Chat never supplies a target.
var gatherTarget = protocol.BlockPos{64, 101, 60}
var gatherCenter = mgl32.Vec3{64.5, 101.5, 60.5}

type gatherTask struct {
	oakLogID                              int32
	interactive                           bool
	helperRuntimeID                       uint64
	markerID                              uint64
	markerUniqueID                        int64
	markerSeen, targetSeen, targetChanged bool
	targetRuntimeID                       uint32
	until                                 uint64
	breaking                              bool
	collected                             bool
	pickedUp                              bool
	drop                                  *packet.AddItemActor
	startCount, abortCount                int
	crackEvents                           int
}

func newGatherTask(data minecraft.GameData) (*gatherTask, error) {
	if (data.WorldName != gatherWorld && data.WorldName != deliveryWorld && data.WorldName != interactiveLumberWorld) ||
		data.Dimension != 0 || data.WorldGameMode != 0 ||
		(data.PlayerGameMode != 0 && data.PlayerGameMode != 5) {
		return nil, errors.New("teammate gathering requires the dedicated Survival test world")
	}
	for _, item := range data.Items {
		if item.Name == "minecraft:oak_log" {
			return &gatherTask{oakLogID: int32(item.RuntimeID), helperRuntimeID: data.EntityRuntimeID,
				interactive: data.WorldName == interactiveLumberWorld}, nil
		}
	}
	return nil, errors.New("the native item registry did not contain minecraft:oak_log")
}

func (g *gatherTask) observeTarget(position protocol.BlockPos, runtimeID uint32) {
	if position != gatherTarget {
		return
	}
	if !g.targetSeen {
		g.targetSeen, g.targetRuntimeID = true, runtimeID
	} else if runtimeID != g.targetRuntimeID {
		g.targetChanged = true
	}
}

func (g *gatherTask) observe(pk packet.Packet) {
	switch data := pk.(type) {
	case *packet.AddActor:
		if data.EntityType == "minecraft:armor_stand" && data.Position.Sub(gatherCenter).Len() < 1.5 {
			g.markerID = data.EntityRuntimeID
			g.markerUniqueID = data.EntityUniqueID
			g.markerSeen = data.EntityMetadata[protocol.EntityDataKeyName] == gatherMarker
		}
	case *packet.RemoveActor:
		if g.markerUniqueID != 0 && data.EntityUniqueID == g.markerUniqueID {
			g.markerSeen = false
		}
	case *packet.SetActorData:
		if name, present := data.EntityMetadata[protocol.EntityDataKeyName]; g.markerID != 0 && data.EntityRuntimeID == g.markerID && present {
			g.markerSeen = name == gatherMarker
		}
	case *packet.UpdateBlock:
		if data.Layer == 0 {
			g.observeTarget(data.Position, data.NewBlockRuntimeID)
		}
	case *packet.UpdateSubChunkBlocks:
		for _, block := range data.Blocks {
			g.observeTarget(block.BlockPos, block.BlockRuntimeID)
		}
	case *packet.LevelEvent:
		if data.EventType == packet.LevelEventStartBlockCracking && data.Position.Sub(gatherCenter).Len() < 1 {
			g.crackEvents++
		}
	case *packet.AddItemActor:
		if (!g.interactive || (g.breaking && g.drop == nil)) && data.Item.Stack.NetworkID == g.oakLogID && data.Position.Sub(gatherCenter).Len() < 2 {
			g.drop = data
		}
	case *packet.TakeItemActor:
		if g.drop != nil && data.ItemEntityRuntimeID == g.drop.EntityRuntimeID && data.TakerEntityRuntimeID == g.helperRuntimeID {
			g.pickedUp = true
		}
	}
}

func (g *gatherTask) command(ownerPresent bool, sender, message string, tick uint64) string {
	if !ownerPresent || sender != teammateOwner {
		return ""
	}
	return g.ownerCommand(teammateRequest(message), tick)
}

func (g *gatherTask) ownerCommand(request string, tick uint64) string {
	switch request {
	case "gather a log":
		if g.until == 0 && !g.breaking && !g.collected && g.markerSeen && g.targetSeen && !g.targetChanged {
			g.until = tick + gatherLimit
			return gatherReply
		}
	case "stop":
		g.until = 0
		return gatherStopReply
	}
	return ""
}

func gatherBlockAction(input *packet.PlayerAuthInput, action int32) {
	input.InputData.Set(packet.InputFlagPerformBlockActions)
	input.BlockActions = protocol.Option([]protocol.PlayerBlockAction{{Action: action, BlockPos: gatherTarget, Face: 2}})
}

func aimGatherInput(input *packet.PlayerAuthInput, direction mgl32.Vec3) {
	input.CameraOrientation = direction.Normalize()
	input.Yaw = float32(math.Atan2(float64(-direction[0]), float64(direction[2])) * 180 / math.Pi)
	input.Pitch = float32(math.Atan2(float64(-direction[1]), math.Hypot(float64(direction[0]), float64(direction[2]))) * 180 / math.Pi)
	input.HeadYaw, input.InteractYaw, input.InteractPitch = input.Yaw, input.Yaw, input.Pitch
}

func (g *gatherTask) step(input *packet.PlayerAuthInput, tick uint64, ownerPresent bool, position *mgl32.Vec3) string {
	if !ownerPresent || !g.markerSeen || g.until == 0 || tick >= g.until {
		if g.breaking && !g.targetChanged {
			gatherBlockAction(input, protocol.PlayerActionAbortBreak)
			g.abortCount++
		}
		g.breaking, g.until = false, 0
		return ""
	}
	if g.targetChanged && g.pickedUp {
		g.breaking, g.until, g.collected = false, 0, true
		return gatherDoneReply
	}
	if g.targetChanged {
		if g.drop == nil {
			return ""
		}
		direction := g.drop.Position.Sub(*position)
		direction[1] = 0
		if distance := direction.Len(); distance > 0.2 && distance <= 4 {
			aimGatherInput(input, direction)
			moveForward(input)
			input.Delta = direction.Normalize().Mul(0.18)
			*position = position.Add(input.Delta)
		}
		return ""
	}
	direction := gatherCenter.Sub(*position)
	if !g.targetSeen || !inGatherReach(direction) {
		return ""
	}
	aimGatherInput(input, direction)
	if !g.breaking {
		g.breaking = true
		gatherBlockAction(input, protocol.PlayerActionStartBreak)
		g.startCount++
	} else {
		gatherBlockAction(input, protocol.PlayerActionContinueDestroyBlock)
	}
	return ""
}

func inGatherReach(direction mgl32.Vec3) bool {
	return direction.Len() <= 3 && direction[2] >= 0.5 && math.Abs(float64(direction[0])) <= 0.4
}

func fixtureGatherInput(role string, tick uint64) string {
	if role == "bystander" && tick == 8 || role == "owner" && (tick == 30 || tick == 100) {
		return gatherRequest
	}
	if role == "owner" && tick == 58 || role == "bystander" && tick == 125 {
		return stopRequest
	}
	return ""
}
