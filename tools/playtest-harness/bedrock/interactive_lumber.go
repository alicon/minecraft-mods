package main

import (
	"github.com/go-gl/mathgl/mgl32"
	"github.com/sandertv/gophertunnel/minecraft"
	"github.com/sandertv/gophertunnel/minecraft/protocol/packet"
)

func (s *teammateSession) cancelLumber() {
	if s.gather != nil {
		s.gather.until = 0
	}
	if s.delivery != nil {
		s.delivery.stop()
	}
}

func (s *teammateSession) lumberCommand(request string, tick uint64) string {
	switch request {
	case "gather a log":
		if s.gather.pickedUp {
			return "I already gathered the marked oak log."
		}
		if !s.gather.markerSeen || !s.gather.targetSeen || s.gather.targetChanged {
			return "I can't see the marked oak log."
		}
		if !inInteractiveMeadow(s.ownerPosition) || horizontalDistance(s.ownerPosition, gatherCenter) > 10 {
			return "Come closer to the marked oak log."
		}
		s.policy.until = 0
		if reply := s.gather.ownerCommand(request, tick); reply != "" {
			return reply
		}
		return "I'm already working on the marked oak log."
	case "bring me the log":
		if s.delivery.dropRequested {
			return "I already dropped the gathered oak log."
		}
		if !s.gather.targetChanged || !s.gather.pickedUp {
			return "I haven't picked up the marked oak log yet."
		}
		if !inInteractiveMeadow(s.ownerPosition) || horizontalDistance(s.ownerPosition, s.position) > 10 {
			return "Come closer and give us room to hand over the oak log."
		}
		s.policy.until, s.gather.until = 0, 0
		return s.delivery.ownerCommand(request, tick)
	case "stop":
		gathering, delivering := s.gather.until != 0, s.delivery.until != 0
		s.policy.until = 0
		s.cancelLumber()
		if gathering {
			return gatherStopReply
		}
		if delivering {
			return deliveryStopReply
		}
	case "follow me":
		s.cancelLumber()
	}
	return ""
}

func (s *teammateSession) interactiveStep(conn *minecraft.Conn, input *packet.PlayerAuthInput, tick uint64) (string, error) {
	inside := inInteractiveMeadow(s.position) && inInteractiveMeadow(s.ownerPosition)
	if s.gather != nil {
		closeToLumber := inside && s.policy.ownerPresent && horizontalDistance(s.ownerPosition, gatherCenter) <= 10
		if s.gather.until > tick && closeToLumber && s.gather.markerSeen && !s.gather.targetChanged &&
			!inGatherReach(gatherCenter.Sub(s.position)) {
			walkDelivery(input, &s.position, mgl32.Vec3{64.5, s.position[1], 58.5})
			return "", nil
		}
		reply := s.gather.step(input, tick, closeToLumber, &s.position)
		if reply == gatherDoneReply {
			return deliveryOffer, nil
		}
		if !inside {
			s.delivery.stop()
		} else if s.delivery.until != 0 || s.delivery.dropRequested {
			return s.delivery.step(conn, s, input, tick)
		}
	}
	follow, reply := s.policy.step(tick)
	if follow && inside {
		s.walkTowardOwner(input)
	}
	return reply, nil
}

func (s *teammateSession) lumberProbeInput(role string, tick uint64, input *packet.PlayerAuthInput) (bool, string, bool) {
	switch role {
	case "owner-first":
		switch tick {
		case 24, 86:
			return false, gatherRequest, false
		case 44, 211:
			return false, stopRequest, false
		case 170, 222:
			return false, deliveryRequest, false
		}
		return false, "", tick >= 246
	case "owner-return":
		if tick == 45 || tick == 105 {
			return false, deliveryRequest, false
		}
		if tick == 123 {
			return false, dismissRequest, false
		}
		if tick >= 47 && s.delivery.item != nil && !s.delivery.pickedUpByOwner {
			walkDelivery(input, &s.position, s.delivery.item.Position)
		}
		return false, "", tick >= 153
	case "bystander":
		switch tick {
		case 8:
			return false, gatherRequest, false
		case 153:
			return false, deliveryRequest, false
		case 182:
			return false, stopRequest, false
		}
		return tick >= 280 && tick <= 322, "", tick >= 460
	case "watcher-lumber-owner":
		switch tick {
		case 35, 195:
			return false, followRequest, false
		case 158:
			return false, stopRequest, false
		case 385:
			return false, deliveryRequest, false
		case 475:
			return false, dismissRequest, false
		}
		if tick >= 5 && tick <= 28 {
			walkDelivery(input, &s.position, mgl32.Vec3{62.3, s.position[1], 60.5})
		}
		if tick >= 345 && tick <= 373 {
			walkDelivery(input, &s.position, mgl32.Vec3{59.5, s.position[1], 61.5})
		}
		if tick > 385 && s.delivery.item != nil && !s.delivery.pickedUpByOwner {
			walkDelivery(input, &s.position, s.delivery.item.Position)
		}
		return false, "", tick >= 500
	case "watcher-supervised-owner":
		switch tick {
		case 35, 122:
			return false, woodHelpRequest, false
		case 81:
			return false, stopRequest, false
		case 275:
			return false, deliveryRequest, false
		case 365:
			return false, dismissRequest, false
		}
		if tick >= 5 && tick <= 28 {
			walkDelivery(input, &s.position, mgl32.Vec3{62.3, s.position[1], 60.5})
		}
		if tick >= 240 && tick <= 265 {
			walkDelivery(input, &s.position, mgl32.Vec3{59.5, s.position[1], 61.5})
		}
		if tick > 275 && s.delivery.item != nil && !s.delivery.pickedUpByOwner {
			walkDelivery(input, &s.position, s.delivery.item.Position)
		}
		return false, "", tick >= 390
	}
	return false, "", false
}
