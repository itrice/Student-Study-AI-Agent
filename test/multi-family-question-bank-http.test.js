import test from "node:test";
import assert from "node:assert/strict";
import { startServer, stopServer, jsonBody } from "./helpers/http-fixture.js";

async function postJson(url, body, headers = {}) {
  return fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body)
  });
}

async function registerFamily(baseUrl, inviteCode, suffix) {
  const response = await postJson(`${baseUrl}/api/auth/register`, {
    inviteCode,
    familyName: `题库家庭 ${suffix}`,
    loginName: `question-bank-parent-${suffix}`,
    password: "question-bank-pass",
    childName: `题库孩子 ${suffix}`,
    childGrade: 5
  });
  assert.equal(response.status, 201);
  return jsonBody(response);
}

test("公共题由管理员发布，家庭可读，版本更新不改变历史版本号", async () => {
  const server = await startServer({
    prefix: "math-coach-question-bank-http-",
    env: {
      PLATFORM_ADMIN_LOGIN: "platform-admin",
      PLATFORM_ADMIN_PASSWORD: "admin-pass-123"
    }
  });
  const { baseUrl } = server;
  try {
    const adminLogin = await postJson(`${baseUrl}/api/admin/login`, {
      loginName: "platform-admin",
      password: "admin-pass-123"
    });
    assert.equal(adminLogin.status, 200);
    const adminToken = (await jsonBody(adminLogin)).token;

    const invite = await postJson(
      `${baseUrl}/api/admin/invite-codes`,
      { maxUses: 2, ttlDays: 3 },
      { "x-platform-session": adminToken }
    );
    const inviteCode = (await jsonBody(invite)).code;
    const familyA = await registerFamily(baseUrl, inviteCode, "a");
    const familyB = await registerFamily(baseUrl, inviteCode, "b");

    const createQuestion = await postJson(
      `${baseUrl}/api/admin/question-bank`,
      {
        subject: "math",
        grade: 5,
        content: {
          question: "公共题：一个长方形长 5 厘米、宽 3 厘米，面积是多少？",
          correctAnswer: "15平方厘米",
          analysis: "长方形面积 = 长 × 宽。"
        },
        contentTags: ["几何", "面积"]
      },
      { "x-platform-session": adminToken }
    );
    assert.equal(createQuestion.status, 201);
    const question = await jsonBody(createQuestion);
    assert.equal(question.scope, "public");
    assert.equal(question.ownerFamilyId, null);
    assert.equal(question.currentVersion.versionNo, 1);

    for (const family of [familyA, familyB]) {
      const list = await fetch(`${baseUrl}/api/question-bank?subject=math`, {
        headers: { "x-family-session": family.token }
      });
      assert.equal(list.status, 200);
      const items = await jsonBody(list);
      assert.ok(items.some((item) => item.id === question.id));
    }

    const detailA = await fetch(
      `${baseUrl}/api/question-bank/${question.id}`,
      { headers: { "x-family-session": familyA.token } }
    );
    assert.equal(detailA.status, 200);
    const detail = await jsonBody(detailA);
    assert.equal(detail.currentVersion.content.correctAnswer, "15平方厘米");

    const withoutAdmin = await postJson(`${baseUrl}/api/admin/question-bank`, {
      subject: "math",
      content: { question: "越权创建公共题" }
    });
    assert.equal(withoutAdmin.status, 401);

    const familyWrite = await postJson(
      `${baseUrl}/api/admin/question-bank`,
      {
        subject: "math",
        content: { question: "家庭越权创建公共题" }
      },
      { "x-family-session": familyA.token }
    );
    assert.equal(familyWrite.status, 401);

    const newVersion = await postJson(
      `${baseUrl}/api/admin/question-bank/${question.id}/versions`,
      {
        content: {
          question: "公共题修订：长 6 厘米、宽 3 厘米。",
          correctAnswer: "18平方厘米"
        }
      },
      { "x-platform-session": adminToken }
    );
    assert.equal(newVersion.status, 201);
    const updated = await jsonBody(newVersion);
    assert.equal(updated.currentVersion.versionNo, 2);

    const oldVersion = await fetch(`${baseUrl}/api/question-bank/${question.id}`, {
      headers: { "x-family-session": familyA.token }
    });
    const oldVersionBody = await jsonBody(oldVersion);
    assert.equal(oldVersionBody.currentVersion.versionNo, 2);
    const versions = await (async () => {
      const db = new (await import("node:sqlite")).DatabaseSync(
        server.databasePath,
        { readOnly: true }
      );
      try {
        return db
          .prepare(
            "SELECT version_no, content_json FROM question_versions WHERE question_id = ? ORDER BY version_no"
          )
          .all(question.id);
      } finally {
        db.close();
      }
    })();
    assert.deepEqual(
      versions.map((item) => item.version_no),
      [1, 2]
    );
    assert.match(versions[0].content_json, /15平方厘米/);
  } finally {
    await stopServer(server.child);
  }
});
