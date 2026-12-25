"""Perception — the ONE granted prior (per the v0 decision: 'perception only').

Analogy: an infant is born with visual cortex, not with concepts. So we grant the
ability to turn a raw patch into a stable representation, and NOTHING else. No object
labels, no categories, no notion that objects exist. Everything semantic is learned.

In v0 this 'encoder' is intentionally dumb and fixed (a grid needs no learned vision).
It is a swappable module: v1 replaces it with a learned/pretrained CNN for pixel input,
without touching any other module. That is the whole point of keeping it isolated.
"""

import numpy as np


class PatchEncoder:
    def __init__(self, n_object_types, radius=1):
        self.n_codes = n_object_types + 2   # object types + empty(0) + wall(-1)
        self.radius = radius
        self.dim = (2 * radius + 1) ** 2 * self.n_codes

    def _code_index(self, v):
        # map cell code (-1..K) to a one-hot index (0..K+1)
        return v + 1

    def latent(self, patch):
        """Continuous representation, for clustering / downstream learning."""
        flat = patch.flatten()
        onehot = np.zeros((flat.size, self.n_codes), dtype=np.float32)
        for i, v in enumerate(flat):
            onehot[i, self._code_index(v)] = 1.0
        return onehot.flatten()

    def key(self, patch):
        """Discrete, hashable state key, for the count-based world model."""
        return tuple(int(x) for x in patch.flatten())
