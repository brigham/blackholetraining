import gymnasium
import numpy as np

from black_hole_env.envs.black_hole_game import Board
from black_hole_env.envs.black_hole_plane_env import CURRENT_TURN_PLANE, VALID_BOARD_MASK_PLANE


def get_plane_opponent_action(observation, env, board: Board):
    # Flatten the 6x6 plane into a 1D array (size 36) to match the action space
    valid_mask_1d = observation[VALID_BOARD_MASK_PLANE].flatten()

    # Combine with the environment's action mask.
    action_masks = env.unwrapped.action_masks()

    playable = np.where(action_masks, valid_mask_1d, 0)

    # Get the 1D indices (0-35) where the mask is non-zero
    remaining_cells = playable.nonzero()[0].tolist()

    # if len(remaining_cells) > 2:
    # Pick randomly from available cells
    return int(env.np_random.choice(remaining_cells))
    # elif len(remaining_cells) == 2:
    #     # Easy to be smart on the last move
    #     play1 = remaining_cells[0]
    #     play2 = remaining_cells[1]
    #     # Opponent wants the lowest score.
    #     if board.play_direct(play1).score() < board.play_direct(play2).score():
    #         return play1
    #     else:
    #         return play2
    # else:
    #     # Fallback for when there's only 1 (or 0) cells left
    #     return remaining_cells[0] if remaining_cells else 0


class PlaneOpponentWrapper(gymnasium.Wrapper):
    """
    Wraps a 2-player environment into a 1-player environment
    by simulating the opponent's turn immediately after the agent's.
    Also alternates who goes first so the agent learns to play as Player 1 and Player 2.
    """

    def __init__(self, env, opponent_policy=None, forced_player: int = None):
        super().__init__(env)
        self.opponent_policy = opponent_policy or get_plane_opponent_action
        self.agent_is_player_1 = forced_player is None or forced_player == 1
        self.forced_player = forced_player

    def reset(self, seed=None, **kwargs):
        obs, info = super().reset(seed=seed, **kwargs)

        # 50/50 chance to play as Player 1 or Player 2
        self.agent_is_player_1 = self.np_random.choice(
            [True, False]) if self.forced_player is None else self.forced_player == 1

        # The board starts with 21 empty cells and Player 1 goes first.
        is_p1_turn = obs[CURRENT_TURN_PLANE].any() == 1

        # The agent takes the current turn if they represent the player whose turn it is
        agent_turn = (self.agent_is_player_1 == is_p1_turn)

        if not agent_turn:
            # Opponent makes the next move
            opp_action = self.opponent_policy(obs, self.env, info['board'])
            obs, _, terminated, truncated, info = self.env.step(opp_action)

        info['agent_is_player_1'] = self.agent_is_player_1
        info['agent_slot'] = 1 if self.agent_is_player_1 else 2
        return obs, info

    def step(self, action):
        # 1. Agent takes their turn
        obs, reward, terminated, truncated, info = self.env.step(action)

        # 2. If the agent's move ends the game, return immediately
        if terminated or truncated:
            if reward == -100:
                print("Agent made an illegal move.")
            info['agent_is_player_1'] = self.agent_is_player_1
            info['agent_slot'] = 1 if self.agent_is_player_1 else 2
            # Invert the board so the agent always sees its own pieces as positive
            pass
            return obs, self._format_reward(reward), terminated, truncated, info

        # 3. Opponent takes their turn
        # If agent is P1, opponent is P2 (needs inverted board). If agent is P2, opponent is P1 (needs raw board).
        opp_action = self.opponent_policy(obs, self.env, info['board'])
        obs, opp_reward, terminated, truncated, info = self.env.step(opp_action)

        if opp_reward == -100:
            print("Opponent made an illegal move.")

        # Combine rewards
        total_step_reward = reward + opp_reward

        info['agent_is_player_1'] = self.agent_is_player_1
        info['agent_slot'] = 1 if self.agent_is_player_1 else 2
        # Invert the board so the agent always sees its own pieces as positive
        pass
        return obs, self._format_reward(total_step_reward), terminated, truncated, info

    def action_masks(self):
        return self.env.unwrapped.action_masks()

    def _format_reward(self, reward):
        # The wrapped agent maximizes reward from its own perspective.
        if reward == -100:
            return reward
        return reward if self.agent_is_player_1 else -reward
