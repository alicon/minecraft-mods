package main

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strconv"
	"time"

	"github.com/go-gl/mathgl/mgl32"
)

type observedPosition struct {
	X float32 `json:"x"`
	Y float32 `json:"y"`
	Z float32 `json:"z"`
}

func positionFromNative(position mgl32.Vec3) observedPosition {
	return observedPosition{X: position[0], Y: position[1], Z: position[2]}
}

type observedOwner struct {
	Present  bool              `json:"present"`
	Position *observedPosition `json:"position,omitempty"`
}

type observedMushroom struct {
	OriginalActorID string `json:"original_actor_id,omitempty"`
	Visible         bool   `json:"visible"`
}

type observedWoodRequest struct {
	ID    uint64 `json:"id"`
	Phase string `json:"phase"`
}

type watchObservation struct {
	Schema      int                  `json:"schema"`
	ObservedAt  string               `json:"observed_at"`
	World       string               `json:"world"`
	Avatar      observedPosition     `json:"avatar"`
	Owner       observedOwner        `json:"owner"`
	Mushroom    observedMushroom     `json:"mushroom"`
	Task        string               `json:"task"`
	Lumber      bool                 `json:"lumber"`
	WatcherChat bool                 `json:"watcher_chat,omitempty"`
	StagingSpot *observedPosition    `json:"staging_spot,omitempty"`
	GatherLog   bool                 `json:"gather_log,omitempty"`
	WoodRequest *observedWoodRequest `json:"wood_request,omitempty"`
}

func (s *teammateSession) woodRequest() *observedWoodRequest {
	if s.watcher == nil || s.watcher.intent == 0 || s.gather == nil || !s.policy.ownerPresent {
		return nil
	}
	phase := "requested"
	switch {
	case s.delivery != nil && s.delivery.pickedUpByOwner:
		phase = "delivered"
	case s.gather.pickedUp:
		phase = "ready_for_owner"
	case s.watcher.started && s.gather.until != 0:
		phase = "gathering"
	case s.watcher.started:
		phase = "failed"
	}
	return &observedWoodRequest{ID: s.watcher.intent, Phase: phase}
}

func (s *teammateSession) watchObservation(world string, now time.Time) watchObservation {
	owner := observedOwner{Present: s.policy.ownerPresent}
	if owner.Present {
		position := positionFromNative(s.ownerPosition)
		owner.Position = &position
	}
	mushroom := observedMushroom{Visible: s.originalDogVisible}
	if s.originalDogID != 0 {
		mushroom.OriginalActorID = strconv.FormatInt(s.originalDogID, 10)
	}
	task := "idle"
	switch {
	case s.gather != nil && s.gather.until != 0:
		task = "gather"
	case s.delivery != nil && s.delivery.until != 0:
		task = "deliver"
	case s.delivery != nil && s.delivery.dropRequested && !s.delivery.pickedUpByOwner &&
		(s.delivery.response == nil || *s.delivery.response == 0):
		task = "awaiting_pickup"
	case s.policy.until != 0:
		task = "follow"
	case s.watcher != nil && s.watcher.moveUntil != 0:
		task = "go_to"
	}
	var stage *observedPosition
	if s.watcherMoveReady() && s.watcher.moveUntil == 0 {
		stage = &stagingSpot
	}
	intent := s.woodRequest()
	canGather := s.watcherGatherReady() && (!s.watcher.supervised || (intent != nil && intent.Phase == "requested"))
	return watchObservation{Schema: 1, ObservedAt: now.UTC().Format(time.RFC3339), World: world,
		Avatar: positionFromNative(s.position), Owner: owner, Mushroom: mushroom, Task: task, Lumber: s.gather != nil,
		WatcherChat: s.watcherReady(), StagingSpot: stage, GatherLog: canGather, WoodRequest: intent}
}

func (o watchObservation) publish(path string) error {
	file, err := os.CreateTemp(filepath.Dir(path), ".teammate-observe-*")
	if err != nil {
		return err
	}
	defer os.Remove(file.Name())
	if err := json.NewEncoder(file).Encode(o); err != nil {
		file.Close()
		return err
	}
	if err := file.Close(); err != nil {
		return err
	}
	return os.Rename(file.Name(), path)
}
