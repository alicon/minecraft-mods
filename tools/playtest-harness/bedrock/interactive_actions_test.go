package main

import (
	"context"
	"encoding/json"
	"net"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/go-gl/mathgl/mgl32"
	"github.com/sandertv/gophertunnel/minecraft/protocol/packet"
)

func TestWatcherChatNeedsCurrentOwnerGrantAndApprovedMessage(t *testing.T) {
	s := teammateSession{policy: teammatePolicy{ownerPresent: true}, ready: true, interactive: true,
		ownerName: teammateOwner, ownerUUID: teammateOwnerUUID, watcher: &watcherActions{},
		position: mgl32.Vec3{64, 102, 57}, ownerPosition: mgl32.Vec3{64, 102, 60}}
	s.interactiveCommand(teammateBystander, followRequest, 1)
	if s.watcherReady() {
		t.Fatal("bystander granted watcher chat")
	}
	s.interactiveCommand(teammateOwner, followRequest, 2)
	if refusal := s.watcherChatRefusal(watcherStopHint, 2); refusal != "" {
		t.Fatalf("the owner authorized a watcher hint: %s", refusal)
	}
	for _, message := range []string{"/give PoppyGuest diamond", watcherWoodHint} {
		if s.watcherChatRefusal(message, 2) == "" {
			t.Fatalf("accepted an unapproved or inapplicable message %q", message)
		}
	}
	s.watcher.nextChat = 60
	if s.watcherChatRefusal(watcherStopHint, 59) == "" {
		t.Fatal("the previous message did not impose a cooldown")
	}
	if s.watcherChatRefusal(watcherStopHint, 60) != "" {
		t.Fatal("the same visit should allow another reply after cooldown")
	}
	s.interactiveCommand(teammateOwner, stopRequest, 62)
	if s.watcherReady() {
		t.Fatal("owner stop left watcher chat enabled")
	}
	s.interactiveCommand(teammateOwner, followRequest, 63)
	s.ownerLeft()
	s.observe(&packet.AddPlayer{UUID: s.ownerUUID, Username: teammateOwner, EntityRuntimeID: 2, Position: mgl32.Vec3{64, 102, 60}})
	if s.watcherReady() {
		t.Fatal("owner rejoin restored the old visit's authorization")
	}
	s.interactiveCommand(teammateOwner, followRequest, 64)
	s.interactiveCommand(teammateOwner, dismissRequest, 65)
	if s.watcherReady() {
		t.Fatal("dismiss left watcher chat enabled")
	}
}

func TestWatcherChatUsesPrivateUnixSocket(t *testing.T) {
	// Unix socket addresses have a short platform limit. Keep the temporary path shallow.
	scratch, err := os.MkdirTemp("/tmp", "chat-")
	if err != nil {
		t.Fatal(err)
	}
	defer os.RemoveAll(scratch)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	path := filepath.Join(scratch, "chat.sock")
	requests, err := openWatcherActions(ctx, path)
	if err != nil {
		t.Fatal(err)
	}
	info, err := os.Stat(path)
	if err != nil || info.Mode().Perm() != 0o600 || info.Mode()&os.ModeSocket == 0 {
		t.Fatalf("expected a private Unix socket: %v, %v", info, err)
	}
	client, err := net.DialUnix("unix", nil, &net.UnixAddr{Name: path, Net: "unix"})
	if err != nil {
		t.Fatal(err)
	}
	defer client.Close()
	if err := json.NewEncoder(client).Encode(watcherRequest{Message: watcherStopHint}); err != nil {
		t.Fatal(err)
	}
	if err := client.CloseWrite(); err != nil {
		t.Fatal(err)
	}
	select {
	case request := <-requests:
		if request.Message != watcherStopHint {
			t.Fatal(request.Message)
		}
		request.Result <- watcherResult{Sent: true}
	case <-time.After(time.Second):
		t.Fatal("the socket did not deliver the approved message")
	}
	var result watcherResult
	if err := json.NewDecoder(client).Decode(&result); err != nil || !result.Sent {
		t.Fatalf("expected a native action receipt: %+v, %v", result, err)
	}
}

func TestWatcherStagingRespectsOwnerTaskAndStopsWhenPathIsOccupied(t *testing.T) {
	s := teammateSession{policy: teammatePolicy{ownerPresent: true}, ready: true, interactive: true,
		ownerName: teammateOwner, ownerUUID: teammateOwnerUUID, watcher: &watcherActions{},
		position: mgl32.Vec3{64.5, 102, 57}, ownerPosition: mgl32.Vec3{64.5, 102, 61}}
	if s.startWatcherMove(1).Started {
		t.Fatal("moving without an owner grant")
	}
	s.interactiveCommand(teammateOwner, followRequest, 2)
	if s.startWatcherMove(3).Started {
		t.Fatal("watcher replaced the owner's active follow task")
	}
	s.policy.step(66)
	wrong := stagingSpot
	wrong.X++
	if s.handleWatcher(nil, watcherRequest{GoTo: &wrong, Expires: time.Now().Add(time.Second)}, 66).Started {
		t.Fatal("accepted an unmarked position")
	}
	if !s.startWatcherMove(67).Started {
		t.Fatal("the owner-authorized staging move did not start")
	}
	input := walkInput(68)
	s.stepWatcherMove(input, 68)
	if !input.InputData.Load(packet.InputFlagUp) || s.position[2] >= 57 || s.startWatcherMove(68).Started {
		t.Fatal("expected real forward input and refusal to restart the active move")
	}
	stoppedAt := s.position
	s.ownerPosition = mgl32.Vec3{64.5, 102, 54}
	s.stepWatcherMove(walkInput(69), 69)
	if s.watcher.moveUntil != 0 || s.position != stoppedAt {
		t.Fatal("teammate kept moving with the owner in its path")
	}
	s.ownerPosition = mgl32.Vec3{64.5, 102, 61}
	if !s.startWatcherMove(70).Started {
		t.Fatal("watcher could not start a new move after the lane cleared")
	}
	s.interactiveCommand(teammateOwner, stopRequest, 71)
	s.stepWatcherMove(walkInput(72), 72)
	if s.watcher.moveUntil != 0 || s.position != stoppedAt || s.startWatcherMove(72).Started {
		t.Fatal("owner stop did not cancel the move and revoke the grant")
	}
}

func TestWatcherGatherOnlyOffersAnAvailableMarkedOak(t *testing.T) {
	s := teammateSession{policy: teammatePolicy{ownerPresent: true}, ready: true, interactive: true,
		ownerName: teammateOwner, watcher: &watcherActions{},
		position: mgl32.Vec3{64.5, 102, 58}, ownerPosition: mgl32.Vec3{62.5, 102, 60}}
	if s.watcherGatherReady() {
		t.Fatal("the plain world offered to gather")
	}
	s.gather = &gatherTask{markerSeen: true, targetSeen: true}
	s.delivery = &deliveryTask{}
	if s.watcherGatherReady() {
		t.Fatal("gathering without the owner's grant")
	}
	s.interactiveCommand(teammateOwner, followRequest, 1)
	if s.watcherGatherReady() {
		t.Fatal("the active follow order must finish first")
	}
	s.policy.step(65)
	if !s.watcherGatherReady() {
		t.Fatal("the idle helper should offer to harvest the marked oak")
	}
	s.gather.targetChanged = true
	if s.watcherGatherReady() {
		t.Fatal("the old marker did not authorize a second or different harvest")
	}
	s.gather.targetChanged = false
	s.interactiveCommand(teammateOwner, stopRequest, 66)
	if s.watcherGatherReady() {
		t.Fatal("the old grant survived stop")
	}
}

func TestSupervisedWoodRequiresTheCurrentNativeOwnerRequest(t *testing.T) {
	s := teammateSession{policy: teammatePolicy{ownerPresent: true}, ready: true, interactive: true,
		ownerName: teammateOwner, watcher: &watcherActions{supervised: true}, position: mgl32.Vec3{64.5, 102, 58},
		ownerPosition: mgl32.Vec3{62.5, 102, 60}, gather: &gatherTask{markerSeen: true, targetSeen: true},
		delivery: &deliveryTask{}}
	request := watcherRequest{Gather: true, Expires: time.Now().Add(time.Second)}
	s.interactiveCommand(teammateBystander, woodHelpRequest, 10)
	if s.woodRequest() != nil || s.handleWatcher(nil, request, 11).Started {
		t.Fatal("bystander or an unbound watcher call created a task")
	}
	s.interactiveCommand(teammateOwner, woodHelpRequest, 20)
	if s.woodRequest() == nil || s.woodRequest().ID != 1 || s.woodRequest().Phase != "requested" {
		t.Fatal("the nearby owner did not create request 1")
	}
	s.interactiveCommand(teammateOwner, stopRequest, 21)
	if s.woodRequest() != nil || s.watcherReady() {
		t.Fatal("owner stop did not revoke the supervised request")
	}
	s.interactiveCommand(teammateOwner, woodHelpRequest, 22)
	request.Intent = 1
	if s.woodRequest().ID != 2 || s.handleWatcher(nil, request, 23).Started {
		t.Fatal("a delayed request from the previous grant could start work")
	}
	s.watcher.started = true
	request.Intent = 2
	if s.handleWatcher(nil, request, 24).Started {
		t.Fatal("the same supervised request started twice")
	}
	s.ownerLeft()
	if s.woodRequest() != nil {
		t.Fatal("the task survived the owner leaving")
	}
}
