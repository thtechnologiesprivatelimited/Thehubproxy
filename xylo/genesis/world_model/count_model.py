"""World model — learned entirely from experience, no labels.

It answers: 'given what I perceive and the action I take, what will I perceive next?'
This is the core of learning-from-experience. Prediction error drives curiosity;
prediction accuracy over time is the evidence that the agent is learning at all.

v0 uses a count-based tabular predictor (transparent, debuggable, needs no training
loop). v1 swaps this for a neural latent-dynamics model (Dreamer / World-Models line)
behind the same predict()/update() interface.
"""

from collections import defaultdict, Counter


class CountWorldModel:
    def __init__(self):
        # (state_key, action) -> Counter over next_state_key
        self.transitions = defaultdict(Counter)
        self.state_counts = Counter()   # how often each state has been perceived

    def update(self, s_key, action, s_next_key):
        self.transitions[(s_key, action)][s_next_key] += 1
        self.state_counts[s_next_key] += 1

    def predict_dist(self, s_key, action):
        return self.transitions.get((s_key, action), Counter())

    def prediction_error(self, s_key, action, s_next_key):
        """0 = perfectly predicted, 1 = totally surprising. This IS the surprise signal."""
        dist = self.predict_dist(s_key, action)
        total = sum(dist.values())
        if total == 0:
            return 1.0                       # never seen this situation -> maximally surprising
        return 1.0 - dist[s_next_key] / total

    def novelty(self, s_key):
        """High for rarely/never-seen states. Basis of count-based exploration."""
        c = self.state_counts.get(s_key, 0)
        return 1.0 / (1.0 + c) ** 0.5

    def predict_next(self, s_key, action):
        """Most likely next state, or None if this situation is unknown."""
        dist = self.predict_dist(s_key, action)
        if not dist:
            return None
        return dist.most_common(1)[0][0]
