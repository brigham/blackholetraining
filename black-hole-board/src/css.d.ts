// CSS is imported for its side effect (bundled into dist/index.css); it has no
// runtime export. This declaration lets the type build resolve the import.
declare module "*.css";
