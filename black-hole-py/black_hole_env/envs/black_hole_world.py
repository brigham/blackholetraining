from io import StringIO

import gymnasium
import numpy as np
from gymnasium import spaces

from black_hole_env.envs import black_hole_game

_ALL_CELLS = [
    black_hole_game.Cell(i, j)
    for i in range(6)
    for j in range(i + 1)
]


class BlackHoleEnv(gymnasium.Env):
    metadata = {"render_modes": ["ansi"], "render_fps": 4}

    def __init__(self, render_mode=None):
        assert render_mode is None or render_mode in self.metadata["render_modes"]
        self.render_mode = render_mode

        self.board = black_hole_game.Board()

        # Using Box to represent an array of the board state.
        # Note: You should adjust 'low' and 'high' to match the actual minimum 
        # and maximum possible values a cell can have in your game.
        self.observation_space = spaces.Box(
            low=-10, high=10, shape=(len(_ALL_CELLS),), dtype=np.int32
        )

        self.action_space = spaces.Discrete(len(_ALL_CELLS))

    def reset(self, seed=None, options=None):
        super().reset(seed=seed)
        self.board = black_hole_game.Board()
        return self._get_obs(), {}

    def step(self, action):
        cell = _ALL_CELLS[action]
        truncated = False
        try:
            self.board = self.board.play(cell.row, cell.col)
        except black_hole_game.FilledCellError:
            truncated = True
        terminated = self.board.is_game_over()
        reward = float(self.board.score()) if terminated else -0.5 if truncated else 0.0
        observation = self._get_obs()
        info = {}
        return observation, reward, terminated, truncated, info

    def _get_obs(self):
        # Explicitly setting the dtype to match the observation space
        return np.array([self.board.at(i.row, i.col) for i in _ALL_CELLS], dtype=np.int32)

    def render(self):
        if self.render_mode == "ansi":
            ss = StringIO()
            black_hole_game.print_board(self.board, ss)
            return ss
        return None
