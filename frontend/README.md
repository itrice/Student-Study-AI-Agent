# 学生端 Web

面向学生的新版前端，当前已接入语文字词训练营 API；数学和英语页面仍为占位。

## 技术栈

- SvelteKit + Svelte 5 + TypeScript
- Vite
- `@sveltejs/adapter-static` 静态构建
- Web App Manifest + 手写 service worker
- Capacitor 基础配置，供后续封装 Android、iOS 和平板应用

本阶段不生成 `android/` 或 `ios/` 原生平台目录。

## 命令

```powershell
pnpm --filter student-web dev
pnpm --filter student-web check
pnpm --filter student-web build
pnpm --filter student-web check:pwa
```

静态产物位于 `frontend/build`，Capacitor 的 `webDir`（相对 `frontend/` 为 `build`）
指向同一目录。

## 环境变量

- `VITE_API_BASE_URL`：API 基址，默认同源 `/api`。
- `VITE_API_PROXY_TARGET`：仅开发服务器使用的 `/api` 代理目标，默认
  `http://127.0.0.1:3000`。
- `VITE_LEGACY_APP_URL`：旧版系统配置入口。未配置时页面只显示文字提示，不生成链接。

## 路由

- `/`：学生首页
- `/practice`：练习占位页
- `/mistakes`：错题占位页
- `/profile`：我的占位页
- `/parent`：家长入口占位页
- `/chinese`：语文字词训练营

## 与旧版关系

根目录 `public/` 是当前线上 Node 服务使用的旧版前端，本阶段保持不变。新学生端完成业务接入、
部署切换和兼容验收后，才能替换旧入口。
