# 前端任务：家长中心语文设置

## 执行边界

仓库：`D:\Andy\Projects\Student-Study-AI-Agent-Frontend`

执行者：`dev frontend`

- 只修改前端仓库。
- 不修改后端、API、数据库、K8s、CI/CD 或部署配置。
- 只合并到前端 `dev`。
- 不合并 `main`，不通知 QA，不手工部署。

## 前置设计

继续沿用家长中心一级页面：

```text
/parent
```

以及“小步学习”的纸张简约风。

语文卡片点击后进入：

```text
/parent/chinese
```

页面标题：`语文设置`

返回入口回到家长中心。

家长中心的语文卡片：

- 保留语文暖橙主题色。
- 显示“待配置 / 已配置”真实状态和必要摘要。
- 卡片尺寸克制，为未来更多设置保留空间。
- 不出现鼠标悬浮上移、缩放或浮动效果。
- 不写冗余解释。

## 首期范围

只实现现有 API 能支撑的两项：

1. 字词教材选择。
2. 语文学习计划。

不新增语文自建词书、导入、修改、删除功能，因为当前后端只支持英语自建词书的这些能力。

不要显示不可用的按钮或虚构设置项。

## 字词教材

### 读取

```text
GET /api/vocab/textbooks?subject=chinese
GET /api/vocab/settings
```

词书列表响应：

```json
{
  "currentTextbookId": 3,
  "isDefault": false,
  "textbooks": [
    {
      "id": 3,
      "name": "人教版六年级语文",
      "kind": "textbook",
      "subject": "chinese",
      "grade": 6,
      "semester": "full"
    }
  ]
}
```

页面要求：

- 显示当前语文教材。
- 显示可用语文教材列表。
- `isDefault=true` 时说明当前为系统默认教材，但不要展示长说明。
- 没有可选教材时显示简洁空状态。

### 保存教材

```text
PUT /api/vocab/settings
```

请求：

```json
{
  "chineseTextbookId": 3
}
```

要求：

- 选择并保存后重新读取真实设置。
- 设置成功后同步刷新学习计划。
- 保存失败时保留原选择，不伪造成功。

## 语文学习计划

### 读取

```text
GET /api/vocab/training-plan?subject=chinese&textbookId={id}
```

展示真实字段：

- `textbookName`
- `totalWords`
- `remainingNewWords`
- `durationDays`
- `startedOn`
- `targetDate`
- `daysRemaining`
- `recommendedDays`
- `todayNewCount`
- `dueReviewCount`
- `activeReviewCount`
- `masteredReviewCount`

页面可以呈现：

- 总字词数
- 剩余新词
- 今日新字词
- 待复习
- 已掌握
- 计划天数和目标日期

### 保存计划

```text
PUT /api/vocab/training-plan
```

请求：

```json
{
  "subject": "chinese",
  "textbookId": 3,
  "durationDays": 40
}
```

要求：

- 只允许设置 `durationDays`，范围 1～3650。
- 未设置计划时以 `recommendedDays` 作为建议初始值，但不自动提交。
- 保存成功后重新读取计划并展示真实结果。
- 切换教材时重新读取对应计划。
- 当前教材或计划接口失败时显示简洁可操作错误。

## 页面结构

建议在 `/parent/chinese` 内使用两个清晰区块或标签：

1. `字词教材`
2. `学习计划`

如果采用标签，地址可以使用：

```text
/parent/chinese?tab=textbook
/parent/chinese?tab=plan
```

默认进入“字词教材”。

## 视觉与交互

- 标题“语文设置”使用家长中心标题体系。
- 语文学科色仅用于标签、强调和状态，不大面积铺色。
- 不使用浏览器原生控件外观。
- 保存按钮和选择控件满足移动端触控要求。
- 页面无横向溢出。
- 长教材名和长日期不能重叠或截断关键值。
- 不使用假数据。
- 不修改学生端语文训练营。

## 验证

执行：

```powershell
pnpm check
pnpm test
pnpm build
pnpm check:pwa
```

浏览器验证：

- 家长中心语文卡进入 `/parent/chinese`。
- 卡片没有悬浮位移。
- 当前语文教材读取正确。
- 切换教材后设置持久化。
- 学习计划随教材切换更新。
- 修改完成天数后重新读取结果正确。
- 空数据、接口失败和移动端布局正常。
- 没有出现当前后端不支持的语文词书新建、导入或删除入口。

## 交付

报告分支、提交、前端 `dev` 合并结果、完成能力、测试结果和风险。

不修改后端，不合并 `main`。
