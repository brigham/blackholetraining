import sys
from pathlib import Path

import torch
import torch.nn as nn
from argparse import ArgumentParser
from sb3_contrib import MaskablePPO

# Hack to handle models trained with old module names (pre-reorganization)
import black_hole.cnn
import black_hole.training
import black_hole.bots
import black_hole_env.envs.black_hole_game
import black_hole_env.envs.black_hole_world
import black_hole_env.envs.black_hole_plane_env

sys.modules['black_hole_train'] = sys.modules['black_hole']
sys.modules['black_hole_train.training'] = black_hole.training
sys.modules['black_hole_train.bots'] = black_hole.bots
sys.modules['black_hole_train.black_hole_cnn'] = black_hole.cnn
sys.modules['black_hole_train.black_hole_game'] = black_hole_env.envs.black_hole_game
sys.modules['black_hole_train.black_hole_world'] = black_hole_env.envs.black_hole_world
sys.modules['black_hole_train.black_hole_plane_env'] = black_hole_env.envs.black_hole_plane_env

ROOT = Path(__file__).parent.parent


class OnnxablePolicy(torch.nn.Module):
    def __init__(self, features_extractor, mlp_extractor, action_net):
        super().__init__()
        self.features_extractor = features_extractor
        self.mlp_extractor = mlp_extractor
        self.action_net = action_net

    def forward(self, observation):
        # observation is (B, C, H, W)
        features = self.features_extractor(observation)
        latent_pi, _ = self.mlp_extractor(features)
        return self.action_net(latent_pi)


def export_to_onnx(model_name: str) -> Path:
    model_path = ROOT / "models" / f"{model_name}.zip"
    onnx_path = ROOT / "export" / f"{model_name}.onnx"
    onnx_path.parent.mkdir(exist_ok=True)

    print(f"Loading model from {model_path}...")
    model = MaskablePPO.load(str(model_path), device="cpu")
    
    policy = model.policy
    onnxable_policy = OnnxablePolicy(
        policy.features_extractor,
        policy.mlp_extractor,
        policy.action_net
    ).to("cpu")
    onnxable_policy.eval()
    
    # Use the observation space shape to create the dummy input
    obs_shape = model.observation_space.shape
    dummy_input = torch.randn(1, *obs_shape)

    print(f"Exporting to ONNX with dummy input shape {dummy_input.shape}...")
    
    torch.onnx.export(
        onnxable_policy,
        dummy_input,
        str(onnx_path),
        opset_version=17,
        input_names=['input'],
        output_names=['output'],
        dynamic_axes={'input': {0: 'batch_size'}, 'output': {0: 'batch_size'}}
    )
    return onnx_path


if __name__ == "__main__":
    parser = ArgumentParser(description="Export a MaskablePPO model to ONNX format.")
    parser.add_argument('model', type=str, help='Model name inside models/ (without .zip)')
    parsed = parser.parse_args()
    model_name = parsed.model

    # Support autocomplete: strip common prefixes/suffixes
    if model_name.endswith('.zip'):
        model_name = model_name[:-4]

    # If the file doesn't exist with the current name, try stripping 'models/'
    model_path = ROOT / "models" / f"{model_name}.zip"
    if not model_path.exists() and model_name.startswith("models/"):
        stripped_name = model_name[len("models/"):]
        if (ROOT / "models" / f"{stripped_name}.zip").exists():
            model_name = stripped_name

    path = export_to_onnx(model_name)
    print(f"Exported to {path}")
