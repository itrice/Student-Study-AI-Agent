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
  const response = await api(server, "/api/vocab/wordbooks", {
    method: "POST",
    body: { name }
  });
  assert.equal(response.status, 201);
  return response.data;
}

async function importWords(server, wordbookId, rows) {
  const text = [
    "单词,音标,中文含义",
    ...rows.map(([term, meaning]) => `${term},/${term}/,${meaning}`)
  ].join("\n");
  const response = await api(
    server,
    `/api/vocab/wordbooks/${wordbookId}/import`,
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

test("词书只支持名称修改并校验输入", async () => {
  await withVocabServer(async (server) => {
    const baselineTextbooks = withDatabase(
      server,
      (db) => Number(db.prepare("SELECT COUNT(*) AS count FROM textbooks").get().count)
    );
    const book = await createBook(server, "PET 词汇");

    const renamed = await api(server, `/api/vocab/wordbooks/${book.id}`, {
      method: "PATCH",
      body: { name: "  PET 核心词汇  " }
    });
    assert.equal(renamed.status, 200);
    assert.deepEqual(renamed.data, {
      id: book.id,
      name: "PET 核心词汇",
      kind: "wordbook",
      subject: "english",
      grade: null,
      semester: null
    });

    for (const body of [
      {},
      { subject: "chinese" },
      { name: 123 },
      { name: "   " },
      { name: "x".repeat(81) },
      { grade: 6 },
      { semester: "upper" }
    ]) {
      const invalid = await api(server, `/api/vocab/wordbooks/${book.id}`, {
        method: "PATCH",
        body
      });
      assert.equal(invalid.status, 400);
    }

    const missing = await api(server, "/api/vocab/wordbooks/999999", {
      method: "PATCH",
      body: { name: "不存在" }
    });
    assert.equal(missing.status, 404);

    const builtinAsWordbook = await api(
      server,
      `/api/vocab/wordbooks/${server.seedIds.englishTextbookId}`,
      { method: "PATCH", body: { name: "不能修改" } }
    );
    assert.equal(builtinAsWordbook.status, 404);

    const stored = withDatabase(server, (db) => ({
      wordbook: db
        .prepare("SELECT id, name FROM en_wordbooks WHERE id = ?")
        .get(book.id),
      textbooks: Number(
        db.prepare("SELECT COUNT(*) AS count FROM textbooks").get().count
      )
    }));
    assert.equal(stored.wordbook.name, "PET 核心词汇");
    assert.equal(stored.textbooks, baselineTextbooks);
  });
});

test("删除词书会清理独占词、重挂共享词并保留掌握状态", async () => {
  await withVocabServer(async (server) => {
    const target = await createBook(server, "待删除词书");
    const other = await createBook(server, "保留词书");
    await importWords(server, target.id, [
      ["pear", "梨"],
      ["kiwi", "猕猴桃"]
    ]);
    await importWords(server, other.id, [["pear", "梨"]]);

    const setup = withDatabase(server, (db) => {
      const rows = db
        .prepare(
          `SELECT i.id AS item_id, e.term, o.wordbook_id
           FROM vocab_items i
           JOIN en_terms e ON e.id = i.term_id
           JOIN en_occurrences o ON o.id = i.source_occurrence_id
           WHERE i.subject = 'english' AND e.term IN ('pear', 'kiwi')`
        )
        .all();
      return {
        pear: rows.find((row) => row.term === "pear"),
        kiwi: rows.find((row) => row.term === "kiwi")
      };
    });
    assert.equal(setup.pear.wordbook_id, target.id);
    assert.equal(setup.kiwi.wordbook_id, target.id);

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
      body: { subject: "english", wordbookId: target.id, durationDays: 30 }
    });
    assert.equal(plan.status, 200);

    const selected = await api(server, "/api/vocab/settings", {
      method: "PUT",
      body: { englishSourceType: "wordbook", englishWordbookId: target.id }
    });
    assert.equal(selected.status, 200);
    assert.deepEqual(selected.data.englishSource, {
      type: "wordbook",
      id: target.id
    });

    const withoutConfirmation = await api(
      server,
      `/api/vocab/wordbooks/${target.id}`,
      { method: "DELETE" }
    );
    assert.equal(withoutConfirmation.status, 400);
    assert.equal(
      (await api(server, "/api/vocab/sources?subject=english")).data.wordbooks
        .some((entry) => entry.id === target.id),
      true
    );

    const missing = await api(server, "/api/vocab/wordbooks/999999", {
      method: "DELETE",
      headers: { "X-Confirm-Delete": "DELETE_VOCAB_WORDBOOK" }
    });
    assert.equal(missing.status, 404);

    const deleted = await api(
      server,
      `/api/vocab/wordbooks/${target.id}`,
      {
        method: "DELETE",
        headers: { "X-Confirm-Delete": "DELETE_VOCAB_WORDBOOK" }
      }
    );
    assert.equal(deleted.status, 200);
    assert.deepEqual(deleted.data, { deleted: true, wordbookId: target.id });

    const sources = await api(server, "/api/vocab/sources?subject=english");
    assert.equal(
      sources.data.wordbooks.some((entry) => entry.id === target.id),
      false
    );
    assert.equal(
      sources.data.wordbooks.some((entry) => entry.id === other.id),
      true
    );

    const settings = await api(server, "/api/vocab/settings");
    assert.deepEqual(settings.data.englishSource, {
      type: "textbook",
      id: null
    });

    const deletedPlan = await api(
      server,
      `/api/vocab/training-plan?subject=english&wordbookId=${target.id}`
    );
    assert.equal(deletedPlan.status, 404);

    const deletedOccurrences = await api(
      server,
      `/api/vocab/occurrences?wordbookId=${target.id}`
    );
    assert.equal(deletedOccurrences.status, 404);

    const verification = withDatabase(server, (db) => {
      const pear = db
        .prepare(
          `SELECT i.id, i.status, i.source_occurrence_id,
                  o.wordbook_id
           FROM vocab_items i
           JOIN en_terms e ON e.id = i.term_id
           JOIN en_occurrences o ON o.id = i.source_occurrence_id
           WHERE i.subject = 'english' AND e.term = 'pear'`
        )
        .get();
      const kiwi = db
        .prepare(
          `SELECT COUNT(*) AS count
           FROM vocab_items i
           JOIN en_terms e ON e.id = i.term_id
           WHERE i.subject = 'english' AND e.term = 'kiwi'`
        )
        .get();
      return {
        pear,
        kiwiItems: Number(kiwi.count),
        targetOccurrences: Number(
          db
            .prepare(
              "SELECT COUNT(*) AS count FROM en_occurrences WHERE wordbook_id = ?"
            )
            .get(target.id).count
        ),
        targetPlans: Number(
          db
            .prepare(
              `SELECT COUNT(*) AS count FROM vocab_training_plans
               WHERE source_type = 'wordbook' AND source_id = ?`
            )
            .get(target.id).count
        )
      };
    });
    assert.equal(verification.pear.wordbook_id, other.id);
    assert.equal(verification.pear.status, "mastered");
    assert.equal(verification.kiwiItems, 0);
    assert.equal(verification.targetOccurrences, 0);
    assert.equal(verification.targetPlans, 0);
  });
});