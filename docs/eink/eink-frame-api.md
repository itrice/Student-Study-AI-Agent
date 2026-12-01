# 电子墨水屏帧接口实现说明

> 状态：已实现，自动化与画面自测完成，待真机联调验收
> 日期：2026-11-30（增补字词答案帧、今日学习包与 2× 超采样；
> 2026-11-28 增补字词听写提示帧；2026-11-26 按 PD-12 更新不适配口径）
> 范围：`GET /api/eink/queue`、`GET /api/eink/dashboard`、
> `GET /api/eink/bundle`、`GET /api/eink/page`、`GET /api/eink/preview`、
> `GET /api/eink/vocab/page`、`GET /api/eink/vocab/preview`

首页看板服务端接口与自动化测试已实现，真机版面验收仍按下列设计执行：
[电子墨水屏看板设计](./电子墨水屏看板设计.md)，不得将本文的题目页排版规则
直接套用到看板。

## 1. 接口行为

### 到期队列

```http
GET /api/eink/queue?limit=20
```

- `limit` 只接受 1～20 的十进制整数；缺省为 20。
- `count` 是排除不适配错题后的到期错题数，`items` 最多 `limit` 条。
- 不适配墨水屏单页（`eink_fit_status=unfit`）的错题不进入队列；
  `count` 与 `items` 的 `index` 均按过滤后的队列连续计算。
- 排序与现有复习队列一致：状态优先级、到期时间、编号。
- 只返回 `id`、`index`、`kp`、`hasPhoto`、`partCount`，不返回题干、答案、提示或附件 URL。
- `hasPhoto` 表示该题存在附件记录。附件文件实际损坏或缺失时，由页面接口回退文字页。
- 没有小问的旧题按 1 个小问返回。

### 学习看板

```http
GET /api/eink/dashboard
```

- 返回固定 48000 字节的 800×480 看板设备帧；响应头、强 `ETag`、`If-None-Match`
  304 和 `Cache-Control: no-transform` 与题目页一致。
- 内容仅包含 `Asia/Shanghai` 当前日期、当前月学习日历、全部到期题数量和本地励志语。
- 当前月至少提交一条错题作答记录时，在日期格右下角绘制 2px 矢量勾号；
  不以答对为条件，仅打开或开始复习但不提交作答不显示勾号。
- 到期数使用全部到期题，不受队列 `limit` 影响。
- 励志语从项目内固定列表按日期稳定选择，不联网、不调用模型。
- 数据读取失败时不伪造零值：看板保留日期和日历骨架，到期区显示“数据暂不可用”。
- 看板不提供 preview、待办、AI 语录、灰阶或其他扩展功能。

样帧证据见
[`eink-dashboard-sample-2026-11-30.png`](../reports/eink-dashboard-sample-2026-11-30.png)
、[`48000 字节设备帧`](../reports/eink-dashboard-sample-2026-11-30.bin)
及[`evidence.json`](../reports/eink-dashboard-sample-2026-11-30.json)。

### 设备帧

```http
GET /api/eink/page?id=19&mode=question
GET /api/eink/page?id=19&mode=answer
```

- 成功响应固定为 48000 字节：800×480、每行 100 字节、MSB 在左、0=黑、1=白。
- `Content-Type: application/octet-stream`、`Content-Length: 48000`。
- 返回强校验 `ETag: "<64 位 SHA-256>"`，`X-Etag` 与其完全相同。
- `Cache-Control: no-transform`，不设置 `Content-Encoding`。
- `If-None-Match` 命中时返回 304，无 body，不带 48000 的 `Content-Length`。
- 非法 `id`、`mode` 返回 400 JSON；错题不存在返回 404 JSON。
- 不适配单页的错题返回 409 JSON：
  `{"error":"不适配墨水屏单页","code":"EINK_UNFIT","reasons":[...]}`，
  不返回设备帧。`reasons` 取值见下文“排版口径”。
- 有附件但读取、解码或照片渲染失败时记录 `EINK_PHOTO_FALLBACK`，仍返回文字页和 48000 字节帧。

### PNG 预览

```http
GET /api/eink/preview?id=19&mode=question
```

- 返回 800×480 PNG，`Cache-Control: no-store`。
- 与同参数设备帧共用同一份渲染对象；PNG 是由完成二值化后的画布导出。
- 不适配单页时仍返回 800×480 PNG，但画面为“不适配墨水屏单页”提示图
  （含原因、错题编号和页面模式），并带 `X-Eink-Unfit: 1`；正常预览不返回该头。
- 无附件、附件损坏、参数错误和错题不存在的行为与 `page` 一致。

### 字词听写帧（提示 / 答案）

```http
GET /api/eink/vocab/page?subject=chinese&index=1
GET /api/eink/vocab/page?subject=chinese&index=1&view=answer
GET /api/eink/vocab/preview?subject=english&mode=zh_to_en&index=1&view=answer
```

- `subject` 必填，只能取 `chinese` / `english`；缺失或非法返回 400 JSON。
- `index` 从 1 开始，缺省 1；非法值或超出今日队列返回 400 JSON，
  `code=EINK_VOCAB_INDEX_OUT_OF_RANGE`。
- 英语 `mode` 可选，取 `zh_to_en` / `en_to_zh`；缺省跟随
  `vocab_settings.english_mode`。语文不接受 `mode`，传入即返回 400。
- `view` 可选，只能取 `question`（缺省）或 `answer`；其他值（含空串）返回 400。
- 数据源与网页“今日复习”一致：只取 `status=active` 且 `due_at<=今天` 的字词，
  按到期日、编号排序，并遵守 `daily_limit`；新词默认次日到期，未到期不进入帧。
  不新增排期逻辑；接口只读，不写数据库、不改变字词状态。
- 今日队列为空时返回 200 空队列帧（两种 `view` 相同），画面为
  “今天没有到期字词”；此时忽略 `index`。
- `question` 提示帧：语文取出现位置的课本拼音（缺省回退词条主拼音）；
  英语 `zh_to_en` 显示中文释义，`en_to_zh` 显示英文单词。词条缺少提示内容时
  显示“（该词条缺少提示内容）”。画面不出现任何答案。
- `answer` 答案帧：
  - 语文：大字显示汉字词条；下方显示拼音（课本拼音优先、回退主拼音），
    缺少时显示“（该词条缺少拼音）”。
  - 英语：大字显示英文单词；有音标则显示音标；下方显示中文释义，
    缺少时显示“（该词条缺少释义）”。
  - 保留“学科 · 模式”标签，页脚改为“对照答案后，到网页或手机勾选”。
- 接口只输出设备帧或 PNG，不提供 JSON 正文；答案字段仅由服务端渲染使用。
- 设备帧格式、响应头、强 `ETag`、`If-None-Match` 304、
  `Cache-Control: no-transform`、PNG `no-store` 与题目页一致；
  `ETag` 由最终 48000 字节帧计算，`view` 参与缓存指纹，提示/答案文字、
  学科、模式、进度或队列内容变化都会改变校验值。
  `preview` 与同参数 `page` 共用同一份渲染对象。

## 今日学习包

```http
GET /api/eink/bundle?mathLimit=20
```

- 匿名只读 JSON 清单，不内嵌 48000 字节帧；帧仍由终端按清单中的 URL
  逐张调用 `page` / `vocab/page` 下载。下一轮固件按 ETag 增量下载并本地保存。
- 响应字段：`version`（固定 1）、`date`（`YYYY-MM-DD`，与字词队列同一天）、
  `generatedAt`（ISO 时间）、`dashboardUrl`、`playlist`。
- `playlist` 固定三组，顺序为数学、语文、英语：
  - 数学：`subject`、`label`、`total`、`items`。复用可见到期队列
    （排除不适配错题），`total` 为完整可见到期数；`mathLimit`
    只限制 `items` 条数，缺省 20，只接受 1～20 的整数，非法返回 400。
    条目含 `index`、`id`、`hasPhoto`、`questionUrl`、`answerUrl`。
  - 语文/英语：`subject`、`label`、`mode`、`total`、`items`。
    复用今日到期字词队列并遵守 `daily_limit`，`items` 与 `total` 一致；
    英语 `mode` 取字词设置。条目含 `index`、`questionUrl`、`answerUrl`，
    英语 URL 显式带 `mode`，`view` 分别为 `question` / `answer`。
- 不返回学生姓名、学号等隐私字段；只读，不写数据库、不改变复习状态。
- `Content-Type: application/json; charset=utf-8`、`Cache-Control: no-transform`，
  不压缩、不设置 `Content-Encoding`。
- 强 `ETag` 包含日期、三科 total、条目 URL 与 `mathLimit`；不含
  `generatedAt`，所以同一天内容不变时重复请求可用 `If-None-Match` 得到 304。
- 数据读取失败时返回 503 JSON（`code=EINK_BUNDLE_UNAVAILABLE`），
  不返回伪造的 0 或空清单。

示例与证据：
[`eink-bundle-sample-2026-11-30.json`](../reports/eink-bundle-sample-2026-11-30.json)、
[`eink-bundle-evidence-2026-11-30.json`](../reports/eink-bundle-evidence-2026-11-30.json)
（含 200/304 响应头、`Content-Encoding` 为空与 total/items 对照）。

## 2. 排版口径

- 所有 SVG 画面以 2×（1600×960）渲染，再用 Lanczos 缩回 800×480，
  最后按亮度阈值 160 二值化为 1bpp。阈值沿用此前实现，未单独上调或下调：
  超采样后 160 仍能保持笔画粗细与抗锯齿的平衡；输出帧仍恰好 48000 字节。
  覆盖题目页、答案页、看板、字词提示/答案帧和不适配提示图。
- 文字页保留页眉、2px 分隔线、正文和页脚。
- 正文从 28px 起排，按 26、24、22、20px 逐级尝试；最低 20px。
- 20px 仍放不下时整题判为不适配：不截断、不删选项、不缩到 20px 以下、
  不显示省略号；判定结果写入 `eink_fit_status`，`reasons` 取值：
  `EINK_UNFIT_TEXT`（题目页）、`EINK_UNFIT_ANSWER`（答案页）、
  `EINK_UNFIT_PHOTO`（题图不可辨认）。
- 答案页按小问分组显示“你的答案 / 正确答案 / 错因或解析 / 知识点”。
- 题目页只显示题干和小问题干，不显示学生答案、正确答案、解析、错因或提示。
- 照片题只在 `question` 模式使用整图；`answer` 模式始终为文字页。
- 照片区固定为 `x=6、y=56、width=788、height=420`，只保留页眉，不画分隔线、页脚或电量区。
- 照片按比例缩放并居中，白底留边；任何内容不越过 `y=476`。
- 字词提示帧：页眉左侧“字词听写”，右侧“当前/总数”；2px 分隔线；
  分隔线下居中显示“学科 · 模式”标签（语文为“看拼音写汉字”，英语为
  “看中文写英文”或“看英文写中文”）；中部大字提示从 72px 起，按
  64、56、48、40、32、28px 逐级缩小，最多 3 行、行高 1.4，白色留边内居中；
  页脚固定“写完后到网页或手机勾选”。
- 字词答案帧：保留页眉、标签与 2px 分隔线；答案大字从 72px 起按
  64、56、48、40、32、28px 逐级缩小，最多 2 行且不截断；拼音/音标/
  释义使用 28、24、22、20px 逐级尝试，最多各 2 行（超出时仅对附属文本
  加省略号）；整块垂直居中，内容限制在 148～440px 之间，不越过标签与页脚；
  页脚固定“对照答案后，到网页或手机勾选”。英语无音标时省略音标行。
- 空队列帧：页眉计数 `0/0`，居中显示“今天没有到期字词”和一行引导，
  不显示模式标签和页脚；`question` / `answer` 两种视图相同。

已确认“页码”口径：页面序号取该错题在排除不适配题后的可显示到期队列中的
位置，分母为可显示到期数；非到期错题用于人工预览时显示 `1/1`。

## 3. 多图选择

现有数据模型允许一道题最多绑定 6 张图片，单张屏幕只能显示一张。本实现按附件创建顺序使用第一张题目图片，其他图片仍由原手机页面正常查看。若后续需要在终端切换多张图片，应另加页面参数，不改变本轮接口。

## 4. 照片处理

1. `sharp` 的 `rotate()` 按 EXIF Orientation 自动旋转；代码不再二次旋转。
2. 已有人工裁剪时直接读取派生裁剪图，跳过硬裁；随后执行白边和局部阈值。
3. 原图缩到 120×90，按亮度 ≥195 的白纸区域求包围盒；面积不足 55% 时退回墨迹包围盒。
4. 裁出的图片四周增加 8px 白边。
5. 使用 11×11 局部均值，像素低于局部均值 10 时判黑，其余判白。
6. 不使用全局阈值、Bayer 抖动或独立 Python 服务。
7. 题图尺寸小于 96×64 时直接判为不可辨认；渲染后黑点比例低于 0.1% 或
   高于 60% 也按不可辨认处理，整题记为不适配。

## 5. 缓存与失效

- 进程内 LRU 最多保存 32 个页面结果。
- 缓存源指纹包含布局版本、错题修订号与更新时间、题干、答案、解析、所有小问、附件元数据和裁剪更新时间。
- ETag 直接由最终 48000 字节帧计算 SHA-256，因此正文、答案、小问、附件、裁剪或布局变化都会改变校验值。
- `preview` 和 `page` 共用缓存；先打开预览后，设备帧不需要重新渲染。
- 不适配提示图按错题修订号、模式和原因缓存。
- 字词帧的缓存指纹包含布局版本、`view`、学科、解析后的模式、题号、队列总数
  和提示文本或答案字段；日期变化或队列内容变化会重新取数渲染。
- 学习包为纯清单查询，不做帧渲染，也不使用 LRU；其强 ETag 由日期、
  `mathLimit` 与三科清单（total、条目 URL）计算，`generatedAt` 不参与。
- 布局版本：题目页 `eink-layout-v3`、看板 `eink-dashboard-v2`、
  字词帧 `eink-vocab-v2`；版本变化会改变缓存指纹与 ETag。
- 旧数据的未判定状态在只读请求中按内存缓存懒计算，不回写数据库。
- 缺图回退结果也会缓存，直到题目源指纹变化或服务重启。

## 6. 依赖、许可与平台

| 组件 | 版本 | 许可 | 平台 |
|---|---|---|---|
| `sharp` | 0.34.5 | Apache-2.0 | Windows x64/arm64；Linux x64/arm64 的 glibc 与 musl；macOS x64/arm64 |
| Noto Sans SC Regular | 随仓库打包 | SIL OFL 1.1 | 文本渲染，不依赖容器系统字体 |
| Noto Sans SC Bold | 随仓库打包 | SIL OFL 1.1 | 页眉粗体 |
| `lru-cache` | 11.5.3 | Blue Oak 1.0.0 | 纯 JavaScript，进程内页面缓存 |

字体许可证随字体保存在 `src/eink/fonts/OFL-1.1.txt`。Docker 基础镜像使用 `node:22-alpine`，对应 Linux x64 musl 预编译包；容器构建时不再依赖系统图形库或编译器。

字体评估（2026-11-30）：按 20/22/24/28px 生成 1bpp 对照图，比较现有
Noto Sans SC Regular/Bold 与 Medium 候选，并对照 1× 直接渲染与 2× 超采样。
结论是维持 Regular/Bold：2× 超采样已明显平滑 20px 的笔画锯齿；
Medium 能区分但会在 1bpp 下整体加粗、需要额外打包字体文件，收益不足以换字体。
对照图见
[`font-compare-1x-noto-2026-11-30.png`](../reports/eink-previews/font-compare-1x-noto-2026-11-30.png)、
[`font-compare-2x-noto-2026-11-30.png`](../reports/eink-previews/font-compare-2x-noto-2026-11-30.png)、
[`超采样前后放大对照`](../reports/eink-previews/font-compare-1x-vs-2x-zoom-2026-11-30.png)。

## 7. 运行与验证

```powershell
pnpm install --frozen-lockfile
node --test
node scripts/generate-eink-previews.mjs
```

预览验收材料位于 `docs/reports/eink-previews/`，包括纯文字、长文字、
多小问题目/答案、照片、照片加多小问、附件缺失回退、空队列和字体对照证据。
字词答案帧样例位于 `docs/reports/`：
[`语文提示`](../reports/eink-vocab-sample-2026-11-30-chinese-question.png)、
[`语文答案`](../reports/eink-vocab-sample-2026-11-30-chinese-answer.png)、
[`英语 zh_to_en 答案`](../reports/eink-vocab-sample-2026-11-30-english-zh-to-en-answer.png)、
[`英语 en_to_zh 答案`](../reports/eink-vocab-sample-2026-11-30-english-en-to-zh-answer.png)、
[`空队列答案`](../reports/eink-vocab-sample-2026-11-30-empty-answer.png)，
元数据见[`eink-vocab-sample-2026-11-30.json`](../reports/eink-vocab-sample-2026-11-30.json)。

## 8. 已知限制

- 本轮只验证 Node 服务和 HTTP 响应，尚未在 ESP32-S3 真机上逐页翻页验收。
- 设备端需能处理队列数量变化和非 200 响应；固件不在本仓库，需真机联调确认。
- 当前开发机没有 Docker 命令，未能实际构建 Alpine 镜像；依赖元数据和 musl 预编译包已核对。
- 多附件时固定显示第一张，不支持终端多图切换。
- 单页只支持 20px 以上正文；20px 仍放不下的题判为不适配：
  队列排除、`page` 返回 409、`preview` 显示提示图，不截断也不加省略号。
- 字词帧一次只显示一题，设备端翻页、批改、发音和勾选都不在本轮范围；
  完成后需回到网页或手机提交复习结果。真实教材词条尚未导入，当前验收使用
  样例词条。
- 今日学习包只提供清单，帧下载与本地保存由下一轮固件实现；服务端不内嵌
  帧数据，也不维护终端播放进度。
- 接口沿用产品要求，匿名只读；只适合现有家庭局域网部署，不应直接暴露到公网。
