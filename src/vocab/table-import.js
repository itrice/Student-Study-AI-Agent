const ALIASES = {
  word: ["单词", "word", "英文", "英文单词"],
  phonetic: ["音标", "phonetic"],
  meaning: ["中文含义", "释义", "中文释义", "meaning"],
  exampleEn: ["英文例句", "例句", "example"],
  exampleZh: ["例句中文", "例句翻译", "例句释义"],
  pos: ["词性", "pos"]
};

function normalizeCell(value) {
  return String(value ?? "").trim();
}

function normalizeHeader(value) {
  return normalizeCell(value).replace(/[`*]/g, "").trim();
}

function splitDelimited(line, delimiter) {
  const cells = [];
  let current = "";
  let quoted = false;
  for (let index = 0; index < line.length; index += 1) {
    const char = line[index];
    if (quoted) {
      if (char === '"') {
        if (line[index + 1] === '"') {
          current += '"';
          index += 1;
        } else {
          quoted = false;
        }
      } else {
        current += char;
      }
      continue;
    }
    if (char === '"') {
      quoted = true;
    } else if (char === delimiter) {
      cells.push(current);
      current = "";
    } else {
      current += char;
    }
  }
  cells.push(current);
  return cells;
}

function splitMarkdownRow(line) {
  let body = normalizeCell(line);
  if (body.startsWith("|")) body = body.slice(1);
  if (body.endsWith("|")) body = body.slice(0, -1);
  return splitDelimited(body, "|");
}

function detectFormat(line) {
  if (line.includes("|")) return "markdown";
  if (line.includes("\t")) return "tsv";
  if (line.includes(",")) return "csv";
  return null;
}

function parseLine(line, format) {
  if (format === "markdown") return splitMarkdownRow(line);
  if (format === "tsv") return splitDelimited(line, "\t");
  return splitDelimited(line, ",");
}

function isMarkdownSeparator(line) {
  const value = normalizeCell(line);
  return value.includes("-") && /^[|:\-\s]+$/.test(value);
}

function columnIndexes(header, format) {
  const normalized = header.map(normalizeHeader);
  const indexes = {};
  for (const [field, aliases] of Object.entries(ALIASES)) {
    indexes[field] = normalized.findIndex((cell) =>
      aliases.includes(cell.toLowerCase?.() ?? cell)
    );
  }
  if (indexes.word < 0) {
    throw new Error(
      `表格缺少「单词」表头；当前表头：${header.join("、") || "（空）"}`
    );
  }
  return indexes;
}

function cellAt(cells, index) {
  return index >= 0 ? normalizeCell(cells[index]) : "";
}

export function parseVocabTable(text) {
  const source = String(text ?? "").replace(/^\uFEFF/, "");
  const lines = source.split(/\r?\n/).map((line, index) => ({
    line,
    lineNumber: index + 1
  }));
  const first = lines.find((entry) => entry.line.trim());
  if (!first) throw new Error("没有可导入的表格内容");
  const format = detectFormat(first.line);
  if (!format) {
    throw new Error("未识别表格格式，请使用 Markdown、TSV 或 CSV 并包含表头");
  }
  const header = parseLine(first.line, format);
  const indexes = columnIndexes(header, format);
  const rows = [];
  for (const entry of lines.slice(first.lineNumber)) {
    const raw = entry.line.trim();
    if (!raw) continue;
    if (format === "markdown" && isMarkdownSeparator(raw)) continue;
    const cells = parseLine(raw, format).map(normalizeCell);
    if (!cells.some(Boolean)) continue;
    rows.push({
      line: entry.lineNumber,
      word: cellAt(cells, indexes.word),
      phonetic: cellAt(cells, indexes.phonetic),
      meaning: cellAt(cells, indexes.meaning),
      exampleEn: cellAt(cells, indexes.exampleEn),
      exampleZh: cellAt(cells, indexes.exampleZh),
      pos: cellAt(cells, indexes.pos)
    });
  }
  return rows;
}
