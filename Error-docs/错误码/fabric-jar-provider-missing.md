---
sidebar_position: 403
---

# Fabric jar 文件系统提供方缺失

`ProviderNotFoundException: Provider "jar" not found` 出现在 `FileSystemUtil.getJarFileSystem`、`ModContainerImpl`、`loadAccessWideners` 调用链时，表示 Fabric Loader 无法打开模组 jar 的压缩文件系统，不等于版本 jar 首次重映射失败。

## 排查

1. 核对 Fabric Loader 与 Java zipfs/jar `FileSystemProvider` 是否完整，再重新启动。
2. 检查触发读取的模组 jar 是否为有效 ZIP；备份后逐个替换最近改动过的 jar。
3. 不要仅凭这条异常删除版本 jar 或清空重映射缓存。
4. 若仍复现，保留完整调用栈并向 Fabric Loader 或运行时维护者反馈。
