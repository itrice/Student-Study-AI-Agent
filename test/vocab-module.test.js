import test from "node:test";
import assert from "node:assert/strict";
import {
  VOCAB_MODULE_STORAGE_PREFIX,
  VOCAB_LEARN_SECTIONS,
  vocabModuleStorageKey,
  normalizeVocabSelection,
  readVocabModuleSelection,
  writeVocabModuleSelection,
  unitPageTarget,
  lessonPageTarget,
  buildVocabLearnSections,
  buildVocabReviewGroups,
  chunkVocabReviews
} from "../public/vocab-module.js";

const units = [
  {
    id: 11,
    name: "第一单元",
    order: 1,
    lessons: [
      { id: 111, name: "秋天", lessonNo: 1 },
      { id: 112, name: "小小的船", lessonNo: 2 }
    ]
  },
  { id: 12, name: "第二单元", order: 2, lessons: [] },
  {
    id: 13,
    name: "第三单元",
    order: 3,
    lessons: [
      { id: 131, name: "影子", lessonNo: 5 },
      { id: 132, name: "比尾巴", lessonNo: 6 }
    ]
  }
];

function memoryStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem: (key) => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => map.set(key, String(value)),
    dump: () => Object.fromEntries(map)
  };
}

test("vocabModuleStorageKey 使用 subject 与固定前缀", () => {
  assert.equal(VOCAB_MODULE_STORAGE_PREFIX, "vocab-module:");
  assert.equal(vocabModuleStorageKey("chinese"), "vocab-module:chinese");
  assert.equal(vocabModuleStorageKey("english"), "vocab-module:english");
});

test("normalizeVocabSelection 恢复合法选择并回退到首单元", () => {
  assert.deepEqual(normalizeVocabSelection({ unitId: 13, lessonId: 132 }, units), {
    unitId: 13,
    lessonId: 132
  });
  assert.deepEqual(normalizeVocabSelection({ unitId: 13, lessonId: 111 }, units), {
    unitId: 13,
    lessonId: null
  });
  assert.deepEqual(normalizeVocabSelection({ unitId: 999, lessonId: 111 }, units), {
    unitId: 11,
    lessonId: 111
  });
  assert.deepEqual(normalizeVocabSelection({ unitId: 12, lessonId: null }, units), {
    unitId: 12,
    lessonId: null
  });
  assert.deepEqual(normalizeVocabSelection(null, []), { unitId: null, lessonId: null });
  assert.deepEqual(normalizeVocabSelection({ unitId: "13", lessonId: "131" }, units), {
    unitId: 13,
    lessonId: 131
  });
});

test("readVocabModuleSelection 处理缺失、非法与损坏的存储", () => {
  const storage = memoryStorage({
    "vocab-module:chinese": JSON.stringify({ unitId: 13, lessonId: 131 }),
    "vocab-module:english": "{not json"
  });
  assert.deepEqual(readVocabModuleSelection(storage, "chinese"), {
    unitId: 13,
    lessonId: 131
  });
  assert.equal(readVocabModuleSelection(storage, "english"), null);
  assert.equal(readVocabModuleSelection(storage, "math"), null);
  assert.equal(readVocabModuleSelection(null, "chinese"), null);
  assert.deepEqual(
    readVocabModuleSelection(
      memoryStorage({ "vocab-module:chinese": JSON.stringify({ unitId: "x" }) }),
      "chinese"
    ),
    null
  );
});

test("writeVocabModuleSelection 持久化规范化选择且吞掉存储异常", () => {
  const storage = memoryStorage();
  writeVocabModuleSelection(storage, "chinese", { unitId: 13, lessonId: "" });
  assert.deepEqual(JSON.parse(storage.dump()["vocab-module:chinese"]), {
    unitId: 13,
    lessonId: null
  });
  const broken = {
    getItem: () => null,
    setItem: () => {
      throw new Error("quota");
    }
  };
  assert.doesNotThrow(() =>
    writeVocabModuleSelection(broken, "chinese", { unitId: 13, lessonId: 131 })
  );
});

test("lessonPageTarget 同单元翻页与跨单元跳转", () => {
  assert.deepEqual(lessonPageTarget(units, 11, 111, "next"), {
    unitId: 11,
    lessonId: 112,
    crossedUnit: false,
    unit: units[0]
  });
  // 第二单元无课，下一课跨过它进入第三单元第一课。
  assert.deepEqual(lessonPageTarget(units, 11, 112, "next"), {
    unitId: 13,
    lessonId: 131,
    crossedUnit: true,
    unit: units[2]
  });
  assert.deepEqual(lessonPageTarget(units, 13, 131, "prev"), {
    unitId: 11,
    lessonId: 112,
    crossedUnit: true,
    unit: units[0]
  });
  assert.equal(lessonPageTarget(units, 11, 111, "prev"), null);
  assert.equal(lessonPageTarget(units, 13, 132, "next"), null);
  assert.deepEqual(lessonPageTarget(units, 11, 999, "next"), {
    unitId: 11,
    lessonId: 111,
    crossedUnit: false,
    unit: units[0]
  });
  assert.equal(lessonPageTarget(units, 11, 111, "sideways"), null);
});

test("unitPageTarget 单元翻页与首课跳转", () => {
  assert.equal(unitPageTarget(units, 11, "next").unitId, 12);
  assert.equal(unitPageTarget(units, 12, "prev").unitId, 11);
  assert.equal(unitPageTarget(units, 13, "next"), null);
  assert.equal(unitPageTarget(units, 11, "prev"), null);
  assert.equal(
    unitPageTarget(units, 11, "next", { firstLesson: true }).lessonId,
    null
  );
  const target = unitPageTarget(units, 12, "next", { firstLesson: true });
  assert.equal(target.unitId, 13);
  assert.equal(target.lessonId, 131);
});

test("buildVocabLearnSections 按学科分组并收集未知类型", () => {
  assert.deepEqual(
    VOCAB_LEARN_SECTIONS.chinese.map((section) => section.label),
    ["字", "词语"]
  );
  const rows = [
    { term: "日", listType: "会认" },
    { term: "月", listType: "会写" },
    { term: "日月", listType: "词语" },
    { term: "天", listType: null }
  ];
  const chinese = buildVocabLearnSections(rows, "chinese");
  assert.deepEqual(
    chinese.map((section) => [section.label, section.items.length]),
    [
      ["字", 2],
      ["词语", 1],
      ["其他", 1]
    ]
  );
  const english = buildVocabLearnSections(
    [
      { term: "cat", listType: "单词" },
      { term: "look at", listType: "短语" }
    ],
    "english"
  );
  assert.deepEqual(
    english.map((section) => section.label),
    ["单词", "短语"]
  );
  assert.deepEqual(buildVocabLearnSections([], "chinese"), []);
});

test("buildVocabReviewGroups 按单元、课与字/词分组", () => {
  const items = [
    {
      term: "日",
      listType: "会认",
      unitId: 11,
      unitName: "第一单元",
      lessonId: 111,
      lessonName: "秋天"
    },
    {
      term: "月",
      listType: "会写",
      unitId: 11,
      unitName: "第一单元",
      lessonId: 111,
      lessonName: "秋天"
    },
    {
      term: "影子",
      listType: "词语",
      unitId: 13,
      unitName: "第三单元",
      lessonId: 131,
      lessonName: "影子"
    },
    { term: "天", listType: null, unitId: null, lessonId: null }
  ];
  const groups = buildVocabReviewGroups(items, "chinese");
  assert.deepEqual(
    groups.map((group) => group.unitName),
    ["第一单元", "第三单元", "未分单元"]
  );
  assert.deepEqual(
    groups[0].lessons[0].sections.map((section) => [
      section.label,
      section.items.length
    ]),
    [["字", 2]]
  );
  assert.equal(groups[0].lessons[0].others.length, 0);
  assert.equal(groups[1].lessons[0].sections[0].label, "词语");
  assert.equal(groups[2].lessons[0].lessonName, "未分课");
  assert.deepEqual(
    groups[2].lessons[0].others.map((item) => item.term),
    ["天"]
  );
});

test("chunkVocabReviews 按 200 条分批", () => {
  assert.deepEqual(chunkVocabReviews([]), []);
  assert.deepEqual(chunkVocabReviews(null), []);
  const twoHundred = Array.from({ length: 200 }, (_, index) => index);
  assert.equal(chunkVocabReviews(twoHundred).length, 1);
  const twoHundredOne = Array.from({ length: 201 }, (_, index) => index);
  const chunks = chunkVocabReviews(twoHundredOne);
  assert.deepEqual(
    chunks.map((chunk) => chunk.length),
    [200, 1]
  );
  assert.equal(chunkVocabReviews(twoHundredOne, 0).length, 2);
  assert.equal(chunkVocabReviews(twoHundredOne, 50).length, 5);
});
