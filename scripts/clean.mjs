// Removes build output. Kept as a script rather than `rm -rf` so `npm run
// build` works the same on Windows, and so the package needs no dev
// dependency for something this small.
import { rmSync } from "node:fs";

for (const dir of ["dist", "build"]) {
  rmSync(dir, { recursive: true, force: true });
}
