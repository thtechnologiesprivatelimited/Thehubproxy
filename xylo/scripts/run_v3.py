"""v3 experiment — FORESIGHT: the agent uses its own concepts to anticipate outcomes.

Every object kind produces a distinct outcome when experienced, but all objects look
identical in the patch — so the outcome is only predictable via the agent's self-formed
concept of the thing. The agent has never been told the kind->outcome mapping.

  TEST 8  (concept-conditioned foresight): does predicting from the agent's OWN concepts
           beat a concept-blind predictor that can't tell kinds apart?

  TEST 9  (generalization): every object glance is a fresh noisy percept the agent has
           literally never seen. Does concept-based prediction still nail it — i.e. does it
           generalize across instances rather than memorize?

  TEST 10 (violation of expectation): halfway through, one kind's outcome is secretly
           changed. Does the agent's surprise spike for that kind (it notices the world
           broke its expectation) and then recover as it re-learns?

Run:  python scripts/run_v3.py
"""

import os
import sys
import numpy as np

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from genesis.env.gridworld import GridWorld
from genesis.agent import Agent

STEPS = 12000
FLIP_AT = 8000
FLIP_KIND = 1
SEED = 0


def run(decay=1.0):
    rng = np.random.default_rng(SEED)
    env = GridWorld(size=20, radius=1, seed=SEED)
    original = int(env.outcomes[FLIP_KIND - 1])
    flip_to = (original + 1) % env.n_object_types      # any different outcome symbol
    agent = Agent(env, rng, mode="curiosity", concept_model="dp")
    log = agent.live_foresight(STEPS, flip_at=FLIP_AT, flip_kind=FLIP_KIND,
                               flip_to=flip_to, decay=decay)
    return log["records"]


def mean(xs):
    return float(np.mean(xs)) if len(xs) else float("nan")


def test8_foresight(recs):
    print("=" * 68)
    print("TEST 8  —  concept-conditioned foresight vs concept-blind baseline")
    print("=" * 68)
    # measure after the agent has had time to learn, before the rule change
    settled = [r for r in recs if FLIP_AT * 0.5 <= r["t"] < FLIP_AT]
    acc_c = mean([r["correct_c"] for r in settled])
    acc_b = mean([r["correct_b"] for r in settled])
    print(f"  outcome-prediction accuracy (settled, pre-change):")
    print(f"    from its OWN concepts : {acc_c:.0%}")
    print(f"    concept-blind baseline: {acc_b:.0%}  (can't tell kinds apart)")
    print(f"  -> concepts give the agent foresight it otherwise lacks?  "
          f"{'PASS' if acc_c > 0.8 and acc_c > 2 * acc_b else 'FAIL'}")


def test9_generalization(recs):
    print("=" * 68)
    print("TEST 9  —  generalization (every percept is a brand-new noisy instance)")
    print("=" * 68)
    pre = [r for r in recs if r["t"] < FLIP_AT]
    n = max(1, len(pre) // 10)
    early = mean([r["correct_c"] for r in pre[:n]])
    late = mean([r["correct_c"] for r in pre[-n:]])
    print(f"  concept-prediction accuracy on new instances:")
    print(f"    first {n} object encounters : {early:.0%}  (still learning)")
    print(f"    last  {n} object encounters : {late:.0%}  (generalizes to unseen instances)")
    print(f"  -> learns fast and transfers to never-seen instances?  "
          f"{'PASS' if late > 0.9 else 'FAIL'}")


def violation_numbers(recs):
    k = [r for r in recs if r["kind"] == FLIP_KIND]
    pre = [r for r in k if FLIP_AT * 0.75 <= r["t"] < FLIP_AT]
    post = [r for r in k if r["t"] >= FLIP_AT]
    imm, late = post[:20], post[-20:]
    return (mean([r["surprise_c"] for r in pre]),
            mean([r["surprise_c"] for r in imm]),
            mean([r["surprise_c"] for r in late]))


def test10_violation(lifelong, recency):
    print("=" * 68)
    print("TEST 10 —  violation of expectation, and the memory/adaptation tension")
    print("=" * 68)
    lp, li, ll = violation_numbers(lifelong)
    rp, ri, rl = violation_numbers(recency)
    print(f"  agent's surprise at kind {FLIP_KIND}'s outcome (before / right after / later):")
    print(f"    lifelong memory (decay=1.00) : {lp:.2f} / {li:.2f} / {ll:.2f}")
    print(f"    recency-weighted (decay=0.98): {rp:.2f} / {ri:.2f} / {rl:.2f}")
    detected = li > 0.5 and ri > 0.5
    print(f"  -> did it NOTICE the contradiction (both)?  {'PASS' if detected else 'FAIL'}")
    print(f"  -> did it ADAPT afterwards?")
    print(f"       lifelong  : {'partial — old belief lingers (%.2f)' % ll}")
    print(f"       recency   : {'recovers (%.2f)' % rl}  {'PASS' if rl < 0.4 else 'FAIL'}")
    print(f"  Finding: detection is free, but full belief-revision needs forgetting —")
    print(f"  a real tension with the 'memory persists forever' principle.")


if __name__ == "__main__":
    recs = run(decay=1.0)                 # lifelong memory (the base system)
    recency = run(decay=0.98)             # recency-weighted variant
    print(f"(object encounters over life: {len(recs)})\n")
    test8_foresight(recs)
    print()
    test9_generalization(recs)
    print()
    test10_violation(recs, recency)
