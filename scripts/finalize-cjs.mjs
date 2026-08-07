// The root package.json says "type": "module", so Node would read every .js
// file under it as ESM — including the CommonJS build. This drops a scoped
// marker into dist/cjs so Node reads that directory as CommonJS instead. It is
// the standard dual-package fix, done in three lines rather than by adding a
// bundler to the dependency tree.
import { writeFileSync } from "node:fs";

writeFileSync("dist/cjs/package.json", `${JSON.stringify({ type: "commonjs" }, null, 2)}\n`);
