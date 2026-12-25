# Project Xylo — resume file

**If the user says "continue project xylo", start here.** Read this file, then `README.md`,
then `git log`-style check the code. This file is the single source of truth for context so
work can resume cold across sessions.

Project root: `~/xylo`  ·  Run env: `~/xylo/.venv`  ·  Deps: numpy, scikit-learn, matplotlib.

---

## What this project is (in one line)

A multi-year research program studying whether increasingly sophisticated cognition can
**emerge from experience** in a nearly-empty agent — NOT a chatbot, NOT a claim about
consciousness. Full framing and principles are in `README.md`.

## The two locked decisions (do not silently change these)

1. **Success = cognitive autonomy**, i.e. "can a coded agent think on its own — form its
   own concepts, direct its own attention?" Consciousness is explicitly NOT a goal or even
   a hypothesis to test (it has no operational measure).
2. **Prior budget = "perception only."** The agent is granted exactly one prior: the
   ability to turn raw input into a representation. Everything semantic (objects,
   categories, cause/effect, people, time, language, self) must be LEARNED, never
   hardcoded. No preloaded facts. (See `README.md` "the one commitment".)

## Method discipline (the thing that keeps this honest)

Every capability ships with a **falsification test against a baseline**, and only counts
if it beats the baseline. State limitations plainly. Never fake a result by hardcoding.
When a result looks too clean, poke it (noise sweeps, threshold sweeps) to check it's real.

## Where we are now

- **v0 (done):** curiosity + count-based world model in a 2D gridworld.
  - Self-directed attention: PASS (spends 9.5% of life on informative objects vs 5.8%
    chance). Note: curiosity covers LESS floor than random — fixation on novelty is the
    point, not floor coverage. Picking the wrong metric nearly hid this.
  - Self-generated categories (external clustering): PASS, ARI 1.0, degrades gracefully
    with noise. Run: `./.venv/bin/python scripts/run_v0.py`
- **v2 (done):** the CLOSED LOOP — agent forms concepts online (no labels, K not given)
  and USES them to gate behavior. Run: `./.venv/bin/python scripts/run_v2.py`
  - Test 3 concept discovery: PASS (3 kinds, then 4 when novel revealed, ARI 1.0).
  - Test 4 habituation: PASS — concept agent's inspection of familiar kinds fades 6%→0%;
    identical baseline with concepts OFF stays at 92%. THIS is the load-bearing result:
    same body, only difference is self-formed concepts, and that changes behavior.
  - Test 5 dishabituation: PASS — novel kind revealed mid-life draws renewed interest (4%)
    while familiar kinds stay ignored (0%). (Infant novelty-preference paradigm.)
- **v2.1 (done):** nonparametric concept former (`genesis/semantic/dp_concepts.py`,
  online Dirichlet-Process/CRP mixture) — the NUMBER of kinds is inferred, not tuned, and
  the sensory-noise scale is self-estimated. Run: `./.venv/bin/python scripts/run_v2_1.py`
  - Test 6 robust count: PASS (3→4 across alpha 0.01–1.0, sigma0 1–4; untuned).
  - Test 7 self-calibration: PASS (noise est 0.61 vs true 0.60). Tuned-threshold caveat
    RETIRED. `DPConceptFormer` is the default (concept_model="dp"); old threshold former
    kept for comparison (concept_model="threshold").
- **v3 (done):** FORESIGHT — concepts routed into prediction (`genesis/foresight/
  predictor.py`, `agent.live_foresight`). Objects look identical in the patch; outcomes are
  predictable only via the agent's own concept. Run: `./.venv/bin/python scripts/run_v3.py`
  - Test 8 concept-conditioned foresight: PASS — 100% from concepts vs 30% concept-blind.
  - Test 9 generalization: PASS — 100% on never-seen noisy instances (transfers, not memo).
  - Test 10 violation-of-expectation: PASS — surprise spikes when a kind's outcome secretly
    changes. FINDING: lifelong equal-weight memory DETECTS but adapts only partially (0.62);
    recency-weighting (decay=0.98) fully recovers (0.17). Real tension with "memory persists
    forever" — documented, not resolved. Predictor has a `decay` param for this.

- **v4 (done):** GOAL FORMATION — the agent decides what to go find out about and travels
  there. Run: `./.venv/bin/python scripts/run_v4.py`
  - What's granted is a DRIVE ("prefer what you understand least"), same as v0 curiosity but
    over its own concepts. What's generated is the GOAL: a concept it invented + a place
    from a map it drew by walking. Neither is in our code.
  - Test 11 pursuit: PASS — 100% of self-chosen destinations reached at optimal efficiency;
    identical goals with pursuit OFF reach 5%. Load-bearing result.
  - Test 12 self-generated content: PASS (4/5 seeds) — new kind revealed unannounced; 6 steps
    after stumbling on one it's deliberately going back (38% of next goals vs 12% random
    control), and the want FADES 40%→33% as it learns.
  - Test 13 need vs availability: PASS (4/5 seeds) — lopsided world (16 vs 2 instances);
    chooses the rare kind 0.69 vs 0.12 availability, 0.16 control. Had to be redesigned
    TWICE: with equal abundance, "samples what it needs" and "samples what's underfoot" are
    indistinguishable, so the first two versions measured nothing.
  - Tests 12 and 13 fail on the SAME seed (1) — the one where the agent mapped least of the
    world before settling into pursuit. An agent that stops walking early has little to
    choose between. v4.1 diagnoses and fixes exactly this.
  - FINDING (the cost): pursuit crowds out discovery. With the wanted kind reduced to 1
    instance in 400 cells the goal agent NEVER found it while aimless baselines did. Once its
    map is complete it judges wandering worthless and can't notice a remembered-empty cell is
    no longer empty. (FIXED in v4.1.)
  - FINDING (a fixed one, worth remembering): place satiation was first count-based
    (1/(1+visits)), which permanently used up the rare kind's 2 instances while the common
    kind's 16 always had a fresh one — the agent ate whatever was most abundant, the exact
    opposite of the drive (Test 13 caught it: ZERO rare encounters). Fix = recency-based
    satiation on a timescale derived from its own map size, no tuned constant.
  - Prior-budget note: v4 adds PATH INTEGRATION (tracks its own position by integrating its
    own motor commands, using the perceived patch to know when a move is blocked). Never
    told where it is; origin is wherever it started. Flagged in README, not buried.

- **v4.1 (done):** BELIEFS THAT CAN GO STALE. Every object MOVES at t=10000, unannounced;
  what it knows about kinds stays true, only WHERE is now wrong. Run:
  `./.venv/bin/python scripts/run_v4_1.py`
  - Two halves, both estimated from its own experience, no tuned constants. (1) Every return
    to a familiar cell tests what it believed → it estimates the world's change rate
    (Laplace-smoothed) → a belief's backing decays with time away → when P(no longer as I
    remember) is high enough, going to CHECK outbids going to collect. (2) The EDGE of the
    map is a destination: a visited cell with an unvisited neighbour is a boundary it can
    travel to on purpose.
  - Half (2) exists because half (1) alone FAILED, and instructively: a belief can only go
    stale if the agent HOLDS it, and the v4 agent stopped walking long before it had been
    everywhere. Aimless exploration is what goal-pursuit crowds out; making finding-out
    something it can INTEND is the fix.
  - Test 14 finds out about the change: PASS (50 of its own beliefs caught wrong vs 13).
  - Test 15 true map: PASS (400/400 cells known-and-correct vs 222).
  - Test 16 re-locate everything after the world moves: PASS (24/24 objects vs 9/24).
  - v4's debt CLOSED: the rare kind v4 could never find is now found and then deliberately
    sampled 59x in 4000 steps (wanderer that stumbles on it: 5). Holds on all 5 seeds.
  - KEPT A WRONG PREDICTION IN THE TEST: "a stale belief makes it chase ghosts" — false.
    Both agents ~100%; acting on a stale belief CORRECTS it (one wasted trip, not a habit).
    The cost of never checking is what it never gets to do, not what it does.
  - A METRIC THAT SCORED THE WORSE AGENT HIGHER: on 4/5 seeds the v4 agent catches its 10th
    discrepancy SOONER — small re-trodden patch = its own stale beliefs dense underfoot.
    Noticing fast ≠ finding out what happened. Test 14 now measures total, not speed.
  - BOOTSTRAP BUG worth remembering: discovery rate was `n_concepts/n_cells` = exactly 0
    before ever standing on an object → edge never worth visiting → on 3/5 seeds the agent
    DEADLOCKED in the first 2 cells of its life, having correctly concluded from no evidence
    that there was no point looking. Fix: Laplace `(n+1)/(cells+1)`. This "allow for what you
    haven't seen" prior now appears in 3 places — likely a principle, not 3 patches.
  - NOTE: this change also shifted v4's numbers slightly (explore_bid uses the same rate).
    v4 still passes; its Tests 12/13 now fail on seed 1 (the seed where the agent mapped
    least before settling into pursuit) instead of seed 2. Re-verified, docs updated.

- **v5 (done, PARTIALLY — read the failure):** HOW LONG SHOULD A BELIEF LAST. Ported the
  v4.1 idea to v3's outcome beliefs, killing the hand-set `decay`. Run:
  `./.venv/bin/python scripts/run_v5.py`  (2 PASS, 1 deliberate FAIL)
  - Two arms kept side by side, because which is right IS the finding:
    naive  = volatility is how often I'm wrong;
    excess = volatility is how much MORE wrong than my own model says I should be.
    decay(kind) = 1 - volatility(kind), so memory horizon 1/(1-decay) is set per kind.
  - Test 17 revise a changed rule: PASS — self-estimated recovers to 0.00 surprise vs 0.17
    for hand-tuned 0.98 and 0.62 for lifelong. The constant is gone, nothing lost.
  - Test 18 stable-but-lying world (60% noise): PASS — NAIVE collapses to a 2-observation
    memory and 33.8%; excess holds 51.4% vs a 53.7% ceiling. 'I am wrong a lot' and 'the
    world changed' are not the same sentence.
  - Test 19 worlds wanting OPPOSITE memories (heavy noise vs fast change): **FAIL, kept.**
    No fixed constant is near-best everywhere (lifelong wins noisy, 32% under fast change;
    decay=0.90 the reverse) — but neither is v5. Under heavy noise it sits at 33.4% where
    lifelong gets 39.6%. DIAGNOSIS: it reads "how often should I be wrong" off its OWN
    table, which the mechanism has already shortened, so a confident-looking short memory
    makes plain noise look like excess error and keeps it short. Using an undecayed tally
    instead just moves the failure (a fast-changing world's mush then looks like noise).
  - REMAINING CONSTANT, disclosed not hidden: TAU (how fast it tracks its own error rate).
    Swept 50x: stable column peaks at 0.05-0.1 and falls after; changing column keeps
    rising. Chose 0.1 on the stable column alone. v5 swaps a constant about the WORLD for
    one about the AGENT — progress, but NOT constant-free. Say this plainly.

## Recommended next step (v6): INFER NOISE AND CHANGE TOGETHER

v5 proves the negative: estimating one while assuming the other away does not work, in
either direction. The fix is joint inference — Bayesian change-point detection with a
self-estimated hazard rate (Adams & MacKay 2007), or a hierarchical volatility model
(Behrens et al. 2007). v5 Test 19 is a ready-made falsification test: the target is ONE
agent near-best in all four columns (heavy noise / mild noise / changes-1000 / changes-250).
After that: neural world model (v7), then 3D embodiment + language (v8).

## Remaining honest limitations (scope, not propped-up results)

- Gaussian appearance + discrete outcomes are simpler than real perception/dynamics.
- World model is a transparent count table, not neural (fine for now; swap in v6).
- Belief-revision: hand-set `decay` is GONE (v5), but choosing a memory length WELL is
  unsolved — noise vs change cannot be separated by estimating one and assuming the other
  away (v5 Test 19, both arms fail in opposite regimes). Most load-bearing open problem.
- TAU (v5) is a remaining structural constant with a real trade-off — weaker than the
  answer-agnostic robustness v2.1 established for alpha.
- The v4.1 world changes once, on a schedule we chose. An agent that estimates a change RATE
  should face a continuously-changing world, and a never-changing one.
- Planning is one step deep (descend remembered distance); obstacle-free grid makes that
  optimal, so nothing tests path SEARCH, and no goal decomposes into sub-goals.
- No language or self-model yet.

## Module map (each independently replaceable)

```
genesis/env/gridworld.py         the world; objects look identical in the patch, kind is
                                 only in the noisy appearance channel; novel type dormant
                                 until reveal_novel()
genesis/perception/encoder.py    the ONE granted prior (turns patch into key/latent)
genesis/world_model/count_model.py   learned-from-experience predictor + novelty
genesis/semantic/concepts.py     online, label-free concept former (the v2 closed loop)
genesis/motivation/curiosity.py  intrinsic drive (novelty-seeking) + random baseline
genesis/memory/episodic.py       append-only lifelong memory (dumps to results/*.jsonl)
genesis/foresight/predictor.py   v3: outcome prediction keyed on concepts (decay param)
                                 v5: adaptive='naive'|'excess' self-set memory horizon
genesis/spatial/self_location.py v4: where-am-I from its own motor commands (path integration)
genesis/spatial/place_memory.py  v4: cognitive map, cell -> its own concept + recency
genesis/goals/planner.py         v4: epistemic value -> goal selection -> pursuit
                                 v4.1: also stale-belief checks + edge-of-map trips
genesis/agent.py                 wires it together
                                 live()          modes: random/curiosity/concept/no_concept
                                 live_foresight() v3
                                 live_goals()     v4 modes: goal/no_pursuit/random_goal/
                                                  reactive, + v4.1 'revise'
scripts/run_v0.py                attention + category tests
scripts/run_v2.py                closed-loop concept formation + use tests
scripts/run_v2_1.py              nonparametric concept count + self-calibrated noise
scripts/run_v3.py                foresight, generalization, violation-of-expectation
scripts/run_v4.py                goal formation: pursuit, self-generated content, need vs
                                 availability, and what goals cost
scripts/run_v4_1.py              beliefs that go stale; world moves mid-life
scripts/run_v5.py                how long a belief should last (2 PASS, 1 honest FAIL)
```

## How to run

```bash
cd ~/xylo
./.venv/bin/python scripts/run_v0.py
./.venv/bin/python scripts/run_v2.py
./.venv/bin/python scripts/run_v2_1.py
./.venv/bin/python scripts/run_v3.py
./.venv/bin/python scripts/run_v4.py
./.venv/bin/python scripts/run_v4_1.py
./.venv/bin/python scripts/run_v5.py
```
