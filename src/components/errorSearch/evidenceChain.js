/**
 * 证据链构造层：
 * 把整份日志先还原成「现场（scene）+ 证据节点（nodes）+ 因果关系（edges）」，
 * 再交给小模型按证据节点打分与抽取根因，避免模型只做整段文本词袋匹配。
 *
 * 纯函数、无依赖、移动端可运行。
 */

import { splitLogLines } from './logLines.js';
import { extractEvidenceBlocks } from './evidenceBlocks.js';
import {
  addBlockCorrelations,
  collectRootCandidates,
  isSuppressedSubtree,
  resolveCausalLeaf,
  sanitizeRelations,
} from './relations.js';
import {
  scopeTextToSession,
  segmentSessions,
  selectDiagnosticSession,
  sessionMetaForLine,
} from './sessions.js';

// 这些是崩溃报告的包装/分区行，不是根因，容易把通用 NPE/渲染类顶上来
const NOISE_RE = /^(?:net\.minecraft\.)?reportedexception\b|^error section:|^reported exception thrown|minecraft crash report|^description:|^-+$|^#@\?@#/i;
// Forge 的 reference map 读不到是已知无害警告
const REFMAP_RE = /reference map .* could not be read/i;
// 启动器加载动态库的流水日志（DLOPEN: loading xxx.so）不是错误
const LOAD_RE = /^DLOPEN\s*:|^=+\s*[A-Z ]+\s*=+$|^Java argument:|^Minecraft argument:|^Env:\s|^Working directory:|^Current folder is:/i;
// 某些模组定时获取公告失败后明确使用缓存，不应压过同一日志里的真实崩溃。
const CACHE_FALLBACK_RE = /Exception while fetching manifest:[^\n]{0,300}?(?:ConnectException|SocketException|SocketTimeoutException)[^\n]{0,160}?Using cached version or offline fallback/i;
// Mixin 的可选兼容目标探测会把 ClassNotFoundException 写在 WARN 行；这不代表加载失败。
const OPTIONAL_MIXIN_CLASS_RE = /\bMixin\/WARN\]:\s*(?:Error loading class:|@Mixin target\b)/i;
const KEY_RE = /exception|error|failed|missing|caused by|unsupported|incompatible|mismatched|could not|unable to|refused|no such|not found|not loaded|invalid|corrupt|requires|needs language provider|crash|fatal|denied|timeout|mixin|mod id|exit(?:ed)? with code|exit code|openjdk exited|sigsegv|sigabrt|fatal signal|siginfo:|manually triggered|description:\s*ticking|server tick loop|chunk nbt|mod list|no main manifest attribute/i;
// 资源包模型/语言文件的 JSON 警告只是跳过单个文件，不影响启动；
// 这一整块（包括 Caused by / 栈帧）都不应该进入模型候选，否则会把配置加载错误顶到第一。
const BENIGN_JSON_START_RE = /Failed to load (?:model|blockstate|item model)|Skipped language file|Ignoring invalid|Generated(?:Client)?ResourcePack[^\n]*(?:JsonSyntaxException|MalformedJsonException)|Failed to (?:parse|load) (?:entity custom name|block ?entity data)|Failed to load (?:config|settings)[^\n]*using (?:the )?defaults?|Unable to parse metadata from|Invalid sounds\.json|Invalid [^\n]{0,60} in resource ?pack/i;
const BENIGN_JSON_CONT_RE = /Failed to load (?:model|blockstate|item model)|Skipped language file|Ignoring invalid|Generated(?:Client)?ResourcePack|java\.lang\.Throwable:printStackTrace|^\s*at\s+|\bCaused by: com\.google|^com\.google\.gson|^See https:\/\/github\.com\/google\/gson|^\s*\.\.\. \d+ more|^me\.shedaniel\.|^Caused by: com\.google\.gson/i;
// Mixin 注入帧（handler$<hash>$<mod>$<method>）是渲染 NPE 归属模组的直接证据
const HANDLER_FRAME_RE = /\.handler\$[0-9a-z]+\$[\w-]+\$[\w$]+\(/i;
// hs_err 的原生帧与 Signal Handlers 表外形不同；后者不是实际崩溃栈。
const HS_ERR_NATIVE_FRAME_RE = /^#?\s*[A-ZjJvV]\s+(?:\[|0x|\d+\s)/i;
// 模组更新检查/公告拉取失败只是连不上网，通常在 WARN 后打一整段 SSL 栈，不能压过真正的崩溃
const UPDATE_CHECK_START_RE = /Update Check[^\n]*Failed to get update info|Failed to get update info|Failed to check for updates?|Update check failed/i;
const UPDATE_CHECK_CONT_RE = /^javax\.net\.ssl\.|^Caused by:\s*(?:sun\.security\.|javax\.net\.ssl\.|java\.net\.)|^sun\.security\.|^java\.base\/|^\s*at\s+|^\s*\.\.\. \d+ more/i;

function candidateRank(l) {
  if (/^caused by:/i.test(l) || /^\[[^\]]*\]:\s*caused by:/i.test(l)) return 0;
  if (/^[\w.$]*(?:exception|error)\b/i.test(l)) return 1;
  if (/dlopen failed|unsatisfiedlinkerror|missing or unsupported|which is missing|expected range|mod id|fatal error has been detected|sigsegv|sigabrt|siginfo:|manually triggered|description:\s*ticking|mismatched mod list|chunk nbt read error|handler\$[0-9a-z]+\$/i.test(l)) return 1;
  if (/\/ERROR\]|\[error\]/i.test(l)) return 2;
  return 3;
}

/** 收集带行号的候选证据节点；返回顺序与旧版 extractCandidates 保持一致。 */
export function collectCandidateNodes(text, limit = 100, opts = {}) {
  const seen = new Map();
  const out = [];
  let benignJsonBlock = false;
  let updateCheckBlock = false;
  let caughtTaskBlock = false;
  let nativeFramesBlock = false;
  const lines = splitLogLines(text);
  const rawText = lines.join('\n');
  const seg = opts.sessions || segmentSessions(rawText);
  const diag = opts.diagnosticSession || selectDiagnosticSession(seg);
  const diagKey = diag?.id || '';
  const multiSession = (seg.sessions || []).length > 1;
  const scopedForScene = multiSession && diagKey ? scopeTextToSession(rawText, seg, diagKey) : rawText;
  const scene = extractScene(scopedForScene);
  const inDiag = (idx) => !diagKey || !seg.lineMeta[idx] || seg.lineMeta[idx].sessionKey === diagKey;
  const loaderReport = lines.findIndex((line, idx) => inDiag(idx) && /^---- (?:Quilt|Fabric) Loader: Failed to load ----/i.test(line));
  const finalSceneStart = scene.hasHsErr && scene.fatalLine
    ? scene.fatalLine
    : scene.crashHeaderLine || (loaderReport >= 0 ? loaderReport + 1 : 0);
  for (let idx = 0; idx < lines.length; idx += 1) {
    const raw = lines[idx];
    const line = raw.trim();
    // 宿主任务执行器捕获的异常不是最终进程故障；正文仍由 extractor 保留为 warning。
    if (/^\[[^\]]+\]\s*\[[^\]/]+\/(?:INFO|WARN|ERROR|FATAL)\]/.test(line)) caughtTaskBlock = false;
    if (caughtTaskBlock) {
      if (!line) caughtTaskBlock = false;
      continue;
    }
    if (/(?:Error executing task|Failed to process task)\b/i.test(line)) {
      // 最终崩溃报告里的 Description/Error executing task 是真实现场标题，不能跳过其异常正文。
      if (finalSceneStart && idx + 1 < finalSceneStart) caughtTaskBlock = true;
      continue;
    }
    if (updateCheckBlock) {
      if (UPDATE_CHECK_CONT_RE.test(line)) continue;
      updateCheckBlock = false;
    }
    if (benignJsonBlock) {
      if (BENIGN_JSON_CONT_RE.test(line)) continue;
      const isTs = /^\[[^\]]+\]/.test(line) || /^\d{4}-\d{2}-\d{2}/.test(line);
      if (!isTs && (/^at\s/.test(line) || /^Caused by:/i.test(line) || /^\.\.\./.test(line) || /^See https/.test(line) || /^com\.google/.test(line) || line === "")) continue;
      benignJsonBlock = false;
    }
    if (BENIGN_JSON_START_RE.test(line)) {
      benignJsonBlock = true;
      continue;
    }
    if (UPDATE_CHECK_START_RE.test(line)) {
      updateCheckBlock = true;
      continue;
    }
    if (/^Native frames:/.test(line)) { nativeFramesBlock = true; continue; }
    if (/^Signal Handlers:/.test(line)) nativeFramesBlock = false;
    if (line.length < 12 || line.length > 800) continue;
    // JVM 参数、环境变量和 GL 常量只是上下文；名称里含 invalid/error 不代表故障。
    if (/^\s*[▷>]|^\s*-D[\w.]+=/.test(line)) continue;
    const forceKeep = /manually triggered|description:\s*ticking (?:block )?entity/i.test(line) || HS_ERR_NATIVE_FRAME_RE.test(line) || HANDLER_FRAME_RE.test(line);
    if ((NOISE_RE.test(line) && !forceKeep) || LOAD_RE.test(line) || REFMAP_RE.test(line) || CACHE_FALLBACK_RE.test(line) || OPTIONAL_MIXIN_CLASS_RE.test(line)
        || /\[Sound engine\/ERROR\]:\s*Stop:\s*Invalid name parameter/i.test(line) || !(KEY_RE.test(line) || forceKeep)) continue;
    // 纯 INFO/DEBUG 行（如 Mixin 版本、mod 列表）不算错误证据
    if (/\/INFO\]|\/DEBUG\]|subsystem version|^\\-- /i.test(line) &&
        !/exception|error|caused by|failed/i.test(line) && !HANDLER_FRAME_RE.test(line)) continue;
    // 多会话日志里不同运行可能打印完全相同的异常；去重键带上 sessionKey，
    // 避免后一次运行把前一次运行的证据行号覆盖掉。
    const sessionKey = multiSession ? (seg.lineMeta[idx]?.sessionKey || '') : '';
    const k = sessionKey ? `${sessionKey}|${line.toLowerCase()}` : line.toLowerCase();
    const existing = seen.get(k);
    if (existing) {
      // 同一异常常先打印到控制台、再写进最终 crash report/hs_err。
      // 去重时保留最终现场的行号，避免根因被定位到早期同文记录。
      if (idx + 1 >= finalSceneStart && inDiag(idx)) existing.lineNo = idx + 1;
      continue;
    }
    const node = { raw: line.replace(/\uFFFD/g, "（乱码）"), lineNo: idx + 1, rank: candidateRank(line), hsErrNativeFrame: nativeFramesBlock && HS_ERR_NATIVE_FRAME_RE.test(line) };
    seen.set(k, node);
    out.push(node);
  }
  // 排名靠后的最终异常也必须进入候选，不能被大量早期 Caused by 挤出窗口。
  const ranked = out.sort((a, b) => a.rank - b.rank || a.lineNo - b.lineNo);
  if (ranked.length <= limit) return ranked;
  const tailCount = Math.max(1, Math.floor(limit / 3));
  const tail = ranked.slice().sort((a, b) => b.lineNo - a.lineNo).slice(0, tailCount);
  const head = ranked.slice(0, limit - tailCount);
  const selected = new Map();
  for (const node of [...tail, ...head]) selected.set(node.lineNo, node);
  return Array.from(selected.values()).sort((a, b) => a.rank - b.rank || a.lineNo - b.lineNo);
}

/** 兼容旧 API：返回候选错误行文本。 */
export function extractCandidates(text, limit = 100) {
  return collectCandidateNodes(text, limit).map((n) => n.raw);
}

function pickMatch(text, re, group = 1) {
  const m = String(text || '').match(re);
  return m ? String(m[group] || '').trim() : '';
}

function pickVersion(text, patterns) {
  for (const re of patterns) {
    const value = pickMatch(text, re);
    // “Forge Mod Loader”这类强标记只证明加载器存在，不是版本号。
    if (/^\d/.test(value)) return value;
  }
  return '';
}

/** 从日志还原运行现场：启动器、加载器、版本、渲染器、模组规模、退出码等。 */
export function extractScene(text) {
  const raw = String(text == null ? '' : text);
  const loaderFull = raw.match(/Loading Minecraft\s+([\w.+-]+)\s+with\s+(Fabric(?: Loader)?|Quilt Loader|NeoForge|Forge)\s*([\w.+-]*)/i);
  const jvmLine = raw.match(/ModLauncher[^\n]*starting:\s*java version\s+([^\s;]+)/i);
  const javaLabelLine = raw.match(/(?:Java Version|JRE version):\s*([0-9][\w.+-]*)/i);
  const javaQuotedLine = raw.match(/java version "([^"]+)"/i);
  const javaParenLine = raw.match(/# JRE version:[^\n]*?\(([0-9][\w.+-]*)\)/i);
  const javaVersion = (jvmLine && jvmLine[1]) || (javaLabelLine && javaLabelLine[1])
    || (javaQuotedLine && javaQuotedLine[1]) || (javaParenLine && javaParenLine[1]) || '';
  let loader = loaderFull ? loaderFull[2].replace(/ Loader/i, '') : '';
  if (!loader) {
    // 只用加载器自身的强标记，避免把模组文件名/兼容列表里的 Forge/NeoForge 文案当加载器。
    const neoStrong = /net\.neoforged|--fml\.neoForgeVersion|neoForgeVersion=|INST_NEOFORGE=1/i.test(raw);
    const forgeStrong = /net\.minecraftforge|--fml\.forgeVersion|forgeVersion=|INST_FORGE=1|Forge Mod Loader version|Detected mod loader Forge\b/i.test(raw);
    const quiltStrong = /Quilt Loader|org\.quiltmc\.loader|quilt-loader/i.test(raw);
    const fabricStrong = /Fabric Loader|net\.fabricmc\.loader|MainClass:\s*net\.fabricmc\.loader/i.test(raw);
    if (neoStrong && !forgeStrong) loader = 'NeoForge';
    else if (forgeStrong && !neoStrong) loader = 'Forge';
    else if (/(?:^|\n)[^\n]*\|\s*NEO_FORGED(?:\s|$)/m.test(raw) && !forgeStrong) loader = 'NeoForge';
    else if (quiltStrong) loader = 'Quilt';
    else if (fabricStrong) loader = 'Fabric';
    else if (neoStrong) loader = 'NeoForge';
    else if (forgeStrong) loader = 'Forge';
  }
  const loaderVersion = loaderFull ? (loaderFull[3] || '')
    : loader === 'NeoForge' ? pickVersion(raw, [
        /Detected mod loader NeoForge\s+([\w.+-]+)/i,
        /--fml\.neoForgeVersion[,\s]+([\w.+-]+)/i,
        /neoForgeVersion=([\w.+-]+)/i,
        /neoforge-([\w.+-]+?)(?:-universal)?\.jar/i,
        /NeoForge\s+([\w.+-]+)/i,
      ])
      : loader === 'Forge' ? pickVersion(raw, [
        /Detected mod loader Forge\s+([\w.+-]+)/i,
        /--fml\.forgeVersion[,\s]+([\w.+-]+)/i,
        /VersionInfo\[[^\]]*forgeVersion=([\w.+-]+)/i,
        /Forge Mod Loader version\s+([\w.+-]+)/i,
        /Forge\s+([\w.+-]+)/i,
      ])
        : pickVersion(raw, [/(?:Fabric Loader|Quilt Loader)\s+([\w.+-]+)/i]);
  const exitMatch = raw.match(/OpenJDK exited with code\s*:\s*(-?\d+)|Process exited with status:\s*(?:exit code|exit status):\s*(-?\d+)|Java Exit code:\s*(-?\d+)/i);
  const exitCode = exitMatch ? Number(exitMatch[1] || exitMatch[2] || exitMatch[3]) : null;
  const renderer = pickMatch(raw, /^[^\w\n]{0,3}Renderer:\s*([^\n]+)/im);
  const mods = [];
  let modCount = 0;
  for (const line of raw.split(/\r?\n/)) {
    const m = line.match(/Found mod file\s+"?([^"\n]*?\.jar)"?/i) || line.match(/\|\s*([\w.+-]+)\s*\|\s*[\w.+-]+\s*\|\s*(?:DONE|Manifest)/i);
    if (!m) continue;
    modCount += 1;
    if (mods.length < 40) mods.push(m[1].trim());
  }
  const device = pickMatch(raw, /^(?:Device|Device model|Architecture|Operating System|Android SDK|FCL Version Code|Launcher version|Launcher name):\s*([^\n]+)/im);
  const launcher = /FCL Version Code|com\.tungsten\.fcl/i.test(raw) ? 'FCL'
    : /ZALITH_VERSION_CODE|zalithlauncher|Zalith Launcher/i.test(raw) ? 'Zalith'
      : /Launcher name:\s*([^\n]+)/i.test(raw) ? pickMatch(raw, /Launcher name:\s*([^\n]+)/i)
        : '';
  const crashHeaders = Array.from(raw.matchAll(/---- Minecraft Crash Report ----/g))
    .filter((m) => !/THIS IS NOT A ERROR/i.test(raw.slice(m.index, m.index + 700)));
  // 日志尾部偶尔只剩一个尚未写入正文的 crash header；它不能抹掉前一份完整报告。
  const completeCrashHeaders = crashHeaders.filter((m) => {
    const next = crashHeaders.find((x) => x.index > m.index);
    const body = raw.slice(m.index, next ? next.index : m.index + 20000);
    return /-- System Details --|^(?:Caused by:\s*)?(?:[\w.$]+\.)*[\w$]*(?:Exception|Error)\b/m.test(body);
  });
  const crashHeader = completeCrashHeaders[completeCrashHeaders.length - 1] || crashHeaders[crashHeaders.length - 1];
  const fatalMarker = raw.match(/#[ \t]*A fatal error has been detected|^[ \t]*#?[ \t]*(?:SIGSEGV|SIGILL|SIGABRT|SIGBUS)[ \t]*[(：:]|Problematic frame:/im);
  const crashHeaderLine = crashHeader ? splitLogLines(raw.slice(0, crashHeader.index)).length : 0;
  const crashTail = crashHeader ? raw.slice(crashHeader.index) : '';
  const systemDetails = crashTail.match(/-- System Details --/i);
  const crashEvidenceEndLine = crashHeader && systemDetails
    ? crashHeaderLine + splitLogLines(crashTail.slice(0, systemDetails.index)).length
    : 0;
  const fatalIdx = fatalMarker ? fatalMarker.index : -1;
  const fatalLine = fatalIdx >= 0 ? splitLogLines(raw.slice(0, fatalIdx)).length : 0;
  return {
    launcher,
    loader,
    mcVersion: loaderFull ? loaderFull[1]
      : pickMatch(raw, /--fml\.mcVersion[,\t ]+([\w.+-]+)/i)
        || pickMatch(raw, /VersionInfo\[[^\]]*mcVersion=([\w.+-]+)/i)
        || pickMatch(raw, /Forge Mod Loader version\s+[\w.+-]+\s+for Minecraft\s+([\w.+-]+)/i)
        || pickMatch(raw, /Minecraft Version:\s*([\w.+-]+)/i),
    loaderVersion,
    javaVersion,
    renderer,
    device,
    modCount,
    mods,
    exitCode,
    hasCrashReport: Boolean(crashHeader),
    hasHsErr: Boolean(fatalMarker),
    isServer: !/Render thread|Created window using|Type:\s*Client\b|Setting user:/i.test(raw)
      && /Dedicated Server|Server thread\/INFO|Starting minecraft server/i.test(raw),
    crashHeaderLine,
    crashEvidenceEndLine,
    fatalLine,
    launched: /logged in with entity id|加入了游戏|joined server|at\s+net\.minecraft\.client\.network\.ClientPlayNetworkHandler\.(?:onGameJoin|handleServerPlayReady)\(/i.test(raw),
    normalShutdown: /Stopping!|Process exited with status:\s*exit (?:status|code):\s*0\b/i.test(raw),
  };
}

function nodeKind(raw) {
  if (/no main manifest attribute|Error:\s*Invalid or corrupt jarfile/i.test(raw)) return 'error';
  if (/Problematic frame|SIGSEGV|SIGABRT|SIGILL|SIGBUS|A fatal error has been detected|EXCEPTION_ACCESS_VIOLATION|hs_err|^#\s*[A-Z]\s+\[/i.test(raw)) return 'native-crash';
  // 普通栈帧里的 re:mixin / jar 名只是归属线索，不能把调用帧本身升级成 Mixin 根因。
  if (/^\s*at\s+/.test(raw)) return 'stacktrace';
  if (/Mixin|InvalidInjection|InvalidAccessor|Critical injection failure|ClassMetadataNotFound/i.test(raw)) return 'mixin';
  if (/Missing or unsupported mandatory dependencies|Failure message:\s*Mod|HARD_DEP|which is missing|not installed|Mod ID:|currently,?\s+[\w.-]+\s+is/i.test(raw)) return 'dependency';
  if (/Failed to create mod instance|Mod loading|ModLoading(?:Exception|Crash|Warning|Error)\b|InvalidModFileException|early loading|Entrypoint|Could not execute entrypoint/i.test(raw)) return 'mod-loading';
  if (/ResolutionException|reads another module named|split package/i.test(raw)) return 'mod-loading';
  if (/Failed to load required shader|Couldn't compile .*shader|Failed to compile shader|shaderpack|Failed to find or load pipeline|GL_FRAMEBUFFER|GL error|OpenGL|Vulkan|renderpearl|GLFW/i.test(raw)) return 'shader';
  if (/UnsatisfiedLinkError|dlopen failed|Native registration unable to find class|library "[^"]+" not found|missing compatible architecture|lib\w+\.(?:so|dll|dylib)|\b(?:native|shared|JNI|\w+) libraries are not loaded/i.test(raw)) return 'native';
  if (/Parsing error loading recipe|MalformedJson|JsonSyntaxException|JsonParseException|ConfigLoadingException|Failed to load FML config|config file/i.test(raw)) return 'config';
  if (/BindException|ConnectException|Socket|HTTP|PKIX|SSL|401|Realms|auth/i.test(raw)) return 'network';
  if (/exit(?:ed)? with code|exit code/i.test(raw)) return 'exit';
  if (/^Caused by:/i.test(raw) || /\b[A-Z][\w$]*(?:Exception|Error|Throwable)\b/.test(raw)) return 'exception';
  if (/Description:/i.test(raw)) return 'description';
  if (/\/ERROR\]|\[ERROR\]|\bFATAL\b/i.test(raw)) return 'error';
  return 'evidence';
}

function nodeStage(raw, scene) {
  if (/Problematic frame|SIGSEGV|SIGABRT|SIGILL|SIGBUS|hs_err|EXCEPTION_ACCESS_VIOLATION|^#\s*[A-Z]\s+\[/i.test(raw)) return 'native';
  if (/MixinApplyError|MixinTransformerError|InvalidInjectionException|InvalidAccessorException|Mixin transformation|ModuleLayerHandler|Failed to create mod instance|Class transformation|UnMixinExtension|FastQuitConfig\.<clinit>|ResolutionException|reads another module named|split package/i.test(raw)) return 'mod-loading';
  if (/GameData|BuiltInRegistries|RegistryObject\.get|PokeChestFeature|\.genBlocks\(|\.place\(/i.test(raw)) return 'world-tick';
  if (/RenderTarget|FrameBuffer|Framebuffer|GL_FRAMEBUFFER|IRenderType|ItemInHandRenderer|EntityRenderer|Gui(?:Inventory)?\.|shader|pipeline|OpenGL|Vulkan|render|screen|glfw|GLFW|GUI/i.test(raw)) return 'render';
  if (/tick|Tick|chunk|Chunk|Entity|entity|world tick|server tick loop/i.test(raw)) return 'world-tick';
  if (/Missing or unsupported|Failure message|Mod ID|Mixin|entrypoint|ModLoading|mod loading|Forge|Fabric|NeoForge|loader|Frame|Mod File/i.test(raw)) return 'mod-loading';
  if (/BindException|ConnectException|Socket|HTTP|PKIX|SSL|401|Realms|auth/i.test(raw)) return 'network';
  if (/Loading Minecraft|ModLauncher|Setting user|Environment:/i.test(raw)) return 'startup';
  if (/Parsing error loading recipe|JsonSyntax|MalformedJson|Config|config/i.test(raw)) return 'data';
  return scene && scene.mcVersion ? 'runtime' : 'unknown';
}

function nodeSeverity(raw) {
  // 渲染器配置键名中的 ignoreError 不是错误事件；设置项只描述运行参数。
  if (/^\[MobileGlues\] Setting:/i.test(raw)) return 'info';
  if (/Native registration unable to find class/i.test(raw)) return 'error';
  if (/no main manifest attribute|Error:\s*Invalid or corrupt jarfile/i.test(raw)) return 'error';
  if (/glGetError\(\) always return GL_NOERROR|multidrawMode\/multidrawDisableBackends are no longer used/i.test(raw)) return 'info';
  if (/FATAL|A fatal error has been detected|SIGSEGV|SIGABRT|SIGILL|SIGBUS|EXCEPTION_ACCESS_VIOLATION|OutOfMemoryError|fatal signal|Game crashed|^#\s*[A-Z]\s+\[/i.test(raw)) return 'fatal';
  // INFO 行里的 GL_NOERROR、displayError、异常类名探测等不是错误事件。
  if (/\/INFO\]|\/DEBUG\]/i.test(raw) && !/\/ERROR\]|\[ERROR\]/i.test(raw)
      && !/(?:Exception|Error):\s|Caused by:\s*[\w.$]*(?:Exception|Error)\b/i.test(raw)) return 'info';
  if (/\/ERROR\]|\[ERROR\]|\bERROR\b|\b[\w.$]*(?:Exception|Error|Throwable)\b|Failed|failed|Crash report saved/i.test(raw)) return 'error';
  if (/\/WARN\]|\bWARN\b/i.test(raw)) return 'warn';
  return 'info';
}

function nodeActor(raw) {
  let m = raw.match(/TRANSFORMER\/([\w.-]+)@/i);
  if (m) return m[1];
  m = raw.match(/\[([^\]\s!]+)\.jar/i);
  if (m) return m[1].split(/[\\/]/).pop().replace(/\.jar$/i, '').replace(/[-_+]v?\d[\w.+-]*$/i, '');
  m = raw.match(/\bfrom mod ([\w.-]+)/i) || raw.match(/Mod ID:\s*'([\w.-]+)'/i) || raw.match(/模组 '[^']+' \(([\w.-]+)\)/) || raw.match(/\bMod ([\w.-]+) (?:requires|is incompatible|only supports)/i);
  return m ? m[1] : '';
}

function nodeException(raw) {
  const m = raw.match(/\b((?:[a-z_$][\w$]*\.)*[A-Z][\w$]*(?:Exception|Error|Throwable))\b/);
  if (!m) return { exception: '', exceptionMessage: '' };
  const full = m[1];
  const simple = full.split('.').pop();
  const tail = raw.slice(m.index + full.length).replace(/^:\s*/, '').trim();
  return { exception: simple, fullException: full, exceptionMessage: tail.slice(0, 180) };
}

function noiseRole(raw) {
  const line = String(raw || '');
  // Throwable 自己打印的“Caused by”仍是真实异常标题；只有它输出的 at/... 栈帧是重复噪声。
  if (/\[java\.lang\.Throwable:print(?:Enclosed)?StackTrace:\d+\]/i.test(line)
    && !/(?:Exception|Error|Throwable)\b\s*:|^\s*Caused by:/i.test(line)) return 'noise';
  return /THIS IS NOT A ERROR|CrashAssistantApp|This won't cause any issues to the main game process|For more details see the full crash report file|Crashed! The full crash report has been saved|Preparing crash report|FMLSecurityManager\$ExitTrappedException|^\s*Thread Dump:|Update Check[^\n]*Failed|Failed to get update info|Failed to process update information|Using cached version or offline fallback|Reference map .* could not be read|Error loading class:|@Mixin target .* was not found|OSHI|Realms.*Status:\s*401|^\s*A detailed walkthrough of the error|^\s*Recovery reason:|^\s*Entity's (?:Vehicle|Rider):|\broot cause:\s*java\.lang\./i.test(line);
}

// 游戏进入崩溃保存流程后，配置/模组清单可能尚未就绪。此时打印的配置初始化 NPE
// 及其启动器包装链是保存失败的次生结果，不能取代先前的真实故障。
function isCrashSaveNpe(raw, lineNo, sourceLines) {
  return /NullPointerException/.test(String(raw || ''))
    && /waitForSaveOnCrash/.test(sourceLines.slice(Math.max(0, lineNo - 101), lineNo + 100).join('\n'));
}

/** 构造证据节点、因果边与主证据链。 */
export function buildEvidenceChain(text, opts = {}) {
  const raw = String(text == null ? '' : text);
  const sourceLines = splitLogLines(raw);
  const seg = opts.sessions || segmentSessions(raw);
  const diag = opts.diagnosticSession || selectDiagnosticSession(seg);
  const diagnosticKey = diag?.id || '';
  const multiSession = (seg.sessions || []).length > 1;
  const scopedText = multiSession && diagnosticKey ? scopeTextToSession(raw, seg, diagnosticKey) : raw;
  const scopedLines = splitLogLines(scopedText);
  const scene = opts.scene || extractScene(scopedText);
  const candidates = opts.nodes
    ? opts.nodes.slice()
    : collectCandidateNodes(raw, opts.limit || 100, { sessions: seg, diagnosticSession: diag });
  const nodes = candidates.map((c, i) => {
    const id = `e${i + 1}`;
    const kind = c.hsErrNativeFrame ? 'native-crash' : nodeKind(c.raw);
    const ex = nodeException(c.raw);
    const previous = sourceLines[(c.lineNo || 1) - 2] || '';
    const launcherSummary = /\[java\.lang\.Throwable:print(?:Enclosed)?StackTrace:\d+\]/i.test(c.raw)
      && /\broot cause:\s*java\.lang\./i.test(previous);
    const meta = sessionMetaForLine(seg, c.lineNo || 1) || {};
    return {
      id,
      lineNo: c.lineNo || 0,
      raw: c.raw,
      kind,
      stage: c.hsErrNativeFrame ? 'native' : nodeStage(c.raw, scene),
      severity: c.hsErrNativeFrame ? 'fatal' : nodeSeverity(c.raw) === 'error' && /Suppressed ZIP exception loading PNG/i.test(c.raw)
        && /Exception when loading[^\n]*using material colour/i.test(sourceLines[c.lineNo] || '') ? 'warn' : nodeSeverity(c.raw),
      actor: nodeActor(c.raw),
      exception: ex.exception,
      fullException: ex.fullException || '',
      exceptionMessage: ex.exceptionMessage || '',
      isCausedBy: /^\s*Caused by:/i.test(c.raw) || /^\[[^\]]*\]:\s*Caused by:/i.test(c.raw) || /\[java\.lang\.Throwable:print(?:Enclosed)?StackTrace:\d+\]:\s*Caused by:/i.test(c.raw),
      isSuppressed: /^\s*Suppressed:/i.test(c.raw),
      causeDepth: 0,
      parentId: '',
      sessionKey: meta.sessionKey || '',
      sessionId: meta.sessionId ?? null,
      sessionStatus: meta.sessionStatus || 'unknown',
      sessionCandidates: meta.sessionCandidates || [],
      sourceFile: meta.sourceFile || '',
      role: launcherSummary ? 'noise' : noiseRole(c.raw) || (isCrashSaveNpe(c.raw, c.lineNo, sourceLines)
        || (/NullPointerException/.test(c.raw)
          && /CrashReport\.addCategory|handler\$[\da-z]+\$bettercrashes\$|afterPopulateEnvironment/.test(splitLogLines(raw).slice((c.lineNo || 1) - 1, (c.lineNo || 1) + 100).join('\n')))) ? 'noise' : 'evidence',
    };
  });
  let edges = [];
  const ordered = nodes.slice().sort((a, b) => a.lineNo - b.lineNo);
  const blocks = extractEvidenceBlocks(raw, { sessions: seg });
  for (const block of blocks) {
    const memberSet = new Set(block.members);
    block.memberNodeIds = ordered
      .filter((n) => memberSet.has(n.lineNo) && (!block.sessionKey || !n.sessionKey || n.sessionKey === block.sessionKey))
      .map((n) => n.id);
    for (const node of ordered) {
      if (!block.memberNodeIds.includes(node.id)) continue;
      if (!Array.isArray(node.blockIds)) node.blockIds = [];
      if (!node.blockIds.includes(block.blockId)) node.blockIds.push(block.blockId);
    }
  }
  const crashLine = scene.crashHeaderLine || 0;
  const loaderReportLine = scopedLines.findIndex((line) => /^---- (?:Quilt|Fabric) Loader: Failed to load ----/i.test(line)) + 1;
  // 因果链：Caused by 串起外层异常 -> 内层根因。
  // 异常关联优先使用线程上下文：线程标识明确且不一致时禁止跨线程关联；
  // 线程标识缺失时只在「当前区段只有一条未闭合异常链」时才凭位置关联，
  // 否则保留未关联状态（parentId 为空、causeDepth 0），不强行编造因果关系。
  const threadOf = (rawLine) => {
    const line = String(rawLine || '');
    const tg = line.match(/ThreadGroup:uncaughtException:(\d+)/);
    if (tg) return `#${tg[1]}`;
    const named = line.match(/^Exception in thread "([^"]+)"/i);
    if (named) return named[1];
    const prefixed = line.match(/^\[[^\]]*\]\s*\[([^\]/]+)\/(?:INFO|WARN|ERROR|FATAL|DEBUG)\]/i)
      || line.match(/\[([^\]/]+)\/(?:INFO|WARN|ERROR|FATAL|DEBUG)\]\s*:/i);
    return prefixed ? prefixed[1].trim() : '';
  };
  let lastException = null;
  const lastByThread = new Map();
  let openHeaders = 0; // 自上次成功关联或场景边界以来未闭合的异常头数量；>=2 说明异常输出已交错
  const sessionStarts = (seg.sessions || []).slice(1).map((s) => s.startLine);
  const sceneBounds = Array.from(new Set([crashLine, loaderReportLine, scene.hasHsErr ? scene.fatalLine : 0, ...sessionStarts]
    .filter((n) => n > 0))).sort((a, b) => a - b);
  let sceneCrossed = 0;
  for (const node of ordered) {
    // 最终报告是独立异常树，不能继承控制台里上一份同名异常的 Caused by 深度；
    // 跨 session 时同样清空异常链上下文。
    while (sceneCrossed < sceneBounds.length && node.lineNo > sceneBounds[sceneCrossed]) {
      sceneCrossed += 1;
      lastException = null;
      lastByThread.clear();
      openHeaders = 0;
    }
    if (node.kind !== 'exception' && !node.isCausedBy) continue;
    const thread = threadOf(node.raw);
    if (node.isCausedBy) {
      let parent = null;
      if (thread && lastByThread.has(thread)) {
        // 同一线程内的输出是顺序的，可以放心串联
        parent = lastByThread.get(thread);
      } else if (!thread && lastException && openHeaders <= 1) {
        // 无线程标识：只有一条未闭合异常链时才凭位置关联
        parent = lastException;
      }
      if (parent && parent.sessionKey === node.sessionKey && Math.abs(node.lineNo - parent.lineNo) <= 800) {
        node.parentId = parent.id;
        node.causeDepth = (parent.causeDepth || 0) + 1;
        edges.push({
          from: parent.id,
          to: node.id,
          relation: 'caused_by',
          basis: 'java-caused-by',
          sourceLines: [parent.lineNo, node.lineNo],
          sessionKey: node.sessionKey,
          sessionId: node.sessionId,
          confidence: 0.95,
        });
        if (!thread) openHeaders = 0;
      } else {
        // 归属无法确定：不建立因果边，保留未知状态
        node.causeDepth = 0;
      }
    } else if (node.role !== 'noise' && !node.isSuppressed) {
      openHeaders += 1;
    }
    if (thread) lastByThread.set(thread, node);
    lastException = node;
  }
  // Suppressed 是主异常的附属记录：只按明确 Suppressed 行建立 suppressed_by 关系，
  // 不把附属异常塞进 Caused by 深度链。
  for (const node of ordered) {
    if (!node.isSuppressed) continue;
    const primary = ordered.filter((n) => n.lineNo < node.lineNo && n.sessionKey === node.sessionKey
      && !n.isSuppressed && n.role !== 'noise' && n.kind === 'exception' && !/^\s*at\s+/.test(n.raw)).pop();
    if (primary && Math.abs(node.lineNo - primary.lineNo) <= 400) {
      edges.push({
        from: node.id,
        to: primary.id,
        relation: 'suppressed_by',
        basis: 'java-suppressed',
        sourceLines: [node.lineNo, primary.lineNo],
        sessionKey: node.sessionKey,
        sessionId: node.sessionId,
        confidence: 0.9,
      });
    }
  }
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const suppressedSubtree = new Set(nodes.filter((node) => isSuppressedSubtree(node, byId)).map((node) => node.id));
  for (const node of ordered) {
    if (!isCrashSaveNpe(node.raw, node.lineNo, sourceLines)) continue;
    let parent = byId.get(node.parentId);
    while (parent && Math.abs(parent.lineNo - node.lineNo) <= 100) {
      if (!/\[java\.lang\.Throwable:print(?:Enclosed)?StackTrace:\d+\]/i.test(parent.raw)) break;
      parent.role = 'noise';
      parent = byId.get(parent.parentId);
    }
  }
  // 崩溃报告/描述 -> 首个错误节点；退出码 -> 前一个致命节点
  const originalLines = sourceLines;
  if (crashLine || loaderReportLine) {
    const reportLine = crashLine || loaderReportLine;
    const reportKey = sessionMetaForLine(seg, reportLine)?.sessionKey || '';
    const firstReport = ordered.find((n) => n.lineNo > reportLine && n.lineNo <= reportLine + 180
      && n.role !== 'noise' && (!reportKey || !n.sessionKey || n.sessionKey === reportKey));
    if (firstReport) {
      firstReport.role = firstReport.role === 'evidence' ? 'primary' : firstReport.role;
      edges.push({
        from: `crash-report@${reportLine}`,
        to: firstReport.id,
        relation: 'reports',
        basis: 'crash-report-contains',
        sourceLines: [reportLine, firstReport.lineNo],
        sessionKey: firstReport.sessionKey,
        sessionId: firstReport.sessionId,
        confidence: 0.9,
      });
    }
  }
  for (const node of ordered) {
    if (node.kind !== 'exit') continue;
    const prev = ordered.filter((n) => n.lineNo < node.lineNo && n.sessionKey === node.sessionKey
      && n.role !== 'noise' && n.severity !== 'info').pop();
    if (prev) {
      node.role = 'result';
      edges.push({
        from: prev.id,
        to: node.id,
        relation: 'triggers',
        basis: 'process-exit',
        sourceLines: [prev.lineNo, node.lineNo],
        sessionKey: node.sessionKey,
        sessionId: node.sessionId,
        confidence: 0.85,
      });
      edges.push({
        from: node.id,
        to: prev.id,
        relation: 'consequent_of',
        basis: 'process-exit',
        sourceLines: [node.lineNo, prev.lineNo],
        sessionKey: node.sessionKey,
        sessionId: node.sessionId,
        confidence: 0.85,
      });
    }
  }
  addBlockCorrelations(edges, nodes, blocks, byId);
  edges = sanitizeRelations(edges, nodes, seg);
  // 选出证据链的候选主节点：优先最新崩溃报告内最深 Caused by / 致命节点
  const kindWeight = {
    'native-crash': 10, 'mixin': 9, 'dependency': 9, 'mod-loading': 9, 'shader': 8,
    'native': 8, 'exception': 7, 'config': 6, 'error': 5, 'network': 4,
    'evidence': 2, 'stacktrace': 1, 'description': 1, 'exit': 0,
  };
  const sevWeight = { fatal: 6, error: 4, warn: 1, info: 0 };
  // 默认只比较诊断会话内的证据；其他会话节点仍保留在 chain.nodes 作为历史。
  let pool = ordered.filter((n) => n.role !== 'noise' && n.role !== 'result'
    && (!diagnosticKey || !n.sessionKey || n.sessionKey === diagnosticKey));
  // Suppressed 子树即使嵌套更深，也不能覆盖同一现场里的直接异常。
  const nonSuppressedPool = pool.filter((n) => !n.isSuppressed && !suppressedSubtree.has(n.id));
  if (nonSuppressedPool.some((n) => ['fatal', 'error'].includes(n.severity))) pool = nonSuppressedPool;
  // 最终独立原生报告压过较早的 Java 崩溃报告；Recovery reason 等附录历史失败不参与最终裁决。
  if (scene.hasHsErr && scene.fatalLine) {
    const inFatal = pool.filter((n) => n.lineNo >= scene.fatalLine);
    if (inFatal.length) pool = inFatal;
  } else if (loaderReportLine) {
    const inReport = pool.filter((n) => n.lineNo > loaderReportLine && n.lineNo < loaderReportLine + 180);
    const hasSubstantive = inReport.some((n) => ['fatal', 'error'].includes(n.severity)
      && !['stacktrace', 'evidence'].includes(n.kind));
    if (inReport.length && hasSubstantive) pool = inReport;
  } else if (crashLine) {
    const reportStart = scopedText.indexOf('---- Minecraft Crash Report ----');
    const recovery = reportStart >= 0 ? scopedText.slice(reportStart).match(/Recovery reason/i) : null;
    const endLine = scene.crashEvidenceEndLine || Infinity;
    const inReport = pool.filter((n) => n.lineNo > crashLine && n.lineNo < endLine
      && (!recovery || n.lineNo < crashLine + splitLogLines(scopedText.slice(reportStart, reportStart + recovery.index)).length - 1));
    const hasSubstantive = inReport.some((n) => ['fatal', 'error'].includes(n.severity)
      && !['stacktrace', 'evidence'].includes(n.kind));
    // 报告段里只剩重复栈帧时，不把整个现场缩成 stacktrace；让同会话后面的最终异常参与比较。
    if (inReport.length && hasSubstantive) pool = inReport;
  } else {
    // 实时日志没有最终报告时，以最后一个实质错误块为主；早期背景错误和 INFO 提示不能靠类型权重压过它。
    const substantive = pool.filter((n) => ['fatal', 'error'].includes(n.severity)
      && ['native-crash', 'native', 'mixin', 'dependency', 'mod-loading', 'shader', 'exception', 'config', 'error'].includes(n.kind));
    if (substantive.length) {
      // 实时日志的最终致命异常优先于其后后台任务打印的普通 ERROR；
      // 没有致命异常时才采用最后一个实质错误块。
      const fatal = substantive.filter((n) => n.severity === 'fatal');
      const last = fatal[fatal.length - 1] || substantive[substantive.length - 1];
      pool = substantive.filter((n) => n === last || n.parentId === last.id || last.parentId === n.id);
    }
  }
  const deepest = pool.length ? Math.max(...pool.map((n) => n.causeDepth || 0)) : 0;
  const deepestPool = pool.filter((n) => (n.causeDepth || 0) === deepest);
  // 崩溃报告尾部的 Mixins/System Details 是 INFO 摘要，不能凭类型权重压过同段的真实异常。
  const substantiveRoots = deepestPool.filter((n) => ['fatal', 'error'].includes(n.severity)
    || (scene.hasHsErr && /Problematic frame:|^#\s*[A-ZjJvV]\s+(?:\[|0x|\d+\s)/i.test(n.raw)));
  const candidatesRoot = substantiveRoots.length ? substantiveRoots : deepestPool.filter((n) => ['error', 'fatal'].includes(n.severity));
  let primary = null;
  const nativeSectionAt = scopedText.indexOf('Native frames:');
  const nativeSectionLine = nativeSectionAt >= 0 ? splitLogLines(scopedText.slice(0, nativeSectionAt)).length : 0;
  const handlersAt = nativeSectionAt >= 0 ? scopedText.indexOf('\nSignal Handlers:', nativeSectionAt) : -1;
  const nativeEndLine = handlersAt >= 0 ? splitLogLines(scopedText.slice(0, handlersAt)).length : Infinity;
  const firstNativeFrame = scene.hasHsErr && nativeSectionAt >= 0
    ? candidatesRoot.filter((n) => n.lineNo > nativeSectionLine && n.lineNo <= nativeEndLine && HS_ERR_NATIVE_FRAME_RE.test(n.raw))
      .sort((a, b) => a.lineNo - b.lineNo)[0]
    : null;
  for (const n of candidatesRoot) {
    const nativeFrame = scene.hasHsErr && n.id === firstNativeFrame?.id ? 180
      : scene.hasHsErr && /Problematic frame:|^#\s*[A-ZjJvV]\s+(?:\[|0x|\d+\s)/i.test(n.raw) ? 160
      : scene.hasHsErr && /^#\s*(?:SIGSEGV|SIGILL|SIGABRT|SIGBUS)\s*\(0x|A fatal error has been detected/i.test(n.raw) ? 40
      : scene.hasHsErr && /^siginfo:/i.test(n.raw) ? 10 : 0;
    // CrashReport.addCategory / bettercrashes 附录中的 NPE 是报告生成失败，
    // 不能因为它处在更深 Caused by 而覆盖同一报告里的原始异常。
    const nearby = scopedLines.slice(n.lineNo - 1, n.lineNo + 100).join('\n');
    const secondaryReportNpe = /NullPointerException/.test(n.raw || '')
      && /CrashReport\.addCategory|handler\$[\da-z]+\$bettercrashes\$|afterPopulateEnvironment/.test(nearby);
    const score = (kindWeight[n.kind] || 0) * 10 + (sevWeight[n.severity] || 0) + nativeFrame
      - (secondaryReportNpe || n.isSuppressed || suppressedSubtree.has(n.id) ? 1000 : 0);
    // 同一最终现场的并列错误保持稳定；相同分数时采用更晚的实质证据，
    // 避免 Mixin 的 FAILED/InvalidAccessor 详情被外层包装异常遮住。
    // Suppressed 是主异常的附属记录，不能仅因位置更晚而取代主异常。
    if (!primary || score > primary._score || (score === primary._score && !nativeFrame && !n.isSuppressed && !suppressedSubtree.has(n.id) && n.lineNo > primary.lineNo)) primary = { ...n, _score: score };
  }
  // 明确因果关系优先于类型/严重度权重：沿 caused_by 追到真正底层原因，
  // consequent_of 指向的结果节点不能自动当根因。
  if (primary) {
    const realPrimary = byId.get(primary.id) || primary;
    // 跟随因果只能落在当前最终现场 pool 内，不能让 Recovery reason 等附录历史节点复活。
    const allowedRoots = new Set(pool.map((n) => n.id));
    const causalLeaf = resolveCausalLeaf(realPrimary, edges, byId, allowedRoots);
    if (causalLeaf && causalLeaf.id !== primary.id && !causalLeaf.isSuppressed && !suppressedSubtree.has(causalLeaf.id)) {
      primary = { ...causalLeaf, _score: primary._score };
    }
    const consequence = edges.find((edge) => edge.from === primary.id && edge.relation === 'consequent_of');
    if (consequence) {
      const target = byId.get(consequence.to);
      if (target && !target.isSuppressed && !suppressedSubtree.has(target.id) && target.role !== 'noise') {
        primary = { ...target, _score: primary._score };
      }
    }
  }
  // 无消息 NPE 若只是具体加载/缺类异常的最外层包装，回选有类名的祖先；
  // 独立出现的无消息 NPE 仍保留为最终现场，不做全局降权。
  if (primary && primary.exception === 'NullPointerException' && !String(primary.exceptionMessage || '').trim()) {
    let parent = byId.get(primary.parentId);
    while (parent && Math.abs(parent.lineNo - primary.lineNo) <= 800) {
      if (/^(?:ClassNotFoundException|NoClassDefFoundError|LoaderException)$/.test(parent.exception || '')) {
        primary = { ...parent, _score: primary._score };
        break;
      }
      parent = byId.get(parent.parentId);
    }
  }
  // 加载器错误界面自身渲染失败时，界面 NPE 是次生崩溃；保留此前已点名的
  // 语言提供器/加载阻塞作为主因，而不是把 LoadingErrorScreen 当成新根因。
  if (primary?.exception === 'NullPointerException'
    && /LoadingErrorScreen/.test(scopedLines.slice(primary.lineNo - 1, primary.lineNo + 100).join('\n'))) {
    const loadFailure = ordered.filter((n) => n.lineNo < primary.lineNo && n.lineNo >= primary.lineNo - 250
      && n.sessionKey === primary.sessionKey
      && /needs language provider|Missing language\s+\S+\s+version/i.test(n.raw || '')).pop();
    if (loadFailure) primary = { ...loadFailure, severity: 'error', role: 'primary', _score: primary._score };
  }
  // 最终报告有时只写“某组原生库未加载”，真正因果是紧邻其前的 dlopen/JNI 失败。
  // 仅在这种明确原生因果措辞下回选，避免用任意早期 native 覆盖最终异常。
  if (primary && crashLine && !scene.hasHsErr && /(?:native|shared|JNI|\w+) libraries are not loaded/i.test(primary.raw || '')) {
    const nativeCause = ordered.filter((n) => !n.isSuppressed && n.role !== 'noise'
      && n.sessionKey === primary.sessionKey
      && ['native', 'exception'].includes(n.kind) && /UnsatisfiedLinkError|dlopen failed|Failed to load library/i.test(n.raw || '')
      && n.lineNo < primary.lineNo && n.lineNo >= primary.lineNo - 250).pop();
    if (nativeCause) primary = { ...nativeCause, _score: primary._score };
  }
  if (primary) {
    const real = nodes.find((n) => n.id === primary.id);
    if (real) {
      real.role = real.role === 'evidence' ? 'primary' : real.role;
      if (/needs language provider|Missing language\s+\S+\s+version/i.test(real.raw || '')) real.severity = 'error';
      // 根因必须逐字回溯原文（包括缩进）；展示层仍可自行 trim。
      const source = originalLines[real.lineNo - 1];
      if (source != null) real.raw = source.replace(/\uFFFD/g, '（乱码）');
    }
  }
  // 输出给前端的摘要链：只保留诊断会话内的关键节点，避免把 100 条候选全部塞进状态
  const keyNodes = ordered
    .filter((n) => n.role !== 'noise' && (!diagnosticKey || !n.sessionKey || n.sessionKey === diagnosticKey))
    .sort((a, b) => {
      const wa = (kindWeight[a.kind] || 0) * 10 + (sevWeight[a.severity] || 0) + (a.causeDepth || 0) * 6;
      const wb = (kindWeight[b.kind] || 0) * 10 + (sevWeight[b.severity] || 0) + (b.causeDepth || 0) * 6;
      return wb - wa || a.lineNo - b.lineNo;
    })
    .slice(0, 12)
    .sort((a, b) => a.lineNo - b.lineNo);
  const rootNode = !opts.diagnosticSession && (seg.ambiguities || []).length
    ? null : primary ? nodes.find((n) => n.id === primary.id) || null : null;
  // 无法用明确因果边互相归因的多个候选都保留下来，不把单个最高分包装成唯一结论。
  const rootCandidatePool = (candidatesRoot.length ? candidatesRoot : pool).filter((n) => ['fatal', 'error'].includes(n.severity)
    && n.role !== 'result' && !suppressedSubtree.has(n.id));
  const rootCandidates = collectRootCandidates(rootCandidatePool, edges, byId);
  if (rootNode && !rootNode.isSuppressed && !suppressedSubtree.has(rootNode.id)
      && !rootCandidates.some((n) => n.id === rootNode.id)) {
    rootCandidates.unshift(rootNode);
  }
  const rootCauseAmbiguous = rootCandidates.length > 1;
  // 最终报告与 hs_err 之外的独立异常树并列保留，不把历史现场强行并入最终因果。
  const related = new Set(rootNode ? [rootNode.id] : []);
  let rootParent = byId.get(rootNode?.parentId);
  while (rootParent) { related.add(rootParent.id); rootParent = byId.get(rootParent.parentId); }
  for (const node of nodes) {
    if (node.parentId === rootNode?.id || node.isSuppressed) related.add(node.id);
  }
  const secondaryGroups = new Map();
  if (rootNode && (scene.hasCrashReport || scene.hasHsErr)) {
    for (const node of ordered) {
      if (!['fatal', 'error'].includes(node.severity) || !node.exception || related.has(node.id)) continue;
      if (node.kind !== 'exception' || /^\s*at\s+/.test(String(node.raw || ''))) continue;
      const inFinal = scene.hasHsErr ? node.lineNo >= scene.fatalLine : node.lineNo > scene.crashHeaderLine && node.lineNo < (scene.crashEvidenceEndLine || Infinity);
      if (inFinal) continue;
      if (!scene.hasHsErr) {
        const nearbyScope = raw.slice(Math.max(0, raw.indexOf(node.raw) - 2500), raw.indexOf(node.raw) + 3500);
        if (!/Failed to create mod instance|ModLoadingException/i.test(nearbyScope)) continue;
      }
      const key = `${node.exception}:${node.exceptionMessage || ''}`.replace(/\s+/g, ' ');
      const previous = secondaryGroups.get(key);
      if (!previous || node.causeDepth > previous.causeDepth || (node.causeDepth === previous.causeDepth && node.lineNo > previous.lineNo)) secondaryGroups.set(key, node);
    }
  }
  const secondaryIssues = Array.from(secondaryGroups.values())
    .sort((a, b) => b.causeDepth - a.causeDepth || b.lineNo - a.lineNo).slice(0, 8)
    .map((node) => ({ ...node, relation: 'cause_unknown' }));
  return {
    version: 'evidence-chain-v1',
    scene,
    nodes,
    edges,
    rootCause: rootNode,
    rootCandidates,
    rootCauseAmbiguous,
    keyNodes,
    secondaryIssues,
    blocks,
    sessions: seg.sessions || [],
    sessionSegmentation: {
      version: seg.version,
      sessionCount: (seg.sessions || []).length,
      multiSession,
      diagnosticSessionId: diagnosticKey,
      diagnosticStatus: diag?.status || 'unknown',
      ambiguities: seg.ambiguities || [],
    },
    sessionAmbiguity: (seg.ambiguities || []).length
      ? { unresolved: true, ambiguities: seg.ambiguities, diagnosticSessionId: diagnosticKey }
      : null,
  };
}

/** 从证据链节点里按模型结果/因果深度选根因节点。 */
export function selectRootCause(chain, nodeScores, topLabel) {
  const nodes = chain.nodes || [];
  // 最终现场与因果深度是规则主权；模型主题只能辅助 warnings，不能把早期背景错误顶成根因。
  if (chain.rootCause && (['fatal', 'error'].includes(chain.rootCause.severity)
    || (chain.scene?.hasHsErr && chain.rootCause.role === 'primary'))) return chain.rootCause;
  // 只能在同一诊断会话内比较；旧会话节点即使还在 chain.nodes 里也不能参与回退选择。
  const diagnosticKey = chain.sessionSegmentation?.diagnosticSessionId || '';
  const active = nodes.filter((n) => n.role !== 'noise' && n.role !== 'result'
    && (!diagnosticKey || !n.sessionKey || n.sessionKey === diagnosticKey)
    && (['error', 'fatal'].includes(n.severity) || (chain.scene?.hasHsErr && n.role === 'primary')));
  if (!active.length) return chain.rootCause || null;
  const scored = active.map((n) => {
    const m = nodeScores && nodeScores.get(n.id);
    const modelProb = m && topLabel && m.id === topLabel ? m.prob : 0;
    const kindWeight = {
      'native-crash': 10, 'mixin': 9, 'dependency': 9, 'mod-loading': 9, 'shader': 8,
      'native': 8, 'exception': 7, 'config': 6, 'error': 5, 'network': 4, 'evidence': 2, 'stacktrace': 1, 'exit': 0,
    }[n.kind] || 0;
    const sev = { fatal: 6, error: 4, warn: 1, info: 0 }[n.severity] || 0;
    return {
      node: n,
      score: modelProb * 30 + kindWeight + sev + (n.causeDepth || 0) * 4 + (n.role === 'primary' ? 5 : 0),
    };
  }).sort((a, b) => b.score - a.score);
  if (!scored.length) return chain.rootCause || null;
  return scored[0].node;
}
