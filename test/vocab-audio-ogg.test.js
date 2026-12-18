import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  projectRoot,
  startServer,
  stopServer
} from "./helpers/http-fixture.js";

const manifest = JSON.parse(
  fs.readFileSync(
    path.join(projectRoot, "public", "vocab-audio", "manifest.json"),
    "utf8"
  )
);
const [zhTerm, zhHash] = Object.entries(manifest.zh)[0];
const [enTerm, enHash] = Object.entries(manifest.en)[0];

async function api(server, pathname, { method = "GET", body } = {}) {
  const response = await fetch(`${server.baseUrl}${pathname}`, {
    method,
    headers:
      body === undefined ? undefined : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  return { response, data: await response.json() };
}

async function createEnglishItem(server, term) {
  const created = await api(server, "/api/vocab/items", {
    method: "POST",
    body: {
      subject: "english",
      text: `${term} test 测试`
    }
  });
  assert.equal(created.response.status, 201);
  return created.data.items[0].id;
}

test("MP3/OGG 双格式清单和 OGG Opus 文件参数", () => {
  assert.equal(manifest.version, 1);
  assert.deepEqual(manifest.formats, ["mp3", "ogg"]);
  for (const [bucket, hash, sampleRate] of [
    ["zh", zhHash, 24000],
    ["en", enHash, 16000]
  ]) {
    const mp3 = path.join(projectRoot, "public", "vocab-audio", bucket, `${hash}.mp3`);
    const ogg = path.join(projectRoot, "public", "vocab-audio", bucket, `${hash}.ogg`);
    assert.ok(fs.statSync(mp3).size > 0);
    const data = fs.readFileSync(ogg);
    assert.equal(data.subarray(0, 4).toString(), "OggS");
    const headerOffset = 27 + data[26];
    const opusHead = data.subarray(headerOffset, headerOffset + 19);
    assert.equal(opusHead.subarray(0, 8).toString(), "OpusHead");
    assert.equal(opusHead[9], 1, "必须是单声道");
    assert.equal(opusHead.readUInt32LE(12), sampleRate);
  }
});

test("book 314 英语 OGG 全部为单声道 16 kHz", () => {
  const entries = Object.entries(manifest.en);
  assert.equal(entries.length, 197);
  for (const [term, hash] of entries) {
    const ogg = path.join(
      projectRoot,
      "public",
      "vocab-audio",
      "en",
      `${hash}.ogg`
    );
    assert.ok(fs.existsSync(ogg), `${term} 缺少 OGG`);
    const data = fs.readFileSync(ogg);
    assert.equal(data.subarray(0, 4).toString(), "OggS");
    const headerOffset = 27 + data[26];
    const opusHead = data.subarray(headerOffset, headerOffset + 19);
    assert.equal(opusHead.subarray(0, 8).toString(), "OpusHead");
    assert.equal(opusHead[9], 1, `${term} 不是单声道`);
    assert.equal(opusHead.readUInt32LE(12), 16000, `${term} 采样率错误`);
  }
});

test("听写音频接口返回 OGG，支持 Range、缓存和明确错误", async () => {
  const server = await startServer({
    directory: undefined,
    env: {
      VOCAB_AUDIO_DIR: path.join(projectRoot, "public", "vocab-audio")
    }
  });
  try {
    const zhCreated = await api(server, "/api/vocab/items", {
      method: "POST",
      body: {
        subject: "chinese",
        text: `${zhTerm} test 测试`
      }
    });
    assert.equal(zhCreated.response.status, 201);
    const zhItemId = zhCreated.data.items[0].id;
    const enItemId = await createEnglishItem(server, enTerm);

    for (const [subject, itemId] of [
      ["chinese", zhItemId],
      ["english", enItemId]
    ]) {
      const full = await fetch(
        `${server.baseUrl}/api/eink/audio?id=${itemId}&subject=${subject}`
      );
      assert.equal(full.status, 200);
      assert.equal(
        full.headers.get("content-type"),
        "audio/ogg; codecs=opus"
      );
      assert.equal(full.headers.get("content-encoding"), null);
      assert.equal(full.headers.get("accept-ranges"), "bytes");
      assert.match(full.headers.get("cache-control"), /immutable/);
      const body = Buffer.from(await full.arrayBuffer());
      assert.equal(Number(full.headers.get("content-length")), body.length);
      assert.equal(body.subarray(0, 4).toString(), "OggS");

      const partial = await fetch(
        `${server.baseUrl}/api/eink/audio?id=${itemId}&subject=${subject}`,
        { headers: { Range: "bytes=0-15" } }
      );
      assert.equal(partial.status, 206);
      assert.equal(partial.headers.get("content-length"), "16");
      assert.match(
        partial.headers.get("content-range"),
        new RegExp(`^bytes 0-15/${body.length}$`)
      );
      assert.equal((await partial.arrayBuffer()).byteLength, 16);
    }

    const invalidSubject = await fetch(
      `${server.baseUrl}/api/eink/audio?id=${zhItemId}&subject=math`
    );
    assert.equal(invalidSubject.status, 400);
    assert.match((await invalidSubject.json()).error, /chinese|english|subject/);

    const invalidId = await fetch(
      `${server.baseUrl}/api/eink/audio?id=invalid&subject=chinese`
    );
    assert.equal(invalidId.status, 400);

    const missingItem = await fetch(
      `${server.baseUrl}/api/eink/audio?id=999999&subject=english`
    );
    assert.equal(missingItem.status, 404);
    assert.equal((await missingItem.json()).code, "AUDIO_ITEM_NOT_FOUND");

    const mismatch = await fetch(
      `${server.baseUrl}/api/eink/audio?id=${zhItemId}&subject=english`
    );
    assert.equal(mismatch.status, 404);
    assert.equal(
      (await mismatch.json()).code,
      "AUDIO_ITEM_SUBJECT_MISMATCH"
    );

    const noAudioItemId = await createEnglishItem(
      server,
      `no-audio-${Date.now()}`
    );
    const noAudio = await fetch(
      `${server.baseUrl}/api/eink/audio?id=${noAudioItemId}&subject=english`
    );
    assert.equal(noAudio.status, 404);
    assert.equal((await noAudio.json()).code, "AUDIO_NOT_FOUND");
  } finally {
    await stopServer(server.child);
    fs.rmSync(server.directory, { recursive: true, force: true });
  }
});

test("静态 MP3/OGG 路径均支持 MIME、Content-Length 和 Range", async () => {
  const server = await startServer({
    directory: undefined,
    env: {
      VOCAB_AUDIO_DIR: path.join(projectRoot, "public", "vocab-audio")
    }
  });
  try {
    for (const format of ["mp3", "ogg"]) {
      const expectedType =
        format === "mp3" ? "audio/mpeg" : "audio/ogg; codecs=opus";
      const response = await fetch(
        `${server.baseUrl}/vocab-audio/zh/${zhHash}.${format}`
      );
      assert.equal(response.status, 200);
      assert.equal(response.headers.get("content-type"), expectedType);
      assert.equal(response.headers.get("content-encoding"), null);
      assert.ok(Number(response.headers.get("content-length")) > 0);
    }
    const ranged = await fetch(
      `${server.baseUrl}/vocab-audio/zh/${zhHash}.ogg`,
      { headers: { Range: "bytes=0-9" } }
    );
    assert.equal(ranged.status, 206);
    assert.equal(ranged.headers.get("content-length"), "10");
    assert.equal((await ranged.arrayBuffer()).byteLength, 10);
  } finally {
    await stopServer(server.child);
    fs.rmSync(server.directory, { recursive: true, force: true });
  }
});

test("VOCAB_AUDIO_DIR 从配置的外部共享目录读取音频", async () => {
  const externalDirectory = fs.mkdtempSync(
    path.join(os.tmpdir(), "vocab-audio-external-")
  );
  const sourceDirectory = path.join(projectRoot, "public", "vocab-audio");
  fs.mkdirSync(path.join(externalDirectory, "zh"), { recursive: true });
  fs.copyFileSync(
    path.join(sourceDirectory, "manifest.json"),
    path.join(externalDirectory, "manifest.json")
  );
  fs.copyFileSync(
    path.join(sourceDirectory, "zh", `${zhHash}.ogg`),
    path.join(externalDirectory, "zh", `${zhHash}.ogg`)
  );
  const server = await startServer({
    directory: undefined,
    env: {
      VOCAB_AUDIO_DIR: externalDirectory
    }
  });
  try {
    const manifestResponse = await fetch(
      `${server.baseUrl}/vocab-audio/manifest.json`
    );
    assert.equal(manifestResponse.status, 200);
    assert.equal(manifestResponse.headers.get("cache-control"), "no-cache");

    const audioResponse = await fetch(
      `${server.baseUrl}/vocab-audio/zh/${zhHash}.ogg`
    );
    assert.equal(audioResponse.status, 200);
    assert.equal(
      audioResponse.headers.get("content-type"),
      "audio/ogg; codecs=opus"
    );

    const absentResponse = await fetch(
      `${server.baseUrl}/vocab-audio/en/${enHash}.ogg`
    );
    assert.equal(absentResponse.status, 404);
  } finally {
    await stopServer(server.child);
    fs.rmSync(server.directory, { recursive: true, force: true });
    fs.rmSync(externalDirectory, { recursive: true, force: true });
  }
});

test("含斜杠英语词条按 Manifest 新 hash 提供 MP3 和 OGG", async () => {
  const externalDirectory = fs.mkdtempSync(
    path.join(os.tmpdir(), "vocab-audio-slash-")
  );
  const sourceDirectory = path.join(projectRoot, "public", "vocab-audio");
  const manifestCopy = structuredClone(manifest);
  const slashHash = "2f7caa5b8922";
  manifestCopy.en["a/an"] = slashHash;
  fs.mkdirSync(path.join(externalDirectory, "en"), { recursive: true });
  fs.writeFileSync(
    path.join(externalDirectory, "manifest.json"),
    `${JSON.stringify(manifestCopy, null, 2)}\n`
  );
  for (const extension of ["mp3", "ogg"]) {
    fs.copyFileSync(
      path.join(sourceDirectory, "en", `${enHash}.${extension}`),
      path.join(externalDirectory, "en", `${slashHash}.${extension}`)
    );
  }
  const server = await startServer({
    directory: undefined,
    env: {
      VOCAB_AUDIO_DIR: externalDirectory
    }
  });
  try {
    const created = await api(server, "/api/vocab/items", {
      method: "POST",
      body: {
        subject: "english",
        term: "a/an",
        meaning: "一（个）"
      }
    });
    assert.equal(created.response.status, 201);
    const itemId = created.data.items[0].id;

    const ogg = await fetch(
      `${server.baseUrl}/api/eink/audio?id=${itemId}&subject=english`
    );
    assert.equal(ogg.status, 200);
    assert.equal(ogg.headers.get("content-type"), "audio/ogg; codecs=opus");
    assert.equal(
      Number(ogg.headers.get("content-length")),
      fs.statSync(
        path.join(externalDirectory, "en", `${slashHash}.ogg`)
      ).size
    );
    await ogg.arrayBuffer();

    const mp3 = await fetch(
      `${server.baseUrl}/vocab-audio/en/${slashHash}.mp3`
    );
    assert.equal(mp3.status, 200);
    assert.equal(mp3.headers.get("content-type"), "audio/mpeg");
    await mp3.arrayBuffer();

    const ranged = await fetch(
      `${server.baseUrl}/vocab-audio/en/${slashHash}.ogg`,
      { headers: { Range: "bytes=0-15" } }
    );
    assert.equal(ranged.status, 206);
    assert.equal(ranged.headers.get("content-length"), "16");
    await ranged.arrayBuffer();
  } finally {
    await stopServer(server.child);
    fs.rmSync(server.directory, { recursive: true, force: true });
    fs.rmSync(externalDirectory, { recursive: true, force: true });
  }
});
