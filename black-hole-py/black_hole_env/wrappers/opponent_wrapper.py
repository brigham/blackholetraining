import gymnasium


def get_opponent_action(observation, env):
    remaining_cells = len([i for i in range(len(observation)) if observation[i] == 0])
    if remaining_cells > 2:
        # Pick randomly until the end.
        while True:
            smp = env.action_space.sample()
            if observation[smp] == 0:
                return smp



class OpponentWrapper(gymnasium.Wrapper):
    """
    Wraps a 2-player environment into a 1-player environment
    by simulating the opponent's turn immediately after the agent's.
    """
    def __init__(self, env, opponent_policy):
        super().__init__(env)
        self.opponent_policy = opponent_policy

    def step(self, action):
        # 1. Agent takes their turn
        obs, reward, terminated, truncated, info = self.env.step(action)

        # 2. If the agent's move ends the game, return immediately
        if terminated or truncated:
            return obs, reward, terminated, truncated, info

        # 3. Opponent takes their turn
        opp_action = self.opponent_policy(obs, self.env)
        obs, opp_reward, terminated, truncated, info = self.env.step(opp_action)

        if truncated:
            print("Opponent made an illegal move.")

        # Combine rewards (modify based on your game's zero-sum reward structure if needed)
        total_step_reward = reward + opp_reward

        return obs, total_step_reward, terminated, truncated, info

