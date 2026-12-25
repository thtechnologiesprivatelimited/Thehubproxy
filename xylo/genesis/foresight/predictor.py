"""Foresight (v3) — anticipating an outcome before it happens.

A minimal outcome predictor: given a key describing the situation, learn a distribution
over what happens next. The SAME predictor is used two ways in the experiment, and the
comparison is the whole point:

  * concept-conditioned: key = the agent's OWN concept of the object. Because a concept
    generalises across noisy instances and across every instance of a kind, one experience
    lets it predict all future members of that kind — including instances it has never
    seen. This is foresight built on self-formed categories.

  * concept-blind: key = the discrete patch, in which every object looks identical
    ("something is here"). This predictor CANNOT tell kinds apart, so the best it can do
    is guess the overall most common outcome. It is the baseline foresight must beat.

Surprise (prediction error) is 1 - P(actual). A spike in surprise when a kind's outcome
suddenly changes is violation-of-expectation / contradiction detection.
"""

from collections import defaultdict, Counter


class OutcomePredictor:
    """decay < 1 gives recency-weighting: each time a situation is seen, its older evidence
    fades a little, so a stale expectation can be overwritten when the world changes. decay
    == 1 keeps all history equally (lifelong, but slow to revise beliefs). The contrast
    between the two is a real tension in the project — see run_v3.py Test 10.

    adaptive (v5) removes the choice, and the hand-set constant with it. Every observation
    is a test of what the agent currently expects, so it can watch how often this situation
    betrays it and set its own memory horizon, 1/(1-decay), accordingly.

    adaptive='naive' is the obvious version, and it is WRONG in a way worth keeping around:

        volatility = how often I am wrong        ->  decay = 1 - volatility

    It handles a rule that changes (run_v5 Test 17, recovering better than the hand-tuned
    constant). But it cannot tell an unreliable world from a changed one — both just make it
    wrong — so in a world that lies 60% of the time it concludes everything is in flux,
    shrinks its memory to about TWO observations, and chases noise (Test 18: 34% vs 54%).

    adaptive='excess' is the fix, and the agent already has what it needs: its own model
    says how often it OUGHT to be wrong. If the modal outcome only happens 55% of the time,
    then being wrong 45% of the time is not news — it is the noise it already believes in.
    Only error IN EXCESS of that means the world is no longer what it thought:

        volatility = max(0, recent error rate - (1 - P(modal outcome)))

    A merely noisy world produces no excess, so memory stays long and evidence accumulates.
    A changed world produces a lot, so memory shortens until the belief has been replaced,
    then lengthens again.

    Where this still FAILS, plainly (run_v5 Test 19): P(modal outcome) is read off the
    agent's own table, which the mechanism has itself been shortening — so once memory is
    short the distribution looks confident, a low expected-error makes ordinary noise look
    like excess, and the memory is kept short. Under heavy noise it settles at roughly a
    ten-observation memory and predicts worse than a lifelong tally (33% vs 40%). Computing
    the noise floor from an undecayed tally instead swaps the failure to the other end (a
    fast-changing world's mush of outcomes then looks like heavy noise). Telling noise from
    change requires inferring BOTH at once — a hazard rate and a noise level jointly — which
    is what change-point / hierarchical-volatility models do and this does not.

    One structural constant also remains: TAU, how fast the error rate is tracked. It is a
    property of the observer rather than of the world, which is why one value covers regimes
    that no single `decay` covers — but run_v5's sweep shows it is not innocuous."""

    # How fast the error-rate estimate follows recent experience. NOT innocuous: run_v5's
    # sweep shows the stable-world case peaks around 0.05-0.1 and falls away after, while
    # changing worlds keep improving as it rises. 0.1 is the fastest tracking that still
    # costs the stable case nothing — chosen on that column alone. See run_v5 ROBUSTNESS.
    TAU = 0.1

    def __init__(self, decay=1.0, adaptive=False, tau=None):
        self.decay = decay
        self.adaptive = "excess" if adaptive is True else adaptive
        self.tau = self.TAU if tau is None else tau
        self.table = defaultdict(Counter)   # key -> Counter over observed outcomes
        self.wrong = Counter()              # key -> times the world defied its expectation
        self.looked = Counter()             # key -> times it has been tested at all
        self.err = {}                       # key -> recent error rate (for 'excess')
        self._decay_sum = 0.0               # to report the memory it ACTUALLY ran with
        self._decay_n = 0

    def predict(self, key):
        dist = self.table.get(key)
        if not dist:
            return None                      # no basis to anticipate yet
        return dist.most_common(1)[0][0]

    def surprise(self, key, outcome):
        dist = self.table.get(key)
        total = sum(dist.values()) if dist else 0
        if total == 0:
            return 1.0
        return 1.0 - dist[outcome] / total

    def stats(self, key):
        """(evidence so far, confidence in the best guess) — the agent reading its own
        state of knowledge. v4 turns this into how much it still WANTS that situation."""
        dist = self.table.get(key)
        total = sum(dist.values()) if dist else 0
        if total == 0:
            return 0.0, 0.0
        return total, dist.most_common(1)[0][1] / total

    def volatility(self, key):
        """How much of its own error is more than the noise it already believes in."""
        if self.adaptive == "naive":
            return (self.wrong[key] + 1) / (self.looked[key] + 2)
        err = self.err.get(key)
        if err is None:
            return 0.5                       # knowing nothing, learn fast
        dist = self.table.get(key)
        total = sum(dist.values()) if dist else 0
        expected_err = 1.0 - (dist.most_common(1)[0][1] / total if total else 0.0)
        return min(max(err - expected_err, 0.0), 1.0)

    def memory_span(self, key):
        """The horizon its own experience has chosen, in observations. Interpretability:
        this is the number the `decay` parameter used to hard-code. NOTE this is the value
        at the instant you ask — for what it actually lived by, use mean_memory_span()."""
        d = self._decay_for(key)
        return float("inf") if d >= 1.0 else 1.0 / (1.0 - d)

    def mean_memory_span(self):
        """The memory it ran with on average over its life, which is the honest summary:
        an end-of-life snapshot of a quantity that moves can misrepresent the whole run."""
        if not self._decay_n:
            return float("inf")
        d = self._decay_sum / self._decay_n
        return float("inf") if d >= 1.0 else 1.0 / (1.0 - d)

    def _decay_for(self, key):
        return 1.0 - self.volatility(key) if self.adaptive else self.decay

    def update(self, key, outcome):
        if self.adaptive:
            expected = self.predict(key)          # score the belief BEFORE revising it
            if expected is not None:
                miss = float(expected != outcome)
                self.wrong[key] += miss
                self.looked[key] += 1
                prev = self.err.get(key, miss)
                self.err[key] = prev + self.tau * (miss - prev)
        c = self.table[key]
        d = self._decay_for(key)
        self._decay_sum += d
        self._decay_n += 1
        if d < 1.0:
            for o in list(c):
                c[o] *= d
        c[outcome] += 1
