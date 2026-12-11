import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {
  normalizeSettingsSubpage,
  parseSettingsRoute
} from "../public/settings-route.js";

const root = process.cwd();
const html = fs.readFileSync(path.join(root, "public/index.html"), "utf8");
const app = fs.readFileSync(path.join(root, "public/app.js"), "utf8");

function appSection(startMarker, endMarker) {
  const start = app.indexOf(startMarker);
  assert.notEqual(start, -1, `缺少 ${startMarker}`);
  const end = endMarker ? app.indexOf(endMarker, start) : app.length;
  assert.notEqual(end, -1, `缺少 ${endMarker}`);
  return app.slice(start, end);
}

test("系统配置路由将语文与英语字词拆成两个子页", () => {
  assert.equal(normalizeSettingsSubpage("vocab-chinese"), "vocab-chinese");
  assert.equal(normalizeSettingsSubpage("vocab-english"), "vocab-english");
  assert.equal(normalizeSettingsSubpage("vocab-library"), "vocab-chinese");
  assert.equal(
    parseSettingsRoute("#settings/vocab-english").subpage,
    "vocab-english"
  );
  assert.equal(
    parseSettingsRoute("#settings/vocab-chinese").subpage,
    "vocab-chinese"
  );
  assert.equal(parseSettingsRoute("#settings/vocab-library").subpage, "vocab-chinese");
  assert.deepEqual(parseSettingsRoute("#settings/vocab-english/extra"), {
    subpage: null,
    unknown: true
  });
});

test("系统配置索引提供语文字词与英语单词两个独立入口", () => {
  const settingsView = html.slice(
    html.indexOf('id="view-settings"'),
    html.indexOf('id="curriculum-dialog"')
  );
  assert.match(
    settingsView,
    /id="settings-entry-vocab-chinese-title">语文字词</
  );
  assert.match(
    settingsView,
    /href="#settings\/vocab-chinese"[\s\S]*?aria-label="管理语文字词"/
  );
  assert.match(settingsView, /id="settings-vocab-chinese-status"/);
  assert.match(
    settingsView,
    /id="settings-entry-vocab-english-title">英语单词</
  );
  assert.match(
    settingsView,
    /href="#settings\/vocab-english"[\s\S]*?aria-label="管理英语单词"/
  );
  assert.match(settingsView, /id="settings-vocab-english-status"/);
  assert.equal(settingsView.includes("settings-entry-vocab-title"), false);
});

test("字词库按科目加载教材、文案与本地存储键", () => {
  const library = appSection(
    "const VOCAB_LIBRARY_BOOK_KEY",
    "function renderVocabLibraryPasteUnits"
  );
  assert.match(library, /chinese:\s*\{[\s\S]*?title: "按教材查看字词"/);
  assert.match(library, /english:\s*\{[\s\S]*?title: "选择词书"/);
  assert.match(library, /`\$\{VOCAB_LIBRARY_BOOK_KEY\}:\$\{subject\}`/);
  assert.match(library, /localStorage\.getItem\(vocabLibraryBookKey\(subject\)\)/);
  assert.match(library, /book\.subject === lib\.subject/);
  assert.match(library, /document\.createElement\("optgroup"\)/);
  assert.match(library, /label: "教材"/);
  assert.match(library, /label: "独立词书"/);
  assert.match(library, /kind === "wordbook"/);
});

test("教材与词书使用前缀不同的存储键并各自解析", () => {
  const keys = appSection("function vocabBookKey", "function readVocabLibraryBook");
  assert.match(keys, /kind === "wordbook" \? "w" : "t"/);
  assert.match(keys, /prefix === "w" \? "wordbook" : "textbook"/);
});

test("独立词书不展示教材单元且表格导入不指定单元", () => {
  const units = appSection(
    "function renderVocabLibraryPasteUnits",
    "function renderVocabLibraryPagination"
  );
  assert.match(units, /vocabLibraryIsWordbook\(\)/);
  assert.match(units, /field\.hidden = isWordbook/);
  assert.match(units, /classList\.toggle\("is-wordbook", isWordbook\)/);
  assert.match(units, /select\.disabled = true/);

  const englishImport = appSection(
    'if (lib.subject === "english") {',
    'if (!lib.subject || !lib.pasteUnitId)'
  );
  assert.match(englishImport, /book\.kind !== "wordbook"/);
  assert.match(englishImport, /`\/api\/vocab\/wordbooks\/\$\{book\.id\}\/import`/);
  assert.match(englishImport, /body: JSON\.stringify\(\{ text \}\)/);
  assert.doesNotMatch(englishImport, /unitId/);

  const wordbookForm = appSection('const wordbookForm = $("#vocab-wordbook-form")');
  assert.match(wordbookForm, /api\("\/api\/vocab\/wordbooks"/);
  assert.match(wordbookForm, /body: JSON\.stringify\(\{ name \}\)/);
  assert.doesNotMatch(wordbookForm, /vocab-wordbook-grade/);
  assert.doesNotMatch(wordbookForm, /vocab-wordbook-semester/);
  assert.match(
    wordbookForm,
    /wordbookDialog\.showModal\(\)/
  );
  assert.match(
    wordbookForm,
    /#vocab-wordbook-cancel"\)\.addEventListener/
  );

  const toolbar = html.slice(
    html.indexOf('class="vocab-library-toolbar"'),
    html.indexOf('id="vocab-library-search"')
  );
  assert.match(toolbar, /id="vocab-wordbook-create"/);
  assert.match(toolbar, /id="vocab-library-set-source"/);
  assert.doesNotMatch(toolbar, /id="vocab-wordbook-name"/);
  assert.doesNotMatch(toolbar, /id="vocab-wordbook-grade"/);
  assert.doesNotMatch(toolbar, /id="vocab-wordbook-semester"/);

  const dialog = html.slice(
    html.indexOf('id="vocab-wordbook-dialog"'),
    html.indexOf('id="toast-region"')
  );
  assert.match(dialog, /id="vocab-wordbook-name"/);
  assert.doesNotMatch(dialog, /id="vocab-wordbook-grade"/);
  assert.doesNotMatch(dialog, /id="vocab-wordbook-semester"/);

  const editDialog = html.slice(
    html.indexOf('id="vocab-edit-dialog"'),
    html.indexOf('id="vocab-wordbook-dialog"')
  );
  assert.match(
    editDialog,
    /<textarea[\s\S]*class="vocab-edit-meaning"[\s\S]*id="vocab-edit-meaning"[\s\S]*rows="4"/
  );
  assert.doesNotMatch(editDialog, /<input id="vocab-edit-meaning"/);
});

test("英语词书使用三态选择并按计划天数实时估算每日新词", () => {
  assert.match(app, /\["unknown", "未知（待确认）"\]/);
  assert.match(app, /data-vocab-status/);
  assert.match(app, /renderVocabTrainingPlanEstimate/);
  assert.match(app, /每日约 \$\{Math\.ceil\(/);
  assert.match(
    app,
    /#vocab-training-days"\)\.addEventListener\("input"/
  );
  assert.doesNotMatch(app, /"归档"/);

  const trainingDialog = html.slice(
    html.indexOf('id="vocab-training-plan-dialog"'),
    html.indexOf('id="vocab-edit-dialog"')
  );
  assert.match(trainingDialog, /计划天数/);
  assert.match(trainingDialog, /class="vocab-training-days-row"/);
  assert.match(
    trainingDialog,
    /<output[\s\S]*id="vocab-training-plan-recommendation"[\s\S]*for="vocab-training-days"/
  );
  assert.doesNotMatch(trainingDialog, /vocab-training-plan-note/);
  assert.match(html, /id="vocab-paste-label">导入内容/);
  assert.match(html, /<h2 id="vocab-review-settings-title">听写设置<\/h2>/);
});

test("进入子页只请求并展示当前科目的教材或词源", () => {
  const show = appSection(
    "function showSettingsSubpage",
    "function applySettingsRoute"
  );
  assert.match(show, /normalized === "vocab-chinese"/);
  assert.match(show, /normalized === "vocab-english"/);
  assert.match(show, /state\.vocab\.library\.subject = vocabSubject/);
  assert.match(show, /renderVocabLibraryHeading\(vocabSubject\)/);

  const load = appSection(
    "async function loadVocabLibrary()",
    "async function loadVocabLibraryData"
  );
  assert.match(load, /\/api\/vocab\/sources\?subject=english/);
  assert.match(load, /\/api\/vocab\/textbooks\?subject=/);
  assert.match(load, /vocabBookKey\(/);
  assert.match(load, /writeVocabLibraryBook\(subject, lib\.textbookId\)/);
  assert.equal(load.includes("Promise.all"), false);
});

test("两个入口卡片分别展示各自当前教材或词源", () => {
  const cards = appSection(
    "function renderVocabLibraryCards",
    "async function loadVocabTextbookOptions"
  );
  assert.match(cards, /\["chinese", "settings-vocab-chinese-status"\]/);
  assert.match(cards, /\["english", "settings-vocab-english-status"\]/);
  assert.match(cards, /state\.vocab\.textbookOptions\?\.\[subject\]/);
  assert.match(cards, /options\.sourceType === "wordbook" \? "词书" : "教材"/);
  assert.match(cards, /options\.isDefault \? "（自动）"/);

  const options = appSection(
    "async function loadVocabTextbookOptions",
    "async function applyVocabLibrarySource"
  );
  assert.match(options, /\/api\/vocab\/textbooks\?subject=chinese/);
  assert.match(options, /\/api\/vocab\/sources\?subject=english/);

  const settingsLoad = appSection("async function loadSettings", "const textbookOptions");
  assert.match(settingsLoad, /\/api\/vocab\/sources\?subject=english/);
  assert.doesNotMatch(settingsLoad, /\/api\/vocab\/textbooks\?subject=english/);
});

test("设为当前词源按教材或词书提交对应设置", () => {
  const apply = appSection(
    "async function applyVocabLibrarySource",
    "async function applyVocabTextbook"
  );
  assert.match(apply, /chineseTextbookId: book\.id/);
  assert.match(apply, /englishSourceType: "wordbook", englishWordbookId: book\.id/);
  assert.match(apply, /englishSourceType: "textbook", englishTextbookId: book\.id/);
});

test("旧版语文字词页可保存显式教材的训练完成天数", () => {
  const planPanel = html.slice(
    html.indexOf('id="settings-vocab-chinese-training"'),
    html.indexOf('aria-labelledby="vocab-library-title"')
  );
  assert.match(
    planPanel,
    /id="vocab-chinese-training-days"[\s\S]*?min="1"[\s\S]*?max="3650"/
  );
  assert.match(planPanel, /保存语文训练计划/);

  const render = appSection(
    "function renderVocabChineseTraining",
    "async function loadSettings"
  );
  assert.match(render, /textbooks\?\.chinese/);
  assert.match(render, /尚未显式选择语文教材/);
  assert.match(render, /plan\?\.recommendedDays/);

  const submit = appSection(
    '$("#vocab-chinese-plan-form")',
    'document.addEventListener("click"'
  );
  assert.match(submit, /subject: "chinese"/);
  assert.match(submit, /method: "PUT"/);
  assert.match(submit, /textbookId/);
  assert.match(submit, /durationDays/);
});