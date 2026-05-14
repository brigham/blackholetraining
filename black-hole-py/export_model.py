import sys

import torch
from sb3_contrib import MaskablePPO
from argparse import ArgumentParser

class OnnxablePolicy(torch.nn.Module):
    def __init__(self, policy):
        super().__init__()
        self.policy = policy

    def forward(self, observation):
        # Extract features from observation
        features = self.policy.extract_features(observation)
        # Pass through the actor network (pi)
        latent_pi, _ = self.policy.mlp_extractor(features)
        # Get and return the raw logits
        return self.policy.action_net(latent_pi)

def main(model_name):
    # Load your trained model
    model = MaskablePPO.load(model_name)

    # Wrap the policy to bypass data-dependent distribution logic
    onnxable_policy = OnnxablePolicy(model.policy).to("cpu")

    # Create a dummy input matching your observation space (21 spaces)
    dummy_input = torch.randn(1, 21)

    # Export to ONNX
    torch.onnx.export(
        onnxable_policy,
        dummy_input,
        f"{model_name}.onnx",
        opset_version=18,
        input_names=['input'],
        output_names=['output']
    )

if __name__ == "__main__":
    # Parse command line arguments
    parser = ArgumentParser()
    # One required: the model name
    parser.add_argument('model', type=str, help='The model name (without zip)')
    parsed = parser.parse_args()
    model = parsed.model
    if model.endswith('.zip'):
        model = model[:-4]
    main(model)
