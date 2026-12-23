package main

import (
	"context"
	"encoding/json"
	"io"
	"net"
	"os"
	"time"

	"github.com/sandertv/gophertunnel/minecraft"
)

const watcherChatInterval = 60

const (
	watcherOffer    = "I'm ready to help."
	watcherStopHint = "Say Pickles, stop whenever you want me to wait."
	watcherWoodHint = "Ask me to gather a log from the marked oak."
)

type watcherChatRequest struct {
	Message string                 `json:"message"`
	Expires time.Time              `json:"-"`
	Result  chan watcherChatResult `json:"-"`
}

type watcherChatResult struct {
	Sent   bool   `json:"sent"`
	Reason string `json:"reason,omitempty"`
}

type watcherChat struct {
	granted bool
	next    uint64
}

func (s *teammateSession) watcherChatReady() bool {
	return s.watcherChat != nil && s.watcherChat.granted && s.ready && s.policy.ownerPresent &&
		inInteractiveMeadow(s.position) && inInteractiveMeadow(s.ownerPosition) && horizontalDistance(s.position, s.ownerPosition) <= 10
}

func (s *teammateSession) watcherChatRefusal(message string, tick uint64) string {
	if !s.watcherChatReady() {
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
	if tick < s.watcherChat.next {
		return "The teammate just spoke."
	}
	return ""
}

func (s *teammateSession) speakForWatcher(conn *minecraft.Conn, request watcherChatRequest, tick uint64) watcherChatResult {
	if !time.Now().Before(request.Expires) {
		return watcherChatResult{Reason: "The watcher request expired."}
	}
	if reason := s.watcherChatRefusal(request.Message, tick); reason != "" {
		return watcherChatResult{Reason: reason}
	}
	if err := sendTeammateChat(conn, request.Message); err != nil {
		return watcherChatResult{Reason: "The Bedrock connection could not send the message."}
	}
	if err := conn.Flush(); err != nil {
		return watcherChatResult{Reason: "The Bedrock connection could not confirm the send."}
	}
	s.watcherChat.next = tick + watcherChatInterval
	return watcherChatResult{Sent: true}
}

func openWatcherChat(ctx context.Context, path string) (<-chan watcherChatRequest, error) {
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
	requests := make(chan watcherChatRequest)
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
			readWatcherChat(ctx, conn, requests)
		}
	}()
	return requests, nil
}

func readWatcherChat(ctx context.Context, conn net.Conn, requests chan<- watcherChatRequest) {
	defer conn.Close()
	deadline := time.Now().Add(2 * time.Second)
	if err := conn.SetDeadline(deadline); err != nil {
		return
	}
	timer := time.NewTimer(time.Until(deadline))
	defer timer.Stop()
	decoder := json.NewDecoder(io.LimitReader(conn, 256))
	decoder.DisallowUnknownFields()
	request := watcherChatRequest{Expires: deadline, Result: make(chan watcherChatResult, 1)}
	encoder := json.NewEncoder(conn)
	if err := decoder.Decode(&request); err != nil || decoder.Decode(new(any)) != io.EOF {
		_ = encoder.Encode(watcherChatResult{Reason: "Expected one watcher chat request."})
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
