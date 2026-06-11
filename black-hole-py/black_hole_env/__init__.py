from gymnasium.envs.registration import register

register(
    id="black_hole_env/BlackHoleEnv-v0",
    entry_point="black_hole_env.envs:BlackHoleEnv",
)
register(
    id="black_hole_env/BlackHolePlaneEnv-v0",
    entry_point="black_hole_env.envs:BlackHolePlaneEnv",
)
register(
    id="black_hole_env/BlackHolePlaneEnv-v1",
    entry_point="black_hole_env.envs:BlackHolePlaneEnv",
    kwargs={"obs_version": 1},
)
