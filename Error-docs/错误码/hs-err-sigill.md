---
title: "JVM 非法指令崩溃（SIGILL / hs_err）"
fingerprint:
  - "# SIGILL ( <hex> ) at pc= <hex> , pid=#, tid=#"
aliases:
  - "SIGILL"
  - "EXCEPTION_ILLEGAL_INSTRUCTION"
category: "crash"
severity: "crash"
mc_version: "unknown"
java_version: "unknown"
related_mods: []
confidence: "high"
status: "reviewed"
---

# JVM 非法指令崩溃（SIGILL / hs_err）

## 问题表现

hs_err 明确报告 `SIGILL` 或 `EXCEPTION_ILLEGAL_INSTRUCTION`。这表示进程执行了当前 CPU 或运行时无法接受的指令，不是内存访问越界。

```text
# SIGILL (0x4) at pc=0x..., pid=..., tid=...
# Problematic frame:
# j  java.lang.System.registerNatives()V+0 java.base
```

## 可能原因

- Java 运行时被裁剪、补丁不完整或与设备 CPU 架构不匹配。
- 图形驱动、渲染器或其它本地库包含当前环境不支持的指令。
- JVM JIT 代码、CPU 超频或硬件稳定性问题。

## 排查步骤

1. 记录完整信号、Problematic frame、JRE 版本和 CPU 架构；不要把它改写成访问越界。
2. 换用完整、架构匹配的 Java 运行时，并更新启动器后对照。
3. 更新图形驱动与渲染器；必要时切换另一套受支持的图形后端。
4. 检查 CPU/内存超频与系统稳定性。若最小 Java 环境也触发 SIGILL，优先反馈运行时或硬件平台。
5. 仍然复现时，带完整 hs_err 和最近改动记录反馈启动器、运行时或对应本地库维护者。

## 注意事项

- `SIGILL` 不等于 `EXCEPTION_ACCESS_VIOLATION`，不能直接套用段错误或访问违例结论。
- 仅凭 `java.base` 帧或加载过的模组清单，不能排他认定某个模组是根因。
- 没有明确证据时，不要先降低内存或批量删除模组。

## 相关问题

- [JVM / 本地库崩溃（hs_err）](/error/错误码/hs-err-access-violation)
- [移动端原生崩溃（SIGSEGV / SIGABRT）](/error/错误码/sigsegv-sigabrt)
