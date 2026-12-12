---
title: "融合加载器 Forbric（不建议使用）"
fingerprint:
  - "forbric"
  - "net.forbric.kernel"
  - "[forbric/abiaudit]"
  - "[forbric/load]"
  - "java.lang.IncompatibleClassChangeError: Method 'net.minecraftforge.fml.loading.LoadingModList net.minecraftforge.fml.loading.LoadingModList.get()' must be InterfaceMethodref constant"
aliases:
  - "Forbric 兼容性"
  - "Forbric 崩溃"
  - "Fabric Forge NeoForge 三合一加载器"
  - "Payload may not be sent to the server"
keywords:
  - "forbric"
  - "融合加载器"
  - "三合一加载器"
  - "fabric forge neoforge"
category: "mods"
severity: "blocking"
log_type:
  - "fcl"
  - "pcl"
  - "vanilla"
launcher:
  - "FCL"
  - "PCL"
  - "ZL"
mc_version: "unknown"
java_version: "unknown"
related_mods: []
confidence: "high"
status: "reviewed"
---

# 融合加载器 Forbric（不建议使用）

## 问题表现

使用 Forbric 启动时，日志里通常同时出现下面几类内容：

```text
[Forbric/AbiAudit] ... was compiled against a different NeoForge than this instance carries — 2 class(es) it names do not exist here
[Forbric/Load] 4 mod(s) did not finish loading: ...
[Forbric/Merge] carried 2 duplicated lambda name(s) from the byte merge — dropped 2 orphaned bodies
java.lang.UnsupportedOperationException: Payload tacz:client_player_draw_gun may not be sent to the server!
java.lang.IncompatibleClassChangeError: Method 'net.minecraftforge.fml.loading.LoadingModList net.minecraftforge.fml.loading.LoadingModList.get()' must be InterfaceMethodref constant
```

也可能表现为：

- 加载器已经显示“启动中”，随后在进入世界前崩溃；
- 模组列表里一部分模组没有加载成功，但启动器仍然继续启动；
- 同一个整合包在纯 Fabric / 纯 NeoForge 下正常，换成 Forbric 就报错。

## 这类日志属于什么

- Forbric 是一个把 Fabric、Forge、NeoForge 三套运行时按字节码合并进同一个游戏的融合加载器。
- 它不是“同时兼容三家”的稳定方案，而是逐个模组修补已知写法；没修补到的模组就会在合并、注入或网络阶段出错。
- 因此日志里的报错通常不是某一个模组坏了，而是**加载器层**的兼容问题。

## 为什么不建议使用

1. 三套加载器的注册表、事件总线、网络栈语义并不相同，字节码合并不能让它们真正统一。
2. 日志自己就会承认合并被降级：类层次校验不通过、匿名内部类无法搬运、重复的 lambda 名称被丢弃。
3. `AbiAudit` 会指出模组是按“另一个 NeoForge”编译的，引用的类在当前实例里不存在。
4. 依赖检查本身也可能失败（例如它自己的依赖弹窗 `Exec failed, error: 13`），然后仍然继续启动。
5. 网络包方向的冲突最典型：Fabric 的 `ClientPlayNetworking.send` 发出的客户端包，会被 NeoForge 的 `NetworkRegistry.checkPacket` 当成“要发给服务端”的包拒绝。
6. 它主要面向取消混淆后的新版本，1.20.1 / 1.21 这类模组生态最完整的版本无法可靠回移。

## 常见报错对照

| 日志特征 | 含义 |
| --- | --- |
| `Payload ... may not be sent to the server!` | Fabric 网络包被 NeoForge 的包方向校验拒绝 |
| `LoadingModList.get() must be InterfaceMethodref` | 内核 Mixin 与当前 NeoForge 内部 ABI 不匹配 |
| `[Forbric/AbiAudit] ... do not exist here` | 模组按另一个 NeoForge 版本编译，引用悬空 |
| `could not pass verification` | 字节码合并破坏了类层次，JVM 校验失败 |
| `did not finish loading` | 部分模组在融合环境里加载失败 |
| `@Mixin target ... was not found`（大量出现） | 合并后的目标类/方法名与模组预期不一致 |

## 解决方法

1. **换回纯 Fabric 或纯 NeoForge 的对应版本**。这是唯一稳定的解，不要指望通过删几个模组把 Forbric 修好。
2. 确有跨加载器需求时，优先使用成熟的兼容层方案，而不是把三套运行时合并在一起的融合内核。
3. 已经用 Forbric 崩溃过的实例：先备份存档，再新建一个纯 Fabric / 纯 NeoForge 实例，把世界目录复制过去；不要原地替换 `libraries`。
4. 如果只是想在 NeoForge 上用个别 Fabric 模组，优先找该模组的 NeoForge 版本或替代品。
5. 不建议在正式整合包里使用 beta 版融合内核；测试版只适合单独建实例验证。

## 实战补充（日志判读）

1. 先看日志开头的加载器与内核版本（例如 `forbric-kernel-0.3.1-beta2`）。
2. 搜索 `[Forbric/AbiAudit]`、`[Forbric/Load]`、`[Forbric/Merge]`，这些行直接说明融合层已经出问题。
3. 出现 `Payload ... may not be sent to the server` 时，不要先删发包模组；先确认是不是融合内核。
4. 出现 `InterfaceMethodref`、`could not pass verification` 时，属于内核/注入层问题，删模组无效。
5. 这类崩溃与渲染器、光影无关，不用先折腾 MobileGlues、Zink 或 shaderpacks。

## 还解决不了怎么办


请提供：日志开头的加载器版本、完整 mods 列表、首个 `Caused by` 堆栈、是启动崩溃还是进入世界后崩溃。

> **还是解决不了？** 带上以下信息发到 **QQ 群：743460071**（[点此加群](https://qun.qq.com/universal-share/share?ac=1&authKey=HoBMAE02%2BrrStV%2FvxFJ6a8nEM%2BUN%2Fvvbz1aqnpEdtRTqx0odUWkBmZwRhz56WURe&busi_data=eyJncm91cENvZGUiOiI3NDM0NjAwNzEiLCJ0b2tlbiI6IkxmeGZrVVlsK1dWTWY5THhhdHhHa0dpZFBNSjl3N1hXZWFTZVBLUmNLczZsZUpRcTk2TkZhbWpJTS9jT0tVV1EiLCJ1aW4iOiIzNDQyMzU5NDA3In0%3D&data=R4bgdQ_R5K-gefKWSFI6lfxbK_cAFnltrosrpX6CP5VePsSlburN76vzKTMb-uMaRW2ihLqRk63ijMB7HYqTkA&svctype=4&tempid=h5_group_info)），或提供给 AI 时一并附上：
>
> 1. 日志开头的版本信息（Minecraft、加载器、Java）
> 2. 完整 mods 列表
> 3. 缺失类/方法的完整名字
> 4. 是启动崩溃，还是进入游戏后崩溃
> 5. 完整 latest.log 与崩溃报告
>
> Discord / GitHub Issues 见 [帮助和关于](/SuperDocs/FCL%20启动器选项/帮助和关于)。

## 相关问题

- [不支持的操作（UnsupportedOperationException）](/error/错误码/unsupportedoperationexception)
- [客户端与服务端模组列表不一致（Mismatched mod list）](/error/错误码/mismatched-mod-list)
- [模组与游戏或彼此不兼容（Fabric）](/error/错误码/fabric-incompatible)
- [Mixin 注入失败](/error/错误码/mixin-apply-failed)
