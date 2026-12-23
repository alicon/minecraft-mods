package main

import (
	"context"
	"encoding/json"
	"io"
	"net"
	"os"
	"time"

	"github.com/go-gl/mathgl/mgl32"
	"github.com/sandertv/gophertunnel/minecraft"
	"github.com/sandertv/gophertunnel/minecraft/protocol/packet"
)

const watcherChatInterval = 60
const watcherMoveLimit = 56

var stagingSpot = observedPosition{X: 64.5, Y: 101, Z: 51.5}

const (
	watcherOffer    = "I'm ready to help."
	watcherStopHint = "Say Pickles, stop whenever you want me to wait."
	watcherWoodHint = "Ask me to gather a log from the marked oak."
)

type watcherRequest struct {
	Message string             `json:"message"`
	GoTo    *observedPosition  `json:"go_to,omitempty"`
	Gather  bool               `json:"gather_log,omitempty"`
	Intent  uint64             `json:"intent,omitempty"`
	Expires time.Time          `json:"-"`
	Result  chan watcherResult `json:"-"`
}

type watcherResult struct {
	Sent    bool   `json:"sent"`
	Started bool   `json:"started,omitempty"`
	Reason  string `json:"reason,omitempty"`
}

type watcherActions struct {
	granted    bool
	nextChat   uint64
	moveUntil  uint64
	supervised bool
	serial     uint64
	intent     uint64
	started    bool
}

func (s *teammateSession) watcherReady() bool {
	return s.watcher != nil && s.watcher.granted && s.ready && s.policy.ownerPresent &&
		inInteractiveMeadow(s.position) && inInteractiveMeadow(s.ownerPosition) && horizontalDistance(s.position, s.ownerPosition) <= 10
}

func (s *teammateSession) watcherChatRefusal(message string, tick uint64) string {
	if !s.watcherReady() {
		return "The nearby owner must ask PicklesBot to follow in this visit."
	}
	switch message {
	case watcherOffer, watcherStopHint:
	case watcherWoodHint:
		if s.gather == nil || !s.gather.markerSeen || !s.gather.targetSeen || s.gather.targetChanged {
			return "There is no marked oak available."
		}
	default:
		return "Choose an approved teammate message."
	}
	if tick < s.watcher.nextChat {
		return "The teammate just spoke."
	}
	return ""
}

func (s *teammateSession) handleWatcher(conn *minecraft.Conn, request watcherRequest, tick uint64) watcherResult {
	if !time.Now().Before(request.Expires) {
		return watcherResult{Reason: "The watcher request expired."}
	}
	if request.Gather {
		if request.GoTo != nil || request.Message != "" {
			return watcherResult{Reason: "Send one watcher action per request."}
		}
		if s.watcher == nil || (s.watcher.supervised && (request.Intent == 0 || request.Intent != s.watcher.intent || s.watcher.started)) ||
			(!s.watcher.supervised && request.Intent != 0) {
			return watcherResult{Reason: "The owner request has changed or has already started."}
		}
		result := s.startWatcherGather(conn, tick)
		if s.watcher.supervised && result.Started {
			s.watcher.started = true
		}
		return result
	}
	if request.Intent != 0 {
		return watcherResult{Reason: "The supervised owner request authorizes gathering only."}
	}
	if request.GoTo != nil {
		if request.Message != "" || *request.GoTo != stagingSpot {
			return watcherResult{Reason: "Choose only the marked staging spot."}
		}
		return s.startWatcherMove(tick)
	}
	if reason := s.watcherChatRefusal(request.Message, tick); reason != "" {
		return watcherResult{Reason: reason}
	}
	if err := sendTeammateChat(conn, request.Message); err != nil {
		return watcherResult{Reason: "The Bedrock connection could not send the message."}
	}
	if err := conn.Flush(); err != nil {
		return watcherResult{Reason: "The Bedrock connection could not confirm the send."}
	}
	s.watcher.nextChat = tick + watcherChatInterval
	return watcherResult{Sent: true}
}

func (s *teammateSession) requestWatcherWood() string {
	if s.watcher == nil || !s.watcher.supervised || s.gather == nil {
		return ""
	}
	if (s.watcher.intent != 0 && !s.watcher.started) || s.gather.until != 0 || s.gather.breaking {
		return "I'm already helping with the marked oak."
	}
	if !s.gather.markerSeen || !s.gather.targetSeen || s.gather.targetChanged || s.gather.pickedUp {
		return "There isn't a marked oak log ready to gather."
	}
	if !inInteractiveMeadow(s.position) || !inInteractiveMeadow(s.ownerPosition) ||
		horizontalDistance(s.position, s.ownerPosition) > 10 || horizontalDistance(s.ownerPosition, gatherCenter) > 10 {
		return "Come closer to the marked oak."
	}
	s.watcher.granted = true
	s.watcher.serial++
	s.watcher.intent = s.watcher.serial
	s.watcher.started = false
	return ""
}

func (s *teammateSession) clearWatcherIntent() {
	if s.watcher != nil {
		s.watcher.intent = 0
		s.watcher.started = false
	}
}

func (s *teammateSession) watcherGatherReady() bool {
	if !s.watcherReady() || s.gather == nil || s.policy.until != 0 || s.gather.until != 0 ||
		s.gather.breaking || s.gather.pickedUp || (s.delivery != nil && s.delivery.until != 0) {
		return false
	}
	return s.gather.markerSeen && s.gather.targetSeen && !s.gather.targetChanged && horizontalDistance(s.ownerPosition, gatherCenter) <= 10
}

func (s *teammateSession) startWatcherGather(conn *minecraft.Conn, tick uint64) watcherResult {
	if !s.watcherGatherReady() || s.lumberCommand("gather a log", tick) != gatherReply {
		return watcherResult{Reason: "Gathering requires a nearby owner grant, an idle helper and the marked oak."}
	}
	if err := sendTeammateChat(conn, gatherReply); err != nil {
		s.cancelLumber()
		return watcherResult{Reason: "The helper could not tell the owner it was starting to gather."}
	}
	return watcherResult{Started: true}
}

func inStagingLane(position mgl32.Vec3) bool {
	return position[0] >= 64.1 && position[0] <= 64.9 && position[1] >= 101 && position[1] <= 103 &&
		position[2] >= 51.1 && position[2] <= 59
}

func (s *teammateSession) watcherMoveReady() bool {
	owner := s.ownerPosition
	ownerBlocking := owner[0] >= 63.7 && owner[0] <= 65.3 && owner[2] >= 50.7 && owner[2] <= 59.7
	return s.watcherReady() && s.gather == nil && s.policy.until == 0 && inStagingLane(s.position) &&
		!ownerBlocking && s.position[2] > stagingSpot.Z+.25
}

func (s *teammateSession) startWatcherMove(tick uint64) watcherResult {
	if !s.watcherMoveReady() {
		return watcherResult{Reason: "Moving to the marked spot requires a nearby owner grant and a free staging lane."}
	}
	if s.watcher.moveUntil != 0 {
		return watcherResult{Reason: "The teammate is already moving to the marked spot."}
	}
	s.watcher.moveUntil = tick + watcherMoveLimit
	return watcherResult{Started: true}
}

func (s *teammateSession) stepWatcherMove(input *packet.PlayerAuthInput, tick uint64) {
	if s.watcher == nil || s.watcher.moveUntil == 0 {
		return
	}
	if tick >= s.watcher.moveUntil || !s.watcherMoveReady() {
		s.watcher.moveUntil = 0
		return
	}
	walkDelivery(input, &s.position, mgl32.Vec3{stagingSpot.X, s.position[1], stagingSpot.Z})
}

func (s *teammateSession) cancelWatcherMove() {
	if s.watcher != nil {
		s.watcher.moveUntil = 0
	}
}

func openWatcherActions(ctx context.Context, path string) (<-chan watcherRequest, error) {
	if path == "" {
		return nil, nil
	}
	listener, err := net.Listen("unix", path)
	if err != nil {
		return nil, err
	}
	if err := os.Chmod(path, 0o600); err != nil {
		listener.Close()
		return nil, err
	}
	requests := make(chan watcherRequest)
	go func() {
		<-ctx.Done()
		listener.Close()
	}()
	go func() {
		for {
			conn, err := listener.Accept()
			if err != nil {
				return
			}
			readWatcherRequest(ctx, conn, requests)
		}
	}()
	return requests, nil
}

func readWatcherRequest(ctx context.Context, conn net.Conn, requests chan<- watcherRequest) {
	defer conn.Close()
	deadline := time.Now().Add(2 * time.Second)
	if err := conn.SetDeadline(deadline); err != nil {
		return
	}
	timer := time.NewTimer(time.Until(deadline))
	defer timer.Stop()
	decoder := json.NewDecoder(io.LimitReader(conn, 256))
	decoder.DisallowUnknownFields()
	request := watcherRequest{Expires: deadline, Result: make(chan watcherResult, 1)}
	encoder := json.NewEncoder(conn)
	if err := decoder.Decode(&request); err != nil || decoder.Decode(new(any)) != io.EOF {
		_ = encoder.Encode(watcherResult{Reason: "Expected one watcher action request."})
		return
	}
	select {
	case requests <- request:
	case <-ctx.Done():
		return
	case <-timer.C:
		return
	}
	select {
	case result := <-request.Result:
		_ = encoder.Encode(result)
	case <-ctx.Done():
	case <-timer.C:
	}
}
