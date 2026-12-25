"""Intrinsic motivation — the agent's OWN reason to act. Nothing external rewards it.

This is where 'self-directed attention' comes from, if it comes from anywhere. The
agent uses its own world model to estimate which action leads somewhere novel, and
goes there. We never script 'explore the top-left corner' or 'go look at object 2'.
The behavior, if it emerges, emerges from prediction/novelty alone.

Reference lineage: Oudeyer & Kaplan (intrinsic motivation), Pathak et al. (curiosity-
driven exploration), Bellemare et al. (count-based exploration).
"""

import numpy as np


class CuriosityPolicy:
    """Picks the action whose predicted next state is most novel.

    Cold start: unknown situations are treated as maximally novel, so early behavior is
    naturally exploratory. As the world model learns geometry, the choices sharpen into
    deliberate novelty-seeking.
    """

    def __init__(self, world_model, n_actions, rng):
        self.wm = world_model
        self.n_actions = n_actions
        self.rng = rng

    def act(self, s_key):
        scores = np.empty(self.n_actions, dtype=np.float64)
        for a in range(self.n_actions):
            predicted = self.wm.predict_next(s_key, a)
            if predicted is None:
                scores[a] = 1.0                       # unknown -> assume maximally novel
            else:
                scores[a] = self.wm.novelty(predicted)
        best = np.flatnonzero(scores == scores.max())
        return int(self.rng.choice(best))             # random tie-break


class RandomPolicy:
    """Baseline. If curiosity does not beat this on exploration, it isn't self-directed."""

    def __init__(self, n_actions, rng):
        self.n_actions = n_actions
        self.rng = rng

    def act(self, s_key):
        return int(self.rng.integers(self.n_actions))
