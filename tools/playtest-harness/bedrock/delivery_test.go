package main

import (
	"testing"

	"github.com/go-gl/mathgl/mgl32"
	"github.com/sandertv/gophertunnel/minecraft/protocol"
	"github.com/sandertv/gophertunnel/minecraft/protocol/packet"
)

func TestDeliveryKeepsTheLogUntilOwnerIsNearAndBystanderClears(t *testing.T) {
	task := newDeliveryTask("handoff", "helper", 17)
	task.bystanderID = 3
	s := &teammateSession{runtimeID: 1, ownerRuntimeID: 2,
		position: mgl32.Vec3{60.5, 102.62, 61.5}, ownerPosition: mgl32.Vec3{59.5, 102.62, 61.5}}
	s.policy.ownerPresent = true
	task.peers[3] = mgl32.Vec3{61.5, 102.62, 62.5}
	if task.command(true, teammateBystander, deliveryRequest, 1) != "" || task.until != 0 {
		t.Fatal("bystander armed delivery")
	}
	if task.command(true, teammateOwner, deliveryRequest, 2) != deliveryReply {
		t.Fatal("owner could not request delivery")
	}
	if _, err := task.step(nil, s, walkInput(3), 3); err != nil || task.blockedTicks != 1 || task.requestedInventory {
		t.Fatal("helper opened its inventory next to a bystander")
	}
	task.peers[3] = mgl32.Vec3{61.5, 102.62, 66.5}
	if !task.closeAndClear(s) {
		t.Fatal("helper did not recognize the clear handoff")
	}
	if task.command(true, teammateOwner, stopRequest, 4) != deliveryStopReply {
		t.Fatal("owner stop was not acknowledged")
	}
	if _, err := task.step(nil, s, walkInput(5), 5); err != nil || task.requestedInventory {
		t.Fatal("clearing the way restarted a cancelled delivery")
	}
	task.command(true, teammateOwner, deliveryRequest, 6)
	s.policy.leave()
	if _, err := task.step(nil, s, walkInput(7), 7); err != nil || task.until != 0 || task.requestedInventory {
		t.Fatal("helper opened its inventory after the owner left")
	}
}

func TestDeliveryTracksTheReleasedItemAndTheActualRecipient(t *testing.T) {
	task := newDeliveryTask("handoff", "owner", 17)
	s := &teammateSession{runtimeID: 11}
	drop := &packet.AddItemActor{EntityRuntimeID: 7, Position: mgl32.Vec3{60, 101, 61},
		Item: protocol.ItemInstance{Stack: protocol.ItemStack{ItemType: protocol.ItemType{NetworkID: 17}, Count: 1}}}
	task.observe(drop, s)
	task.observe(&packet.MoveActorDelta{EntityRuntimeID: 8, PositionX: protocol.Option(float32(58))}, s)
	if task.item == nil || task.item.Position[0] != 60 {
		t.Fatal("unrelated item movement changed the handoff position")
	}
	task.observe(&packet.MoveActorDelta{EntityRuntimeID: 7, PositionX: protocol.Option(float32(59))}, s)
	if task.item.Position != (mgl32.Vec3{59, 101, 61}) {
		t.Fatalf("handoff item did not follow the native position update: %v", task.item.Position)
	}
	task.observe(&packet.TakeItemActor{ItemEntityRuntimeID: 7, TakerEntityRuntimeID: 4}, s)
	if task.pickedUpByOwner {
		t.Fatal("bystander pickup counted as owner receipt")
	}
	task.observe(&packet.TakeItemActor{ItemEntityRuntimeID: 7, TakerEntityRuntimeID: 11}, s)
	if !task.pickedUpByOwner {
		t.Fatal("owner did not recognize its pickup of the handoff item")
	}
}
