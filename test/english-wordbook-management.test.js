import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { LearningRepository } from "../src/database.js";
import { importVocabCatalog } from "../scripts/import-vocab-catalog.mjs";
import { startServer, stopServer } from "./helpers/http-fixture.js";

const VOCAB_SEED = {
  meta: { reviewStatus: "unreviewed" },
  textbooks: [
    {
      textbookKey: "test-zh-management",
      subject: "chinese",
      editionKey: "test-edition-zh-management",
      publisher: "测试出版社",
      edition: "测试版",
      grade: 6,
      semester: "upper",
      displayName: "测试语文教材",
      units: [
        {
          unitNo: 1,
          title: "第一单元",
          lessons: [{ lessonNo: 1, title: "课文一" }],
          entries: [
            {
              term: "山",
              kind: "char",
              pinyin: "shān",
              listType: "会写",
              lessonNo: 1,
              position: 1
            }
          ]
        }
      ]
    },
    {
      textbookKey: "test-en-management",
      subject: "english",
      editionKey: "test-edition-en-management",
      publisher: "测试出版社",
      edition: "测试版",
      grade: 6,
      semester: "upper",
      displayName: "测试英语教材",
      units: [
        {
          unitNo: 1,
          title: "Unit 1",
          lessons: [{ lessonNo: 1, title: "Part A" }],
          entries: [
            {
              term: "apple",
              phonetic: "ˈæpl",
              pos: "n.",
              meaning: "苹果",
              listType: "单词",
              lessonNo: 1,
              position: 1
            },
            {
              term: "banana",
              phonetic: "bəˈnɑːnə",
              pos: "n.",
              meaning: "香蕉",
              listType: "单词",
              lessonNo: 1,
              position: 2
            }
          ]
        }
      ]
    }
  ]
};

function seedDatabase(directory) {
  const repository = new LearningRepository(
    path.join(directory, "learning.sqlite")
  );
  try {
    importVocabCatalog(repository.db, VOCAB_SEED);
    const byKey = repository.db.prepare(
      "SELECT id FROM textbooks WHERE textbook_key = ?"
    );
    return {
      englishTextbookId: Number(byKey.get("test-en-management").id),
      chineseTextbookId: Number(byKey.get("test-zh-management").id)
    };
  } finally {
    repository.close();
  }
}

async function withVocabServer(callback) {
  const directory = fs.mkdtempSync(
    path.join(os.tmpdir(), "math-coach-wordbook-management-")
  );
  const seedIds = seedDatabase(directory);
  const server = await startServer({
    directory,
    prefix: "math-coach-wordbook-management-"
  });
  try {
    return await callback({ ...server, seedIds });
  } finally {
    await stopServer(server.child);
    fs.rmSync(directory, { recursive: true, force: true });
  }
}

async function api(
  server,
  pathname,
  { method = "GET", body, headers = {} } = {}
) {
  const requestHeaders = { ...headers };
  if (body !== undefined) requestHeaders["content-type"] = "application/json";
  const response = await fetch(`${server.baseUrl}${pathname}`, {
    method,
    headers: requestHeaders,
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  return { status: response.status, data: await response.json() };
}

async function createBook(server, name) {
  const response = await api(server, "/api/vocab/textbooks", {
    method: "POST",
    body: { name, grade: 6, semester: "upper" }
  });
  assert.equal(response.status, 201);
  return response.data;
}

async function importWords(server, textbookId, rows) {
  const text = [
    "单词,音标,中文含义",
    ...rows.map(([term, meaning]) => `${term},/${term}/,${meaning}`)
  ].join("\n");
  const response = await api(
    server,
    `/api/vocab/textbooks/${textbookId}/import`,
    { method: "POST", body: { text } }
  );
  assert.equal(response.status, 200);
  assert.equal(response.data.failed, 0);
}

function withDatabase(server, callback) {
  const db = new DatabaseSync(server.databasePath);
  db.exec("PRAGMA foreign_keys = ON");
  try {
    return callback(db);
  } finally {
    db.close();
  }
}

test("自建英语词书支持单项和组合修改，并保护内置教材", async () => {
  await withVocabServer(async (server) => {
    const book = await createBook(server, "六年级英语词书");

    const renamed = await api(server, `/api/vocab/textbooks/${book.id}`, {
      method: "PATCH",
      body: { name: "  六年级核心词汇  " }
    });
    assert.equal(renamed.status, 200);
    assert.deepEqual(renamed.data, {
      id: book.id,
      name: "六年级核心词汇",
      kind: "wordbook",
      subject: "english",
      grade: 6,
      semester: "upper"
    });

    const gradeOnly = await api(server, `/api/vocab/textbooks/${book.id}`, {
      method: "PATCH",
      body: { grade: 7 }
    });
    assert.equal(gradeOnly.status, 200);
    assert.equal(gradeOnly.data.grade, 7);
    assert.equal(gradeOnly.data.semester, "upper");

    const semesterOnly = await api(
      server,
      `/api/vocab/textbooks/${book.id}`,
      { method: "PATCH", body: { semester: "lower" } }
    );
    assert.equal(semesterOnly.status, 200);
    assert.equal(semesterOnly.data.grade, 7);
    assert.equal(semesterOnly.data.semester, "lower");

    const cleared = await api(server, `/api/vocab/textbooks/${book.id}`, {
      method: "PATCH",
      body: { grade: null, semester: null }
    });
    assert.equal(cleared.status, 200);
    assert.equal(cleared.data.grade, null);
    assert.equal(cleared.data.semester, null);

    const stored = withDatabase(server, (db) =>
      db
        .prepare("SELECT display_name, grade, semester FROM textbooks WHERE id = ?")
        .get(book.id)
    );
    assert.deepEqual(
      { ...stored },
      {
        display_name: "六年级核心词汇",
        grade: 0,
        semester: "full"
      }
    );

    const list = await api(server, "/api/vocab/textbooks?subject=english");
    const listed = list.data.textbooks.find((entry) => entry.id === book.id);
    assert.equal(listed.subject, "english");
    assert.equal(listed.name, "六年级核心词汇");

    for (const body of [
      {},
      { subject: "chinese" },
      { name: 123 },
      { name: "   " },
      { name: "x".repeat(81) },
      { grade: "6" },
      { grade: true },
      { grade: 6.5 },
      { grade: 0 },
      { grade: 13 },
      { grade: "six" },
      { semester: true },
      { semester: "spring" }
    ]) {
      const invalid = await api(server, `/api/vocab/textbooks/${book.id}`, {
        method: "PATCH",
        body
      });
      assert.equal(invalid.status, 400);
    }

    const protectedBook = await api(
      server,
      `/api/vocab/textbooks/${server.seedIds.englishTextbookId}`,
      { method: "PATCH", body: { name: "不能修改" } }
    );
    assert.equal(protectedBook.status, 409);
    assert.equal(protectedBook.data.code, "VOCAB_WORDBOOK_PROTECTED");

    const wrongSubject = await api(
      server,
      `/api/vocab/textbooks/${server.seedIds.chineseTextbookId}`,
      { method: "PATCH", body: { name: "不能修改" } }
    );
    assert.equal(wrongSubject.status, 404);

    const missing = await api(server, "/api/vocab/textbooks/999999", {
      method: "PATCH",
      body: { name: "不存在" }
    });
    assert.equal(missing.status, 404);
  });
});

test("删除词书会清理独占数据、重挂共享词并保留其他词书与掌握状态", async () => {
  await withVocabServer(async (server) => {
    const target = await createBook(server, "待删除词书");
    const other = await createBook(server, "保留词书");
    await importWords(server, target.id, [
      ["pear", "梨"],
      ["kiwi", "猕猴桃"]
    ]);
    await importWords(server, other.id, [
      ["pear", "梨"],
      ["orange", "橙子"]
    ]);

    const setup = withDatabase(server, (db) => {
      const targetUnit = db
        .prepare(
          "SELECT id FROM textbook_units WHERE textbook_id = ? ORDER BY id LIMIT 1"
        )
        .get(target.id);
      const timestamp = new Date().toISOString();
      db.prepare(
        `INSERT INTO textbook_lessons
         (textbook_id, unit_id, lesson_no, title, position, review_status,
          source_key, note, created_at, updated_at)
         VALUES (?, ?, 1, '临时课文', 1, 'unreviewed', '', '', ?, ?)`
      ).run(target.id, targetUnit.id, timestamp, timestamp);

      const rows = db
        .prepare(
          `SELECT i.id AS item_id, i.term_id, e.term, i.source_occurrence_id,
                  o.textbook_id AS source_textbook_id
           FROM vocab_items i
           JOIN en_terms e ON e.id = i.term_id
           JOIN en_occurrences o ON o.id = i.source_occurrence_id
           WHERE i.subject = 'english' AND e.term IN ('pear', 'kiwi')`
        )
        .all();
      return {
        targetUnitId: Number(targetUnit.id),
        pear: rows.find((row) => row.term === "pear"),
        kiwi: rows.find((row) => row.term === "kiwi"),
        builtinOccurrenceCount: Number(
          db
            .prepare(
              "SELECT COUNT(*) AS count FROM en_occurrences WHERE textbook_id = ?"
            )
            .get(server.seedIds.englishTextbookId).count
        )
      };
    });
    assert.equal(setup.pear.source_textbook_id, target.id);
    assert.equal(setup.kiwi.source_textbook_id, target.id);

    const reviewed = await api(server, "/api/vocab/reviews", {
      method: "POST",
      body: {
        reviews: [
          { itemId: setup.pear.item_id, result: "correct" },
          { itemId: setup.kiwi.item_id, result: "correct" }
        ]
      }
    });
    assert.equal(reviewed.status, 200);

    const mastered = await api(
      server,
      `/api/vocab/items/${setup.pear.item_id}`,
      { method: "PATCH", body: { status: "mastered" } }
    );
    assert.equal(mastered.status, 200);

    const plan = await api(server, "/api/vocab/training-plan", {
      method: "PUT",
      body: { subject: "english", textbookId: target.id, durationDays: 30 }
    });
    assert.equal(plan.status, 200);

    const selected = await api(server, "/api/vocab/settings", {
      method: "PUT",
      body: { englishTextbookId: target.id }
    });
    assert.equal(selected.status, 200);
    assert.equal(selected.data.textbooks.english, target.id);

    withDatabase(server, (db) => {
      const timestamp = new Date().toISOString();
      const secondStudentId = Number(
        db
          .prepare(
            "INSERT INTO students (name, grade, created_at) VALUES (?, ?, ?)"
          )
          .run("第二位学生", 6, timestamp).lastInsertRowid
      );
      db.prepare(
        `INSERT INTO vocab_settings
         (student_id, daily_limit, english_mode, english_textbook_id, updated_at)
         VALUES (?, 25, 'zh_to_en', ?, ?)`
      ).run(secondStudentId, target.id, timestamp);
    });

    const withoutConfirmation = await api(
      server,
      `/api/vocab/textbooks/${target.id}`,
      { method: "DELETE" }
    );
    assert.equal(withoutConfirmation.status, 400);
    assert.equal(
      (
        await api(server, "/api/vocab/textbooks?subject=english")
      ).data.textbooks.some((entry) => entry.id === target.id),
      true
    );

    const protectedBook = await api(
      server,
      `/api/vocab/textbooks/${server.seedIds.englishTextbookId}`,
      {
        method: "DELETE",
        headers: { "X-Confirm-Delete": "DELETE_VOCAB_WORDBOOK" }
      }
    );
    assert.equal(protectedBook.status, 409);
    assert.equal(protectedBook.data.code, "VOCAB_WORDBOOK_PROTECTED");

    const wrongSubject = await api(
      server,
      `/api/vocab/textbooks/${server.seedIds.chineseTextbookId}`,
      {
        method: "DELETE",
        headers: { "X-Confirm-Delete": "DELETE_VOCAB_WORDBOOK" }
      }
    );
    assert.equal(wrongSubject.status, 404);

    const missing = await api(server, "/api/vocab/textbooks/999999", {
      method: "DELETE",
      headers: { "X-Confirm-Delete": "DELETE_VOCAB_WORDBOOK" }
    });
    assert.equal(missing.status, 404);

    const deleted = await api(
      server,
      `/api/vocab/textbooks/${target.id}`,
      {
        method: "DELETE",
        headers: { "X-Confirm-Delete": "DELETE_VOCAB_WORDBOOK" }
      }
    );
    assert.equal(deleted.status, 200);
    assert.deepEqual(deleted.data, { deleted: true, textbookId: target.id });

    const list = await api(server, "/api/vocab/textbooks?subject=english");
    assert.equal(
      list.data.textbooks.some((entry) => entry.id === target.id),
      false
    );
    assert.equal(
      list.data.textbooks.some((entry) => entry.id === other.id),
      true
    );
    assert.equal(list.data.currentTextbookId, server.seedIds.englishTextbookId);
    assert.equal(list.data.isDefault, true);

    const settings = await api(server, "/api/vocab/settings");
    assert.equal(settings.data.textbooks.english, null);

    const deletedPlan = await api(
      server,
      `/api/vocab/training-plan?subject=english&textbookId=${target.id}`
    );
    assert.equal(deletedPlan.status, 404);

    const deletedOccurrences = await api(
      server,
      `/api/vocab/occurrences?textbookId=${target.id}`
    );
    assert.equal(deletedOccurrences.status, 404);

    const verification = withDatabase(server, (db) => {
      const count = (sql, ...params) =>
        Number(db.prepare(sql).get(...params).count);
      const pearItem = db
        .prepare(
          `SELECT i.id, i.status, i.source_occurrence_id,
                  o.textbook_id AS source_textbook_id
           FROM vocab_items i
           JOIN en_terms e ON e.id = i.term_id
           JOIN en_occurrences o ON o.id = i.source_occurrence_id
           WHERE i.subject = 'english' AND e.term = 'pear'`
        )
        .get();
      return {
        textbooks: count("SELECT COUNT(*) AS count FROM textbooks WHERE id = ?", target.id),
        units: count(
          "SELECT COUNT(*) AS count FROM textbook_units WHERE textbook_id = ?",
          target.id
        ),
        lessons: count(
          "SELECT COUNT(*) AS count FROM textbook_lessons WHERE textbook_id = ?",
          target.id
        ),
        occurrences: count(
          "SELECT COUNT(*) AS count FROM en_occurrences WHERE textbook_id = ?",
          target.id
        ),
        plans: count(
          "SELECT COUNT(*) AS count FROM vocab_training_plans WHERE textbook_id = ?",
          target.id
        ),
        selectedTargetSettings: count(
          "SELECT COUNT(*) AS count FROM vocab_settings WHERE english_textbook_id = ?",
          target.id
        ),
        kiwiItems: count(
          `SELECT COUNT(*) AS count FROM vocab_items i
           JOIN en_terms e ON e.id = i.term_id
           WHERE i.subject = 'english' AND e.term = 'kiwi'`
        ),
        kiwiEvents: count(
          `SELECT COUNT(*) AS count FROM vocab_review_events re
           JOIN vocab_items i ON i.id = re.item_id
           JOIN en_terms e ON e.id = i.term_id
           WHERE i.subject = 'english' AND e.term = 'kiwi'`
        ),
        pearEvents: count(
          `SELECT COUNT(*) AS count FROM vocab_review_events
           WHERE item_id = ?`,
          setup.pear.item_id
        ),
        pearTermCount: count(
          "SELECT COUNT(*) AS count FROM en_terms WHERE term = 'pear'"
        ),
        otherOccurrences: count(
          "SELECT COUNT(*) AS count FROM en_occurrences WHERE textbook_id = ?",
          other.id
        ),
        builtinOccurrences: count(
          "SELECT COUNT(*) AS count FROM en_occurrences WHERE textbook_id = ?",
          server.seedIds.englishTextbookId
        ),
        orphanEnglishSources: count(
          `SELECT COUNT(*) AS count FROM vocab_items i
           LEFT JOIN en_occurrences o ON o.id = i.source_occurrence_id
           WHERE i.subject = 'english' AND i.source_occurrence_id IS NOT NULL
             AND o.id IS NULL`
        ),
        pearItem
      };
    });

    assert.equal(verification.textbooks, 0);
    assert.equal(verification.units, 0);
    assert.equal(verification.lessons, 0);
    assert.equal(verification.occurrences, 0);
    assert.equal(verification.plans, 0);
    assert.equal(verification.selectedTargetSettings, 0);
    assert.equal(verification.kiwiItems, 0);
    assert.equal(verification.kiwiEvents, 0);
    assert.equal(verification.pearTermCount, 1);
    assert.equal(verification.otherOccurrences, 2);
    assert.equal(
      verification.builtinOccurrences,
      setup.builtinOccurrenceCount
    );
    assert.equal(verification.orphanEnglishSources, 0);
    assert.equal(verification.pearItem.id, setup.pear.item_id);
    assert.equal(verification.pearItem.status, "mastered");
    assert.equal(verification.pearItem.source_textbook_id, other.id);
    assert.ok(verification.pearItem.source_occurrence_id);
    assert.equal(verification.pearEvents, 1);
  });
});
