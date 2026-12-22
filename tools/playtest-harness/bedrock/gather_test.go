package main

import (
	"testing"

	"github.com/go-gl/mathgl/mgl32"
	"github.com/sandertv/gophertunnel/minecraft"
	"github.com/sandertv/gophertunnel/minecraft/protocol"
	"github.com/sandertv/gophertunnel/minecraft/protocol/packet"
)

func TestGatherOnlyArmsForTaggedTargetAndCurrentOwner(t *testing.T) {
	task := gatherTask{targetSeen: true}
	if reply := task.command(true, teammateOwner, gatherRequest, 10); reply != "" {
		t.Fatal("untagged target was accepted")
	}
	task.markerSeen = true
	if task.command(false, teammateOwner, gatherRequest, 11) != "" || task.command(true, teammateBystander, gatherRequest, 12) != "" {
		t.Fatal("a missing owner or bystander started gathering")
	}
	if task.command(true, teammateOwner, gatherRequest, 13) != gatherReply {
		t.Fatal("the connected owner could not start gathering the tagged log")
	}
	position := mgl32.Vec3{64.5, 102.62, 58.5}
	input := walkInput(14)
	task.step(input, 14, true, &position)
	blocks, ok := input.BlockActions.Value()
	if !ok || len(blocks) != 1 || blocks[0].Action != protocol.PlayerActionStartBreak || blocks[0].BlockPos != gatherTarget {
		t.Fatalf("wrong Survival block input: %v", blocks)
	}
	if task.command(true, teammateBystander, stopRequest, 16) != "" || task.until == 0 {
		t.Fatal("bystander cancelled the owner’s request")
	}
	if task.command(true, teammateOwner, stopRequest, 17) != gatherStopReply {
		t.Fatal("owner did not receive the stop acknowledgement")
	}
	if task.command(true, teammateOwner, gatherRequest, 17) != "" {
		t.Fatal("same-tick request skipped the pending abort")
	}
	input = walkInput(18)
	task.step(input, 18, true, &position)
	blocks, ok = input.BlockActions.Value()
	if !ok || len(blocks) != 1 || blocks[0].Action != protocol.PlayerActionAbortBreak || blocks[0].BlockPos != gatherTarget {
		t.Fatalf("stopping must abort the actual target: %v", blocks)
	}
	task.targetChanged = true
	if task.command(true, teammateOwner, gatherRequest, 20) != "" {
		t.Fatal("a changed target was accepted for another break")
	}
}

func TestGatherRejectsOtherWorldsAndCreative(t *testing.T) {
	data := minecraft.GameData{WorldName: gatherWorld, Items: []protocol.ItemEntry{{Name: "minecraft:oak_log", RuntimeID: 68}}}
	if _, err := newGatherTask(data); err != nil {
		t.Fatal(err)
	}
	data.PlayerGameMode = 1
	if _, err := newGatherTask(data); err == nil {
		t.Fatal("creative world accepted")
	}
	data.WorldName, data.PlayerGameMode = "House", 0
	if _, err := newGatherTask(data); err == nil {
		t.Fatal("another world was accepted")
	}
}

func TestGatherAcknowledgesOnlyTheHelpersPickupOfTheMarkedDrop(t *testing.T) {
	task := gatherTask{helperRuntimeID: 3, until: 100, markerSeen: true, targetChanged: true,
		drop: &packet.AddItemActor{EntityRuntimeID: 17}}
	task.observe(&packet.TakeItemActor{ItemEntityRuntimeID: 17, TakerEntityRuntimeID: 4})
	task.observe(&packet.TakeItemActor{ItemEntityRuntimeID: 18, TakerEntityRuntimeID: 3})
	if task.pickedUp {
		t.Fatal("wrong item or player completed gathering")
	}
	task.observe(&packet.TakeItemActor{ItemEntityRuntimeID: 17, TakerEntityRuntimeID: 3})
	position := mgl32.Vec3{64.5, 102.62, 58.5}
	input := walkInput(60)
	if message := task.step(input, 60, true, &position); message != gatherDoneReply || task.until != 0 {
		t.Fatalf("native pickup did not end work: %q", message)
	}
	if _, ok := input.BlockActions.Value(); ok {
		t.Fatal("helper started another break after the pickup")
	}
}
