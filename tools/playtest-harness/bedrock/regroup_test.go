package main

import (
	"encoding/json"
	"testing"

	"github.com/sandertv/gophertunnel/minecraft"
	"github.com/sandertv/gophertunnel/minecraft/protocol"
)

func TestRegroupRequiresDedicatedSurvivalMembersAndThreePacks(t *testing.T) {
	items := []protocol.ItemEntry{
		{Name: regroupCharm, RuntimeID: 901},
		{Name: "mushroom_yorkie:padded_vest", RuntimeID: 902},
		{Name: "cops_robbers:vehicle_controls", RuntimeID: 903},
	}
	world := minecraft.GameData{WorldName: regroupWorld, PlayerPermissions: 1, Items: items}
	if _, err := newRegroupVisit(world, "guest"); err != nil {
		t.Fatal(err)
	}
	for _, change := range []func(*minecraft.GameData){
		func(data *minecraft.GameData) { data.WorldName = "Another world" },
		func(data *minecraft.GameData) { data.PlayerPermissions = 2 },
		func(data *minecraft.GameData) { data.PlayerGameMode = 1 },
		func(data *minecraft.GameData) { data.Items = items[:2] },
	} {
		data := world
		change(&data)
		if _, err := newRegroupVisit(data, "guest"); err == nil {
			t.Errorf("accepted invalid world or permissions: %+v", data)
		}
	}
}

func TestRegroupActionBarRequiresExactTranslationAndPeer(t *testing.T) {
	for _, sample := range []struct {
		payload string
		want    bool
	}{
		{`{"rawtext":[{"translate":"message.narwhal_together.arrived","with":{"rawtext":[{"text":"NarwhalGuest"}]}}]}`, true},
		{`{"rawtext":[{"translate":"message.narwhal_together.arrived","with":{"rawtext":[{"text":"NarwhalHost"}]}}]}`, false},
		{`{"rawtext":[{"translate":"message.narwhal_together.teleported","with":{"rawtext":[{"text":"NarwhalGuest"}]}}]}`, false},
		{`{"rawtext":[{"text":"message.narwhal_together.arrived NarwhalGuest"}]}`, false},
	} {
		var title regroupTitle
		if err := json.Unmarshal([]byte(sample.payload), &title); err != nil {
			t.Fatal(err)
		}
		if got := title.confirms("arrived", "NarwhalGuest"); got != sample.want {
			t.Errorf("regroupActionBar(%s) = %v; want %v", sample.payload, got, sample.want)
		}
	}
}

func TestRegroupAcceptsBedrockPlainAndRawTextReadiness(t *testing.T) {
	for _, value := range []string{regroupReady, `{"rawtext":[{"text":"NARwhal QA ready"}]}`} {
		var title regroupTitle
		_ = json.Unmarshal([]byte(value), &title)
		if !title.ready(value) {
			t.Errorf("did not recognize readiness %q", value)
		}
	}
}
