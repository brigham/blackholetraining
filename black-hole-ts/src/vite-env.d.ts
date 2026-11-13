/// <reference types="vite/client" />
/// <reference types="vite-plugin-pwa/react" />

interface ImportMetaEnv {
    readonly VITE_FEATURE_PUZZLES?: string
    readonly VITE_FEATURE_COACH?: string
    readonly VITE_FEATURE_STEP_COST_OVERLAY?: string
    readonly VITE_FEATURE_CLASSIC?: string
    readonly VITE_FEATURE_SINGULARITY?: string
    readonly VITE_FEATURE_RULE_TIP?: string
    readonly VITE_FEATURE_LEGACY_MODELS?: string
}
