---
title: "必需着色器加载失败（渲染后端能力缺失 / 不兼容）"
fingerprint:
  - "does not support required features from FeatureSet"
  - "required features"
aliases:
  - "required features"
  - "missing required features"
  - "render backend capability"
category: "shader"
severity: "crash"
log_type: [fcl, pcl, vanilla]
launcher: [FCL, PCL, ZL]
mc_version: "unknown"
java_version: "unknown"
related_mods: []
count: 0
confidence: "high"
status: "reviewed"
---

# 必需着色器加载失败（渲染后端能力缺失 / 不兼容）

## 问题表现

资源加载或进入世界时，日志明确报告当前渲染后端缺少游戏要求的能力，并可能随后列出必需着色器程序：

```text
Device <设备名> does not support required features from FeatureSet <功能集>, missing: <缺失能力列表>
Caused by: java.lang.RuntimeException: Failed to load required shader programs:
  - <游戏必需程序>
```

## 这类日志属于什么

- `required_shaders` 或 `Failed to load required shader programs` 后的最终清单属于**游戏必需程序**，不能仅凭这份清单就判定为光影包问题。
- 只有日志明确出现后端能力缺失、功能集不支持或渲染后端不兼容时，才使用本页判断为渲染后端能力问题。
- 如果日志只是普通的 GLSL 编译或链接错误，没有后端能力缺失证据，应使用[着色器编译 / 链接失败](/error/错误码/shader-compile-failed)页。
- `Failed to load required shader programs` 是最终结果；具体原因要看它前面的后端能力报告或编译错误，不能把光影通用结论当作默认原因。

## 排查步骤

1. 先区分日志证据：明确的后端能力缺失或不兼容使用本页；普通 GLSL 编译或链接失败使用编译页。
2. 查看 `does not support required features` 前后的内容，记录设备、功能集和缺失能力。
3. 更新渲染后端到支持当前游戏所要求能力的构建；若仍有问题，可用设备支持的其它渲染器做对照。
4. 核对游戏、Java 和渲染器版本是否满足各自的支持要求。
5. 暂时移除最近加入的渲染模组和资源包，用接近原版的实例验证。
6. 用启动器重新校验游戏文件，排除核心资源缺失。
7. 仍失败时，把缺失能力列表、完整日志和渲染器版本反馈给渲染器或游戏作者。

## 相关页面

- [着色器编译 / 链接失败](/error/错误码/shader-compile-failed)
- [启动时必需着色器程序缺失](/error/错误码/runtimeexception)
- [Vulkan 缺少必需特性](/error/错误码/vulkan-missing-feature)
