from io import StringIO

import gymnasium
import numpy as np
from gymnasium import spaces

from black_hole_env.envs.black_hole_game import print_board
from black_hole_env.envs.mutable_black_hole_game import Board

PLAYER_1_PLANES = range(0, 10)
PLAYER_2_PLANES = range(10, 20)
EMPTY_SPOTS_PLANE = 20
VALID_BOARD_MASK_PLANE = 21
CURRENT_TURN_PLANE = 22
# v1 planes
P1_SAFE_PLANE = 23
P2_SAFE_PLANE = 24
SCORE_PLANE = 25

class BlackHolePlaneEnv(gymnasium.Env):
    metadata = {"render_modes": ["ansi", "human", "rgb_array"], "render_fps": 60}

    def __init__(self, render_mode=None, jiggle_steps=0, sparse_scoring=False,
                 minmax_threshold=9, obs_version=0):
        super().__init__()
        assert render_mode is None or render_mode in self.metadata["render_modes"]
        self.render_mode = render_mode
        self.jiggle_steps = jiggle_steps
        self.minmax_threshold = minmax_threshold
        self.obs_version = obs_version

        self.board = Board(_sparse_scoring=sparse_scoring)
        self.sparse_scoring = sparse_scoring

        if obs_version == 1:
            self.observation_space = spaces.Box(low=-1, high=1, shape=(26, 6, 6), dtype=np.float32)
        else:
            self.observation_space = spaces.Box(low=0, high=1, shape=(23, 6, 6), dtype=np.int8)

        self.action_space = spaces.Discrete(36)

        # Map 36-element flattened 6x6 grid to 21-element lower triangle 
        mapping = np.full((6, 6), -1, dtype=np.int8)
        mapping[np.tril_indices(6)] = np.arange(21)
        self._action_to_board_index = mapping.flatten()

        # Reverse mapping for minimax moves
        self._board_index_to_action = np.zeros(21, dtype=np.int32)
        for i in range(36):
            bi = self._action_to_board_index[i]
            if bi != -1:
                self._board_index_to_action[bi] = i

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
                        board_action, _ = maxmin(self.board, shuffle=True)
                    else:
                        board_action, _ = minmax(self.board, shuffle=True)
                else:
                    valid_actions = np.where(self.action_masks())[0]
                    action = self.np_random.choice(valid_actions)
                    board_action = self._action_to_board_index[action]

                self.board = self.board.play_direct(board_action)

            # If we're deep enough to check fairness, do so.
            # Avoid states where the outcome is guaranteed no matter what the player does.
            moves_remaining = 21 - self.board.filled
            if 0 < moves_remaining <= self.minmax_threshold:
                scorer = win_or_loss if self.sparse_scoring else None
                
                # Check all possible moves from this state
                valid_moves = np.where(self.action_masks())[0]
                outcomes = set()
                for move in valid_moves:
                    board_index = self._action_to_board_index[move]
                    if board_index == -1: continue
                    
                    self.board.play_direct(board_index)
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
        board_action = self._action_to_board_index[action]
        
        if board_action == -1:
            # Gracefully handle the agent picking an invalid corner of the 6x6 matrix
            return self._get_obs(), -100.0, True, False, {"board": self.board, "error": "Invalid out-of-bounds action"}

        self.board = self.board.play_direct(board_action)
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
        if self.obs_version == 1:
            return self._get_obs_v1()
        return self._get_obs_v0()

    def _get_obs_v0(self):
        cells = self.board.dangerous_cells
        cells_as_grid = np.zeros((6, 6), dtype=np.int8)
        cells_as_grid[np.tril_indices(6)] = cells

        player1_planes = [(cells_as_grid == i).astype(np.int8) for i in range(1, 11)]
        player2_planes = [(cells_as_grid == -i).astype(np.int8) for i in range(1, 11)]
        valid_plane = np.tri(6, 6, dtype=np.int8)
        empty_plane = ((cells_as_grid == 0) & (valid_plane == 1)).astype(np.int8)
        turn_plane = np.full((6, 6), 1 if self.board.next_move() > 0 else 0, dtype=np.int8)

        return np.array([*player1_planes, *player2_planes, empty_plane, valid_plane, turn_plane], dtype=np.int8)

    def _get_obs_v1(self):
        cells = np.asarray(self.board.dangerous_cells)
        opens = np.asarray(self.board.open_counts)
        safe = (opens == 0) & (cells != 0)

        cells_grid = np.zeros((6, 6), dtype=np.float32)
        cells_grid[np.tril_indices(6)] = cells
        safe_grid = np.zeros((6, 6), dtype=bool)
        safe_grid[np.tril_indices(6)] = safe

        open_grid = np.where(safe_grid, 0.0, cells_grid)  # identity hidden for safe pieces
        player1_planes = [(open_grid == i).astype(np.float32) for i in range(1, 11)]
        player2_planes = [(open_grid == -i).astype(np.float32) for i in range(1, 11)]
        valid_plane = np.tri(6, 6, dtype=np.float32)
        empty_plane = ((cells_grid == 0) & (valid_plane == 1)).astype(np.float32)
        turn_plane = np.full((6, 6), 1.0 if self.board.next_move() > 0 else 0.0, dtype=np.float32)
        p1_safe_plane = (safe_grid & (cells_grid > 0)).astype(np.float32)
        p2_safe_plane = (safe_grid & (cells_grid < 0)).astype(np.float32)
        score_plane = np.full((6, 6), self.board.banked_score / 55.0, dtype=np.float32)

        return np.array([*player1_planes, *player2_planes, empty_plane, valid_plane, turn_plane,
                         p1_safe_plane, p2_safe_plane, score_plane], dtype=np.float32)

    def action_masks(self) -> np.ndarray:
        """
        Returns a boolean mask of valid actions. 
        True means the action is valid (the cell is empty).
        This is used by sb3-contrib's MaskablePPO.
        """
        cells = self.board.dangerous_cells
        # Each row is one element longer than previous row, first row is 1 element, last row is six elements.
        # The grid will have between 0 and 5 irrelevant elements.
        cells_as_grid = np.zeros((6, 6), dtype=np.int8)
        cells_as_grid[np.tril_indices(6)] = cells

        valid_plane = np.tri(6, 6, dtype=np.bool)

        # Empty spots (must be valid spots, otherwise padded 0s get confused for empty cells)
        empty_plane = (cells_as_grid == 0) & valid_plane


        return empty_plane.flatten()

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
    env = BlackHolePlaneEnv()

    done = False
    observation, info = env.reset()
    while not done:
        print(observation)
        print_board(env.board)

        player1_turn = observation[CURRENT_TURN_PLANE].any() == 1
        if player1_turn:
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
