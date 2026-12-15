import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import sharp from "sharp";
import { LearningRepository } from "../src/database.js";
import { AttachmentStore } from "../src/attachments.js";
import {
  EINK_DASHBOARD_LAYOUT_VERSION,
  EINK_QUOTES,
  EINK_QUOTE_CATALOG_HASH,
  EINK_QUOTE_VERSION,
  buildDashboardCalendar,
  dashboardSvg,
  formatDashboardDate,
  formatDueCount,
  renderEinkDashboard,
  selectDailyQuote
} from "../src/eink/dashboard.js";
import { measure } from "../src/eink/text-layout.js";
import {
  EinkPageService,
  dashboardEtag
} from "../src/eink/service.js";
import {
  EINK_FRAME_BYTES,
  EINK_HEIGHT,
  EINK_WIDTH
} from "../src/eink/render.js";
import { createVocabStore } from "../src/vocab/store.js";
import { addDays, toDateKey } from "../src/vocab/schedule.js";
import { startServer, stopServer } from "./helpers/http-fixture.js";

function createMistake(repository) {
  return repository.createMistake({
    question: "看板测试题",
    studentAnswer: "1",
    correctAnswer: "2",
    analysis: "测试解析",
    knowledgePoint: "百分数",
    errorType: "计算错误"
  });
}

test("看板日期、三科计数布局和核验名言规则稳定", async () => {
  assert.equal(formatDashboardDate("2026-11-23"), "2026年11月23日  周一");
  assert.equal(formatDueCount(0), "0");
  assert.equal(formatDueCount(999), "999");
  assert.equal(formatDueCount(1000), "999+");
  assert.equal(EINK_DASHBOARD_LAYOUT_VERSION, "eink-dashboard-v3");
  assert.equal(EINK_QUOTE_VERSION, "eink-quotes-v2");
  assert.match(EINK_QUOTE_CATALOG_HASH, /^[0-9a-f]{12}$/);

  const calendar = buildDashboardCalendar("2026-11", [
    { date: "2026-11-23", hasActivity: true }
  ]);
  assert.equal(calendar.length, 42);
  const firstDay = calendar.find((cell) => !cell.blank);
  assert.equal(calendar.indexOf(firstDay), 6);
  assert.equal(firstDay.day, 1);
  assert.equal(
    calendar.find((cell) => cell.date === "2026-11-23").hasActivity,
    true
  );

  const quote = selectDailyQuote("2026-11-23");
  assert.deepEqual(quote, selectDailyQuote("2026-11-23"));
  assert.ok(
    EINK_QUOTES.some(
      (entry) =>
        entry.text === quote.text && entry.source === quote.source
    )
  );
  for (const entry of EINK_QUOTES) {
    assert.ok(entry.text.length > 0);
    assert.match(entry.source, /^——/);
    assert.match(entry.source, /《[^》]+》/);
  }

  const model = {
    dateKey: "2026-11-23",
    monthKey: "2026-11",
    dueCounts: { chinese: 2, math: 12, english: 3 },
    dueAvailable: true,
    calendarAvailable: true,
    calendarDays: [
      { date: "2026-11-23", hasActivity: true }
    ],
    quote
  };
  const svg = dashboardSvg(model);
  assert.match(svg, /学习看板/);
  assert.match(svg, /2026年11月23日/);
  assert.match(svg, /11月学习日历/);
  assert.match(svg, /今日复习/);
  for (const [label, key, count] of [
    ["语文", "chinese", 2],
    ["数学", "math", 12],
    ["英语", "english", 3]
  ]) {
    assert.match(svg, new RegExp(`class="due-label"[^>]*>${label}<`));
    assert.match(
      svg,
      new RegExp(`class="due-count due-count-${key}"[^>]*>${count}<`)
    );
  }
  assert.doesNotMatch(svg, /道题待复习/);
  assert.doesNotMatch(svg, /今天没有到期题目/);
  assert.doesNotMatch(svg, /今天要复习/);
  assert.equal(
    [...svg.matchAll(/class="completion-check"/g)].length,
    1
  );
  assert.match(
    svg,
    /<path class="completion-check" d="M [\d.]+ [\d.]+ L [\d.]+ [\d.]+ L [\d.]+ [\d.]+"/
  );
  assert.doesNotMatch(svg, /<circle/);
  assert.doesNotMatch(svg, /✓|✔|😊|☺/);
  assert.doesNotMatch(
    dashboardSvg({ ...model, calendarDays: [] }),
    /class="completion-check"/
  );

  const threeDigits = {
    ...model,
    dueCounts: { chinese: 999, math: 999, english: 999 }
  };
  const threeDigitSvg = dashboardSvg(threeDigits);
  for (const [label, key] of [
    ["语文", "chinese"],
    ["数学", "math"],
    ["英语", "english"]
  ]) {
    assert.match(
      threeDigitSvg,
      new RegExp(`class="due-count due-count-${key}"[^>]*>999<`)
    );
    const labelRight = 564 + measure(label, 22, 700);
    const numberLeft = 760 - measure("999+", 44, 700);
    assert.ok(
      numberLeft - labelRight >= 32,
      `${label} 标签与三位数之间必须保留安全间距`
    );
  }

  const rendered = await renderEinkDashboard(model);
  assert.equal(rendered.frame.length, EINK_FRAME_BYTES);
  assert.equal(rendered.frame.length, 48_000);
  const png = await sharp(rendered.png).metadata();
  assert.equal(png.width, EINK_WIDTH);
  assert.equal(png.height, EINK_HEIGHT);
  const { data: pixels, info: pixelInfo } = await sharp(rendered.png)
    .raw()
    .toBuffer({ resolveWithObject: true });
  assert.equal(pixelInfo.width, EINK_WIDTH);
  assert.equal(pixelInfo.height, EINK_HEIGHT);
  const frameFromPng = Buffer.alloc(EINK_FRAME_BYTES, 0xff);
  for (let y = 0; y < EINK_HEIGHT; y += 1) {
    for (let x = 0; x < EINK_WIDTH; x += 1) {
      const offset = (y * EINK_WIDTH + x) * pixelInfo.channels;
      if (pixels[offset] < 160) {
        frameFromPng[y * (EINK_WIDTH / 8) + Math.floor(x / 8)] &=
          ~(0x80 >> (x % 8));
      }
    }
  }
  assert.deepEqual(frameFromPng, rendered.frame);

  const initialEtag = dashboardEtag(model, rendered.frame);
  for (const key of ["chinese", "math", "english"]) {
    assert.notEqual(
      initialEtag,
      dashboardEtag(
        {
          ...model,
          dueCounts: {
            ...model.dueCounts,
            [key]: model.dueCounts[key] + 1
          }
        },
        rendered.frame
      )
    );
  }
  assert.notEqual(
    initialEtag,
    dashboardEtag({ ...model, quoteVersion: "eink-quotes-next" }, rendered.frame)
  );
  assert.notEqual(
    initialEtag,
    dashboardEtag(
      { ...model, quoteCatalogHash: "000000000000" },
      rendered.frame
    )
  );
});

test("较长名言在版面内换成两行且不截断", async () => {
  const quote = {
    text: "博学之，审问之，慎思之，明辨之，笃行之。每天认真读书，保持好奇，一步一步向前走。",
    source: "——《礼记·中庸》"
  };
  const model = {
    dateKey: "2026-11-23",
    monthKey: "2026-11",
    dueCounts: { chinese: 100, math: 88, english: 7 },
    dueAvailable: true,
    calendarAvailable: true,
    calendarDays: [{ date: "2026-11-23", hasActivity: true }],
    quote,
    quoteVersion: EINK_QUOTE_VERSION
  };
  const svg = dashboardSvg(model);
  const lineMatches = [
    ...svg.matchAll(
      /<text class="quote-line" x="24" y="([\d.]+)" font-size="([\d.]+)"[^>]*>([^<]*)<\/text>/g
    )
  ];
  assert.equal(lineMatches.length, 2);
  assert.equal(lineMatches.map((match) => match[3]).join(""), quote.text);
  assert.ok(lineMatches.every((match) => Number(match[2]) >= 20));
  const sourceMatch = svg.match(
    /<text class="quote-source" x="776" y="([\d.]+)" font-size="([\d.]+)"[^>]*>([^<]*)<\/text>/
  );
  assert.ok(sourceMatch);
  assert.equal(sourceMatch[3], quote.source);
  assert.ok(Number(sourceMatch[1]) > Number(lineMatches[1][1]) + 20);

  const rendered = await renderEinkDashboard(model);
  assert.equal(rendered.frame.length, 48_000);
  const png = await sharp(rendered.png).metadata();
  assert.equal(png.width, EINK_WIDTH);
  assert.equal(png.height, EINK_HEIGHT);
});

function createVocabItem(
  vocabStore,
  studentId,
  subject,
  term,
  { dueAt = "2026-11-20", reviewAt = null, result = "incorrect", mastered = false }
) {
  const termId =
    subject === "chinese"
      ? vocabStore.findOrCreateZhTerm({
          word: term,
          kind: Array.from(term).length === 1 ? "char" : "word",
          pinyin: "cí"
        })
      : vocabStore.findOrCreateEnTerm({
          term,
          meaning: `释义 ${term}`
        });
  const item = vocabStore.createItem({
    studentId,
    subject,
    termId,
    dueAt
  }).item;
  if (reviewAt) {
    vocabStore.submitReviews({
      studentId,
      reviews: [{ itemId: item.id, result }],
      now: new Date(reviewAt)
    });
  }
  if (mastered) {
    vocabStore.updateItem({
      studentId,
      itemId: item.id,
      status: "mastered"
    });
  }
  return item;
}

test("看板服务缓存、三科真实到期数量、空队列和数据不可用", async () => {
  const directory = fs.mkdtempSync(
    path.join(os.tmpdir(), "math-coach-eink-dashboard-store-")
  );
  const repository = new LearningRepository(
    path.join(directory, "learning.sqlite")
  );
  const store = new AttachmentStore({
    directory: path.join(directory, "attachments")
  });
  const vocabStore = createVocabStore(repository.db);
  const student = repository.getStudent();
  vocabStore.getSettings(student.id);
  const mistake = createMistake(repository);
  repository.db
    .prepare(
      `UPDATE review_schedule
       SET next_review_at = '2026-11-20T00:00:00.000Z'
       WHERE mistake_id = ? AND active = 1`
    )
    .run(mistake.id);
  repository.db
    .prepare(
      "UPDATE mistakes SET due_at = '2026-11-20T00:00:00.000Z' WHERE id = ?"
    )
    .run(mistake.id);
  repository.db
    .prepare(
      `INSERT INTO attempts (
        mistake_id, answer, is_correct, feedback, created_at, outcome
      ) VALUES (?, '1', 0, '测试', ?, 'incorrect')`
    )
    .run(mistake.id, "2026-11-23T01:00:00.000Z");

  for (const subject of ["chinese", "english"]) {
    const prefix = subject === "chinese" ? "字" : "word";
    createVocabItem(vocabStore, student.id, subject, `${prefix}due`, {
      reviewAt: "2026-11-20T02:00:00.000Z"
    });
    createVocabItem(vocabStore, student.id, subject, `${prefix}unlearned`, {
      dueAt: "2026-11-20"
    });
    createVocabItem(vocabStore, student.id, subject, `${prefix}future`, {
      reviewAt: "2026-11-22T02:00:00.000Z",
      result: "correct"
    });
    createVocabItem(vocabStore, student.id, subject, `${prefix}mastered`, {
      reviewAt: "2026-11-20T02:00:00.000Z",
      mastered: true
    });
  }

  const service = new EinkPageService({
    repository,
    attachmentStore: store,
    vocabStore
  });
  const readOnlyBefore = repository.db
    .prepare(
      `SELECT
        (SELECT COUNT(*) FROM attempts) AS attempts,
        (SELECT COUNT(*) FROM hint_events) AS hints,
        (SELECT COUNT(*) FROM review_schedule) AS schedules,
        (SELECT COUNT(*) FROM vocab_items) AS vocabItems,
        (SELECT COUNT(*) FROM vocab_review_events) AS vocabEvents`
    )
    .get();
  const now = new Date("2026-11-23T04:00:00.000Z");
  const first = await service.getDashboard({ now });
  const second = await service.getDashboard({ now });
  const readOnlyAfter = repository.db
    .prepare(
      `SELECT
        (SELECT COUNT(*) FROM attempts) AS attempts,
        (SELECT COUNT(*) FROM hint_events) AS hints,
        (SELECT COUNT(*) FROM review_schedule) AS schedules,
        (SELECT COUNT(*) FROM vocab_items) AS vocabItems,
        (SELECT COUNT(*) FROM vocab_review_events) AS vocabEvents`
    )
    .get();
  assert.deepEqual(readOnlyAfter, readOnlyBefore);
  assert.deepEqual(first.model.dueCounts, {
    chinese: 1,
    math: 1,
    english: 1
  });
  assert.equal(first.model.dueAvailable, true);
  assert.equal(first.model.quoteCatalogHash, EINK_QUOTE_CATALOG_HASH);
  assert.equal(
    first.model.calendarDays.find(
      (day) => day.date === "2026-11-23"
    ).hasActivity,
    true
  );
  assert.equal(first.cacheHit, false);
  assert.equal(second.cacheHit, true);
  assert.equal(first.etag, second.etag);

  createVocabItem(vocabStore, student.id, "chinese", "再学", {
    reviewAt: "2026-11-20T02:00:00.000Z"
  });
  const chineseChanged = await service.getDashboard({ now });
  assert.deepEqual(chineseChanged.model.dueCounts, {
    chinese: 2,
    math: 1,
    english: 1
  });
  assert.notEqual(chineseChanged.etag, first.etag);
  assert.notDeepEqual(chineseChanged.frame, first.frame);

  createVocabItem(vocabStore, student.id, "english", "again", {
    reviewAt: "2026-11-20T02:00:00.000Z"
  });
  const englishChanged = await service.getDashboard({ now });
  assert.deepEqual(englishChanged.model.dueCounts, {
    chinese: 2,
    math: 1,
    english: 2
  });
  assert.notEqual(englishChanged.etag, chineseChanged.etag);
  assert.notDeepEqual(englishChanged.frame, chineseChanged.frame);

  repository.db
    .prepare(
      `INSERT INTO attempts (
        mistake_id, answer, is_correct, feedback, created_at, outcome
      ) VALUES (?, '1', 0, '测试', ?, 'incorrect')`
    )
    .run(mistake.id, "2026-11-22T01:00:00.000Z");
  const activityChanged = await service.getDashboard({ now });
  assert.deepEqual(activityChanged.model.dueCounts, {
    chinese: 2,
    math: 1,
    english: 2
  });
  assert.notEqual(activityChanged.etag, englishChanged.etag);

  const secondMistake = createMistake(repository);
  repository.db
    .prepare(
      `UPDATE review_schedule
       SET next_review_at = '2026-11-20T00:00:00.000Z'
       WHERE mistake_id = ? AND active = 1`
    )
    .run(secondMistake.id);
  repository.db
    .prepare(
      "UPDATE mistakes SET due_at = '2026-11-20T00:00:00.000Z' WHERE id = ?"
    )
    .run(secondMistake.id);
  const changed = await service.getDashboard({ now });
  assert.deepEqual(changed.model.dueCounts, {
    chinese: 2,
    math: 2,
    english: 2
  });
  assert.notEqual(changed.etag, activityChanged.etag);
  assert.notDeepEqual(changed.frame, activityChanged.frame);

  const emptyRepository = new LearningRepository();
  const emptyVocabStore = createVocabStore(emptyRepository.db);
  const emptyStudent = emptyRepository.getStudent();
  emptyVocabStore.getSettings(emptyStudent.id);
  const empty = await new EinkPageService({
    repository: emptyRepository,
    attachmentStore: store,
    vocabStore: emptyVocabStore
  }).getDashboard({ now });
  assert.equal(empty.frame.length, 48_000);
  assert.equal(empty.model.dueAvailable, true);
  assert.deepEqual(empty.model.dueCounts, {
    chinese: 0,
    math: 0,
    english: 0
  });
  const emptySvg = dashboardSvg(empty.model);
  assert.match(emptySvg, /class="due-count due-count-chinese"[^>]*>0</);
  assert.match(emptySvg, /class="due-count due-count-math"[^>]*>0</);
  assert.match(emptySvg, /class="due-count due-count-english"[^>]*>0</);
  emptyRepository.close();
  repository.close();

  const unavailableService = new EinkPageService({
    repository: {
      getStudent() {
        throw new Error("database unavailable");
      },
      countDueReviews() {
        throw new Error("database unavailable");
      },
      buildFeedbackCalendar() {
        throw new Error("database unavailable");
      }
    },
    attachmentStore: store,
    vocabStore: {
      reviewToday() {
        throw new Error("database unavailable");
      }
    }
  });
  const unavailable = await unavailableService.getDashboard({ now });
  assert.equal(unavailable.frame.length, 48_000);
  assert.equal(unavailable.model.dueAvailable, false);
  assert.equal(unavailable.model.calendarAvailable, false);
  assert.equal(unavailable.model.calendarDays.length, 0);
  const unavailableSvg = dashboardSvg(unavailable.model);
  assert.match(unavailableSvg, /数据暂不可用/);
  assert.doesNotMatch(unavailableSvg, /class="due-count/);
  fs.rmSync(directory, { recursive: true, force: true });
});

test(
  "HTTP 看板返回 48000 字节、强 ETag、304 且无 preview",
  { timeout: 30_000 },
  async () => {
    const { child, directory, baseUrl } = await startServer({
      prefix: "math-coach-eink-dashboard-http-"
    });
    try {
      const todayKey = toDateKey();
      const yesterday = addDays(todayKey, -1);
      const create = await fetch(`${baseUrl}/api/mistakes`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          subject: "math",
          question: "HTTP 看板测试题",
          studentAnswer: "1",
          correctAnswer: "2",
          analysis: "测试",
          knowledgePoint: "百分数",
          errorType: "计算错误"
        })
      });
      assert.equal(create.status, 201);
      const mistake = await create.json();
      const attempt = await fetch(
        `${baseUrl}/api/mistakes/${mistake.id}/attempts`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            answer: "1",
            independent: true,
            hintLevel: 0
          })
        }
      );
      assert.equal(attempt.status, 200);
      await attempt.arrayBuffer();

      const dashboard = await fetch(`${baseUrl}/api/eink/dashboard`);
      assert.equal(dashboard.status, 200);
      assert.equal(
        dashboard.headers.get("content-type"),
        "application/octet-stream"
      );
      assert.equal(dashboard.headers.get("content-length"), "48000");
      assert.equal(dashboard.headers.get("content-encoding"), null);
      assert.equal(dashboard.headers.get("cache-control"), "no-transform");
      assert.equal(
        dashboard.headers.get("x-content-type-options"),
        "nosniff"
      );
      const etag = dashboard.headers.get("etag");
      assert.match(etag, /^"[0-9a-f]{64}"$/);
      assert.equal(dashboard.headers.get("x-etag"), etag);
      assert.equal((await dashboard.arrayBuffer()).byteLength, 48_000);

      const cached = await fetch(`${baseUrl}/api/eink/dashboard`, {
        headers: { "If-None-Match": etag }
      });
      assert.equal(cached.status, 304);
      assert.equal(cached.headers.get("content-length"), null);
      assert.equal((await cached.arrayBuffer()).byteLength, 0);

      const secondCreate = await fetch(`${baseUrl}/api/mistakes`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          subject: "math",
          question: "第二道到期题",
          correctAnswer: "3",
          knowledgePoint: "圆",
          errorType: "不会做"
        })
      });
      assert.equal(secondCreate.status, 201);
      await secondCreate.arrayBuffer();
      const changed = await fetch(`${baseUrl}/api/eink/dashboard`);
      assert.equal(changed.status, 200);
      assert.notEqual(changed.headers.get("etag"), etag);
      assert.equal((await changed.arrayBuffer()).byteLength, 48_000);
      let previousEtag = changed.headers.get("etag");

      for (const payload of [
        {
          subject: "chinese",
          term: "山",
          kind: "char",
          pinyin: "shān"
        },
        {
          subject: "english",
          term: "apple",
          meaning: "苹果"
        }
      ]) {
        const created = await fetch(`${baseUrl}/api/vocab/items`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ ...payload, dueAt: yesterday })
        });
        assert.equal(created.status, 201);
        const createdBody = await created.json();
        const itemId = createdBody.items[0].id;
        const reviewed = await fetch(`${baseUrl}/api/vocab/reviews`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            reviews: [{ itemId, result: "incorrect" }]
          })
        });
        assert.equal(reviewed.status, 200);
        await reviewed.arrayBuffer();
        const moved = await fetch(`${baseUrl}/api/vocab/items/${itemId}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ dueAt: yesterday })
        });
        assert.equal(moved.status, 200);
        await moved.arrayBuffer();

        const subjectChanged = await fetch(
          `${baseUrl}/api/eink/dashboard`
        );
        assert.equal(subjectChanged.status, 200);
        assert.notEqual(subjectChanged.headers.get("etag"), previousEtag);
        assert.equal((await subjectChanged.arrayBuffer()).byteLength, 48_000);
        previousEtag = subjectChanged.headers.get("etag");
      }

      const preview = await fetch(
        `${baseUrl}/api/eink/dashboard/preview`
      );
      assert.equal(preview.status, 404);
      await preview.arrayBuffer();
    } finally {
      await stopServer(child);
      fs.rmSync(directory, { recursive: true, force: true });
    }
  }
);
