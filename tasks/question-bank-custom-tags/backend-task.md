# 后端任务：题库自定义标签

## 执行边界

仓库：`D:\Andy\Projects\Student-Study-AI-Agent`

从最新 `dev` 创建 `codex/question-tags-api`，完成后只合并到 `dev`。

不合并 `main`，不通知 QA，不手工部署，不修改 K8s、CI/CD 或其他产品功能。

本任务只实现标签数据、接口、OpenAPI 和自动化测试。现有拍照导入前端由前端任务处理。

## 现有基础

- `src/migrations.js` 已有 `question_tags` 表：
  - `question_id`
  - `tag`
  - `normalized_tag`
  - `created_at`
  - `UNIQUE(question_id, normalized_tag)`
- `src/database.js` 的 `Question` 详情已经返回 `tags`。
- `src/openapi.js` 的 `Question` 已声明 `tags`。
- 目前缺少：
  - 标签查询接口
  - 单题标签写入接口
  - 题库标签筛选
  - 题库列表批量返回标签
  - 拍照导入标签参数

继续使用现有 `question_tags`，不新增独立标签主表。

## 数据规则

实现一个可复用的标签规范化函数：

1. 输入必须是字符串。
2. 拒绝换行、回车和控制字符。
3. 使用 Unicode NFKC。
4. 去除首尾空格。
5. 将连续空白压缩为单个半角空格。
6. 显示名称保留 NFKC 和空格压缩后的形式。
7. `normalized_tag` 在显示名称基础上转为小写。
8. 显示名称长度必须为 1～20 个 Unicode 字符。
9. 空白或非法名称返回 `400`。

同一请求内按 `normalized_tag` 去重，保留第一次出现的显示名称。

添加一个索引以提高按规范化标签查询的性能：

```sql
CREATE INDEX IF NOT EXISTS idx_question_tags_normalized
ON question_tags(normalized_tag, question_id);
```

迁移必须兼容已有数据库，不丢失现有 `question_tags` 数据。

## Repository 要求

### 标签写入

新增或扩展 repository 方法，实现：

- 校验整组标签。
- 在同一事务中替换指定题目的标签关联。
- 空数组表示删除该题的全部标签。
- 返回更新后的完整题目。
- 题目不存在时返回明确的可映射为 `404` 的错误。
- 任一个标签非法时，不保存任何标签。
- 同一题重复规范化标签只保存一条。

### 标签查询

新增方法查询当前学生实际使用的标签：

- 按 `normalized_tag` 聚合。
- 返回规范显示名称。
- 返回题目数量。
- 返回最后使用时间。
- 支持可选模糊查询。
- 支持限制返回数量。
- 按题目数量降序，再按标签名称升序。

规范显示名称使用该规范化标签最早保存的显示形式，避免大小写或空格变体导致列表重复。

查询必须关联当前学生题目，不能返回其他学生的标签。

### 题库列表

扩展 `listQuestions`：

- 新增可选 `tag` 筛选。
- 标签按规范化名称精确匹配。
- 与现有 `category` 筛选使用 `AND` 组合。
- 每道返回的 `Question` 必须包含 `tags: string[]`。
- 标签应批量读取，不允许逐题 SQL 查询导致 N+1。
- 保持现有排序、附件和小问摘要行为。

### 扫描导入

扩展 `importQuestionScan` 与 repository 导入方法：

- 新增可选 `tags` 参数。
- 默认空数组。
- 最多 5 个，按统一规则规范化、去重。
- 标签参数在开始逐题导入前统一校验。
- 非法标签返回 `400`，不得导入任何候选。
- 每个候选建题与标签关联必须在同一事务内完成。
- 某个候选失败时不得残留该候选的标签关联。
- 首次成功导入时，把标签关联到新题。
- 候选为 `already_imported` 时，不重复建题，但把请求标签合并到原题。
- 导入结果中的每一项增加实际 `tags`。

## HTTP 接口

### 1. 查询标签

`GET /api/question-tags?query=复习&limit=20`

参数：

| 参数 | 必填 | 规则 |
|---|---:|---|
| `query` | 否 | 最长 20 个字符；按规范化名称包含匹配 |
| `limit` | 否 | 默认 20，范围 1～50 |

响应：

```json
{
  "total": 2,
  "tags": [
    {
      "name": "期末复习",
      "questionCount": 12,
      "lastUsedAt": "2026-12-03T08:00:00.000Z"
    },
    {
      "name": "重点复习",
      "questionCount": 5,
      "lastUsedAt": "2026-12-02T13:20:00.000Z"
    }
  ]
}
```

### 2. 设置单题标签

`PUT /api/questions/{id}/tags`

请求：

```json
{
  "tags": ["期末复习", "易错题"]
}
```

规则：

- `tags` 必填且必须是数组。
- 允许空数组。
- 最多 10 个。
- 完整替换该题当前标签。
- 成功返回更新后的完整 `Question`。
- 题目不存在返回 `404`。
- 标签非法返回 `400`。

成功响应至少包含：

```json
{
  "id": 18,
  "tags": ["期末复习", "易错题"]
}
```

### 3. 按标签筛选题库

扩展 `GET /api/questions`：

```text
GET /api/questions?category=mistake&tag=期末复习
```

新增参数：

| 参数 | 必填 | 规则 |
|---|---:|---|
| `tag` | 否 | 最长 20 个字符；规范化后精确匹配 |

每个列表项加入：

```json
{
  "tags": ["期末复习"]
}
```

保留现有 `total` 和 `questions` 响应外壳。

### 4. 拍照导入时设置标签

扩展 `POST /api/questions/scans/{id}/import`

请求示例：

```json
{
  "candidateIds": [21, 22, 23],
  "confirmIncomplete": false,
  "tags": ["期末复习"]
}
```

规则：

- `tags` 可选，默认空数组。
- 最多 5 个。
- 新标签自动创建，已有标签按规范化名称复用。
- 校验失败返回 `400`。
- 每项结果增加实际标签：

```json
{
  "candidateId": 21,
  "status": "imported",
  "questionId": 108,
  "tags": ["期末复习"]
}
```

## OpenAPI

同步更新 `src/openapi.js`：

- `QuestionList` 中每个 `Question` 含 `tags`。
- 新增 `TagSummary`、`TagList`。
- 新增 `SetQuestionTagsInput`。
- 新增 `/api/question-tags`。
- 新增 `/api/questions/{id}/tags`。
- `/api/questions` 增加 `tag` 查询参数。
- `ImportQuestionScanInput` 增加 `tags`。
- 导入响应示例和错误说明同步。
- OpenAPI 文档测试必须覆盖新增路径和 schema。

## 必测场景

- 中文标签可新增、读取、移除。
- 英文大小写标签规范化后去重。
- 连续空格和 Unicode NFKC 等价标签去重。
- 空标签、纯空白、换行、超过 20 字符拒绝。
- 单题超过 10 个标签拒绝。
- 设置空数组清空标签。
- 非法标签整体失败，原标签不变。
- 标签查询数量正确。
- 标签最后使用后可以正确显示。
- 移除全部关联后标签从建议列表消失。
- `GET /api/questions?tag=...` 与分类同时筛选正确。
- 题库列表返回标签且没有 N+1。
- 批量导入把同一标签应用到全部成功题目。
- 部分候选失败时，成功题目仍有标签，失败项无标签残留。
- `already_imported` 不重复建题，标签合并幂等。
- 删除题目后标签关联通过外键自动清理。
- OpenAPI 文档校验通过。

## 验证命令

先检查仓库实际脚本，再执行等价命令：

```powershell
npm test
npm run check
```

如果仓库以 `pnpm` 为准，则使用现有 `pnpm` 脚本。不得为测试临时引入新依赖。

## 交付

报告：

- 分支
- 提交
- `dev` 合并结果
- 新增和修改的接口
- 迁移说明
- 自动化测试结果
- 未完成项或明确风险

不要报告无关过程，不要执行 `main` 合并或部署。
