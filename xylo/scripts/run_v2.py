"""v2 experiment — the CLOSED LOOP: the agent forms concepts itself and uses them.

  TEST 3 (internal concept discovery): forming categories ONLINE, with no labels and
          without being told how many kinds exist. Does it discover the right number and
          assign percepts correctly?

  TEST 4 (concepts change behavior — habituation): does inspection of a familiar kind
          fade over time? A baseline that cannot categorize should never habituate.

  TEST 5 (dishabituation — the infant novelty paradigm): a brand-new kind is revealed
          halfway through life. Does interest spike for the NOVEL kind while familiar
          kinds stay ignored? Only possible if concepts actually gate behavior.

Run:  python scripts/run_v2.py
"""

import os
import sys
import numpy as np
from sklearn.metrics import adjusted_rand_score

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from genesis.env.gridworld import GridWorld
from genesis.agent import Agent

STEPS = 8000
REVEAL_AT = STEPS // 2
SEED = 0


def run(mode):
    rng = np.random.default_rng(SEED)
    env = GridWorld(size=20, radius=1, seed=SEED)
    agent = Agent(env, rng, mode=mode)
    log = agent.live(STEPS, reveal_at=REVEAL_AT)
    log["novel_type"] = env.novel_type
    return log


def test3_discovery(log):
    print("=" * 64)
    print("TEST 3  —  internal concept discovery (online, no labels, K not given)")
    print("=" * 64)
    g = log["glances"]
    pre = [x for x in g if x["t"] < REVEAL_AT]
    cids_pre = {x["cid"] for x in pre}
    cids_all = {x["cid"] for x in g}
    types = np.array([x["type"] for x in g])
    cids = np.array([x["cid"] for x in g])
    ari = adjusted_rand_score(types, cids)
    print(f"  concepts before novel type revealed : {len(cids_pre)}  (3 kinds present)")
    print(f"  concepts after                      : {len(cids_all)}  (4 kinds present)")
    print(f"  concept vs true-kind agreement (ARI): {ari:.3f}")
    ok = len(cids_pre) == 3 and len(cids_all) == 4 and ari > 0.8
    print(f"  -> discovered the right kinds, unsupervised?  {'PASS' if ok else 'FAIL'}")


def test4_habituation(concept_log, baseline_log):
    print("=" * 64)
    print("TEST 4  —  concepts change behavior (habituation to familiar kinds)")
    print("=" * 64)
    for name, log in [("concept agent", concept_log), ("no-concept baseline", baseline_log)]:
        # inspection rate on the 3 base kinds, first vs second quarter (pre-reveal)
        g = [x for x in log["glances"] if x["type"] < log["novel_type"] and x["t"] < REVEAL_AT]
        if not g:
            print(f"  {name:20s}: no glances"); continue
        early = [x for x in g if x["t"] < REVEAL_AT * 0.5]
        late = [x for x in g if x["t"] >= REVEAL_AT * 0.5]
        er = np.mean([x["inspected"] for x in early]) if early else 0
        lr = np.mean([x["inspected"] for x in late]) if late else 0
        print(f"  {name:20s}: inspect rate  early={er:.0%}  late={lr:.0%}")
    cg = [x for x in concept_log["glances"] if x["type"] < concept_log["novel_type"] and x["t"] < REVEAL_AT]
    ce = np.mean([x["inspected"] for x in cg if x["t"] < REVEAL_AT * 0.5])
    cl = np.mean([x["inspected"] for x in cg if x["t"] >= REVEAL_AT * 0.5])
    print(f"  -> concept agent loses interest as kinds become familiar?  "
          f"{'PASS' if cl < 0.5 * ce else 'FAIL'}")


def test5_dishabituation(log):
    print("=" * 64)
    print("TEST 5  —  dishabituation (interest spikes for a NOVEL kind)")
    print("=" * 64)
    post = [x for x in log["glances"] if x["t"] >= REVEAL_AT]
    novel = [x for x in post if x["type"] == log["novel_type"]]
    familiar = [x for x in post if x["type"] < log["novel_type"]]
    if not novel:
        print("  agent never encountered the novel kind — increase STEPS."); return
    n_ins = np.mean([x["inspected"] for x in novel])
    f_ins = np.mean([x["inspected"] for x in familiar]) if familiar else 0.0
    print(f"  after reveal, inspection rate:")
    print(f"    novel kind    : {n_ins:.0%}  ({len(novel)} encounters)")
    print(f"    familiar kinds: {f_ins:.0%}  ({len(familiar)} encounters)")
    print(f"  -> renewed interest for the novel kind only?  "
          f"{'PASS' if n_ins > 2 * max(f_ins, 1e-9) else 'FAIL'}")


if __name__ == "__main__":
    concept = run("concept")
    baseline = run("no_concept")
    test3_discovery(concept)
    print()
    test4_habituation(concept, baseline)
    print()
    test5_dishabituation(concept)
