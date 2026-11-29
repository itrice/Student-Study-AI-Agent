import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { LearningRepository } from "../src/database.js";
import { shanghaiDateKey } from "../src/feedback-calendar.js";
import {
  buildHomeSummary,
  buildWeek,
  computeStreak,
  shiftDateKey
} from "../src/home-summary.js";
import {
  startServer,
  stopServer
} from "./helpers/http-fixture.js";

test("连续天数按今天是否活跃向前回溯", () => {
  assert.deepEqual(
    computeStreak({ todayKey: "2026-11-29", activeDays: [] }),
    { days: 0, todayActive: false }
  );
  assert.deepEqual(
    computeStreak({
      todayKey: "2026-11-29",
      activeDays: ["2026-11-25", "2026-11-26"]
    }),
    { days: 0, todayActive: false }
  );
  assert.deepEqual(
    computeStreak({
      todayKey: "2026-11-29",
      activeDays: ["2026-11-27", "2026-11-28"]
    }),
    { days: 2, todayActive: false }
  );
  assert.deepEqual(
    computeStreak({
      todayKey: "2026-11-29",
      activeDays: ["2026-11-27", "2026-11-28", "2026-11-29"]
    }),
    { days: 3, todayActive: true }
  );
  assert.deepEqual(
    computeStreak({
      todayKey: "2026-11-29",
      activeDays: ["2026-11-27", "2026-11-29"]
    }),
    { days: 1, todayActive: true }
  );
});

test("连续天数可跨月、跨年回溯", () => {
  assert.deepEqual(
    computeStreak({
      todayKey: "2026-12-02",
      activeDays: ["2026-11-30", "2026-12-01", "2026-12-02"]
    }),
    { days: 3, todayActive: true }
  );
  assert.deepEqual(
    computeStreak({
      todayKey: "2027-01-01",
      activeDays: ["2026-12-30", "2026-12-31", "2027-01-01"]
    }),
    { days: 3, todayActive: true }
  );
  assert.equal(shiftDateKey("2026-03-01", -1), "2026-02-28");
  assert.equal(shiftDateKey("2026-12-31", 1), "2027-01-01");
});

test("近 7 天固定包含今天并按日期升序", () => {
  const week = buildWeek({
    todayKey: "2026-11-29",
    mathDays: ["2026-11-23"],
    vocabDays: ["2026-11-29"]
  });
  assert.equal(week.length, 7);
  assert.deepEqual(
    week.map((day) => day.date),
    [
      "2026-11-23",
      "2026-11-24",
      "2026-11-25",
      "2026-11-26",
      "2026-11-27",
      "2026-11-28",
      "2026-11-29"
    ]
  );
  assert.deepEqual(week[0], {
    date: "2026-11-23",
    active: true,
    math: true,
    vocab: false
  });
  assert.deepEqual(week[6], {
    date: "2026-11-29",
    active: true,
    math: false,
    vocab: true
  });

  const emptyWeek = buildWeek({
    todayKey: "2026-11-29",
    mathDays: [],
    vocabDays: []
  });
  assert.equal(emptyWeek.length, 7);
  assert.equal(emptyWeek.at(-1).date, "2026-11-29");
  assert.ok(emptyWeek.every((day) => day.active === false));
});

test("首页摘要合并数学与字词的学习日", () => {
  const summary = buildHomeSummary({
    todayKey: "2026-11-29",
    quote: "每天进步一点点",
    tasks: {
      chinese: { due: 2, deferred: 0, reviewedToday: 1 },
      english: { due: 0, deferred: 0, reviewedToday: 0 },
      math: { due: 1, total: 4, mastered: 2 }
    },
    mathDays: ["2026-11-23", "2026-11-29"],
    vocabDays: ["2026-11-28", "2026-11-29"]
  });
  assert.equal(summary.date, "2026-11-29");
  assert.equal(summary.quote, "每天进步一点点");
  assert.deepEqual(summary.streak, { days: 2, todayActive: true });
  assert.equal(summary.week.length, 7);
  assert.equal(summary.tasks.math.total, 4);
});

function seedMathActivity(directory) {
  const repository = new LearningRepository(
    path.join(directory, "learning.sqlite")
  );
  try {
    const student = repository.db
      .prepare("SELECT id FROM students ORDER BY id LIMIT 1")
      .get();
    assert.ok(student, "基线学生应已创建");
    const now = new Date().toISOString();
    const mistake = repository.db
      .prepare(
        `INSERT INTO mistakes
         (student_id, question, student_answer, correct_answer, analysis,
          knowledge_point, error_type, hint, created_at, updated_at, due_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        student.id,
        "1+1=?",
        "3",
        "2",
        "",
        "计算",
        "计算错误",
        "再算一次",
        now,
        now,
        now
      );
    repository.db
      .prepare(
        `INSERT INTO attempts (mistake_id, answer, is_correct, feedback, created_at)
         VALUES (?, ?, ?, ?, ?)`
      )
      .run(mistake.lastInsertRowid, "3", 0, "", now);
  } finally {
    repository.close();
  }
}

async function api(server, pathname, { method = "GET", body } = {}) {
  const response = await fetch(`${server.baseUrl}${pathname}`, {
    method,
    headers:
      body === undefined ? undefined : { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  return { status: response.status, data: await response.json() };
}

test(
  "/api/home/summary 返回日期、每日一句、连续天数、近 7 天与三科任务",
  { timeout: 30_000 },
  async () => {
    const directory = fs.mkdtempSync(
      path.join(os.tmpdir(), "math-coach-home-http-")
    );
    let server;
    try {
      seedMathActivity(directory);
      server = await startServer({ directory, prefix: "math-coach-home-http-" });

      const created = await api(server, "/api/vocab/items", {
        method: "POST",
        body: { subject: "chinese", text: "山 shān 高山" }
      });
      assert.equal(created.status, 201);
      const item = created.data.items[0];
      const reviewed = await api(server, "/api/vocab/reviews", {
        method: "POST",
        body: { reviews: [{ itemId: item.id, result: "correct" }] }
      });
      assert.equal(reviewed.status, 200);

      const dashboard = await api(server, "/api/dashboard");
      const summary = await api(server, "/api/home/summary");
      assert.equal(summary.status, 200);
      assert.deepEqual(Object.keys(summary.data).sort(), [
        "date",
        "quote",
        "streak",
        "tasks",
        "week"
      ]);
      assert.equal(summary.data.date, shanghaiDateKey());
      assert.equal(typeof summary.data.quote, "string");
      assert.ok(summary.data.quote.length > 0);
      assert.deepEqual(Object.keys(summary.data.streak).sort(), [
        "days",
        "todayActive"
      ]);
      assert.equal(summary.data.streak.todayActive, true);
      assert.equal(summary.data.streak.days, 1);

      assert.equal(summary.data.week.length, 7);
      assert.equal(summary.data.week.at(-1).date, summary.data.date);
      assert.equal(summary.data.week.at(-1).math, true);
      assert.equal(summary.data.week.at(-1).vocab, true);
      assert.equal(summary.data.week.at(-1).active, true);
      assert.ok(
        summary.data.week.every(
          (day) =>
            typeof day.math === "boolean" &&
            typeof day.vocab === "boolean" &&
            typeof day.active === "boolean"
        )
      );

      const tasks = summary.data.tasks;
      assert.deepEqual(Object.keys(tasks).sort(), [
        "chinese",
        "english",
        "math"
      ]);
      assert.deepEqual(Object.keys(tasks.chinese).sort(), [
        "deferred",
        "due",
        "reviewedToday"
      ]);
      assert.deepEqual(Object.keys(tasks.math).sort(), [
        "due",
        "mastered",
        "total"
      ]);
      assert.equal(tasks.chinese.reviewedToday, 1);
      assert.equal(tasks.chinese.due, 0);
      assert.deepEqual(tasks.math, {
        due: dashboard.data.stats.due,
        total: dashboard.data.stats.total,
        mastered: dashboard.data.stats.mastered
      });

      const repeated = await api(server, "/api/home/summary");
      assert.equal(repeated.data.quote, summary.data.quote);
    } finally {
      if (server) await stopServer(server.child);
      fs.rmSync(directory, { recursive: true, force: true });
    }
  }
);
