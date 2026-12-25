"""Nonparametric semantic memory (v2.1) — the agent infers HOW MANY kinds exist, instead
of being handed a discrimination threshold tuned to the known answer.

The v2 concept former used a fixed distance threshold. We set it to 4.0 knowing the true
count was 3 — so "discovers exactly 3" was partly a tuning artifact. This module removes
that. It is an online Dirichlet-Process (Chinese-Restaurant-Process) mixture:

  a percept joins an existing concept k with weight   n_k * Gaussian(x | mean_k, sigma^2)
  or starts a NEW concept with weight                 alpha * Gaussian(x | 0, sigma0^2)

The number of concepts falls out of this competition; it is never specified. Two effects
make it robust rather than tuned:
  * rich-get-richer (the n_k term): established concepts are preferred, so noise does not
    spawn duplicates the way a hard threshold did.
  * automatic Occam (the variance-normalisation term): a brand-new concept must explain the
    point under a broad prior, which is a much lower density — so new concepts are only
    minted when the data genuinely demands one, across a wide range of alpha.

sigma (sensory-noise scale) is ESTIMATED ONLINE from within-concept residuals, so the agent
calibrates its own perceptual acuity rather than us setting it to match the environment.
Only two mild, answer-agnostic priors remain: alpha (concentration) and sigma0 (how spread
out kinds can be a priori). Robustness to both is demonstrated in scripts/run_v2_1.py.
"""

import numpy as np

LOG2PI = np.log(2.0 * np.pi)


class DPConceptFormer:
    def __init__(self, dim, alpha=1.0, sigma0=2.0, sigma_init=1.0):
        self.dim = dim
        self.log_alpha = np.log(alpha)
        self.var0 = sigma0 ** 2
        self.means = []            # concept centroids (running means)
        self.counts = []           # points absorbed per concept
        # online estimate of sensory-noise variance, seeded with one pseudo-observation
        self._resid_ss = dim * sigma_init ** 2
        self._resid_n = dim
        self.var = sigma_init ** 2

    def _log_gauss(self, x, mean, var):
        d = self.dim
        sq = float(np.dot(x - mean, x - mean))
        return -0.5 * (sq / var + d * (LOG2PI + np.log(var)))

    def observe(self, x):
        """Absorb one percept. Returns (concept_id, is_new, novelty)."""
        x = np.asarray(x, dtype=np.float64)
        if not self.means:
            return self._mint(x), True, 1.0

        scores = [np.log(self.counts[k]) + self._log_gauss(x, self.means[k], self.var)
                  for k in range(len(self.means))]
        var_new = self.var0 + self.var
        score_new = self.log_alpha + self._log_gauss(x, np.zeros(self.dim), var_new)

        if score_new > max(scores):
            return self._mint(x), True, 1.0

        k = int(np.argmax(scores))
        # update online noise estimate from the residual BEFORE moving the mean
        self._resid_ss += float(np.dot(x - self.means[k], x - self.means[k]))
        self._resid_n += self.dim
        self.var = max(self._resid_ss / self._resid_n, 1e-4)

        self.counts[k] += 1
        self.means[k] += (x - self.means[k]) / self.counts[k]
        novelty = 1.0 / self.counts[k] ** 0.5
        return k, False, novelty

    def _mint(self, x):
        self.means.append(x.copy())
        self.counts.append(1)
        return len(self.means) - 1

    @property
    def n_concepts(self):
        return len(self.means)
