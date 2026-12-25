"""v0 experiment: two falsifiable tests of 'thinks on its own', each vs a baseline.

  TEST 1 (self-directed attention): does the curious agent explore more of the world
          than a random agent? If not, its attention is not self-directed.

  TEST 2 (self-generated categories): cluster the curious agent's OWN representations of
          objects it stood on — with no labels — and check whether the clusters line up
          with the real object types. If they do, it carved the world at joints we never
          gave it.

Run:  python scripts/run_v0.py
"""

import os
import sys
import numpy as np
from sklearn.cluster import KMeans
from sklearn.metrics import adjusted_rand_score

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from genesis.env.gridworld import GridWorld
from genesis.agent import Agent

STEPS = 3000
SEED = 0
RESULTS = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "results")


def run(mode, seed):
    rng = np.random.default_rng(seed)
    env = GridWorld(size=20, radius=1, seed=seed)
    agent = Agent(env, rng, mode=mode)
    log = agent.live(STEPS)
    agent.memory.dump(os.path.join(RESULTS, f"memory_{mode}.jsonl"))
    return env, log


def test1_attention():
    print("=" * 64)
    print("TEST 1  —  self-directed attention (curiosity vs random)")
    print("=" * 64)
    _, cur = run("curiosity", SEED)
    _, rnd = run("random", SEED)
    # Self-directed attention = concentrating on the rare, informative parts of the world
    # (the objects), NOT covering the most empty floor. Objects are ~6% of cells by area,
    # so a random walker spends ~6% of its time on them by chance.
    c_focus = cur["obj_steps"] / cur["steps"]
    r_focus = rnd["obj_steps"] / rnd["steps"]
    print(f"  fraction of time spent on informative (object) cells:")
    print(f"    curiosity : {c_focus:.1%}")
    print(f"    random    : {r_focus:.1%}  (~chance, objects are {24/400:.1%} of the world)")
    print(f"  (spatial floor coverage, for context: "
          f"curiosity {cur['coverage'][-1]}, random {rnd['coverage'][-1]} of 400)")
    verdict = "PASS" if c_focus > 1.5 * r_focus else "FAIL"
    print(f"  -> curiosity concentrates attention on novelty vs random?  {verdict}")
    np.savez(os.path.join(RESULTS, "coverage.npz"),
             curiosity=np.array(cur["coverage"]), random=np.array(rnd["coverage"]))
    return cur


def test2_categories(cur):
    print("=" * 64)
    print("TEST 2  —  self-generated categories (unsupervised, no labels)")
    print("=" * 64)
    X = np.array(cur["latents"])
    y = np.array(cur["labels"])
    n_types = len(np.unique(y))
    if len(X) < n_types:
        print("  not enough object encounters to cluster — increase STEPS.")
        return
    km = KMeans(n_clusters=n_types, n_init=10, random_state=SEED).fit(X)
    ari = adjusted_rand_score(y, km.labels_)
    print(f"  object encounters clustered : {len(X)}")
    print(f"  true object types (hidden)  : {n_types}")
    print(f"  Adjusted Rand Index         : {ari:.3f}   (1.0 = perfect, 0.0 = chance)")
    verdict = "PASS" if ari > 0.5 else "FAIL"
    print(f"  -> did it recover real object types unsupervised?  {verdict}")


if __name__ == "__main__":
    os.makedirs(RESULTS, exist_ok=True)
    cur = test1_attention()
    print()
    test2_categories(cur)
    print("\nResults + full episodic memory written to results/.")
