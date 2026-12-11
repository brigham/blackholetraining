import gymnasium

from black_hole_env.envs.black_hole_game import Board


def get_opponent_action(observation, env, board: Board):
    remaining_cells = [i for i in range(len(observation)) if observation[i] == 0]
    if len(remaining_cells) > 2:
        # Pick randomly from available cells
        return int(env.np_random.choice(remaining_cells))
    else:
        # Easy to be smart on the last move
        play1 = remaining_cells[0]
        play2 = remaining_cells[1]
        # Opponent wants the lowest score.
        board.play_direct(play1)
        score1 = board.score()
        board.undo()

        board.play_direct(play2)
        score2 = board.score()
        board.undo()

        if score1 < score2:
            return remaining_cells[0]
        else:
            return remaining_cells[1]



class OpponentWrapper(gymnasium.Wrapper):
    """
    Wraps a 2-player environment into a 1-player environment
    by simulating the opponent's turn immediately after the agent's.
    Also alternates who goes first so the agent learns to play as Player 1 and Player 2.
    """

    def __init__(self, env, opponent_policy=None, forced_player: int = None):
        super().__init__(env)
        self.opponent_policy = opponent_policy or get_opponent_action
        self.agent_is_player_1 = forced_player is None or forced_player == 1
        self.forced_player = forced_player

    def reset(self, seed=None, **kwargs):
        obs, info = super().reset(seed=seed, **kwargs)

        # 50/50 chance to play as Player 1 or Player 2
        self.agent_is_player_1 = self.np_random.choice(
            [True, False]) if self.forced_player is None else self.forced_player == 1

        # Determine whose turn it is based on the number of empty cells
        empty_cells = sum(1 for x in obs if x == 0)
        # The board starts with 21 empty cells and Player 1 goes first.
        is_p1_turn = (empty_cells % 2 == 1)

        # The agent takes the current turn if they represent the player whose turn it is
        agent_turn = (self.agent_is_player_1 == is_p1_turn)

        if not agent_turn:
            # Opponent makes the next move
            # If agent is P1, opponent is P2 (needs inverted board). If agent is P2, opponent is P1 (needs raw board).
            opp_obs = -obs if self.agent_is_player_1 else obs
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
        # The wrapped agent maximizes reward from its own perspective.
        if reward == -100:
            return reward
        return reward if self.agent_is_player_1 else -reward

    def _format_obs(self, obs):
        # Invert the board so the agent always sees its own pieces as positive
        return obs if self.agent_is_player_1 else -obs
