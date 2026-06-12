import gymnasium
import numpy as np

from black_hole_env.wrappers.augmentation_wrapper import AugmentationWrapper

GRID_SIZE = 6
N_ACTIONS = 36


def lift_to_grid_maps() -> dict[str, np.ndarray]:
    """Lift the 21-cell triangle permutations to 36-cell flattened-grid permutations.

    Triangle cell n (0..20) lives at flat grid index tril_r[n]*6 + tril_c[n]; the 15
    out-of-triangle indices map to themselves.
    """
    tril_r, tril_c = np.tril_indices(GRID_SIZE)
    grid_idx = tril_r * GRID_SIZE + tril_c
    maps = {}
    for name, m21 in AugmentationWrapper._generate_maps().items():
        m36 = np.arange(N_ACTIONS, dtype=np.int32)
        m36[grid_idx] = grid_idx[m21]
        maps[name] = m36
    return maps


class PlaneAugmentationWrapper(gymnasium.Wrapper):
    """
    Randomly applies one of six triangle symmetries (noop, rotate120, rotate240,
    flip_jk, flip_ij, flip_ik) to the (C, 6, 6) plane observation and the 36-cell
    action space for a full episode. Plane-env counterpart of AugmentationWrapper.
    """

    def __init__(self, env: gymnasium.Env, transform: str = None):
        super().__init__(env)
        self._transform_maps = lift_to_grid_maps()
        if transform is not None and transform not in self._transform_maps:
            raise ValueError(f"Invalid transform '{transform}'. Must be one of {list(self._transform_maps.keys())}.")
        self._fixed_transform = transform
        self._current_transform = transform or "noop"
        self._current_map = self._transform_maps[self._current_transform]

    def _transform_obs(self, obs: np.ndarray) -> np.ndarray:
        channels = obs.shape[0]
        return obs.reshape(channels, N_ACTIONS)[:, self._current_map].reshape(obs.shape)

    def reset(self, *, seed=None, options=None):
        obs, info = super().reset(seed=seed, options=options)
        if self._fixed_transform is not None:
            self._current_transform = self._fixed_transform
        else:
            transforms = list(self._transform_maps.keys())
            self._current_transform = self.np_random.choice(transforms)
        self._current_map = self._transform_maps[self._current_transform]
        info["augmentation.transform"] = self._current_transform
        return self._transform_obs(obs), info

    def step(self, action):
        real_action = int(self._current_map[action])
        obs, reward, terminated, truncated, info = super().step(real_action)
        info["augmentation.transform"] = self._current_transform
        return self._transform_obs(obs), reward, terminated, truncated, info

    def action_masks(self) -> np.ndarray:
        if hasattr(self.unwrapped, "action_masks"):
            return self.unwrapped.action_masks()[self._current_map]
        return np.ones(self.action_space.n, dtype=bool)
