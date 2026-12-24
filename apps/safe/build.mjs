// Bundles the app into plain static files: one script, one style sheet, one font, no inline code.
// `node build.mjs`          -> dist/ for deployment
// `node build.mjs --serve`  -> rebuilds, then serves dist/ on this computer
// SAFE_TEST_NETWORK=<file>  -> dist-test/ with another network list, used by the tests only
import { createHash } from "node:crypto";
import { cp, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { build } from "esbuild";

const root = path.dirname(fileURLToPath(import.meta.url));
const testNetwork = process.env.SAFE_TEST_NETWORK;
const out = path.join(root, testNetwork ? "dist-test" : "dist");

const testPlugin = {
  name: "test-network",
  setup(b) {
    b.onResolve({ filter: /\/network$/ }, () => ({ path: path.resolve(testNetwork) }));
  },
};

await rm(out, { recursive: true, force: true });
await mkdir(out, { recursive: true });
await cp(path.join(root, "public"), out, { recursive: true });
await build({
  absWorkingDir: root,
  entryPoints: {
    app: testNetwork ? "tests/fork.main.tsx" : "src/main.tsx",
    style: "src/style.css",
  },
  outdir: out,
  bundle: true,
  minify: true,
  format: "esm",
  target: "es2022",
  jsx: "automatic",
  legalComments: "none",
  define: { "process.env.NODE_ENV": '"production"' },
  external: ["*.woff2"],
  plugins: testNetwork ? [testPlugin] : [],
});

const sri = async (file) =>
  `sha384-${createHash("sha384")
    .update(await readFile(path.join(out, file)))
    .digest("base64")}`;

const { headers } = JSON.parse(await readFile(path.join(root, "vercel.json"), "utf8"));
const policy = headers[0].headers.find((h) => h.key === "Content-Security-Policy").value;
// A <meta> policy keeps the rules when someone hosts a copy. It cannot carry frame-ancestors.
const metaPolicy = policy
  .split("; ")
  .filter((d) => !d.startsWith("frame-ancestors"))
  .join("; ");

const html = (await readFile(path.join(root, "src/index.html"), "utf8"))
  .replace(testNetwork ? /.*%POLICY%.*\n/ : "%POLICY%", testNetwork ? "" : metaPolicy)
  .replace("%APP%", await sri("app.js"))
  .replace("%STYLE%", await sri("style.css"));
await writeFile(path.join(out, "index.html"), html);

if (!testNetwork) {
  for (const file of ["app.js", "index.html"]) {
    const text = await readFile(path.join(out, file), "utf8");
    if (/localhost|127\.0\.0\.1|\[::1\]|host\.docker\.internal/.test(text)) {
      throw new Error(`${file} contains an address of this computer`);
    }
  }
}

// Anyone can build the same commit and compare these with the files a site serves.
const files = (await readdir(out)).sort();
const sums = await Promise.all(
  files.map(async (f) => {
    const hash = createHash("sha256").update(await readFile(path.join(out, f)));
    return `${hash.digest("hex")}  ${f}`;
  }),
);
await writeFile(path.join(out, "checksums.txt"), `${sums.join("\n")}\n`);
console.log(sums.join("\n"));

if (process.argv.includes("--serve")) {
  const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css" };
  const extra = { ".svg": "image/svg+xml", ".woff2": "font/woff2", ".txt": "text/plain" };
  const port = Number(process.env.PORT ?? 4173);
  createServer(async (req, res) => {
    const name = path.basename(new URL(req.url, "http://host").pathname) || "index.html";
    try {
      const body = await readFile(path.join(out, name));
      if (!testNetwork) headers[0].headers.forEach((h) => res.setHeader(h.key, h.value));
      res.setHeader("content-type", { ...types, ...extra }[path.extname(name)] ?? "text/plain");
      res.end(body);
    } catch {
      res.writeHead(404).end("Not found");
    }
  }).listen(port, "127.0.0.1", () => console.log(`Serving on port ${port}`));
}
