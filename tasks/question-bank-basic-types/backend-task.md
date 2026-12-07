# 后端任务：题库基础题型与计算题组

## 执行边界

仓库：`D:\Andy\Projects\Student-Study-AI-Agent`

执行者：`dev1`

- 只修改后端。
- 不修改前端仓库。
- 从最新 `dev` 创建独立功能分支。
- 只合并到后端 `dev`。
- 不合并 `main`，不通知 QA，不手工部署。

## 前置契约

题目和扫描接口已经强制要求 `subject`。

本任务不得重新引入默认学科。

## 题型迁移

现有题型白名单：

```text
general
single_choice
multiple_choice
true_false
fill_blank
short_answer
proof
drawing
composite
```

新增：

```text
calculation
word_problem
```

最终题型集合：

```text
general
calculation
word_problem
short_answer
fill_blank
single_choice
multiple_choice
true_false
proof
drawing
composite
```

迁移规则：

- 现有 `general` 保持 `general`。
- 不自动把旧 `short_answer` 改成应用题或问答题。
- 不自动推断旧题题型。
- 新建和 OCR 导入时可显式选择新类型。

## 计算题布局

`mistakes` 增加：

```sql
calculation_layout TEXT
  CHECK(calculation_layout IN ('horizontal', 'vertical', 'stepwise'))
```

允许 `NULL`。

约束：

- 仅 `question_type = 'calculation'` 时允许非空。
- 其他题型必须为 `NULL`。
- 更新题型时必须同步校验布局。

## 题组数据

新增表：

```sql
CREATE TABLE question_groups (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  student_id INTEGER NOT NULL,
  subject TEXT NOT NULL
    CHECK (subject IN ('math', 'chinese', 'english')),
  title TEXT NOT NULL DEFAULT '',
  group_type TEXT NOT NULL DEFAULT 'general'
    CHECK (group_type IN ('calculation_set', 'reading_set', 'general')),
  source_attachment_id INTEGER,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY(student_id) REFERENCES students(id) ON DELETE CASCADE,
  FOREIGN KEY(source_attachment_id) REFERENCES attachments(id) ON DELETE SET NULL
);

CREATE TABLE question_group_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  group_id INTEGER NOT NULL,
  question_id INTEGER NOT NULL,
  position INTEGER NOT NULL CHECK (position > 0),
  created_at TEXT NOT NULL,
  FOREIGN KEY(group_id) REFERENCES question_groups(id) ON DELETE CASCADE,
  FOREIGN KEY(question_id) REFERENCES mistakes(id) ON DELETE CASCADE,
  UNIQUE(group_id, question_id),
  UNIQUE(question_id)
);
```

规则：

- 一道题最多属于一个题组。
- 题组和学生、学科一致。
- 题组不保存掌握状态和复习时间。
- 删除题组时题目不删除，只移除组织关系。

因此实际外键建议使用：

- `group_id` 级联；
- `question_id` 删除时级联删除成员关系；
- 删除题组前先保留题目，仅删除成员关系。

如果 SQLite 外键行为无法同时满足级联规则，应在 repository 事务中显式处理，并增加测试。

## 题组 API

### 创建题组

```text
POST /api/question-groups
```

请求：

```json
{
  "subject": "math",
  "title": "口算练习 1",
  "groupType": "calculation_set",
  "sourceAttachmentId": 12
}
```

### 读取题组

```text
GET /api/question-groups/{id}
```

返回：

```json
{
  "id": 8,
  "subject": "math",
  "title": "口算练习 1",
  "groupType": "calculation_set",
  "questionCount": 20,
  "questions": []
}
```

### 题组加题

```text
POST /api/question-groups/{id}/items
```

请求：

```json
{
  "questionIds": [101, 102, 103]
}
```

规则：

- 题目学科必须与题组一致。
- 题目不能已经属于其他题组。
- 按请求顺序追加 position。

### 移出题组

```text
DELETE /api/question-groups/{id}/items/{questionId}
```

- 只解除组织关系，不删除题目。

### 更新和删除题组

```text
PATCH /api/question-groups/{id}
DELETE /api/question-groups/{id}
```

- 首期可仅支持标题和类型修改。
- 删除题组保留全部题目。

## 题库 API

`Question` 增加：

```text
questionType
calculationLayout
groupId
groupPosition
groupTitle
```

`GET /api/questions` 增加可选：

```text
questionType=calculation|word_problem|...
grouped=true|false
```

规则：

- 学科仍然必填。
- `grouped=true` 时按题组展示；散题仍单独返回。
- 返回掌握状态、题组信息和附件。

手动新增和修改接口：

- 接受 `questionType`。
- `calculation` 接受 `calculationLayout`。
- 非计算题携带布局时返回 `400`。
- OCR 导入时同样校验。

## OCR / Agent

新增题型应加入 OCR 分析 schema：

- 计算题识别为 `calculation`。
- 竖式计算同时返回 `calculationLayout=vertical`。
- 应用题返回 `word_problem`。
- 问答题返回 `short_answer`。
- 填空题返回 `fill_blank`。
- 选择题返回 `single_choice` 或 `multiple_choice`。

无法可靠区分时保持 `general` 并标记待确认。

扫描导入支持：

- `questionGroupId`
- 或自动创建题组。

推荐：

- 一个扫描任务可指定现有题组，或在导入时创建新题组。
- 同一导入批次的多道计算题默认进入一个 `calculation_set`。

## 竖式计算数据

首期不新增结构化竖式 AST。

每道竖式计算题保存：

- 算式文字，如 `324 ÷ 6`。
- 最终学生答案。
- 正确答案。
- 学生演算图片附件，`kind=answer`。
- 原题裁剪图和区域。
- `calculationLayout=vertical`。

规则：

- 最终答案单独结构化保存。
- 学生竖式过程通过图片保留。
- 不要求 OCR 输出带空格的竖式文本。

## 迁移

新增迁移版本：

- 扩展或重建 `question_type` 允许值。
- 增加 `calculation_layout`。
- 创建 `question_groups`。
- 创建 `question_group_items`。

迁移需保留旧数据。

## 必测场景

- 现有题型全部保留。
- 新增 calculation 和 word_problem。
- 计算题三种布局通过。
- 非计算题携带布局被拒绝。
- 旧 general 不自动分类。
- 创建、读取、更新、删除题组。
- 题目不能同时属于两个题组。
- 删除题组后题目仍存在。
- 题组学科与题目学科不一致时拒绝。
- 题库可按题型筛选。
- 题库可返回题组和组内顺序。
- OCR 导入可创建题组并关联子题。
- 竖式计算保存最终答案和 answer 附件。
- 现有题库、标签、复习和扫描测试不回归。

## 交付

报告：

- 分支
- 提交
- 后端 `dev` 合并结果
- 迁移版本
- API
- 测试结果
- 数据迁移结果
- 明确未实现项
