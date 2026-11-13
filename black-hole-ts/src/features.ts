// Build-time feature flags. Features that aren't ready for the public site stay
// in the codebase but are compiled out of production builds (Vite inlines
// import.meta.env, so disabled branches and their lazy chunks are dropped).
//
// Default: on in `npm run dev`, off in `npm run build`. Override either way
// with VITE_FEATURE_<NAME>=true|false, e.g.
//   VITE_FEATURE_PUZZLES=true npm run build
// Each flag is a top-level const spelled out inline (not a helper or an object
// property) so the bundler can constant-fold it and drop the disabled code.
// (LEGACY_MODELS, the old ONNX opponents, lives in ModelLoader.tsx for the same reason.)

/** Endgame puzzles (#/puzzles, #/puzzle/<board>), plus nav and home links. */
export const PUZZLES = import.meta.env?.VITE_FEATURE_PUZZLES === 'true' || (import.meta.env?.VITE_FEATURE_PUZZLES !== 'false' && import.meta.env?.DEV)
/** Experimental coach diagnosis (theme, "Why", weakness/alternative) in game review. */
export const COACH = import.meta.env?.VITE_FEATURE_COACH === 'true' || (import.meta.env?.VITE_FEATURE_COACH !== 'false' && import.meta.env?.DEV)
/** "Tactical step cost (RuleBot)" option in the board overlay menu. */
export const STEP_COST_OVERLAY = import.meta.env?.VITE_FEATURE_STEP_COST_OVERLAY === 'true' || (import.meta.env?.VITE_FEATURE_STEP_COST_OVERLAY !== 'false' && import.meta.env?.DEV)
/** "Play Classic" (rule-based phaseBot opponent) card in Explore → More ways to explore. */
export const CLASSIC = import.meta.env?.VITE_FEATURE_CLASSIC === 'true' || (import.meta.env?.VITE_FEATURE_CLASSIC !== 'false' && import.meta.env?.DEV)
/** Singularity (book-trained neural MCTS) challenge card in Explore. */
export const SINGULARITY = import.meta.env?.VITE_FEATURE_SINGULARITY === 'true' || (import.meta.env?.VITE_FEATURE_SINGULARITY !== 'false' && import.meta.env?.DEV)
/** Generic rule tip as the first hint step; when off, Hint opens on "One move to consider". */
export const RULE_TIP = import.meta.env?.VITE_FEATURE_RULE_TIP === 'true' || (import.meta.env?.VITE_FEATURE_RULE_TIP !== 'false' && import.meta.env?.DEV)
