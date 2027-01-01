---
title: "Mixin 兼容级别不支持"
fingerprint:
  - "The requested compatibility level"
  - "could not be set"
  - "Level is not supported by the active JRE or ASM version"
aliases:
  - "requested compatibility level"
  - "MixinInitialisationError"
  - "MixinEnvironment.setCompatibilityLevel"
  - "MixinConfig.initCompatibilityLevel"
category: "mixin"
severity: "crash"
log_type: [fcl, pcl, vanilla]
launcher: [FCL, PCL, ZL]
mc_version: "unknown"
java_version: "按日志"
related_mods: []
count: 0
confidence: "high"
status: "reviewed"
---

# Mixin 兼容级别不支持

## 问题表现

启动早期崩溃，日志类似：

```text
Caused by: org.spongepowered.asm.launch.MixinInitialisationError: Error initialising mixin config <配置文件>
Caused by: java.lang.IllegalArgumentException: The requested compatibility level <日志中的兼容级别> could not be set. Level is not supported by the active JRE or ASM version (<实际 JRE>, <实际 ASM 版本>)
```

## 这类日志属于什么

这是 **Mixin 配置与当前运行环境不兼容**，不是 `UnsupportedClassVersionError`。

- 模组的 Mixin 配置要求使用日志中 `requested compatibility level` 指出的兼容级别。
- 同一行错误还会给出当前实际生效的 JRE 与 ASM 版本，应以这些运行环境信息为准。
- Mixin 无法按配置初始化，因此在加载阶段直接退出。

这里的兼容级别是 Mixin/ASM 的配置名称，不等于直接要求把所有游戏都改成某一个固定 Java 版本。应结合日志中的实际兼容级别、JRE、ASM 版本，以及游戏和加载器的支持要求处理。

## 排查步骤

1. 记录日志中实际请求的兼容级别、`active JRE` 和 ASM 版本，不要只看启动器安装了哪些 Java。
2. 按 Minecraft 与加载器的支持要求选择 Java，并确认模组构建支持该运行环境。
3. 如果模组明确要求更高的兼容级别，再确认所用游戏版本和加载器是否允许对应运行时。
4. 检查是否混用了其他 Minecraft 版本的模组或 Mixin 配置。
5. 不要只升级 ASM 库或手动修改 jar 里的 Mixin 配置来绕过。
6. 仍失败时，向模组作者提供完整异常和当前 Java、加载器、模组版本。

## 相关页面

- [Mixin 注入失败](/error/错误码/mixin-apply-failed)
- [Java 版本过低（class file 版本过高）](/error/错误码/unsupported-class-version)
- [Java 运行时损坏](/error/错误码/java-runtime-broken)
