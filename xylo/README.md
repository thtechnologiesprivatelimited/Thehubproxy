# Project Genesis — v0

A long-term research program asking one falsifiable question:

> **Can increasingly sophisticated cognition emerge from continuous interaction with an environment — without hardcoding what the world contains?**

Not a chatbot. Not an assistant. Not a claim about consciousness. A measurable study of
whether a nearly-empty agent can, through experience alone, start to **direct its own
attention** and **form its own concepts**.

## The one commitment that shapes everything

Per the project decision, the agent is granted exactly **one** prior: *perception*
(the ability to turn raw input into a stable representation). Everything semantic —
objects, categories, cause/effect, people, time, language, self — must be **learned from
experience, never hardcoded**. This mirrors real development: a human infant is not a
blank slate (it has core perceptual and reward machinery), but it has *no concepts*. The
research question is what can be built from that starting point.

> Why not zero priors? Because zero-prior learning is not currently achievable — an
> infant isn't a blank slate either. The honest target is the *minimal* prior set. See
> Lake, Ullman, Tenenbaum & Gershman (2017), "Building Machines That Learn and Think
> Like People."

## v0 architecture

Each module is independently replaceable (Engineering Principle: modularity).

```
   SIMULATED ROOM (2D grid, a few object types)      genesis/env/gridworld.py
        │ raw egocentric percept
        ▼
   PERCEPTION  ── the ONE granted prior              genesis/perception/encoder.py
        │ representation (no labels attached)
        ▼
   WORLD MODEL ── learned from experience            genesis/world_model/count_model.py
        │ prediction error / novelty
        ▼
   SEMANTIC MEMORY ── forms concepts online, no      genesis/semantic/concepts.py
        │            labels; feeds them back to behavior
        ▼
   INTRINSIC MOTIVATION ── the agent's own drive     genesis/motivation/curiosity.py
        │ chosen action
        ▼
   EPISODIC MEMORY ── append-only, persists forever  genesis/memory/episodic.py
```

Wired together in `genesis/agent.py`. The agent is almost empty at birth: it can perceive
and it has the machinery to learn and to be curious. It knows no objects, no categories,
no facts.

## v0 results (`python scripts/run_v0.py`)

Two falsifiable tests, each against a random-action baseline. Both currently **PASS**.

**Test 1 — Self-directed attention.** Does curiosity concentrate on the *informative*
parts of the world? Objects are ~6% of cells, so a random walker touches them ~6% of the
time by chance. The curious agent spends **9.5%** of its life on them — ~64% above chance
— with no instruction to seek objects. It directs its own attention.

> Note the honest subtlety: curiosity covers *less* empty floor than random (243 vs 367
> of 400 cells). That is not a bug — naive novelty-seeking *fixates* on rare, distinctive
> stimuli. "Self-directed attention" means concentrating on novelty, not maximizing floor
> coverage. Picking the wrong metric (floor coverage) would have made this look like a
> failure; it isn't.

**Test 2 — Self-generated categories.** Cluster the agent's own *noisy* percepts of
objects, with no labels. Object appearance is a fixed prototype plus fresh noise every
glance, so forming a category means finding the invariant behind the noise. Recovery of
the 3 true (hidden) types, by Adjusted Rand Index:

| appearance noise (signal scale = 1.5) | ARI |
|---|---|
| 0.6 | 1.00 |
| 1.0 | 0.93 |
| 1.5 (noise = signal) | 0.67 |
| 2.0 | 0.42 |
| 3.0 | 0.28 (≈ chance) |

Graceful degradation confirms it is genuinely extracting invariants, not exploiting
trivially separable inputs.

## v2 results — the closed loop (`python scripts/run_v2.py`)

v0 found categories with an *external* script the agent couldn't use. v2 closes the loop:
the agent forms concepts **itself, online, with no labels and without being told how many
kinds exist**, and **uses** them to decide its own behavior. Objects now look identical in
the patch ("something is here"); kind is recoverable only from the noisy appearance
channel, so the agent must categorize to tell things apart. It inspects a thing while that
thing's concept still feels novel, and moves on once the concept is familiar. Grounded in
the infant habituation paradigm.

| Test | Result |
|---|---|
| **3 — Internal concept discovery** | Discovers exactly 3 kinds (then 4 when a novel kind appears), ARI 1.0 vs the hidden truth. **PASS** (originally threshold-tuned; made principled in v2.1 below). |
| **4 — Concepts change behavior (habituation)** | Concept agent's inspection of familiar kinds fades 6% → 0%. An identical-bodied baseline that *can't* categorize stays at 92% throughout — it never habituates. **PASS** |
| **5 — Dishabituation** | When a brand-new kind is revealed mid-life, interest returns for the novel kind (4%) while familiar kinds stay ignored (0%). **PASS** |

Test 4 is the load-bearing one: same agent body, the *only* difference is whether it has
self-formed concepts, and that difference alone changes what it does. That is a concept
being *used*, not just detected.

## v2.1 results — inferring the number of kinds (`python scripts/run_v2_1.py`)

v2 had one honest weakness: "discovers exactly 3" relied on a discrimination threshold we
set to 4.0 *knowing* the answer was 3. v2.1 removes that. The concept former is now an
online **Dirichlet-Process (Chinese-Restaurant-Process) mixture** (`genesis/semantic/
dp_concepts.py`): a percept joins an existing concept with weight `n_k · Gaussian(x|meanₖ)`
or starts a new one with weight `alpha · Gaussian(x|prior)`. The number of kinds falls out
of that competition — it is never specified — and the sensory-noise scale is **estimated
online** rather than set.

| Test | Result |
|---|---|
| **6 — Robust count inference** | Correct kind-count (3, then 4 after the novel kind) across `alpha` from 0.01 to 1.0 — a 100× range, no value tuned to the answer. Also robust to the base-measure prior `sigma0` from 1→4. **PASS** |
| **7 — Self-calibrated perception** | The agent recovers its own hidden sensory-noise scale from experience: estimate **0.61** vs true **0.60**, never told. **PASS** |

What remains are two *mild, answer-agnostic* priors (concentration `alpha`, base spread
`sigma0`), with a sensible failure boundary (very large `sigma0` → everything collapses to
one kind, because the prior then says kinds can be arbitrarily spread out). That is a
disclosed, principled dependence — not a number tuned to match the truth. The v2 caveat is
retired.

## v3 results — foresight (`python scripts/run_v3.py`)

The leap from reacting to **anticipating**. Each object kind now produces a distinct
outcome when experienced, via a mapping the agent is never told. Objects look identical in
the patch, so the outcome is predictable *only* through the agent's own concept of the
thing — concepts are routed into prediction (`genesis/foresight/predictor.py`).

| Test | Result |
|---|---|
| **8 — Concept-conditioned foresight** | Predicting from its own concepts: **100%**. A concept-blind baseline that can't tell kinds apart: **30%** (≈ chance). Concepts give it foresight it otherwise cannot have. **PASS** |
| **9 — Generalization** | Every glance is a fresh noisy percept it has never seen; accuracy still climbs to **100%** — it transfers the rule to unseen instances rather than memorizing. **PASS** |
| **10 — Violation of expectation** | A kind's outcome is secretly changed mid-life. Surprise for that kind spikes (0.00 → 0.94) — it *notices* the world broke its expectation. **PASS** |

**Honest finding from Test 10 (a real tension, not a failure).** Detecting the violation
is free, but *revising* the belief is not. With lifelong equal-weighted memory (decay=1.0),
the old expectation lingers — surprise only falls back to 0.62, because years of old
evidence outvote the new. Add mild forgetting (decay=0.98) and it recovers fully (0.17).
So belief-revision needs *forgetting*, which is in direct tension with the project's
"memory persists forever" principle. That tension is now documented and demonstrated rather
than assumed away; resolving it well (what to keep vs. let fade) is real future work.

## v4 results — goal formation (`python scripts/run_v4.py`)

Through v3 the agent is still fundamentally passive: it learns about whatever it happens to
walk over. v4 asks whether it starts *deciding what to go find out about* and holds that
intention long enough to get there.

**What is granted vs. what is generated.** We grant a *drive* — "prefer what you understand
least" — exactly as v0 granted curiosity, just one level up: over the agent's own concepts
rather than over raw states. We do **not** grant a goal. The thing wanted is a concept the
agent invented; the destination is a place from a map it drew by walking. Neither appears
anywhere in the code. Two new modules support this: a self-location sense
(`genesis/spatial/self_location.py`) and a place memory (`genesis/spatial/place_memory.py`),
with goal selection in `genesis/goals/planner.py`.

| Test | Result |
|---|---|
| **11 — Is there pursuit?** | The same self-formed goals, with pursuit switched off. Pursuing: **100%** of self-chosen destinations reached, at **optimal** path efficiency. Ignoring them: **5%**. Intention changes where it ends up. **PASS**, every seed |
| **12 — Is the content self-generated?** | A 4th kind is revealed mid-life, unannounced. It stumbles on one, files it under a concept of its own, and **6 steps later** is deliberately going back for more — **38%** of its next goals aim at the new kind vs **12%** for an identical agent with randomly chosen destinations. The want then **fades** (40% → 33%) as it learns. **PASS** (4 of 5 seeds) |
| **13 — Need or availability?** | In a lopsided world (16 instances of one kind, 2 of another), anything that merely moves meets them 8:1. The agent *chooses* the rare kind at **0.69** vs **0.12** availability and **0.16** for the random-destination control. **PASS** (4 of 5 seeds) |

Test 11 is the load-bearing one, and Test 13 is the one that had to be redesigned twice
before it could discriminate: with equal abundance, an agent that samples what it *needs*
and one that samples what is *underfoot* look identical, so the first two versions of the
test were measuring nothing.

**The realized diet is only partly flattened** (0.29 vs 0.12 availability) even though the
*choices* are strongly flattened (0.69). Crossing a world littered with the common kind
means stepping on it whether you meant to or not. Intent shows up in where it goes, and
survives into experience only to the extent the journey doesn't drown it out.

Tests 12 and 13 each fail on 1 of 5 seeds, and it is the same seed: the one where the agent
mapped least of the world before settling into pursuit. An agent that stops walking early
has little to choose between. That is the disease v4.1 diagnoses.

### What goals cost (reported because a capability only ever shown winning isn't understood)

- **When the wanted thing is plentiful, choosing well buys almost nothing.** The goal agent
  meets the new kind ~2× as often as a wanderer (195 vs 87) — but the random-destination
  control, which travels just as much and chooses badly, gets 187. Nearly all of the gain
  comes from crossing the world on purpose at all, and hardly any from *where* it went.
- **Pursuit crowds out discovery.** With the new kind reduced to a single instance in 400
  cells, the goal-driven agent **never found it**, while the aimless baselines did. On 1 of
  5 seeds this happens in the Test 13 world too, leaving nothing to want and the test
  unrunnable. Once its map is complete the agent judges wandering worthless and stops, so
  it never notices that a cell it remembers as empty no longer is.

**That failure is the same one v3 found, in a new place.** There it was "this kind does X";
here it is "that place is empty". Both are beliefs held for life with no way to go stale,
and both block revision. One instance of it *was* fixed here, and the fix is instructive:
place satiation started out count-based (`1/(1+visits)`), which permanently used up the
rare kind's two instances while the common kind's sixteen always had a fresh one going —
the agent ended up eating whatever was most abundant, the exact opposite of seeking what it
lacks (Test 13 caught it: **zero** encounters with the rare kind). Making satiation
recency-based, on a timescale the agent derives from its own map size rather than a tuned
constant, fixed it. The rest is v4.1.

## v4.1 results — beliefs that can go stale (`python scripts/run_v4_1.py`)

Halfway through life, **every object moves**. Nothing announces it. What the agent knows
about *kinds* stays true; only *where things are* is now wrong — which separates the two in
a way the v3 setup could not.

The fix has two halves, and both are estimated from the agent's own experience rather than
set by us. First, every return to a familiar cell is a test of what it believed, so the
agent can estimate how churny the world is (Laplace-smoothed, so an agent that has never
caught the world moving still allows that it might). A belief's backing then decays with
time away, and when P(this is no longer what I remember) gets high enough, going to *check*
outbids going to collect. Wanting to find out you are wrong is the same epistemic drive,
pointed at the map instead of at the kinds.

That alone was not enough, and how it failed was the useful part: **a belief can only go
stale if the agent holds it**, and the v4 agent had stopped walking long before it had been
everywhere — so the places it most needed to check were ones it had no beliefs about at
all. The second half: the **edge** of the map is a destination too. A visited cell with an
unvisited neighbour is a boundary the agent can locate and travel to on purpose. v4's
exploration was aimless, which is exactly why goal-pursuit crowded it out; making
finding-out something it can *intend* is what fixes that.

| Test | Result |
|---|---|
| **14 — How much does it find out?** | **50** of its own beliefs caught wrong after the move vs **13** for the v4 agent. **PASS** |
| **15 — Does it end up with a true map?** | **400 of 400** cells known and correct, vs **222** for v4. **PASS** |
| **16 — Can it find its things again?** | **24 of 24** objects re-located after the world rearranged, vs **9 of 24**. **PASS** |
| **Closing v4's debt** | The rare kind v4 could *never* find: now found, and then deliberately sampled **59** times in the next 4000 steps (a wanderer that stumbles on it gets 5). **PASS**, and on all 5 seeds |

Two results here are worth more than the checkmarks:

**A prediction that was wrong, kept in the test.** Test 16 began as "a stale belief makes it
chase ghosts, travelling to places where the thing no longer is". Both agents score ~100% on
that — acting on a stale belief *corrects* it, so it costs one wasted trip, not a habit. The
cost of never checking is not what the agent does; it is what it never gets to do.

**A metric that would have scored the worse agent higher.** On 4 of 5 seeds the *v4* agent
catches its 10th discrepancy sooner. It lives in a small patch it re-treads constantly, so
its own stale beliefs are dense on the ground and it trips over some immediately — while
only ever learning about the corner of the world it already lived in. Noticing quickly and
finding out what happened are different things, and "time to notice" measures the first.

**A bootstrap bug worth recording.** The discovery rate was first written as
`n_concepts / n_cells`, which is exactly 0 before the agent has ever stood on an object — so
the edge of the map was never worth visiting, and on 3 of 5 seeds the agent deadlocked in
the **first two cells of its life**, having correctly concluded from no evidence that there
was no point looking. Laplace-smoothing it (`(n+1)/(cells+1)`) is what gets a newborn out of
the corner it was born in. The same "allow for what you haven't seen" prior now appears in
three places, which is a hint it is a principle rather than three patches.

## v5 results — how long should a belief last? (`python scripts/run_v5.py`)

v3 left a tuned constant in the predictor: lifelong memory notices a rule change but barely
revises, and `decay=0.98` fixes it — but 0.98 was *our* number, picked because it worked.
That is exactly what v2.1 retired for concept counts. v4.1 removed the same kind of constant
for the map by letting the agent estimate its world's churn, so v5 ports that idea back to
beliefs about outcomes. Two versions are kept side by side, because which one is right turns
out to be the finding:

    naive:  volatility = how often I am wrong
    excess: volatility = how much MORE wrong than my own model says I should be
    decay(kind) = 1 - volatility(kind)      ->  memory horizon 1/(1-decay), set per kind

| Test | Result |
|---|---|
| **17 — Revising a changed rule** | Self-estimated surprise recovers to **0.00** after a mid-life rule change; hand-tuned 0.98 gets 0.17; lifelong stays stuck at **0.62**. The constant is gone and nothing was lost. **PASS** |
| **18 — A stable world that lies** | With outcomes unreliable 60% of the time there is nothing to revise, so forgetting can only hurt. The **naive** form concludes everything is in flux, shrinks its memory to ~2 observations and drops to **33.8%**; the excess form holds **51.4%** against a 53.7% ceiling. **PASS** |
| **19 — Worlds that want opposite memories** | Heavy noise needs a long memory, fast change needs a short one. Can one agent be near-best in both? **FAIL** |

**Test 19 is the real content, so here is the table rather than a verdict:**

| | heavy noise, stable | mild noise, stable | changes/1000 | changes/250 |
|---|---|---|---|---|
| lifelong (1.00) | **39.6%** | **53.7%** | 56.1% | 32.0% |
| hand-tuned (0.98) | **39.6%** | **53.7%** | 74.0% | 59.4% |
| short (0.90) | 33.8% | 52.3% | **93.2%** | 82.2% |
| self-est. naive | 27.9% | 33.8% | 92.0% | **86.5%** |
| self-est. v5 (excess) | 33.4% | 53.5% | 90.0% | 79.1% |

No fixed constant is near-best everywhere — lifelong wins the noisy worlds and collapses to
32% under fast change, `decay=0.90` does the reverse. *That* much of the original claim
survives. But the v5 agent does not find the right memory either: under heavy noise it
settles near a short memory (33.4%) where a lifelong tally gets 39.6%. The reason is a
feedback trap — it reads "how often should I be wrong" off its **own** table, which the
mechanism has already been shortening, so a confident-looking short memory makes ordinary
noise register as excess error and keeps it short. Computing that noise floor from an
undecayed tally instead just moves the failure: a fast-changing world's mush of outcomes
then looks like heavy noise.

**What v5 actually delivers** is the first two rows: the hand-set memory length is gone, and
the obvious way of removing it is shown to be a trap. Choosing a memory well requires
inferring the noise level and the rate of change *together*. Estimating one while assuming
the other away — which both arms here do — is precisely the thing that does not work.

**And one constant remains, disclosed rather than described as absent.** `TAU`, how fast the
agent tracks its own error rate, is swept over 50×: the stable-world column peaks around
0.05–0.1 and falls away after (46% at 0.5), while changing worlds keep improving as it
rises. A real trade-off with an interior optimum, so 0.1 was chosen — on the stable column
alone. Honestly: v5 replaces a constant about the **world** (how fast it changes) with one
about the **agent** (how fast it can measure itself). That is progress, and it is not the
same as constant-free.

## What the project does NOT show yet (stated plainly, per "no fake intelligence")

- No language or self-model yet. Those are later modules.
- The world model is a transparent count-based table, not a neural latent-dynamics model.
- The gridworld is tiny and static apart from the one scripted reveal.
- Concept-count inference now depends only on mild, answer-agnostic priors (v2.1), but the
  Gaussian appearance model is still simpler than real perception.
- Outcomes are discrete symbols and perception is a clean Gaussian — both simpler than
  reality; the world model is still a transparent count table, not neural.
- Belief-revision: the hand-set `decay` is gone (v5), but choosing a memory length WELL is
  unsolved. Noise and change cannot be told apart by estimating one and assuming the other
  away, which is what v5 does; both of its arms fail in opposite regimes (v5 Test 19). This
  is the most load-bearing open problem in the project.
- `TAU` (v5) is a remaining structural constant with a demonstrated trade-off — weaker than
  the answer-agnostic robustness v2.1 established for `alpha`.
- The v4.1 world changes only once, on a schedule we chose. v5 adds continuously-changing
  worlds for outcome beliefs, but the spatial map has not been tested that way.
- Goals exist (v4) but planning is one step deep: descend the remembered distance to the
  target. In an obstacle-free grid that is already optimal, so nothing here tests path
  *search*, and no goal is composed of sub-goals.
- v4 adds one prior beyond "perception only": **path integration** — the agent tracks its
  own position by integrating the motor commands it issued, checking the perceived patch to
  know when a move is blocked. It is never told where it is, and the frame's origin is
  wherever it happened to start. This is a sense of one's own body in motion rather than a
  fact about the world, but it is an addition to the budget and is flagged, not buried.

## Roadmap

- **v0 (done):** curiosity + count-based world model; attention & category tests pass.
- **v2 (done):** online semantic memory; the agent forms concepts itself and uses them to
  gate behavior — habituation & dishabituation reproduced. (Closed the loop from
  perception → concept → action.)
- **v2.1 (done):** nonparametric (DP/CRP) concept former — the *number* of kinds is
  inferred (robust across a 100× range of alpha) and the sensory-noise scale is self-
  estimated. The tuned-threshold caveat is retired.
- **v3 (done):** concepts routed into *prediction* — foresight, generalization to unseen
  instances, and violation-of-expectation detection; surfaced the memory/adaptation tension.
- **v4 (done):** goal formation — the agent selects what it least understands, travels to a
  place from its own map, and gets there; the want fades as it learns. Also surfaced what
  goals cost: pursuit crowds out discovery.
- **v4.1 (done):** beliefs that can go stale. Objects all move mid-life; the agent notices,
  repairs its whole map, re-locates every object, and recovers the exploration that
  goal-pursuit had crowded out — because checking a belief and reaching the edge of the map
  became things it can *want*.
- **v5 (done, partially):** the hand-set `decay` is retired and the naive replacement shown
  to be a trap — but no arm is near-best across regimes that want opposite memories.
- **v6 (recommended next):** infer noise and change TOGETHER instead of one at a time —
  Bayesian change-point detection with a self-estimated hazard rate (Adams & MacKay), or a
  hierarchical volatility model (Behrens et al. 2007). v5 Test 19 is the ready-made
  falsification test: the target is one agent near-best in all four columns.
- **v7:** swap the count-based world model for a neural latent-dynamics model (Dreamer /
  World-Models: Ha & Schmidhuber; Hafner et al.) behind the same interface.
- **v8:** 3D embodied room (MiniWorld → AI2-THOR / Habitat); minimal language grounding.

Every milestone ships with its own falsification test and a baseline to beat. The failure
mode we are guarding against is not the wrong architecture — it is an impressive-looking
system where we can't tell whether anything emerged or we just engineered the appearance.

## Run it

```bash
python3 -m venv .venv && ./.venv/bin/pip install -r requirements.txt
./.venv/bin/python scripts/run_v0.py    # attention + category tests
./.venv/bin/python scripts/run_v2.py    # closed loop: concept formation + use
./.venv/bin/python scripts/run_v2_1.py  # nonparametric: infers the number of kinds
./.venv/bin/python scripts/run_v3.py    # foresight: concepts -> prediction
./.venv/bin/python scripts/run_v4.py    # goal formation: pursuing what it least understands
./.venv/bin/python scripts/run_v4_1.py  # beliefs that can go stale, in a world that moves
./.venv/bin/python scripts/run_v5.py    # how long should a belief last? (2 pass, 1 honest fail)
```

Full episodic memory of each run is written to `results/memory_*.jsonl`.
