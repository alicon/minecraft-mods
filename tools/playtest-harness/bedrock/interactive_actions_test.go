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
		ownerName: teammateOwner, ownerUUID: teammateOwnerUUID, watcherChat: &watcherChat{},
		position: mgl32.Vec3{64, 102, 57}, ownerPosition: mgl32.Vec3{64, 102, 60}}
	s.interactiveCommand(teammateBystander, followRequest, 1)
	if s.watcherChatReady() {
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
	s.watcherChat.next = 60
	if s.watcherChatRefusal(watcherStopHint, 59) == "" {
		t.Fatal("the previous message did not impose a cooldown")
	}
	if s.watcherChatRefusal(watcherStopHint, 60) != "" {
		t.Fatal("the same visit should allow another reply after cooldown")
	}
	s.interactiveCommand(teammateOwner, stopRequest, 62)
	if s.watcherChatReady() {
		t.Fatal("owner stop left watcher chat enabled")
	}
	s.interactiveCommand(teammateOwner, followRequest, 63)
	s.ownerLeft()
	s.observe(&packet.AddPlayer{UUID: s.ownerUUID, Username: teammateOwner, EntityRuntimeID: 2, Position: mgl32.Vec3{64, 102, 60}})
	if s.watcherChatReady() {
		t.Fatal("owner rejoin restored the old visit's authorization")
	}
	s.interactiveCommand(teammateOwner, followRequest, 64)
	s.interactiveCommand(teammateOwner, dismissRequest, 65)
	if s.watcherChatReady() {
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
	requests, err := openWatcherChat(ctx, path)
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
	if err := json.NewEncoder(client).Encode(watcherChatRequest{Message: watcherStopHint}); err != nil {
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
		request.Result <- watcherChatResult{Sent: true}
	case <-time.After(time.Second):
		t.Fatal("the socket did not deliver the approved message")
	}
	var result watcherChatResult
	if err := json.NewDecoder(client).Decode(&result); err != nil || !result.Sent {
		t.Fatalf("expected a native action receipt: %+v, %v", result, err)
	}
}
