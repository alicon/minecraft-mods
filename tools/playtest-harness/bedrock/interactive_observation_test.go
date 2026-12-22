package main

import (
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/go-gl/mathgl/mgl32"
	"github.com/sandertv/gophertunnel/minecraft"
	"github.com/sandertv/gophertunnel/minecraft/protocol/packet"
)

func TestInteractiveObservationTracksOriginalDogAndCurrentOwner(t *testing.T) {
	session := newTeammateSession(minecraft.GameData{PlayerPosition: mgl32.Vec3{64, 102.62, 58}}, teammateOwner, teammateOwnerUUID)
	session.interactive = true
	session.observe(&packet.AddPlayer{UUID: teammateOwnerUUID, Username: teammateOwner, EntityRuntimeID: 9, Position: mgl32.Vec3{63, 102.62, 59}})
	session.observe(&packet.AddActor{EntityType: "mushroom_yorkie:mushroom_yorkie", EntityUniqueID: -12})
	session.policy.until = 10
	observedAt := time.Date(2026, 12, 22, 12, 0, 0, 0, time.UTC)
	withOwner := session.watchObservation(interactiveWorld, observedAt)
	if withOwner.Task != "follow" || withOwner.Owner.Position == nil || withOwner.Owner.Position.X != 63 ||
		withOwner.Mushroom.OriginalActorID != "-12" || !withOwner.Mushroom.Visible {
		t.Fatalf("unexpected owner, Mushroom, or following state: %+v", withOwner)
	}
	session.ownerLeft()
	session.observe(&packet.RemoveActor{EntityUniqueID: -12})
	session.observe(&packet.AddActor{EntityType: "mushroom_yorkie:mushroom_yorkie", EntityUniqueID: -13})
	withoutOwner := session.watchObservation(interactiveWorld, observedAt)
	if withoutOwner.Task != "idle" || withoutOwner.Owner.Present || withoutOwner.Owner.Position != nil ||
		withoutOwner.Mushroom.OriginalActorID != "-12" || withoutOwner.Mushroom.Visible {
		t.Fatalf("absent owner or replacement dog leaked into the observation: %+v", withoutOwner)
	}
	path := filepath.Join(t.TempDir(), "observation.json")
	if err := withoutOwner.publish(path); err != nil {
		t.Fatal(err)
	}
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	var snapshot watchObservation
	if err := json.Unmarshal(data, &snapshot); err != nil || snapshot.ObservedAt != "2026-12-22T12:00:00Z" || snapshot.Avatar.X != 64 {
		t.Fatalf("could not read a complete session snapshot: %+v %v", snapshot, err)
	}
}
