"""Semantic memory — the agent forms its own concepts, online, with no labels and no
pre-set number of categories.

This is the module that closes the loop. In v0, categories were found by an EXTERNAL
clustering script the agent could not use. Here the agent clusters its own noisy percepts
AS THEY STREAM IN, invents a new concept when a percept fits none it has, and hands the
result back to its own behavior (see agent.py: inspection is gated on concept novelty).

Method: online leader clustering / prototype learning (an ART-like scheme). The one knob
is `threshold` — a perceptual discrimination scale (how different two things must look to
count as different kinds). That is a perceptual prior, consistent with 'perception only';
the concepts themselves are learned. Nothing tells it there are three kinds of thing.
"""

import numpy as np


class OnlineConceptFormer:
    def __init__(self, threshold=3.0):
        self.threshold = threshold
        self.prototypes = []   # learned category centroids (running means)
        self.counts = []       # how many percepts each concept has absorbed

    def observe(self, x):
        """Absorb one percept. Returns (concept_id, is_new, novelty).

        novelty is high for a freshly-minted or barely-seen concept and decays as the
        concept becomes familiar — this is what drives habituation in the agent.
        """
        x = np.asarray(x, dtype=np.float64)
        if not self.prototypes:
            return self._mint(x), True, 1.0
        dists = [np.linalg.norm(x - p) for p in self.prototypes]
        i = int(np.argmin(dists))
        if dists[i] > self.threshold:
            return self._mint(x), True, 1.0        # nothing matches -> invent a concept
        self.counts[i] += 1
        self.prototypes[i] += (x - self.prototypes[i]) / self.counts[i]   # running mean
        novelty = 1.0 / self.counts[i] ** 0.5
        return i, False, novelty

    def _mint(self, x):
        self.prototypes.append(x.copy())
        self.counts.append(1)
        return len(self.prototypes) - 1

    @property
    def n_concepts(self):
        return len(self.prototypes)
