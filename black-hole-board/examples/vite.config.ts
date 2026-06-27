import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// Standalone playground for visually checking the board components. Imports the
// library straight from source (../src) so changes show up without a rebuild.
export default defineConfig({
    root: __dirname,
    plugins: [react()],
    server: { port: 5181, host: true },
});
