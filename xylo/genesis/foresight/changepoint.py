"""Joint inference of noise and change (v6) — the thing v5 proved could not be done by
estimating one and assuming the other away.

v5's two arms failed in opposite directions and for the same underlying reason: each had a
single dial (how fast to forget) being driven by a signal — "how often am I wrong" — that
mixes two completely different causes. A world that lies to you constantly and a world that
changed its mind both make you wrong. Any mechanism with one dial and one signal must trade
one off against the other, which is exactly what the Test 19 table showed.

The fix is not a better dial. It is to stop collapsing the question into one number and
carry the actual uncertainty: HOW LONG AGO did things last change? The agent keeps a
distribution over that (the 'run length'), and for every possible answer keeps the counts it
would have gathered since. Then:

  * NOISE is absorbed by the model of a run. Within a run, outcomes are drawn from some
    fixed but unknown distribution, so a kind that comes out 'wrong' 68% of the time is not
    a contradiction — it is a distribution the agent can learn, and being wrong that often
    is what it EXPECTS. No amount of that shortens its memory.
  * CHANGE shows up as something noise cannot explain: every long run simultaneously losing
    the ability to predict. That is what moves posterior mass to 'it just changed', and it
    is a comparison BETWEEN hypotheses rather than a threshold on an error rate.

This is Adams & MacKay (2007) Bayesian online change-point detection, with a Dirichlet-
multinomial run model for categorical outcomes. Two priors remain, both mild and
answer-agnostic in the v2.1 sense (run_v6 sweeps both):
  * `alpha`, the Dirichlet concentration — how spread out a run's outcomes may be a priori;
  * `hazard_prior`, how long a run is assumed to last before any evidence. The hazard rate
    itself is NOT set: it is estimated from the agent's own accumulated belief that changes
    have happened, so a stable world and a churning one end up with different rates in the
    same head, and the same head can change its mind about which it lives in.
"""

import numpy as np

MIN_RUN_PROB = 1e-5      # prune run-lengths this much less likely than certainty
MAX_RUNS = 300           # cap the hypothesis set (the tail is always negligible)


class ChangePointPredictor:
    def __init__(self, alpha=1.0, hazard_prior=50.0, max_runs=MAX_RUNS):
        self.alpha = alpha
        self.hazard_prior = hazard_prior
        self.max_runs = max_runs
        self.symbols = {}                # outcome value -> column index
        self.state = {}                  # key -> {'p': run-length posterior, 'c': counts, 'n'}
        self._cp_mass = 0.0              # accumulated belief that a change just happened
        self._obs = 0

    # ---- symbol bookkeeping (the agent does not know the alphabet in advance) ----
    def _index(self, outcome):
        if outcome not in self.symbols:
            self.symbols[outcome] = len(self.symbols)
            for st in self.state.values():                # widen every key's count matrix
                st["c"] = np.pad(st["c"], ((0, 0), (0, 1)))
        return self.symbols[outcome]

    @property
    def _n_sym(self):
        return max(len(self.symbols), 2)

    def hazard(self):
        """How often the world seems to change, per observation. Its own tally: the prior
        says 'assume runs last a while', and experience moves it from there."""
        return (self._cp_mass + 1.0) / (self._obs + self.hazard_prior)

    # ---- prediction ----
    def _mixture(self, key):
        """P(next outcome) marginalised over how long ago things last changed."""
        st = self.state.get(key)
        if st is None:
            return None
        a, s = self.alpha, self._n_sym
        per_run = (st["c"][:, :s] + a) / (st["n"][:, None] + a * s)
        return st["p"] @ per_run

    def predict(self, key):
        mix = self._mixture(key)
        if mix is None:
            return None
        best = int(np.argmax(mix))
        for outcome, idx in self.symbols.items():
            if idx == best:
                return outcome
        return None

    def surprise(self, key, outcome):
        mix = self._mixture(key)
        if mix is None or outcome not in self.symbols:
            return 1.0
        return float(1.0 - mix[self.symbols[outcome]])

    def stats(self, key):
        """(evidence, confidence) — kept so v4's goal machinery can use this predictor."""
        st = self.state.get(key)
        if st is None:
            return 0.0, 0.0
        mix = self._mixture(key)
        return float(st["n"] @ st["p"]), float(np.max(mix))

    # ---- the update: grow every run, or declare a change ----
    def update(self, key, outcome):
        x = self._index(outcome)
        s = self._n_sym
        a, h = self.alpha, self.hazard()
        st = self.state.get(key)
        if st is None:
            st = {"p": np.ones(1), "c": np.zeros((1, s)), "n": np.zeros(1)}
            self.state[key] = st
        if st["c"].shape[1] < s:
            st["c"] = np.pad(st["c"], ((0, 0), (0, s - st["c"].shape[1])))

        pred = (st["c"][:, x] + a) / (st["n"] + a * s)     # each run's opinion
        growth = st["p"] * pred * (1.0 - h)                # ...it continued
        changed = float(np.sum(st["p"] * pred * h))        # ...it just changed

        p = np.concatenate(([changed], growth))
        c = np.vstack((np.zeros((1, s)), st["c"]))
        c[1:, x] += 1.0                                    # every surviving run saw this
        n = np.concatenate(([0.0], st["n"] + 1.0))

        total = p.sum()
        if total <= 0:
            p = np.ones_like(p) / len(p)
        else:
            p /= total

        keep = np.flatnonzero(p > MIN_RUN_PROB)
        if len(keep) > self.max_runs:
            keep = keep[np.argsort(p[keep])[-self.max_runs:]]
        p, c, n = p[keep], c[keep], n[keep]
        p /= p.sum()

        st["p"], st["c"], st["n"] = p, c, n
        self._cp_mass += float(p[0]) if 0 in keep else 0.0
        self._obs += 1

    # ---- interpretability ----
    def mean_memory_span(self):
        """How far back it currently believes the present regime extends, averaged over
        keys. This is the number v3 hard-coded and v5 estimated with one dial."""
        spans = [float(st["n"] @ st["p"]) for st in self.state.values()]
        return float(np.mean(spans)) if spans else float("inf")
