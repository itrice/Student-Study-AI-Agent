# 后端任务：统一题库多学科基础层

## 任务定位

本任务只建立多学科题库的公共基础，不一次性实现语文、英语全部题型。

目标：

- 保留一个统一题库。
- 每道题有明确、不可混淆的学科归属。
- 现有数学功能行为保持不变。
- 当前题库查询、标签、复习和统计能够按学科隔离。
- 为后续语文、英语扩展题型和专用数据结构提供稳定基础。

不在本任务中实现：

- 语文、英语专用题型完整体系。
- 阅读理解共用材料。
- 英语听力音频和听力稿。
- 作文自动评分。
- 语文、英语 OCR 提示词和自动分析。
- 前端页面和父级路由。

## 执行边界

仓库：`D:\Andy\Projects\Student-Study-AI-Agent`

执行者：`dev1`

从最新 `dev` 创建功能分支，完成后只合并到后端 `dev`。

不修改前端仓库，不合并 `main`，不通知 QA，不手工部署，不修改 K8s 或 CI/CD。

## 现有问题

当前题目主体表是 `mistakes`，具有题目、答案、小问、附件、标签、分类和复习字段，但缺少正式学科维度。

现有问题：

- 题目没有 `subject`。
- `/api/questions`、题目标签和复习接口没有学科过滤。
- OCR 和题目分析提示词固定为数学。
- 旧客户端默认把所有题当数学题。
- 如果未来直接把语文、英语题写入同一池，数学复习队列和统计会混入其他学科。

不能用“语文”“英语”标签代替学科。标签用于学生自定义组织，不是数据边界。

## 第一阶段数据模型

### 题目学科

最终 `mistakes` 表结构：

```sql
subject TEXT NOT NULL
  CHECK (subject IN ('math', 'chinese', 'english'))
  -- 不设置 DEFAULT
```

迁移规则：

- 迁移过程可以把全部现有题目回填为 `math`。
- 迁移完成后的最终表结构必须为 `NOT NULL` 且没有 `DEFAULT`。
- 不清空、不重写题目字段。
- 不重命名 `mistakes` 表，避免大范围破坏现有代码和调用方。

新增索引：

```sql
CREATE INDEX idx_mistakes_student_subject_status_due
ON mistakes(student_id, subject, status, due_at);
```

### 学科题型策略

本阶段建立集中式学科定义，禁止在多个文件散落硬编码。

至少包含：

```js
{
  math: {
    defaultQuestionType: "general",
    supportedQuestionTypes: [...现有数学题型...]
  },
  chinese: {
    defaultQuestionType: "general",
    supportedQuestionTypes: ["general"]
  },
  english: {
    defaultQuestionType: "general",
    supportedQuestionTypes: ["general"]
  }
}
```

本阶段的语文、英语只允许通用题型，不提前定义未经确认的阅读、作文、听力等枚举。

创建或更新题目时：

- 学科必须是 `math`、`chinese`、`english`。
- 题型必须属于对应学科的允许列表。
- 学科创建后不允许通过普通修改接口改变。
- 不允许仅靠标签更改题目学科。

### 后续扩展边界

后续学科专用字段应使用扩展结构，不继续向 `mistakes` 主表堆大量可空字段。

未来可增加：

```text
question_materials
question_groups
chinese_question_details
english_question_details
```

本任务不创建这些表和接口，避免未确认字段提前固化。

## API 学科必填策略

本任务采用严格学科契约：

- 现有历史数据迁移为 `math`。
- 新旧客户端发起题库读写时都必须显式传入 `subject`。
- 后端不得为新请求默认补 `math`。
- 缺少 `subject` 返回 `400`，错误码 `QUESTION_SUBJECT_REQUIRED`。
- 非法 `subject` 返回 `400`，错误码 `QUESTION_SUBJECT_INVALID`。
- 这是有意的破坏性接口调整，旧客户端必须同步修改。
- 原始附件文件上传只保存文件、不创建题目，可以不携带学科；但在发起 OCR、扫描任务或手工新增题目时必须已经显式传入学科。

### 题目列表

扩展：

```text
GET /api/questions?subject=math
```

必填查询参数：

```text
subject=math|chinese|english
```

规则：

- `subject` 必填，缺失返回 `400 QUESTION_SUBJECT_REQUIRED`。
- 仅返回当前学生、指定学科题目。
- 保留现有 `category` 和 `tag` 筛选。
- 学科与分类、标签使用 `AND` 组合。
- 返回的 `Question` 增加 `subject`。

### 错题兼容列表

扩展：

```text
GET /api/mistakes?subject=math
```

- `subject` 必填，缺失返回 `400 QUESTION_SUBJECT_REQUIRED`。
- 内部继续复用统一题库查询。
- 返回题目增加 `subject`。

### 题目详情

```text
GET /api/questions/{id}
```

- 返回 `subject`。
- 题目详情、标签、小问、附件等结构不变。

### 手工创建题目

```text
POST /api/mistakes
```

请求必须包含：

```json
{
  "subject": "math"
}
```

规则：

- `subject` 必填，不设置默认值。
- 缺少或非法 `subject` 时返回 `400`，不得创建题目。
- 保存到 `mistakes.subject`。
- 题型按学科策略校验。
- 当前语文、英语只接受通用题型，但可以录入基础文字、图片和答案。
- 不自动调用数学诊断来补全语文、英语内容。

### 修改题目

```text
PATCH /api/mistakes/{id}
POST /api/mistakes/{id}/update
```

- 学科不可修改。
- 修改题型时按原题学科校验。
- 现有内容变更重置掌握进度规则保持不变。

### 题库标签

扩展：

```text
GET /api/question-tags?subject=math
```

规则：

- `subject` 必填，缺失返回 `400 QUESTION_SUBJECT_REQUIRED`。
- 只聚合当前学生、指定学科题目的标签。
- 标签数量、排序和规范化规则不变。
- `PUT /api/questions/{id}/tags` 不改变题目的学科。

### 复习

扩展以下接口：

```text
GET /api/review/next?subject=math
GET /api/review/queue?subject=math
GET /api/review/{id}
```

规则：

- `next` 和 `queue` 的 `subject` 必填，缺失返回 `400 QUESTION_SUBJECT_REQUIRED`。
- 只选择指定学科到期的题目。
- `GET /api/review/{id}` 返回真实 `subject`。
- 作答、判题、掌握证据和排期逻辑继续共用。
- 数学专用提示、追问和解析接口必须拒绝非数学题，返回明确错误，避免数学 Agent 处理语文或英语题。

### 数学学习统计

检查并修改所有现有数学功能的数据源，确保显式按数学过滤，至少包括：

- 首页数学任务摘要
- 数学待复习数量
- 已掌握和练习中数量
- 每日、每周和知识反馈
- 数学复习队列
- 电子墨水屏数学题包
- 知识库和数学诊断只读取数学题

本任务不改变现有返回结构，只保证未来加入其他学科后统计不会串科。

### 拍照扫描

本阶段只建立学科字段，不宣称已经支持语文、英语 OCR。

扩展：

```text
POST /api/questions/scans
```

请求必须包含 `subject`：

```json
{
  "subject": "math",
  "scanMode": "multi",
  "attachmentIds": [1]
}
```

规则：

- `subject` 必填，不设置默认值。
- 缺少或非法 `subject` 时返回 `400`，不得创建扫描任务。
- 在 `question_scan_tasks` 增加 `subject`。
- 扫描任务详情返回 `subject`。
- 扫描导入生成正式题目时写入该学科。
- 本阶段非数学扫描返回明确的“当前学科识别尚未开放”错误，不能继续调用六年级数学提示词。
- `POST /api/attachments/{id}/ocr-boxes` 和
  `POST /api/attachments/{id}/ocr-boxes/confirm` 必须显式传入 `subject`。
- 本阶段 OCR 只允许数学，直到学科提示词和验证数据完成。

## 核心查询要求

所有直接读取题库的公共方法增加 `subject` 条件：

- 题目列表
- 错题兼容列表
- 待复习和到期查询
- 已掌握、练习中、待巩固统计
- 标签聚合
- 电子墨水屏数学题包
- 诊断和辅导题源
- 首页统计

禁止使用以下方式实现学科隔离：

- 依赖标签过滤。
- 在内存中取全量后过滤。
- 让调用方各自判断。
- 将学科拼接到知识点或题型。

## 数据库迁移

新增迁移版本，完成：

1. `mistakes.subject`：迁移时把历史数据回填为 `math`，最终列必须为
   `NOT NULL`，且不保留数据库默认值。
2. `question_scan_tasks.subject`：迁移时把历史任务回填为 `math`，最终列
   必须为 `NOT NULL`，且不保留数据库默认值。
3. 题目学科组合索引。
4. 扫描任务学科索引或必要的查询索引。

迁移必须：

- 保留全部现有数据。
- 幂等、可回滚。
- 旧数据库升级测试通过。
- 备份恢复正常。

不新增题目专用扩展表。

## OpenAPI

同步更新：

- `Question.subject`
- `CreateMistakeInput.subject`
- `QuestionScan.subject`
- `CreateQuestionScanInput.subject`
- 题目列表 `subject` 参数
- 错题兼容列表 `subject` 参数
- 标签列表 `subject` 参数
- 复习 next/queue `subject` 参数
- 相关错误说明

## 必测场景

### 迁移兼容

- 全新数据库 schema 正确。
- 旧数据库升级后现有题目全部为 `math`。
- 现有附件、标签、小问和复习排期不丢失。
- 最终表结构中两个 `subject` 列均没有默认值。

### 强制学科

- 旧客户端调用题目列表但不传 `subject` 返回 `400`。
- 旧客户端新增题目但不传 `subject` 返回 `400`。
- 旧客户端创建扫描任务但不传 `subject` 返回 `400`。
- OCR 题框请求不传 `subject` 返回 `400`。
- 标签列表和复习队列不传 `subject` 返回 `400`。
- 不存在的学科值返回 `400`。
- 以上失败均不得读取或写入默认数学数据。

### 学科隔离

- 创建数学、语文、英语通用题各一道。
- 按学科查询分别只返回对应题目。
- 分类和标签组合筛选正确。
- 标签建议数量按学科隔离。
- 语文题不会进入数学复习队列。
- 语文题不会计入数学待复习、掌握率和错题统计。
- 电子墨水屏数学页面不包含语文、英语题。

### 更新限制

- 不能通过普通修改接口改变题目学科。
- 数学题只能使用数学允许的题型。
- 语文、英语当前只能使用本阶段允许的通用题型。

### 扫描

- 扫描任务保存并返回 `subject=math`。
- 扫描导入的数学题带 `subject=math`。
- 请求语文或英语扫描得到明确 400，不调用数学提示词。

### 复习

- 数学复习队列只返回数学题。
- 非数学题不能调用数学提示和追问 Agent。
- 作答与掌握排期仍按题目 ID 正常工作。

## 不在本阶段定义

- 语文专用题型枚举。
- 英语专用题型枚举。
- 阅读理解父材料。
- 听力音频。
- 作文评分。
- 新学科 OCR。
- 新学科知识库。
- 前端按学科切换题库。

这些必须作为后续独立任务，在需求确认后分别设计。

## 交付

报告：

- 分支
- 提交
- 后端 `dev` 合并结果
- 数据库迁移版本
- API 变更
- 现有数学功能兼容结果
- 全量测试结果
- 明确未实现项和风险

不要报告无关过程，不修改前端，不合并 `main`。
