import "./themes.css";

// Pure data model (also available without React via the "/game" subpath export).
export * from "./black_hole_game";

// Geometry + triangle symmetry helpers (for transposition animations).
export * from "./geometry";

// React illustration components.
export { IllustrationBoard } from "./IllustrationBoard";
export type { IllustrationBoardProps, BoardTheme } from "./IllustrationBoard";
export { TranspositionBoard } from "./TranspositionBoard";
export type {
    TranspositionBoardProps,
    TranspositionBoardHandle,
    RotateDirection,
    FlipAxis,
} from "./TranspositionBoard";
export { ScoringBoard } from "./ScoringBoard";
export type { ScoringBoardProps, ScoringBoardHandle } from "./ScoringBoard";

// Animation utilities (for custom illustration components).
export { easeInOutCubic, prefersReducedMotion } from "./useAnimationProgress";
