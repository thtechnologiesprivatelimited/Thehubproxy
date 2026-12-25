"""Episodic memory — append-only, persists forever (per Principle 4).

Every moment of experience is recorded and never overwritten. v0 keeps it in RAM plus
an optional JSONL dump so a run's entire life history survives on disk. Later modules
(semantic memory, self-model) are built by consolidating over this stream — they read
from here rather than re-deriving from the environment.
"""

import json


class EpisodicMemory:
    def __init__(self):
        self.events = []   # list of dicts: {t, s_key, action, s_next_key, surprise}

    def record(self, t, s_key, action, s_next_key, surprise):
        self.events.append({
            "t": t,
            "s_key": list(s_key),
            "action": int(action),
            "s_next_key": list(s_next_key),
            "surprise": float(surprise),
        })

    def __len__(self):
        return len(self.events)

    def dump(self, path):
        with open(path, "w") as f:
            for e in self.events:
                f.write(json.dumps(e) + "\n")
