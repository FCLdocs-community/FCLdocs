/**
 * 结构化错误匹配器（纯函数，无副作用、无外部依赖、确定性）。
 * 供 /error/search 页面与单元测试共用。
 */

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


const EXPLICIT_CRASH_RE = /Minecraft Crash Report|Crash report saved to|A fatal error has been detected|Unreported exception thrown|Mod loading has failed|Exception in thread/i;

function hasFailedWrapperExit(raw) {
  const match = raw.match(/Process exited with status:\s*exit code:\s*(-?(?:0x[\da-f]+|\d+))/i);
  // 其他启动器写的是 “Process exited with status: exit status: 143”
  const statusMatch = raw.match(/Process exited with status:\s*exit status:\s*(-?\d+)/i);
  // Zalith / FCL 启动器写的是 “Java Exit code: 1”
  const javaMatch = raw.match(/Java Exit code:\s*(-?(?:0x[\da-f]+|\d+))/i);
  if (!match && !statusMatch && !javaMatch) return false;
  const code = Number(match ? match[1] : statusMatch ? statusMatch[1] : javaMatch[1]);
  if (code === 0) return false;
  // SIGTERM(143) / SIGINT(130)：用户关窗口、启动器停止进程都属于正常退出
  if (code === 143 || code === 130) {
    return EXPLICIT_CRASH_RE.test(raw);
  }
  // FCL 有时用 0xffffffff 表示用户正常退出；只把它当失败码时要求日志中也有崩溃证据，
  // 或者没有保存 / 停服等正常关闭记录。
  if (code === 0xffffffff || code === -1) {
    const explicitCrash = /Minecraft Crash Report|Crash report saved to|OpenJDK exited with code|A fatal error has been detected|Unreported exception thrown|Mod loading has failed|Exception in thread|Dear ImGui Assertion Failed|Error occurred during initialization of boot layer/i.test(raw);
    const cleanShutdown = /Saving and pausing game|Saving chunks for level|Stopping server|Stopping singleplayer server|Game closed normally/i.test(raw);
    return explicitCrash || !cleanShutdown;
  }
  // 部分 FCL 版本在主菜单正常启动后也会以 0xcfffffff 收尾：有正常启动标记且没有崩溃证据时不算失败
  if (code === 0xcfffffff) {
    const explicitCrash = /Minecraft Crash Report|Crash report saved to|OpenJDK exited with code|A fatal error has been detected|Unreported exception thrown|Mod loading has failed|Exception in thread|Dear ImGui Assertion Failed|Error occurred during initialization of boot layer/i.test(raw);
    const menuReady = /Sound engine started|Created:\s*\d+x\d+.*atlas|Time from main menu to in-game|Total time to load game/i.test(raw);
    return explicitCrash || !menuReady;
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

/** 判断日志结果：已进入世界 / 崩溃 / 未知。 */
export function detectOutcome(text) {
  const raw = repairBrokenRedaction(String(text == null ? '' : text));
  const nonzeroWrapperExit = hasFailedWrapperExit(raw);
  // 先判断崩溃：崩溃日志里也可能出现 Sound engine started 等启动日志
  // “OpenJDK exited with code : 0” 是正常退出，不能算崩溃
  const openjdkNonzero = openjdkNonzeroExit(raw);
  if (nonzeroWrapperExit || openjdkNonzero || /# a fatal error has been detected|exception_access_violation|minecraft crash report|hs_err_pid|unreported exception thrown|encountered an unexpected exception|mod loading has failed|error during pre-loading phase|exceptionininitializererror/i.test(raw)) {
    return 'crashed';
  }
  // 只有真正进入世界才算 launched
  if (/logged in with entity id|加入了游戏|joined server/i.test(raw)) {
    return 'launched';
  }
  return 'unknown';
}

/** 判断日志是正常启动、启动失败，还是无法确定。 */
export function detectLaunchState(text) {
  const raw = repairBrokenRedaction(String(text == null ? '' : text));
  const nonzeroWrapperExit = hasFailedWrapperExit(raw);
  const failed =
    nonzeroWrapperExit || openjdkNonzeroExit(raw) || /reportedexception|preparing crash report|minecraft crash report|mod loading has failed|missing or unsupported mandatory dependencies|crash report saved to|broken mod state|could not execute entrypoint|modload(?:ing)?exception|incompatible mods found|mod resolution (?:failed|encountered)|unable to launch|failed to load mod locator list|exceptionininitializererror|# a fatal error has been detected|exception_access_violation|hs_err_pid|the game failed to start because/i.test(raw) ||
    // Mixin 应用失败只有在非 WARN 级别（FATAL/ERROR）时才算启动失败；WARN 级别只会跳过该 Mixin，游戏仍可正常进主菜单
    Array.from(raw.matchAll(/^[^\n]*mixin apply failed[^\n]*$/gim)).some((m) => !/\bWARN\b/i.test(m[0])) ||
    // ModMenu 的 “broken implementation” 警告本身不致命，只有紧跟缺类时才算失败
    /broken implementation of[\s\S]{0,500}?NoClassDefFoundError/i.test(raw);
  if (failed) return 'failed';
  const started =
    /setting user:|sound engine started|created:\s*\d+x\d+.*atlas|time from main menu to in-game|total time to load game|loaded \d+ advancements/i.test(raw);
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
const IMPORTANT_LINE_RE = /\b(?:ERROR|FATAL)\b|Caused by\s*:|Exception|\bError\b|failed|missing|requires|unsatisfied|sigsegv|sigabrt|fatal signal|exit(?:ed)? with code|Game crashed|crash report|not found|incompatible|mixin|shader|pipeline|vulkan|opengl|backend|corrupt|denied/i;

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

  // JVM 内存参数行始终保留，否则压缩后无法判断实际分配的堆大小
  for (let i = 0; i < total; i += 1) {
    if (/Java argument:\s*-Xm[sx]|^\s*-Xm[sx]\d|^jvm_args:[^\n]*-Xm[sx]|^Command Line:[^\n]*-Xm[sx]/i.test(lines[i])) selected.add(i);
    // hs_err 的内存统计行：用来对照 -Xmx 是否超过机器总内存
    if (/^#?\s*Memory:\s*\d+k page,\s*system-wide physical \d+M/i.test(lines[i])) selected.add(i);
    // 更新检查失败的 WARN 行：要保留它的上下文，才能判断后面的 SSL/PKIX 栈只是更新检查噪声
    if (/Failed to (?:get|process|fetch) update|Update Check[^\n]{0,80}Failed|Failed to check for updates?|Update check failed|VersionChecker/i.test(lines[i])) selected.add(i);
  }

  // “target ... was loaded too early” 这种关键 ERROR 行常被几百条其它 ERROR 挤掉，强制保留
  for (let i = 0; i < total; i += 1) {
    if (/Critical problem:[^\n]*was loaded too early/i.test(lines[i])) addRange(i - 3, i + 3);
  }

  // 退出码行：多文件 bundle 拼接后，00_launcher_log.txt 的退出码会落在日志中段，
  // 只靠“保留最后 300 行”会把它丢掉，导致规则看不到退出码
  for (let i = 0; i < total; i += 1) {
    if (/Process exited with status:|OpenJDK exited with code/i.test(lines[i])) addRange(i - 2, i + 2);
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
  let crashReportSeen = 0;
  for (let i = total - 1; i >= 0 && crashReportSeen < 2; i -= 1) {
    if (!/---- Minecraft Crash Report ----/.test(lines[i])) continue;
    addRange(i, i + 120);
    crashReportSeen += 1;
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

  // Mixin 应用失败的标题行带模组名与 mixin 名，常被大量 DEBUG 行挤掉，强制保留
  let mixinSeen = 0;
  for (let i = 0; i < total; i += 1) {
    if (!/Mixin apply for mod \S+ failed|MixinApplyError|ClassMetadataNotFoundException/i.test(lines[i])) continue;
    if (mixinSeen >= 20) break;
    addRange(i, Math.min(total - 1, i + 3));
    mixinSeen += 1;
  }

  // hs_err 才是最终结论，前面几小时的警告会把锚点分数挤掉，这里强制保留崩溃块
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

  const out = [];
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
  if (joined.length <= maxChars) return joined;

  // 仍然超长：头尾保留，中间标记省略
  const headLen = Math.floor(maxChars * 0.35);
  const tailLen = maxChars - headLen - 40;
  return `${joined.slice(0, headLen)}\n... [长日志中间省略] ...\n${joined.slice(-tailLen)}`;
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
  const fullNorm = normalizeLog(raw);
  const causedBy = extractCausedByChain(raw);
  const deepest = findDeepestCause(raw);

  // 多异常：整段 + 每个 caused-by 行 + 去掉包装异常后的行作为候选
  const candidates = [{ norm: fullNorm, tokens: tokenize(fullNorm) }];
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

  const results = [];
  for (const entry of entries) {
    const fpNorm = (entry.fingerprints || []).map(normalizeLog).filter(Boolean);
    const aliasNorm = (entry.aliases || []).map(normalizeLog).filter(Boolean);
    const keywords = (entry.keywords || []).map((k) => normalizeLog(k)).filter(Boolean);
    const entryCls = new Set((entry.exceptionClasses || []).map((c) => String(c).toLowerCase()));
    const eTokens = entryTokens(entry);

    let best = 0;
    const reasons = [];

    for (const cand of candidates) {
      let s = 0;

      // 1) Fingerprint 精确 / 片段
      let fpExact = false;
      for (const fp of fpNorm) {
        if (!fp) continue;
        if (cand.norm === fp) {
          s = Math.max(s, 10000);
          fpExact = true;
          reasons.push('指纹完全匹配');
        } else if (fp.length >= 16 && cand.norm.includes(fp)) {
          s = Math.max(s, 3000);
          reasons.push('命中指纹片段');
        } else if (
          cand.norm.length >= 16 &&
          !/^(caused by:\s*)?java\.lang\.[a-z0-9_.$]*(exception|error)\s*:?\s*$/.test(cand.norm) &&
          fp.includes(cand.norm)
        ) {
          // 用户只粘贴了错误前缀时，也能命中更长的指纹；
          // 但纯 “Caused by: java.lang.XxxException” 不算，避免误配到具体指纹
          s = Math.max(s, 3000);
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
      if (aliasHits > 0) s = Math.max(s, 2000 + Math.min(aliasHits, 3) * 150);

      // 3) 异常类名匹配
      const clsHits = [];
      for (const c of entryCls) {
        if (inputClassSet.has(c)) clsHits.push(c);
      }
      const usefulClassHits = clsHits.filter((c) => !GENERIC_EXCEPTION_CLASSES.has(c));
      if (usefulClassHits.length) {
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
        reasons.push(`关键词组合：${kwHits.slice(0, 3).join(', ')}`);
      }

      // 5) Jaccard 兜底
      const jac = jaccard(cand.tokens, eTokens);
      if (jac >= cfg.JACCARD_EVIDENCE) {
        s = Math.max(s, jac * 600);
        reasons.push(`指纹相似度 ${(jac * 100).toFixed(0)}%`);
      }

      if (s > best) best = s;
      if (fpExact) break;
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
    const dependencySignal = /missing or unsupported mandatory dependencies|expected range:\s*\[/i.test(raw);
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
    // 启动被杀 + 明确缺类：优先 ClassNotFoundException，而不是尾部的 NPE/ExitTrapped
    const missingClassFatal = /Unable to launch[\s\S]{0,3000}?(?:NoClassDefFoundError|ClassNotFoundException)|Caused by: java\.lang\.(?:NoClassDefFoundError|ClassNotFoundException):/i.test(raw);
    if (missingClassFatal && !libMissingSignal && entry.id.endsWith('classnotfoundexception')) {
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

    results.push({
      entry,
      score: Math.round(best),
      confidence,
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
  const out = Array.from(byId.values())
    .sort((a, b) => {
      // 只要不是“已成功进入世界”，崩溃/阻塞级都应排在警告前
      if (outcome !== 'launched') {
        const fa = (SEVERITY_RANK[a.entry.severity] || 0) >= 3 ? 1 : 0;
        const fb = (SEVERITY_RANK[b.entry.severity] || 0) >= 3 ? 1 : 0;
        if (fa !== fb) return fb - fa;
      }
      return (
        b.score - a.score ||
        (SEVERITY_RANK[b.entry.severity] || 0) - (SEVERITY_RANK[a.entry.severity] || 0) ||
        (a.confidence === b.confidence ? 0 : a.confidence === 'high' ? -1 : 1) ||
        String(a.entry.title).localeCompare(String(b.entry.title))
      );
    })
    .slice(0, cfg.MAX_RESULTS);
  return out;
}
