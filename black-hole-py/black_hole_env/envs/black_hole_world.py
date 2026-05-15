from io import StringIO

import gymnasium
import numpy as np
import pygame
from gymnasium import spaces

from black_hole_env.envs import black_hole_game

_ALL_CELLS = [
    black_hole_game.Cell(row, col)
    for row in range(6)
    for col in range(row + 1)
]


class BlackHoleRenderer:
    BLOCK_WIDTH = 150
    BLOCK_HEIGHT = 50
    WINDOW_SIZE = (BLOCK_WIDTH * 6, BLOCK_HEIGHT * 6)

    def __init__(self, render_mode, render_fps):
        self.render_mode = render_mode
        self.render_fps = render_fps
        self.window = None
        self.clock = None

        if self.render_mode in ["human", "rgb_array"]:
            pygame.init()
            pygame.font.init()
            self.font = pygame.font.Font(None, 36)
            self.small_font = pygame.font.Font(None, 24)

        if self.render_mode == "human":
            pygame.display.init()
            self.window = pygame.display.set_mode(self.WINDOW_SIZE)
            self.clock = pygame.time.Clock()

    def render(self, board, q_values=None):
        if self.render_mode not in ["human", "rgb_array"]:
            return None

        if q_values is not None:
            valid_qs = [
                q_values[i * (i + 1) // 2 + j]
                for i in range(6) for j in range(i + 1)
                if board.at(i, j) == 0
            ]
            min_q = min(valid_qs) if valid_qs else 0
            max_q = max(valid_qs) if valid_qs else 0

        canvas = pygame.Surface(self.WINDOW_SIZE)
        canvas.fill((255, 255, 255))
        for i in range(6):
            x_offset = (self.WINDOW_SIZE[0] - self.BLOCK_WIDTH * (i + 1)) / 2
            y_offset = self.BLOCK_HEIGHT * i
            for j in range(i + 1):
                cell_value = board.at(i, j)
                action_idx = i * (i + 1) // 2 + j
                if cell_value == 0:
                    if q_values is not None:
                        q_val = q_values[action_idx]
                        norm_q = (q_val - min_q) / (max_q - min_q) if max_q > min_q else 0.5
                        # Heatmap: Blue (low) to Red (high)
                        color = (int(255 * norm_q), 0, int(255 * (1 - norm_q)))
                    else:
                        color = (0, 0, 0)
                elif cell_value > 0:
                    color = (0, 255, 0)
                else:
                    color = (255, 0, 0)
                pygame.draw.rect(
                    canvas,
                    color,
                    pygame.Rect(x_offset + j * self.BLOCK_WIDTH, y_offset, self.BLOCK_WIDTH, self.BLOCK_HEIGHT))
                # Draw the value in white text centered in the block if not zero
                if cell_value != 0:
                    text_surface = self.font.render(str(cell_value), True, (255, 255, 255))
                    center_x = x_offset + j * self.BLOCK_WIDTH + self.BLOCK_WIDTH // 2
                    center_y = y_offset + self.BLOCK_HEIGHT // 2
                    text_rect = text_surface.get_rect(center=(center_x, center_y))
                    canvas.blit(text_surface, text_rect)
                elif q_values is not None:
                    # Draw the Q-value text in empty cells
                    q_val = q_values[action_idx]
                    text_surface = self.small_font.render(f"{q_val:.2f}", True, (255, 255, 255))
                    center_x = x_offset + j * self.BLOCK_WIDTH + self.BLOCK_WIDTH // 2
                    center_y = y_offset + self.BLOCK_HEIGHT // 2
                    text_rect = text_surface.get_rect(center=(center_x, center_y))
                    canvas.blit(text_surface, text_rect)

        if self.render_mode == "human":
            # The following line copies our drawings from `canvas` to the visible window
            self.window.blit(canvas, canvas.get_rect())
            pygame.event.pump()
            pygame.display.update()
            self.clock.tick(self.render_fps)
            return None
        else:  # rgb_array
            return np.transpose(
                np.array(pygame.surfarray.pixels3d(canvas)), axes=(1, 0, 2)
            )

    def close(self):
        if self.window is not None:
            pygame.display.quit()
        if self.render_mode in ["human", "rgb_array"]:
            pygame.quit()


class BlackHoleEnv(gymnasium.Env):
    metadata = {"render_modes": ["ansi", "human", "rgb_array"], "render_fps": 60}

    def __init__(self, render_mode=None, jiggle_steps=0, sparse_scoring = False):
        assert render_mode is None or render_mode in self.metadata["render_modes"]
        self.render_mode = render_mode
        self.jiggle_steps = jiggle_steps

        self.board = black_hole_game.Board(_sparse_scoring=sparse_scoring)
        self.sparse_scoring = sparse_scoring

        # Using Box to represent an array of the board state.
        # Note: You should adjust 'low' and 'high' to match the actual minimum 
        # and maximum possible values a cell can have in your game.
        self.observation_space = spaces.Box(
            low=-10, high=10, shape=(len(_ALL_CELLS),), dtype=np.int32
        )

        self.action_space = spaces.Discrete(len(_ALL_CELLS))

        self.renderer = BlackHoleRenderer(self.render_mode, self.metadata["render_fps"])
        self.q_values = None

    def reset(self, seed=None, options=None):
        super().reset(seed=seed)
        self.board = black_hole_game.Board(_sparse_scoring=self.sparse_scoring)

        # Advance the board by `jiggle_steps` random valid moves
        for _ in range(self.jiggle_steps):
            if self.board.is_game_over():
                break
            valid_actions = np.where(self.action_masks())[0]
            action = self.np_random.choice(valid_actions)
            cell = _ALL_CELLS[action]
            self.board = self.board.play(cell.row, cell.col)

        self.q_values = None
        if self.render_mode == "human":
            self.renderer.render(self.board, q_values=self.q_values)

        return self._get_obs(), {"board": self.board}

    def step(self, action):
        cell = _ALL_CELLS[action]
        truncated = False
        initial_score = self.board.score()
        # try:
        self.board = self.board.play(cell.row, cell.col)
        # except black_hole_game.FilledCellError:
        #     truncated = True
        terminated = self.board.is_game_over()
        reward = float(self.board.score() - initial_score) if not truncated else -100
        if terminated and self.sparse_scoring:
            reward = -1.0 if reward < 0 else 1.0 if reward > 0 else 0.5
        observation = self._get_obs()
        info = {"board": self.board}

        if self.render_mode == "human":
            self.renderer.render(self.board, q_values=self.q_values)
            
        return observation, reward, terminated, truncated, info

    def _get_obs(self):
        # Explicitly setting the dtype to match the observation space
        return np.array([self.board.at(i.row, i.col) for i in _ALL_CELLS], dtype=np.int32)

    def action_masks(self) -> np.ndarray:
        """
        Returns a boolean mask of valid actions. 
        True means the action is valid (the cell is empty).
        This is used by sb3-contrib's MaskablePPO.
        """
        return np.array([self.board.at(c.row, c.col) == 0 for c in _ALL_CELLS], dtype=bool)

    def render(self, q_values=None):
        render_q_values = q_values if q_values is not None else self.q_values
        if self.render_mode == "ansi":
            ss = StringIO()
            black_hole_game.print_board(self.board, ss)
            return ss
        elif self.render_mode in ["human", "rgb_array"]:
            return self.renderer.render(self.board, q_values=render_q_values)
        return None

    def close(self):
        if hasattr(self, "renderer"):
            self.renderer.close()
