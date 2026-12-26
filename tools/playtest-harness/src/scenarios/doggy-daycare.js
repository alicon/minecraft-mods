'use strict';

const DAYCARE_KIT = [
  ['mushroom_yorkie:field_guide', 1],
  ['mushroom_yorkie:yorkie_treat', 8],
  ['mushroom_yorkie:yorkie_ball', 1],
  ['mushroom_yorkie:doghouse', 2],
  ['mushroom_yorkie:dog_bowl', 2],
  ['minecraft:sponge', 1],
  ['minecraft:water_bucket', 1],
  ['minecraft:lead', 2],
];

module.exports = {
  description: 'Live QA scenario for Doggy Daycare: client pup coat/harness, daycare kit, daytime drop-off window, and sunset pickup.',
  keepAlive: false,

  async run(harness) {
    const player = harness.bot.username;
    await harness.command('gamemode creative');
    await harness.command('difficulty peaceful');
    await harness.command('time set 1000');

    for (const [item, count] of DAYCARE_KIT) {
      await harness.command(`give ${player} ${item} ${count}`);
    }

    // Summon a visiting daycare client pup (Mochi: cream coat + harness for leads + client flag)
    await harness.command(
      'summon mushroom_yorkie:mushroom_yorkie ~2 ~ ~2 {CoatIndex:1,DaycareClient:1b,Harness:1b,DaycareAssignedDay:0L,CustomName:\'"Mochi (Client)"\'}',
    );
    await harness.wait(2000);
    await harness.assertCommandEntity('mushroom_yorkie:mushroom_yorkie', 'daycare_client_pup_present');
    await harness.snapshot('doggy_daycare_client_pup');

    // Advance to sunset closing time (12000) to capture closing-time daycare state
    await harness.command('time set 12000');
    await harness.wait(1500);
    await harness.snapshot('doggy_daycare_sunset');
    await harness.chat('Doggy Daycare QA scenario complete.');
  },
};
