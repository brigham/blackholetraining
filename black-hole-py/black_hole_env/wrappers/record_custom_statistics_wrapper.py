import dataclasses
from collections import Counter
from functools import cached_property
from typing import Iterable, Optional

import gymnasium


class RecordCustomStatisticsWrapper(gymnasium.Wrapper):
    """Records per episode statistics (must be available in info from reset)."""

    def __init__(self, env: gymnasium.Env, keys: Iterable[str], include_outcome: bool = False):
        super().__init__(env)
        # Removes dupes and preserves order.
        self._include_outcome = include_outcome
        self._keys = (["episode.outcome"] if include_outcome else []) + list(dict.fromkeys(keys))
        self._log = Counter()

    @property
    def keys(self):
        return self._keys[:]

    @property
    def log(self) -> Counter:
        return Counter(self._log)

    def reset(self, *args, **kwargs):
        if self._include_outcome:
            # We need to aggregate in step.
            return super().reset(*args, **kwargs)
        obs, info = super().reset(*args, **kwargs)
        log_key = tuple(info[k] for k in self._keys)
        self._log[log_key] += 1
        return obs, info

    def step(self, action):
        if not self._include_outcome:
            return super().step(action)
        obs, reward, terminated, truncated, info = super().step(action)
        episode_info = info.get("episode", None)
        if episode_info is None:
            return obs, reward, terminated, truncated, info
        r = episode_info['r']
        if self.env.unwrapped.sparse_scoring:
            outcome = 'W' if r > 0.5 else 'L' if r < 0 else 'D'
        else:
            outcome = 'W' if r > 0 else 'L' if r < 0 else 'D'
        info['episode.outcome'] = outcome
        log_key = tuple(info[k] for k in self._keys)
        self._log[log_key] += 1
        return obs, reward, terminated, truncated, info





