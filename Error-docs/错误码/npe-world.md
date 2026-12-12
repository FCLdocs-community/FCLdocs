---
title: "空指针崩溃（NullPointerException）（世界/区块加载时）"
fingerprint:
  - "java.lang.nullpointerexception: exception ticking world"
  - "java.lang.nullpointerexception: cannot invoke \"net.minecraft.world.entity.entity.m_20182_()\" because \"e\" is null"
  - "java.lang.nullpointerexception: cannot invoke \"net.minecraft.world.inventory.slot.m_7993_()\" because \"slot\" is null"
  - "java.lang.nullpointerexception: cannot invoke \"net.minecraft.world.entity.ai.attributes.attributeinstance.m_22115_()\" because the return value of \"net.minecraft.world.entity.livingentity.m_21051_(net.minecraft.world.entity.ai.attributes.att"
aliases:
  - "java.lang.nullpointerexception: cannot invoke \"net.minecraft.world.level.level.tickratemanager()\" because \"this.level\" is null"
  - "java.lang.nullpointerexception: cannot invoke \"net.minecraft.world.inventory.slot.m_7993_()\" because \"slot\" is null"
  - "java.lang.nullpointerexception: cannot invoke \"net.minecraft.server.world.serverworld.getworldborder()\" because \"$$5\" is null"
  - "java.lang.nullpointerexception: cannot invoke \"net.minecraft.world.entity.entity.getcapability(net.minecraftforge.common.capabilities.capability, net.minecraft."
  - "java.lang.nullpointerexception: cannot invoke \"net.minecraft.server.level.serverlevel.m_8895_()\" because \"overworld\" is null"
  - "java.lang.nullpointerexception: cannot invoke \"net.minecraft.world.entity.ai.attributes.attributeinstance.m_22115_()\" because the return value of \"net.minecraft"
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
mc_version: "unknown"
java_version: "unknown"
related_mods: []
confidence: "high"
status: "reviewed"
---

# 空指针崩溃（NullPointerException）（世界/区块加载时）

## 问题表现

游戏在特定场景崩溃，报告主异常为空指针。

```text
java.lang.nullpointerexception: cannot invoke "net.minecraft.world.entity.ai.attributes.attributeinstance.m_22115_()" because the return value of "net.minecraft.world.entity.livingentity.m_21051_(net.minecraft.world.entity.ai.attributes.attribute)" is null
```


## 可能原因

- 模组期望对象非空却拿到 null（数据缺失/版本不匹配）。

## 排查方法

- 看 `Cannot invoke "..."` 里的类/包名锁定模组。

## 解决方法

1. 展开 Caused by 看最内层异常，按堆栈第一个非原版模组更新或回退；别只盯着 NullPointerException。

## 还解决不了怎么办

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

- [JVM / 本地库崩溃（hs_err）](/error/错误码/hs-err-access-violation)
- [类初始化失败（ExceptionInInitializerError）](/error/错误码/exceptionininitializererror)
- [主线程卡死（Watchdog）](/error/错误码/watchdog-shutdown)
- 也可参考 [错误速查](/error/错误速查) 与相关分类页面。
