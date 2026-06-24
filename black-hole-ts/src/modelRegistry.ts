export type ModelDifficulty = "easy" | "medium" | "hard" | "experimental";
export type ModelArch = "ARCH_128_x_128" | "ARCH_CNN_23_6_6" | "ARCH_CNN_26_6_6";

export interface ModelRegistryEntry {
    id: string;
    label: string;
    difficulty: ModelDifficulty;
    arch: ModelArch;
    file: string;
}

export const MODEL_REGISTRY = [
    {
        id: "v0",
        label: "v0",
        difficulty: "easy",
        arch: "ARCH_128_x_128",
        file: "maskable_ppo_black_hole_model_v0.ort",
    },
    {
        id: "v12",
        label: "v12",
        difficulty: "medium",
        arch: "ARCH_128_x_128",
        file: "maskable_ppo_black_hole_model_v12.ort",
    },
    {
        id: "v30",
        label: "v30",
        difficulty: "hard",
        arch: "ARCH_128_x_128",
        file: "maskable_ppo_black_hole_model_v30.ort",
    },
    {
        id: "gen2_26_v2aa",
        label: "gen2_26_v2aa",
        difficulty: "experimental",
        arch: "ARCH_CNN_26_6_6",
        file: "maskable_ppo_2_black_hole_model_v2aa.ort",
    },
] as const satisfies readonly ModelRegistryEntry[];
