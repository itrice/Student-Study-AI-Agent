import { randomUUID } from "node:crypto";
import { shanghaiDayBounds } from "../feedback-calendar.js";
import {
  applyVocabReview,
  addDays,
  buildDailyReviewQueue,
  parseDateKey,
  resolveDictationPrompt,
  scheduleNewItem,
  toDateKey
} from "./schedule.js";

const nowIso = () => new Date().toISOString();

export class VocabStoreError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const ITEM_SELECT = `
  SELECT i.id, i.student_id, i.subject, i.term_id, i.interval_index,
         i.due_at, i.status, i.consecutive_correct, i.lapses,
         i.source_occurrence_id, i.last_reviewed_at, i.created_at,
         i.updated_at,
         z.word AS zh_word, z.kind AS zh_kind,
         z.pinyin_primary AS zh_pinyin, z.meaning AS zh_meaning,
         e.term AS en_term, e.phonetic AS en_phonetic, e.pos AS en_pos,
         e.meaning_zh AS en_meaning,
         o.pinyin_in_book AS occurrence_pinyin
  FROM vocab_items i
  LEFT JOIN zh_terms z ON z.id = i.term_id AND i.subject = 'chinese'
  LEFT JOIN en_terms e ON e.id = i.term_id AND i.subject = 'english'
  LEFT JOIN zh_occurrences o
    ON o.id = i.source_occurrence_id AND i.subject = 'chinese'
`;

const LEARNED_ITEM_SQL = `(
  i.last_reviewed_at IS NOT NULL
  OR EXISTS (
    SELECT 1 FROM vocab_review_events learned_event
    WHERE learned_event.item_id = i.id
  )
)`;

function mapItem(row) {
  const chinese = row.subject === "chinese";
  return {
    id: row.id,
    studentId: row.student_id,
    subject: row.subject,
    termId: row.term_id,
    term: chinese ? row.zh_word : row.en_term,
    kind: chinese ? row.zh_kind : null,
    pinyin: chinese ? row.zh_pinyin || null : null,
    phonetic: chinese ? null : row.en_phonetic || null,
    pos: chinese ? null : row.en_pos || null,
    meaning: (chinese ? row.zh_meaning : row.en_meaning) || "",
    intervalIndex: row.interval_index,
    dueAt: row.due_at,
    status: row.status,
    consecutiveCorrect: row.consecutive_correct,
    lapses: row.lapses,
    sourceOccurrenceId: row.source_occurrence_id,
    lastReviewedAt: row.last_reviewed_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    occurrencePinyin: row.occurrence_pinyin || null
  };
}

function localDayBounds(dateKey) {
  const { from, to } = shanghaiDayBounds(dateKey);
  return { start: from, end: to };
}

function dateKeyDistance(fromDateKey, toDateKey) {
  const from = parseDateKey(fromDateKey);
  const to = parseDateKey(toDateKey);
  if (!from || !to) return 0;
  const [fromYear, fromMonth, fromDay] = from.split("-").map(Number);
  const [toYear, toMonth, toDay] = to.split("-").map(Number);
  return Math.round(
    (Date.UTC(toYear, toMonth - 1, toDay) -
      Date.UTC(fromYear, fromMonth - 1, fromDay)) /
      86400000
  );
}

function occurrenceTable(subject) {
  return subject === "chinese" ? "zh_occurrences" : "en_occurrences";
}

function mapAttribution(row) {
  return {
    occurrenceId: row.occurrence_id,
    unitId: row.unit_id,
    unitName: row.unit_name ?? null,
    unitPosition: row.unit_position ?? null,
    lessonId: row.lesson_id,
    lessonName: row.lesson_name ?? null,
    lessonPosition: row.lesson_position ?? null,
    listType: row.list_type,
    position: row.position
  };
}

export function createVocabStore(db) {
  const selectItemById = db.prepare(`${ITEM_SELECT} WHERE i.id = ?`);

  function itemRow(studentId, itemId) {
    const row = selectItemById.get(itemId);
    if (!row || row.student_id !== studentId) return null;
    return row;
  }

  function requireItem(studentId, itemId) {
    const row = itemRow(studentId, itemId);
    if (!row) {
      throw new VocabStoreError(
        404,
        "VOCAB_ITEM_NOT_FOUND",
        "没有找到这个字词条目"
      );
    }
    return row;
  }

  function getSettings(studentId) {
    const row = db
      .prepare(
        `SELECT daily_limit, english_mode, chinese_textbook_id,
                english_textbook_id, english_source_type,
                english_wordbook_id, updated_at
         FROM vocab_settings WHERE student_id = ?`
      )
      .get(studentId);
    if (row) {
      return {
        dailyLimit: row.daily_limit,
        englishMode: row.english_mode,
        textbooks: {
          chinese: row.chinese_textbook_id ?? null,
          english: row.english_textbook_id ?? null
        },
        englishSource: {
          type: row.english_source_type === "wordbook" ? "wordbook" : "textbook",
          id:
            row.english_source_type === "wordbook"
              ? row.english_wordbook_id ?? null
              : row.english_textbook_id ?? null
        },
        updatedAt: row.updated_at
      };
    }
    db.prepare(
      `INSERT INTO vocab_settings (student_id, daily_limit, english_mode, updated_at)
       VALUES (?, 25, 'zh_to_en', ?)
       ON CONFLICT(student_id) DO NOTHING`
    ).run(studentId, nowIso());
    return getSettings(studentId);
  }

  function textbookRows(subject) {
    return db
      .prepare(
        `SELECT t.id, t.display_name AS name, t.grade, t.semester, t.source_key,
                t.subject
         FROM textbooks t
         WHERE t.subject = ?
           AND EXISTS (
             SELECT 1 FROM ${occurrenceTable(subject)} o
             WHERE o.textbook_id = t.id
           )
         ORDER BY t.grade, t.semester, t.id`
      )
      .all(subject);
  }

  function mapTextbookSummary(textbook) {
    return {
      id: Number(textbook.id),
      name: textbook.name,
      kind: "textbook",
      subject: textbook.subject,
      grade: textbook.grade,
      semester: textbook.semester
    };
  }

  function wordbookRows() {
    return db
      .prepare(
        `SELECT w.id, w.name, w.created_at, w.updated_at,
                COUNT(o.id) AS word_count
         FROM en_wordbooks w
         LEFT JOIN en_occurrences o ON o.wordbook_id = w.id
         GROUP BY w.id
         ORDER BY w.id`
      )
      .all()
      .map((row) => ({
        id: Number(row.id),
        name: row.name,
        kind: "wordbook",
        subject: "english",
        grade: null,
        semester: null,
        wordCount: Number(row.word_count || 0)
      }));
  }

  function resolveTextbook(studentId, subject) {
    const textbooks = textbookRows(subject);
    if (!textbooks.length) {
      return { textbookId: null, isDefault: true, textbooks };
    }
    const explicit = getSettings(studentId).textbooks[subject];
    const current = textbooks.find((textbook) => textbook.id === explicit);
    return {
      textbookId: current ? current.id : textbooks[0].id,
      isDefault: !current,
      textbooks
    };
  }

  function resolveEnglishSource(studentId) {
    const settings = getSettings(studentId);
    const textbooks = textbookRows("english").map(mapTextbookSummary);
    const wordbooks = wordbookRows();
    const chosen = settings.englishSource;
    if (chosen.type === "wordbook" && chosen.id) {
      const book = wordbooks.find((entry) => entry.id === chosen.id);
      if (book) {
        return {
          type: "wordbook",
          id: book.id,
          wordbookId: book.id,
          textbookId: null,
          name: book.name,
          isDefault: false
        };
      }
    }
    if (chosen.type === "textbook" && chosen.id) {
      const book = textbooks.find((entry) => entry.id === chosen.id);
      if (book) {
        return {
          type: "textbook",
          id: book.id,
          wordbookId: null,
          textbookId: book.id,
          name: book.name,
          isDefault: false
        };
      }
    }
    if (textbooks.length) {
      return {
        type: "textbook",
        id: textbooks[0].id,
        wordbookId: null,
        textbookId: textbooks[0].id,
        name: textbooks[0].name,
        isDefault: true
      };
    }
    if (wordbooks.length) {
      return {
        type: "wordbook",
        id: wordbooks[0].id,
        wordbookId: wordbooks[0].id,
        textbookId: null,
        name: wordbooks[0].name,
        isDefault: true
      };
    }
    return {
      type: null,
      id: null,
      wordbookId: null,
      textbookId: null,
      name: null,
      isDefault: true
    };
  }

  function resolveSubjectSource(studentId, subject) {
    if (subject === "english") return resolveEnglishSource(studentId);
    const resolved = resolveTextbook(studentId, "chinese");
    const first = resolved.textbooks[0] ?? null;
    return {
      type: resolved.textbookId ? "textbook" : null,
      id: resolved.textbookId,
      textbookId: resolved.textbookId,
      wordbookId: null,
      name: first?.name ?? null,
      isDefault: resolved.isDefault
    };
  }

  function listTextbooks({ studentId, subject }) {
    const resolved = resolveTextbook(studentId, subject);
    return {
      currentTextbookId: resolved.textbookId,
      isDefault: resolved.isDefault,
      textbooks: resolved.textbooks.map(mapTextbookSummary)
    };
  }

  function listSources({ studentId, subject }) {
    const textbooks = textbookRows(subject).map(mapTextbookSummary);
    const wordbooks = subject === "english" ? wordbookRows() : [];
    const source = resolveSubjectSource(studentId, subject);
    return {
      subject,
      sourceType: source.type,
      sourceId: source.id,
      sourceName: source.name,
      isDefault: source.isDefault,
      textbooks,
      wordbooks
    };
  }

  function attributionFor(studentId, subject, textbookId, wordbookId = null) {
    const sourceColumn = wordbookId ? "wordbook_id" : "textbook_id";
    const sourceId = wordbookId || textbookId;
    if (!sourceId) return null;
    const table = occurrenceTable(subject);
    const baseSelect = `
      SELECT i.id AS item_id, o.id AS occurrence_id, o.unit_id, o.lesson_id,
             o.list_type, o.position,
             u.title AS unit_name, u.position AS unit_position,
             l.title AS lesson_name, l.position AS lesson_position`;
    const joins = `
      LEFT JOIN textbook_units u ON u.id = o.unit_id
      LEFT JOIN textbook_lessons l ON l.id = o.lesson_id
      WHERE i.student_id = ? AND i.subject = ?`;
    const bySource = db
      .prepare(
        `${baseSelect}
         FROM vocab_items i
         JOIN ${table} o
           ON o.id = i.source_occurrence_id AND o.${sourceColumn} = ?
         ${joins}`
      )
      .all(sourceId, studentId, subject);
    const byTerm = db
      .prepare(
        `SELECT item_id, occurrence_id, unit_id, lesson_id, list_type,
                position, unit_name, unit_position, lesson_name, lesson_position
         FROM (
           ${baseSelect},
                  ROW_NUMBER() OVER (
                    PARTITION BY i.id ORDER BY o.position, o.id
                  ) AS rn
           FROM vocab_items i
           JOIN ${table} o ON o.term_id = i.term_id AND o.${sourceColumn} = ?
           ${joins}
         ) WHERE rn = 1`
      )
      .all(sourceId, studentId, subject);
    const map = new Map();
    for (const row of byTerm) map.set(row.item_id, mapAttribution(row));
    for (const row of bySource) map.set(row.item_id, mapAttribution(row));
    return map;
  }

  function attributedItemIds(studentId, subject) {
    const source = resolveSubjectSource(studentId, subject);
    if (!source.id) return null;
    return new Set(
      attributionFor(
        studentId,
        subject,
        source.textbookId,
        source.wordbookId
      ).keys()
    );
  }

  function filterByTextbook(studentId, subject, items) {
    const ids = attributedItemIds(studentId, subject);
    if (!ids) return items;
    return items.filter((item) => ids.has(item.id));
  }

  function explicitSubjectSource(studentId, subject) {
    const settings = getSettings(studentId);
    if (subject === "english") {
      if (settings.englishSource.type === "wordbook" && settings.englishSource.id) {
        return {
          type: "wordbook",
          id: settings.englishSource.id,
          textbookId: null,
          wordbookId: settings.englishSource.id,
          name: null
        };
      }
      if (settings.textbooks.english) {
        return {
          type: "textbook",
          id: settings.textbooks.english,
          textbookId: settings.textbooks.english,
          wordbookId: null,
          name: null
        };
      }
      return null;
    }
    if (settings.textbooks.chinese) {
      return {
        type: "textbook",
        id: settings.textbooks.chinese,
        textbookId: settings.textbooks.chinese,
        wordbookId: null,
        name: null
      };
    }
    return null;
  }

  function subjectBookWords(studentId, subject, source) {
    const textbookId = source?.textbookId ?? null;
    const wordbookId = source?.wordbookId ?? null;
    if (!textbookId && !wordbookId) return [];
    const itemsByTerm = new Map(
      db
        .prepare(
          `${ITEM_SELECT}
           WHERE i.student_id = ? AND i.subject = ?
           ORDER BY i.id`
        )
        .all(studentId, subject)
        .map(mapItem)
        .map((item) => [item.termId, item])
    );
    const seen = new Set();
    const words = [];
    for (const row of occurrenceRows({ subject, textbookId, wordbookId })) {
      if (seen.has(row.term_id)) continue;
      seen.add(row.term_id);
      words.push({
        subject,
        row,
        item: itemsByTerm.get(row.term_id) || null,
        location: {
          occurrenceId: row.occurrence_id,
          unitId: row.unit_id,
          unitName: row.unit_name ?? null,
          lessonId: row.lesson_id,
          lessonName: row.lesson_name ?? null,
          listType: row.list_type,
          unitPosition: row.unit_position,
          lessonPosition: row.lesson_position,
          position: row.position
        }
      });
    }
    return words;
  }

  function learnedItemIds(studentId, subject = null) {
    const subjectClause = subject ? "AND i.subject = ?" : "";
    const params = subject ? [studentId, subject] : [studentId];
    return new Set(
      db
        .prepare(
          `SELECT i.id
           FROM vocab_items i
           WHERE i.student_id = ?
             ${subjectClause}
             AND ${LEARNED_ITEM_SQL}`
        )
        .all(...params)
        .map((row) => row.id)
    );
  }

  function mapBookWord({ subject, row, item, location }) {
    const chinese = subject === "chinese";
    const itemId = item?.id ?? null;
    return {
      itemId,
      id: itemId,
      studentId: item?.studentId ?? null,
      subject,
      termId: row.term_id,
      term: item?.term || row.word,
      kind: chinese ? item?.kind || row.kind || null : null,
      pinyin: chinese
        ? item?.occurrencePinyin ||
          item?.pinyin ||
          row.pinyin_in_book ||
          row.pinyin_primary ||
          null
        : null,
      phonetic: chinese
        ? null
        : item?.phonetic || row.occurrence_phonetic || row.phonetic || null,
      pos: chinese
        ? null
        : item?.pos || row.occurrence_pos || row.pos || null,
      meaning: chinese
        ? item?.meaning || row.meaning || ""
        : item?.meaning ||
          row.occurrence_meaning_zh ||
          row.meaning_zh ||
          "",
      intervalIndex: item?.intervalIndex ?? 0,
      dueAt: item?.dueAt ?? null,
      status: item?.status ?? "active",
      consecutiveCorrect: item?.consecutiveCorrect ?? 0,
      lapses: item?.lapses ?? 0,
      sourceOccurrenceId: item?.sourceOccurrenceId ?? row.occurrence_id,
      lastReviewedAt: item?.lastReviewedAt ?? null,
      createdAt: item?.createdAt ?? null,
      updatedAt: item?.updatedAt ?? null,
      occurrencePinyin: chinese
        ? row.pinyin_in_book || row.pinyin_primary || null
        : null,
      unitId: location.unitId,
      unitName: location.unitName,
      lessonId: location.lessonId,
      lessonName: location.lessonName,
      listType: location.listType
    };
  }

  function matchesSubjectStatus(candidate, status) {
    if (!status) return true;
    const current = candidate.item?.status;
    if (status === "active") {
      return !candidate.item || current === "active" || current === "unknown";
    }
    return current === status;
  }

  function paginateRows(rows, page, pageSize) {
    const total = rows.length;
    const pageCount = Math.max(1, Math.ceil(total / pageSize));
    const safePage = Math.min(Math.max(1, page), pageCount);
    const offset = (safePage - 1) * pageSize;
    return {
      page: safePage,
      pageSize,
      total,
      hasNext: offset + pageSize < total,
      rows: rows.slice(offset, offset + pageSize)
    };
  }

  function assertTextbookSelectable(subject, textbookId) {
    if (textbookId === null) return;
    const exists = textbookRows(subject).some(
      (textbook) => textbook.id === textbookId
    );
    if (!exists) {
      throw new VocabStoreError(
        400,
        "VOCAB_TEXTBOOK_INVALID",
        "所选教材不存在、学科不匹配或没有字词"
      );
    }
  }

  function assertWordbookSelectable(wordbookId) {
    if (wordbookId === null) return;
    if (!wordbookRows().some((book) => book.id === wordbookId)) {
      throw new VocabStoreError(
        400,
        "VOCAB_WORDBOOK_INVALID",
        "所选词书不存在"
      );
    }
  }

  function updateSettings(
    studentId,
    {
      dailyLimit,
      englishMode,
      chineseTextbookId,
      englishTextbookId,
      englishWordbookId,
      englishSourceType
    }
  ) {
    if (chineseTextbookId !== undefined) {
      assertTextbookSelectable("chinese", chineseTextbookId);
    }
    if (englishTextbookId !== undefined && englishTextbookId !== null) {
      assertTextbookSelectable("english", englishTextbookId);
    }
    if (englishWordbookId !== undefined && englishWordbookId !== null) {
      assertWordbookSelectable(englishWordbookId);
    }
    const current = getSettings(studentId);
    let sourceType = current.englishSource.type ?? "textbook";
    let textbookId = current.textbooks.english;
    let wordbookId =
      current.englishSource.type === "wordbook"
        ? current.englishSource.id
        : null;
    if (englishSourceType !== undefined) {
      if (!["textbook", "wordbook"].includes(englishSourceType)) {
        throw new VocabStoreError(
          400,
          "VOCAB_SOURCE_TYPE_INVALID",
          "英语词源只能是 textbook 或 wordbook"
        );
      }
      sourceType = englishSourceType;
    }
    if (englishWordbookId !== undefined) {
      wordbookId = englishWordbookId;
      if (englishWordbookId !== null) {
        sourceType = "wordbook";
        textbookId = null;
      }
    }
    if (englishTextbookId !== undefined) {
      textbookId = englishTextbookId;
      if (englishTextbookId !== null) {
        sourceType = "textbook";
        wordbookId = null;
      }
    }
    if (sourceType === "wordbook") {
      if (!wordbookId) {
        throw new VocabStoreError(
          400,
          "VOCAB_WORDBOOK_REQUIRED",
          "选择词书词源时必须指定词书"
        );
      }
      textbookId = null;
    } else {
      wordbookId = null;
    }
    db.prepare(
      `UPDATE vocab_settings
       SET daily_limit = ?, english_mode = ?,
           chinese_textbook_id = ?, english_textbook_id = ?,
           english_source_type = ?, english_wordbook_id = ?, updated_at = ?
       WHERE student_id = ?`
    ).run(
      dailyLimit ?? current.dailyLimit,
      englishMode ?? current.englishMode,
      chineseTextbookId === undefined
        ? current.textbooks.chinese
        : chineseTextbookId,
      textbookId,
      sourceType === "wordbook" ? "wordbook" : "textbook",
      wordbookId,
      nowIso(),
      studentId
    );
    return getSettings(studentId);
  }

  function listItems({
    studentId,
    subject = null,
    status = null,
    scope = null,
    includeUnstarted = false,
    learned = false,
    paginate = false,
    page = 1,
    pageSize = 20
  }) {
    if (learned && includeUnstarted) {
      throw new VocabStoreError(
        400,
        "VOCAB_LEARNED_UNSTARTED_CONFLICT",
        "learned=true 不能与 includeUnstarted=true 同时使用"
      );
    }
    if (learned && subject !== "chinese" && subject !== "english") {
      throw new VocabStoreError(
        400,
        "VOCAB_LEARNED_SUBJECT_INVALID",
        "已学条目查询只支持语文或英语"
      );
    }
    if (includeUnstarted) {
      if (subject !== "chinese" && subject !== "english") {
        throw new VocabStoreError(
          400,
          "VOCAB_UNSTARTED_SUBJECT_INVALID",
          "包含未开始词的查询只支持语文或英语"
        );
      }
      const source = explicitSubjectSource(studentId, subject);
      const rows = subjectBookWords(studentId, subject, source).filter(
        (entry) => matchesSubjectStatus(entry, status)
      );
      const result = paginateRows(rows, page, pageSize);
      return {
        items: result.rows.map(mapBookWord),
        total: result.total,
        page: result.page,
        pageSize: result.pageSize,
        hasNext: result.hasNext
      };
    }
    const clauses = ["i.student_id = ?"];
    const params = [studentId];
    if (subject) {
      clauses.push("i.subject = ?");
      params.push(subject);
    }
    if (status) {
      clauses.push("i.status = ?");
      params.push(status);
    }
    if (learned) {
      clauses.push(LEARNED_ITEM_SQL);
    }
    const items = db
      .prepare(
        `${ITEM_SELECT} WHERE ${clauses.join(" AND ")}
         ORDER BY i.subject, i.due_at, i.id`
      )
      .all(...params)
      .map(mapItem);
    if (scope !== "textbook") {
      if (!paginate) return items;
      const result = paginateRows(items, page, pageSize);
      return {
        items: result.rows,
        total: result.total,
        page: result.page,
        pageSize: result.pageSize,
        hasNext: result.hasNext
      };
    }
    if (!subject) {
      throw new VocabStoreError(
        400,
        "VOCAB_SCOPE_SUBJECT_REQUIRED",
        "按教材过滤时必须指定学科"
      );
    }
    const source = resolveSubjectSource(studentId, subject);
    const attribution = source.id
      ? attributionFor(
          studentId,
          subject,
          source.textbookId,
          source.wordbookId
        )
      : null;
    const scoped = attribution
      ? items.filter((item) => attribution.has(item.id))
      : items;
    const compare = (left, right, key) => {
      if (left[key] === right[key]) return 0;
      if (left[key] === null) return 1;
      if (right[key] === null) return -1;
      return left[key] - right[key];
    };
    const ordered = scoped
      .map((item) => ({
        item,
        location: attribution?.get(item.id) || null
      }))
      .sort(
        (left, right) =>
          compare(left.location || {}, right.location || {}, "unitPosition") ||
          compare(
            left.location || {},
            right.location || {},
            "lessonPosition"
          ) ||
          compare(left.location || {}, right.location || {}, "position") ||
          left.item.id - right.item.id
      )
      .map(({ item, location }) => ({
        ...item,
        unitId: location?.unitId ?? null,
        unitName: location?.unitName ?? null,
        lessonId: location?.lessonId ?? null,
        lessonName: location?.lessonName ?? null,
        listType: location?.listType ?? null
      }));
    if (!paginate) return ordered;
    const result = paginateRows(ordered, page, pageSize);
    return {
      items: result.rows,
      total: result.total,
      page: result.page,
      pageSize: result.pageSize,
      hasNext: result.hasNext
    };
  }

  function resolvePlanSource({ studentId, subject, textbookId, wordbookId }) {
    if (subject === "chinese") {
      const book = textbookRows("chinese").find(
        (entry) => entry.id === textbookId
      );
      if (!book) {
        throw new VocabStoreError(
          404,
          "VOCAB_TEXTBOOK_NOT_FOUND",
          "没有找到这本语文教材"
        );
      }
      return {
        type: "textbook",
        id: Number(book.id),
        textbookId: Number(book.id),
        wordbookId: null,
        name: book.name
      };
    }
    if (wordbookId) {
      const book = wordbookRows().find((entry) => entry.id === wordbookId);
      if (!book) {
        throw new VocabStoreError(
          404,
          "VOCAB_WORDBOOK_NOT_FOUND",
          "没有找到这本英语词书"
        );
      }
      return {
        type: "wordbook",
        id: book.id,
        textbookId: null,
        wordbookId: book.id,
        name: book.name
      };
    }
    if (textbookId) {
      const book = textbookRows("english").find(
        (entry) => entry.id === textbookId
      );
      if (!book) {
        throw new VocabStoreError(
          404,
          "VOCAB_TEXTBOOK_NOT_FOUND",
          "没有找到这本英语教材"
        );
      }
      return {
        type: "textbook",
        id: Number(book.id),
        textbookId: Number(book.id),
        wordbookId: null,
        name: book.name
      };
    }
    return resolveEnglishSource(studentId);
  }

  function trainingPlanData({
    studentId,
    subject = "english",
    textbookId = null,
    wordbookId = null,
    todayKey = toDateKey()
  }) {
    const source = resolvePlanSource({
      studentId,
      subject,
      textbookId,
      wordbookId
    });
    if (!source.id) {
      throw new VocabStoreError(
        404,
        "VOCAB_SOURCE_NOT_FOUND",
        "还没有可用的字词教材或词书"
      );
    }

    const words = subjectBookWords(studentId, subject, source);
    const allItems = words.map(({ item }) => item).filter(Boolean);
    const learnedIds = learnedItemIds(studentId, subject);
    const newItems = words.filter(
      ({ item }) =>
        !item || (item.status === "active" && !learnedIds.has(item.id))
    );
    const settings = getSettings(studentId);
    const savedPlan = db
      .prepare(
        `SELECT started_on, duration_days
         FROM vocab_training_plans
         WHERE student_id = ? AND source_type = ? AND source_id = ?`
      )
      .get(studentId, source.type, source.id);
    const targetDate = savedPlan
      ? addDays(savedPlan.started_on, savedPlan.duration_days - 1)
      : null;
    const daysRemaining = targetDate
      ? Math.max(1, dateKeyDistance(todayKey, targetDate) + 1)
      : null;
    const attributedIds = new Set(allItems.map((item) => item.id));
    const bounds = localDayBounds(todayKey);
    const firstReviews = db
      .prepare(
        `SELECT i.id, MIN(e.reviewed_at) AS first_reviewed_at
         FROM vocab_review_events e
         JOIN vocab_items i ON i.id = e.item_id
         WHERE i.student_id = ? AND i.subject = ?
         GROUP BY i.id`
      )
      .all(studentId, subject);
    const newWordsCompletedToday = firstReviews.filter(
      (row) =>
        attributedIds.has(row.id) &&
        row.first_reviewed_at >= bounds.start &&
        row.first_reviewed_at < bounds.end
    ).length;
    const dailyNewTarget = savedPlan
      ? Math.ceil((newItems.length + newWordsCompletedToday) / daysRemaining)
      : 0;
    const todayNewCount = Math.max(
      0,
      dailyNewTarget - newWordsCompletedToday
    );
    const todayItems = newItems.slice(0, todayNewCount);
    const dueItems = allItems
      .filter(
        (item) =>
          attributedIds.has(item.id) &&
          item.status === "active" &&
          learnedIds.has(item.id) &&
          item.dueAt &&
          item.dueAt <= todayKey
      )
      .sort((left, right) =>
        left.dueAt === right.dueAt
          ? left.id - right.id
          : left.dueAt < right.dueAt
            ? -1
            : 1
      );
    const reviewQueue = buildDailyReviewQueue({
      items: dueItems,
      todayKey,
      dailyLimit: settings.dailyLimit
    });

    const mapTrainingItem = (candidate) => {
      const mapped = mapBookWord(candidate);
      return {
        ...mapped,
        word: mapped.term,
        pinyin: mapped.pinyin || "",
        phonetic: mapped.phonetic || "",
        meaning: mapped.meaning || ""
      };
    };
    const activeReviewCount = words.filter(
      ({ item }) =>
        item && learnedIds.has(item.id) && item.status !== "mastered"
    ).length;
    const masteredReviewCount = words.filter(
      ({ item }) =>
        item && learnedIds.has(item.id) && item.status === "mastered"
    ).length;

    return {
      subject,
      sourceType: source.type,
      sourceId: source.id,
      bookName: source.name,
      textbookId: source.textbookId,
      textbookName: source.name,
      wordbookId: source.wordbookId,
      totalWords: words.length,
      remainingNewWords: newItems.length,
      durationDays: savedPlan?.duration_days ?? null,
      startedOn: savedPlan?.started_on ?? null,
      targetDate,
      daysRemaining,
      recommendedDays: Math.max(
        1,
        Math.ceil(newItems.length / settings.dailyLimit)
      ),
      dailyLimit: settings.dailyLimit,
      todayNewCount: todayItems.length,
      todayNewWords: todayItems.map(mapTrainingItem),
      dueReviewCount: reviewQueue.dueCount,
      todayReviewCount: reviewQueue.items.length,
      deferredReviewCount: reviewQueue.deferredCount,
      activeReviewCount,
      masteredReviewCount,
      todayItems
    };
  }

  function getTrainingPlan({
    studentId,
    subject = "english",
    textbookId = null,
    wordbookId = null,
    todayKey = toDateKey()
  }) {
    const { todayItems, ...plan } = trainingPlanData({
      studentId,
      subject,
      textbookId,
      wordbookId,
      todayKey
    });
    return plan;
  }

  function saveTrainingPlan({
    studentId,
    subject = "english",
    textbookId = null,
    wordbookId = null,
    durationDays,
    todayKey = toDateKey()
  }) {
    if (!Number.isInteger(durationDays) || durationDays < 1 || durationDays > 3650) {
      throw new VocabStoreError(
        400,
        "VOCAB_TRAINING_DURATION_INVALID",
        "背诵天数必须是 1～3650 的整数"
      );
    }
    const source = resolvePlanSource({
      studentId,
      subject,
      textbookId,
      wordbookId
    });
    if (!source.id) {
      throw new VocabStoreError(
        404,
        "VOCAB_SOURCE_NOT_FOUND",
        "还没有可用的字词教材或词书"
      );
    }
    const timestamp = nowIso();
    db.prepare(
      `INSERT INTO vocab_training_plans
         (student_id, source_type, source_id, started_on, duration_days,
          created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(student_id, source_type, source_id) DO UPDATE SET
         duration_days = excluded.duration_days,
         updated_at = excluded.updated_at`
    ).run(
      studentId,
      source.type,
      source.id,
      todayKey,
      durationDays,
      timestamp,
      timestamp
    );
    return getTrainingPlan({
      studentId,
      subject,
      textbookId,
      wordbookId,
      todayKey
    });
  }

  function getItem(studentId, itemId) {
    return mapItem(requireItem(studentId, itemId));
  }

  function findOrCreateZhTerm({ word, kind, pinyin = "", meaning = "" }) {
    const existing = db
      .prepare("SELECT id, pinyin_primary, meaning FROM zh_terms WHERE word = ?")
      .get(word);
    if (existing) {
      if (pinyin && !existing.pinyin_primary) {
        db.prepare(
          "UPDATE zh_terms SET pinyin_primary = ?, updated_at = ? WHERE id = ?"
        ).run(pinyin, nowIso(), existing.id);
      }
      if (meaning && !existing.meaning) {
        db.prepare("UPDATE zh_terms SET meaning = ?, updated_at = ? WHERE id = ?")
          .run(meaning, nowIso(), existing.id);
      }
      return existing.id;
    }
    const timestamp = nowIso();
    return Number(
      db.prepare(
        `INSERT INTO zh_terms (word, kind, pinyin_primary, meaning, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)`
      ).run(word, kind, pinyin, meaning, timestamp, timestamp).lastInsertRowid
    );
  }

  function findOrCreateEnTerm({
    term,
    phonetic = "",
    pos = "",
    meaning = "",
    exampleEn = "",
    exampleZh = ""
  }) {
    const existing = db
      .prepare(
        `SELECT id, phonetic, pos, meaning_zh, example_en, example_zh
         FROM en_terms WHERE term = ?`
      )
      .get(term);
    if (existing) {
      const fills = [
        ["phonetic", phonetic],
        ["pos", pos],
        ["meaning_zh", meaning],
        ["example_en", exampleEn],
        ["example_zh", exampleZh]
      ];
      const updates = [];
      const params = [];
      for (const [column, value] of fills) {
        if (value && !existing[column]) {
          updates.push(`${column} = ?`);
          params.push(value);
        }
      }
      if (updates.length) {
        db.prepare(
          `UPDATE en_terms SET ${updates.join(", ")}, updated_at = ? WHERE id = ?`
        ).run(...params, nowIso(), existing.id);
      }
      return existing.id;
    }
    const timestamp = nowIso();
    return Number(
      db.prepare(
        `INSERT INTO en_terms
         (term, phonetic, pos, meaning_zh, example_en, example_zh,
          created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        term,
        phonetic,
        pos,
        meaning,
        exampleEn,
        exampleZh,
        timestamp,
        timestamp
      ).lastInsertRowid
    );
  }

  function requireUnit(subject, unitId) {
    const row = db
      .prepare(
        `SELECT u.id, u.textbook_id, u.title AS name, t.subject
         FROM textbook_units u
         JOIN textbooks t ON t.id = u.textbook_id
         WHERE u.id = ?`
      )
      .get(unitId);
    if (!row || row.subject !== subject) {
      throw new VocabStoreError(
        404,
        "VOCAB_UNIT_NOT_FOUND",
        "没有找到对应学科的教材单元"
      );
    }
    return row;
  }

  function requireLesson(subject, lessonId, unitId = null) {
    const row = db
      .prepare(
        `SELECT l.id, l.unit_id, l.textbook_id, t.subject
         FROM textbook_lessons l
         JOIN textbooks t ON t.id = l.textbook_id
         WHERE l.id = ?`
      )
      .get(lessonId);
    if (!row || row.subject !== subject || (unitId && row.unit_id !== unitId)) {
      throw new VocabStoreError(
        404,
        "VOCAB_LESSON_NOT_FOUND",
        "没有找到对应学科的课文"
      );
    }
    return row;
  }

  function requireTerm(subject, termId) {
    const table = subject === "chinese" ? "zh_terms" : "en_terms";
    const row = db.prepare(`SELECT id FROM ${table} WHERE id = ?`).get(termId);
    if (!row) {
      throw new VocabStoreError(
        404,
        "VOCAB_TERM_NOT_FOUND",
        "没有找到对应学科的词条"
      );
    }
    return row;
  }

  function requireSourceOccurrence(subject, occurrenceId, termId) {
    const table = subject === "chinese" ? "zh_occurrences" : "en_occurrences";
    const row = db
      .prepare(`SELECT id, term_id FROM ${table} WHERE id = ?`)
      .get(occurrenceId);
    if (!row || row.term_id !== termId) {
      throw new VocabStoreError(
        404,
        "VOCAB_OCCURRENCE_NOT_FOUND",
        "没有找到对应学科的词条出现位置"
      );
    }
    return row;
  }

  function upsertZhOccurrence({
    termId,
    textbookId,
    unitId,
    lessonId = null,
    listType,
    pinyinInBook = "",
    position = 0
  }) {
    const existing = db
      .prepare(
        `SELECT id FROM zh_occurrences
         WHERE term_id = ? AND textbook_id = ? AND unit_id = ?
           AND lesson_id IS ? AND list_type = ?`
      )
      .get(termId, textbookId, unitId, lessonId, listType);
    const timestamp = nowIso();
    if (existing) {
      db.prepare(
        `UPDATE zh_occurrences
         SET lesson_id = ?, pinyin_in_book = ?, position = ?, updated_at = ?
         WHERE id = ?`
      ).run(lessonId, pinyinInBook, position, timestamp, existing.id);
      return Number(existing.id);
    }
    return Number(
      db.prepare(
        `INSERT INTO zh_occurrences
         (term_id, textbook_id, unit_id, lesson_id, list_type, pinyin_in_book,
          position, review_status, source_key, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'unreviewed', '', ?, ?)`
      ).run(
        termId,
        textbookId,
        unitId,
        lessonId,
        listType,
        pinyinInBook,
        position,
        timestamp,
        timestamp
      ).lastInsertRowid
    );
  }

  function upsertEnOccurrence({
    termId,
    textbookId = null,
    unitId = null,
    lessonId = null,
    wordbookId = null,
    listType,
    position = 0,
    meaning,
    phonetic,
    pos,
    exampleEn,
    exampleZh
  }) {
    const existing = wordbookId
      ? db
          .prepare(
            `SELECT id FROM en_occurrences
             WHERE term_id = ? AND wordbook_id = ?`
          )
          .get(termId, wordbookId)
      : db
          .prepare(
            `SELECT id FROM en_occurrences
             WHERE term_id = ? AND textbook_id = ? AND unit_id = ?
               AND lesson_id IS ? AND list_type = ?`
          )
          .get(termId, textbookId, unitId, lessonId, listType);
    const timestamp = nowIso();
    if (existing) {
      const updates = [];
      const params = [];
      if (!wordbookId) {
        updates.push("lesson_id = ?");
        params.push(lessonId);
      }
      updates.push("position = ?");
      params.push(position);
      const fields = [
        ["meaning_zh", meaning],
        ["phonetic_in_book", phonetic],
        ["pos_in_book", pos],
        ["example_en_in_book", exampleEn],
        ["example_zh_in_book", exampleZh]
      ];
      for (const [column, value] of fields) {
        if (value !== undefined) {
          updates.push(`${column} = ?`);
          params.push(value);
        }
      }
      db.prepare(
        `UPDATE en_occurrences
         SET ${updates.join(", ")}, updated_at = ?
         WHERE id = ?`
      ).run(...params, timestamp, existing.id);
      return Number(existing.id);
    }
    if (wordbookId) {
      return Number(
        db
          .prepare(
            `INSERT INTO en_occurrences
             (term_id, wordbook_id, list_type, position, meaning_zh,
              phonetic_in_book, pos_in_book, example_en_in_book,
              example_zh_in_book, review_status, source_key, created_at,
              updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'unreviewed', '', ?, ?)`
          )
          .run(
            termId,
            wordbookId,
            listType,
            position,
            meaning ?? "",
            phonetic ?? "",
            pos ?? "",
            exampleEn ?? "",
            exampleZh ?? "",
            timestamp,
            timestamp
          ).lastInsertRowid
      );
    }
    return Number(
      db
        .prepare(
          `INSERT INTO en_occurrences
           (term_id, textbook_id, unit_id, lesson_id, list_type, position,
            meaning_zh, phonetic_in_book, pos_in_book, example_en_in_book,
            example_zh_in_book, review_status, source_key, created_at,
            updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'unreviewed', '', ?, ?)`
        )
        .run(
          termId,
          textbookId,
          unitId,
          lessonId,
          listType,
          position,
          meaning ?? "",
          phonetic ?? "",
          pos ?? "",
          exampleEn ?? "",
          exampleZh ?? "",
          timestamp,
          timestamp
        ).lastInsertRowid
    );
  }

  function findEnOccurrence({
    termId,
    textbookId = null,
    unitId = null,
    lessonId = null,
    wordbookId = null,
    listType
  }) {
    if (wordbookId) {
      const row = db
        .prepare(
          `SELECT id FROM en_occurrences
           WHERE term_id = ? AND wordbook_id = ?`
        )
        .get(termId, wordbookId);
      return row ? Number(row.id) : null;
    }
    const row = db
      .prepare(
        `SELECT id FROM en_occurrences
         WHERE term_id = ? AND textbook_id = ? AND unit_id = ?
           AND lesson_id IS ? AND list_type = ?`
      )
      .get(termId, textbookId, unitId, lessonId, listType);
    return row ? Number(row.id) : null;
  }
  function requireTextbook(subject, textbookId) {
    const row = db
      .prepare(
        `SELECT id, subject, display_name AS name, grade, semester
         FROM textbooks WHERE id = ?`
      )
      .get(textbookId);
    if (!row || row.subject !== subject) {
      throw new VocabStoreError(
        404,
        "VOCAB_TEXTBOOK_NOT_FOUND",
        "没有找到这本英语教材"
      );
    }
    return row;
  }

  function requireWordbook(wordbookId) {
    const row = db
      .prepare("SELECT id, name FROM en_wordbooks WHERE id = ?")
      .get(wordbookId);
    if (!row) {
      throw new VocabStoreError(
        404,
        "VOCAB_WORDBOOK_NOT_FOUND",
        "没有找到这本英语词书"
      );
    }
    return {
      id: Number(row.id),
      name: row.name,
      kind: "wordbook",
      subject: "english",
      grade: null,
      semester: null
    };
  }

  function ensureTextbookUnit({ textbookId, title = "全书" }) {
    const first = db
      .prepare(
        `SELECT id, title AS name FROM textbook_units
         WHERE textbook_id = ? ORDER BY position, id LIMIT 1`
      )
      .get(textbookId);
    if (first) return { id: Number(first.id), name: first.name };
    const next = db
      .prepare(
        `SELECT COALESCE(MAX(unit_no), 0) AS unitNo,
                COALESCE(MAX(position), 0) AS position
         FROM textbook_units WHERE textbook_id = ?`
      )
      .get(textbookId);
    const timestamp = nowIso();
    const unitId = Number(
      db.prepare(
        `INSERT INTO textbook_units
         (textbook_id, unit_no, title, position, review_status, source_key,
          note, created_at, updated_at)
         VALUES (?, ?, ?, ?, 'unreviewed', ?, '', ?, ?)`
      ).run(
        textbookId,
        Number(next.unitNo) + 1,
        title,
        Number(next.position) + 1,
        `vocab-wordbook:unit:${randomUUID()}`,
        timestamp,
        timestamp
      ).lastInsertRowid
    );
    return { id: unitId, name: title };
  }

  function createWordbook({ name }) {
    const normalized = typeof name === "string" ? name.trim() : "";
    if (!normalized || normalized.length > 80) {
      throw new VocabStoreError(
        400,
        "VOCAB_WORDBOOK_NAME_INVALID",
        "词书名称必须是 1～80 个字符"
      );
    }
    const timestamp = nowIso();
    const id = Number(
      db
        .prepare(
          `INSERT INTO en_wordbooks (name, created_at, updated_at)
           VALUES (?, ?, ?)`
        )
        .run(normalized, timestamp, timestamp).lastInsertRowid
    );
    return {
      id,
      name: normalized,
      kind: "wordbook",
      subject: "english",
      grade: null,
      semester: null
    };
  }

  function updateWordbook({ wordbookId, name }) {
    requireWordbook(wordbookId);
    const normalized = typeof name === "string" ? name.trim() : "";
    if (!normalized || normalized.length > 80) {
      throw new VocabStoreError(
        400,
        "VOCAB_WORDBOOK_NAME_INVALID",
        "词书名称必须是 1～80 个字符"
      );
    }
    db.prepare(
      "UPDATE en_wordbooks SET name = ?, updated_at = ? WHERE id = ?"
    ).run(normalized, nowIso(), wordbookId);
    return requireWordbook(wordbookId);
  }

  function deleteWordbook(wordbookId) {
    requireWordbook(wordbookId);
    const linkedItems = db
      .prepare(
        `SELECT i.id, i.term_id, i.source_occurrence_id
         FROM vocab_items i
         JOIN en_occurrences o ON o.id = i.source_occurrence_id
         WHERE i.subject = 'english' AND o.wordbook_id = ?`
      )
      .all(wordbookId);
    const replacementForTerm = db.prepare(
      `SELECT id FROM en_occurrences
       WHERE term_id = ? AND id != ?
       ORDER BY CASE WHEN wordbook_id IS NULL THEN 0 ELSE 1 END,
                textbook_id, unit_id, position, id
       LIMIT 1`
    );
    const moveItem = db.prepare(
      `UPDATE vocab_items
       SET source_occurrence_id = ?, updated_at = ?
       WHERE id = ?`
    );
    const removeItem = db.prepare("DELETE FROM vocab_items WHERE id = ?");
    const selectedStudents = db.prepare(
      `SELECT student_id FROM vocab_settings
       WHERE english_source_type = 'wordbook'
         AND english_wordbook_id = ?`
    );
    const clearSettingsForStudent = db.prepare(
      `UPDATE vocab_settings
       SET english_source_type = 'textbook', english_textbook_id = NULL,
           english_wordbook_id = NULL, updated_at = ?
       WHERE student_id = ? AND english_source_type = 'wordbook'
         AND english_wordbook_id = ?`
    );
    const removePlans = db.prepare(
      `DELETE FROM vocab_training_plans
       WHERE source_type = 'wordbook' AND source_id = ?`
    );

    db.exec("BEGIN IMMEDIATE");
    try {
      const timestamp = nowIso();
      for (const item of linkedItems) {
        const replacement = replacementForTerm.get(
          item.term_id,
          item.source_occurrence_id
        );
        if (replacement) {
          moveItem.run(replacement.id, timestamp, item.id);
        } else {
          removeItem.run(item.id);
        }
      }
      for (const row of selectedStudents.all(wordbookId)) {
        clearSettingsForStudent.run(timestamp, row.student_id, wordbookId);
      }
      removePlans.run(wordbookId);
      db.prepare("DELETE FROM en_wordbooks WHERE id = ?").run(wordbookId);
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
    return { deleted: true, wordbookId };
  }
  function createItem({
    studentId,
    subject,
    termId,
    sourceOccurrenceId = null,
    dueAt = null,
    now = new Date()
  }) {
    const due = dueAt || scheduleNewItem({ now }).dueAt;
    const timestamp = nowIso();
    const result = db
      .prepare(
        `INSERT INTO vocab_items
         (student_id, subject, term_id, interval_index, due_at, status,
          consecutive_correct, lapses, source_occurrence_id, created_at, updated_at)
         VALUES (?, ?, ?, 0, ?, 'active', 0, 0, ?, ?, ?)
         ON CONFLICT(student_id, subject, term_id) DO NOTHING`
      )
      .run(studentId, subject, termId, due, sourceOccurrenceId, timestamp, timestamp);
    if (Number(result.changes) === 0) {
      const existing = db
        .prepare(
          `SELECT id FROM vocab_items
           WHERE student_id = ? AND subject = ? AND term_id = ?`
        )
        .get(studentId, subject, termId);
      return { item: mapItem(requireItem(studentId, existing.id)), created: false };
    }
    return {
      item: mapItem(requireItem(studentId, Number(result.lastInsertRowid))),
      created: true
    };
  }

  function updateItem({ studentId, itemId, status, dueAt, now = new Date() }) {
    const row = requireItem(studentId, itemId);
    const nextStatus = status ?? row.status;
    let nextDue;
    let nextInterval = row.interval_index;
    let nextConsecutive = row.consecutive_correct;
    if (nextStatus === "mastered") {
      nextDue = null;
    } else if (nextStatus === "unknown") {
      nextDue = row.due_at;
    } else if (row.status !== "active") {
      nextInterval = 0;
      nextConsecutive = 0;
      nextDue =
        dueAt === undefined
          ? row.due_at || scheduleNewItem({ now }).dueAt
          : dueAt;
    } else {
      nextDue = dueAt === undefined ? row.due_at : dueAt;
      if (!nextDue) nextDue = scheduleNewItem({ now }).dueAt;
    }
    db.prepare(
      `UPDATE vocab_items
       SET status = ?, due_at = ?, interval_index = ?, consecutive_correct = ?,
           updated_at = ?
       WHERE id = ?`
    ).run(nextStatus, nextDue, nextInterval, nextConsecutive, nowIso(), itemId);
    return mapItem(requireItem(studentId, itemId));
  }

  function deleteItem(studentId, itemId) {
    requireItem(studentId, itemId);
    db.prepare("DELETE FROM vocab_items WHERE id = ?").run(itemId);
    return true;
  }

  function dueItemRows(studentId, todayKey, subject = null) {
    const subjectClause = subject ? "AND i.subject = ?" : "";
    const params = subject
      ? [studentId, todayKey, subject]
      : [studentId, todayKey];
    const items = db
      .prepare(
        `${ITEM_SELECT}
         WHERE i.student_id = ? AND i.status = 'active'
           AND i.due_at IS NOT NULL AND i.due_at <= ?
           AND ${LEARNED_ITEM_SQL}
           ${subjectClause}
         ORDER BY i.due_at, i.id`
      )
      .all(...params)
      .map(mapItem);
    const trainingPlanBySubject = new Map();
    const hasTrainingPlan = (itemSubject) => {
      if (!trainingPlanBySubject.has(itemSubject)) {
        const source = resolveSubjectSource(studentId, itemSubject);
        const plan = source.id
          ? db
              .prepare(
                `SELECT 1 FROM vocab_training_plans
                 WHERE student_id = ? AND source_type = ? AND source_id = ?`
              )
              .get(studentId, source.type, source.id)
          : null;
        trainingPlanBySubject.set(itemSubject, Boolean(plan));
      }
      return trainingPlanBySubject.get(itemSubject);
    };
    if (subject) {
      const eligible = items.filter(
        (item) =>
          subject !== "english" ||
          !hasTrainingPlan(subject) ||
          Boolean(item.lastReviewedAt)
      );
      return filterByTextbook(studentId, subject, eligible);
    }
    const attributedBySubject = new Map();
    return items.filter((item) => {
      if (
        item.subject === "english" &&
        hasTrainingPlan("english") &&
        !item.lastReviewedAt
      ) {
        return false;
      }
      if (!attributedBySubject.has(item.subject)) {
        attributedBySubject.set(
          item.subject,
          attributedItemIds(studentId, item.subject)
        );
      }
      const attributed = attributedBySubject.get(item.subject);
      return !attributed || attributed.has(item.id);
    });
  }

  function reviewedTodayCount(studentId, todayKey, subject = null) {
    const bounds = localDayBounds(todayKey);
    const subjectClause = subject ? "AND i.subject = ?" : "";
    const params = subject
      ? [studentId, subject, bounds.start, bounds.end]
      : [studentId, bounds.start, bounds.end];
    const rows = db
      .prepare(
        `SELECT DISTINCT i.id, i.subject
         FROM vocab_review_events e
         JOIN vocab_items i ON i.id = e.item_id
         WHERE i.student_id = ?
           ${subjectClause}
           AND e.reviewed_at >= ? AND e.reviewed_at < ?`
      )
      .all(...params);
    const attributedBySubject = new Map();
    let count = 0;
    for (const row of rows) {
      if (!attributedBySubject.has(row.subject)) {
        attributedBySubject.set(
          row.subject,
          attributedItemIds(studentId, row.subject)
        );
      }
      const attributed = attributedBySubject.get(row.subject);
      if (!attributed || attributed.has(row.id)) count += 1;
    }
    return count;
  }

  function listReviewDays({ studentId, sinceDateKey }) {
    return db
      .prepare(
        `SELECT DISTINCT date(e.reviewed_at, '+8 hours') AS day
         FROM vocab_review_events e
         JOIN vocab_items i ON i.id = e.item_id
         WHERE i.student_id = ? AND date(e.reviewed_at, '+8 hours') >= ?
         ORDER BY day`
      )
      .all(studentId, sinceDateKey)
      .map((row) => row.day)
      .filter(Boolean);
  }

  function reviewPrompt(item, englishMode) {
    return resolveDictationPrompt({
      subject: item.subject,
      mode: item.subject === "english" ? englishMode : undefined,
      term:
        item.subject === "chinese"
          ? { pinyinPrimary: item.pinyin }
          : { term: item.term, meaningZh: item.meaning },
      occurrence:
        item.subject === "chinese"
          ? { pinyinInBook: item.occurrencePinyin }
          : undefined
    });
  }

  function reviewToday({ studentId, todayKey, englishMode, subject = null }) {
    const settings = getSettings(studentId);
    const due = dueItemRows(studentId, todayKey, subject);
    const queue = buildDailyReviewQueue({
      items: due,
      todayKey,
      dailyLimit: settings.dailyLimit
    });
    return {
      date: todayKey,
      dailyLimit: settings.dailyLimit,
      dueCount: queue.dueCount,
      deferredCount: queue.deferredCount,
      reviewedToday: reviewedTodayCount(studentId, todayKey, subject),
      items: queue.items.map((item) => ({
        itemId: item.id,
        subject: item.subject,
        prompt: reviewPrompt(item, englishMode || settings.englishMode).prompt,
        intervalIndex: item.intervalIndex,
        dueAt: item.dueAt
      }))
    };
  }

  function submitReviews({
    studentId,
    reviews,
    surface = "web",
    now = new Date()
  }) {
    const todayKey = toDateKey(now);
    const bounds = localDayBounds(todayKey);
    const ids = reviews.map((review) => review.itemId);
    const placeholders = ids.map(() => "?").join(", ");
    const owned = new Set(
      db
        .prepare(
          `SELECT id FROM vocab_items
           WHERE student_id = ? AND id IN (${placeholders})`
        )
        .all(studentId, ...ids)
        .map((row) => row.id)
    );
    const missing = ids.find((id) => !owned.has(id));
    if (missing !== undefined) {
      throw new VocabStoreError(
        404,
        "VOCAB_ITEM_NOT_FOUND",
        `没有找到字词条目 ${missing}`
      );
    }

    const selectTodayEvents = db.prepare(
      `SELECT result, interval_before FROM vocab_review_events
       WHERE item_id = ? AND reviewed_at >= ? AND reviewed_at < ?
       ORDER BY id`
    );
    const update = db.prepare(
      `UPDATE vocab_items
       SET interval_index = ?, due_at = ?, status = ?, consecutive_correct = ?,
           lapses = ?, last_reviewed_at = ?, updated_at = ?
       WHERE id = ?`
    );
    const insertEvent = db.prepare(
      `INSERT INTO vocab_review_events
       (item_id, result, surface, reviewed_at, interval_before, interval_after)
       VALUES (?, ?, ?, ?, ?, ?)`
    );

    db.exec("BEGIN IMMEDIATE");
    try {
      for (const review of reviews) {
        const row = requireItem(studentId, review.itemId);
        const todayEvents = selectTodayEvents.all(
          review.itemId,
          bounds.start,
          bounds.end
        );
        const baselineInterval =
          todayEvents.length > 0
            ? todayEvents[0].interval_before
            : row.interval_index;
        const earlierIncorrect = todayEvents.filter(
          (event) => event.result === "incorrect"
        ).length;
        const baselineLapses = Math.max(0, row.lapses - earlierIncorrect);
        const next = applyVocabReview({
          item: { intervalIndex: baselineInterval, lapses: baselineLapses },
          result: review.result,
          now
        });
        update.run(
          next.intervalIndex,
          next.dueAt,
          next.status,
          next.consecutiveCorrect,
          next.lapses,
          next.lastReviewedAt,
          nowIso(),
          review.itemId
        );
        insertEvent.run(
          review.itemId,
          review.result,
          review.surface || surface,
          next.lastReviewedAt,
          baselineInterval,
          next.intervalIndex
        );
      }
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }

    return {
      updated: reviews.map((review) => {
        const item = mapItem(requireItem(studentId, review.itemId));
        return {
          itemId: item.id,
          status: item.status,
          intervalIndex: item.intervalIndex,
          dueAt: item.dueAt
        };
      })
    };
  }

  function occurrenceRows({
    subject,
    unitId = null,
    lessonId = null,
    textbookId = null,
    wordbookId = null,
    occurrenceId = null,
    query = ""
  }) {
    const chinese = subject === "chinese";
    const table = chinese ? "zh_occurrences" : "en_occurrences";
    const terms = chinese ? "zh_terms" : "en_terms";
    const termColumns = chinese
      ? `z.word, z.kind, z.pinyin_primary, z.meaning,
         NULL AS phonetic, NULL AS pos, NULL AS meaning_zh,
         NULL AS example_en, NULL AS example_zh,
         NULL AS occurrence_meaning_zh, NULL AS occurrence_phonetic,
         NULL AS occurrence_pos, NULL AS occurrence_example_en,
         NULL AS occurrence_example_zh`
      : `e.term AS word, NULL AS kind, NULL AS pinyin_primary,
         NULL AS meaning, e.phonetic, e.pos, e.meaning_zh,
         e.example_en, e.example_zh,
         o.meaning_zh AS occurrence_meaning_zh,
         o.phonetic_in_book AS occurrence_phonetic,
         o.pos_in_book AS occurrence_pos,
         o.example_en_in_book AS occurrence_example_en,
         o.example_zh_in_book AS occurrence_example_zh`;
    const pinyinColumn = chinese
      ? "o.pinyin_in_book"
      : "'' AS pinyin_in_book";
    const joinKey = chinese ? "z.id = o.term_id" : "e.id = o.term_id";
    const filters = [];
    const params = [];
    if (occurrenceId) {
      filters.push("o.id = ?");
      params.push(occurrenceId);
    } else if (lessonId) {
      filters.push("o.lesson_id = ?");
      params.push(lessonId);
    } else if (unitId) {
      filters.push("o.unit_id = ?");
      params.push(unitId);
    } else if (!textbookId && !wordbookId) {
      return [];
    }
    if (textbookId) {
      filters.push("o.textbook_id = ?");
      params.push(textbookId);
    }
    if (wordbookId) {
      filters.push("o.wordbook_id = ?");
      params.push(wordbookId);
    }
    const normalizedQuery = String(query ?? "").trim().toLowerCase();
    if (normalizedQuery) {
      const pattern = `%${normalizedQuery}%`;
      if (chinese) {
        filters.push("(LOWER(z.word) LIKE ? OR LOWER(z.meaning) LIKE ?)");
      } else {
        filters.push(
          "(LOWER(e.term) LIKE ? OR LOWER(COALESCE(NULLIF(o.meaning_zh, ''), e.meaning_zh)) LIKE ?)"
        );
      }
      params.push(pattern, pattern);
    }
    return db
      .prepare(
        `SELECT o.id AS occurrence_id, o.term_id, o.textbook_id,
                ${chinese ? "NULL" : "o.wordbook_id"} AS wordbook_id,
                o.unit_id, o.lesson_id,
                o.list_type, o.position, ${pinyinColumn}, ${termColumns},
                u.title AS unit_name, u.position AS unit_position,
                l.title AS lesson_name, l.position AS lesson_position
         FROM ${table} o
         JOIN ${terms} ${chinese ? "z" : "e"} ON ${joinKey}
         LEFT JOIN textbook_units u ON u.id = o.unit_id
         LEFT JOIN textbook_lessons l ON l.id = o.lesson_id
         WHERE ${filters.join(" AND ")}
         ORDER BY u.position, o.unit_id, l.position, o.lesson_id,
                  o.position, o.id`
      )
      .all(...params);
  }

  function itemIdForTerm({ studentId, subject, termId, occurrenceId }) {
    const byOccurrence = db
      .prepare(
        `SELECT id FROM vocab_items
         WHERE student_id = ? AND subject = ? AND term_id = ?
           AND source_occurrence_id = ?
         ORDER BY id LIMIT 1`
      )
      .get(studentId, subject, termId, occurrenceId);
    if (byOccurrence) return byOccurrence.id;
    const byTerm = db
      .prepare(
        `SELECT id FROM vocab_items
         WHERE student_id = ? AND subject = ? AND term_id = ?
         ORDER BY id LIMIT 1`
      )
      .get(studentId, subject, termId);
    return byTerm ? byTerm.id : null;
  }

  function catalog({ studentId, subject }) {
    const source = resolveSubjectSource(studentId, subject);
    if (!source.id) return { textbooks: [], sourceType: null, sourceId: null };
    if (source.type === "wordbook") {
      return {
        sourceType: "wordbook",
        sourceId: source.id,
        textbooks: [
          {
            id: source.id,
            name: source.name,
            kind: "wordbook",
            grade: null,
            semester: null,
            units: []
          }
        ]
      };
    }
    const resolved = resolveTextbook(studentId, subject);
    const table = occurrenceTable(subject);
    const textbooks = resolved.textbooks.filter(
      (textbook) => textbook.id === source.textbookId
    );
    const units = db
      .prepare(
        `SELECT u.id, u.textbook_id, u.title AS name, u.position AS "order"
         FROM textbook_units u
         WHERE u.textbook_id = ?
           AND EXISTS (SELECT 1 FROM ${table} o WHERE o.unit_id = u.id)
         ORDER BY u.position, u.id`
      )
      .all(source.textbookId);
    const lessons = db
      .prepare(
        `SELECT l.id, l.unit_id, l.title AS name, l.lesson_no AS lessonNo
         FROM textbook_lessons l
         WHERE l.textbook_id = ?
           AND EXISTS (SELECT 1 FROM ${table} o WHERE o.lesson_id = l.id)
         ORDER BY l.position, l.id`
      )
      .all(source.textbookId);
    const lessonsByUnit = new Map();
    for (const lesson of lessons) {
      if (!lessonsByUnit.has(lesson.unit_id)) lessonsByUnit.set(lesson.unit_id, []);
      lessonsByUnit.get(lesson.unit_id).push({
        id: lesson.id,
        name: lesson.name,
        lessonNo: lesson.lessonNo
      });
    }
    const unitsByTextbook = new Map();
    for (const unit of units) {
      if (!unitsByTextbook.has(unit.textbook_id)) {
        unitsByTextbook.set(unit.textbook_id, []);
      }
      unitsByTextbook.get(unit.textbook_id).push({
        id: unit.id,
        name: unit.name,
        order: unit.order,
        lessons: lessonsByUnit.get(unit.id) || []
      });
    }
    return {
      sourceType: "textbook",
      sourceId: source.id,
      textbooks: textbooks.map((textbook) => ({
        id: textbook.id,
        name: textbook.name,
        kind: "textbook",
        grade: textbook.grade,
        semester: textbook.semester,
        units: unitsByTextbook.get(textbook.id) || []
      }))
    };
  }

  function mapOccurrence(row, studentId, subject) {
    const english = subject === "english";
    return {
      occurrenceId: row.occurrence_id,
      termId: row.term_id,
      word: row.word,
      pinyin:
        subject === "chinese"
          ? row.pinyin_in_book || row.pinyin_primary
          : "",
      phonetic: english
        ? row.occurrence_phonetic || row.phonetic || ""
        : "",
      pos: english ? row.occurrence_pos || row.pos || "" : null,
      meaning: english
        ? row.occurrence_meaning_zh || row.meaning_zh || ""
        : row.meaning,
      mainMeaning: english ? row.meaning_zh || "" : row.meaning || "",
      exampleEn: english
        ? row.occurrence_example_en || row.example_en || ""
        : "",
      exampleZh: english
        ? row.occurrence_example_zh || row.example_zh || ""
        : "",
      usesOccurrenceMeaning: english
        ? Boolean(row.occurrence_meaning_zh)
        : false,
      listType: row.list_type,
      position: row.position,
      unitId: row.unit_id,
      unitName: row.unit_name ?? null,
      lessonId: row.lesson_id,
      lessonName: row.lesson_name ?? null,
      itemId: itemIdForTerm({
        studentId,
        subject,
        termId: row.term_id,
        occurrenceId: row.occurrence_id
      })
    };
  }

  function listOccurrences({ studentId, subject, unitId = null, lessonId = null }) {
    const source = resolveSubjectSource(studentId, subject);
    const rows = occurrenceRows({
      subject,
      unitId,
      lessonId,
      textbookId: source.textbookId,
      wordbookId: source.wordbookId
    });
    return {
      items: rows.map((row) => mapOccurrence(row, studentId, subject))
    };
  }

  function listTextbookOccurrences({ studentId, textbookId }) {
    const book = db
      .prepare("SELECT id, subject FROM textbooks WHERE id = ?")
      .get(textbookId);
    if (!book || (book.subject !== "chinese" && book.subject !== "english")) {
      throw new VocabStoreError(
        404,
        "VOCAB_TEXTBOOK_NOT_FOUND",
        "没有找到这本字词教材"
      );
    }
    const rows = occurrenceRows({ subject: book.subject, textbookId });
    return {
      subject: book.subject,
      textbookId: book.id,
      items: rows.map((row) => mapOccurrence(row, studentId, book.subject))
    };
  }

  function listSourceOccurrencesPage({
    studentId,
    subject = null,
    textbookId = null,
    wordbookId = null,
    page = 1,
    pageSize = 20,
    query = ""
  }) {
    let resolvedSubject = subject;
    let bookName = null;
    let units = [];
    if (wordbookId) {
      const book = requireWordbook(wordbookId);
      resolvedSubject = "english";
      bookName = book.name;
    } else {
      const book = db
        .prepare(
          "SELECT id, subject, display_name AS name FROM textbooks WHERE id = ?"
        )
        .get(textbookId);
      if (
        !book ||
        (book.subject !== "chinese" && book.subject !== "english")
      ) {
        throw new VocabStoreError(
          404,
          "VOCAB_TEXTBOOK_NOT_FOUND",
          "没有找到这本字词教材"
        );
      }
      resolvedSubject = book.subject;
      bookName = book.name;
      units = db
        .prepare(
          `SELECT id, title AS name FROM textbook_units
           WHERE textbook_id = ? ORDER BY position, id`
        )
        .all(textbookId)
        .map((unit) => ({ id: Number(unit.id), name: unit.name }));
    }
    const rows = occurrenceRows({
      subject: resolvedSubject,
      textbookId,
      wordbookId,
      query
    });
    const total = rows.length;
    const offset = (page - 1) * pageSize;
    return {
      subject: resolvedSubject,
      textbookId: textbookId ?? null,
      wordbookId: wordbookId ?? null,
      bookName,
      page,
      pageSize,
      total,
      hasNext: offset + pageSize < total,
      units,
      items: rows
        .slice(offset, offset + pageSize)
        .map((row) => mapOccurrence(row, studentId, resolvedSubject))
    };
  }
  function requireOccurrenceRow(subject, occurrenceId) {
    const row = db
      .prepare(
        `SELECT id, term_id, textbook_id, unit_id, lesson_id, list_type
         FROM ${occurrenceTable(subject)} WHERE id = ?`
      )
      .get(occurrenceId);
    if (!row) {
      throw new VocabStoreError(
        404,
        "VOCAB_OCCURRENCE_NOT_FOUND",
        "没有找到对应学科的词条"
      );
    }
    return row;
  }

  function getOccurrence({ studentId, subject, occurrenceId }) {
    const rows = occurrenceRows({ subject, occurrenceId });
    const [row] = rows;
    if (!row) {
      throw new VocabStoreError(
        404,
        "VOCAB_OCCURRENCE_NOT_FOUND",
        "没有找到对应学科的词条"
      );
    }
    return mapOccurrence(row, studentId, subject);
  }

  function updateOccurrence({
    studentId,
    subject,
    occurrenceId,
    word,
    pinyin,
    phonetic,
    meaning,
    pos,
    exampleEn,
    exampleZh,
    listType,
    promoteMainMeaning = false
  }) {
    const chinese = subject === "chinese";
    if (chinese && promoteMainMeaning) {
      throw new VocabStoreError(
        400,
        "VOCAB_PROMOTE_UNSUPPORTED",
        "只有英语词条支持设为主释义"
      );
    }
    const occurrence = requireOccurrenceRow(subject, occurrenceId);
    const termTable = chinese ? "zh_terms" : "en_terms";
    const wordColumn = chinese ? "word" : "term";
    const termUpdates = [];
    const termParams = [];
    if (word !== undefined) {
      const clash = db
        .prepare(
          `SELECT id FROM ${termTable} WHERE ${wordColumn} = ? AND id != ?`
        )
        .get(word, occurrence.term_id);
      if (clash) {
        throw new VocabStoreError(
          400,
          "VOCAB_TERM_DUPLICATE",
          "该词条已存在"
        );
      }
      termUpdates.push(`${wordColumn} = ?`);
      termParams.push(word);
      if (chinese) {
        termUpdates.push("kind = ?");
        termParams.push([...word].length === 1 ? "char" : "word");
      }
    }
    if (chinese) {
      if (pinyin !== undefined) {
        termUpdates.push("pinyin_primary = ?");
        termParams.push(pinyin);
      }
      if (meaning !== undefined) {
        termUpdates.push("meaning = ?");
        termParams.push(meaning);
      }
    }
    const occurrenceUpdates = [];
    const occurrenceParams = [];
    if (chinese && pinyin !== undefined) {
      occurrenceUpdates.push("pinyin_in_book = ?");
      occurrenceParams.push(pinyin);
    }
    if (!chinese) {
      const fields = [
        ["phonetic_in_book", phonetic ?? pinyin],
        ["meaning_zh", meaning],
        ["pos_in_book", pos],
        ["example_en_in_book", exampleEn],
        ["example_zh_in_book", exampleZh]
      ];
      for (const [column, value] of fields) {
        if (value !== undefined) {
          occurrenceUpdates.push(`${column} = ?`);
          occurrenceParams.push(value);
        }
      }
    }
    if (listType !== undefined && listType !== occurrence.list_type) {
      const clash = db
        .prepare(
          `SELECT id FROM ${occurrenceTable(subject)}
           WHERE term_id = ? AND textbook_id = ? AND unit_id = ?
             AND lesson_id IS ? AND list_type = ? AND id != ?`
        )
        .get(
          occurrence.term_id,
          occurrence.textbook_id,
          occurrence.unit_id,
          occurrence.lesson_id,
          listType,
          occurrenceId
        );
      if (clash) {
        throw new VocabStoreError(
          400,
          "VOCAB_OCCURRENCE_DUPLICATE",
          "该类别下已有这个词条"
        );
      }
      occurrenceUpdates.push("list_type = ?");
      occurrenceParams.push(listType);
    }
    if (!chinese && promoteMainMeaning) {
      const current = db
        .prepare(
          `SELECT o.meaning_zh AS occurrence_meaning, e.meaning_zh AS main_meaning
           FROM en_occurrences o
           JOIN en_terms e ON e.id = o.term_id
           WHERE o.id = ?`
        )
        .get(occurrenceId);
      const nextMain =
        meaning !== undefined ? meaning : current?.occurrence_meaning || "";
      if (nextMain) {
        termUpdates.push("meaning_zh = ?");
        termParams.push(nextMain);
      }
    }
    const timestamp = nowIso();
    db.exec("BEGIN IMMEDIATE");
    try {
      if (termUpdates.length) {
        db.prepare(
          `UPDATE ${termTable} SET ${termUpdates.join(", ")}, updated_at = ?
           WHERE id = ?`
        ).run(...termParams, timestamp, occurrence.term_id);
      }
      if (occurrenceUpdates.length) {
        db.prepare(
          `UPDATE ${occurrenceTable(subject)}
           SET ${occurrenceUpdates.join(", ")}, updated_at = ? WHERE id = ?`
        ).run(...occurrenceParams, timestamp, occurrenceId);
      }
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
    return getOccurrence({ studentId, subject, occurrenceId });
  }

  function deleteOccurrence({ subject, occurrenceId }) {
    const occurrence = requireOccurrenceRow(subject, occurrenceId);
    const termTable = subject === "chinese" ? "zh_terms" : "en_terms";
    let removedItems = 0;
    db.exec("BEGIN IMMEDIATE");
    try {
      db.prepare(
        `DELETE FROM ${occurrenceTable(subject)} WHERE id = ?`
      ).run(occurrenceId);
      const remaining = db
        .prepare(
          `SELECT COUNT(*) AS total FROM ${occurrenceTable(subject)}
           WHERE term_id = ?`
        )
        .get(occurrence.term_id).total;
      if (Number(remaining) === 0) {
        removedItems = Number(
          db
            .prepare(
              "DELETE FROM vocab_items WHERE subject = ? AND term_id = ?"
            )
            .run(subject, occurrence.term_id).changes
        );
        db.prepare(`DELETE FROM ${termTable} WHERE id = ?`).run(
          occurrence.term_id
        );
      }
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
    return { deleted: true, removedItems };
  }

  function dictation({
    studentId,
    subject,
    mode,
    unitId = null,
    lessonId = null,
    scope = null,
    status = null,
    todayKey,
    englishMode
  }) {
    const settings = getSettings(studentId);
    const resolvedMode =
      subject === "chinese"
        ? "pinyin_to_hanzi"
        : mode || englishMode || settings.englishMode;
    const items = [];
    if (scope === "new") {
      if (subject !== "chinese" && subject !== "english") {
        throw new VocabStoreError(
          400,
          "VOCAB_TRAINING_SUBJECT_INVALID",
          "今日新词队列只支持语文或英语"
        );
      }
      const source = explicitSubjectSource(studentId, subject);
      if (!source?.id) {
        throw new VocabStoreError(
          400,
          "VOCAB_TEXTBOOK_REQUIRED",
          subject === "chinese"
            ? "家长尚未选择语文教材"
            : "家长尚未选择英语教材或词书"
        );
      }
      const plan = trainingPlanData({
        studentId,
        subject,
        textbookId: source.textbookId,
        wordbookId: source.wordbookId,
        todayKey
      });
      if (!plan.durationDays) {
        throw new VocabStoreError(
          400,
          "VOCAB_TRAINING_PLAN_REQUIRED",
          "请先设置这本教材的完成天数"
        );
      }
      for (const candidate of plan.todayItems) {
        const { row, location } = candidate;
        const item =
          candidate.item ||
          createItem({
            studentId,
            subject,
            termId: row.term_id,
            sourceOccurrenceId: row.occurrence_id
          }).item;
        const prompt = resolveDictationPrompt({
          subject,
          mode: resolvedMode,
          term:
            subject === "chinese"
              ? {
                  pinyinPrimary: row.pinyin_primary,
                  word: row.word
                }
              : {
                  term: row.word,
                  meaningZh: row.occurrence_meaning_zh || row.meaning_zh
                },
          occurrence:
            subject === "chinese"
              ? { pinyinInBook: row.pinyin_in_book }
              : undefined
        });
        items.push({
          itemId: item.id,
          termId: item.termId,
          occurrenceId: location.occurrenceId,
          unitId: location.unitId,
          lessonId: location.lessonId,
          listType: location.listType,
          intervalIndex: item.intervalIndex,
          dueAt: item.dueAt,
          prompt: prompt.prompt,
          answer: row.word,
          detail:
            subject === "chinese"
              ? row.pinyin_in_book || row.pinyin_primary || ""
              : row.occurrence_phonetic || row.phonetic || "",
          meaning:
            subject === "chinese"
              ? row.meaning || ""
              : row.occurrence_meaning_zh || row.meaning_zh || ""
        });
      }
      return { subject, mode: resolvedMode, items };
    }
    if (scope === "review") {
      const reviewStatus = status || "active";
      const reviewItems = listItems({
        studentId,
        subject,
        status: reviewStatus,
        scope: "textbook",
        learned: true
      });
      for (const item of reviewItems) {
        items.push({
          itemId: item.id,
          termId: item.termId,
          occurrenceId: item.sourceOccurrenceId ?? null,
          unitId: item.unitId,
          lessonId: item.lessonId,
          listType: item.listType,
          intervalIndex: item.intervalIndex,
          dueAt: item.dueAt,
          prompt: reviewPrompt(item, resolvedMode).prompt,
          answer: item.term || "",
          detail:
            subject === "chinese"
              ? item.occurrencePinyin || item.pinyin || ""
              : item.phonetic || "",
          meaning: item.meaning || ""
        });
      }
      return { subject, mode: resolvedMode, status: reviewStatus, items };
    }
    if (unitId || lessonId) {
      const source = resolveSubjectSource(studentId, subject);
      const rows = occurrenceRows({
        subject,
        unitId,
        lessonId,
        textbookId: source.textbookId,
        wordbookId: source.wordbookId
      });
      for (const row of rows) {
        const term =
          subject === "chinese"
            ? {
                pinyinPrimary: row.pinyin_primary,
                word: row.word
              }
            : {
                term: row.word,
                meaningZh: row.meaning_zh
              };
        const prompt = resolveDictationPrompt({
          subject,
          mode: resolvedMode,
          term,
          occurrence:
            subject === "chinese"
              ? { pinyinInBook: row.pinyin_in_book }
              : undefined
        });
        items.push({
          itemId: itemIdForTerm({
            studentId,
            subject,
            termId: row.term_id,
            occurrenceId: row.occurrence_id
          }),
          occurrenceId: row.occurrence_id,
          termId: row.term_id,
          unitId: row.unit_id,
          lessonId: row.lesson_id,
          listType: row.list_type,
          position: row.position,
          prompt: prompt.prompt
        });
      }
      return { subject, mode: resolvedMode, items };
    }

    const due = dueItemRows(studentId, todayKey, subject);
    const queue = buildDailyReviewQueue({
      items: due,
      todayKey,
      dailyLimit: settings.dailyLimit
    });
    for (const item of queue.items) {
      items.push({
        itemId: item.id,
        termId: item.termId,
        unitId: null,
        lessonId: null,
        intervalIndex: item.intervalIndex,
        dueAt: item.dueAt,
        prompt: reviewPrompt(item, resolvedMode).prompt,
        answer: item.term || "",
        detail:
          item.subject === "chinese"
            ? item.occurrencePinyin || item.pinyin || ""
            : item.phonetic || "",
        meaning: item.meaning || ""
      });
    }
    return { subject, mode: resolvedMode, items };
  }

  return {
    getSettings,
    updateSettings,
    getTrainingPlan,
    saveTrainingPlan,
    listTextbooks,
    listItems,
    getItem,
    findOrCreateZhTerm,
    findOrCreateEnTerm,
    findEnOccurrence,
    requireTextbook,
    ensureTextbookUnit,
    createWordbook,
    updateWordbook,
    deleteWordbook,
    requireWordbook,
    listSources,
    requireUnit,
    requireLesson,
    requireTerm,
    requireSourceOccurrence,
    upsertZhOccurrence,
    upsertEnOccurrence,
    createItem,
    updateItem,
    deleteItem,
    reviewToday,
    listReviewDays,
    submitReviews,
    catalog,
    listOccurrences,
    listTextbookOccurrences,
    listSourceOccurrencesPage,
    getOccurrence,
    updateOccurrence,
    deleteOccurrence,
    dictation
  };
}
