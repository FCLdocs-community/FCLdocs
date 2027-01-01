---
title: "Java 版本过新（Mixin / ASM 无法解析类文件）"
fingerprint:
  - "Unsupported class file major version 69"
  - "MixinTransformerError"
aliases:
  - "ClassMetadataNotFoundException"
  - "Mixin transformation of"
category: "java"
severity: "crash"
log_type:
  - "fcl"
  - "pcl"
  - "zl"
launcher:
  - "FCL"
  - "PCL"
  - "ZL"
mc_version: "unknown"
java_version: "25"
related_mods: []
confidence: "high"
status: "reviewed"
---

# Java 版本过新（Mixin / ASM 无法解析类文件）

## 问题表现

启动时 Mixin 在读取原版类或 JDK 类时反复失败：

```text
java.lang.IllegalArgumentException: Unsupported class file major version 69
Caused by: org.spongepowered.asm.mixin.throwables.ClassMetadataNotFoundException: net.minecraft.client.Minecraft
```

## 这类日志属于什么

- class file major version 69 对应 Java 25。
- 当前 Forge / Mixin 自带的 ASM 不认识这种类文件，因此转换失败。
- 这与“Java 版本太低，需要升级 Java”相反；连 JDK 类也命中时，不应逐个删除模组。
- 最终 `MixinTransformerError` 或 `ClassMetadataNotFoundException` 是启动失败证据，不能因为日志没有退出码就判为正常启动。
- 只有 `Unsupported class file major version` 一行、看不到 Mixin / 类元数据失败等上下文时，也可能是 Fabric Loader 或其 ASM 过旧，请对照 [Fabric Loader 或前置版本过低](/error/错误码/fabric-loader-too-old) 一起检查。

## 解决方法

1. 在启动器里把实例切换到该游戏和加载器要求的 Java。Minecraft 对 Java 的要求以 **1.20.5** 为分界线：

   | Minecraft 版本 | Java 版本 |
   | --- | --- |
   | 1.18 至 1.20.4 | Java 17 |
   | 1.20.5 至 1.21.11 | Java 21 |
   | 26.1 起 | Java 25 |

   不要再笼统地认为“1.20.x 都是 Java 17”：从 **1.20.5** 开始游戏要求改用 Java 21，装错一侧都会出现类文件版本不匹配。
2. 不要为了旧版 Forge / Mixin 强行升级加载器去追新 Java，先恢复它支持的运行时。
3. 若刚更新过 Java 或整合包，换回原来的 Java 与加载器组合做对照。
4. 更换后重新启动；这类失败发生在类转换阶段，修改模组配置不能解决 ASM 的解析能力问题。

## 还解决不了怎么办

保留日志开头的 Minecraft、Forge / NeoForge、Mixin 和 Java 版本，以及第一段 `Unsupported class file major version` 和最终 `Caused by`，反馈给整合包或加载器维护者。不要只发最后一条退出码，也不要删除 Minecraft 本体。

## 相关问题

- [Java 版本过低（UnsupportedClassVersionError）](/error/错误码/unsupported-class-version)
- [Fabric Loader 或前置版本过低（依赖解析失败）](/error/错误码/fabric-loader-too-old)
- [游戏进程异常退出](/error/错误码/process-exit)
