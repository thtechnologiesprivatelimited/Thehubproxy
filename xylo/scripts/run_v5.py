"""v5 experiment — HOW LONG SHOULD A BELIEF LAST? Let the agent decide.

v3 found the tension and left it open: with a lifelong memory the agent NOTICES a rule
change but barely revises (a lifetime of old evidence outvotes the new), and adding
forgetting (decay=0.98) fixes it. But 0.98 was OUR number, picked because it worked. That
is exactly the kind of tuned constant this project retired in v2.1, still sitting in the
predictor. v4.1 solved the same problem for the map without any constant, by letting the
agent estimate how churny its world is. v5 ports that idea back, and the memory horizon
1/(1-decay) becomes something the agent sets per-kind from its own track record.

Two versions are kept side by side, because which one is right is the whole finding:
    naive:   volatility = how often I am wrong
    excess:  volatility = how much MORE wrong than my own model says I should be

  TEST 17 (the v3 rerun): a kind's outcome changes once, mid-life. Does the self-estimated
          agent revise like the hand-tuned one, without having been told the number?  PASS

  TEST 18 (the cost of forgetting): a world that never changes but lies constantly. Nothing
          to revise, so forgetting can only hurt. The naive form mistakes noise for news,
          collapses to a two-observation memory and loses 20 points; the excess form does
          not.  PASS

  TEST 19 (worlds that want opposite memories): heavy noise needs a long memory, fast change
          needs a short one. Can one agent be near-best in both?  FAIL — and the failure is
          the most useful thing here, so it is reported rather than tuned away. No fixed
          constant manages it either, but neither does the v5 agent: under heavy noise it
          reads its own already-shortened table to decide how wrong it 'should' be, which
          keeps it short. Telling noise from change needs both inferred together.

Honest summary of v5: the hand-set memory length is gone (Test 17), the obvious way of
removing it is shown to be a trap (Test 18), and the general problem is shown to be
genuinely unsolved by either arm (Test 19). One constant remains — TAU, how fast the agent
tracks its own error rate — swept and disclosed at the bottom rather than described as
absent.

Run:  python scripts/run_v5.py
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

# the ways of deciding how long a belief should last. 'naive' is kept in the line-up on
# purpose: it is the obvious version of this idea, it beats the hand-tuned constant on the
# test it was designed for, and it is destroyed by Test 18. Deleting it would hide why the
# final mechanism has the shape it does.
ARMS = (("lifelong   (decay=1.00) ", dict(decay=1.0)),
        ("hand-tuned (decay=0.98) ", dict(decay=0.98)),
        ("short      (decay=0.90) ", dict(decay=0.9)),
        ("self-est. NAIVE (error) ", dict(adaptive="naive")),
        ("self-est. v5 (excess)   ", dict(adaptive="excess")))
LIFELONG, TUNED, SHORT, NAIVE, EXCESS = (a[0] for a in ARMS)
FIXED = (LIFELONG, TUNED, SHORT)


def run(steps=STEPS, outcome_noise=0.0, flip_every=None, flip_at=None, seed=SEED,
        tau=None, **arm):
    rng = np.random.default_rng(seed)
    env = GridWorld(size=20, radius=1, seed=seed, outcome_noise=outcome_noise)
    flip_to = None
    if flip_at is not None:
        original = int(env.outcomes[FLIP_KIND - 1])
        flip_to = (original + 1) % env.n_object_types
    agent = Agent(env, rng, mode="curiosity", concept_model="dp")
    return agent.live_foresight(steps, flip_at=flip_at, flip_kind=FLIP_KIND,
                                flip_to=flip_to, flip_every=flip_every, tau=tau, **arm)


def mean(xs):
    return float(np.mean(xs)) if len(xs) else float("nan")


def test17_revision():
    print("=" * 72)
    print("TEST 17 —  one rule change: does it revise without being told how fast to?")
    print("=" * 72)
    print(f"  surprise at kind {FLIP_KIND}'s outcome (settled before / right after / later):")
    rows = {}
    for label, arm in ARMS:
        recs = run(flip_at=FLIP_AT, **arm)["records"]
        k = [r for r in recs if r["kind"] == FLIP_KIND]
        pre = mean([r["surprise_c"] for r in k if FLIP_AT * 0.75 <= r["t"] < FLIP_AT])
        post = [r for r in k if r["t"] >= FLIP_AT]
        imm, late = mean([r["surprise_c"] for r in post[:20]]), \
            mean([r["surprise_c"] for r in post[-20:]])
        rows[label] = (pre, imm, late)
        print(f"    {label}: {pre:.2f} / {imm:.2f} / {late:.2f}")
    adaptive, tuned, lifelong = rows[EXCESS][2], rows[TUNED][2], rows[LIFELONG][2]
    print(f"  -> revises as well as the hand-tuned constant, without the constant?  "
          f"{'PASS' if adaptive < 0.4 and adaptive < lifelong else 'FAIL'}")
    print(f"     (self-estimated recovers to {adaptive:.2f}, hand-tuned {tuned:.2f}, "
          f"lifelong stays at {lifelong:.2f})")


def test18_stable_but_noisy():
    print("=" * 72)
    print("TEST 18 —  a world that never changes, but lies 60% of the time")
    print("=" * 72)
    print(f"  nothing to revise here, so forgetting can only hurt: a short memory keeps")
    print(f"  mistaking noise for news. Outcome-prediction accuracy over settled life:")
    accs = {}
    for label, arm in ARMS:
        log = run(outcome_noise=0.6, **arm)
        recs = [r for r in log["records"] if r["t"] > STEPS * 0.3]
        accs[label] = mean([r["correct_c"] for r in recs])
        span = log["memory_span"]
        chose = (f" | memory it ran with: {span:5.0f} obs" if arm.get("adaptive")
                 else "")
        print(f"    {label}: {accs[label]:5.1%}{chose}")
    print(f"  the NAIVE version is the lesson: 'I am wrong a lot' and 'the world changed'")
    print(f"  are not the same sentence, and an agent that cannot tell them apart destroys")
    print(f"  its own memory in a world that is merely unreliable.")
    print(f"  -> it works out that this world is only noisy, and keeps its memory?  "
          f"{'PASS' if accs[EXCESS] > accs[NAIVE] + 0.05 and accs[EXCESS] >= accs[LIFELONG] - 0.03 else 'FAIL'}")
    print(f"     (excess {accs[EXCESS]:.1%} vs naive {accs[NAIVE]:.1%}, "
          f"with lifelong — the best possible here — at {accs[LIFELONG]:.1%})")


def test19_regimes():
    print("=" * 72)
    print("TEST 19 —  can ONE agent be right in worlds that want different memories?")
    print("=" * 72)
    print(f"  The regimes are chosen to pull in opposite directions. Heavy noise needs a LONG")
    print(f"  memory (the true outcome only just outnumbers the others, so it takes hundreds")
    print(f"  of samples to see). Fast change needs a SHORT one. A mild world would not")
    print(f"  discriminate at all — an earlier version of this test used one, and every arm")
    print(f"  looked fine, which is a fact about the test rather than about the agents.")
    regimes = (("heavy noise, stable", dict(outcome_noise=0.85)),
               ("mild noise, stable ", dict(outcome_noise=0.6)),
               ("changes/1000 steps ", dict(flip_every=1000)),
               ("changes/250 steps  ", dict(flip_every=250)))
    table = {}
    for label, arm in ARMS:
        for rlabel, kw in regimes:
            recs = run(**kw, **arm)["records"]
            settled = [r for r in recs if r["t"] > STEPS * 0.3]
            table[(label, rlabel)] = mean([r["correct_c"] for r in settled])
    print(f"\n    {'':26s}" + "".join(f"{r:>20s}" for r, _ in regimes))
    for label, _ in ARMS:
        print(f"    {label:26s}" + "".join(f"{table[(label, r)]:19.1%} " for r, _ in regimes))

    best = {r: max(table[(l, r)] for l, _ in ARMS) for r, _ in regimes}
    near = {l: sum(table[(l, r)] >= best[r] - 0.03 for r, _ in regimes) for l, _ in ARMS}
    n = len(regimes)
    print(f"\n  regimes each arm is within 3 points of the best in:")
    for label, _ in ARMS:
        print(f"    {label}: {near[label]}/{n}")
    print(f"  -> ONE agent, near-best in every regime, with nothing hand-set?  "
          f"{'PASS' if near[EXCESS] == n else 'FAIL'}")
    print(f"""
  It is not. Read the table honestly:
    * No FIXED constant manages it either — lifelong wins the noisy worlds and collapses
      to {table[(LIFELONG, 'changes/250 steps  ')]:.0%} under fast change; decay=0.90 does the reverse. That much of the
      original claim survives: there is no one number that suits all worlds.
    * But the v5 agent does not find the right memory either. Under heavy noise it settles
      near a short memory ({table[(EXCESS, 'heavy noise, stable')]:.0%}) where a lifelong tally gets {table[(LIFELONG, 'heavy noise, stable')]:.0%}.
      The reason is a feedback trap: it reads 'how often should I be wrong' off its OWN
      table, which it has already been shortening, so a confident-looking short memory
      makes ordinary noise register as excess error and keeps it short.
    * And the NAIVE arm beats it wherever the world truly changes — the same estimator
      that destroyed itself in Test 18.
  What v5 actually delivers is Test 17 and Test 18: the hand-set memory length is gone, and
  the obvious way of removing it is shown to be a trap. Choosing a memory well requires
  inferring the noise level and the rate of change TOGETHER, which is what change-point and
  hierarchical-volatility models do. Estimating one while assuming the other away — which is
  what both arms here do — is the thing that does not work. That is v6, and it is not done.""")


def robustness_tau():
    print("=" * 72)
    print("ROBUSTNESS —  is TAU just the old tuned constant wearing a new hat?")
    print("=" * 72)
    print(f"  Partly, yes — and the sweep says so rather than hiding it. TAU is how fast the")
    print(f"  agent tracks its own error rate: a property of the OBSERVER, not of the world,")
    print(f"  which is why one value spans regimes no single `decay` spans. But it is not a")
    print(f"  free parameter, and the numbers below are the disclosure:")
    print(f"    {'tau':>8s}  {'noisy-stable world':>20s}  {'changes/1000 steps':>20s}")
    for tau in (0.01, 0.05, 0.1, 0.2, 0.5):
        noisy = run(outcome_noise=0.6, adaptive="excess", tau=tau)["records"]
        chg = run(flip_every=1000, adaptive="excess", tau=tau)["records"]
        a = mean([r["correct_c"] for r in noisy if r["t"] > STEPS * 0.3])
        b = mean([r["correct_c"] for r in chg if r["t"] > STEPS * 0.3])
        print(f"    {tau:8.3f}  {a:19.1%}  {b:19.1%}")
    print(f"  The stable column peaks around 0.05-0.1 and falls away after; the changing")
    print(f"  column keeps improving as TAU rises. That is a real trade-off with an interior")
    print(f"  optimum, so 0.1 was chosen — on the stable column alone, being the fastest")
    print(f"  tracking that costs it nothing. Honest summary: v5 replaces a constant about")
    print(f"  the WORLD (how fast it changes) with one about the AGENT (how fast it can")
    print(f"  measure itself). That is progress, and it is not the same as constant-free.")


if __name__ == "__main__":
    test17_revision()
    print()
    test18_stable_but_noisy()
    print()
    test19_regimes()
    print()
    robustness_tau()
