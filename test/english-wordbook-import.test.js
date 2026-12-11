import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { startServer, stopServer } from "./helpers/http-fixture.js";

async function withVocabServer(callback) {
  const directory = fs.mkdtempSync(
    path.join(os.tmpdir(), "math-coach-english-wordbook-")
  );
  const server = await startServer({
    directory,
    prefix: "math-coach-english-wordbook-"
  });
  try {
    return await callback(server);
  } finally {
    await stopServer(server.child);
    fs.rmSync(directory, { recursive: true, force: true });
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

async function createBook(server, name = "六年级英语词书") {
  const response = await api(server, "/api/vocab/wordbooks", {
    method: "POST",
    body: { name }
  });
  assert.equal(response.status, 201);
  return response.data;
}

const NINE_ROWS = `| 单词 | 音标 | 中文含义 | 英文例句 | 例句中文 | 词性 |
| --- | --- | --- | --- | --- | --- |
| apple | ˈæpəl | 苹果 | I eat an apple. | 我吃一个苹果。 | n. |
| banana | bəˈnɑːnə | 香蕉 | The banana is yellow. | 香蕉是黄色的。 | n. |
| orange | ˈɒrɪndʒ | 橙子 | She likes oranges. | 她喜欢橙子。 | n. |
| pear | peə | 梨 | This pear is sweet. | 这个梨很甜。 | n. |
| grape | ɡreɪp | 葡萄 | Grapes grow on vines. | 葡萄长在藤上。 | n. |
| watermelon | ˈwɔːtəmelən | 西瓜 | Watermelon is refreshing. | 西瓜很清爽。 | n. |
| strawberry | ˈstrɔːbəri | 草莓 | The strawberry is red. | 草莓是红色的。 | n. |
| lemon | ˈlemən | 柠檬 | Lemon tastes sour. | 柠檬尝起来很酸。 | n. |
| mango | ˈmæŋɡəʊ | 芒果 | Mango is a fruit. | 芒果是一种水果。 | n. |`;

test("新建英语词书出现在词书列表且不写入教材表", async () => {
  await withVocabServer(async (server) => {
    const book = await createBook(server);
    assert.equal(book.subject, "english");
    assert.equal(book.kind, "wordbook");
    assert.equal(book.grade, null);
    assert.equal(book.semester, null);

    const list = await api(server, "/api/vocab/sources?subject=english");
    assert.equal(list.status, 200);
    assert.equal(list.data.sourceType, "wordbook");
    assert.equal(list.data.sourceId, book.id);
    assert.deepEqual(list.data.textbooks, []);
    assert.deepEqual(
      list.data.wordbooks.map((item) => [item.id, item.name]),
      [[book.id, book.name]]
    );

    const textbooks = await api(server, "/api/vocab/textbooks?subject=english");
    assert.deepEqual(textbooks.data.textbooks, []);

    const occurrences = await api(
      server,
      `/api/vocab/occurrences?wordbookId=${book.id}`
    );
    assert.equal(occurrences.status, 200);
    assert.equal(occurrences.data.total, 0);
    assert.deepEqual(occurrences.data.items, []);
    assert.deepEqual(occurrences.data.units, []);

    const invalid = await api(server, "/api/vocab/wordbooks", {
      method: "POST",
      body: { name: "语文词书", subject: "chinese" }
    });
    assert.equal(invalid.status, 400);
  });
});

test("独立词书可不填年级学期并与教材区分", async () => {
  await withVocabServer(async (server) => {
    const created = await api(server, "/api/vocab/wordbooks", {
      method: "POST",
      body: { name: "PET 词汇" }
    });
    assert.equal(created.status, 201);
    assert.equal(created.data.kind, "wordbook");
    assert.equal(created.data.grade, null);
    assert.equal(created.data.semester, null);

    const list = await api(server, "/api/vocab/sources?subject=english");
    const book = list.data.wordbooks.find(
      (item) => item.id === created.data.id
    );
    assert.equal(book.kind, "wordbook");
    assert.equal(book.grade, null);
    assert.equal(book.semester, null);

    const invalid = await api(server, "/api/vocab/wordbooks", {
      method: "POST",
      body: { name: "" }
    });
    assert.equal(invalid.status, 400);
  });
});

test("Markdown 9 行样例全部入库并保留例句与词性原文", async () => {
  await withVocabServer(async (server) => {
    const book = await createBook(server);
    const imported = await api(
      server,
      `/api/vocab/wordbooks/${book.id}/import`,
      { method: "POST", body: { text: NINE_ROWS } }
    );
    assert.equal(imported.status, 200);
    assert.equal(imported.data.imported, 9);
    assert.equal(imported.data.skipped, 0);
    assert.equal(imported.data.failed, 0);
    assert.equal(imported.data.total, 9);
    assert.ok(imported.data.rows.every((row) => row.status === "imported"));
    assert.deepEqual(
      imported.data.rows.map((row) => row.line),
      [3, 4, 5, 6, 7, 8, 9, 10, 11]
    );

    const list = await api(
      server,
      `/api/vocab/occurrences?wordbookId=${book.id}`
    );
    assert.equal(list.data.total, 9);
    assert.equal(list.data.page, 1);
    assert.equal(list.data.pageSize, 20);
    assert.equal(list.data.items.length, 9);
    const apple = list.data.items.find((item) => item.word === "apple");
    assert.equal(apple.phonetic, "ˈæpəl");
    assert.equal(apple.meaning, "苹果");
    assert.equal(apple.mainMeaning, "苹果");
    assert.equal(apple.pos, "n.");
    assert.equal(apple.exampleEn, "I eat an apple.");
    assert.equal(apple.exampleZh, "我吃一个苹果。");
    assert.equal(apple.usesOccurrenceMeaning, true);

    const items = await api(
      server,
      "/api/vocab/items?subject=english&status=active"
    );
    assert.equal(items.data.count, 9);
  });
});

test("已有词再次导入只写本册释义，设为主释义必须显式操作", async () => {
  await withVocabServer(async (server) => {
    const bookA = await createBook(server, "词书 A");
    const bookB = await createBook(server, "词书 B");
    const rowA = `| 单词 | 音标 | 中文含义 | 英文例句 | 例句中文 | 词性 |
| --- | --- | --- | --- | --- | --- |
| apple | ˈæpəl | 苹果 | A apple. | 一个苹果。 | n. |`;
    const rowB = `| 单词 | 音标 | 中文含义 | 英文例句 | 例句中文 | 词性 |
| --- | --- | --- | --- | --- | --- |
| apple | ˈæpəl | 苹果（B册） | B apple. | B 册苹果。 | n. |`;

    assert.equal(
      (
        await api(server, `/api/vocab/wordbooks/${bookA.id}/import`, {
          method: "POST",
          body: { text: rowA }
        })
      ).data.imported,
      1
    );
    assert.equal(
      (
        await api(server, `/api/vocab/wordbooks/${bookB.id}/import`, {
          method: "POST",
          body: { text: rowB }
        })
      ).data.imported,
      1
    );

    const bookBList = await api(
      server,
      `/api/vocab/occurrences?wordbookId=${bookB.id}&query=apple`
    );
    const occurrence = bookBList.data.items[0];
    assert.equal(occurrence.mainMeaning, "苹果");
    assert.equal(occurrence.meaning, "苹果（B册）");
    assert.equal(occurrence.usesOccurrenceMeaning, true);

    const promoted = await api(
      server,
      `/api/vocab/occurrences/${occurrence.occurrenceId}`,
      {
        method: "PATCH",
        body: { subject: "english", meaning: "苹果（主）", promoteMainMeaning: true }
      }
    );
    assert.equal(promoted.status, 200);
    assert.equal(promoted.data.mainMeaning, "苹果（主）");
    assert.equal(promoted.data.meaning, "苹果（主）");

    const bookAList = await api(
      server,
      `/api/vocab/occurrences?wordbookId=${bookA.id}&query=apple`
    );
    assert.equal(bookAList.data.items[0].mainMeaning, "苹果（主）");
    assert.equal(bookAList.data.items[0].meaning, "苹果");

    const reimportB = await api(
      server,
      `/api/vocab/wordbooks/${bookB.id}/import`,
      { method: "POST", body: { text: rowB } }
    );
    assert.equal(reimportB.data.imported, 0);
    assert.equal(reimportB.data.skipped, 1);
    const after = await api(
      server,
      `/api/vocab/occurrences?wordbookId=${bookB.id}&query=apple`
    );
    assert.equal(after.data.items[0].meaning, "苹果（主）");
  });
});

test("导入按行部分成功，失败行返回行号和原因，重复词不重复挂载", async () => {
  await withVocabServer(async (server) => {
    const book = await createBook(server);
    const table = `| 单词 | 音标 | 中文含义 | 英文例句 | 例句中文 | 词性 |
| --- | --- | --- | --- | --- | --- |
| apple | ˈæpəl | 苹果 | I eat an apple. | 我吃一个苹果。 | n. |
|  |  | 缺少单词 |  |  | n. |
| apple | ˈæpəl | 重复苹果 | Duplicate. | 重复。 | n. |
| banana | bəˈnɑːnə | 香蕉 | Banana. | 香蕉。 | n. |`;
    const result = await api(
      server,
      `/api/vocab/wordbooks/${book.id}/import`,
      { method: "POST", body: { text: table } }
    );
    assert.equal(result.status, 200);
    assert.equal(result.data.total, 4);
    assert.equal(result.data.imported, 2);
    assert.equal(result.data.skipped, 1);
    assert.equal(result.data.failed, 1);
    assert.deepEqual(
      result.data.rows.map((row) => [row.line, row.status]),
      [
        [3, "imported"],
        [4, "failed"],
        [5, "skipped"],
        [6, "imported"]
      ]
    );
    assert.equal(result.data.rows[1].reason, "请填写单词");

    const list = await api(
      server,
      `/api/vocab/occurrences?wordbookId=${book.id}`
    );
    assert.equal(list.data.total, 2);
    assert.deepEqual(
      list.data.items.map((item) => item.word).sort(),
      ["apple", "banana"]
    );

    const missingHeader = await api(
      server,
      `/api/vocab/wordbooks/${book.id}/import`,
      { method: "POST", body: { text: "apple,苹果" } }
    );
    assert.equal(missingHeader.status, 400);
  });
});

test("TSV 与 CSV（含引号逗号）均可导入", async () => {
  await withVocabServer(async (server) => {
    const book = await createBook(server);
    const tsv = `单词\t音标\t中文含义\t英文例句\t例句中文\t词性
cat\tkæt\t猫\tThe cat sleeps.\t猫在睡觉。\tn.`;
    const tsvResult = await api(
      server,
      `/api/vocab/wordbooks/${book.id}/import`,
      { method: "POST", body: { text: tsv } }
    );
    assert.equal(tsvResult.data.imported, 1);

    const csv = `单词,音标,中文含义,英文例句,例句中文,词性
dog,kɒɡ,狗,"A dog, small",一只小狗,n.`;
    const csvResult = await api(
      server,
      `/api/vocab/wordbooks/${book.id}/import`,
      { method: "POST", body: { text: csv } }
    );
    assert.equal(csvResult.data.imported, 1);
    const list = await api(
      server,
      `/api/vocab/occurrences?wordbookId=${book.id}&query=dog`
    );
    assert.equal(list.data.items[0].exampleEn, "A dog, small");
  });
});

test("大体积 CSV 可一次导入 3099 个单词", async () => {
  await withVocabServer(async (server) => {
    const book = await createBook(server);
    const rows = ["单词,音标,中文含义"];
    for (let index = 1; index <= 3099; index += 1) {
      rows.push(`word${index},/w${index}/,meaning ${index} ${"x".repeat(40)}`);
    }
    const text = rows.join("\n");
    assert.ok(text.length > 100000);

    const result = await api(
      server,
      `/api/vocab/wordbooks/${book.id}/import`,
      { method: "POST", body: { text } }
    );
    assert.equal(result.status, 200);
    assert.equal(result.data.total, 3099);
    assert.equal(result.data.imported, 3099);
    assert.equal(result.data.failed, 0);
  });
});

test("英语词书默认 20 条分页并支持单词与中文含义搜索", async () => {
  await withVocabServer(async (server) => {
    const book = await createBook(server);
    const lines = ["| 单词 | 音标 | 中文含义 | 英文例句 | 例句中文 | 词性 |"];
    for (let index = 1; index <= 25; index += 1) {
      lines.push(
        `| word${index} | /w${index}/ | 含义${index} | Example ${index}. | 例句${index}。 | n. |`
      );
    }
    const result = await api(
      server,
      `/api/vocab/wordbooks/${book.id}/import`,
      { method: "POST", body: { text: lines.join("\n") } }
    );
    assert.equal(result.data.imported, 25);

    const first = await api(
      server,
      `/api/vocab/occurrences?wordbookId=${book.id}`
    );
    assert.equal(first.data.total, 25);
    assert.equal(first.data.page, 1);
    assert.equal(first.data.pageSize, 20);
    assert.equal(first.data.items.length, 20);

    const second = await api(
      server,
      `/api/vocab/occurrences?wordbookId=${book.id}&page=2`
    );
    assert.equal(second.data.items.length, 5);
    assert.equal(second.data.items[0].word, "word21");

    const byWord = await api(
      server,
      `/api/vocab/occurrences?wordbookId=${book.id}&query=word25`
    );
    assert.equal(byWord.data.total, 1);
    assert.equal(byWord.data.items[0].word, "word25");

    const byMeaning = await api(
      server,
      `/api/vocab/occurrences?wordbookId=${book.id}&query=含义17`
    );
    assert.equal(byMeaning.data.total, 1);
    assert.equal(byMeaning.data.items[0].word, "word17");

    const noMatch = await api(
      server,
      `/api/vocab/occurrences?wordbookId=${book.id}&query=不存在`
    );
    assert.equal(noMatch.data.total, 0);
    assert.deepEqual(noMatch.data.items, []);

    assert.equal(
      (await api(server, `/api/vocab/occurrences?wordbookId=${book.id}&pageSize=101`))
        .status,
      400
    );
    assert.equal(
      (await api(server, `/api/vocab/occurrences?wordbookId=${book.id}&page=0`))
        .status,
      400
    );
  });
});
