# 方案 v0.1（历史稿）：OCR + Agent 识别题目并确认后导入题库

## 文档状态

- 状态：设计待确认
- 日期：2026-12-04
- 范围：题库图片录入、题目结构分析、失败标记、用户确认、导入题库
- 当前不包含：前端实现、后端实现、OCR 服务改造、模型部署

## 现有基础

当前系统已经具备：

- 图片附件上传、裁剪和原图保存。
- 内部 OCR Service，当前使用 RapidOCR 一类轻量识别能力，文档示例模型为 `PP-OCRv6-small`。
- OCR 返回文字、坐标、置信度和字块编号。
- 现有 Agent 和 LLM 网关。
- 题框聚合、候选题、题目分析、小问、答案建议、标签导入和事务写入。
- 拍照题目导入前的候选确认页面。
- 统一题库的学科字段和多学科基础隔离。

当前主要问题：

- 印刷体与手写体混排时，OCR 容易把学生手写答案混进题干。
- 填空位置与手写答案之间缺少可靠的语义归属。
- 文本 LLM 只能处理 OCR 已经识别出的文字，不能补回 OCR 漏掉的手写内容。
- 识别失败目前没有足够明确地定位到具体题目、小问或填空字段。

## 总体方案

采用混合链路：

```text
选择学科并上传图片
→ 图片预处理与 OCR
→ Agent 聚合完整题目
→ Agent 分析小问、手写答案和填空位置
→ 识别风险与失败项检测
→ 必要时对异常题目区域调用视觉模型
→ 合并结果并执行确定性校验
→ 候选确认页
→ 用户修改或确认
→ 事务导入统一题库
```

核心原则：

- OCR 负责文字、坐标和置信度。
- Agent 负责题目结构、小问和答案归属。
- 排版或手写不确定时才调用视觉模型。
- 任何模型都不能直接写入正式题库。
- 用户确认是导入前的强制步骤。

## 1. 图片录入

新增题目或拍照录入时：

- 用户必须明确选择学科。
- 后端不得为新请求默认数学。
- 当前首期只开放数学图片识别。
- 语文、英语专用 OCR 未开放时返回明确错误，不调用数学提示词。

建议错误码：

```text
QUESTION_SUBJECT_REQUIRED
QUESTION_SUBJECT_INVALID
QUESTION_SUBJECT_OCR_UNSUPPORTED
```

## 2. OCR 输出

OCR 对每张图片返回：

- OCR provider、engine、model 和版本
- 原图宽高
- 字块编号
- 文字
- 边界坐标
- 相对区域
- 置信度
- 阅读顺序

示例：

```json
{
  "provider": "internal-ocr",
  "engine": "rapidocr",
  "model": "PP-OCRv6-small",
  "version": "ocr-version",
  "width": 1600,
  "height": 2400,
  "blocks": [
    {
      "id": "b1",
      "text": "7. 一个圆形花坛的半径是",
      "bbox": [120, 340, 980, 390],
      "confidence": 0.94,
      "region": {
        "x": 0.075,
        "y": 0.142,
        "width": 0.537,
        "height": 0.021
      },
      "order": 1
    }
  ]
}
```

OCR 不负责直接判断：

- 哪一段是题干
- 哪一段是学生答案
- 手写内容属于哪个填空
- 题目的完整边界

## 3. Agent 工具链

复用现有 Agent 和审计记录，增加题库录入任务能力。

### `ocr_image`

调用内部 OCR，保存原始字块、坐标、置信度和模型信息。

### `group_question_blocks`

根据 OCR 文字、坐标和阅读顺序聚合完整题目。

输出：

- 题号
- 完整题目区域
- 所属字块
- 题目完整度
- 识别风险

### `analyze_question`

分析单道题：

- 印刷题干
- 选择题选项
- 小问
- 学生答案
- 标准答案建议
- 答案类型
- 来源字块
- 手写区域

### `reocr_region`

对用户移动、缩放或修正后的题目区域重新 OCR。

### `inspect_handwriting`

仅在存在手写、低置信或填空归属风险时调用视觉模型。

输入：

- 题目区域裁剪图
- 该区域 OCR 字块
- 题目分析候选

输出：

- 手写文字
- 所属小问或填空
- 手写区域
- 置信度
- 待确认原因

### `validate_candidate`

使用确定性规则校验 Agent 结果，不依赖模型自行声明正确。

校验内容：

- 题干和图片是否至少存在一项
- 答案和小问是否至少存在一项
- 小问数量是否合法
- 答案类型是否合法
- 学科和题型是否匹配
- 手写答案是否存在来源区域
- 源字块是否真实存在
- 填空答案是否被错误并入题干
- 是否出现 OCR 未提供的可疑补写

Agent 只能生成候选题，不能直接导入正式题库。

## 4. 印刷体与手写内容拆分

推荐的数据结构：

```json
{
  "question": "印刷体题干",
  "parts": [
    {
      "label": "第 1 空",
      "prompt": "填空位置前的印刷提示",
      "studentAnswer": "手写答案",
      "answerRegion": {
        "x": 0.42,
        "y": 0.36,
        "width": 0.12,
        "height": 0.05
      },
      "answerSource": "printed_ocr",
      "confidence": 0.86,
      "pendingReasons": []
    }
  ]
}
```

`answerSource` 建议枚举：

- `printed_ocr`：OCR 识别到的手写或填空内容
- `vision_model`：视觉模型补充识别
- `user_confirmed`：用户修改或确认

没有识别出手写内容时：

- `studentAnswer` 留空。
- 不得由纯文本 LLM 猜测。
- 标记 `STUDENT_ANSWER_UNMAPPED` 或 `HANDWRITING_UNCERTAIN`。

## 5. 视觉模型回退

视觉模型不应默认处理整页图片。

触发回退的条件：

- 存在手写迹象
- OCR 置信度低于阈值
- 题框中检测到空白、下划线、方框或括号
- 填空附近字块无法归属
- OCR 结果与题目结构不完整
- 用户手动重新框选题目区域

处理方式：

- 优先发送单题裁剪区域，而不是整页。
- 一次只处理异常题目或异常小问。
- 返回结构化 JSON。
- 保存模型原始输出和区域，供排查。
- 视觉模型结果仍然只是候选，不能直接入库。

## 6. 失败状态

每个候选题必须包含明确状态。

建议状态：

| 状态 | 含义 | 导入要求 |
|---|---|---|
| `ready` | 所有必要字段可靠识别 | 用户确认后可导入 |
| `needs_review` | 有低置信、手写不确定或填空归属问题 | 用户修改或确认后可导入 |
| `failed` | 无法形成有效题目 | 用户修复或排除后才能导入 |
| `excluded` | 用户主动排除 | 不导入 |

建议失败原因代码：

```text
LOW_OCR_CONFIDENCE
HANDWRITING_UNCERTAIN
STUDENT_ANSWER_UNMAPPED
QUESTION_BOUNDARY_UNCERTAIN
MISSING_QUESTION
MISSING_ANSWER
MISSING_PART
INVALID_REGION
OCR_UNAVAILABLE
LLM_UNAVAILABLE
SUBJECT_OCR_UNSUPPORTED
MODEL_HALLUCINATION_SUSPECTED
```

每个失败原因需要能定位到：

- 题目
- 小问
- 填空
- 原图区域
- 相关 OCR 字块

## 7. 用户确认页

候选页必须展示：

- 原题区域截图
- 印刷题干
- 小问
- 学生答案
- 标准答案建议
- 题目类型
- 可编辑标签
- 候选题状态
- 具体待确认原因

用户操作：

- 修改题干
- 修改小问
- 修改手写答案
- 修改标准答案
- 重新框选并 OCR
- 标记单个问题已确认
- 排除候选
- 全选可直接导入的题目

交互要求：

- `needs_review` 和 `failed` 必须明显突出。
- 点击失败原因可以定位到对应题目或小问。
- 修改字段后，该候选题的确认状态重置为待确认。
- 用户确认后才能选择导入。

## 8. 导入规则

导入前必须满足：

- 已勾选候选题。
- 候选题状态为 `analyzed`。
- 用户确认状态为 `confirmed`。
- 不存在未处理失败项。
- 题目有明确学科。
- 题干或题目图片至少存在一项。
- 答案或小问至少存在一项。

导入事务：

1. 创建正式题目。
2. 保存小问和答案。
3. 保存原图与题目区域关联。
4. 保存标签。
5. 更新候选导入编号。
6. 记录 Agent 运行和用户确认审计。

部分成功时：

- 成功题目导入。
- 失败候选保留在候选页，不重复创建。
- 已导入候选再次提交不创建重复题。

## 9. 接口建议

### 创建扫描任务

```text
POST /api/questions/scans
```

请求必须包含：

```json
{
  "subject": "math",
  "scanMode": "multi",
  "attachmentIds": [1]
}
```

### 读取扫描任务

```text
GET /api/questions/scans/{id}
```

候选返回增加：

```json
{
  "reviewStatus": "pending",
  "failureCodes": ["HANDWRITING_UNCERTAIN"],
  "failureTargets": [
    {
      "partNo": 1,
      "region": {
        "x": 0.42,
        "y": 0.36,
        "width": 0.12,
        "height": 0.05
      }
    }
  ]
}
```

### 修改候选

```text
PATCH /api/questions/scans/{id}/candidates/{candidateId}
```

支持修改：

- 题干
- 题型
- 小问
- 学生答案
- 标准答案
- 题目区域
- 待确认原因
- `reviewStatus`

修改任何关键字段后，服务端自动把 `reviewStatus` 重置为 `pending`。

### 重新 OCR

复用现有：

```text
POST /api/attachments/{id}/ocr-boxes
POST /api/attachments/{id}/ocr-boxes/confirm
```

请求必须显式携带 `subject`。

### 导入题库

```text
POST /api/questions/scans/{id}/import
```

请求：

```json
{
  "candidateIds": [21, 22],
  "tags": ["期末复习"]
}
```

后端拒绝：

- 未确认候选
- 未分析候选
- 仍有失败原因的候选
- 缺少学科的候选
- 题干和图片均为空
- 答案和小问均为空

## 10. 数据扩展

建议在 `question_scan_candidates` 增加：

- `review_status`
- `reviewed_at`
- `failure_codes_json`

可复用：

- `analysis_json`
- `pending_reasons`
- `status`
- `completeness_status`
- `imported_question_id`

小问级失败信息保存在 `analysis_json.parts[].pendingReasons` 和
`analysis_json.parts[].answerRegion` 中。

## 11. 隐私与模型边界

当前文档约束是：

```text
图片只发送内部 OCR，不发送外部多模态模型。
```

如果继续遵守该约束：

- 必须部署本地视觉或手写模型。
- 2GB GPU 可能不足。
- 或只能保留 OCR 结果并让用户手工修正。

如果允许将异常题目区域发送给多模态模型：

- 只发送单题裁剪区域。
- 不发送整页。
- 明确提示传输范围。
- 原始图片和模型结果仅内网保存。

## 12. 待确认问题

方案进入开发前必须确认：

1. 当前 Agent 的 LLM 是否支持图片输入？
2. 图片是否允许发送到当前 Agent 的模型服务？
3. 若不允许外发，是否允许升级硬件或部署本地视觉模型？
4. OCR 完全失败时，是否允许用户保存“图片 + 手工文字”的题目？
5. 手写答案识别错误时，是否允许用户修正后导入，而不要求重新拍照？

## 13. 首期交付范围

建议首期只完成：

- 数学图片的 OCR + Agent 结构化。
- 印刷题干与手写答案分离。
- 低置信与识别失败标记。
- 用户逐题确认和修改。
- 确认后导入现有统一题库。
- Agent 运行、OCR 结果和用户确认审计。

不包含：

- 语文、英语专用 OCR。
- 阅读理解材料结构。
- 英语听力。
- 作文评分。
- 自动判断学生答案是否正确。
- 模型直接无审核写题库。

## 完成标准

- OCR 和 Agent 失败不会产生正式题目。
- 每个失败项能定位到题目、小问或原图区域。
- 用户可以在导入前修正题干和手写答案。
- 未确认候选无法导入。
- 导入后的题目、小问、附件、标签和学科关系完整。
- 重复导入不会重复创建题目。
- 所有历史题和候选状态可审计。
