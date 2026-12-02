import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const root = process.cwd();

function read(relativePath) {
  return fs.readFileSync(path.join(root, relativePath), "utf8");
}

test("新版首页语文卡进入字词训练营，数学和英语保持占位", () => {
  const home = read("frontend/src/routes/+page.svelte");
  assert.match(home, /kind="chinese"[\s\S]*?href="\/chinese"/);
  assert.match(home, /kind="math"[\s\S]*?href="\/practice"/);
  assert.match(home, /kind="english"[\s\S]*?href="\/practice"/);

  const card = read("frontend/src/lib/components/SubjectCard.svelte");
  assert.match(card, /href: string/);
  assert.match(card, /<a \{href\}/);
});

test("新版字词训练营只读旧版显式语文配置并支持完整听写", () => {
  const page = read("frontend/src/routes/chinese/+page.svelte");
  assert.match(page, /字词训练营/);
  assert.match(page, /textbooks\.chinese/);
  assert.match(page, /legacySettingsUrl\("vocab-chinese"\)/);
  assert.match(page, /includeUnstarted: "true"/);
  assert.match(page, /scope: source/);
  assert.match(page, /params\.set\("status", reviewStatus\)/);
  assert.match(page, /pageSize = \$state\(10\)/);
  assert.match(page, /media\.matches \? 6 : 10/);
  assert.match(page, /今日新字词/);
  assert.match(page, /复习已学字词/);
  assert.match(page, /开始听写/);
  assert.match(page, /开始复习/);
  assert.match(page, /提交已标记结果/);
  assert.doesNotMatch(page, /<select/);
  assert.doesNotMatch(page, /完成天数 <small>/);
});

test("新版 API 使用环境配置，开发代理默认转发同源 API", () => {
  const apiClient = read("frontend/src/lib/api.ts");
  assert.match(apiClient, /VITE_API_BASE_URL/);
  assert.match(apiClient, /\|\| "\/api"/);

  const vite = read("frontend/vite.config.ts");
  assert.match(vite, /VITE_API_PROXY_TARGET/);
  assert.match(vite, /"\/api"/);

  const legacy = read("frontend/src/lib/legacy.ts");
  assert.match(legacy, /VITE_LEGACY_APP_URL/);
  assert.match(legacy, /#settings\/\$\{subpage\}/);
});

test("PWA 缓存静态外壳但不缓存动态学习 API", () => {
  const worker = read("frontend/static/service-worker.js");
  assert.match(worker, /"\/chinese"/);
  assert.match(worker, /url\.pathname\.startsWith\("\/api\/"\)/);
  assert.match(worker, /const cacheable =/);
  assert.match(worker, /url\.pathname\.startsWith\("\/_app\/"\)/);
  assert.doesNotMatch(worker, /caches\.put\(request, copy\)[\s\S]*?\/api\//);
});
