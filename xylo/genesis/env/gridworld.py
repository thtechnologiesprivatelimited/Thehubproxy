"""The world. A 2D grid with object types the agent moves around and inspects.

v2 change (closing the loop): in the discrete patch, every object looks the SAME —
just "something is here" (code 1). Which KIND of thing it is lives only in the noisy
appearance channel, so the agent must form categories itself to tell types apart; the
type code is no longer handed over for free.

A fourth 'novel' object type sits dormant until reveal_novel() is called partway through
life — the setup for a habituation / dishabituation test (the infant novelty-preference
paradigm): does the agent lose interest in familiar kinds and regain it for a new one?
"""

import numpy as np

OBJECT = 1   # every active object shows this single code in the patch


class GridWorld:
    def __init__(self, size=20, radius=1, n_base_types=3, instances=8,
                 appear_dim=8, noise=0.6, seed=0, novel_instances=None,
                 outcome_noise=0.0):
        self.size = size
        self.radius = radius
        self.rng = np.random.default_rng(seed)
        self.n_base_types = n_base_types
        self.n_object_types = n_base_types + 1        # last one is the dormant novel type
        self.novel_type = self.n_object_types
        self.appear_dim = appear_dim
        self.noise = noise
        self.types = np.zeros((size, size), dtype=np.int64)     # 0 floor, 1..K object
        self.active = np.ones((size, size), dtype=bool)         # novel type starts inactive
        self.prototypes = self.rng.normal(0, 1, (self.n_object_types, appear_dim)) * 1.5
        # v4: the novel kind can be made SCARCE. When something you want is everywhere, you
        # bump into it whether or not you were looking for it — so a world with plentiful
        # objects cannot tell goal-directed apart from lucky. Scarcity is what makes going
        # somewhere on purpose worth anything, and it is a knob so that claim can be tested
        # rather than asserted (run_v4.py Test 13).
        # `instances` may also be a per-kind list, so some kinds can be common and others
        # rare. That is what separates 'samples what it needs' from 'samples what is
        # underfoot' — with equal abundance the two are indistinguishable (Test 13).
        counts = ([instances] * n_base_types if isinstance(instances, int)
                  else list(instances))
        counts.append(counts[0] if novel_instances is None else novel_instances)
        self.instance_counts = counts
        self._place_objects()
        self.agent = (size // 2, size // 2)
        # Each kind produces a distinct OUTCOME when experienced (v3 foresight). The
        # mapping kind->outcome is an arbitrary permutation the agent is never told; it
        # must be learned, and — crucially — objects look identical in the patch, so the
        # outcome is only predictable via the agent's OWN concept of the thing.
        self.outcomes = self.rng.permutation(self.n_object_types)
        # v5: outcomes can also be UNRELIABLE — with this probability a kind emits some
        # other outcome instead. A rule that is merely noisy must not be mistaken for a rule
        # that changed; telling those apart is the whole difficulty of revising a belief.
        self.outcome_noise = outcome_noise

    def _place_objects(self):
        free = [(r, c) for r in range(self.size) for c in range(self.size)]
        self.rng.shuffle(free)
        idx = 0
        for t in range(1, self.n_object_types + 1):
            for _ in range(self.instance_counts[t - 1]):
                r, c = free[idx]; idx += 1
                self.types[r, c] = t
                if t == self.novel_type:
                    self.active[r, c] = False             # dormant until revealed

    def reveal_novel(self):
        self.active[self.types == self.novel_type] = True

    def _is_object(self, r, c):
        return self.types[r, c] > 0 and self.active[r, c]

    def observe(self):
        """Egocentric patch. Objects are indistinguishable here (all == OBJECT)."""
        r0, c0 = self.agent
        R = self.radius
        patch = np.full((2 * R + 1, 2 * R + 1), -1, dtype=np.int64)
        for dr in range(-R, R + 1):
            for dc in range(-R, R + 1):
                r, c = r0 + dr, c0 + dc
                if 0 <= r < self.size and 0 <= c < self.size:
                    patch[dr + R, dc + R] = OBJECT if self._is_object(r, c) else 0
        return patch

    def fovea_appearance(self):
        """Noisy appearance of the object underfoot (zeros on floor / dormant)."""
        r, c = self.agent
        if not self._is_object(r, c):
            return np.zeros(self.appear_dim, dtype=np.float32)
        t = int(self.types[r, c])
        return (self.prototypes[t - 1] +
                self.rng.normal(0, self.noise, self.appear_dim)).astype(np.float32)

    def underfoot(self):
        """True object type underfoot (0 = none/dormant). EVAL-ONLY ground truth."""
        r, c = self.agent
        return int(self.types[r, c]) if self._is_object(r, c) else 0

    def experience_outcome(self):
        """The observable outcome of the object underfoot (-1 if none). This is what the
        agent tries to PREDICT before it happens. The agent observes this after the fact;
        foresight means guessing it in advance from its concept of the thing."""
        r, c = self.agent
        if not self._is_object(r, c):
            return -1
        if self.outcome_noise and self.rng.random() < self.outcome_noise:
            return int(self.rng.integers(self.n_object_types))    # a spurious outcome
        return int(self.outcomes[int(self.types[r, c]) - 1])

    def shuffle_objects(self, frac=1.0):
        """Move objects to new cells mid-life (v4.1). The agent is never told. Kinds and
        counts are preserved — only WHERE things are changes, so a map built by walking is
        now wrong while everything the agent knows about kinds stays right. Nothing in the
        percept announces this; the only way to find out is to go and look again."""
        occupied = [(int(r), int(c)) for r, c in zip(*np.nonzero(self.types > 0))]
        movers = [p for p in occupied if self.rng.random() < frac]
        free = [(r, c) for r in range(self.size) for c in range(self.size)
                if self.types[r, c] == 0]
        self.rng.shuffle(free)
        for i, (r, c) in enumerate(movers):
            if i >= len(free):
                break
            nr, nc = free[i]
            self.types[nr, nc], self.active[nr, nc] = self.types[r, c], self.active[r, c]
            self.types[r, c], self.active[r, c] = 0, True
        return len(movers)

    def flip_outcome(self, kind, new_outcome):
        """Change a kind's outcome mid-life — a rule change, for violation-of-expectation
        tests. The agent's expectation should be violated, then re-learned."""
        self.outcomes[kind - 1] = new_outcome

    def flip_random_kind(self):
        """v5: change some kind's outcome, unannounced. Called repeatedly, this is a world
        that keeps changing rather than one that changed once — which is the case where no
        single fixed memory length can be the right one."""
        kind = int(self.rng.integers(self.n_object_types)) + 1
        new = int(self.rng.integers(self.n_object_types))
        self.outcomes[kind - 1] = new
        return kind, new

    def step(self, action):
        # 0=up 1=down 2=left 3=right 4=stay/inspect
        r, c = self.agent
        moves = {0: (-1, 0), 1: (1, 0), 2: (0, -1), 3: (0, 1), 4: (0, 0)}
        dr, dc = moves[action]
        nr, nc = r + dr, c + dc
        if 0 <= nr < self.size and 0 <= nc < self.size:
            self.agent = (nr, nc)
        return self.observe()

    @property
    def n_actions(self):
        return 5

    STAY = 4
