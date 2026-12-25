"""v4.1 experiment — BELIEFS THAT CAN GO STALE, in a world that actually changes.

Two earlier results pointed at the same hole from different directions. v3 Test 10: the
agent notices when a kind's outcome changes but barely revises, because a lifetime of old
evidence outvotes the new. v4's cost section: once its map is complete it believes 'that
cell is empty' forever, stops wandering, and never learns otherwise. Same disease — a
belief with no way to lose its backing.

So: halfway through life, every object moves. Nothing announces it. Everything the agent
knows about KINDS remains true; only WHERE things are is now wrong. This separates the two
cleanly, which the v3 setup could not.

The addition is one idea, and it is measured from the agent's own experience rather than
set by us: every return to a familiar cell is a test of what it believed, so the agent can
estimate how churny the world is (Laplace-smoothed, so an agent that has never caught the
world moving still allows that it might). A belief's backing then decays with time away —
P(this is no longer what I remember) — and when that gets large enough, going to CHECK
becomes worth more than going to collect. Wanting to find out you are wrong is still the
same epistemic drive; it is just pointed at the map instead of at the kinds.

That alone was not enough, and the way it failed was the useful part: a belief can only go
stale if the agent HOLDS it, and the v4 agent had stopped walking long before it had been
everywhere — so the places it most needed to check were ones it had no beliefs about at
all. The second half of the fix is that the EDGE of the map is a destination too: a visited
cell with an unvisited neighbour is a boundary the agent can locate and travel to on
purpose. v4's exploration was aimless, which is why pursuing goals crowded it out; making
finding-out something it can INTEND is what closes v4's debt below.

  TEST 14 (noticing): after the world moves, how fast does each agent find out? The v4
          agent has no reason to revisit anywhere it believes is empty.

  TEST 15 (repair): how much of the world does it truly know at the end of life? Not
          accuracy — the v4 agent's map is not very wrong, it is very small and stopped
          growing, and an accuracy score alone would have flattered it.

  TEST 16 (consequence): when everything has moved, can it find its things again? This
          test began as 'does it chase ghosts, travelling to where the thing no longer is'
          — and that prediction was WRONG, which the test now reports rather than hides.
          Acting on a stale belief corrects it; one wasted trip, not a habit. The cost of
          never checking is not what the agent does, it is what it never gets to do.

  CLOSING v4's DEBT: v4's headline cost was that the goal-driven agent never found a rare
          newly-revealed kind because it stopped exploring. Re-run that exact setup.

Run:  python scripts/run_v4_1.py
"""

import os
import sys

import numpy as np

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from genesis.env.gridworld import GridWorld
from genesis.agent import Agent

STEPS = 20000
SHUFFLE_AT = 10000
REVEAL_AT = 6000
WINDOW = 4000
MODES = ("revise", "goal", "reactive")
LABELS = {"revise": "v4.1 (can go stale)", "goal": "v4  (belief for life)",
          "reactive": "wanderer (no goals)"}
SEED = 0
START = 10             # the agent's frame origin is wherever it started: (size//2, size//2)


def run(mode, seed=SEED, shuffle_at=SHUFFLE_AT, reveal_at=None, novel_instances=None):
    rng = np.random.default_rng(seed)
    env = GridWorld(size=20, radius=1, seed=seed, novel_instances=novel_instances)
    agent = Agent(env, rng, mode="curiosity", concept_model="dp")
    log = agent.live_goals(STEPS, reveal_at=reveal_at, mode=mode, shuffle_at=shuffle_at)
    log["env"], log["novel_kind"] = env, env.novel_type
    return log


def mean(xs):
    return float(np.mean(xs)) if len(xs) else float("nan")


def detections(log):
    """When the agent stood somewhere and found it was not as remembered, after the move."""
    return [s for s in log["surprises"] if s["t"] >= SHUFFLE_AT and s["wrong"]]


def map_accuracy(log):
    """EVAL ONLY: how much of what it believes about where things are is actually true?"""
    env, places = log["env"], log["places"]
    hits = total = 0
    for pos, cid in places.at.items():
        r, c = START + pos[0], START + pos[1]
        if not (0 <= r < env.size and 0 <= c < env.size):
            continue
        truly_there = env.types[r, c] > 0 and env.active[r, c]
        total += 1
        hits += truly_there == (cid is not None)
    return hits / max(total, 1), total


def test14_noticing(logs):
    print("=" * 70)
    print("TEST 14 —  the world moves. How much of it does the agent find out about?")
    print("=" * 70)
    print(f"  every object relocated at t={SHUFFLE_AT}, unannounced. A discrepancy is the")
    print(f"  agent standing somewhere and finding it is not as remembered — its own signal,")
    print(f"  not ours:")
    totals = {}
    for m in MODES:
        d = detections(logs[m])
        totals[m] = len(d)
        first = f"{d[0]['t'] - SHUFFLE_AT:4d}" if d else "   -"
        tenth = f"{d[9]['t'] - SHUFFLE_AT:5d}" if len(d) >= 10 else "never"
        print(f"    {LABELS[m]:22s}: first after {first} steps | 10th after {tenth} "
              f"| {totals[m]:3d} found in all")
    print(f"  -> it finds out about the change, not merely that there was one?  "
          f"{'PASS' if totals['revise'] > 2 * totals['goal'] else 'FAIL'}")
    print(f"     ({totals['revise']} discrepancies vs {totals['goal']})")
    print(f"  The 10th-detection column is the honest wrinkle: the v4 agent often gets there")
    print(f"  FIRST. It lives in a small patch it re-treads constantly, so its own stale")
    print(f"  beliefs are dense on the ground and it trips over some immediately. Noticing")
    print(f"  quickly and finding out what happened are not the same thing, and a metric")
    print(f"  built on speed alone would have scored the worse agent higher.")


def test15_repair(logs):
    print("=" * 70)
    print("TEST 15 —  after the move, how much of the world does it truly know?")
    print("=" * 70)
    size = logs["goal"]["env"].size ** 2
    true_cells = {}
    for m in MODES:
        acc, n = map_accuracy(logs[m])
        true_cells[m] = acc * n
        print(f"    {LABELS[m]:22s}: {acc * n:3.0f} of {size} cells known AND correct "
              f"({n} remembered, {acc:.1%} of those right)")
    print(f"  -> it ends up with a true map of the world it lives in?  "
          f"{'PASS' if true_cells['revise'] > 1.5 * true_cells['goal'] else 'FAIL'}")
    print(f"     ({true_cells['revise']:.0f} vs {true_cells['goal']:.0f} cells)")
    print(f"  Note what the v4 agent's failure actually IS: its map is not very wrong, it is")
    print(f"  very SMALL and stopped growing. Accuracy alone would have flattered it.")


def test16_refind(logs):
    print("=" * 70)
    print("TEST 16 —  when everything moves, can it find its things again?")
    print("=" * 70)
    print(f"  first, the prediction that was WRONG. 'A stale belief makes it chase ghosts,")
    print(f"  travelling to places where the thing is no longer there' — of goals reached")
    print(f"  after the move, the share that found what they went for:")
    for m in ("revise", "goal"):
        gs = [g for g in logs[m]["goals"]
              if g["reached"] and g["t0"] >= SHUFFLE_AT and not g.get("checking")]
        print(f"    {LABELS[m]:22s}: {mean([g['found'] for g in gs]):5.0%} of {len(gs)} arrivals")
    print(f"  Both ~100%: acting on a stale belief CORRECTS it, so it costs one wasted trip,")
    print(f"  not a habit. The cost of never checking is not what it does — it is what it")
    print(f"  never gets to do. So: of the objects now out there, how many has it relocated?")
    env = logs["goal"]["env"]
    total = int(((env.types > 0) & env.active).sum())
    found = {}
    for m in MODES:
        p = logs[m]["places"]
        found[m] = sum(1 for pos, cid in p.at.items()
                       if cid is not None and p.last_visit.get(pos, 0) >= SHUFFLE_AT)
        print(f"    {LABELS[m]:22s}: {found[m]:3d} of {total} objects re-located after the move")
    print(f"  -> a world that rearranged itself is still navigable to it?  "
          f"{'PASS' if found['revise'] > 1.5 * found['goal'] else 'FAIL'}")
    checks = [g for g in logs["revise"]["goals"] if g.get("checking")]
    print(f"     ({found['revise']} vs {found['goal']}; the v4.1 agent made {len(checks)} trips")
    print(f"     purely to check a belief — travel with no payoff except finding out.)")


def closing_debt():
    print("=" * 70)
    print("CLOSING v4's DEBT —  the rare thing the v4 agent could never find")
    print("=" * 70)
    print(f"  v4's headline cost: with a newly-revealed kind reduced to ONE instance in 400")
    print(f"  cells, the goal-driven agent never found it, because a complete map left it no")
    print(f"  reason to wander. Same setup, no object shuffle — only the staleness idea:")
    got = {}
    for m in ("revise", "goal", "reactive"):
        log = run(m, shuffle_at=None, reveal_at=REVEAL_AT, novel_instances=1)
        nk = log["novel_kind"]
        hits = [e for e in log["encounters"] if e["kind"] == nk]
        first = hits[0]["t"] if hits else None
        when = f"found it at t={first:5d}" if first else "never found it"
        n = len([e for e in hits if first is not None and e["t"] < first + WINDOW])
        got[m] = n
        print(f"    {LABELS[m]:22s}: {when} | {n:3d} encounters in the next {WINDOW}")
    print(f"  -> the debt is paid: it finds the rare thing AND then goes back for it?  "
          f"{'PASS' if got['revise'] > 2 * max(got['goal'], got['reactive']) else 'FAIL'}")
    print(f"  -> the same fix that lets a map be repaired also restores the curiosity that")
    print(f"     goal-pursuit had crowded out: 'my map might be wrong' is a reason to go")
    print(f"     look, and it is the reason the v4 agent lacked.")


if __name__ == "__main__":
    logs = {m: run(m) for m in MODES}
    print(f"(concepts formed: " +
          ", ".join(f"{m}={l['n_concepts']}" for m, l in logs.items()) + ")")
    print(f"(estimated world-churn rate, revise agent: "
          f"{logs['revise']['places'].change_rate():.2e} per cell per step)\n")
    test14_noticing(logs)
    print()
    test15_repair(logs)
    print()
    test16_refind(logs)
    print()
    closing_debt()
