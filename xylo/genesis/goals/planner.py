"""Goal formation (v4) — the agent decides what it is trying to do.

The distinction this module rests on, stated up front so the result is not oversold:

  * what WE grant is a drive — 'prefer the state of affairs you understand least'. This is
    the same intrinsic drive as v0 curiosity, one level up: over the agent's own concepts
    instead of over raw states.
  * what the AGENT generates is the goal — a specific concept of its own making, plus a
    specific place from its own map, held over many steps and pursued. Neither the concept
    nor the place exists anywhere in our code; both are products of its experience. We
    never write 'go to kind 2' or 'go to cell (7, 13)'.

Epistemic value of a concept combines two things the agent can read off its OWN model:
  * how uncertain its outcome prediction for that kind still is  (1 - confidence), and
  * how thinly it has sampled that kind                          (1 / sqrt(1 + n)).
A kind it has never experienced the outcome of scores 1.0 — maximal want. A kind it has
seen many times and predicts perfectly decays toward 0. So attention naturally rotates to
whatever is least understood, and a newly discovered kind immediately outranks the rest.

Two failure modes showed up immediately when this was first run, and the fixes are part of
the design rather than patches over it:

  * an agent that only exploits its map paces back and forth over the first object it ever
    found. Fixed by scoring a destination as epistemic value of its kind TIMES how much
    that particular place still has to give (1/(1+visits)) — so the pull is toward an
    instance of the wanted kind it has NOT already exhausted. Distance is not discounted:
    in this world moving is free, so the agent should be willing to cross the map for the
    better instance, and it is exactly that willingness the pursuit test measures. (A
    travel-cost term belongs in a world that has costs — v5.)

  * an agent that always has somewhere to go never explores, so it can never discover that
    the world contains something new. Fixed by making it bid exploration against pursuit in
    the same currency: a step into the unknown is worth the value of an unmet kind (1.0)
    times the rate at which the agent has actually been finding new kinds — its own concept
    count over its own map size. No tuned constant: the bid starts high (everything is new),
    decays as the world gets mapped, and is what sends it out of its rut.

Pursuit is deliberately the simplest thing that can work: descend the remembered distance
to the target. In an obstacle-free grid that is already optimal, so path SEARCH is not what
is being tested here — goal selection and persistence are. A world with obstacles (and BFS
over the learned map) is a v5 concern; noted rather than papered over.
"""


def epistemic_value(predictor, cid):
    """How much does the agent still stand to learn about this kind? From its own model."""
    n, conf = predictor.stats(cid)
    if n == 0:
        return 1.0
    return 0.5 * (1.0 - conf) + 0.5 * (1.0 / (1.0 + n) ** 0.5)


class GoalMaker:
    """Turns 'what do I understand least?' into 'where am I going, and for how long?'."""

    def __init__(self, place_memory, rng, random_content=False, revise=False):
        self.places = place_memory
        self.rng = rng
        self.random_content = random_content   # control: same machinery, unselected content
        self.revise = revise                   # v4.1: may also go to CHECK a stale belief

    def discovery_rate(self, n_concepts):
        """How often has going somewhere it had never been turned up a kind it had never
        met? Its own concept count over its own map size, Laplace-smoothed for the same
        reason the change rate is: an agent that has not yet met ANYTHING would otherwise
        rate discovery at exactly zero and never take a step to fix that — it deadlocks in
        the first few cells of its life, having concluded there is no point looking. The
        prior is what gets a newborn out of the corner it was born in."""
        return (n_concepts + 1) / (self.places.n_cells + 1)

    def explore_bid(self, n_concepts):
        """What one more step of wandering is worth: the value of a kind it has never met
        (1.0), times the rate at which unfamiliar ground has been yielding new kinds, times
        how often its steps still land on unfamiliar ground at all. Every term is one of the
        agent's own counts — nothing here is set by us to make the behavior come out right.

        The last term matters: an agent that has walked everywhere should stop holding out
        hope for the unknown and go use what it knows. Note this is the bid for AIMLESS
        wandering, which only sometimes lands somewhere new; a deliberate trip to the edge
        of the map is worth the undiscounted rate, because it is guaranteed to get there."""
        return self.discovery_rate(n_concepts) * self.places.frontier

    def propose(self, pos, predictor, n_concepts, t):
        """Return {'cid', 'target'}, or None when the agent judges that wandering is worth
        more than anywhere it knows about — then it explores instead."""
        best, best_rate, checking = None, 0.0, False
        for place, cid in self.places.objects():
            if place == pos:
                continue                          # already standing on it
            rate = epistemic_value(predictor, cid) * self.places.gain(place, t)
            if rate > best_rate or (rate == best_rate and best is not None
                                    and manhattan(pos, place) < manhattan(pos, best[1])):
                best, best_rate = (cid, place), rate

        if self.revise:
            # v4.1: a place it believes is EMPTY is also worth a trip, once that belief has
            # gone unbacked long enough. What it stands to learn is the chance the belief is
            # now wrong — and finding out you are wrong about where things are is worth as
            # much as meeting something unfamiliar, since you cannot know what you will find.
            for place in self.places.at:
                if place == pos or self.places.at[place] is not None:
                    continue
                rate = self.places.p_changed(place, t)
                if rate > best_rate:
                    best, best_rate, checking = (None, place), rate, True

            # ...and so is the edge of what it has mapped, worth the rate at which going
            # somewhere new has actually been turning up kinds it had never met.
            edge, edge_rate = self.places.edge(pos), self.discovery_rate(n_concepts)
            if edge is not None and edge_rate > best_rate:
                best, best_rate, checking = (None, edge), edge_rate, True

        if best is None or best_rate <= self.explore_bid(n_concepts):
            return None                           # nothing worth the trip: go find out more

        if self.random_content:
            # the control: it decides to go somewhere at exactly the same moments, and
            # travels just as well — it simply doesn't choose WHERE on the basis of what it
            # stands to learn. Anything the goal agent achieves over this is achieved by
            # the selection itself.
            target = self.places.any_known_place(self.rng)
            if target is None or target == pos:
                return None
            return {"cid": self.places.at.get(target), "target": target, "checking": False}

        return {"cid": best[0], "target": best[1], "checking": checking}


def step_toward(pos, target, rng):
    """One action that reduces remembered distance to the target; None if already there."""
    dr = target[0] - pos[0]
    dc = target[1] - pos[1]
    options = []
    if dr < 0:
        options.append(0)
    if dr > 0:
        options.append(1)
    if dc < 0:
        options.append(2)
    if dc > 0:
        options.append(3)
    if not options:
        return None
    return int(rng.choice(options))


def manhattan(a, b):
    return abs(a[0] - b[0]) + abs(a[1] - b[1])
