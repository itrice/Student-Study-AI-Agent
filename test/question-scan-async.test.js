import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import sharp from "sharp";
import { LearningRepository } from "../src/database.js";
import { AttachmentStore } from "../src/attachments.js";
import { startServer, stopServer } from "./helpers/http-fixture.js";

function temporaryDirectory(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function removeTemporaryDirectory(directory) {
  try {
    fs.rmSync(directory, {
      recursive: true,
      force: true,
      maxRetries: 20,
      retryDelay: 100
    });
  } catch {
    // Windows may release SQLite handles after the test process exits.
  }
}

async function makeImage() {
  return sharp({
    create: {
      width: 600,
      height: 800,
      channels: 3,
      background: { r: 250, g: 250, b: 250 }
    }
  })
    .png()
    .toBuffer();
}

function startFakeOcr({
  delayMs = 0,
  blocks = [
    {
      text: "1. 计算 1+1",
      bbox: [20, 20, 360, 80],
      confidence: 0.99,
      writingType: "printed"
    }
  ],
  failOnCall = null
} = {}) {
  let requestCount = 0;
  const server = http.createServer((request, response) => {
    request.resume();
    request.on("end", () => {
      requestCount += 1;
      const callNumber = requestCount;
      setTimeout(() => {
        if (callNumber === failOnCall) {
          response.writeHead(502, { "Content-Type": "application/json" });
          response.end(JSON.stringify({ detail: "fixture OCR failure" }));
          return;
        }
        response.writeHead(200, { "Content-Type": "application/json" });
        response.end(
          JSON.stringify({
            engine: "rapidocr",
            modelVersion: "PP-OCRv6-small",
            width: 600,
            height: 800,
            runId: "scan-async-ocr-run",
            blocks
          })
        );
      }, delayMs);
    });
  });
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      resolve({
        server,
        port: server.address().port,
        get requestCount() {
          return requestCount;
        },
        close: () =>
          new Promise((closeResolve) => server.close(closeResolve))
      });
    });
  });
}

async function api(baseUrl, pathname, options = {}) {
  const response = await fetch(`${baseUrl}${pathname}`, options);
  return {
    status: response.status,
    body: await response.json()
  };
}

async function uploadImage(baseUrl) {
  const response = await fetch(`${baseUrl}/api/attachments?kind=question`, {
    method: "POST",
    headers: {
      "Content-Type": "image/png",
      "X-Original-Name": encodeURIComponent("async-scan.png")
    },
    body: await makeImage()
  });
  assert.equal(response.status, 201);
  return response.json();
}

async function waitForStatus(baseUrl, scanId, statuses, timeoutMs = 10_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const result = await api(baseUrl, `/api/questions/scans/${scanId}`);
    assert.equal(result.status, 200);
    if (statuses.includes(result.body.status)) return result.body;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error(`扫描 ${scanId} 未进入状态 ${statuses.join(",")}`);
}

function scanBody(attachmentId, scanMode = "single") {
  return JSON.stringify({
    subject: "math",
    attachmentIds: [attachmentId],
    scanMode
  });
}

async function createMultiScan(baseUrl, idempotencyKey = "async-multi-create") {
  const attachment = await uploadImage(baseUrl);
  const created = await api(baseUrl, "/api/questions/scans", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Idempotency-Key": idempotencyKey
    },
    body: scanBody(attachment.id, "multi")
  });
  assert.equal(created.status, 202);
  const scan = await waitForStatus(baseUrl, created.body.scanId, ["ready"]);
  assert.equal(scan.analysisStage, "discovered");
  const selected = await api(
    baseUrl,
    `/api/questions/scans/${scan.id}/selection`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "select_all" })
    }
  );
  assert.equal(selected.status, 200);
  assert.equal(selected.body.canAnalyze, true);
  return selected.body;
}

test("扫描创建立即返回 202，幂等重放复用任务且异请求冲突", async () => {
  const directory = temporaryDirectory("question-scan-async-");
  const fake = await startFakeOcr({ delayMs: 250 });
  const server = await startServer({
    directory,
    env: {
      OCR_BASE_URL: `http://127.0.0.1:${fake.port}`,
      LLM_BASE_URL: "",
      LLM_API_KEY: "",
      LLM_MODEL: ""
    }
  });
  try {
    const attachment = await uploadImage(server.baseUrl);
    const missingKey = await api(
      server.baseUrl,
      "/api/questions/scans",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: scanBody(attachment.id)
      }
    );
    assert.equal(missingKey.status, 400);
    assert.equal(missingKey.body.code, "IDEMPOTENCY_KEY_REQUIRED");

    const created = await api(
      server.baseUrl,
      "/api/questions/scans",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Idempotency-Key": "async-create-1"
        },
        body: scanBody(attachment.id)
      }
    );
    assert.equal(created.status, 202);
    assert.equal(created.body.status, "queued");
    assert.equal(
      created.body.statusUrl,
      `/api/questions/scans/${created.body.scanId}`
    );

    const replay = await api(
      server.baseUrl,
      "/api/questions/scans",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Idempotency-Key": "async-create-1"
        },
        body: scanBody(attachment.id)
      }
    );
    assert.equal(replay.status, 202);
    assert.equal(replay.body.scanId, created.body.scanId);

    const conflict = await api(
      server.baseUrl,
      "/api/questions/scans",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Idempotency-Key": "async-create-1"
        },
        body: scanBody(attachment.id, "multi")
      }
    );
    assert.equal(conflict.status, 409);
    assert.equal(conflict.body.code, "IDEMPOTENCY_KEY_CONFLICT");

    const duplicateAttachment = await api(
      server.baseUrl,
      "/api/questions/scans",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Idempotency-Key": "async-create-2"
        },
        body: scanBody(attachment.id)
      }
    );
    assert.equal(duplicateAttachment.status, 409);
    assert.equal(
      duplicateAttachment.body.code,
      "SCAN_ALREADY_PROCESSING"
    );

    const ready = await waitForStatus(
      server.baseUrl,
      created.body.scanId,
      ["ready"]
    );
    assert.equal(ready.stage, "complete");
    assert.deepEqual(
      {
        current: ready.progress.current,
        total: ready.progress.total,
        percent: ready.progress.percent
      },
      { current: 1, total: 1, percent: 100 }
    );
    assert.equal(ready.candidates.length, 1);

    const lateCancel = await api(
      server.baseUrl,
      `/api/questions/scans/${created.body.scanId}/cancel`,
      { method: "POST" }
    );
    assert.equal(lateCancel.status, 409);
    assert.equal(lateCancel.body.code, "SCAN_NOT_CANCELLABLE");
  } finally {
    await stopServer(server.child);
    await fake.close();
    removeTemporaryDirectory(directory);
  }
});

test("候选分析立即返回 202，重复提交去重并在后台完成", async () => {
  const directory = temporaryDirectory("question-analysis-async-");
  const fake = await startFakeOcr({ delayMs: 350 });
  const server = await startServer({
    directory,
    env: {
      OCR_BASE_URL: `http://127.0.0.1:${fake.port}`,
      LLM_BASE_URL: "",
      LLM_API_KEY: "",
      LLM_MODEL: ""
    }
  });
  try {
    const scan = await createMultiScan(server.baseUrl);
    const candidateId = scan.candidates[0].id;
    const started = await api(
      server.baseUrl,
      `/api/questions/scans/${scan.id}/analyze`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ candidateIds: [candidateId] })
      }
    );
    assert.equal(started.status, 202);
    assert.equal(started.body.scanId, scan.id);
    assert.equal(started.body.status, "queued");
    assert.equal(
      started.body.statusUrl,
      `/api/questions/scans/${scan.id}`
    );

    const processing = await waitForStatus(
      server.baseUrl,
      scan.id,
      ["processing"]
    );
    assert.equal(processing.stage, "question_analysis");
    assert.equal(
      processing.candidates.find((candidate) => candidate.id === candidateId)
        .analysisStatus,
      "running"
    );
    const replay = await api(
      server.baseUrl,
      `/api/questions/scans/${scan.id}/analyze`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ candidateIds: [candidateId] })
      }
    );
    assert.equal(replay.status, 202);
    assert.equal(replay.body.scanId, scan.id);

    const completed = await waitForStatus(server.baseUrl, scan.id, ["ready"]);
    const analyzed = completed.candidates.find(
      (candidate) => candidate.id === candidateId
    );
    assert.equal(analyzed.analysisStage, "analyzed");
    assert.equal(analyzed.analysisStatus, "succeeded");
    assert.equal(completed.stage, "complete");
    assert.equal(completed.progress.percent, 100);
    assert.equal(fake.requestCount, 2);
  } finally {
    await stopServer(server.child);
    await fake.close();
    removeTemporaryDirectory(directory);
  }
});

test("候选分析部分失败时任务进入 partial 并保留成功结果", async () => {
  const directory = temporaryDirectory("question-analysis-partial-");
  const fake = await startFakeOcr({
    delayMs: 80,
    failOnCall: 3,
    blocks: [
      {
        text: "1. 计算 1+1",
        bbox: [20, 20, 360, 80],
        confidence: 0.99,
        writingType: "printed"
      },
      {
        text: "2. 计算 2+2",
        bbox: [20, 300, 360, 380],
        confidence: 0.99,
        writingType: "printed"
      }
    ]
  });
  const server = await startServer({
    directory,
    env: {
      OCR_BASE_URL: `http://127.0.0.1:${fake.port}`,
      LLM_BASE_URL: "",
      LLM_API_KEY: "",
      LLM_MODEL: ""
    }
  });
  try {
    const scan = await createMultiScan(
      server.baseUrl,
      "async-analysis-partial-create"
    );
    assert.equal(scan.candidates.length, 2);
    const started = await api(
      server.baseUrl,
      `/api/questions/scans/${scan.id}/analyze`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          candidateIds: scan.candidates.map((candidate) => candidate.id)
        })
      }
    );
    assert.equal(started.status, 202);
    const differentRequest = await api(
      server.baseUrl,
      `/api/questions/scans/${scan.id}/analyze`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ candidateIds: [scan.candidates[1].id] })
      }
    );
    assert.equal(differentRequest.status, 409);
    assert.equal(
      differentRequest.body.code,
      "SCAN_ANALYSIS_IN_PROGRESS"
    );
    const completed = await waitForStatus(
      server.baseUrl,
      scan.id,
      ["partial"]
    );
    assert.equal(completed.stage, "complete");
    assert.equal(completed.progress.current, 2);
    assert.equal(completed.progress.total, 2);
    assert.equal(
      completed.candidates.filter(
        (candidate) => candidate.analysisStatus === "succeeded"
      ).length,
      1
    );
    assert.equal(
      completed.candidates.filter(
        (candidate) => candidate.analysisStatus === "failed"
      ).length,
      1
    );
  } finally {
    await stopServer(server.child);
    await fake.close();
    removeTemporaryDirectory(directory);
  }
});

test("候选分析进行中可取消且不会继续写入结果", async () => {
  const directory = temporaryDirectory("question-analysis-cancel-");
  const fake = await startFakeOcr({ delayMs: 700 });
  const server = await startServer({
    directory,
    env: {
      OCR_BASE_URL: `http://127.0.0.1:${fake.port}`,
      LLM_BASE_URL: "",
      LLM_API_KEY: "",
      LLM_MODEL: ""
    }
  });
  try {
    const scan = await createMultiScan(
      server.baseUrl,
      "async-analysis-cancel-create"
    );
    const candidateId = scan.candidates[0].id;
    const started = await api(
      server.baseUrl,
      `/api/questions/scans/${scan.id}/analyze`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ candidateIds: [candidateId] })
      }
    );
    assert.equal(started.status, 202);
    await waitForStatus(server.baseUrl, scan.id, ["processing"]);
    const cancelled = await api(
      server.baseUrl,
      `/api/questions/scans/${scan.id}/cancel`,
      { method: "POST" }
    );
    assert.equal(cancelled.status, 200);
    assert.equal(cancelled.body.status, "cancelled");
    const cancelledCandidate = cancelled.body.candidates.find(
      (candidate) => candidate.id === candidateId
    );
    assert.equal(cancelledCandidate.analysisStatus, "pending");
    assert.equal(cancelledCandidate.analysisStage, "discovered");
    await new Promise((resolve) => setTimeout(resolve, 800));
    const final = await api(
      server.baseUrl,
      `/api/questions/scans/${scan.id}`
    );
    assert.equal(final.body.status, "cancelled");
    assert.equal(
      final.body.candidates.find((candidate) => candidate.id === candidateId)
        .analysisStatus,
      "pending"
    );
  } finally {
    await stopServer(server.child);
    await fake.close();
    removeTemporaryDirectory(directory);
  }
});

test("进程重启后恢复未完成的候选分析任务", async () => {
  const directory = temporaryDirectory("question-analysis-restart-");
  const fake = await startFakeOcr({ delayMs: 700 });
  let server = await startServer({
    directory,
    env: {
      OCR_BASE_URL: `http://127.0.0.1:${fake.port}`,
      LLM_BASE_URL: "",
      LLM_API_KEY: "",
      LLM_MODEL: ""
    }
  });
  try {
    const scan = await createMultiScan(
      server.baseUrl,
      "async-analysis-recovery-create"
    );
    const candidateId = scan.candidates[0].id;
    const started = await api(
      server.baseUrl,
      `/api/questions/scans/${scan.id}/analyze`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ candidateIds: [candidateId] })
      }
    );
    assert.equal(started.status, 202);
    await waitForStatus(server.baseUrl, scan.id, ["processing"]);

    await stopServer(server.child);
    server = await startServer({
      directory,
      env: {
        OCR_BASE_URL: `http://127.0.0.1:${fake.port}`,
        LLM_BASE_URL: "",
        LLM_API_KEY: "",
        LLM_MODEL: ""
      }
    });
    const completed = await waitForStatus(server.baseUrl, scan.id, [
      "ready",
      "partial"
    ]);
    const candidate = completed.candidates.find(
      (item) => item.id === candidateId
    );
    assert.equal(candidate.analysisStage, "analyzed");
    assert.equal(candidate.analysisStatus, "succeeded");
    assert.equal(completed.stage, "complete");
  } finally {
    await stopServer(server.child);
    await fake.close();
    removeTemporaryDirectory(directory);
  }
});

test("处理中取消后保持 cancelled 且不再写入候选", async () => {
  const directory = temporaryDirectory("question-scan-cancel-");
  const fake = await startFakeOcr({ delayMs: 700 });
  const server = await startServer({
    directory,
    env: {
      OCR_BASE_URL: `http://127.0.0.1:${fake.port}`,
      LLM_BASE_URL: "",
      LLM_API_KEY: "",
      LLM_MODEL: ""
    }
  });
  try {
    const attachment = await uploadImage(server.baseUrl);
    const created = await api(
      server.baseUrl,
      "/api/questions/scans",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Idempotency-Key": "async-cancel-1"
        },
        body: scanBody(attachment.id)
      }
    );
    assert.equal(created.status, 202);
    const processing = await waitForStatus(
      server.baseUrl,
      created.body.scanId,
      ["processing"]
    );
    assert.ok(
      [
        "ocr",
        "grouping",
        "question_analysis",
        "evidence_validation",
        "content_validation"
      ].includes(processing.stage)
    );
    const cancelled = await api(
      server.baseUrl,
      `/api/questions/scans/${created.body.scanId}/cancel`,
      { method: "POST" }
    );
    assert.equal(cancelled.status, 200);
    assert.equal(cancelled.body.status, "cancelled");

    await new Promise((resolve) => setTimeout(resolve, 900));
    const final = await api(
      server.baseUrl,
      `/api/questions/scans/${created.body.scanId}`
    );
    assert.equal(final.body.status, "cancelled");
    assert.equal(final.body.candidateCount, 0);
    assert.equal(final.body.candidates.length, 0);
  } finally {
    await stopServer(server.child);
    await fake.close();
    removeTemporaryDirectory(directory);
  }
});

test("进程重启会把中断的 processing 任务恢复并完成", async () => {
  const directory = temporaryDirectory("question-scan-recovery-");
  const databasePath = path.join(directory, "learning.sqlite");
  const repository = new LearningRepository(databasePath);
  const store = new AttachmentStore({
    directory: repository.attachmentDirectory
  });
  let scanId;
  try {
    const saved = store.save(await makeImage(), {
      declaredMime: "image/png",
      originalName: "recovery.png",
      kind: "question"
    });
    const attachment = repository.insertAttachment(saved);
    const task = repository.createQuestionScanTask({
      subject: "math",
      attachmentIds: [attachment.id],
      scanMode: "single",
      status: "processing",
      stage: "ocr",
      idempotencyKey: "async-recovery-1",
      requestFingerprint: "recovery"
    });
    scanId = task.id;
  } finally {
    repository.close();
  }

  const fake = await startFakeOcr();
  const server = await startServer({
    directory,
    env: {
      OCR_BASE_URL: `http://127.0.0.1:${fake.port}`,
      LLM_BASE_URL: "",
      LLM_API_KEY: "",
      LLM_MODEL: ""
    }
  });
  try {
    const recovered = await waitForStatus(server.baseUrl, scanId, ["ready"]);
    assert.equal(recovered.stage, "complete");
    assert.equal(recovered.candidates.length, 1);
  } finally {
    await stopServer(server.child);
    await fake.close();
    removeTemporaryDirectory(directory);
  }
});
