package main

import (
	"testing"

	"github.com/google/uuid"
	"github.com/sandertv/gophertunnel/minecraft/protocol"
	"github.com/sandertv/gophertunnel/minecraft/protocol/packet"
)

func TestTeammateOnlyMovesOnAnOwnerRequestForThisVisit(t *testing.T) {
	var policy teammatePolicy
	if reply := policy.command(teammateOwner, followRequest, 1); reply != "" {
		t.Fatalf("absent owner's message received a reply: %q", reply)
	}
	policy.ownerPresent = true
	if reply := policy.command(teammateBystander, followRequest, 2); reply != "" {
		t.Fatalf("bystander's request received a reply: %q", reply)
	}
	if follow, _ := policy.step(3); follow {
		t.Fatal("helper followed the bystander")
	}
	if reply := policy.command(teammateOwner, "  PICKLES, FOLLOW ME  ", 5); reply != followReply {
		t.Fatalf("owner's message received %q", reply)
	}
	if follow, _ := policy.step(6); !follow {
		t.Fatal("helper did not follow its owner")
	}
	policy.command(teammateBystander, stopRequest, 7)
	if follow, _ := policy.step(7); !follow {
		t.Fatal("bystander stopped the owner’s task")
	}
	if reply := policy.command(teammateOwner, "pickles stop", 8); reply != stopReply {
		t.Fatalf("owner's stop received %q", reply)
	}
	if follow, _ := policy.step(8); follow {
		t.Fatal("helper moved after stop")
	}
	policy.command(teammateOwner, followRequest, 9)
	policy.leave()
	if follow, _ := policy.step(10); follow {
		t.Fatal("helper moved after owner left")
	}
	policy.ownerPresent = true
	if follow, _ := policy.step(11); follow {
		t.Fatal("rejoining activated a stale task")
	}
}

func TestTeammateFollowExpiresWithOneReply(t *testing.T) {
	policy := teammatePolicy{ownerPresent: true}
	policy.command(teammateOwner, followRequest, 10)
	if follow, reply := policy.step(10 + followTicks - 1); !follow || reply != "" {
		t.Fatal("follow expired before the bound")
	}
	if follow, reply := policy.step(10 + followTicks); follow || reply != timeoutReply {
		t.Fatalf("follow did not expire at its bound: %v, %q", follow, reply)
	}
	if follow, reply := policy.step(10 + followTicks + 1); follow || reply != "" {
		t.Fatalf("expired state repeated its action: %v, %q", follow, reply)
	}
}

func TestTeammateChatPreservesNativePlayerNameApartFromTrailingReset(t *testing.T) {
	if actual := teammateChatSender("PoppyGuest§r"); actual != teammateOwner {
		t.Fatalf("formatted owner name decoded as %q", actual)
	}
	if actual := teammateChatSender("CloverVisitor§r"); actual != teammateBystander {
		t.Fatalf("formatted bystander name decoded as %q", actual)
	}
}

func TestInteractiveTeammateRevokesWorkOnTheOwnersNativeDeath(t *testing.T) {
	const ownerID, bystanderID = 4, 6
	s := teammateSession{
		interactive: true, ready: true, ownerName: teammateOwner, ownerUUID: teammateOwnerUUID,
		gather: &gatherTask{}, delivery: newDeliveryTask("interactive", "helper", 1),
		watcher: &watcherActions{supervised: true, serial: 1},
	}
	owner := &packet.AddPlayer{Username: teammateOwner, UUID: teammateOwnerUUID, EntityRuntimeID: ownerID, GameType: 0}
	s.observe(owner)
	s.policy.until, s.gather.until, s.delivery.until = 99, 99, 99
	s.watcher.granted, s.watcher.moveUntil, s.watcher.intent, s.watcher.started = true, 99, 1, true
	s.observe(&packet.ActorEvent{EventType: packet.ActorEventDeath, EntityRuntimeID: bystanderID})
	if !s.policy.ownerPresent || s.gather.until != 99 || !s.watcher.granted {
		t.Fatal("a different actor's death canceled the owner's task")
	}

	s.observe(&packet.ActorEvent{EventType: packet.ActorEventDeath, EntityRuntimeID: ownerID})
	s.observe(owner)
	s.observe(&packet.ActorEvent{EventType: packet.ActorEventSpawnAlive, EntityRuntimeID: bystanderID})
	if s.policy.ownerPresent || s.policy.until != 0 || s.gather.until != 0 || s.delivery.until != 0 ||
		s.watcher.granted || s.watcher.moveUntil != 0 || s.watcher.intent != 0 || s.watcher.started {
		t.Fatal("the death screen retained presence, movement, work or watcher authority")
	}
	if reply, _ := s.interactiveCommand(teammateOwner, followRequest, 17); reply != "" {
		t.Fatalf("a command from the dead owner received %q", reply)
	}

	s.observe(&packet.ActorEvent{EventType: packet.ActorEventSpawnAlive, EntityRuntimeID: ownerID})
	if !s.policy.ownerPresent || s.watcher.granted || s.watcher.intent != 0 || s.watcher.serial != 1 {
		t.Fatal("owner respawn did not restore just presence")
	}
	if reply, _ := s.interactiveCommand(teammateOwner, followRequest, 18); reply != followReply {
		t.Fatalf("the respawned owner's fresh follow request received %q", reply)
	}

	s.observe(&packet.ActorEvent{EventType: packet.ActorEventDeath, EntityRuntimeID: ownerID})
	s.observe(&packet.PlayerList{
		Entries: []protocol.PlayerListEntry{{UUID: teammateOwnerUUID, ActionType: protocol.PlayerListActionRemove}}})
	s.observe(&packet.ActorEvent{EventType: packet.ActorEventSpawnAlive, EntityRuntimeID: ownerID})
	s.observe(&packet.AddPlayer{Username: teammateOwner, UUID: uuid.New(), EntityRuntimeID: bystanderID})
	if s.policy.ownerPresent {
		t.Fatal("an old runtime or different UUID restored a disconnected owner's presence")
	}
	owner.EntityRuntimeID++
	s.observe(owner)
	if !s.policy.ownerPresent || s.watcher.granted || s.policy.until != 0 {
		t.Fatal("the authenticated owner did not rejoin with fresh authority")
	}
}
