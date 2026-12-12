---
title: "账号认证失败（401 / Realms）（401 未授权）"
fingerprint:
  - "com.mojang.authlib.exceptions.MinecraftClientHttpException: Status: 401 / InvalidCredentialsException: Status: 401"
  - "com.mojang.authlib.exceptions.minecraftclienthttpexception: status: 401"
  - "caused by: com.mojang.authlib.exceptions.minecraftclienthttpexception: status: 401"
  - "caused by: minecraftclienthttpexception[type=http_error, status=401, response=null]"
  - "com.mojang.realmsclient.exception.realmsserviceexception: realms service error (401) java.lang.runtimeexception: failed to parse into signedjwt: ****************************"
aliases:
  - "Status: 401"
  - "HTTP 401 Unauthorized"
  - "Failed to verify username"
  - "caused by: com.mojang.authlib.exceptions.minecraftclienthttpexception: status: 401"
  - "caused by: minecraftclienthttpexception[type=http_error, status=401, response=errorresponse[path=/player/attributes, error=null, errormessage=null, details=null"
  - "minecraftclienthttpexception[type=http_error, status=401, response=errorresponse[path=/player/certificates, error=null, errormessage=null, details=null]]"
  - "com.mojang.authlib.exceptions.minecraftclienthttpexception: status: 401"
  - "net.minecraft.client.realms.exception.realmsserviceexception: realms authentication error with message 'javax.ws.rs.notauthorizedexception: http 401 unauthorize"
  - "com.mojang.realmsclient.exception.realmsserviceexception: realms authentication error with message 'javax.ws.rs.notauthorizedexception: http 401 unauthorized'"
category: "auth"
severity: warning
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
related_mods:
count: 329
confidence: "high"
status: "reviewed"
keywords:
  - "401"
  - "InvalidCredentials"
  - "Realms"
  - "离线账户"
  - "offline"
  - "online-mode"
---

# 账号认证失败（401 / Realms）（401 未授权）

## 问题表现

登录、进入 Realms 或加入服务器时认证失败：

```text
com.mojang.authlib.exceptions.MinecraftClientHttpException: Status: 401
com.mojang.authlib.exceptions.InvalidCredentialsException: Status: 401
com.mojang.realmsclient.exception.RealmsServiceException: Realms authentication error with message 'javax.ws.rs.NotAuthorizedException: HTTP 401 Unauthorized'
MinecraftClientHttpException[type=HTTP_ERROR, status=401, response=ErrorResponse[path=/player/attributes ...]]
```

## 这类日志属于什么

- 401 表示“认证服务器不认可当前凭据”，不是模组崩溃。
- 可能是正版账号 token 过期、外置登录 token 失效、系统时间错误、代理/网络问题。
- **外置登录（authlib-injector / LittleSkin 等）也不能使用 Realms**：Realms 只认 Microsoft/Xbox 账户，外置登录请求会返回 401。
- **离线账户也可能遇到这个错误**：
  - Realms 和正版认证服务器本来就只接受正版在线账户；离线账户拿占位 token 去请求，返回 401 是正常结果。
  - 启动器处于离线模式，但仍尝试刷新/校验正版 token 时，也可能报 401。
  - 离线账户加入 `online-mode=true` 的正版服务器，会被拒绝并出现 401 / InvalidCredentials / Failed to verify username。
  - 这不代表离线账户“坏了”，而是该服务本来就不支持离线认证。

## 先判断账户类型

1. **正版账户**：检查登录是否过期、系统时间是否准确、网络/代理是否正常。
2. **离线账户**：不要用离线账户登录 Realms 或正版验证服务器；单人游戏/离线服务器不需要正版认证。
3. **外置登录（authlib-injector / 皮肤站）**：检查认证服务器地址、token 是否过期、服务器是否在线。
4. **服务器玩家**：确认服务器 `online-mode` 设置；正版服务器不接受离线账户。

## 日志定位

1. 看 `Status: 401`、`InvalidCredentialsException` 或 `RealmsServiceException`。
2. 看请求路径：`/player/attributes`、`/player/certificates`、`/realms/...`。
3. 看日志前面是否明确写了 `offline`、`offline mode`、`authlib-injector`、外置登录地址。
4. 看是启动时、进 Realms 时，还是加入某个服务器时。

## 排查步骤

1. 先确认自己是正版、离线还是外置登录。
2. 正版：退出账号重新登录，刷新 token。
3. 离线：不要登录 Realms/正版服务器；玩单人或把服务器设为离线模式。
4. 外置登录：确认认证服务器地址可访问，重新获取 token。
5. 检查系统时间是否准确（误差过大会导致 token 校验失败）。
6. 关闭代理/VPN 或换网络测试。
7. 服务器端确认 `online-mode` 与玩家账户类型匹配。

## 解决方法

### 情况 A：正版 token 过期

在启动器里退出账号并重新登录，必要时重新输入密码/完成验证。

### 情况 B：离线账户访问 Realms/正版服务器

这是预期行为，无法通过改模组解决：

- Realms 需要正版账户；
- 正版服务器需要 `online-mode=false` 才接受离线账户，或用正版账户登录。

### 情况 C：外置登录失败

检查 authlib-injector 地址、皮肤站是否在线、token 是否过期；重新登录外置账号。

### 情况 D：系统时间/网络问题

校准系统时间，关闭代理/VPN，换网络后重试。


## 实战补充（离线登录误判）

外置登录/离线账号出现：

```text
InvalidCredentialsException: Status: 401
```

1. 退出启动器账号后重新登录，刷新令牌。
2. 外置登录检查皮肤站是否可访问、令牌是否过期。
3. 只玩单人/局域网时，401 通常只是警告，可以忽略。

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

- [账号认证失败（401 / Realms）（Realms 认证）](/error/错误码/realmsserviceexception)
- [账号认证失败（401 / Realms）（通用）](/error/错误码/auth-general)
- [账号认证失败（401 / Realms）（证书问题）](/error/错误码/auth-cert)
- 也可参考 [错误速查](/error/错误速查) 与相关分类页面。
