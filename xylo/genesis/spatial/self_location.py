"""Self-location (v4) — 'where am I?', answered without ever being told.

To PURSUE anything the agent needs somewhere to go, and it has no GPS: the environment
never hands it a coordinate. So it derives one itself, from two things it already has:

  * efference copy — it knows which action IT issued (its own motor command);
  * the patch — the edge of the world is perceptible (code -1), so it can tell in advance
    that a move will be blocked and not count it.

Integrating those gives an exact position in a frame of the agent's OWN choosing (wherever
it happened to start is the origin). Nothing about the world's size, layout or contents is
assumed. This is dead reckoning / path integration, and it is honestly an ADDITION to the
'perception only' prior budget: not a fact about the world, but a sense of one's own body
in motion. It is stated plainly rather than hidden — see README 'the one commitment'.
"""

DELTAS = {0: (-1, 0), 1: (1, 0), 2: (0, -1), 3: (0, 1), 4: (0, 0)}

WALL = -1


class SelfLocation:
    def __init__(self, origin=(0, 0)):
        self.pos = origin

    def blocked(self, patch, action):
        """Would this action fail? Read off the perceived patch, not from the env."""
        R = patch.shape[0] // 2
        dr, dc = DELTAS[action]
        return int(patch[R + dr, R + dc]) == WALL

    def update(self, patch, action):
        """Integrate one issued action. patch is what was perceived BEFORE acting."""
        if not self.blocked(patch, action):
            dr, dc = DELTAS[action]
            self.pos = (self.pos[0] + dr, self.pos[1] + dc)
        return self.pos
