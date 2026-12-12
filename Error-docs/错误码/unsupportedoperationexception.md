---
title: "不支持的操作（UnsupportedOperationException）"
fingerprint:
  - "Caused by: java.lang.UnsupportedOperationException: Not implemented"
  - "java.lang.unsupportedoperationexception: payload"
  - "java.lang.unsupportedoperationexception: attempted to retrieve active rendering plug-in before one was registered."
  - "java.lang.UnsupportedOperationException: Not implemented"
  - "java.lang.UnsupportedOperationException: Payload ftbultimine:key_pressed_packet may not be sent to the server!"
  - "java.lang.UnsupportedOperationException: A mod tried to access the state neighbor table directly. Please report this at https://github.com/malte0811/FerriteCore/issues. As a temporary workaround you can enable \"populateNeighborTable\" in the FerriteCore config"
aliases:
  - "java.lang.UnsupportedOperationException: null"
  - "java.lang.UnsupportedOperationException: Attempted to retrieve active rendering plug-in before one was registered."
  - "java.lang.UnsupportedOperationException: Payload ftbultimine:key_pressed_packet may not be sent to the server!"
  - "java.lang.unsupportedoperationexception: no bounds for empty shape."
  - "java.lang.unsupportedoperationexception: cannot request modeldata refresh outside the owning thread"
  - "CrashNeighborTable.crashOnAccess"
  - "FastImmutableTable.<init>"
  - "populateNeighborTable"
category: "crash"
severity: "crash"
log_type:
  - "fcl"
  - "pcl"
  - "vanilla"
launcher:
  - "FCL"
  - "PCL"
  - "ZL"
mc_version: "1.20.1"
java_version: "17"
related_mods:
count: 273
confidence: "high"
status: "reviewed"
---

# 不支持的操作（UnsupportedOperationException）

## 问题表现

崩溃或功能失败，日志里出现：

```text
java.lang.UnsupportedOperationException: Not implemented
java.lang.UnsupportedOperationException: Payload ftbultimine:key_pressed_packet may not be sent to the server!
java.lang.UnsupportedOperationException: No bounds for empty shape.
java.lang.UnsupportedOperationException: Attempted to retrieve active rendering plug-in before one was registered.
```

## FerriteCore + Radium 冲突（1.19.2）

如果日志是：

```text
UnsupportedOperationException: A mod tried to access the state neighbor table directly. Please report this at https://github.com/malte0811/FerriteCore/issues. As a temporary workaround you can enable "populateNeighborTable" in the FerriteCore config
at malte0811.ferritecore.fastmap.table.CrashNeighborTable.crashOnAccess
at me.jellysquid.mods.lithium.common.state.FastImmutableTable.<init>
```

这是 FerriteCore 与 Radium（Lithium 的 Forge 移植）在 1.19.2 上的兼容问题，不是模组损坏。

处理顺序：

1. 在 FerriteCore 配置中启用 `populateNeighborTable`（日志已给出这个临时方案）。
2. 更新 FerriteCore / Radium 到互相兼容的版本。
3. 如果仍冲突，二选一：移除 FerriteCore 或移除 Radium。
4. 向 FerriteCore 作者反馈时附上完整堆栈。

## 这类日志属于什么

- 属于“模组调用了当前环境不支持的操作”。
- `Not implemented`：模组调用了未实现的方法，通常是版本/分支不完整。
- `Payload ... may not be sent to the server/client`：网络包方向错误，常见于客户端/服务端模组不一致。
- `No bounds for empty shape`：形状/碰撞数据为空。
- 渲染 plug-in 相关：渲染模组初始化顺序问题。

## 可能原因

1. 客户端和服务端模组不一致。
2. 模组版本与游戏/加载器不匹配。
3. 使用了不完整的分支/移植版本。
4. 模组之间对网络包方向假设不同。
5. 渲染模组初始化顺序冲突。

## 日志定位

1. 看冒号后的具体消息，判断是 `Not implemented`、`payload` 还是渲染。
2. 看堆栈里第一个模组包名。
3. 如果是 `payload ... may not be sent`，确认该模组是否应同时装在客户端和服务端。
4. 记录复现场景：进服务器、打开界面、渲染时。

## 排查步骤

1. 确认客户端/服务端模组列表一致（纯客户端模组除外）。
2. 更新触发模组到匹配版本。
3. 删除不完整的分支/移植版本。
4. 如果是渲染 plug-in，调整/移除渲染模组。
5. 仍复现时用折半法。

## 解决方法

### 情况 A：网络包方向错误

服务端和客户端装同一套模组；不要在只有一端装需要双端通信的模组。

### 情况 B：Not implemented

更新模组；仍不行则移除，并确认不是把 Fabric 模组装进 Forge。

### 情况 C：渲染初始化

更新/移除渲染模组，避免混装分支。

## 实战补充（不建议使用 Forbric 这类融合内核）

如果日志是：

```text
java.lang.UnsupportedOperationException: Payload tacz:client_player_draw_gun may not be sent to the server!
  at net.fabricmc.fabric.impl.networking.ClientPlayNetworkingImpl.send(...)
  at net.neoforged.neoforge.network.registration.NetworkRegistry.checkPacket(...)
```

同一次崩溃里还出现 `frozenlib:customize_cape` 这类客户端 payload，并且伴随：

```text
java.lang.IncompatibleClassChangeError: ... LoadingModList.get() must be InterfaceMethodref
（MixinConstraints / 内核注入阶段）
```

这不是某个模组损坏，而是 Forbric 把 Fabric 的客户端发包路径接到了 NeoForge 的包方向校验上：客户端专用包被当成“要发给服务端”的包拒绝；`InterfaceMethodref` 报错则说明内核 Mixin 与当前 NeoForge 内部 ABI 对不上。

**不建议使用 Forbric。** 它把 Fabric、Forge、NeoForge 的运行时按字节码合并进同一个游戏，日志自己就会承认合并失败或降级：

- `frames named [...] which the merge took off that hierarchy, so the class could not pass verification`
- `CompoundTag.builder() ... an anonymous class the merge could not carry`
- `carried 2 duplicated lambda name(s) ... dropped 2 orphaned bodies`
- `[Forbric/AbiAudit] ... compiled against a different NeoForge ... 2 class(es) it names do not exist here`
- `4 mod(s) did not finish loading`，连它自己的依赖弹窗都 `Exec failed, error: 13 (Permission denied)`，然后仍然 `launching anyway`

最后就是 Fabric 的 `ClientPlayNetworking.send` 撞上 NeoForge 的 `NetworkRegistry.checkPacket`——两套网络栈的方向约定，不可能靠合并字节码统一。

处理顺序：

1. **换回纯 Fabric 或纯 NeoForge 的对应版本**，这是唯一稳定的解；不建议继续升级 Forbric 碰运气。
2. 实在要用，也不要在正式整合包里用 `0.3.1-beta2` 这种 beta；出现 payload 方向错误、`InterfaceMethodref` 时不要逐个删模组。
3. 日志里点名的 `tacz`、`FrozenLib` 可以在换回单一加载器后按需保留或更新，它们不是根因。
4. 这类崩溃与渲染器、着色器无关，不用先折腾 MobileGlues / 光影。

Forbric 的完整说明、常见报错对照和替代方案见 [融合加载器 Forbric（不建议使用）](/error/错误码/forbric-loader)。

## 还解决不了怎么办


请提供：完整日志、触发模组、客户端/服务端模组列表、复现场景。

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

- [模组与游戏或彼此不兼容（Fabric）](/error/错误码/fabric-incompatible)
- [Mixin 注入失败](/error/错误码/mixin-apply-failed)
- [渲染管线缺失（Failed to find or load pipeline）](/error/错误码/render-pipeline-missing)
