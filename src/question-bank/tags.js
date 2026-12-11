import { LearningValidationError } from "../domain/errors.js";

export const MAX_QUESTION_TAG_LENGTH = 20;
export const MAX_QUESTION_TAGS = 10;
export const MAX_SCAN_IMPORT_TAGS = 5;

const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f-\u009f]/u;

function tagValidationError(code, message) {
  return new LearningValidationError(code, message);
}

export function normalizeQuestionTag(value) {
  if (typeof value !== "string") {
    throw tagValidationError("INVALID_QUESTION_TAG", "标签必须是字符串");
  }
  const normalized = value.normalize("NFKC");
  if (CONTROL_CHARACTERS.test(normalized)) {
    throw tagValidationError(
      "INVALID_QUESTION_TAG",
      "标签不能包含换行或控制字符"
    );
  }
  const name = normalized.trim().replace(/\s+/gu, " ");
  if (!name) {
    throw tagValidationError("INVALID_QUESTION_TAG", "标签不能为空");
  }
  if (Array.from(name).length > MAX_QUESTION_TAG_LENGTH) {
    throw tagValidationError(
      "INVALID_QUESTION_TAG",
      `标签最多 ${MAX_QUESTION_TAG_LENGTH} 个字符`
    );
  }
  return {
    name,
    normalizedTag: name.toLowerCase()
  };
}

export function normalizeQuestionTags(
  values,
  { maxTags = MAX_QUESTION_TAGS } = {}
) {
  if (!Array.isArray(values)) {
    throw tagValidationError("INVALID_QUESTION_TAGS", "标签列表格式无效");
  }
  if (values.length > maxTags) {
    throw tagValidationError(
      "TOO_MANY_QUESTION_TAGS",
      `最多添加 ${maxTags} 个标签`
    );
  }
  const tags = [];
  const seen = new Set();
  for (const value of values) {
    const tag = normalizeQuestionTag(value);
    if (seen.has(tag.normalizedTag)) continue;
    seen.add(tag.normalizedTag);
    tags.push(tag);
  }
  return tags;
}
