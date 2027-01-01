---
title: "Java 版本过低（class file 版本过高）"
fingerprint:
  - "java.lang.UnsupportedClassVersionError: <class> has been compiled by a more recent version of the Java Runtime (class file version XX.0), this version ... recognizes ... up to YY.0"
  - "java.lang.IllegalArgumentException: Unsupported class file major version 65"
  - "org.objectweb.asm.ClassReader.<init>(ClassReader.java:199)"
  - "java.lang.unsupportedclassversionerror: net/minecraft/client/main/main has been compiled by a more recent version of the java runtime (class file version 65.0),"
  - "java.lang.unsupportedclassversionerror: net/minecraft/client/main/main has been compiled by a more recent version of the java runtime (class file version 69.0),"
  - "java.lang.unsupportedclassversionerror: net/minecraft/client/main/main has been compiled by a more recent version of the java runtime (class file version 61.0),"
  - "[main/info]: [java.lang.throwable:printstacktrace:682]: caused by: java.lang.unsupportedclassversionerror: net/minecraft/util has been compiled by a more recent version of the java runtime (class file version 65.0), this version of the java"
aliases:
  - "Unsupported class file major version"
  - "Unsupported class file major version 65"
  - "has been compiled by a more recent version"
  - "class file version 65.0"
  - "caused by: java.lang.unsupportedclassversionerror: net/devtech/arrp/arrp has been compiled by a more recent version of the java runtime (class file version 69.0"
  - "caused by: java.lang.unsupportedclassversionerror: net/minecraft/client/main/main has been compiled by a more recent version of the java runtime (class file ver"
  - "caused by: java.lang.unsupportedclassversionerror: com/ishland/c2me/opts/accel/opencl/wrapper/modwrapper has been compiled by a more recent version of the java"
  - "[main/info]: [java.lang.throwable:printstacktrace:682]: caused by: java.lang.unsupportedclassversionerror: net/minecraft/util has been compiled by a more recent version of the"
  - "java.lang.unsupportedclassversionerror: net/minecraft/client/main/main has been compiled by a more recent version of the java runtime (class file version 65.0),"
  - "java.lang.unsupportedclassversionerror: net/minecraftforge/bootstrap/forgebootstrap has been compiled by a more recent version of the java runtime (class file version v"
  - "caused by: java.lang.unsupportedclassversionerror: com/ishland/c2me/opts/accel/opencl/wrapper/modwrapper has been compiled by a more recent version of the java runtime (class file version 65.0) "
category: "java"
severity: "crash"
log_type: [fcl, pcl, vanilla]
launcher: [FCL, PCL, ZL]
mc_version: "unknown"
java_version: "按日志"
related_mods: []
count: 408
confidence: "high"
status: "reviewed"
---

# Java 版本过低（class file 版本过高）

## 问题表现

有两种容易混淆的情况。

### 情况 A：Java 运行时版本过低

```text
java.lang.UnsupportedClassVersionError: <class> has been compiled by a more recent version of the Java Runtime (class file version 65.0), this version of the Java runtime only recognizes class file versions up to ...
```

这表示类文件要求的 Java 比当前运行时新。目标 Java 版本应结合日志中的 `class file version` 与当前运行时实际支持的版本推导，不要套用固定版本结论。

### 情况 B：加载器自带的 ASM 不认识当前类文件

```text
Caused by: java.lang.IllegalArgumentException: Unsupported class file major version <日志中的版本号>
  at org.objectweb.asm.ClassReader.<init>(ClassReader.java:...)
  at net.fabricmc.loader.impl.game.minecraft.McVersionLookup.fromAnalyzer(McVersionLookup.java:...)
```

Fabric Loader 携带的 ASM 版本过旧，无法解析日志中指出的 class 文件版本，因此在游戏启动前退出。应比较该类文件版本、当前 Java 与 Loader/ASM 的支持范围。

**这不是 `UnsupportedClassVersionError`，也不表示需要升级到某个固定 Java 版本。** 仅升级 Java 通常解决不了 ASM 解析器过旧的问题。

## 排查步骤

1. 先看异常类型：`UnsupportedClassVersionError` 看 Java 运行时是否过低；`IllegalArgumentException: Unsupported class file major version` 看加载器/ASM 是否过旧。
2. 看启动参数里的实际 `java` 路径和日志中的 Java 版本，不要只看实例设置。
3. 情况 A：记录日志中的 class file 版本和当前 Java 实际支持的版本，据此推导所需目标 Java，再与游戏和加载器的支持要求核对。
4. 情况 B：更新 Fabric Loader 到支持该 Minecraft/Java 组合的版本，或使用与当前 Java 匹配的游戏版本。
5. 检查整合包是否混用了旧版 Fabric Loader、旧版 ASM 或手动复制的 libraries。
6. 修改后重新启动验证，不要同时升级 Java、游戏和所有模组，否则难以判断是哪一项起了作用。

## 相关页面

- [Java 运行时损坏](/error/错误码/java-runtime-broken)
- [类链接 / 字节码错误](/error/错误码/linkageerror)
- [Mixin 兼容级别不支持](/error/错误码/mixin-compatibility-level)
- [错误速查](/error/错误速查)
