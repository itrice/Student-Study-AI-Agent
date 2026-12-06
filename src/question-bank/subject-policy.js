import { LearningValidationError } from "../domain/errors.js";

export const QUESTION_SUBJECTS = Object.freeze(["math", "chinese", "english"]);

const MATH_QUESTION_TYPES = Object.freeze([
  "general",
  "calculation",
  "word_problem",
  "single_choice",
  "multiple_choice",
  "true_false",
  "fill_blank",
  "short_answer",
  "proof",
  "drawing",
  "composite"
]);

export const CALCULATION_LAYOUTS = Object.freeze([
  "horizontal",
  "vertical",
  "stepwise"
]);

export const QUESTION_SUBJECT_POLICIES = Object.freeze({
  math: Object.freeze({
    defaultQuestionType: "general",
    supportedQuestionTypes: MATH_QUESTION_TYPES
  }),
  chinese: Object.freeze({
    defaultQuestionType: "general",
    supportedQuestionTypes: Object.freeze(["general"])
  }),
  english: Object.freeze({
    defaultQuestionType: "general",
    supportedQuestionTypes: Object.freeze(["general"])
  })
});

const QUESTION_SUBJECT_SET = new Set(QUESTION_SUBJECTS);

export function parseQuestionSubject(
  value,
  { required = true, defaultSubject = null } = {}
) {
  const subject = String(value ?? "").trim().toLowerCase();
  if (!subject) {
    if (defaultSubject) return defaultSubject;
    if (!required) return null;
    throw new LearningValidationError(
      "QUESTION_SUBJECT_REQUIRED",
      "必须指定学科"
    );
  }
  if (!QUESTION_SUBJECT_SET.has(subject)) {
    throw new LearningValidationError(
      "QUESTION_SUBJECT_INVALID",
      "学科必须为 math、chinese 或 english"
    );
  }
  return subject;
}

export function parseQuestionType(
  subject,
  value,
  { defaultIfMissing = true } = {}
) {
  const policy = QUESTION_SUBJECT_POLICIES[subject];
  if (!policy) {
    throw new LearningValidationError(
      "QUESTION_SUBJECT_INVALID",
      "学科必须为 math、chinese 或 english"
    );
  }
  const raw = String(value ?? "").trim();
  const questionType =
    raw || (defaultIfMissing ? policy.defaultQuestionType : "");
  if (!policy.supportedQuestionTypes.includes(questionType)) {
    throw new LearningValidationError(
      "QUESTION_TYPE_INVALID",
      subject === "math"
        ? "题型无效"
        : "当前学科只支持通用题型"
    );
  }
  return questionType;
}

export function parseCalculationLayout(questionType, value) {
  if (value === undefined || value === null || value === "") return null;
  if (questionType !== "calculation") {
    throw new LearningValidationError(
      "QUESTION_LAYOUT_NOT_APPLICABLE",
      "只有计算题可以设置计算布局"
    );
  }
  const layout = String(value).trim();
  if (!CALCULATION_LAYOUTS.includes(layout)) {
    throw new LearningValidationError(
      "QUESTION_CALCULATION_LAYOUT_INVALID",
      "计算布局必须为 horizontal、vertical 或 stepwise"
    );
  }
  return layout;
}

export function assertQuestionScanSupported(subject) {
  const parsed = parseQuestionSubject(subject);
  if (parsed !== "math") {
    throw new LearningValidationError(
      "QUESTION_SUBJECT_ANALYSIS_UNSUPPORTED",
      "当前只支持数学题目的 OCR 与结构化分析"
    );
  }
  return parsed;
}
