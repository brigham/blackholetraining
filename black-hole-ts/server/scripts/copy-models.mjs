// Copies the .ort model files the verifier needs from the frontend into
// server/models so they can be bundled into the container image.
import {cpSync, mkdirSync, existsSync} from "node:fs";
import {dirname, join} from "node:path";
import {fileURLToPath} from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const srcModels = join(here, "..", "..", "src", "models");
const destModels = join(here, "..", "models");

const files = [
    "maskable_ppo_black_hole_model_v0.ort",
    "maskable_ppo_black_hole_model_v12.ort",
    "maskable_ppo_black_hole_model_v30.ort",
    "test_long_training_steps.ort",
];

mkdirSync(destModels, {recursive: true});
for (const f of files) {
    const from = join(srcModels, f);
    if (!existsSync(from)) {
        console.error(`Missing model file: ${from}`);
        process.exit(1);
    }
    cpSync(from, join(destModels, f));
    console.log(`Copied ${f}`);
}
console.log("Done.");
