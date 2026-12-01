export const VOCAB_MODULE_STORAGE_PREFIX = "vocab-module:";

export const VOCAB_LEARN_SECTIONS = {
  chinese: [
    { key: "char", label: "字", types: ["会认", "会写"] },
    { key: "word", label: "词语", types: ["词语"] }
  ],
  english: [
    { key: "word", label: "单词", types: ["单词"] },
    { key: "phrase", label: "短语", types: ["短语"] }
  ]
};

export function vocabModuleStorageKey(subject) {
  return `${VOCAB_MODULE_STORAGE_PREFIX}${subject}`;
}

function positiveId(value) {
  const number = Number(value);
  return Number.isInteger(number) && number > 0 ? number : null;
}

export function normalizeVocabSelection(selection, units) {
  const list = Array.isArray(units) ? units : [];
  const unit =
    list.find((entry) => entry?.id === positiveId(selection?.unitId)) ||
    list[0] ||
    null;
  if (!unit) return { unitId: null, lessonId: null };
  const lessons = Array.isArray(unit.lessons) ? unit.lessons : [];
  const lessonId =
    lessons.find((entry) => entry?.id === positiveId(selection?.lessonId))?.id ??
    null;
  return { unitId: unit.id, lessonId };
}

export function readVocabModuleSelection(storage, subject) {
  try {
    const raw = storage?.getItem?.(vocabModuleStorageKey(subject));
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    const unitId = positiveId(parsed?.unitId);
    if (!unitId) return null;
    return { unitId, lessonId: positiveId(parsed?.lessonId) };
  } catch {
    return null;
  }
}

export function writeVocabModuleSelection(storage, subject, selection) {
  try {
    storage?.setItem?.(
      vocabModuleStorageKey(subject),
      JSON.stringify({
        unitId: positiveId(selection?.unitId),
        lessonId: positiveId(selection?.lessonId)
      })
    );
  } catch {
    // 存储不可用时仅放弃记忆，不影响浏览。
  }
}

function stepOf(direction) {
  if (direction === "next") return 1;
  if (direction === "prev") return -1;
  return 0;
}

export function unitPageTarget(units, unitId, direction, { firstLesson = false } = {}) {
  const list = Array.isArray(units) ? units : [];
  const step = stepOf(direction);
  if (!step) return null;
  const index = list.findIndex((unit) => unit?.id === unitId);
  if (index < 0) return null;
  const unit = list[index + step];
  if (!unit) return null;
  return {
    unitId: unit.id,
    lessonId: firstLesson ? unit.lessons?.[0]?.id ?? null : null,
    unit
  };
}

export function lessonPageTarget(units, unitId, lessonId, direction) {
  const list = Array.isArray(units) ? units : [];
  const step = stepOf(direction);
  if (!step) return null;
  const unitIndex = list.findIndex((unit) => unit?.id === unitId);
  if (unitIndex < 0) return null;
  const lessons = Array.isArray(list[unitIndex].lessons)
    ? list[unitIndex].lessons
    : [];
  const lessonIndex = lessons.findIndex((lesson) => lesson?.id === lessonId);
  const position = lessonIndex < 0 ? (step > 0 ? -1 : lessons.length) : lessonIndex;
  const nextIndex = position + step;
  if (nextIndex >= 0 && nextIndex < lessons.length) {
    return {
      unitId: list[unitIndex].id,
      lessonId: lessons[nextIndex].id,
      crossedUnit: false,
      unit: list[unitIndex]
    };
  }
  for (
    let index = unitIndex + step;
    index >= 0 && index < list.length;
    index += step
  ) {
    const unit = list[index];
    const nextLessons = Array.isArray(unit?.lessons) ? unit.lessons : [];
    if (!nextLessons.length) continue;
    const lesson = step > 0 ? nextLessons[0] : nextLessons[nextLessons.length - 1];
    return {
      unitId: unit.id,
      lessonId: lesson.id,
      crossedUnit: true,
      unit
    };
  }
  return null;
}

function sectionsFor(subject) {
  return VOCAB_LEARN_SECTIONS[subject] || [];
}

export function buildVocabLearnSections(rows, subject) {
  const config = sectionsFor(subject);
  const sections = config.map((section) => ({
    key: section.key,
    label: section.label,
    items: []
  }));
  const others = [];
  for (const row of Array.isArray(rows) ? rows : []) {
    const index = config.findIndex((section) =>
      section.types.includes(row?.listType)
    );
    if (index >= 0) sections[index].items.push(row);
    else others.push(row);
  }
  const result = sections.filter((section) => section.items.length > 0);
  if (others.length) result.push({ key: "other", label: "其他", items: others });
  return result;
}

export function buildVocabReviewGroups(items, subject) {
  const config = sectionsFor(subject);
  const unitMap = new Map();
  for (const item of Array.isArray(items) ? items : []) {
    if (!item || typeof item !== "object") continue;
    const unitKey = item.unitId == null ? "none" : `u${item.unitId}`;
    if (!unitMap.has(unitKey)) {
      unitMap.set(unitKey, {
        unitId: item.unitId ?? null,
        unitName: item.unitName || "未分单元",
        lessons: new Map()
      });
    }
    const unit = unitMap.get(unitKey);
    const lessonKey = item.lessonId == null ? "none" : `l${item.lessonId}`;
    if (!unit.lessons.has(lessonKey)) {
      unit.lessons.set(lessonKey, {
        lessonId: item.lessonId ?? null,
        lessonName: item.lessonName || "未分课",
        sections: config.map((section) => ({
          key: section.key,
          label: section.label,
          items: []
        })),
        others: []
      });
    }
    const lesson = unit.lessons.get(lessonKey);
    const index = config.findIndex((section) =>
      section.types.includes(item.listType)
    );
    if (index >= 0) lesson.sections[index].items.push(item);
    else lesson.others.push(item);
  }
  return [...unitMap.values()].map((unit) => ({
    unitId: unit.unitId,
    unitName: unit.unitName,
    lessons: [...unit.lessons.values()].map((lesson) => ({
      lessonId: lesson.lessonId,
      lessonName: lesson.lessonName,
      sections: lesson.sections.filter((section) => section.items.length > 0),
      others: lesson.others
    }))
  }));
}

export function chunkVocabReviews(reviews, size = 200) {
  const list = Array.isArray(reviews) ? reviews : [];
  const limit = Number.isInteger(size) && size > 0 ? size : 200;
  const chunks = [];
  for (let index = 0; index < list.length; index += limit) {
    chunks.push(list.slice(index, index + limit));
  }
  return chunks;
}
