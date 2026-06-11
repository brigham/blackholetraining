from io import StringIO

import gymnasium
import numpy as np
from gymnasium import spaces

from black_hole_env.envs.black_hole_game import print_board
from black_hole_env.envs.mutable_black_hole_game import Board


class BlackHoleEnv(gymnasium.Env):
    metadata = {"render_modes": ["ansi", "human", "rgb_array"], "render_fps": 60}

    def __init__(self, render_mode=None, jiggle_steps=0, sparse_scoring=False, minmax_threshold=9):
        assert render_mode is None or render_mode in self.metadata["render_modes"]
        self.render_mode = render_mode
        self.jiggle_steps = jiggle_steps
        self.minmax_threshold = minmax_threshold

        self.board = Board(_sparse_scoring=sparse_scoring)
        self.sparse_scoring = sparse_scoring

        # Using Box to represent an array of the board state.
        # Note: You should adjust 'low' and 'high' to match the actual minimum 
        # and maximum possible values a cell can have in your game.
        self.observation_space = spaces.Box(
            low=-10, high=10, shape=(21,), dtype=np.int32
        )

        self.action_space = spaces.Discrete(21)

        if self.render_mode is not None:
            from black_hole_env.envs.black_hole_renderer import BlackHoleRenderer
            self.renderer = BlackHoleRenderer(self.render_mode, self.metadata["render_fps"])
        self.q_values = None

    def reset(self, seed=None, options=None):
        super().reset(seed=seed)

        from black_hole.minmax import maxmin, minmax, win_or_loss

        for retry in range(20):
            self.board = Board(_sparse_scoring=self.sparse_scoring)

            # Advance the board by `jiggle_steps` random valid moves
            for _ in range(self.jiggle_steps):
                if self.board.is_game_over():
                    break

                moves_remaining = 21 - self.board.filled
                if moves_remaining <= self.minmax_threshold:
                    if self.board.next_move_value > 0:
                        action, _ = maxmin(self.board, shuffle=True)
                    else:
                        action, _ = minmax(self.board, shuffle=True)
                else:
                    valid_actions = np.where(self.action_masks())[0]
                    action = self.np_random.choice(valid_actions)

                self.board = self.board.play_direct(action)

            # If we're deep enough to check fairness, do so.
            # Avoid states where the outcome is guaranteed no matter what the player does.
            moves_remaining = 21 - self.board.filled
            if 0 < moves_remaining <= self.minmax_threshold:
                scorer = win_or_loss if self.sparse_scoring else None
                
                # Check all possible moves from this state
                valid_moves = np.where(self.action_masks())[0]
                outcomes = set()
                for move in valid_moves:
                    self.board.play_direct(move)
                    if self.board.next_move_value > 0:
                        _, val = maxmin(self.board, scorer=scorer)
                    else:
                        _, val = minmax(self.board, scorer=scorer)
                    self.board.undo()
                    outcomes.add(val)
                    if len(outcomes) > 1:
                        break
                
                if len(outcomes) <= 1:
                    continue  # All moves lead to the same outcome, retry

            break

        self.q_values = None
        if self.render_mode == "human":
            self.renderer.render(self.board, q_values=self.q_values)

        return self._get_obs(), {"board": self.board}

    def step(self, action):
        truncated = False
        initial_score = self.board.score()
        try:
            self.board = self.board.play_direct(action)
        except ValueError as e:
            if str(e) in ["FilledCellError", "OutOfBoundsError"]:
                truncated = True
            else:
                raise e
        terminated = self.board.is_game_over()
        reward = float(self.board.score() - initial_score) if not truncated else -100
        if terminated and self.sparse_scoring:
            reward = -1.0 if reward < 0 else 1.0 if reward > 0 else 0.0
        observation = self._get_obs()
        info = {"board": self.board}

        if self.render_mode == "human":
            self.renderer.render(self.board, q_values=self.q_values)

        return observation, reward, terminated, truncated, info

    def _get_obs(self):
        # Explicitly setting the dtype to match the observation space
        return np.array(self.board.dangerous_cells, dtype=np.int32)

    def action_masks(self) -> np.ndarray:
        """
        Returns a boolean mask of valid actions. 
        True means the action is valid (the cell is empty).
        This is used by sb3-contrib's MaskablePPO.
        """
        return np.array([val == 0 for val in self.board.dangerous_cells], dtype=bool)

    def render(self, q_values=None):
        render_q_values = q_values if q_values is not None else self.q_values
        if self.render_mode == "ansi":
            ss = StringIO()
            print_board(self.board, ss)
            return ss
        elif self.render_mode in ["human", "rgb_array"]:
            return self.renderer.render(self.board, q_values=render_q_values)
        return None

    def close(self):
        if hasattr(self, "renderer") and self.renderer:
            self.renderer.close()

def game_loop(player1, player2):
    env = BlackHoleEnv()

    done = False
    observation, info = env.reset()
    while not done:
        print_board(env.board)

        if len(np.where(observation == 0)[0]) % 2 == 0:
            action = player1(observation, env, env.board)
        else:
            action = player2(observation, env, env.board)

        observation, reward, terminated, truncated, info = env.step(action)
        done = terminated or truncated

    print_board(env.board)
    score = env.board.score()
    if score > 0:
        print('1st player won by', score, 'points!')
    elif score < 0:
        print('2nd player won by', -score, 'points!')
    else:
        print('It was a tie.')


