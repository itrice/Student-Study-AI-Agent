import { ensureEinkFonts } from "./fonts.js";
import {
  EINK_FRAME_BYTES,
  EINK_HEIGHT,
  EINK_WIDTH,
  rasterizeSvg,
  svgDocument,
  textElement
} from "./render.js";
import {
  clean,
  measure,
  truncateWithEllipsis,
  wrapText
} from "./text-layout.js";

export const EINK_VOCAB_LAYOUT_VERSION = "eink-vocab-v2";

const HEADER = Object.freeze({ leftX: 24, rightX: 776, baseline: 42 });
const DIVIDER_Y = 64;
const TAG_BASELINE = 126;
const FOOTER_BASELINE = 464;
const FOOTER_TEXT_QUESTION = "写完后到网页或手机勾选";
const FOOTER_TEXT_ANSWER = "对照答案后，到网页或手机勾选";
const PROMPT_MAX_WIDTH = 640;
const PROMPT_SIZES = Object.freeze([72, 64, 56, 48, 40, 32, 28]);
const PROMPT_MAX_LINES = 3;
const PROMPT_MAX_HEIGHT = 270;
const PROMPT_CENTER_Y = 292;
const EMPTY_TITLE = "今天没有到期字词";
const EMPTY_HINT = "可到网页或手机查看今日字词计划";
const MISSING_PROMPT = "（该词条缺少提示内容）";
const MISSING_ANSWER = "（该词条缺少答案）";
const MISSING_PINYIN = "（该词条缺少拼音）";
const MISSING_MEANING = "（该词条缺少释义）";

const ANSWER_MAX_WIDTH = 672;
const ANSWER_SIZES = Object.freeze([72, 64, 56, 48, 40, 32, 28]);
const ANSWER_MAX_LINES = 2;
const ANSWER_LINE_FACTOR = 1.25;
const DETAIL_MAX_WIDTH = 672;
const DETAIL_SIZES = Object.freeze([28, 24, 22, 20]);
const DETAIL_MAX_LINES = 2;
const DETAIL_LINE_FACTOR = 1.3;
const ANSWER_DETAIL_GAP = 24;
const DETAIL_MEANING_GAP = 8;
const ANSWER_CONTENT_TOP = 148;
const ANSWER_CONTENT_CENTER_Y = 294;
const ANSWER_MAX_BLOCK_HEIGHT = 292;

const SUBJECT_LABELS = Object.freeze({ chinese: "语文", english: "英语" });
const MODE_LABELS = Object.freeze({
  pinyin_to_hanzi: "看拼音写汉字",
  zh_to_en: "看中文写英文",
  en_to_zh: "看英文写中文"
});

function wrapPrompt(text, maxWidth, fontSize) {
  const words = text.split(/\s+/u).filter(Boolean);
  if (words.length <= 1) return wrapText(text, maxWidth, fontSize);
  const lines = [];
  let line = "";
  for (const word of words) {
    const candidate = line ? `${line} ${word}` : word;
    if (!line || measure(candidate, fontSize) <= maxWidth) {
      line = candidate;
    } else {
      lines.push(line);
      line = word;
    }
  }
  if (line) lines.push(line);
  const wrapped = [];
  for (const value of lines) {
    wrapped.push(...wrapText(value, maxWidth, fontSize));
  }
  return wrapped;
}

function layoutPrompt(prompt) {
  const text = prompt || MISSING_PROMPT;
  for (const fontSize of PROMPT_SIZES) {
    const lineHeight = Math.round(fontSize * 1.4);
    const lines = wrapPrompt(text, PROMPT_MAX_WIDTH, fontSize);
    if (
      lines.length <= PROMPT_MAX_LINES &&
      lines.length * lineHeight <= PROMPT_MAX_HEIGHT
    ) {
      return { fontSize, lineHeight, lines };
    }
  }
  const fontSize = PROMPT_SIZES[PROMPT_SIZES.length - 1];
  return {
    fontSize,
    lineHeight: Math.round(fontSize * 1.4),
    lines: wrapPrompt(text, PROMPT_MAX_WIDTH, fontSize)
  };
}

function layoutDetail(text) {
  for (const fontSize of DETAIL_SIZES) {
    const lineHeight = Math.round(fontSize * DETAIL_LINE_FACTOR);
    const lines = wrapPrompt(text, DETAIL_MAX_WIDTH, fontSize);
    if (lines.length <= DETAIL_MAX_LINES) {
      return { fontSize, lineHeight, lines };
    }
  }
  const fontSize = DETAIL_SIZES[DETAIL_SIZES.length - 1];
  const lineHeight = Math.round(fontSize * DETAIL_LINE_FACTOR);
  const wrapped = wrapPrompt(text, DETAIL_MAX_WIDTH, fontSize);
  const lines = wrapped.slice(0, DETAIL_MAX_LINES);
  if (wrapped.length > DETAIL_MAX_LINES) {
    const joiner = /\s/u.test(text) ? " " : "";
    lines[DETAIL_MAX_LINES - 1] = truncateWithEllipsis(
      wrapped.slice(DETAIL_MAX_LINES - 1).join(joiner),
      DETAIL_MAX_WIDTH,
      fontSize
    );
  }
  return { fontSize, lineHeight, lines };
}

function answerBlocks(model) {
  const chinese = model.subject === "chinese";
  const answerText = clean(model.answer) || MISSING_ANSWER;
  const detailText = chinese
    ? clean(model.detail) || MISSING_PINYIN
    : clean(model.detail);
  const meaningText = chinese
    ? ""
    : clean(model.meaning) || MISSING_MEANING;

  const detailBlock = detailText
    ? { layout: layoutDetail(detailText), weight: 400 }
    : null;
  const meaningBlock = meaningText
    ? { layout: layoutDetail(meaningText), weight: 400 }
    : null;
  const auxHeight =
    (detailBlock
      ? ANSWER_DETAIL_GAP +
        detailBlock.layout.lines.length * detailBlock.layout.lineHeight
      : 0) +
    (meaningBlock
      ? DETAIL_MEANING_GAP +
        meaningBlock.layout.lines.length * meaningBlock.layout.lineHeight
      : 0);

  let answer = null;
  for (const fontSize of ANSWER_SIZES) {
    const lineHeight = Math.round(fontSize * ANSWER_LINE_FACTOR);
    const lines = wrapPrompt(answerText, ANSWER_MAX_WIDTH, fontSize);
    if (lines.length > ANSWER_MAX_LINES) continue;
    if (lines.length * lineHeight + auxHeight > ANSWER_MAX_BLOCK_HEIGHT) {
      continue;
    }
    answer = { layout: { fontSize, lineHeight, lines }, weight: 700 };
    break;
  }
  if (!answer) {
    const fontSize = ANSWER_SIZES[ANSWER_SIZES.length - 1];
    answer = {
      layout: {
        fontSize,
        lineHeight: Math.round(fontSize * ANSWER_LINE_FACTOR),
        lines: wrapPrompt(answerText, ANSWER_MAX_WIDTH, fontSize)
      },
      weight: 700
    };
  }

  return [
    { ...answer, gapAfter: detailBlock || meaningBlock ? ANSWER_DETAIL_GAP : 0 },
    detailBlock ? { ...detailBlock, gapAfter: meaningBlock ? DETAIL_MEANING_GAP : 0 } : null,
    meaningBlock ? { ...meaningBlock, gapAfter: 0 } : null
  ].filter(Boolean);
}

function pushAnswerBlocks(elements, model) {
  const blocks = answerBlocks(model);
  const heightOf = (block) =>
    block.layout.lines.length * block.layout.lineHeight;
  const total = blocks.reduce(
    (sum, block) => sum + heightOf(block) + block.gapAfter,
    0
  );
  let top = Math.max(ANSWER_CONTENT_TOP, ANSWER_CONTENT_CENTER_Y - total / 2);
  for (const block of blocks) {
    const { fontSize, lineHeight, lines } = block.layout;
    const firstBaseline = top + fontSize * 0.92;
    lines.forEach((line, lineIndex) => {
      elements.push(
        textElement({
          x: EINK_WIDTH / 2,
          y: Math.round(firstBaseline + lineIndex * lineHeight),
          text: line,
          size: fontSize,
          weight: block.weight,
          anchor: "middle"
        })
      );
    });
    top += heightOf(block) + block.gapAfter;
  }
}

function tagText(subject, mode) {
  const subjectLabel = SUBJECT_LABELS[subject] || "";
  const modeLabel = MODE_LABELS[mode] || "";
  if (!subjectLabel || !modeLabel) return subjectLabel || modeLabel;
  return `${subjectLabel} · ${modeLabel}`;
}

export function buildVocabFrameSvg(model) {
  const { subject, mode, index, total, prompt, empty } = model;
  const view = model.view === "answer" ? "answer" : "question";
  const elements = [
    `<rect width="${EINK_WIDTH}" height="${EINK_HEIGHT}" fill="white"/>`,
    textElement({
      x: HEADER.leftX,
      y: HEADER.baseline,
      text: "字词听写",
      size: 26,
      weight: 700
    }),
    textElement({
      x: HEADER.rightX,
      y: HEADER.baseline,
      text: `${index}/${total}`,
      size: 24,
      anchor: "end"
    }),
    `<rect x="0" y="${DIVIDER_Y}" width="${EINK_WIDTH}" height="2" fill="black"/>`
  ];

  if (empty) {
    elements.push(
      textElement({
        x: EINK_WIDTH / 2,
        y: 252,
        text: EMPTY_TITLE,
        size: 44,
        weight: 700,
        anchor: "middle"
      }),
      textElement({
        x: EINK_WIDTH / 2,
        y: 310,
        text: EMPTY_HINT,
        size: 22,
        anchor: "middle"
      })
    );
    return svgDocument(elements);
  }

  const tag = tagText(subject, mode);
  if (tag) {
    elements.push(
      textElement({
        x: EINK_WIDTH / 2,
        y: TAG_BASELINE,
        text: tag,
        size: 24,
        anchor: "middle"
      })
    );
  }

  if (view === "answer") {
    pushAnswerBlocks(elements, model);
  } else {
    const { fontSize, lineHeight, lines } = layoutPrompt(prompt);
    const firstBaseline =
      PROMPT_CENTER_Y +
      fontSize * 0.35 -
      ((lines.length - 1) * lineHeight) / 2;
    for (const [lineIndex, line] of lines.entries()) {
      elements.push(
        textElement({
          x: EINK_WIDTH / 2,
          y: Math.round(firstBaseline + lineIndex * lineHeight),
          text: line,
          size: fontSize,
          weight: 700,
          anchor: "middle"
        })
      );
    }
  }

  elements.push(
    textElement({
      x: HEADER.leftX,
      y: FOOTER_BASELINE,
      text:
        view === "answer" ? FOOTER_TEXT_ANSWER : FOOTER_TEXT_QUESTION,
      size: 18
    })
  );
  return svgDocument(elements);
}

export async function renderEinkVocabFrame(model) {
  ensureEinkFonts();
  const rendered = await rasterizeSvg(buildVocabFrameSvg(model));
  if (rendered.frame.length !== EINK_FRAME_BYTES) {
    throw new Error("墨水屏帧长度错误");
  }
  return rendered;
}
