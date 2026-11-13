/**
 * Pen-mark path data for the "drawn" cell treatments (black-hole spiral and
 * scribble, the cross-out through a swallowed digit). Paths are centered on the
 * cell's local origin and scale with the cell radius; themes color them and
 * decide which are visible (see themes.css).
 */

const cache = new Map<string, string>();

function memo(key: string, build: () => string): string {
    let d = cache.get(key);
    if (d === undefined) {
        d = build();
        cache.set(key, d);
    }
    return d;
}

const fmt = (n: number) => n.toFixed(2);

/**
 * Archimedean spiral drawn outward from the center like a doodled whirlpool.
 * It reaches out of the cell: the whole final turn lies beyond the neighbors'
 * outlines (`pitch - radius` from center), so it crosses every adjacent cell —
 * the pieces the black hole swallows.
 */
export function spiralPath(radius: number, pitch: number): string {
    return memo(`spiral:${radius}:${pitch}`, () => {
        const turns = 4;
        const edge = pitch - radius; // distance to a neighbor's outline
        const inner = edge + radius * 0.07; // final turn starts just past the outlines…
        const outer = edge + radius * 0.4; // …and ends well inside them, short of the digits
        // r = outer * (t/end)^p, with p chosen so the last turn starts at `inner`.
        const p = Math.log(inner / outer) / Math.log((turns - 1) / turns);
        const end = turns * 2 * Math.PI;
        const step = 0.15;
        const parts: string[] = [];
        for (let t = 0; t <= end + 1e-9; t += step) {
            const r = outer * Math.pow(t / end, p);
            // Start pointing up-right so the outer tail trails off naturally.
            const a = t - Math.PI / 3;
            parts.push(`${parts.length ? "L" : "M"}${fmt(r * Math.cos(a))} ${fmt(r * Math.sin(a))}`);
        }
        return parts.join("");
    });
}

/** Back-and-forth hatching that fills the cell, like coloring it in with a pen. */
export function scribblePath(radius: number): string {
    return memo(`scribble:${radius}`, () => {
        const R = radius * 0.82;
        const spacing = Math.max(2.5, radius * 0.14);
        const angle = -Math.PI / 5; // hatch lines run up-right
        const cos = Math.cos(angle);
        const sin = Math.sin(angle);
        const rot = (x: number, y: number) => `${fmt(x * cos - y * sin)} ${fmt(x * sin + y * cos)}`;
        const parts: string[] = [];
        let forward = true;
        for (let d = -R + spacing / 2; d < R; d += spacing) {
            const h = Math.sqrt(R * R - d * d);
            const [x0, x1] = forward ? [-h, h] : [h, -h];
            parts.push(`${parts.length ? "L" : "M"}${rot(x0, d)}`, `L${rot(x1, d)}`);
            forward = !forward;
        }
        return parts.join("");
    });
}

/** A single slightly rising stroke through the digit, as when crossing a number out. */
export function strikePath(radius: number): string {
    return memo(`strike:${radius}`, () => {
        const w = radius * 0.7;
        const h = radius * 0.3;
        return `M${fmt(-w)} ${fmt(h)}L${fmt(w)} ${fmt(-h)}`;
    });
}
