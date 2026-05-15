import gymnasium
import numpy as np

from black_hole_env.envs import black_hole_game

SIZE = 6

_ALL_CELLS = [
    black_hole_game.Cell(row, col)
    for row in range(6)
    for col in range(row + 1)
]


def row_col_to_ijk(row: int, col: int) -> tuple[int, int, int]:
    return (SIZE - 1) - row, row - col, col


def ijk_to_row_col(i: int, j: int, k: int) -> tuple[int, int]:
    row = SIZE - 1 - i
    return row, k


def noop(i: int, j: int, k: int) -> tuple[int, int, int]:
    return i, j, k


def rotate120(i: int, j: int, k: int) -> tuple[int, int, int]:
    return k, i, j


def rotate240(i: int, j: int, k: int) -> tuple[int, int, int]:
    return j, k, i


def flip_jk(i: int, j: int, k: int) -> tuple[int, int, int]:
    return i, k, j


def flip_ij(i: int, j: int, k: int) -> tuple[int, int, int]:
    return j, i, k


def flip_ik(i: int, j: int, k: int) -> tuple[int, int, int]:
    return k, j, i


class AugmentationWrapper(gymnasium.Wrapper):
    """
    Randomly applies one of six transformations (noop, rotate120, rotate240, 
    flip_jk, flip_ij, flip_ik) to the observation and actions for a full episode.
    """

    def __init__(self, env: gymnasium.Env, transform: str = None):
        super().__init__(env)
        self._transform_maps = self._generate_maps()
        if transform is not None and transform not in self._transform_maps:
            raise ValueError(f"Invalid transform '{transform}'. Must be one of {list(self._transform_maps.keys())}.")
        self._fixed_transform = transform
        self._current_transform = transform or "noop"
        self._current_map = self._transform_maps[self._current_transform]

    @staticmethod
    def _generate_maps() -> dict:
        maps = {}
        n = 6
        transforms = [noop, rotate120, rotate240, flip_jk, flip_ij, flip_ik]

        for t in transforms:
            # For each transform, precompute the inverse index mapping
            # map[new_index] = old_index
            m = np.zeros(len(_ALL_CELLS), dtype=np.int32)
            for row in range(n):
                for col in range(row + 1):
                    new_idx = row * (row + 1) // 2 + col

                    # New space 3-axis coordinates
                    u_new, v_new, w_new = row_col_to_ijk(row, col)

                    # Apply inverse permutation to fetch original coordinates
                    u, v, w = t(u_new, v_new, w_new)

                    old_row, old_col = ijk_to_row_col(u, v, w)
                    old_idx = old_row * (old_row + 1) // 2 + old_col

                    m[new_idx] = old_idx
            maps[t.__name__] = m
        return maps

    def reset(self, *, seed=None, options=None):
        obs, info = super().reset(seed=seed, options=options)
        if self._fixed_transform is not None:
            self._current_transform = self._fixed_transform
        else:
            transforms = list(self._transform_maps.keys())
            self._current_transform = self.np_random.choice(transforms)
        self._current_map = self._transform_maps[self._current_transform]
        info["augmentation.transform"] = self._current_transform
        return obs[self._current_map], info

    def step(self, action):
        real_action = self._current_map[action]
        obs, reward, terminated, truncated, info = super().step(real_action)
        info["augmentation.transform"] = self._current_transform
        return obs[self._current_map], reward, terminated, truncated, info

    def action_masks(self) -> np.ndarray:
        # Unwrapped ensures we find 'action_masks' even if there are 
        # other standard wrappers between this and BlackHoleEnv.
        if hasattr(self.unwrapped, "action_masks"):
            return self.unwrapped.action_masks()[self._current_map]
        return np.ones(self.action_space.n, dtype=bool)
