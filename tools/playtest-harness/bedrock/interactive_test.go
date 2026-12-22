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
	if requireInteractiveWorld(minecraft.GameData{WorldName: interactiveWorld}) != nil ||
		requireInteractiveWorld(minecraft.GameData{WorldName: interactiveWorld, Dimension: 1}) == nil ||
		requireInteractiveWorld(minecraft.GameData{WorldName: "Different world"}) == nil {
		t.Fatal("the helper is not limited to its local Survival world")
	}
	if !validSessionOwner("A QA Owner") || validSessionOwner("PicklesBot") || validSessionOwner("other\nowner") {
		t.Fatal("interactive owner name validation is unsafe")
	}
	if !inInteractiveMeadow(mgl32.Vec3{64.5, 102.62, 56}) || inInteractiveMeadow(mgl32.Vec3{64.5, 102.62, 112}) {
		t.Fatal("the follow bounds do not describe the safe meadow")
	}
}
