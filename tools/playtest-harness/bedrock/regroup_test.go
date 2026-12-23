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
	if _, err := newRegroupVisit(world, "guest", regroupWorld); err != nil {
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
		if _, err := newRegroupVisit(data, "guest", regroupWorld); err == nil {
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

func TestRegroupCraftConsumesObservedUniqueIngredientsAndTakesOneResult(t *testing.T) {
	crafter := newRegroupCrafter(map[string]int32{regroupCharm: 854, "minecraft:paper": 100, "minecraft:copper_ingot": 101})
	for slot, id := range []int32{101, 100} {
		crafter.inventory[slot] = protocol.ItemInstance{
			StackNetworkID: int32(slot + 200),
			Stack:          protocol.ItemStack{ItemType: protocol.ItemType{NetworkID: id}, Count: 1},
		}
	}
	crafter.recipe = &protocol.ShapelessRecipe{
		RecipeID: regroupCharm, RecipeNetworkID: 301, Block: "crafting_table",
		Input: []protocol.ItemDescriptorCount{
			{Descriptor: &protocol.DefaultItemDescriptor{Name: "minecraft:paper"}, Count: 1},
			{Descriptor: &protocol.DefaultItemDescriptor{Name: "minecraft:copper_ingot"}, Count: 1},
		},
		Output: []protocol.ItemStack{{ItemType: protocol.ItemType{NetworkID: 854}, Count: 1}},
	}
	slots, ok := crafter.ingredientSlots()
	if !ok || slots[0].StackNetworkID != 201 || slots[1].StackNetworkID != 200 {
		t.Fatalf("could not match the real ingredient slots in recipe order: %+v", slots)
	}
	request := crafter.request(slots)
	first, last := request.Actions[0].(*protocol.AutoCraftRecipeStackRequestAction), request.Actions[4].(*protocol.TakeStackRequestAction)
	if first.RecipeNetworkID != 301 || first.NumberOfCrafts != 1 || last.Count != 1 ||
		last.Source.Container.ContainerID != protocol.ContainerCreatedOutput || last.Destination.Slot != regroupCraftSlot {
		t.Fatalf("unexpected normal one-charm recipe request: %+v", request)
	}
	crafter.inventory[0] = crafter.inventory[1]
	crafter.inventory[0].StackNetworkID++
	if _, ok := crafter.ingredientSlots(); ok {
		t.Fatal("duplicate paper cannot substitute for copper")
	}
}
