import gymnasium

from black_hole_env.envs.black_hole_game import Board
from black_hole_env.envs.black_hole_world import _ALL_CELLS


def get_opponent_action(observation, env, board: Board):
    remaining_cells = [i for i in range(len(observation)) if observation[i] == 0]
    if len(remaining_cells) > 2:
        # Pick randomly from available cells
        return int(env.np_random.choice(remaining_cells))
    else:
        # Easy to be smart on the last move
        play1 = _ALL_CELLS[remaining_cells[0]]
        play2 = _ALL_CELLS[remaining_cells[1]]
        # Opponent wants the lowest score.
        if board.play(play1.row, play1.col).score() < board.play(play2.row, play2.col).score():
            return remaining_cells[0]
        else:
            return remaining_cells[1]


class OpponentWrapper(gymnasium.Wrapper):
    """
    Wraps a 2-player environment into a 1-player environment
    by simulating the opponent's turn immediately after the agent's.
    Also alternates who goes first so the agent learns to play as Player 1 and Player 2.
    """

    def __init__(self, env, opponent_policy=None):
        super().__init__(env)
        self.opponent_policy = opponent_policy or get_opponent_action
        self.agent_is_player_1 = True

    def reset(self, seed=None, **kwargs):
        obs, info = super().reset(seed=seed, **kwargs)

        # 50/50 chance to play as Player 1 or Player 2
        self.agent_is_player_1 = self.np_random.choice([True, False])

        if not self.agent_is_player_1:
            # Opponent makes the first move
            # Agent is P2, so Opponent is P1. P1 sees the raw board (its pieces are positive).
            opp_obs = obs
            opp_action = self.opponent_policy(opp_obs, self.env, info['board'])
            obs, _, terminated, truncated, info = self.env.step(opp_action)

        info['agent_is_player_1'] = self.agent_is_player_1
        info['agent_slot'] = 1 if self.agent_is_player_1 else 2
        return self._format_obs(obs), info

    def step(self, action):
        # 1. Agent takes their turn
        obs, reward, terminated, truncated, info = self.env.step(action)

        # 2. If the agent's move ends the game, return immediately
        if terminated or truncated:
            info['agent_is_player_1'] = self.agent_is_player_1
            info['agent_slot'] = 1 if self.agent_is_player_1 else 2
            return self._format_obs(obs), self._format_reward(reward), terminated, truncated, info

        # 3. Opponent takes their turn
        # If agent is P1, opponent is P2 (needs inverted board). If agent is P2, opponent is P1 (needs raw board).
        opp_obs = -obs if self.agent_is_player_1 else obs
        opp_action = self.opponent_policy(opp_obs, self.env, info['board'])
        obs, opp_reward, terminated, truncated, info = self.env.step(opp_action)

        if truncated:
            print("Opponent made an illegal move.")

        # Combine rewards
        total_step_reward = reward + opp_reward

        info['agent_is_player_1'] = self.agent_is_player_1
        info['agent_slot'] = 1 if self.agent_is_player_1 else 2
        return self._format_obs(obs), self._format_reward(total_step_reward), terminated, truncated, info

    def _format_reward(self, reward):
        # SB3 agents ALWAYS want to maximize reward.
        return reward if self.agent_is_player_1 else -reward

    def _format_obs(self, obs):
        # Invert the board so the agent always sees its own pieces as positive
        return obs if self.agent_is_player_1 else -obs
