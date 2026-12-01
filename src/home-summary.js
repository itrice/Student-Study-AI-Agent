const DATE_KEY_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;

function parseDateKey(dateKey) {
  const match = DATE_KEY_PATTERN.exec(String(dateKey ?? "").trim());
  if (!match) throw new Error(`无效的日期：${dateKey}`);
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    throw new Error(`无效的日期：${dateKey}`);
  }
  return date;
}

export function shiftDateKey(dateKey, deltaDays) {
  const date = parseDateKey(dateKey);
  date.setUTCDate(date.getUTCDate() + deltaDays);
  return date.toISOString().slice(0, 10);
}

export function computeTotalDays({ activeDays }) {
  const active =
    activeDays instanceof Set ? activeDays : new Set(activeDays || []);
  return active.size;
}

export function buildWeek({ todayKey, mathDays, vocabDays }) {
  const math =
    mathDays instanceof Set ? mathDays : new Set(mathDays || []);
  const vocab =
    vocabDays instanceof Set ? vocabDays : new Set(vocabDays || []);
  const week = [];
  for (let offset = 6; offset >= 0; offset -= 1) {
    const date = shiftDateKey(todayKey, -offset);
    const mathActive = math.has(date);
    const vocabActive = vocab.has(date);
    week.push({
      date,
      active: mathActive || vocabActive,
      math: mathActive,
      vocab: vocabActive
    });
  }
  return week;
}

export function buildHomeSummary({
  todayKey,
  quote,
  tasks,
  mathDays,
  vocabDays
}) {
  const math = mathDays instanceof Set ? mathDays : new Set(mathDays || []);
  const vocab =
    vocabDays instanceof Set ? vocabDays : new Set(vocabDays || []);
  const activeDays = new Set([...math, ...vocab]);
  return {
    date: todayKey,
    quote,
    totalDays: computeTotalDays({ activeDays }),
    week: buildWeek({ todayKey, mathDays: math, vocabDays: vocab }),
    tasks
  };
}
