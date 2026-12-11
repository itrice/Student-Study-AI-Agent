import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { EinkPageService } from "../src/eink/service.js";
import { toDateKey } from "../src/vocab/schedule.js";
import { startServer, stopServer } from "./helpers/http-fixture.js";

const TODAY = toDateKey(new Date());
const LONG_TEXT = "长".repeat(600);

async function withEinkBundleServer(callback) {
  const directory = fs.mkdtempSync(
    path.join(os.tmpdir(), "math-coach-eink-bundle-")
  );
  const server = await startServer({
    directory,
    prefix: "math-coach-eink-bundle-"
  });
  try {
    return await callback(server);
  } finally {
    await stopServer(server.child);
    fs.rmSync(directory, { recursive: true, force: true });
  }
}

async function apiJson(server, pathname, { method = "GET", body } = {}) {
  const response = await fetch(`${server.baseUrl}${pathname}`, {
    method,
    headers:
      body === undefined ? undefined : { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  return { status: response.status, data: await response.json() };
}

async function createMistake(server, input) {
  const created = await apiJson(server, "/api/mistakes", {
    method: "POST",
    body: { subject: "math", ...input }
  });
  assert.equal(created.status, 201);
  return created.data;
}

async function createVocabItems(server, body) {
  const created = await apiJson(server, "/api/vocab/items", {
    method: "POST",
    body
  });
  assert.equal(created.status, 201);
  if (body.dueAt) {
    const reviewed = await apiJson(server, "/api/vocab/reviews", {
      method: "POST",
      body: {
        reviews: created.data.items.map((item) => ({
          itemId: item.id,
          result: "incorrect"
        }))
      }
    });
    assert.equal(reviewed.status, 200);
    for (const item of created.data.items) {
      const moved = await apiJson(server, `/api/vocab/items/${item.id}`, {
        method: "PATCH",
        body: { dueAt: body.dueAt }
      });
      assert.equal(moved.status, 200);
    }
  }
  return created.data;
}

async function fetchBundle(server, pathname = "/api/eink/bundle", headers) {
  return fetch(`${server.baseUrl}${pathname}`, { headers });
}

function bySubject(bundle, subject) {
  return bundle.playlist.find((group) => group.subject === subject);
}

test("学习包返回三科清单、字段完整且 total 与队列一致", async () => {
  await withEinkBundleServer(async (server) => {
    const mathOne = await createMistake(server, {
      question: "求 1+1。",
      studentAnswer: "3",
      correctAnswer: "2",
      analysis: "个位相加。",
      knowledgePoint: "加法",
      errorType: "计算错误"
    });
    await createMistake(server, {
      question: "求 2+2。",
      studentAnswer: "5",
      correctAnswer: "4",
      analysis: "个位相加。",
      knowledgePoint: "加法",
      errorType: "计算错误"
    });
    await createMistake(server, {
      question: "求 3+3。",
      studentAnswer: "7",
      correctAnswer: "6",
      analysis: "个位相加。",
      knowledgePoint: "加法",
      errorType: "计算错误"
    });
    await createMistake(server, {
      question: LONG_TEXT,
      studentAnswer: "略",
      correctAnswer: "略",
      analysis: "",
      knowledgePoint: "超长题干",
      errorType: "其他"
    });

    await createVocabItems(server, {
      subject: "chinese",
      dueAt: TODAY,
      entries: [
        { term: "月亮", pinyin: "yuè liàng" },
        { term: "星星", pinyin: "xīng xing" }
      ]
    });
    await createVocabItems(server, {
      subject: "english",
      dueAt: TODAY,
      entries: [{ term: "apple", meaning: "苹果" }]
    });
    const settings = await apiJson(server, "/api/vocab/settings", {
      method: "PUT",
      body: { englishMode: "en_to_zh" }
    });
    assert.equal(settings.status, 200);

    const response = await fetchBundle(server);
    assert.equal(response.status, 200);
    assert.match(
      response.headers.get("content-type") || "",
      /application\/json/
    );
    assert.equal(response.headers.get("content-encoding"), null);
    assert.equal(response.headers.get("cache-control"), "no-transform");
    assert.equal(response.headers.get("x-content-type-options"), "nosniff");
    const etag = response.headers.get("etag");
    assert.match(etag, /^"[0-9a-f]{64}"$/);
    assert.equal(response.headers.get("x-etag"), etag);
    const bundle = await response.json();

    assert.equal(bundle.version, 1);
    assert.equal(bundle.date, TODAY);
    assert.ok(!Number.isNaN(Date.parse(bundle.generatedAt)));
    assert.equal(bundle.dashboardUrl, "/api/eink/dashboard");
    assert.deepEqual(
      bundle.playlist.map((group) => group.subject),
      ["math", "chinese", "english"]
    );

    const queue = await apiJson(server, "/api/eink/queue?limit=20");
    assert.equal(queue.status, 200);
    const math = bySubject(bundle, "math");
    assert.equal(math.label, "数学");
    assert.equal(math.total, queue.data.count);
    assert.equal(math.total, 3);
    assert.equal(math.items.length, 3);
    assert.deepEqual(
      math.items.map((item) => item.index),
      [1, 2, 3]
    );
    assert.equal(math.items[0].id, mathOne.id);
    assert.equal(math.items[0].hasPhoto, false);
    assert.match(
      math.items[0].questionUrl,
      /^\/api\/eink\/page\?id=\d+&mode=question$/
    );
    assert.match(
      math.items[0].answerUrl,
      /^\/api\/eink\/page\?id=\d+&mode=answer$/
    );

    const todayChinese = await apiJson(
      server,
      "/api/vocab/review/today?subject=chinese"
    );
    const chinese = bySubject(bundle, "chinese");
    assert.equal(chinese.label, "语文");
    assert.equal(chinese.mode, "pinyin_to_hanzi");
    assert.equal(chinese.total, todayChinese.data.items.length);
    assert.equal(chinese.total, 2);
    assert.equal(chinese.items.length, chinese.total);
    assert.deepEqual(
      chinese.items.map((item) => item.index),
      [1, 2]
    );
    assert.equal(
      chinese.items[0].questionUrl,
      "/api/eink/vocab/page?subject=chinese&index=1&view=question"
    );
    assert.equal(
      chinese.items[0].answerUrl,
      "/api/eink/vocab/page?subject=chinese&index=1&view=answer"
    );

    const english = bySubject(bundle, "english");
    assert.equal(english.label, "英语");
    assert.equal(english.mode, "en_to_zh");
    assert.equal(english.total, 1);
    assert.equal(english.items.length, 1);
    assert.equal(
      english.items[0].questionUrl,
      "/api/eink/vocab/page?subject=english&index=1" +
        "&mode=en_to_zh&view=question"
    );
    assert.equal(
      english.items[0].answerUrl,
      "/api/eink/vocab/page?subject=english&index=1" +
        "&mode=en_to_zh&view=answer"
    );

    const serialized = JSON.stringify(bundle);
    assert.equal(serialized.includes("studentId"), false);
    assert.equal(serialized.includes("studentName"), false);
    assert.equal(serialized.includes("月亮"), false);

    const again = await fetchBundle(server);
    assert.equal(again.headers.get("etag"), etag);
  });
});

test("学习包 mathLimit 约束数学条目数并参与 ETag", async () => {
  await withEinkBundleServer(async (server) => {
    for (let index = 1; index <= 3; index += 1) {
      await createMistake(server, {
        question: `求 ${index}+${index}。`,
        studentAnswer: "略",
        correctAnswer: String(index * 2),
        analysis: "个位相加。",
        knowledgePoint: "加法",
        errorType: "计算错误"
      });
    }

    const full = await fetchBundle(server);
    const fullEtag = full.headers.get("etag");
    const fullBundle = await full.json();
    assert.equal(bySubject(fullBundle, "math").total, 3);
    assert.equal(bySubject(fullBundle, "math").items.length, 3);

    const limited = await fetchBundle(server, "/api/eink/bundle?mathLimit=2");
    assert.equal(limited.status, 200);
    const limitedEtag = limited.headers.get("etag");
    assert.notEqual(limitedEtag, fullEtag);
    const limitedBundle = await limited.json();
    assert.equal(bySubject(limitedBundle, "math").total, 3);
    assert.equal(bySubject(limitedBundle, "math").items.length, 2);

    const single = await fetchBundle(server, "/api/eink/bundle?mathLimit=1");
    assert.equal(single.status, 200);
    assert.equal((await single.json()).playlist[0].items.length, 1);

    for (const value of ["0", "21", "abc", "1.5", ""]) {
      const invalid = await fetchBundle(
        server,
        `/api/eink/bundle?mathLimit=${value}`
      );
      assert.equal(invalid.status, 400, `mathLimit=${value} 应返回 400`);
      assert.match(
        invalid.headers.get("content-type") || "",
        /application\/json/
      );
      const body = await invalid.json();
      assert.match(body.error, /mathLimit/);
    }
  });
});

test("学习包支持 304 且始终不压缩", async () => {
  await withEinkBundleServer(async (server) => {
    await createVocabItems(server, {
      subject: "chinese",
      dueAt: TODAY,
      entries: [{ term: "山", pinyin: "shān" }]
    });

    const first = await fetchBundle(server);
    assert.equal(first.status, 200);
    assert.equal(first.headers.get("content-encoding"), null);
    const etag = first.headers.get("etag");
    const body = await first.json();
    assert.equal(bySubject(body, "chinese").total, 1);

    const notModified = await fetchBundle(server, "/api/eink/bundle", {
      "If-None-Match": etag
    });
    assert.equal(notModified.status, 304);
    assert.equal(notModified.headers.get("etag"), etag);
    assert.equal(notModified.headers.get("content-encoding"), null);
    assert.equal(notModified.headers.get("cache-control"), "no-transform");
    assert.equal((await notModified.arrayBuffer()).byteLength, 0);
  });
});

test("空队列返回空清单而不是 503", async () => {
  await withEinkBundleServer(async (server) => {
    const response = await fetchBundle(server);
    assert.equal(response.status, 200);
    const bundle = await response.json();
    assert.equal(bundle.version, 1);
    assert.deepEqual(
      bundle.playlist.map((group) => [group.subject, group.total, group.items.length]),
      [
        ["math", 0, 0],
        ["chinese", 0, 0],
        ["english", 0, 0]
      ]
    );
  });
});

test("学习包遵守字词每日上限", async () => {
  await withEinkBundleServer(async (server) => {
    const limited = await apiJson(server, "/api/vocab/settings", {
      method: "PUT",
      body: { dailyLimit: 5 }
    });
    assert.equal(limited.status, 200);
    await createVocabItems(server, {
      subject: "chinese",
      dueAt: TODAY,
      entries: Array.from({ length: 6 }, (_, index) => ({
        term: `字${index + 1}`,
        pinyin: `zi${index + 1}`
      }))
    });

    const bundle = await (await fetchBundle(server)).json();
    assert.equal(bySubject(bundle, "chinese").total, 5);
    assert.equal(bySubject(bundle, "chinese").items.length, 5);
  });
});

test("数据读取失败时返回 503 而不伪造 0", () => {
  const failingRepository = new EinkPageService({
    repository: {
      getDueReviewCandidates() {
        throw new Error("database offline");
      }
    },
    attachmentStore: {},
    vocabStore: {
      dictation: () => ({
        subject: "chinese",
        mode: "pinyin_to_hanzi",
        items: []
      })
    }
  });
  assert.throws(
    () => failingRepository.getBundle({ studentId: 1 }),
    (error) =>
      error.status === 503 && error.code === "EINK_BUNDLE_UNAVAILABLE"
  );

  const failingVocab = new EinkPageService({
    repository: { getDueReviewCandidates: () => [] },
    attachmentStore: {},
    vocabStore: {
      dictation() {
        throw new Error("vocab table locked");
      }
    }
  });
  assert.throws(
    () => failingVocab.getBundle({ studentId: 1 }),
    (error) =>
      error.status === 503 && error.code === "EINK_BUNDLE_UNAVAILABLE"
  );
});
