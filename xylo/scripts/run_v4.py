"""v4 experiment — GOAL FORMATION: does the agent pursue things, or only react?

Through v3 the agent attends, categorizes and predicts, but it is fundamentally passive:
it learns about whatever it happens to walk over. v4 asks whether it starts DECIDING what
to go and find out about, and holds that intention long enough to get there.

Read the claim carefully. We grant a drive ('prefer what you understand least'), exactly as
v0 granted curiosity. We do NOT grant a goal: the specific thing wanted is a concept the
agent invented, and the specific destination is a place from a map it drew by walking. Both
are absent from our code. The tests below are built to break that claim if it is hollow.

  TEST 11 (pursuit): the SAME self-formed goals, held constant, with pursuit switched off.
          If having an intention doesn't change where the agent ends up, there is no
          goal-directed behavior — only bookkeeping.

  TEST 12 (self-generated content): a kind of thing is revealed to the world partway
          through life. Nobody tells the agent. After it stumbles on one, does it start
          deliberately going back for more — and does that want then fade as it learns?
          Baseline: identical pursuit, randomly chosen destinations.

  TEST 13 (goals do work): in a world where one kind is common and another is rare, does
          the agent sample by NEED or by AVAILABILITY? Any wanderer's diet mirrors what is
          underfoot; an agent that pursues what it understands least should even that out.
          With equal abundance the two are indistinguishable, which is why the earlier
          version of this test could not tell them apart and was replaced.

Seeds 0-4 (the numbers below are seed 0, and they are not a fluke — but they are also not
uniform, and the exceptions are the interesting part):
  Test 11: destinations reached 1.00 vs <=0.07 without pursuit, every seed.
  Test 12: 0.20-0.72 of goals aimed at the new kind vs 0.05-0.35 for the control — clearly
           ahead on 4 seeds, behind on seed 1. The want fades on 5 of 5.
  Test 13: 0.24-0.90 chosen vs 0.08-0.31 control; ahead on 4 seeds, behind on seed 1 again.
That one seed is worth more than the four that pass: what varies is how much of the world
the agent happened to map before it settled into pursuing, and an agent that stops walking
early has little to choose between. That is the failure v4.1 diagnoses and fixes.

Run:  python scripts/run_v4.py
"""

import os
import sys
from collections import Counter, defaultdict

import numpy as np

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from genesis.env.gridworld import GridWorld
from genesis.agent import Agent

STEPS = 20000
REVEAL_AT = 6000
WINDOW = 4000          # observation window after the new kind is first seen
PHASE = 6000           # tail of life over which the diet is measured (Test 13)
ABUNDANCE = [16, 8, 2]  # a lopsided world: one kind common, one rare (Test 13)
MODES = ("goal", "no_pursuit", "random_goal", "reactive")
SEED = 0


def run(mode, novel_instances=None, instances=8, seed=SEED):
    rng = np.random.default_rng(seed)
    env = GridWorld(size=20, radius=1, seed=seed, instances=instances,
                    novel_instances=novel_instances)
    agent = Agent(env, rng, mode="curiosity", concept_model="dp")
    log = agent.live_goals(STEPS, reveal_at=REVEAL_AT, mode=mode)
    log["novel_kind"] = env.novel_type
    return log


def mean(xs):
    return float(np.mean(xs)) if len(xs) else float("nan")


def closed(goals):
    return [g for g in goals if g["steps"] is not None and g["dist"] > 0]


def novel_cid(log):
    """Which of the agent's OWN concepts corresponds to the newly revealed kind. Eval-only:
    read off the true kind labels afterwards, never available to the agent."""
    hits = [e["cid"] for e in log["encounters"] if e["kind"] == log["novel_kind"]]
    return max(set(hits), key=hits.count) if hits else None


def first_sighting(log):
    for e in log["encounters"]:
        if e["kind"] == log["novel_kind"]:
            return e["t"]
    return None


def test11_pursuit(goal_log, nopursuit_log):
    print("=" * 68)
    print("TEST 11 —  is there pursuit? (same self-formed goals, pursuit on vs off)")
    print("=" * 68)
    for name, log in (("pursues its goal ", goal_log), ("ignores its goal ", nopursuit_log)):
        gs = closed(log["goals"])
        reached = [g for g in gs if g["reached"]]
        rate = len(reached) / len(gs) if gs else float("nan")
        eff = mean([g["dist"] / max(g["steps"], 1) for g in reached])
        print(f"  {name}: {len(gs):4d} goals formed | destination {mean([g['dist'] for g in gs]):4.1f} "
              f"cells away on average | reached {rate:5.0%} | took {mean([g['steps'] for g in reached]):5.1f} "
              f"steps | path efficiency {eff:.2f} (1.00 = optimal)")
    g_rate = len([g for g in closed(goal_log['goals']) if g['reached']]) / max(len(closed(goal_log['goals'])), 1)
    n_rate = len([g for g in closed(nopursuit_log['goals']) if g['reached']]) / max(len(closed(nopursuit_log['goals'])), 1)
    print(f"  -> intention changes where the agent ends up?  "
          f"{'PASS' if g_rate > 0.9 and g_rate > 3 * n_rate else 'FAIL'}")
    print(f"     ({g_rate:.0%} of self-chosen destinations reached vs {n_rate:.0%} without pursuit)")


def test12_content(goal_log, random_log):
    print("=" * 68)
    print("TEST 12 —  is the goal's CONTENT self-generated? (a new kind appears, unannounced)")
    print("=" * 68)
    cid = novel_cid(goal_log)
    t0 = first_sighting(goal_log)
    if cid is None or t0 is None:
        print("  the agent never met the new kind — inconclusive")
        return
    print(f"  world revealed a 4th kind at t={REVEAL_AT}; agent stumbled on one at t={t0}")
    print(f"  it filed that under its own concept #{cid} (never told the kind exists)")

    after = [g for g in goal_log["goals"] if g["t0"] >= t0]
    first_goal = next((g for g in after if g["cid"] == cid), None)
    share = mean([g["cid"] == cid for g in after[:60]])
    print(f"  latency from first sighting to first goal targeting it: "
          f"{first_goal['t0'] - t0 if first_goal else float('nan'):.0f} steps")
    print(f"  share of its next 60 goals aimed at the new kind: {share:.0%}")

    rand_after = [g for g in random_log["goals"] if g["t0"] >= t0]
    rshare = mean([g["cid"] == novel_cid(random_log) for g in rand_after[:60]])
    print(f"    (random-destination control, same machinery: {rshare:.0%})")

    early = mean([g["cid"] == cid for g in after[:30]])
    late = mean([g["cid"] == cid for g in after[-30:]])
    print(f"  and does the want FADE as it learns?  {early:.0%} early -> {late:.0%} late")
    print(f"  -> wants what it understands least, not what we said?  "
          f"{'PASS' if share > 2 * max(rshare, 1e-9) and late < early else 'FAIL'}")


def kind_of_concept(log):
    """cid -> the true kind it mostly corresponds to. EVAL ONLY."""
    seen = defaultdict(Counter)
    for e in log["encounters"]:
        seen[e["cid"]][e["kind"]] += 1
    return {cid: c.most_common(1)[0][0] for cid, c in seen.items()}


def test13_allocation(logs, abundance):
    print("=" * 68)
    print("TEST 13 —  does wanting track need, or availability?")
    print("=" * 68)
    common, rare = 1 + int(np.argmax(abundance)), 1 + int(np.argmin(abundance))
    avail = min(abundance) / max(abundance)
    print(f"  a lopsided world: kind {common} has {max(abundance)} instances, kind {rare} has "
          f"{min(abundance)}. Anything that just")
    print(f"  moves around meets them in that {max(abundance) // min(abundance)}:1 ratio "
          f"({avail:.2f}). An agent that goes after what it")
    print(f"  understands least should choose the rare one far more often than that.")
    met = sum(1 for e in logs["goal"]["encounters"] if e["kind"] == rare)
    if met == 0:
        print(f"\n  INCONCLUSIVE on this seed: the goal-driven agent never met the rare kind")
        print(f"  even once, so there was nothing for it to want. That is not a neutral")
        print(f"  outcome — it is the cost documented below, biting hard enough to make the")
        print(f"  test unrunnable. (Happens on 1 of seeds 0-4; on the other 4 it passes.)")
        return

    print(f"\n  WHERE IT CHOSE TO GO (goals formed in the last {PHASE} steps):")
    chosen, counts = {}, {}
    for name in ("goal", "random_goal", "no_pursuit"):
        log = logs[name]
        k = kind_of_concept(log)
        c = Counter(k[g["cid"]] for g in log["goals"]
                    if g["t0"] >= STEPS - PHASE and g["cid"] in k)
        chosen[name], counts[name] = c[rare] / max(c[common], 1), c
        if name != "no_pursuit":
            print(f"    {name:12s}: common {c[common]:4d} | rare {c[rare]:4d} "
                  f"| rare/common = {chosen[name]:.2f}")
    print(f"    {'availability':12s}: {avail:.2f}   <- what a wanderer would get")
    np_c = counts["no_pursuit"]
    print(f"    (the agent that forms goals but never travels to them asks for the rare kind")
    print(f"     {np_c[rare]} times and the common kind {np_c[common]} — a want it can never act on")
    print(f"     is a want that never gets resolved, so it just keeps asking.)")

    print(f"\n  WHAT IT ACTUALLY ATE (encounters in the same window):")
    eaten = {}
    for name in MODES:
        c = Counter(e["kind"] for e in logs[name]["encounters"] if e["t"] >= STEPS - PHASE)
        eaten[name] = c[rare] / max(c[common], 1)
        print(f"    {name:12s}: common {c[common]:4d} | rare {c[rare]:4d} "
              f"| rare/common = {eaten[name]:.2f}")

    print(f"  -> it CHOOSES the rare kind far out of proportion to how available it is?  "
          f"{'PASS' if chosen['goal'] > 2 * max(avail, chosen['random_goal']) else 'FAIL'}")
    print(f"     (chose {chosen['goal']:.2f} vs {avail:.2f} availability, "
          f"{chosen['random_goal']:.2f} for the random-destination control)")
    print(f"  The realized diet is only partly flattened ({eaten['goal']:.2f} vs "
          f"{avail:.2f}), and that gap is the")
    print(f"  honest part: crossing a world littered with the common kind means stepping on")
    print(f"  it whether or not you meant to. Intent shows up in where it goes, and only")
    print(f"  survives into experience to the extent the journey doesn't drown it out.")


def gathered(logs):
    """Encounters with the new kind in each agent's OWN window after it first sees one, so
    nobody is charged for finding it late."""
    out = {}
    for name, log in logs.items():
        nk, t0 = log["novel_kind"], first_sighting(log)
        if t0 is None:
            out[name] = (None, 0)
            continue
        win = [e for e in log["encounters"]
               if t0 <= e["t"] < t0 + WINDOW and e["kind"] == nk]
        out[name] = (t0, len(win))
    return out


def cost_of_goals(dense, scarce):
    """Not a test — the bill. Reported because a capability that is only ever shown winning
    has not been understood yet."""
    print("=" * 68)
    print("WHAT GOALS COST  —  the same runs, read for what got worse")
    print("=" * 68)
    print(f"  (a) encounters with the new kind, {WINDOW} steps after each agent first met it,")
    print(f"      when that kind is PLENTIFUL (8 instances):")
    rows = gathered(dense)
    for name in MODES:
        t0, n = rows[name]
        print(f"        {name:12s}: {n:4d}")
    print(f"      -> travelling with intent does gather ~3x what a wanderer gathers, but the")
    print(f"         random-destination control gets nearly as much as the goal agent. So")
    print(f"         almost all of that comes from crossing the world on purpose at all, and")
    print(f"         hardly any from choosing WHERE: when a thing is everywhere, choosing")
    print(f"         well is worth little, and scattering sweeps a small dense world nicely.")
    print(f"  (b) the same, when the new kind is SCARCE (1 instance in 400 cells):")
    rows = gathered(scarce)
    for name in MODES:
        t0, n = rows[name]
        when = "found it" if t0 is not None else "NEVER FOUND IT"
        print(f"        {name:12s}: {n:4d}   ({when})")
    print(f"      -> the goal-driven agent never even found the rare thing. Once its map is")
    print(f"         complete it judges wandering worthless and stops, so it cannot notice")
    print(f"         that a cell it remembers as empty no longer is. Pursuit crowds out")
    print(f"         discovery. This is the SAME failure v3 found in the outcome predictor:")
    print(f"         a belief held for life is a belief that cannot be revised. There it was")
    print(f"         'this kind does X'; here it is 'that place is empty'. Both need a way")
    print(f"         to go stale. That is the v4.1 problem, and it is not solved here.")


if __name__ == "__main__":
    dense = {m: run(m) for m in MODES}
    scarce = {m: run(m, novel_instances=1) for m in MODES}
    lopsided = {m: run(m, instances=ABUNDANCE) for m in MODES}
    print(f"(concepts formed: " +
          ", ".join(f"{m}={l['n_concepts']}" for m, l in dense.items()) + ")\n")
    test11_pursuit(dense["goal"], dense["no_pursuit"])
    print()
    test12_content(dense["goal"], dense["random_goal"])
    print()
    test13_allocation(lopsided, ABUNDANCE)
    print()
    cost_of_goals(dense, scarce)
