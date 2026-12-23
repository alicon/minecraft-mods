package main

import (
	"fmt"
	"os"

	"github.com/go-gl/mathgl/mgl32"
	"github.com/sandertv/gophertunnel/minecraft"
	"github.com/sandertv/gophertunnel/minecraft/protocol"
	"github.com/sandertv/gophertunnel/minecraft/protocol/packet"
)

const (
	regroupCraftWorld   = "Headless NARwhal Craft"
	regroupCraftSlot    = 2
	regroupCraftRequest = -1
	craftingResultSlot  = 50
)

var regroupTable = protocol.BlockPos{55, 101, 58}

type regroupCrafter struct {
	ids                         map[string]int32
	inventory                   [36]protocol.ItemInstance
	recipe                      *protocol.ShapelessRecipe
	tableID                     uint32
	workbench                   *packet.ContainerOpen
	opened, requested, accepted bool
	rejection                   *byte
}

func newRegroupCrafter(ids map[string]int32) *regroupCrafter {
	return &regroupCrafter{ids: ids}
}

func (c *regroupCrafter) observe(pk packet.Packet) {
	switch data := pk.(type) {
	case *packet.CraftingData:
		for index := range data.ShapelessRecipes {
			recipe := &data.ShapelessRecipes[index]
			if recipe.RecipeID == regroupCharm && recipe.Block == "crafting_table" &&
				len(recipe.Output) == 1 && recipe.Output[0].NetworkID == c.ids[regroupCharm] &&
				recipe.Output[0].Count == 1 {
				c.recipe = recipe
			}
		}
	case *packet.UpdateBlock:
		if data.Position == regroupTable && data.Layer == 0 {
			c.tableID = data.NewBlockRuntimeID
		}
	case *packet.ContainerOpen:
		if data.ContainerType == protocol.ContainerTypeWorkbench && data.ContainerPosition == regroupTable {
			c.workbench = data
			fmt.Fprintln(os.Stderr, "Regroup guest received the workbench window")
		}
	case *packet.InventoryContent:
		if data.WindowID == protocol.WindowIDInventory {
			copy(c.inventory[:], data.Content)
		}
	case *packet.InventorySlot:
		if data.WindowID == protocol.WindowIDInventory && data.Slot < uint32(len(c.inventory)) {
			c.inventory[data.Slot] = data.NewItem
		}
	case *packet.ItemStackResponse:
		for _, response := range data.Responses {
			if c.requested && response.RequestID == regroupCraftRequest {
				if response.Status == protocol.ItemStackResponseStatusOK {
					c.accepted = true
				} else {
					status := response.Status
					c.rejection = &status
				}
			}
		}
	}
}

func (c *regroupCrafter) ingredientSlots() ([]protocol.StackRequestSlotInfo, bool) {
	if c.recipe == nil || len(c.recipe.Input) != 2 {
		return nil, false
	}
	var slots []protocol.StackRequestSlotInfo
	found := map[string]bool{}
	for _, ingredient := range c.recipe.Input {
		item, ok := ingredient.Descriptor.(*protocol.DefaultItemDescriptor)
		if !ok || ingredient.Count != 1 || found[item.Name] || (item.Name != "minecraft:paper" && item.Name != "minecraft:copper_ingot") {
			return nil, false
		}
		found[item.Name] = true
		for slot, stack := range c.inventory {
			if stack.Stack.NetworkID == c.ids[item.Name] && stack.Stack.Count == 1 && stack.StackNetworkID != 0 {
				slots = append(slots, protocol.StackRequestSlotInfo{
					Container: protocol.FullContainerName{ContainerID: protocol.ContainerCombinedHotBarAndInventory},
					Slot:      byte(slot), StackNetworkID: stack.StackNetworkID,
				})
				break
			}
		}
	}
	return slots, len(slots) == 2 && c.inventory[regroupCraftSlot].Stack.NetworkID == 0
}

func (c *regroupCrafter) advance(v *regroupVisit, conn *minecraft.Conn, input *packet.PlayerAuthInput) error {
	if c.rejection != nil {
		return fmt.Errorf("native Regroup crafting request refused with response %d", *c.rejection)
	}
	if c.accepted && c.workbench != nil {
		if err := conn.WritePacket(&packet.ContainerClose{WindowID: c.workbench.WindowID, ContainerType: c.workbench.ContainerType}); err != nil {
			return err
		}
		c.workbench = nil
		return conn.WritePacket(&packet.InventoryTransaction{TransactionData: &protocol.MismatchTransactionData{}})
	}
	if v.hand.Stack.NetworkID == v.charmID || c.requested {
		return nil
	}
	slots, ready := c.ingredientSlots()
	if !ready || c.tableID == 0 {
		return nil
	}
	if !c.opened {
		if err := v.closeInventory(conn); err != nil {
			return err
		}
		if err := conn.WritePacket(&packet.MobEquipment{
			EntityRuntimeID: v.runtimeID, InventorySlot: v.hotbarSlot, HotBarSlot: v.hotbarSlot,
		}); err != nil {
			return err
		}
		click := mgl32.Vec3{0.5, 0.55, 1}
		lookAt := mgl32.Vec3{55, 101, 58}.Add(click)
		aimGatherInput(input, lookAt.Sub(v.position))
		input.InputData.Set(packet.InputFlagPerformItemInteraction)
		input.ItemInteractionData = protocol.Option(protocol.UseItemTransactionData{
			ActionType: protocol.UseItemActionClickBlock, TriggerType: protocol.TriggerTypePlayerInput,
			BlockPosition: regroupTable, BlockFace: 3, HotBarSlot: int32(v.hotbarSlot),
			Position: v.position, ClickedPosition: click,
			BlockRuntimeID: c.tableID, ClientPrediction: protocol.ClientPredictionSuccess,
		})
		c.opened = true
		fmt.Fprintln(os.Stderr, "Regroup guest sent Use on the real crafting table")
		return nil
	}
	if c.workbench == nil {
		return nil
	}
	c.requested = true
	fmt.Fprintf(os.Stderr, "Regroup guest requested recipe %s (%d)\n", c.recipe.RecipeID, c.recipe.RecipeNetworkID)
	return conn.WritePacket(&packet.ItemStackRequest{Requests: []protocol.ItemStackRequest{c.request(slots)}})
}

func (c *regroupCrafter) request(slots []protocol.StackRequestSlotInfo) protocol.ItemStackRequest {
	output := c.recipe.Output[0]
	auto := &protocol.AutoCraftRecipeStackRequestAction{
		RecipeNetworkID: c.recipe.RecipeNetworkID, NumberOfCrafts: 1, Ingredients: c.recipe.Input,
	}
	result := &protocol.CraftResultsDeprecatedStackRequestAction{
		ResultItems:  []protocol.StackRequestItem{{Identifier: regroupCharm, Count: output.Count, MetadataValue: output.MetadataValue}},
		TimesCrafted: 1,
	}
	actions := []protocol.StackRequestAction{auto, result}
	for _, slot := range slots {
		consume := &protocol.ConsumeStackRequestAction{}
		consume.Source, consume.Count = slot, 1
		actions = append(actions, consume)
	}
	take := &protocol.TakeStackRequestAction{}
	take.Count = 1
	take.Source = protocol.StackRequestSlotInfo{
		Container: protocol.FullContainerName{ContainerID: protocol.ContainerCreatedOutput},
		Slot:      craftingResultSlot, StackNetworkID: regroupCraftRequest,
	}
	take.Destination = protocol.StackRequestSlotInfo{
		Container: protocol.FullContainerName{ContainerID: protocol.ContainerCombinedHotBarAndInventory},
		Slot:      regroupCraftSlot,
	}
	return protocol.ItemStackRequest{RequestID: regroupCraftRequest, Actions: append(actions, take)}
}
