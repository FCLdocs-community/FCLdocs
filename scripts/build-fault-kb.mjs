#!/usr/bin/env node
/**
 * 从 full_index.jsonl 挖掘故障模式，生成面向用户的故障排查文章（独立目录）。
 * - 不联网、无 AI。
 * - 公开文章不含任何统计/频率/内部编号。
 * - 内部索引保留全部特征与文章关联，供未来 /error-search 使用。
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import yaml from 'js-yaml';

const ROOT = path.resolve(new URL('..', import.meta.url).pathname);
const INDEX_IN = '/home/xiaowei/logclassify/full_index.jsonl';
const OUT_DIR = path.join(ROOT, 'error-kb');
const INTERNAL_DIR = path.join(ROOT, '.kb-internal');
const MIN_COUNT = 5;

const EXC_RE = /([A-Za-z_$][A-Za-z0-9_.$]*?(?:Exception|Error))(?![A-Za-z])/;

function norm(s) {
  let x = String(s == null ? '' : s);
  x = x.replace(/\[\d{1,4}[^\]]{0,40}\]/g, ' ');
  x = x.replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, ' <uuid> ');
  x = x.replace(/0x[0-9a-f]+/gi, ' <hex> ');
  x = x.replace(/[a-z]:\\[^\s"'<>]+/gi, ' <path> ');
  x = x.replace(/(?:^|\s)\/[^\s"'<>]*(?:\/[^\s"'<>]*)+/g, ' <path> ');
  x = x.replace(/\b\d{4,}\b/g, '#');
  x = x.replace(/\s+/g, ' ').trim().toLowerCase();
  return x;
}

const JUNK = [
  'preparing crash report', 'crash report uuid', 'fabric-crash-report', 'a detailed',
  'alkthrough', 'code path and all known', 'jvm_args', 'displayerror',
  'skipping early mod setup', 'at mio.', '... # more', 'error_notifier', 'error notifier',
  'added restart separator', 'instancing error handler class',
];
function isJunk(msg) {
  return JUNK.some((j) => msg.includes(j));
}

function extractFQCN(msg) {
  const m = msg.match(/([a-z][a-z0-9_]*(?:\.[a-z0-9_]+)+\.[A-Z][A-Za-z0-9_$]*)/);
  return m ? m[1] : '';
}
function simpleClass(name) {
  return name ? name.split('.').pop() : '';
}
function extractTargets(msg) {
  const set = new Set();
  for (const m of msg.matchAll(/provided by '([^']+)'/gi)) set.add(m[1]);
  for (const m of msg.matchAll(/mod id:\s*([a-z0-9_.-]+)/gi)) set.add(m[1]);
  for (const m of msg.matchAll(/mod "([^"]+)"/gi)) set.add(m[1]);
  for (const m of msg.matchAll(/([A-Za-z0-9_.-]+)\.jar/gi)) set.add(m[1]);
  for (const m of msg.matchAll(/library "([^"]+)"/gi)) set.add(m[1]);
  for (const m of msg.matchAll(/(lib[a-z0-9_.-]+\.so|[a-z0-9_.-]+\.dll)/gi)) set.add(m[1]);
  const fq = extractFQCN(msg);
  if (fq) set.add(fq);
  return [...set].filter((x) => x.length >= 3).slice(0, 6);
}

// ---------- 故障族规则 ----------
// 每个规则：匹配 -> 家族；title/problem/causes/checks/fixes 生成面向用户的正文。
const RULES = [
  {
    id: 'fabric-incompatible',
    cat: 'mods',
    test: (m, c) => /some of your mods are incompatible|incompatible mod/.test(m),
    title: () => '模组与游戏或彼此不兼容（Fabric）',
    problem: () => '游戏在加载模组时直接退出，Fabric 提示“部分模组与游戏或其他模组不兼容”。',
    causes: () => [
      '模组要求的游戏版本、Fabric Loader 或前置版本与当前不符。',
      '两个模组修改同一部分，互相冲突。',
    ],
    checks: () => [
      '看提示里列出的模组名，确认它们是否适配当前游戏版本。',
      '确认 Fabric Loader / Fabric API 版本与模组要求一致。',
    ],
    fixes: () => [
      '把不兼容的模组更新到与游戏版本匹配的版本，或移除冲突的一方。',
      '用折半禁用模组的方式定位冲突组合。',
      '整合包请整体导入，不要手动混装不同来源的模组。',
    ],
    keywords: ['incompatible', 'fabric', 'mod'],
  },
  {
    id: 'fabric-entrypoint',
    cat: 'mods',
    test: (m, c) => /could not execute entrypoint stage/.test(m),
    title: () => '模组初始化失败（Fabric entrypoint 报错）',
    problem: () => 'Fabric 在初始化某个模组入口时抛出异常，导致启动失败。',
    causes: () => [
      '该模组初始化时依赖的类/配置/前置缺失。',
      '模组版本与游戏或前置不匹配。',
    ],
    checks: () => [
      '看 `entrypoint stage` 后 `provided by` 指向的模组名。',
      '展开该异常下方的 `Caused by` 看真正的根因。',
    ],
    fixes: () => [
      '把提示的模组更新到匹配版本；缺前置就补前置。',
      '若仍失败，先移除该模组确认能启动，再联系模组作者。',
    ],
    keywords: ['entrypoint', 'fabric', 'initialization'],
  },
  {
    id: 'forge-load-failed',
    cat: 'mods',
    test: (m, c) => /failed to start fml|mod loading has failed|modloadingcrashexception|modloadingexception/.test(m),
    title: () => 'Forge / NeoForge 模组加载失败',
    problem: () => 'Forge / NeoForge 在加载模组阶段失败，游戏未进入主界面。',
    causes: () => [
      '依赖缺失或版本不满足。',
      '模组之间冲突，或某个模组自身初始化报错。',
    ],
    checks: () => [
      '看 `Mod loading has failed` 上方几行的具体异常与模组名。',
      '查看崩溃报告里的 Mod List 与 `Caused by`。',
    ],
    fixes: () => [
      '按具体异常处理：缺依赖补依赖、版本不符对齐版本。',
      '用折半禁用定位肇事模组。',
    ],
    keywords: ['forge', 'neoforge', 'mod loading'],
  },
  {
    id: 'missing-deps',
    cat: 'mods',
    test: (m, c) => /missing or unsupported mandatory|which is missing|missing a dependency/.test(m),
    title: () => '缺少前置模组或依赖版本不满足',
    problem: () => '启动时提示缺失必需依赖，或依赖版本范围不满足。',
    causes: () => [
      '没有安装某个模组的前置。',
      '前置版本过旧或过新，不在要求范围内。',
    ],
    checks: () => [
      '看 `Mod ID` / `Requested by` 找到缺的具体前置。',
      '核对前置版本是否落在要求区间。',
    ],
    fixes: () => [
      '安装对应游戏版本、对应加载器的前置。',
      '把前置更新/回退到满足要求的版本。',
    ],
    keywords: ['dependency', 'missing', '前置'],
  },
  {
    id: 'mixin-apply',
    cat: 'mixin',
    test: (m, c) => /mixin apply failed|invalidinjection|critical injection failure|mixintransformererror/.test(m),
    title: () => 'Mixin 注入失败导致崩溃',
    problem: () => '加载模组时 Mixin 注入失败，游戏崩溃。',
    causes: () => [
      'Mixin 要修改的目标类/方法在当前版本不存在或签名变化。',
      '两个模组修改同一处，注入点冲突。',
    ],
    checks: () => [
      '看 `Mixin apply failed` 后的 mixins.json 名称与目标类。',
      '看 `could not find any targets matching` 指向的目标。',
    ],
    fixes: () => [
      '把触发注入的模组更新到匹配版本。',
      '移除与它冲突的模组；仍不行就反馈给作者。',
    ],
    keywords: ['mixin', 'injection', 'critical injection failure'],
  },
  {
    id: 'mixin-accessor',
    cat: 'mixin',
    test: (m, c) => /invalidaccessor|injectionerror|classmetadata/.test(m),
    title: () => 'Mixin 访问器 / 元数据错误',
    problem: () => 'Mixin 在访问器或类元数据阶段报错，导致加载失败。',
    causes: () => ['目标字段/类不存在或不可访问。', '模组与目标版本不匹配。'],
    checks: () => ['看报错里的目标类与 mixin 名称。'],
    fixes: () => ['更新对应模组到匹配版本；冲突则移除其一。'],
    keywords: ['mixin', 'accessor', 'metadata'],
  },
  {
    id: 'method-missing',
    cat: 'mods',
    test: (m, c) => /nosuchmethoderror|nosuchfielderror|abstractmethoderror|incompatibleclasschange/.test(m),
    title: () => '模组与方法不匹配（NoSuchMethodError / NoSuchFieldError）',
    problem: () => '模组调用了不存在或签名已变的方法/字段，导致崩溃。',
    causes: () => ['模组与游戏或前置版本不匹配。', '两个模组对同一对象约定不一致。'],
    checks: () => ['看异常前面的类名，确认属于哪个模组。', '核对相关模组与前置版本。'],
    fixes: () => ['把相关模组更新到匹配版本。', '用折半禁用定位冲突模组。'],
    keywords: ['NoSuchMethodError', 'NoSuchFieldError', 'incompatible'],
  },
  {
    id: 'class-not-found',
    cat: 'mods',
    test: (m, c) => /classnotfoundexception/.test(m),
    title: () => '找不到类（ClassNotFoundException）',
    problem: () => '运行或加载时找不到某个类，通常是依赖缺失或版本不匹配。',
    causes: () => ['缺少提供该类的模组/库。', '类所在版本与当前不匹配。'],
    checks: () => ['看缺失的完整类名，判断属于哪个模组/库。'],
    fixes: () => ['结合调用方和模组列表确认类的来源。', '若加载器明确提示缺少前置，按要求安装；否则核对相关组件版本。'],
    keywords: ['ClassNotFoundException', 'class', 'dependency'],
  },
  {
    id: 'no-class-def',
    cat: 'mods',
    test: (m, c) => /noclassdeffounderror/.test(m),
    title: () => '类加载或初始化失败（NoClassDefFoundError）',
    problem: () => '类在初始化或加载时失败，常见于本地库或依赖未就绪。',
    causes: () => ['依赖/本地库缺失或不兼容。', '某个类静态初始化抛错（看 Caused by）。'],
    checks: () => ['看缺失/初始化失败的类名，判断所属组件（如 lwjgl/sdl、oshi）。'],
    fixes: () => ['补齐对应组件/本地库，统一架构与版本。', '展开 Caused by 处理根因。'],
    keywords: ['NoClassDefFoundError', 'native', 'dependency'],
  },
  {
    id: 'native-link',
    cat: 'native',
    test: (m, c) => /unsatisfiedlinkerror|dlopen failed|cannot open shared object/.test(m),
    title: () => '本地库缺失或不兼容（UnsatisfiedLinkError）',
    problem: () => '程序需要的本地库（.so/.dll）找不到或不兼容，启动/渲染失败。',
    causes: () => ['库文件缺失，或位数/架构不符。', '依赖的系统库缺失。'],
    checks: () => ['看缺失的库名（如 libSDL3.so、vulkan-1.dll）。'],
    fixes: () => ['补齐对应运行库或组件。', '统一 64/ARM64 架构，重装渲染器/驱动。'],
    keywords: ['UnsatisfiedLinkError', 'native library', 'dlopen'],
  },
  {
    id: 'zip-corrupt',
    cat: 'file',
    test: (m, c) => /zipexception|zip end header|corrupt jar/.test(m),
    title: () => 'jar / 压缩包损坏（ZipException）',
    problem: () => '加载时提示压缩包结构损坏（如 zip END header not found）。',
    causes: () => ['文件下载中断或复制出错，zip 不完整。'],
    checks: () => ['看报错指向的 jar/压缩包。'],
    fixes: () => ['删除该文件并重新下载。', '确认下载源可用、磁盘空间足够。'],
    keywords: ['ZipException', 'zip END header', 'corrupt jar'],
  },
  {
    id: 'module-resolution',
    cat: 'file',
    test: (m, c) => /resolutionexception|findexception|module resolution/.test(m),
    title: () => '模块解析冲突（ResolutionException）',
    problem: () => 'Java 模块系统发现包/模块重复或冲突，启动失败。',
    causes: () => ['不同 jar 导出同一个包，或重复安装同一模块。', '库被拆成多个版本。'],
    checks: () => ['看报错点名的两个模块/包。'],
    fixes: () => ['删掉重复或冲突的那份，统一版本。'],
    keywords: ['ResolutionException', 'module', 'duplicate'],
  },
  {
    id: 'oom',
    cat: 'java',
    test: (m, c) => /outofmemoryerror|java heap space|gc overhead/.test(m),
    title: () => '内存不足（OutOfMemoryError）',
    problem: () => '加载或运行时内存耗尽，游戏崩溃或卡死。',
    causes: () => ['分配的最大内存不足。', '光影/大整合包/超远视距占用过高。'],
    checks: () => ['看是否为 `Java heap space`。'],
    fixes: () => ['适当调大最大内存，但给系统留足空间。', '关闭光影、降低视距与渲染距离。', '排查内存泄漏型模组。'],
    keywords: ['OutOfMemoryError', 'heap space', 'memory'],
  },
  {
    id: 'jvm-start',
    cat: 'java',
    test: (m, c) => /could not create the java virtual machine|unrecognized vm option|invalid maximum heap|could not reserve/.test(m),
    title: () => 'JVM 启动失败（参数 / 内存设置）',
    problem: () => '游戏尚未加载就退出，提示无法创建 JVM 或参数无效。',
    causes: () => ['JVM 参数不被当前 Java 支持。', '最大内存超过设备/位数上限。'],
    checks: () => ['看 `Unrecognized VM option` 或 `Invalid maximum heap size` 的具体值。'],
    fixes: () => ['清空/恢复默认 JVM 参数，确认可启动。', '调整 -Xmx；32 位改 64 位 Java。'],
    keywords: ['JVM', 'Unrecognized VM option', 'Invalid maximum heap size'],
  },
  {
    id: 'class-version',
    cat: 'java',
    test: (m, c) => /unsupportedclassversionerror|class file version/.test(m),
    title: () => 'Java 版本过低（UnsupportedClassVersionError）',
    problem: () => '模组/游戏要求更高的 Java，启动直接失败。',
    causes: () => ['当前 Java 低于模组/游戏要求。'],
    checks: () => ['看 `class file version X` 与 `up to Y` 的差值。'],
    fixes: () => ['按游戏版本切换到匹配 Java（1.16.5 及以下 Java 8、1.18–1.20.4 Java 17、1.20.5+ Java 21、26.x Java 25）。'],
    keywords: ['UnsupportedClassVersionError', 'class file version', 'java'],
  },
  {
    id: 'shader',
    cat: 'shader',
    test: (m, c) => /shadercompileexception|failed to load required shader|couldn't parse glsl|shader/.test(m),
    title: () => '着色器加载 / 编译失败（光影）',
    problem: () => '加载光影或渲染时着色器报错，黑屏或崩溃。',
    causes: () => ['光影与渲染器/游戏版本不匹配。', '着色器使用了当前后端不支持的指令。'],
    checks: () => ['看报错里的 shader 名称与行号。', '先关光影确认是否仍崩。'],
    fixes: () => ['关闭光影进游戏确认。', '换匹配的光影/渲染器版本。'],
    keywords: ['shader', 'GLSL', 'optifine', 'iris'],
  },
  {
    id: 'opengl',
    cat: 'opengl',
    test: (m, c) => /glfw|opengl|gl_invalid|glgeterror|surfaceexception/.test(m),
    title: () => 'OpenGL / GLFW 渲染错误',
    problem: () => '渲染初始化失败或 GL 调用报错，黑屏/花屏/崩溃。',
    causes: () => ['渲染器与设备 GPU/驱动不匹配。'],
    checks: () => ['看 `GLFW error` 或 `GL_INVALID_*` 的具体错误。'],
    fixes: () => ['切换稳定渲染器后再试。', '关闭光影/渲染类模组。'],
    keywords: ['OpenGL', 'GLFW', 'renderer'],
  },
  {
    id: 'vulkan',
    cat: 'vulkan',
    test: (m, c) => /vk_error|device_lost|vkcreate|vulkan/.test(m),
    title: () => 'Vulkan 驱动 / 设备问题',
    problem: () => '使用 Vulkan 后端或 Zink 时驱动报错、设备丢失。',
    causes: () => ['Vulkan 驱动不满足要求或崩溃。'],
    checks: () => ['看 `VK_ERROR` / `DEVICE_LOST` 与驱动信息。'],
    fixes: () => ['切换回 OpenGL 路线或更换匹配驱动。'],
    keywords: ['Vulkan', 'VK_ERROR', 'device lost'],
  },
  {
    id: 'auth',
    cat: 'auth',
    test: (m, c) => /status: 401|invalidcredentials|realms|verify username|authenticationserver|httpexception|certpath/.test(m),
    title: () => '账号认证失败（401 / Realms）',
    problem: () => '登录或进入服务器时认证失败。',
    causes: () => ['登录凭据过期或无效。', '认证服务器不可用/被拒。'],
    checks: () => ['看是否为 401 / InvalidCredentials / Realms 认证错误。'],
    fixes: () => ['重新登录刷新凭据。', '确认外置认证服务器地址有效。'],
    keywords: ['401', 'InvalidCredentials', 'Realms'],
  },
  {
    id: 'network',
    cat: 'network',
    test: (m, c) => /connectexception|socketexception|sslhandshake|unknownhost|timed out|connection reset/.test(m),
    title: () => '网络连接失败 / 超时',
    problem: () => '联机或下载时连接被拒、超时或解析失败。',
    causes: () => ['网络不通、被拦截或 DNS 失败。', '目标服务器不可用。'],
    checks: () => ['看 `Connection refused` / `timed out` / `UnknownHost` 的类型。'],
    fixes: () => ['换网络/DNS，确认地址端口与对方在线。', '关闭代理/加速器再试。'],
    keywords: ['ConnectException', 'timeout', 'network'],
  },
  {
    id: 'watchdog',
    cat: 'crash',
    test: (m, c) => /watchdog|client shutdown/.test(m),
    title: () => '主线程卡死（Watchdog）',
    problem: () => '游戏无响应后被看门狗强制关闭。',
    causes: () => ['某个模组在主线程死循环/同步阻塞。', '渲染或区块加载卡住。'],
    checks: () => ['确认卡在启动、进世界还是特定操作。'],
    fixes: () => ['看线程堆栈定位卡住的模组。', '降负载、更新/移除该模组。'],
    keywords: ['Watchdog', 'client shutdown'],
  },
  {
    id: 'jvm-crash',
    cat: 'crash',
    test: (m, c) => /a fatal error has been detected|exception_access_violation|hs_err|sigsegv/.test(m),
    title: () => 'JVM / 本地库崩溃（hs_err）',
    problem: () => '虚拟机或本地库层崩溃，生成 hs_err 日志。',
    causes: () => ['渲染驱动、native 模组或 JVM 参数导致。'],
    checks: () => ['看 hs_err 的 Problematic frame。'],
    fixes: () => ['换渲染器/驱动。', '去掉 native 模组，恢复默认 JVM 参数。'],
    keywords: ['EXCEPTION_ACCESS_VIOLATION', 'hs_err', 'fatal error'],
  },
  {
    id: 'npe',
    cat: 'crash',
    test: (m, c) => /nullpointerexception/.test(m),
    title: () => '空指针崩溃（NullPointerException）',
    problem: () => '游戏在特定场景崩溃，报告主异常为空指针。',
    causes: () => ['模组期望对象非空却拿到 null（数据缺失/版本不匹配）。'],
    checks: () => ['看 `Cannot invoke "..."` 里的类/包名锁定模组。'],
    fixes: () => ['更新/回退相关模组；看 Caused by 根因。'],
    keywords: ['NullPointerException', 'null'],
  },
  {
    id: 'initializer',
    cat: 'crash',
    test: (m, c) => /exceptionininitializererror/.test(m),
    title: () => '类初始化失败（ExceptionInInitializerError）',
    problem: () => '某个类静态初始化抛错，导致加载失败。',
    causes: () => ['初始化时依赖缺失或版本不匹配。'],
    checks: () => ['展开 `Caused by` 看真正异常。'],
    fixes: () => ['按根因补依赖/对齐版本。'],
    keywords: ['ExceptionInInitializerError', 'initializer'],
  },
  {
    id: 'stackoverflow',
    cat: 'crash',
    test: (m, c) => /stackoverflowerror/.test(m),
    title: () => '栈溢出（StackOverflowError）',
    problem: () => '实体/事件频繁递归触发，游戏崩溃。',
    causes: () => ['无限递归或事件互相触发。'],
    checks: () => ['看堆栈里重复出现的模组方法。'],
    fixes: () => ['更新/移除该模组；折半禁用定位。'],
    keywords: ['StackOverflowError', 'recursion'],
  },
  {
    id: 'concurrent-mod',
    cat: 'crash',
    test: (m, c) => /concurrentmodificationexception/.test(m),
    title: () => '并发修改异常（ConcurrentModificationException）',
    problem: () => '遍历集合时被并发修改，游戏崩溃。',
    causes: () => ['模组在线程/事件中改动同一集合。'],
    fixes: () => ['更新触发模组；反馈给作者。'],
    keywords: ['ConcurrentModificationException'],
  },
  {
    id: 'index-oob',
    cat: 'crash',
    test: (m, c) => /indexoutofboundsexception|arrayindexoutofbounds/.test(m),
    title: () => '数组/列表越界（IndexOutOfBounds）',
    problem: () => '模组取越界下标，导致崩溃。',
    causes: () => ['对数据长度的假设错误。'],
    fixes: () => ['按堆栈定位模组并更新。'],
    keywords: ['IndexOutOfBoundsException'],
  },
  {
    id: 'illegal-state',
    cat: 'crash',
    test: (m, c) => /illegalstateexception/.test(m),
    title: () => '非法状态（IllegalStateException）',
    problem: () => '模组在对象状态不满足前提时执行操作，导致崩溃。',
    causes: () => ['配置/资源尚未加载就使用。', '重复初始化或重复启动。'],
    checks: () => ['看异常消息与堆栈，确认触发的模组与阶段。'],
    fixes: () => ['更新触发模组；必要时删除对应 config 让其重建。'],
    keywords: ['IllegalStateException'],
  },
  {
    id: 'illegal-arg',
    cat: 'crash',
    test: (m, c) => /illegalargumentexception/.test(m),
    title: () => '非法参数（IllegalArgumentException）',
    problem: () => '模组收到非法参数（值/路径/引用不合法）导致崩溃。',
    causes: () => ['配置或数据引用错误。', '模组与游戏/前置版本不匹配。'],
    checks: () => ['看异常消息里的具体值或路径。', '看堆栈定位来源模组。'],
    fixes: () => ['修正配置/资源，或更新相关模组到匹配版本。'],
    keywords: ['IllegalArgumentException'],
  },
  {
    id: 'class-cast',
    cat: 'crash',
    test: (m, c) => /classcastexception/.test(m),
    title: () => '类型转换失败（ClassCastException）',
    problem: () => '把一种类型当成另一种使用，崩溃。',
    causes: () => ['两个模组对同一对象类型约定不一致。'],
    checks: () => ['看异常里的两个类名。'],
    fixes: () => ['更新/对齐相关模组版本，或移除冲突方。'],
    keywords: ['ClassCastException'],
  },
  {
    id: 'access-disk',
    cat: 'access',
    test: (m, c) => /accessdenied|permission denied|no space left|read-only filesystem|read-only file system/.test(m),
    title: () => '权限或磁盘空间错误',
    problem: () => '写入/读取文件失败，安装或运行中断。',
    causes: () => ['存储权限不足、磁盘已满或目录只读。'],
    checks: () => ['看是 Permission denied、No space left 还是只读。'],
    fixes: () => ['授予存储权限；清理空间；换可写目录。'],
    keywords: ['AccessDenied', 'Permission denied', 'No space left'],
  },
  {
    id: 'json-error',
    cat: 'json',
    test: (m, c) => /jsonsyntax|jsonparse|malformedjson/.test(m),
    title: () => '资源包 / 配置 JSON 解析错误',
    problem: () => '加载资源包/数据包或配置时 JSON 格式错误。',
    causes: () => ['JSON 语法错误或版本不匹配。'],
    checks: () => ['看报错文件路径与 `at path $...`。'],
    fixes: () => ['移出最近加入的包，修正 JSON 或重下。'],
    keywords: ['JsonSyntaxException', 'JsonParseException', 'pack.mcmeta'],
  },
  {
    id: 'data-parse',
    cat: 'json',
    test: (m, c) => /parsing error loading|unknown item id|unable to find model|failed to parse recipe|missing texture/.test(m),
    title: () => '资源 / 数据内容不匹配（配方、物品、模型）',
    problem: () => '加载内容时提示物品/模型/配方不存在或解析失败。',
    causes: () => ['数据包/资源包引用了不存在的 ID 或字段。', '模组与游戏版本不匹配。'],
    checks: () => ['看报错里的命名空间与 ID。'],
    fixes: () => ['更新对应模组/资源包到匹配版本，修正引用。'],
    keywords: ['Unknown item ID', 'Unable to find model', 'Failed to parse recipe'],
  },
];

function matchRule(msg, cls) {
  for (const r of RULES) {
    if (r.test(msg, cls)) return r;
  }
  return null;
}

// sub 分组：让“同类异常但故障不同”的条目分开
function subKey(rule, msg) {
  if (rule.id === 'native-link') {
    const m = msg.match(/(lib[a-z0-9_.-]+\.so|[a-z0-9_.-]+\.dll)/i);
    return m ? m[1].toLowerCase() : 'unknown';
  }
  if (rule.id === 'no-class-def') {
    if (/sdl|lwjgl/.test(msg)) return 'sdl-lwjgl';
    if (/oshi/.test(msg)) return 'oshi';
    return 'class';
  }
  if (rule.id === 'npe') {
    if (/shader|render|gl|texture/.test(msg)) return 'render';
    if (/world|level|chunk|dimension/.test(msg)) return 'world';
    if (/entity|mob/.test(msg)) return 'entity';
    if (/config|option|setting/.test(msg)) return 'config';
    return 'general';
  }
  if (rule.id === 'shader') {
    if (/could not find sampler|could not find uniform/.test(msg)) return 'warning';
    if (/failed to load required shader/.test(msg)) return 'load';
    if (/shadercompile|couldn't|invalid directive: moj_import/.test(msg)) return 'compile';
    return 'general';
  }
  if (rule.id === 'opengl') {
    if (/glfw/.test(msg)) return 'glfw';
    if (/surfaceexception|minimized window/.test(msg)) return 'surface';
    if (/gl_invalid|opengl debug|glgeterror/.test(msg)) return 'gl';
    return 'general';
  }
  if (rule.id === 'auth') {
    if (/401|invalidcredentials|httpexception/.test(msg)) return '401';
    if (/realms/.test(msg)) return 'realms';
    if (/certpath|ssl/.test(msg)) return 'cert';
    return 'general';
  }
  if (rule.id === 'network') {
    if (/timed out|timeout/.test(msg)) return 'timeout';
    if (/unknownhost|dns/.test(msg)) return 'dns';
    if (/refused|reset/.test(msg)) return 'refused';
    return 'general';
  }
  if (rule.id === 'data-parse') {
    if (/model/.test(msg)) return 'model';
    if (/recipe/.test(msg)) return 'recipe';
    if (/item id|unknown item/.test(msg)) return 'item';
    return 'general';
  }
  if (rule.id === 'method-missing') {
    return /nosuchfield/.test(msg) ? 'field' : 'method';
  }
  return 'default';
}

const SUB_LABEL = {
  'npe|render': '渲染时',
  'npe|world': '世界/区块加载时',
  'npe|entity': '实体处理时',
  'npe|config': '读取配置时',
  'npe|general': '通用',
  'shader|warning': '着色器参数警告',
  'shader|load': '着色器加载失败',
  'shader|compile': '着色器编译失败',
  'shader|general': '通用',
  'opengl|glfw': 'GLFW 初始化',
  'opengl|surface': '渲染表面',
  'opengl|gl': 'OpenGL 调用',
  'opengl|general': '通用',
  'auth|401': '401 未授权',
  'auth|realms': 'Realms 认证',
  'auth|cert': '证书问题',
  'auth|general': '通用',
  'network|timeout': '连接超时',
  'network|dns': '域名解析',
  'network|refused': '连接被拒',
  'network|general': '通用',
  'data-parse|model': '模型缺失',
  'data-parse|recipe': '配方解析',
  'data-parse|item': '物品 ID',
  'data-parse|general': '通用',
  'method-missing|field': '字段',
  'method-missing|method': '方法',
  'no-class-def|sdl-lwjgl': 'SDL / LWJGL',
  'no-class-def|oshi': '系统信息库(oshi)',
  'no-class-def|class': '类依赖',
};

function titleWithSub(rule, ctx, sub) {
  const base = rule.title(ctx);
  const label = SUB_LABEL[rule.id + '|' + sub];
  if (label && sub !== 'default') return `${base}（${label}）`;
  if (rule.id === 'native-link' && sub && sub !== 'unknown') return `${base}（${sub}）`;
  return base;
}

function main() {
  const lines = fs.readFileSync(INDEX_IN, 'utf8').split('\n').filter(Boolean);
  const feat = new Map(); // key -> {cls, msg, count, variants:Set}
  for (const line of lines) {
    let row;
    try { row = JSON.parse(line); } catch { continue; }
    const raw = row.example || '';
    if (!raw) continue;
    const nm = norm(raw);
    if (!nm || isJunk(nm)) continue;
    const em = raw.match(EXC_RE);
    const cls = em ? em[1] : '';
    const key = cls + '\u0000' + nm.slice(0, 160);
    if (!feat.has(key)) feat.set(key, { cls, msg: nm, count: 0, variants: new Set() });
    const f = feat.get(key);
    f.count += 1;
    if (f.variants.size < 6) f.variants.add(nm.slice(0, 200));
  }

  const features = [...feat.values()].filter((f) => f.count >= MIN_COUNT);
  const modes = new Map(); // family|sub -> mode
  let unmatched = 0;
  let lowInfo = 0;

  for (const f of features) {
    const rule = matchRule(f.msg, f.cls);
    if (!rule) { unmatched += 1; continue; }
    if (/^(java\.lang\.(runtimeexception|exception): null|error: a fatal exception has occurred|mod loading has failed)$/.test(f.msg)) {
      lowInfo += 1; continue;
    }
    const sub = subKey(rule, f.msg);
    const mk = rule.id + '|' + sub;
    if (!modes.has(mk)) {
      modes.set(mk, {
        family: rule.id, rule, sub,
        count: 0, features: [], variants: new Set(), classes: new Set(), targets: new Set(),
      });
    }
    const mode = modes.get(mk);
    mode.count += f.count;
    mode.features.push(f);
    mode.variants.add(f.msg);
    if (f.cls) mode.classes.add(simpleClass(f.cls));
    for (const t of extractTargets(f.msg)) mode.targets.add(t);
  }

  const published = [];
  for (const mode of modes.values()) {
    // 低信息量：没有可指认对象、且文本过短
    const targets = [...mode.targets].slice(0, 6);
    const ctx = {
      targets,
      sample: [...mode.variants].sort((a, b) => b.length - a.length)[0] || '',
      classes: [...mode.classes].slice(0, 6),
      count: mode.count,
    };
    const slug = `${mode.family}${mode.sub !== 'default' ? '-' + mode.sub : ''}`
      .toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
    const id = slug || crypto.createHash('md5').update(mode.family + mode.sub).digest('hex').slice(0, 8);
    const article = {
      id,
      family: mode.family,
      sub: mode.sub,
      rule: mode.rule,
      ctx,
      mode,
    };
    published.push(article);
  }

  fs.rmSync(OUT_DIR, { recursive: true, force: true });
  fs.mkdirSync(OUT_DIR, { recursive: true });
  fs.mkdirSync(INTERNAL_DIR, { recursive: true });

  const internal = {
    generatedAt: new Date().toISOString(),
    minCount: MIN_COUNT,
    totalBundles: lines.length,
    featuresGteMin: features.length,
    modes: [],
    unmatchedFeatures: unmatched,
    lowInfoFeatures: lowInfo,
  };
  const articleBySlug = new Set();

  for (const a of published) {
    const { rule, ctx } = a;
    const title = titleWithSub(rule, ctx, a.sub);
    const causes = rule.causes ? rule.causes(ctx) : [];
    const checks = rule.checks
      ? rule.checks(ctx)
      : ['查看该异常附近的堆栈与 Caused by，确认涉及哪个模组/组件。'];
    const fixes = rule.fixes ? rule.fixes(ctx) : ['更新或移除相关模组/组件后重试。'];
    const aliases = [...a.mode.variants].slice(0, 6).map((v) => v.slice(0, 200));
    const fps = [...new Set([...a.mode.variants].sort((x, y) => x.length - y.length).slice(0, 3))];
    const excs = [...a.mode.classes];
    const targetsLine = ctx.targets.length ? `可能涉及：${ctx.targets.join('、')}（以日志为准）。` : '';
    const safeTitle = title
      .replace(/:/g, '：')
      .replace(/#/g, '＃')
      .replace(/</g, '＜')
      .replace(/>/g, '＞')
      .trim();
    const related = published
      .filter((x) => x !== a && x.rule.cat === rule.cat)
      .slice(0, 3)
      .map((x) => `- [${titleWithSub(x.rule, x.ctx, x.sub)}](/error-kb/${x.id})`)
      .join('\n');

    const md = `---
title: ${safeTitle}
category: ${rule.cat}
fingerprint:
${fps.map((x) => '  - ' + JSON.stringify(x)).join('\n')}
aliases:
${aliases.map((x) => '  - ' + JSON.stringify(x)).join('\n')}
keywords:
${rule.keywords.map((x) => '  - ' + JSON.stringify(x)).join('\n')}
exceptionClasses:
${excs.map((x) => '  - ' + JSON.stringify(x)).join('\n') || '  []'}
---

# ${safeTitle}

## 问题表现

${rule.problem(ctx)}

\`\`\`text
${ctx.sample}
\`\`\`
${targetsLine}

## 可能原因

${causes.map((x) => '- ' + x).join('\n')}

## 排查方法

${checks.map((x) => '- ' + x).join('\n')}

## 解决方法

${fixes.map((x, i) => `${i + 1}. ${x}`).join('\n')}

## 相关问题

${related ? related + '\n' : ''}- 也可参考 [错误速查](/error/错误速查) 与相关分类页面。
`;

    // MDX 安全：正文 <> 转全角（frontmatter 保留 fingerprint 原样）
    const m = md.match(/^(---\n[\s\S]*?\n---\n)([\s\S]*)$/);
    const safe = m ? m[1] + m[2].replace(/</g, '＜').replace(/>/g, '＞') : md;
    const fname = a.id + '.md';
    fs.writeFileSync(path.join(OUT_DIR, fname), safe, 'utf8');
    articleBySlug.add(a.id);
    internal.modes.push({
      article: a.id,
      url: `/error-kb/${a.id}`,
      family: a.family,
      sub: a.sub,
      count: a.mode.count,
      features: a.mode.features.map((f) => ({ cls: f.cls, msg: f.msg, count: f.count })),
      fingerprints: fps,
      aliases,
      keywords: rule.keywords,
      exceptionClasses: excs,
      targets: [...a.mode.targets].slice(0, 20),
    });
  }

  // 未匹配/低信息：仅内部留存
  internal.unmatchedSample = features
    .filter((f) => !matchRule(f.msg, f.cls))
    .slice(0, 200)
    .map((f) => ({ cls: f.cls, msg: f.msg, count: f.count }));

  fs.writeFileSync(path.join(INTERNAL_DIR, 'index.json'), JSON.stringify(internal, null, 2), 'utf8');

  console.log('features>=%d: %d', MIN_COUNT, features.length);
  console.log('published articles:', published.length);
  console.log('modes:', modes.size, ' unmatched features:', unmatched, ' lowInfo:', lowInfo);
  console.log('out:', OUT_DIR);
}

main();
