package main

import (
	"encoding/json"
	"github.com/sandertv/gophertunnel/minecraft"
	"github.com/sandertv/gophertunnel/minecraft/protocol"
	"github.com/sandertv/gophertunnel/minecraft/protocol/packet"
)

// teammateDeathProbe drives only the independent owner on the opt-in QA layout.
type teammateDeathProbe struct {
	dead, crouched, requested, ready bool
	deadTicks, returnedAt            uint64
	respawn                          *packet.Respawn
}

func (p *teammateDeathProbe) observe(pk packet.Packet) {
	switch data := pk.(type) {
	case *packet.DeathInfo:
		p.dead = true
	case *packet.Respawn:
		p.respawn = data
	case *packet.SetTitle:
		const ready = "Mushroom QA owner respawned"
		switch data.ActionType {
		case packet.TitleActionSetActionBar:
			p.ready = p.ready || data.Text == ready
		case packet.TitleActionActionbarTextObject:
			var value struct{ Rawtext []struct{ Text string } }
			if json.Unmarshal([]byte(data.Text), &value) == nil && len(value.Rawtext) == 1 && value.Rawtext[0].Text == ready {
				p.ready = true
			}
		}
	}
}

func (p *teammateDeathProbe) step(conn *minecraft.Conn, input *packet.PlayerAuthInput, gather *gatherTask, tick uint64) (string, bool, error) {
	switch {
	case p.ready:
		if p.returnedAt == 0 {
			p.returnedAt = tick
		}
		switch tick - p.returnedAt {
		case 40:
			return woodHelpRequest, false, nil
		case 170:
			return dismissRequest, false, nil
		case 185:
			return "", true, nil
		}
	case p.dead:
		p.deadTicks++
		if p.deadTicks < 110 || p.respawn == nil {
			break
		}
		id := conn.GameData().EntityRuntimeID
		var response packet.Packet
		switch p.respawn.State {
		case packet.RespawnStateSearchingForSpawn:
			if !p.requested {
				p.requested = true
				response = &packet.Respawn{EntityRuntimeID: id, Position: p.respawn.Position, State: packet.RespawnStateClientReadyToSpawn}
			}
		case packet.RespawnStateReadyToSpawn:
			if p.requested {
				response = &packet.PlayerAction{EntityRuntimeID: id, ActionType: protocol.PlayerActionRespawn}
			}
		}
		p.respawn = nil
		if response != nil {
			return "", false, conn.WritePacket(response)
		}
	case tick == 25:
		return woodHelpRequest, false, nil
	case gather.crackEvents > 0:
		// The fixture causes lethal fall damage only once the owner has seen
		// a real crack animation and crouches beside the marked tree.
		input.InputData.Set(packet.InputFlagSneakDown)
		input.InputData.Set(packet.InputFlagSneaking)
		input.InputData.Set(packet.InputFlagSneakCurrentRaw)
		if !p.crouched {
			input.InputData.Set(packet.InputFlagStartSneaking)
			input.InputData.Set(packet.InputFlagSneakPressedRaw)
			p.crouched = true
		}
	}
	return "", false, nil
}
