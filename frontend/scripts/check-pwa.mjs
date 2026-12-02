import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";

const root = process.cwd();
const manifestPath = path.join(root, "static", "manifest.webmanifest");
const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
const serviceWorkerPath = path.join(root, "static", "service-worker.js");
const serviceWorkerSource = fs.readFileSync(serviceWorkerPath, "utf8");

function pngSize(file) {
  const bytes = fs.readFileSync(file);
  assert.equal(bytes.toString("ascii", 1, 4), "PNG", `${file} is not PNG`);
  return {
    width: bytes.readUInt32BE(16),
    height: bytes.readUInt32BE(20)
  };
}

new vm.Script(serviceWorkerSource, { filename: serviceWorkerPath });

assert.equal(manifest.lang, "zh-CN");
assert.equal(manifest.start_url, "/");
assert.equal(manifest.scope, "/");
assert.equal(manifest.display, "standalone");
assert.ok(Array.isArray(manifest.icons) && manifest.icons.length >= 3);

for (const icon of manifest.icons) {
  assert.match(icon.sizes, /^\d+x\d+$/);
  const iconPath = path.join(root, "static", icon.src.replace(/^\//, ""));
  assert.ok(
    fs.existsSync(iconPath),
    `missing icon: ${icon.src}`
  );
  const [width, height] = icon.sizes.split("x").map(Number);
  assert.deepEqual(pngSize(iconPath), { width, height });
}

for (const asset of [
  "static/service-worker.js",
  "build/index.html",
  "build/chinese.html",
  "build/manifest.webmanifest",
  "build/service-worker.js",
  "build/favicon.svg"
]) {
  assert.ok(fs.existsSync(path.join(root, asset)), `missing build asset: ${asset}`);
}

console.log(
  `PWA check passed: ${manifest.icons.length} icons, manifest + valid service worker present`
);
