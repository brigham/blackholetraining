import argparse
import json
import numpy as np
import onnxruntime as ort
import torch
from sb3_contrib import MaskablePPO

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

def main(model_path, input_json=None):
    # Load the ONNX model
    session = ort.InferenceSession(model_path)
    
    # Get the input name dynamically (should be 'input' based on your export script)
    input_name = session.get_inputs()[0].name
    
    if input_json:
        # Parse the JSON string and wrap it in an outer array for the batch dimension
        parsed_input = json.loads(input_json)
        dummy_input = np.array([parsed_input], dtype=np.float32)
    else:
        # Default to an array of zeros if no input is provided
        dummy_input = np.zeros((1, 21), dtype=np.float32)
    
    # Run inference
    outputs = session.run(None, {input_name: dummy_input})
    
    print("ONNX Output logits:")
    print(outputs[0])

    # --- PyTorch inference ---
    # Derive model name from the onnx path and look for it in models/
    from pathlib import Path
    onnx_stem = Path(model_path).stem  # e.g. maskable_ppo_black_hole_model_v30
    pt_model_path = str(Path(__file__).parent.parent / "models" / onnx_stem)
    
    try:
        # Load the PyTorch model (SB3 handles appending .zip if needed)
        pt_model = MaskablePPO.load(pt_model_path)
        onnxable_policy = OnnxablePolicy(pt_model.policy).to("cpu")
        
        # Create the exact same PyTorch tensor directly from the numpy array
        dummy_input_pt = torch.from_numpy(dummy_input)
        
        with torch.no_grad():
            pt_outputs = onnxable_policy(dummy_input_pt).numpy()
            
        print("\nPyTorch Output logits:")
        print(pt_outputs)
        
        # Verify that both arrays match (within standard float tolerance)
        np.testing.assert_allclose(outputs[0], pt_outputs, rtol=1e-03, atol=1e-05)
        print("\nSuccess! ONNX and PyTorch outputs match perfectly.")
    except Exception as e:
        print(f"\nCould not run PyTorch comparison. Make sure the original trained model exists. Error: {e}")

if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument('model', type=str, help='Path to the .onnx model file')
    parser.add_argument('--input', type=str, help='JSON array string for input (e.g. "[0, 1, 0]")', default=None)
    args = parser.parse_args()
    main(args.model, args.input)