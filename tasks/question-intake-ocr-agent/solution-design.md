# 方案 v0.2：OCR + Agent 题目识别与确认导入

## 文档状态

- 状态：已确认，按阶段实施
- 日期：2026-12-04
- 上游评审：`D:\Andy\Projects\Multi-Agent\docs\OCR题目导入方案-评审调整建议.md`
- 历史版本：[solution-design-v0.1.md](./solution-design-v0.1.md)
- 已确认按“契约、基础、质量、验收”四阶段实施

本版优先解决原方案中状态、接口、证据、OCR 信号和导入规则不一致的问题。

## 结论

保留以下方向：

- OCR 负责文字、坐标、置信度和书写类型。
- Agent 负责题目边界、小问和内容归属。
- 视觉模型只处理异常单题裁剪。
- 用户确认是导入正式题库的强制步骤。
- 所有模型都只能生成候选，不能直接写正式题库。

先完成 P0 契约，再开发 OCR、视觉回退和确认页面。

## 当前实现基线

以本次设计时最新后端 `dev` 为准：

- 多学科基础层已合并，提交 `8b38ed6`。
- `mistakes.subject` 和 `question_scan_tasks.subject` 已为必填且无默认值。
- 题库读写、扫描、OCR 题框、标签和复习接口已强制传 `subject`。
- 当前学科类型为 `math | chinese | english`。
- 当前 OCR 和题目分析仅支持数学 profile。
- 非数学扫描会在调用数学分析前返回不支持。

仍需继续核验：

- OCR 的 `writingType`、`writingTypeConfidence`、`segments` 是否完整传入后端。
- `confidence=null` 是否保持 null，而不是转换为 0。
- 扫描原始模型输出是否持久化。
- 标签是否在扫描导入时真实写入。
- 原图页码、区域和正式题目的追溯关系是否完整。

## 设计范围

首期目标：

- 数学图片题。
- 印刷体题干。
- 手写填空答案。
- 题框、小问、学生答案和标准答案建议。
- 识别风险标记。
- 用户确认、修改和导入。

首期不包含：

- 语文、英语专用 prompt。
- 英语听力。
- 阅读材料题组。
- 作文评分。
- 自动判定学生答案对错。
- 模型无审核直接入库。

## 1. 状态模型

### 只持久化两个状态轴

```text
analysis_status:
  pending | running | succeeded | failed

review_status:
  pending | confirmed | excluded
```

候选同时保留：

```text
version
imported_question_id: null | questionId
```

### 可导入条件

```text
importable =
  analysis_status == succeeded
  && review_status == confirmed
  && imported_question_id == null
  && unresolved_blockers == 0
  && subject != null
  && version == expectedVersion
  && (text != null || image != null)
```

### UI 派生状态

以下状态不落库：

- `failed`：分析失败，或存在未解决的 blocker。
- `needs_review`：存在 warning，或尚未人工确认。
- `ready`：满足 importable。

### 状态转移

```text
pending
  → analysis running
  → succeeded 或 failed

succeeded / failed
  → user edit / retry
  → analysis running

pending / succeeded
  → user confirm
  → confirmed

pending / succeeded / failed
  → user exclude
  → excluded

excluded
  → restore
  → pending

confirmed
  → edit key fields
  → pending

confirmed + importable
  → import
  → imported_question_id 写值
```

### 确认语义

- `PATCH candidate` 只修改内容，不接受 `reviewStatus`。
- 确认使用独立接口。
- 确认时重新执行服务端校验。
- 有未解决 blocker 时不能确认。
- 修改任何关键字段后，确认状态自动回到 `pending`。
- 旧版本 `expectedVersion` 返回 `409`。

## 2. 学科链路

学科必须贯穿三层：

1. 存储
2. 接口
3. 分析 profile

当前后端基础层已经完成存储和接口强制校验：

- 创建扫描任务必须传 `subject`。
- OCR 题框与确认分析必须传 `subject`。
- `GET /scans/{id}` 返回 `subject`。
- 缺少返回 `400 QUESTION_SUBJECT_REQUIRED`。
- 非法返回 `400 QUESTION_SUBJECT_INVALID`。

仍需实现分析 profile：

- 移除全局“六年级数学作业页”硬编码。
- `scanner.scan({ subject })` 按学科选择 prompt 与分析规则。
- 年级从学生档案读取。
- 当前未支持的学科返回
  `QUESTION_SUBJECT_ANALYSIS_UNSUPPORTED`。
- 不支持的学科不得先调用 OCR 后再失败。

RapidOCR 本身可做通用文字识别；“学科不支持”应描述分析能力，而不是把 OCR 描述成只支持数学。

## 3. OCR 数据契约

### Block

OCR block 至少保留：

```json
{
  "id": "b1",
  "text": "识别文字",
  "bbox": [120, 340, 980, 390],
  "confidence": 0.94,
  "writingType": "printed",
  "writingTypeConfidence": 0.91,
  "segments": [
    {
      "text": "识别文字",
      "bbox": [120, 340, 980, 390],
      "writingType": "printed",
      "writingTypeConfidence": 0.91
    }
  ],
  "pageNo": 1,
  "order": 1
}
```

规则：

- `writingType` 枚举：
  `printed | handwritten | mixed | unknown`。
- `confidence` 必须保留 `null` 语义。
- 不得把 `null` 转为 `0`。
- `mixed` block 使用 `writingTypeConfidence` 单独描述书写类型置信度。
- LLM 接收按 segment 展开的 OCR 内容，而不是把 mixed block 当普通一行。

### 手写漏识别

不能只用 `confidence < 0.8` 判断手写风险。

增加确定性触发器：

```text
uncovered_ink_ratio
```

计算方式：

- 使用题目裁剪图。
- 二值化提取墨迹。
- 扣除 OCR 字块覆盖区域。
- 计算未覆盖墨迹比例。

以下区域出现高比例未覆盖墨迹时标记
`HANDWRITING_UNRECOGNIZED`：

- 空白前
- 下划线
- 括号
- 作答方框

书写类型分类只作为弱信号，不能用于自动删字、自动补字或自动确认。

### 公式和图形

首期必须明确范围。

推荐首期：

- 支持普通文字题和填空。
- 检测到公式或几何图时标记，不直接视为完整识别。
- 标记 `FORMULA_UNRECOGNIZED` 或 `FIGURE_PRESENT`。
- 用户必须手工确认或补录后才能导入。

不得把分数、根号、单位或几何图静默当作普通文本。

### 多页

首期可以限制为单页单图。

如果支持多页：

- 候选必须包含 `pageNo` 和 `imageIndex`。
- 裁剪必须从候选所属页面读取。
- 不存在候选时不得默认取 primary 图。

## 4. Agent 输出与防幻觉

### 抽取字段

以下字段必须可追溯到 OCR block：

- 题干
- 选项
- 小问文字
- 学生答案
- 印刷答案
- 填空提示

模型不直接写最终字符串，只返回字块引用与字符区间：

```json
{
  "field": "parts[0].studentAnswer",
  "evidence": [
    {
      "blockId": "b7",
      "start": 0,
      "end": 3
    }
  ]
}
```

服务端根据 block 原文重建字段。

以下情况拒绝：

- block 不存在。
- 字符区间越界。
- 重建结果不匹配。
- 字段无证据。

错误码：`UNGROUNDED_TEXT`。

### 生成字段

以下字段允许模型生成：

- 标准答案建议
- 解析
- 方法建议

必须标记：

```text
origin = model_derived
answer_review_status = pending
```

模型建议不能自动成为已确认标准答案。

### 服务端后置校验

`validate_candidate` 不作为 Agent 可自行跳过的工具，必须由服务端在分析后强制执行。

原始输出：

- `analysis_raw_json` 只写一次。
- 用户编辑只修改 normalized 字段。
- 保存 `analysis_version`、`prompt_version`、`ocr_run_id`。

## 5. 视觉模型回退

视觉模型只处理异常单题裁剪。

触发条件：

- mixed 或 handwritten segment。
- 未覆盖墨迹比例高。
- OCR 置信度低。
- 填空附近存在未归属内容。
- 题目中存在公式或图形。
- 用户重新框选区域。

输入：

- 原分辨率单题裁剪。
- 当前 OCR segments 和坐标。

输出：

- 手写文字。
- 填空或小问归属。
- 手写区域。
- 置信度。
- 风险原因。

视觉字段同样必须附带区域证据；无法与墨迹区域对齐时标记
`UNVERIFIED_VISION_TEXT`。

## 6. 失败码注册表

每项失败只存一份数据，不在 `failure_codes_json` 和
`pending_reasons` 中重复。

统一结构：

```json
{
  "code": "HANDWRITING_UNCERTAIN",
  "severity": "warning",
  "retryable": true,
  "target": {
    "scope": "part",
    "partNo": 1,
    "field": "parts[0].studentAnswer",
    "blockIds": ["b7"],
    "region": {
      "x": 0.42,
      "y": 0.36,
      "width": 0.12,
      "height": 0.05
    }
  },
  "resolution": "user_override",
  "resolvedBy": null,
  "resolvedAt": null
}
```

Severity：

- `blocker`
- `warning`

P0 失败码：

```text
UNGROUNDED_TEXT
UNVERIFIED_VISION_TEXT
HANDWRITING_UNCERTAIN
HANDWRITING_UNRECOGNIZED
STUDENT_ANSWER_UNMAPPED
LOW_OCR_CONFIDENCE
QUESTION_BOUNDARY_UNCERTAIN
MISSING_QUESTION
NO_ANSWER_REQUIRED
ANSWER_MISSING
MISSING_PART
INVALID_REGION
FORMULA_UNRECOGNIZED
FIGURE_PRESENT
FIGURE_MISSING
MULTI_QUESTION_REGION
PAGE_BREAK_CONTINUATION
ANALYSIS_STALE
OCR_UNAVAILABLE
LLM_UNAVAILABLE
VLM_TIMEOUT
TAGS_INVALID
```

每个 code 必须集中定义：

- severity
- retryable
- target 类型
- 可恢复方式
- 用户文案

## 7. 用户确认页

候选页展示：

- 原页缩略图和当前题目区域。
- 题干、选项、小问。
- 学生答案。
- 标准答案建议和“待核对”标记。
- OCR 与视觉风险。
- 页面、题目和小问定位。

用户操作：

- 修改题干、选项或小问。
- 修改手写答案。
- 重新框选并 OCR。
- 对单题执行视觉回退。
- 拆分一框多题。
- 合并跨页题。
- 手工补录漏题。
- 确认单题。
- 排除单题。
- 批量确认无 blocker 的题目。

交互规则：

- blocker/warning 必须显示在具体字段附近。
- 点击失败项定位到题目或小问。
- 修改关键字段后状态回到 `pending`。
- 未确认候选不能导入。
- 禁止前端在修改后自动调用确认接口。

## 8. 接口契约

### 创建扫描任务

```text
POST /api/questions/scans
Idempotency-Key: <批次唯一值>
```

请求：

```json
{
  "subject": "math",
  "scanMode": "multi",
  "attachmentIds": [1]
}
```

完整题目扫描从首期开始就是异步任务，不能同步等待 OCR、Agent 分析、
证据校验和异常区域处理全部结束。

请求成功返回：

```json
{
  "scanId": 123,
  "status": "queued",
  "statusUrl": "/api/questions/scans/123"
}
```

HTTP 状态码：`202 Accepted`。

初始 `POST /api/attachments/{id}/ocr-boxes` 仍可作为短同步请求，用于
用户立即看到原图和题框；OCR 本身的超时、重试和错误仍由该接口处理。

### 读取扫描任务

```text
GET /api/questions/scans/{id}
```

返回：

- `subject`
- 扫描执行状态
- 当前阶段
- 进度和错误
- 候选分页
- 每候选 version
- analysis_status
- review_status
- failures

扫描任务状态：

```text
queued | processing | ready | partial | failed | cancelled | expired
```

处理阶段：

```text
queued
→ ocr
→ grouping
→ question_analysis
→ evidence_validation
→ content_validation
→ complete
```

进度示例：

```json
{
  "status": "processing",
  "stage": "question_analysis",
  "progress": {
    "current": 3,
    "total": 8,
    "percent": 37
  }
}
```

前端轮询要求：

- 创建成功后立即显示处理中页面。
- 首次轮询间隔 1 秒，连续未完成时退避到 2～3 秒。
- `ready`、`partial`、`failed`、`cancelled`、`expired` 为终态。
- 页面关闭后重新进入时可以按 `scanId` 恢复。
- 创建按钮在处理中禁用，避免重复创建。

### 取消扫描

```text
POST /api/questions/scans/{id}/cancel
```

规则：

- 取消仅对 `queued` 或 `processing` 有效。
- 已经完成的 OCR 和候选结果可以保留。
- 取消后不再启动后续题目分析。
- 已原子提交的结果不被破坏。

### 修改候选

```text
PATCH /api/questions/scans/{id}/candidates/{candidateId}
```

请求包含：

- `expectedVersion`
- 可编辑字段

禁止：

- `reviewStatus`

成功返回新 version 和重新计算的 failures。

### 确认候选

```text
POST /api/questions/scans/{id}/candidates/{candidateId}/confirm
```

请求：

```json
{
  "expectedVersion": 3
}
```

规则：

- 服务端重新执行最终校验。
- 存在未解决 blocker 返回 `409/422`。
- 成功后记录 `reviewedBy`、`reviewedAt`。

### 排除候选

```text
POST /api/questions/scans/{id}/candidates/{candidateId}/exclude
```

与确认接口对称。

### 导入

```text
POST /api/questions/scans/{id}/import
Idempotency-Key: <批次唯一值>
```

请求：

```json
{
  "candidateIds": [21, 22],
  "expectedVersions": {
    "21": 3,
    "22": 2
  },
  "tags": ["期末复习"]
}
```

规则：

- 每候选一个事务。
- 支持部分成功。
- 未确认返回 `CANDIDATE_NOT_CONFIRMED`。
- blocker 未解决返回 `CANDIDATE_HAS_BLOCKERS`。
- 版本冲突返回 `CANDIDATE_VERSION_CONFLICT`。
- 已导入返回 `already_imported` + 原题编号。
- 返回逐项结果。

### 拆分、合并、补录

建议接口：

```text
POST /api/questions/scans/{id}/candidates/{candidateId}/split
POST /api/questions/scans/{id}/candidates/{candidateId}/merge
POST /api/questions/scans/{id}/candidates
```

首期是否全部实现必须在开发前确认。

## 9. 数据模型

### `question_scan_tasks`

增加或确认：

- `subject`
- `progress_json`
- `ocr_run_id`
- `ocr_service_version`

### `question_scan_candidates`

增加或确认：

- `analysis_status`
- `review_status`
- `version`
- `analysis_raw_json`
- `analysis_version`
- `page_no`
- `imported_at`
- `import_batch_id`

### `candidate_failures`

字段：

- `candidate_id`
- `code`
- `severity`
- `retryable`
- `target_json`
- `resolution`
- `resolved_by`
- `resolved_at`

### `question_source_regions`

字段：

- `question_id`
- `attachment_id`
- `page_no`
- `region_json`
- `candidate_id`

用于正式题目追溯原页、页码和区域。

### 导入批次

建议增加：

- `import_batches`
- `import_batch_items`

保存幂等键、操作者、时间和每项结果。

## 10. 内容来源拆成三个维度

不要继续扩展单一 `answerSource` 枚举。

使用：

```text
origin:
  printed | handwritten | model | user

channel:
  ocr | vision | manual

review:
  suggested | confirmed
```

现有接口若继续返回兼容字段，需要明确映射，不能静默覆盖。

## 11. 导入 guard

```text
canImport(candidate) =
  candidate.analysis_status == "succeeded"
  && candidate.review_status == "confirmed"
  && candidate.imported_question_id == null
  && candidate.version == expectedVersion
  && candidate.subject != null
  && candidate.text_or_image_present
  && candidate.failures.every(
       failure => failure.severity == "warning"
         || failure.resolved_at != null
     )
```

答案规则：

- 单选、填空、判断等题必须有答案或可确认答案。
- 开放题可以标记 `NO_ANSWER_REQUIRED`。
- 不能把“没有答案要求”和“答案缺失”混为一谈。

## 12. 降级与失败恢复

- OCR 不可用：允许图片 + 手工文字继续，标 `analysis_source=manual`。
- LLM 不可用：保留 OCR 和题框，候选进入 `failed` 或 `needs_review`。
- 视觉模型超时：只影响该题，其他题继续。
- 单题视觉回退失败不阻塞整页。
- 预生成模型建议的答案始终为待核对。

## 13. 隐私与合规

必须单独确认：

- 图片是否允许发送外部视觉模型。
- 作业页是否包含学生姓名、学校、班级等 PII。
- 外发前是否需要自动遮罩。
- 图片、OCR 和模型输出保存多久。
- 删除扫描时是否级联清理原图、裁剪图和模型结果。

首期建议：

- 默认不外发，使用本地处理或人工兜底。
- 如外发，只发送单题裁剪。
- 先做脱敏和零留存约束。

## 14. 评测与回归

建立 100～200 页 golden set，覆盖：

- 纯印刷题。
- 印刷题干 + 手写填空。
- 中文数字、英文手写。
- 不同光照、角度、栏数和纸张。
- 公式、根数、分数、几何图。
- 一框多题、跨页题和漏题。

指标：

- 题目边界 precision/recall。
- 题干 CER。
- 填空归属准确率。
- 手写答案准确率。
- `UNGROUNDED_TEXT`，抽取字段目标为 0。
- 免编辑确认率。
- 人工修正耗时。
- 单页费用、p95 延迟。

每次 OCR、prompt 或视觉模型升级都必须跑相同数据集。

## 15. 实施阶段

### 阶段 1：契约

- 确定状态机。
- 确定确认接口。
- 确定失败码。
- 确定证据结构和导入 guard。
- 完成本节待决策事项。

### 阶段 2：基础

- OCR 保留 writingType/segments/null confidence。
- 修复扫描原始输出持久化。
- 建立 candidate_failures。
- 建立可追溯原始区域。
- 接入 subject profile。
- 扫描任务改为异步并持久化阶段进度。
- 增加取消和终态恢复。

### 阶段 3：质量

- 未覆盖墨迹检测。
- 视觉异常区域回退。
- UNGROUNDED_TEXT 校验。
- 公式和图形风险标识。
- 拆分、合并、补录。

### 阶段 4：验收

- golden set。
- 隐私与未成年人信息检查。
- 灰度或 shadow 运行。

## 16. 已确认决策

| # | 决策 | 结论 |
|---|---|---|
| 1 | 图片是否允许外发视觉模型 | 首期不外发；本地模型不可用或置信不足时转人工确认 |
| 2 | 手写答案归属 | 答案保留在当前学生题目中 |
| 3 | 标准答案正确性 | 模型只生成建议，用户确认后才生效 |
| 4 | 首期是否支持拆题、并题、补录 | 支持 |
| 5 | 首期是否支持多页/跨页 | 首期限制单页单图；多图明确拒绝 |
| 6 | 首期公式/图形 | 保留原图区域；检测到公式或图形时标记待确认，不静默导入 |
| 7 | OCR/LLM 不可用时是否允许图片+手工文字 | 允许 |
| 8 | 标签是否首期交付 | 是，并真实写入 `question_tags` |
| 9 | 完整扫描同步还是异步 | 首期即异步；创建返回 `202`，前端轮询进度并支持取消 |

## 完成标准

- 状态不存在不可达或相互矛盾的值。
- 每个识别字段都能追溯到 OCR block 或视觉区域。
- 模型生成的题干、答案和解析可区分来源。
- 手写漏识别不会静默当成完整题。
- 识别失败可定位到题目、小问、字段和原图区域。
- 用户修改后必须重新确认。
- 未确认候选无法通过任何接口导入。
- 导入支持版本控制、批次幂等和逐项结果。
- 正式题可追溯到原图、页码、区域和候选。
- 标签在导入后真实写入并可查询。
- 隐私边界和首期能力边界有明确结论。
