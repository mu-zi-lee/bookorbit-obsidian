import esbuild from "esbuild";
import { cp, mkdir } from "node:fs/promises";

const production = process.argv[2] === "production";
const outDir = new URL(".", import.meta.url).pathname;

await mkdir(new URL("./dist/", import.meta.url), { recursive: true });
await cp(new URL("./assets/", import.meta.url), new URL("./dist/assets/", import.meta.url), { recursive: true });
await cp(new URL("./src/styles.css", import.meta.url), new URL("./dist/styles.css", import.meta.url));
for (const file of ["manifest.json", "README.md", "API-MEMO.md", "UPSTREAM-REUSE.md", "LICENSE", "NOTICE", "BOOKORBIT-LICENSE", "BOOKORBIT-NOTICE", "BOOKORBIT-ADDITIONAL_TERMS.md"]) {
  await cp(new URL(`./${file}`, import.meta.url), new URL(`./dist/${file}`, import.meta.url));
}

const context = await esbuild.context({
  entryPoints: ["src/main.ts"],
  bundle: true,
  external: ["obsidian"],
  format: "cjs",
  platform: "browser",
  target: "es2018",
  sourcemap: production ? false : "inline",
  minify: production,
  logLevel: "info",
  outfile: "dist/main.js",
});

if (production) {
  await context.rebuild();
  await context.dispose();
} else {
  await context.watch();
}
