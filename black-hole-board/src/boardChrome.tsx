import React from "react";

/**
 * Shared SVG `<defs>` used by every board so themes can opt into decorations via
 * CSS variables (geometry stays theme-agnostic):
 *  - filter #bhb-rough: a subtle turbulence/displacement wobble the handwriting
 *    theme applies to cell outlines for a hand-drawn look.
 *  - pattern #bhb-paper-lines: ruled notebook lines used as the light handwriting
 *    background overlay.
 *
 * The ids are fixed (so theme CSS can reference them); repeating identical defs
 * on a page is harmless — browsers resolve url(#id) to the first match.
 */
export function BoardDefs(): React.ReactElement {
    return (
        <defs>
            <filter id="bhb-rough" x="-20%" y="-20%" width="140%" height="140%">
                <feTurbulence
                    type="fractalNoise"
                    baseFrequency="0.015 0.02"
                    numOctaves={2}
                    seed={7}
                    result="noise"
                />
                <feDisplacementMap
                    in="SourceGraphic"
                    in2="noise"
                    scale={3}
                    xChannelSelector="R"
                    yChannelSelector="G"
                />
            </filter>
            <pattern id="bhb-paper-lines" width={24} height={30} patternUnits="userSpaceOnUse">
                <line x1={0} y1={29.5} x2={24} y2={29.5} stroke="#cfe0ef" strokeWidth={1} />
            </pattern>
        </defs>
    );
}

/** Defs plus the base + theme-overlay background rects, for a normal board. */
export function BoardBackdrop({ width, height }: { width: number; height: number }): React.ReactElement {
    return (
        <>
            <BoardDefs />
            <rect className="bhb-bg" x={0} y={0} width={width} height={height} />
            <rect className="bhb-bg-overlay" x={0} y={0} width={width} height={height} />
        </>
    );
}
