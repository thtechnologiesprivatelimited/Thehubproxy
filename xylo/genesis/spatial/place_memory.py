"""Place memory (v4) — a cognitive map, built only from what the agent itself experienced.

One line of content per cell the agent has actually stood on: 'the last time I was here,
this is the kind of thing that was here' — where 'kind' is the agent's OWN concept id, not
a label. Cells never visited simply do not exist for it.

This is what makes a goal addressable. Without it the agent could want a kind of thing but
would have nowhere to go and could only stumble into one. With it, wanting becomes going.

It also counts its own visits per cell, so the agent can prefer an instance it has sampled
least — the epistemic preference of v0 curiosity, now over places rather than states.
"""

from collections import defaultdict

UNSEEN = object()


class PlaceMemory:
    FRONTIER_TAU = 0.005      # how fast the frontier estimate follows recent experience

    def __init__(self):
        self.at = {}                          # pos -> concept id, or None for 'nothing here'
        self.walls = set()                    # cells it has perceived to be un-enterable
        self.visits = defaultdict(int)        # pos -> times the agent has stood here
        self.last_visit = {}                  # pos -> when it was last stood on
        self.by_concept = defaultdict(set)    # concept id -> positions where it was seen
        self.frontier = 1.0                   # recent share of steps landing somewhere fresh
        # v4.1: evidence about whether the world changes behind its back. Every return to a
        # known cell is a test — was it still as remembered, over however long it was away?
        self._changes = 0                     # times a cell had changed since last seen
        self._exposure = 0                    # cell-steps of 'time away' those tests covered

    def record(self, pos, cid, t):
        """cid is the agent's own concept id, or None if the cell held nothing."""
        prev = self.at.get(pos, UNSEEN)
        fresh = prev is UNSEEN or self.stale(pos, t)
        self.frontier += self.FRONTIER_TAU * (fresh - self.frontier)
        if prev is not UNSEEN:
            self._exposure += t - self.last_visit.get(pos, t)
            self._changes += prev != cid
        self.last_visit[pos] = t
        if prev is not UNSEEN and prev is not None and prev != cid:
            self.by_concept[prev].discard(pos)
        self.at[pos] = cid
        self.visits[pos] += 1
        if cid is not None:
            self.by_concept[cid].add(pos)

    def places(self, cid):
        return self.by_concept.get(cid, set())

    def gain(self, pos, t):
        """How much a place still has to offer — how long since the agent was last here,
        against how long one sweep of its own map takes. Just left: ~0, so it will not pace
        back and forth over one object. A while ago: ~1, worth another look.

        This started out as 1/(1+visits) — permanent, count-based satiation — and that was
        WRONG in a way worth recording. A kind with only two instances had both of them
        used up forever, while a kind with sixteen always had a fresh one going; the agent
        ended up eating whatever was most abundant, which is the exact opposite of seeking
        what it lacks (run_v4 Test 13 caught this: zero encounters with the rare kind). The
        same mistake v3 found in the outcome predictor — a belief with no way to go stale.

        No constant is tuned here: the timescale is the agent's own map size, i.e. roughly
        how long its own wandering takes to come back around."""
        dt = t - self.last_visit.get(pos, 0)
        return dt / (dt + max(self.n_cells, 1))

    def stale(self, pos, t):
        """Has it been away long enough that this cell might have changed behind its back?"""
        return t - self.last_visit.get(pos, 0) > self.n_cells

    def edge(self, pos):
        """The nearest cell it has never stood on, next to one it has (v4.1).

        The agent has no map of anywhere it hasn't been — but it can tell where its
        knowledge STOPS, since a visited cell with an unvisited neighbour is a boundary.
        That is enough to go somewhere on purpose in order to find out what is there, which
        is different from wandering and hoping. v4's exploration was aimless, so an agent
        busy pursuing goals effectively stopped exploring at all; this makes finding out
        something you can actually intend."""
        best, best_d = None, None
        for (r, c) in self.at:
            for n in ((r - 1, c), (r + 1, c), (r, c - 1), (r, c + 1)):
                if n in self.at or n in self.walls:
                    continue                  # already known, or known to be un-enterable
                d = abs(n[0] - pos[0]) + abs(n[1] - pos[1])
                if best_d is None or d < best_d:
                    best, best_d = n, d
        return best

    def change_rate(self):
        """How churny does the world seem, per cell per step? Laplace-smoothed, so an agent
        that has never yet caught the world moving still allows that it might, and an agent
        that has watched things move stops treating its map as gospel. Learned, not set."""
        return (self._changes + 1) / (self._exposure + 2)

    def p_changed(self, pos, t):
        """Chance this cell is no longer what it remembers, given how long it has been away.
        This is what makes a belief able to go stale: not wrong, just increasingly unbacked."""
        dt = t - self.last_visit.get(pos, 0)
        return 1.0 - (1.0 - self.change_rate()) ** dt

    def objects(self):
        """(position, concept) for every cell it remembers something being at."""
        return [(p, c) for p, c in self.at.items() if c is not None]

    def any_known_place(self, rng):
        """A remembered object location chosen at random — the control condition: same
        machinery, but the goal's CONTENT is not self-selected."""
        occupied = [p for p, c in self.at.items() if c is not None]
        if not occupied:
            return None
        return occupied[int(rng.integers(len(occupied)))]

    @property
    def n_cells(self):
        return len(self.at)
