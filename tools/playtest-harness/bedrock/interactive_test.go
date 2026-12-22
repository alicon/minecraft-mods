package main

import (
	"testing"

	"github.com/go-gl/mathgl/mgl32"
	"github.com/google/uuid"
	"github.com/sandertv/gophertunnel/minecraft"
	"github.com/sandertv/gophertunnel/minecraft/protocol"
	"github.com/sandertv/gophertunnel/minecraft/protocol/packet"
)

func TestInteractiveOwnerMustBePresentToDirectOrDismiss(t *testing.T) {
	session := newTeammateSession(minecraft.GameData{}, "Present Owner", teammateOwnerUUID)
	session.ready = true
	if reply, dismissed := session.interactiveCommand("Present Owner", dismissRequest, 1); reply != "" || dismissed {
		t.Fatal("an absent owner dismissed the helper")
	}
	session.observe(&packet.AddPlayer{UUID: uuid.New(), Username: "Present Owner", EntityRuntimeID: 8})
	if reply, _ := session.interactiveCommand("Present Owner", followRequest, 2); reply != "" {
		t.Fatal("a player with the right name and wrong login UUID armed the helper")
	}
	session.observe(&packet.AddPlayer{UUID: teammateOwnerUUID, Username: "Present Owner", EntityRuntimeID: 9})
	if reply, dismissed := session.interactiveCommand(teammateBystander, dismissRequest, 2); reply != "" || dismissed {
		t.Fatal("the bystander dismissed the helper")
	}
	if reply, _ := session.interactiveCommand("Present Owner", followRequest, 3); reply != followReply {
		t.Fatalf("the assigned owner received %q", reply)
	}
	session.observe(&packet.PlayerList{Entries: []protocol.PlayerListEntry{{UUID: teammateOwnerUUID, ActionType: protocol.PlayerListActionRemove}}})
	session.observe(&packet.AddPlayer{UUID: teammateOwnerUUID, Username: "Present Owner", EntityRuntimeID: 10})
	if follow, _ := session.policy.step(4); follow {
		t.Fatal("the old order survived owner departure")
	}
	if reply, dismissed := session.interactiveCommand("Present Owner", dismissRequest, 5); reply != dismissReply || !dismissed {
		t.Fatalf("owner dismiss did not end the helper session: %q", reply)
	}
}

func TestInteractiveModeFencesItsWorldAndOwner(t *testing.T) {
	if requireInteractiveWorld(minecraft.GameData{WorldName: interactiveWorld}, interactiveWorld) != nil ||
		requireInteractiveWorld(minecraft.GameData{WorldName: interactiveWorld, Dimension: 1}, interactiveWorld) == nil ||
		requireInteractiveWorld(minecraft.GameData{WorldName: interactiveWorld}, interactiveLumberWorld) == nil {
		t.Fatal("the helper is not limited to its local Survival world")
	}
	if !validSessionOwner("A QA Owner") || validSessionOwner("PicklesBot") || validSessionOwner("other\nowner") {
		t.Fatal("interactive owner name validation is unsafe")
	}
	if !inInteractiveMeadow(mgl32.Vec3{64.5, 102.62, 56}) || inInteractiveMeadow(mgl32.Vec3{64.5, 102.62, 112}) {
		t.Fatal("the follow bounds do not describe the safe meadow")
	}
}

func TestInteractiveLumberNeedsTheCurrentOwnerAndFreshDeliveryOrder(t *testing.T) {
	owner := "Current Owner"
	session := newTeammateSession(minecraft.GameData{}, owner, teammateOwnerUUID)
	session.ready, session.interactive = true, true
	session.position = mgl32.Vec3{64.5, 102.62, 58.5}
	session.gather = &gatherTask{}
	session.delivery = newDeliveryTask("interactive", "helper", 1)
	addOwner := &packet.AddPlayer{UUID: teammateOwnerUUID, Username: owner, EntityRuntimeID: 9, Position: session.position}
	session.observe(addOwner)
	if reply, _ := session.interactiveCommand(owner, gatherRequest, 1); reply == gatherReply || session.gather.until != 0 {
		t.Fatal("the helper accepted an unmarked target")
	}
	session.gather.markerSeen, session.gather.targetSeen = true, true
	if reply, _ := session.interactiveCommand(teammateBystander, gatherRequest, 2); reply != "" {
		t.Fatal("the bystander directed the lumber helper")
	}
	if reply, _ := session.interactiveCommand(owner, gatherRequest, 3); reply != gatherReply {
		t.Fatalf("the owner could not request the tagged log: %q", reply)
	}
	if reply, _ := session.interactiveCommand(owner, stopRequest, 4); reply != gatherStopReply || session.gather.until != 0 {
		t.Fatal("stop left the gather armed")
	}
	session.gather.targetChanged, session.gather.pickedUp = true, true
	if reply, _ := session.interactiveCommand(owner, deliveryRequest, 5); reply != deliveryReply {
		t.Fatalf("the owner could not ask for the picked-up log: %q", reply)
	}
	session.delivery.requestedInventory = true
	session.observe(&packet.PlayerList{Entries: []protocol.PlayerListEntry{{UUID: teammateOwnerUUID, ActionType: protocol.PlayerListActionRemove}}})
	session.observe(addOwner)
	if session.delivery.until != 0 || session.delivery.requestedInventory {
		t.Fatal("a pending delivery or inventory snapshot survived the owner's rejoin")
	}
}

func TestInteractiveDeliveryWaitsForNearbyPlayersToClear(t *testing.T) {
	session := newTeammateSession(minecraft.GameData{}, teammateOwner, teammateOwnerUUID)
	session.runtimeID, session.ownerRuntimeID = 1, 2
	session.position, session.ownerPosition = mgl32.Vec3{60.5, 102.62, 61.5}, mgl32.Vec3{59.5, 102.62, 61.5}
	session.delivery = newDeliveryTask("interactive", "helper", 1)
	if !session.delivery.closeAndClear(&session) {
		t.Fatal("a helper could not deliver to a nearby owner alone")
	}
	guest := uuid.New()
	session.delivery.observe(&packet.AddPlayer{UUID: guest, Username: teammateBystander, EntityRuntimeID: 3, Position: mgl32.Vec3{61.5, 102.62, 62.5}}, &session)
	if session.delivery.closeAndClear(&session) {
		t.Fatal("delivery accepted a bystander within pickup range")
	}
	session.delivery.observe(&packet.PlayerList{Entries: []protocol.PlayerListEntry{{UUID: guest, ActionType: protocol.PlayerListActionRemove}}}, &session)
	if !session.delivery.closeAndClear(&session) {
		t.Fatal("a departed bystander left a stale proximity block")
	}
}
