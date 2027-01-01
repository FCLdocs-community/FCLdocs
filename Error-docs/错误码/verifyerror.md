---
title: "字节码校验失败（VerifyError）"
fingerprint:
  - "java.lang.VerifyError: Bad type on operand stack"
  - "Caused by: java.lang.VerifyError: Bad type on operand stack"
  - "java.lang.VerifyError: Bad local variable type"
  - "java.lang.VerifyError: Expecting a stackmap frame at branch target #"
aliases:
  - "Bad type on operand stack"
  - "Bad local variable type"
  - "Expecting a stackmap frame"
category: "mods"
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

# 字节码校验失败（VerifyError）

## 问题表现

加载模组或转换目标类时崩溃，日志可能给出不同的校验原因，例如：

```text
Caused by: java.lang.VerifyError: Bad type on operand stack
Exception Details:
  Location:
    <报错类与方法> @<字节码位置>: <指令>
  Reason:
    <日志中的具体类型不匹配原因>
```

```text
Caused by: java.lang.VerifyError: Bad local variable type
Exception Details:
  Location:
    <报错类与方法> @<字节码位置>: <指令>
  Reason:
    <日志中的具体局部变量类型原因>
```

`Bad type on operand stack` 通常表示操作数栈上的类型与指令要求不一致；`Bad local variable type` 表示局部变量表的类型不符合校验要求。也可能出现 `Expecting a stackmap frame at branch target` 等原因，应以日志原文和 `Exception Details` 为准。

## 这类日志属于什么

- Java 在加载类时检查字节码，发现类型、栈帧或控制流不符合要求，于是拒绝加载。
- 外层可能显示 `ServiceConfigurationError` 或 `InvocationTargetException`，真正原因在下面的 `VerifyError`。
- 常见于模组构建错误、jar 损坏、版本混装，或字节码被其他工具错误转换。
- 不能只根据异常名称认定是 Java 版本问题；先看 `Location`、`Reason` 和涉及的类或模组。

## 排查步骤

1. 从 `Location` 找到报错类，并记录完整的 `Reason` 与字节码位置。
2. 核对报错类来自游戏、加载器还是某个模组，不要仅凭某一条消息推定根因。
3. 重新获取对应组件，避免使用手动修改、重复打包或来源不明的 jar。
4. 换用与当前 Minecraft、加载器和 Java 匹配的构建。
5. 检查是否同时存在多个版本的相关模组或旧版兼容补丁。
6. 暂时移除可疑组件验证；若恢复，再向作者提供完整 `Exception Details`。
7. 不要手动改字节码或混用其他版本的 ASM 库来绕过。

## 相关页面

- [类链接 / 字节码错误](/error/错误码/linkageerror)
- [Mixin 注入失败](/error/错误码/mixin-apply-failed)
- [Java 版本过低（class file 版本过高）](/error/错误码/unsupported-class-version)
