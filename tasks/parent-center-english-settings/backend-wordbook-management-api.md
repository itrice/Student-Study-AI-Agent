# 后端任务：英语词书修改与删除 API

## 结论

当前 `dev` 已有：

- `GET /api/vocab/textbooks`
- `POST /api/vocab/textbooks`
- `POST /api/vocab/textbooks/{id}/import`

当前没有词书修改、删除接口。

## 执行边界

仓库：`D:\Andy\Projects\Student-Study-AI-Agent`

从最新 `dev` 创建功能分支，完成后只合并到 `dev`。

不修改前端，不合并 `main`，不通知 QA，不手工部署，不修改 K8s/CI/CD。

## 产品范围

只允许修改、删除用户自建英语词书。

内置英语教材和系统预置教材不允许修改或删除。判断依据为：

```text
textbooks.source_key LIKE 'vocab-wordbook:%'
```

不可通过修改接口改变词书类型、学科或来源。

## 修改词书

`PATCH /api/vocab/textbooks/{id}`

请求：

```json
{
  "name": "六年级核心词汇",
  "grade": 6,
  "semester": "upper"
}
```

字段：

| 字段 | 必填 | 规则 |
|---|---:|---|
| `name` | 否 | 1～80 个字符；去除首尾空格 |
| `grade` | 否 | 1～12，或 `null` |
| `semester` | 否 | `full`、`upper`、`lower`，或 `null` |

规则：

- 至少提供一个可修改字段。
- `null` 年级按现有创建逻辑存为 `0`。
- `null` 学期按现有创建逻辑存为 `full`。
- 只允许英语学科的自建词书。
- 内置教材返回 `409`，错误码 `VOCAB_WORDBOOK_PROTECTED`。
- 词书不存在或不是英语词书返回 `404`。
- 参数非法返回 `400`。
- 更新后返回与词书列表一致的对象：

```json
{
  "id": 12,
  "name": "六年级核心词汇",
  "kind": "wordbook",
  "subject": "english",
  "grade": 6,
  "semester": "upper"
}
```

## 删除词书

`DELETE /api/vocab/textbooks/{id}`

请求头：

```text
X-Confirm-Delete: DELETE_VOCAB_WORDBOOK
```

缺少确认头返回 `400`。

规则：

- 只允许删除英语学科的自建词书。
- 内置教材返回 `409`，错误码 `VOCAB_WORDBOOK_PROTECTED`。
- 词书不存在返回 `404`。
- 删除在单个事务中完成。
- 如果被删除词书是英语当前学习词书，清空 `vocab_settings.english_textbook_id`。
- 删除该词书的训练计划、单元、课文、英语词条 occurrence。
- 处理与词书 occurrence 关联的 `vocab_items`：
  - 同一单词在其他词书仍有 occurrence 时保留学习条目，并改挂到其他 occurrence。
  - 没有其他 occurrence 时删除学习条目；对应复习事件由外键级联删除。
  - 不允许留下指向已删除 occurrence 的孤儿关系。
- 共享的 `en_terms` 主词条保留，不删除其他词书仍在使用的单词。
- 内置教材、其他自建词书和无关学习记录不得受影响。

成功响应：

```json
{
  "deleted": true,
  "textbookId": 12
}
```

## 实现要求

- 在 `src/vocab/store.js` 增加明确的数据层方法。
- 在 `src/server.js` 注册 PATCH、DELETE 路由。
- 在 `src/openapi.js` 新增路径、请求体、响应和错误定义。
- 复用现有错误转换，不泄露 SQL 错误。
- 不新增数据库表；优先利用现有外键和事务。
- 如现有索引不足，只添加必要索引。
- 保持现有 GET/POST/import 行为不变。

## 必测场景

- 修改名称、年级、学期并重新读取正确。
- 只修改任一单个字段。
- 非法名称、非法年级、非法学期返回 `400`。
- 内置英语教材修改/删除返回 `409`。
- 不存在词书返回 `404`。
- 删除缺少确认头返回 `400`。
- 删除当前选中词书后英语当前词书回退到现有默认规则。
- 删除词书后列表、目录、训练计划不包含该词书。
- 删除词书后所有 occurrence 和 wordbook 单元被清理。
- 仅属于该词书的学习条目及复习事件被清理。
- 同时存在于其他词书的单词保留学习条目并安全改挂。
- 其他词书、内置教材、掌握状态和复习记录未被误删。
- OpenAPI、路由文档与已有全量测试通过。

## 交付

报告分支、提交、`dev` 合并结果、两个接口、删除数据处理结果、测试结果和明确风险。

不合并 `main`，不通知 QA，不手工部署。
