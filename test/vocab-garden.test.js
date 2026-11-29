import test from "node:test";
import assert from "node:assert/strict";

import {
  buildVocabGradePlan,
  matchVocabVoice,
  vocabSpeechLang
} from "../public/vocab-garden.js";

test("园地朗读按学科选择语言并优先匹配对应音色", () => {
  assert.equal(vocabSpeechLang("chinese"), "zh-CN");
  assert.equal(vocabSpeechLang("english"), "en-US");
  assert.equal(vocabSpeechLang("math"), "");

  const voices = [
    { name: "English", lang: "en-GB" },
    { name: "Mandarin", lang: "zh_CN" },
    { name: "American", lang: "en-US" }
  ];
  assert.equal(matchVocabVoice(voices, "en-US").name, "American");
  assert.equal(matchVocabVoice(voices, "zh-CN").name, "Mandarin");
  assert.equal(matchVocabVoice(voices, "ja-JP"), null);
  assert.equal(matchVocabVoice(null, "en-US"), null);
});

test("批改计划只提交已入册词条，未入册错词转自动入册", () => {
  const plan = buildVocabGradePlan([
    { itemId: 11, termId: 1, occurrenceId: 101, correct: true },
    { itemId: 12, termId: 2, occurrenceId: 102, correct: false },
    { itemId: null, termId: 3, occurrenceId: 103, correct: false },
    { itemId: null, termId: 4, occurrenceId: 104, correct: true },
    { itemId: null, termId: 5, occurrenceId: 105, correct: null }
  ]);

  assert.deepEqual(plan.reviews, [
    { itemId: 11, result: "correct", surface: "web" },
    { itemId: 12, result: "incorrect", surface: "web" }
  ]);
  assert.deepEqual(plan.enrollments, [
    { index: 2, termId: 3, occurrenceId: 103 }
  ]);
  assert.equal(plan.unrecordedCount, 1);
  assert.equal(plan.unmarkedCount, 1);
});

test("未入册全对时不入册也不产生复习提交", () => {
  const plan = buildVocabGradePlan([
    { itemId: null, termId: 1, occurrenceId: 11, correct: true },
    { itemId: null, termId: 2, occurrenceId: 12, correct: true }
  ]);
  assert.deepEqual(plan.reviews, []);
  assert.deepEqual(plan.enrollments, []);
  assert.equal(plan.unrecordedCount, 2);
  assert.equal(plan.unmarkedCount, 0);
});
