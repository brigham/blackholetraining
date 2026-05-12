from gymnasium.envs.registration import register

register(
    id="black_hole_env/BlackHoleEnv-v0",
    entry_point="black_hole_env.envs:BlackHoleEnv",
)
