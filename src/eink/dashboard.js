import { createHash } from "node:crypto";
import { EINK_FONT_FAMILY } from "./fonts.js";
import {
  EINK_HEIGHT,
  EINK_SVG_SCALE,
  EINK_WIDTH,
  rasterizeSvg
} from "./render.js";
import { wrapText } from "./text-layout.js";

export const EINK_DASHBOARD_LAYOUT_VERSION = "eink-dashboard-v3";
export const EINK_QUOTE_VERSION = "eink-quotes-v2";

export const EINK_QUOTES = Object.freeze([
  Object.freeze({
    text: "学而时习之，不亦说乎？",
    source: "——《论语·学而》"
  }),
  Object.freeze({
    text: "温故而知新，可以为师矣。",
    source: "——《论语·为政》"
  }),
  Object.freeze({
    text: "学而不思则罔，思而不学则殆。",
    source: "——《论语·为政》"
  }),
  Object.freeze({
    text: "知之为知之，不知为不知，是知也。",
    source: "——《论语·为政》"
  }),
  Object.freeze({
    text: "敏而好学，不耻下问。",
    source: "——《论语·公冶长》"
  }),
  Object.freeze({
    text: "三人行，必有我师焉。",
    source: "——《论语·述而》"
  }),
  Object.freeze({
    text: "知之者不如好之者，好之者不如乐之者。",
    source: "——《论语·雍也》"
  }),
  Object.freeze({
    text: "千里之行，始于足下。",
    source: "——《老子·第六十四章》"
  }),
  Object.freeze({
    text: "锲而不舍，金石可镂。",
    source: "——《荀子·劝学》"
  }),
  Object.freeze({
    text: "博学之，审问之，慎思之，明辨之，笃行之。",
    source: "——《礼记·中庸》"
  })
]);

export const EINK_QUOTE_CATALOG_HASH = createHash("sha256")
  .update(JSON.stringify(EINK_QUOTES))
  .digest("hex")
  .slice(0, 12);

const WEEKDAYS = Object.freeze([
  "周日",
  "周一",
  "周二",
  "周三",
  "周四",
  "周五",
  "周六"
]);

const FONT_STACK =
  `${EINK_FONT_FAMILY}, Microsoft YaHei, Noto Sans CJK SC, sans-serif`;

function escapeXml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll("\"", "&quot;")
    .replaceAll("'", "&apos;");
}

function textElement({
  x,
  y,
  text,
  size,
  weight = 400,
  anchor = "start",
  className = ""
}) {
  const classAttribute = className ? ` class="${className}"` : "";
  return (
    `<text${classAttribute} x="${x}" y="${y}" font-size="${size}" ` +
    `font-weight="${weight}" text-anchor="${anchor}">` +
    `${escapeXml(text)}</text>`
  );
}

function svgDocument(elements) {
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" ` +
    `width="${EINK_WIDTH * EINK_SVG_SCALE}" ` +
    `height="${EINK_HEIGHT * EINK_SVG_SCALE}" ` +
    `viewBox="0 0 ${EINK_WIDTH} ${EINK_HEIGHT}" ` +
    `font-family="${escapeXml(FONT_STACK)}" fill="black">` +
    `${elements.join("")}</svg>`
  );
}

function dateParts(dateKey) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateKey);
  if (!match) throw new TypeError("无效看板日期");
  return {
    year: Number(match[1]),
    month: Number(match[2]),
    day: Number(match[3])
  };
}

export function formatDashboardDate(dateKey) {
  const { year, month, day } = dateParts(dateKey);
  const weekday = WEEKDAYS[
    new Date(Date.UTC(year, month - 1, day)).getUTCDay()
  ];
  return `${year}年${month}月${day}日  ${weekday}`;
}

export function selectDailyQuote(dateKey, quotes = EINK_QUOTES) {
  const digest = createHash("sha256")
    .update(`${EINK_QUOTE_VERSION}:${dateKey}`)
    .digest();
  return quotes[digest.readUInt32BE(0) % quotes.length];
}

export function buildDashboardCalendar(monthKey, calendarDays = []) {
  const match = /^(\d{4})-(\d{2})$/.exec(monthKey);
  if (!match) throw new TypeError("无效看板月份");
  const year = Number(match[1]);
  const month = Number(match[2]);
  const activityByDate = new Map(
    (Array.isArray(calendarDays) ? calendarDays : []).map((day) => [
      day.date,
      Boolean(day.hasActivity)
    ])
  );
  const firstWeekday = new Date(
    Date.UTC(year, month - 1, 1)
  ).getUTCDay();
  const leading = (firstWeekday + 6) % 7;
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const cells = Array.from({ length: leading }, (_, index) => ({
    blank: true,
    key: `blank-${index}`
  }));
  for (let day = 1; day <= daysInMonth; day += 1) {
    const date =
      `${year}-${String(month).padStart(2, "0")}-` +
      String(day).padStart(2, "0");
    cells.push({
      blank: false,
      date,
      day,
      hasActivity: activityByDate.get(date) === true
    });
  }
  while (cells.length < 42) {
    cells.push({ blank: true, key: `trailing-${cells.length}` });
  }
  return cells;
}

export function formatDueCount(value) {
  const count = Math.max(0, Math.trunc(Number(value) || 0));
  return count > 999 ? "999+" : String(count);
}

function calendarElements(monthKey, calendarDays, todayKey) {
  const match = /^(\d{4})-(\d{2})$/.exec(monthKey);
  const month = Number(match[2]);
  const grid = buildDashboardCalendar(monthKey, calendarDays);
  const left = 24;
  const leftWidth = 496;
  const cellWidth = leftWidth / 7;
  const gridTop = 142;
  const rowHeight = 32;
  const elements = [
    textElement({
      x: left,
      y: 100,
      text: `${month}月学习日历`,
      size: 22,
      weight: 700
    })
  ];
  for (const [index, label] of ["一", "二", "三", "四", "五", "六", "日"].entries()) {
    elements.push(
      textElement({
        x: left + cellWidth * (index + 0.5),
        y: 128,
        text: label,
        size: 16,
        weight: 700,
        anchor: "middle"
      })
    );
  }
  grid.forEach((cell, index) => {
    if (cell.blank) return;
    const column = index % 7;
    const row = Math.floor(index / 7);
    const cellX = left + column * cellWidth;
    const cellY = gridTop + row * rowHeight;
    const centerX = cellX + cellWidth / 2;
    if (cell.date === todayKey) {
      elements.push(
        `<rect x="${cellX + 5}" y="${cellY + 1}" width="${cellWidth - 10}" ` +
          `height="28" fill="none" stroke="black" stroke-width="2"/>`
      );
    }
    elements.push(
      textElement({
        x: centerX,
        y: cellY + 21,
        text: String(cell.day),
        size: 18,
        anchor: "middle"
      })
    );
    if (cell.hasActivity) {
      elements.push(
        `<path class="completion-check" d="` +
          `M ${cellX + cellWidth - 21} ${cellY + 22} ` +
          `L ${cellX + cellWidth - 17} ${cellY + 26} ` +
          `L ${cellX + cellWidth - 10} ${cellY + 16}" ` +
          `fill="none" stroke="black" stroke-width="2" ` +
          `stroke-linecap="square" stroke-linejoin="miter"/>`
      );
    }
  });
  return elements;
}

const REVIEW_SUBJECTS = Object.freeze([
  Object.freeze({ key: "chinese", label: "语文" }),
  Object.freeze({ key: "math", label: "数学" }),
  Object.freeze({ key: "english", label: "英语" })
]);

function dueElements(dueCounts, dueAvailable) {
  const elements = [
    `<rect x="544" y="76" width="232" height="278" ` +
      `fill="white" stroke="black" stroke-width="2"/>`,
    textElement({
      x: 660,
      y: 108,
      text: "今日复习",
      size: 22,
      weight: 700,
      anchor: "middle"
    }),
    `<rect x="560" y="124" width="200" height="1" fill="black"/>`
  ];
  if (!dueAvailable) {
    elements.push(
      textElement({
        x: 660,
        y: 224,
        text: "数据暂不可用",
        size: 24,
        weight: 700,
        anchor: "middle"
      })
    );
    return elements;
  }

  REVIEW_SUBJECTS.forEach(({ key, label }, index) => {
    const rowTop = 126 + index * 70;
    if (index > 0) {
      elements.push(
        `<rect x="560" y="${rowTop}" width="200" height="1" fill="black"/>`
      );
    }
    elements.push(
      textElement({
        x: 564,
        y: rowTop + 43,
        text: label,
        size: 22,
        weight: 700,
        className: "due-label"
      }),
      textElement({
        x: 760,
        y: rowTop + 45,
        text: formatDueCount(dueCounts?.[key]),
        size: 44,
        weight: 700,
        anchor: "end",
        className: `due-count due-count-${key}`
      })
    );
  });
  return elements;
}

function quoteElements(quote) {
  const normalized =
    typeof quote === "string"
      ? { text: quote, source: "" }
      : { text: String(quote?.text || ""), source: String(quote?.source || "") };
  const width = 752;
  let size = 22;
  let lines = wrapText(normalized.text, width, size);
  if (lines.length > 2) {
    size = 20;
    lines = wrapText(normalized.text, width, size);
  }
  if (lines.length > 2) {
    throw new RangeError("看板名言超过两行");
  }
  const lineStep = 28;
  const firstBaseline = lines.length > 1 ? 400 : 404;
  const elements = [
    `<rect x="24" y="362" width="752" height="2" fill="black"/>`,
    ...lines.map((line, index) =>
      textElement({
        x: 24,
        y: firstBaseline + index * lineStep,
        text: line,
        size,
        className: "quote-line"
      })
    )
  ];
  if (normalized.source) {
    elements.push(
      textElement({
        x: 776,
        y: lines.length > 1 ? 460 : 449,
        text: normalized.source,
        size: 20,
        anchor: "end",
        className: "quote-source"
      })
    );
  }
  return elements;
}

export function dashboardSvg(model) {
  return svgDocument([
    `<rect width="${EINK_WIDTH}" height="${EINK_HEIGHT}" fill="white"/>`,
    textElement({
      x: 24,
      y: 44,
      text: "学习看板",
      size: 28,
      weight: 700
    }),
    textElement({
      x: 776,
      y: 42,
      text: formatDashboardDate(model.dateKey),
      size: 20,
      anchor: "end"
    }),
    `<rect x="0" y="64" width="${EINK_WIDTH}" height="2" fill="black"/>`,
    ...calendarElements(
      model.monthKey,
      model.calendarDays,
      model.dateKey
    ),
    ...dueElements(model.dueCounts, model.dueAvailable),
    ...quoteElements(model.quote)
  ]);
}

export async function renderEinkDashboard(model) {
  const rendered = await rasterizeSvg(dashboardSvg(model));
  if (rendered.frame.length !== EINK_WIDTH / 8 * EINK_HEIGHT) {
    throw new Error("墨水屏看板帧长度错误");
  }
  return rendered;
}
