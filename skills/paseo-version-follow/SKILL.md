---
name: paseo-version-follow
description: 跟进 Paseo 上游新版本，将 fork 本地改动移植到新 tag，验证并完成 fork Windows x64 发布准备。触发词包括 Paseo 发版、升级、跟进上游、port local patches、version follow。
---

# Paseo 上游版本跟进

适用于 `D:\GitHub\paseo.me`。本 skill 规定稳定流程。逐版本经验见 [历史归档](../../handoff/20261230-handoff-version-follow-history.md)，本次状态见 `handoff/` 中最新 handoff。

## 仓库约定

- `upstream` 是 `getpaseo/paseo`，只用于获取上游。`origin` 是 `lzm04521/paseo`，fork 的推送目标。
- `local/v<版本>` 是移植工作线。`main` 是 fork 运维分支，不是上游 `main` 的镜像。
- fork 发布版本为 `<上游版本>-local.N`，版本号、工作区依赖和 lockfile 按仓库脚本同步。
- 不使用 `rebase --onto` 移植本地补丁。force-push `main` 必须单独取得用户明确授权。

## 流程

### 1. 确认起点与工作区

读取 `handoff/` 最新记录，检查 `git status`、当前分支、remote 和已有 tag。确认上一条工作线、上游新 tag、fork 发布版本序号及未完成事项。遇到未提交改动，先识别归属，不覆盖用户工作。

浅克隆只按 tag 精确获取，避免 `fetch --tags --prune` 引入大量远端分支引用：

```bash
git fetch upstream refs/tags/v<新版本>:refs/tags/v<新版本> --depth 2
git checkout -b local/v<新版本> v<新版本>
```

检查 `git merge-base`。历史不连通时先按需加深；只有确认两端 tree 等价且属于同一历史演进后，才按历史归档中的 graft 流程处理。新分支上的 fork README 从 `main` 恢复。

### 2. 盘点并评估本地改动

Git 历史是本地补丁清单的唯一权威。逐个检查上一工作线相对其上游 tag 的 commit、diff 和改动文件：

```bash
git log --oneline local/v<旧版本> --not v<旧版本>
git diff v<旧版本>..local/v<旧版本> --name-only
```

对每项改动查新版本代码、提交记录和 release notes，保存代码证据与处理结论。上游已实现的功能可丢弃，本地独有功能重新移植。结论不确定或可能改变行为时，先向用户说明并询问。

### 3. 移植

小中版本且改动正交时，可先尝试三方 merge。大版本、冲突多或 merge 结果难以核验时，从新 tag 选择性重做。每项移植均核对新旧上游结构，保留 fork 专有行为，并检查整取上游文件是否遗漏 fork 透传逻辑。

移植后检查 i18n 每个语种的上游叶子键都存在于结果中，检查重复对象键及翻译覆盖。依赖变化时运行 `npm install`。具体历史坑位和已知差异查历史归档，不把旧清单直接当作本次事实。

### 4. 验证

依改动范围执行相关检查，优先单文件测试，不运行全量测试：

```bash
npx vitest run <改动测试文件> --bail=1
npm run typecheck
npm run lint -- <改动文件>
npm run format:files -- <改动文件>
```

按需运行 i18n 资源测试、受影响 workspace 测试、配置 schema 生成和本地 Windows x64 build。遵循 `CLAUDE.md` 的命令约定。失败需归因并记录，区分本次回归、已有 fork 差异与环境问题，不把未验证写成通过。

### 5. 发布准备

确认工作线验证通过后，按仓库脚本更新根版本、内部包版本、精确依赖和 lockfile，并形成独立版本变更。对照上游 Windows 发布 workflow 检查 fork workflow 的 Node 版本和构建步骤。打与 `package.json` 完全一致的 `<上游版本>-local.N` tag 才会触发 fork CI 发布。

推送工作线、创建并推送 tag、更新 fork release 都是外部副作用。仅在用户明确要求发布时执行。把 `main` 更新到新上游 tag 并重加 fork 运维 commit 前，核对分支拓扑；force-push `main` 需单独授权。

### 6. 收尾

更新 `main` 和发布流程时，核对 fork 运维 commit、上游 workflow 清理和版本状态。生成日期化 handoff，记录起点与目标 SHA、实际保留或丢弃的改动及证据、变更范围、验证结果、发布状态和待办。最终检查 `git status` 与 diff，确认没有丢失用户改动。
