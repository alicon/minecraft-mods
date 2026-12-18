// Optional public Noelle practice only. Keep game order independent of the number of movement inputs.
import { headingTo } from './expedition-agility.mjs';

const styles = {
  cautious: { pause: 240, swing: 4, miss: .04, extra: .1, line: 'Wait up, Mushroom. Let’s check the path.' },
  explorer: { pause: 105, swing: 42, miss: .05, extra: .08, line: 'What’s over that hill?' },
  builder: { pause: 140, swing: 12, miss: .03, extra: .12, line: 'That looks like a good spot for our house.' },
  'chaotic-kid': { pause: 85, swing: 36, miss: .25, extra: .34, line: 'One more lap! Wait, where’s Mushroom?' },
  speedrunner: { pause: 12, swing: 3, miss: .03, extra: .02, line: 'Race you to the finish!' },
};

function stream(seed) {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 2 ** 32;
  };
}

export function playStyle(env) {
  const name = env.MUSHROOM_NOELLE_PERSONA;
  if (!name || env.MUSHROOM_EXPEDITION_PRIVATE_RUN === '1') return null;
  const raw = env.MUSHROOM_NOELLE_NOISE_SEED;
  if (!Object.hasOwn(styles, name) || !/^\d{1,10}$/.test(raw) || Number(raw) > 0xffffffff) {
    throw new Error('Choose a known Noelle practice persona and an unsigned 32-bit noise seed');
  }
  const seed = Number(raw);
  const cfg = styles[name];
  const noise = stream(seed ^ 0xad541b);
  const draws = [];
  return {
    name, seed, draws, line: name + ' · ' + cfg.line, rand: stream(seed),
    wrap(action, wait) {
      const play = async (kind, args, options) => {
        if (kind !== 'go_to' || !Array.isArray(args?.pos)) return action(kind, args, options);
        const player = await action('observe');
        if (player?.inWorld && player.onGround && !player.inWater && !player.onFire && player.health >= 12
            && !player.threats?.length) {
          const [x, y, z] = args.pos;
          const yaw = headingTo(player.position, { x:x+.5, y, z:z+.5 });
          const pause = Math.round(cfg.pause * (.5 + noise()));
          const missed = noise() < cfg.miss;
          const extra = noise() < cfg.extra;
          const overshoot = Math.round((2 * noise() - 1) * cfg.swing);
          draws.push({ pos:args.pos, pause, missed, extra, overshoot });
          await wait(pause);
          // The missed press spends two ticks with forward released before retrying.
          if (missed) await action('move', {forward:false, ticks:2});
          if (extra) await action('move', {sneak:true, ticks:2});
          if (name === 'builder' && draws.length % 3 === 1) await action('get_inventory');
          if (overshoot) await action('look', {yaw:yaw + overshoot, pitch:name === 'builder' ? 32 : 0});
        }
        return action(kind, args, options);
      };
      return Object.assign(play, action);
    },
  };
}
