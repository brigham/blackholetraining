import { defineConfig } from "tsup";

// Two entry points:
//  - index: the React illustration components (+ CSS).
//  - game:  the pure, zero-dependency data model, importable without React.
export default defineConfig({
  entry: {
    index: "src/index.ts",
    game: "src/black_hole_game.ts",
  },
  format: ["esm"],
  dts: true,
  sourcemap: true,
  clean: true,
  // react/react-dom are peer deps; never bundle them.
  external: ["react", "react-dom", "react/jsx-runtime"],
  // Emit a single index.css from imported *.css.
  injectStyle: false,
});
