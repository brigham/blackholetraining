from typing import Any

import gymnasium
import black_hole_env # noqa: F401  (imported for side effect: registers the environment)
from black_hole_env.wrappers import OpponentWrapper, get_opponent_action

def main():
    env = gymnasium.make('black_hole_env/BlackHoleEnv-v0', render_mode='human')
    env = OpponentWrapper(env, get_opponent_action)

    observation, info = env.reset()
    print(f"Starting observation: {observation}")

    episode_over = False
    total_reward = 0

    while not episode_over:
        action = sample_move(env, observation)



        # Take the action and see what happens
        observation, reward, terminated, truncated, info = env.step(action)
        print(f"Observation: {observation}")

        episode_over = terminated or truncated
        total_reward += reward

    print(f"Episode finished! Total reward: {total_reward}")
    input()
    env.close()

PURE_RANDOM = False

def sample_move(env: OpponentWrapper, observation) -> Any:
    if PURE_RANDOM:
        return env.action_space.sample()
    while True:
        smp = env.action_space.sample()
        if observation[smp] == 0:
            action = smp
            break
    return action


if __name__ == '__main__':
    main()
