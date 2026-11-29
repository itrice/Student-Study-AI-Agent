export const VOCAB_SPEECH_LANGS = {
  chinese: "zh-CN",
  english: "en-US"
};

export function vocabSpeechLang(subject) {
  return VOCAB_SPEECH_LANGS[subject] || "";
}

export function matchVocabVoice(voices, lang) {
  if (!lang) return null;
  const list = Array.isArray(voices) ? voices : [];
  const target = String(lang).replace(/_/g, "-").toLowerCase();
  const base = target.split("-")[0];
  const normalize = (voice) =>
    String(voice?.lang || "")
      .replace(/_/g, "-")
      .toLowerCase();
  return (
    list.find((voice) => normalize(voice) === target) ||
    list.find((voice) => normalize(voice).split("-")[0] === base) ||
    null
  );
}

export function buildVocabGradePlan(grading) {
  const entries = Array.isArray(grading) ? grading : [];
  const reviews = [];
  const enrollments = [];
  const reviewedItemIds = new Set();
  let unmarkedCount = 0;
  let unrecordedCount = 0;

  entries.forEach((entry, index) => {
    if (entry.correct !== true && entry.correct !== false) {
      unmarkedCount += 1;
      return;
    }
    if (entry.itemId) {
      if (!reviewedItemIds.has(entry.itemId)) {
        reviewedItemIds.add(entry.itemId);
        reviews.push({
          itemId: entry.itemId,
          result: entry.correct ? "correct" : "incorrect",
          surface: "web"
        });
      }
      return;
    }
    if (entry.correct === false) {
      enrollments.push({
        index,
        termId: entry.termId,
        occurrenceId: entry.occurrenceId ?? null
      });
      return;
    }
    unrecordedCount += 1;
  });

  return { reviews, enrollments, unmarkedCount, unrecordedCount };
}
