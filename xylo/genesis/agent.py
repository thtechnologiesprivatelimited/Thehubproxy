"""The developmental agent. Wires perception -> world model -> concepts -> motivation
-> memory.

Modes:
  'random'     — baseline: acts uniformly at random.
  'curiosity'  — v0: novelty-seeking movement over the discrete patch (spatial attention).
  'concept'    — v2: forms its own concepts online and USES them. It inspects a thing
                 while that thing's concept still feels novel, and moves on once the
                 concept is familiar. Behavior is gated on self-formed categories.
  'no_concept' — v2 baseline: identical body, but cannot tell familiar from novel, so it
                 inspects every object the same amount forever (no habituation possible).
"""

from genesis.perception.encoder import PatchEncoder
from genesis.world_model.count_model import CountWorldModel
from genesis.motivation.curiosity import CuriosityPolicy, RandomPolicy
from genesis.memory.episodic import EpisodicMemory
from genesis.semantic.concepts import OnlineConceptFormer
from genesis.semantic.dp_concepts import DPConceptFormer
from genesis.foresight.predictor import OutcomePredictor
from genesis.spatial.self_location import SelfLocation
from genesis.spatial.place_memory import PlaceMemory
from genesis.goals.planner import GoalMaker, step_toward, manhattan

BLIND_KEY = "object"   # what the concept-blind predictor sees: every object looks the same
OBJECT_CODE = 1        # 'something is here' as PERCEIVED in the patch (not ground truth)
UNKNOWN_PLACE = object()   # 'never stood here', distinct from 'stood here, nothing in it'
WALL_CODE = -1         # the edge of the world, as perceived in the patch

INSPECT_NOVELTY_THR = 0.45   # inspect while a concept still feels this novel
DWELL_CAP = 12               # max consecutive inspection steps per landing


class Agent:
    def __init__(self, env, rng, mode="curiosity", concept_model="dp",
                 concept_threshold=4.0, alpha=1.0):
        self.env = env
        self.rng = rng
        self.mode = mode
        self.encoder = PatchEncoder(env.n_object_types, env.radius)
        self.world_model = CountWorldModel()
        self.memory = EpisodicMemory()
        if concept_model == "dp":                       # v2.1: infers the number of kinds
            self.concepts = DPConceptFormer(env.appear_dim, alpha=alpha)
        else:                                           # v2: fixed-threshold (for comparison)
            self.concepts = OnlineConceptFormer(threshold=concept_threshold)
        self.mover = CuriosityPolicy(self.world_model, env.n_actions, rng)
        self.random = RandomPolicy(env.n_actions, rng)
        self.t = 0

    def _move(self, s_key):
        # curiosity movement, but never "inspect in place" as a movement choice
        for _ in range(8):
            a = self.mover.act(s_key)
            if a != self.env.STAY:
                return a
        return int(self.rng.integers(4))

    def live(self, steps, reveal_at=None):
        patch = self.env.observe()
        glances = []          # per object-glance: {t, type, cid, novelty, inspected}
        obj_steps = 0
        dwell = 0
        coverage = []         # eval-only: unique cells visited over time (v0 test 1)
        seen_cells = set()
        latents = []          # eval-only: object appearances (v0 test 2 external clustering)
        labels = []           # eval-only: true kinds (NEVER used to learn)
        for _ in range(steps):
            if reveal_at is not None and self.t == reveal_at:
                self.env.reveal_novel()

            s_key = self.encoder.key(patch)
            underfoot = self.env.underfoot()

            if self.mode == "random":
                action = self.random.act(s_key)
            elif self.mode == "curiosity":
                action = self.mover.act(s_key)
            else:  # concept / no_concept
                action = self._act_with_inspection(underfoot, s_key, glances, dwell)
                dwell = self._dwell            # updated inside helper

            seen_cells.add(self.env.agent)
            coverage.append(len(seen_cells))
            if underfoot > 0:
                obj_steps += 1
                latents.append(self.env.fovea_appearance())
                labels.append(underfoot)

            next_patch = self.env.step(action)
            s_next_key = self.encoder.key(next_patch)
            surprise = self.world_model.prediction_error(s_key, action, s_next_key)
            self.world_model.update(s_key, action, s_next_key)
            self.memory.record(self.t, s_key, action, s_next_key, surprise)

            patch = next_patch
            self.t += 1
        return {"glances": glances, "obj_steps": obj_steps, "steps": steps,
                "n_concepts": self.concepts.n_concepts,
                "coverage": coverage, "latents": latents, "labels": labels}

    def live_foresight(self, steps, flip_at=None, flip_kind=None, flip_to=None, decay=1.0,
                       adaptive=False, flip_every=None, tau=None):
        """v3: wander, and on every object PREDICT the outcome before experiencing it —
        once using the agent's own concept, once concept-blind. Compare who anticipates.

        Optionally change flip_kind's outcome to flip_to at step flip_at (a rule change),
        to test whether the concept predictor's expectation is violated then re-learned.
        decay < 1 makes the predictors recency-weighted (revise beliefs faster).
        adaptive=True (v5) makes the agent estimate that rate itself instead.
        flip_every=N (v5) keeps changing the world every N steps rather than once.
        """
        concept_pred = OutcomePredictor(decay=decay, adaptive=adaptive, tau=tau)
        blind_pred = OutcomePredictor(decay=decay, adaptive=adaptive, tau=tau)
        records = []
        patch = self.env.observe()
        for _ in range(steps):
            if flip_at is not None and self.t == flip_at:
                self.env.flip_outcome(flip_kind, flip_to)
            if flip_every and self.t and self.t % flip_every == 0:
                self.env.flip_random_kind()

            s_key = self.encoder.key(patch)
            underfoot = self.env.underfoot()
            if underfoot > 0:
                cid, _, _ = self.concepts.observe(self.env.fovea_appearance())
                actual = self.env.experience_outcome()
                pred_c = concept_pred.predict(cid)
                pred_b = blind_pred.predict(BLIND_KEY)
                records.append({
                    "t": self.t, "kind": underfoot, "cid": cid, "actual": actual,
                    "correct_c": pred_c == actual, "correct_b": pred_b == actual,
                    "surprise_c": concept_pred.surprise(cid, actual),
                })
                concept_pred.update(cid, actual)
                blind_pred.update(BLIND_KEY, actual)

            action = self._move(s_key)
            patch = self.env.step(action)
            self.t += 1
        return {"records": records, "n_concepts": self.concepts.n_concepts,
                "memory_span": concept_pred.mean_memory_span()}

    def live_goals(self, steps, reveal_at=None, mode="goal", commit_cap=60,
                   shuffle_at=None, shuffle_frac=1.0):
        """v4: does the agent PURSUE things, rather than only react to what it bumps into?

        It builds a map of where its own concepts live, decides which kind it currently
        understands least, and travels there — holding that intention across many steps.

        Modes (all share one body; only the goal machinery differs):
          'goal'        — self-selected goal, pursued.
          'no_pursuit'  — the SAME goals are formed, but movement ignores them (curiosity).
                          Isolates pursuit: does having an intention change where it ends up?
          'random_goal' — pursued, but the goal's content is a random remembered place.
                          Isolates selection: is WHAT it wants doing any work?
          'reactive'    — v0/v3 curiosity. No goals at all.
          'revise'      — v4.1: 'goal', plus it may travel somewhere purely to CHECK a
                          belief that has gone too long without backing. Same body again;
                          the only difference from 'goal' is that its map can go stale.

        shuffle_at moves the objects mid-life (v4.1) without telling the agent, so a map
        built by walking becomes wrong. Everything it knows about KINDS stays true.
        """
        loc = SelfLocation()
        places = PlaceMemory()
        predictor = OutcomePredictor()
        maker = GoalMaker(places, self.rng, random_content=(mode == "random_goal"),
                          revise=(mode == "revise"))
        pursues = mode in ("goal", "random_goal", "revise")
        forms_goals = mode != "reactive"

        goal = None
        goals, encounters, surprises = [], [], []
        patch = self.env.observe()
        for _ in range(steps):
            if reveal_at is not None and self.t == reveal_at:
                self.env.reveal_novel()
            if shuffle_at is not None and self.t == shuffle_at:
                self.env.shuffle_objects(shuffle_frac)

            s_key = self.encoder.key(patch)
            pos = loc.pos
            R = patch.shape[0] // 2
            here = int(patch[R, R]) == OBJECT_CODE      # perceived, not ground truth

            # the edge of the world is perceptible, so a cell it can never enter is not a
            # gap in its knowledge — noting that is what stops it trying to walk off the map
            for dr, dc in ((-1, 0), (1, 0), (0, -1), (0, 1)):
                if int(patch[R + dr, R + dc]) == WALL_CODE:
                    places.walls.add((pos[0] + dr, pos[1] + dc))

            observed = None
            if here:
                cid, _, _ = self.concepts.observe(self.env.fovea_appearance())
                observed = cid
                actual = self.env.experience_outcome()
                encounters.append({
                    "t": self.t, "cid": cid, "kind": self.env.underfoot(),   # kind = EVAL ONLY
                    "correct": predictor.predict(cid) == actual,
                    "wanted": goal is not None and goal["cid"] == cid,
                })
                predictor.update(cid, actual)

            # v4.1: standing anywhere it has been before is a test of what it believed about
            # this cell. Log the verdict BEFORE the memory is overwritten by what it now sees.
            believed = places.at.get(pos, UNKNOWN_PLACE)
            if believed is not UNKNOWN_PLACE:
                surprises.append({"t": self.t, "pos": pos, "wrong": believed != observed})
            places.record(pos, observed, self.t)

            if goal is not None:                         # is the current intention over?
                if pos == goal["target"]:
                    goal["reached"], goal["steps"] = True, self.t - goal["t0"]
                    goal["found"] = observed == goal["cid"]   # was the world as remembered?
                    goal = None
                elif self.t - goal["t0"] >= commit_cap:
                    goal["steps"] = self.t - goal["t0"]
                    goal = None

            if goal is None and forms_goals:
                g = maker.propose(pos, predictor, self.concepts.n_concepts, self.t)
                if g is not None:
                    goal = {"t0": self.t, "cid": g["cid"], "target": g["target"],
                            "start": pos, "dist": manhattan(pos, g["target"]),
                            "checking": g.get("checking", False),
                            "reached": False, "steps": None, "found": None}
                    goals.append(goal)

            action = None
            if pursues and goal is not None:
                action = step_toward(pos, goal["target"], self.rng)
            if action is None:
                action = self._move(s_key)

            next_patch = self.env.step(action)
            s_next_key = self.encoder.key(next_patch)
            surprise = self.world_model.prediction_error(s_key, action, s_next_key)
            self.world_model.update(s_key, action, s_next_key)
            self.memory.record(self.t, s_key, action, s_next_key, surprise)
            loc.update(patch, action)                    # integrates its own motor command

            patch = next_patch
            self.t += 1
        return {"goals": goals, "encounters": encounters, "places": places,
                "surprises": surprises, "n_concepts": self.concepts.n_concepts}

    def _act_with_inspection(self, underfoot, s_key, glances, dwell):
        self._dwell = dwell
        if underfoot > 0:
            # perceive the thing and let semantic memory categorize it (this UPDATES the
            # concept — repeated inspection is what consolidates a category and lowers its
            # novelty, producing habituation)
            appearance = self.env.fovea_appearance()
            cid, is_new, novelty = self.concepts.observe(appearance)

            if self.mode == "concept":
                interested = novelty > INSPECT_NOVELTY_THR      # uses its own concepts
            else:  # no_concept baseline: cannot discriminate, always "interested"
                interested = True

            inspecting = interested and self._dwell < DWELL_CAP
            glances.append({"t": self.t, "type": underfoot, "cid": cid,
                            "novelty": float(novelty), "inspected": bool(inspecting)})
            if inspecting:
                self._dwell += 1
                return self.env.STAY
        self._dwell = 0
        return self._move(s_key)
