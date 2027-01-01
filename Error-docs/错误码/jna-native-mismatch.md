---
sidebar_position: 402
---

# 系统 JNA 原生库版本不匹配

最终崩溃报告为 `Description: Loading JNA`，并给出 `Expected` 与 `Found` 两个不同版本时，游戏加载到了不兼容的系统 `libjnidispatch.so`。

## 排查

1. 先在启动器 JVM 参数中设置 `jna.nosys=true`，让游戏使用 JNA jar 自带的原生库。
2. 也可设置 `jna.boot.library.path`，指向与当前 JNA jar 版本一致的原生库目录。
3. 不要混用系统旧版 `libjnidispatch.so`；早期 OSHI `setutxent` 警告不能替代最终 JNA 版本检查。
4. 修改后重新启动，确认最终报告不再出现 `incompatible JNA native library`。
