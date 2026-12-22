package main

import (
	"math"

	"github.com/go-gl/mathgl/mgl32"
	"github.com/google/uuid"
	"github.com/sandertv/gophertunnel/minecraft"
	"github.com/sandertv/gophertunnel/minecraft/protocol"
	"github.com/sandertv/gophertunnel/minecraft/protocol/packet"
)

const (
	deliveryWorld       = "Headless teammate delivery"
	deliveryRequest     = "Pickles, bring me the log"
	deliveryOffer       = "I gathered a log. Ask me to bring it when you're ready."
	deliveryReply       = "I'll bring the log to you."
	deliveryStopReply   = "I'll keep the log for now."
	deliveryWaitReply   = "I'll wait until there's room to hand over the oak log."
	deliveryDoneReply   = "You picked up the oak log."
	deliveryEndTick     = 382
	deliveryDropRequest = -1
)

type deliveryTask struct {
	scenario            string
	role                string
	oakLogID            int32
	peers               map[uint64]mgl32.Vec3
	peerActors          map[int64]uint64
	peerLogins          map[uuid.UUID]uint64
	bystanderID         uint64
	until               uint64
	blockedTicks        int
	waitingForClearance bool
	requestedInventory  bool
	slot                *protocol.StackRequestSlotInfo
	dropRequested       bool
	releaseAt           mgl32.Vec3
	response            *byte
	item                *packet.AddItemActor
	pickedUpByOwner     bool
	acknowledged        bool
}

func newDeliveryTask(scenario, role string, oakLogID int32) *deliveryTask {
	return &deliveryTask{scenario: scenario, role: role, oakLogID: oakLogID, peers: make(map[uint64]mgl32.Vec3),
		peerActors: make(map[int64]uint64), peerLogins: make(map[uuid.UUID]uint64)}
}

func (d *deliveryTask) observe(pk packet.Packet, s *teammateSession) {
	switch data := pk.(type) {
	case *packet.AddPlayer:
		d.peers[data.EntityRuntimeID] = data.Position
		if id := data.AbilityData.EntityUniqueID; id != 0 {
			d.peerActors[id] = data.EntityRuntimeID
		}
		if d.scenario == "interactive" {
			if previous := d.peerLogins[data.UUID]; previous != data.EntityRuntimeID {
				delete(d.peers, previous)
			}
			d.peerLogins[data.UUID] = data.EntityRuntimeID
		}
		if teammateChatSender(data.Username) == teammateBystander {
			d.bystanderID = data.EntityRuntimeID
		}
	case *packet.MovePlayer:
		if _, known := d.peers[data.EntityRuntimeID]; known {
			d.peers[data.EntityRuntimeID] = data.Position
		}
	case *packet.RemoveActor:
		if d.scenario == "interactive" {
			delete(d.peers, d.peerActors[data.EntityUniqueID])
			delete(d.peerActors, data.EntityUniqueID)
		}
	case *packet.PlayerList:
		if d.scenario == "interactive" {
			for _, entry := range data.Entries {
				if entry.ActionType == protocol.PlayerListActionRemove {
					delete(d.peers, d.peerLogins[entry.UUID])
					delete(d.peerLogins, entry.UUID)
				}
			}
		}
	case *packet.InventoryContent:
		if d.requestedInventory && data.WindowID == protocol.WindowIDInventory {
			d.slot = nil
			for index, item := range data.Content {
				if item.Stack.NetworkID == d.oakLogID && item.Stack.Count == 1 && item.StackNetworkID != 0 && index < 36 {
					container := byte(protocol.ContainerInventory)
					if index < 9 {
						container = protocol.ContainerHotBar
					}
					d.slot = &protocol.StackRequestSlotInfo{Container: protocol.FullContainerName{ContainerID: container},
						Slot: byte(index), StackNetworkID: item.StackNetworkID}
					break
				}
			}
		}
	case *packet.ItemStackResponse:
		for _, response := range data.Responses {
			if d.dropRequested && response.RequestID == deliveryDropRequest {
				status := response.Status
				d.response = &status
			}
		}
	case *packet.AddItemActor:
		matchesRelease := data.Position[0] < 62
		if d.scenario == "interactive" {
			matchesRelease = d.dropRequested && data.Position.Sub(d.releaseAt).Len() < 2 ||
				d.role == "owner" && data.Position.Sub(s.position).Len() < 3 && data.Position.Sub(gatherCenter).Len() > 3
		}
		if (d.role != "helper" || d.dropRequested) && data.Item.Stack.NetworkID == d.oakLogID &&
			data.Item.Stack.Count == 1 && matchesRelease && (d.item == nil || d.scenario != "interactive") {
			d.item = data
		}
	case *packet.MoveActorAbsolute:
		if d.item != nil && data.EntityRuntimeID == d.item.EntityRuntimeID {
			d.item.Position = data.Position
		}
	case *packet.MoveActorDelta:
		if d.item != nil && data.EntityRuntimeID == d.item.EntityRuntimeID {
			for i, axis := range []protocol.Optional[float32]{data.PositionX, data.PositionY, data.PositionZ} {
				if value, present := axis.Value(); present {
					d.item.Position[i] = value
				}
			}
		}
	case *packet.TakeItemActor:
		owner := s.ownerRuntimeID
		if d.role == "owner" {
			owner = s.runtimeID
		}
		if d.item != nil && data.ItemEntityRuntimeID == d.item.EntityRuntimeID && data.TakerEntityRuntimeID == owner {
			d.pickedUpByOwner = true
		}
	}
}

func (d *deliveryTask) command(ownerPresent bool, sender, message string, tick uint64) string {
	if !ownerPresent || sender != teammateOwner || d.dropRequested {
		return ""
	}
	return d.ownerCommand(teammateRequest(message), tick)
}

func (d *deliveryTask) ownerCommand(request string, tick uint64) string {
	switch request {
	case "bring me the log":
		d.until = tick + 100
		d.waitingForClearance = false
		return deliveryReply
	case "stop":
		d.stop()
		return deliveryStopReply
	}
	return ""
}

func (d *deliveryTask) stop() {
	d.until = 0
	if d.scenario == "interactive" && !d.dropRequested {
		d.slot, d.requestedInventory = nil, false
	}
}

func horizontalDistance(first, second mgl32.Vec3) float64 {
	return math.Hypot(float64(first[0]-second[0]), float64(first[2]-second[2]))
}

func (d *deliveryTask) closeAndClear(s *teammateSession) bool {
	if (d.scenario != "interactive" && d.bystanderID == 0) || horizontalDistance(s.ownerPosition, s.position) > 1.25 {
		return false
	}
	clearance := 3.0
	if d.scenario == "interactive" {
		clearance = 4.0
	}
	for id, pos := range d.peers {
		if id != s.ownerRuntimeID && id != s.runtimeID &&
			(horizontalDistance(s.ownerPosition, pos) < clearance || horizontalDistance(s.position, pos) < clearance) {
			return false
		}
	}
	return true
}

func walkDelivery(input *packet.PlayerAuthInput, position *mgl32.Vec3, toward mgl32.Vec3) {
	delta := toward.Sub(*position)
	delta[1] = 0
	if delta.Len() <= 0.2 {
		return
	}
	aimGatherInput(input, delta)
	moveForward(input)
	input.Delta = delta.Normalize().Mul(0.15)
	*position = position.Add(input.Delta)
}

func (d *deliveryTask) step(conn *minecraft.Conn, s *teammateSession, input *packet.PlayerAuthInput, tick uint64) (string, error) {
	if d.pickedUpByOwner && !d.acknowledged {
		d.acknowledged = true
		return deliveryDoneReply, nil
	}
	if !s.policy.ownerPresent || d.until == 0 || tick >= d.until || d.dropRequested {
		d.stop()
		return "", nil
	}
	if math.Abs(float64(s.ownerPosition[1]-s.position[1])) > 1 || horizontalDistance(s.ownerPosition, s.position) > 10 {
		return "", nil
	}
	if horizontalDistance(s.ownerPosition, s.position) > 1.18 {
		walkDelivery(input, &s.position, s.ownerPosition)
		return "", nil
	}
	if !d.closeAndClear(s) {
		d.blockedTicks++
		if d.scenario == "interactive" && !d.waitingForClearance {
			d.waitingForClearance = true
			return deliveryWaitReply, nil
		}
		return "", nil
	}
	direction := s.ownerPosition.Sub(s.position)
	if direction.Len() < 0.2 {
		return "", nil
	}
	aimGatherInput(input, direction)
	if !d.requestedInventory {
		d.requestedInventory = true
		if err := conn.WritePacket(&packet.Interact{ActionType: packet.InteractActionOpenInventory}); err != nil {
			return "", err
		}
		// Request the normal server inventory resync after a predicted item pickup.
		return "", conn.WritePacket(&packet.InventoryTransaction{TransactionData: &protocol.MismatchTransactionData{}})
	}
	if d.slot == nil {
		return "", nil
	}
	d.dropRequested, d.releaseAt = true, s.position
	return "", conn.WritePacket(&packet.ItemStackRequest{Requests: []protocol.ItemStackRequest{{RequestID: deliveryDropRequest,
		Actions: []protocol.StackRequestAction{&protocol.DropStackRequestAction{Count: 1, Source: *d.slot}}}}})
}

func (d *deliveryTask) fixtureStep(conn *minecraft.Conn, s *teammateSession, input *packet.PlayerAuthInput, role string,
	tick uint64, gatherReply string) (string, error) {
	switch role {
	case "helper":
		if gatherReply == gatherDoneReply {
			return deliveryOffer, nil
		}
		if s.gather.collected {
			return d.step(conn, s, input, tick)
		}
	case "owner":
		if tick == 188 || (d.scenario == "handoff" && tick == 285) {
			return deliveryRequest, nil
		}
		if d.scenario == "handoff" && tick == 230 {
			return stopRequest, nil
		}
		if tick >= 285 && !d.pickedUpByOwner && d.item != nil && horizontalDistance(d.item.Position, s.position) <= 3 {
			walkDelivery(input, &s.position, d.item.Position)
		}
	case "bystander":
		if tick == 178 {
			return deliveryRequest, nil
		}
		if tick >= 245 && tick <= 268 {
			moveForward(input)
			s.position = s.position.Add(input.Delta)
		}
	}
	return gatherReply, nil
}

func (d *deliveryTask) receipt() map[string]any {
	return map[string]any{"inventorySlot": d.slot, "dropRequested": d.dropRequested,
		"dropResponse": d.response, "ownerPickup": d.pickedUpByOwner, "blockedTicks": d.blockedTicks,
		"handoffItem": d.item != nil}
}
