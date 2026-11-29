# 学生首页改版（今日学习 view=home）

> 服务语文/英语/数学三科。严格按本文档开发，不超出范围，不顺手重构其他模块。

## 1. 页面结构（从上到下）

### 1.1 欢迎区

改造现有 `.hero`（`index.html` 中 `#view-home` 顶部）。

- 左侧：按时间问候（早上好/下午好/晚上好）+ 主标题「今天，也把每一步走扎实。」+ 副标题「语文、英语、数学，完成今天的小任务，就能积累看得见的进步。」
- 右侧：每日一句卡片（quote）+「已连续学习 N 天」徽章。
- 移除原 hero 的两个行动按钮（顶栏已有「录入错题」）。
- 保留深色 hero 视觉风格与现有配色。

### 1.2 今日任务区（`id=home-tasks`，标题「今日任务」）

三张卡，顺序：语文、英语、数学。

- 语文卡：`今日到期 X 条 · 顺延 Y 条 · 已完成 N 条`；按钮：`X>0` 显示「开始听写」，否则显示「去字词园地」。
- 英语卡：同语文，统计取英语学科。
- 数学卡：`今日到期 X 道 · 已掌握 M / 共 T 道`；按钮：`X>0` 显示「开始复习」，否则显示「打开题库」。同时把原四项统计的 DOM（必须保留 id：`stat-due` / `stat-total` / `stat-mastered` / `stat-rate`）收进数学卡，避免重复展示。
- 三科均无到期时，任务区底部显示一条完成鼓励条：「今天的任务已经清空，给自己一点掌声。」

### 1.3 坚持的足迹区（`id=home-streak`，标题「坚持的足迹」）

- 大数字「连续 N 天」；鼓励文案分级：
  - 0 天：「今天开始，就是最好的开始」
  - 1–2 天：「连续 X 天，保持住」
  - 3–6 天：「连续 X 天，越来越稳」
  - ≥7 天：「连续 X 天，了不起！」
- 近 7 天打卡条（含今天，周一到周日顺序随真实日期），有学习记录（数学 attempts 或字词复习事件任一）则点亮，今天加高亮；每个点有 aria/sr-only 文本（如「周三 已学习」）。
- 今日鼓励语按完成任务数：
  - 0 项：「先完成一个小任务，今天就有收获。」
  - 1–2 项：「已经完成 X 项，再坚持一下。」
  - 3 项：「三科任务全部完成，今天很扎实！」
  - 任务完成定义：语文/英语 `reviewedToday>0` 或 `due=0`；数学 `due=0` 且今日有数学活动。

### 1.4 保留区块

其下保留现有「下一道」(`#priority-content`)、「薄弱知识点」(`#weakness-list`)、「最近录入」(`#recent-list`) 三个区块原样与渲染逻辑，放在任务/足迹之后。

## 2. 交互

- 语文/英语按钮：`due>0` 调用现有 `startVocabTodayDictation("chinese"|"english")` 直接进入该学科今日听写；`due=0` 先 `setVocabSubject(subject)` 再 `navigateTo("garden")`。
- 数学按钮：`due>0` `navigateTo("review")`；否则 `navigateTo("mistakes")`。
- 使用事件委托（如 `data-home-task`），不要内联 `onclick`；按钮必须可键盘操作。
- 每次进入首页（init、`navigateTo("home")`、hashchange 回 home、听写/复习结束后返回）刷新 `/api/home/summary`。

## 3. 后端 API（不新增表、不改 schema、不加依赖）

新增 `GET /api/home/summary`，返回：

```json
{
  "date": "YYYY-MM-DD",
  "quote": "每日一句",
  "streak": { "days": 3, "todayActive": true },
  "week": [
    { "date": "YYYY-MM-DD", "active": true, "math": true, "vocab": false }
  ],
  "tasks": {
    "chinese": { "due": 0, "deferred": 0, "reviewedToday": 0 },
    "english": { "due": 0, "deferred": 0, "reviewedToday": 0 },
    "math": { "due": 0, "total": 0, "mastered": 0 }
  }
}
```

`week` 共 7 项，含今天，日期升序。

实现要求：

- 日期用现有 `shanghaiDateKey()`；quote 复用 `src/eink/dashboard.js` 的 `selectDailyQuote(dateKey)`，不得改动 e-ink 行为。
- 语文/英语计数复用 `vocabStore.reviewToday({ studentId, todayKey, subject })` 的 `dueCount` / `deferredCount` / `reviewedToday`，不返回 `items`。
- 数学计数复用 `repository.getDashboard().stats` 的 `due` / `total` / `mastered`。
- 活动日期：数学取 attempts（`date(a.created_at,'+8 hours')`，按 `mistakes.student_id` 过滤）；字词取 `vocab_review_events`（`date(reviewed_at,'+8 hours')`，按 `vocab_items.student_id` 过滤）。各加一个最小查询方法（如 `database.listAttemptDays`、`vocabStore.listReviewDays`），参数化 SQL，回看窗口 400 天。
- streak 算法：若今天有活动，从今天往前连续计数；若今天无活动，从昨天往前连续计数（今天不计入）；无记录为 0。week 为含今天的近 7 天。
- 路由放在 `/api/dashboard` 附近；接口失败时前端静默降级（任务数字显示 `--`，不阻塞首页其他内容）。

## 4. 测试（必须新增）

沿用现有 `node:test` 风格，至少覆盖：

- streak 计算（今天有活动/今天无活动/断签/空数据/跨月）。
- week 恒为 7 项且含今天。
- `/api/home/summary` 字段完整（可走现有 HTTP 测试写法）。

现有 287 个测试必须全绿。

## 5. 验收

1. 三科任务数字与 API 一致；语文/英语 `due>0` 一键进入对应学科今日听写；无到期进入园地对应学科。
2. 数学 `due>0` 进复习，否则进题库；原「下一道/薄弱点/最近录入」无回归，四个 stat id 保留。
3. 打卡条/连续天数正确（含只有字词记录的日子、跨月、今天未学）。
4. 每日一句同一天不变、次日变化（Asia/Shanghai）。
5. 390px 无横向滚动，≤980px 单列；只用现有设计 token/组件，不新增图片或外部资源；中文文案。
6. 不编造数据、不引入新依赖、不改数据库 schema、不动 e-ink。

## 6. 实现判断点

实现中如遇文档未覆盖的细节，按最小改动、与现有模式一致的方式处理，并在完成报告中列出判断点。
