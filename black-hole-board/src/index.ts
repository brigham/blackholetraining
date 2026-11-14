import "./themes.css";

// Pure data model (also available without React via the "/game" subpath export).
export * from "./black_hole_game";

// Geometry + triangle symmetry helpers (for transposition animations).
export * from "./geometry";

// React illustration components.
export { IllustrationBoard } from "./IllustrationBoard";
export { boardRootClass } from "./IllustrationBoard";
export type {
    IllustrationBoardProps,
    BoardTheme,
    BoardStyleProps,
    BlackHoleStyle,
    SwallowedStyle,
} from "./IllustrationBoard";
export { TranspositionBoard } from "./TranspositionBoard";
export type {
    TranspositionBoardProps,
    TranspositionBoardHandle,
    RotateDirection,
    FlipAxis,
} from "./TranspositionBoard";
export { ScoringBoard } from "./ScoringBoard";
export type { ScoringBoardProps, ScoringBoardHandle } from "./ScoringBoard";
export { ProofTreeAnimation } from "./ProofTreeAnimation";
export type { ProofTreeAnimationProps, ProofTreeGame } from "./ProofTreeAnimation";
export { EncodingFigure } from "./EncodingFigure";
export type { EncodingFigureProps } from "./EncodingFigure";
export type { EncodingId } from "./encodings";

// Animation utilities (for custom illustration components).
export { easeInOutCubic, prefersReducedMotion } from "./useAnimationProgress";
