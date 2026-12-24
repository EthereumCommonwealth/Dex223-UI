// Bundles tests/*.test.ts with esbuild and runs them with Node's own test runner.
// `node test.mjs --fork` runs tests/fork.e2e.ts instead: the full life of a Safe on a local copy of
// Sepolia. It needs Foundry's anvil.
import { spawnSync } from "node:child_process";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { build } from "esbuild";

const fork = process.argv.includes("--fork");
const root = path.dirname(fileURLToPath(import.meta.url));
const forkNetwork = {
  name: "fork-network",
  setup(b) {
    b.onResolve({ filter: /\/network$/ }, () => ({
      path: path.join(root, "tests/network.fork.ts"),
    }));
  },
};
const out = await mkdtemp(path.join(root, "dist-test-"));
try {
  const files = (await readdir(path.join(root, "tests"))).filter((f) =>
    f.endsWith(fork ? ".e2e.ts" : ".test.ts"),
  );
  await build({
    absWorkingDir: root,
    entryPoints: files.map((f) => `tests/${f}`),
    outdir: out,
    outExtension: { ".js": ".mjs" },
    bundle: true,
    platform: "node",
    format: "esm",
    logLevel: "warning",
    plugins: fork ? [forkNetwork] : [],
  });
  const built = files.map((f) => path.join(out, f.replace(/\.ts$/, ".mjs")));
  const run = spawnSync(process.execPath, ["--test", ...built], { stdio: "inherit", cwd: root });
  process.exitCode = run.status ?? 1;
} finally {
  await rm(out, { recursive: true, force: true });
}
