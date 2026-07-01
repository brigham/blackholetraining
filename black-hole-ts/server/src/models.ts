import path from "node:path";
import {MODEL_REGISTRY, type ModelArch, type ModelRegistryEntry} from "./modelRegistry.generated";

export type {ModelArch};

export type ServerModel = ModelRegistryEntry;
export const SERVER_MODELS: readonly ServerModel[] = MODEL_REGISTRY;

const MODELS_DIR = process.env.MODELS_DIR
    ? path.resolve(process.env.MODELS_DIR)
    : path.resolve(__dirname, "..", "models");

const byIdentifier = new Map<string, ServerModel>();
for (const model of SERVER_MODELS) {
    byIdentifier.set(model.id, model);
    byIdentifier.set(model.label, model);
}

export function getModel(identifier: string): ServerModel | undefined {
    const key = identifier === "rulemod" ? "gen2_26_v2aa" : identifier;
    return byIdentifier.get(key);
}

export function modelPath(model: ServerModel): string {
    return path.join(MODELS_DIR, model.file);
}
