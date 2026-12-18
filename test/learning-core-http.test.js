import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  rawFetch,
  startServer,
  stopServer,
  jsonBody
} from "./helpers/http-fixture.js";

const AGENT_TOKEN = "agent-service-test-token";

function createAudioFixture(directory) {
  const root = path.join(directory, "vocab-audio");
  fs.mkdirSync(path.join(root, "en"), { recursive: true });
  fs.writeFileSync(
    path.join(root, "manifest.json"),
    JSON.stringify({ en: { apple: "aaaaaaaaaaaa" }, zh: {} })
  );
  fs.writeFileSync(
    path.join(root, "en", "aaaaaaaaaaaa.mp3"),
    Buffer.from("fake-mp3-audio")
  );
  fs.writeFileSync(
    path.join(root, "en", "aaaaaaaaaaaa.ogg"),
    Buffer.from("OggS-fake-audio")
  );
}

function seedDevice(
  databasePath,
  {
    familyId,
    studentId,
    publicId = "dev_learning_http_0001",
    status = "active"
  }
) {
  const db = new DatabaseSync(databasePath);
  try {
    const timestamp = "2026-12-18T00:00:00.000Z";
    db.prepare(
      `INSERT INTO devices (
        family_id, public_id, name, kind, bound_student_id, status,
        token_hash, paired_at, created_at, updated_at, revoked_at
      ) VALUES (?, ?, '学习终端', 'eink', ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      familyId,
      publicId,
      studentId,
      status,
      `hash-${publicId}`,
      timestamp,
      timestamp,
      timestamp,
      status === "revoked" ? timestamp : null
    );
  } finally {
    db.close();
  }
}

function seedLearningContent(databasePath, familyId, studentId) {
  const db = new DatabaseSync(databasePath);
  try {
    db.exec("PRAGMA foreign_keys = ON;");
    const timestamp = "2026-12-01T00:00:00.000Z";
    const termId = Number(
      db
        .prepare(
          `INSERT INTO en_terms (
            term, phonetic, pos, meaning_zh, example_en, example_zh,
            created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          "apple",
          "/ˈæpəl/",
          "n.",
          "苹果",
          "I eat an apple.",
          "我吃一个苹果。",
          timestamp,
          timestamp
        ).lastInsertRowid
    );
    db.prepare(
      `INSERT INTO vocab_items (
        student_id, subject, term_id, due_at, status, created_at, updated_at
      ) VALUES (?, 'english', ?, ?, 'active', ?, ?)`
    ).run(studentId, termId, "2026-12-18", timestamp, timestamp);
    db.prepare(
      `INSERT INTO mistakes (
        student_id, subject, question, correct_answer, analysis,
        knowledge_point, error_type, hint, method_steps, common_errors,
        diagnosis, status, due_at, created_at, updated_at
      ) VALUES (?, 'math', ?, ?, ?, ?, ?, ?, ?, ?, ?, 'practicing', ?, ?, ?)`
    ).run(
      studentId,
      "3/4 + 1/4 等于多少？",
      "1",
      "分母相同时，分子相加。",
      "同分母分数加法",
      "计算错误",
      "分母不变，分子相加。",
      '["先确认分母相同","分子 3+1=4","4/4 化简为 1"]',
      '["把分母也相加"]',
      "先确认分数单位相同。",
      "2026-12-18T00:00:00.000Z",
      timestamp,
      timestamp
    );
    assert.ok(familyId > 0);
  } finally {
    db.close();
  }
}

async function requestJson(url, { method = "GET", token, body, headers = {} } = {}) {
  const response = await rawFetch(url, {
    method,
    headers: {
      ...(body === undefined ? {} : { "content-type": "application/json" }),
      ...(token ? { "x-family-session": token } : {}),
      ...headers
    },
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  const payload = await response.json();
  return { response, payload };
}

async function registerSecondFamily(baseUrl) {
  const adminLogin = await requestJson(`${baseUrl}/api/admin/login`, {
    method: "POST",
    body: {
      loginName: "http-learning-admin",
      password: "admin-pass-123"
    }
  });
  assert.equal(adminLogin.response.status, 200);
  const invite = await requestJson(`${baseUrl}/api/admin/invite-codes`, {
    method: "POST",
    body: { maxUses: 1, ttlDays: 1 },
    headers: { "x-platform-session": adminLogin.payload.token }
  });
  assert.equal(invite.response.status, 201);
  const registration = await requestJson(`${baseUrl}/api/auth/register`, {
    method: "POST",
    body: {
      inviteCode: invite.payload.code,
      familyName: "隔离家庭",
      loginName: "learning-other-parent",
      password: "learning-other-pass",
      childName: "隔离孩子",
      childGrade: 5
    }
  });
  assert.equal(registration.response.status, 201);
  return registration.payload.token;
}

test("浏览器学习接口使用家庭会话、幂等事件和不透明音频授权", async () => {
  const directory = fs.mkdtempSync(
    path.join(os.tmpdir(), "math-coach-learning-http-")
  );
  createAudioFixture(directory);
  const server = await startServer({
    directory,
    env: {
      LEARNING_AGENT_SERVICE_TOKEN: AGENT_TOKEN,
      PLATFORM_ADMIN_LOGIN: "http-learning-admin",
      PLATFORM_ADMIN_PASSWORD: "admin-pass-123"
    }
  });
  const { baseUrl } = server;
  const token = server.tenantToken();
  try {
    assert.ok(token);
    const family = await requestJson(`${baseUrl}/api/family`, { token });
    const familyId = family.payload.family.id;
    const studentId = family.payload.students[0].id;
    seedLearningContent(server.databasePath, familyId, studentId);

    const anonymous = await requestJson(
      `${baseUrl}/api/learning/v2/sessions`,
      {
        method: "POST",
        body: { kind: "dictation", subject: "english" }
      }
    );
    assert.equal(anonymous.response.status, 401);

    const created = await requestJson(
      `${baseUrl}/api/learning/v2/sessions`,
      {
        method: "POST",
        token,
        body: {
          kind: "dictation",
          subject: "english",
          timeBudgetSeconds: 600
        }
      }
    );
    assert.equal(created.response.status, 201);
    const sessionId = created.payload.session.id;
    const audioId = created.payload.task.presentation.audioId;
    assert.match(audioId, /^aud_/);
    assert.equal(Object.hasOwn(created.payload.task.presentation, "answer"), false);

    const audio = await rawFetch(
      `${baseUrl}/api/learning/v2/audio/${audioId}?format=mp3`,
      { headers: { "x-family-session": token } }
    );
    assert.equal(audio.status, 200);
    assert.match(audio.headers.get("content-type") || "", /audio\/mpeg/);
    assert.equal(await audio.text(), "fake-mp3-audio");

    const eventBody = {
      eventId: "evt_http_dictation_0001",
      kind: "submit_answer",
      payload: {
        answerMode: "typed",
        answer: "appl"
      }
    };
    const first = await requestJson(
      `${baseUrl}/api/learning/v2/sessions/${sessionId}/events`,
      { method: "POST", token, body: eventBody }
    );
    assert.equal(first.response.status, 200);
    assert.equal(first.payload.result.correct, false);
    assert.equal(first.payload.task.taskKind, "dictation_repair");

    const replay = await requestJson(
      `${baseUrl}/api/learning/v2/sessions/${sessionId}/events`,
      { method: "POST", token, body: eventBody }
    );
    assert.equal(replay.response.status, 200);
    assert.deepEqual(replay.payload, first.payload);

    const otherToken = await registerSecondFamily(baseUrl);
    const crossFamilySession = await requestJson(
      `${baseUrl}/api/learning/v2/sessions/${sessionId}`,
      { token: otherToken }
    );
    assert.equal(crossFamilySession.response.status, 404);
    const crossFamilyAudio = await rawFetch(
      `${baseUrl}/api/learning/v2/audio/${audioId}?format=mp3`,
      { headers: { "x-family-session": otherToken } }
    );
    assert.equal(crossFamilyAudio.status, 404);
  } finally {
    await stopServer(server.child);
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test("内部学习接口遵守 Agent 服务契约、设备绑定和幂等事件", async () => {
  const directory = fs.mkdtempSync(
    path.join(os.tmpdir(), "math-coach-learning-internal-")
  );
  createAudioFixture(directory);
  const server = await startServer({
    directory,
    env: { LEARNING_AGENT_SERVICE_TOKEN: AGENT_TOKEN }
  });
  const token = server.tenantToken();
  const { baseUrl } = server;
  try {
    const family = await requestJson(`${baseUrl}/api/family`, { token });
    const familyId = family.payload.family.id;
    const studentId = family.payload.students[0].id;
    seedLearningContent(server.databasePath, familyId, studentId);
    const devicePublicId = "dev_learning_http_0001";
    seedDevice(server.databasePath, {
      familyId,
      studentId,
      publicId: devicePublicId
    });

    const headers = {
      authorization: `Bearer ${AGENT_TOKEN}`,
      "x-xiaoan-family-id": String(familyId),
      "x-xiaoan-child-id": String(studentId),
      "x-xiaoan-device-id": devicePublicId
    };
    const wrongToken = await requestJson(
      `${baseUrl}/internal/v1/learning/sessions`,
      {
        method: "POST",
        headers: {
          ...headers,
          authorization: "Bearer wrong-token"
        },
        body: { kind: "math", subject: "math", request_id: "req-wrong-0001" }
      }
    );
    assert.equal(wrongToken.response.status, 401);

    const missingScope = await requestJson(
      `${baseUrl}/internal/v1/learning/sessions`,
      {
        method: "POST",
        headers: { authorization: `Bearer ${AGENT_TOKEN}` },
        body: { kind: "math", subject: "math", request_id: "req-missing-scope" }
      }
    );
    assert.equal(missingScope.response.status, 400);
    assert.equal(missingScope.payload.code, "AGENT_SCOPE_REQUIRED");

    const missingDevice = await requestJson(
      `${baseUrl}/internal/v1/learning/sessions`,
      {
        method: "POST",
        headers: {
          authorization: `Bearer ${AGENT_TOKEN}`,
          "x-xiaoan-family-id": String(familyId),
          "x-xiaoan-child-id": String(studentId)
        },
        body: { kind: "math", subject: "math", request_id: "req-missing-device" }
      }
    );
    assert.equal(missingDevice.response.status, 400);
    assert.equal(missingDevice.payload.code, "LEARNING_DEVICE_REQUIRED");

    const invalidDevice = await requestJson(
      `${baseUrl}/internal/v1/learning/sessions`,
      {
        method: "POST",
        headers: {
          ...headers,
          "x-xiaoan-device-id": "dev_not_bound_here"
        },
        body: { kind: "math", subject: "math", request_id: "req-invalid-device" }
      }
    );
    assert.equal(invalidDevice.response.status, 403);
    assert.equal(
      invalidDevice.payload.code,
      "LEARNING_DEVICE_BINDING_INVALID"
    );

    const forgedChild = await requestJson(
      `${baseUrl}/internal/v1/learning/sessions`,
      {
        method: "POST",
        headers,
        body: {
          kind: "math",
          subject: "math",
          request_id: "req-forged-child",
          studentId: studentId + 999
        }
      }
    );
    assert.equal(forgedChild.response.status, 403);
    assert.equal(forgedChild.payload.code, "LEARNING_CHILD_SCOPE_MISMATCH");

    const created = await requestJson(
      `${baseUrl}/internal/v1/learning/sessions`,
      {
        method: "POST",
        headers,
        body: {
          kind: "math",
          subject: "math",
          request_id: "req-math-0001"
        }
      }
    );
    assert.equal(created.response.status, 201);
    assert.match(created.payload.session_id, /^ses_/);
    assert.equal(created.payload.kind, "math");
    assert.equal(created.payload.subject, "math");
    assert.equal(created.payload.state, "awaiting_response");
    assert.ok(created.payload.allowed_actions.includes("submit_result"));
    assert.equal(typeof created.payload.speech, "string");
    assert.equal(
      Object.hasOwn(created.payload.presentation, "answer"),
      false
    );
    const sessionId = created.payload.session_id;

    const replayedStart = await requestJson(
      `${baseUrl}/internal/v1/learning/sessions`,
      {
        method: "POST",
        headers,
        body: {
          kind: "math",
          subject: "math",
          request_id: "req-math-0001"
        }
      }
    );
    assert.equal(replayedStart.response.status, 201);
    assert.equal(replayedStart.payload.session_id, sessionId);

    const paused = await requestJson(
      `${baseUrl}/internal/v1/learning/sessions/${sessionId}/events`,
      {
        method: "POST",
        headers: {
          ...headers,
          "idempotency-key": "evt_internal_pause_01"
        },
        body: {
          event_id: "evt_internal_pause_01",
          name: "pause_session",
          payload: { source: "device" }
        }
      }
    );
    assert.equal(paused.response.status, 200);
    assert.equal(paused.payload.accepted, true);
    assert.equal(paused.payload.duplicate, false);
    assert.equal(paused.payload.session.session_id, sessionId);
    assert.equal(paused.payload.session.state, "paused");
    assert.deepEqual(paused.payload.session.allowed_actions, [
      "resume_session",
      "end_session"
    ]);

    const replayedPause = await requestJson(
      `${baseUrl}/internal/v1/learning/sessions/${sessionId}/events`,
      {
        method: "POST",
        headers: {
          ...headers,
          "idempotency-key": "evt_internal_pause_01"
        },
        body: {
          event_id: "evt_internal_pause_01",
          name: "pause_session",
          payload: { source: "device" }
        }
      }
    );
    assert.equal(replayedPause.response.status, 200);
    assert.equal(replayedPause.payload.duplicate, true);
    assert.equal(replayedPause.payload.session.state, "paused");

    const dictation = await requestJson(
      `${baseUrl}/internal/v1/learning/sessions`,
      {
        method: "POST",
        headers,
        body: {
          kind: "dictation",
          subject: "english",
          request_id: "req-dictation-0001"
        }
      }
    );
    assert.equal(dictation.response.status, 201);
    const audioId = dictation.payload.presentation.audio_id;
    assert.match(audioId, /^aud_/);
    assert.equal(
      dictation.payload.allowed_actions.includes("request_audio_replay"),
      true
    );
    const audio = await rawFetch(
      `${baseUrl}/internal/v1/learning/audio/${audioId}?rate=normal`,
      { headers }
    );
    assert.equal(audio.status, 200);
    assert.match(audio.headers.get("content-type") || "", /audio\/ogg/);
    assert.equal(await audio.text(), "OggS-fake-audio");

    const replayAudio = await requestJson(
      `${baseUrl}/internal/v1/learning/sessions/${dictation.payload.session_id}/events`,
      {
        method: "POST",
        headers: {
          ...headers,
          "idempotency-key": "evt_audio_replay_01"
        },
        body: {
          event_id: "evt_audio_replay_01",
          name: "request_audio_replay",
          payload: { source: "voice" }
        }
      }
    );
    assert.equal(replayAudio.response.status, 200);
    assert.equal(replayAudio.payload.session.presentation.audio_id, audioId);
    assert.equal(replayAudio.payload.session.presentation.rate, "normal");

    const submitted = await requestJson(
      `${baseUrl}/internal/v1/learning/sessions/${dictation.payload.session_id}/events`,
      {
        method: "POST",
        headers: {
          ...headers,
          "idempotency-key": "evt_dictation_submit_1"
        },
        body: {
          event_id: "evt_dictation_submit_1",
          name: "submit_result",
          payload: {
            source: "voice",
            answerMode: "typed",
            answer: "appl"
          }
        }
      }
    );
    assert.equal(submitted.response.status, 200);
    assert.equal(submitted.payload.accepted, true);
    assert.notEqual(
      submitted.payload.session.presentation.audio_id,
      audioId
    );

    const wrongScope = await requestJson(
      `${baseUrl}/internal/v1/learning/sessions/${sessionId}`,
      {
        headers: {
          ...headers,
          "x-xiaoan-child-id": String(studentId + 999)
        }
      }
    );
    assert.equal(wrongScope.response.status, 403);
    assert.equal(wrongScope.payload.code, "LEARNING_DEVICE_BINDING_INVALID");
  } finally {
    await stopServer(server.child);
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
