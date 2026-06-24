"""One-time backfill of existing `models/*.zip` into W&B as versioned artifacts.

Each model becomes a W&B Artifact (type="model") under its own backfill run, so the
recorded `parent_model` lineage from the JSON sidecars shows up as input edges in the
artifact graph. Models without a sidecar (gen1 / a2c) are still logged, just with
minimal metadata, so that children that point at them can resolve a parent.

Usage:
    uv run python scripts/backfill_wandb.py [--project black-hole] [--dry-run] [--skip-existing]

Idempotent-ish: with --skip-existing, models whose artifact already exists in the
project are not re-logged. Without it, re-running creates new artifact versions only
if the file content changed (W&B dedupes by content hash).
"""
import argparse
import json
from pathlib import Path

import wandb

MODELS_DIR = Path("models")


def load_sidecar(zip_path: Path) -> dict | None:
    json_path = zip_path.with_suffix(".json")
    if not json_path.exists():
        return None
    try:
        with open(json_path) as f:
            return json.load(f)
    except (json.JSONDecodeError, OSError) as e:
        print(f"  ! could not read {json_path.name}: {e}")
        return None


def sort_key(zip_path: Path) -> float:
    """Chronological order: sidecar timestamp if present, else file mtime.

    Ensures a model's parent is logged before the model itself.
    """
    prov = load_sidecar(zip_path)
    if prov and "timestamp" in prov:
        from datetime import datetime
        try:
            return datetime.fromisoformat(prov["timestamp"]).timestamp()
        except ValueError:
            pass
    return zip_path.stat().st_mtime


def existing_artifacts(api: wandb.Api, entity: str, project: str) -> set[str]:
    names = set()
    try:
        for coll in api.artifact_type("model", f"{entity}/{project}").collections():
            names.add(coll.name)
    except Exception:
        pass  # project/type doesn't exist yet -> nothing existing
    return names


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--project", default="black-hole")
    parser.add_argument("--dry-run", action="store_true",
                        help="Print what would be logged without contacting W&B.")
    parser.add_argument("--skip-existing", action="store_true",
                        help="Skip models whose artifact already exists in the project.")
    args = parser.parse_args()

    zips = sorted(MODELS_DIR.glob("*.zip"), key=sort_key)
    if not zips:
        print(f"No .zip files in {MODELS_DIR.resolve()}")
        return
    print(f"Found {len(zips)} model(s) to backfill (chronological order).")

    skip = set()
    api = None
    if args.skip_existing and not args.dry_run:
        api = wandb.Api()
        skip = existing_artifacts(api, api.default_entity, args.project)
        print(f"{len(skip)} artifact(s) already in project; will skip those.")

    for zip_path in zips:
        name = zip_path.stem
        prov = load_sidecar(zip_path)

        if name in skip:
            print(f"= {name}: already exists, skipping")
            continue

        # Parent lineage from the sidecar (avoid self-edges from the known v2aa bug).
        parent_stem = None
        if prov and prov.get("parent_model"):
            cand = Path(prov["parent_model"]).stem
            if cand and cand != name:
                parent_stem = cand

        eval_block = (prov or {}).get("eval", {})
        config = (prov or {}).get("hyperparameters", {})

        msg = f"+ {name}"
        if parent_stem:
            msg += f"  (parent: {parent_stem})"
        if eval_block:
            msg += f"  reward={eval_block.get('mean_reward'):.2f}"
        print(msg)
        if args.dry_run:
            continue

        run = wandb.init(
            project=args.project,
            name=name,
            job_type="backfill",
            config=config,
            reinit=True,
        )
        if parent_stem:
            try:
                run.use_artifact(f"{parent_stem}:latest")
            except Exception as e:
                print(f"  ! parent '{parent_stem}' not found, no lineage edge: {e}")

        if eval_block:
            run.summary["mean_reward"] = eval_block.get("mean_reward")
            run.summary["std_reward"] = eval_block.get("std_reward")
        if prov and prov.get("steps_trained") is not None:
            run.summary["steps_trained"] = prov["steps_trained"]

        artifact = wandb.Artifact(name=name, type="model", metadata=prov or {"backfilled": True})
        artifact.add_file(str(zip_path))
        run.log_artifact(artifact, aliases=["latest"])
        run.finish()

    print("Backfill complete." if not args.dry_run else "Dry run complete.")


if __name__ == "__main__":
    main()
