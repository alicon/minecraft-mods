import { InvalidEntityError, ItemStack, Player, system, world } from "@minecraft/server";
import { ActionFormData } from "@minecraft/server-ui";
import { cueClosestDog, nearbyOwnedDog } from "./woodland-play.js";
import { openDaycareCard } from "./doggy-daycare.js";
import { comeToOwner } from "./ownership.js";
import { pawsFor } from "./woodland-training.js";
import { YORKIE, storage } from "./yorkie.js";

const GIFT = storage("field_guide_given");
const GUIDE = storage("field_guide");
const ICONS = "textures/alicon/mushroom_yorkie/guide/";
const PAGES = [
  { title: "Leave it", image: ICONS + "leave_it",
    steps: "While Mushroom chases a squirrel, crouch and Use this guide.\n\nWhen he turns and comes back, Use a Yorkie Treat on him. If he missed the cue, try again in the open." },
  { title: "Try another squirrel", image: ICONS + "treat",
    steps: "Find a different squirrel. Crouch and Use the guide mid-chase.\n\nWhen Mushroom looks up at you and comes close, give him a treat." },
  { title: "Heel on the trail", image: ICONS + "heel",
    steps: "With Mushroom beside you, crouch and Use the guide. Walk past a squirrel on a new trail and keep him close.\n\nCrouch and Use again to let him play." },
  { title: "Leave it memories", image: ICONS + "treat", steps: "" },
  { title: "To your mat", image: ICONS + "heel",
    steps: "Place a camp mat on clear ground with Mushroom nearby. Stand a few blocks from the mat with him. Hold this guide and Use it on Mushroom. He walks to his mat and waits. Come close to him to bring him along again.\n\nPractice at home, then give him the cue early when you see trouble." },
  { title: "Call Mushroom", image: ICONS + "heel",
    steps: "Can't find him? Hold this guide and Use it. If your Mushroom is not close by, he comes to you, even from a sit.\n\nHe stays put if he is on a lead." },
  { title: "Carry Mushroom", image: ICONS + "heel",
    steps: "Too steep for those little legs? Use an empty hand to ask Mushroom to sit. Crouch and Use him again to pick him up.\n\nStand up and walk. Find a dry spot with room beside you. Crouch again to put him down. Stand up and Use him with an empty hand to keep walking together." },
  { title: "Doggy Daycare", image: ICONS + "treat",
    steps: "Run a Doggy Daycare and earn Paw Stars to climb from New Helper to CEO of Doggy Daycare!\n\n- Bubble Bath: Use a Sponge, Brush, or Water Bucket on Mushroom for bubbles, a wet shake, and post-bath zoomies.\n- Walkies: Put Mushroom on a Lead and walk 30 blocks together.\n- Trick Training: Crouch and Use a Yorkie Treat on Mushroom to train Spin, Happy Hop, Zoomies, and Disco Dance.\n- Team Shift (2x Paw Stars!): Take turns caring for the same pup with a friend.\n- Paw-ty Mode: Every 10 shared Realm Paw Stars starts a 20-second celebration for every pup!\n\nTap Doggy Daycare Job Card below to see your rank, earned perks, leaderboard, and show off tricks." },
];

function memoryText(paws, pup) {
  if (!pup) return "Bring your Mushroom nearby to see his progress.";
  return paws.length ? paws.map((paw, i) =>
    `${i + 1}. ${paw.dimension.replace("minecraft:", "").replaceAll("_", " ")} · ${paw.x}, ${paw.y}, ${paw.z}`).join("\n")
    : "His first paw goes here when he comes back from a chase and gets a treat.";
}

async function readGuide(player) {
  const pup = nearbyOwnedDog(player);
  const paws = pawsFor(pup);
  let page = paws.length;
  while (player.isValid) {
    const { title, image, steps } = PAGES[page];
    const lastPage = PAGES.length - 1;
    const text = page === 3 ? memoryText(paws, pup) : steps;
    const form = new ActionFormData().title(title)
      .body(`Paws earned: ${paws.length} / 3\n\n${text}`)
      .button(page < lastPage ? "Next page" : "Done", image);
    const hasPrev = page > 0;
    if (hasPrev) form.button("Previous page");
    form.button("Doggy Daycare Job Card", ICONS + "treat");
    const response = await form.show(player);
    if (response.canceled || (page === lastPage && response.selection === 0)) return;
    const daycareIndex = hasPrev ? 2 : 1;
    if (response.selection === daycareIndex) {
      await openDaycareCard(player, pup);
      return;
    }
    page += response.selection === 0 ? 1 : -1;
  }
}

export function installFieldGuide() {
  system.beforeEvents.startup.subscribe(({ itemComponentRegistry }) => {
    itemComponentRegistry.registerCustomComponent(storage("guide_use"), {
      onUse({ source }) {
        if (source.isSneaking) {
          cueClosestDog(source);
        } else if (!nearbyOwnedDog(source)) {
          comeToOwner(source, true).catch((error) => console.warn(`Mushroom call: ${error}`));
        } else {
          readGuide(source).catch((error) => {
            if (!(error instanceof InvalidEntityError)) console.warn(`Mushroom Field Guide: ${error}`);
          });
        }
      },
    });
  });
  world.afterEvents.entityTamed.subscribe(({ tamingEntity }) => {
    if (!(tamingEntity instanceof Player) || tamingEntity.getDynamicProperty(GIFT) || !tamingEntity.isValid) return;
    const extra = tamingEntity.addItem(new ItemStack(GUIDE));
    if (extra) tamingEntity.dimension.spawnItem(extra, tamingEntity.location);
    tamingEntity.setDynamicProperty(GIFT, true);
    tamingEntity.sendMessage("Hold Mushroom's Field Guide and Use it to read.");
  }, { entityFilter: { type: YORKIE }, tamingEntityFilter: { type: "minecraft:player" } });
}
