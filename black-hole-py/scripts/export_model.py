from pathlib import Path

import torch
from argparse import ArgumentParser
from sb3_contrib import MaskablePPO

ROOT = Path(__file__).parent.parent


class OnnxablePolicy(torch.nn.Module):
    def __init__(self, policy):
        super().__init__()
        self.policy = policy

    def forward(self, observation):
        features = self.policy.extract_features(observation)
        latent_pi, _ = self.policy.mlp_extractor(features)
        return self.policy.action_net(latent_pi)


def export_to_onnx(model_name: str) -> Path:
    model_path = ROOT / "models" / model_name
    onnx_path = ROOT / "export" / f"{model_name}.onnx"
    onnx_path.parent.mkdir(exist_ok=True)

    model = MaskablePPO.load(str(model_path))
    onnxable_policy = OnnxablePolicy(model.policy).to("cpu")
    dummy_input = torch.randn(1, 21)

    torch.onnx.export(
        onnxable_policy,
        dummy_input,
        str(onnx_path),
        opset_version=18,
        input_names=['input'],
        output_names=['output'],
    )
    return onnx_path


if __name__ == "__main__":
    parser = ArgumentParser(description="Export a MaskablePPO model to ONNX format.")
    parser.add_argument('model', type=str, help='Model name inside models/ (without .zip)')
    parsed = parser.parse_args()
    model = parsed.model
    if model.endswith('.zip'):
        model = model[:-4]
    path = export_to_onnx(model)
    print(f"Exported to {path}")
