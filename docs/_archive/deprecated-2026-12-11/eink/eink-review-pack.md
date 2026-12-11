# 电子墨水屏终端接口升级（复习答案页 + 今日学习包）

> 归档批次：deprecated-2026-12-11
> 归档原因：一次性的终端接口升级任务包；接口、字词答案帧、今日学习包与 2× 超采样要求已在实现说明中落地。
> 取代者：[eink-frame-api.md](../../../eink/eink-frame-api.md)
> 还原命令：`git mv docs/_archive/deprecated-2026-12-11/eink/eink-review-pack.md docs/eink/eink-review-pack.md`

- 日期：2026-11-30
- 状态：已实现（服务端与渲染；不含 ESP32 固件）
- 范围：本轮只做服务端与渲染，不碰 ESP32 固件。

## 背景

终端为 TRMNL 7.5 寸 800×480、1bpp、48000 字节帧；固件未实现字词页与本地存储（有 9MB LittleFS 分区未用）。现有服务端：`/api/eink/queue`、`/api/eink/dashboard`、`/api/eink/page`、`/api/eink/preview`、`/api/eink/vocab/page`、`/api/eink/vocab/preview`；字词帧只有提示、无答案页，参数 `mode` 仅表示英语方向。

## 需求一/二：语文、英语复习题（答案页）

扩展字词帧：

- 新增查询参数 `view=question|answer`，缺省 `question`。仅接受这两个值，非法 400。
- 英语原有 `mode`（`zh_to_en`/`en_to_zh`）保持不变；语文仍拒绝 `mode`。
- `question` 行为与现有一致（提示，不含答案）。
- `answer` 帧内容：
  - 语文：大字显示汉字词条（answer），下方显示拼音（detail，课本拼音优先、回退主拼音）。页眉左侧「字词听写」，右侧 `index/total`；保留「语文 · 看拼音写汉字」标签。页脚「对照答案后，到网页或手机勾选」。
  - 英语：大字显示英文单词（answer）；有音标则显示音标（detail）；下方显示中文释义（meaning）。标签按方向「英语 · 看中文写英文 / 看英文写中文」。页脚同上。
  - 排版：answer 从 72px 起按 64/56/48/40/32/28 逐级缩小，最多 2 行；detail/meaning 20–28px，最多各 2 行；居中、白色留边；不得溢出、重叠；answer 不得截断。缺失字段时显示「（该词条缺少释义）」等友好文案。
- 数据：`vocabStore.dictation` 当前 items 只有 `prompt`，需要补充 `answer/detail/meaning`（不新增表、不改 schema；对到期队列复用 `mapItem` 的 `term/pinyin/meaning/phonetic` 字段）。接口仍只返回帧，不返回 JSON 正文。
- 缓存/ETag：`view` 参与指纹；布局版本升级 `eink-vocab-v2`。preview 与 page 共用渲染结果。
- 测试：answer 帧包含答案且 question 帧不包含；语文/英语两种模式；`view` 非法/缺省；空队列 answer 帧仍显示「今天没有到期字词」；48000 字节与 304。

## 需求三：今日学习包（终端本地保存）

新增 `GET /api/eink/bundle`（匿名只读，JSON，不得 gzip/Content-Encoding）：

```json
{
  "version": 1,
  "date": "YYYY-MM-DD",
  "generatedAt": "ISO",
  "dashboardUrl": "/api/eink/dashboard",
  "playlist": [
    {"subject":"math","label":"数学","total":N,"items":[{"index":1,"id":12,"hasPhoto":false,"questionUrl":"/api/eink/page?id=12&mode=question","answerUrl":"/api/eink/page?id=12&mode=answer"}]},
    {"subject":"chinese","label":"语文","mode":"pinyin_to_hanzi","total":25,"items":[{"index":1,"questionUrl":"/api/eink/vocab/page?subject=chinese&index=1&view=question","answerUrl":"/api/eink/vocab/page?subject=chinese&index=1&view=answer"}]},
    {"subject":"english","label":"英语","mode":"zh_to_en","total":20,"items":[...]}
  ]
}
```

- 数学：复用现有可见队列（排除不适配），可选 `mathLimit=1..20`（缺省 20，非法 400）；`total` 为完整可见到期数，`items` 最多 `mathLimit` 条。
- 语文/英语：复用 dictation 的今日到期队列（遵守 `daily_limit`），`items` 与 `total` 一致；英语 `mode` 取设置值。
- 数据读取失败时返回 503 JSON 错误，不伪造 0；不查学生隐私字段。
- 强 ETag + `If-None-Match` 304；`Cache-Control: no-transform`；`Content-Type: application/json`；不压缩。ETag 至少包含 date、三科 total、条目 URL、`mathLimit`。
- 提供 OpenAPI 文档与测试：字段完整性、total/items 口径（含不适配过滤与 `daily_limit`）、空队列、304、无 `Content-Encoding`。
- 说明：包是「清单」，帧仍走现有 page/vocab 接口逐张下载；终端以清单驱动播放列表，按 ETag 增量下载并本地保存（下一轮固件实现）。不要在响应里内嵌 48000 字节帧。

## 需求四：显示优化/字体

- 渲染改为超采样：SVG 以 2× 尺寸（1600×960）渲染，Lanczos 缩回 800×480，再按现有二值化阈值（160 左右，可微调并说明）出 1bpp 帧；覆盖题目页、答案页、看板、字词帧、不适配提示图。目标：小字号笔画更平滑，仍恰好 48000 字节。
- 字体评估：生成 20/22/24/28px 对照 PNG（1bpp），至少比较现有 Noto Sans SC Regular/Bold 与一个候选（优先 Noto Sans SC Medium；如拿不到再用 OFL 的 LXGW WenKai 或同等开源字体），依据 1bpp 可读性决定是否更换正文字体；更换必须同时加入 TTF 与 OFL 许可证，字体随镜像打包，不运行时联网下载。
- 若换字体：更新全栈 font-family 与字体文件说明；若维持 Noto，说明超采样已解决平滑度。两种方案都要有前后对比预览图。
- 所有布局版本号升级（题目页 `eink-layout-v3`、看板 `eink-dashboard-v2`、字词 `eink-vocab-v2` 或按实际命名），ETag 随之变化；更新 `docs/reports/eink-previews` 与看板样帧证据；更新 `docs/eink/eink-frame-api.md` 与看板设计文档中的版本/字号说明。
- 性能：冷渲染仍应 <1.5s；测试串行 20 页不超时。

## 硬约束

- 帧格式不变：800×480、每行 100 字节、MSB 左、0=黑、1=白、固定 48000 字节、不压缩、无 `Content-Encoding`。
- 只读接口不写数据库、不改复习状态；无 schema 变更；不新增运行时依赖（字体文件除外）。
- 不改 ESP32 固件；不改网页端与字词业务行为；不编造数据。
- 现有测试全绿；新增测试覆盖上述验收点。

## 验收证据

1. page/preview：语文 question/answer、英语 `zh_to_en` 与 `en_to_zh` 的 answer、空队列 answer；各 1 张 PNG + 48000 字节 page 响应长度。
2. bundle：示例 JSON、304 证据、无 `Content-Encoding` 证据，数学/语文/英语 total 与队列一致。
3. 字体：对照图（超采样前后 + 候选字体），给结论。
4. 文档：`eink-review-pack.md`、`eink-frame-api.md`、OpenAPI 更新。

## 实现判断点

实现中发现文档未覆盖的细节，按最小改动、与现有模式一致的方式处理，并在交付报告中单列判断点。
