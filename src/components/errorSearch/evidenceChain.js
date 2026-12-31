/**
 * 证据链构造层：
 * 把整份日志先还原成「现场（scene）+ 证据节点（nodes）+ 因果关系（edges）」，
 * 再交给小模型按证据节点打分与抽取根因，避免模型只做整段文本词袋匹配。
 *
 * 纯函数、无依赖、移动端可运行。
 */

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
const KEY_RE = /exception|error|failed|missing|caused by|unsupported|incompatible|mismatched|could not|unable to|refused|no such|not found|invalid|corrupt|requires|crash|fatal|denied|timeout|mixin|mod id|exit(?:ed)? with code|exit code|openjdk exited|sigsegv|sigabrt|fatal signal|siginfo:|manually triggered|description:\s*ticking|server tick loop|chunk nbt|mod list/i;
// 资源包模型/语言文件的 JSON 警告只是跳过单个文件，不影响启动；
// 这一整块（包括 Caused by / 栈帧）都不应该进入模型候选，否则会把配置加载错误顶到第一。
const BENIGN_JSON_START_RE = /Failed to load (?:model|blockstate|item model)|Skipped language file|Ignoring invalid|Generated(?:Client)?ResourcePack[^\n]*(?:JsonSyntaxException|MalformedJsonException)|Failed to (?:parse|load) (?:entity custom name|block ?entity data)|Failed to load (?:config|settings)[^\n]*using (?:the )?defaults?|Unable to parse metadata from|Invalid sounds\.json|Invalid [^\n]{0,60} in resource ?pack/i;
const BENIGN_JSON_CONT_RE = /Failed to load (?:model|blockstate|item model)|Skipped language file|Ignoring invalid|Generated(?:Client)?ResourcePack|java\.lang\.Throwable:printStackTrace|^\s*at\s+|\bCaused by: com\.google|^com\.google\.gson|^See https:\/\/github\.com\/google\/gson|^\s*\.\.\. \d+ more|^me\.shedaniel\.|^Caused by: com\.google\.gson/i;
// Mixin 注入帧（handler$<hash>$<mod>$<method>）是渲染 NPE 归属模组的直接证据
const HANDLER_FRAME_RE = /\.handler\$[0-9a-z]+\$[\w-]+\$[\w$]+\(/i;
// 模组更新检查/公告拉取失败只是连不上网，通常在 WARN 后打一整段 SSL 栈，不能压过真正的崩溃
const UPDATE_CHECK_START_RE = /Update Check[^\n]*Failed to get update info|Failed to get update info|Failed to check for updates?|Update check failed/i;
const UPDATE_CHECK_CONT_RE = /^javax\.net\.ssl\.|^Caused by:\s*(?:sun\.security\.|javax\.net\.ssl\.|java\.net\.)|^sun\.security\.|^java\.base\/|^\s*at\s+|^\s*\.\.\. \d+ more/i;

function candidateRank(l) {
  if (/^caused by:/i.test(l)) return 0;
  if (/^[\w.$]*(?:exception|error)\b/i.test(l)) return 1;
  if (/dlopen failed|unsatisfiedlinkerror|missing or unsupported|which is missing|expected range|mod id|fatal error has been detected|sigsegv|sigabrt|siginfo:|manually triggered|description:\s*ticking|mismatched mod list|chunk nbt read error|handler\$[0-9a-z]+\$/i.test(l)) return 1;
  if (/\/ERROR\]|\[error\]/i.test(l)) return 2;
  return 3;
}

/** 收集带行号的候选证据节点；返回顺序与旧版 extractCandidates 保持一致。 */
export function collectCandidateNodes(text, limit = 100) {
  const seen = new Set();
  const out = [];
  let benignJsonBlock = false;
  let updateCheckBlock = false;
  const lines = String(text == null ? '' : text).split(/\r?\n/);
  for (let idx = 0; idx < lines.length; idx += 1) {
    const raw = lines[idx];
    const line = raw.trim();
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
    if (line.length < 12 || line.length > 800) continue;
    const forceKeep = /manually triggered|description:\s*ticking (?:block )?entity/i.test(line) || HANDLER_FRAME_RE.test(line);
    if ((NOISE_RE.test(line) && !forceKeep) || LOAD_RE.test(line) || REFMAP_RE.test(line) || CACHE_FALLBACK_RE.test(line) || OPTIONAL_MIXIN_CLASS_RE.test(line) || !(KEY_RE.test(line) || forceKeep)) continue;
    // 纯 INFO/DEBUG 行（如 Mixin 版本、mod 列表）不算错误证据
    if (/\/INFO\]|\/DEBUG\]|subsystem version|^\\-- /i.test(line) &&
        !/exception|error|caused by|failed/i.test(line) && !HANDLER_FRAME_RE.test(line)) continue;
    const k = line.toLowerCase();
    if (seen.has(k)) continue;
    seen.add(k);
    out.push({ raw: line, lineNo: idx + 1, rank: candidateRank(line) });
  }
  out.sort((a, b) => a.rank - b.rank);
  return out.slice(0, limit);
}

/** 兼容旧 API：返回候选错误行文本。 */
export function extractCandidates(text, limit = 100) {
  return collectCandidateNodes(text, limit).map((n) => n.raw);
}

function pickMatch(text, re, group = 1) {
  const m = String(text || '').match(re);
  return m ? String(m[group] || '').trim() : '';
}

/** 从日志还原运行现场：启动器、加载器、版本、渲染器、模组规模、退出码等。 */
export function extractScene(text) {
  const raw = String(text == null ? '' : text);
  const loaderFull = raw.match(/Loading Minecraft\s+([\w.+-]+)\s+with\s+(Fabric(?: Loader)?|Quilt Loader|NeoForge|Forge)\s*([\w.+-]*)/i);
  const jvmLine = raw.match(/ModLauncher[^\n]*starting:\s*java version\s+([^\s;]+)/i);
  const javaLine = raw.match(/(?:Java Version|JRE version):\s*([^\n,]+)/i) || raw.match(/java version "([^"]+)"/i);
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
  const crashHeader = raw.match(/---- Minecraft Crash Report ----/);
  const fatalMarker = raw.match(/#\s*A fatal error has been detected|#\s*(?:SIGSEGV|SIGILL|SIGABRT|SIGBUS)\s*\(0x|Problematic frame:/i);
  const crashHeaderLine = crashHeader ? raw.slice(0, crashHeader.index).split(/\r?\n/).length : 0;
  const fatalIdx = fatalMarker ? fatalMarker.index : -1;
  const fatalLine = fatalIdx >= 0 ? raw.slice(0, fatalIdx).split(/\r?\n/).length : 0;
  return {
    launcher,
    loader: loaderFull ? loaderFull[2].replace(/ Loader/i, '') : '',
    mcVersion: loaderFull ? loaderFull[1] : pickMatch(raw, /--fml\.mcVersion,\s*([\w.+-]+)/i) || pickMatch(raw, /Minecraft Version:\s*([\w.+-]+)/i),
    loaderVersion: loaderFull ? (loaderFull[3] || '') : pickMatch(raw, /(?:Fabric Loader|Quilt Loader|NeoForge|Forge)\s+([\w.+-]+)/i),
    javaVersion: (jvmLine && jvmLine[1]) || (javaLine && javaLine[1] ? javaLine[1].trim() : ''),
    renderer,
    device,
    modCount,
    mods,
    exitCode,
    hasCrashReport: Boolean(crashHeader),
    hasHsErr: Boolean(fatalMarker) || /hs_err_pid/i.test(raw),
    isServer: /Dedicated Server|Server thread\/INFO|Starting minecraft server/i.test(raw),
    crashHeaderLine,
    fatalLine,
    launched: /logged in with entity id|加入了游戏|joined server/i.test(raw),
    normalShutdown: /Stopping!|Process exited with status:\s*exit (?:status|code):\s*0\b/i.test(raw),
  };
}

function nodeKind(raw) {
  if (/Problematic frame|SIGSEGV|SIGABRT|SIGILL|SIGBUS|A fatal error has been detected|EXCEPTION_ACCESS_VIOLATION|hs_err/i.test(raw)) return 'native-crash';
  if (/Mixin|InvalidInjection|InvalidAccessor|Critical injection failure|ClassMetadataNotFound/i.test(raw)) return 'mixin';
  if (/Missing or unsupported mandatory dependencies|Failure message:\s*Mod|HARD_DEP|which is missing|not installed|Mod ID:|currently,?\s+[\w.-]+\s+is/i.test(raw)) return 'dependency';
  if (/Failed to create mod instance|Mod loading|ModLoading|InvalidModFileException|early loading|Entrypoint|Could not execute entrypoint/i.test(raw)) return 'mod-loading';
  if (/Failed to load required shader|Couldn't compile .*shader|Failed to compile shader|shaderpack|Failed to find or load pipeline|GL_FRAMEBUFFER|GL error|OpenGL|Vulkan|renderpearl|GLFW/i.test(raw)) return 'shader';
  if (/UnsatisfiedLinkError|dlopen failed|library "[^"]+" not found|missing compatible architecture|lib\w+\.(?:so|dll|dylib)/i.test(raw)) return 'native';
  if (/Parsing error loading recipe|MalformedJson|JsonSyntaxException|JsonParseException|ConfigLoadingException|Failed to load FML config|config file/i.test(raw)) return 'config';
  if (/BindException|ConnectException|Socket|HTTP|PKIX|SSL|401|Realms|auth/i.test(raw)) return 'network';
  if (/exit(?:ed)? with code|exit code/i.test(raw)) return 'exit';
  if (/^Caused by:/i.test(raw) || /\b[A-Z][\w$]*(?:Exception|Error|Throwable)\b/.test(raw)) return 'exception';
  if (/Description:/i.test(raw)) return 'description';
  if (/\/ERROR\]|\[ERROR\]|\bFATAL\b/i.test(raw)) return 'error';
  return 'evidence';
}

function nodeStage(raw, scene) {
  if (/Problematic frame|SIGSEGV|SIGABRT|SIGILL|SIGBUS|hs_err|EXCEPTION_ACCESS_VIOLATION/i.test(raw)) return 'native';
  if (/tick|Tick|chunk|Chunk|Entity|entity|world tick|server tick loop/i.test(raw)) return 'world-tick';
  if (/shader|pipeline|OpenGL|Vulkan|render|Render|screen|Screen|glfw|GLFW|GUI|gui/i.test(raw)) return 'render';
  if (/Missing or unsupported|Failure message|Mod ID|Mixin|entrypoint|ModLoading|mod loading|Forge|Fabric|NeoForge|loader|Frame|Mod File/i.test(raw)) return 'mod-loading';
  if (/BindException|ConnectException|Socket|HTTP|PKIX|SSL|401|Realms|auth/i.test(raw)) return 'network';
  if (/Loading Minecraft|ModLauncher|Setting user|Environment:/i.test(raw)) return 'startup';
  if (/Parsing error loading recipe|JsonSyntax|MalformedJson|Config|config/i.test(raw)) return 'data';
  return scene && scene.mcVersion ? 'runtime' : 'unknown';
}

function nodeSeverity(raw) {
  if (/FATAL|A fatal error has been detected|SIGSEGV|SIGABRT|SIGILL|SIGBUS|EXCEPTION_ACCESS_VIOLATION|OutOfMemoryError|fatal signal|Game crashed/i.test(raw)) return 'fatal';
  if (/\/ERROR\]|\[ERROR\]|\bERROR\b|Exception|Error|Failed|failed|Crash report saved/i.test(raw)) return 'error';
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
  return /Update Check[^\n]*Failed|Failed to get update info|Failed to process update information|Using cached version or offline fallback|Reference map .* could not be read|Error loading class:|@Mixin target .* was not found|OSHI|Realms.*Status:\s*401|InvalidCredentialsException:\s*Status:\s*401/i.test(raw);
}

/** 构造证据节点、因果边与主证据链。 */
export function buildEvidenceChain(text, opts = {}) {
  const raw = String(text == null ? '' : text);
  const scene = opts.scene || extractScene(raw);
  const candidates = opts.nodes ? opts.nodes.slice() : collectCandidateNodes(raw, opts.limit || 100);
  const nodes = candidates.map((c, i) => {
    const id = `e${i + 1}`;
    const kind = nodeKind(c.raw);
    const ex = nodeException(c.raw);
    return {
      id,
      lineNo: c.lineNo || 0,
      raw: c.raw,
      kind,
      stage: nodeStage(c.raw, scene),
      severity: nodeSeverity(c.raw),
      actor: nodeActor(c.raw),
      exception: ex.exception,
      fullException: ex.fullException || '',
      exceptionMessage: ex.exceptionMessage || '',
      isCausedBy: /^\s*Caused by:/i.test(c.raw),
      causeDepth: 0,
      parentId: '',
      role: noiseRole(c.raw) ? 'noise' : 'evidence',
    };
  });
  const edges = [];
  const ordered = nodes.slice().sort((a, b) => a.lineNo - b.lineNo);
  // 因果链：Caused by 串起外层异常 -> 内层根因
  let lastException = null;
  for (const node of ordered) {
    if (node.kind !== 'exception' && !node.isCausedBy) continue;
    if (node.isCausedBy && lastException && Math.abs(node.lineNo - lastException.lineNo) <= 800) {
      node.parentId = lastException.id;
      node.causeDepth = (lastException.causeDepth || 0) + 1;
      edges.push({ from: lastException.id, to: node.id, relation: 'caused_by' });
    } else {
      node.causeDepth = 0;
    }
    lastException = node;
  }
  // 崩溃报告/描述 -> 首个错误节点；退出码 -> 前一个致命节点
  const crashLine = scene.crashHeaderLine || 0;
  if (crashLine) {
    const firstReport = ordered.find((n) => n.lineNo > crashLine && n.lineNo <= crashLine + 180 && n.role !== 'noise');
    if (firstReport) {
      firstReport.role = firstReport.role === 'evidence' ? 'primary' : firstReport.role;
      edges.push({ from: `crash-report@${crashLine}`, to: firstReport.id, relation: 'reports' });
    }
  }
  for (const node of ordered) {
    if (node.kind !== 'exit') continue;
    const prev = ordered.filter((n) => n.lineNo < node.lineNo && n.role !== 'noise' && n.severity !== 'info').pop();
    if (prev) {
      node.role = 'result';
      edges.push({ from: prev.id, to: node.id, relation: 'result_of' });
    }
  }
  // 选出证据链的候选主节点：优先最新崩溃报告内最深 Caused by / 致命节点
  const kindWeight = {
    'native-crash': 10, 'mixin': 9, 'dependency': 9, 'mod-loading': 9, 'shader': 8,
    'native': 8, 'exception': 7, 'config': 6, 'error': 5, 'network': 4,
    'evidence': 2, 'description': 1, 'exit': 0,
  };
  const sevWeight = { fatal: 6, error: 4, warn: 1, info: 0 };
  let pool = ordered.filter((n) => n.role !== 'noise' && n.role !== 'result');
  if (crashLine) {
    const inReport = pool.filter((n) => n.lineNo > crashLine);
    if (inReport.length) pool = inReport;
  }
  const deepest = pool.length ? Math.max(...pool.map((n) => n.causeDepth || 0)) : 0;
  const candidatesRoot = pool.filter((n) => (n.causeDepth || 0) === deepest);
  let primary = null;
  for (const n of candidatesRoot) {
    const score = (kindWeight[n.kind] || 0) * 10 + (sevWeight[n.severity] || 0);
    if (!primary || score >= primary._score) primary = { ...n, _score: score };
  }
  if (primary) {
    const real = nodes.find((n) => n.id === primary.id);
    if (real) real.role = real.role === 'evidence' ? 'primary' : real.role;
  }
  // 输出给前端的摘要链：只保留关键节点，避免把 100 条候选全部塞进状态
  const keyNodes = ordered
    .filter((n) => n.role !== 'noise')
    .sort((a, b) => {
      const wa = (kindWeight[a.kind] || 0) * 10 + (sevWeight[a.severity] || 0) + (a.causeDepth || 0) * 6;
      const wb = (kindWeight[b.kind] || 0) * 10 + (sevWeight[b.severity] || 0) + (b.causeDepth || 0) * 6;
      return wb - wa || a.lineNo - b.lineNo;
    })
    .slice(0, 12)
    .sort((a, b) => a.lineNo - b.lineNo);
  return {
    version: 'evidence-chain-v1',
    scene,
    nodes,
    edges,
    rootCause: primary ? nodes.find((n) => n.id === primary.id) || null : null,
    keyNodes,
  };
}

/** 从证据链节点里按模型结果/因果深度选根因节点。 */
export function selectRootCause(chain, nodeScores, topLabel) {
  const nodes = chain.nodes || [];
  const active = nodes.filter((n) => n.role !== 'noise' && n.role !== 'result');
  const scored = active.map((n) => {
    const m = nodeScores && nodeScores.get(n.id);
    const modelProb = m && topLabel && m.id === topLabel ? m.prob : 0;
    const kindWeight = {
      'native-crash': 10, 'mixin': 9, 'dependency': 9, 'mod-loading': 9, 'shader': 8,
      'native': 8, 'exception': 7, 'config': 6, 'error': 5, 'network': 4, 'evidence': 2, 'exit': 0,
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
