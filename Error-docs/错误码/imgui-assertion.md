---
title: "Dear ImGui 断言失败（字体图集构建）"
fingerprint:
  - "Dear ImGui Assertion Failed"
  - "imgui.moulberry92.ImFontAtlas.build"
  - "ImFontAtlas.nBuild"
category: "crash"
severity: "crash"
log_type:
  - "fcl"
  - "pcl"
  - "vanilla"
related_mods: []
confidence: "medium"
status: "reviewed"
---

# Dear ImGui 断言失败（字体图集构建）

## 问题表现

日志出现 `Dear ImGui Assertion Failed`，调用栈经过 `ImFontAtlas.build` 或 `ImFontAtlas.nBuild`，随后指向调用字体图集的模组。

## 可能原因

- 使用 ImGui 的模组在构建界面字体时遇到不支持或损坏的字体数据。
- 该模组、字体资源或界面扩展与当前游戏版本不兼容。
- Mixin 的 `ClassNotFoundException` 警告可能只是可选兼容目标探测，不能单独据此判断缺少前置。

## 解决方法

1. 根据断言栈中 `ImFontAtlas.build` 后面的第一个模组帧，更新或回退负责调用的模组。
2. 暂时关闭自定义字体、字体资源包和界面扩展，再用实例副本验证。
3. 若仍复现，附上断言位置、完整调用栈、模组版本和 `latest.log`，反馈给对应模组作者。

## 还解决不了怎么办

先保留原实例和存档，用副本逐项关闭最近添加的字体或界面内容；不要仅凭早期的可选 Mixin 警告删除渲染前置。
