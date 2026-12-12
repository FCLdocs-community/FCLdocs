---
title: "空指针崩溃（NullPointerException）（读取配置时）"
fingerprint:
  - "java.lang.nullpointerexception: mod with id reeses_sodium_options not found in modlist"
  - "java.lang.nullpointerexception: cannot set config value without assigned config object present"
  - "java.lang.nullpointerexception: cannot read field \"compat\" because \"pigcart.particlerain.config.configmanager.config\" is null"
  - "java.lang.runtimeexception: java.util.concurrent.executionexception: java.lang.nullpointerexception: cannot invoke \"java.lang.boolean.booleanvalue()\" because the return value of \"net.minecraftforge.fml.loading.fmlconfig$configvalue.getconfi"
aliases:
  - "java.lang.nullpointerexception: cannot read field \"reverbgain\" because \"com.sonicether.soundphysics.soundphysicsmod.config\" is null"
  - "java.lang.runtimeexception: java.util.concurrent.executionexception: java.lang.nullpointerexception: cannot invoke \"java.lang.boolean.booleanvalue()\" because th"
  - "java.lang.nullpointerexception: cannot set config value without assigned config object present"
  - "java.lang.nullpointerexception: cannot read field \"compat\" because \"pigcart.particlerain.config.configmanager.config\" is null"
  - "java.lang.nullpointerexception: cannot invoke \"dev.huskuraft.effortless.api.platform.client.getoptions()\" because the return value of \"dev.huskuraft.effortless."
  - "java.lang.nullpointerexception: mod with id reeses_sodium_options not found in modlist"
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

# 空指针崩溃（NullPointerException）（读取配置时）

## 问题表现

游戏在特定场景崩溃，报告主异常为空指针。

```text
java.lang.runtimeexception: java.util.concurrent.executionexception: java.lang.nullpointerexception: cannot invoke "java.lang.boolean.booleanvalue()" because the return value of "net.minecraftforge.fml.loading.fmlconfig$configvalue.getconfigvalue(com.electronwill.nightconfig.core.file.commentedfileconfig)" is null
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
