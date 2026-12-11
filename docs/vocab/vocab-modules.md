# 语文/英语模块重构：教材选择 + 学习新字词 + 复习已学

> 需求来源（2026-11-30，用户原话整理）：
> 1. 语文和英语的教材，在「系统配置-教材管理」里选择，其他地方只能使用所选教材。
> 2. 语文和英语分开，做成单独的模块。
> 3. 语文分「学习新字词」「复习已学字词」：
>    - 学习新字词：可选单元和课程，直接展示所选课程的字和词（分开）；选了课则上一课/下一课，没选课则上一单元/下一单元；记住上次选择；跨单元自动跳转并提示；到头禁用。
>    - 复习已学：分未掌握/已掌握，可查看全部字词（按单元/课分类、字词分开）；开始复习进入听写模式，不限数量、可随时提交。
> 4. 英语模块改为「单词训练营」：选择词书并设置完成天数，系统推荐计划并动态分配每日新词；到期听写与复习继续使用现有间隔排期。
>
> 本文档为实现契约。开发严格按本文档执行，不超出范围。

## 0. 现状与目标

- 现状：字词园地（`view=garden`）内以学科 tab 同时承载语文/英语；册/单元/课选择只存内存；教材目录 `GET /api/vocab/catalog?subject=` 返回该学科全部教材；今日听写按艾宾浩斯到期队列 + 每日上限；掌握状态 active/mastered。
- 目标：单科单模块（语文、英语各自独立入口）；教材在系统配置统一选择，全站字词读写只看所选教材；语文保留「学习新字词」「复习已学字词」，英语以「单词训练营」按词书安排每日新词和到期复习。

## 1. 教材选择（系统配置-教材管理）

### 1.1 存储（migration 18）

`vocab_settings` 增加两列（可空）：

- `chinese_textbook_id INTEGER REFERENCES textbooks(id) ON DELETE SET NULL`
- `english_textbook_id INTEGER REFERENCES textbooks(id) ON DELETE SET NULL`

schema 版本升为 18；`test/migrations.test.js` 同步更新。不新增表。

### 1.2 生效规则

- 生效教材 = 该学科设置值；未设置或设置失效（教材被删/无词）时，回退为该学科**第一本有词的教材**（按 grade、semester、id 升序），不写库。
- 写入校验：教材必须存在、`subject` 匹配、至少有一条 occurrence；否则 400。
- 只允许选本学科教材；数学教材选择沿用现有 curriculum 切换，不受影响。

### 1.3 接口

- `GET /api/vocab/textbooks?subject=chinese|english`（新）
  - 返回 `{ currentTextbookId, isDefault, textbooks:[{ id, name, grade, semester }] }`；列表=该学科有词的教材；`currentTextbookId` 为生效值；无任何教材时 `currentTextbookId=null`。
- `GET /api/vocab/settings` 返回增加 `textbooks: { chinese: id|null, english: id|null }`（显式设置值，非生效值）。
- `PUT /api/vocab/settings` 接受可选 `chineseTextbookId`、`englishTextbookId`（整数或 `null` 清除），与现有 `dailyLimit`/`englishMode` 同校验风格；至少提供一个字段。
- OpenAPI 同步。

### 1.4 过滤范围（“其他地方只能使用所选教材”）

以下读取路径全部按所选教材过滤（subject 由上下文决定）：

- `catalog(subject)`：只返回生效教材及其有词单元/课。
- `occurrences`（单元/课词表；字词库页以 `textbookId` 查询整册，返回按单元→课排序并带 unitName/lessonName；`textbookId` 与 `unitId/lessonId` 同时传时以 `textbookId` 为准；非语文/英语教材 404）、`dictation`（今日队列与单元/课分支）。
- `review/today` 计数与队列；`items` 列表（模块与复习页传 `scope=textbook`，见 §4.1）。
- 首页 `/api/home/summary` 两科任务计数（经 reviewToday 自动生效）。
- 墨水屏字词帧与 `/api/eink/bundle` 两科清单（经 store 自动生效；帧格式与接口契约不变）。
- 字词库管理页按科目独立进入，默认选中该科生效教材，可切换该科任意教材查看该教材全册字词。

**item 归属判定**（用于复习/听写/计数）：满足任一即归属所选教材——
1. `vocab_items.source_occurrence_id` 指向的 occurrence 属于该教材；
2. 否则该 item 的 term 在该教材存在 occurrence。

归属 item 的单元/课定位：优先 source occurrence；否则取 term 在该教材中 position 最小的一条 occurrence。两条都不满足的 item 不进入上述任何列表/计数（历史脏数据容忍，不删除）。

## 2. 模块拆分（导航与路由）

- 侧栏移除「字词园地」，新增「语文」「英语」两个独立入口（view：`chinese`、`english`，hash `#chinese`/`#english`）。
- 两个模块共用实现、按 subject 参数化，但视觉与路由完全独立；模块内不再有学科 tab。
- 每个模块顶部为两个页签：**学习新字词**（缺省）/ **复习已学字词**。
- 英语入口显示为「单词训练营」，可在模块顶部切换词书；词书选择同步保存到 `vocab_settings.english_textbook_id`。
- 切换英语词书后弹出完成天数设置；每本词书单独保存开始日期与计划天数。推荐天数按「尚未复习的新词数 ÷ 每日复习上限」向上取整，每日新词数按「尚未复习的新词数 ÷ 剩余天数」向上取整并按词书顺序分配。
- 英语新词包含尚未建立复习记录的词条，以及尚未完成首次听写的词条。新词听写时按需创建复习条目；提交的听写结果进入现有间隔复习。当天到期复习沿用每日上限，不与新词数共用截断。
- 首页任务卡：语文卡 → 语文模块、英语卡 → 英语模块；`due>0` 时沿用现行为直接进入该科今日听写，`due=0` 时进入对应模块的「学习新字词」。
- 系统配置提供「语文字词」与「英语单词」两个独立管理入口（`#settings/vocab-chinese` / `#settings/vocab-english`），旧 `#settings/vocab-library` 兼容跳转到语文字词；两者共用同一面板但科目隔离（2026-11-30 按用户反馈调整）：
  - 入口卡片分别显示该科当前学习源（教材或独立词书）；子页只列出当前科目，不再把语文/英语混在一个下拉里。
  - 只需选教材/词书，不再选单元/课程：选中后展示全册词条，教材按单元→课顺序排列并显示单元·课·拼音/音标·释义；英语页下拉按「教材」「独立词书」分组，独立词书不显示内部「全书」单元，也不要求选择放入单元。选择按科目分别存 localStorage（`vocab-library:textbook:chinese` / `vocab-library:textbook:english`），旧键 `vocab-library:textbook` 仅作兼容读取。
  - 批量录入：语文与英语教材需选「放入单元」；英语独立词书直接导入，无需单元（2026-11-30 按用户反馈调整）。
- 复习设置（每日上限/英语听写方向）从字词库子页移到系统配置主页独立面板（2026-11-30 按用户反馈调整）。
- 字词库词条行操作（2026-11-30 按用户反馈调整）：不再提供「加入复习」，改为「修改」「删除」，均需二次确认（修改走编辑对话框并确认保存，删除弹确认框）。修改调用 `PATCH /api/vocab/occurrences/{id}`（word/pinyin 或 phonetic/meaning/listType；语文拼音同时更新主拼音）；删除调用 `DELETE /api/vocab/occurrences/{id}?subject=`，仅删本册挂载，词条在全部教材均无挂载时一并删除主词条与其复习条目。入册词条额外保留状态标签与「归档」。
- 今日听写（到期队列、每日上限、勾选批改、自动入册）语义不变，入口为首页任务卡。
- 原园地的独立「抄写」模式与模块内「今日复习」区块不再保留（判断点，见 §8）。

## 3. 学习新字词

### 3.1 选择与展示

- 选择器：单元下拉（生效教材全部有词单元）+ 课下拉（含「不选课（按单元）」缺省项）。
- 选了课：展示该课内容，按类型分区：
  - 语文：**字**（会认/会写合并）与 **词**（词语）两区；
  - 英语：**单词** 与 **短语** 两区。
  - 每区显示词数；每个词条显示词形、拼音（语文，课本注音优先、回退主拼音）/音标（英语，如有）、释义（英语）、朗读喇叭图标（复用现有 TTS）；词条紧凑平铺在白底列表内（2026-11-30 按用户反馈调整）。
- 没选课（单元模式）：直接展示该单元全部字词，分区与词条样式和课模式一致（2026-11-30 按用户反馈调整：原课次列表改为全单元字词平铺）；提供上一单元/下一单元。
- 记住上次选择：按学科存 localStorage（`vocab-module:chinese` / `vocab-module:english`，存 `{unitId, lessonId|null}`）；刷新/重进恢复；存值与生效教材不匹配时回退第一单元。

### 3.2 翻页与边界

- 课模式按钮：上一课 / 下一课；跨单元规则：
  - 下一课在单元末课 → 进入下一单元第一课，并显示提示条「已进入第 X 单元 · <单元名>」；
  - 上一课在单元首课 → 进入上一单元最后一课，同样提示；
  - 教材第一课禁用「上一课」，最后一课禁用「下一课」（disabled，不可点）。
- 单元模式按钮：上一单元 / 下一单元；第一/最后一单元对应禁用。
- 课模式同时提供「上一单元 / 下一单元」快捷跳转（跳至该单元第一课）。
- 无词单元/课不进入目录（catalog 已只返回有词项）。

## 4. 复习已学字词

### 4.1 列表

- 页签内分「未掌握」（status=active）与「已掌握」（status=mastered），显示各自数量。
- 点击分类后按 **单元 → 课** 分组，每组内再分 **字/词**（英语：单词/短语）展示词形、拼音/音标、释义；未归属（§1.4 规则）的 item 不展示。
- 数据：`GET /api/vocab/items?subject=&status=active|mastered&scope=textbook`。
  - `scope=textbook` 为新增可选参数（缺省保持旧行为），返回仅含归属生效教材的 items，并补充定位字段：`unitId/unitName/lessonId/lessonName/listType`（未定位时 null）；排序按单元 position、课 position、occurrence position。
  - 现有调用不传 scope 时行为不变（兼容）。

### 4.2 开始复习（听写模式）

- 入口：列表页「开始复习」按钮，按当前分类（未掌握/已掌握）生成听写队列。
- 队列：`GET /api/vocab/dictation?subject=&scope=review&status=active|mastered`（在现有 dictation 上新增参数）。
  - 返回该分类全部归属 item（**不受每日上限截断**），按 §4.1 顺序；字段含 itemId/termId/occurrenceId/unitId/lessonId/listType/prompt/answer/detail/meaning（与今日队列一致；英语方向按 english_mode/显式 mode）。
  - 空队列返回 `items: []`，前端提示「暂无可复习内容」并保持列表页。
- 交互：逐条提示 + 朗读；上一题/下一题可任意跳转（含最后一条）；**随时可提交**（未标记的词不提交）；批改沿用现有 ✓/✗ 与一键全对。
- 提交：沿用 `POST /api/vocab/reviews`；超过 200 条时前端分批（每批 ≤200）顺序提交。提交成功后刷新分类计数与分组列表；掌握状态按现有记忆法规则更新（答错降档、答满第五档 mastered，已掌握答错回到未掌握）。
- 复习不改变每日上限语义；今日到期的听写队列仍只由首页入口触发。

## 5. 兼容与非目标

- 不变：帧格式/墨水屏接口契约、数学 curriculum 切换、OCR、TTS 资源、每日上限、复习间隔 1/2/4/7/15、多学生隔离（仍单学生）。
- 不新增运行时依赖；不编造教材数据；不改导入脚本的默认行为。
- 旧 items 若无归属（判定见 §1.4）只从模块/复习/计数中隐藏，不删除数据。

## 6. 验收（必须逐条可验证）

1. 教材管理可选语文/英语教材并持久化；重进页面仍生效；非法选择（错学科/无词/不存在）400。
2. 切换教材后：模块目录、单元/课词表、今日队列计数、首页两科任务数、墨水屏字词帧与 bundle 同步变化，且只含所选教材内容。
3. 语文、英语为两个独立入口；各自只有「学习新字词/复习已学字词」两个页签，无学科 tab。
4. 学习新字词：选单元/课展示字/词分区；上一课/下一课跨单元提示与边界禁用正确；未选课时上一单元/下一单元；刷新后恢复上次选择。
5. 复习已学：未掌握/已掌握数量与分组正确（单元→课→字/词）；开始复习覆盖当前分类全部内容、无上限截断、可到最后一条、随时提交；提交后状态与计数即时更新。
6. 英语训练营可切换词书、保存每本词书完成天数；推荐天数按每日复习上限计算，今日新词按剩余新词/计划天数动态分配；听写完成后进入间隔复习。
7. 全量测试全绿（现 301 + 新增），OpenAPI 与文档同步。

## 7. 测试要点（至少覆盖）

- migration 18 与设置读写/校验；生效教材回退。
- 过滤：catalog/occurrences/dictation/reviewToday/items(scope)/eink vocab/bundle/首页计数按教材隔离；切换后变化。
- 归属：source occurrence 优先、term 回退、无归属排除。
- 复习 dictation scope=review：不受 daily_limit 截断、顺序正确、空队列。
- 前端纯函数（若抽出）：课/单元翻页跨边界与禁用、选择恢复、分组构建。
- 既有 301 个测试全绿（受影响的断言单列说明）。

## 8. 判断点（默认方案，已按此实现）

1. 教材选择持久化在 `vocab_settings` 两列（migration 18），未设置时回退第一本有词教材。
2. “记住上次选的单元和课程”用 localStorage（按学科、设备级），不上服务端。
3. 单元模式直接展示全单元字词（同课模式分区），不再提供课次列表；跨单元翻页提示用顶部提示条（3 秒自动消失）。
4. 复习听写的提交上限沿用 200 条/请求，前端分批。
5. 原独立「抄写」模式不再保留（学习新字词即卡片浏览+朗读）；如后续需要再单列需求。
6. 英语训练营与语文学习页不再完全同构；英语以词书计划安排新词，复习页仍按未掌握/已掌握查看。

## 9. 英语词书独立实体与当前词源（migration 27，2026-12-11）

### 9.1 数据契约

- 新增独立实体 `en_wordbooks(id, name, created_at, updated_at)`；词书只存名称，不绑定年级、学期、单元或课，也不写入 `textbooks`。
- `vocab_settings` 增加 `english_source_type`（`textbook | wordbook`，默认 `textbook`）与 `english_wordbook_id`；读取设置时返回 `englishSource: { type, id }`，语文仍只使用 `chinese_textbook_id`。
- `en_occurrences` 允许 `textbook_id/unit_id/lesson_id` 为空并新增 `wordbook_id`；CHECK 约束保证 occurrence 只能属于教材或词书之一：
  - 教材唯一键：`(term_id, textbook_id, unit_id, COALESCE(lesson_id, 0), list_type)`
  - 词书唯一键：`(term_id, wordbook_id)`
- 迁移 27 保持 occurrence 主键不变，因此 `vocab_items.source_occurrence_id` 仍有效；旧版 `source_key LIKE 'vocab-wordbook:%'` 的伪教材词书按原 ID 复制到 `en_wordbooks`，再把设置、训练计划和 occurrence 改挂到词书，最后删除旧教材单元/课文/教材行。
- `vocab_training_plans` 重建为 `(student_id, source_type, source_id, started_on, duration_days, ...)`，教材与词书计划使用统一学习源键。
- 主词条仍只有一个：`en_terms` 为主词条；教材和词书都是 occurrence 来源。
- 展示优先级：英语教材/词书内 occurrence 字段优先，空值回退主词条；不覆盖主释义，除非显式“设为主释义”。
- 新词首次导入时以该词书释义作为初始主释义；已有词再次导入只写 occurrence 释义，不覆盖主释义。

### 9.2 接口

- `GET /api/vocab/sources?subject=english|chinese`
  - 返回 `{ subject, sourceType, sourceId, sourceName, isDefault, textbooks, wordbooks }`；英语同时返回教材与词书，语文 `wordbooks` 为空。
- `POST /api/vocab/wordbooks`
  - body：`{ name, subject?: "english" }`；名称 1～80 字符，不接收年级/学期。
  - 返回：`{ id, name, kind:"wordbook", subject:"english", grade:null, semester:null }`；创建后自动设为当前学生的英语词源。
- `PATCH /api/vocab/wordbooks/{id}`
  - body：`{ name }`，只允许修改词书名称；不存在返回 `404`。
- `DELETE /api/vocab/wordbooks/{id}`
  - 必须携带 `X-Confirm-Delete: DELETE_VOCAB_WORDBOOK`。
  - 单事务清理训练计划与 occurrence；共享单词的学习条目改挂其他 occurrence，仅属于该词书的条目及复习事件删除；正在使用该词书的学生清除英语词源设置并回退到默认教材选择。
- `GET /api/vocab/textbooks?subject=`
  - 返回该科教材（不含词书）与当前语文教材编号；英语当前学习源请用 `sources`。
- `POST /api/vocab/wordbooks/{id}/import`
  - body：`{ text, listType? }`；词书导入不接收 `unitId`。
  - 支持 Markdown / TSV / CSV；表头：`单词`、`音标`、`中文含义`、`英文例句`、`例句中文`、`词性`。额外列忽略；`词性` 原文保存不拆分。
  - 按行部分成功：返回 `{ wordbookId, wordbookName, imported, skipped, failed, total, rows:[{ line, status, word, reason? }] }`，`line` 为原文件行号。
  - 同一词书重复单词不重复挂载；同一次导入中重复单词计入 `skipped`。
- `GET /api/vocab/occurrences?textbookId=|wordbookId=&page=&pageSize=&query=`
  - 默认 `page=1`、`pageSize=20`，上限 100；`query` 同时匹配单词与中文含义（英语优先本册/本词书释义）。
  - 返回在原有字段上增加 `page/pageSize/total/units`；词书无单元，`units` 为空数组。
- `PUT /api/vocab/settings`
  - 在原有字段上支持 `englishSourceType`（`textbook | wordbook`）与 `englishWordbookId`；响应增加 `englishSource: { type, id }`。
- `GET/PUT /api/vocab/training-plan`
  - 学习源用 `textbookId` 或 `wordbookId`；响应增加 `sourceType/sourceId/bookName/wordbookId`。
- `PATCH /api/vocab/occurrences/{id}`
  - 英语 `meaning/phonetic/pos/exampleEn/exampleZh` 默认只改本条 occurrence。
  - `promoteMainMeaning: true` 时才把本条释义写回主词条；不传或 false 不触碰主释义。

### 9.3 兼容与限制

- 语文字词、旧 `POST /api/vocab/items`、复习、掌握度、e-ink 接口行为不变。
- 旧词书数据由 migration 27 自动迁移：ID 不变，设置、计划、occurrence 与学习条目一并改挂；备份/恢复按普通 SQLite 数据库处理即可。
- 内置英语教材仍出现在英语单词页用于查看；教材单词请在词书中导入（界面会拒绝向教材导入并提示改用词书）。
- 本期只做单学生当前词源切换；不做多学生切换 UI、云端同步、自动音标/例句生成。
- 失败行通过 SQLite savepoint 回滚，不会留下半行词条或空壳 occurrence。
## 10. 英语单词训练营（migration 20）

- 训练营内选择英语教材或词书，选择同步写入现有英语教材设置；切换词书时弹出计划设置。
- 每本词书按学生保存 `started_on` 与 `duration_days`。推荐完成天数为 `ceil(未复习词条数 / dailyLimit)`，`dailyLimit` 继续控制每日到期复习队列。
- 每日新词数为 `ceil((当前未复习词条数 + 今日已完成首次听写数) / 剩余计划天数) - 今日已完成首次听写数`，词条按词书中的单元、课、词条顺序排列；同一词书重复单词按一个词计算。这样当天完成计划批次后，不会因刷新页面继续下发额外新词。
- “未复习新词”包括尚无复习条目的词，以及 `last_reviewed_at` 为空且状态为 active 的词。新词听写按需创建复习条目，已提交的结果沿用现有间隔排期；未提交的词保留在新词计划中。
- `GET /api/vocab/training-plan?textbookId=` 读取计划、今日新词及到期复习计数；`PUT /api/vocab/training-plan` 更新完成天数。`GET /api/vocab/dictation?subject=english&scope=new` 返回今日新词听写队列。

## 11. 新版学生端语文“字词训练营”（2026-12-01）

- 新版 `frontend/` 新增 `/chinese`；首页语文卡进入该页，数学和英语仍进入占位页。
- 页面只读取旧版 `vocab_settings.chinese_textbook_id` 和对应训练计划，不提供教材或计划编辑。
  未配置、教材失效、教材无词或未设置完成天数时，引导家长前往旧版
  `#settings/vocab-chinese`；旧版入口通过 `VITE_LEGACY_APP_URL` 配置，缺失时只显示文字提示。
- 训练计划接口 `GET/PUT /api/vocab/training-plan` 增加 `subject=chinese|english`，
  缺省仍为 English。计划仍保存在 `vocab_training_plans`，不新增迁移；调整同一教材天数时
  保留原 `started_on`。
- `GET /api/vocab/items` 的 `includeUnstarted/page/pageSize` 支持语文和英语，按显式教材
  返回整册唯一字词。未入册词 `itemId=null`；响应增加 `total/page/pageSize/hasNext`。
  不传这些新参数时保持旧 `{items,count}` 行为。
- `GET /api/vocab/dictation?scope=new` 支持语文：提示为课本拼音，答案为学生应写的汉字或词语。
  `scope=review` 返回当前分类完整队列，已有条目保持旧排序，再补当前教材中尚未建条目的词。
- 新版分页固定为手机 6 条、平板/桌面 10 条；总数和前后页由服务端分页结果提供，不截断或隐藏。
- API 基址由 `VITE_API_BASE_URL` 配置，默认同源 `/api`；Vite 开发代理通过
  `VITE_API_PROXY_TARGET` 配置。Service worker 只缓存静态应用外壳，不缓存 `/api/` 学习数据。
- 旧版“语文字词”子页增加完成天数表单，保存时携带显式语文教材编号；教材选择与每日上限沿用现有设置。
