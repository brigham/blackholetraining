"""
Export a trained model to the web project in one command.

Usage:
    uv run scripts/export_to_web.py maskable_ppo_black_hole_model_v30

Steps:
    1. Export model from models/ to export/ as ONNX
    2. Convert ONNX to ORT via onnxruntime tools
    3. Copy ORT file to ../black-hole-ts/public/
"""
import argparse
import shutil
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).parent.parent
sys.path.insert(0, str(ROOT))

from scripts.export_model import export_to_onnx


def main():
    parser = argparse.ArgumentParser(
        description="Export a trained model to the web project as ORT format."
    )
    parser.add_argument("model_name", help="Name of the model in models/ folder (without .zip)")
    parser.add_argument(
        "--dest",
        type=Path,
        default=ROOT.parent / "black-hole-ts" / "public",
        help="Destination directory for the .ort file",
    )
    args = parser.parse_args()

    model_name = args.model_name
    
    # Support autocomplete: strip common prefixes/suffixes
    if model_name.endswith('.zip'):
        model_name = model_name[:-4]
    
    # If the file doesn't exist with the current name, try stripping 'models/'
    model_path = ROOT / "models" / f"{model_name}.zip"
    if not model_path.exists() and model_name.startswith("models/"):
        stripped_name = model_name[len("models/"):]
        if (ROOT / "models" / f"{stripped_name}.zip").exists():
            model_name = stripped_name

    onnx_path = ROOT / "export" / f"{model_name}.onnx"
    ort_path = ROOT / "export" / f"{model_name}.ort"
    dest = args.dest / f"{model_name}.ort"

    print(f"[1/3] Exporting {model_name} to ONNX...")
    export_to_onnx(model_name)
    print(f"      -> {onnx_path}")

    print("[2/3] Converting to ORT...")
    subprocess.run(
        [sys.executable, "-m", "onnxruntime.tools.convert_onnx_models_to_ort", str(onnx_path)],
        check=True,
    )
    print(f"      -> {ort_path}")

    print(f"[3/3] Copying to web project...")
    if not dest.parent.exists():
        print(f"      Warning: {dest.parent} does not exist — skipping copy.")
        print(f"      ORT file is at {ort_path}")
    else:
        shutil.copy(ort_path, dest)
        print(f"      -> {dest}")

    print("Done!")


if __name__ == "__main__":
    main()
