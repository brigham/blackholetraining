import unittest

import numpy as np

from black_hole_env.envs import BlackHoleEnv


class BlackHoleEnvTestCase(unittest.TestCase):
    def test_reset(self):
        env = BlackHoleEnv()
        obs, _ = env.reset(seed=100)
        self.assertEqual(obs.tolist(), [0] * 21)

    def test_reset_jiggle_steps(self):
        env = BlackHoleEnv(jiggle_steps=10)
        obs, _ = env.reset(seed=100)
        # Should be 10 non-zero elements.
        self.assertEqual(np.count_nonzero(obs), 10)

    def test_step(self):
        env = BlackHoleEnv()
        env.reset(seed=100)
        _ = env.step(0)
        _ = env.step(1)
        obs, reward, terminated, truncated, info = env.step(2)
        self.assertEqual(obs.tolist()[0], 1)
        self.assertEqual(obs.tolist()[1], -1)
        self.assertEqual(obs.tolist()[2], 2)
        self.assertEqual(reward, 1.0)
        self.assertFalse(terminated)
        self.assertFalse(truncated)

    def test_step_invalid(self):
        env = BlackHoleEnv()
        env.reset(seed=100)
        env.step(0)
        obs, reward, terminated, truncated, info = env.step(0)
        self.assertEqual(reward, -100)
        self.assertFalse(terminated)
        self.assertTrue(truncated)

    def test_action_masks(self):
        env = BlackHoleEnv()
        env.reset(seed=100)
        mask = env.action_masks()
        self.assertTrue(mask.all())
        env.step(0)
        mask = env.action_masks()
        self.assertFalse(mask[0])


if __name__ == '__main__':
    unittest.main()
