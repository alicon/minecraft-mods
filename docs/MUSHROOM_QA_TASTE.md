# What good looks like: Mushroom QA

Written by the user, through a Claude Code interview on 2026-12-03. This is the
purpose layer of epic #191. The sanity observer (#208), the weekly memo (#209)
and the convergence review (#198) judge against it. Agents don't edit it; only
the user changes it.

## Why this QA exists

1. **Find bugs through realistic, messy play.** Play like an average player:
   mistakes, detours and recoveries. A perfect bot finds fewer real bugs than a
   believable one. Stress the mods. Mushroom is the focus now; eventually this
   covers any mod or Mushroom update the user builds.
2. **Generate feature ideas from play.** Repeated failures, things that are
   too hard or too easy, and moments that are boring or delightful are design
   signals, not just bugs. Surface them as ideas.
3. **Become a self-improving harness.** Something that can be left unattended
   and gets better over time, measurably. Learning how to build that is a goal
   in itself.
4. **Beat the game, elegantly.** Get an autonomous dragon kill from first
   principles and sound AI-systems design: general capabilities, measured
   progress, structural fixes. Not a pile of special cases.

**This month's priority: fun to watch.** Runs should look like a believable
kid-and-dog adventure, even when they don't win. If you had to choose between
"another milestone" and "a run worth watching", choose the second.

## How a good run looks

- **Like a kid playing for real.** Purposeful but imperfect. It explores,
  builds a camp, gets into trouble and gets out of it through ordinary play.
- **Mushroom comes along.** Take him on adventures, including the gnarly
  ones. Don't park him at the cabin to avoid risk. But don't make it so hard
  that the game can't be beaten because he keeps getting killed. Protect him
  when it's obviously dangerous, the way a kid would.
- **There's always a plan.** At any moment, a viewer could say what the
  player is trying to do and why.

## What makes the user say "wtf"

Any of these is a problem, whatever caused it:

- **Starving, or no food plan.** Hunger runs down and nothing is done about
  it.
- **Fighting badly.** The wrong tool, no weapon when one is available, no
  armor when it could have been made, or fights it can't win.
- **Abandoning Mushroom.** Wandering off, losing him, or letting him get hurt
  by something obvious.
- **Aimless or looping.** Walking in circles, repeating the same failed
  thing, or standing still with no reason.

The general rule behind these: **the player ignores what any average player
would obviously notice.** When in doubt, ask "would a kid watching over their
shoulder yell at the screen?"

## What good QA output looks like

- Real, reproducible bugs, each with a save and steps, in any mod under test.
- Feature ideas grounded in play: "players will keep failing at X", "Y is
  trivial", "Z was the best moment".
- A weekly memo the user can read in one screen, with at most one decision
  for them.
- Evidence that the harness itself improves, measured by the benchmark and
  not by anecdote.

## What the user doesn't want

- Patching one failure at a time without asking why it keeps happening.
- Wins claimed from a single good run.
- Having to watch screenshots to find out something is dumb.
- Optimizing so hard for the dragon that runs stop resembling real play.
