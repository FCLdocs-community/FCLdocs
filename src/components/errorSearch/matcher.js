/**
 * 结构化错误匹配器（纯函数，无副作用、无外部依赖、确定性）。
 * 供 /error/search 页面与单元测试共用。
 */

import { ENTITY_LABEL } from './entityLabels.js';

export const CONFIG = {
  JACCARD_EVIDENCE: 0.28, // Jaccard 可作为证据的最低值
  JACCARD_MEDIUM: 0.45, // Jaccard 单独足以给“中”置信度
  MAX_RESULTS: 5,
  MAX_INPUT: 200000, // 超长日志处理上限（字符）
};

const STOPWORDS = new Set([
  'the','and','for','with','this','that','from','are','was','were','not','but',
  'you','your','has','have','will','can','could','should','would','which','what',
  'when','then','than','into','out','all','any','may','might','must','been','being',
  'there','their','they','它','的','了','和','是','在','有','为','与','或','及',
]);

const EXC_RE = /(?:^|[^A-Za-z0-9_$])([A-Z][A-Za-z0-9_.$]*?(?:Exception|Error))(?![A-Za-z])/g;

// 只是“外壳”的异常：匹配时应优先看它包裹的底层异常。
const SEVERITY_RANK = { crash: 3, blocking: 3, degraded: 2, warning: 1 };
const WRAPPER_CLASSES = new Set([
  'executionexception',
  'completionexception',
  'uncheckedexecutionexception',
]);
// 这些异常类单独出现时过于常见；必须有指纹、别名或关键词证据才适合定位到具体文章。
const GENERIC_EXCEPTION_CLASSES = new Set([
  'illegalstateexception',
  'illegalargumentexception',
  'runtimeexception',
]);

/** 去掉行首的包装异常前缀，例如 ExecutionException: NullPointerException: ... */
function unwrapWrapperPrefix(line) {
  let s = String(line || '');
  const re = /^(?:caused by:\s*)?(?:[A-Za-z_$][A-Za-z0-9_.$]*\.)?(?:ExecutionException|CompletionException|UncheckedExecutionException)\s*:\s*/i;
  for (let i = 0; i < 4; i += 1) {
    if (!re.test(s)) break;
    s = s.replace(re, '');
  }
  return s;
}

/** 从 Caused by 链和同一行的嵌套异常中取最内层、且不是包装异常的类名。 */
export function findDeepestCause(text) {
  const raw = String(text == null ? '' : text);
  const chain = extractCausedByChain(raw).map((x) => String(x).toLowerCase());
  for (let i = chain.length - 1; i >= 0; i -= 1) {
    if (!WRAPPER_CLASSES.has(chain[i])) return chain[i];
  }
  // 没有 Caused by 时，看第一段错误行里的嵌套异常
  const firstBlock = raw.split(/\n\s*\n/)[0] || raw.slice(0, 4000);
  const classes = extractExceptionClasses(firstBlock).map((x) => String(x).toLowerCase());
  for (let i = classes.length - 1; i >= 0; i -= 1) {
    if (!WRAPPER_CLASSES.has(classes[i])) return classes[i];
  }
  return chain.length ? chain[chain.length - 1] : classes.length ? classes[classes.length - 1] : null;
}


const EXPLICIT_CRASH_RE = /Minecraft Crash Report|Crash report saved to|Preparing crash report|This crash report has been saved|Game crashed|A fatal error has been detected|FATAL ERROR in native method|ClassMetadataNotFoundException|MixinTransformerError|MixinApplyError|MixinTargetAlreadyLoadedException|Mixin prepare failed|Unreported exception thrown|Mod loading has failed|Failed to complete lifecycle event|Exception in thread/i;
const PROCESS_EXIT_RE = /(?:Process exited with status:\s*exit (?:status|code):|Java Exit code:|游戏进程结束[：:]\s*退出码|OpenJDK exited with code)\s*:?\s*(-?(?:0x[\da-f]+|\d+))/gi;
const EXCEPTION_HEADER_RE = /^(?:\[[^\]]+\]\s*){0,2}(?:Caused by:\s*|Suppressed:\s*)?(?:[A-Za-z_$][A-Za-z0-9_.$]*\.)*[A-Za-z_$][A-Za-z0-9_$]*(?:Exception|Error)\b/;
// 已进世界后由游戏实时抛出的异常仍是致命结果，不能被 Stopping server / 进世界标记掩盖。
const REPORTED_EXCEPTION_RE = /\bReported exception thrown\b|\bReportedException\s*:/i;
// 所有图形后端均创建失败时，窗口初始化异常才是最终结果；退出码 0 不代表启动成功。
const WINDOW_INIT_FAILED_RE = /\bWindow(?:\.|\$)WindowInitFailed\b/;
// hs_err 是 JVM 已终止后写出的最终报告；文件拼接顺序和此前进世界/启动标记不能把它降级为正常。
const FATAL_JVM_REPORT_RE = /#[ \t]*A fatal error has been detected by the Java Runtime Environment|#[ \t]*There is insufficient memory for the Java Runtime Environment|^[ \t]*#?[ \t]*(?:SIGSEGV|SIGILL|SIGABRT|SIGBUS)[ \t]*[(：:]|FATAL ERROR in native method/im;
// JVM 在进入游戏前明确终止：不能因为没有 Minecraft Crash Report 而标成 unknown。
const JVM_CREATE_FAILURE_RE = /Could not create the Java Virtual Machine\.[\s\S]{0,300}?(?:A fatal exception has occurred|Program will exit)/i;
const MODULE_RESOLUTION_FAILURE_RE = /(?:Error while resolving modules\.|Caused by:\s*java\.lang\.module\.ResolutionException)[\s\S]{0,1200}?(?:ModuleLayerHandler\.buildLayer|Launcher\.run|BootstrapLauncher\.run)/i;

/** Mixin 的 WARN 通常只跳过单个 Mixin；FATAL/ERROR（或无级别但明确 apply failed）才致命。 */
function hasFatalMixinApplyFailure(raw) {
  return Array.from(raw.matchAll(/^[^\n]*mixin apply\b[^\n]*\bfailed\b[^\n]*$/gim))
    .some((m) => !/\bWARN\b/i.test(m[0]));
}

function hasFailedWrapperExit(raw) {
  const match = raw.match(/Process exited with status:\s*exit code:\s*(-?(?:0x[\da-f]+|\d+))/i);
  // 其他启动器写的是 “Process exited with status: exit status: 143”
  const statusMatch = raw.match(/Process exited with status:\s*exit status:\s*(-?\d+)/i);
  // Zalith / FCL 启动器写的是 “Java Exit code: 1”
  const javaMatch = raw.match(/Java Exit code:\s*(-?(?:0x[\da-f]+|\d+))/i);
  const cnMatch = raw.match(/游戏进程结束[：:]\s*退出码\s*(-?(?:0x[\da-f]+|\d+))/i);
  if (!match && !statusMatch && !javaMatch && !cnMatch) return false;
  const code = Number(match ? match[1] : statusMatch ? statusMatch[1] : javaMatch ? javaMatch[1] : cnMatch[1]);
  if (code === 0) return false;
  // SIGTERM(143) / SIGINT(130)：用户关窗口、启动器停止进程都属于正常退出
  if (code === 143 || code === 130) {
    return EXPLICIT_CRASH_RE.test(raw);
  }
  // FCL 有时用 0xffffffff 表示用户正常退出；只把它当失败码时要求日志中也有崩溃证据，
  // 或者没有保存 / 停服等正常关闭记录。
  if (code === 0xffffffff || code === -1) {
    const explicitCrash = /Minecraft Crash Report|Crash report saved to|OpenJDK exited with code|A fatal error has been detected|Unreported exception thrown|Mod loading has failed|Failed to complete lifecycle event|Exception in thread|Dear ImGui Assertion Failed|Error occurred during initialization of boot layer/i.test(raw);
    const cleanShutdown = /Saving and pausing game|Saving chunks for level|Stopping server|Stopping singleplayer server|Game closed normally/i.test(raw);
    return explicitCrash || !cleanShutdown;
  }
  // 部分 FCL 版本在主菜单正常启动后也会以 0xcfffffff 收尾：有正常启动标记且没有崩溃证据时不算失败
  if (code === 0xcfffffff) {
    const explicitCrash = /Minecraft Crash Report|Crash report saved to|OpenJDK exited with code|A fatal error has been detected|Unreported exception thrown|Mod loading has failed|Failed to complete lifecycle event|Exception in thread|Dear ImGui Assertion Failed|Error occurred during initialization of boot layer/i.test(raw);
    const menuReady = /Sound engine started|Created:\s*\d+x\d+.*atlas|Time from main menu to in-game|Total time to load game/i.test(raw);
    // 主菜单前的资源重载尚未完成就退出，不能仅凭贴图图集/音效初始化认定启动成功。
    const unfinishedBoot = /Unsupported JNI version detected|Failed to load raid boss|Parsing error loading (?:recipe|resource)/i.test(raw);
    const joins = Array.from(raw.matchAll(/logged in with entity id|加入了游戏|joined server/gi));
    const lastJoin = joins.pop();
    const cleanMarks = Array.from(raw.matchAll(/Saving and pausing game|Saving chunks for level|Stopping server|Stopping singleplayer server|Game closed normally/gi));
    const lastClean = cleanMarks.pop();
    const cleanBeforeLastJoin = !!lastClean && !!lastJoin && lastClean.index < lastJoin.index;
    // 已进世界后又重新登录，且最后一次登录之后没有正常关服记录时，保留非正常退出。
    const abnormalAfterPlay = lastJoin && match && lastJoin.index < match.index && !cleanBeforeLastJoin;
    return explicitCrash || abnormalAfterPlay || !menuReady || unfinishedBoot;
  }
  return true;
}

/** “OpenJDK exited with code : N” 是否存在非 0 退出码；143/130 无崩溃证据时按正常信号退出处理。 */
function openjdkNonzeroExit(raw) {
  const re = /openjdk exited with code\s*:?\s*(-?(?:0x[\da-f]+|\d+))/gi;
  let m;
  while ((m = re.exec(raw)) !== null) {
    const code = Number(m[1]);
    if (code === 0) continue;
    if ((code === 143 || code === 130) && !EXPLICIT_CRASH_RE.test(raw)) continue;
    return true;
  }
  return false;
}

// 启动器偶尔会先执行一个退出码非 0 的探测/子进程，再继续启动游戏。
// 只有进入世界的标记确实晚于最后一次失败退出，且之后没有致命报告，才认定主游戏已正常启动。
function recoveredAfterEarlyExit(raw, requireWorld = false) {
  const worldAt = raw.search(/logged in with entity id|加入了游戏|joined server/i);
  const startedAt = raw.search(/Sound engine started|Created:\s*\d+x\d+.*atlas|Time from main menu to in-game|Total time to load game|loaded \d+ advancements/i);
  const joined = requireWorld ? worldAt : (worldAt >= 0 ? worldAt : startedAt);
  if (joined < 0) return false;
  const exits = Array.from(raw.matchAll(/(?:Process exited with status:\s*exit (?:status|code):|Java Exit code:|游戏进程结束[：:]\s*退出码)\s*(-?(?:0x[\da-f]+|\d+))/gi));
  const lastExit = exits.filter((m) => Number(m[1]) !== 0).pop();
  if (!lastExit || lastExit.index > joined) return false;
  const after = raw.slice(joined);
  return !openjdkNonzeroExit(after)
    && !/Minecraft Crash Report|Crash report saved to|A fatal error has been detected|Unreported exception thrown|Reported exception thrown|Encountered an unexpected exception|Mod loading has failed|OutOfMemoryError|exception_access_violation|hs_err_pid|\[(?:main\/)?FATAL\]/i.test(after)
    && !REPORTED_EXCEPTION_RE.test(after)
    && !WINDOW_INIT_FAILED_RE.test(after)
    && !hasFatalMixinApplyFailure(after);
}

// 服务器明确 suppressing error 的点击异常已被捕获；其它 ReportedException 仍是致命项。
function hasUnsuppressedFatal(raw, start) {
  const tail = raw.slice(start);
  const re = /Minecraft Crash Report|Crash report saved to|A fatal error has been detected|Unreported exception thrown|Reported exception thrown|ReportedException\s*:|Encountered an unexpected exception|Mod loading has failed|OutOfMemoryError|exception_access_violation|hs_err_pid|\[(?:main\/)?FATAL\]|ExceptionInInitializerError|Window(?:\.|\$)WindowInitFailed/gi;
  for (const m of tail.matchAll(re)) {
    if (/^(?:Reported exception thrown|ReportedException)/i.test(m[0])) {
      const before = raw.slice(Math.max(start, start + m.index - 800), start + m.index);
      if (/suppressing error|failed to handle packet[^\n]*\n[\s\S]*$|suppressed/i.test(before)) continue;
    }
    return true;
  }
  return hasFatalMixinApplyFailure(tail);
}

// 早期已捕获的模组异常/警告不能覆盖后续进入世界的会话；最后登录之后仍出现致命报告时除外。
function recoveredAfterEarlyFatal(raw) {
  const joins = Array.from(raw.matchAll(/logged in with entity id|加入了游戏|joined server|Time from main menu to in-game|Total time to load game and open world/gi));
  const lastJoin = joins.pop();
  if (!lastJoin) return false;
  const exits = Array.from(raw.matchAll(/(?:Process exited with status:\s*exit (?:status|code):|Java Exit code:|游戏进程结束[：:]\s*退出码)\s*(-?(?:0x[\da-f]+|\d+))/gi));
  const lastExit = exits.filter((m) => Number(m[1]) !== 0).pop();
  if (lastExit && lastExit.index > lastJoin.index) return false;
  return !openjdkNonzeroExit(raw.slice(lastJoin.index)) && !hasUnsuppressedFatal(raw, lastJoin.index);
}

// JEI 等宿主明确捕获插件异常并继续初始化：没有后续致命证据时不是启动失败。
function recoveredAfterCaughtFailure(raw) {
  const caught = raw.search(/Caught an error from mod plugin|Caught exception during event|Caught error doing task/i);
  if (caught < 0) return false;
  const after = raw.slice(caught);
  if (after.length < 500) return false;
  return !/Minecraft Crash Report|Crash report saved to|A fatal error has been detected|Unreported exception thrown|Reported exception thrown|ReportedException\s*:|Encountered an unexpected exception|Mod loading has failed|OutOfMemoryError|exception_access_violation|hs_err_pid|\[(?:main\/)?FATAL\]|Window(?:\.|\$)WindowInitFailed/i.test(after)
    && !/(?:Process exited with status:\s*exit (?:status|code):|Java Exit code:|游戏进程结束[：:]\s*退出码)\s*(?!0(?:\s|$))-(?:0x[\da-f]+|\d+)/i.test(after)
    && !/(?:Process exited with status:\s*exit (?:status|code):|Java Exit code:|游戏进程结束[：:]\s*退出码)\s*(?:0x[\da-f]+|[1-9]\d*)/i.test(after)
    && !openjdkNonzeroExit(after)
    && !hasFatalMixinApplyFailure(after);
}

// Forge 1.8.9 会输出“打印电脑配置”的伪 Crash Report；它不是异常现场。
function maskSpecificationReports(text) {
  return String(text || '').replace(/---- Minecraft Crash Report ----/gi, (header, offset, source) =>
    /THIS IS NOT A ERROR/i.test(source.slice(offset, offset + 700)) ? '---- Computer Specifications ----' : header);
}

// latest.log 可能拼接了上一次异常退出和最后一次尚未结束的会话。
// 结果只由最后一个明确日志段决定，不能把前一次退出码套到后一次启动上。
function latestLogSession(text) {
  const marks = Array.from(text.matchAll(/^=====\s*[^\r\n]+?\.(?:log|txt)\s*=====\s*$/gim))
    .filter((mark) => !/^=====\s*authlib-injector\.log\s*=====/i.test(mark[0]));
  if (!marks.length) return text;
  const last = marks[marks.length - 1];
  const tail = text.slice(last.index + last[0].length);
  // 某些启动器把 hs_err 与同一次启动的 launcher_log 重复导出拼在一起；尾部时间戳
  // 全部早于 hs_err 的崩溃时间时，它不是另一次已恢复运行，不能丢弃致命现场。
  const fatalAt = text.search(/# A fatal error has been detected by the Java Runtime Environment:|# There is insufficient memory for the Java Runtime Environment/i);
  const hsTime = fatalAt >= 0 ? text.slice(fatalAt).match(/(?:# )?Time:\s*[^\r\n]*?\b(\d{1,2}:\d{2}:\d{2})\b/i)?.[1] : '';
  const tailTimes = Array.from(tail.matchAll(/\b(\d{1,2}:\d{2}:\d{2})\b/g)).map((m) => m[1]);
  if (fatalAt >= 0 && fatalAt < last.index && hsTime && tailTimes.length && tailTimes.every((time) => time <= hsTime)) return text;
  // 原生 OOM 的 hs_err 常被截断并附上认证日志；没有新启动标记时不能把它降成 unknown。
  if (fatalAt >= 0 && fatalAt < last.index && /# There is insufficient memory for the Java Runtime Environment/i.test(text)
      && !/Setting user:|Loading Minecraft .*with|Backend library:\s*LWJGL version/i.test(tail)) return text;
  if (fatalAt >= 0 && fatalAt < last.index && /Setting user:/i.test(tail)
      && !/logged in with entity id|加入了游戏|joined server|Process exited with status|OpenJDK exited with code|Java Exit code:/i.test(tail)) return text;
  const crashAt = text.search(/---- Minecraft Crash Report ----/i);
  const crashTime = crashAt >= 0 ? text.slice(crashAt).match(/Time:\s*[^\r\n]*?\b(\d{1,2}:\d{2}:\d{2})\b/i)?.[1] : '';
  if (crashAt >= 0 && crashAt < last.index && crashTime && tailTimes.length && tailTimes.every((time) => time <= crashTime)) return text;
  // launcher 日志先写退出码、再附同一次启动的 latest.log：相同启动时间且尾部没有
  // 新退出记录时属于同次运行；只有真正不同的启动时间才另立会话。
  const tailLaunchTime = tail.match(/^\[(\d{1,2}:\d{2}:\d{2})\].*(?:ModLauncher running:|Loading Minecraft .*with|Setting user:|Forge Mod Loader version)/m)?.[1];
  const prefixLaunchTime = text.slice(0, last.index).match(/^\[(\d{1,2}:\d{2}:\d{2})\].*(?:ModLauncher running:|Loading Minecraft .*with|Setting user:|Forge Mod Loader version)/m)?.[1];
  if (tailLaunchTime && tailLaunchTime === prefixLaunchTime
      && !/Process exited with status|OpenJDK exited with code|Java Exit code:/i.test(tail)) return text;
  // 某些导出先记录异常退出，再附上同一次启动的 latest.log；尾部时间不晚于
  // 退出记录时不是新会话，不能丢掉已经发生的终止异常。
  const exitAt = text.search(/(?:Process exited with status:\s*exit (?:code|status):\s*(?:[1-9]\d*|0x[0-9a-f]+)|OpenJDK exited with code\s*:?\s*-?(?:[1-9]\d*|0x[0-9a-f]+))/i);
  // 导出顺序可能把 latest/debug 重复附在已经失败退出的 Mixin 会话之后；
  // 尾部没有新的退出记录时，不能丢掉退出前的最终注入异常。
  if (exitAt >= 0 && exitAt < last.index && hasFatalMixinApplyFailure(text.slice(0, last.index))
      && !/Process exited with status|OpenJDK exited with code|Java Exit code:/i.test(tail)) return text;
  const exitScope = exitAt >= 0 ? text.slice(Math.max(0, exitAt - 2000), exitAt) : '';
  const exitTime = Array.from(exitScope.matchAll(/\b(\d{1,2}:\d{2}:\d{2})\b/g)).pop()?.[1] || '';
  if (exitAt >= 0 && exitAt < last.index && exitTime && tailTimes.length && tailTimes.every((time) => time <= exitTime)
      && !/ModLauncher running:|Loading Minecraft .*with|Setting user:|Backend library:\s*LWJGL version|Forge Mod Loader version\s+[\w.+-]+\s+for Minecraft/i.test(tail)) return text;
  // 崩溃报告之后附加的启动器/认证日志仍属于已经终止的这次运行。
  if (crashAt >= 0 && crashAt < last.index) return text;
  // 部分导出把 latest.log 重复附在退出记录后；只有尾部带启动标记且没有新退出记录，
  // 才视为同次启动的重复导出。单独的后续日志片段必须独立判断状态。
  if (exitAt >= 0 && exitAt < last.index
      && /Loading Minecraft .*with|Setting user:|Backend library:\s*LWJGL version|Forge Mod Loader version\s+[\w.+-]+\s+for Minecraft/i.test(tail)
      && !/Process exited with status|OpenJDK exited with code|Java Exit code:/i.test(tail)) return text;
  return tail;
}

// 只把最后的致命现场作为额外匹配证据：早期 401、配置解析等独立警告仍照常参与匹配，
// 但不能凭更醒目的日志行掩盖随后出现的最终异常。
function hasRecordedProcessExit(raw) {
  return Array.from(raw.matchAll(PROCESS_EXIT_RE)).length > 0;
}

// 后台线程 OOM 后即使 integrated server 写了 crash report，也只能证明该服务器停止；
// 没有进程退出码时，客户端进程最终状态仍未记录。判断必须看最后一次明确线程的 OOM，
// 不能因为早期后台 OOM 就把随后 Render thread / main 的致命 OOM 也降级。
function unresolvedBackgroundOomIndex(raw) {
  if (hasRecordedProcessExit(raw)) return -1;
  const events = [];
  const uncaught = raw.search(/ThreadGroup:uncaughtException/i);
  if (uncaught >= 0) {
    const oom = raw.slice(uncaught).search(/OutOfMemoryError/i);
    if (oom >= 0) events.push({ index: uncaught + oom, background: true });
  }
  for (const line of Array.from(raw.matchAll(/^.*$/gm))) {
    if (!/OutOfMemoryError/i.test(line[0])) continue;
    const thread = line[0].match(/^\s*(?:\[[^\]]+\]\s*)?\[([^\]\r\n]+)\/(?:ERROR|FATAL|WARN|INFO)\]/i);
    if (!thread) continue;
    const name = thread[1].trim();
    events.push({ index: line.index + line[0].search(/OutOfMemoryError/i), background: !/^(?:main|render thread|server thread)$/i.test(name) });
  }
  const lastOom = events.pop();
  if (!lastOom || !lastOom.background) return -1;
  // integrated server 的 crash report 不是客户端进程退出证据；Render thread / main
  // 的崩溃报告或完整 Minecraft Crash Report 则是最终进程证据。
  const clientCrash = Array.from(raw.matchAll(/\[(?:Render thread|main)\/(?:ERROR|FATAL)\]:\s*(?:Preparing crash report|This crash report has been saved)|---- Minecraft Crash Report ----/gi)).pop();
  if (clientCrash && clientCrash.index > lastOom.index) return -1;
  return lastOom.index;
}

function hasUnresolvedBackgroundOom(raw) {
  return unresolvedBackgroundOomIndex(raw) >= 0;
}

const CLIENT_LOG_LINE_RE = /^\s*(?:\[[^\]]+\]\s*)?\[(Render thread|main)(?:\/(ERROR|FATAL|WARN|INFO))?\](?:\s*\[[^\]\r\n]+\/(ERROR|FATAL|WARN|INFO)\])?:\s*(.*)$/i;
const OPTIONAL_INTEGRATION_RE = /broken implementation of [A-Za-z_$][A-Za-z0-9_.$]*Api\b/i;
const OPTIONAL_INTEGRATION_FAILURE_RE = new RegExp(`${OPTIONAL_INTEGRATION_RE.source}[\\s\\S]{0,500}?RuntimeException:\\s*[^\\r\\n]+`, 'gi');
const STARTUP_EVIDENCE_RE = /Setting user:|Sound engine started|Created:\s*\d+x\d+.*atlas|Time from main menu to in-game|Total time to load game|loaded \d+ advancements/i;

function startupEvidenceIndex(raw) {
  const marks = Array.from(raw.matchAll(new RegExp(STARTUP_EVIDENCE_RE.source, 'gi')));
  return marks.length ? marks[marks.length - 1].index : -1;
}

// ModMenuApi 等可选集成在启动阶段失败后，只要客户端继续完成启动，就不能再据此
// 判定 launchState=failed；若日志在此中断，则仍保留最终故障证据。
function hasUnrecoveredIntegrationFailure(raw) {
  const failure = Array.from(raw.matchAll(OPTIONAL_INTEGRATION_FAILURE_RE)).pop();
  if (!failure) return false;
  const started = Array.from(raw.matchAll(new RegExp(STARTUP_EVIDENCE_RE.source, 'gi')))
    .some((m) => m.index > failure.index);
  return !started;
}

function isClientExceptionLine(line, nextLine = '') {
  const match = line.match(CLIENT_LOG_LINE_RE);
  if (!match) return null;
  const level = String(match[2] || match[3] || '').toUpperCase();
  const message = match[4];
  if (/^(?:\[STDERR\]:\s*)?(?:java\.lang\.)?Exception:\s*Stack trace\b/i.test(message)) return null;
  const sameLine = /\b(?:[A-Za-z_$][A-Za-z0-9_$]*\.)*[A-Za-z_$][A-Za-z0-9_$]*(?:Exception|Error)\b/.test(message);
  const nextIsException = EXCEPTION_HEADER_RE.test(nextLine);
  const assertion = /\bAssertion Failed\b|Failed to load required shader programs/i.test(message);
  if (!sameLine && !nextIsException && !assertion) return null;
  return { level, message };
}

// 资源包/JAR 扫描器会捕获损坏归档并继续运行；这类日志头不是未捕获的客户端异常。
function isCaughtResourceLoadFailure(line, nextLine = '') {
  return /Failed to open pack\b|Error analyzing\s+\[[^\]]+\]|(?:Failed|Error) (?:to )?(?:load|open|read) (?:resource )?pack\b|(?:Failed|Error) (?:to )?(?:load|open|read) jar\b|Unhandled error loading model\b|(?:Failed|Unable) to (?:parse|load) (?:recipe|model|blockstate|item model)\b/i.test(line)
    && (/zip|jar|pack|mcaddon/i.test(line) || EXCEPTION_HEADER_RE.test(nextLine));
}

// 只有明确捕获的归档加载失败，且之后确实完成启动、又没有最终致命证据时才恢复。
function hasRecoveredResourceLoadFailure(raw) {
  const lines = Array.from(raw.matchAll(/^.*$/gm));
  const failures = lines.filter((line, i) => isCaughtResourceLoadFailure(line[0], lines[i + 1] ? lines[i + 1][0] : ''));
  const first = failures[0];
  const last = failures[failures.length - 1];
  if (!first || !last) return false;
  const afterFirst = raw.slice(first.index);
  if (!/Sound engine started|Created:\s*\d+x\d+.*atlas|Loaded \d+ advancements|logged in with entity id|加入了游戏|joined server|Connected to a server/i.test(afterFirst)) return false;
  const afterLast = raw.slice(last.index);
  if (hasFailedWrapperExit(afterLast) || openjdkNonzeroExit(afterLast) || hasPostWorldUncaughtException(raw)) return false;
  return !/Minecraft Crash Report|Preparing crash report|Unreported exception thrown|Reported exception thrown|ReportedException\s*:|A fatal error has been detected|hs_err_pid|OutOfMemoryError|Exception in thread|ModLoadingException|Failed to start FML/i.test(afterLast);
}

// 光影编译器明确关闭光影后仍完成资源/进度加载，是已捕获的降级，不是进程崩溃。
function hasRecoveredShaderCompileFailure(raw) {
  const marker = /(?:Failed to create shader rendering pipeline,?\s*)?disabling shaders!?/i.exec(raw);
  if (!marker) return false;
  const before = raw.slice(Math.max(0, marker.index - 8000), marker.index);
  const after = raw.slice(marker.index);
  if (!/ShaderCompileException|Couldn't compile|Failed to compile[^\n]*shader|shader[^\n]*not supported/i.test(before)) return false;
  if (!/Sound engine started|Loaded \d+ advancements|logged in with entity id|加入了游戏|joined server|Connected to a server/i.test(after)) return false;
  return !/Minecraft Crash Report|Preparing crash report|Unreported exception thrown|Reported exception thrown|ReportedException\s*:|A fatal error has been detected|hs_err_pid|OutOfMemoryError|Exception in thread|ThreadGroup:uncaughtException/i.test(after)
    && !hasFailedWrapperExit(after) && !openjdkNonzeroExit(after);
}

// 资源重载器明确捕获 OOM、移除全部资源包并继续后续加载时，只证明这次重载
// 已恢复；没有崩溃报告或失败退出码不能断言客户端进程崩溃，也不能假装已经启动完成。
function hasRecoveredResourceReloadOom(raw) {
  const marker = /Caught error loading resourcepacks, removing all selected resourcepacks/i.exec(raw);
  if (!marker) return false;
  const before = raw.slice(Math.max(0, marker.index - 8000), marker.index);
  const after = raw.slice(marker.index);
  if (!/OutOfMemoryError/i.test(`${before}\n${after.slice(0, 8000)}`)) return false;
  if (/Minecraft Crash Report|Preparing crash report|Unreported exception thrown|Reported exception thrown|ReportedException\s*:|A fatal error has been detected|hs_err_pid|Exception in thread|ThreadGroup:uncaughtException/i.test(after)) return false;
  if (hasFailedWrapperExit(after) || openjdkNonzeroExit(after)) return false;
  return /Reloading ResourceManager|Resource pack reloaded|Loaded \d+ advancements|Sound engine started|Created:\s*\d+x\d+.*atlas|bedrock model|model[\s\S]{0,120}loading/i.test(after);
}

// 加载器下载更新后经 ForkedNeedsRestartUI 主动 System.exit，是重启生命周期而非崩溃。
function hasRequestedLoaderRestart(raw) {
  return /ForkedNeedsRestartUI\.exit[\s\S]{0,6000}FMLSecurityManager\$ExitTrappedException/i.test(raw)
    && !/Minecraft Crash Report|Preparing crash report|Unreported exception thrown|Reported exception thrown|A fatal error has been detected|hs_err_pid/i.test(raw);
}

// 后台执行器已经打印 Mixin 异常，但随后仍完成资源/进度加载，且没有崩溃报告或失败退出码；
// 只能确认这次后台任务失败，不能把整个客户端进程判为已崩溃。
export function hasRecoveredBackgroundMixinFailure(raw) {
  const mixinAt = raw.search(/(?:MixinTransformerError|MixinApplyError):/i);
  if (mixinAt < 0) return false;
  const prefixes = Array.from(raw.slice(0, mixinAt).matchAll(/\[([^\]\n]+)\/(?:ERROR|FATAL)\]:/gi));
  const thread = prefixes.at(-1)?.[1] || '';
  if (!/(?:Reload|Worker|Executor|pool-|Async|IO-Worker)/i.test(thread)) return false;
  const after = raw.slice(mixinAt);
  if (/Minecraft Crash Report|Preparing crash report|Unreported exception thrown|Reported exception thrown|ReportedException\s*:|A fatal error has been detected|hs_err_pid|Exception in thread|ThreadGroup:uncaughtException/i.test(after)) return false;
  if (hasFailedWrapperExit(after) || openjdkNonzeroExit(after) || hasFatalMixinApplyFailure(after)) return false;
  if (/\[(?![^\]\n]*(?:Reload|Worker|Executor|pool-|Async|IO-Worker))[^\]\n]+\/(?:FATAL|ERROR)\]:[^\n]*(?:MixinApplyError|MixinTransformerError|Mixin prepare)/i.test(after)) return false;
  return /Loaded \d+ advancements|Sound engine started|TitleScreen opened|Time from main menu to in-game/i.test(after);
}

// 已进世界后未被宿主捕获的客户端异常仍是致命结果；不能把“进世界后的所有异常”
// 一律当成正常。Caught an error / suppressing error 等明确捕获语义不在此列。
function hasPostWorldUncaughtException(raw) {
  const joins = Array.from(raw.matchAll(/logged in with entity id|加入了游戏|joined server|Connected to a server/gi));
  const lastJoin = joins.pop();
  if (!lastJoin) return false;
  // 已进世界后的普通异常块若之后仍持续运行并正常 Stopping!，且没有崩溃报告、
  // 未捕获线程异常、窗口失败或失败退出码，说明宿主已恢复；不能仅凭 ERROR 判崩溃。
  const afterJoin = raw.slice(lastJoin.index);
  const cleanStopAt = afterJoin.search(/Stopping!\s*(?:\r?\n|$)/i);
  // 已进世界后的普通 ERROR 不是终态：日志截断、没有停服或失败退出时仍应保持 unknown。
  if (!/(?:OpenJDK exited with code|Process exited with status|Java Exit code:|游戏进程结束|Stopping!|Stopping server|Saving worlds)/i.test(afterJoin)
      && !/Minecraft Crash Report|Preparing crash report|Unreported exception thrown|ReportedException\s*:|Encountered an unexpected exception|A fatal error has been detected|hs_err_pid|OutOfMemoryError|ExceptionInInitializerError|Window(?:\.|\$)WindowInitFailed|Exception in thread|ThreadGroup:uncaughtException|(?:^|\n)\s*(?:\[[^\]\n]+\]\s*)*(?::\s*)?(?:[\w$]+\.)+[\w$]*(?:Exception|Error)(?::|\s*$)/i.test(afterJoin)) return false;
  if (cleanStopAt >= 0 && !hasFailedWrapperExit(afterJoin) && !openjdkNonzeroExit(afterJoin)
    && !/Minecraft Crash Report|Preparing crash report|Unreported exception thrown|ReportedException\s*:|Encountered an unexpected exception|A fatal error has been detected|hs_err_pid|OutOfMemoryError|ExceptionInInitializerError|Window(?:\.|\$)WindowInitFailed|Exception in thread|ThreadGroup:uncaughtException/i.test(afterJoin)) return false;
  // 光影编译器明确关闭光影后，后续编译栈是已捕获的降级；仍有渲染/保存活动时不是进程崩溃。
  if (/Failed to create shader rendering pipeline, disabling shaders!/i.test(afterJoin)
      && /cursor visibility:|Destroying pipeline|Creating pipeline for dimension|Saving and pausing game/i.test(afterJoin)
      && !/Minecraft Crash Report|Preparing crash report|Unreported exception thrown|ReportedException\s*:|A fatal error has been detected|hs_err_pid|OutOfMemoryError|Exception in thread|ThreadGroup:uncaughtException/i.test(afterJoin)
      && !hasFailedWrapperExit(afterJoin) && !openjdkNonzeroExit(afterJoin)) return false;
  const lines = Array.from(raw.matchAll(/^.*$/gm));
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (line.index <= lastJoin.index) continue;
    // 任务执行器会捕获任务异常并打印堆栈；没有最终崩溃报告/失败退出码时不是进程崩溃。
    if (/Caught an error from mod plugin|Caught exception during event|Caught error doing task|Error executing task|Failed to process task|suppressing error|suppressed/i.test(line[0]) || OPTIONAL_INTEGRATION_RE.test(line[0])) continue;
    if (isCaughtResourceLoadFailure(line[0], lines[i + 1] ? lines[i + 1][0] : '')) continue;
    // 资源路径/图片/JSON 异常由资源加载器捕获；其后仍有活动时不是未捕获进程异常。
    if (/^\s*(?:[\w$]+\.)*(?:InvalidIdentifierException|FileNotFoundException|JsonParseException|JsonSyntaxException|MalformedJsonException|IOException):/.test(lines[i + 1]?.[0] || '')) continue;
    // 光影重载明确回退到无光影并继续游戏：编译器异常已捕获，不是进程崩溃。
    if (/Failed to create shader rendering pipeline, disabling shaders!/i.test(line[0])) continue;
    const info = isClientExceptionLine(line[0], lines[i + 1] ? lines[i + 1][0] : '');
    if (!info || !/^(?:ERROR|FATAL)$/i.test(info.level)) continue;
    return true;
  }
  return false;
}

// lifecycle/注册失败可能已被 Forge 捕获，随后客户端仍进入资源重载或模型烘焙。
// 这类故障必须保留为 warning，但不能仅凭 “broken mod state” 一行就宣称进程崩溃。
function hasNonFatalLifecycleFailure(raw) {
  const failures = Array.from(raw.matchAll(/Failed to complete lifecycle event\s+\w+|Caught exception during event\s+\w+|Exception caught during firing event|(?:NetworkDirection (?:Channel|channel)|ID)\s+[^\r\n]*already registered/gi));
  const lastFailure = failures.pop();
  if (!lastFailure) return false;
  if (hasFailedWrapperExit(raw.slice(lastFailure.index)) || openjdkNonzeroExit(raw.slice(lastFailure.index))) return false;
  if (/Minecraft Crash Report|Preparing crash report|Unreported exception thrown|Reported exception thrown|ReportedException\s*:|A fatal error has been detected|hs_err_pid|OutOfMemoryError/i.test(raw.slice(lastFailure.index))) return false;
  return /Reloading ResourceManager|Resource pack reloaded|Loaded \d+ advancements|Sound engine started|Created:\s*\d+x\d+.*atlas|\bMod\b[^\r\n]*\binitialized\b|Cowardly refusing to send event[^\r\n]*broken mod state/i.test(raw.slice(lastFailure.index));
}

// 启动完成后的最后一条实时异常优先于更早的可选集成/配置警告。WARN/INFO 且没有
// 后续进程失败证据时，它只是运行时功能故障，不应继承 crash 严重度。
function finalLiveFault(raw) {
  const started = startupEvidenceIndex(raw);
  if (started < 0) return null;
  const lines = Array.from(raw.matchAll(/^.*$/gm));
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = lines[i];
    if (line.index <= started) break;
    const info = isClientExceptionLine(line[0], lines[i + 1] ? lines[i + 1][0] : '');
    if (!info) continue;
    const tail = raw.slice(line.index);
    const nonFatal = /^(?:WARN|INFO)$/i.test(info.level)
      && !hasFailedWrapperExit(tail)
      && !openjdkNonzeroExit(tail)
      && !/Minecraft Crash Report|Preparing crash report|Unreported exception thrown|Reported exception thrown|A fatal error has been detected|hs_err_pid/i.test(tail);
    return { index: line.index, nonFatal };
  }
  return null;
}

// 取最后一个 suppressed 块的最内层原因；不依赖具体控制器或原生库名称。
function deepestSuppressedCause(text) {
  const matches = Array.from(String(text || '').matchAll(/\bSuppressed:\s*([A-Za-z_$][A-Za-z0-9_.$]*)/g));
  const last = matches.pop();
  if (!last) return null;
  const tail = String(text).slice(last.index + last[0].length);
  const nested = extractCausedByChain(tail).map((x) => String(x).toLowerCase());
  return nested.reverse().find((x) => !WRAPPER_CLASSES.has(x)) || String(last[1]).split('.').pop().toLowerCase();
}

function finalFaultText(text) {
  const raw = latestLogSession(maskSpecificationReports(repairBrokenRedaction(String(text == null ? '' : text))));
  const crash = Array.from(raw.matchAll(/---- Minecraft Crash Report ----|Preparing crash report with UUID/gi)).pop();
  let start = -1;

  if (hasUnresolvedBackgroundOom(raw)) {
    start = unresolvedBackgroundOomIndex(raw);
  } else if (crash && /^---- Minecraft Crash Report ----/.test(crash[0])) {
    start = crash.index;
  } else if (crash) {
    // 有些启动器只写 “Preparing crash report”，正文仍在它前面。优先找到包含
    // suppressed 根因的最外层异常，而不是误取崩溃报告前最后一条普通 ERROR。
    const before = raw.slice(0, crash.index);
    const suppressed = Array.from(before.matchAll(/\bSuppressed:/gi)).pop();
    const headers = Array.from(before.matchAll(/^.*$/gm)).filter((m) => EXCEPTION_HEADER_RE.test(m[0]));
    const anchor = suppressed || headers.pop();
    if (anchor) {
      start = anchor.index;
      if (suppressed) {
        const outer = headers.filter((m) => m.index < anchor.index).pop();
        if (outer) start = outer.index;
      }
    } else {
      const prior = Array.from(before.matchAll(/^(?:\[[^\]]+\]\s*)?\[[^\]\r\n]+\/(?:ERROR|FATAL)\][^\r\n]*/gim))
        .filter((m) => !/Preparing crash report/i.test(m[0]) && !/\/(?:ERROR|FATAL)\]:\s*$/.test(m[0])).pop();
      if (prior) start = prior.index;
    }
  }

  const liveFault = finalLiveFault(raw);
  if (start < 0 && liveFault) {
    start = liveFault.index;
    // “Unreported exception thrown” 可能先包住汇总外壳，真正的根因栈在随后重复出现；
    // 同一实时故障块内仍以最后一条明确失败语义为最终现场。
    const explicit = Array.from(raw.slice(start).matchAll(/^(?:\[[^\]]+\]\s*)?\[[^\]\r\n]+\/(?:ERROR|FATAL)\][^\r\n]*(?:Unable to launch|Missing or unsupported mandatory dependencies|Caught an error from mod plugin|Caught exception during event|Caught error doing task|broken implementation of [A-Za-z_$][A-Za-z0-9_.$]*Api|Failed to load required shader programs)|Unable to launch|Missing or unsupported mandatory dependencies|Caught an error from mod plugin|Caught exception during event|Caught error doing task|broken implementation of [A-Za-z_$][A-Za-z0-9_.$]*Api|Failed to load required shader programs/gim)).pop();
    if (explicit && explicit.index > 0) start += explicit.index;
  }
  if (start < 0) {
    const fault = Array.from(raw.matchAll(/^(?:\[[^\]]+\]\s*)?\[[^\]\r\n]+\/(?:ERROR|FATAL)\][^\r\n]*(?:Unable to launch|Missing or unsupported mandatory dependencies|Caught an error from mod plugin|Caught exception during event|Caught error doing task|broken implementation of [A-Za-z_$][A-Za-z0-9_.$]*Api|Failed to load required shader programs)|Unable to launch|Missing or unsupported mandatory dependencies|Caught an error from mod plugin|Caught exception during event|Caught error doing task|broken implementation of [A-Za-z_$][A-Za-z0-9_.$]*Api|Failed to load required shader programs/gim)).pop();
    start = fault ? fault.index : -1;
  }
  if (start < 0) {
    const exit = Array.from(raw.matchAll(PROCESS_EXIT_RE)).filter((m) => Number(m[1]) !== 0).pop();
    if (exit) start = Math.max(0, exit.index - 1500);
  }
  // 普通内容解析/联网 ERROR 不能冒充 launched 日志的最终故障；早期独立警告仍由整段匹配保留。
  if (start < 0 && detectOutcome(raw) === 'crashed') {
    const error = Array.from(raw.matchAll(/^(?:\[[^\]]+\]\s*)?\[[^\]\r\n]+\/(?:ERROR|FATAL)\][^\r\n]*/gim))
      .filter((m) => !/\/(?:ERROR|FATAL)\]:\s*$/.test(m[0])).pop();
    start = error ? error.index : -1;
  }
  if (start < 0) return '';

  let end = raw.length;
  // Unable to launch 后面的 ThreadGroup 常只是 FMLSecurityManager ExitTrapped 外壳，
  // 根因在它之前；不能把 System.exit 的包装异常当成最终故障。
  if (!crash || hasUnresolvedBackgroundOom(raw)) {
    const uncaught = raw.indexOf('ThreadGroup:uncaughtException', start);
    if (uncaught >= 0) end = uncaught;
  }
  const faultLines = raw.slice(start, end).split(/\r?\n/);
  if (crash && !hasUnresolvedBackgroundOom(raw)) return faultLines.join('\n');
  // 非崩溃报告的故障块只取根因栈，避免把随后几分钟的独立网络警告算进最终现场。
  const blank = faultLines.findIndex((line, index) => index > 2 && !line.trim());
  let length = blank > 2 ? blank : 121;
  let sawFrame = false;
  for (let i = 1; i < Math.min(faultLines.length, length); i += 1) {
    const line = faultLines[i];
    if (/^\s*at\s+/.test(line)) sawFrame = true;
    if (sawFrame && /^\s*(?:\[[^\]]+\]\s*)?\[[^\]\r\n]+\/(?:INFO|WARN|ERROR|FATAL)\]/.test(line)
        && !/^\s*(?:Caused by:|Suppressed:)/.test(line)) {
      length = i;
      break;
    }
  }
  return faultLines.slice(0, length).join('\n');
}

// 客户端保存并暂停游戏后，启动器可能仍以非 0 码结束；只要最终会话已经进世界、
// 保存了三个维度，且之后没有崩溃报告或未捕获异常，就不能把更早的扫描异常当终态。
const hasSavedWorldShutdown = (raw) => {
  const noFinalCrash = !/Minecraft Crash Report|Preparing crash report|Unreported exception thrown|Reported exception thrown|ReportedException\s*:|A fatal error has been detected|hs_err_pid|Window(?:\.|\$)WindowInitFailed|Exception in thread "[^"]+"\s+[\w.$]*(?:Exception|Error):/i.test(raw);
  // 完整登出停服序列本身证明已经进入世界；重复导出的 latest.log 尾部可能没有登录行或退出码。
  if (noFinalCrash && /Stopping singleplayer server as player logged out/i.test(raw)
      && /Stopping (?:singleplayer server|server)/i.test(raw)
      && /Saving players/i.test(raw) && /Saving worlds/i.test(raw)
      && /Holder lookups applied/i.test(raw)) return true;
  const join = raw.search(/logged in with entity id|加入了游戏|joined server|Connected to a server|Loaded \d+ advancements/i);
  if (join < 0) return false;
  const afterJoin = raw.slice(join);
  const hasExit = /(?:OpenJDK exited with code|Process exited with status:\s*exit (?:status|code):|Java Exit code:)\s*:?\s*-?(?:\d+|0x[0-9a-f]+)/i.test(afterJoin);
  if (!/Saving and pausing game/i.test(afterJoin)) return false;
  for (const dimension of ['Overworld', 'Nether', 'The End']) {
    if (!new RegExp(`Saving chunks for level[^\\n]*${dimension}`, 'i').test(afterJoin)) return false;
  }
  return noFinalCrash && hasExit;
};

/** 判断日志结果：已进入世界 / 崩溃 / 未知。 */
const hasUncaughtClassVersionFailure = (raw) => {
  const at = raw.search(/java\.lang\.ThreadGroup:uncaughtException:\d+\]:[\s\S]{0,10000}UnsupportedClassVersionError:/i);
  if (at < 0) return false;
  const tail = raw.slice(at);
  return /class file version\s+\d+(?:\.\d+)?[\s\S]{0,500}?up to\s+\d+(?:\.\d+)?/i.test(tail)
    && !/Sound engine started|TitleScreen opened|Time from main menu to in-game|logged in with entity id|加入了游戏/i.test(tail);
};

export function detectOutcome(text) {
  const raw = latestLogSession(maskSpecificationReports(repairBrokenRedaction(String(text == null ? '' : text))));
  // 关闭看门狗报告后仍完成 Stopping! 且没有超时/卡死触发证据时，按正常关服处理。
  const shutdownReportAt = raw.search(/Description:\s*Client shutdown from post-main/i);
  const completedStopAt = shutdownReportAt >= 0 ? raw.slice(shutdownReportAt).search(/^(?:\[[^\]\r\n]+\]\s*(?::\s*)?){1,2}Stopping!\s*$/mi) : -1;
  if (completedStopAt >= 0 && !/single server tick has taken|shutdown timeout|watchdog[^\n]*(?:timeout|timed out|too long|hung|failed)/i.test(raw.slice(shutdownReportAt))) return 'launched';
  if (FATAL_JVM_REPORT_RE.test(raw)) return 'crashed';
  // 区块写入和最终保存同时因堆 OOM 失败，已证明这次运行无法正常完成。
  if (/Failed to store chunk[\s\S]{0,12000}?Failed to save chunk[\s\S]{0,12000}?Caused by:\s*java\.lang\.OutOfMemoryError/i.test(raw)) return 'crashed';
  if ((/zip END header not found/i.test(raw) && (hasFailedWrapperExit(raw) || openjdkNonzeroExit(raw)))
      || /Unable to launch[\s\S]{0,12000}?UnsatisfiedLinkError:[^\n]*missing compatible architecture/i.test(raw)) return 'crashed';
  if (/Synchronous work queue completed exceptionally[\s\S]{0,4000}?(?:NoClassDefFoundError|ClassNotFoundException)/i.test(raw)) return 'crashed';
  if (hasFatalMixinApplyFailure(raw)) return 'crashed';
  // 启动前内存/环境要求拦截不是 JVM 崩溃；FATAL 只是检查器的日志级别。
  if (/The unmet requirement is:|Can'?t launch the game as a requirement isn'?t met/i.test(raw)
      && !/Sound engine started|Loaded \d+ advancements|logged in with entity id|加入了游戏|Minecraft Crash Report|A fatal error has been detected/i.test(raw)) return 'unknown';
  const serverJoinlessRaw = raw.replace(/^.*\[Server thread\/[^\]]+\].*(?:logged in with entity id|加入了游戏).*$/gmi, '');
  if (/A critical error occurred instantiating the gui factory for mod\s+[\w.-]+/i.test(raw)
      && !/logged in with entity id|加入了游戏|Minecraft Crash Report|A fatal error has been detected/i.test(serverJoinlessRaw)) return 'unknown';
  if (hasSavedWorldShutdown(raw)) return 'launched';
  // 客户端已执行 Stopping! 后的关闭清理异常（如 TextureManager.close）不等于游戏启动崩溃。
  if (/Stopping!\s*(?:\r?\n|$)[\s\S]{0,6000}?Shutdown failure![\s\S]{0,3000}?(?:TextureManager\.close|Minecraft\.close)/i.test(raw)
      && !/Minecraft Crash Report|Preparing crash report|Unreported exception thrown|ReportedException\s*:|A fatal error has been detected/i.test(raw)) return 'launched';
  // 客户端 crash report 内的 Render thread OOM 是最终进程故障，不能被后面拼接的
  // debug.log 重复 OOM 当成 integrated server 的后台未决 OOM。
  if (/---- Minecraft Crash Report ----[\s\S]{0,4000}?Thread:\s*Render thread[\s\S]{0,4000}?OutOfMemoryError/i.test(raw)) return 'crashed';
  // 资源重载线程的最终成员链接错误会随后出现 Stopping!/EGLBridge: Terminating；
  // 这不是正常关服，也不能被“已捕获资源包错误”或“已加载资源 + Stopping!”掩盖。
  if (/NoSuchMethodError:\s*'?[\w$]+\s+org\.lwjgl\.openal\.ALC10\.alcGetCurrentContext\([^\n]*[\s\S]{0,5000}?com\.sonicether\.soundphysics\.SoundPhysics\.setupEFX[\s\S]{0,5000}?Stopping!\s*\r?\nEGLBridge:\s*Terminating/i.test(raw)) return 'crashed';
  // 后台线程 OOM 后没有进程退出记录：即使 integrated server 写了 crash report，
  // 也只能证明该服务器停止，不能断言客户端进程已经崩溃。
  if (hasUnresolvedBackgroundOom(raw)) return 'unknown';
  if (hasRecoveredResourceReloadOom(raw)) return 'unknown';
  // 完整崩溃报告是最终现场；后附同次启动的 latest.log 或恢复启发式不能把它降级。
  if (/---- Minecraft Crash Report ----/i.test(raw)) return 'crashed';
  if (hasRequestedLoaderRestart(raw)) return 'launched';
  if (hasRecoveredBackgroundMixinFailure(raw)) return 'unknown';
  const issueManagerAt = raw.search(/Failed to instantiate constructor[\s\S]{0,1600}?IssueManager\.lambda\$initiateIssues/i);
  if (issueManagerAt >= 0 && /Sound engine started|Loaded \d+ advancements|TitleScreen opened|Time from main menu to in-game|Launch took [\d.]+s \(JVM start to title-screen-operable\)/i.test(raw.slice(issueManagerAt))
      && !/Minecraft Crash Report|Preparing crash report|Unreported exception thrown|A fatal error has been detected|hs_err_pid|Process exited with status:\s*exit (?:status|code):\s*[1-9]|OpenJDK exited with code\s*:?\s*-?[1-9]/i.test(raw.slice(issueManagerAt))) return 'unknown';
  if (/(?:NoClassDefFoundError|ClassNotFoundException):[\s\S]{0,3000}(?:FMLClientLaunchProvider|LaunchServiceHandlerDecorator|Minecraft\.main|Main\.main)/.test(raw)
      && !/Sound engine started|Loaded \d+ advancements|logged in with entity id|加入了游戏/i.test(raw)) return 'crashed';
  if (hasPostWorldUncaughtException(raw)) return 'crashed';
  if (/Failed to instantiate constructor[\s\S]{0,1600}?IssueManager\.lambda\$initiateIssues/i.test(raw)
      && !/Minecraft Crash Report|Preparing crash report|Unreported exception thrown|A fatal error has been detected|hs_err_pid|Process exited with status:\s*exit (?:status|code):\s*[1-9]|Sound engine started|TitleScreen opened|Time from main menu to in-game/i.test(raw)) return 'unknown';
  if (/Connected to a server with\s+|joined server|at\s+(?:net\.minecraft\.client\.network\.ClientPlayNetworkHandler\.onGameJoin|net\.minecraft\.client\.network\.ClientPlayNetworkHandler\.handleServerPlayReady)\(/i.test(raw)
      && !/Minecraft Crash Report|Preparing crash report|Unreported exception thrown|ReportedException\s*:|A fatal error has been detected|hs_err_pid/i.test(raw)) return 'launched';
  if (hasRecoveredResourceLoadFailure(raw) || hasRecoveredShaderCompileFailure(raw)) return 'launched';
  if (hasNonFatalLifecycleFailure(raw)) return 'launched';
  // 早期独立警告仍由整段匹配保留；必需依赖会阻塞加载，但没有退出记录时不能推断进程已崩溃。
  // 必须先判断后续会话是否恢复：theseus 的早期线程异常可能发生在真正进世界之前。
  if (recoveredAfterEarlyExit(raw, true) || recoveredAfterEarlyFatal(raw)) return 'launched';
  // Legacy Connector 明确捕获 coremod 初始化失败并继续运行：WARN 不是最终进程崩溃。
  if (/Legacy Connector:[\s\S]*InaccessibleObjectException/i.test(raw)
      && !/Minecraft Crash Report|Preparing crash report|Unreported exception thrown|ReportedException\s*:|A fatal error has been detected|hs_err_pid|\[(?:main\/)?FATAL\]/i.test(raw)) return 'unknown';
  // 后台文件监听/可选线程的未捕获异常之后仍完成启动，只证明该线程失败。
  const uncaughtAt = raw.search(/java\.lang\.ThreadGroup:uncaughtException:\d+\]:[\s\S]{0,10000}(?:Exception|Error)\b/i);
  if (hasUncaughtClassVersionFailure(raw)) return 'crashed';
  if (uncaughtAt >= 0 && /Sound engine started|TitleScreen opened|Time from main menu to in-game|Launch took [\d.]+s \(JVM start to title-screen-operable\)/i.test(raw.slice(uncaughtAt))
      && !/Process exited with status|OpenJDK exited with code|Java Exit code:|Minecraft Crash Report|Preparing crash report|Unreported exception thrown|A fatal error has been detected|hs_err_pid/i.test(raw.slice(uncaughtAt))) return 'unknown';
  if (uncaughtAt >= 0) return 'unknown';
  if (/java\.lang\.ThreadGroup:uncaughtException:\d+\]:[\s\S]{0,10000}(?:Exception|Error)\b/i.test(raw)) return 'crashed';
  if (/com\.modrinth\.theseus\.MinecraftLaunch\.relaunch[\s\S]*ThreadGroup:uncaughtException[\s\S]*(?:InvocationTargetException|NoClassDefFoundError)/i.test(raw)) return 'crashed';
  if (/Minecraft has crashed![\s\S]*?FormattedException:[^\n]*NoClassDefFoundError/i.test(raw)) return 'crashed';
  if (recoveredAfterCaughtFailure(raw)) return 'unknown';
  if (JVM_CREATE_FAILURE_RE.test(raw) || MODULE_RESOLUTION_FAILURE_RE.test(raw)) return 'crashed';
  // 资源重载线程的 OOM 已被游戏捕获、移除问题资源包并正常停止时，不是最终进程崩溃。
  if (/Caught error loading resourcepacks, removing all selected resourcepacks/i.test(raw)
      && /Stopping!/i.test(raw)
      && !/Minecraft Crash Report|Unreported exception thrown|Reported exception thrown|A fatal error has been detected/i.test(raw)) return 'launched';
  const nonzeroWrapperExit = hasFailedWrapperExit(raw);
  // 已加载资源并正常 Stopping! 结束，内容解析警告生成的错误行不等于进程崩溃。
  const cleanStopAt = raw.search(/Stopping!\s*(?:\r?\n|$)/i);
  const lastFailedExit = Array.from(raw.matchAll(/(?:Process exited with status:\s*exit (?:status|code):|Java Exit code:|游戏进程结束[：:]\s*退出码)\s*(-?(?:0x[\da-f]+|\d+))/gi))
    .filter((m) => Number(m[1]) !== 0).pop();
  const normalStopAfterExit = cleanStopAt >= 0 && (!lastFailedExit || cleanStopAt > lastFailedExit.index);
  // “OpenJDK exited with code : 0” 是正常退出；非 0 退出码必须优先于 Stopping!。
  const openjdkNonzero = openjdkNonzeroExit(raw);
  if (normalStopAfterExit && !openjdkNonzero && /Sound engine started|Loaded \d+ advancements/i.test(raw)
      && !/Minecraft Crash Report|Crash report saved to|This crash report has been saved|Preparing crash report|Encountered an unexpected exception|A fatal error has been detected|Unreported exception thrown|Reported exception thrown|ReportedException\s*:|Window(?:\.|\$)WindowInitFailed|Exception in thread "[^"]+"\s+[\w.$]*(?:Exception|Error):/i.test(raw)
      && !hasFatalMixinApplyFailure(raw)) return 'launched';
  // 先判断崩溃：崩溃日志里也可能出现 Sound engine started 等启动日志
  if (/Found duplicate mods|Duplicate mods found|zip END header not found|ClassTweakerFormatException|NoClassDefFoundError:\s*com[./]llamalad7[./]mixinextras[./]MixinExtrasBootstrap|Exception in thread "main"[\s\S]*?NoSuchMethodError|mio\.Wrapper[^\n]*InvocationTargetException[\s\S]*?NoSuchMethodError/i.test(raw)) return 'crashed';
  if (nonzeroWrapperExit || openjdkNonzero || /Failed to start FML|ModLoadingException/i.test(raw) || /Failed to setup mod\s+[\w.$-]+/i.test(raw) || /\[[^\]\n]*FATAL[^\]\n]*\]:\s*Mixin prepare (?:for mod\s+[\w.-]+\s+)?failed preparing/i.test(raw) || /MixinTargetAlreadyLoadedException|MixinApplyError/i.test(raw) || /Encountered an unexpected exception|Preparing crash report|This crash report has been saved/i.test(raw) || REPORTED_EXCEPTION_RE.test(raw) || WINDOW_INIT_FAILED_RE.test(raw) || hasFatalMixinApplyFailure(raw) || /The requested compatibility level JAVA_\d+ could not be set/i.test(raw) || /# a fatal error has been detected|exception_access_violation|minecraft crash report|hs_err_pid|unreported exception thrown|encountered an unexpected exception|preparing crash report|mod loading has failed|incompatible mods found|Mod resolution encountered an incompatible mod set|a mod crashed on startup|outofmemoryerror|error occurred during initialization of vm|could not reserve enough space for\s+\d+\s*KB object heap|error during pre-loading phase|exceptionininitializererror|unsupported class file major version|UnsupportedClassVersionError|failed to initialize graphics window with current settings|NoSuchMethodError:\s*org\.apache\.logging\.log4j\.core\.impl\.ThrowableProxy/i.test(raw)) {
    return 'crashed';
  }
  // 只有真正进入世界才算 launched
  if (/logged in with entity id|加入了游戏|joined server|Connected to a server|at\s+(?:net\.minecraft\.client\.network\.ClientPlayNetworkHandler\.onGameJoin|net\.minecraft\.client\.network\.ClientPlayNetworkHandler\.handleServerPlayReady)\(/i.test(raw)) {
    return 'launched';
  }
  return 'unknown';
}

/** 判断日志是正常启动、启动失败，还是无法确定。 */
export function detectLaunchState(text) {
  const raw = latestLogSession(maskSpecificationReports(repairBrokenRedaction(String(text == null ? '' : text))));
  const shutdownReportAt = raw.search(/Description:\s*Client shutdown from post-main/i);
  const completedStopAt = shutdownReportAt >= 0 ? raw.slice(shutdownReportAt).search(/^(?:\[[^\]\r\n]+\]\s*(?::\s*)?){1,2}Stopping!\s*$/mi) : -1;
  if (completedStopAt >= 0 && !/single server tick has taken|shutdown timeout|watchdog[^\n]*(?:timeout|timed out|too long|hung|failed)/i.test(raw.slice(shutdownReportAt))) return 'normal';
  if (FATAL_JVM_REPORT_RE.test(raw)) return 'failed';
  if (/Failed to store chunk[\s\S]{0,12000}?Failed to save chunk[\s\S]{0,12000}?Caused by:\s*java\.lang\.OutOfMemoryError/i.test(raw)) return 'failed';
  if (/---- Minecraft Crash Report ----[\s\S]{0,300}?Description:\s*Exception in server tick loop/i.test(raw)) return 'failed';
  if (hasFatalMixinApplyFailure(raw)) return 'failed';
  // 旧版 LaunchWrapper 在 JDK 9+ 的 AppClassLoader 上强转 URLClassLoader，启动已终止。
  if (/mio\.Wrapper\.main[\s\S]{0,1200}?ClassCastException:[\s\S]{0,500}?AppClassLoader cannot be cast to[\s\S]{0,300}?URLClassLoader/i.test(raw)
      && !/Sound engine started|TitleScreen opened|Time from main menu to in-game/i.test(raw)) return 'failed';
  if (/Synchronous work queue completed exceptionally[\s\S]{0,4000}?(?:NoClassDefFoundError|ClassNotFoundException)/i.test(raw)) return 'failed';
  if (hasFatalMixinApplyFailure(raw) && (hasFailedWrapperExit(raw) || openjdkNonzeroExit(raw))) return 'failed';
  if (/Unable to launch[\s\S]{0,12000}?missing compatible architecture/i.test(raw)) return 'failed';
  if (/The unmet requirement is:|Can'?t launch the game as a requirement isn'?t met/i.test(raw)
      && !/Sound engine started|Loaded \d+ advancements|logged in with entity id|加入了游戏|Minecraft Crash Report|A fatal error has been detected/i.test(raw)) return 'failed';
  const serverJoinlessRaw = raw.replace(/^.*\[Server thread\/[^\]]+\].*(?:logged in with entity id|加入了游戏).*$/gmi, '');
  if (/A critical error occurred instantiating the gui factory for mod\s+[\w.-]+/i.test(raw)
      && !/logged in with entity id|加入了游戏|Minecraft Crash Report|A fatal error has been detected/i.test(serverJoinlessRaw)) return 'failed';
  if (hasSavedWorldShutdown(raw)) return 'normal';
  if (/logged in with entity id|加入了游戏/i.test(raw) && /Stopping server/i.test(raw)
      && /Saving players/i.test(raw) && /Saving worlds/i.test(raw) && /OpenJDK exited with code\s*:?\s*0\b/i.test(raw)
      && !/Minecraft Crash Report|A fatal error has been detected|Unreported exception thrown|Reported exception thrown|hs_err_pid/i.test(raw)) return 'normal';
  if (/Game entered main loop!/i.test(raw)
      && !/Minecraft Crash Report|Preparing crash report|Unreported exception thrown|Reported exception thrown|A fatal error has been detected|hs_err_pid|Process exited with status:\s*exit (?:status|code):\s*-?(?:0x[\da-f]+|[1-9]\d*)|OpenJDK exited with code\s*:?\s*-?(?:0x[\da-f]+|[1-9]\d*)/i.test(raw)) return 'normal';
  if (/Saving and pausing game[\s\S]{0,1000}Saving chunks for level/i.test(raw)
      && !/Minecraft Crash Report|A fatal error has been detected|Unreported exception thrown|Reported exception thrown|Exception in thread|\[(?:main\/)?FATAL\]/i.test(raw)) return 'normal';
  if (/Stopping!\s*(?:\r?\n|$)[\s\S]{0,6000}?Shutdown failure![\s\S]{0,3000}?(?:TextureManager\.close|Minecraft\.close)/i.test(raw)
      && !/Minecraft Crash Report|Preparing crash report|Unreported exception thrown|ReportedException\s*:|A fatal error has been detected/i.test(raw)) return 'normal';
  if (/---- Minecraft Crash Report ----[\s\S]{0,4000}?Thread:\s*Render thread[\s\S]{0,4000}?OutOfMemoryError/i.test(raw)) return 'failed';
  if (hasUnresolvedBackgroundOom(raw)) return 'unknown';
  if (hasRecoveredResourceReloadOom(raw)) {
    const after = raw.slice(/Caught error loading resourcepacks, removing all selected resourcepacks/i.exec(raw).index);
    return /Loaded \d+ recipes[\s\S]*Loaded \d+ advancements/i.test(after) && /Sound engine started/i.test(after) ? 'normal' : 'unknown';
  }
  if (/---- Minecraft Crash Report ----/i.test(raw)) return 'failed';
  if (hasRequestedLoaderRestart(raw)) return 'normal';
  if (hasRecoveredBackgroundMixinFailure(raw)) return 'unknown';
  const issueManagerAt = raw.search(/Failed to instantiate constructor[\s\S]{0,1600}?IssueManager\.lambda\$initiateIssues/i);
  if (issueManagerAt >= 0 && /Sound engine started|Loaded \d+ advancements|TitleScreen opened|Time from main menu to in-game|Launch took [\d.]+s \(JVM start to title-screen-operable\)/i.test(raw.slice(issueManagerAt))
      && !/Minecraft Crash Report|Preparing crash report|Unreported exception thrown|A fatal error has been detected|hs_err_pid|Process exited with status:\s*exit (?:status|code):\s*[1-9]|OpenJDK exited with code\s*:?\s*-?[1-9]/i.test(raw.slice(issueManagerAt))) return 'normal';
  if (/(?:NoClassDefFoundError|ClassNotFoundException):[\s\S]{0,3000}(?:FMLClientLaunchProvider|LaunchServiceHandlerDecorator|Minecraft\.main|Main\.main)/.test(raw)
      && !/Sound engine started|Loaded \d+ advancements|logged in with entity id|加入了游戏/i.test(raw)) return 'failed';
  // 可选集成失败后仍完成客户端启动时，不再据此判定启动失败。
  if (hasUnrecoveredIntegrationFailure(raw)) return 'failed';
  const backgroundUncaughtAt = raw.search(/java\.lang\.ThreadGroup:uncaughtException:\d+\]:[\s\S]{0,10000}(?:Exception|Error)\b/i);
  if (hasUncaughtClassVersionFailure(raw)) return 'failed';
  if (backgroundUncaughtAt >= 0 && /Sound engine started|TitleScreen opened|Launch took [\d.]+s \(JVM start to title-screen-operable\)/i.test(raw.slice(backgroundUncaughtAt))
      && !/Minecraft Crash Report|Preparing crash report|Unreported exception thrown|A fatal error has been detected|hs_err_pid|Process exited with status|OpenJDK exited with code/i.test(raw.slice(backgroundUncaughtAt))) return 'normal';
  if (backgroundUncaughtAt >= 0) return 'unknown';
  if (hasRecoveredResourceLoadFailure(raw)) return 'normal';
  if (hasPostWorldUncaughtException(raw)) return 'failed';
  if (/Failed to instantiate constructor[\s\S]{0,1600}?IssueManager\.lambda\$initiateIssues/i.test(raw)
      && !/Minecraft Crash Report|Preparing crash report|Unreported exception thrown|A fatal error has been detected|hs_err_pid|Process exited with status:\s*exit (?:status|code):\s*[1-9]|Sound engine started|TitleScreen opened|Time from main menu to in-game/i.test(raw)) return 'unknown';
  if (hasNonFatalLifecycleFailure(raw)) return 'normal';
  // early theseus 线程异常之后可能已成功进世界，恢复判断必须先于启动器外壳规则。
  if (recoveredAfterEarlyExit(raw) || recoveredAfterEarlyFatal(raw) || recoveredAfterCaughtFailure(raw)) return 'normal';
  if (/java\.lang\.ThreadGroup:uncaughtException:\d+\]:[\s\S]{0,10000}(?:Exception|Error)\b/i.test(raw)) return 'failed';
  if (/com\.modrinth\.theseus\.MinecraftLaunch\.relaunch[\s\S]*ThreadGroup:uncaughtException[\s\S]*(?:InvocationTargetException|NoClassDefFoundError)/i.test(raw)) return 'failed';
  if (/Minecraft has crashed![\s\S]*?FormattedException:[^\n]*NoClassDefFoundError/i.test(raw)) return 'failed';
  if (JVM_CREATE_FAILURE_RE.test(raw) || MODULE_RESOLUTION_FAILURE_RE.test(raw)) return 'failed';
  if (/ModMenuApi[\s\S]{0,200}?(?:Setting user:|Sound engine started|Created:\s*\d+x\d+.*atlas)/i.test(raw)
      && !/NoClassDefFoundError|ClassNotFoundException|Minecraft Crash Report|Unreported exception thrown|Reported exception thrown/i.test(raw)) return 'normal';
  if (/Legacy Connector:[\s\S]*InaccessibleObjectException/i.test(raw)
      && !/Minecraft Crash Report|Preparing crash report|Unreported exception thrown|ReportedException\s*:|A fatal error has been detected|hs_err_pid|\[(?:main\/)?FATAL\]/i.test(raw)) return 'unknown';
  if (/NoSuchMethodError:\s*'?[\w$]+\s+org\.lwjgl\.openal\.ALC10\.alcGetCurrentContext\([^\n]*[\s\S]{0,5000}?com\.sonicether\.soundphysics\.SoundPhysics\.setupEFX/i.test(raw)) return 'failed';
  if (/Mod ID:\s*'[^']+',\s*Requested by:\s*'[^']+',\s*Expected range:\s*'[^']*',\s*Actual version:/i.test(raw)
      && /Launching target\s+'|Transformed (?:ModLauncher target )?/i.test(raw)) return 'unknown';
  if (/Missing or unsupported mandatory dependencies/i.test(raw)) {
    const dependencyAt = raw.search(/Missing or unsupported mandatory dependencies/i);
    // 依赖检查报错后仍进入目标启动或类转换，只能确认阻塞事实，不能补写进程终态。
    if (/Launching target\s+'|Transformed (?:ModLauncher target )?/i.test(raw.slice(dependencyAt))) return 'unknown';
  }
  if (/Found duplicate mods|Duplicate mods found|zip END header not found|ClassTweakerFormatException|NoClassDefFoundError:\s*com[./]llamalad7[./]mixinextras[./]MixinExtrasBootstrap|Exception in thread "main"[\s\S]*?NoSuchMethodError|mio\.Wrapper[^\n]*InvocationTargetException[\s\S]*?NoSuchMethodError/i.test(raw)) return 'failed';
  if (/Caught error loading resourcepacks, removing all selected resourcepacks/i.test(raw)
      && /Stopping!\s*(?:\r?\n|$)/i.test(raw)
      && !/Minecraft Crash Report|Unreported exception thrown|Reported exception thrown|A fatal error has been detected/i.test(raw)) return 'failed';
  const nonzeroWrapperExit = hasFailedWrapperExit(raw);
  const failed =
    /ERROR DISPLAY[\s\S]{0,1200}(?:Failed to find a valid GLFW profile|none of them worked)/i.test(raw) || nonzeroWrapperExit || openjdkNonzeroExit(raw) || /Failed to setup mod\s+[\w.$-]+/i.test(raw) || /\[[^\]\n]*FATAL[^\]\n]*\]:\s*Mixin prepare (?:for mod\s+[\w.-]+\s+)?failed preparing/i.test(raw) || /MixinTargetAlreadyLoadedException|MixinApplyError/i.test(raw) || REPORTED_EXCEPTION_RE.test(raw) || WINDOW_INIT_FAILED_RE.test(raw) || hasFatalMixinApplyFailure(raw) || /reportedexception|preparing crash report|minecraft crash report|mod loading has failed|a mod crashed on startup|missing or unsupported mandatory dependencies|crash report saved to|could not execute entrypoint|modload(?:ing)?exception|incompatible mods found|outofmemoryerror|could not reserve enough space for\s+\d+\s*KB object heap|mod resolution (?:failed|encountered)|unable to launch|failed to start fml|failed to load mod locator list|exceptionininitializererror|UnsupportedClassVersionError|ClassMetadataNotFoundException|MixinTransformerError|The requested compatibility level JAVA_\d+ could not be set|FATAL ERROR in native method|encountered an unexpected exception|# a fatal error has been detected|exception_access_violation|hs_err_pid|the game failed to start because|unreported exception thrown|failed to initialize graphics window with current settings|NoSuchMethodError:\s*org\.apache\.logging\.log4j\.core\.impl\.ThrowableProxy/i.test(raw) ||
    // ModMenu 的 “broken implementation” 警告本身不致命，只有紧跟缺类时才算失败
    /broken implementation of[\s\S]{0,500}?NoClassDefFoundError/i.test(raw);
  if (failed) return 'failed';
  const started =
    /sound engine started|game entered main loop!|created:\s*\d+x\d+.*atlas|time from main menu to in-game|total time to load game|loaded \d+ advancements|title-screen-operable|Launch took [\d.]+s \(JVM start to title-screen-operable\)/i.test(raw);
  return started ? 'normal' : 'unknown';
}

/** 归一化日志：保留异常类名与诊断版本号，去除时间戳/UUID/十六进制/路径/噪声。 */
export function normalizeLog(input) {
  let s = String(input == null ? '' : input);
  s = s.replace(/\r/g, '\n');
  // eslint-disable-next-line no-control-regex
  s = s.replace(/\u001b\[[0-9;]*m/g, ' '); // ANSI 颜色
  s = s.replace(/\[\d{1,4}[^\]]{0,40}\]/g, ' '); // [时间] [0512月2026 ...]
  s = s.replace(
    /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi,
    ' <uuid> '
  );
  s = s.replace(/0x[0-9a-f]+/gi, ' <hex> ');
  s = s.replace(/[a-z]:\\[^\s"'<>]+/gi, ' <path> '); // Windows 路径
  s = s.replace(/(?:^|\s)\/[^\s"'<>]*(?:\/[^\s"'<>]*)+/g, ' <path> '); // Unix 路径
  s = s.replace(/\b\d{4,}\b/g, '#'); // 很长的动态数字
  s = s.replace(/[ \t]+/g, ' ');
  s = s.replace(/\s*\n\s*/g, ' ');
  s = s.replace(/\s{2,}/g, ' ').trim().toLowerCase();
  return s;
}

/** 提取文本中出现的异常/错误类名（保留原始大小写，按小写去重）。 */
export function extractExceptionClasses(text) {
  const raw = String(text == null ? '' : text);
  const seen = new Map();
  let m;
  EXC_RE.lastIndex = 0;
  while ((m = EXC_RE.exec(raw)) !== null) {
    const full = m[1];
    const simple = String(full || '').split('.').pop();
    const key = simple.toLowerCase();
    if (!seen.has(key)) seen.set(key, simple);
  }
  return Array.from(seen.values());
}

/** 提取 "Caused by:" 链中的异常类名（顺序即由外到内，最后一层通常是根因）。 */
export function extractCausedByChain(text) {
  const out = [];
  const re = /caused by:\s*([A-Za-z_$][A-Za-z0-9_.$]*)/gi;
  let m;
  const raw = String(text == null ? '' : text);
  while ((m = re.exec(raw)) !== null) {
    out.push(String(m[1] || '').split('.').pop());
  }
  return out;
}

export function tokenize(normalized) {
  const set = new Set();
  const norm = String(normalized || '');
  const parts = norm.split(/[^a-z0-9_.$#<>]+/);
  for (const t of parts) {
    if (!t) continue;
    const isCjk = /[\u4e00-\u9fff]/.test(t);
    if (!isCjk && t.length < 3) continue;
    if (STOPWORDS.has(t)) continue;
    set.add(t);
  }
  return set;
}

export function jaccard(a, b) {
  if (!a || !b || a.size === 0 || b.size === 0) return 0;
  let inter = 0;
  for (const x of a) if (b.has(x)) inter += 1;
  const union = a.size + b.size - inter;
  return union === 0 ? 0 : inter / union;
}

function uniq(arr) {
  const s = new Set();
  const out = [];
  for (const x of arr) {
    if (!x || s.has(x)) continue;
    s.add(x);
    out.push(x);
  }
  return out;
}

function entryTokens(entry) {
  const parts = [...(entry.fingerprints || []), ...(entry.aliases || [])];
  return tokenize(normalizeLog(parts.join(' \n ')));
}

function isSubsequenceHit(haystack, needle) {
  return needle.length >= 6 && haystack.includes(needle);
}

// 长日志：参考 LogShare 的 Tier1/Tier2 锚点 + 上下文窗口
const TIER1_PATTERNS = [
  /^Caused by:\s*/i,
  /^Traceback\s*\(most\s+recent\s+call\s+last\)\s*:/i,
  /^\s*(?:Stacktrace|Details):/i,
  /^-- Affected level --$/i,
  /Exception in thread "[^"]+"/i,
  /(?:\[|:\s*|(?:\/\s*))(?:FATAL|CRITICAL|EMERGENCY|SEVERE)(?:\]|:|\s)/i,
  /(?:\[|:\s*|(?:\/\s*))ERR(?:OR)?(?:\]|:|\s)/i,
  /^(?:\s*\[?\s*)?(?:(?:ERROR?|FATAL|CRITICAL)\s*[:;])/i,
  /\b[A-Za-z0-9_$]+(?:Exception|Error|Throwable)(?::|\s+at\s+|$)/,
  /UnsupportedClassVersionError\s*:/i,
  /Model loader '[^']+' not found/i,
  /Unable to read a class file correctly/i,
  /@Shadow (?:method|field)\b/i,
  /zip END header not found/i,
  /Slot \d+ not in valid range/i,
  /mods\.toml missing metadata/i,
  /ReportedException: Batching sections/i,
];
const TIER2_PATTERNS = [
  /^\s*at\s+[A-Za-z0-9_$]+(?:\.[A-Za-z0-9_$]+)+/,
  /^\s*File\s+"[^"]*",\s+line\s+\d+/i,
  /^\s*Suppressed:\s+/i,
  /^\s*(?:Failed\s+to|Cannot\s+|Unable\s+to|Could\s+not|Illegal\s+|Invalid\s+|Unsupported\s+|Not\s+found\s*[:;]|Missing\s+)/i,
];
const CRASH_SIGNAL_RE = /---- Minecraft Crash Report|^Description:|Game crashed|exit(?:ed)? with code|SIGSEGV|SIGABRT|OutOfMemoryError/i;
const STRONG_EVIDENCE_RE = /UnsupportedClassVersionError\s*:|Model loader '[^']+' not found|Unable to read a class file correctly|@Shadow (?:method|field)\b|zip END header not found|Slot \d+ not in valid range|mods\.toml missing metadata|ReportedException: Batching sections|Critical problem:[^\n]*was loaded too early/i;
const IMPORTANT_LINE_RE = /\b(?:ERROR|FATAL)\b|Caused by\s*:|Exception|\bError\b|failed|missing|requires|unsatisfied|sigsegv|sigabrt|fatal signal|exit(?:ed)? with code|Game crashed|crash report|not found|incompatible|mixin|shader|pipeline|vulkan|opengl|backend|corrupt|denied|Missing ModLoader in file|InvalidModFileException/i;

function anchorScore(line) {
  let s = 0;
  if (CRASH_SIGNAL_RE.test(line)) s += 100;
  if (/^Caused by:/i.test(line)) s += 90;
  if (/\b[A-Za-z0-9_$]+(?:Exception|Error|Throwable)\b/.test(line)) s += 60;
  if (/\b(?:FATAL|ERROR|SEVERE)\b/i.test(line)) s += 40;
  if (TIER2_PATTERNS.some((re) => re.test(line))) s += 10;
  return s;
}

/** 还原被上传脱敏规则错误替换掉的字符（例如上传端把日志里某个字母全部换成了占位符）。 */
export function repairBrokenRedaction(rawText) {
  const raw = String(rawText == null ? '' : rawText);
  const TOKEN = /\{MINECRAFT_(?:USERNAME|UUID)\}/g;
  const hits = (raw.match(TOKEN) || []).length;
  if (!hits || hits < 3) return raw;
  // 正常脱敏的占位符是独立的用户名（前后不是字母）；只有出现在单词内部才说明整份日志被误替换
  let midWord = 0;
  TOKEN.lastIndex = 0;
  let mm;
  while ((mm = TOKEN.exec(raw)) !== null) {
    const before = raw[mm.index - 1] || '';
    const after = raw[mm.index + mm[0].length] || '';
    if (/[A-Za-z]/.test(before) || /[A-Za-z]/.test(after)) midWord += 1;
  }
  if (midWord < 3) return raw;
  const sample = raw.length > 120000 ? raw.slice(0, 120000) : raw;
  const COMMON = [
    'missing', 'config', 'game', 'get', 'log', 'length', 'loading', 'language', 'success', 'forge', 'mojang',
    'tostring', 'internal', 'foreign', 'upcall', 'stub', 'always', 'pretouch', 'invoke', 'methodhandle',
    'compiled', 'interpreted', 'native', 'problematic', 'frame', 'command', 'line', 'exception', 'error',
    'caused by', 'minecraft', 'import', 'package', 'public', 'class', 'void', 'java', 'thread', 'world',
    'block', 'entity', 'render', 'sound', 'runtime', 'memory', 'shader', 'asset', 'resource', 'data',
    'file', 'path', 'directory', 'startup', 'shutdown', 'crash', 'report', 'stack', 'trace', 'method',
    'field', 'constructor', 'instance', 'initializ', 'unsupported', 'classfile', 'major', 'minor', 'version',
    'signature', 'argument', 'parameter', 'return', 'value', 'object', 'string', 'boolean', 'integer',
    'array', 'list', 'hash', 'encoding', 'socket', 'connect', 'timeout', 'permission', 'denied', 'access',
    'invalid', 'corrupt', 'header', 'unknown', 'expected', 'probably', 'cannot', 'could', 'should', 'would',
    'failed', 'server', 'client', 'jar', 'null', 'true', 'false', 'mod',
  ];
  const wordRe = new RegExp(COMMON.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|'), 'gi');
  const MARK = '\u0000';
  const masked = sample.replace(TOKEN, MARK);
  let best = null;
  let second = -1;
  for (const ch of 'abcdefghijklmnopqrstuvwxyz0123456789') {
    const rebuilt = masked.split(MARK).join(ch);
    let score = 0;
    let m;
    wordRe.lastIndex = 0;
    while ((m = wordRe.exec(rebuilt)) !== null) {
      if (masked.slice(m.index, m.index + m[0].length).includes(MARK)) score += 1;
    }
    if (!best || score > best.score) {
      if (best) second = best.score;
      best = { ch, score };
    } else if (score > second) {
      second = score;
    }
  }
  if (!best || best.score < 2 || best.score <= second) return raw;
  return raw.replace(TOKEN, best.ch);
}

export function condenseLog(rawText, maxChars = CONFIG.MAX_INPUT) {
  const raw = repairBrokenRedaction(String(rawText == null ? '' : rawText));
  if (raw.length <= maxChars) return raw;
  const lines = raw.split(/\r?\n/);
  const total = lines.length;
  const selected = new Set();
  const addRange = (a, b) => {
    for (let i = Math.max(0, a); i <= Math.min(total - 1, b); i += 1) selected.add(i);
  };

  // 头（版本/环境/模组）和尾（崩溃结束/exit code）始终保留
  addRange(0, 199);
  addRange(total - 300, total - 1);
  // 正常停服和最后一次进世界可能相距很远；保留成对事实，避免压缩后误判日志截断。
  const lastJoin = lines.findLastIndex((line) => /logged in with entity id|加入了游戏|joined server/i.test(line));
  if (lastJoin >= 0) addRange(Math.max(0, lastJoin - 2), lastJoin + 2);
  const lastStop = lines.findLastIndex((line) => /Stopping!|All dimensions are saved|Stopping server/i.test(line));
  if (lastStop >= 0) addRange(Math.max(0, lastStop - 12), Math.min(total - 1, lastStop + 12));

  const anchors = [];
  for (let i = 0; i < total; i += 1) {
    const line = lines[i];
    if (!line) continue;
    if (TIER1_PATTERNS.some((re) => re.test(line)) || CRASH_SIGNAL_RE.test(line)) {
      anchors.push(i);
    }
  }

  if (anchors.length === 0) {
    // 没有明确锚点：保留唯一的 Tier2 / 关键错误行
    let firstTier2 = null;
    const seen = new Set();
    let count = 0;
    for (let i = 0; i < total; i += 1) {
      const line = lines[i];
      if (line.length < 10) continue;
      if (firstTier2 === null && TIER2_PATTERNS.some((re) => re.test(line))) firstTier2 = i;
      if (!IMPORTANT_LINE_RE.test(line)) continue;
      const k = line.trim().toLowerCase().slice(0, 160);
      if (seen.has(k)) continue;
      seen.add(k);
      addRange(i, i);
      count += 1;
      if (count >= 4000) break;
    }
    if (firstTier2 !== null) addRange(firstTier2 - 2, firstTier2 + 2);
  } else {
    // 多因日志：按分数选锚点，保留各自上下文。
    // 先排除“可选类探测”WARN（Mixin 的 Error loading class / @Mixin target not found），
    // 否则一个整合包几百条这种警告会占满名额，把 hs_err 里的 OOM / 致命错误挤掉。
    const optionalWarn = (line) =>
      /Error loading class:|@Mixin target .* was not found|Reference map .* could not be read/i.test(line);
    const rank = (list, n) =>
      list
        .map((i) => ({ i, score: anchorScore(lines[i]) + (STRONG_EVIDENCE_RE.test(lines[i]) ? 150 : 0) + (i > total * 0.7 ? 15 : 0) }))
        .sort((a, b) => b.score - a.score || a.i - b.i)
        .slice(0, n);
    const meaningful = anchors.filter((i) => !optionalWarn(lines[i]));
    // 有真实错误行时，可选类警告不再占用名额
    const picked = rank(meaningful.length ? meaningful : anchors, 10);
    for (const { i } of picked) addRange(i - 25, i + 90);
  }

  // 资源包 OOM 的捕获与停止标记可能在压缩窗口外，必须保留，避免把恢复流程误判为最终崩溃。
  for (let i = 0; i < total; i += 1) {
    if (/Caught error loading resourcepacks, removing all selected resourcepacks|Stopping!/i.test(lines[i])) selected.add(i);
  }

  // Forge 安装器的缓存状态和拆分阶段也是证据：日志可能在拆 jar 时被截断，不能误判为启动崩溃。
  for (let i = 0; i < total; i += 1) {
    if (/MainClass:\s*net\.minecraftforge\.installertools\.ConsoleTool|(?:Slim|Extra) Cache Miss|^Splitting:\s*$/i.test(lines[i])) {
      addRange(Math.max(0, i - 2), Math.min(total - 1, i + 3));
    }
  }

  // 扫描阶段的无效模组文件是独立根因，不能被后面的崩溃报告或大量 Mixin 调试行挤掉。
  for (let i = 0; i < total; i += 1) {
    if (/Missing ModLoader in file|InvalidModFileException/i.test(lines[i])) addRange(Math.max(0, i - 1), Math.min(total - 1, i + 2));
  }

  // JVM 内存参数行始终保留，否则压缩后无法判断实际分配的堆大小
  for (let i = 0; i < total; i += 1) {
    if (/Java argument:\s*-Xm[sx]|^\s*-Xm[sx]\d|^jvm_args:[^\n]*-Xm[sx]|^Command Line:[^\n]*-Xm[sx]/i.test(lines[i])) selected.add(i);
    // hs_err 的内存统计行：用来对照 -Xmx 是否超过机器总内存
    if (/^#?\s*Memory:\s*\d+k page,\s*system-wide physical \d+M/i.test(lines[i])) selected.add(i);
    // 更新检查失败的 WARN 行：要保留它的上下文，才能判断后面的 SSL/PKIX 栈只是更新检查噪声
    if (/Failed to (?:get|process|fetch) update|Update Check[^\n]{0,80}Failed|Failed to check for updates?|Update check failed|VersionChecker/i.test(lines[i])) selected.add(i);
    // 更新提示里的 modid@version 有时是压缩后唯一保留的真实调用方版本。
    if (/Update available for\s+'[\w.-]+@[\w.+-]+'/i.test(lines[i])) selected.add(i);
  }

  // “target ... was loaded too early” 这种关键 ERROR 行常被几百条其它 ERROR 挤掉，强制保留
  for (let i = 0; i < total; i += 1) {
    if (/Critical problem:[^\n]*was loaded too early/i.test(lines[i])) addRange(i - 3, i + 3);
  }

  // 被跳过的 Fabric jar 是独立的加载器混装证据，长日志压缩也必须保留文件名。
  for (let i = 0; i < total; i += 1) {
    if (/File\s+[^\r\n]+?\.jar\s+is a Fabric mod and cannot be loaded/i.test(lines[i])) selected.add(i);
  }

  // 兼容加载器跳过原 jar 后，ConnectorLocator 生成的 mapped 工件是“已接管”的关键证据。
  // 没有这些行，压缩后会把可兼容的 Fabric jar 误报成最终坏文件。
  for (let i = 0; i < total; i += 1) {
    if (/Found (?:mod|gamelibrary) file\s+"[^"]+\.jar"[^\n]*ConnectorLocator/i.test(lines[i])) selected.add(i);
  }

  // 退出码行：多文件 bundle 拼接后，00_launcher_log.txt 的退出码会落在日志中段，
  // 只靠“保留最后 300 行”会把它丢掉，导致规则看不到退出码
  for (let i = 0; i < total; i += 1) {
    if (/Process exited with status:|OpenJDK exited with code/i.test(lines[i])) addRange(i - 2, i + 2);
  }

  // 正常启动后的资源/任务故障不能被压缩窗口丢弃；每类保留有限代表行及真实调用上下文。
  const retainedFaults = new Map();
  const retainedFaultKeys = new Set();
  for (let i = 0; i < total; i += 1) {
    const line = lines[i];
    let category = "";
    if (/Parsing error loading recipe|Couldn't parse data file[^\n]*recipe/i.test(line)) category = "recipe";
    else if (/ModelMissingException|Failed to load model|Exception loading model|missing model/i.test(line)) category = "model";
    else if (/Error executing task/i.test(line)) category = "task";
    else if (/Couldn't compile[^\n]*shader|Failed to compile[^\n]*shader|Failed to link[^\n]*shader|Language version[^\n]*unknown|shader[^\n]*could not find sampler/i.test(line)) category = "shader";
    else if (/InvalidCredentialsException|NotAuthorizedException|Realms[^\n]*(?:authorize|401|Failed to parse into SignedJWT)|HTTP[^\n]*\b401\b/i.test(line)) category = "auth";
    else if (/Could not retrieve profile key pair|Pack declares support for version newer than|missing mandatory fields min_format/i.test(line)) category = "auth-data";
    if (!category) continue;
    const key = `${category}:${line.replace(/^\[[^\]]+\]\s*/, "").replace(/\d+/g, "#").trim().slice(0, 180)}`;
    const count = retainedFaults.get(category) || 0;
    if (count >= 6) continue;
    retainedFaults.set(category, count + 1);
    if (retainedFaultKeys.has(key)) continue;
    retainedFaultKeys.add(key);
    addRange(i - 2, i + 8);
  }

  // JVM 启动期错误会截断长日志，但调用方栈帧是版本错位归因的关键证据。
  // 与 UnsatisfiedLinkError 一样保留有限上下文，避免把加载器反射框架当成调用方。
  let linkageSeen = 0;
  for (let i = 0; i < total; i += 1) {
    const line = lines[i];
    if (!/NoSuch(?:Method|Field)(?:Error|Exception):/.test(line)) continue;
    // INFO 打印的反射异常，以及 WARN 明确说明“功能不可用/已跳过”的兼容探测，不是致命现场。
    if (/\[[^\]]+\/(?:INFO|WARN|DEBUG)\]/.test(line)) continue;
    if (/\[[^\]]+\/WARN\]/.test(lines[i - 1] || "")
        && /unavailable|fallback|skip|optional|not present|cannot run/i.test(lines[i - 1] || "")) continue;
    if (linkageSeen >= 10) break;
    addRange(i, Math.min(total - 1, i + 20));
    linkageSeen += 1;
  }

  // 本地库加载失败常出现在长日志中段，强制保留根因上下文（liblwjgl_stb.so / libm.so.6 等）
  let linkSeen = 0;
  for (let i = 0; i < total; i += 1) {
    if (!/(?:Caused by:\s*)?(?:java\.lang\.)?UnsatisfiedLinkError:|dlopen failed: library "[^"]+" not found/i.test(lines[i])) continue;
    if (linkSeen >= 5) break;
    addRange(i - 2, i + 8);
    linkSeen += 1;
  }

  // Forge / NeoForge 依赖缺失块（Missing or unsupported mandatory dependencies + 后续 Mod ID 行）
  let depBlockSeen = 0;
  for (let i = 0; i < total; i += 1) {
    if (!/Missing or unsupported mandatory dependencies:?/i.test(lines[i])) continue;
    if (depBlockSeen >= 5) break;
    addRange(i, i + 25);
    depBlockSeen += 1;
  }

  // 崩溃报告本身是最强证据：前面几百条网络/警告噪声会把锚点名额占满，
  // 这里强制保留最后几份崩溃报告的头部（Description 与首个异常栈）
  // Reported exception 可能没有另存完整报告，但同样是最终根因。
  let crashReportSeen = 0;
  for (let i = total - 1; i >= 0 && crashReportSeen < 4; i -= 1) {
    if (!/---- Minecraft Crash Report ----|Reported exception thrown|Unreported exception thrown/.test(lines[i])) continue;
    addRange(i, i + 120);
    crashReportSeen += 1;
  }

  // 生命周期失败行会指出真正的致命阶段；没有它时，后面的资源模型警告会抢走 SIDED_SETUP 缺类根因。
  let lifecycleSeen = 0;
  for (let i = 0; i < total; i += 1) {
    if (!/Failed to complete lifecycle event\s+\w+/i.test(lines[i])) continue;
    if (lifecycleSeen >= 5) break;
    addRange(Math.max(0, i - 20), Math.min(total - 1, i + 8));
    lifecycleSeen += 1;
  }

  // 模组实例化失败是启动期直接根因；后面的崩溃报告保存提示不能替代它，长日志压缩也必须保留调用帧。
  let modInstanceSeen = 0;
  for (let i = 0; i < total; i += 1) {
    if (!/Failed to create mod instance\.\s*ModID:/i.test(lines[i])) continue;
    if (modInstanceSeen >= 10) break;
    addRange(i - 1, Math.min(total - 1, i + 25));
    modInstanceSeen += 1;
  }

  // 模组资源损坏（Missing fallback icons / The mod is damaged）常是后续大量注册表/资源连锁报错的根因，
  // 在大日志里容易被后面的异常挤掉，这里强制保留其上下文（含栈帧里的模组 jar）
  let damagedSeen = 0;
  for (let i = 0; i < total; i += 1) {
    if (!/Missing fallback icons\. The mod is damaged/i.test(lines[i])) continue;
    if (damagedSeen >= 10) break;
    addRange(i - 2, Math.min(total - 1, i + 15));
    damagedSeen += 1;
  }

  // Mixin 的实际目标类与最终注入点必须一起保留，Scanned 0 target(s) 不能解释成目标类缺失。
  for (let i = 0; i < total; i += 1) {
    if (/Mixing\s+[\w.$]+\s+from\s+[\w.$-]+\.mixins?\.json\s+into\s+[\w.$]+/i.test(lines[i])) selected.add(i);
    if (/Critical injection failure:/.test(lines[i])) addRange(i, Math.min(total - 1, i + 2));
  }

  // Fabric 扫描阶段的空 jar 报错带完整路径，长日志压缩后仍需点名具体文件。
  for (let i = 0; i < total; i += 1) {
    if (/Error analyzing \[[^\]]+\]:.*zip file is empty/i.test(lines[i])) selected.add(i);
  }

  // Mixin 应用失败的标题行带模组名与 mixin 名，常被大量 DEBUG 行挤掉，强制保留
  let mixinSeen = 0;
  for (let i = 0; i < total; i += 1) {
    if (!/Mixin apply for mod \S+ failed|MixinApplyError|ClassMetadataNotFoundException/i.test(lines[i])) continue;
    if (mixinSeen >= 20) break;
    addRange(i, Math.min(total - 1, i + 3));
    mixinSeen += 1;
  }

  // hs_err 才是最终结论，前面几小时的警告会把锚点分数挤掉，这里强制保留崩溃块
  // 原生崩溃的可读调用链常位于 hs_err 后段，必须保留上下文创建与 Java 帧。
  for (let i = 0; i < total; i += 1) {
    if (/OSMesaCreateContext|glfwCreateWindow|^Native frames:|^Java frames:/i.test(lines[i])) addRange(Math.max(0, i - 2), Math.min(total - 1, i + 12));
  }

  let fatalSeen = 0;
  for (let i = 0; i < total; i += 1) {
    if (/A fatal error has been detected by the Java Runtime Environment|Problematic frame:|Current thread \(0x[0-9a-f]+\)/i.test(lines[i])) {
      if (fatalSeen >= 2) continue;
      addRange(i - 3, i + 45);
      fatalSeen += 1;
    }
  }

  // hs_err 的 OOM 段开头不一定有 SIGSEGV/Problematic frame：
  // “insufficient memory / Native memory allocation failed / Out of Memory Error” 也必须保留
  const OOM_LINE_RE = /There is insufficient memory for the Java Runtime Environment|Native memory allocation \((?:mmap|malloc)\) failed|Out of Memory Error \((?:os_|native_|stack_)[\w.]+\.cpp:\d+\)|Cannot allocate memory|java\.lang\.OutOfMemoryError|Out of Memory Error \(failed to allocate/i;
  let oomSeen = 0;
  for (let i = 0; i < total; i += 1) {
    if (!OOM_LINE_RE.test(lines[i])) continue;
    if (oomSeen >= 3) break;
    addRange(i - 2, i + 25);
    oomSeen += 1;
  }

  // 最终异常可能位于长日志中段（如 JEI 插件链接错误、Unable to launch 的根因栈）。
  // 除最后 300 行外，再保留最后一份明确故障现场，避免匹配只看到早期 401/配置警告。
  const finalFault = finalFaultText(raw);
  if (finalFault) {
    const firstLine = finalFault.split(/\r?\n/, 1)[0];
    const finalStart = lines.findIndex((line) => line === firstLine);
    if (finalStart >= 0) addRange(Math.max(0, finalStart - 2), Math.min(total - 1, finalStart + 120));
  }

  const out = [];
  // 注册表错误必须跨数据包完整保留；后续“Failed to load registries”会汇总所有失败包，
  // 只保留最先命中的锚点会漏掉 DynamicTrees、Quark 等其它责任模组。
  for (let i = 0; i < total; i += 1) {
    if (/Failed to parse\s+[\w.:/-]+\s+from pack\s+/i.test(lines[i])) selected.add(i);
  }
  // 压缩前统计重复警告和注册表失败，避免把截断后的可见样本数冒充原始总数。
  const blockstateWarnCount = raw.match(/Exception loading blockstate definition/g)?.length || 0;
  const blockstateMissingModelWarnCount = (raw.match(/^[^\n]*Exception loading blockstate definition[^\n]*missing model[^\n]*$/gim) || []).length;
  const registryGroups = new Map();
  for (const match of raw.matchAll(/Failed to parse\s+([\w.:/-]+)\s+from pack\s+([^\n]+?)(?:\n|$)/gi)) {
    const pack = match[2].trim().split(/[\\/]/).pop();
    if (!registryGroups.has(pack)) registryGroups.set(pack, { pack, resources: new Set(), examples: [] });
    const group = registryGroups.get(pack);
    group.resources.add(match[1].trim());
    if (group.examples.length < 2 && !group.examples.includes(match[1].trim())) group.examples.push(match[1].trim());
  }
  const registryParsePacks = Array.from(registryGroups.values()).map((g) => ({ pack: g.pack, count: g.resources.size, examples: g.examples }));
  for (let i = 0; i < total; i += 1) {
    if (!selected.has(i)) continue;
    const line = lines[i];
    // 超长行（如 JVM 启动参数）保留头尾，并补回中间的 -Xmx / -XX 参数
    if (line.length <= 1200) {
      out.push(line);
    } else {
      const args = (line.match(/-Xm[sx]\S*|-XX:[+\-\w:=.,]+|-javaagent:\S+|fabric-loader\/[\w.+-]+|asm\/[\w.]+/g) || []).join(' ');
      out.push(`${line.slice(0, 500)} ... ${args ? `${args} ... ` : ''}${line.slice(-500)}`);
    }
  }
  const joined = out.join('\n');
  const stats = blockstateWarnCount || registryParsePacks.length
    ? `\n__FCL_CONDENSE_STATS__ ${JSON.stringify({ blockstateWarnCount, blockstateMissingModelWarnCount, registryParsePacks })}`
    : '';
  if (joined.length + stats.length <= maxChars) return joined + stats;

  // 仍然超长：头尾保留，中间标记省略
  const headLen = Math.floor(maxChars * 0.35);
  const tailLen = maxChars - headLen - 40;
  const truncated = `${joined.slice(0, headLen)}\n... [长日志中间省略] ...\n${joined.slice(-tailLen)}`;
  // 头尾压缩不能把完整类名/空指针字段从异常行中间截断；补回被省略的关键异常行。
  const crucial = lines.filter((line) => /(?:NoClassDefFoundError|ClassNotFoundException|VerifyError|InternalError):|Failed to start FML|ModLoadingException|(?:Could not find or load main class|找不到或无法加载主类|找不到主类)\s+\S+|NullPointerException: Cannot (?:read field|invoke)|Error analyzing \[[^\]]+\]:[\s\S]*zip file is empty|Cannot get config value before config is loaded|A required function is missing:|Missing ModLoader in file|InvalidModFileException|OSMesaCreateContext(?:Attribs)?|glfwCreateWindow|^Java frames:/i.test(line));
  const lastReportIndex = lines.findLastIndex((line) => /---- Minecraft Crash Report ----/.test(line));
  let reportHead = [];
  if (lastReportIndex >= 0) {
    const candidate = lines.slice(lastReportIndex, lastReportIndex + 30);
    const exceptionIndex = candidate.findIndex((line) => /^\s*(?:[\w$]+\.)*[\w$]*(?:Exception|Error)\b/.test(line));
    reportHead = candidate.slice(0, exceptionIndex >= 0 ? exceptionIndex + 1 : 4);
  }
  const missingReport = reportHead.length && !truncated.includes(reportHead.join("\n")) ? reportHead : [];
  const missing = crucial.filter((line) => !truncated.includes(line) && !reportHead.includes(line));
  const missingMixing = lines.filter((line) => /Mixing\s+[\w.$]+\s+from\s+[\w.$-]+\.mixins?\.json\s+into\s+[\w.$]+/i.test(line) && !truncated.includes(line));
  const missingInit = [];
  for (let i = 0; i < lines.length; i += 1) {
    if (!/Failed to create mod instance\.\s*ModID:/i.test(lines[i])) continue;
    const block = lines.slice(i, i + 25);
    if (!truncated.includes(block[0])) missingInit.push(...block);
  }
  const finalText = missing.length || missingReport.length || missingMixing.length || missingInit.length
    ? `${truncated}\n${missing.slice(-30).join("\n")}${missingMixing.length ? `\n${missingMixing.slice(-8).join("\n")}` : ""}${missingReport.length ? `\n${missingReport.join("\n")}` : ""}${missingInit.length ? `\n${missingInit.slice(-260).join("\n")}` : ""}`
    : truncated;
  return finalText + stats;
}

/**
 * 匹配一段日志，返回按优先级排序的结果。
 * @returns {{entry, score, confidence: 'high'|'medium', reasons: string[]}[]}
 */
export function matchError(rawText, entries, options = {}) {
  const cfg = { ...CONFIG, ...options };
  const fullText = String(rawText == null ? '' : rawText);
  const raw = condenseLog(fullText, cfg.MAX_INPUT);
  if (!raw.trim() || !Array.isArray(entries) || entries.length === 0) return [];

  const outcome = detectOutcome(fullText);
  const lifecycleWarning = hasNonFatalLifecycleFailure(fullText);
  const fullNorm = normalizeLog(raw);
  const causedBy = extractCausedByChain(raw);
  const deepest = findDeepestCause(raw);
  const finalFault = finalFaultText(fullText);
  const liveFault = finalLiveFault(fullText);
  const finalNorm = finalFault ? normalizeLog(finalFault) : '';
  const suppressed = deepestSuppressedCause(finalFault);
  const finalDeepest = suppressed || (finalFault ? findDeepestCause(finalFault) : null);
  const finalClassSet = new Set([...extractExceptionClasses(finalFault), ...extractCausedByChain(finalFault)].map((x) => String(x).toLowerCase()));

  // 多异常：最终现场优先作为加分候选，再保留整段与各行，早期独立警告不会丢失。
  const candidates = [];
  if (finalNorm) candidates.push({ norm: finalNorm, tokens: tokenize(finalNorm), final: true });
  candidates.push({ norm: fullNorm, tokens: tokenize(fullNorm) });
  for (const line of raw.split(/\r?\n/)) {
    if (/caused by:|exception|error/i.test(line)) {
      const unwrapped = unwrapWrapperPrefix(line);
      const n1 = normalizeLog(line);
      const n2 = normalizeLog(unwrapped);
      if (n1 && n1 !== fullNorm) candidates.push({ norm: n1, tokens: tokenize(n1) });
      if (n2 && n2 !== n1 && n2 !== fullNorm) candidates.push({ norm: n2, tokens: tokenize(n2) });
    }
  }

  const inputClassSet = new Set(
    [...extractExceptionClasses(raw), ...causedBy].map((x) => String(x).toLowerCase())
  );

  // 创建模组实例时缺前置库（GeckoLib 等），优先于笼统的 Mod loading failed
  const libMissingSignal =
    /Failed to create mod instance[\s\S]{0,1500}?NoClassDefFoundError:\s*(?:software\/bernie\/geckolib|com\/tterrag\/registrate|vazkii\/patchouli|top\/theillusivec4\/curios|(?:com\/github\/alexthe666\/)?citadel)/i.test(raw);

  // 页面选择也属于规则链：最终 required-shader 的明确后端能力证据优先于普通 GLSL 编译错误。
  // 编译证据只取最后一次资源重载后的范围，避免早期已恢复错误抢页。
  const requiredShaderFailure = /Failed to load required shader programs/i.test(fullText);
  const lastShaderReload = Array.from(fullText.matchAll(/Reloading ResourceManager|Reloading Resource Packs/gi)).pop();
  const lastRequiredShader = Array.from(fullText.matchAll(/Failed to load required shader programs/gi)).pop();
  const shaderFailureScope = lastShaderReload
    ? fullText.slice(lastShaderReload.index)
    : lastRequiredShader ? fullText.slice(Math.max(0, lastRequiredShader.index - 30000)) : fullText;
  const shaderBackendMissing = requiredShaderFailure
    && /Device missing capabilities|Backend failure missing capabilities:|vulkan_missing_extension/i.test(finalFault || fullText);
  const shaderCompileFailure = requiredShaderFailure
    && /Couldn't compile (?:fragment|vertex|compute)?\s*shader for pipeline/i.test(shaderFailureScope);
  const entrypointMissingClass = /Could not execute entrypoint stage[\s\S]*?provided by '[^']+'/i.test(finalFault)
    && /(?:ClassNotFoundException|NoClassDefFoundError):/i.test(finalFault);
  // 结构化事实只作为规则输入：matcher 决定候选、分数和优先级，实体层不能反向改页。
  const structuredLabel = cfg.structuredFacts
    ? (cfg.structuredFacts.suspectPage || ENTITY_LABEL[cfg.structuredFacts.type])
    : null;
  const dependencySignal = /missing or unsupported mandatory dependencies|expected range:\s*\[/i.test(raw);
  // "Unsupported class file major version" 会同时命中 Fabric Loader 与 Java 版本两个文档：
  // 只有伴随 Fabric 版本探测上下文才归 Fabric Loader，伴随 Mixin/类元数据失败才归 Java 版本；
  // 两个上下文都没有时保留两个候选但降为中等置信，避免凭一行报错强行归因。
  const majorVersionSignal = /Unsupported class file major version/i.test(raw);
  const fabricLoaderContext = /McVersionLookup|net\.fabricmc\.loader|org\.quiltmc\.loader/i.test(raw);
  const mixinClassContext = /MixinTransformerError|ClassMetadataNotFoundException|org\.spongepowered\.asm|Mixin transformation of/i.test(raw);

  const results = [];
  for (const entry of entries) {
    // 启动前环境要求（如 NeedsMoreMemory）不是模组加载失败，不能由泛化加载页占用首选。
    if (cfg.structuredFacts?.type === 'launch_requirement' && entry.id.endsWith('mod-loading-failed')) continue;
    const fpNorm = (entry.fingerprints || []).map(normalizeLog).filter(Boolean);
    const aliasNorm = (entry.aliases || []).map(normalizeLog).filter(Boolean);
    const keywords = (entry.keywords || []).map((k) => normalizeLog(k)).filter(Boolean);
    const entryCls = new Set((entry.exceptionClasses || []).map((c) => String(c).toLowerCase()));
    const eTokens = entryTokens(entry);

    let best = 0;
    let finalBest = 0;
    const reasons = [];
    // 明确的结构化规则信号本身即可构成候选，不要求页面恰好已有文本指纹命中。
    if (requiredShaderFailure && shaderBackendMissing && entry.id.endsWith('required-shader-backend-capability')) {
      best = 22000;
      reasons.push('最终必需着色器失败伴随明确后端能力缺失');
    }
    if (requiredShaderFailure && !shaderBackendMissing && shaderCompileFailure && entry.id.endsWith('shader-compile-failed')) {
      best = 21000;
      reasons.push('最终资源重载包含明确 GLSL 编译错误');
    }
    if (/GL_FRAMEBUFFER_INCOMPLETE_ATTACHMENT\b/i.test(finalFault) && entry.id.endsWith('gl-framebuffer-incomplete-attachment')) {
      best = 40000;
      reasons.push('最终异常明确为帧缓冲附件不完整');
    }
    if (entrypointMissingClass && /NoClassDefFoundError:/i.test(finalFault) && entry.id.endsWith('noclassdeffounderror')) {
      best = 40000;
      reasons.push('Fabric 入口最终缺类为 NoClassDefFoundError');
    }
    if (entrypointMissingClass && /ClassNotFoundException:/i.test(finalFault) && entry.id.endsWith('classnotfoundexception')) {
      best = 21000;
      reasons.push('Fabric 入口最终缺类为 ClassNotFoundException');
    }
    if (best > 0 && finalFault) finalBest = best;

    for (const cand of candidates) {
      let s = 0;
      let strongFinal = false;

      // 1) Fingerprint 精确 / 片段
      let fpExact = false;
      for (const fp of fpNorm) {
        if (!fp) continue;
        if (cand.norm === fp) {
          s = Math.max(s, 10000);
          fpExact = true;
          strongFinal = true;
          reasons.push('指纹完全匹配');
        } else if (fp.length >= 16 && cand.norm.includes(fp)) {
          s = Math.max(s, 3000);
          strongFinal = true;
          reasons.push('命中指纹片段');
        } else if (
          cand.norm.length >= 16 &&
          !/^(caused by:\s*)?java\.lang\.[a-z0-9_.$]*(exception|error)\s*:?\s*$/.test(cand.norm) &&
          fp.includes(cand.norm)
        ) {
          // 用户只粘贴了错误前缀时，也能命中更长的指纹；
          // 但纯 “Caused by: java.lang.XxxException” 不算，避免误配到具体指纹
          s = Math.max(s, 3000);
          strongFinal = true;
          reasons.push('命中指纹前缀');
        }
      }

      // 2) Aliases 命中（多个别名累加）
      let aliasHits = 0;
      for (const a of aliasNorm) {
        if (isSubsequenceHit(cand.norm, a)) {
          aliasHits += 1;
          reasons.push(`别名命中：${a.slice(0, 60)}`);
        }
      }
      if (aliasHits > 0) {
        s = Math.max(s, 2000 + Math.min(aliasHits, 3) * 150);
        // 启动器类名等普通栈帧不是故障证据；最终现场加分只认异常/失败语义。
        const meaningfulAlias = aliasNorm.some((a) => isSubsequenceHit(cand.norm, a)
          && /exception|error|failed|failure|missing|not found|cannot|unable|unsatisfied|crash|invalid|denied|refused|timed out/i.test(a));
        if (meaningfulAlias) strongFinal = true;
      }

      // 3) 异常类名匹配
      const clsHits = [];
      const candClassSet = cand.final ? finalClassSet : inputClassSet;
      for (const c of entryCls) {
        if (candClassSet.has(c)) clsHits.push(c);
      }
      // 具体文章不能仅凭共享的 NoSuchMethodError 等类名获得最终现场加分；
      // 通用异常页（页面 id 就是根因类名）和最终根因本身的通用异常除外。
      const genericRoot = cand.final && GENERIC_EXCEPTION_CLASSES.has(String(finalDeepest || '').toLowerCase())
        && entry.id.split('/').pop().replace(/[^a-z0-9]/g, '') === String(finalDeepest).toLowerCase()
        && entryCls.has(String(finalDeepest).toLowerCase());
      const usefulClassHits = clsHits.filter((c) => !GENERIC_EXCEPTION_CLASSES.has(c) || genericRoot);
      const genericClassEntry = clsHits.length > 0 && clsHits.every((c) => entry.id.split('/').pop().replace(/[^a-z0-9]/g, '') === c);
      if (usefulClassHits.length) {
        strongFinal = !cand.final || genericRoot || genericClassEntry;
        const onlyWrappers = usefulClassHits.every((c) => WRAPPER_CLASSES.has(c));
        const deepBoost = deepest && entryCls.has(deepest.toLowerCase()) ? 300 : 0;
        // 只命中包装异常时降低权重，避免把“ExecutionException 外壳”当成根因
        s = Math.max(s, (onlyWrappers && !deepBoost ? 400 : 800) + deepBoost);
        reasons.push(`异常类名：${usefulClassHits.join(', ')}${onlyWrappers && !deepBoost ? '（包装异常）' : ''}`);
      }

      // 4) 关键词组合（需 >=2 个共同命中才作为证据）
      const kwHits = keywords.filter((k) => k.length >= 3 && cand.norm.includes(k));
      if (kwHits.length >= 2) {
        s = Math.max(s, 200 + kwHits.length * 120);
        strongFinal = true;
        reasons.push(`关键词组合：${kwHits.slice(0, 3).join(', ')}`);
      }

      // 5) Jaccard 兜底
      const jac = jaccard(cand.tokens, eTokens);
      if (jac >= cfg.JACCARD_EVIDENCE) {
        s = Math.max(s, jac * 600);
        reasons.push(`指纹相似度 ${(jac * 100).toFixed(0)}%`);
      }

      if (cand.final && s > 0 && strongFinal) finalBest = Math.max(finalBest, s);
      if (s > best) best = s;
      if (fpExact && !cand.final) break;
    }
    if (finalBest > 0) {
      const finalRoot = finalDeepest && entryCls.has(String(finalDeepest).toLowerCase())
        && entry.id.split('/').pop().replace(/[^a-z0-9]/g, '') === String(finalDeepest).toLowerCase();
      // 最终现场是额外证据，不能把整段早期指纹的分数再重复加一次。
      best = Math.max(best, finalBest + 8000 + (finalRoot ? 2000 : 0));
      reasons.push('命中最终故障现场');
      if (finalRoot) reasons.push('最终根因异常类名');
    }

    // 仅凭 suppressed 因果链中的最终原生链接错误加分，不识别具体库或模组名。
    if (finalBest > 0 && suppressed === 'unsatisfiedlinkerror' && entryCls.has('unsatisfiedlinkerror')) {
      best += 1500;
      reasons.push('最终 suppressed 原生库加载失败');
    }

    if (best <= 0) {
      // 日志明确显示缺的是已知前置库时，即使没有文本指纹也进入候选
      if (libMissingSignal && entry.id.endsWith('mod-dependency-missing')) best = 1;
      else continue;
    }
    // 崩溃报告的包装行（ReportedException: Render Frame / Ticking entity 等）是所有渲染崩溃都有的，
    // 不能单独作为某个具体页面的证据；只有出现该页面自己的强证据（IllegalStateException、调用帧）才算
    const wrapperOnlyEntry = entry.id.endsWith('vulkan-semaphore-timeout');
    const semaphoreEvidence =
      /waiting for VK semaphore|VK semaphore:\s*Queue/i.test(raw);
    if (wrapperOnlyEntry && !semaphoreEvidence) best = 0;
    // ConnectException 同时用于超时与被拒；最终消息明确超时时，不能由共享异常类名
    // 把候选抬成“连接被拒”。具体超时页面仍按自己的指纹竞争。
    const finalNetworkFault = cfg.structuredFacts?.finalEvidence?.raw || finalFault;
    const finalNetworkTimeout = /(?:timed?\s*out|timeout)/i.test(finalNetworkFault);
    if (entry.id.endsWith('connection-refused') && finalNetworkTimeout) best = 0;
    if (finalNetworkTimeout && entry.id.endsWith('classnotfoundexception')) best = 0;
    if (cfg.structuredFacts?.type === 'net_timeout' && finalNetworkTimeout && entry.id.endsWith('sockettimeoutexception')) {
      best = Math.max(best, 12000);
      reasons.push('最终网络异常明确为连接超时');
    }
    const finalLootRule = cfg.structuredFacts?.finalEvidence?.raw || cfg.structuredFacts?.lootRuleRaw || finalFault;
    if (/Failed to execute LootRule/i.test(finalLootRule) && entry.id.endsWith('runtimeexception')) {
      best = Math.max(best, 16000);
      reasons.push('最终实质错误为战利品规则执行失败');
    }
    // 模组更新检查失败时打的 PKIX/SSL 栈只是连不上网，不能当成账号认证崩溃
    const updateCheckNoise =
      !/\b401\b|InvalidCredentials|AuthenticationException|MinecraftClientException|Yggdrasil|Realms|CertificateExpiredException|validity check failed/i.test(raw) &&
      /Failed to (?:get|process|fetch) update|Update Check[^\n]{0,80}Failed|Failed to check for updates?|Update check failed|VersionChecker/i.test(raw);
    if (updateCheckNoise && entry.id.endsWith('auth-cert')) best = 0;
    // 整段日志里只有 “Error loading class” 这类可选 mixin 目标警告时，
    // 不要让它盖过真正的 ERROR/FATAL。
    const optionalClassWarn = /error loading class|mixin\/warn|reference map .* could not be read/i.test(raw);
    const fatalClassNotFound = /caused by:\s*java\.lang\.classnotfoundexception|exception in thread[^\n]*classnotfoundexception/i.test(raw);
    if (optionalClassWarn && !fatalClassNotFound && entryCls.has('classnotfoundexception')) {
      best = Math.min(best, 900);
      reasons.push('仅命中可选类加载警告，已降低优先级');
    }
    // 依赖范围错误比笼统的“Mod loading has failed”更具体
    if (dependencySignal && entry.id.endsWith('mod-dependency-missing')) {
      best += 500;
      reasons.push('命中缺失依赖/版本范围');
    }
    if (/StitcherException/i.test(raw) && entry.id.endsWith('stitcher-texture-too-large')) {
      best = Math.max(best, 13000);
      reasons.push('命中材质图集过大');
    }
    if (/net\.coderbot\.iris\.pipeline\.ShadowRenderer/i.test(raw) && entry.id.endsWith('npe-render')) {
      best = Math.max(best, 12000);
      reasons.push('命中 Iris 阴影空指针');
    }
    const transformSignal =
      /Caused by:\s*java\.lang\.IllegalArgumentException[\s\S]{0,500}?\bat\s+[\w.$]+\.transform(?:Class)?\(/i.test(raw);
    if (transformSignal && entry.id.endsWith('class-transform-conflict')) {
      best = Math.max(best, 13000);
      reasons.push('命中转换器冲突');
    }
    const fbSignal = /GL_FRAMEBUFFER_UNSUPPORTED/i.test(raw);
    if (fbSignal && entry.id.endsWith('gl-framebuffer-unsupported')) {
      best += 9000;
      reasons.push('命中帧缓冲不支持');
    }
    if (libMissingSignal && entry.id.endsWith('mod-dependency-missing')) {
      best = Math.max(best, 10800);
      reasons.push('命中缺少前置库');
    }
    // class 版本报错的两个解释（Fabric Loader 过旧 / Java 过新）按上下文消歧；
    // 两个上下文同时出现时保留各自证据的自然排序，不人为抬高任何一方。
    if (majorVersionSignal && best > 0
        && (entry.id.endsWith('fabric-loader-too-old') || entry.id.endsWith('java-too-new'))) {
      const fabricOnly = fabricLoaderContext && !mixinClassContext;
      const mixinOnly = mixinClassContext && !fabricLoaderContext;
      if (fabricOnly && entry.id.endsWith('fabric-loader-too-old')) {
        best = Math.max(best, 13000);
        reasons.push('命中 Fabric Loader 版本探测上下文');
      } else if (fabricOnly && entry.id.endsWith('java-too-new')) {
        if (best > 900) {
          best = 900;
          reasons.push('上下文指向 Fabric Loader 版本问题，已降低 Java 版本候选');
        }
      } else if (mixinOnly && entry.id.endsWith('java-too-new')) {
        best = Math.max(best, 13000);
        reasons.push('命中 Mixin 类转换失败上下文');
      } else if (mixinOnly && entry.id.endsWith('fabric-loader-too-old')) {
        if (best > 900) {
          best = 900;
          reasons.push('上下文指向 Mixin / Java 版本问题，已降低 Fabric Loader 候选');
        }
      } else if (!fabricLoaderContext && !mixinClassContext) {
        // 只有裸 class 版本报错：两个解释都保留为候选，不给高置信
        best = Math.min(Math.max(best, 1200), 1500);
        reasons.push('仅有 class 版本信息，无法区分 Fabric Loader 与 Java 版本问题');
      }
    }
    // 启动被杀 + 明确缺类：优先 ClassNotFoundException，而不是尾部的 NPE/ExitTrapped
    const missingClassFatal = /Unable to launch[\s\S]{0,3000}?(?:NoClassDefFoundError|ClassNotFoundException)|Caused by: java\.lang\.(?:NoClassDefFoundError|ClassNotFoundException):/i.test(raw);
    if (missingClassFatal && !libMissingSignal && !(entrypointMissingClass && /NoClassDefFoundError:/i.test(finalFault)) && entry.id.endsWith('classnotfoundexception')) {
      best += 9000;
      reasons.push('命中启动缺类');
    }
    // ClassCastException 通常是模组 ABI 不匹配，优先于连锁的 ModList NPE
    const castSignal = /cannot be cast to class/i.test(raw);
    if (castSignal && entry.id.endsWith('classcastexception')) {
      best += 8000;
      reasons.push('命中 ClassCastException');
    }
    // Mixin 注入失败通常直接中止启动，避免被同时出现的 CME/其他异常压到后面
    const mixinSignal = /Mixin apply failed|Critical injection failure|could not find any targets matching/i.test(raw);
    if (mixinSignal && entry.id.endsWith('mixin-apply-failed')) {
      best += 8000;
      reasons.push('命中 Mixin 注入失败');
    }
    // 设备缺 Vulkan 特性时，崩溃报告里可能先出现别的 NPE/401，提升真正原因
    const vulkanSignal = /backend failure (?:message|reason):[^\n]*(?:device missing capabilities|vulkan_missing_extension)|device missing capabilities/i.test(raw);
    if (vulkanSignal && entry.id.endsWith('vulkan-missing-feature')) {
      best += 800;
      reasons.push('命中 Vulkan 后端能力缺失');
    }
    if (requiredShaderFailure && shaderBackendMissing && entry.id.endsWith('required-shader-backend-capability')) {
      best = Math.max(best, 22000);
      reasons.push('最终必需着色器失败伴随明确后端能力缺失');
    }
    if (requiredShaderFailure && !shaderBackendMissing && shaderCompileFailure && entry.id.endsWith('shader-compile-failed')) {
      best = Math.max(best, 21000);
      reasons.push('最终资源重载包含明确 GLSL 编译错误');
    }
    if (entrypointMissingClass && /NoClassDefFoundError:/i.test(finalFault) && entry.id.endsWith('noclassdeffounderror')) {
      best = Math.max(best, 22000);
      reasons.push('Fabric 入口最终缺类为 NoClassDefFoundError');
    }
    if (entrypointMissingClass && /ClassNotFoundException:/i.test(finalFault) && entry.id.endsWith('classnotfoundexception')) {
      best = Math.max(best, 21000);
      reasons.push('Fabric 入口最终缺类为 ClassNotFoundException');
    }
    // 条目只靠包装异常命中、而日志里有更内层根因时，压低它的排序
    const entryOnlyWrappers = entryCls.size > 0 && Array.from(entryCls).every((c) => WRAPPER_CLASSES.has(c));
    if (entryOnlyWrappers && deepest && !entryCls.has(String(deepest).toLowerCase())) {
      best = Math.min(best, 900);
      reasons.push('仅命中包装异常，已降低优先级');
    }
    // 置信度：高=精确指纹/别名；中=异常类名/关键词/相似度；低=丢弃
    let confidence = 'low';
    if (best >= 2000) confidence = 'high';
    else if (best >= 200) confidence = 'medium';

    let finalReasons = uniq(reasons);
    // 完全匹配已经是最强证据，不再重复列较低的相似度百分比；
    // 否则只保留最高的一条相似度，避免同一篇文章出现 45%、64% 并列。
    const simRe = /^指纹相似度 (\d+)%$/;
    const sims = finalReasons
      .map((r) => ({ r, v: Number((r.match(simRe) || [])[1] || 0) }))
      .filter((x) => x.v > 0);
    if (sims.length) {
      finalReasons = finalReasons.filter((r) => !simRe.test(r));
      const hasStrong = finalReasons.some(
        (r) =>
          r === '指纹完全匹配' ||
          r === '命中指纹片段' ||
          r === '命中指纹前缀' ||
          r.startsWith('别名命中：') ||
          r.startsWith('异常类名：')
      );
      // 相似度只在没有更硬的证据时保留一条，避免和完全匹配/别名/异常类名并列
      if (!hasStrong) finalReasons.push(sims.sort((a, b) => b.v - a.v)[0].r);
    }

    let occurrenceSeverity = entry.severity;
    const slug = entry.id.split('/').pop();
    if (finalBest > 0 && lifecycleWarning && (SEVERITY_RANK[occurrenceSeverity] || 0) >= 2) {
      occurrenceSeverity = 'warning';
      finalReasons.push('lifecycle/注册失败已被捕获，客户端继续运行');
    } else if (finalBest > 0 && outcome === 'launched' && recoveredAfterCaughtFailure(fullText)
        && (SEVERITY_RANK[occurrenceSeverity] || 0) >= 2) {
      occurrenceSeverity = 'degraded';
      finalReasons.push('插件异常已被捕获，游戏继续运行');
    } else if (finalBest > 0 && liveFault && liveFault.nonFatal
        && (SEVERITY_RANK[occurrenceSeverity] || 0) >= 3) {
      occurrenceSeverity = 'warning';
      finalReasons.push('实时警告未被后续进程失败升级为崩溃');
    }
    // 被资源管理器捕获、日志明确要求忽略的警告，不等同于一次崩溃。
    if (slug === 'resource-location-invalid-char' && /Non \[a-z0-9_.-\] character in namespace[^\n]*ignoring/i.test(raw)) {
      occurrenceSeverity = 'warning';
      finalReasons.push('该资源 ID 警告已被明确忽略');
    }
    if (slug === 'illegalstateexception' && outcome !== 'crashed'
        && /Failed to load model[^\n]*\n(?:\s*at[^\n]*\n)*\s*java\.lang\.IllegalStateException:\s*Not a JSON Object/i.test(raw)) {
      occurrenceSeverity = 'degraded';
      finalReasons.push('单个模型加载失败被资源管理器捕获');
    }
    results.push({
      entry,
      score: Math.round(best),
      confidence,
      severity: occurrenceSeverity,
      final: finalBest > 0,
      warningOnly: !!(finalBest > 0 && lifecycleWarning),
      reasons: finalReasons,
    });
  }

  // 按 id 去重（保留最高分），再按优先级排序
  const byId = new Map();
  for (const r of results) {
    if (r.confidence === 'low') continue;
    const key = r.entry.id;
    const prev = byId.get(key);
    if (!prev || r.score > prev.score) byId.set(key, r);
  }
  Array.from(byId.values())
    .sort((a, b) => {
      // 最终实时故障先于早期独立警告；随后才在同类证据内比较崩溃/阻塞严重度。
      const finalA = a.final ? 1 : 0;
      const finalB = b.final ? 1 : 0;
      if (finalA !== finalB) return finalB - finalA;
      // 只要不是“已成功进入世界”，崩溃/阻塞级都应排在警告前
      if (outcome !== 'launched') {
        const fa = (SEVERITY_RANK[a.severity || a.entry.severity] || 0) >= 3 ? 1 : 0;
        const fb = (SEVERITY_RANK[b.severity || b.entry.severity] || 0) >= 3 ? 1 : 0;
        if (fa !== fb) return fb - fa;
      }
      return (
        b.score - a.score ||
        (SEVERITY_RANK[b.entry.severity] || 0) - (SEVERITY_RANK[a.entry.severity] || 0) ||
        (a.confidence === b.confidence ? 0 : a.confidence === 'high' ? -1 : 1) ||
        String(a.entry.title).localeCompare(String(b.entry.title))
      );
    });
  const ranked = Array.from(byId.values()).sort((a, b) => {
      // 最终实时故障先于早期独立警告；随后才在同类证据内比较崩溃/阻塞严重度。
      const finalA = a.final ? 1 : 0;
      const finalB = b.final ? 1 : 0;
      if (finalA !== finalB) return finalB - finalA;
      // 只要不是“已成功进入世界”，崩溃/阻塞级都应排在警告前
      if (outcome !== 'launched') {
        const fa = (SEVERITY_RANK[a.severity || a.entry.severity] || 0) >= 3 ? 1 : 0;
        const fb = (SEVERITY_RANK[b.severity || b.entry.severity] || 0) >= 3 ? 1 : 0;
        if (fa !== fb) return fb - fa;
      }
      return (
        b.score - a.score ||
        (SEVERITY_RANK[b.entry.severity] || 0) - (SEVERITY_RANK[a.entry.severity] || 0) ||
        (a.confidence === b.confidence ? 0 : a.confidence === 'high' ? -1 : 1) ||
        String(a.entry.title).localeCompare(String(b.entry.title))
      );
    });
  // 显式结构化规则：最终异常/归属/依赖维度由 matcher 自己评分。
  // 具体文本指纹仍参与排序；结构化事实不是模型信号，也不在 arbitration 层改页。
  const top = ranked[0];
  const topSlug = top && String(top.entry.id).split('/').pop();
  if (structuredLabel && structuredLabel !== topSlug) {
    const structuredEntry = entries.find((entry) => String(entry.id).split('/').pop() === structuredLabel);
    const current = byId.get(structuredEntry?.id);
    if (structuredEntry) {
      const structured = current || {
        entry: structuredEntry,
        confidence: 'high',
        severity: structuredEntry.severity || 'unknown',
        reasons: ['结构化规则命中最终异常/归属/依赖维度'],
      };
      const promoted = {
        ...structured,
        score: Math.max(structured.score || 0, (top?.score || 0) + 1000),
        final: true,
        reasons: [...structured.reasons, '最终结构化维度优先于泛化或冲突指纹'],
      };
      byId.delete(promoted.entry.id);
      return [promoted, ...ranked.filter((r) => r.entry.id !== promoted.entry.id)].slice(0, cfg.MAX_RESULTS);
    }
  }
  return ranked.slice(0, cfg.MAX_RESULTS);
}
