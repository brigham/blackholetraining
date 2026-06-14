import path from "node:path";

export type ModelArch = "ARCH_128_x_128" | "ARCH_CNN_23_6_6" | "ARCH_CNN_26_6_6";

export interface ServerModel {
    /** The `modelName` sent by the client (matches MODELS[].name in the frontend). */
    name: string;
    /** Filename within MODELS_DIR. */
    file: string;
    arch: ModelArch;
}

/**
 * Must stay in sync with MODELS in src/modelService.ts. Keyed by the `name` the
 * client reports so we can load the exact same weights for replay verification.
 */
export const SERVER_MODELS: ServerModel[] = [
    {name: "v0", file: "maskable_ppo_black_hole_model_v0.ort", arch: "ARCH_128_x_128"},
    {name: "v12", file: "maskable_ppo_black_hole_model_v12.ort", arch: "ARCH_128_x_128"},
    {name: "v30", file: "maskable_ppo_black_hole_model_v30.ort", arch: "ARCH_128_x_128"},
    {name: "gen2_26_v2aa", file: "test_long_training_steps.ort", arch: "ARCH_CNN_26_6_6"},
];

const MODELS_DIR = process.env.MODELS_DIR
    ? path.resolve(process.env.MODELS_DIR)
    : path.resolve(__dirname, "..", "models");

const byName = new Map(SERVER_MODELS.map(m => [m.name, m]));

export function getModel(name: string): ServerModel | undefined {
    return byName.get(name);
}

export function modelPath(model: ServerModel): string {
    return path.join(MODELS_DIR, model.file);
}
