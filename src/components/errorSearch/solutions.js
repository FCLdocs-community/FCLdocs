/**
 * 实体抽取 + 解决方案模板
 * 模型只负责判断故障主题；具体模组名/版本/缺失依赖从日志正则抽取，
 * 步骤由模板生成，避免小模型编造不存在的模组名。
 */

import { extractEvidence, summarizeEvidence } from './evidence.js';
import { applyPriority } from './priority.js';

// 去掉 Fabric semver 末尾的构建分隔符（0.30.3- -> 0.30.3）和多余括号
// 缺失前置去重：同一请求方、同一依赖、同一区间的行只保留一条
export function dedupeDeps(deps) {
  const seen = new Set();
  const out = [];
  for (const d of deps || []) {
    const key = `${d.id}|${d.modId || d.name || ""}|${String(d.range || "").trim()}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(d);
  }
  return out;
}

// 区间展示：中文区间原样展示；方括号/比较符交给 formatRange；无数字的“任意”显示为“任意版本”
function rangeText(r) {
  const s = String(r == null ? "" : r).trim();
  if (!s || s === "*") return "任意版本";
  if (/任意|any/i.test(s) && !/\d/.test(s)) return "任意版本";
  if (/^[[(]/.test(s) || /^(>=|<=|>|<|=)/.test(s)) return formatRange(s);
  return s.length > 80 ? `${s.slice(0, 80)}…` : s;
}

function isNonFatalJsonWarning(text, index) {
  const before = String(text || '').slice(Math.max(0, index - 1800), index);
  return /Skipped language file|Ignoring invalid|Failed to load (?:model|blockstate|item model)|Unable to decode loot conditions|Could not decode GlobalLootModifier|Failed to process update information/i.test(before)
    || (/com\.mojang\.authlib[\s\S]{0,1400}?MinecraftClientException: Failed to read value (?:Bad Gateway|Service Unavailable|Gateway Timeout)/i.test(before)
      && /(?:SSLHandshakeException|HTTP_ERROR|status=5\d\d|Yggdrasil)/i.test(before));
}

// 中文 Fabric 日志里“需要 Minecraft ... 但已经安装了的版本 ... 不对”的行（与缺失前置是两类问题）
export function parseMcVersionMismatch(t) {
  const out = [];
  const re = /模组 '(.+?)' \(([\w.-]+)\)[^\n]{0,80}?需要 'Minecraft' \(minecraft\) 的 ([^\n，。]+?)，但已经安装了的版本 ([\w.+-]+) 不对/g;
  let m;
  while ((m = re.exec(t)) !== null) {
    out.push({ name: m[1], id: m[2], range: m[3].trim(), actual: m[4] });
    if (out.length >= 5) break;
  }
  return out;
}

export function cleanVersion(v) {
  return String(v == null ? "" : v)
    .trim()
    .replace(/^(?:\[|\()\s*/, "")
    .replace(/\s*[\])]$/, "")
    .replace(/-+$/, "")
    .trim();
}

// 把 [1.20.1,1.21) / >=X <Y / X ~ Y 统一成“大于等于…、小于…”
export function formatRange(raw) {
  const s = String(raw == null ? "" : raw).trim();
  if (!s || s === "*") return "";
  if (/任意|any/i.test(s)) return "任意版本";
  const exact = s.match(/^=\s*([\w.+-]+)$/);
  if (exact) return `等于 ${cleanVersion(exact[1])}`;
  const gteOpen = s.match(/^\[\s*([^,)\]]+?)\s*,\s*\)$/);
  if (gteOpen) return `大于等于 ${cleanVersion(gteOpen[1])}`;
  const gtOpen = s.match(/^\(\s*([^,)]+?)\s*,\s*\)$/);
  if (gtOpen) return `大于 ${cleanVersion(gtOpen[1])}`;
  const lteOpen = s.match(/^\(\s*,\s*([^)\]]+?)\s*\]$/);
  if (lteOpen) return `小于等于 ${cleanVersion(lteOpen[1])}`;
  const closed = s.match(/^(\[|\()\s*([^,]+?)\s*,\s*([^)]+?)\s*(\]|\))$/);
  if (closed) {
    const low = closed[1] === "[" ? "大于等于" : "大于";
    const high = closed[4] === "]" ? "小于等于" : "小于";
    return `${low} ${cleanVersion(closed[2])}、${high} ${cleanVersion(closed[3])}`;
  }
  const bare = s.replace(/^\[|\]$/g, "").trim();
  const gte = bare.match(/>=\s*([^\s,<]+)/);
  const lt = bare.match(/<\s*([^\s,>=]+)/);
  if (gte && lt) {
    return `大于等于 ${cleanVersion(gte[1])}、小于 ${cleanVersion(lt[1])}`;
  }
  const range = bare.match(/^(.+?)\s*~\s*(.+)$/);
  if (range) {
    return `大于等于 ${cleanVersion(range[1])}、小于 ${cleanVersion(range[2])}`;
  }
  return cleanVersion(s);
}

function versionNums(v) {
  const m = String(v == null ? "" : v).match(/\d+(?:\.\d+)*/);
  return m ? m[0].split(".").map(Number) : null;
}

function cmpVersion(a, b) {
  const n = Math.max(a.length, b.length);
  for (let i = 0; i < n; i++) {
    const x = a[i] || 0;
    const y = b[i] || 0;
    if (x !== y) return x < y ? -1 : 1;
  }
  return 0;
}

/** 当前版本相对要求区间的位置：low / high / in / ""（未知） */
function rangePosition(range, actual) {
  const cur = versionNums(actual);
  if (!cur) return "";
  const s = String(range == null ? "" : range).trim();
  let lo = null;
  let hi = null;
  const closed = s.match(/^[[(]\s*([^,)\]]+?)\s*,\s*([^)\]]*?)\s*[\])]$/);
  if (closed) {
    lo = versionNums(closed[1]);
    hi = versionNums(closed[2]);
  } else {
    const gte = s.match(/>=\s*([^\s,<>[\]]+)/);
    const lt = s.match(/<\s*([^\s,<>[\]]+)/);
    if (gte) lo = versionNums(gte[1]);
    if (lt) hi = versionNums(lt[1]);
    if (!gte && !lt) {
      const eq = s.match(/^=\s*([\w.+-]+)$/);
      if (eq) {
        lo = versionNums(eq[1]);
        hi = lo;
      }
    }
  }
  if (lo && cmpVersion(cur, lo) < 0) return "low";
  if (hi && cmpVersion(cur, hi) > 0) return "high";
  if (lo || hi) return "in";
  return "";
}

function modFromJar(name) {
  let s = String(name || "").replace(/\.jar.*$/i, "");
  s = s.replace(/-mc\d[\w.+-]*$/i, "");
  s = s.replace(/(?:-\d[\w.+-]*)+$/g, "");
  s = s.replace(/-(?:forge|fabric|neoforge)$/i, "");
  return s || String(name || "").replace(/\.jar.*$/i, "");
}

// Forge/NeoForge 崩溃报告里的依赖失败块：
//   Failure message: Mod planetsplus requires ad_astra 1.15.19 or above, and below 1.16.6,
//       Currently, ad_astra is 1.15.5
// 也兼容 “Currently, create is not installed”、“requires create any” 和 “only supports jei 1.2 or above”。
function parseForgeFailureMessages(text) {
  const rows = [];
  const re = /Failure message:\s*Mod\s+([\w.-]+)\s+(?:requires|only supports)\s+([\w.-]+)(?:\s+([^\n]*))?(?:\n\s*Currently,\s*([\w.-]+)\s+is\s+([^\n]+))?/gi;
  let m;
  while ((m = re.exec(text)) !== null) {
    if (rows.length >= 20) break;
    const mod = m[1];
    const dep = m[2];
    const spec = String(m[3] || "").replace(/[\s,，]+$/, "").trim();
    const actual = String(m[5] || "").replace(/[\s,，]+$/, "").trim();
    const missing = !actual || /not installed|missing/i.test(actual);
    let range = "";
    if (spec && !/^any$/i.test(spec)) {
      const band = spec.match(/^([\w.+-]+)\s+or above,\s*and below\s+([\w.+-]+)$/i);
      const above = spec.match(/^([\w.+-]+)\s+or above$/i);
      const below = spec.match(/^([\w.+-]+)\s+or below$/i);
      if (band) range = `[${band[1]},${band[2]})`;
      else if (above) range = `[${above[1]},)`;
      else if (below) range = `(,${below[1]}]`;
      else if (/^[\w.+-]+$/.test(spec)) range = `=${spec}`;
      else range = spec;
    }
    const key = `${mod}\u0000${dep}\u0000${range}\u0000${actual}`;
    if (!rows.some((r) => r.key === key)) {
      const exact = !missing && /^\s*[\w.+-]+(?:\s*,\s*[\w.+-]+)+\s*$/.test(spec);
      rows.push({ key, mod, dep, range, actual, missing, exact });
    }
  }
  return rows;
}

// 上传脱敏会把版本替换成 **.**.**.**，尽量从 Forge 的英文原文里还原
function recoverMaskedVersions(e, t) {
  if (/\*/.test(e.actual || "")) {
    const cy = t.match(/Currently,[^\n]*?\bis\b[^\d\n]{0,12}(\d[\w.+-]*)/i);
    if (cy) e.actual = cy[1].replace(/[.,;]+$/, "");
  }
  if (/\*/.test(e.expected || "")) {
    const oa = t.match(/only supports[\s\S]{0,120}?(\d[\w.+-]*)\s+or above/i);
    if (oa) e.expected = `[${oa[1]},)`;
  }
}

export function extractEntities(text) {  const t = String(text || "");
  const e = {};
  const fv = t.match(/^FCL Version Code:\s*(\d+)/im);
  if (fv) e.fclVersionCode = fv[1];
  const rm = t.match(/^Renderer:\s*([^\n]+)/im);
  if (rm) e.renderer = rm[1].trim();
  e.mobile = /Android|FCL Version Code|Build version:|Device:\s*\S+/i.test(t);
  if (/flywheel|飞轮/i.test(t)) e.flywheel = true;
  e.sawFabricApi = /fabric-api/i.test(t);

  // 0) JVM JIT 编译日志（version 2 + 大量 instanceKlass/ciMethodData），里面没有游戏正文
  if (/^(?:version 2\r?\n)?JvmtiExport can_access_local_variables/.test(t)
    && (t.match(/^(?:instanceKlass|ciInstanceKlass|ciMethodData) /gm) || []).length >= 50
    && !/Minecraft Crash Report|hs_err_pid|Problematic frame|OutOfMemoryError:\s|Java heap space|There is insufficient memory/i.test(t)) {
    e.type = "jit_log";
    const cls = t.match(/^instanceKlass ((?:java|jdk|sun)\/[\w$/]+)/m);
    const any = t.match(/^instanceKlass ([a-z][\w$]+(?:\/[\w$]+)+)/m);
    const pick = (any && any[1]) || (cls && cls[1]) || "java/lang/Object";
    e.jitClass = pick.replace(/\//g, ".");
  }

  // 0) 加载器名称：避免把 Forge 写成 NeoForge
  const lm = t.match(/Loading Minecraft[^\n]*with (NeoForge|Forge|Fabric(?: Loader)?)/i);
  if (lm) e.loaderName = lm[1].replace(/ Fabric Loader/i, "Fabric");
  else if (/net\.neoforged|neoforge-/i.test(t)) e.loaderName = "NeoForge";
  else if (/net\.minecraftforge|forge-1\./i.test(t)) e.loaderName = "Forge";
  else if (/fabric-loader|fabricloader|net\.fabricmc/i.test(t)) e.loaderName = "Fabric";

  // ImGui 字体图集断言：Mixin WARN 中的可选类缺失不是根因，优先使用断言栈定位调用方。
  if (/Dear ImGui Assertion Failed/i.test(t) && /ImFontAtlas\.(?:nBuild|build)/i.test(t)) {
    e.type = "imgui_assert";
    const frames = Array.from(t.matchAll(/\bat\s+(?:knot\/\/)?([\w.$]+)\.([\w$<>]+)\(/g));
    const caller = frames.find((m) => !/^(?:java|javax|jdk|sun|imgui|net\.minecraft|net\.fabricmc|cpw\.mods|org\.spongepowered)\./.test(m[1]));
    if (caller) {
      e.imguiCaller = caller[1];
      e.imguiMethod = caller[2];
    }
    const assertion = t.match(/Dear ImGui Assertion Failed:\s*([^\r\n]+)/i);
    if (assertion) e.imguiAssertion = assertion[1].trim();
    const source = t.match(/Assertion Located At:\s*([^\r\n]+)/i);
    if (source) e.imguiSource = source[1].trim();
  }

  // ModelManager 明确报告模型 JSON 的非法字段时，不要把普通 JsonSyntaxException 当成 TOML 配置失败。
  if (!e.type) {
    const modelJson = t.match(/Failed to load model\s+([^\s]+)[\s\S]{0,260}?(?:JsonParseException|JsonSyntaxException):\s*([^\n]*(?:Invalid rotation|Missing axis|Missing required field)[^\n]*)/i);
    if (modelJson) {
      e.type = "model_parse";
      e.modelResource = modelJson[1].trim();
      e.modelError = modelJson[2].trim().slice(0, 180);
    }
  }

  // 世界生成放置阶段写入不允许的方块属性；优先于同一日志里的版本检查 JSON 警告。
  if (!e.type && /(?:Description:\s*Feature placement|ReportedException:\s*Feature placement)/i.test(t)) {
    const invalidState = t.match(/Cannot set property\s+([\w$]+Property)\{name=([\w$]+)[^}]*\}\s+to\s+([\w:.-]+)\s+on Block\{([^}]+)\}, it is not an allowed value/i);
    if (invalidState) {
      e.type = "worldgen_state";
      e.worldgenPropertyType = invalidState[1];
      e.worldgenProperty = invalidState[2];
      e.worldgenValue = invalidState[3];
      e.worldgenBlock = invalidState[4];
      const feature = t.match(/ResourceKey\[[^\]]*?worldgen\/placed_feature\s*\/\s*([^\]\s]+)/i);
      if (feature) e.worldFeature = feature[1];
      const frame = t.match(/at\s+TRANSFORMER\/([\w.-]+)@/i);
      if (frame && !/^(?:minecraft|forge|neoforge|fabricloader)$/i.test(frame[1])) e.worldgenMod = frame[1];
      e.suspectPage = "illegalargumentexception";
    }
  }

  // 0a) 存档 session.lock：优先于着色器、tick 等次级错误
  if (!e.type && /Failed to check session lock|session\.lock[^\n]{0,80}aborting|Lock is no longer valid/i.test(t)) {
    e.type = "session_lock";
    const sl = t.match(/session\.lock[^\n]*/i);
    if (sl) e.sessionLock = sl[0].trim();
    if (/Lock is no longer valid/i.test(t)) {
      e.sessionLockInvalid = true;
      // 取异常自身的栈帧：区分“进存档开集成服务器”和“在界面里备份存档”
      const li = t.search(/Lock is no longer valid/);
      const lt = li >= 0 ? t.slice(li, li + 1500) : "";
      const fr = Array.from(lt.matchAll(/at\s+(?:knot\/\/)?(net\.minecraft\.[\w.$]+)\.([\w$<>]+)\(/g))
        .map((x) => ({ cls: x[1], m: x[2] }))
        .filter((x) => !/\.Mouse$|ClickableWidget|ParentElement/.test(x.cls));
      if (fr.length) {
        e.sessionLockCls = fr[0].cls;
        e.sessionLockCall = fr.map((x) => `${x.cls.split(".").pop()}${x.m && x.m !== "<init>" ? `.${x.m}` : ""}`).slice(0, 3).join(" → ");
        if (fr.some((x) => /createBackup|backupLevel|BackupPromptScreen/i.test(`${x.cls}.${x.m}`))) e.sessionLockBackup = true;
        if (fr.some((x) => /IntegratedServer/.test(x.cls) || /createPlayerStorage|checkLock/.test(x.m))) e.sessionLockServer = true;
      }
    }
  }

  // 0b) 账号认证证书过期
  if (!e.type && /CertificateExpiredException|PKIX path validation failed|validity check failed/i.test(t)) {
    e.type = "auth_cert";
    const na = t.match(/NotAfter:\s*([^\n]+)/i);
    if (na) e.certExpiry = na[1].trim();
    const host = t.match(/SSLHandshakeException[^\n]*?([\w.-]+\.[a-z]{2,})/i);
    if (host) e.certHost = host[1];
  }

  // 0c) OSHI 系统信息库初始化失败（不要误判成移动端 JNA）
  if (!e.type && /oshi\.software\.os\.linux\.LinuxOperatingSystemFFM|OshiLibcFunctionsStub|Symbol not found:\s*setutxent/i.test(t)) {
    e.type = "oshi_ffm";
    const sym = t.match(/Symbol not found:\s*(\w+)/i);
    if (sym) e.oshiSymbol = sym[1];
    const stub =
      t.match(/NoClassDefFoundError:\s*([\w./$]*OshiLibcFunctionsStub)/i) ||
      t.match(/ClassNotFoundException:[^\n]*?([\w./$]*OshiLibcFunctionsStub)/i) ||
      t.match(/([\w./$]*OshiLibcFunctionsStub)/);
    if (stub) e.oshiStub = stub[1];
    if (e.oshiStub && /MioLibPatcher/i.test(t)) e.oshiPatcher = true;
  }

  // 0d) Forge/NeoForge 的 Kotlin 语言提供器缺失
  if (!e.type) {
    const kps = [];
    const reKp = /(?:Failure message:\s*|Loading errors encountered:[\s\S]{0,80}?-\s*)?Mod File\s+([^\n]+?)\s+needs language provider\s+([\w.-]+)(?::([\w.+-]+))?(?:\s+or above)?\s+to load/gi;
    let kp;
    while ((kp = reKp.exec(t)) !== null) {
      kps.push({ file: kp[1].trim(), provider: kp[2], version: kp[3] || "" });
    }
    if (kps.length) {
      e.type = "kotlin_provider";
      e.kotlinFiles = kps;
      e.provider = kps[0].provider;
      e.providerVersion = kps[0].version;
    }
  }

  // 0e) 配置解析失败：优先于 tick / 重复模组 / 模组入口等次级错误
  if (!e.type) {
    const cf = t.match(/[\w.$]*?\$ConfigLoadingException:\s*Failed loading config file\s+([^\s]+)\s+of type\s+(\w+)\s+for modid\s+([\w.-]+)/i)
      || t.match(/ConfigLoadingException:\s*Failed loading config file\s+([^\s]+)\s+of type\s+(\w+)\s+for modid\s+([\w.-]+)/i);
    if (cf) {
      e.type = "config_parse";
      e.configFile = cf[1];
      e.configType = cf[2];
      e.configMod = cf[3].replace(/\.$/, "");
      const cx = t.slice(Math.max(0, cf.index - 500), cf.index + 900).match(/ParsingException:\s*([^\n]+)/i);
      if (cx) e.configError = cx[1].split(/\s+at\s+/)[0].trim();
    }
  }
  // 模组依赖缺失/版本不满足时，日志里同时出现的资源 JSON 损坏只是副产物
  const depFatal = /Missing or unsupported mandatory dependencies|Mod ID: '[\w.-]+', Requested by: '[\w.-]+', Expected range:/i.test(t);
  const packMetadata = t.match(/Couldn't load ([^\r\n]+?) pack metadata:\s*([^\r\n]*(?:MalformedJsonException|JsonSyntaxException)[^\r\n]*)/i);
  const packWarningBeforeCrash = !!packMetadata &&
    /Game crashed|Crash report saved to|---- Minecraft Crash Report ----/i.test(t) &&
    !/Caused by:\s*[^\r\n]*(?:MalformedJsonException|JsonSyntaxException)/i.test(t);
  if (!e.type && !depFatal && !packWarningBeforeCrash && /MalformedJsonException/i.test(t) && !/ParseMetadataException/i.test(t) && !/requires[\s\S]{0,80}?or above/i.test(t)) {
    // 崩溃报告里的存档会话锁优先；前面 WARN 级别的动画/数据包 JSON 不是本次崩溃
    const crashAt = t.search(/---- Minecraft Crash Report ----/);
    const crashTail = crashAt >= 0 ? t.slice(crashAt) : "";
    const crashOwns = crashTail && /Lock is no longer valid|Failed to check session lock/i.test(crashTail);
    // 语言文件 / 模型 JSON 里的损坏只会让该文件被跳过，不影响启动
    const mjHits = Array.from(t.matchAll(/^[^\n]*MalformedJsonException[^\n]*$/gm));
    const benignJson = (s, index) => ((/^\s+at\s/.test(s) || /Skipped language file|Ignoring invalid|Failed to load model|Failed to load (?:blockstate|item model)|Expected \w[\w:.-]* to be|was an array/i.test(s)) && !/resource pack/i.test(s)) || isNonFatalJsonWarning(t, index);
    const allBenign = mjHits.length > 0 && mjHits.every((m) => benignJson(m[0], m.index));
    if (!crashOwns && !allBenign) {
      e.type = "config_parse";
      const rp = t.match(/resource pack\s+(?:file\/)?([^\n]+?)\s+could not be read[\s\S]{0,80}?MalformedJsonException:\s*([^\n)]+)/i);
      if (packMetadata) {
        e.configKind = "resourcepack";
        e.configFile = packMetadata[1].trim();
        e.configError = packMetadata[2].trim();
      } else if (rp) {
        e.configKind = "resourcepack";
        e.configFile = rp[1].trim();
        e.configError = `MalformedJsonException: ${rp[2].trim()}`;
      } else {
        const mj =
          t.match(/Couldn't parse data file\s+'([^']+)'\s+from\s+'([^']+)'/i) ||
          t.match(/Couldn't parse data file\s+(\S+)\s+from\s+(\S+)/i);
        if (mj) {
          e.configMod = mj[1].replace(/^['"]/, "").split(":")[0];
          e.configFile = mj[2].replace(/^['"]/, "").replace(/['"]?:?$/, "");
        }
        const detail = t.match(/MalformedJsonException:\s*([^\n]+)/i);
        e.configError = detail ? `MalformedJsonException: ${detail[1].trim()}` : "Malformed JSON（JSON 语法已损坏）";
      }
    }
  }
  // 2.4b) JSON 配置文件字段类型不对（Gson JsonSyntaxException：Fabric 读版本 JSON / 模组读自己的配置）
  if (!e.type && !depFatal && !packWarningBeforeCrash && /JsonSyntaxException/i.test(t)) {
    // 语言文件 / 模型 JSON / 资源包里的 JSON 写错只会让该文件被跳过，不影响启动，不能据此判配置解析失败
    const jsHits = Array.from(t.matchAll(/^[^\n]*JsonSyntaxException[^\n]*$/gm));
    const benign = (s, index) => ((/^\s+at\s/.test(s) || /Skipped language file|Ignoring invalid|Failed to load model|Failed to load (?:blockstate|item model)|Expected \w[\w:.-]* to be|was an array|was a (?:string|number|boolean)/i.test(s)) && !/resource pack/i.test(s)) || isNonFatalJsonWarning(t, index);
    const allSkipped = jsHits.length > 0 && jsHits.every((m) => benign(m[0], m.index));
    const js = !allSkipped && t.match(/JsonSyntaxException:\s*(?:[\w.$]+:\s*)*([^\n]{0,200}?)\bat line\s+(\d+)\s+column\s+(\d+)(?:\s+path\s+(\$[^\s]*))?/i);
    if (js) {
      e.type = "config_parse";
      e.configError = js[1] ? `JsonSyntaxException: ${js[1].trim()} at line ${js[2]} column ${js[3]}` : "JsonSyntaxException: JSON 字段类型不对";
      if (js[4]) e.configPath = js[4];
      // 从栈帧推断是哪个组件在解析：Fabric 启动期 locateGame 读版本 JSON
      if (/MinecraftGameProvider\.locateGame|Knot\.init/i.test(t)) {
        e.configFile = "版本 JSON";
        e.configMod = "Fabric Loader";
        if (/pack_version/i.test(js[4] || js[0])) {
          e.configFile = "版本 JSON（pack_version 字段类型不对）";
        }
      } else if (packMetadata) {
        e.configKind = "resourcepack";
        e.configFile = packMetadata[1].trim();
      }
      e.suspectPage = "configfiletypehandler-configloadingexception";
    }
  }
  // 2.4c) 反射库（BurningWave / ToolFactory）在服务层初始化失败（TIL 等模组用它改 JDK 内部结构）
  if (!e.type && /ObjectProvider\$BuildingException|Could not initialize class org\.burningwave\.|Could not initialize class io\.github\.toolfactory\./i.test(t)) {
    e.type = "burningwave_init";
    const md = t.match(/LAYER [A-Z]+?\/([\w.-]+?)@([\w.-]+)\//) || t.match(/(?:mods?\.)?theimpossiblelibrary[^\n]{0,40}?([\d][\w.+-]*)/i);
    if (md) {
      e.bwModule = md[1];
      e.bwModuleVer = md[2];
    }
    const bc = t.match(/retrieving the implementation of class\s+([\w.$]+)/i)
      || t.match(/Unable to build the related object of\s+([\w.$]+)/i);
    if (bc) e.bwClass = bc[1];
    const ba = t.match(/jvm architecture:\s*([\w-]+)/i);
    if (ba) e.bwArch = ba[1];
    const bj = t.match(/jvm version:\s*(\d+)/i);
    if (bj) e.bwJava = bj[1];
    // ModLauncher 启动行里的真实系统架构，用来和反射库自报的架构对照
    const la = t.match(/starting:[^\n]*?OS \w+ arch (\w+) version ([^\n;]+)/i) || t.match(/arch (\w+) version ([^\n;\s]+)/i);
    if (la) {
      e.logArch = la[1];
      e.osVersion = la[2].trim();
    }
    const lc = t.match(/Provider\s+([\w.$]+)\s+could not be instantiated/i)
      || t.match(/Failed to load mod locator list/i);
    if (lc && lc[1]) e.bwLocator = lc[1];
    if (/Failed to load mod locator list|IModLocator[^\n]*could not be instantiated/i.test(t)) e.bwLocatorFailed = true;
    // 该模组在 mod 表里对应的 jar 名
    if (e.bwModule) {
      const jars = Array.from(t.matchAll(/^\s*([^\s|]+?\.jar)\s*\|([^|]+)\|([\w.-]+)\s*\|/gm), (r) => r[1]);
      const own = jars.find((n) => n.toLowerCase().includes(e.bwModule.toLowerCase()));
      if (own) e.bwJar = own;
    }
    e.suspectPage = "til-burningwave-init";
  }

  if (!e.type) {
    const fl = t.match(/Failed to parse\s+([^\n]*fabric_loader_dependencies\.json)/i);
    if (fl) {
      e.type = "config_parse";
      e.configFile = fl[1].trim();
      e.configMod = "Fabric Loader";
      e.suspectPage = "data-parse-general";
      const pe = t.match(/ParseMetadataException:\s*([^\n]+)/i);
      if (pe) e.configError = pe[1].split(/\s+at\s+/)[0].trim();
    }
  }
  if (!e.type) {
    const fml = t.match(/Failed to load FML config from\s+([^\n]+)/i);
    if (fml) {
      e.type = "config_parse";
      e.configFile = fml[1].trim();
      e.configMod = "Forge";
      const pe = t.match(/ParsingException:\s*([^\n]+)/i);
      if (pe) e.configError = pe[1].split(/\s+at\s+/)[0].trim();
    }
  }
  if (!e.type) {
    const mi = t.match(/Failed to create mod instance\.\s*ModID:\s*([\w.-]+)[\s\S]{0,500}?ParsingException:\s*([^\n]+)/i);
    if (mi && !/Failed to parse metadata|META-INF\/mods\.toml/i.test(t)) {
      e.type = "config_parse";
      e.configMod = mi[1];
      e.configError = mi[2].split(/\s+at\s+/)[0].trim();
    }
  }
  if (!e.type) {
    const pe = t.match(/ParsingException:\s*([^\n]+)/i);
    if (pe
      && /ConfigSpecWrapper|ConfigFileTypeHandler|ConfigTracker|Failed loading config|FMLConfig|Failed to load FML config/i.test(t)
      && /Failed to create mod instance|ExceptionInInitializerError|ConfigLoadingException|Failed loading config|Failed to load FML config/i.test(t)
      && !/Failed to parse metadata|META-INF\/mods\.toml/i.test(t)) {
      e.type = "config_parse";
      e.configError = pe[1].split(/\s+at\s+/)[0].trim();
    }
  }

  // 1) 缺失前置： - mod 'Trender' (trender) 1.0.17 requires any version of fabric-api, which is missing!
  let m = t.match(/mod '(.+?)'\s*\(([\w.-]+)\)[^\n]{0,140}?requires\s+([^\n]{0,80}?)\bof\s+([\w.-]+),?\s+which is missing/i);
  if (m) {
    e.type = "missing_dep";
    e.modName = m[1]; e.modId = m[2];
    e.depRange = m[3].trim(); e.depId = m[4];
  }

  // 1b) 中文缺前置：安装 cobblemon，1.8.4+1.21.1 版本。
  if (!e.type) {
    m = t.match(/安装\s+([\w.-]+)[，,]\s*([\d][\w.+-]*)\s*版本/);
    if (m) {
      e.type = "missing_dep";
      e.depId = m[1];
      e.depRange = m[2];
    }
  }
  if (!e.type) {
    m = t.match(/模组 '(.+?)' \(([\w.-]+)\)[^\n]{0,140}?建议安装 ([\w.-]+) 的 ([^\n，。]{1,40}?)，但没有安装它/);
    if (m) {
      // “建议安装”是可选依赖，只有日志里真的缺这个包名时才当成故障
      const dep = m[3];
      const esc = dep.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const corroborated = new RegExp(`(?:NoClassDefFoundError|ClassNotFoundException):[^\\n]*${esc}`, "i").test(t);
      if (corroborated) {
        e.type = "missing_dep";
        e.modName = m[1]; e.modId = m[2]; e.depId = m[3];
        e.depRange = m[4].trim();
      }
    }
  }
  if (!e.type) {
    const deps = [];
    const re = /模组 '(.+?)' \(([\w.-]+)\)[^\n]{0,120}?需要 ([\w.-]+) 的 ([^\n，。]{1,40}?)，但没有安装它/g;
    let dm;
    while ((dm = re.exec(t)) !== null) {
      deps.push({ name: dm[1], modId: dm[2], id: dm[3], range: dm[4].trim() });
    }
    if (deps.length) {
      e.type = "missing_dep";
      e.deps = dedupeDeps(deps);
      e.modName = e.deps[0].name;
      e.modId = e.deps[0].modId;
      e.depId = e.deps[0].id;
      e.depRange = e.deps[0].range;
      e.mcMismatch = parseMcVersionMismatch(t);
      // 同一份 Fix 里还可能要求替换某个模组（如 Sodium 与 Iris 不兼容要换版本）
      const rep = t.match(/将\s*模组\s*'(.+?)'\s*\(([\w.-]+)\)\s*([\w.+-]+)\s*替换为与这一模组兼容的\s*([^\n：]{1,40}?)：\s*\n?\s*-\s*([\w.+-]+)/);
      if (rep) {
        e.replaceMod = { name: rep[1], id: rep[2], version: rep[3], want: rep[4].trim(), peer: rep[5] };
      }
      const nx = t.match(/模组 '(.+?)' \(([\w.-]+)\)\s*([\w.+-]+)\s*与\s*模组 '(.+?)' \(([\w.-]+)\)\s*的\s*([^\n，。]{1,40}?)\s*不兼容，但已经安装了的版本是\s*([\w.+-]+)/);
      if (nx && !e.replaceMod) {
        e.replaceMod = { name: nx[1], id: nx[2], version: nx[3], peer: nx[4], peerId: nx[5], peerRange: nx[6].trim(), installedPeer: nx[7] };
      }
    }
  }
  if (!e.type) {
    m = t.match(/模组 '(.+?)' \(([\w.-]+)\)[^\n]{0,100}?需要 ([\w.-]+) 的 ([^\n，。]{1,40}?)，但没有安装它/);
    if (m) {
      e.type = "missing_dep";
      e.modName = m[1]; e.modId = m[2]; e.depId = m[3];
      e.depRange = m[4].trim();
    }
  }

  // 1c) NeoForge "Loading errors encountered" 列表
  if (!e.type) {
    const reqs = [];
    const re = /-\s*Mod\s+([\w-]+)\s+requires\s+minecraft\s+([^\n]+?)\s*\n\s*Currently,\s*minecraft\s+is\s+([\w.+-]+)/gi;
    let nm;
    while ((nm = re.exec(t)) !== null) {
      const spec = nm[2].trim();
      let range = "";
      const band = spec.match(/^([\w.+-]+)\s+or above, and below\s+([\w.+-]+)$/i);
      const above = spec.match(/^([\w.+-]+)\s+or above$/i);
      if (band) range = `[${band[1]},${band[2]})`;
      else if (above) range = `[${above[1]},)`;
      else if (/^[\w.+-]+$/.test(spec)) range = `=${spec}`;
      if (range) reqs.push({ name: nm[1], id: nm[1], target: "Minecraft", range, actual: nm[3] });
    }
    if (reqs.length) {
      e.type = "env_version_mismatch";
      e.reqs = reqs;
    }
  }

  // 1d) Forge/NeoForge 崩溃报告：Failure message: Mod X requires Y ...
  if (!e.type) {
    const fmRows = parseForgeFailureMessages(t);
    if (fmRows.length) {
      e.fmRows = fmRows;
      const installed = fmRows.filter((r) => !r.missing);
      const exactMiss = installed.filter((r) => r.exact);
      e.type = installed.length && !exactMiss.length ? "version_mismatch" : "missing_dep";
      if (e.type === "version_mismatch" && installed.length) {
        e.target = installed[0].dep;
        e.modId = installed[0].mod;
        e.expected = installed[0].range || "任意版本";
        e.actual = installed[0].actual;
        recoverMaskedVersions(e, t);
      } else {
        const rows2 = exactMiss.length ? exactMiss : fmRows;
        e.modName = rows2[0].mod;
        e.modId = rows2[0].mod;
        e.depId = rows2[0].dep;
        e.depRange = rows2[0].range;
        e.depActual = rows2[0].actual;
      }
    }
  }

  // 2) 版本范围不满足 / 缺前置：Mod ID / Requested by / Expected range / Actual version
  if (!e.type) {
    const all = [];
    const reAll = /Mod ID:\s*'([^']+)'[\s\S]{0,240}?Requested by:\s*'([^']+)'[\s\S]{0,240}?Expected range:\s*'([^']+)'[\s\S]{0,240}?Actual version:\s*'([^']+)'/gi;
    let mm0;
    while ((mm0 = reAll.exec(t)) !== null) {
      const actual = mm0[4].trim();
      all.push({
        id: mm0[1],
        modId: mm0[2],
        range: mm0[3].trim(),
        actual,
        missing: /^\[?(?:missing|not installed|absent)\]?$/i.test(actual),
      });
    }
    const firstReal = all.find((x) => !x.missing);
    if (firstReal) {
      e.type = "version_mismatch";
      e.target = firstReal.id;
      e.modId = firstReal.modId;
      e.expected = firstReal.range;
      e.actual = firstReal.actual;
      recoverMaskedVersions(e, t);
      if (/NoClassDefFoundError:\s*customskinloader\//i.test(t)) e.cslBroken = true;
    } else if (all.length) {
      e.type = "missing_dep";
      e.deps = dedupeDeps(all.map((x) => ({ id: x.id, modId: x.modId, range: x.range })));
      e.modName = e.deps[0].modId;
      e.modId = e.deps[0].modId;
      e.depId = e.deps[0].id;
      e.depRange = e.deps[0].range;
    }
  }

  // 3) 依赖版本过低 / 不满足
  if (!e.type) {
    m = t.match(/mod '(.+?)'\s*\(([\w.-]+)\)[^\n]{0,140}?requires\s+version\s+([^\s]+)\s+or later\s+of\s+([\w.-]+)/i);
    if (m) {
      e.type = "dep_version";
      e.modName = m[1]; e.modId = m[2]; e.depRange = m[3]; e.depId = m[4];
    }
  }

  // 4) FerriteCore / Radium 邻接表冲突
  if (/populateNeighborTable|CrashNeighborTable\.crashOnAccess|FastImmutableTable/i.test(t)) {
    e.type = "ferrite_radium";
    const fr = t.match(/^.*(?:CrashNeighborTable[^\n]*|populateNeighborTable[^\n]*).*$/im);
    if (fr) e.ferriteRaw = fr[0].trim().slice(0, 220);
    for (const m2 of t.matchAll(/^\s*([^\s|]+)\s*\|\s*(ferritecore|radium)\s*\|\s*([^|]+)\|/gim)) {
      if (m2[2].toLowerCase() === "ferritecore") e.ferriteVer = m2[3].trim();
      else e.radiumVer = m2[3].trim();
    }
    for (const m2 of t.matchAll(/^\s*-\s*(ferritecore|radium)\s+([\w.+-]+)/gim)) {
      if (m2[1].toLowerCase() === "ferritecore") e.ferriteVer = e.ferriteVer || m2[2];
      else e.radiumVer = e.radiumVer || m2[2];
    }
  }

  // 4.2) ResourceLocation 含非法字符：模组把中文/空格等拼进了 ID
  if (!e.rl) {
    const rl = t.match(/(ResourceLocationException|InvalidIdentifierException):[^\n]*?location:\s*([^\s]+)/i);
    if (rl) {
      const loc = rl[2]
        .replace(/[),.;]+$/, "")
        .replace(/\\u([0-9a-f]{4})/gi, (_, h) => String.fromCharCode(parseInt(h, 16)));
      if (!e.type) e.type = "invalid_rl";
      e.rlException = rl[1];
      e.rl = loc;
      e.rlNamespace = loc.split(":")[0];
      if (/arcanevortex/i.test(t)) e.rlMod = "ArcaneVortex";
      const owner = t.match(/provided by '([\w.+-]+)'/i);
      if (owner) e.rlMod = e.rlMod || owner[1];
    }
  }

  // 4.3) 客户端 payload 被当成发给服务端的包（混合内核 / 网络方向错误）
  if (!e.type) {
    const payloadHits = Array.from(t.matchAll(/Payload\s+([\w.:-]+)\s+may not be sent to the (?:server|client)/gi));
    if (payloadHits.length) {
      const ids = [];
      for (const h of payloadHits) {
        const id = h[1];
        if (id && !ids.includes(id)) ids.push(id);
      }
      e.type = "payload_side";
      e.payloads = ids;
      if (/forbric/i.test(t)) e.forbric = true;
      const mods = [];
      for (const id of ids) {
        const ns = id.split(":")[0];
        if (ns && !mods.includes(ns)) mods.push(ns);
      }
      e.payloadMods = mods;
    }
  }

  // 两个模组带同名 Mixin 配置（如 Xaero 普通版与 fair 版同装）
  if (!e.type && /Non-unique Mixin config name\s+(\S+)\s+used by the mods\s+(\S+)\s+and\s+(\S+)/i.test(t)) {
    const mc2 = t.match(/Non-unique Mixin config name\s+(\S+)\s+used by the mods\s+(\S+)\s+and\s+(\S+)/i);
    e.type = "mixin_config_conflict";
    e.mixinConfig = mc2[1];
    e.conflictMods = [mc2[2], mc2[3]];
    e.conflictVersions = e.conflictMods.map((id) => {
      const vm = t.match(new RegExp(`^\\s*-\\s*${id}\\s+([\\w.+-]+)`, "m"));
      return vm ? vm[1] : "";
    });
  }

  // 同一 Mod ID 多份 jar：先于“找不到 system mod minecraft”，后者只是连带结果
  if (!e.type && /Found duplicate mods|Duplicate mods found/i.test(t)) {
    const dm = Array.from(t.matchAll(/Mod ID:\s*'([\w.-]+)'\s*from mod files:\s*([^\n]+)/gi));
    if (dm.length) {
      e.type = "duplicate_mods";
      e.dupMods = dm.slice(0, 5).map((m) => ({
        id: m[1],
        files: m[2].split(/\s*,\s*/).filter(Boolean).slice(0, 5),
      }));
    }
  }

  // 客户端扩展重复注册（NeoForge 的 RegisterClientExtensionsEvent）
  if (!e.type) {
    const ce = t.match(/Duplicate client extensions registration for\s+([\w:.-]+)(?:[^\n]*?old:\s*([\w.$@]+)[^\n]*?new:\s*([\w.$@]+))?/i);
    if (ce) {
      e.type = "id_conflict";
      e.regKind = "client_extensions";
      e.regId = ce[1];
      e.regOld = ce[2] || "";
      e.regNew = ce[3] || "";
    }
  }

  // 启动器配置的 Java 可执行文件不存在（CreateProcess error=2）
  if (!e.type) {
    const jp = t.match(/Cannot run program\s+"([^"]*(?:java|javaw)(?:\.exe)?)":\s*(?:\(in directory\s+"([^"]+)"\):\s*)?CreateProcess error=2/i);
    if (jp) {
      e.type = "java_path_missing";
      e.javaPath = jp[1];
      if (jp[2]) e.workDir = jp[2];
    } else {
      const jp2 = t.match(/Cannot run program\s+"([^"]+)"[^\n]*CreateProcess error=2/i);
      if (jp2) {
        e.type = "java_path_missing";
        e.javaPath = jp2[1];
      }
    }
    if (e.type === "java_path_missing") {
      const rl = t.match(/cleanroommc\.relauncher\.Relauncher|\+\+relauncher-([\w.-]+\.jar)/i);
      if (rl) e.viaRelauncher = true;
      const fv = t.match(/FCL Version Code:\s*(\d+)/i);
      if (fv) e.fclVersionCode = fv[1];
    }
  }

  // 启动器无权执行 Java / 磁盘写满：先于后面的模组加载失败
  if (!e.type) {
    const ad =
      t.match(/(?:java\.io\.)?IOException:\s*Cannot run program\s+"([^"]+)":\s*(error=\d+),\s*([^\n]+)/i) ||
      t.match(/(?:java\.io\.)?IOException:\s*(error=\d+),\s*([^\n]+)/i) ||
      t.match(/(?:android\.system\.)?ErrnoException:\s*(\w+)\s*\(([^)]+)\)/i) ||
      t.match(/(?:java\.nio\.file\.)?AccessDeniedException:\s*([^\n]+)/i);
    const optionalSysfsRead = ad && /AccessDeniedException:\s*\/sys\/devices\/system\/cpu\//i.test(ad[0])
      && /Failed retrieving info for group processor|Failed to get system info for processor/i.test(t.slice(Math.max(0, ad.index - 500), ad.index + ad[0].length));
    if (ad && !optionalSysfsRead && (/permission denied|no space left|read-only file system|enospc/i.test(ad[0]) || /AccessDeniedException/i.test(ad[0]))) {
      e.type = "access_disk";
      e.accessPath = ad[1] && /[\\/]/.test(ad[1]) ? ad[1] : "";
      e.accessErr = /AccessDeniedException/i.test(ad[0])
        ? `AccessDeniedException: ${ad[1].trim()}`.slice(0, 200)
        : (ad[2] && /error=/.test(ad[2]) ? `${ad[2]}, ` : "") + String(ad[3] || ad[2] || "").trim();
      const cr = t.match(/Unable to save releases to cache/i);
      if (cr) e.accessBy = "Cleanroom 重启动器写 releases 缓存";
    }
  }

  // Forge 找不到 libraries 目录（先于 .forge_patched_minecraft 判断，二者都走 getMinecraftPaths）
  if (!e.type) {
    const ld = t.match(/IllegalStateException:\s*Library directory:\s*`?([^`'\n]+?)`?\s*does not exist/i);
    if (ld) {
      e.type = "forge_patch_missing";
      e.libraryDirMissing = ld[1].trim();
    }
  }

  // Forge/NeoForge 补丁 jar 缺失（.forge_patched_minecraft / 启动器没生成 client-srg.jar）
  if (!e.type && /forge_patched_minecraft|Failed to find system mod:\s*minecraft|ForgeProdLaunchHandler\$Client\.getMinecraftPaths/i.test(t)) {
    e.type = "forge_patch_missing";
    const mf = t.match(/Failed to find required file\s+([^\n]+\.jar)/i);
    if (mf) e.patchMissingFile = mf[1].trim();
  }
  if (!e.type && /installation is corrupted/i.test(t)) {
    const cf = t.match(/(?:NeoForge|Forge) installation is corrupted/i);
    if (cf) {
      e.type = "forge_patch_missing";
      const mf = t.match(/Failed to find required file\s+([^\n]+\.jar)/i);
      if (mf) e.patchMissingFile = mf[1].trim();
    }
  }

  // ASM 同时出现在模块路径与 classpath
  if (!e.type && /Module named org\.objectweb\.asm.*already on the JVM'?s module path/i.test(t)) {
    e.type = "asm_module_conflict";
    const am = t.match(/^.*Module named [^\n]*already on the JVM'?s module path.*$/im);
    if (am) e.asmRaw = am[0].trim().slice(0, 200);
  }

  // 退出码与原生崩溃：先记录，是否作为最终结论由主题决定
  m = t.match(/openjdk exited with code\s*:\s*(0x[0-9a-f]+|-?\d+)|exited with code\s*:?\s*(0x[0-9a-f]+|-?\d+)|exit with (0x[0-9a-f]+|\d+)|exit code\s*:?\s*(0x[0-9a-f]+|-?\d+)/i);
  if (m) {
    e.exitCodeRaw = m[1] || m[2] || m[3] || m[4];
    if (/^\d/.test(e.exitCodeRaw)) e.exitCode = Number(e.exitCodeRaw);
    const stageRe = /NeoForge mod loading[^\n]*|Loading Minecraft[^\n]*|Building game content classloader|Compatibility level set to [^\n]+|Initializing MixinExtras[^\n]*/g;
    let sm;
    let lastStage = "";
    while ((sm = stageRe.exec(t)) !== null) lastStage = sm[0];
    if (lastStage) e.stage = lastStage.trim().slice(0, 140);
    const sh = t.match(/Missing uniform '([^']+)' in shader '([^']+)'/i);
    if (sh) e.shaderMissing = `Missing uniform '${sh[1]}' in shader '${sh[2]}'`;
  }
  if (/sigsegv|sigabrt|fatal signal 11/i.test(t)) e.nativeCrash = true;

  // 新主题：Metaspace / 原生内存 / 区块 NBT / 联机模组列表 / 注册 ID / tick / 调试崩溃 / Fabric Loader / Forge 补丁
  if (!e.type && /outofmemoryerror\s*:\s*metaspace/i.test(t)) e.type = "metaspace";
  if (!e.type && /native memory allocation failed|native memory allocation \((?:mmap|malloc)\) failed|There is insufficient memory for the Java Runtime/i.test(t)) {
    e.type = "native_oom";
    const ab = t.match(/failed to (?:allocate|map)\s+(\d+)\s*bytes/i);
    if (ab) e.allocBytes = Number(ab[1]);
    const sys = t.match(/system-wide physical (\d+)M \((\d+)M free\)/i);
    if (sys) {
      e.totalMB = Number(sys[1]);
      e.freeMB = Number(sys[2]);
    }
    const mx = t.match(/-Xmx(\d+)([MG])/i);
    if (mx) e.xmxMB = mx[2].toUpperCase() === "G" ? Number(mx[1]) * 1024 : Number(mx[1]);
  }
  if (!e.type && /chunk nbt read error|(?:exception|error)[^\n]{0,80}corrupted nbt/i.test(t)) {
    e.type = "chunk_nbt";
    const cn = t.match(/^.*(?:Chunk NBT Read Error|corrupted NBT).*$/im);
    if (cn) e.chunkRaw = cn[0].trim().slice(0, 200);
  }
  if (!e.type && /mismatched mod list/i.test(t)) {
    e.type = "mismatched_mods";
    const blk = t.match(/Mismatched mod list[\s\S]{0,600}/i);
    if (blk) {
      e.mismatchLines = blk[0]
        .split(/\r?\n/)
        .map((x) => x.trim())
        .filter(Boolean)
        .slice(0, 3);
    }
  }
  if (!e.type && /ID already registered/.test(t)) {
    e.type = "id_conflict";
    const im = t.match(/ID already registered\s*:?\s*([^\s,]+)/);
    if (im) e.regId = im[1];
  }
  if (!e.type) {
    const ro =
      t.match(/Registry Object not present:\s*([\w.:-]+)/i) ||
      t.match(/ResourceKey\[[^\]]*?\/\s*([\w.:-]+)\]\s*is not registered yet/i) ||
      t.match(/Missing registry:\s*ResourceKey\[[^\]]*?\/\s*([\w.:-]+)\]/i);
    if (ro) {
      e.type = "registry_object_missing";
      e.regObject = ro[1];
      for (const line of t.split("\n")) {
        if (!/^\s+at\s/.test(line)) continue;
        const fm = line.match(/at\s+((?:com|net|org|io|dev)\.[\w.$]+)\([^)]*\)\s*~?\[([^\]\s]+\.jar)/);
        if (!fm) continue;
        if (/^(?:net\.minecraftforge|net\.minecraft|com\.mojang|org\.spongepowered|cpw\.|java\.|jdk\.)/i.test(fm[1])) continue;
        e.regClass = fm[1];
        e.regJar = fm[2].split(/[\\/]/).pop();
        break;
      }
    }
  }
  if (!e.type && /BeltInventory\.getTransportedItems\(\)[\s\S]{0,240}?BeltBlockEntity\.getInventory\(\)[\s\S]{0,80}?is null/i.test(t)) {
    e.type = "create_belt_npe";
    e.modId = "create";
    const addon = t.match(/from\s+([\w.-]+)\.mixins?\.json\s+into\s+com\.simibubi\.create\.content\.kinetics\.belt\.transport\.BeltInventory/i);
    if (addon) e.createBeltAddon = addon[1];
  }

  const fatalMixinSignal = /MixinApplyError|InvalidInjectionException|Mixin apply failed|Critical injection failure/i.test(t);
  const worldTick = /ReportedException:\s*Exception ticking world|description:\s*exception ticking world/i.test(t);
  const tickHead = /description:\s*ticking (?:block )?entity|exception in server tick loop|ReportedException:\s*Ticking (?:block )?entity|Encountered an unexpected exception\s*\nnet\.minecraft\.ReportedException: Ticking/i.test(t);
  const tickSection = (tickHead || worldTick) && /is larger than end element[\s\S]{0,300}?EntitySectionStorage/i.test(t);
  const tickOom = (tickHead || worldTick) &&
    /(?:description:\s*ticking (?:block )?entity|exception in server tick loop|Ticking (?:block )?entity|Exception ticking world)[\s\S]{0,600}?(?:OutOfMemoryError|java heap space|GC overhead)/i.test(t);
  if (!e.type && !fatalMixinSignal && /AbstractDhServerWorld\.getLevel/i.test(t) && /AbstractDhServerLevel\.addPlayer/i.test(t)) {
    e.type = "dh_server_level_null";
    const dv = t.match(/Distant Horizons[^\n]{0,80}?([\d]+\.[\d.]+)/i);
    if (dv) e.dhVersion = dv[1];
    const iv = t.match(/iris[^\n]{0,40}?([\d]+\.[\d.]+)/i);
    if (iv) e.irisVersion = iv[1];
    e.suspectPage = "null-pointer-exception";
  }
  if (!e.type && !tickOom && !fatalMixinSignal && worldTick) {
    e.type = "ticking_world";
    const lc = t.match(/Caused by:\s*(java\.lang\.IllegalStateException:\s*Can not retrieve LootModifierManager[^\n]*)/i);
    if (lc) e.worldCause = lc[1].trim().slice(0, 180);
    if (/beforeDestroyingBlock|FlowingFluid\.tick/i.test(t)) e.worldFluid = true;
    const fm = t.match(/at\s+TRANSFORMER\/([\w.-]+)@/);
    if (fm) e.worldMod = fm[1];
    const bl = t.match(/Block location:\s*World:\s*\((-?\d+),\s*(-?\d+),\s*(-?\d+)\)/i);
    if (bl) e.coords = `${bl[1]},${bl[2]},${bl[3]}`;
    const dim = t.match(/Level dimension:\s*([\w:.-]+)/);
    if (dim) e.levelDim = dim[1];
  }
  if (!e.type && !tickOom && !fatalMixinSignal && !worldTick && tickHead) {
    e.type = "ticking_entity";
    const em = t.match(/--\s*Entity being ticked\s*--[\s\S]{0,600}?Entity Type:\s*([^\s(]+)/i);
    if (em) e.entityType = em[1].trim();
    const bm = t.match(/--\s*Block entity being ticked\s*--[\s\S]{0,600}?Block Entity Type:\s*([^\s(]+)/i);
    if (bm) e.blockEntityType = bm[1].trim();
    if (!e.blockEntityType) {
      const bn = t.match(/--\s*Block entity being ticked\s*--[\s\S]{0,400}?Name:\s*([\w:.-]+)/i);
      if (bn) e.blockEntityType = bn[1].trim();
    }
    const loc = t.match(/Entity's Exact location:\s*(-?[\d.]+),\s*(-?[\d.]+),\s*(-?[\d.]+)/i);
    if (loc) e.coords = `${loc[1]},${loc[2]},${loc[3]}`;
    if (!e.coords) {
      const bl = t.match(/Block location:\s*World:\s*\((-?\d+),\s*(-?\d+),\s*(-?\d+)\)/i);
      if (bl) e.coords = `${bl[1]},${bl[2]},${bl[3]}`;
    }
    if (!e.coords) {
      const bp =
        t.match(/Block Pos:\s*\(?\[?(-?[\d.]+),\s*(-?[\d.]+),\s*(-?[\d.]+)/i) ||
        t.match(/BlockPos\{x=(-?[\d.]+),\s*y=(-?[\d.]+),\s*z=(-?[\d.]+)\}/i);
      if (bp) e.coords = `${bp[1]},${bp[2]},${bp[3]}`;
    }
    if (!e.coords) {
      const cm = t.match(/BlockPos\{([^}]+)\}|Pos\[([^\]]+)\]/i);
      if (cm) e.coords = (cm[1] || cm[2] || "").replace(/\s+/g, "");
    }
    const npe = t.match(/(?:Caused by:\s*)?java\.lang\.NullPointerException:\s*([^\n]+)/i);
    if (npe) e.npe = npe[1].trim().slice(0, 160);
    const sr = t.match(/IllegalArgumentException:\s*(Start element[^\n]*)/i);
    if (sr && /LongAVLTreeSet|EntitySectionStorage/i.test(t)) {
      e.sectionOverflow = true;
      e.sectionRangeRaw = sr[1].trim().slice(0, 160);
      if (!e.npe) e.npe = sr[1].trim().slice(0, 160);
    }
    // 无 Entity Type 的裸 Ticking entity：从 TRANSFORMER 栈帧点名崩溃模组和类
    const tf = Array.from(t.matchAll(/TRANSFORMER\/([\w-]+)@([\w.+-]+)\/([\w.$]+)/g))
      .find((m) => m[1] !== "minecraft");
    if (tf) {
      e.tickMod = tf[1];
      e.tickModVer = tf[2];
      e.tickClass = tf[3];
      const hint = tf[3].replace(/\.execute$/, "");
      const tl = t.split(/\r?\n/).find((l) => l.includes(hint) && /\.jar/.test(l) && !/Found mod file/.test(l));
      const tj = tl && tl.match(/\[([^\]%]+\.jar)/);
      if (tj) e.tickJar = tj[1].split(/[\\/]/).pop();
    }
    // 1.12.2 等旧版没有 TRANSFORMER 帧：取异常后第一条非原版栈帧和 Suspected Mods
    if (!e.tickClass) {
      const skip = /^(?:net\.minecraft|net\.minecraftforge|com\.mojang|cpw\.|org\.spongepowered|java\.|jdk\.|sun\.)/;
      for (const line of t.split(/\r?\n/)) {
        const fm = line.match(/^\s+at\s+((?:[a-z][\w$]*\.)+[A-Z][\w$]*)(?:\.[\w$]+)?\(/);
        if (!fm || skip.test(fm[1])) continue;
        e.tickClass = fm[1];
        break;
      }
      const sm = t.match(/Suspected Mods?:\s*([^\n]+)/i);
      const cm = sm && sm[1].match(/\(([\w.-]+)\)/);
      if (cm && cm[1] !== "minecraft") e.tickMod = cm[1];
      if (e.tickMod && e.tickClass) {
        const pkg = e.tickClass.split(".").slice(0, 3).join(".");
        const row = t.split(/\r?\n/).find((l) => new RegExp(`\\|\\s*${e.tickMod.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*\\|`, "i").test(l) && /\.jar\b/.test(l));
        const jm = row && row.match(/\|\s*([^\s|]+\.jar)\s*\|/g);
        if (jm && jm.length) e.tickJar = jm[jm.length - 1].replace(/\|/g, "").trim();
        e.tickPkg = pkg;
      }
    }
    // tick 中加载类失败且底层是坏 zip：按损坏 jar 处理，比“实体 tick”更接近根因
    const badCls = t.match(/Failed to load class file for '([^']+)'/i);
    const badZip = t.match(/ZipException:\s*(ZipFile invalid LOC header[^\n]*)/i);
    if (badCls && badZip) {
      e.type = "zip_corrupt";
      e.zipBadClass = badCls[1].trim();
      e.zipError = badZip[1].trim().slice(0, 160);
      const zm = e.zipBadClass.match(/^([a-z0-9_]+)\./i);
      if (zm) e.zipMod = zm[1];
      e.zipDuringTick = true;
    }
  }
  // Fabric 首次启动重映射时打不开 jar 文件系统（版本 jar 缺失/不完整，或 Java 缺 zipfs）
  if (!e.type && /ProviderNotFoundException:\s*Provider "jar" not found/i.test(t) && /net\.fabricmc\.loader|FabricLoader|Fabric Loader/i.test(t)) {
    e.type = "fabric_remap_fs";
    const lv = t.match(/Loading Minecraft\s+([\w.+-]+)\s+with Fabric Loader\s+([\w.+-]+)/i);
    if (lv) {
      e.fsMcVersion = lv[1];
      e.fsLoaderVersion = lv[2];
    }
  }
  if (!e.type && /manually triggered debug crash|f3\+c/i.test(t)) e.type = "manual_crash";
  if (!e.type && /fabric loader is not initialized/i.test(t)) {
    e.type = "fabric_loader";
    const fl = t.match(/^.*Fabric Loader is not initialized.*$/im);
    if (fl) e.loaderRaw = fl[0].trim().slice(0, 200);
    const lc = t.match(/Caused by:\s*([^\n]{0,160})/);
    if (lc) e.loaderCause = lc[1].trim();
  }
  if (!e.type && /failed to apply patch|cannot apply transform/i.test(t)) {
    e.type = "forge_patch";
    const fp = t.match(/^.*(?:Failed to apply patch|Cannot apply transform).*$/im);
    if (fp) e.patchRaw = fp[0].trim().slice(0, 200);
  }

  // 移动端 Krypton + JNA 加载 libc.so.6 失败：优先换 MG
  if (!e.type && /loading jna/i.test(t) && /libc\.so\.6/i.test(t)) {
    e.type = "mobile_libc_jna";
    const jl = t.match(/dlopen failed: library "([^"]+)" not found/i);
    if (jl) e.jnaLib = jl[1];
    if (/krypton wrapper|libng_gl4es/i.test(t)) e.renderer = "KW";
    else if (/mobileglues/i.test(t)) e.renderer = "MG";
  }

  // 4.5) 退出/关闭游戏时 Adreno Vulkan 驱动原生崩溃（SIGSEGV in vulkan.adreno.so）
  if (!e.type && /Problematic frame:[\s\S]{0,100}?vulkan\.[\w.-]+\.so|C\s+\[vulkan\.[^\]]+\.so/i.test(t)) {
    e.type = "vulkan_exit_crash";
    const drv = t.match(/\[(vulkan\.[\w.-]+\.so)\+0x[0-9a-f]+\]/i);
    if (drv) e.driver = drv[1];
    if (/Stopping!|Shutdown|exit(?:ed)? with code\s*:?\s*6/i.test(t)) e.atShutdown = true;
  }

  // 4.6) 旧版启动器的 LWJGL 太旧：SDL 类缺失 + liblwjgl.so 找不到
  if (!e.type &&
      /Failed to locate library:\s*liblwjgl\.so/i.test(t) &&
      /NoClassDefFoundError:\s*org\/lwjgl\/sdl\/SDLPlatform|SDL Platform:\s*~~ERROR~~/i.test(t)) {
    e.type = "old_lwjgl";
    const lv = t.match(/LWJGL version:?\s*([0-9][\w.-]*)/i);
    if (lv) e.lwjgl = lv[1];
  }

  // 4.6a) Fabric/Forge 的“X 及以上版本”要求（可能同时有多个目标）
  if (!e.type) {
    const reqs = [];
    const re = /模组 '(.+?)' \(([\w.-]+)\) ([\w.+-]+) 需要 (?:模组 )?'([^']+)' \(([\w.-]+)\) 的 ([\w.+-]+) 及以上版本，但已经安装了的版本 ([\w.+-]+) 不对/g;
    let rm2;
    while ((rm2 = re.exec(t)) !== null) {
      reqs.push({
        name: rm2[1],
        id: rm2[2],
        version: rm2[3],
        target: rm2[5].toLowerCase() === "java" ? "Java" : rm2[4],
        targetId: rm2[5],
        range: `[${rm2[6]},)`,
        actual: rm2[7],
      });
    }
    if (reqs.length) {
      const reInt = /模组 '(.+?)' \(([\w.-]+)\) ([\d][\w.+-]*) 需要 'Minecraft' \(minecraft\) 的 从 ([^（]+)（含）到 ([^（]+)（((?:不)?含)）的任意版本，但已经安装了的版本 ([\w.+-]+) 不对/g;
      let nm;
      while ((nm = reInt.exec(t)) !== null) {
        const range = nm[6] === "含" ? `[${nm[4].trim()},${nm[5].trim()}]` : `[${nm[4].trim()},${nm[5].trim()})`;
        reqs.push({ name: nm[1], id: nm[2], target: "Minecraft", range, actual: nm[7] });
      }
      const seen = new Set();
      e.type = "env_version_mismatch";
      e.reqs = reqs.filter((r) => {
        const k = `${r.id}@${r.range}`;
        if (seen.has(k)) return false;
        seen.add(k);
        return true;
      });
      const loaderReqs = e.reqs.filter((r) => /fabric loader/i.test(r.target));
      const hasMcReq = e.reqs.some((r) => r.target === "Minecraft");
      if (loaderReqs.length && !hasMcReq) {
        e.type = "loader_too_old";
        e.loaderReqs = loaderReqs;
        e.loaderVersion = loaderReqs[0].actual;
        e.loaderRange = loaderReqs[0].range;
      }
    }
  }

  // 4.6b) Fabric 前置版本不匹配（不是游戏版本）
  if (!e.type) {
    const dm = t.match(/模组 '(.+?)' \(([\w-]+)\) ([^\s]+) 需要 模组 '(.+?)' \(([\w-]+)\) 的 从 ([^（]+)（含）到 ([^（]+)（不含）的任意版本，但已经安装了的版本 ([\w.+-]+) 不对/);
    if (dm) {
      e.type = "dep_version_mismatch";
      e.modName = dm[1]; e.modId = dm[2]; e.modVersion = dm[3];
      e.depName = dm[4]; e.depId = dm[5];
      e.depRange = `${dm[6].trim()} ~ ${dm[7].trim()}`;
      e.current = dm[8];
    }
  }

  // 4.7) Fabric 依赖解析失败：模组要求的 MC 版本与实例不符
  if (!e.type) {
    const badMods = [];
    const re = /模组 '(.+?)' \(([\w-]+)\) ([\d][\w.+-]*) 需要 'Minecraft' \(minecraft\) 的 从 ([^（]+)（含）到 ([^（]+)（((?:不)?含)）的任意版本，但已经安装了的版本 ([\w.+-]+) 不对/g;
    let mm;
    while ((mm = re.exec(t)) !== null) {
      const hi = mm[5].trim();
      const range = mm[6] === "含" ? `[${mm[4].trim()},${hi}]` : `[${mm[4].trim()},${hi})`;
      badMods.push({ name: mm[1], id: mm[2], version: mm[3], range, actual: mm[7] });
    }
    const reAny = /模组 '(.+?)' \(([\w-]+)\) ([\d][\w.+-]*) 需要 'Minecraft' \(minecraft\) 的 任意 ([\d.]+)\.x 版本，但已经安装了的版本 ([\w.+-]+) 不对/g;
    while ((mm = reAny.exec(t)) !== null) {
      const lo = mm[4];
      const seg = lo.split(".");
      seg[seg.length - 1] = String(Number(seg[seg.length - 1]) + 1);
      badMods.push({ name: mm[1], id: mm[2], version: mm[3], range: `${lo} ~ ${seg.join(".")}`, actual: mm[5] });
    }
    if (!badMods.length) {
      const reEn = /Mod '([^']+)' \(([\w-]+)\) ([\d][\w.+-]*) requires (?:version )?([^\s]+) of minecraft, but only ([\w.+-]+) is present/gi;
      while ((mm = reEn.exec(t)) !== null) {
        badMods.push({ name: mm[1], id: mm[2], version: mm[3], range: mm[4], actual: mm[5] });
      }
    }
    if (!badMods.length) {
      // 英文 Fabric：requires any version between 26.2 (inclusive) and 26.3- (exclusive) of 'Minecraft'
      const reRange = /Mod '([^']+)' \(([\w-]+)\) ([\d][\w.+-]*) requires any version between ([\w.+-]+) \(inclusive\) and ([\w.+-]+) \(exclusive\) of 'Minecraft' \(minecraft\), but only the wrong version is present: ([\w.+-]+)/gi;
      while ((mm = reRange.exec(t)) !== null) {
        badMods.push({ name: mm[1], id: mm[2], version: mm[3], range: `${mm[4]} ~ ${mm[5]}`, actual: mm[6] });
      }
    }
    if (badMods.length) {
      const seen = new Set();
      e.badMods = badMods.filter((m) => {
        const k = `${m.id}@${m.version}@${m.actual}`;
        if (seen.has(k)) return false;
        seen.add(k);
        return true;
      });
      e.type = "fabric_version_mismatch";
      e.actualMc = e.badMods[0].actual;
      const pair = t.match(/模组 '(.+?)' \(([\w.-]+)\)[^\n]{0,120}?与 模组 '(.+?)' \(([\w.-]+)\) 的 ([^\n，。]{1,40}?) 不兼容，但已经安装了的版本是 ([\w.+-]+)/);
      if (pair) {
        e.pairConflict = { aName: pair[1], aId: pair[2], bName: pair[3], bId: pair[4], range: pair[5].trim(), installed: pair[6] };
      }
    }
  }

  // 4.7e) Oculus/Iris 阴影渲染空指针
  if (!e.type &&
      /net\.coderbot\.iris\.pipeline\.ShadowRenderer/i.test(t) &&
      /NullPointerException/i.test(t) &&
      /LevelRenderer\.m_109828_\(\)" is null|renderTerrainShadows/i.test(t)) {
    e.type = "iris_shadow_npe";
  }

  // 4.6b2) Fabric HARD_DEP / NEG_HARD_DEP（英文解析结果）
  if (!e.type) {
    const hard = [];
    const reHard = /HARD_DEP(?:_NO_CANDIDATE)?\s+([\w.-]+)\s+(\S+)\s*\{depends\s+([\w.-]+)\s+@\s+\[([^\]]*)\]/g;
    let hm;
    while ((hm = reHard.exec(t)) !== null) {
      hard.push({ mod: hm[1], version: hm[2], dep: hm[3], range: hm[4] });
    }
    const negs = [];
    const reNeg = /NEG_HARD_DEP\s+([\w.-]+)\s+(\S+)\s*\{breaks\s+([\w.-]+)\s+@\s+\[([^\]]*)\]/g;
    let nm;
    while ((nm = reNeg.exec(t)) !== null) {
      negs.push({ mod: nm[1], version: nm[2], other: nm[3], range: nm[4] });
    }
    if (negs.length) {
      const selfNeg = negs.some((n) => hard.some((h) => h.dep === n.mod));
      e.type = selfNeg || /但已经安装了的版本\s*[\w.+-]+\s*不对/.test(t) ? "fabric_version_mismatch" : "fabric_conflict";
      e.conflicts = negs.map((n) => ({
        a: n.mod, aId: n.mod, b: n.other, bId: n.other,
        range: n.range, installed: n.version, kind: "pair",
      }));
      for (const h of hard) {
        e.conflicts.push({
          a: h.mod, aId: h.mod, b: h.dep, bId: h.dep,
          range: h.range, installed: negs[0].version, kind: "dep",
        });
      }
    } else if (hard.length) {
      const byDep = new Map();
      for (const h of hard) {
        if (!byDep.has(h.dep)) byDep.set(h.dep, []);
        const arr = byDep.get(h.dep);
        if (!arr.some((x) => x.mod === h.mod && x.range === h.range)) arr.push(h);
      }
      const multi = Array.from(byDep.entries()).filter(([, arr]) => arr.length > 1);
      if (multi.length) {
        const wrongVer = /但已经安装了的版本\s*([\w.+-]+)\s*不对/.test(t);
        if (wrongVer) {
          const firstBad = multi[0][1][0];
          e.type = "version_mismatch";
          e.modId = firstBad.mod;
          e.target = firstBad.dep;
          e.expected = firstBad.range;
          e.actual = t.match(/但已经安装了的版本\s*([\w.+-]+)\s*不对/)[1];
          recoverMaskedVersions(e, t);
        } else {
          e.type = "fabric_conflict";
          e.conflicts = multi.flatMap(([dep, arr]) => arr.map((h) => ({
            a: h.mod, aId: h.mod, b: dep, bId: dep,
            range: h.range, installed: arr[arr.length - 1].version, kind: "dep",
          })));
        }
      } else {
        e.type = "missing_dep";
        const first = hard[0];
        e.modName = first.mod;
        e.modId = first.mod;
        e.depId = first.dep;
        e.depRange = first.range === "*" ? "" : first.range;
        e.deps = Array.from(byDep.keys()).map((dep) => {
          const row = byDep.get(dep)[0];
          return { id: dep, modId: row.mod, range: row.range === "*" ? "" : row.range };
        });
      }
    }
  }

  // 4.6c) Fabric 模组之间的版本冲突（与游戏版本无关）
  if (!e.type && !/需要 'Minecraft' \(minecraft\)/i.test(t)) {
    const conflicts = [];
    const rePair = /模组 '(.+?)' \(([\w-]+)\)[^\n]{0,100}?与 模组 '(.+?)' \(([\w-]+)\) 的 ([^\n，。]{1,40}?) 不兼容，但已经安装了的版本是 ([\w.+-]+)/g;
    let cm;
    while ((cm = rePair.exec(t)) !== null) {
      conflicts.push({ a: cm[1], aId: cm[2], b: cm[3], bId: cm[4], range: cm[5].trim(), installed: cm[6], kind: "pair" });
    }
    const reDep = /模组 '(.+?)' \(([\w-]+)\)[^\n]{0,100}?需要 模组 '(.+?)' \(([\w-]+)\) 的 ([^\n，。]{1,40}?) 版本，但已经安装了的版本 ([\w.+-]+) 不对/g;
    while ((cm = reDep.exec(t)) !== null) {
      conflicts.push({ a: cm[1], aId: cm[2], b: cm[3], bId: cm[4], range: cm[5].trim(), installed: cm[6], kind: "dep" });
    }
    if (conflicts.length) {
      e.type = "fabric_conflict";
      e.conflicts = conflicts;
    }
  }

  // 4.8) ClassCastException：模组之间 ABI/版本不匹配
  if (!e.type) {
    const cc = t.match(/class ([\w.$]+) cannot be cast to class ([\w.$]+)|([\w.$]+) cannot be cast to (?:class )?([\w.$]+)/i);
    if (cc) {
      e.type = "class_cast";
      e.fromClass = cc[1] || cc[3];
      e.toClass = cc[2] || cc[4];
      const idx = t.search(/class [\w.$]+ cannot be cast to class/i);
      const tail = idx >= 0 ? t.slice(idx, idx + 5000) : t;
      const owner = tail.match(/TRANSFORMER\/([\w-]+)@/i);
      if (owner) e.castMod = owner[1];
      const modVer = tail.match(/TRANSFORMER\/[\w-]+@([\w.+-]+)/i);
      if (modVer) e.castModVer = modVer[1];
      const target = tail.match(/is in module ([\w-]+)@/i);
      if (target) e.castTarget = target[1];
      const targetVer = tail.match(/is in module [\w-]+@([\w.+-]+)/i);
      if (targetVer) e.castTargetVer = targetVer[1];
      // MixinExtras 自身在预转换阶段把注解节点类型搞错（ArrayList 当 AnnotationNode）
      if (/FactoryRedirectWrapperMixinTransformer/.test(t)
        && /java\.util\.(?:ArrayList|HashMap|HashSet)/.test(e.fromClass || "")
        && /org\.objectweb\.asm\.tree\.AnnotationNode/.test(e.toClass || "")) {
        e.castMixinExtras = true;
        const mt = t.match(/Mixin transformation of ([\w.$]+) failed/i);
        if (mt) e.targetClass = mt[1];
        const xv = t.match(/mixinextras-(?:[\w.]*-)?(\d+\.\d+\.\d+)[-\w]*\.jar/i)
          || t.match(/MixinExtrasServiceImpl\(version=([\d.]+)\)/i);
        if (xv) e.mixinExtrasVer = xv[1];
        const xj = t.match(/(mixinextras-[\d.]+[-\w]*\.jar)/i);
        if (xj) e.mixinExtrasJar = xj[1];
        const cs = t.indexOf("FactoryRedirectWrapperMixinTransformer");
        const ms = t.indexOf("MixinTransformerError");
        const mid = cs > ms && ms >= 0 ? t.slice(ms, cs) : t.slice(Math.max(0, cs - 4000), cs);
        const seg = Array.from(mid.matchAll(/at\s+([a-z][\w$]*(?:\.[\w$]+)+)[\w.$]*\([\w$]+\.java:\d+\)\s*~?\[([^\]]+\.jar)/gi))
          .find((f) => !/^(?:org\.spongepowered|com\.llamalad7|net\.fabricmc|net\.minecraft|java\.|com\.modrinth)/.test(f[1]));
        if (seg) {
          e.mixinCaller = seg[1].split(".").slice(0, 2).join(".");
          e.mixinJar = seg[2].split(/[\\/]/).pop();
        }
        e.modId = e.mixinCaller;
        e.type = "mixin"; 
        delete e.suspectPage;
      }
    }
  }

  // 4.8d) 原版网络包处理器里的空指针（SPacketEntity.getEntity / SPacketEntityProperties 等实体同步包）
  if (!e.type && /NetHandlerPlayClient\.handleEntity\w*|SPacketEntity(?:HeadLook)?\.getEntity/i.test(t)) {
    const ne = t.match(/Caused by:\s*(?:java\.lang\.)?NullPointerException[\s\S]{0,600}?at\s+(?:net\.minecraft\.client\.network\.)?NetHandlerPlayClient\.(handleEntity\w+)/i);
    const seg = ne ? t.slice(ne.index, ne.index + 1600) : t;
    const pk = seg.match(/at\s+((?:net\.minecraft\.network\.play\.server\.)?(SPacketEntity\w*|S\w+)\.(?:processPacket|getEntity))(?:\(|\s|$)/i);
    if (ne || (/Error executing task/i.test(t) && /SPacketEntity(?:HeadLook)?\.getEntity/i.test(t))) {
      e.type = "entity_desync_npe";
      e.entityHandler = ne ? ne[1] : "handleEntityMovement";
      if (pk) {
        e.entityPacket = pk[2];
        e.entityPacketRaw = /net\.minecraft/.test(pk[1]) ? pk[1] : `net.minecraft.network.play.server.${pk[1]}`;
      } else {
        e.entityPacket = /SPacketEntityHeadLook/.test(t) ? "SPacketEntityHeadLook" : "SPacketEntity";
      }
      const mv = t.match(/Minecraft Version:\s*([\w.]+)/i) || t.match(/MC:\s*([\w.]+)/i);
      if (mv) e.mcVersion = mv[1];
    }
  }

  // 4.8e) Loader/ASM 太旧，读不了 Java 25 的 class file
  if (!e.type) {
    const mv = t.match(/Unsupported class file major version (\d+)/i);
    if (mv && /org\.objectweb\.asm|McVersionLookup|fabric-loader/i.test(t)) {
      const mt = t.match(/Mixin transformation of ([\w.$]+) failed/i);
      e.type = mt ? "java_too_new" : "loader_too_old";
      e.classMajor = mv[1];
      if (mt) e.mixinTarget = mt[1];
      const lv = t.match(/fabric-loader(?:\/|-)([\d.]+)/i);
      if (lv) e.loaderVersion = lv[1];
    }
  }

  // 4.9) UnsupportedClassVersionError：Java 版本低于模组/游戏要求
  if (!e.type) {
    const cv = t.match(/class file version (\d+)(?:\.\d+)?[\s\S]{0,120}?class file versions up to (\d+)/i);
    if (cv) {
      e.type = "class_version";
      e.requiredClass = Number(cv[1]);
      e.currentClass = Number(cv[2]);
    }
  }

  // 4.9b) 游戏跑在新 Java 上，Mixin/ASM 读不懂 JDK 的 class 文件
  if (!e.type) {
    const jn = t.match(/Unsupported class file major version (\d+)/i);
    const mt = t.match(/Mixin transformation of ([\w.$]+) failed/i)
      || t.match(/Error loading class:\s*([\w/$]+)\s*\([^)]*Unsupported class file major version/i);
    if (jn && (mt || /Mixin apply(?: for mod \S+)? failed|ClassMetadataNotFoundException/i.test(t))) {
      e.type = "java_too_new";
      e.classMajor = Number(jn[1]);
      if (mt) e.mixinTarget = mt[1].replace(/\//g, ".");
      const jf = t.match(/java version\s+([\w.+-]+)/i) || t.match(/java\.version\s+([\w.+-]+)/i);
      if (jf) e.javaVersion = jf[1];
    }
  }

  // 4.10) 配置文件被其它程序占用，写入失败
  if (!e.type) {
    const lock = t.match(/FileSystemException:\s*([^\n]*?):\s*(另一个程序正在使用此文件|being used by another process|cannot access the file|进程无法访问)/i);
    if (lock) {
      e.type = "file_locked";
      e.file = lock[1].trim();
    } else if (/WritingException:\s*An I\/O error/i.test(t)) {
      // 中文系统错误可能被日志编码破坏，退回到“写入异常 + 目标配置文件”判断
      const pathHit = t.match(/FileSystemException:\s*([^\n]+?\.(?:toml|json|json5|cfg|conf|properties|yml|yaml)):/i);
      if (pathHit) {
        e.type = "file_locked";
        e.file = pathHit[1].trim();
      }
    }
  }

  // 4.11) MixinBooter 前置缺失（1.12.2 coremod 常见）
  if (!e.type && /zone[./]rong[./]mixinbooter[./]IEarlyMixinLoader/i.test(t)) {
    e.type = "missing_mixinbooter";
  }

  // 4.9b) 模组转换器把类加载打断，表现为缺类
  if (!e.type) {
    const tc = t.match(/Caused by:\s*java\.lang\.IllegalArgumentException[\s\S]{0,500}?\bat\s+([\w.$]+)\.transform(?:Class)?\(/i);
    const bc = t.match(/(?:NoClassDefFoundError|ClassNotFoundException):\s*([\w/$]+)/);
    if (tc && bc) {
      const cls = bc[1].replace(/\//g, ".");
      const parts = tc[1].split(".");
      const skip = new Set(["dev", "com", "net", "org", "io", "me", "cn", "top"]);
      e.type = "transformer_conflict";
      e.transformerClass = tc[1];
      e.transformerMod = skip.has(parts[0]) ? parts[1] || parts[0] : parts[0];
      e.brokenClass = cls;
      if (/angelica/i.test(t)) e.angelica = true;
    }
  }

  // 4.9c) 材质图集放不下（StitcherException）
  if (!e.type) {
    const st = t.match(/StitcherException:\s*Unable to fit:\s*(\S+)\s*-\s*size:\s*([\dx]+)/i);
    if (st) {
      e.type = "stitcher";
      e.texture = st[1];
      e.textureSize = st[2];
    }
  }

  // 4.9d) 模组在配置加载前读取配置
  if (!e.type && /Cannot get config value before config is loaded/i.test(t)) {
    const idx = t.search(/ModConfigSpec\$ConfigValue\.get/);
    const tail = idx >= 0 ? t.slice(idx, idx + 2500) : t;
    const re = /at\s+TRANSFORMER\/([\w-]+)@[^\n]*?\/?([\w.$]+)\.([\w$<>]+)\(/g;
    const skip = new Set(["minecraft", "neoforge", "forge", "fmlcore", "fmlloader", "bootstraplauncher", "securejarhandler"]);
    let cm;
    while ((cm = re.exec(tail)) !== null) {
      if (skip.has(cm[1])) continue;
      e.type = "config_early";
      e.modId = cm[1];
      e.cls = cm[2].split(".").pop();
      e.method = cm[3];
      break;
    }
  }

  // 4.9e) ModernFix 动态资源缓存 NPE
  if (!e.type && /org\.embeddedt\.modernfix\.dynresources\.DynamicModelSystem/i.test(t) && /NullPointerException/i.test(t)) {
    e.type = "modernfix_dynamic";
    const em = t.match(/-- Entity being extracted --[\s\S]{0,300}?Entity Type:\s*([^\s(]+)/i);
    if (em) e.entityType = em[1];
  }

  // 4.9f) Kilt 混合加载器（Fabric 注入 Forge 模组）
  if (!e.type && /KnotClassLoader, you fool|loaded by kilt|kilt_forge_injects|Injecting loaded Knit mods into Fabric/i.test(t) &&
      /Minecraft has crashed|NoClassDefFoundError|ExceptionInInitializerError|Reported exception/i.test(t)) {
    e.type = "kilt_hybrid";
  }

  // 4.9g) 旧版启动器的 LWJGL 缺少 SDL3
  if (!e.type) {
    const cacioSdlFailure = /sun\/java2d\/SurfaceManagerFactory/.test(t)
      && /CTCJavaAgent|CTCGraphicsEnvironment|caciocavallo/i.test(t);
    const sdl = !cacioSdlFailure && t.match(/Failed to locate library:\s*(libSDL3[^\s\]]*)|NoClassDefFoundError:\s*Could not initialize class org\.lwjgl\.sdl\.SDL|(?:NoClassDefFoundError|ClassNotFoundException):\s*org[/.]lwjgl[/.]sdl[/.]SDL(?:Platform)?/i);
    if (sdl) {
      e.type = "old_lwjgl_sdl";
      e.missingLib = sdl[1] || "libSDL3.so";
      e.sdlUnsatisfied = /java\.lang\.UnsatisfiedLinkError:\s*Failed to locate library:\s*libSDL3/i.test(t);
      if (e.fclVersionCode && Number(e.fclVersionCode) <= 1326) e.suspectPage = "native-link-libsdl3-so";
    }
  }

  // 4.9h) 模组 jar 损坏（Missing fallback icons）
  if (!e.type && /Missing fallback icons\. The mod is damaged/i.test(t)) {
    e.type = "damaged_mod_assets";
    const frameMod = t.match(/Missing fallback icons[^\n]*\n\s*at\s+TRANSFORMER\/([\w-]+)@/i);
    if (frameMod) {
      e.modId = frameMod[1];
    } else {
      const frameJar = t.match(/Missing fallback icons[^\n]*\n\s*at\s+[^\n]*?~\[([^\]%]+?\.jar)/i);
      const i = t.search(/Missing fallback icons/i);
      const tail = i >= 0 ? t.slice(i, i + 1200) : t;
      const jm = frameJar || tail.match(/~\[([^\]%]+?\.jar)/);
      if (jm) e.modId = modFromJar(jm[1]);
    }
  }

  // 4.9i) 语言提供器装错加载器变体（+neoforge 放进 Forge）
  if (!e.type && /--fml\.forgeVersion/i.test(t)) {
    const sc = t.match(/ServiceConfigurationError:[^\n]*?Provider\s+([\w.$]+)\s+not found/i);
    const nf = t.match(/([\w.-]+)\+neoforge\s*\|\s*([\w-]+)\s*\|/i);
    if (sc && nf) {
      e.type = "wrong_loader_variant";
      e.provider = sc[1];
      e.modId = nf[2];
      e.jarName = nf[1];
    }
  }

  // 4.9j) 窗口最小化导致渲染表面丢失（有 hs_err 时让位给原生崩溃）
  if (!e.type && /SurfaceException:\s*Cannot acquire minimized window/i.test(t) && !/A fatal error has been detected/i.test(t)) {
    e.type = "surface_minimized";
  }

  // 4.9k) Iris 在未关闭的 render pass 里写纹理（26.x renderpearl）
  if (!e.type && /Close the existing render pass before performing additional commands/i.test(t) && /renderpearl/i.test(t)) {
    e.type = "renderpearl_pass";
    if (/irisshaders|iris/i.test(t)) e.iris = true;
    const pw = t.match(/at\s+(?:[\w-]+\/\/)?([\w.$]*FrontendCommandEncoder\.writeToTexture)\(/);
    if (pw) e.passWriter = pw[1];
    const pc = t.match(/at\s+(?:[\w-]+\/\/)?((?:com\.seibel\.distanthorizons|net\.caffeinemc|net\.irisshaders)[\w.$]+\.[\w$]+)\(/);
    if (pc) e.passCaller = pc[1];
    const dh = t.match(/(com\.seibel\.distanthorizons[\w.$]*)/);
    if (dh) e.dhClass = dh[1];
  }

  // 4.9k) renderpearl 后处理绘制参数 bufferView 为空
  if (!e.type && /because "bufferView" is null/i.test(t) && /renderpearl/i.test(t)) {
    e.type = "renderpearl_npe";
    const pm = t.match(/at\s+(?:[\w-]+\/\/)?([\w.$]*PostChainsManager\.[\w$]+)\([^)]*\)/);
    if (pm) e.postChainCaller = pm[1];
  }

  // 4.9k2) Iris 的 samplers 静态数组未初始化：Voxy 在渲染不透明层时清 sampler
  if (!e.type && /IrisRenderSystem\.samplers"\s+is\s+null/i.test(t)) {
    e.type = "iris_sampler_npe";
    const npeLine = t.match(/NullPointerException:\s*([^\n]+)/);
    if (npeLine) e.npe = npeLine[1].trim().slice(0, 200);
    const caller = t.match(/at\s+(?:[\w-]+\/\/)?(me\.cortex\.voxy[\w.$]+\.[\w$]+)\(/) ||
      t.match(/at\s+(?:[\w-]+\/\/)?((?:me\.cortex\.voxy|net\.irisshaders\.iris)[\w.$]+\.[\w$]+)\(/);
    if (caller) e.irisCaller = caller[1];
    const vv = t.match(/^[^\n]*\b(voxy)\s+([\w.+-]+)/m);
    if (vv) e.voxyVer = vv[2];
    const iv = t.match(/^[^\n]*\b(iris)\s+([\w.+-]+)/m);
    if (iv) e.irisVer = iv[2];
  }

  // 4.9k3) render type 缺少 OIT 管线
  if (!e.type && /does not have OIT pipelines set up/i.test(t)) {
    e.type = "render_type_oit";
    const ise = t.match(/IllegalStateException:\s*([^\n]+)/);
    if (ise) e.npe = ise[1].trim().slice(0, 200);
    const rt = t.match(/Render type\s+([\w:.-]+)\s+does not have/i);
    if (rt) e.renderType = rt[1];
  }

  // 4.9l) classpath 里重复的 ASM
  if (!e.type && /duplicate ASM classes found on classpath/i.test(t)) {
    e.type = "duplicate_asm";
    const jars = Array.from(t.matchAll(/([\w.-]+\.jar)!?\/org\/objectweb\/asm\//g)).map((m) => m[1]);
    e.asmJars = Array.from(new Set(jars));
  }

  // 4.9l1) MixinExtras 兼容级别高于当前 Java / ASM，直接崩在启动
  if (!e.type) {
    const cl = t.match(/The requested compatibility level JAVA_(\d+) could not be set\. Level is not supported by the active JRE or ASM version \(Java ([\d.]+), ASM ([\d.]+)/i);
    if (cl) {
      e.type = "mixin_compat_java";
      e.compatLevel = cl[1];
      e.javaVersion = cl[2];
      e.asmVersion = cl[3];
      e.suspectPage = "unsupported-class-version";
    }
  }

  // 4.9l2) Mod loading issue 里要求更高的加载器版本
  if (!e.type) {
    const lr = t.match(/Failure message: Mod ([\w-]+) requires (neoforge|forge) ([\d.]+) or above[\s\S]{0,200}?Currently, \2 is ([\d.]+)/i);
    if (lr) {
      e.type = "version_mismatch";
      e.target = lr[2].toLowerCase();
      e.modId = lr[1];
      e.expected = `[${lr[3]},)`;
      e.actual = lr[4];
      recoverMaskedVersions(e, t);
    }
  }
  // 4.9l3) 终端颜色码被替换成 U+FFFD 的裸 ModLoadingException（没有 Failure message 前缀）
  if (!e.type && /\uFFFD/.test(t) && /requires[\s\S]{0,80}?or above/i.test(t)) {
    const tn = t.replace(/\uFFFD+[0-9A-Za-z]?/g, " ");
    const br = tn.match(/Mod\s+(?:r\s+)?([\w.-]+)\s+(?:r\s+)?requires\s+(?:r\s+)?([\w.-]+)\s+(?:r\s+)?([\w.+-]+)\s+or above[\s\S]{0,120}?Currently,\s*(?:r\s+)?\2\s+(?:r\s+)?is\s+(?:r\s+)?([\w.+-]+)/i);
    if (br) {
      e.type = "version_mismatch";
      e.target = br[2].toLowerCase();
      e.modId = br[1];
      e.expected = `[${br[3]},)`;
      e.actual = br[4];
    }
  }

  // 4.9m2) 兼容补丁要的类在当前目标模组里不存在（Mod loading crash）
  if (!e.type) {
    const cm = t.match(/ModLoadingCrashException:\s*Mod loading has failed[\s\S]{0,4000}?-- Mod loading issue for:\s*([\w.-]+)\s*--[\s\S]{0,600}?Caused by 0:\s*(?:java\.lang\.)?NoClassDefFoundError:\s*([\w./$]+)/i);
    if (cm) {
      e.type = "compat_class_missing";
      e.failedMod = cm[1];
      e.missingClass = cm[2].replace(/\//g, ".");
      const mf = t.match(/Mod file:\s*([^\n]+?\.jar)/i);
      if (mf) e.modFile = mf[1].split(/[\\/]/).pop();
      const fm = t.match(/Failure message:\s*([^\n]+)/i);
      if (fm) e.failureMessage = fm[1].trim().slice(0, 140);
    }
  }

  // 4.9m) NeoForge 模组间不兼容（Mod loading issue）
  if (!e.type) {
    const rangeMismatch = t.match(/(?:^|\n)\s*-?\s*Mod\s+([\w-]+)\s+is incompatible with\s+([\w-]+)\s+(below|above)\s+([\w.+-]+)[\s\S]{0,220}?Currently,\s*\2\s+is\s+([\w.+-]+)/i);
    if (rangeMismatch) {
      e.type = "version_mismatch";
      e.modId = rangeMismatch[1];
      e.target = rangeMismatch[2];
      e.expected = rangeMismatch[3].toLowerCase() === "below"
        ? `[${rangeMismatch[4]},)`
        : `(,${rangeMismatch[4]}]`;
      e.actual = rangeMismatch[5];
    } else {
      const mi = t.match(/Mod\s+([\w-]+)\s+is incompatible with\s+([\w-]+)\s+(\S+)\s+or above[\s\S]{0,300}?Currently,\s*([\w-]+)\s+is\s+([\w.+-]+)[\s\S]{0,150}?The reason is:\s*([^\n]+)/i);
      if (mi) {
      e.type = "mod_incompatible";
      e.modId = mi[1];
      e.otherMod = mi[2];
      e.otherVersion = mi[5];
      e.reason = mi[6].trim();
      }
    }
  }

  // 4.9n) 启动目标不存在（版本 JSON / 加载器不匹配）
  if (!e.type) {
    const lt = t.match(/Cannot find launch target\s+([\w-]+)/i);
    if (lt) {
      e.type = "bad_launch_target";
      e.launchTarget = lt[1];
    }
  }

  // 4.9o) 模组 jar 文件名无法生成合法模块名
  if (!e.type && /Invalid module name/i.test(t) && /ModDirTransformerDiscoverer|automatic module/i.test(t)) {
    e.type = "invalid_module_name";
    const lm = t.match(/Loading mod:\s*([^\n]+\.jar)/i);
    if (lm) e.jarName = lm[1].trim();
  }

  // 4.9o2) ASM 读取 class 失败（通常同时伴随坏 jar）
  if (!e.type && /Unable to read a class file correctly/i.test(t)) {
    e.type = "asm_parse";
    const jar = t.match(/in the jar\s+([^\n]+?)\s+-\s+probably a corrupt zip/i);
    if (jar) {
      e.file = jar[1].trim();
      e.files = [e.file];
    }
    const entries = Array.from(t.matchAll(/There was a problem reading the entry\s+(\S+)\s+in the jar\s+([^\n]+)/gim));
    if (entries.length) {
      const pick = entries.find((m) => /corrupt zip/i.test(m[2])) || entries[0];
      e.asmEntry = pick[1];
      e.asmJar = pick[2].replace(/\s+-\s+probably a corrupt zip\s*$/i, "").trim();
      e.asmEntryCorrupt = /corrupt zip/i.test(pick[2]);
    }
    const zerr = t.match(/ZipException:\s*([^\n]+)/i);
    if (zerr) e.zipError = zerr[1].trim().slice(0, 160);
  }

  // 4.9o3) 模组的 classTweaker 命名空间与运行时不一致（旧版本模组装进新版本）
  if (!e.type && /ClassTweakerFormatException/i.test(t)) {
    e.type = "classtweaker_namespace";
    const cm = t.match(/Failed to read classTweaker file from mod\s+([\w.-]+)/i);
    if (cm) e.ctMod = cm[1];
    const ns = t.match(/Namespace \((\w+)\) does not match current runtime namespace \((\w+)\)/i);
    if (ns) {
      e.ctNamespace = ns[1];
      e.ctRuntimeNamespace = ns[2];
    }
    const cf = t.match(/line (\d+):/) || t.match(/ClassTweakerFormatException:\s*line (\d+)/i);
    if (cf) e.ctLine = cf[1];
    if (e.ctMod) {
      const simple = Array.from(t.matchAll(/^\s*([^\s|]+)\s*\|\s*([\w.-]+)\s*\|\s*([^|]+)\|/gm))
        .find((r) => r[2] === e.ctMod);
      if (simple) {
        e.ctJar = simple[1].split(/[\\/]/).pop();
        e.ctModVersion = simple[3].trim();
      } else {
        const row = Array.from(t.matchAll(/^\s*([^\s|]+\.jar)\s*\|([^|]*)\|\s*([\w.-]+)\s*\|([^|]*)\|/gm))
          .find((r) => r[3] === e.ctMod);
        if (row) {
          e.ctJar = row[1].split(/[\\/]/).pop();
          e.ctModVersion = row[4].trim();
          e.ctModName = row[2].trim();
        }
      }
    }
    const mv = t.match(/Loading Minecraft\s+([\w.-]+)\s+with/i);
    if (mv) e.mcVersion = mv[1];
  }

  // 4.9p) ZIP/JAR 文件为空或损坏
  const modJarReadFail = /Failed to read Jar file[^\n]*:\s*(?:[\w.$]+)?ZipException|[\w.$]*ZipException:[^\n]*\n\s*at [^\n]*JarFile/i.test(t);
  if ((!e.type || e.type === "zip_corrupt" || (e.type === "version_mismatch" && modJarReadFail)) && /zip file is empty|zip END header not found|invalid LOC header|invalid CEN header|probably a corrupt zip/i.test(t)) {
    e.type = "zip_corrupt";
    const rf = t.match(/Failed to read Jar file\s+([^\n]+?)\s+in mods directory/i);
    if (rf) {
      e.file = rf[1].trim();
      e.files = [e.file];
    }
    e.zipEnd = /zip END header not found/i.test(t);
    const zerr = t.match(/(?:java\.util\.zip\.)?Zip(?:Exception|Error):\s*([^\n]+)/i);
    if (zerr) {
      e.zipError = zerr[1].trim().slice(0, 160);
      e.zipClass = zerr[0].split(":")[0];
    }
    if (/invalid CEN header \(encrypted entry\)/i.test(t)) e.zipEncrypted = true;
    if (/ModpackHelper\.readModpackManifest|LocalModpackPage/i.test(t)) e.zipModpack = true;
    const bad = t.match(/There was a problem reading the entry\s+\S+\s+in the jar\s+([^\n]+?)\s+-\s+probably a corrupt zip/i);
    if (bad) {
      e.files = [bad[1].trim()];
      e.file = e.files[0];
    } else {
      const zs = Array.from(t.matchAll(/Error analyzing \[([^\]]+)\]:[\s\S]{0,240}?zip file is empty/gi)).map((m) => m[1]);
      if (zs.length) {
        e.files = Array.from(new Set(zs));
        e.file = e.files[0];
      } else {
        const p2 = t.match(/\[([^\]]+\.(?:jar|zip))\][^\n]*\n(?:[^\n]*\n){0,6}?[^\n]*zip file is empty/i);
        if (p2) {
          e.file = p2[1];
          e.files = [p2[1]];
        }
      }
    }
  }

  // 4.9q) Iris / 渲染层 attachment group 缺失
  if (!e.type) {
    const att = t.match(/no attachment group for\s+["']?([\w-]+)/i);
    if (att && /iris|oculus|renderpearl|shader/i.test(t)) {
      e.type = "iris_attachment";
      e.attachment = att[1];
    }
  }

  // 4.10c) Fabric entrypoint 初始化失败
  if (!e.type) {
    const ep = t.match(/Could not execute entrypoint stage '[^']*' due to errors, provided by '([\w.-]+)'/i);
    if (ep) {
      e.type = "fabric_entrypoint";
      e.modId = ep[1];
      const epIdx = t.search(/Could not execute entrypoint stage/i);
      const tail = epIdx >= 0 ? t.slice(epIdx, epIdx + 4000) : t;
      const ci2 = tail.match(/Caused by:\s*(?:java\.lang\.)?NoClassDefFoundError:\s*Could not initialize class\s+([\w.$]+)/i);
      if (ci2) e.entryInitClass = ci2[1];
      else {
        const mc = tail.match(/Caused by:\s*(?:java\.lang\.)?(?:NoClassDefFoundError|ClassNotFoundException):\s*([\w$/.-]+)/i)
          || tail.match(/(?:NoClassDefFoundError|ClassNotFoundException):\s*([\w$/.-]+)/i);
        if (mc && !/^Could$/i.test(mc[1])) e.missingClass = mc[1];
      }
      if (/NoClassDefFoundError:\s*icyllis\/modernui|ClassNotFoundException:\s*icyllis\.modernui/i.test(t)) {
        e.missingLib = "ModernUI";
      }
      // 入口调用原版方法但签名变了（模组为别的 MC 版本编译，游戏版本不匹配）
      const nm = tail.match(/Caused by:\s*(?:java\.lang\.)?NoSuch(?:Method|Field)Error:\s*'([^'\n]+)'/i)
        || tail.match(/Caused by:\s*(?:java\.lang\.)?NoSuch(?:Method|Field)Error:\s*([^\n]{1,200})/i);
      if (nm && !/Could not execute entrypoint/i.test(nm[1])) {
        e.entryNoSuchMethod = nm[1].trim().slice(0, 220);
        const nidx = tail.indexOf(nm[0]);
        const after = nidx >= 0 ? tail.slice(nidx, nidx + 600) : '';
        const fr = after.match(/at\s+[\w.$/]*?\/([\w.$]+?)\.([\w$]+|<\w+>)\s*\([\w$]+\.java:\d+\)/)
          || after.match(/at\s+([\w.$]+?)\.([\w$]+|<\w+>)\s*\([\w$]+\.java:\d+\)/);
        if (fr) {
          e.entryFrameClass = fr[1];
          e.entryFrameMethod = fr[2];
        }
      }
      // 当前游戏版本 & 该模组在依赖树里声明的 MC 版本
      const gv = t.match(/(?:Minecraft\s+)?Version:\s*(1\.\d+(?:\.\d+)?)/i) || t.match(/--version\s+(?:fabric-loader-[\d.]+-)?(1\.\d+(?:\.\d+)?)/i)
        || t.match(/fabric-loader-[\d.]+-(1\.\d+(?:\.\d+)?)/i);
      if (gv) e.mcVersion = gv[1];
      const dep = t.match(new RegExp(`-\\s+${ep[1].replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s+([\\w.+-]+)`));
      if (dep) {
        const tgt = dep[1].match(/mc(1\.\d+(?:\.\d+)?)/i);
        if (tgt) e.modMcTarget = tgt[1];
      }
    }
  }

  // 4.10c3) 启动器自带的 Java 本地库符号解析失败（Amethyst / HarmonyOS 的 ELF_LOADER）
  if (!e.type && /\[ELF_LOADER\][^\n]*undefined (?:system|global) symbol/i.test(t) && /window-create-failed/i.test(t)) {
    e.type = "launcher_elf_loader";
    const es = t.match(/\[ELF_LOADER\]\s*([^\n]*\b[\w.-]+\.so:\s*undefined (?:system|global)?\s*symbol[^\n]*)/i)
      || t.match(/\[ELF_LOADER\]\s*([^\n]*undefined (?:system|global) symbol[^\n]*)/i);
    if (es) e.elfSymbol = es[1].trim().slice(0, 160);
    const mf = t.match(/window-create-failed[^\n]*/i);
    if (mf) e.windowError = mf[0].trim().slice(0, 80);
    const jv = t.match(/java\.version\s+([\w.+-]+)/);
    if (jv) e.javaVersion = jv[1];
  }

  // 4.10d) FCL 启动器自身 Java 崩溃（Android Surface 等）
  if (!e.type && /com\.tungsten\.fcl\.|com\.mio\.util\.DisplayUtil/i.test(t)) {
    const sm = t.match(/NoSuchMethodError:\s*No (?:virtual|static) method\s+([\w$]+)\([^)]*\)[^\n]*?in class L?([\w.$/]+);/i);
    if (sm) {
      e.type = "fcl_launcher_crash";
      e.method = sm[1];
      e.androidClass = sm[2].replace(/\//g, ".").split(".").pop();
    }
  }

  // FCL Core / 下载页自己的异常不是 Minecraft 模组崩溃。
  if (!e.type) {
    const fc = t.match(/((?:java\.lang\.)?(?:NullPointerException|IllegalStateException|IllegalArgumentException):[^\n]+)[\s\S]{0,800}?\bat\s+(com\.tungsten\.fcl(?:core)?(?:\.[\w$]+)+)\.(?:<init>|[\w$]+)\(/i);
    if (fc) {
      e.type = "fcl_internal_crash";
      e.fclError = fc[1].trim().slice(0, 220);
      e.fclFrame = fc[2];
    }
  }

  // 4.10g) 旧版 FCL 的 Cacio 兼容层不支持 Java 25
  // 已经越过加载器、进入游戏后崩在别处的日志，不能只凭启动那一条 CNFE 判成启动失败
  if (!e.type
    && /sun\/java2d\/SurfaceManagerFactory/.test(t)
    && /CTCJavaAgent|CTCGraphicsEnvironment|caciocavallo/i.test(t)
    && !/Loading Minecraft\s+\S+\s+with\s+(?:Fabric|Forge|NeoForge|Quilt)/i.test(t)) {
    e.type = "old_fcl_cacio";
    const ldr = /26\.3-Forge/.test(t) ? "26.3-Forge" : /net\.neoforged/.test(t) ? "net.neoforged" : "";
    if (/NoClassDefFoundError:\s*org\/lwjgl\/sdl\/SDLPlatform|SDL Platform:\s*~~ERROR~~|ClassNotFoundException:\s*org\.lwjgl\.sdl\.SDLPlatform/i.test(t)) {
      e.cacioCascade = `随后 fillReport 又因 NoClassDefFoundError: org/lwjgl/sdl/SDLPlatform（Caused by: ClassNotFoundException）${ldr ? `卡在 ${ldr} 阶段` : "卡在启动阶段"}，崩溃报告的 SDL Platform 一栏也报这个类缺失`;
    } else if (/because "this\.rendererFuture" is null/.test(t)) {
      e.cacioCascade = `随后 ${ldr || "加载器"} 错误界面又因 NullPointerException: Cannot invoke "java.util.concurrent.Future.get(long, java.util.concurrent.TimeUnit)" because "this.rendererFuture" is null 二次崩溃`;
    }
  }

  // 4.10h) Java 运行时损坏（核心类缺失或 java.instrument 模块缺失）
  if (!e.type && /Error occurred during initialization of VM/i.test(t)) {
    if (/NoClassDefFoundError:\s*java\/lang\/Object/i.test(t)) {
      e.type = "jvm_broken";
      const ins = t.match(/^# Instance:\s*(.+)$/im);
      if (ins) e.instance = ins[1].trim();
    } else if (/Could not find agent library instrument|Module java\.instrument may be missing|Can't find dependent libraries/i.test(t)) {
      e.type = "jvm_broken";
      e.javaModule = "java.instrument";
      const ins = t.match(/^# Instance:\s*(.+)$/im);
      if (ins) e.instance = ins[1].trim();
    }
  }

  // 4.11a) 启动器只报 unable to launch，没有 Java 异常
  // 若同一份日志后面已有 hs_err / 原生崩溃，摘要只是启动器层面的记录，让位给真实崩溃
  if (!e.type
    && /Summarize:\s*Application error, unable to launch/i.test(t)
    && !/(?:#\s*A fatal error has been detected|Problematic frame:|hs_err_pid\d+\.log|\b(?:SIGSEGV|SIGABRT|SIGILL|SIGBUS)\b)/i.test(t)) {
    e.type = "launcher_abort";
    const code = t.match(/exit code\s*=\s*(\d+)/i);
    if (code) e.exitCode = Number(code[1]);
    const jv = t.match(/^Java Version:\s*([^\n]+)/im);
    if (jv) e.javaVersion = jv[1].trim();
    const fv = t.match(/^FCL Version Code:\s*(\d+)/im);
    if (fv) e.fclVersionCode = fv[1].trim();
  }

  // 4.11a2) JVM 不认识启动参数 / 堆参数非法
  if (!e.type && /Unrecognized (?:VM )?option|Invalid maximum heap size|Could not create the Java Virtual Machine/i.test(t)) {
    const joRaw = t.match(/Unrecognized (?:VM )?option:?\s*'?([^\s'\n]+)'?/i)
      || t.match(/Improperly specified VM option\s*'([^'\n]+)/i)
      || t.match(/Invalid maximum heap size:?\s*'?([^\s'\n]+)'?/i);
    // 参数名本身被打乱或超长时只保留可读前缀，避免把整行乱码当参数名
    const jo = joRaw;
    // 参数名里混进非 ASCII 乱码说明启动器里的参数被写坏了
    if (jo && /[^\x20-\x7e]/.test(jo[1])) {
      e.jvmOptionGarbled = true;
      e.jvmOptionRaw = jo[1].replace(/[^\x20-\x7e].*$/, "");
    }
    if (jo) {
      e.type = "jvm_option_invalid";
      e.jvmOption = jo[1].trim();
      if (/Improperly specified VM option/i.test(t)) e.jvmOptionMalformed = true;
      const js = t.match(/Did you mean\s*'([^']+)'/i);
      if (js) e.jvmSuggestion = js[1];
      const jv = t.match(/JVM identified as[^\n]*?(\d+\.\d[\w.+-]*)/i) || t.match(/java version\s+(\d+\.\d[\w.+-]*)/i);
      if (jv) e.javaVersion = jv[1];
      if (!e.javaVersion) {
        // 日志里没有 java version 行时，从运行时路径 app_runtime/java/jreXX 推断大版本
        const jp = t.match(/app_runtime\/java\/(?:jre|jdk|java-?)(\d+)/i) || t.match(/JAVA_HOME=[^\n]*\/(?:jre|jdk|java-?)(\d+)/i);
        if (jp) e.javaVersion = jp[1];
      }
      e.suspectPage = "jvm-option-invalid";
    } else if (/Could not create the Java Virtual Machine/i.test(t)) {
      e.type = "jvm_broken";
      e.vmReason = "Could not create the Java Virtual Machine";
      const rt = t.match(/Java Runtime:\s*([^\n]+)/i);
      if (rt) e.javaRuntime = rt[1].trim();
      const mi = t.match(/Minecraft Info:\s*([^\n]+)/i);
      if (mi) e.mcVersion = mi[1].trim();
      if (!e.javaVersion) {
        const jv = t.match(/JVM identified as[^\n]*?(\d+\.\d[\w.+-]*)/i) || t.match(/java version\s+(\d+\.\d[\w.+-]*)/i);
        if (jv) e.javaVersion = jv[1];
      }
    }
  }

  // 4.11a2b) 启动器自身数据库损坏（SQLite I/O，游戏还没开始）
  if (!e.type && /SQLiteDiskIOException|SQLITE_IOERR_SHMSIZE|disk I\/O error \(code \d+/i.test(t)) {
    e.type = "launcher_sqlite_io";
    const se = t.match(/(android\.database\.sqlite\.SQLite\w*Exception):\s*([^\n]{0,180})/);
    if (se) {
      e.dbError = se[1];
      e.dbMessage = se[2].trim();
    }
    const dv = t.match(/^Device:\s*([^\n]+)/m);
    if (dv) e.device = dv[1].trim();
    const osv = t.match(/^OS version:\s*([^\n]+)/m);
    if (osv) e.osVersion = osv[1].trim();
    e.suspectPage = "launcher-sqlite-io";
  }

  // 4.11a2c) 新版 Vulkan 渲染后端的信号量等待超时（in-game）
  if (!e.type && /waiting for VK semaphore|VK semaphore: Queue|VulkanCommandEncoder[^\n]*submit/i.test(t)) {
    e.type = "vulkan_semaphore_timeout";
    const vk = t.match(/(IllegalStateException):\s*(\d+s timeout reached when waiting for VK semaphore[^\n]*)/i);
    if (vk) {
      e.vkError = vk[1];
      e.vkMessage = vk[2].trim().slice(0, 160);
    }
    const gb = t.match(/Using graphics backend Vulkan, using drivers:\s*([^\n]+)/i);
    if (gb) e.vkDriver = gb[1].trim();
    e.suspectPage = "vulkan-semaphore-timeout";
  }

  // 4.11a2c2) Vulkan 后端枚举物理设备失败（启动阶段，随后常常连带 pipeline 缺失）
  if (!e.type && /VK_ERROR_INITIALIZATION_FAILED[\s\S]{0,120}?Failed to get number of physical devices|Failed to get number of physical devices/i.test(t)) {
    e.type = "vulkan_device_init";
    const ve = t.match(/BackendCreationException:\s*([^\n]+)/i);
    if (ve) e.vkMessage = ve[1].trim().slice(0, 160);
    const vf = t.match(/at\s+(?:[\w-]+\/\/)?([\w.$]*VulkanBackend\.findPhysicalDevice)\(/);
    if (vf) e.vkFrame = vf[1];
    const pl = t.match(/Failed to find or load pipeline\s+([\w:./-]+)/i);
    if (pl) e.pipelineId = pl[1];
    e.suspectPage = "vulkan-backend-init-warning";
  }

  // 4.11a2d) JPMS 模块缺失（FindException: Module X not found, required by Y）
  if (!e.type) {
    const fm = t.match(/java\.lang\.module\.FindException:\s*Module\s+([\w.]+)\s+not found(?:,\s*required by\s+([\w.]+))?/i);
    if (fm) {
      e.type = "module_missing";
      e.moduleName = fm[1];
      if (fm[2]) e.moduleRequiredBy = fm[2];
      e.suspectPage = "resolutionexception";
    }
  }

  // 4.11a2d2) 两个模块导出同一个包给目标模组（Split package，常见于 Sodium 0.8 beta 拆分模块）
  if (!e.type) {
    const sp = t.match(/java\.lang\.module\.ResolutionException:\s*Modules\s+([\w.]+)\s+and\s+([\w.]+)\s+export package\s+([\w.$]+)\s+to module\s+([\w.]+)/i);
    if (sp) {
      e.type = "module_split_package";
      e.splitModA = sp[1];
      e.splitModB = sp[2];
      e.splitPackage = sp[3];
      e.splitTarget = sp[4];
    }
  }

  // 4.11a2e) FCL 启动器界面在 Activity 失效后弹窗（BadTokenException）
  if (!e.type && /android\.view\.WindowManager\$BadTokenException|BadTokenException:\s*Unable to add window/i.test(t)) {
    e.type = "launcher_ui_token";
    const fr = t.match(/at\s+(com\.tungsten\.fcl\.[\w.$]+)\(/);
    if (fr) e.uiFrame = fr[1];
    const dv = t.match(/^Device:\s*([^\n]+)/m);
    if (dv) e.device = dv[1].trim();
    e.suspectPage = "launcher-badtoken-window";
  }

  // 4.11a2e1) 联合文件系统里找不到模组资源路径（jar 里缺文件）
  if (!e.type) {
    const uf = t.match(/UnionFileSystem\$NoSuchFileException:\s*([^\s\n]+)/);
    if (uf) {
      e.type = "asset_path_missing";
      e.assetPath = uf[1].slice(0, 200);
      const am = e.assetPath.match(/^assets\/([\w.-]+)\//);
      if (am) e.modId = am[1];
      e.suspectPage = "damaged-mod-assets";
    }
  }

  // 4.11a2e2) 启动器切换光标模式时控件为空（android.view.View.requestFocus NPE）
  if (!e.type && /android\.view\.View\.requestFocus\(\)' on a null object reference/i.test(t)) {
    e.type = "launcher_ui_npe";
    const f2 = t.match(/at\s+(com\.tungsten\.fcl\.[\w.$]+)\(/);
    if (f2) e.uiFrame = f2[1];
    const d2 = t.match(/^Device:\s*([^\n]+)/m);
    if (d2) e.device = d2[1].trim();
    const bv = t.match(/^Build version:\s*([^\n]+)/m);
    if (bv) e.buildVersion = bv[1].trim();
    e.suspectPage = "launcher-badtoken-window";
  }

  // 4.11a2e3) 宿主 Activity 没有 AppCompat 主题，FCL 的 FCLAlertDialog/FCLDialog（继承 AppCompatDialog）一 setContentView 就抛 IllegalStateException
  if (!e.type && /You need to use a Theme\.AppCompat theme \(or descendant\) with this activity/i.test(t)) {
    e.type = "launcher_theme_appcompat";
    // 报错 Activity：优先取 Unable to start activity ComponentInfo{pkg/activity} 的 activity，其次取 ...Activity.performCreate 上一帧
    const ci = t.match(/ComponentInfo\{([\w.]+)\/([\w.$]+)\}/);
    if (ci) {
      e.hostPackage = ci[1];
      e.hostActivity = ci[2];
    }
    if (!e.hostActivity) {
      const pa = t.match(/at\s+([\w.$]+Activity)\.(?:performCreate|onCreate)\(/);
      if (pa) e.hostActivity = pa[1];
    }
    // FCL 自己的弹窗类（com.tungsten.fcl 或 com.tungsten.fcllibrary）
    const fdl = t.match(/at\s+((?:com\.tungsten\.fcl(?:library)?\.)[\w.$]+)\.<init>\(/);
    if (fdl) e.fclDialog = fdl[1];
    if (!e.fclDialog) {
      const fd2 = t.match(/at\s+((?:com\.tungsten\.fcl(?:library)?\.)[\w.$]+)\(/);
      if (fd2) e.fclDialog = fd2[1];
    }
    const dv3 = t.match(/^Device:\s*([^\n]+)/m);
    if (dv3) e.device = dv3[1].trim();
    const os3 = t.match(/^OS version:\s*([^\n]+)/m);
    if (os3) e.osVersion = os3[1].trim();
    const bv3 = t.match(/^Build version:\s*([^\n]+)/m);
    if (bv3) e.buildVersion = bv3[1].trim();
    e.suspectPage = "launcher-theme-appcompat";
  }

  // 4.11a2f) 启动器崩溃窗口用 GTK 主题，平台不支持（Android/精简 Linux 没有 GTK）
  if (!e.type && /UnsupportedLookAndFeelException[\s\S]{0,200}?GTKLookAndFeel|GTKLookAndFeel[^\n]{0,120}not supported on this platform/i.test(t)) {
    e.type = "unsupported_look_feel";
    const lf = t.match(/UnsupportedLookAndFeelException:\s*\[([^\]\n]+)\]/);
    if (lf) e.lafName = lf[1].trim().slice(0, 120);
    const sf = t.match(/at\s+([\w.$]+)\.open\([\w$]+\.java:\d+\)/);
    if (sf) e.sentinelFrame = sf[1];
  }

  // 4.11a3) Forge 找不到核心 jar（Invalid paths argument）
  if (!e.type) {
    const cj = t.match(/Invalid paths argument, contained no existing paths:\s*\[([^\]\n]+)\]/i);
    if (cj) {
      e.type = "core_jar_missing";
      e.corePath = cj[1].trim().slice(0, 240);
      e.suspectPage = "ioexception";
    }
  }

  // 4.11a4) Quilt Loader 错误 GUI 通信失败（Forked communication failure）
  if (!e.type && /Quilt Loader Version:|org\.quiltmc\.loader/i.test(t) && /Forked communication failure|LoaderGuiException/i.test(t)) {
    e.type = "quilt_gui_crash";
    const qv = t.match(/Quilt Loader Version:\s*([^\n]+)/i);
    if (qv) e.quiltVersion = qv[1].trim();
    const cp = t.match(/original crash report\s+([^\n]+?\.txt)/i);
    if (cp) e.crashPath = cp[1].trim();
    e.suspectPage = "quilt-loader-crash";
  }

  // 4.11b) 创建模组实例时缺前置库（如 GeckoLib）
  if (!e.type) {
    const fm = t.match(/Failed to create mod instance\.\s*ModID:\s*([\w.-]+)/i);
    const nc = t.match(/(?:NoClassDefFoundError|ClassNotFoundException):\s*([\w$./]+)/);
    if (fm && nc) {
      const cls = nc[1].replace(/\//g, ".");
      const libs = [
        ["software.bernie.geckolib", "geckolib", "GeckoLib"],
        ["com.tterrag.registrate", "registrate", "Registrate"],
        ["vazkii.patchouli", "patchouli", "Patchouli"],
        ["top.theillusivec4.curios", "curios", "Curios"],
        ["net.citadel", "citadel", "Citadel"],
        ["com.github.alexthe666.citadel", "citadel", "Citadel"],
      ];
      const hit = libs.find(([prefix]) => cls.startsWith(prefix));
      if (hit) {
        e.type = "missing_library";
        e.modId = fm[1];
        e.libId = hit[1];
        e.libName = hit[2];
        e.cls = cls;
      }
    }
  }

  // 4.11c) hs_err 原生崩溃：记录 Problematic frame 与内存参数
  if (!e.type) {
    let pf = t.match(/Problematic frame:\s*\n#\s*([A-Z])\s*\[([^\]+]+?)(?:\+([^\]]+))?\]/);
    if (!pf) {
      const bare = t.match(/Problematic frame:\s*\n#\s*([A-Z])\s+(0x[0-9a-f]+)/i);
      if (bare) pf = [bare[0], bare[1], bare[2], ""];
    }
    let javaFrame = null;
    if (!pf) {
      javaFrame = t.match(/Problematic frame:\s*\n#\s*([jvV])\s+([^\n]+)/);
    }
    if (pf || javaFrame) {
      e.type = "native_crash";
      const vm = t.match(/#\s*Java VM:\s*([^\n]+)/);
      if (vm) {
        let v = vm[1].trim().replace(/\*\*\.\*\*\.\*\*\.\*\*[^\s,;]*/, "版本已脱敏");
        if (v.length > 120) {
          const cut = v.slice(0, 120);
          const i = Math.max(cut.lastIndexOf(", "), cut.lastIndexOf("; "));
          v = (i > 40 ? cut.slice(0, i) : cut).trim();
        }
        // 截断可能砍掉右括号，补齐以免 evidence 里出现未闭合的“(”
        const op = (v.match(/\(/g) || []).length;
        const cl = (v.match(/\)/g) || []).length;
        if (op > cl) v += ")".repeat(op - cl);
        e.jvmSummary = v;
      }
      const plat = (vm ? vm[1] : "").match(/\b([a-z]{3,}-(?:amd64|aarch64|x86_64|arm64|x86))\b/);
      if (plat) e.nativePlatform = plat[1];
      const osl = t.match(/#\s*OS:\s*([^\n]+)/);
      if (osl) e.osName = osl[1].trim().slice(0, 100);
      const nc = t.match(/#\s*(EXCEPTION_ACCESS_VIOLATION|EXCEPTION_ILLEGAL_INSTRUCTION|EXCEPTION_STACK_OVERFLOW|EXCEPTION_INT_DIVIDE_BY_ZERO)\s*(?:\((0x[0-9a-f]+)\))?/i);
      if (nc) {
        e.nativeCode = nc[1].toUpperCase();
        if (nc[2]) e.nativeCodeHex = nc[2];
      }
      const jf = t.match(/Java frames:[^\n]*\n(?:[^\n]*\n){0,3}?\s*J\s+\d+\s+[^\n]*?((?:[a-z][\w$]*\.)+[\w$]+(?:\.[\w$<>]+)?)/);
      if (jf) e.javaStackTop = jf[1];
      if (pf) {
        e.nativeKind = pf[1];
        e.nativeModule = pf[2].trim();
        e.nativeOffset = (pf[3] || "").trim();
      } else {        e.nativeKind = javaFrame[1];
        e.nativeModule = javaFrame[2].trim();
        e.nativeOffset = "";
        e.javaFrame = true;
      }
      const gt = t.match(/Current thread[^\n]*?"(G1 Conc#\d+|G1 [A-Z][^"]*|GC Thread#\d+)"[^\n]*/);
      if (gt) e.gcThread = gt[1];
      if (/SurfaceException:\s*Cannot acquire minimized window/i.test(t)) e.surfaceWarn = true;
      const sig = t.match(/\b(SIGILL|SIGSEGV|SIGABRT|SIGBUS)\b/);
      if (sig) e.signal = sig[1];
      const hf = t.match(/(?:\/|[A-Za-z]:\\)[^\s]*?hs_err_pid\d+\.log/);
      if (hf) e.hsErrPath = hf[0];
      const mx = t.match(/-Xmx(\d+)([MG])/i);
      if (mx) e.xmxMB = mx[2].toUpperCase() === "G" ? Number(mx[1]) * 1024 : Number(mx[1]);
      if (/Current thread[^\n]*C2 CompilerThread|Current CompileTask:\s*\nC2:/i.test(t)) {
        e.jitCompiler = "C2";
        const task = t.match(/Current CompileTask:\s*\nC2:[^\n]*?([\w.$]+::[\w$<>]+)/);
        if (task) e.compileTask = task[1];
      }
      if (/libmobileglues|MobileGlues/i.test(t)) e.mobileGlues = true;
      if (/modernui/i.test(t)) e.modernui = true;
      if (/libinstrument/i.test(e.nativeModule || "")) {
        e.agentCrash = true;
        const agents = [];
        const re = /-javaagent:\/?\S*?\/([^/\s]+\.jar)/g;
        let am;
        while ((am = re.exec(t)) !== null) agents.push(am[1]);
        if (agents.length) e.agents = Array.from(new Set(agents));
      }
    }
  }

  // 4.11d) 关闭游戏时看门狗超时
  if (!e.type && /Client shutdown from post-main|Client shutdown from window close callback|ClientShutdownWatchdog|Client shutdown watchdog/i.test(t)) {
    e.type = "shutdown_watchdog";
    const dims = Array.from(t.matchAll(/Saving chunks for level '[^']*'\/([\w:]+)/g), (m) => m[1]);
    if (dims.length) e.lastDimension = dims[dims.length - 1];
  }

  // 4.11d) hs_err Internal Error（没有 Problematic frame）
  if (!e.type && /#\s*Internal Error \(/i.test(t) && /(?:fatal error|A fatal error has been detected|hs_err)/i.test(t)) {
    e.type = "native_crash";
    const ie = t.match(/#\s*Internal Error \(([^)]+)\)[^\n]*\n?#?\s*(?:fatal error:\s*)?([^\n]*)/i);
    if (ie) e.internalError = `${ie[1]}${ie[2] ? `: ${ie[2].trim()}` : ""}`;
    const sig = t.match(/#\s*(SIGILL|SIGSEGV|SIGABRT|SIGBUS)\b/i);
    if (sig) e.signal = sig[1].toUpperCase();
  }

  // 4.12) GL 帧缓冲不支持（常见于 Krypton + stencil）
  if (!e.type && /GL_FRAMEBUFFER_UNSUPPORTED/i.test(t)) {
    e.type = "gl_framebuffer";
    const ei = t.indexOf("GL_FRAMEBUFFER_UNSUPPORTED");
    const tail = t.slice(ei, ei + 1800);
    // 先找显式的 TRANSFORMER 包装，再退回扫描栈里第一个非原版调用者
    const tr = tail.match(/TRANSFORMER\/([\w-]+)@[^\n]*?\/([\w$]+(?:\.[\w$]+)+)\.([\w$<>]+)\(/);
    if (tr) {
      e.glMod = tr[1];
      e.glCaller = tr[2];
      e.glClass = tr[2].split(".").pop();
    } else {
      const skipPkg = /^(?:java|javax|jdk|sun|net\.minecraft|com\.mojang|org\.lwjgl|it\.unimi|org\.spongepowered)\./;
      for (const s of tail.matchAll(/\n\s*at\s+((?:[\w$]+\.)+[\w$]+)\.([\w$<>]+)\(([^\n]*)/g)) {
        if (skipPkg.test(s[1])) continue;
        e.glCaller = s[1];
        e.glClass = s[1].split(".").pop();
        const jm = s[3].match(/~\[([^\]]+?\.jar)/);
        const parts = s[1].split(".");
        if (jm) e.glMod = modFromJar(jm[1]);
        else if (parts[0] === "com" && parts[1] === "simibubi") e.glMod = "create";
        else if (parts[1] === "bernie") e.glMod = "geckolib";
        else {
          const skip = new Set(["com", "net", "org", "io", "dev", "me", "cn", "top", "software"]);
          e.glMod = skip.has(parts[0]) ? parts[1] : parts[0];
        }
        break;
      }
    }
    if (!e.glMod && /tacz/i.test(t)) e.glMod = "tacz";
  }

  // 4.12b) 创建 GL fence 失败（常见于 Android 的 ANGLE/渲染器后端）
  if (!e.type && /Failed to create fence object/i.test(t)) {
    e.type = "fence_object";
    if (/\[ANGLE\]\s*Vulkan error/i.test(t)) e.angleVulkan = true;
    const ff = t.match(/at\s+([\w.$]+)\.handler\$[\w$]+\$(\w+)\$postRender\(/);
    if (ff) { e.fenceHost = ff[1]; e.fenceMod = ff[2]; }
  }

  // 4.10a) JNI 符号缺失：区分 Java 本身的 native 声明与模组自带 JNI
  if (!e.type || e.type === "fabric_entrypoint" || e.type === "ticking_entity") {
    const ji = t.match(/UnsatisfiedLinkError:\s*'([^']+?\([^']*\))'/);
    if (ji) {
      const nativeMethod = ji[1].match(/((?:[\w$]+\.)+[\w$]+)\.([\w$]+)\(/);
      const nativeClass = nativeMethod && nativeMethod[1];
      if (nativeClass && /^(?:java|jdk|sun)\./i.test(nativeClass)) {
        e.type = "jvm_broken";
        e.javaNativeMismatch = true;
        e.javaNativeSymbol = ji[1].trim().slice(0, 180);
        e.javaNativeClass = nativeClass;
        e.javaNativeMethod = nativeMethod[2];
      } else {
        e.type = "native_lib";
        e.jniSymbol = ji[1].trim().slice(0, 180);
        const symPkg = (ji[1].match(/((?:[\w$]+\.)+)[\w$]+_/) || [])[1] || "";
        const frames = [];
        for (const line of t.slice(ji.index).split("\n")) {
          if (frames.length && /^\[?\d/.test(line)) break;
          if (!/^\s+at\s/.test(line)) continue;
          const fm = line.match(/at\s+(?:[\w-]+\/\/?)?((?:[\w$]+\.)+[\w$]+)\([^)]*\)[^[]*\[([^\]]+\.jar)/);
          if (!fm) continue;
          if (/^(?:java|jdk|sun|net\.minecraft|com\.mojang|net\.fabricmc|org\.spongepowered|cpw\.|mio\.)/i.test(fm[1])) continue;
          frames.push({ cls: fm[1], jar: fm[2].split(/[\\/]/).pop() });
        }
        const jf = (symPkg && frames.find((x) => x.cls.startsWith(symPkg))) || frames[0];
        if (jf) {
          e.jniClass = jf.cls;
          e.jniJar = jf.jar;
          e.jniMod = jf.jar.replace(/\.jar$/i, "").replace(/-v?\d[\w.+-]*$/i, "");
        }
      }
    }
  }

  // 5) 本地库缺失 / 架构不匹配
  if (!e.type || e.type === "fabric_entrypoint" || e.type === "ticking_entity") {
    const dyn = t.match(/UnsatisfiedLinkError:\s*Failed to dynamically load library:\s*([^\s(]+)(?:\(error\s*=\s*([^)]+)\))?/i);
    m = dyn ? null : (t.match(/Failed to locate library:\s*([^\s\]'"()]+\.(?:dylib|so(?:\.\d+)*|dll))/i)
      || t.match(/UnsatisfiedLinkError:\s*((?:[A-Za-z]:)?[^\n]*?\.(?:dylib|so(?:\.\d+)*|dll))/i)
      || t.match(/UnsatisfiedLinkError[\s\S]{0,200}?library "([^"]+)"/i)
      || t.match(/UnsatisfiedLinkError[\s\S]{0,120}?Can't load library:?\s*([^\n]+)/i));
    if (dyn) {
      e.type = "native_lib";
      e.lib = dyn[1];
      e.libName = dyn[1].split(/[\\/]/).pop();
      if (dyn[2]) {
        const detail = dyn[2].trim();
        if (/undefined symbol:/i.test(detail)) e.libSymbol = detail;
        else e.libDynError = detail;
      }
    } else if (m) {
      const libPath = (m[1] || m[2] || "").trim().replace(/^["']|["']$/g, "");
      const libName = libPath.split(/[\\/]/).pop() || libPath;
      const missingLib = (t.match(/library "([^"]+)" not found/i) || [])[1] || "";
      // voicechat 的 opus/rnnoise/speex/lame 依赖 libm.so.6，在 Android 上加载失败只是语音模块不可用
      const voiceChatOnly = missingLib === "libm.so.6" && /libopus4j|librnnoise4j|libspeex4j|liblame4j/i.test(t);
      if (!voiceChatOnly) {
        e.type = "native_lib";
        e.lib = libPath;
        e.libName = libName;
        if (/jcef|mcef/i.test(libName) && /\.(?:dylib|dll|so)$/i.test(libName)) e.mcef = true;
        if (/missing compatible architecture/i.test(t)) {
          e.archMismatch = true;
          const am = t.match(/have '([^']+)', need '([^']+)'/i);
          if (am) e.haveArch = am[1];
          const needAll = t.match(/need\s+((?:'[^']+'(?:\s+or\s+)?)+)/i);
          if (needAll) {
            const arches = needAll[1]
              .split(/\s+or\s+|,\s*/)
              .map((x) => x.replace(/['"]/g, "").trim())
              .filter(Boolean);
            e.needArch = Array.from(new Set(arches)).join(" / ");
          }
        }
      }
    }
    if (e.type === "native_lib") {
      e.android = /Android SDK:|FCL Version Code|com\.tungsten\.fcl|ZALITH_VERSION_CODE|com\.movtery\.zalith|Device model:\s*\S+|Launcher version:\s*\d/i.test(t);
      if (/not accessible for the namespace/i.test(t)) e.dlopenNamespace = true;
      const after = t.slice(t.search(/UnsatisfiedLinkError/));
      const tf = after.match(/at TRANSFORMER\/([\w-]+)@/);
      if (tf) e.libMod = tf[1];
      if (!e.libMod) {
        const known = new Set();
        for (const x of Array.from(t.matchAll(/^\s*-\s+([\w-]+)\s+/gm))) known.add(x[1]);
        for (const x of Array.from(t.matchAll(/\|\s*([\w-]+)\s*\|\s*[\dA-Za-z]/g))) known.add(x[1]);
        for (const line of after.split(/\r?\n/).slice(0, 60)) {
          const fm = line.match(/(?:^|\s)at\s+(?:knot\/\/|app\/\/|java\.base\/\/|MC\/\/|MC-BOOTSTRAP\/\/)?((?:[\w$]+\.)+[\w$<>]+)\(/);
          if (!fm) continue;
          if (/^(?:java|jdk|sun|org\.lwjgl|net\.minecraft|net\.fabricmc|com\.mojang|cpw\.|mio\.)/i.test(fm[1])) continue;
          const segs = fm[1].split(".");
          const hit = segs.find((x) => x.length >= 3 && known.has(x));
          if (hit) { e.libMod = hit; break; }
          const skip = new Set(["com", "net", "org", "io", "dev", "me", "cn", "top", "software", "github", "gitlab", "gitee", "common", "client", "server", "util", "utils", "core", "api", "impl", "internal", "mod", "mods", "fabric", "forge", "neoforge", "minecraft", "platform", "compat", "integration", "interop", "entity", "entities", "item", "items", "block", "blocks", "world", "event", "events", "network", "packet", "render", "renderer", "gui", "data", "config", "model", "resource", "manager", "helper", "physics", "sublevel", "versionless"]);
          const cands = segs.filter((x) => /^[a-z][a-z0-9_]{2,}$/.test(x) && !skip.has(x));
          const guess = cands.length > 1 ? cands[1] : cands[0];
          if (guess) { e.libMod = guess; break; }
        }
      }
    }
  }

  // 5.3) 启动时通过 LibLoader / CoreMod 拉取依赖文件失败（Maven 仓库 404）
  if (!e.type) {
    const fm = t.match(/FileNotFoundException:\s*(https?:\/\/[^\s\n]+)/i);
    if (fm && /CoreModManager|LibLoader|Unable to launch|ExitTrappedException/i.test(t)) {
      e.type = "file_not_found";
      e.url = fm[1];
      e.fileName = decodeURIComponent((e.url.split("/").pop() || "").split("?")[0]);
    }
  }

  // 5.3a) Coremod 启动自检发现前置模组缺失/过旧，直接 Unable to launch
  if (!e.type) {
    const cm = t.match(/(?:[\w$]+\.)*(?:IllegalStateException|RuntimeException):\s*([\w.$]+)\s+not present, not yet loaded or too old(?:\s*\(needs at least ([^)]+)\))?/i);
    if (cm && /Unable to launch|getASMTransformerClass/i.test(t)) {
      e.type = "missing_dep";
      e.depId = cm[1];
      if (cm[2]) e.depRange = cm[2].trim();
      const fr = t.match(/\bat\s+([\w.$]+)\.getASMTransformerClass\([^)]*\)[^\n[]*\[([^\]]*\.jar)/i);
      if (fr) {
        e.modClass = fr[1];
        e.modJar = fr[2].split(/[\\/]/).pop();
      }
      const core = t.match(/The coremod\s+([\w.$]+)/i);
      if (core && !e.modClass) e.modClass = core[1];
    }
  }

  // 5.3b) 模组元数据（fabric.mod.json / mods.toml）损坏
  if (!e.type) {
    const fm = t.match(/ParseMetadataException:\s*Error reading fabric\.mod\.json file for mod at\s+(.+?\.jar):\s*([^\n]+)/i);
    if (fm) {
      e.type = "mod_metadata";
      e.metaFile = "fabric.mod.json";
      e.metaJar = fm[1].trim();
      e.metaJarName = e.metaJar.split(/[\\/]/).pop();
      e.metaError = fm[2].split(/\s+at\s+/)[0].trim();
    } else {
      const tm = t.match(/Failed to parse metadata META-INF\/mods\.toml in\s+(.+?\.jar):\s*([^\n]+)/i);
      if (tm) {
        e.type = "mod_metadata";
        e.metaFile = "META-INF/mods.toml";
        e.metaJar = tm[1].trim();
        e.metaJarName = e.metaJar.split(/[\\/]/).pop();
        e.metaError = tm[2].split(/\s+at\s+/)[0].trim();
      }
    }
    const mmid = t.match(/mods\.toml missing metadata for modid\s+([\w.-]+)/i);
    if (!e.type && mmid) {
      e.type = "mod_metadata";
      e.metaFile = "META-INF/mods.toml";
      e.metaModId = mmid[1];
      e.metaError = "缺少必填元数据";
    }
  }

  // 5.4) 26.x 必需着色器程序加载失败（渲染器 GL 能力不足）
  if (!e.type && /Failed to load required shader programs/i.test(t)) {
    e.type = "required_shaders";
    const pipes = Array.from(t.matchAll(/minecraft:(?:pipeline|core|post|shaders?)\/[\w_]+/g)).map((m) => m[0]).filter(Boolean);
    e.pipelines = Array.from(new Set(pipes));
  }

  // 5.5) Vulkan 缺少必需特性（可能在启动时记录，最后在渲染帧提交时崩）
  if (!e.type) {
    const vm = t.match(/Device \[([^\]]+)\] does not support required (?:features|extensions)/i);
    if (vm || /Device missing capabilities|vulkan_missing_extension/i.test(t)) {
      e.type = "vulkan_missing";
      if (vm) e.gpu = vm[1];
      const miss = t.match(/missing:\s*\[([^\]]+)\]/i);
      if (miss) e.missing = miss[1].replace(/\s+/g, " ").trim();
      const bf = t.match(/Backend failure (?:message|reason):\s*([^\n]+)/i);
      if (bf) e.backend = bf[1].trim();
    }
  }

  // 5.9) Realms 请求头里的登录 cookie 含非法字符，JDK 直接拒绝
  if (!e.type) {
    const hh = t.match(/Illegal character\(s\) in message header value:\s*([^\n]*)/i);
    if (hh && /net\.minecraft\.client\.realms|RealmsAvailability|RealmsClient/i.test(t)) {
      e.type = "auth_header_illegal_char";
      e.headerRaw = hh[1].trim().slice(0, 160);
      e.suspectPage = "auth-general";
      const sc = t.match(/Screen name:\s*([\w.$]+)/);
      if (sc) e.screenName = sc[1];
    }
  }

  // 6) 401 / Realms：必须带认证上下文，且不能是已经成功进游戏的警告
  const launchedOk = /Created:\s*\d+x\d+.*atlas|Sound engine started|Time from main menu to in-game|Total time to load game/i.test(t);
  if (!e.type && !launchedOk && !/Mod ID/i.test(t) &&
      !/---- Minecraft Crash Report|ReportedException|A fatal error has been detected|Game crashed|OpenJDK exited with code|Could not execute entrypoint|broken implementation of/i.test(t)) {
    const strongAuth =
      /NotAuthorizedException|Realms?ServiceException|HttpAuthenticationException|AuthenticationException|401\s*Unauthorized|Unauthorized\s*\(?401\)?|HTTP[^\n]{0,30}\b401\b|response\s*code\s*[:=]?\s*401\b|status(?:\s*code)?\s*[=:]?\s*401\b/i.test(t);
    const authContext =
      /(?:auth(?:entication|orization)?|login|log\s*in|token|session(?:server)?|yggdrasil|mojang|minecraftservices|api\.mojang|littleskin|realms)[^\n]{0,60}\b401\b|\b401\b[^\n]{0,60}(?:auth|login|token|session|realm|unauthorized)/i.test(t);
    if (strongAuth || authContext) {
      e.type = "auth_401";
      const ae = t.match(/\b(?:InvalidCredentialsException|NotAuthorizedException|Realms\w*Exception|AuthenticationException)\b/);
      if (ae) e.authError = ae[0];
      const ap = t.match(/ErrorResponse\[path=([^,\]]+)/i) || t.match(/\bpath=(\/[\w/.-]+)/i);
      if (ap) e.authPath = ap[1];
      if (/Failed to parse into SignedJWT/i.test(t)) e.signedJwt = true;
    }
  }

  // 6.5) 启动参数损坏：主类名变成一个奇怪的值
  if (!e.type) {
    const mc = t.match(/Error: Could not find or load main class\s+(\S+)/i);
    if (mc) {
      e.type = "bad_main_class";
      e.mainClass = mc[1];
    }
  }

  // 6.5b) 启动器把模组 jar 当成游戏主 jar（jar 没有 Main-Class）
  if (!e.type) {
    const im = t.match(/no main manifest attribute, in\s+(\S+)/i);
    if (im) {
      e.type = "bad_main_class";
      e.mainManifestJar = im[1].trim();
      e.mainJarName = e.mainManifestJar.split(/[\\/]/).pop();
    }
  }

  // 6.9) Cleanroom 重启动器自带的 HttpClient5 用到 Java 11+ 字段，却跑在 Java 8 上
  if (!e.type && /NoSuchFieldError:\s*TCP_KEEPIDLE/i.test(t) && /org\.apache\.hc\.client5|com\.cleanroommc\.relauncher/i.test(t)) {
    e.type = "cleanroom_relauncher_java8";
    const hv = t.match(/Java is [^\n]*?version ([0-9._]+)/i);
    if (hv) e.javaVersion = hv[1];
    const hc = t.match(/at (org\.apache\.hc\.client5\.[\w.$]+\.<clinit>)\(/);
    if (hc) e.httpClientFrame = hc[1];
    const rl = t.match(/at (com\.cleanroommc\.relauncher\.[\w.$]+)\(/);
    if (rl) e.relauncherFrame = rl[1];
    e.suspectPage = "nosuchfielderror";
  }

  // 7) 方法/字段缺失
  if (!e.type) {
    m = t.match(/NoSuch(?:Method|Field)(?:Error|Exception):\s*([^\n]+)/i);
    if (m) {
      e.type = "linkage";
      e.linkKind = m[0].split(":")[0].trim();
      e.member = m[1].replace(/^'|'$/g, "").trim().slice(0, 200);
      if (!e.suspectPage) {
        e.suspectPage = /NoSuchFieldError/.test(e.linkKind)
          ? "nosuchfielderror"
          : /NoSuchMethod/.test(e.linkKind)
            ? "nosuchmethoderror"
            : "nosuchfieldexception";
      }
      const mix = t.match(/pl:mixin:APP:([\w.-]+?)\.mixins?\.[\w.-]*\.json:([\w.$]+)/);
      if (mix) {
        e.mixinConfig = mix[1];
        e.mixinClass = mix[2];
      }
      const host = t.match(/(?:NoSuchFieldError|NoSuchMethodError)[^\n]*\n\s*at\s+[^\n]*?~\[([^\]%]+?\.jar)/);
      if (host) e.hostMod = modFromJar(host[1]);
      if (!e.hostMod) {
        const th = t.match(/NoSuch(?:Method|Field)(?:Error|Exception)[^\n]*\n(?:[^\n]*\n){0,2}?[^\n]*?at\s+TRANSFORMER\/([\w.-]+)@([\w.+-]+)/);
        if (th) {
          e.hostMod = th[1];
          e.hostVer = th[2];
        }
      }
      const hf = t.match(/NoSuch(?:Method|Field)(?:Error|Exception)[^\n]*\n(?:[^\n]*\n){0,2}?[^\n]*?at\s+(?:TRANSFORMER\/[\w.@+-]+\/)?([\w.$]+)\.(?:lambda\$[\w$]+|<clinit>|[\w$]+)\(/);
      if (hf) e.hostClass = hf[1];
    }
  }

  // 8) 内存不足（Mixin/缺失字段只是外层包装时，OOM 才是根因）
  if (/OutOfMemoryError|java heap space|GC overhead/i.test(t)) {
    const od = t.match(/Description:\s*([^\n]+)/i);
    if (od) e.oomDuring = od[1].trim().slice(0, 120);
    if (!e.oomDuring && /Caught error loading resourcepacks/i.test(t)) e.oomDuring = "加载资源包";
    const mx = t.match(/-Xmx(\d+)([MG])/i);
    if (mx) e.xmxMB = mx[2].toUpperCase() === "G" ? Number(mx[1]) * 1024 : Number(mx[1]);
    const up = t.match(/Memory:[^\n]*?up to\s+(\d+)\s*bytes/i);
    if (up && !e.xmxMB) e.xmxMB = Math.round(Number(up[1]) / 1048576);
    if (/Android SDK|FCL Version Code|Device:\s*\S+/i.test(t)) e.mobile = true;
    if (!e.type || e.type === "linkage" || e.type === "oom" || e.type === "mobile_libc_jna") e.type = "oom";
  }

  // 8.4b) Mixin 配置里声明的 mixin 类在 jar 里不存在（半截 jar / 版本错位）
  if (!e.type && /The specified mixin '[\w.$]+' was not found/i.test(t)) {
    e.type = "mixin_class_missing";
    const nm = t.match(/The specified mixin '([\w.$]+)' was not found/i);
    if (nm) e.mixinClass = nm[1];
    const mf = t.match(/Mixin \[([\w.$-]+\.json):([\w.$]+) from mod (\S+)\]/i);
    if (mf) {
      e.mixinConfig = mf[1];
      e.mixinName = mf[2];
      e.modId = mf[3];
    }
  }

  // 8.5) Crash Report 里的 Suspected Mod
  if (!e.type) {
    const sm = t.match(/Suspected Mods?:\s*\n\s*([^\n]+?)\s*\(([\w.-]+)\), Version:\s*([^\n]+)/);
    if (sm) {
      e.type = "suspected_mod";
      e.modName = sm[1].trim();
      e.modId = sm[2].trim();
      e.modVersion = sm[3].trim();
      const mc = t.match(/Mixin class:\s*([\w.$]+)/);
      if (mc) e.mixinClass = mc[1];
      const tg = t.match(/Target:\s*([\w.$/]+)/);
      if (tg && !/^null$/i.test(tg[1])) e.targetClass = tg[1].split("/").pop();
      const ex =
        t.match(/Description:[^\n]*\n\s*\n\s*java\.lang\.([\w.]+(?:Exception|Error)):\s*([^\n]+)/) ||
        t.match(/(?:java\.lang\.([\w.]+(?:Exception|Error))):\s*([^\n]+)/);
      if (ex) {
        e.exceptionType = ex[1];
        e.exceptionMsg = ex[2].trim().slice(0, 120);
        if (/NullPointer/i.test(ex[1])) {
          const npeAt = t.search(/NullPointerException/);
          const npeStack = npeAt >= 0 ? t.slice(npeAt, npeAt + 2000) : t;
          e.suspectPage = /PostChain|RenderTarget|LevelRenderer|GameRenderer|shader|renderer/i.test(npeStack)
            ? "npe-render"
            : "null-pointer-exception";
        }
        else if (/IllegalState/i.test(ex[1])) e.suspectPage = "illegalstateexception";
        else if (/IllegalArgument/i.test(ex[1])) e.suspectPage = "illegalargumentexception";
        else if (/IOException/i.test(ex[1]) && /連線|连接|connection reset|connection aborted/i.test(t)) e.suspectPage = "network-general";
        else if (/ExceptionInInitializer/i.test(ex[1])) e.suspectPage = "exceptionininitializererror";
      }
      const skipFrame = new Set([
        "minecraft", "client", "server", "forge", "neoforge", "fmlcore", "fmlloader",
        "bootstraplauncher", "securejarhandler", "mixin", "asm",
      ]);
      const frameRe = /~\[([^\]]+?\.jar)/g;
      let fj;
      while ((fj = frameRe.exec(t)) !== null) {
        const m = modFromJar(fj[1]);
        if (m && !skipFrame.has(m) && !/^\d/.test(m)) {
          e.frameMod = m;
          break;
        }
      }
    }
    if (/java\.io\.IOException/.test(t) && /連線|连接|connection reset|connection aborted/i.test(t)) {
      e.suspectPage = "network-general";
    }
  }

  // 8.9) Mixin 硬引用未安装的模组
  if (!e.type) {
    const mp = t.match(/MixinPreProcessorException:\s*Attach error for\s+([\w.-]+?)\.mixins?[^\s:]*\.json:([\w.$]+)\s+from mod\s+([\w-]+)/i);
    const cn = t.match(/Caused by:\s*java\.lang\.ClassNotFoundException:\s*([\w.$]+)/i);
    if (mp && cn) {
      const parts = cn[1].split(".");
      const idx = parts.findIndex((p) => ["init", "common", "client", "api", "core", "util"].includes(p));
      e.type = "mixin_missing_mod";
      e.modId = mp[3];
      e.mixinName = mp[2];
      e.missingClass = cn[1];
      e.missingMod = idx > 0 ? parts[idx - 1] : parts[parts.length - 2];
    }
  }

  // 8.9) Mixin 找不到目标类的元数据（ClassMetadataNotFoundException）：目标接口类缺失
  if ((!e.type || e.type === "mixin" || e.type === "linkage") && /ClassMetadataNotFoundException/i.test(t)) {
    e.type = "mixin";
    e.suspect = true;
    delete e.suspectPage;
    e.mixinException = "ClassMetadataNotFoundException";
    const cmn = t.match(/ClassMetadataNotFoundException:\s*([\w.$]+)/);
    if (cmn) e.missingMetaClass = cmn[1];
    const failIdx = t.search(/ClassMetadataNotFoundException/);
    const mx = t.match(/Mixin apply(?: for mod (\S+))? failed\s+([\w.$-]+?\.json):([\w.$]+)/i);
    if (mx) {
      e.mixinConfig = mx[2];
      e.mixinName = mx[3];
      e.modId = (mx[1] || mx[2].replace(/\.json$/, "").split(".")[0]).trim();
    }
    if ((!e.modId || !e.mixinName) && failIdx >= 0) {
      const head = t.slice(0, failIdx);
      const mix = Array.from(head.matchAll(/Mixing\s+([\w.$]+)\s+from\s+([\w.$-]+?\.json)\s+into\s+([\w.$]+)/g));
      const lastMix = mix.length ? mix[mix.length - 1] : null;
      if (lastMix) {
        e.mixinName = e.mixinName || lastMix[1];
        e.mixinConfig = e.mixinConfig || lastMix[2];
        e.modId = e.modId || lastMix[2].replace(/\.json$/, "").split(".")[0];
        e.targetClass = e.targetClass || lastMix[3].split(".").pop();
      }
    }
    if (!e.modId) {
      const modid = t.match(/Mixin apply for mod (\S+) failed/i);
      if (modid) e.modId = modid[1];
    }
    if (!e.targetClass) {
      const mt = t.match(/Mixin transformation of ([\w.$]+) failed/i);
      if (mt) e.targetClass = mt[1];
    }
    if (failIdx >= 0 && !e.modId) {
      const win = t.slice(Math.max(0, failIdx - 3000), failIdx + 3000);
      const dm = win.match(/dispatch for modid\s+(\S+)/i) || win.match(/TRANSFORMER\/([\w-]+)@/);
      if (dm) e.triggerMod = dm[1];
      else {
        const fm = win.match(/\bfrom mod ([\w-]+)->/i);
        if (fm) e.modId = fm[1];
      }
    }
    // 类加载先失败的真实原因（例如原版类被别的 ASM 转换器改坏、ASM 不认 class file 69）
    if (e.missingMetaClass) {
      const slashCls = e.missingMetaClass.replace(/\./g, "/");
      const mark = `Error loading class: ${slashCls} (`;
      const before = failIdx >= 0 ? t.slice(0, failIdx) : t;
      let cause = "";
      for (const line of before.split(/\r?\n/)) {
        const ci = line.indexOf(mark);
        if (ci < 0) continue;
        const rest = line.slice(ci + mark.length);
        const end = rest.lastIndexOf(")");
        cause = (end >= 0 ? rest.slice(0, end) : rest).replace(/^java\.lang\./, "").trim();
      }
      if (cause) e.metaClassCause = cause;
    }
    const majorHit = e.metaClassCause && e.metaClassCause.match(/Unsupported class file major version (\d+)/i);
    if (majorHit) {
      e.type = "java_too_new";
      e.classMajor = majorHit[1];
      e.mixinTarget = e.missingMetaClass;
      const jf = t.match(/java version\s+([\w.+-]+)/i) || t.match(/java\.version\s+([\w.+-]+)/i);
      if (jf) e.javaVersion = jf[1];
      delete e.suspectPage;
    } else if (e.missingMetaClass) {
      const cls = e.missingMetaClass;
      const isVanilla = /^(?:net\.minecraft|com\.mojang)\./.test(cls);
      const isLoader = /^(?:net\.minecraftforge|net\.neoforged|cpw\.mods)\./.test(cls);
      if (isVanilla) e.metaVanilla = true;
      if (isLoader) e.metaLoader = true;
      const installedIds = {};
      for (const m2 of Array.from(t.matchAll(/^\s*-\s+([\w-]+)\s+([\w.+~-]+)\s*$/gm))) {
        if (!installedIds[m2[1]]) installedIds[m2[1]] = m2[2];
      }
      const tableRows = Array.from(t.matchAll(/^\s*([^\s|]+?\.jar)\s*\|([^|]+)\|([\w.-]+)\s*\|([^|]*)\|/gm))
        .map((r3) => ({ jar: r3[1].trim(), name: r3[2].trim(), id: r3[3].trim(), ver: r3[4].trim() }));
      for (const r3 of tableRows) if (!installedIds[r3.id]) installedIds[r3.id] = r3.ver;
      const norm = (x) => String(x).toLowerCase().replace(/[^a-z0-9]/g, "");
      const badJar = /^(?:mixin|sponge-mixin|forge|fmlcore|javafmllanguage|eventbus|securejarhandler|modlauncher|bootstraplauncher|theseus|loader|neoforge|launchwrapper)/i;
      const allJars = [];
      for (const line of t.split(/\r?\n/)) {
        if (!/Found (?:mod|library) file|\.jar\s*\|/.test(line)) continue;
        const jm = line.match(/([\w][\w.+-]*\.jar)/);
        if (!jm) continue;
        const jn = jm[1].split(/[\\/]/).pop();
        if (!badJar.test(jn) && !allJars.includes(jn)) allJars.push(jn);
      }
      for (const r3 of tableRows) {
        const jn = r3.jar.split(/[\\/]/).pop();
        if (!badJar.test(jn) && !allJars.includes(jn)) allJars.push(jn);
      }
      if (!isVanilla && !isLoader) {
        const segs = cls.split(".").slice(0, -1);
        const tld = /^(?:net|com|org|io|dev|me|cn|top|software|app|tv|xyz|gg|fr|de|jp|uk|ru|ai)$/i.test(segs[0] || "") ? segs.slice(1) : segs;
        const generic = new Set(["api", "impl", "common", "client", "server", "core", "util", "utils", "entity", "entities", "item", "items", "block", "blocks", "world", "event", "events", "network", "packet", "packets", "render", "renderer", "renderers", "gui", "screen", "screens", "mixin", "mixins", "data", "config", "command", "commands", "registry", "capability", "capabilities", "feature", "features", "internal", "lib", "libs", "library", "mod", "mods", "platform", "compat", "integration", "proxy", "service", "services", "model", "models", "resource", "resources", "manager", "managers", "helper", "helpers", "lighting", "particle", "particles", "projectile", "projectiles", "sublevel", "versionless"]);
        const meaningful = tld.filter((x) => x && !generic.has(x.toLowerCase()));
        let owner = "";
        for (let i = meaningful.length - 1; i >= 0; i--) {
          if (installedIds[meaningful[i]]) { owner = meaningful[i]; break; }
        }
        if (!owner) {
          const ids = Object.keys(installedIds);
          for (let i = meaningful.length - 1; i >= 0 && !owner; i--) {
            const seg = meaningful[i];
            const n = norm(seg);
            if (n.length < 3) continue;
            if (ids.some((id) => id !== seg && norm(id) === n)) { owner = seg; break; }
            if (ids.some((id) => id !== seg && norm(id).startsWith(n)) || allJars.some((j) => norm(j).startsWith(n) || norm(j).includes(n))) { owner = seg; break; }
          }
        }
        if (!owner) owner = meaningful[meaningful.length - 1] || "";
        if (owner) {
          e.metaMissingMod = owner;
          const ownerNorm = norm(owner);
          const ids = Object.keys(installedIds);
          e.metaInstalled = !!(installedIds[owner] || ids.some((id) => norm(id) === ownerNorm));
          if (!e.metaInstalled) {
            const sim = Array.from(new Set(ids.filter((id) => {
              const n = norm(id);
              return n !== ownerNorm && n.startsWith(ownerNorm) && ownerNorm.length >= 3;
            })));
            if (sim.length) e.metaSimilar = sim;
          }
        }
      }
      const lines = t.split(/\r?\n/);
      const jarOf = (line) => {
        const j = line.match(/~\[([^\]:%]+\.jar)/) || line.match(/^\s*([^\s|]+\.jar)\s*\|/);
        if (!j) return "";
        const name = j[1].split(/[\\/]/).pop();
        return badJar.test(name) ? "" : name;
      };
      if (e.modId) {
        const nmod = norm(e.modId);
        const row = tableRows.find((r) => r.id === e.modId)
          || tableRows.find((r) => norm(r.id) === nmod || norm(r.id).startsWith(nmod));
        let fj = row ? row.jar.split(/[\\/]/).pop() : "";
        if (!fj) fj = allJars.find((n) => norm(n).startsWith(nmod) || norm(n).includes(nmod)) || "";
        if (!fj && e.metaMissingMod) {
          const nmeta = norm(e.metaMissingMod);
          fj = allJars.find((n) => norm(n).startsWith(nmeta)) || "";
        }
        if (fj) e.mixinJar = fj;
      }
      if (e.metaInstalled && e.metaMissingMod && !e.metaJar) {
        const row = tableRows.find((r) => norm(r.id) === norm(e.metaMissingMod));
        const mj = row ? row.jar.split(/[\\/]/).pop() : allJars.find((n) => norm(n).startsWith(norm(e.metaMissingMod)));
        if (mj) e.metaJar = mj;
      }
      if (!e.mixinJar) {
        const pkg = cls.replace(/\.[\w$]+$/, "") + ".";
        const fj = lines.map(jarOf).find((n, i) => n && lines[i].includes(pkg));
        if (fj) e.mixinJar = fj;
      }
      const cj = t.match(/\b([\w.-]+\.jar)![^\n]*\bcom\.[\w.$]*compat\b/);
      if (cj) e.compatJar = cj[1];
      const compatOwner = e.modId || e.triggerMod;
      if (compatOwner && !e.compatJar) {
        const row = Array.from(t.matchAll(/^\s*([^\s|]+\.jar)\s*\|([^|]+)\|([\w.-]+)\s*\|/gm))
          .find((r) => r[3] !== compatOwner && r[3].startsWith(compatOwner));
        if (row) {
          e.compatJar = e.compatJar || row[1].split(/[\\/]/).pop();
          e.compatMod = row[3];
          e.compatName = row[2].trim();
        }
      }
    }
  }

  // 9) Mixin 失败（linkage 只是同一崩溃里的次要证据，Mixin 应用失败权重更高）
  if ((!e.type || e.type === "linkage" || e.type === "config_parse" || e.type === "suspected_mod") && /Mixin apply failed|Mixin apply for mod \S+ failed|Invalid\w*MixinException|Critical injection failure|MixinApplyError|MixinTransformerError/i.test(t)) {
    e.type = "mixin"; 
    e.suspect = true;
    if (e.linkKind) delete e.suspectPage;
    // 先解析 "Mixin apply failed mixins.mod.json:Mixin -> target" 本身
    const mx = t.match(/Mixin apply(?: for mod (\S+))? failed\s+([\w.$-]+?\.json):([\w.$]+)/i);
    if (mx) {
      e.mixinConfig = mx[2];
      if (!e.missingMetaClass) {
        e.mixinName = mx[3];
        e.modId = (mx[1] || mx[2].replace(/\.json$/, "").replace(/^mixins\./, "").split(".")[0]).trim();
      }
    }
    const modFromCfg = (f) => String(f || "")
      .replace(/\.mixins?\.json$/i, "")
      .replace(/\.json$/i, "")
      .replace(/^mixins\./i, "")
      .split(".")[0];
    const mxe = t.match(/\b(Invalid(?:Injection|Mixin|Accessor|Descriptor)Exception|InvalidDescriptorException|MixinApplyError|MixinTransformerError)\b/);
    if (mxe) {
      e.mixinException = mxe[1];
      // MixinTransformerError 只有一个外壳时，用“哪个类的静态初始化触发转换”定位
      if (mxe[1] === "MixinTransformerError") {
        const ic = t.match(/NoClassDefFoundError:\s*Could not initialize class\s*([\w.$]+)/);
        if (ic) e.initClass = ic[1];
        const ifr = t.match(/at\s+TRANSFORMER\/[^\n]*?\/([\w.$]+)\.\s*(?:\r?\n|$)/);
        if (ifr) e.initFrame = ifr[1];
      }
      const detail = t.slice(mxe.index + mxe[0].length).match(/^:\s*([^\n]{0,180})/);
      if (detail) {
        e.mixinDetail = detail[1]
          .replace(/^(?:on\s+)?[\w.$-]+\.mixins?\.json:\S+\s*/i, "")
          .trim()
          .slice(0, 120);
      }
      // InvalidAccessorException 的具体字段/目标类：“No candidates were found matching <字段>:<签名> in <目标类> for ...”
      // 崩溃报告里 MixinTransformerError 可能排在前面，访问器细节要按 InvalidAccessorException 自身的位置取
      const acc = t.match(/\bInvalidAccessorException\b/);
      if (acc) {
        const win2 = t.slice(acc.index, acc.index + 500);
        const nf = win2.match(/No candidates were found matching\s+([\w$]+)\s*[:(]/);
        if (nf) e.accessorField = nf[1];
        const at = win2.match(/\bin\s+([\w/$]+)\s+for\s+/);
        if (at) e.accessorTarget = at[1].replace(/\//g, ".");
        const am = win2.match(/@(?:Accessor|Invoker)\[(\w+)\]::([\w$]+)/);
        if (am) { e.accessorKind = am[1]; e.accessorMethod = am[2]; }
        if (e.accessorField) {
          e.mixinDetail = e.accessorField;
          // 访问器所属的“Mixin apply ... failed”行才是准确的失败方，压过前面宽泛匹配到的 modId
          const al = t.slice(Math.max(0, acc.index - 900), acc.index).match(/Mixin apply(?: for mod (\S+))? failed\s+([\w.$-]+\.json):([\w.$]+)/i);
          if (al) {
            e.modId = (al[1] || modFromCfg(al[2])).trim();
            e.mixinConfig = al[2];
            e.mixinName = al[3];
          }
        }
      }
    }
    m = t.match(/Mixin apply for mod (\S+)|mixin\s+([\w.$]+)\s+from mod\s+(\S+)/i);
    if (m) e.modId = m[1] || m[3];
    const failed = t.match(/Mixin apply failed\s+([\w.$-]+?)\.mixins?\.json:([\w.$]+)/i);
    if (failed) {
      e.modId = failed[1].split(".")[0];
      e.mixinName = failed[2];
    }
    // “Failed to create mod instance” 栈里的 Critical injection failure 才是真正致命的一处
    const cif = t.match(/Critical injection failure:[^\n]{0,300}?\bin\s+([\w.$-]+?\.json):([\w.$]+)\s+from mod\s+(\S+)/i);
    if (cif) {
      e.injectionFailed = true;
      e.mixinException = "InjectionError";
      e.mixinConfig = cif[1];
      e.mixinName = cif[2];
      e.modId = cif[3].trim();
      e.mixinDetail = (t.slice(cif.index, cif.index + 600).match(/failed injection check[^\n]{0,70}/) || [""])[0].trim();
      const fm = t.match(/Failed to create mod instance\.\s*ModID:\s*([\w.-]+)/i);
      if (fm) e.failedMod = fm[1];
      const cb = t.slice(cif.index, cif.index + 400).match(/Crit(?:ical)? injection failure:\s*Callback method\s+([\w$]+)\s*\(/i)
        || t.slice(cif.index, cif.index + 400).match(/Callback method\s+([\w$]+)\s*\(/)
        || t.slice(cif.index, cif.index + 400).match(/(?:Redirector|ModifyArg|Injector)\s+([\w$]+)\s*\(/);
      if (cb) e.mixinCallback = cb[1];
      const fi = t.search(/Failed to create mod instance\.\s*ModID:/i);
      const win = fi >= 0 ? t.slice(fi, fi + 6000) : t.slice(cif.index, cif.index + 6000);
      const tc = win.match(/at\s+(?:TRANSFORMER\/[^\n]*?\/)?([\w.$]+)\.<clinit>/);
      if (tc) e.targetClass = tc[1];
    }
    if (!e.modId) {
      const cfg = t.match(/Mixin apply failed\s+([\w.$-]+?)\.mixins?\.json/i);
      if (cfg) e.modId = cfg[1].split(".")[0];
    }
    if (!e.mixinName) {
      const mixinName = t.match(/\.mixins?\.json:([\w.$]+)/i);
      if (mixinName) e.mixinName = mixinName[1];
    }
    if (!e.modId) {
      const bracket = t.match(/Mixin \[([\w.$-]+?)\.mixins?\.json:([\w.$]+)\]/i);
      if (bracket) {
        e.modId = bracket[1].split(".")[0];
        e.mixinName = e.mixinName || bracket[2];
      }
    }
    if (!e.modId) {
      // @Redirect conflict. Skipping xxx.mixins.json:... 里的 xxx 才是失败一方
      const skip = t.match(/@Redirect conflict\.\s*Skipping\s+([\w.$-]+?)\.mixins?\.json:([\w.$]+)/i);
      if (skip) {
        e.modId = skip[1].split(".")[0];
        e.mixinName = skip[2];
      }
    }
    if (!e.modId) {
      // Critical injection failure: ... in punchy_moves.mixins.json:client.MouseHandlerMixin ...
      const inj = t.match(/Critical injection failure[^\n]{0,400}?\bin\s+([\w.$-]+?)\.mixins?\.json:([\w.$]+)/i);
      if (inj) {
        e.modId = inj[1].split(".")[0];
        e.mixinName = inj[2];
      }
    }
    // Critical injection failure 的 config 段才是失败方，压过 "Mixin apply for mod" 的外层名字
    if (e.injectConflictMod || e.injectKindByMethod) {
      e.modId = e.injectConflictMod || e.injectKindByMethod;
      e.mixinName = e.injectConflictMixin || e.injectMixinByMethod || e.mixinName;
    }
    if (/Scanned 0 target\(s\)/i.test(t) && !e.missingMethod) e.scannedZero = true;
    if (/INST_OPTIFINE=1|optifine[/\\]OptiFine|OptiFine-\d/i.test(t)) e.optifine = true;
    const cim = t.match(/Critical injection failure:[^\n]{0,300}?\bin\s+([\w.$-]+?)\.mixins?\.json:([\w.$]+)/i);
    if (cim) {
      const esc = (x) => x.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const hc = t.match(new RegExp(`@(ModifyConstant|ModifyArg|ModifyVariable|Redirect) conflict\\.\\s*Skipping\\s+${esc(cim[1])}\\.mixins?\\.json:${esc(cim[2])}[^\\n]*?with priority\\s+(\\d+)\\s*,?\\s*already redirected by\\s+([\\w.$-]+?)\\.mixins?\\.json:([\\w.$]+)`, "i"));
      if (hc) {
        e.injectConflictKind = hc[1];
        e.injectConflictPriority = hc[2];
        e.modId = cim[1].split(".")[0];
        e.mixinName = cim[2];
        e.injectConflictMod = e.modId;
        e.injectConflictMixin = e.mixinName;
        e.redirectMod = hc[3].split(".")[0];
        e.redirectMixin = hc[4];
        e.redirectSource = e.modId;
        const rp = t.slice(hc.index).match(/already redirected by[^\n]*?with priority\s+(\d+)/i);
        if (rp) e.redirectPriority = rp[1];
        const hm = t.slice(cim.index).match(/^(?:Constant modifier method|Redirector|ModifyArgInjector|Injector)\s+([\w$]+)(\([^)]*\)\S*)/i)
          || t.slice(cim.index, cim.index + 400).match(/(?:Constant modifier method|Redirector|ModifyArgInjector|Injector)\s+([\w$]+)(\([^)]*\)\S*)/i);
        if (hm) {
          e.injectorMethod = hm[1];
          e.injectorSig = hm[2];
        }
      } else {
        e.injectKindByMethod = cim[1].split(".")[0];
        e.injectMixinByMethod = cim[2];
        const hm2 = t.slice(cim.index, cim.index + 500).match(/(?:Constant modifier method|Redirector|ModifyArgInjector|Injector)\s+([\w$]+)(\([^)]*\)\S*)/i);
        if (hm2) {
          e.injectorMethod = hm2[1];
          e.injectorSig = hm2[2];
        }
        if (/Constant modifier method/i.test(t.slice(cim.index, cim.index + 500))) e.injectConflictKind = "ModifyConstant";
      }
    }
    const redirect = t.match(/already redirected by\s+([\w.$-]+?)\.mixins?\.json:([\w.$]+)/i);
    if (redirect && !e.injectConflictKind) {
      e.redirectMod = redirect[1].split(".")[0];
      e.redirectMixin = redirect[2];
      const rs = t.match(/@Redirect conflict\.\s*Skipping\s+([\w.$-]+?)\.mixins?\.json/i);
      if (rs) e.redirectSource = rs[1].split(".")[0];
      if (!e.modId) e.modId = (t.match(/@Redirect conflict[\s\S]{0,200}?([\w.$-]+?)\.mixins?\.json:/i) || [])[1];
    }
    const injected = t.match(/Mixin apply failed[^\n]*?->\s*([\w.$]+)/i) || t.match(/->\s*([\w.$]+)/);
    if (!injected) {
      const into = t.match(/\binto ([\w.$/]+)::/i);
      if (into && !(e.injectionFailed && e.targetClass)) e.targetClass = into[1].split(/[./]/).pop();
    }
    if (injected && !(e.injectionFailed && e.targetClass) && !/^APPLY$/i.test(injected[1])) e.targetClass = injected[1].split(/[./]/).pop();
    const missing = t.match(/could not find any targets matching '([^']+)'/i);
    if (missing) e.missingMethod = missing[1];
    const merged = t.match(/merged by ([\w.$]+)/i);
    if (merged) {
      e.conflictMixin = merged[1];
      const ml = t.match(/merged by[^\n]*?([\w.$-]+?)\.mixins?\.json:([\w.$]+)/i);
      if (ml) {
        e.modId = e.modId || ml[1].split(".")[0];
        e.mixinName = ml[2];
      }
    }
    const target = t.match(/\binto ([\w.$/]+)::/i);
    if (target && !(e.injectionFailed && e.targetClass)) e.targetClass = target[1].split(/[./]/).pop();
    const mae = t.match(/MixinApplyError:\s*Mixin\s+\[([\w.$-]+?\.json):([\w.$]+)(?:\s+from mod\s+(\S+?))?\][^\n]*FAILED during APPLY/i);
    if (mae) {
      e.mixinConfig = mae[1];
      e.mixinName = mae[2];
      e.modId = mae[3] || modFromCfg(mae[1]);
      delete e.suspectPage;
      const tg = t.match(/could not find any targets matching '[^']+' in ([\w.$]+)/i);
      if (tg) e.targetClass = tg[1].replace(/\.$/, "");
      const cm = t.match(/annotation on ([\w$]+) could not find any targets/i);
      if (cm) e.mixinCallback = cm[1];
    }
  }

  // 10) 着色器（只认明确的编译/链接失败，避免把 maxGlslCacheSize 之类设置项当成 GLSL 错误）
  // 10a) GLSL 程序链接失败：Link error: L0001 Shader languages do not match
  if (!e.type) {
    const le = t.match(/Link error:\s*(L\d+\s+Shader languages do not match\.?|(?:Error:\s*)?shader version mismatch\.?)/i);
    if (le) {
      e.type = "shader";
      e.shaderLink = le[1].trim();
      const caller = t.match(/at\s+(?:[\w-]+\/\/)?([\w.$]+\.[\w$]+)\([\w$]+\.java:/);
      if (caller) e.shaderCaller = caller[1];
      const cm = t.match(/at\s+(?:[\w-]+\/\/)?(fun\.qu_an\.minecraft\.asyncparticles)[\w.$]*\./i);
      if (cm) e.shaderMod = "asyncparticles";
      const cls = t.match(/at\s+(?:[\w-]+\/\/)?(?:[\w.$]+\.)?([\w$]*Shader[\w$]*)\.<init>\(/);
      if (cls) e.shaderClass = cls[1];
    }
  }
  // 10b) 模组的 shader json 编译失败：Invalid shaders/xxx.json: Couldn't compile fragment program (ns, ns:name) : ERROR: 0:226: ...
  if (!e.type) {
    const sc = t.match(/Invalid\s+(shaders?\/[^:\s]+\.json):\s*Couldn't compile\s+(\w+)\s+program\s*\(([^)]*)\)\s*:\s*(ERROR:[^\n]+)/i);
    if (sc) {
      e.type = "shader";
      e.shaderFile = sc[1];
      e.shaderStage = sc[2];
      e.shaderError = sc[4].trim().slice(0, 200);
      const id = sc[3].match(/([\w.-]+):[\w/]+/);
      if (id) e.shaderId = id[0];
      const tm = t.match(/TRANSFORMER\/([\w-]+)@/i);
      if (id) e.shaderMod = id[1];
      else if (tm) e.shaderMod = tm[1];
    }
  }
  // 10c) 模组自带的 ShaderProgram 直接编译失败：RuntimeException: Failed to compile shader: 0
  if (!e.type && /Failed to compile shader:?\s*\d*/i.test(t)) {
    const fc = t.match(/(Failed to compile shader:?\s*\d+)/i);
    e.type = "shader";
    e.shaderCompile = fc ? fc[1].trim() : "Failed to compile shader";
    const modTable = [];
    for (const line of t.split("\n")) {
      const cols = line.split("|").map((x) => x.trim());
      if (cols.length < 3 || !/^[\w.-]+$/.test(cols[1])) continue;
      const file = cols[0].split(/\s+/).pop();
      if (!file || /\s/.test(file)) continue;
      modTable.push({ jar: /\.jar$/i.test(file) ? file : `${file}.jar`, mod: cols[1] });
    }
    const frames = [];
    for (const line of t.slice(fc ? fc.index : 0).split("\n")) {
      if (frames.length && /^\[?\d/.test(line)) break;
      if (!/^\s+at\s/.test(line)) continue;
      const cm2 = line.match(/at\s+(?:[\w-]+\/\/?)?((?:[\w$]+\.)+[\w$]+)\(/);
      if (!cm2) continue;
      if (/^(?:java|jdk|sun|net\.minecraft|com\.mojang|net\.fabricmc|org\.spongepowered|cpw\.)/i.test(cm2[1])) continue;
      const jm = line.match(/\[([^\]]+\.jar)/);
      frames.push({ cls: cm2[1], jar: jm ? jm[1].split(/[\\/]/).pop() : "" });
    }
    const sf = frames[0];
    if (sf) {
      e.shaderClass = sf.cls.split(".").slice(-2, -1)[0] || sf.cls;
      const tbl = modTable.find((mm) => sf.cls.split(".").includes(mm.mod));
      const useJar = sf.jar || (frames.find((f) => f.jar) || {}).jar || "";
      if (useJar) e.shaderJar = useJar;
      e.shaderMod = tbl ? tbl.mod : useJar ? useJar.replace(/\.jar$/i, "").replace(/-v?\d[\w.+-]*$/i, "") : "";
      if (tbl) e.shaderJar = tbl.jar;
    }
  }
  if (!e.type && /Failed to load required shader|shader (?:program )?(?:compile|link)(?:ing)? fail|\bGLSL\b[^\n]{0,40}(?:error|fail)/i.test(t)) {
    e.type = "shader";
    const sr = t.match(/^.*(?:Failed to load required shader|shader (?:program )?(?:compile|link)(?:ing)? fail|\bGLSL\b[^\n]{0,40}(?:error|fail)).*$/im);
    if (sr) e.shaderRaw = sr[0].trim().slice(0, 200);
  }

  // 11) 跨类别优先级：session.lock / Mixin / 证书 / OSHI 等
  if (e.type === "fabric_entrypoint" && /Critical injection failure|MixinApplyError|InvalidInjectionException|InvalidMixinException/i.test(t)) {
    e.entrypointMod = e.modId;
    delete e.modId;
    e.type = "mixin"; 
    e.suspect = true;
    if (e.linkKind) delete e.suspectPage;
    const cm = t.match(/Critical injection failure:[^\n]*?\bin\s+([\w.$]+)/i);
    if (cm) e.mixinName = cm[1];
  }
  // 入口加载时缺类：fabric-api 类=缺前置；Minecraft 类=模组版本不对
  if (e.type === "fabric_entrypoint" && /ClassNotFoundException|NoClassDefFoundError/i.test(t)) {
    const miss = t.match(/(?:ClassNotFoundException|NoClassDefFoundError):\s*([\w.$/]+)/);
    const cls = miss ? miss[1].replace(/\//g, ".") : "";
    if (/^net\.fabricmc\.fabric\.api\./.test(cls)) {
      e.type = "missing_dep";
      e.depId = "fabric-api";
      e.missingClass = cls;
      e.suspect = true;
    } else if (/^net\.minecraft\./.test(cls)) {
      e.type = "fabric_version_mismatch";
      e.missingClass = cls;
      e.suspect = true;
    }
  }
  // 11.5) 渲染模组引用了未安装的 API 类（Iris/Embeddium 框架帧里 NoClassDefFoundError）
  {
    const occ = Array.from(t.matchAll(/(?:ClassNotFoundException|NoClassDefFoundError):\s*([\w.$/]+)/g)).filter((m) => {
      const start = t.lastIndexOf("\n", m.index) + 1;
      const end = t.indexOf("\n", m.index);
      const line = t.slice(start, end < 0 ? t.length : end);
      return !/\bMixin\/WARN\].*(?:Error loading class:|@Mixin target\b)/i.test(line);
    });
    const depOf = (c) => (/^net\.caffeinemc\.mods\.sodium\./.test(c) ? "sodium"
      : /^net\.irisshaders\.(?:iris|oculus)\./.test(c) ? "iris"
      : /^org\.embeddedt\.embeddium\./.test(c) ? "embeddium"
      : /^me\.jellysquid\.mods\.sodium\./.test(c) ? "sodium"
      : "");
    const withDep = occ.filter((m) => depOf(m[1].replace(/\//g, ".")));
    const late = withDep.filter((m) => m.index > t.length * 0.5);
    const nc = withDep.find((m) => /handler\$\w+\$/.test(t.slice(m.index, m.index + 900))) || late.pop() || withDep[0] || occ[0];
    const cls = nc ? nc[1].replace(/\//g, ".") : "";
    const dep = depOf(cls);
    if (dep && !e.missingMetaClass && (!e.type || e.type === "missing_dep" || e.type === "missing_class" || e.type === "mixin" || e.type === "process_exit")) {
      e.type = "missing_dep";
      e.depId = dep;
      e.missingClass = cls;
      const frame = nc ? t.slice(nc.index, nc.index + 4000) : "";
      const segs = Array.from(frame.matchAll(/\$([a-z][a-z_]{1,15})\$/g), (x) => x[1]).filter((x) => !/\d/.test(x));
      const owner = segs.filter((x) => x !== dep).pop();
      const hm = frame.match(/\b(\w+)\.handler\$\w+\$([\w]+)\$(\w+)\(/);
      if (hm) {
        e.apiDepHost = hm[1];
        e.apiDepMixin = hm[2];
        e.apiDepMethod = hm[3];
      } else {
        const tf = frame.match(/at TRANSFORMER\/([^@/]+)@[^/]*\/([\w.$]+)\.([\w$]+)\(/);
        if (tf) {
          e.apiDepFrameMod = tf[1];
          e.apiDepHost = tf[2].split(".").pop();
          e.apiDepMethod = tf[3];
        }
      }
      e.apiDepOwner = owner || e.apiDepFrameMod;
      const jar = t.match(new RegExp(`${dep}[-_][^\\s,)]*\\.jar`, "i"));
      if (t.includes(`from mod ${dep}`) || jar) e.depPresent = jar ? jar[0] : true;
      // 已经定位到具体 Mixin 失败方（访问器/注入点/冲突等）时不要被 API 缺类分支改名
      const mixinSpecific = !!(e.accessorField || e.missingMethod || e.injectionFailed || e.injectConflictKind || e.injectKindByMethod || e.castMixinExtras || e.redirectMod || e.scannedZero);
      if (mixinSpecific) {
        // 保留前面解析出的失败方 modId
      } else if (owner) e.modId = owner;
      else if (/mixins\.iris\.json/i.test(t)) e.modId = "iris";
      else if (!e.modId) e.modId = dep;
    }
  }

  // 12) 强信号明细（类型由 applyPriority 按权重决定）
  if (!e.modelId) {
    const ml = t.match(/Model loader '([^']+)' not found/i) || t.match(/ModelBlockDefinition\$MissingVariantException/i);
    if (ml) e.modelId = ml[1] || "";
  }
  if (!e.slot) {
    const sl = t.match(/Slot (\d+) not in valid range - \[(\d+),(\d+)\)/i);
    if (sl) {
      e.slot = Number(sl[1]);
      e.slotRange = `[${sl[2]}, ${sl[3]})`;
    }
  }
  if (!e.missingClass) {
    const cn = t.match(/^(?:\[[^\]]*\]\s*)*(?:Caused by: )?(?:java\.lang\.)?(?:ClassNotFoundException|NoClassDefFoundError): ([\w.$/]+)/m);
    if (cn && !/Error loading class:/.test(cn[0])) {
      e.missingClass = cn[1].replace(/\//g, ".");
      const loaderClass = e.missingClass.match(/^(cpw\.mods\.bootstraplauncher\.BootstrapLauncher|net\.fabricmc\.loader\.impl\.launch\.knot\.Knot(?:Client|Server)|org\.quiltmc\.loader\.impl\.launch\.knot\.Knot(?:Client|Server))$/i);
      if (loaderClass) {
        e.type = "loader_class_missing";
        e.suspectPage = "loader-entry-class-missing";
        e.loaderName = /bootstraplauncher/i.test(e.missingClass) ? "Forge" : /quiltmc/i.test(e.missingClass) ? "Quilt" : "Fabric";
      } else if (/net\.minecraftforge\.fml\.common\.launcher\.FMLTweaker/.test(cn[1])) e.suspectPage = "forge-install-corrupted";
    }
  }
  // @Shadow 找不到成员：无论外层已经判成什么类型，都要记录具体 Mixin/成员
  if (!e.missingMethod && !e.shadowKind) {
    const shadow = t.match(/@Shadow (method|field) ([\w$]+)[^\n]{0,160}?in ([\w.-]+\.json):([\w.$]+)/i);
    if (shadow) {
      e.shadowKind = shadow[1];
      e.missingMethod = shadow[2];
      const parts = shadow[3].replace(/\.json$/i, "").split(".").filter((p) => !/^mixins?$/i.test(p));
      e.modId = e.modId || parts[0];
      e.mixinName = e.mixinName || shadow[4];
    }
  }
  // 接口 Mixin 含非 public 方法（预校验阶段直接失败）
  if (!e.interfaceMixin) {
    const im = t.match(/([\w.-]+?)\.mixins?\.json:([\w.$]+):\s*Interface mixin contains a non-public method/i);
    if (im) {
      e.interfaceMixin = true;
      e.modId = e.modId || im[1].replace(/-(?:common|client|server|forge|fabric|neoforge)$/i, "");
      e.mixinName = e.mixinName || im[2];
    }
  }
  // 加载器自身配置项读到 null：Forge/FML 读自己的 toml 失败，在创建窗口阶段抛 NPE
  if (/FMLConfig\$ConfigValue[\s\S]{0,120}?is null/i.test(t)
    && /Description:\s*(?:Initializing game|Render thread)|Failed to call provider\.setupMinecraftWindow|Error loading class:/i.test(t)
    && (!e.type || ["missing_dep", "missing_class", "api_mismatch"].includes(e.type))) {
    e.type = "loader_config_null";
    const fc = t.match(/FMLConfig\$ConfigValue\.getConfigValue\([^)]*?([\w.-]+\.toml)/i);
    if (fc) e.fmlConfigFile = fc[1];
    delete e.suspectPage;
  }
  // 单独出现的类初始化失败需要追查更早的异常，不能把类名当成缺失的前置。
  if (!e.type) {
    const init = t.match(/NoClassDefFoundError:\s*Could not initialize class\s+([\w.$/]+)/i);
    const missing = t.match(/NoClassDefFoundError:\s*([\w.$/]+)/i);
    if (init) {
      e.type = "class_init";
      e.initClass = init[1].replace(/\//g, ".");
      e.suspectPage = "noclassdeffounderror";
    } else if (missing) {
      e.type = "missing_class";
      e.missingClass = missing[1].replace(/\//g, ".");
      e.missingClassError = "NoClassDefFoundError";
    }
  }
  if (/ConcurrentModificationException/.test(t)) {
    const at = t.search(/ConcurrentModificationException/);
    const stack = t.slice(at, at + 7000);
    const transformer = stack.match(/^\s*at\s+TRANSFORMER\/([^@/]+)@([^/\s]+)\/([\w.$]+)\.([\w$<>]+)\(/m);
    if (transformer) {
      e.concurrentMod = transformer[1];
      e.concurrentVersion = transformer[2];
      e.concurrentClass = transformer[3].split(".").pop();
      e.concurrentMethod = transformer[4];
    } else {
      const framework = /^(?:java|javax|jdk|sun|net\.minecraft|net\.minecraftforge|net\.neoforged|net\.fabricmc|org\.quiltmc|org\.spongepowered|com\.google|com\.mojang|cpw|org\.apache|io\.netty)\./i;
      for (const frame of stack.matchAll(/^\s*at\s+((?:[\w$]+\.)+[\w$]+)\.([\w$<>]+)\([^\n]*?\)([^\n]*)/gm)) {
        if (framework.test(frame[1])) continue;
        e.concurrentCaller = `${frame[1]}.${frame[2]}`;
        e.concurrentClass = frame[1].split(".").pop();
        e.concurrentMethod = frame[2];
        const jar = frame[3].match(/\[([^\]]+\.jar)/i);
        if (jar) e.concurrentJar = jar[1].split(/[\\/]/).pop();
        break;
      }
    }
  }
  const prevType = e.type;
  applyPriority(t, e);
  // 坏 jar 的 ASM 警告常常只是启动期噪声：日志后面还有崩溃报告时，以崩溃报告为准
  if (prevType && e.type === "asm_parse" && prevType !== "asm_parse") {
    const ai = t.search(/Unable to read a class file correctly|There was a problem reading the entry/i);
    const ci = t.search(/Minecraft Crash Report|Description:\s*(?:Ticking|Error executing|Rendering|Initializing|Server thread|Exception)/i);
    if (ai >= 0 && ci > ai) {
      e.type = prevType;
      delete e.priority;
      delete e.suspect;
    }
  }
  // 模组兼容代码引用了已装依赖的 API 类，但已装版本里没有这个类：按“API 版本不匹配”出卡
  if (e.type === "missing_class") {
    const installed = {};
    for (const m of Array.from(t.matchAll(/^\s*-\s+([\w-]+)\s+([\w.+~-]+)\s*$/gm))) {
      if (!installed[m[1]]) installed[m[1]] = m[2];
    }
    const ncs = Array.from(t.matchAll(/NoClassDefFoundError:\s*([\w./$]+)/g));
    for (const m of ncs) {
      const cls = m[1].replace(/\//g, ".");
      const segs = cls.split(".");
      const frame = t.slice(m.index, m.index + 2000);
      const tf = frame.match(/at (?:TRANSFORMER\/)?([\w-]+)@[^/\n]*\/([\w.$]+)\.([\w$]+)\(/);
      if (!tf) continue;
      const callerMod = tf[1];
      const hostFull = tf[2];
      const method = tf[3];
      let dep = "";
      for (const seg of segs) {
        if (seg.length < 3 || seg === callerMod) continue;
        const jarRe = new RegExp(`(?:^|[^\\w-])${seg}[-_][^\\s]*?\\.jar`, "i");
        if (installed[seg] || jarRe.test(t) || new RegExp(`from mod ${seg}\\b`, "i").test(t)) {
          dep = seg;
          break;
        }
      }
      if (!dep) continue;
      let ver = installed[dep] || "";
      if (!ver) {
        const jm = t.match(new RegExp(`(?:^|[^\\w-])${dep}[-_][^\\s]*?\\.jar`, "i"));
        if (jm) {
          const v = jm[0].replace(/\.jar$/i, "").match(/[-_](\d+(?:\.\d+)+(?:[-+][A-Za-z0-9.]+)?)/);
          if (v) ver = v[1];
        }
      }
      e.type = "api_mismatch";
      e.apiCaller = callerMod;
      e.apiDep = dep;
      e.apiDepVersion = ver;
      e.apiClass = cls;
      e.apiHost = hostFull.split(".").pop();
      e.apiMethod = method;
      e.modId = callerMod;
      e.depId = dep;
      delete e.suspectPage;
      break;
    }
  }
  // 网络异常：补上异常类型、目标主机和下载文件，避免只剩一句“连接超时”
  if (!e.type) {
    const netExceptions = Array.from(t.matchAll(/\b(UnknownHostException|ConnectException|SocketTimeoutException|HttpConnectTimeoutException|SSLHandshakeException)\b:?([^\n]*)/g));
    const ne = netExceptions.find((m) => {
      const lineStart = t.lastIndexOf("\n", m.index) + 1;
      const lineEnd = t.indexOf("\n", m.index);
      const line = t.slice(lineStart, lineEnd < 0 ? t.length : lineEnd);
      return !(/Exception while fetching manifest/i.test(line) && /Using cached version or offline fallback/i.test(line));
    });
    if (ne) {
      e.type = "net_timeout";
      e.netError = ne[1];
      e.netMessage = (ne[2] || "").replace(/^[:\s]+/, "").trim().slice(0, 120);
      const url = t.match(/https?:\/\/[^\s"'<>）)]+/i);
      if (url) {
        e.netUrl = url[0];
        const host = url[0].match(/^https?:\/\/([^/\s:]+)/i);
        if (host) e.netHost = host[1];
      }
      if (/UnknownHostException/.test(ne[1])) e.suspectPage = "network-dns";
      else if (/ConnectException/.test(ne[1])) e.suspectPage = "connection-refused";
      else if (/TimeoutException/.test(ne[1])) e.suspectPage = "sockettimeoutexception";
    }
  }
  // 日志截断 / 崩溃报告另存：分类器只能给泛化页面，这里补具体阶段
  if (!e.type) {
    const saved = t.match(/Crash report saved to:?\s+(?:#@!@#\s*)?([^\n]+?\.txt)/i);
    if (saved) {
      e.type = "crash_saved";
      e.crashPath = saved[1].trim();
      if (/Cowardly refusing to send event[^\n]*broken mod state/i.test(t)) e.brokenModState = true;
      if (/--\s*Affected level\s*--/.test(t) && !/^Description:/m.test(t)) {
        e.crashTail = true;
        const pl = t.match(/All players:[^\n]*?pos=\(([^)]+)\)/) || t.match(/All players:[^\n]*?x=(-?[\d.]+),\s*y=(-?[\d.]+),\s*z=(-?[\d.]+)/);
        if (pl) e.coords = pl[3] ? `${pl[1]},${pl[2]},${pl[3]}` : pl[1];
        const dim = t.match(/Level dimension:\s*([\w:.-]+)/);
        if (dim) e.levelDim = dim[1];
        const ec = t.match(/OpenJDK exited with code\s*:\s*(-?\d+)/i);
        if (ec) e.exitCode = Number(ec[1]);
      }
    }
  }
  const noMixWarn = t
    .replace(/^.*Error loading class:[^\n]*$/gm, "")
    .replace(/^.*(?:net\.java\.games\.input|Failed to acquire device|javax\.imageio\.IIOException|Can't read input file)[^\n]*$/gim, "");
  // 进程异常退出：有退出码但日志里没有任何 Java 异常，只能按“无栈退出”处理
  const hasRealExc = /(?:^|[\s:(])(?:[a-z][\w$]*\.)+[A-Z][\w$]*(?:Exception|Error)\b|Caused by:|\bFATAL\]|OutOfMemoryError|Crash report saved/i.test(noMixWarn);
  const normalWrapperClose = /^0xffffffff$/i.test(String(e.exitCodeRaw || ""))
    && /(?:Saving and pausing game|Saving chunks for level|Stopping server|Stopping singleplayer server)/i.test(t)
    && !/Minecraft Crash Report|Crash report saved to|OpenJDK exited with code|A fatal error has been detected|Unreported exception thrown|Mod loading has failed|Exception in thread|Dear ImGui Assertion Failed/i.test(t);
  if (!e.type && e.exitCodeRaw && ![6, 137, 139].includes(e.exitCode) && !hasRealExc && !normalWrapperClose) {
    e.type = "process_exit";
    const tail = t.split("\n").map((x) => x.trim()).filter((x) => x && !/^=+$/.test(x) && !/^(?:#\s*)?(?:Process exited|OpenJDK exited)/i.test(x));
    if (!e.stage && tail.length) {
      const line = tail[tail.length - 1];
      const cut = line.lastIndexOf("]: ");
      e.stage = (cut >= 0 ? line.slice(cut + 3) : line).slice(0, 200);
    }
  }
  const bootMark = /ModLauncher running|Launching target '|Trying GL version|Loading Minecraft \d|Magic cookie|MappingManager|FMLTweaker|Building game content classloader|Mixing .* from .* into|authlib-injector/i.test(t);
  const playMark = /TitleScreen opened|Injecting existing registry data|Reloading ResourceManager|Data keys \[|Fixed broken POI|Saving and pausing game/i.test(t);
  const stopMark = /Stopping server|Stopping singleplayer server|Dispatching unloading event|Storage thread .* stopped/i.test(t);
  if (
    !e.type &&
    (bootMark || playMark || stopMark) &&
    !hasRealExc &&
    !/exit code|exited with code|exit with \d|Process exited|Crash report saved|OutOfMemoryError|FATAL\]/i.test(noMixWarn) &&
    !/Sound engine started|Created:\s*\d+x\d+|Time from main menu to in-game|Stopping!|Loaded \d+ advancements/i.test(t) &&
    t.length < 400000
  ) {
    const lines = t.split("\n").map((x) => x.trim()).filter((x) => x && !/^=+$/.test(x));
    e.type = "log_truncated";
    e.logPhase = stopMark ? "stop" : bootMark ? "boot" : "play";
    const last = lines[lines.length - 1] || "";
    const cut = last.lastIndexOf("]: ");
    e.lastStage = (cut >= 0 ? last.slice(cut + 3) : last).slice(0, 200);
    const mv = t.match(/--version,\s*([^\s,\]]+)/) || t.match(/for Minecraft\s+([\w.-]+)\s+loading/i);
    if (mv) e.mcVersion = mv[1];
    const jv = t.match(/JVM identified as[^\n]*?(\d+\.\d[\w.+-]*)/i) || t.match(/java version\s+(\d+\.\d[\w.+-]*)/i) || t.match(/^Java is\s+([^\n]+)/im);
    if (jv) e.javaVersion = jv[1].trim();
  }
  // 已经判定为模型/配置/压缩包问题时，通用异常页面会抢走更准确的页面
  if (
    e.suspectPage &&
    ["null-pointer-exception", "npe-render", "illegalstateexception", "exceptionininitializererror"].includes(e.suspectPage) &&
    ["model_parse", "config_parse", "zip_corrupt", "class_version"].includes(e.type)
  ) {
    delete e.suspectPage;
  }
  // 8.9 的元数据缺失：后面的通用规则可能把 modId 改成别的模组，这里按 apply 行回正
  if (e.missingMetaClass) {
    const ap = t.match(/Mixin apply for mod (\S+) failed\s+[\w.$-]+\.json:([\w.$]+)/i);
    if (ap) {
      e.modId = ap[1];
      e.mixinName = ap[2];
    }
  }
  if (e.type === "native_crash" && isHolyCrash(e)) {
    e.suspectPage = "holy-gl4es-native-crash";
  }
  e.evidence = extractEvidence(t);
  return e;
}

const A = (s) => s.filter(Boolean);

function isHolyCrash(e) {
  const mod = String(e.nativeModule || "").split(/[\\/]/).pop();
  return mod
    ? /^libgl4es(?:_114)?\.so$/i.test(mod)
    : /^Holy-GL4ES$/i.test(e.renderer || "");
}

function buildSolutionRaw(fault, entities) {
  const e = entities || {};
  const id = fault.id;

  // Forge/NeoForge 崩溃报告里的 Failure message 块：可能同时有缺失和版本不满足
  if (e.fmRows && e.fmRows.length) {
    const missing = e.fmRows.filter((r) => r.missing);
    const wrong = e.fmRows.filter((r) => !r.missing);
    const fmt = (r) => `${r.dep}${r.range ? ` ${formatRange(r.range)}` : "（任意版本）"}`;
    if (wrong.length) {
      const depIds = Array.from(new Set(wrong.map((r) => r.dep)));
      const mcW = wrong.find((r) => /^minecraft$/i.test(r.dep));
      const mcPos = mcW ? rangePosition(mcW.range, mcW.actual) : "";
      const fixStep = mcW
        ? mcPos === "high"
          ? `Minecraft 当前是 ${mcW.actual}，比这个模组支持的上限还新；降级到满足${formatRange(mcW.range)}的版本，或换成支持 ${mcW.actual} 的模组构建`
          : mcPos === "low"
            ? `Minecraft 当前是 ${mcW.actual}，低于模组要求；升级到满足${formatRange(mcW.range)}的版本，或换成支持 ${mcW.actual} 的模组构建`
            : `模组要求 ${formatRange(mcW.range)}，当前是 ${mcW.actual}；换成匹配这个区间的游戏或模组构建`
        : `把 ${depIds.join("、")} 升级到同时满足以上版本要求的版本，或者移除不兼容的模组`;
      return {
        fault: depIds.length === 1 ? `依赖 ${depIds[0]} 的版本不符合要求` : "多个依赖的版本不符合要求",
        evidence: A([
          ...wrong.map((r) => `${r.mod} 需要 ${fmt(r)}，当前是 ${r.actual}`),
          ...missing.map((r) => `${r.mod} 需要 ${fmt(r)}，当前没有安装`),
        ]).join("；"),
        steps: A([
          fixStep,
          mcW ? "不想改整个实例的版本，就移除这些模组，或找支持当前 Minecraft 的替代品" : "",
          missing.length ? `同时安装：${Array.from(new Set(missing.map((r) => fmt(r)))).join("、")}` : "",
        ]),
        notes: ["仅修改 mods.toml 或配置文件中的版本号无法解决问题。模组代码仍按旧版本编译，加载后仍会崩溃"],
      };
    }
    const uniqMissing = missing.filter((r, i, arr) => (
      arr.findIndex((x) => x.mod === r.mod && x.dep === r.dep && x.range === r.range) === i
    ));
    const needers = Array.from(new Set(uniqMissing.map((r) => r.mod)));
    const depIds = Array.from(new Set(uniqMissing.map((r) => r.dep)));
    return {
      fault: depIds.length === 1 ? "缺少前置模组" : "缺少多个前置模组",
      evidence: `${uniqMissing.map((r) => `${r.mod} 需要 ${fmt(r)}`).join("、")}，但当前没有安装`,
      steps: A([
        needers.length === 1
          ? `安装：${uniqMissing.map((r) => fmt(r)).join("、")}`
          : `安装 ${depIds.join("、")}，版本要同时满足上面每个模组的要求`,
        needers.length === 1 ? `不需要 ${needers[0]} 的话，可以把它移除` : "不需要其中某个模组的话，可以把它移除",
        "安装完成后重新启动游戏，不要仅修改配置文件中的版本号",
      ]),
    };
  }

  if (e.type === "imgui_assert") {
    return {
      fault: "ImGui 字体图集构建断言失败",
      evidence: A([
        `Dear ImGui Assertion Failed${e.imguiAssertion ? `: ${e.imguiAssertion}` : ""}`,
        e.imguiCaller ? `；调用栈定位到 ${e.imguiCaller}.${e.imguiMethod || "<unknown>"}` : "；日志没有识别到具体调用方",
        e.imguiSource ? `；断言位置 ${e.imguiSource}` : "",
      ]).join(""),
      steps: A([
        e.imguiCaller ? `更新或回退调用 ${e.imguiCaller} 的模组，再用副本实例验证` : "更新或回退最近新增的界面 / 字体模组，再用副本实例验证",
        "暂时关闭自定义字体、字体资源包或相关界面扩展，确认是否由字体图集构建触发",
        "若仍复现，提交完整断言位置、调用栈、模组版本和 latest.log 给对应模组作者",
      ]),
      notes: ["Mixin WARN 中的可选目标 ClassNotFoundException 不等于缺少 Sodium 或 Embeddium 前置"],
    };
  }

  if (e.type === "config_parse") {
    const file = e.configFile ? e.configFile.split(/[\\/]/).pop() : "";
    const who = e.configMod ? `（${e.configMod}）` : "";
    const isJson = /\.json$/i.test(file);
    const isJsonError = /JsonSyntaxException|JsonParseException|MalformedJsonException|Expected BEGIN_/i.test(e.configError || "");
    const jsonFailure = isJson || (!file && isJsonError);
    if (e.configKind === "resourcepack") {
      return {
        fault: `资源包读取失败（${file}）`,
        evidence: `${file} 的资源包元数据无法读取：${e.configError || "MalformedJsonException"}`,
        steps: [
          `检查 ${file} 对应的资源包或模组；若可单独停用，暂时停用后重试`,
          "核对资源包及其来源是否支持当前 Minecraft 版本，优先选择兼容版本",
          "需要检查文件时，备份后查看 pack.mcmeta 的 JSON 格式和版本字段",
          "资源包报错可能只影响该包；若游戏仍崩溃，请查看同一时间的崩溃报告",
        ],
        notes: ["资源包元数据报错不一定导致游戏崩溃"],
      };
    }
    if (e.configFile === "版本 JSON" || /^版本 JSON/.test(e.configFile || "")) {
      const field = /pack_version/i.test(e.configPath || "") ? "pack_version" : /pack_format/i.test(e.configPath || "") ? "pack_format" : "pack_version / pack_format";
      return {
        fault: `版本 JSON 字段类型不对（${field}）`,
        evidence: A([
          `Fabric Loader 启动时读版本 JSON 失败：${e.configError || "JsonSyntaxException"}`,
          e.configPath ? `（path ${e.configPath}）` : "",
          `：${field} 应该是数字，现在被写成了对象/字符串；日志停在 MinecraftGameProvider.locateGame，游戏还没加载`,
        ]).join(""),
        steps: [
          "先备份实例和存档，再通过启动器另建或重新安装对应版本，检查版本 JSON（version.json）",
          `如果自己改过 version.json，参照同版本的正常文件核对 ${field} 的类型和取值`,
          "整合包/第三方启动器导入的版本，重新用官方 FCL 安装一次该版本",
          "确认没有别的启动器往同一个 .minecraft/versions 里写过同名版本目录",
        ],
        notes: [
          "这是启动器/版本元数据里的 JSON 字段类型写错了，和模组、Java 参数无关；移除模组无效",
          "字段含义和类型以对应版本的元数据格式为准",
        ],
      };
    }
    return {
      fault: file ? `配置文件解析失败（${file}）` : "配置文件解析失败",
      evidence: A([
        file ? `${file} 无法解析${e.configError ? `：${e.configError}` : ""}${who}` : "",
        !file && e.configMod ? `模组 ${e.configMod} 的配置解析失败${e.configError ? `：${e.configError}` : ""}` : "",
        !file && !e.configMod && e.configError ? `配置解析错误：${e.configError}` : "",
      ]).join("；") || "日志出现配置解析异常",
      steps: A([
        file ? `先备份 ${file}，再核对文件来源及报错位置；若属于可重新生成的配置，可移出后重启验证` : jsonFailure ? "根据异常栈和报错前后的日志定位实际读取的 JSON 来源，再备份对应文件" : "查看完整异常栈，确认正在解析的文件，再备份对应配置",
        e.configMod && e.configMod !== "Forge"
          ? `重点检查 ${e.configMod} 的配置文件`
          : jsonFailure
            ? `重点检查 ${file || "报错的 JSON"} 最近是否被编辑或合并过`
            : "重点检查 config/fml.toml 与最近改过的 TOML",
        jsonFailure ? "按报错行列和字段路径核对 JSON 结构，不要默认去改 TOML" : "不要手改 TOML 的键名/括号，保存为 UTF-8",
        "整合包用户重新校验/解压配置",
      ]),
      notes: [jsonFailure ? "JSON 的引号/括号/逗号要成对，保存为 UTF-8" : "TOML 的键名/括号要符合语法，保存为 UTF-8"],
    };
  }

  if (e.type === "session_lock") {
    if (e.sessionLockInvalid) {
      return {
        fault: "存档会话已关闭（Lock is no longer valid）",
        evidence: A([
          "IllegalStateException: Lock is no longer valid",
          e.sessionLockCall ? `；栈里 ${e.sessionLockCall}` : "",
          e.sessionLockBackup ? "，说明这个存档会话已经被关闭，界面还在拿它做备份" : e.sessionLockServer ? "，说明这个存档会话已经被关闭，游戏又拿它开集成服务器" : "，说明这个存档会话已经被关闭，游戏还在继续使用它",
        ]).join(""),
        steps: [
          "完全退出游戏（清掉后台进程）后重新启动，再进这个存档",
          "确认没有同时开两个游戏实例 / 两台设备共用同一个存档目录",
          "反复出现就先备份存档，再删除存档目录里的 session.lock",
          "不要把存档放在会自动同步的网盘目录里，锁文件容易被抢",
        ],
        notes: ["这是存档会话锁失效，不是模组冲突，移除模组通常无效"],
      };
    }
    return {
      fault: "存档被 session.lock 占用（疑似另一个游戏进程）",
      evidence: "日志出现 Failed to check session lock, aborting；存档目录被另一个进程占用，或没有写权限",
      steps: [
        "先关闭所有正在运行的游戏 / 启动器实例，包括后台进程",
        "确认没有游戏在跑后，删除存档目录里的 session.lock，再启动",
        "如果 session.lock 反复出现，检查存储权限 / 空间，或把存档复制到新目录",
        "不要删除整个存档，仅删除 session.lock",
      ],
    };
  }

  if (e.type === "auth_cert") {
    const expiry = e.certExpiry ? `（证书 NotAfter: ${e.certExpiry}）` : "";
    return {
      fault: "账号认证证书过期 / 校验失败（疑似）",
      evidence: `PKIX path validation failed / CertificateExpiredException${expiry}`,
      steps: [
        "先校准设备和系统时间（打开自动同步网络时间）",
        "更新系统根证书 / 启动器；外置登录检查皮肤站证书",
        "换用启动器内置账号登录，或重新登录刷新令牌",
        "不要关闭证书校验来“修复”，那样只是绕过问题",
      ],
    };
  }

  if (e.type === "oshi_ffm") {
    if (e.oshiPatcher) {
      return {
        fault: "启动器 MioLibPatcher 的 OSHI 补丁类缺失，系统信息读取失败",
        evidence: `MioLibPatcher 修补 OSHI 时找不到 ${e.oshiStub || "OshiLibcFunctionsStub"}（ClassNotFoundException）`,
        steps: [
          "把启动器（Zalith / MioLibPatcher）更新到最新版",
          "重新安装启动器内置的 MioLibPatcher.jar，或换用不带该补丁的启动器版本",
          "换一个完整的 Java 21 / 17 运行时作为兜底",
          "OSHI 只影响系统信息，若游戏本身能启动可暂时忽略",
        ],
      };
    }
    return {
      fault: `OSHI 系统信息库缺少 libc 符号（${e.oshiSymbol || "setutxent"}）`,
      evidence: A([
        e.oshiSymbol ? `NoSuchElementException: Symbol not found: ${e.oshiSymbol}` : "",
        "OSHI 的 FFM 实现在当前 Android libc 里找不到该符号",
        "随后 oshi.software.os.linux.LinuxOperatingSystemFFM 初始化失败",
      ]).join("；"),
      steps: [
        "换一个完整的 Java 21 / 17 运行时（重新安装或换发行版）",
        "更新 FCL / 启动器；旧版系统信息库对新 Android 内核可能不兼容",
        "如果只是系统信息页报错、游戏能启动，可以暂时忽略",
        "不要按 JNA / libc.so.6 处理，这个错误在 OSHI 的 FFM 实现",
      ],
    };
  }

  if (e.type === "kotlin_provider") {
    const files = (e.kotlinFiles || []).map((f) => f.file).filter(Boolean);
    const providerRaw = e.provider || "kotlinforforge";
    const isKotlin = /^klf$|kotlin/i.test(providerRaw);
    const providerLabel = isKotlin ? `Kotlin for Forge（${providerRaw}）` : providerRaw;
    return {
      fault: `缺少语言提供器 ${providerLabel}，模组无法加载`,
      evidence: A([
        files.length
          ? `${files.slice(0, 2).join("、")}${files.length > 2 ? ` 等 ${files.length} 个文件` : ""} 需要 ${providerLabel}${e.providerVersion ? ` ${e.providerVersion} 或更高` : " 提供器"}`
          : `日志提示需要 ${providerLabel} 提供器`,
        "日志里的 language provider 没有加载成功，加载器在识别 jar 阶段就中止了",
      ]).join("；"),
      steps: [
        `安装与当前加载器 / 游戏版本匹配的 ${e.provider || "Kotlin for Forge"}`,
        "Forge 用 Kotlin for Forge，Fabric 用 Fabric Language Kotlin，请选择与当前加载器匹配的版本",
        "安装完成后重新启动游戏；不要只改 mods.toml 里的依赖声明",
      ],
    };
  }

  if (e.type === "missing_dep") {
    const who = e.modName || e.modId;
    if (e.deps && e.deps.length > 1) {
      // 按（依赖 + 区间）分组，同一组里列出所有请求方，避免重复与错配归属
      const groups = new Map();
      for (const d of e.deps) {
        const key = `${d.id}@@${String(d.range || "").trim()}`;
        if (!groups.has(key)) groups.set(key, { id: d.id, range: d.range, reqs: [] });
        const g = groups.get(key);
        const req = d.name || d.modId || "未知模组";
        if (!g.reqs.includes(req)) g.reqs.push(req);
      }
      const grouped = Array.from(groups.values());
      const shown = grouped.slice(0, 6).map((g) => {
        const reqs = g.reqs.length > 4 ? `${g.reqs.slice(0, 4).join("、")} 等 ${g.reqs.length} 个模组` : g.reqs.join("、");
        return `${g.id}（${rangeText(g.range)}，${reqs} 需要）`;
      });
      const more = grouped.length > shown.length ? ` 等 ${grouped.length} 组` : "";
      const ids = Array.from(new Set(grouped.map((g) => g.id)));
      const mcMis = Array.isArray(e.mcMismatch) && e.mcMismatch.length
        ? `另外日志提示 ${e.mcMismatch.slice(0, 2).map((r) => `${r.name} 需要 Minecraft ${r.range}，当前 ${r.actual}`).join("；")}`
        : "";
      const rm = e.replaceMod;
      const rmWant = rm && rm.want ? rm.want.replace(/^任意\s*/, "") : "";
      const rmText = rm
        ? `另外 ${rm.name || rm.id} ${rm.version || ""} 与 ${rm.peer}${rm.peerRange ? ` ${rm.peerRange}` : ""} 不兼容${rm.installedPeer ? `（已装 ${rm.installedPeer}）` : ""}，需要换成${rmWant ? ` ${rmWant}` : "兼容版本"}`
        : "";
      return {
        fault: "缺少多个前置模组",
        evidence: A([
          `日志列出 ${e.deps.length} 处前置缺失：${shown.join("；")}${more}`,
          mcMis,
          rmText,
        ]).join("；"),
        steps: A([
          `一次装齐：${ids.join("、")}`,
          "按日志“Fix/确定了一种可能的解决方法”里的版本建议逐个安装，再重新启动游戏",
          rm ? `把 ${rm.name || rm.id} 换成与 ${rm.peer} 兼容的${rmWant ? ` ${rmWant}` : "版本"}（日志已给出替换建议）` : "",
          mcMis ? "另外把游戏版本或需要更高版本的模组换成互相匹配的构建" : "",
        ]),
      };
    }
    if (e.apiDepOwner && e.type === "missing_dep") {
      const who2 = e.apiDepOwner;
      const host = e.apiDepHost ? `${e.apiDepHost}.${e.apiDepMethod}` : "游戏启动流程";
      const mc = e.gameVersion || e.mcVersion || "";
      const jarName = typeof e.depPresent === "string" ? e.depPresent : "";
      const shader = who2 === "iris" || who2 === "oculus";
      return {
        fault: e.depPresent
          ? `${shader ? "光影模组" : who2} 需要的 ${e.depId} 版本 / 加载器不对（找不到类 ${e.missingClass.split(".").pop()}）`
          : `${shader ? "光影模组" : who2} 缺少 ${e.depId}，启动即崩`,
        evidence: A([
          `${who2}${e.apiDepMixin && e.apiDepMixin !== who2 ? ` 的 ${e.apiDepMixin}` : ""} 在 ${host} 里引用了 ${e.depId} 的 API 类 ${e.missingClass}`,
          e.depPresent
            ? `，日志里${jarName ? `有 ${jarName}` : `加载了 ${e.depId}`}，但这个构建没提供该类（版本太旧或加载器不对），NoClassDefFoundError 终止启动`
            : `，实例里没有装 ${e.depId}，所以 NoClassDefFoundError 直接终止启动`,
        ]).join(""),
        steps: e.depPresent
          ? A([
              mc ? `把 ${e.depId}${jarName ? `（现在是 ${jarName}）` : ""}换成 ${mc} 对应加载器的最新构建` : `把 ${e.depId}${jarName ? `（现在是 ${jarName}）` : ""}换成与当前游戏版本、加载器匹配的最新构建`,
              jarName && /fabric/i.test(jarName) ? "Fabric 版不能直接塞进 Forge / NeoForge 实例，要用该加载器的官方构建" : `版本要跟上 ${who2}，不能只升 ${who2} 不升 ${e.depId}`,
              `换完仍报同一个类，就把 ${who2} 也换成与 ${e.depId} 匹配的版本`,
            ])
          : A([
              mc ? `安装 ${mc} 对应的 ${e.depId} 构建，加载器和版本都要对上` : `安装与当前游戏版本、加载器都匹配的 ${e.depId} 构建`,
              `${e.depId} 只支持别的加载器时，换用等效的渲染模组（如 Embeddium + Oculus），别两个一起装`,
              `不需要 ${who2} 的话，移除 ${who2} 也能启动`,
            ]),
        notes: ["这是缺依赖导致的类找不到，不是 Java 或内存问题"],
      };
    }
    const range = e.depRange && !/^(?:\*|任意(?:版本)?|any(?: version)?)$/i.test(e.depRange.trim())
      ? formatRange(e.depRange) : "";
    const ver = range ? ` ${range}` : "";
    return {
      fault: "缺少前置模组",
      evidence: who
        ? e.depActual
          ? `模组 ${who} 需要 ${e.depId}${ver}，当前是 ${e.depActual}，版本不对`
          : `模组 ${who} 需要 ${e.depId === "fabric-api" ? (e.sawFabricApi ? "Fabric API(fabric-api)" : "Fabric API(fabric api)") : `${e.depId}(${e.depId})`}${ver}，但当前没有安装${e.missingClass ? `（缺少类 ${e.missingClass}）` : ""}`
        : A([
            `缺少前置模组 ${e.depId}${ver}`,
            e.modClass ? `，${e.modClass} 在启动时抛出 "not present, not yet loaded or too old"` : "",
            e.modJar ? `（${e.modJar}）` : "",
            e.modClass ? "，Forge 直接 Unable to launch" : "",
          ]).join(""),
      steps: A([
        ver ? `在 ${e.depId} 的发布页选择满足 ${range}、且支持当前 Minecraft 和模组加载器的版本` : `在 ${e.depId} 的发布页选择支持当前 Minecraft 和模组加载器的版本`,
        who ? `不需要 ${who} 的话，可以把它移除` : "",
      ]),
    };
  }

  if (e.type === "suspected_mod") {
    const frameOverride =
      e.frameMod &&
      e.frameMod !== e.modId &&
      /^(?:architectury|forge|neoforge|eventbus|minecraft)$/i.test(e.modId)
        ? e.frameMod
        : "";
    const mod = frameOverride || e.modId;
    return {
      fault: `模组 ${mod} 崩溃`,
      evidence: A([
        frameOverride
          ? `崩溃堆栈在 ${mod}；崩溃报告标为 Suspected Mod 的 ${e.modName} 只是事件分发`
          : `崩溃报告把它标为 Suspected Mod：${e.modName}（${e.modId} ${cleanVersion(e.modVersion)}）`,
        e.mixinClass ? `，出问题的 Mixin 是 ${e.mixinClass}` : "",
        e.targetClass ? `，目标 ${e.targetClass}` : "",
        e.exceptionMsg ? `；异常：${e.exceptionMsg}` : "",
      ]).join(""),
      steps: [
        `在 ${mod} 的发布页核对 Minecraft 版本、模组加载器类型及版本要求，选择与当前实例兼容的文件`,
        `同时核对 ${mod} 的前置依赖版本；若没有兼容文件，可先备份实例并暂时移除 ${mod}`,
        "修改完成后重新启动游戏；不要只改 jar 里的版本号",
      ],
    };
  }

  if (e.type === "shutdown_watchdog") {
    return {
      fault: "关闭游戏超时（Client shutdown watchdog）",
      evidence: A([
        `游戏已经 Stopping、保存完区块${e.lastDimension ? `（最后一个维度 ${e.lastDimension}）` : ""}后，Client shutdown watchdog 线程的超时到了`,
        "，连续输出 Preparing crash report 并强制结束；存档此时已保存",
      ]).join(""),
      steps: [
        "存档已经保存，直接强制关闭游戏不会回档",
        "每次退出都卡的话，先关闭光影或换一个渲染器再试",
        "如果仍然卡住，请更新或移除最近加入的渲染、UI 类模组",
      ],
    };
  }

  if (e.type === "jvm_broken") {
    const inst = e.instance ? `（${e.instance}）` : "";
    if (e.javaNativeMismatch) {
      return {
        fault: "Java 运行时文件与本地实现不匹配（UnsatisfiedLinkError）",
        evidence: A([
          `JVM 初始化时找不到 ${e.javaNativeClass || "Java 内部类"}.${e.javaNativeMethod || "native 方法"} 对应的本地实现`,
          e.javaNativeSymbol ? `；${e.javaNativeSymbol}` : "",
          "；这发生在游戏加载前，通常表示 Java 类文件与运行时本地库不是同一套构建",
        ]).join(""),
        steps: [
          "在启动器设置中重新选择或安装一套完整、匹配当前系统和 CPU 架构的 Java 运行时",
          "确认启动器没有把一个 Java 安装目录中的类库与另一目录的 native 库混用",
          "移除手动复制的 Java DLL / SO 或第三方运行时注入后再启动",
          "用新选择的运行时启动一个干净实例；若仍报错，保留 Java 路径、架构和完整启动日志",
        ],
        notes: ["这是 Java 启动环境本身的 native 链接失败；当前日志没有指向某个模组"],
      };
    }
    if (e.vmReason) {
      const rt = A([e.javaRuntime ? `Java Runtime: ${e.javaRuntime}` : "", e.mcVersion ? `Minecraft ${e.mcVersion}` : ""]).join(" / ");
      return {
        fault: "Java 虚拟机无法创建（Could not create the Java Virtual Machine）",
        evidence: `启动器调用 JVM 时直接报 Could not create the Java Virtual Machine${rt ? `（${rt}）` : ""}，连启动参数都没有解析成功`,
        steps: [
          "先换一个完整的 64 位 Java 8 / 17 / 21 运行时，再启动",
          "把内存上限调低（例如 1024M / 768M），排除设备内存不足",
          "移除重复的 javaagent / 启动参数，尤其是旧版 Cacio、MioLibPatcher",
          "不要先移除模组，这个错误发生在 JVM 启动之前",
        ],
      };
    }
    if (e.javaModule) {
      return {
        fault: "Java 运行时缺少模块（VM 初始化失败）",
        evidence: `JVM 找不到 ${e.javaModule} / agent library instrument${inst}，当前 Java 运行时镜像不完整`,
        steps: [
          "在 FCL 版本设置 → Java 版本里换一个完整 Java 再启动",
          "列表里没有合适的 Java，就先重新下载/导入一个，别用被裁剪过的运行时",
          "不要移除模组或改 JVM 参数，这个错误在 Java 本身",
        ],
      };
    }
    return {
      fault: "Java 运行时损坏（VM 初始化失败）",
      evidence: `JVM 初始化时就找不到 java.lang.Object${inst}，说明当前 Java 运行时文件不完整或和实例不匹配`,
      steps: [
        "在 FCL 版本设置 → Java 版本里换一个 Java 再启动",
        "例如 1.12.2 通常使用 Java 8；其他版本请按 Minecraft 和加载器的要求选择 Java",
        "列表里没有合适的 Java，就先下载/导入一个",
        "不要先移除模组、改内存或换渲染器，这个错误在 Java 本身",
      ],
    };
  }

  if (e.type === "old_lwjgl_sdl") {
    const fcl = e.fclVersionCode ? `FCL Version Code ${e.fclVersionCode}，` : "";
    return {
      fault: e.sdlUnsatisfied
        ? `SDL 本地库加载失败（找不到 ${e.missingLib || "libSDL3.so"}）`
        : "SDL / LWJGL 本地库初始化失败（NoClassDefFoundError）",
      evidence: e.sdlUnsatisfied
        ? A([
            `${fcl}UnsatisfiedLinkError: Failed to locate library: ${e.missingLib || "libSDL3.so"}`,
            `；启动器的 LWJGL natives 里没有这个库，26.x 的 SDL 后端需要它，常见于启动器版本旧或 natives 没下全`,
          ]).join("")
        : `${fcl}启动器的 LWJGL natives 缺少 ${e.missingLib}：26.x 的 SDL 后端需要它，常见于启动器版本旧或 natives 没下全`,
      steps: [
        "把 FCL 更新到最新版：新版 natives 自带 libSDL3.so",
        "已经是新版就在 FCL 删除该版本重新安装，让启动器重新下载 LWJGL 和 natives",
        "如果仍然失败，请在启动器里重新下载对应版本的运行库，别手动拷库",
      ],
      notes: ["不要手动复制 libraries 里的 LWJGL，也不要混用不同启动器的运行库"],
    };
  }

  if (e.type === "duplicate_asm") {
    const list = (e.asmJars && e.asmJars.length ? e.asmJars : ["asm-9.x", "asm-all-5.0.4"]).join(" 和 ");
    return {
      fault: "classpath 里有重复的 ASM",
      evidence: `Fabric Loader 发现两套 ASM：${list}，都包含 org.objectweb.asm.ClassReader，拒绝启动`,
      steps: [
        "删除旧版 asm-all-5.0.4.jar（libraries/org/ow2/asm/asm-all/5.0.4）",
        "或在 FCL 里重新安装该版本，让 libraries 重新生成",
        "更新 FCL，新版会自动替换旧 asm-all",
        "不要移除模组，问题在运行库重复",
      ],
    };
  }

  if (e.type === "module_missing") {
    return {
      fault: `Java 模块缺失（${e.moduleName}）`,
      evidence: A([
        `java.lang.module.FindException: Module ${e.moduleName} not found`,
        e.moduleRequiredBy ? `，${e.moduleRequiredBy} 声明需要它` : "",
        "；JVM 在模块解析阶段就退出，还没进游戏",
      ]).join(""),
      steps: [
        "把启动器 / Forge / NeoForge 更新到与当前游戏版本匹配的版本",
        `确认 ${e.moduleName} 对应的库 jar 完整，别把 mods 里的依赖库当成多余文件删掉`,
        "重新安装整个整合包或启动器组件，修复缺失的库",
        "不要先怀疑 Java 版本过低，FindException 是模块/库没找到",
      ],
      notes: ["这是 classpath / 模块解析问题，不是 Java 版本过低"],
    };
  }

  if (e.type === "module_split_package") {
    const sodium = /sodium/i.test(`${e.splitModA} ${e.splitModB}`);
    return {
      fault: `模块重复导出包（${e.splitModA} / ${e.splitModB} → ${e.splitTarget}）`,
      evidence: `Error while resolving modules. java.lang.module.ResolutionException: Modules ${e.splitModA} and ${e.splitModB} export package ${e.splitPackage} to module ${e.splitTarget}`,
      steps: A([
        `${e.splitTarget} 同时收到 ${e.splitModA} 和 ${e.splitModB} 导出的 ${e.splitPackage}，是这两边版本不配套`,
        `先把 ${e.splitTarget} 更新到支持当前 ${e.splitModA} 版本的构建`,
        sodium ? "没有对应更新就把 Sodium 从 0.8 beta 退回 0.6.x 稳定版，或移除需要该包的模组" : `没有对应更新就移除 ${e.splitTarget}，或把 ${e.splitModA} / ${e.splitModB} 统一到同一版本`,
        sodium ? "不要只删 sodium_service，它和 sodium 是同一个模组拆出的两个模块" : "不要只删其中一个模块 jar，先确认两边是不是同一模组的拆分模块",
      ]),
      notes: [
        "这是 Java 模块层的包冲突（Split package），不是缺前置，也不是 Java 版本太低",
        `真正要动的是 ${e.splitTarget} 或 ${e.splitModA} 的版本，不是改 JVM 参数`,
      ],
    };
  }

  if (e.type === "unsupported_look_feel") {
    return {
      fault: "启动器崩溃窗口打不开（GTK 主题不支持）",
      evidence: `${e.lafName ? `javax.swing.UnsupportedLookAndFeelException: [${e.lafName}] not supported on this platform` : "UnsupportedLookAndFeelException: GTK look and feel not supported on this platform"}，启动器随后输出 Error thrown while opening sentinel! Exiting${e.sentinelFrame ? `（弹窗入口 ${e.sentinelFrame}）` : ""}`,
      steps: [
        "给启动器加 JVM 参数 -Dswing.systemlaf=javax.swing.plaf.metal.MetalLookAndFeel，把系统界面主题从 GTK 换成 Metal，再启动一次",
        "参数不生效就再补一个 -Dswing.defaultlaf=javax.swing.plaf.metal.MetalLookAndFeel",
        "如果仍然失败，请移除 amyshield（它内嵌了 owo-sentinel 崩溃窗口组件），确认能进游戏后再找替代模组",
        "把 FCL 更新到最新版；手机端没有 GTK 运行库，只有新版才会默认绕开",
      ],
      notes: [
        "注入参数的位置是启动器的“Java 参数 / JVM 参数”，不是游戏内设置",
        "这是 Java Swing 界面主题失败，不是模组报错、存档损坏或显卡问题；sentinel 只是崩溃窗口，不是崩因",
      ],
    };
  }

  if (e.type === "launcher_ui_npe") {
    return {
      fault: "启动器切换光标模式时界面控件为空（NullPointerException）",
      evidence: A([
        "java.lang.NullPointerException: Attempt to invoke virtual method 'boolean android.view.View.requestFocus()' on a null object reference",
        e.uiFrame ? `崩溃在 ${e.uiFrame}` : "",
        e.device ? `设备 ${e.device}` : "",
        e.buildVersion ? `启动器版本 ${e.buildVersion}` : "",
      ]).join("；"),
      steps: [
        "先切回触屏操作再进游戏画面，进入后再点一次鼠标模式开关",
        "完全退出启动器重开，避免在加载界面上反复切光标模式",
        "把启动器更新到最新版，旧版 GameMenu 在视图还没挂上时就调 requestFocus",
        "如果问题仍可复现，请清掉启动器缓存或重新安装，仍是同一帧就带上设备型号反馈",
      ],
      notes: [
        "这是启动器 Android 视图的空指针，不是游戏崩溃，存档和模组都没动",
        "鼠标模式开关挂在加载/菜单界面时最容易触发",
      ],
    };
  }

  if (e.type === "launcher_ui_token") {
    return {
      fault: "启动器界面弹窗失效（BadTokenException）",
      evidence: A([
        "android.view.WindowManager$BadTokenException: Unable to add window -- token ... is not valid",
        e.uiFrame ? `弹窗发起于 ${e.uiFrame}` : "",
        e.device ? `设备 ${e.device}` : "",
      ]).join("；"),
      steps: [
        "完全退出启动器再重开，重新执行一次下载/安装操作",
        "安装整合包时不要返回桌面或下拉通知栏，等它自己弹结果",
        "把 FCL 启动器更新到最新版；旧版的下载弹窗容易在 Activity 失效后崩溃",
        "如果问题仍然存在，请清掉启动器下载缓存，换个目录重试",
      ],
      notes: ["这是启动器 Android 窗口问题，和游戏、模组、存档都无关"],
    };
  }

  if (e.type === "launcher_theme_appcompat") {
    // 宿主 Activity 不在 FCL 本体里 → 多半是第三方 App 内嵌 FCL 库弹的 FCLAlertDialog
    const act = e.hostActivity || "";
    const third = !!act && !/^com\.tungsten\.fcl(?:library)?\./.test(act);
    const hostPkg = e.hostPackage || (third ? act.split(".").slice(0, 3).join(".") : "");
    return {
      fault: "宿主 Activity 没有 AppCompat 主题，FCL 弹窗初始化失败（IllegalStateException）",
      evidence: A([
        "java.lang.IllegalStateException: You need to use a Theme.AppCompat theme (or descendant) with this activity.",
        act ? `报错 Activity：${act}` : "",
        third && hostPkg ? `所在应用 ${hostPkg}` : "",
        e.fclDialog ? `FCL 弹窗 ${e.fclDialog.split(".").pop()} 在 setContentView 时初始化失败` : "",
        e.device ? `设备 ${e.device}` : "",
        e.osVersion ? `${e.osVersion}` : "",
        e.buildVersion ? `Build version ${e.buildVersion}` : "",
      ]).join("；"),
      steps: third
        ? [
          `这个日志来自 ${hostPkg || "第三方 App"} 内嵌的 FCL 库，不是 FCL 本体；先在原 App 内关闭弹窗再重试`,
          `把 ${hostPkg || "该 App"} 更新到最新版，或联系作者让它给 Activity 声明 Theme.AppCompat 系主题（如 Theme.MaterialComponents.DayNight.NoActionBar）`,
          "能用官方 FCL 独立安装这个版本时，直接换 FCL 启动，避免在内嵌库环境里再触发",
          "换一个 Android 版本更高的设备或升级系统版本再试；老系统上宿主 App 的主题兼容问题更常见",
        ]
        : [
          "把 FCL 更新到最新版，新版已给各 Activity 统一声明 Theme.FoldCraftLauncher（AppCompat 系主题）",
          "如果问题仍可复现，请在 FCL 里清缓存后重新安装，避免残留旧版 Activity 配置",
          "若在第三方 App 内嵌 FCL 库，需要那个 App 给 Activity 声明 Theme.AppCompat 系主题，或改用官方 FCL 启动",
          "换一台系统版本更高的设备或升级系统版本再试",
        ],
      notes: [
        "这是 Android 主题配置问题，FCLAlertDialog/FCLDialog 继承 AppCompatDialog，必须挂 AppCompat 主题；移除模组、换 Java 都无法解决此问题",
        "日志里的 Build version 与官方 FCL 当前版本号不一致时，说明是第三方集成了 FCL 库的 App，不是 FCL 本体",
      ],
    };
  }

  if (e.type === "vulkan_device_init") {
    return {
      fault: `Vulkan 设备枚举失败（${e.vkMessage || "Failed to get number of physical devices"}）`,
      evidence: A([
        e.vkMessage ? `BackendCreationException: ${e.vkMessage}` : "BackendCreationException: VK_ERROR_INITIALIZATION_FAILED",
        e.vkFrame ? `失败在 ${e.vkFrame}` : "",
        e.pipelineId ? `随后连带 Failed to find or load pipeline ${e.pipelineId}` : "",
      ]).join("；"),
      steps: [
        "在启动器里把渲染后端切回 OpenGL / Krypton Wrapper，先别用 Vulkan",
        e.mobile
          ? "检查系统更新和渲染器兼容性，可换用设备支持的渲染器测试"
          : "更新显卡驱动和启动器版本",
        "装过 purplevk / Turnip 等自定义 Vulkan 驱动的，先移除或更新",
        "不要只删光影，这个错误发生在设备枚举阶段",
      ],
      notes: ["后面的 pipeline 缺失是 Vulkan 初始化失败的连带结果，先处理设备枚举"],
    };
  }

  if (e.type === "renderpearl_pass") {
    const who = e.dhClass ? "Distant Horizons" : e.iris ? "Iris" : "渲染模组";
    return {
      fault: `${who} 在未关闭的 render pass 里写纹理（renderpearl 冲突）`,
      evidence: A([
        "IllegalStateException: Close the existing render pass before performing additional commands",
        e.passWriter ? `${e.passWriter} 试图在 render pass 未关闭时写纹理` : "",
        e.passCaller ? `调用方 ${e.passCaller}` : "",
      ]).join("；"),
      steps: [
        e.dhClass
          ? "先在 Distant Horizons 配置里关闭 LOD / 延迟渲染，或暂时移除 DH 再进游戏"
          : "先更新 Iris 到支持当前 26.x 的版本，再关闭光影（或移出 shaderpacks 里的包）",
        "更新 Iris、Sodium、Distant Horizons 到支持当前 26.x 渲染层的版本",
        "只保留一套渲染优化模组，避免 DH / Iris / Sodium 互相抢 render pass",
        "不要先删普通模组，问题在渲染层的 pass 顺序",
      ],
      notes: ["这是渲染层 pass 未关闭，不是资源包或存档问题"],
    };
  }

  if (e.type === "renderpearl_npe") {
    return {
      fault: "renderpearl 绘制参数 bufferView 为空（后处理链空指针）",
      evidence: A([
        'NullPointerException: Cannot invoke "com.mojang.renderpearl.api.buffers.GpuBufferSlice.buffer()" because "bufferView" is null',
        "崩溃在 GlCommandEncoder.setupDraw",
        e.postChainCaller ? `由 ${e.postChainCaller} 调用后处理链` : "",
      ]).join("；"),
      steps: [
        "关闭 Polytone 的自定义后处理 / 光影链，或更新 Polytone 到匹配当前 26.3 的版本",
        "更新游戏、加载器与光影相关模组，让 renderpearl 的调用方同步",
        "先关闭光影再进游戏，确认是否只在开后处理时触发",
        "不要先删普通模组，问题在渲染后处理链给 renderpearl 传了空参数",
      ],
    };
  }

  if (e.type === "iris_sampler_npe") {
    return {
      fault: "Voxy 清 Iris sampler 时 Iris 的 samplers 数组为空（Voxy + Iris 不兼容）",
      evidence: A([
        e.npe ? `NullPointerException: ${e.npe}` : "空指针：IrisRenderSystem.samplers 为 null",
        e.irisCaller ? `，崩溃帧 ${e.irisCaller}` : "",
        e.voxyVer ? `；Voxy ${e.voxyVer}` : "",
        e.irisVer ? ` 与 Iris ${e.irisVer} 的 sampler 生命周期没对上` : "",
      ]).join(""),
      steps: A([
        e.voxyVer ? `更新 Voxy（当前 ${e.voxyVer}）和 Iris，两个都要换到同一游戏版本的构建` : "同时更新 Voxy 和 Iris 到同一游戏版本的构建",
        "先关闭光影再进游戏；关闭光影后不崩，就是两者的光影对接问题",
        "仍然崩就暂时移除 Voxy，先确认游戏本体能进世界",
        "不要先删 Sodium：崩溃是从 Sodium 的区块渲染里调进 Voxy 的",
      ]),
      notes: ["这是两个渲染模组的接口不兼容，与显卡驱动或内存不足无关"],
    };
  }

  if (e.type === "render_type_oit") {
    return {
      fault: "渲染类型没有对应的 OIT 管线（渲染管线缺失）",
      evidence: A([
        e.npe ? `IllegalStateException: ${e.npe}` : "IllegalStateException: 某 render type 没有 OIT pipelines",
        e.irisCaller ? `，崩溃帧 ${e.irisCaller}` : "",
        "：光影/OIT 渲染已接管，但该渲染类型没注册管线",
      ]).join(""),
      steps: A([
        "先关闭光影（Iris / Oculus）再进游戏，确认是否只在开光影时崩",
        "更新光影和 Iris，让它们支持当前的 26.3 渲染管线",
        "如果游戏仍然崩溃，请换一个光影包，或暂时移除新增的染色/饰品渲染模组",
      ]),
      notes: [
        "这是渲染管线注册不全，不是显卡不支持；前面资源包缺 min_format 只是警告",
        "不是资源包或存档问题，重新安装整合包通常也无法解决此问题",
      ],
    };
  }

  if (e.type === "old_fcl_cacio") {
    const ver = e.fclVersionCode ? `FCL Version Code ${e.fclVersionCode} 的` : "当前 FCL 的";
    return {
      fault: "FCL 旧版兼容层不支持 Java 25",
      evidence: A([
        `${ver} CTCJavaAgent 找不到 sun.java2d.SurfaceManagerFactory`,
        e.cacioCascade ? `，${e.cacioCascade}` : "，游戏还没进主菜单就退出",
      ]).join(""),
      steps: [
        "把 FCL 更新到最新版：旧版的 Cacio/JVM 兼容层不支持 26.3 + Java 25",
        "更新后重新启动该版本，让启动器重新下载运行库",
        "不要移除模组或换渲染器，问题在启动器的兼容层",
        "仍然失败就换用新版 FCL 或其它支持 26.3 的启动器",
      ],
    };
  }

  if (e.type === "surface_minimized") {
    return {
      fault: "窗口最小化导致渲染表面丢失",
      evidence: "游戏在窗口最小化时无法获取 surface texture（Cannot acquire minimized window），随后进程退出",
      steps: [
        "先把游戏窗口恢复并保持前台，重新启动游戏",
        "不要在加载、切换光影或全屏时切出去最小化",
        "把 FCL 和 26.3 实例更新到最新构建；旧渲染层对最小化恢复处理不完整",
        "仍频繁崩溃就改用窗口模式，并关闭 Discord / GeForce / 系统游戏助手等覆盖层",
      ],
    };
  }

  if (e.type === "wrong_loader_variant") {
    return {
      fault: `语言提供器缺失（${e.modId} 装成了 NeoForge 版）`,
      evidence: `${e.modId} 的 jar 是 +neoforge 构建，但实例是 Forge；提供器 ${e.provider} 找不到`,
      steps: [
        `换成 Forge 1.20.1 对应的 KotlinLangForge / Kotlin for Forge 构建`,
        "删掉旧的 +neoforge jar，只保留一个",
        "没有 Kotlin 模组的话，也可以直接移除它",
        "不要把它当普通缺前置去补，版本变体不对",
      ],
    };
  }

  if (e.type === "asset_path_missing") {
    const mod = e.modId || "某个模组";
    return {
      fault: `模组资源路径不存在（${e.assetPath}）`,
      evidence: `java.io.UncheckedIOException: java.nio.file.NoSuchFileException: ${e.assetPath}；${e.modId ? `路径属于 ${e.modId}` : "这是模组 jar 内的资源路径"}，ModLauncher 在发现服务阶段就中止`,
      steps: A([
        `重新下载 ${mod} 的完整 jar，覆盖现有文件（多半是下载不全 / 解压丢文件）`,
        `整合包用户直接校验文件完整性，让它重下缺的 jar`,
        `确认没有资源包或解包工具把 jar 里的 assets 改坏`,
        `不需要 ${mod} 就暂时移除`,
      ]),
      notes: [
        "这不是缺前置，也不是存档问题；是 jar 里少了自己声明要读的资源",
        "只补一个同名空文件通常不够，jar 里缺失往往成片",
      ],
    };
  }

  if (e.type === "damaged_mod_assets") {
    const mod = e.modId || "某个模组";
    return {
      fault: `模组资源损坏（${mod}）`,
      evidence: `${mod} 在资源重载时抛出 Missing fallback icons. The mod is damaged，后续的注册表加载失败只是连锁反应`,
      steps: [
        `重新下载 ${mod}，替换旧 jar（可能是下载不完整或解压损坏）`,
        `不需要 ${mod} 的话，暂时移除它`,
        "不要先删资源包或存档，问题在模组 jar 本身",
        "整合包用户可以直接校验文件/重新解压整合包",
      ],
    };
  }

  if (e.type === "loader_too_old") {
    if (e.loaderReqs && e.loaderReqs.length) {
      const all = e.reqs || e.loaderReqs;
      return {
        fault: "Fabric Loader 版本过低",
        evidence: all
          .map((r) => `${r.id} 需要 ${r.target} ${formatRange(r.range)}，当前 ${cleanVersion(r.actual)}`)
          .join("；"),
        steps: A([
          `在当前 Minecraft 版本支持的 Fabric Loader 中，选择满足 ${formatRange(e.loaderRange)} 要求的版本`,
          `或者移除要求更高 Loader 的模组：${e.loaderReqs.map((r) => r.id).join("、")}`,
          "不要只改 fabric.mod.json 里的版本号，Loader 仍会拒绝启动",
          "通过启动器安装所选 Loader 版本，确认实例使用的是新版本后重新启动游戏",
        ]),
      };
    }
    const lv = e.loaderVersion ? `Fabric Loader ${e.loaderVersion} ` : "当前 Fabric Loader ";
    const javaVersion = Number(e.classMajor) >= 49 ? Number(e.classMajor) - 44 : null;
    const classLabel = javaVersion ? `class file ${e.classMajor}（Java ${javaVersion}）` : `class file ${e.classMajor}`;
    return {
      fault: javaVersion ? `Fabric Loader 的 ASM 无法读取 Java ${javaVersion} 类` : "Fabric Loader 的 ASM 无法读取类文件",
      evidence: `${lv}的 ASM 无法读取 ${classLabel}，游戏还没加载就失败`,
      steps: [
        "核对 Fabric Loader 的发布说明，选择同时支持当前 Minecraft 和 Java 版本的版本",
        "通过启动器重新安装该实例的 Fabric Loader，确认实例实际使用了所选版本",
        "若仍无法读取该 class file，核对启动器支持的 Java 版本与模组要求，再选择兼容的 Java 运行时",
      ],
      notes: ["请同时核对游戏和模组要求的 Java 版本，避免仅凭 class file 版本切换运行时"],
    };
  }

  if (e.type === "mixin_missing_mod") {
    return {
      fault: `Mixin 依赖缺失（${e.modId} 需要 ${e.missingMod}）`,
      evidence: `${e.modId} 的 ${e.mixinName} 引用了 ${e.missingClass}，但实例没有安装 ${e.missingMod}`,
      steps: A([
        `安装 ${e.missingMod}（与当前 Minecraft 版本匹配），再启动`,
        `不需要 ${e.modId} 的话，直接移除它`,
        "不要只补缺失类，缺的是整个模组",
      ]),
    };
  }

  if (e.type === "bad_main_class" && e.mainManifestJar) {
    return {
      fault: `启动时把模组 jar 当成游戏主 jar（${e.mainJarName}）`,
      evidence: `${e.mainJarName} 没有 Main-Class（no main manifest attribute），启动器却拿它当游戏主 jar，所以 JVM 起不来`,
      steps: [
        "在启动器里换回正确的版本（游戏主 jar 由原版/Forge 安装生成，不在 mods 里）",
        `把 ${e.mainJarName} 放回 mods，别放在版本目录或当版本 jar 选`,
        "版本列表里已经选错，就在启动器删除该版本后重新安装",
        "1.12.2 的 Forge 模组 jar 本来就不能直接双击/直接运行",
      ],
      notes: ["这不是模组坏了，也不是内存不够"],
    };
  }

  if (e.type === "bad_main_class") {
    return {
      fault: `启动参数损坏（主类名变成 ${e.mainClass}）`,
      evidence: `Java 把 ${e.mainClass} 当成主类，说明版本 JSON / 启动参数里有被拆坏的残缺项`,
      steps: [
        "在 FCL 里重新安装或修复该版本，让版本 JSON 重新生成",
        "检查版本设置/版本 JSON 里多出来的启动参数（常见于系统版本号被拆成单独一项）",
        "把 FCL 更新到最新版，旧版对参数引号处理可能有问题",
        "不要按“缺类”去移除模组，这个错误在启动参数",
      ],
    };
  }

  if (e.type === "iris_shadow_npe") {
    return {
      fault: "Oculus / Iris 阴影渲染空指针",
      evidence: "切换光影或视频设置后，Oculus 的 ShadowRenderer 渲染阴影时拿到的 LevelRenderer 渲染目标为 null",
      steps: [
        "先退出世界或重启游戏，不要在游戏内直接开启或关闭光影",
        "关闭光影（或将光影包移出 shaderpacks 目录）后进入游戏，再重新选择光影",
        "更新 Oculus 与 Embeddium 到互相匹配的版本",
        "如果游戏仍然崩溃，请换一个光影，或暂时移除 Oculus",
      ],
    };
  }

  if (e.type === "kilt_hybrid") {
    return {
      fault: "Kilt 混合加载器启动失败",
      evidence: "日志显示 Kilt 把 Forge 模组注入 Fabric，随后 RenderSystem 等原版类初始化失败",
      steps: [
        "换纯 Fabric 或纯 Forge 版本，别在同一实例里用 Kilt 混装 Forge 模组，这是最稳定的解",
        "必须用 Kilt 的话，先移除 VulkanMod 等对加载器敏感的渲染模组再试",
        "补回对应版本的模组时，按纯 Fabric / 纯 Forge 各装一份，别混用同一个 mods 目录",
        "类映射问题会反复出现；能换单一加载器就不要靠删单个模组硬凑",
      ],
    };
  }

  if (e.type === "modernfix_dynamic") {
    return {
      fault: "ModernFix 动态资源崩溃（渲染物品展示实体）",
      evidence: A([
        "ModernFix 的 DynamicModelSystem 在提取",
        e.entityType ? ` ${e.entityType} ` : "实体",
        "的渲染状态时对 null 调用 Optional.of，抛出 NullPointerException",
      ]).join(""),
      steps: [
        "更新 ModernFix 到最新版，这是它的动态资源缓存 bug",
        "如果问题仍然存在，请在 ModernFix 配置里关闭 dynamic_resources（动态资源/动态模型），重启",
        "或者暂时移除 ModernFix",
      ],
      notes: ["这和光影、资源包无关，不用先删材质"],
    };
  }

  if (e.type === "config_early") {
    return {
      fault: `模组在配置加载前读取配置（${e.modId}）`,
      evidence: `${e.modId}${e.cls ? ` 的 ${e.cls}${e.method ? `.${e.method}` : ""}` : ""} 在资源重载时提前读取配置，资源加载失败，游戏随后在恢复流程里崩溃`,
      steps: A([
        `先移除或更新 ${e.modId}：它在配置尚未加载时就读取配置`,
        `把 ${e.modId} 换成支持当前 NeoForge / 游戏版本的构建`,
        "找不到更新就暂时不用这个模组",
      ]),
      notes: ["后面的渲染/粒子模组报错是恢复流程里的二次崩溃，不用先删它们"],
    };
  }

  if (e.type === "stitcher") {
    const ns = e.texture && e.texture.includes(":") ? e.texture.split(":")[0] : "";
    return {
      fault: "材质图集过大（StitcherException: Unable to fit）",
      evidence: A([
        e.texture ? `材质 ${e.texture}` : "",
        e.textureSize ? `（${e.textureSize}）` : "",
        "无法拼进一张图集，游戏在加载材质时退出",
      ]).join(""),
      steps: A([
        ns
          ? `这个材质来自 ${ns}：把 ${ns} 换成低分辨率版本，或先移除它`
          : "先把资源包/材质分辨率降低，或移出最近加的材质包",
        "减少高分辨率材质包，只保留必要的",
        "能进游戏后再逐个加回，找出撑爆图集的那个",
      ]),
    };
  }

  if (e.type === "transformer_conflict") {
    const mod = e.transformerMod || "某个模组";
    const isIris = /coderbot\.iris/i.test(e.brokenClass || "");
    return {
      fault: `模组转换器冲突（${mod}）`,
      evidence: `${e.transformerClass || mod} 在转换 ${e.brokenClass || "目标类"} 时抛 IllegalArgumentException，类没加载成功`,
      steps: A([
        `看堆栈里的 TRANSFORMER/${mod}@ 或 jar 名，确认转换器属于哪个模组`,
        `把 ${mod} 更新到与当前 Minecraft 版本匹配的构建，再启动`,
        `仍报同一缺类就移除 ${mod}；别单独补 ${e.brokenClass || "缺失类"} 的 jar`,
        isIris ? "这是 Angelica 的光影入口；要用光影就用 Angelica 自带的，别同时装这个转换器" : "",
        e.angelica ? "确认 Angelica 与 GTNHLib 都是最新版本" : "",
      ]),
    };
  }

  if (e.type === "fcl_internal_crash") {
    return {
      fault: "FCL 启动器内部错误",
      evidence: (e.fclError || "启动器界面发生异常") + (e.fclFrame ? "；堆栈落在 " + e.fclFrame : ""),
      steps: [
        "把 FCL 更新到最新版后重试刚才的页面操作",
        "如果发生在模组下载或仓库详情页，退出该页面后重新打开；持续出现时附上 launcher_log 和操作步骤反馈给 FCL",
        "不要先移除 Minecraft 模组或删除存档，这段异常发生在启动器代码中",
      ],
      notes: ["这是 FCL 启动器自身异常，不是游戏崩溃报告中的模组故障"],
    };
  }

  if (e.type === "fcl_launcher_crash") {
    return {
      fault: "FCL 启动器自身崩溃",
      evidence: `${e.method || "某个 Android 方法"}() 在 ${e.androidClass || "Android 系统类"} 中不存在，堆栈停在 FCL 的 JVMActivity`,
      steps: [
        "把 FCL 更新到已修复的版本：新版只在 Android 14（API 34）调用 clearFrameRate，Android 13 会改成 setFrameRate(0)",
        "旧版临时规避：把游戏菜单里的“请求最高刷新率”打开；关闭时反而会走 clearSurfaceFrameRate，触发这个崩溃",
        "反馈时附上这段堆栈",
      ],
      notes: ["这不是模组问题，不要移除模组或换渲染器"],
    };
  }

  if (e.type === "burningwave_init") {
    const modName = e.bwModule ? `${e.bwModule}${e.bwModuleVer ? ` ${e.bwModuleVer}` : ""}` : "";
    const cls = e.bwClass ? e.bwClass.split(".").pop() : "GetDeclaredFieldsFunction";
    const archNote = e.bwArch && e.logArch && e.bwArch !== e.logArch
      ? `；反射库把运行环境识别成 ${e.bwArch}，但启动日志里系统是 ${e.logArch}，两者对不上`
      : e.bwArch ? `；反射库按 ${e.bwArch} 架构加载` : "";
    return {
      fault: A([
        modName ? `${modName} 的反射库初始化失败` : "反射库（BurningWave / ToolFactory）初始化失败",
        e.bwLocatorFailed ? "，导致模组定位器加载失败" : "",
      ]).join(""),
      evidence: A([
        `ObjectProvider$BuildingException：构建 ${cls} 时失败`,
        e.bwJava ? `（jvm version ${e.bwJava}）` : "",
        archNote,
        `；这个反射库是 ${modName || "某个模组"} 用来改 JDK 内部结构的，在当前 Java / 平台上没跑起来`,
        e.bwLocatorFailed ? "，外层是 ServiceConfigurationError：IModLocator Provider 无法实例化，游戏停在 mod 发现阶段" : "",
      ]).join(""),
      steps: A([
        `先移除 ${modName || "这个用到 BurningWave 的模组"}，确认游戏能正常启动`,
        "把 FCL 里这个版本使用的 Java 换回加载器推荐的大版本（1.20.1 Forge 用 Java 17），不要用 Java 21/25 跑老模组",
        "确认设备架构是 arm64：反射库对 Android / AArch64 的兼容性差，尽量换 Java 17 且不要开启自定义的 JVM 架构参数",
        "如果这个模组只是别的模组的前置库，同时更新依赖它的模组，或等作者适配新版 Java",
        "在 mods 里找不到对应功能就删掉该模组再启动，先确保能进游戏",
      ]),
      notes: [
        "这是反射库（BurningWave / ToolFactory）对当前 Java 与设备架构不兼容，不是缺前置，补 fabric-api / Forge 前置都无效",
        "反射库会按自己的判断加载 native 实现，日志里的 jvm architecture 与实际设备架构不一致时更容易失败",
      ],
    };
  }

  if (e.type === "fabric_entrypoint") {
    if (e.missingLib) {
      return {
        fault: `缺少 ${e.missingLib} 前置（${e.modId}）`,
        evidence: `${e.modId} 的客户端入口引用了 ${e.missingLib} 的类，但实例里没有装 ${e.missingLib}`,
        steps: [
          `安装与当前 Minecraft 版本匹配的 ${e.missingLib}`,
          `不需要 ${e.modId} 的话，也可以把它移除`,
          "安装完成后重新启动游戏，不要再同时装多个版本",
        ],
      };
    }
    if (e.missingClass) {
      return {
        fault: `模组入口缺少依赖类（${e.modId}）`,
        evidence: `${e.modId} 的入口引用了 ${e.missingClass}，但实例里没有这个类`,
        steps: A([
          `安装提供 ${e.missingClass} 的模组 / 运行库，或把 ${e.modId} 换成包含它的构建`,
          `不需要 ${e.modId} 的话，可以把它移除`,
          "不要只改 mods.toml / fabric.mod.json 里的版本号，类还是不存在",
          "如果是 JavaFX 等 JDK 自带模块，确认启动器使用的 Java 包含该模块",
        ]),
      };
    }
    if (e.entryNoSuchMethod) {
      const mcNow = e.mcVersion ? `Minecraft ${e.mcVersion}` : "当前 Minecraft 版本";
      const tgt = e.modMcTarget ? `（模组是为 Minecraft ${e.modMcTarget} 编译的）` : "";
      const fr = e.entryFrameClass ? `，栈里 ${e.entryFrameClass.split(".").pop()}.${e.entryFrameMethod}` : "";
      return {
        fault: `模组 ${e.modId} 入口调用了不存在的方法（版本不匹配）`,
        evidence: A([
          `NoSuchMethodError: '${e.entryNoSuchMethod}'`,
          fr,
          `；这个方法在当前游戏版本（${mcNow}）里已经不存在或签名改了${tgt}，说明模组与游戏版本不匹配`,
        ]).join(""),
        steps: A([
          `把这个模组换成与 ${mcNow} 匹配的构建（同一条发布线里选对应 MC 版本的文件）`,
          `如果它是别的模组的前置库，也要同步更新，避免主模组和前置版本错位`,
          `暂时没有适配版本就移除 ${e.modId}，先让游戏能进`,
          "不要只改 fabric.mod.json 里的版本号或依赖声明，方法签名仍然对不上",
        ]),
        notes: [
          "这不是缺前置，补 fabric-api 也无效；真正原因是模组为另一个 MC 版本编译，原版方法签名变了",
          e.entryFrameClass ? "报错栈落在模组自己的类初始化里，属于该模组与游戏版本不匹配" : "报错方法名里的混淆名（如 method_xxxxx）属于当前游戏版本",
        ],
      };
    }
    return {
      fault: `模组 ${e.modId} 初始化失败（Fabric entrypoint）`,
      evidence: `Fabric 执行 ${e.modId} 的客户端入口时抛异常，游戏在启动阶段退出`,
      steps: [
        `先补 ${e.modId} 要求的依赖，看同篇日志里的“缺少/建议安装”`,
        `把 ${e.modId} 更新到与当前 Minecraft 版本匹配的构建`,
        `仍然报错就移除 ${e.modId}`,
      ],
    };
  }

  if (e.type === "launcher_abort") {
    const jv = e.javaVersion || "";
    const oldJava = /^8\b/.test(jv);
    return {
      fault: "启动器拉起游戏失败（没有 Java 异常）",
      evidence: A([
        `启动器只报告 unable to launch，exit code ${e.exitCode != null ? e.exitCode : 1}`,
        jv ? `；当前 Java ${jv}` : "",
        e.fclVersionCode ? `，FCL Version Code ${e.fclVersionCode}` : "",
      ]).join(""),
      steps: [
        "先把 FCL 更新到最新版，旧版对新 Java 和新渲染器兼容较差",
        oldJava
          ? "当前使用 Java 8。请核对当前 Minecraft 和加载器要求的 Java 版本"
          : "确认实例要求的 Java 版本，在 FCL 里切换到对应 Java",
        "若日志指向 Holy-GL4ES 初始化失败，可切换至支持当前游戏版本的 MobileGlues 等渲染器测试",
        "仍然只有这一段日志，就补完整的 latest.log（带 Caused by）再查",
      ],
    };
  }

  if (e.type === "native_crash") {
    const mod = e.nativeModule || "";
    const off = e.nativeOffset ? `+${e.nativeOffset}` : "";
    if (isHolyCrash(e)) {
      const rendererName = e.renderer || "Holy-GL4ES";
      const rr = (e.evidence && e.evidence.render) || {};
      const renderMods = [
        rr.sodium ? "Sodium" : "",
        rr.iris ? "Iris" : "",
        rr.oculus ? "Oculus" : "",
      ].filter(Boolean);
      const renderModText = renderMods.length ? renderMods.join("、") : "Sodium、Iris 等渲染/优化模组";
      const exList = (e.evidence && Array.isArray(e.evidence.exceptions)) ? e.evidence.exceptions : [];
      const hasAuthWarn = exList.some((x) => /InvalidCredentials|401|SignedJWT|Realms/i.test(`${x.type || ""} ${x.message || ""} ${x.context || ""}`));
      return {
        fault: `渲染器 ${rendererName} 原生崩溃${e.signal ? `（${e.signal}）` : ""}${mod ? ` / ${mod}` : ""}`,
        evidence: A([
          e.signal ? `hs_err 报告 ${e.signal}` : "hs_err 报告原生崩溃",
          mod ? `，崩溃帧是 ${mod}${off}` : "",
          `；当前渲染器是 ${rendererName}（gl4es）`,
          renderMods.length ? `，同时加载了 ${renderMods.join("、")}` : "",
          "，属于渲染器原生库崩溃而不是模组 Java 异常",
        ]).join(""),
        steps: A([
          /gl4es|holy/i.test(rendererName) || !e.renderer
            ? `在 FCL 里把渲染器从 ${rendererName} 换成 MobileGlues（MG），重启后再试`
            : `当前渲染器是 ${rendererName}，改用 MobileGlues（MG）或清掉实例里的 Holy-GL4ES 配置后重启`,
          "FCL 将 Holy-GL4ES 的 Minecraft 版本上限设为 1.21.4。更高版本请切换至支持该版本的渲染器",
          "若换用 MobileGlues 后仍然崩溃，可尝试设备支持的 Zink 或 Krypton Wrapper 进行对照",
          ...(rr.iris || rr.oculus ? ["先关闭光影并把 shaderpacks 里启用的光影移出，再启动做对照"] : []),
          `如果换渲染器后还是崩，先暂时移除 ${renderModText}，确认能否正常进游戏`,
          `若能进入游戏，请先核对 ${renderModText} 与当前游戏版本和渲染器的兼容性，再逐个启用`,
          "更新 FCL 和渲染器插件，并清理渲染器缓存后重启",
          e.mobile
            ? "检查系统更新和渲染器兼容性，可换用设备支持的渲染器测试"
            : "桌面端可更新显卡驱动后重试",
        ]),
        notes: [
          "这是渲染器的原生库崩溃，不是存档损坏；日志里的 unable to launch / exit code 只是退出结果",
          hasAuthWarn
            ? "日志里的 401 / Realms 认证警告只是联网信息，不是这次原生崩溃的原因"
            : "",
        ].filter(Boolean),
      };
    }
    if (/libllvm-glnext/i.test(mod)) {
      const isMg = e.mobileGlues;
      return {
        fault: `渲染器 ${isMg ? "MobileGlues" : "原生库"} 崩溃（libllvm-glnext.so）`,
        evidence: A([
          `崩溃发生在 ${mod}${off}，这是渲染器的 LLVM 着色器编译库`,
          e.modernui ? "；同篇日志里 ModernUI 的着色器也因缺少 GL_EXT_texture_query_lod 编译失败" : "",
        ]).join(""),
        steps: A([
          "换渲染器：MobileGlues → Krypton Wrapper 或 Zink，重新启动游戏后再试",
          e.modernui ? "用了 ModernUI 的话，先关闭它的高级文字渲染，或暂时移除 ModernUI" : "",
          "更新启动器与渲染器后再试",
          "不要先删普通模组或资源包，这个崩溃在渲染器的原生库",
        ]),
      };
    }
    if (e.gcThread && /jvm\.dll/i.test(mod)) {
      return {
        fault: `JVM 垃圾回收线程原生崩溃（${e.gcThread}）`,
        evidence: A([
          e.nativeCode ? `hs_err 头是 ${e.nativeCode}${e.nativeCodeHex ? `（${e.nativeCodeHex}）` : ""}` : "hs_err 报告原生崩溃",
          `，崩溃帧是 ${mod}${off}`,
          `，当时在 ${e.gcThread} 线程做垃圾回收`,
          e.jvmSummary ? `；运行环境 ${e.jvmSummary}` : "",
          "，属于 JVM 自身回收器崩溃",
        ]).join(""),
        steps: [
          "把 Java 换成同版本的最新补丁版，或改用 Java 21 LTS 再启动",
          e.xmxMB ? `把实例内存从 ${e.xmxMB}M 调小一些，减轻回收压力` : "把实例内存调小一些，减轻回收压力",
          "启动器里的额外 JVM 参数恢复默认，先别加 -XX:+UseG1GC 之类的手动参数",
          "关闭内存 XMP / CPU 超频后再试，回收线程崩溃常由内存不稳触发",
        ],
        notes: A([
          e.surfaceWarn ? "日志前面的 SurfaceException（窗口最小化时无法获取窗口）只是警告，后面还会继续跑；真正致命的是几小时后的 hs_err" : "",
          "不要先移除模组或换渲染器，崩溃在 JVM 回收线程里",
        ]),
      };
    }
    if (e.javaFrame) {
      return {
        fault: `JVM 运行时原生崩溃${e.signal ? `（${e.signal}）` : ""}`,
        evidence: `崩溃发生在 Java 帧 ${e.nativeModule}，JVM 还没开始跑游戏就退出`,
        steps: [
          "换一个完整的 Java 运行时（重新安装/换版本），当前运行时可能被裁剪或与该架构不匹配",
          "更新 FCL / 启动器后再试",
          "不要移除模组或换渲染器，这个崩溃在 Java 本身",
          "如果问题仍可复现，请带 hs_err 找启动器或 Java 提供方",
        ],
      };
    }
    if (e.internalError) {
      return {
        fault: "JVM 内部错误（hs_err）",
        evidence: `hs_err 报告 JVM 内部错误：${e.internalError}${e.signal ? `（${e.signal}）` : ""}`,
        steps: [
          "换一个完整的 Java 运行时（重新安装/换版本），这是 JVM 自身报错",
          "更新 FCL / 启动器后再试",
          "不要移除模组或换渲染器，这个错误在 Java 运行时",
          "如果问题仍可复现，请带 hs_err 找启动器或 Java 提供方",
        ],
      };
    }
    if (e.agentCrash) {
      return {
        fault: "启动器插件 / Java Agent 崩溃（libinstrument.so）",
        evidence: A([
          "崩溃发生在 libinstrument.so（Java Agent 的本地库），main 线程",
          e.agents && e.agents.length ? `；当前加载：${e.agents.join("、")}` : "",
          "，不是模组或光影问题",
        ]).join(""),
        steps: [
          "先把 FCL 更新到最新版",
          "到“设置 → 插件管理”关闭 MioLibPatcher 等兼容补丁后再启动",
          "改用不带额外 javaagent 的启动配置；不要先移除模组或换渲染器",
          "仍然复现就把 Problematic frame 和 hs_err 一起反馈给开发者",
        ],
      };
    }
    if (e.jitCompiler) {
      return {
        fault: "JVM 编译器（C2）崩溃",
        evidence: A([
          `崩溃发生在 ${e.jitCompiler} CompilerThread，位置是 ${mod}${off}`,
          e.compileTask ? `，当时正在编译 ${e.compileTask}` : "",
          "，不是模组渲染或光影导致的",
        ]).join(""),
        steps: [
          "把 Java 更新到最新补丁版，或换成更稳定的 Java 21 LTS 再试",
          "启动器里的额外 JVM 参数恢复默认；如果仍然崩溃，可临时加 -XX:TieredStopAtLevel=1 绕过 C2（性能会下降）",
          "关闭内存 XMP/CPU 超频后再试，JIT 崩溃也可能由内存不稳触发",
          "仍然复现就带 hs_err 去找整合包作者或在群里反馈",
        ],
      };
    }
    if (/jemalloc/i.test(mod)) {
      const gb = e.xmxMB ? Math.round((e.xmxMB / 1024) * 10) / 10 : 0;
      return {
        fault: "JVM 原生崩溃（jemalloc 内存分配器）",
        evidence: `崩溃帧是 ${mod}${off}，这是 Windows 上的原生内存分配器，不是模组的 Java 异常${e.xmxMB ? `；实例分配了 ${e.xmxMB}M（约 ${gb}G）` : ""}`,
        steps: A([
          e.xmxMB
            ? `把实例分配内存从 ${e.xmxMB}M（约 ${gb}G）调小，给系统留出余量，重新启动游戏后再试`
            : "把实例分配内存调小，给系统留出余量，重新启动游戏后再试",
          "启动器里额外的 JVM 参数先恢复默认，特别是 -XX:+AlwaysPreTouch",
          "更新 Java 和启动器后再试",
          "如果游戏仍然崩溃，请暂时移出光影和渲染类模组，再逐个加回",
        ]),
      };
    }
    if (/^(libjvm|jvm)\.(so|dll|dylib)$/i.test(mod)) {
      return {
        fault: `JVM 自身原生崩溃${e.nativeCode ? `（${e.nativeCode}）` : e.signal ? `（${e.signal}）` : ""}（${mod}）`,
        evidence: A([
          e.nativeCode ? `hs_err 头是 ${e.nativeCode}${e.nativeCodeHex ? `（${e.nativeCodeHex}）` : ""}` : "hs_err 报告原生崩溃",
          e.signal ? `，信号 ${e.signal}` : "",
          `；崩溃帧落在 ${mod}${off}，是 JVM 自己的原生代码`,
          e.jvmSummary ? `；运行环境 ${e.jvmSummary}` : "",
          "，属于 JVM 自身崩溃而不是某个模组",
          e.javaStackTop ? `；崩溃前最近的 Java 帧是 ${e.javaStackTop}` : "",
          e.hsErrPath ? `；hs_err 在 ${e.hsErrPath}` : "",
        ]).join(""),
        steps: A([
          "先把启动器里的 JVM 参数恢复默认，尤其是过大的 -Xmx 和 -XX:+AlwaysPreTouch",
          e.xmxMB ? `把实例分配内存从 ${e.xmxMB}M（约 ${Math.round((e.xmxMB / 1024) * 10) / 10}G）调小，给系统留余量` : "把实例分配内存调小，给系统留余量",
          "重新安装或换一个完整的 Java 21 / 17 运行时（同版本最新补丁版更稳）",
          "更新启动器后再试；如果游戏仍然崩溃，请看 hs_err 里崩溃前的 Java 帧，暂时移出对应模组",
        ]),
      };
    }
    const isAddr = /^0x[0-9a-f]+$/i.test(mod);
    return {
      fault: `原生崩溃${e.nativeCode ? `（${e.nativeCode}）` : e.signal ? `（${e.signal}）` : ""}${mod && !isAddr ? ` / ${mod}` : ""}`,
      evidence: isAddr
        ? A([
          e.nativeCode ? `hs_err 头是 ${e.nativeCode}${e.nativeCodeHex ? `（${e.nativeCodeHex}）` : ""}` : "hs_err 报告原生崩溃",
          `，崩溃地址 ${mod} 不在已加载模块里（JIT 代码段）`,
          e.javaStackTop ? `；最近的 Java 帧是 ${e.javaStackTop}` : "",
          e.nativePlatform ? `（${e.nativePlatform}）` : "",
          "，属于 JVM 外的原生代码崩溃",
          e.hsErrPath ? `；hs_err 在 ${e.hsErrPath}` : "",
        ]).join("")
        : A([
          e.nativeCode ? `hs_err 头是 ${e.nativeCode}${e.nativeCodeHex ? `（${e.nativeCodeHex}）` : ""}` : "hs_err 报告原生崩溃",
          e.signal ? `，信号 ${e.signal}` : "",
          `；崩溃帧是 ${mod || "本地库"}${off}`,
          `，运行环境 ${e.jvmSummary || "Java"}${e.osName ? ` / ${e.osName}` : ""}，属于 JVM 外的原生代码崩溃`,
          e.hsErrPath ? `；hs_err 在 ${e.hsErrPath}` : "",
        ]).join(""),
      steps: A([
        "先把光影和渲染类模组移出，确认是否由它们触发",
        "启动器里的 JVM 参数恢复默认，再更新 Java 和启动器",
        "移除带本地库（.dll/.so）的模组后重试",
      ]),
    };
  }

  if (e.type === "missing_library") {
    return {
      fault: `缺少前置库 ${e.libName}`,
      evidence: `模组 ${e.modId} 创建实例时找不到 ${e.cls}，说明 ${e.libName} 没装或版本不对`,
      steps: [
        `安装与当前 Minecraft 版本匹配的 ${e.libName}`,
        `已经装过的话，删掉旧版本，只保留一个 ${e.libName}`,
        `不需要 ${e.modId} 的话，把它移除`,
      ],
    };
  }

  if (e.type === "env_version_mismatch") {
    const reqs = e.reqs || [];
    const allMc = reqs.length > 0 && reqs.every((r) => r.target === "Minecraft");
    if (allMc) {
      const ids = reqs.map((r) => r.id).join("、");
      return {
        fault: "模组支持的 Minecraft 版本与当前实例不匹配",
        evidence: reqs
          .map(
            (r) =>
              `${r.id} 需要 Minecraft ${formatRange(r.range).replace(/^等于\s*/, "")}，当前 ${cleanVersion(r.actual)}`
          )
          .join("；"),
        steps: [
          `移除不匹配的模组：${ids}`,
          `或者把实例的 Minecraft 换成这些模组支持的版本（当前 ${cleanVersion(reqs[0].actual)}）`,
          "不要只改 mods.toml / fabric.mod.json 里的版本号，加载器仍会拒绝",
        ],
      };
    }
    const targets = new Map();
    for (const r of reqs) {
      if (!targets.has(r.target)) targets.set(r.target, r);
    }
    const steps = [];
    for (const r of targets.values()) {
      const want = formatRange(r.range);
      steps.push(`将 ${r.target} 调整为满足 ${want} 要求的版本（当前 ${cleanVersion(r.actual)}）`);
    }
    steps.push(`也可为 ${reqs.map((r) => r.id).join("、")} 选择支持当前环境的版本；没有兼容版本时暂时移出`);
    steps.push("不要只改 mods.toml / fabric.mod.json 里的版本号，加载器仍会拒绝");
    return {
      fault: "模组要求的版本与当前环境不匹配",
      evidence: reqs
        .map((r) => `${r.id} 需要 ${r.target} ${formatRange(r.range)}，当前 ${cleanVersion(r.actual)}`)
        .join("；"),
      steps: A(steps),
    };
  }

  if (e.type === "fabric_conflict") {
    const seen = new Set();
    const lines = [];
    for (const c of e.conflicts || []) {
      const key = `${c.aId}|${c.bId}|${c.range}|${c.installed}`;
      if (seen.has(key)) continue;
      seen.add(key);
      lines.push(
        c.kind === "dep"
          ? `${c.a} 需要 ${c.b} ${c.range}，当前是 ${cleanVersion(c.installed)}`
          : `${c.a} 与 ${c.b} ${cleanVersion(c.installed)} 不兼容（要求 ${c.range}）`
      );
    }
    const names = Array.from(new Set((e.conflicts || []).flatMap((c) => [c.aId, c.bId])));
    return {
      fault: `模组版本冲突（${names.slice(0, 2).join(" ↔ ")}）`,
      evidence: lines.join("；"),
      steps: [
        `按冲突链把 ${names.join(" / ")} 调到互相兼容的版本`,
        "日志给出“替换/移除”建议时优先照做；先动兼容补丁，别先删核心模组",
        `没有兼容组合就二选一：移除 ${names.slice(0, 2).join(" 或 ")} 中的一个`,
        "修改完成后重新启动游戏，Fabric 会重新解析依赖",
      ],
    };
  }

  if (e.type === "dep_version_mismatch") {
    const range = formatRange(e.depRange);
    return {
      fault: "前置模组版本不匹配",
      evidence: `${e.modId} ${cleanVersion(e.modVersion)} 需要 ${e.depId} ${range}，当前是 ${cleanVersion(e.current)}`,
      steps: [
        `在 ${e.depId} 的发布页选择满足 ${range}、且支持当前 Minecraft 和模组加载器的版本`,
        `也可以在 ${e.modId} 的发布页选择支持当前 ${e.depId} ${cleanVersion(e.current)} 的版本`,
      ],
    };
  }

  if (e.type === "dep_version") {
    return {
      fault: "前置模组版本不符合要求",
      evidence: `${e.modId} 要求 ${e.depId} ${formatRange(e.depRange)}`,
      steps: A([
        `在 ${e.depId} 的发布页选择满足 ${formatRange(e.depRange)} 要求的版本`,
        `确认该文件支持当前 Minecraft、模组加载器及 ${e.modId}，再替换已安装的旧文件`,
        `若不想升级，移除 ${e.modId}`,
      ]),
    };
  }

  if (e.type === "version_mismatch") {
    const range = formatRange(e.expected);
    const loaderName = /neo/i.test(e.target)
      ? "NeoForge"
      : /forge/i.test(e.target)
        ? "Forge"
        : /fabric/i.test(e.target)
          ? "Fabric Loader"
          : "";
    if (loaderName) {
      if (e.cslBroken) {
        return {
          fault: `${loaderName} 版本不符合要求，且 CustomSkinLoader 安装不完整`,
          evidence: `${e.modId} 需要 ${loaderName} ${range}（当前 ${e.actual}）；同时 CustomSkinLoader 缺少自己的类 IFakeIResourceManager$V1`,
          steps: [
            `选择支持当前 Minecraft 且满足 ${range} 要求的 ${loaderName} 版本`,
            "重新下载与当前 Minecraft 对应的 CustomSkinLoader，删掉旧版本和重复 jar",
            "两个问题都会阻止启动，先都处理完再重新启动游戏",
            "不要只改 mods.toml 里的版本号",
          ],
        };
      }
      return {
        fault: `${e.modId} 要求不同版本的 ${loaderName}`,
        evidence: `${e.modId} 需要 ${loaderName} ${range}，当前实例是 ${e.actual}`,
        steps: [
          `选择支持当前 Minecraft 且满足 ${range} 要求的 ${loaderName} 版本，安装后重新启动游戏`,
          `或者移除 ${e.modId}，或换成支持 ${loaderName} ${e.actual} 的旧版本`,
          "不要只改 mods.toml / fabric.mod.json 里的版本号，会继续崩",
        ],
      };
    }
    if (/^minecraft$/i.test(e.target || "")) {
      return {
        fault: "模组与游戏版本不兼容",
        evidence: `模组 ${e.modId} 要求 Minecraft ${range}，当前实例是 ${e.actual}`,
        steps: A([
          `把 ${e.modId} 换成支持 Minecraft ${e.actual} 的版本`,
          `没有对应版本就移除 ${e.modId}，或另建一个 ${range} 的实例`,
          "不要只改 mods.toml / fabric.mod.json 里的版本号，会继续崩",
        ]),
      };
    }
    const depName = e.target || e.depId || "前置模组";
    return {
      fault: `${depName} 版本不符合要求（${e.modId} 需要 ${range}）`,
      evidence: `${e.modId} 要求 ${depName} ${range}，当前版本为 ${e.actual}`,
      steps: A([
        `选择满足 ${range} 要求、且支持当前 Minecraft 和模组加载器的 ${depName} 版本`,
        `也可选择支持当前 ${depName} 版本的 ${e.modId}，没有兼容版本时再考虑暂时移除`,
        "修改 mods.toml / fabric.mod.json 的版本声明无法保证接口兼容",
      ]),
    };
  }

  if (e.type === "ferrite_radium") {
    const vers = A([
      e.ferriteVer ? `FerriteCore ${e.ferriteVer}` : "",
      e.radiumVer ? `Radium ${e.radiumVer}` : "",
    ]).join(" / ");
    return {
      fault: "FerriteCore 与 Radium 冲突（模组兼容问题）",
      evidence: A([
        e.ferriteRaw || "FerriteCore 的 CrashNeighborTable 检测到 Radium 直接访问方块状态邻接表",
        "：两个模组对邻接表的实现冲突",
        vers ? `（当前 ${vers}）` : "",
      ]).join(""),
      steps: [
        "在 FerriteCore 配置中启用 populateNeighborTable，然后重启",
        "把 FerriteCore 和 Radium 更新到互相兼容的版本",
        "仍然冲突就二选一：移除 FerriteCore，或移除 Radium",
      ],
      notes: [
        "这是两个模组的兼容冲突，属于模组问题；不是 Java、内存或光影问题",
        "在留哪一个是取舍：要性能就留 Radium，要更省内存就留 FerriteCore",
      ],
    };
  }

  if (e.type === "invalid_rl") {
    const mod = e.rlMod || null;
    return {
      fault: "资源标识符含非法字符（ResourceLocation / Identifier）",
      evidence: A([
        `${e.rlException || "ResourceLocationException"}：${e.rl ? `非法标识符 ${e.rl}` : "路径含不允许的字符"}`,
        mod ? `；异常发生在 ${mod} 的加载入口` : "",
      ]).join(""),
      steps: [
        mod
          ? `检查 ${mod} 创建该标识符的代码、配置或数据文件，并更新到修复此 ID 的版本`
          : `根据异常栈和标识符 ${e.rl || "日志中的 ID"} 找到创建它的模组、数据包或配置，再核对格式要求`,
        "在测试副本中隔离对应组件验证；只有确认由它触发后，才暂时停用或移除",
        "如果 ID 来自数据包或配置，先备份并修正生成该 ID 的来源，不要直接改正式存档",
      ],
    };
  }

  if (e.type === "payload_side") {
    const mods = (e.payloadMods || []).slice(0, 3);
    const list = mods.length ? mods.join("、") : "日志里点名的发包模组";
    const steps = [
      "不建议使用 Forbric 这类 Fabric + NeoForge 融合内核：换回纯 Fabric 或纯 NeoForge 的对应版本，这是唯一稳定的解",
      `换回单一加载器后，再按需保留或更新日志点名的发包模组：${list}`,
      "确实要继续用 Forbric，也不要在正式整合包上用 beta 版本，更不要靠逐个移除模组硬凑",
    ];
    if (e.forbric) {
      steps.unshift("日志已确认使用 Forbric 融合加载器：直接换回纯 Fabric / 纯 NeoForge，不建议在 Forbric 上继续排查");
    }
    return {
      fault: e.forbric
        ? "Forbric 融合加载器兼容性崩溃（不建议使用）"
        : "客户端网络包方向错误（Payload 被当成发给服务端）",
      evidence: e.payloads && e.payloads.length
        ? `客户端专用包 ${e.payloads[0]} 被子加载器/内核按服务端包校验`
        : "日志出现 Payload ... may not be sent to the server",
      steps,
      notes: [
        "这是加载器/融合内核把客户端专用包走错了方向，不是模组损坏，也不是渲染器或光影问题",
        "不要用换渲染器、关闭光影来排查这类崩溃，方向不对",
      ],
    };
  }

  if (e.type === "forge_patch_missing") {
    if (e.libraryDirMissing) {
      return {
        fault: "Forge 找不到 libraries 目录",
        evidence: `启动补丁后的 Forge 时抛 IllegalStateException: Library directory: \`${e.libraryDirMissing}\` does not exist，调用栈停在 ForgeProdLaunchHandler.getMinecraftPaths，Forge 拿不到 Maven 库目录`,
        steps: [
          "在启动器里删除这个版本，然后重新安装对应的 Forge/NeoForge，让启动器重新生成 libraries",
          "确认 libraries 目录和 versions 目录在同一层，没有被移动或删掉",
          "手动整理过 .minecraft 目录的话，改回启动器默认路径再启动",
          "装好后先用原版启动器进一次，确认能启动再装模组",
        ],
        notes: [
          "Forge 只报 libraries 目录不存在，不是补丁 jar 缺失，所以不会出现 .forge_patched_minecraft 路径",
          "不要手动建一个空的 libraries 目录，Forge 要的是里面完整的库文件",
        ],
      };
    }
    return {
      fault: "Forge/NeoForge 安装不完整",
      evidence: e.patchMissingFile
        ? `加载器报安装已损坏，并缺少必需的 ${e.patchMissingFile}：补丁后的游戏 jar 没有正确生成`
        : "Forge 找不到 .forge_patched_minecraft，说明补丁后的游戏 jar 没有正确生成",
      steps: [
        "在启动器里删除这个版本，然后重新安装对应的 Forge/NeoForge",
        "不要手动替换版本 jar 或单独补 libraries 里的文件",
        "如果用的是 FCL，先更新到最新版；如果仍然失败，请换一个 Forge 版本试试",
        "装好后确认版本目录里的游戏 jar 是启动器自动生成的，不是手动放进去的",
      ],
    };
  }

  if (e.type === "asm_module_conflict") {
    return {
      fault: "ASM / 模块路径冲突",
      evidence: e.asmRaw
        ? `${e.asmRaw}；同一个 ASM 库同时出现在 JVM 模块路径和 classpath`
        : "同一个 ASM 库同时出现在 JVM 模块路径和 classpath",
      steps: [
        "移除重复的 ASM jar，只保留 Forge 自带的那一份",
        "清理启动参数里手动添加的 -cp 和旧 javaagent",
        "给这个整合包单独的 .minecraft 目录，避免和其它启动器共用 libraries",
      ],
    };
  }

  if (e.type === "mobile_libc_jna") {
    return {
      fault: "移动端 JNA 加载 libc.so.6 失败",
      evidence: A([
        e.renderer === "KW" ? "当前渲染器是 Krypton Wrapper（KW）" : "",
        `JNA 临时库 dlopen 失败：library "${e.jnaLib || "libc.so.6"}" not found`,
      ]).join("；"),
      steps: [
        "检查 FCL 和当前 Java 运行时是否支持设备架构，优先使用启动器推荐的运行时",
        "确认报错的 JNA 本地库适用于 Android；若来自模组，检查该模组是否提供 Android 兼容版本",
        "退出游戏后可清理启动器的 JNA 临时缓存，再启动一次",
        "若只在某个渲染器下出现，可换用设备支持的渲染器对照测试",
      ],
    };
  }

  if (e.type === "zip_corrupt") {
    const isEnd = e.zipEnd;
    const why = e.zipError ? `${e.zipClass ? `${e.zipClass}: ` : ""}${e.zipError}` : isEnd ? "zip END header not found" : "zip 文件为空";
    if (e.zipEncrypted) {
      return {
        fault: e.zipModpack ? "整合包 zip 带加密条目，启动器读不出清单" : "ZIP 带加密条目，启动器读不出内容",
        evidence: A([
          why,
          e.zipModpack ? "，FCL 在 readModpackManifest / LocalModpackPage 导入本地整合包时失败" : "，压缩包条目被加密",
          "，还没开始安装或启动",
        ]).join(""),
        steps: A([
          "先用压缩软件（ZArchiver / MT 管理器）打开该 zip，确认能不能直接看到文件；要密码就是加密包",
          "用同一工具“重新压缩”成普通 zip，或让整合包作者导出未加密版本",
          "也可以先在电脑上解压，再把文件夹放回设备导入",
          "不要反复重下同一个加密包，问题不在下载是否完整",
        ]),
        notes: ["invalid CEN header (encrypted entry) 是 zip 条目加密，不是文件损坏或空间不足"],
      };
    }
    if (e.zipBadClass) {
      return {
        fault: `模组 jar 损坏，tick 时加载类失败${e.zipMod ? `（${e.zipMod}）` : ""}`,
        evidence: A([
          e.zipDuringTick ? "世界 tick 时 " : "",
          `加载类 ${e.zipBadClass} 失败：`,
          why,
          e.coords ? `；崩溃位置 ${e.coords}` : "",
          "，对应 jar 的数据区已损坏，不是实体本身的问题",
        ]).join(""),
        steps: A([
          e.zipMod ? `删除并重新下载模组 ${e.zipMod} 的 jar，或让整合包重新校验该文件` : "重新下载加载失败的那个模组 jar",
          "启动器缓存里同名文件也删掉，避免再次读到坏包",
          "重下后先备份存档再进世界，确认对应实体/玩家能正常 tick",
          "不要先删实体或存档，坏的是 jar 文件",
        ]),
        notes: ["invalid LOC header 是压缩包数据损坏，不是缺前置模组"],
      };
    }
    return {
      fault: e.file ? `JAR / ZIP 文件损坏（${String(e.file).split(/[\\/]/).pop()}）` : "ZIP / JAR 文件为空或损坏",
      evidence: e.files && e.files.length
        ? `${e.files.slice(0, 3).join("、")}${e.files.length > 3 ? ` 等 ${e.files.length} 个文件` : ""}读取失败：${why}`
        : `日志出现 ${e.zipClass || "java.util.zip.ZipException"}: ${e.zipError || why}，某个 jar/zip 下载不完整或存储已损坏`,
      steps: [
        e.files && e.files.length
          ? `删除并重新下载：${e.files.slice(0, 3).join("、")}${e.files.length > 3 ? " 等文件" : ""}`
          : "删除大小为 0 或下载不完整的 jar/zip，然后重新下载",
        "整合包用户在 FCL 里重新校验文件，或删掉整合包目录后重新解压",
        "先看日志里是哪个 jar/zip 读取失败，再只重下那个文件",
      ],
    };
  }

  if (e.type === "iris_attachment") {
    return {
      fault: "Iris 渲染层缺少 attachment group",
      evidence: `Iris 在处理 ${e.attachment || "渲染目标"} 时找不到 attachment group，26.x 渲染层与当前 Iris 不兼容`,
      steps: [
        "更新 Iris 到支持当前 Minecraft 的版本；没有就暂时移除 Iris",
        "先关闭光影（或移出 shaderpacks）再进游戏",
        "把 Iris、Sodium、光影包换到同一 26.x 构建，别混装 Oculus 与 Iris",
        "仍缺 attachment 就先移除 Iris，确认能进游戏后再逐个加回渲染模组",
      ],
    };
  }

  if (e.type === "invalid_module_name") {
    const jar = e.jarName ? ` ${e.jarName}` : "的模组文件";
    return {
      fault: "Java 模块名无效",
      evidence: `加载${jar} 时，Java 模块系统无法使用该模块名；自动模块名可能由 JAR 文件名生成`,
      steps: A([
        "根据异常栈确认出错的 JAR 文件及其来源",
        "若模块名由文件名生成，可备份后改用以英文字母开头的简单文件名",
        "若仍报错，重新下载对应版本或向模组作者反馈完整异常栈",
        "修改完成后重新启动游戏",
      ]),
    };
  }

  if (e.type === "bad_launch_target") {
    return {
      fault: `启动目标不存在（${e.launchTarget}）`,
      evidence: `版本 JSON 指定的启动目标是 ${e.launchTarget}，加载器随后抛出 java.lang.RuntimeException: Cannot find launch target`,
      steps: [
        "在 FCL 里重新安装对应版本的 Forge / NeoForge，不要手改版本 JSON",
        "检查实例是否混用了其它加载器的版本文件",
        "让启动器重新校验/修复该版本",
        "不要先移除模组，问题在版本与加载器的启动目标",
      ],
    };
  }

  if (e.type === "compat_class_missing") {
    return {
      fault: `兼容补丁 ${e.failedMod} 缺少目标模组的类`,
      evidence: A([
        e.failureMessage ? `Failure message: ${e.failureMessage}` : `-- Mod loading issue for: ${e.failedMod} --`,
        `；Caused by: java.lang.NoClassDefFoundError: ${e.missingClass.replace(/\./g, "/")}`,
        e.modFile ? ` （${e.modFile}）` : "",
      ]).join(""),
      steps: A([
        `${e.failedMod} 是兼容补丁，它要用的 ${e.missingClass} 在当前目标模组版本里不存在`,
        `先把 ${e.failedMod} 更新到与当前目标模组配套的构建`,
        `没有对应更新就移除 ${e.failedMod}，先保证游戏能启动`,
        `要保留 ${e.failedMod} 就把目标模组换回它支持的版本，不要删目标模组本体`,
      ]),
      notes: [
        "这是兼容补丁和目标模组版本错位，不是缺 Java 库，也不是 Java 版本问题",
        "前面的 SSL 握手失败只是拉取信息超时，模组加载崩溃才是本次退出原因",
      ],
    };
  }

  if (e.type === "mod_incompatible") {
    const builtIn = /built in/i.test(e.reason || "");
    return {
      fault: `模组冲突（${e.modId} ↔ ${e.otherMod}）`,
      evidence: `${e.modId} 与 ${e.otherMod} ${cleanVersion(e.otherVersion)} 不兼容${e.reason ? `：${e.reason}` : ""}`,
      steps: A([
        `二选一：移除 ${e.otherMod}，或移除 ${e.modId}`,
        builtIn ? `${e.modId} 已经内置相同功能，优先移除 ${e.otherMod}` : "",
        "找不到兼容版本时，不要强行保留两个",
        "修改完成后重新启动游戏，让加载器重新解析",
      ]),
    };
  }

  if (e.type === "required_shaders") {
    const r = e.renderer || "当前渲染器";
    const isMG = /mobileglues|\bMG\b/i.test(r);
    const isKW = /krypton|libng_gl4es|\bKW\b/i.test(r);
    return {
      fault: "必需着色器程序加载失败（渲染器不支持）",
      evidence: A([
        `${r} 无法加载必需的 OIT / 阴影着色器程序（新版 26.x 需要更高 GL）`,
        e.pipelines && e.pipelines.length ? `（${e.pipelines.slice(0, 3).join("、")} 等 ${e.pipelines.length} 个）` : "",
      ]).join(""),
      steps: A([
        isMG
          ? "把 MobileGlues 更新到最新版，并在它的设置里确认 GL 版本没有被调低；26.3 的 OIT 着色器需要 GL 4.x"
          : isKW
            ? "把渲染器换成 MobileGlues（GL 4.0），重启；Krypton 只到 GL 3.1，26.3 的 OIT 着色器需要更高版本"
            : "把渲染器换成支持 GL 4.x 的 MobileGlues，重新启动游戏后再试",
        "先关闭光影、降低画质再试",
        isMG
          ? "仍报错时，核对设备支持的 GL 版本及渲染器设置，再用兼容的 Minecraft 版本对照测试"
          : "核对设备支持的 GL 版本和渲染器兼容性；必要时用较早的 Minecraft 版本对照测试",
      ]),
      notes: ["这不是模组问题，移除模组通常无效"],
    };
  }

  if (e.type === "mod_metadata" && e.metaModId) {
    return {
      fault: `模组 ${e.metaModId} 的 mods.toml 缺少必填元数据`,
      evidence: `mods.toml missing metadata for modid ${e.metaModId}：${e.metaModId} 的 jar 里 mods.toml 不完整，Forge 拒绝加载`,
      steps: A([
        `删除并重新下载 ${e.metaModId} 的 jar`,
        "不要用记事本手改 mods.toml；改过就恢复原始文件",
        "整合包用户重新解压 / 校验，确认没有留下半个 jar",
      ]),
    };
  }

  if (e.type === "mod_metadata") {
    const jar = e.metaJarName || "该 jar";
    return {
      fault: `模组元数据损坏（${e.metaFile}）`,
      evidence: `${jar} 的 ${e.metaFile} 读取失败${e.metaError ? `：${e.metaError}` : ""}`,
      steps: A([
        `删除并重新下载 ${jar}`,
        `检查 ${e.metaFile} 是否为合法 JSON / TOML，不要用记事本改坏编码`,
        "整合包用户重新校验 / 解压；不要同时保留同名 jar 的两个版本",
      ]),
    };
  }

  if (e.type === "file_not_found") {
    return {
      fault: "启动时下载依赖文件失败",
      evidence: `${e.fileName || "依赖文件"} 下载失败${e.url ? `：${e.url}` : ""}`,
      steps: A([
        e.url ? `先确认网络能打开 ${e.url}，代理 / 镜像也要检查` : "先确认网络能打开对应的依赖下载地址",
        "这是 CoreMod / LibLoader 在启动时拉取的 jar；仓库 404 时手动下载并放到 libraries 对应目录，或换用自带依赖的整合包",
        "不要只删 CoreMod，先看日志里是哪个加载器在拉取这个文件",
        "如果只是更新检查返回 404、游戏还能启动，可以忽略",
      ]),
    };
  }

  if (e.type === "launcher_elf_loader") {
    return {
      fault: "启动器本地库加载失败（ELF_LOADER 找不到 JNI 符号）",
      evidence: A([
        e.elfSymbol ? `ELF_LOADER: ${e.elfSymbol}` : "ELF_LOADER 报 undefined symbol（Java_org_lwjgl_system_JNI_*）",
        e.javaVersion ? `；运行环境 java.version ${e.javaVersion}` : "",
        e.windowError ? `；随后图形后端报 ${e.windowError}` : "",
        "，启动器加载的 libjava.so / libinstrument.so 与当前 JVM 对不上",
      ]).join(""),
      steps: A([
        "先把启动器更新到最新版，让内置 JVM 与本地库成套",
        "在启动器里换一个 Java 运行时（同一启动器提供的 17/21 都试一次），不要混用外部 JRE",
        "如果问题仍然存在，请清除启动器的 Java/运行环境缓存后重新下载（会重新安装内置 JVM）",
        "换官方启动器或其它启动器，用同一实例验证是启动器环境问题",
      ]),
      notes: [
        "这是启动器自身的本地库符号解析失败，不是模组、存档或资源包问题",
        "ELF_LOADER 是启动器的加载器日志，不要按模组列表逐项删",
      ],
    };
  }

  if (e.type === "native_lib") {
    if (e.mcef) {
      return {
        fault: "MCEF 本地库加载失败（libjcef）",
        evidence: `加载 ${e.lib} 失败；MCEF 自带的 Chromium 本地库和当前系统/架构不匹配`,
        steps: [
          "重新下载与系统架构匹配的 MCEF（macOS arm64 / Windows x64 / Linux 对应架构）",
          "macOS 上确认 libjcef.dylib 有执行权限，且没有被隔离（可右键打开一次）",
          "不需要网页/浏览器类模组的话，直接移除 MCEF",
        ],
        notes: ["不要按 Visual C++ 运行库处理，这不是系统运行库问题"],
      };
    }
    if (e.jniSymbol) {
      const mod = e.jniMod ? ` ${e.jniMod}` : "";
      return {
        fault: `原生库缺少 JNI 符号${mod ? `（${e.jniMod}）` : ""}`,
        evidence: A([
          `UnsatisfiedLinkError: '${e.jniSymbol}'`,
          e.jniClass ? `，Java 侧在调 ${e.jniClass}` : "",
          e.jniJar ? `（${e.jniJar}）` : "",
          "，原生库里没有导出这个符号，Java 代码和随附的 so/dll 不是同一版本",
        ]).join(""),
        steps: A([
          e.jniMod ? `重新下载并覆盖 ${e.jniMod} 的完整 jar，或更新到支持当前游戏与 CPU 架构的版本` : "重新下载该模组的完整 jar，或更新到匹配当前版本的构建",
          "确认 jar 内的 natives 与设备架构一致，别从 x86_64 的包复制 so/dll",
          "没有修复版就暂时移除该模组；存档一般不受影响",
          "不要先换 Java 版本，这是模组原生库自身缺符号",
        ]),
        notes: ["这不是 Java 版本过低，也不是缺前置模组"],
      };
    }
    if (e.archMismatch) {
      const name = e.libName || e.lib || "本地库";
      return {
        fault: "本地库架构不匹配（LWJGL / native）",
        evidence: `${name} 只有 ${e.haveArch || "不兼容"} 架构，当前设备需要 ${e.needArch || "arm64"}`,
        steps: A([
          `换用带 ${e.needArch || "arm64"} natives 的启动器 / Java，当前 ${name} 是 ${e.haveArch || "x86_64"} 构建`,
          "不要手工改 dylib/so 文件名，也不要把 x86_64 的库复制进实例",
          "删掉重复的 natives 目录，只保留与设备架构一致的一套",
          "只有 x86_64 构建时，改用 Rosetta 运行的 Java，或换支持当前架构的启动器",
        ]),
      };
    }
    if (e.dlopenNamespace) {
      const mod = e.libMod || "该模组";
      return {
        fault: `${mod} 的本地库被 Android 链接器拦截（dlopen 命名空间限制）`,
        evidence: `${mod} 从 ${e.lib} 加载 ${e.libName} 时 dlopen failed，Android 只允许加载应用私有目录里的 .so，该路径对 linker 命名空间不可访问（not accessible for the namespace）`,
        steps: A([
          e.libMod ? `把 ${mod} 更新到适配 Android / FCL 的版本，或先移除它再启动` : "把带这个原生库的模组更新到适配 Android 的版本，或先移除它",
          "没有 Android 适配版就关闭该模组的原生加速/物理功能，不要仅更换 Java",
          "不要手动把 .so 复制到系统目录或改 dlopen 路径，也别按 Windows 运行库处理",
        ]),
        notes: ["这是 Android linker 的命名空间限制，不是缺系统运行库或 Java 版本问题"],
      };
    }
    if (e.libSymbol) {
      const mod = e.libMod || "模组";
      const sym = e.libSymbol.replace(/^undefined symbol:\s*/i, "");
      return {
        fault: `本地库加载失败（${e.libName} 缺少符号）`,
        evidence: A([
          `${e.libMod ? e.libMod + " " : "调用代码"}在初始化时调用系统加载 ${e.libName}，报错 Failed to dynamically load library: ${e.libName}(error = ${e.libSymbol})`,
          e.android ? "；Android 的 libc 和桌面 Linux 不同，这个桌面 LWJGL / Linux 原生符号在手机上不存在" : "；当前运行环境里这个符号不存在，原生库与 Java 侧版本不匹配",
        ]).join(""),
        steps: A([
          e.libMod ? `把 ${mod} 更新到支持当前平台（${e.android ? "Android / FCL" : "当前系统与启动器"}）的版本` : "把调用该原生库的模组更新到匹配当前平台的版本",
          e.libMod ? `如果仍然报错，请移除 ${mod} 或关闭它的原生加速功能；存档一般不受影响` : "如果仍然报错，请移除相关模组或关闭原生加速功能",
          "不要安装 Visual C++ 运行库或先换 Java，问题是原生库符号和平台不匹配",
        ]),
        notes: [`日志里的符号是 ${sym}，属于原生链接错误，不是缺前置模组`],
      };
    }
    if (e.libDynError) {
      const mod2 = e.libMod || "";
      return {
        fault: `本地库加载失败（找不到 ${e.libName}）`,
        evidence: A([
          mod2 ? `${mod2} 在初始化时调用系统加载 ${e.libName}` : `调用代码在初始化时调用系统加载 ${e.libName}`,
          `，报错 Failed to dynamically load library: ${e.libName}(error = ${e.libDynError})`,
          e.android ? "；手机的应用沙箱没有这个桌面 Linux 库，或系统不提供该库名" : "；当前系统里找不到这个本地库，或它的架构/依赖不匹配",
        ]).join(""),
        steps: A([
          mod2 ? `把 ${mod2} 更新到支持当前平台（${e.android ? "Android / 当前启动器" : "当前系统"}）的版本` : "把调用这个本地库的模组更新到匹配当前平台的版本",
          e.android ? "没有 Android 适配版就移除该模组或关闭它的系统集成/原生加速功能，不要手动把桌面 .so 复制到手机目录" : "确认系统已装对应库且架构一致，如果仍然报错，请重新安装该模组或移除它",
          "不要安装 Visual C++ 运行库或先换 Java，这不是 Java 环境问题",
        ]),
        notes: [`日志停在 dlopen 找不到 ${e.libName}，不是 Java 符号或前置模组缺失`],
      };
    }
    if (e.android || /\.so$/i.test(e.libName || "")) {
      return {
        fault: "本地库缺失或不兼容（Android / Linux 原生库）",
        evidence: e.lib ? `加载本地库失败：${e.lib}` : "日志中出现 UnsatisfiedLinkError",
        steps: A([
          e.lib ? `确认 ${e.libName || e.lib} 与设备架构一致，删掉损坏的 .so 后重新下载对应模组` : "确认本地库与设备架构一致",
          "把启动器和模组更新到支持当前 Android 设备的版本，别混用其它启动器的 natives",
          "只有电脑版原生库的模组在手机上无法加载，没有适配版就移除该模组",
        ]),
        notes: ["Android 上不是 Visual C++ 运行库问题，也不要直接套用 Windows 的 dll 修复步骤"],
      };
    }
    return {
      fault: "本地库缺失或不兼容",
      evidence: e.libName ? `无法加载本地库 ${e.libName}，可能缺少文件或依赖，或架构不匹配` : "日志中出现 UnsatisfiedLinkError",
      steps: A([
        e.libName ? `核对 ${e.libName} 由系统、启动器还是模组提供，并检查架构是否匹配` : "查看完整异常栈，确认缺失的本地库及其来源",
        /vulkan-1\.dll/i.test(e.libName || "")
          ? "检查显卡驱动是否提供 Vulkan 支持，通过设备或显卡厂商的官方渠道更新驱动"
          : /(?:vcruntime|msvcp|msvcr)\d/i.test(e.libName || "")
            ? "检查 Windows 上与程序架构匹配的 Microsoft Visual C++ 运行库"
            : "通过启动器校验文件，或重新下载提供该库的兼容模组",
        "避免从不明来源下载动态库或复制到系统目录",
      ]),
    };
  }

  if (e.type === "vulkan_missing") {
    return {
      fault: "Vulkan 缺少必需特性（渲染后端不支持）",
      evidence: e.gpu
        ? `${e.gpu} 缺少 Vulkan 特性${e.missing ? `：${e.missing}` : ""}`
        : "日志出现 Device missing capabilities / vulkan_missing_extension",
      steps: [
        "在 FCL 版本设置 → 渲染 → 图形后端选 opengl，重启；渲染器用 MG 或 KW，不要用 Magma 的 DirectVulkan",
        "仍不行换 Zink 或降低渲染距离/画质",
      ],
      notes: ["这不是模组问题，移除模组通常无效"],
    };
  }

  if (e.type === "net_timeout") {
    const target = e.netHost ? `（${e.netHost}）` : "";
    const file = e.netUrl && /\.(?:zip|jar|json|toml|txt|log|cfg)(?:[?#]|$)/i.test(e.netUrl)
      ? `，目标是 ${e.netUrl.split("/").pop()}`
      : "";
    return {
      fault: `网络连接失败（${e.netError}）`,
      evidence: `${e.netError}: ${e.netMessage || "连接超时"}${target}${file}`,
      steps: A([
        "检查网络连接，必要时换一个网络对照测试",
        e.netHost ? `检查 ${e.netHost} 对应服务是否可访问；连接失败也可能与服务状态有关` : "",
        "如果使用代理或加速器，检查其设置，或暂时切换节点测试",
        "网络恢复后重启游戏；下载类内容会让启动器重新拉取",
      ]),
      notes: ["这不是模组问题，移除模组无效"],
    };
  }

  if (e.type === "crash_saved") {
    if (e.crashTail) {
      return {
        fault: "游戏在世界内崩溃，报告正文未写入日志",
        evidence: A([
          `日志只剩崩溃报告尾部：Affected level 显示崩溃在世界 ${e.levelDim || "unknown"}${e.coords ? `（坐标 ${e.coords}）` : ""}`,
          e.exitCode != null ? `，随后进程以退出码 ${e.exitCode} 结束` : "",
          `；完整报告在 ${e.crashPath}`,
          "，报告头和异常栈已被截掉",
        ]).join(""),
        steps: A([
          `打开 ${e.crashPath}，看 Description 和第一个 Caused by 指向哪个模组`,
          "同目录/版本目录里找 hs_err_pid*.log；有就按原生崩溃处理，先查渲染器和本地库",
          "报告里没有模组名时，用最后安装/更新的模组对半移出复现",
          "备份存档后再进世界，别先删世界",
        ]),
        notes: ["日志不完整，不能只按最后的 /proc/stat 或退出码猜原因"],
      };
    }
    return {
      fault: "游戏崩溃，详细原因写在崩溃报告里",
      evidence: e.brokenModState
        ? `日志里已被动跳过事件分发（Cowardly refusing to send event … to a broken mod state），说明有模组加载失败；最后一行是：Crash report saved to ${e.crashPath}`
        : `日志本身没有异常正文，最后一行是：Crash report saved to ${e.crashPath}`,
      steps: [
        `打开 ${e.crashPath}，搜 Description、Failed to create mod instance 或第一个 Caused by 指向哪个模组`,
        "把崩溃报告里点名的模组更新到与当前 Minecraft 一致的版本",
        "没有更新就移除它；报告只写一行时，把完整报告发出来",
      ],
      notes: ["当前日志不完整，别只按最后几行猜原因"],
    };
  }

  if (e.type === "jit_log") {
    return {
      fault: "日志是 JVM JIT 编译输出，不是游戏正文",
      evidence: A([
        "整份日志以 version 2 开头，只有 HotSpot 的 instanceKlass / ciMethodData 记录",
        e.jitClass ? `（例如第一条是 ${e.jitClass}）` : "",
        "，没有 Minecraft Crash Report、Description 或 Caused by 异常栈",
      ]).join(""),
      steps: [
        "重新导出启动器里的普通 latest.log（不是 JVM 编译日志）",
        "启动器开了“记录 JVM 编译日志 / PrintCompilation”时会输出这种格式，先关闭再复现一次",
        "有 crash-reports 的话打开最新一份，那里才有真正原因",
        "要现在的日志也能用：搜索 Minecraft Crash Report、Caused by、Exception，只把命中的段落发出来",
        "不要把 instanceKlass / ciMethodData 里的类名当成模组列表",
      ],
      notes: ["JIT 编译日志本身不是崩溃原因，缺正文时没法直接定位故障"],
    };
  }

  if (e.type === "log_truncated") {
    const where = A([e.mcVersion ? `Minecraft ${e.mcVersion}` : "", e.javaVersion ? `Java ${e.javaVersion}` : ""]).join(" / ");
    const phase = e.logPhase === "stop" ? "关闭收尾阶段" : e.logPhase === "play" ? "游戏加载途中" : "启动早期";
    if (e.logPhase === "stop") {
      return {
        fault: "日志只剩关闭收尾（没有异常，也没有启动段）",
        evidence: A([
          `日志从运行中直接跳到关闭收尾，最后停在「${e.lastStage || "Stopping server"}」`,
          "，附近是保存区块、停止 Storage thread 与卸载配置，全程没有异常",
        ]).join(""),
        steps: A([
          "这份日志只覆盖退出前一小段，复现问题要拿完整的 latest.log",
          "关闭过程中若游戏暂时无响应，先等待保存完成；强制结束可能导致未保存的数据丢失",
          "看 crash-reports 目录有没有同一时间的报告",
          "把日志开头与末尾一起发出来，只发末尾看不出启动阶段发生了什么",
        ]),
        notes: ["保存区块与停止线程是正常关闭流程，不是崩溃"],
      };
    }
    return {
      fault: `日志不完整（${phase}就结束）`,
      evidence: A([
        `日志在${where ? ` ${where} 的` : ""}${phase}就结束，最后停在「${e.lastStage || "启动早期"}」`,
        "，之后既没有异常也没有进游戏",
      ]).join(""),
      steps: A([
        "重新启动一次，等它彻底退出后再复制 latest.log，别复制一半",
        "有 crash-reports 的话打开最新一份，那里才有真正原因",
        "启动器如果直接崩溃退出，先在启动器设置里打开“保留日志 / 输出到文件”",
        "再不行就换 Java / 启动器版本复现一次，确认是不是启动器自身问题",
      ]),
      notes: ["日志里没有异常不代表没问题，只是这份日志截断了"],
    };
  }

  if (e.type === "jvm_option_invalid") {
    return {
      fault: e.jvmOptionGarbled ? "JVM 启动参数非法（参数名已损坏）" : e.jvmOptionMalformed ? `JVM 启动参数格式不对（${e.jvmOption}）` : e.jvmOption ? `JVM 不认识启动参数（${e.jvmOption}）` : "JVM 启动失败（参数 / 内存设置）",
      evidence: A([
        e.jvmOptionGarbled ? `JVM 报 Unrecognized VM option${e.jvmOptionRaw ? ` '${e.jvmOptionRaw}'` : ""}，参数名后面是一串乱码，说明启动器里的 JVM 参数被写坏了` : e.jvmOptionMalformed ? `JVM 报 Improperly specified VM option '${e.jvmOption}'，这个参数的写法或取值不对，或者当前 Java 不支持它` : e.jvmOption ? `JVM 报 Unrecognized VM option '${e.jvmOption}'` : "JVM 报启动参数非法",
        e.jvmSuggestion ? `，并提示 Did you mean '${e.jvmSuggestion}'` : "",
        e.javaVersion ? `；当前 Java 是 ${e.javaVersion}` : "",
        "，JVM 直接提示 Could not create the Java Virtual Machine",
      ]).join(""),
      steps: A([
        e.jvmOptionGarbled ? "把启动器设置里的自定义 JVM 参数全部清空，再只填回需要的几项" : e.jvmOptionMalformed ? `把启动器设置里的 ${e.jvmOption} 删掉或改成当前 Java 支持的写法；拿不准就整个删掉` : e.jvmOption ? `把启动器设置里的 ${e.jvmOption} 去掉，或换成当前 Java 支持的写法` : "把启动器里的自定义 JVM 参数清空后再启动",
        e.javaVersion ? `当前 Java 是 ${e.javaVersion}，参数名里的选项要对应这个版本的 JDK 才认得` : "先在启动器里确认这个版本用的 Java 版本，参数要对应这个 JDK 才认得",
        "换回启动器默认的 Java 参数后重启；能启动再逐项加回去",
        "不要动模组，JVM 还没加载游戏就退出了",
      ]),
      notes: ["这不是模组问题，移除模组无效"],
    };
  }

  if (e.type === "launcher_sqlite_io") {
    return {
      fault: "启动器数据库损坏（SQLite disk I/O error）",
      evidence: A([
        `${e.dbError || "SQLiteDiskIOException"}：${e.dbMessage || "disk I/O error"}`,
        "，编译 PRAGMA journal_mode 时被系统拒绝；启动器还没进游戏就退出",
        e.device ? `；设备 ${e.device}` : "",
        e.osVersion ? `（${e.osVersion}）` : "",
      ]).join(""),
      steps: [
        "先看手机存储是不是满了或快满，腾出至少 2～3G 空间",
        "设置 → 应用 → FCL → 存储，清“缓存”；仍不行再清“存储空间”（会丢启动器设置，存档另备份）",
        "把 FCL 的 .minecraft 目录移到内置存储的其它路径，避开被系统只读挂载的外置卡",
        "重启手机后再打开启动器；还报同一 SQLite 错误就重新安装 FCL",
      ],
      notes: ["这是启动器自己的数据库问题，移除模组无效", "游戏存档通常还在，清数据前先备份"],
    };
  }

  if (e.type === "vulkan_semaphore_timeout") {
    return {
      fault: "Vulkan 渲染超时（等待 VK semaphore）",
      evidence: A([
        e.vkError ? `${e.vkError}：${e.vkMessage || "waiting for VK semaphore"}` : "渲染线程等待 VK semaphore 超时",
        "，外层是 ReportedException: Render Frame",
        e.vkDriver ? `；当前 Vulkan 驱动 ${e.vkDriver}` : "",
      ]).join(""),
      steps: A([
        "启动器图形设置里从 Vulkan 切回 OpenGL（或反之）后重启",
        e.mobile
          ? "检查系统更新，并在启动器中切换到支持的 OpenGL 后端测试"
          : "更新 GPU 驱动，必要时更新系统图形驱动",
        "降低渲染距离、关闭光影和 VSync 后再试",
        "如果问题仍可复现，请换回 OpenGL 实例",
      ]),
      notes: [
        "这是新版 Vulkan 后端的等待超时，不是某个模组的 Java 异常",
        "不是模组问题，不必急着移除模组",
        "26.x 的 Vulkan 后端还在早期，回退 OpenGL 最稳",
      ],
    };
  }

  if (e.type === "core_jar_missing") {
    return {
      fault: "启动器找不到游戏核心 jar（Invalid paths argument）",
      evidence: `Forge 拼接核心文件路径时发现有文件不存在：${e.corePath || "libraries 下的核心 jar"}`,
      steps: [
        "在启动器里对该版本执行“修复 / 重新下载”，让启动器补回 libraries 里的核心 jar",
        "检查这个路径下是不是被清理软件删了文件；有备份就恢复",
        "不要手动从别的整合包复制 libraries，版本号对不上仍会报同一错误",
        "修复后重启；还是同一路径缺失就删掉该版本重新安装",
      ],
      notes: ["这不是模组问题，移除模组无效"],
    };
  }

  if (e.type === "quilt_gui_crash") {
    return {
      fault: "Quilt Loader 启动失败（错误界面通信超时）",
      evidence: A([
        e.quiltVersion ? `Quilt Loader ${e.quiltVersion}` : "Quilt Loader",
        " 抛出 LoaderGuiException: Forked communication failure，底层是 TimeoutException（疑似错误界面没弹出来）",
        e.crashPath ? `；完整报告在 ${e.crashPath}` : "",
      ]).join(""),
      steps: A([
        e.crashPath ? `先打开 ${e.crashPath}，看 -- Crash -- 里第一个模组相关的 Caused by` : "先找 crash-reports 里对应的 quilt_loader 报告，看第一个模组相关的 Caused by",
        "把 Quilt Loader 更新到最新版，再重新启动游戏",
        "如果仍然失败，请临时移出一半模组二分定位；Quilt 与部分 Forge 模组混装也容易触发",
        "不需要 Quilt 独占功能的话，换 Fabric 或 Forge 对应版本更稳",
      ]),
      notes: ["错误界面超时只是表象，真正原因通常在崩溃报告或前面的模组报错里"],
    };
  }

  if (e.type === "java_path_missing") {
    const via = e.viaRelauncher ? "Cleanroom Relauncher 重启第二段进程时" : "启动器";
    return {
      fault: `启动器设置的 Java 路径不存在${e.javaPath ? `（${e.javaPath}）` : ""}`,
      evidence: A([
        `${via}执行 ${e.javaPath || "配置的 java"} 失败`,
        "：Cannot run program … CreateProcess error=2（系统找不到指定的文件）",
        e.workDir ? `；工作目录 ${e.workDir}` : "",
        "，游戏还没开始加载就退出",
      ]).join(""),
      steps: A([
        "进启动器的 Java 设置，重新选一个当前设备上真实存在的 Java（列表里失效的条目先删掉）",
        e.javaPath ? `确认 ${e.javaPath} 所在磁盘盘符和目录没有改名、移动或被卸载` : "Windows 下必须是完整的 bin\\javaw.exe",
        "没有可用 Java 就重新下载/导入一个 64 位运行时，再启动",
        "不要移除模组，这时 JVM 还没启动",
      ]),
      notes: [e.viaRelauncher ? "Relauncher 会按版本设置再启动一次，第一段 Java 8 能跑不代表配置的 Java 25 存在" : "CreateProcess error=2 是找不到文件，不是权限不足"],
    };
  }

  if (e.type === "access_disk") {
    const space = /no space left|enospc/i.test(e.accessErr || "");
    return {
      fault: space ? "磁盘空间不足" : "权限不足，启动器无法访问文件",
      evidence: A([
        e.accessPath ? `无法执行或写入 ${e.accessPath}` : "文件访问失败",
        e.accessErr ? `：${e.accessErr}` : "",
        e.accessBy ? `（${e.accessBy}时被拒绝）` : "",
        "，游戏还没进入，不是模组抛出的异常",
      ]).join(""),
      steps: space
        ? [
          "清理设备存储，至少留出几 GB 空间",
          "删掉不用的整合包、存档备份和录屏，再启动",
          "检查文件管理里该目录是否只读",
        ]
        : [
          "在系统文件管理里给启动器“所有文件访问”权限",
          "确认 Java 运行时目录和游戏目录可读写，不是被锁或只读",
          "移动端还要关闭系统的应用双开/分身，换回原始安装目录",
          "如果仍然失败，请重新安装 Java 运行时或换一个内置运行时的启动器版本",
        ],
      notes: ["后面的 FMLSecurityManager$ExitTrappedException 只是 System.exit 被捕获，不是真正原因"],
    };
  }

  if (e.type === "process_exit") {
    const code = String(e.exitCodeRaw || e.exitCode || "未知");
    const steps = [
      "先检查同一时间生成的 crash-reports 和 hs_err_pid*.log；如果有，按报告中的异常栈定位根因",
      `退出码 ${code} 本身不能指出故障组件；核对启动器完整日志中退出前的最后阶段及 JVM 崩溃记录`,
      "确认启动器使用的 Java 路径、系统架构和运行时文件完整且来自同一套安装",
      "若再次发生，保留完整 latest.log、退出码和对应的崩溃报告，再按最早的致命错误排查",
    ];
    if (e.exitCode === 137) steps.splice(2, 0, "退出码 137 常见于系统终止进程；同时检查设备内存和系统的进程终止记录");
    return {
      fault: "游戏进程异常退出（日志里没有 Java 异常）",
      evidence: A([
        `进程以退出码 '${e.exitCodeRaw}' 结束`,
        e.stage ? `，日志末尾停在 "${e.stage}"` : "（latest.log 末尾）",
        "，日志没有记录足以确认根因的异常栈",
      ]).join(""),
      steps: A(steps),
      notes: ["退出码和日志最后一行都不能单独确认根因"],
    };
  }

  if (e.type === "auth_header_illegal_char") {
    return {
      fault: "登录令牌里有非法字符，Realms 请求头被 JDK 拒绝",
      evidence: A([
        e.headerRaw ? `java.lang.IllegalArgumentException: Illegal character(s) in message header value: ${e.headerRaw}` : "java.lang.IllegalArgumentException: Illegal character(s) in message header value",
        "；崩溃链是 RealmsClient.clientCompatible → Request.cookie → HttpURLConnection.setRequestProperty",
        e.screenName ? `，崩在 ${e.screenName}` : "",
      ]).join(""),
      steps: [
        "退出当前账号后重新登录，让启动器重新签发一次令牌",
        "外置登录用户确认令牌里没有空格、中文或换行；重新签发令牌再试",
        "换用启动器内置的正版账号登录，能进游戏就说明是原账号令牌的问题",
        "把启动器更新到最新版，旧版拼 sid cookie 时不会过滤非法字符",
      ],
      notes: [
        "这是登录 cookie（sid=token:…;user=…）被原样塞进 HTTP 头导致的，不是模组或存档问题",
        "Realms 的兼容性检查在标题界面就会跑，所以还没进世界就崩",
      ],
    };
  }

  if (e.type === "auth_401") {
    return {
      fault: "账号认证失败（401 / Realms）",
      evidence: A([
        e.authError ? `日志出现 ${e.authError}` : "日志出现 401 未授权",
        e.authPath ? `，接口 ${e.authPath}` : "",
        "（HTTP 401 / Realms 未授权）",
        e.signedJwt ? "；Realms 随后报 Failed to parse into SignedJWT" : "",
      ]).join(""),
      steps: [
        "退出启动器账号后重新登录，刷新正版令牌",
        "外置登录（LittleSkin 等）检查皮肤站是否可访问、令牌是否过期",
        "刷新后仍 401，就换启动器内置账号登录，确认令牌不是被其它设备挤掉",
      ],
      notes: ["只玩单人/局域网时，401 通常只是警告，可以先忽略"],
    };
  }

  if (e.type === "loader_config_null") {
    return {
      fault: "加载器自身配置读取失败（Forge/FML 配置项为 null）",
      evidence: A([
        "游戏启动阶段崩溃：Forge 的 FMLConfig$ConfigValue.getConfigValue 返回 null，",
        "Cannot invoke \"java.lang.Boolean.booleanValue()\" 因为读到的值是空",
        e.fmlConfigFile ? `（${e.fmlConfigFile}）` : "",
        "；日志里那些 Error loading class 只是可选兼容层的警告",
      ]).join(""),
      steps: A([
        "先把版本目录下 config 文件夹里的 forge-common.toml、forge-client.toml 备份后删掉，让 Forge 重新生成",
        "启动器里该版本先删除再重新安装一次，确保 Forge 库文件完整",
        "如果问题仍然存在，请换一个同版本区间的 Forge 构建",
      ]),
      notes: [
        "这是加载器自己的配置文件读失败，不是缺模组前置或 Java 版本问题",
        "日志里缺的 sodium 类只是可选兼容层的警告，移除模组无法解决此问题",
      ],
    };
  }

  if (e.type === "api_mismatch") {
    const shortCls = e.apiClass ? e.apiClass.split(".").pop() : "";
    return {
      fault: `${e.apiCaller} 引用的 ${e.apiDep} 接口类不存在（版本不匹配）`,
      evidence: A([
        `${e.apiCaller} 的 ${e.apiHost || "兼容层"}${e.apiMethod ? `.${e.apiMethod}` : ""} 引用了 ${e.apiDep} 的 API 类 ${e.apiClass}`,
        `，但日志里装的 ${e.apiDep}${e.apiDepVersion ? ` ${e.apiDepVersion}` : ""} 没有 ${shortCls}（ClassNotFoundException），启动加载兼容代码时直接崩`,
      ]).join(""),
      steps: A([
        `把 ${e.apiCaller} 和 ${e.apiDep} 更新到互相匹配的版本，${e.apiCaller} 的兼容层通常只认特定 ${e.apiDep} 版本`,
        `在 ${e.apiCaller} 的发布页核对对 ${e.apiDep} 的版本要求；选择同时支持当前 Minecraft、模组加载器和该依赖版本的文件`,
        `不需要 ${e.apiCaller} 联动 ${e.apiDep} 时可以临时移除其中一个`,
      ]),
      notes: ["这是兼容代码引用了已装版本里不存在的类，不是缺 Java 库或内存问题"],
    };
  }

  if (e.type === "class_init") {
    return {
      fault: "类初始化失败（NoClassDefFoundError）",
      evidence: `${e.initClass || "该类"} 在初始化时失败；请查看更早的异常以确定原因`,
      steps: [
        "在日志中查找首次出现的 ExceptionInInitializerError 或该类的初始化异常",
        "沿 Caused by 检查具体原因，例如配置读取失败或本地库加载失败",
        "结合异常栈核对对应模组或运行库的版本和来源",
      ],
    };
  }
  if (e.type === "loader_class_missing") {
    return {
      fault: `${e.loaderName || "模组加载器"} 启动入口类缺失`,
      evidence: `${e.missingClassError || "ClassNotFoundException"}：找不到 ${e.missingClass || "加载器启动入口"}；这是加载器自己的入口类，不是某个模组的前置依赖`,
      steps: [
        `在启动器中校验或重新安装当前实例的 ${e.loaderName || "加载器"} 版本及其 libraries 文件`,
        "确认 Minecraft 版本、加载器版本和实例目录来自同一次安装，没有混用其他实例的版本文件",
        "如果重新安装后仍缺类，删除该实例损坏的加载器安装并由启动器重新生成；不要把加载器 jar 放进 mods",
        "保留完整启动日志和加载器版本号，以便区分启动器下载失败与实例文件损坏",
      ],
      notes: ["BootstrapLauncher、KnotClient / KnotServer 属于 Forge、Fabric 或 Quilt 的启动入口类"],
    };
  }
  if (e.type === "missing_class") {
    if (/^net\.minecraft\./.test(e.missingClass || "")) {
      return {
        fault: "游戏本体类缺失（客户端 jar 不完整或版本对不上）",
        evidence: `ClassNotFoundException：${e.missingClass}；加载时找不到游戏类，可能与客户端文件不完整或版本不匹配有关`,
        steps: [
          "在启动器里重新下载/校验该游戏版本，或删掉 versions 里的版本 jar 让它重新下载",
          "确认实例的 libraries 与游戏版本一致，不要从别的整合包直接复制版本文件",
          "不要先移除模组：原版类缺失不是模组前置问题",
        ],
        notes: ["日志里同时缺多个 net.minecraft 类时，基本就是客户端本体坏了或版本混装"],
      };
    }
    return {
      fault: "找不到模组需要的类（疑似缺少前置 / jar 不完整）",
      evidence: `${e.missingClassError || "ClassNotFoundException"}：${e.missingClass || "未知类"}；日志未确认该类所属的组件是否缺失`,
      steps: A([
        "查看异常栈中调用该类的模组，结合完整类名和模组列表确认类的来源",
        "若加载器明确提示缺少前置，按提示安装支持当前游戏和加载器的版本",
        "若相关模组已安装，核对调用方与目标模组的版本；必要时重新下载完整的 JAR 文件",
      ]),
    };
  }

  if (e.type === "model_parse") {
    if (e.modelResource) {
      return {
        fault: "模型 JSON 解析失败（" + e.modelResource + "）",
        evidence: e.modelResource + " 无法加载" + (e.modelError ? "：" + e.modelError : ""),
        steps: [
          "核对 " + e.modelResource + " 属于哪个模组或资源包，先更新提供方到支持当前 Minecraft 版本的构建",
          "若该模型由第三方资源包覆盖，暂时移出该资源包后重试",
          "问题仍在时，保留完整日志并反馈给该模型资源的提供方；不要因此改 TOML 配置",
        ],
      };
    }
    return {
      fault: "模型 / 方块状态 JSON 解析失败（疑似）",
      evidence: e.modelId
        ? `模型加载器 ${e.modelId} 未注册，或对应 blockstates / models JSON 解析失败；常见于资源包或模组版本不匹配`
        : "模型或方块状态 JSON 解析失败（MissingVariant / Missing required field），常见于资源包或模组版本不匹配",
      steps: A([
        "先把 resourcepacks 里的第三方资源包全部移出",
        "能启动后逐个加回，找出解析失败的那个包",
        "更新日志点名的模组，或换对应游戏版本",
      ]),
    };
  }

  if (e.type === "index_oob") {
    return {
      fault: "渲染批次越界崩溃（IndexOutOfBounds）",
      evidence: "Batching sections 时抛出 IndexOutOfBoundsException，通常是光影 / 渲染模组与当前版本不兼容",
      steps: A([
        "先移出光影包和渲染类模组（Iris / Sodium / RTX 相关）",
        "更新渲染模组到与游戏完全一致的版本",
        "不要只删一个无关模组碰运气",
      ]),
    };
  }

  if (e.type === "slot_range") {
    return {
      fault: `物品栏槽位越界（Slot ${e.slot}，有效范围 ${e.slotRange}）`,
      evidence: `java.lang.RuntimeException: Slot ${e.slot} not in valid range - ${e.slotRange}；通常是容器 / 背包 / 整理模组的槽位数量和界面不一致`,
      steps: A([
        "更新或临时移除背包、容器、物品整理类模组",
        "检查是否装了给容器扩容的模组，但客户端界面没跟上",
        "回退到能正常打开背包的版本组合",
      ]),
    };
  }

  if (e.type === "concurrent_mod") {
    const owner = e.concurrentMod
      ? `；首个模组调用帧属于 ${e.concurrentMod}${e.concurrentVersion ? ` ${e.concurrentVersion}` : ""}`
      : e.concurrentJar ? `；首个非框架调用帧来自 ${e.concurrentJar}` : "";
    const caller = e.concurrentClass && e.concurrentMethod
      ? `（${e.concurrentClass}.${e.concurrentMethod}）`
      : e.concurrentCaller ? `（${e.concurrentCaller}）` : "";
    return {
      fault: e.concurrentMod ? `并发修改异常（调用栈指向 ${e.concurrentMod}）` : "并发修改异常（ConcurrentModificationException）",
      evidence: A(["ConcurrentModificationException：遍历集合时集合被修改", owner, caller]).join(""),
      steps: A([
        e.concurrentMod ? `核对 ${e.concurrentMod} 与当前 Minecraft、加载器版本是否匹配，并更新到兼容版本` : e.concurrentJar ? `核对 ${e.concurrentJar} 是否与当前 Minecraft、加载器版本匹配` : "查看异常后的首个非 Java / 加载器调用帧，确认具体模组或组件",
        e.concurrentMod ? `在测试副本中暂时停用 ${e.concurrentMod} 验证；确认复现关系后再决定是否移除` : "在测试副本中按调用栈逐项验证，避免根据异常类型猜测声音或实体模组",
        "如果首个调用帧来自 Minecraft 或加载器，继续检查其后第一个模组帧，并保留完整崩溃报告",
      ]),
    };
  }

  if (e.type === "asm_parse") {
    const base = e.asmJar ? e.asmJar.split(/[\\/]/).pop() : "";
    const shown = e.file ? e.file.split(/[\\/]/).pop() : base;
    return {
      fault: shown ? `模组 jar 里有无法解析的 class 文件（${shown}）` : "模组 jar 里有无法解析的 class 文件",
      evidence: A([
        e.asmEntry
          ? `读取 ${shown || "某个 jar"} 里的 ${e.asmEntry} 时报 Unable to read a class file correctly`
          : "Unable to read a class file correctly：ASM ClassReader 无法读取这个 class",
        e.zipError ? `底层是 ${e.zipError}` : "",
        "jar 可能损坏、被改过，或不是合法 class",
      ]).join("；"),
      steps: A([
        shown ? `删除并重新下载 ${shown}` : "找出日志里正在读取的 jar，删掉重新下载",
        "确认没有用压缩软件改过 jar 内部文件",
        "整合包用户重新校验文件完整性",
      ]),
      notes: A([
        e.asmEntry && /^META-INF\/versions\//.test(e.asmEntry)
          ? "报错条目在 META-INF/versions 下：说明这个 jar 是多版本 class 包，旧版 Forge 的 ASM 读不了它，直接换适配 1.12.2 的版本或删掉"
          : "",
      ]),
    };
  }

  if (e.type === "cleanroom_relauncher_java8") {
    return {
      fault: "Cleanroom Relauncher 无法使用 Java 8 启动（Apache HttpClient 需要 Java 11+）",
      evidence: A([
        e.javaVersion ? `当前 Java 是 ${e.javaVersion}` : "当前用的是 Java 8",
        "，Relauncher 内置的 Apache HttpClient 在 ",
        (e.httpClientFrame || "org.apache.hc.client5.http.impl.io.DefaultHttpClientConnectionOperator.<clinit>"),
        " 里访问 Java 11 才有的 TCP_KEEPIDLE 字段，抛 java.lang.NoSuchFieldError: TCP_KEEPIDLE",
        e.relauncherFrame ? `（下载线程停在 ${e.relauncherFrame}）` : "",
      ]).join(""),
      steps: A([
        "在启动器的版本设置 → Java 里把该实例换成 Java 17 或 21（Cleanroom 支持新 Java，1.12.2 本体也能跑）",
        "更换完成后启动游戏；Relauncher 完成下载后不再读取此字段",
        e.javaVersion && /^1\.8/.test(e.javaVersion) ? "" : "确认启动器实际用的是新路径，别只改列表里的名字",
        "启动器里没有可选的新 Java，就先把启动器更新到内置新 JRE 的版本",
        "如果仍然失败，请用 Cleanroom 官方安装器另开一个实例对照，排除启动器打包的 Relauncher 版本过旧",
      ]),
      notes: [
        "这是下载器自己的依赖要新 Java，不是 1.12.2 或模组不兼容，也跟内存无关",
        "HttpClient 是 Relauncher 内置的，不在 mods 文件夹里，移除模组无法解决此问题",
      ],
    };
  }

  if (e.type === "linkage") {
    if (e.mixinConfig && e.hostMod) {
      return {
        fault: `模组版本不匹配（${e.mixinConfig} ↔ ${e.hostMod}）`,
        evidence: `${e.mixinConfig} 的 ${e.mixinClass || "Mixin"} 访问 ${e.hostMod} 的 ${e.member || "成员"}，当前 ${e.hostMod} 没有这个字段/方法`,
        steps: A([
          `把 ${e.mixinConfig} 和 ${e.hostMod} 更新到互相兼容的版本`,
          `不清楚对应关系时，先移除 ${e.mixinConfig}（兼容补丁），保留 ${e.hostMod}`,
          "不要只改 jar 名或 mods.toml 里的版本号",
        ]),
      };
    }
    if (e.hostMod && /^(forge|neoforge|fmlcore|minecraftforge|bootstraplauncher)$/i.test(e.hostMod)) {
      const hv2 = e.hostVer ? ` ${e.hostVer}` : "";
      const memName = (e.member || "").replace(/\(.*/, "").split(".").pop();
      return {
        fault: `${e.hostMod === "fmlcore" ? "Forge 核心" : e.hostMod} 与游戏版本不匹配${memName ? `（找不到 ${memName}）` : ""}`,
        evidence: A([
          `出现 ${e.linkKind || "NoSuchMethodError"}：${e.member || "未知成员"}`,
          `，调用方是加载器自己的 ${e.hostMod}${hv2}`,
          e.hostClass ? `（${e.hostClass}）` : "",
          "，当前游戏版本里没有这个成员",
        ]).join(""),
        steps: A([
          `用启动器重新安装当前游戏版本对应的 Forge，不要手动拷 universal jar`,
          "删掉 versions 里这个实例的 Forge 版本文件再让启动器重下，避免新旧版本混在一起",
          "确认没有把别的游戏版本的 Forge / 模组放进这个实例",
          "不要先移除模组：报错在加载器自己的注册表扫描阶段",
        ]),
        notes: [
          "这是加载器与游戏本体版本错位，模组只是被调用链带着崩",
          "只改 mods.toml 或重命名 jar 都无效",
        ],
      };
    }
    if (e.hostMod) {
      const hv = e.hostVer ? ` ${e.hostVer}` : "";
      return {
        fault: `模组 ${e.hostMod} 与当前环境不匹配`,
        evidence: A([
          `出现 ${e.linkKind || "NoSuchFieldError"}：${e.member || "未知成员"}`,
          `，调用方是 ${e.hostMod}${hv}`,
          e.hostClass ? `（${e.hostClass}）` : "",
          "，当前环境里没有这个字段/方法",
        ]).join(""),
        steps: A([
          `把 ${e.hostMod} 更新到与当前游戏、加载器版本配套的构建`,
          e.hostClass && /<clinit>|lambda\$/.test(e.hostClass) ? `错误发生在 ${e.hostMod} 的静态初始化里，先更新它，不要动世界或存档` : "",
          `没有新版本就移除 ${e.hostMod}，或用它支持的旧版游戏/加载器开一个实例`,
          "同时检查它依赖的前置是否也更新到了同批版本",
        ]),
        notes: [
          "这是模组编译时用的字段在运行环境里被改名或删除，属于版本错位，不是 Java 版本太低",
          "只改 jar 文件名或 mods.toml 里的版本号没有用",
        ],
      };
    }
    return {
      fault: "模组方法/字段与当前版本不匹配",
      evidence: e.member
        ? `出现 ${e.linkKind || "NoSuchMethodError / NoSuchFieldError"}：${e.member}，当前游戏 / 目标模组里没有这个成员`
        : "出现 NoSuchMethodError / NoSuchFieldError",
      steps: A([
        "根据异常中的方法或字段名，核对调用方和目标类分别属于哪个模组或游戏版本",
        "在调用方的发布说明中核对目标模组的 API 版本要求，选择互相兼容且支持当前 Minecraft 和加载器的文件",
        "若没有兼容组合，可在备份实例后暂时移除不需要的调用方或兼容补丁",
        "不要混用不同 Minecraft 版本的模组 jar",
      ]),
    };
  }

  if (e.type === "oom") {
    const cur = e.xmxMB ? `${e.xmxMB}M` : "";
    if (e.mobile) {
      return {
        fault: "内存不足（Java 堆耗尽）",
        evidence: cur ? `当前 Java 堆上限为 ${cur}，日志显示堆内存不足` : "日志显示 Java 堆内存不足",
        steps: A([
          cur
            ? `在 FCL 版本设置 → 游戏内存中检查最大内存（当前 ${cur}），在系统仍有可用内存的前提下适当提高`
            : "在 FCL 版本设置 → 游戏内存中检查最大内存，结合设备可用内存适当提高",
          "关闭不需要的后台应用，为系统和原生库保留内存；若设备内存不足，继续增大 Java 堆可能导致进程被系统终止",
          "降低渲染距离 / 模拟距离，或移除不用的模组",
          "手机内存本身不够的话，换更小的整合包",
        ]),
      };
    }
    return {
      fault: "内存不足（Java 堆耗尽）",
      evidence: A([
        cur ? `当前 Java 堆上限为 ${cur}，日志显示堆内存不足` : "日志出现 OutOfMemoryError: Java heap space",
        e.oomDuring ? `（阶段：${e.oomDuring}）` : "",
      ]).join(""),
      steps: A([
        cur
          ? `检查启动器的最大内存设置（当前 ${cur}），在系统仍有可用内存的前提下适当提高`
          : "在启动器中检查最大内存设置，结合系统可用内存适当提高，为系统和原生库保留余量",
        "移除大型整合包里不用的模组，降低渲染距离",
      ]),
    };
  }

  if (e.type === "mixin_class_missing") {
    return {
      fault: `模组 ${e.modId || ""} 的 Mixin 类不存在（${e.mixinName || "Mixin"}）`.replace("  ", " "),
      evidence: A([
        e.modId ? `${e.modId} 的 ` : "",
        e.mixinConfig ? `${e.mixinConfig}` : "Mixin 配置",
        e.mixinClass ? ` 声明了 ${e.mixinClass}` : " 声明的 Mixin 类",
        "，但 jar 里找不到这个类，Mixin 在 PREPARE 阶段抛 InvalidMixinException: The specified mixin was not found",
      ]).join(""),
      steps: A([
        `重新下载 ${e.modId || "该模组"} 的完整 jar，替换现在这份（多半是下载不全或被解压工具改过）`,
        e.modId ? `更新 ${e.modId} 到与当前游戏版本配套的构建` : "更新该模组到与当前游戏版本配套的构建",
        "不要只删这个 Mixin 配置：配置和主类在同一份 jar 里，缺类说明整包有问题",
      ]),
      notes: [
        "这不是缺前置，也不是两个模组抢注入点；是 jar 内缺少自己声明的 Mixin 类",
      ],
    };
  }

  if (e.type === "mixin") {
    if (e.missingMetaClass) {
      if (e.metaVanilla || e.metaLoader) {
        const kind = e.metaLoader ? "加载器" : "原版";
        if (e.metaClassCause) {
          const cause = e.metaClassCause;
          const obf = /obfuscat|holder field/i.test(cause);
          return {
            fault: `${kind}类 ${e.missingMetaClass} 在 Mixin 阶段加载失败（${obf ? "混淆/转换器冲突" : "类加载异常"}）`,
            evidence: A([
              `${e.modId ? `${e.modId} 的 ` : ""}${e.mixinName || "Mixin"} 引用了${kind}类 ${e.missingMetaClass}`,
              e.targetClass ? `（转换目标 ${e.targetClass}）` : "",
              `，但加载该${kind}类时先抛出 ${cause}`,
              `，Mixin 随后报 ClassMetadataNotFoundException: ${e.missingMetaClass}`,
            ]).join(""),
            steps: A([
              "看日志里紧挨着 Error loading class 的那条异常：这次是别的 ASM 转换器 / Mixin 兼容补丁把类改坏了，不是类真的缺失",
              "移除最近加入或更新的 Coremod / ASM 转换器 / Mixin 兼容补丁，只保留与当前游戏版本匹配的一份",
              "确认没有混用不同游戏版本或混淆映射（如 1.12.2 的开发环境映射与正式版混装），核对无误再让启动器校验/重下客户端本体",
            ]),
            notes: [`不要按“没装 Minecraft”处理：${kind}类在游戏文件里，是加载阶段被别的转换器处理失败`],
          };
        }
        return {
          fault: `${kind}类 ${e.missingMetaClass} 在 Mixin 阶段不存在`,
          evidence: A([
            `${e.modId ? `${e.modId} 的 ` : ""}${e.mixinName || "Mixin"} 引用了${kind}类 ${e.missingMetaClass}`,
            e.targetClass ? `（转换目标 ${e.targetClass}）` : "",
            `，混入器找不到该类的元数据（ClassMetadataNotFoundException）`,
          ]).join(""),
          steps: [
            "在启动器里校验/重新下载当前游戏版本，确认版本 jar 与 libraries 完整",
            "移除最近更新的 Mixin/ASM 补丁，确认没有把别的游戏版本的类混进实例",
            "确认加载器版本与游戏版本匹配，不要混用不同加载器的版本文件",
          ],
          notes: [`不是缺前置模组：缺的是${kind}自身的类，先校验游戏本体而不是移除模组`],
        };
      }
      const owner = e.metaMissingMod;
      const who = e.modId
        ? `${e.modId} 的 ${e.mixinName || "Mixin"}`
        : e.mixinName
          ? `${e.mixinName}${e.triggerMod ? `（加载 ${e.triggerMod} 相关类时应用）` : ""}`
          : e.triggerMod
            ? `加载 ${e.triggerMod} 相关类时应用的 Mixin`
            : "某个 Mixin";
      const similar = e.metaSimilar && e.metaSimilar.length ? e.metaSimilar.join(" / ") : "";
      return {
        fault: `Mixin 引用的接口类不存在${owner ? `（${owner}）` : ""}`,
        evidence: A([
          `${who} 里写死了 ${e.missingMetaClass}`,
          owner ? `（属于 ${owner}）` : "",
          `，预处理器按这个名字找不到类（ClassMetadataNotFoundException）`,
          e.mixinConfig ? `；失败配置 ${e.mixinConfig}` : "",
          e.mixinJar ? `，报错 Mixin 所在 jar：${e.mixinJar}` : "",
          e.targetClass ? `，转换目标 ${e.targetClass}` : "",
          owner
            ? e.metaInstalled
              ? `；日志里已装 ${owner}${e.metaJar ? `（${e.metaJar}）` : ""}，但其中没有这个类，通常是两边版本不配套`
              : similar
                ? `；日志里只看到名字相近的 ${similar}，没有 ${owner} 本体`
                : `；日志里没有发现 ${owner} 本体，可能是没装或版本不对`
            : "",
        ]).join(""),
        steps: A([
          owner
            ? e.metaInstalled
              ? `核对 ${e.modId || "引用它的模组"} 与已装 ${owner} 的版本是否配套；类名在 ${owner} 里不存在就升级 ${owner} 或换回配套的 ${e.modId || "引用方"} 版本`
              : `先确认 ${owner} 装没装：没装就补装与当前游戏版本对应的 ${owner}${similar ? `（不是 ${similar}）` : ""}，装了就看版本是否匹配`
            : `按日志里的包名 ${e.missingMetaClass.split(".").slice(0, -1).join(".")} 找对应前置模组，先补装或更新它`,
          e.metaInstalled
            ? `不知道配哪版就先把 ${owner} 更新到最新，仍报错再检查 ${e.modId || "引用它的模组"} 是否有适配当前 ${owner} 的构建`
            : `确定还要保留 ${e.modId || "报错的模组"} 就补装能提供 ${e.missingMetaClass.split(".").pop()} 的 ${owner} 版本；不需要它就更新或移除 ${e.modId || "该模组"}`,
          e.modId
            ? `日志里报错的是 ${e.modId}${e.mixinName ? `（${e.mixinName}）` : ""}，先处理这一份 Mixin 再启动`
            : "定位最近安装或更新的兼容补丁 / Mixin 模组，把它更新到与当前模组列表配套的版本",
        ]),
        notes: ["这不是 Java 版本问题，改内存或换渲染器无效"],
      };
    }
    if (e.interfaceMixin) {
      return {
        fault: `Mixin 接口里有非 public 方法${e.modId ? `（${e.modId}）` : ""}`,
        evidence: `${e.modId || "某模组"} 的 ${e.mixinName || "Mixin"} 是 Interface mixin，里面含有非 public 方法（Interface mixin contains a non-public method），预校验阶段直接失败`,
        steps: A([
          `把 ${e.modId || "该模组"} 更新到修复了该 Mixin 的版本`,
          `没有更新就移除 ${e.modId || "该模组"}`,
        ]),
        notes: ["这不是 Java 版本问题，改 JVM 参数无效"],
      };
    }
    if (e.initClass && !e.modId) {
      return {
        fault: `Mixin 注入失败（初始化 ${e.initClass.split(".").pop()} 时）`,
        evidence: `${e.initClass} 的静态初始化触发 Mixin 转换并抛出 MixinTransformerError${e.mixinDetail ? `（${e.mixinDetail}）` : ""}${e.initFrame ? `；栈顶是 ${e.initFrame} 的静态初始化，日志没有给出具体冲突的 Mixin` : "；日志没有给出具体冲突的 Mixin"}`,
        steps: [
          `先移除最近安装或更新的渲染 / 优化类模组：它们往 ${e.initFrame || e.initClass} 这类启动早期类里注入 Mixin`,
          "把 Oculus / Embeddium / PhysicsMod 这类会改渲染类的模组更新到与当前游戏版本一致的构建",
          "还定位不到就把模组对半移除，用二分法缩小到具体 jar",
          "确认没有把 Sodium 系模组装进缺 Sodium/Embeddium 的实例",
        ],
        notes: ["日志里的 @Mixin target ... was not found 只是警告，不一定是这次的注入点"],
      };
    }
    if (e.mixinName && !e.modId) {
      return {
        fault: "Mixin 注入失败（疑似）",
        evidence: `注入点来自 ${e.mixinName}；入口异常只是外层包装，具体冲突模组要看完整 Mixin 堆栈`,
        steps: [
          "先更新日志里点名的 Mixin 模组，或更新它注入的目标模组",
          "更新后如果仍然失败，请二选一移除冲突的兼容补丁",
          "不要只按 Fabric entrypoint 的模组名移除模组，那通常只是外层异常",
          "确认所有模组都对应同一个 Minecraft 版本",
        ],
      };
    }
    const steps = [];
    if (e.castMixinExtras) {
      steps.push(`MixinExtras${e.mixinExtrasVer ? ` ${e.mixinExtrasVer}` : ""} 在预转换 ${e.targetClass || "目标类"} 时类型不匹配，和加载器/调用模组版本有关`);
      steps.push(e.mixinJar ? `先更新或移除调用方 ${e.mixinJar}` : `先更新或移除调用方 ${e.modId || "该模组"}`);
      steps.push(e.mixinExtrasJar ? `MixinExtras 由加载器内置（${e.mixinExtrasJar}）：升级/重新安装加载器到配套版本，不要单独添加 JAR 文件` : "升级或重新安装加载器，让内置 MixinExtras 与当前版本配套");
      steps.push("不要只移除 fabric-api；外层 MixinTransformerError 只是包装");
    } else if (e.conflictMixin) {
      const simple = e.conflictMixin.split(".").pop();
      const pkg = e.conflictMixin.includes(".")
        ? e.conflictMixin.split(".").slice(0, -1).join(".")
        : "";
      steps.push(`把 ${e.modId || "该模组"} 更新到支持当前 Minecraft 的构建`);
      steps.push(
        `再找提供 ${simple} 的模组（看包名 ${pkg || "和同段堆栈的 jar"}，两者改的是 ${e.targetClass || "同一个类"}），把它也更新到同一 MC 版本`
      );
      steps.push(`两边都最新仍冲突，就移除兼容补丁 ${e.modId || "该模组"}，保留它依赖的核心模组本体`);
    } else if (e.initClass && !e.modId) {
      steps.push(`先移除最近安装或更新的渲染 / 优化类模组：它们往 ${e.initFrame || e.initClass} 这类启动早期类里注入 Mixin`);
      steps.push("把 Oculus / Embeddium / PhysicsMod 这类会改渲染类的模组更新到与当前游戏版本一致的构建");
      steps.push("还定位不到就把模组对半移除，用二分法缩小到具体 jar");
      steps.push(`确认没有把 Sodium 系模组装进 ${e.initFrame && /Tesselator/.test(e.initFrame) ? "缺 Sodium/Embeddium" : "不匹配"}的实例`);
    } else if (e.missingMethod) {
      steps.push(
        `${e.modId || "该模组"} 的 ${e.mixinName || "Mixin"} 在 ${e.targetClass || "目标类"} 里找不到 ${e.missingMethod}，通常是和目标模组版本不匹配`
      );
      steps.push(`更新 ${e.modId || "该模组"} 到与当前模组版本匹配的版本`);
      steps.push(`没有更新就移除 ${e.modId || "该模组"}（兼容补丁），或把目标模组换成它支持的版本`);
    } else if (e.injectConflictKind && e.redirectMod) {
      const kind = e.injectConflictKind;
      const cm2 = e.injectConflictMod || e.modId || "该模组";
      const rm2 = e.redirectMod;
      steps.push(`日志是 @${kind} conflict：${cm2} 的 ${e.injectConflictMixin || e.mixinName || "Mixin"} 和 ${rm2} 的 ${e.redirectMixin || "Mixin"} 改同一处，${cm2} 被跳过并注入失败；这两个模组通常不兼容`);
      steps.push(`优先二选一删除冲突模组：先移除 ${cm2}（日志里注入失败的一方）；如果想保留 ${cm2}，就改为移除 ${rm2}`);
      steps.push(`确实需要两个都保留时，再检查 ${cm2} 和 ${rm2} 是否有互相适配的新版本；更新后仍冲突就只能保留一个`);
    } else if (e.injectionFailed) {
      steps.push(`${e.modId || "该模组"} 的 ${e.mixinName || "Mixin"}${e.mixinCallback ? ` 回调 ${e.mixinCallback}` : ""}${e.targetClass ? ` 在 ${e.targetClass} 上` : ""}注入失败，游戏在初始化阶段就崩`);
      steps.push(`先把 ${e.modId || "该模组"} 更新到适配当前游戏版本的构建`);
      if (e.failedMod) steps.push(`没有更新就移除 ${e.modId || "该模组"}，不要删 ${e.failedMod} 本体`);
      else if (e.scannedZero) steps.push(`日志是 Scanned 0 target(s)、No refMap loaded，说明目标类没找到：确认被注入的模组已安装且版本匹配，再不行就移除 ${e.modId || "该模组"}`);
      else steps.push(`没有更新就移除 ${e.modId || "该模组"}，先保证能启动`);
    } else if (e.injectKindByMethod && e.injectorMethod) {
      const cm3 = e.injectKindByMethod;
      steps.push(`${cm3} 的 ${e.injectorMethod} 注入检查 0/1 失败，目标类找到了但常量位置对不上`);
      steps.push(`先把 ${cm3} 更新到当前 Minecraft 版本的最新构建，别用其它版本的 jar`);
      steps.push(`还在同一处报错，就把同样修改这个界面的模组一起更新；仍旧冲突就二选一移除 ${cm3}`);
      steps.push("先保留被注入的目标模组，核对修改同一界面的模组及兼容补丁的版本");
    } else if (e.accessorField) {
      const tgt = (e.accessorTarget || "").split(".").pop();
      const ak = /METHOD|INVOKER/i.test(e.accessorKind || "") ? "方法" : "字段";
      steps.push(`${e.modId || "该模组"} 的 ${e.mixinName || "Mixin"} 要找${ak} ${e.accessorField}${tgt ? `（${tgt}）` : ""}，目标类里没有，属于访问器与目标版本不匹配`);
      steps.push(`核对 ${e.modId || "该模组"} 的发布说明，选择支持当前 Minecraft、加载器及目标模组 API 的版本`);
      steps.push(`没有对应更新就移除 ${e.modId || "该模组"}`);
    } else if (e.mixinException) {
      steps.push(
        `${e.modId || "该模组"} 的 ${e.mixinName || "Mixin"}${e.targetClass && !/^(?:json|APPLY)$/i.test(e.targetClass) ? `（目标 ${e.targetClass}）` : ""} 注入失败：${e.mixinException}${e.mixinDetail ? `（${e.mixinDetail}）` : ""}`
      );
      steps.push(`把 ${e.modId || "该模组"} 更新到适配当前 Minecraft / 目标模组版本的构建`);
      steps.push(`若没有兼容更新，可暂时移除 ${e.modId || "该模组"}，或根据其发布说明将目标模组调整到受支持的版本`);
    } else if (e.redirectMod && (!e.modId || e.redirectMod === e.modId || e.redirectSource === e.modId)) {
      steps.push(`日志里 ${e.modId || "该模组"} 和 ${e.redirectMod} 都在重定向同一个方法，后加载的注入失败`);
      steps.push(`把 ${e.modId || "该模组"} 或 ${e.redirectMod} 更新到互相兼容的版本`);
      steps.push(`二选一：不需要 ${e.modId || "该模组"} 就移除它，或移除 ${e.redirectMod}`);
    } else if (e.redirectMod) {
      steps.push(`把 ${e.modId || "该模组"} 更新到当前游戏版本；日志里另有它和 ${e.redirectMod} 的重定向冲突，但不一定是本次崩因`);
      steps.push(`更新后仍失败，再把 ${e.modId || "该模组"} 和 ${e.redirectMod} 二选一移除`);
      steps.push(`确认所有模组都是同一 Minecraft 版本`);
    } else if (e.scannedZero) {
      steps.push(`把 ${e.modId || "该模组"} 换成支持当前 Minecraft 版本的构建`);
      steps.push(`没有对应版本就移除 ${e.modId || "该模组"}，不要靠删其它模组硬凑`);
    } else if (e.optifine) {
      steps.push("实例装了 OptiFine：先移除 OptiFine 再试，它会重写 GameRenderer 等类，和很多模组的 Mixin 冲突");
      steps.push(`不想删 OptiFine 就移除 ${e.modId || "这个模组"}，或换成兼容版本`);
      steps.push("确认所有模组都是同一 Minecraft 版本");
    } else {
      steps.push(e.modId ? `先更新 ${e.modId} 到支持当前 Minecraft 的构建` : "看堆栈里的 TRANSFORMER/<模组>@ 或 xxx.mixins.json 文件名，先更新那个模组");
      steps.push("再查 merged by / already redirected：两个模组改同一个类时，先移除兼容补丁");
      steps.push("确认所有模组都是同一 Minecraft 版本，别混装跨版本 jar");
    }
    return {
      fault: e.missingMethod && e.shadowKind
        ? `Mixin 的 @Shadow ${e.shadowKind} ${e.missingMethod} 与目标类不匹配${e.modId ? `（${e.modId}）` : ""}`
        : e.castMixinExtras
          ? `MixinExtras 类型不匹配（转换 ${e.targetClass || "目标类"} 失败）`
        : e.initClass && !e.modId
          ? `Mixin 注入失败（初始化 ${e.initClass.split(".").pop()} 时）`
        : e.injectConflictKind && e.redirectMod
          ? `Mixin 注入冲突（${e.injectConflictMod || e.modId || "某模组"} 与 ${e.redirectMod} 改同一处）`
        : e.injectKindByMethod && e.injectorMethod
          ? `Mixin 常量修改没有命中（${e.injectKindByMethod} 的 ${e.injectorMethod}）`
        : e.accessorField
          ? `Mixin 的 ${/METHOD|INVOKER/i.test(e.accessorKind || "") ? "@Invoker 找不到方法" : "@Accessor 找不到字段"} ${e.accessorField}${e.accessorTarget ? `（${e.accessorTarget.split(".").pop()}）` : ""}${e.modId ? `（${e.modId}）` : ""}`
        : e.injectionFailed
          ? (e.failedMod ? `模组 ${e.failedMod} 初始化失败（${e.modId || "某模组"} 的 Mixin 注入不进去）` : `Mixin 注入失败（${e.modId || "某模组"} 的 ${e.mixinName || "Mixin"}）`)
        : e.missingMethod && e.mixinException
          ? `兼容补丁 ${e.modId || "某模组"} 注入失败（找不到目标方法 ${e.missingMethod}）`
        : e.modId ? `Mixin 注入失败（${e.modId}）` : "Mixin 注入失败",
      evidence: e.missingMethod && e.shadowKind
        ? `${e.modId || "某模组"} 的 ${e.mixinName || "Mixin"} 的 @Shadow ${e.shadowKind} ${e.missingMethod} 在 ${e.targetClass || "目标类"} 里不存在`
        : e.castMixinExtras
          ? `${e.mixinJar || e.modId || "某模组"} 预转换 ${e.targetClass || "目标类"} 时，MixinExtras${e.mixinExtrasVer ? ` ${e.mixinExtrasVer}` : ""} 的 FactoryRedirectWrapperMixinTransformer 抛出 ${e.fromClass} cannot be cast to ${e.toClass}`
        : e.initClass && !e.modId
          ? `${e.initClass} 的静态初始化触发 Mixin 转换并抛出 MixinTransformerError${e.mixinDetail ? `（${e.mixinDetail}）` : ""}${e.initFrame ? `；栈顶是 ${e.initFrame} 的静态初始化，日志没有给出具体冲突的 Mixin` : "；日志没有给出具体冲突的 Mixin"}`
        : e.injectConflictKind && e.redirectMod
          ? A([
              `${e.injectConflictMod || e.modId || "某模组"} 的 ${e.injectConflictMixin || e.mixinName || "Mixin"}${e.injectorMethod ? `（${e.injectorMethod}）` : ""} 与 ${e.redirectMod} 的 ${e.redirectMixin || "Mixin"} 同时修改同一处常量`,
              `，日志显示 @${e.injectConflictKind} conflict. Skipping ${e.injectConflictMod ? `${e.injectConflictMod}.mixins.json:${e.injectConflictMixin}` : ""}${e.injectConflictPriority ? ` with priority ${e.injectConflictPriority}` : ""}, already redirected by ${e.redirectMod}${e.redirectPriority ? `（priority ${e.redirectPriority}）` : ""}`,
              `，随后 ${e.injectorMethod || "该注入"} 的 injection check 0/1 失败`,
            ]).join("")
        : e.injectKindByMethod && e.injectorMethod
          ? `Critical injection failure: Constant modifier method ${e.injectorMethod}${e.injectorSig || "(I)I"} in ${e.injectKindByMethod}.mixins.json:${e.injectMixinByMethod || "Mixin"} failed injection check, (0/1) succeeded. Scanned 1 target(s)`
        : e.accessorField
          ? (() => {
              const ak = /METHOD|INVOKER/i.test(e.accessorKind || "") ? "方法" : "字段";
              const ann = ak === "方法" ? "@Invoker" : "@Accessor";
              return A([
                `${e.modId || "某模组"} 的 ${e.mixinName || e.mixinConfig || "Mixin"}${e.accessorMethod ? ` 用 ${ann} 方法 ${e.accessorMethod}` : ` 的 ${ann}`} 想${ak === "方法" ? "找方法" : "取字段"} ${e.accessorField}`,
                e.accessorTarget ? `，但 ${e.accessorTarget} 里没有这个${ak}（No candidates were found matching）` : `，但目标类里没有这个${ak}（No candidates were found matching）`,
                "，属于访问器与目标类版本不匹配",
              ]).join("");
            })()
        : e.injectionFailed
          ? A([
              `${e.modId || "某模组"} 的 ${e.mixinName || "Mixin"}`,
              e.mixinCallback ? ` 回调 ${e.mixinCallback}` : "",
              " 注入失败（failed injection check, 0/1 succeeded）",
              e.targetClass ? `，目标是 ${e.targetClass}` : (e.scannedZero ? "，日志显示 Scanned 0 target(s)、No refMap loaded" : ""),
              e.failedMod ? `，最终 Failed to create mod instance. ModID: ${e.failedMod}` : "",
            ]).join("")
        : e.mixinException
          ? (e.missingMethod && e.targetClass
              ? `${e.modId || "某模组"} 的 ${e.mixinName || e.mixinConfig || "Mixin"} 在 ${e.targetClass} 里找不到匹配 '${e.missingMethod}' 的目标（could not find any targets matching）`
              : `${e.modId || "某模组"} 的 ${e.mixinConfig || e.mixinName || "Mixin"} 在 ${e.targetClass || "目标类"} 注入失败：${e.mixinException}${e.mixinDetail ? `（${e.mixinDetail}）` : ""}`)
        : e.redirectMod && (!e.modId || e.redirectMod === e.modId || e.redirectSource === e.modId)
          ? `${e.modId || "某模组"} 与 ${e.redirectMod} 同时修改${e.targetClass ? ` ${e.targetClass}` : "同一个类"}，${e.modId || "该模组"} 的注入失败`
        : e.conflictMixin
          ? `${e.modId || "某模组"} 的 Mixin 与 ${e.conflictMixin} 在 ${e.targetClass || "同一个类"} 上冲突`
        : e.missingMethod
          ? `${e.modId || "某模组"} 的 ${e.mixinName || "Mixin"} 在 ${e.targetClass || "目标类"} 里找不到 ${e.shadowKind ? `@Shadow ${e.shadowKind} ` : ""}${e.missingMethod}`
          : e.scannedZero
            ? `${e.modId || "某模组"} 的 ${e.mixinName || "Mixin"} 没有找到注入目标（Scanned 0 target(s)），与当前 Minecraft 版本不匹配`
            : e.modId
                ? `模组 ${e.modId} 的 ${e.mixinName || "Mixin"} 注入失败${e.targetClass ? `（目标 ${e.targetClass}）` : ""}${e.optifine ? "，实例同时装了 OptiFine" : ""}`
                : e.mixinName
                  ? `注入点来自 ${e.mixinName}${e.targetClass ? `（目标 ${e.targetClass}）` : ""}，入口异常只是外层包装`
                  : "出现 Mixin apply failed / InvalidMixinException",
      steps: A(steps),
      notes: e.injectConflictKind && e.redirectMod
        ? A([
            `真正致命的是 ${e.injectConflictMod || e.modId || "某模组"} 与 ${e.redirectMod} 的 @${e.injectConflictKind} 冲突（${e.injectConflictMod || e.modId || "某模组"} 被跳过、注入检查失败），不是 Java/内存问题`,
            "不要删被注入的核心模组本体；先二选一移除冲突的兼容模组",
          ])
        : e.injectionFailed
        ? A([
            `真正致命的是 ${e.modId || "注入方"} 的 Mixin${e.failedMod ? ` 往 ${e.failedMod}` : ""}${e.targetClass ? ` 的 ${e.targetClass}` : ""} 注入失败，前面别的 Mixin 警告只是噪声`,
            "不要删被注入的模组本体，先更新或移除注入方补丁",
          ])
        : e.conflictMixin
        ? [
            `这是两个 Mixin 抢 ${e.targetClass || "同一个类"} 的注入点，属于模组兼容冲突，不是 Java/内存问题`,
            "不要先删核心模组；先移除兼容补丁通常就能启动",
          ]
        : undefined,
    };
  }

  if (e.type === "shader") {
    if (e.shaderLink) {
      return {
        fault: `GLSL 程序链接失败（${e.shaderLink}）`,
        evidence: A([
          `Link error: ${e.shaderLink}`,
          e.shaderClass ? `；失败在 ${e.shaderClass}` : "",
          e.shaderMod ? `（来自 ${e.shaderMod}）` : "",
          "，着色器程序链接时失败",
        ]).join(""),
        steps: A([
          "先关闭光影并恢复默认资源包，检查问题是否仍出现",
          e.shaderMod ? `核对 ${e.shaderMod} 与当前游戏、加载器和渲染器的版本要求` : "若仍报错，查看异常堆栈以确认由哪个渲染模组或资源包提供着色器",
          e.mobile
            ? "检查系统更新，并核对 Sodium 和 Iris 是否支持当前游戏及加载器版本"
            : "同时更新显卡驱动和 Sodium/Iris 组合，别混装多套渲染模组",
          "不要只调低渲染距离，链接错误发生在着色器编译阶段",
        ]),
        notes: ["这不是缺前置模组，移除 fabric-api 无效"],
      };
    }
    if (e.shaderCompile) {
      const mod = e.shaderMod || "";
      return {
        fault: `模组着色器编译失败${mod ? `（${mod}）` : ""}`,
        evidence: A([
          e.shaderCompile,
          e.shaderClass ? `，失败在 ${e.shaderClass}` : "",
          e.shaderJar ? `（${e.shaderJar}）` : "",
          "；模组自己的 ShaderProgram 在初始化时没编译过",
        ]).join(""),
        steps: A([
          mod ? `把模组 ${mod} 更新到支持当前 Minecraft / 渲染栈的构建；没有更新就暂时移除` : "更新或暂时移除抛编译错误的模组",
          "移除后确认能进游戏，再向作者反馈编译失败日志",
          "先不要调低画质或删存档，失败发生在着色器初始化阶段",
          "同时确认没有混装多套渲染模组",
        ]),
        notes: ["这不是缺前置模组，移除 fabric-api 无效"],
      };
    }
    if (e.shaderId || e.shaderFile) {
      const mod = e.shaderMod || (e.shaderId ? e.shaderId.split(":")[0] : "");
      return {
        fault: `模组着色器编译失败${mod ? `（${mod}）` : ""}`,
        evidence: A([
          e.shaderFile ? `Invalid ${e.shaderFile}` : `Invalid ${e.shaderId}`,
          e.shaderStage ? `：${e.shaderStage} program 编译失败` : "：着色器编译失败",
          e.shaderError ? `，${e.shaderError}` : "",
          mod ? `（模组 ${mod}）` : "",
        ]).join(""),
        steps: A([
          mod ? `把模组 ${mod} 更新到支持当前 Minecraft 的构建；没有更新就暂时移除` : "更新或暂时移除提供该着色器的模组",
          "移除后确认能进游戏，再向作者反馈这份 GLSL 错误",
          "资源包/光影包替换了同名 shader 时，也先换回默认包",
          "不要先删存档，这是启动时的着色器编译问题",
        ]),
        notes: ["GLSL 报错行号在模组自己的 json 里，改视频设置通常无效"],
      };
    }
    return {
      fault: "着色器加载失败",
      evidence: e.shaderRaw
        ? `${e.shaderRaw}；日志没带出具体模组或 GLSL 行号，先按编译失败排查`
        : "日志出现 shader 编译/链接失败",
      steps: [
        "先关闭光影/着色器包，确认能正常启动",
        e.mobile
          ? "检查系统更新和渲染器兼容性，可换用设备支持的渲染器测试"
          : "若默认资源包下仍报错，检查显卡驱动和渲染器是否兼容",
        "核对光影包是否支持当前 Minecraft 和渲染模组版本",
      ],
    };
  }

  if (e.type === "metaspace") {
    return {
      fault: "Metaspace 内存不足",
      evidence: "Java 类元数据区不足，不是普通堆内存",
      steps: [
        "在 FCL 的 Java 参数里加 -XX:MaxMetaspaceSize=512m（不要只调 -Xmx，Metaspace 是另一块）",
        "先移出大型渲染/优化模组（Sodium、Iris、ModernFix 等），能启动后再逐个加回",
        "不要在同一进程里反复热重载资源/光影；分次重启排查",
      ],
    };
  }

  if (e.type === "native_oom") {
    return {
      fault: "原生内存不足",
      evidence: A([
        e.allocBytes ? `Native memory allocation (malloc) failed to allocate ${e.allocBytes} bytes` : "进程向系统申请原生内存失败",
        e.totalMB && e.freeMB ? `；Memory: system-wide physical ${e.totalMB}M (${e.freeMB}M free)` : "",
      ]).join(""),
      steps: A([
        e.freeMB
          ? "先关闭浏览器、其它游戏等占内存的程序，给系统空出 1～2G"
          : "先关闭其它占内存的程序，给系统留出余量",
        e.xmxMB
          ? `如果问题仍然存在，请把 -Xmx 从 ${e.xmxMB}M 适度降低，给原生库留空间`
          : "降低 -Xmx，给系统和原生库留空间",
        "减少模组数量，降低渲染距离",
        "启动器开了省电/后台限制的话，先关闭",
      ]),
    };
  }

  if (e.type === "chunk_nbt") {
    return {
      fault: "区块 NBT 损坏",
      evidence: e.chunkRaw
        ? `${e.chunkRaw}；存档里的区块 NBT 读取失败`
        : "存档区块数据读取失败（Chunk NBT Read Error）",
      steps: [
        "先备份整个存档目录（手机端用文件管理器把 saves 复制一份）",
        "在电脑上用 MCA Selector 打开 region 文件，按日志坐标定位并删除损坏区块",
        "有备份时优先整包恢复；反复损坏检查存储空间和写区块的模组",
      ],
    };
  }

  if (e.type === "mismatched_mods") {
    return {
      fault: "客户端与服务端模组不一致",
      evidence: e.mismatchLines && e.mismatchLines.length
        ? `${e.mismatchLines.join(" / ")}；两端模组 ID 或版本对不上`
        : "日志出现 Mismatched mod list，两端模组 ID 或版本不一致",
      steps: [
        "把客户端和服务端整合包更新到同一版本，别只更新其中一边",
        "导出/截图两边 mods 列表，逐项对比模组 ID 和版本号",
        "服务端不能装纯客户端模组（小地图、光影、HUD），客户端可以多装",
      ],
    };
  }

  if (e.type === "duplicate_mods") {
    const ids = Array.from(new Set((e.dupMods || []).map((d) => d.id)));
    return {
      fault: `模组重复安装（${ids.join("、") || "同一 Mod ID 多份"}）`,
      evidence: `Found duplicate mods：${(e.dupMods || [])
        .map((d) => `Mod ID ${d.id} 同时存在于 ${d.files.join("、")}`)
        .join("；")}`,
      steps: [
        "在 mods 目录里删掉重复的那一份，同一个 Mod ID 只保留一个 jar",
        "注意区分官方版和 fork/重打包版，两者只能留一个",
        "移除后重新启动游戏，别再让启动器自动补装另一个版本",
      ],
    };
  }

  if (e.type === "mixin_config_conflict") {
    const pair = (e.conflictMods || []).map((id, i) => `${id}${e.conflictVersions && e.conflictVersions[i] ? ` ${e.conflictVersions[i]}` : ""}`);
    return {
      fault: `两个模组带同名 Mixin 配置（${(e.conflictMods || []).join(" / ")}）`,
      evidence: A([
        `Non-unique Mixin config name ${e.mixinConfig || "?"} used by the mods ${(e.conflictMods || []).join(" and ")}`,
        pair.length ? `；日志里装的是 ${pair.join("、")}` : "",
        "，Fabric 在初始化 Mixin 时直接拒绝重复配置",
      ]).join(""),
      steps: A([
        `只保留 ${(e.conflictMods || []).join(" 和 ")} 中的一个 jar，另一个删掉`,
        "要换版本就先删旧 jar 再放新 jar，别直接覆盖成两份",
        "移除后重新启动游戏，别让启动器再自动补回另一个",
      ]),
      notes: [
        "这不是 sodium / 配置损坏，是两份模组抢同一个 mixin 配置名",
        "Xaero 的普通版和 Fair-Play 版可能共用 xaerohud.mixins.json，请检查是否重复安装",
      ],
    };
  }

  if (e.type === "id_conflict") {
    if (e.regKind === "client_extensions") {
      return {
        fault: `客户端扩展重复注册（${e.regId}）`,
        evidence: A([
          `Create 在 RegisterClientExtensionsEvent 里为 ${e.regId} 注册了两次`,
          e.regOld ? `：old ${e.regOld}` : "",
          e.regNew ? `，new ${e.regNew}` : "",
        ]).join(""),
        steps: [
          "检查 mods 里是否有两份 Create 或它的 fork/重打包版，只保留一份",
          "确认没有两个模组同时给同一个物品注册客户端扩展",
          "移除重复的 JAR 文件 后重启，不要仅修改配置文件",
        ],
      };
    }
    return {
      fault: "注册 ID 冲突",
      evidence: e.regId ? `重复注册的 ID：${e.regId}` : "两个模组注册了相同 ID",
      steps: [
        "在 mods 目录搜索同名模组，删除重复版本",
        "根据报错 ID 找到对应模组，二选一移除",
        "检查是否同时装了官方版和 fork 版",
      ],
    };
  }

  if (e.type === "registry_object_missing") {
    return {
      fault: `注册表对象缺失：${e.regObject}`,
      evidence: A([
        `${e.regObject} 在注册或同步完成前被取用时还不存在`,
        e.regClass ? `由 ${e.regClass}${e.regJar ? `（${e.regJar}）` : ""} 引用` : "",
      ]).join("；"),
      steps: A([
        `根据 ${e.regObject} 的命名空间和模组说明，确认哪个模组或数据包提供该对象`,
        "核对提供方与引用方的版本是否兼容，并检查相关数据包是否已启用",
        "若问题出现在移除模组之后，先备份存档，再恢复原有模组组合进行对照",
      ]),
      notes: ["不要先删存档，这个错误发生在注册或同步阶段，与存档内容无关"],
    };
  }

  if (e.type === "worldgen_state") {
    return {
      fault: "世界生成写入了无效的方块状态",
      evidence: A([
        e.worldFeature ? `世界生成特征 ${e.worldFeature} ` : "世界生成阶段 ",
        e.worldgenBlock ? `${e.worldgenBlock} 的 ` : "",
        e.worldgenProperty ? `${e.worldgenProperty}=${e.worldgenValue || "?"} 不在允许值内` : "方块属性值不在允许范围内",
        e.worldgenMod ? `；首个模组帧来自 ${e.worldgenMod}` : "",
      ]).join(""),
      steps: A([
        "先备份存档；同一世界生成位置可能反复触发崩溃，不要直接用原档反复重进",
        e.worldgenMod
          ? `更新或暂时停用 ${e.worldgenMod}，并核对它与当前 Minecraft 版本及数据包的兼容性`
          : "在存档副本或新世界复现，按崩溃栈首个非原版帧和世界生成特征定位相关模组 / 数据包",
        "如果来源不明确，逐个停用最近添加的世界生成模组和数据包测试；确认正常后再逐个加回",
        "若只在某一区域复现，先绕开该区域，并把完整崩溃报告提供给相关模组或数据包作者",
      ]),
      notes: ["这是世界生成期间的方块状态错误；同一日志里的更新检查 JSON 警告不一定与崩溃有关"],
    };
  }

  if (e.type === "ticking_world") {
    return {
      fault: "世界 tick 崩溃（战利品表/加载器尚未就绪）",
      evidence: A([
        e.worldCause || "ReportedException: Exception ticking world",
        e.worldFluid ? "；触发点是流水 tick 冲掉方块，掉落物去取战利品表" : "",
        e.worldMod ? `（世界 tick 抛在 ${e.worldMod} 上）` : "",
        e.coords ? `；位置 ${e.coords}` : "",
        "，此时资源还没完成一次加载，Forge 的 LootModifierManager 不可用",
      ]).join(""),
      steps: A([
        "先重启游戏，进世界后等资源重载完全结束，不要一进去就连挖方块或放水",
        e.worldMod ? `重新安装或更新 ${e.worldMod}，确认只保留与当前游戏版本匹配的一套` : "重新安装与当前游戏版本匹配的 Forge",
        "有修改战利品表的数据包/模组就先移出，确认正常刷掉落再逐个加回",
        "如果问题仍可复现，请备份存档，并把完整崩溃报告发出来；不要先删世界",
      ]),
      notes: ["资源晚一点加载只是时机，根因是加载器或模组提前访问战利品表"],
    };
  }

  if (e.type === "dh_server_level_null") {
    return {
      fault: "Distant Horizons 世界层为空（addPlayer 空指针）",
      evidence: A([
        'java.lang.NullPointerException: Cannot invoke "com.seibel.distanthorizons.core.level.AbstractDhServerLevel.addPlayer(...)"',
        ' because the return value of "com.seibel.distanthorizons.core.world.AbstractDhServerWorld.getLevel(...)" is null',
        "；服务端 tick 循环里玩家加入时触发",
      ]).join(""),
      steps: A([
        "把 Distant Horizons 和 Iris 更新到同一批兼容版本（DH 的 Iris 集成必须配套）",
        "确认客户端与服务端的 DH 版本一致；单机先移除 DH 启动一次，排除世界层没建起来",
        "如果问题仍可复现，请只留 Iris 或只留 DH，二分确认是哪一个的版本问题",
        "不要按实体损坏或存档问题处理，日志里没有实体 tick 栈",
      ]),
      notes: [
        "这是 DH 的服务端世界层返回 null，不是真正的实体 tick 崩溃，也不是内存问题",
        "不要用 /kill 或删区块，问题在世界层还没注册好",
      ],
    };
  }

  if (e.type === "create_belt_npe") {
    return {
      fault: "Create 传送带库存空指针",
      evidence: "Create 的 BeltBlockEntity.getInventory() 返回 null，随后 BeltInventory.getTransportedItems() 抛出 NullPointerException",
      steps: A([
        "先备份存档，再更新 Create 和所有修改传送带库存的兼容模组",
        e.createBeltAddon
          ? "日志显示 " + e.createBeltAddon + " 向 Create 的传送带注入了 Mixin；先更新它，若仍崩溃就在存档副本中暂时禁用它验证"
          : "在存档副本中逐个停用最近更新的 Create 附属模组，确认是哪一个改动传送带库存",
        "如果只在特定传送带附近崩溃，先不要继续加载原存档；确认模组组合兼容后再处理该区域",
      ]),
    };
  }

  if (e.type === "ticking_entity") {
    if (/is larger than end element/i.test(e.sectionRangeRaw || "") || e.sectionOverflow) {
      return {
        fault: "实体分区坐标区间溢出（EntitySectionStorage）",
        evidence: A([
          e.sectionRangeRaw ? `IllegalArgumentException: ${e.sectionRangeRaw}` : "IllegalArgumentException: Start element is larger than end element",
          "，栈里是 LongAVLTreeSet.subSet ← EntitySectionStorage.forEachAccessibleNonEmptySection ← Entity.collide",
          "；报在外层 Ticking entity，但没有具体生物名",
        ]).join(""),
        steps: A([
          "先备份存档",
          "核对 NeoForge 和 Minecraft 的更新说明，检查是否有相关修复",
          "退出重进存档或服务器，让实体分区重新同步；单机可以重启客户端再进",
          "如问题持续，备份存档后检查异常坐标，避免直接删除区块或实体",
          "不要按某只生物处理：日志里没有实体类型，删生物模组通常无效",
        ]),
        notes: [
          "这是实体分区索引在极大坐标下溢出的原版/加载器问题，不是某只实体坏了",
          "表现为 Ticking entity，但真正的 Cause 是 fastutil 的 Start element 大于 end element",
        ],
      };
    }
    const isBlock = !e.entityType && !!e.blockEntityType;
    const type = e.entityType || e.blockEntityType;
    const modId = type && type.includes(":") ? type.split(":")[0] : "";
    const crashMod = modId || e.tickMod || "";
    const vanilla = crashMod === "minecraft";
    return {
      fault: type
        ? `${isBlock ? "方块实体" : "实体"} ${type} tick 崩溃`
        : e.tickClass
          ? `实体 tick 时 ${e.tickClass} 抛异常${e.tickMod ? `（${e.tickMod}）` : ""}`
          : "实体/方块 tick 崩溃",
      evidence: type
        ? A([
          `${type}${e.coords ? ` 在 ${e.coords} ` : ""}每 tick 抛异常`,
          e.npe ? `：${e.npe}` : "",
        ]).join("")
        : e.tickClass
          ? `服务端 Ticking entity 时，${e.tickJar || `${e.tickMod}@${e.tickModVer || "?"}`} 的 ${e.tickClass} 抛出异常${e.npe ? `：${e.npe}` : ""}`
          : A([
            "世界中的实体或方块实体每 tick 抛异常",
            e.npe ? `：${e.npe}` : "",
          ]).join(""),
      steps: A([
        "先备份存档",
        e.entityType
          ? `先根据崩溃报告中的坐标定位 ${e.entityType}；确认目标后再单独处理，避免清除其他同类实体`
          : isBlock
            ? e.coords
              ? `到坐标 ${e.coords} 附近，把 ${type} 方块挖掉或替换`
              : `把 ${type} 方块挖掉或替换`
            : "先传送到别处，或清掉该坐标附近的实体/方块实体",
        vanilla
          ? "最近装过附魔、战斗或生物类模组的话，先移出再试"
          : crashMod
            ? `${isBlock ? "这个方块实体" : "这个实体"}来自模组 ${crashMod}，反复出现就更新或暂时移除该模组`
            : `确认是哪个模组添加的${isBlock ? "方块实体" : "实体"}，更新或暂时移除该模组`,
        e.tickJar
          ? `崩溃帧落在 ${e.tickJar}，先更新该模组；没有修复版就暂时移除`
          : vanilla
            ? `原版${isBlock ? "方块实体" : "实体"}反复 tick 崩溃时，先在存档里清理它，不要替换 minecraft 本体`
            : `${isBlock ? "该方块" : "该实体"}反复 tick 崩溃时，更新或暂时移除对应模组`,
        vanilla
          ? ""
          : `如果是移除模组后才出现，先装回该模组清理${isBlock ? "该方块" : "实体"}，再移除`,
      ]),
      notes: vanilla
        ? ["这是原版实体，不是模组生物；多半是实体身上的模组效果或近期加入的模组导致的"]
        : undefined,
    };
  }

  if (e.type === "manual_crash") {
    return {
      fault: "手动触发的调试崩溃",
      evidence: "日志包含 F3+C / Ctrl+F3+C 的调试崩溃特征",
      steps: [
        "正常重启游戏即可，不需要修复",
        "删除游戏目录下生成的 hs_err_pidXXXX.log",
        "F3+C 是复制坐标，点按即可，不要长按超过 10 秒",
      ],
    };
  }

  if (e.type === "fabric_remap_fs") {
    return {
      fault: "Fabric 重映射时打不开 jar 文件系统",
      evidence: A([
        "Fabric 在首次启动准备/重映射版本 jar 时报 ",
        "ProviderNotFoundException: Provider \"jar\" not found",
        e.fsMcVersion ? `（Minecraft ${e.fsMcVersion}，Fabric Loader ${e.fsLoaderVersion || "未知"}）` : "",
        "，说明版本 jar 缺失或不完整，或 Java 运行库没有 zipfs",
      ]).join(""),
      steps: [
        "在启动器里删除这个版本/实例后重新安装，让 versions/<版本>/<版本>.jar 重新下载",
        "删除 .minecraft/.fabric 下的 remappedJars 缓存，再启动一次",
        "用启动器自带的 Java 启动，别手动换成精简版 JRE",
      ],
      notes: ["这不是模组问题，先别删 mods"],
    };
  }

  if (e.type === "fabric_loader") {
    return {
      fault: "Fabric Loader 未初始化",
      evidence: A([
        e.loaderRaw || "日志出现 Fabric Loader is not initialized",
        e.loaderCause ? `；${e.loaderCause}` : "",
      ]).join(""),
      steps: [
        "用官方 Fabric Installer 或 FCL 重新安装对应版本，不要仅替换加载器的 JAR 文件",
        "确认启动的是 Fabric 版本，不是原版/Forge；mods 里也不能混 Forge 模组",
        "检查 fabric-loader 与 Minecraft 版本是否匹配，再重新启动游戏",
      ],
    };
  }

  if (e.type === "forge_patch") {
    return {
      fault: "Forge 补丁/转换失败",
      evidence: e.patchRaw
        ? `${e.patchRaw}；加载器打补丁/转换类时中断，通常是 coremod 或 Mixin 与当前 Forge 不兼容`
        : "Forge patch 系统与模组 Mixin/coremod 冲突（Failed to apply patch / Cannot apply transform）",
      steps: [
        "把 Forge 更新到该版本的最新推荐版，别混用不同 Forge 构建的 libraries",
        "看日志 Caused by 里的第一个 coremod（MixinBooter / CleanRoom 等），更新或移除它",
        "移除旧版 coremod 或重复 Mixin 模组，让 Forge 重新打补丁",
        "仍失败时换一个 Forge 构建或改用 NeoForge",
      ],
      notes: ["不要手动替换版本 jar 或单独补 libraries 里的文件，Forge 会继续判定安装损坏"],
    };
  }

  if (e.type === "vulkan_exit_crash") {
    return {
      fault: "退出游戏时 Vulkan 驱动原生崩溃（vulkan.adreno.so）",
      evidence: `Adreno Vulkan 驱动在关闭/回收渲染资源时 SIGSEGV${e.driver ? `（${e.driver}）` : ""}`,
      steps: [
        "先确认世界能正常进入；退出时崩一般不影响已保存的存档",
        "在 FCL 里把图形后端改成 opengl：版本设置 → 渲染 → 图形后端选 opengl，重启后再试",
        "关闭光影（Iris）后重新启动游戏进行测试；如果仍然崩溃，请切换至 Zink 等 OpenGL 渲染器",
      ],
      notes: ["这发生在退出世界/关闭游戏时，存档通常已经保存，不要急着删存档"],
    };
  }

  if (e.type === "old_lwjgl") {
    return {
      fault: "启动器自带的 LWJGL 太旧（缺少 SDL / liblwjgl.so）",
      evidence: e.lwjgl
        ? `日志里 LWJGL 是 ${e.lwjgl}，同时缺少 SDLPlatform 和 liblwjgl.so，常见于旧版启动器启动 26.2+`
        : "日志同时缺少 SDLPlatform 和 liblwjgl.so，常见于旧版启动器启动 26.2+",
      steps: [
        "把 FCL 更新到最新版，不要用旧版启动 26.2 及以后版本",
        "更新后重新启动该版本，让启动器重新下载 LWJGL 和 natives",
        "如果仍然失败，请在 FCL 中删除该版本后重新安装，让启动器重新生成 libraries",
      ],
      notes: ["不要手动复制 libraries 里的 LWJGL，也不要混用不同启动器的运行库"],
    };
  }

  if (e.type === "fabric_version_mismatch") {
    const mods = Array.from(new Map((e.badMods || []).map((m) => [m.id || m.name, m])).values());
    const displayName = (m) => {
      const name = String(m.name || "").trim().replace(/\s+\d+(?:\.\d+)+\s+(?:implementation|compileOnly|runtimeOnly|api)(?:\s+[\w.+-]+)?$/i, "").trim();
      return name && name.length <= 80 && !/[\r\n]|\b(?:implementation|compileOnly|runtimeOnly|api)\s+\d/i.test(name)
        ? name : m.id || "该模组";
    };
    const list = Array.from(new Set(mods.map(displayName).filter(Boolean))).join("、");
    const range = formatRange(e.badMods && e.badMods[0] ? e.badMods[0].range : "");
    if (!list && e.conflicts && e.conflicts.length) {
      const seen = new Set();
      const lines = [];
      for (const c of e.conflicts) {
        const key = `${c.aId}|${c.bId}|${c.range}|${c.installed}`;
        if (seen.has(key)) continue;
        seen.add(key);
        lines.push(
          c.kind === "dep"
            ? `${c.a} 需要 ${c.b} ${c.range}，当前是 ${cleanVersion(c.installed)}`
            : `${c.a} 与 ${c.b} ${cleanVersion(c.installed)} 不兼容（要求 ${c.range}）`
        );
      }
      const names = Array.from(new Set(e.conflicts.flatMap((c) => [c.aId, c.bId])));
      return {
        fault: `模组版本互不兼容（${names.slice(0, 2).join(" ↔ ")}）`,
        evidence: lines.join("；"),
        steps: A([
          `把 ${names.join(" / ")} 调到互相兼容的版本`,
          "先更新主模组或前置到同一游戏版本，再重新启动游戏一次",
          "版本区间重叠不了的，二选一移除，别同时保留两个不兼容版本",
        ]),
      };
    }
    if (!list && e.missingClass) {
      return {
        fault: `模组与当前 Minecraft 版本不匹配（${e.modId || "疑似"}）`,
        evidence: `${e.modId || "模组"} 加载时找不到 ${e.missingClass}，通常是模组装了别的 Minecraft 版本`,
        steps: A([
          `把 ${e.modId || "该模组"} 换成与当前 Minecraft 版本一致的构建`,
          "若没有兼容版本，可暂时移出该模组或另建匹配的游戏实例",
          "不要通过改名或修改 mods.toml 中的版本声明绕过检查",
        ]),
      };
    }
    return {
      fault: "模组支持的游戏版本与当前实例不匹配（依赖要求与实例不符）",
      evidence: range
        ? mods.map((m) => `${displayName(m)} 要求 Minecraft ${formatRange(m.range)}，当前是 ${m.actual || e.actualMc}`).join("；")
        : `${list} 与当前 Minecraft 版本不匹配`,
      steps: [
        `在 ${list} 的发布页选择支持 Minecraft ${e.actualMc} 和当前加载器的版本，替换原文件`,
        "没有兼容版本时，暂时移除对应模组或另建匹配的游戏实例",
        "需要保留这些模组时，另建同时满足上述版本要求的 Minecraft 实例",
        e.pairConflict
          ? `另外 ${e.pairConflict.aName} 与 ${e.pairConflict.bName} ${cleanVersion(e.pairConflict.installed)} 也不兼容，换 ${e.pairConflict.aName} 的其它版本，或更新 ${e.pairConflict.bName}`
          : "",
        "修改完成后重新启动游戏，Fabric 会重新解析依赖",
      ],
    };
  }

  if (e.type === "entity_desync_npe") {
    const mcNow = e.mcVersion ? `Minecraft ${e.mcVersion}` : "当前版本";
    const pkt = e.entityPacket || "SPacketEntity";
    const handler = e.entityHandler || "handleEntityMovement";
    const where = e.entityPacketRaw
      ? `空指针发生在 ${e.entityPacketRaw}` +
        (e.entityHandler ? `，由 ${e.entityHandler} 处理数据包` : "")
      : `空指针发生在 ${handler} 处理 ${pkt} 时`;
    return {
      fault: "客户端收到实体数据包时找不到实体（空指针）",
      evidence: A([
        where,
        `：服务端发来一个实体的位置/属性/头部朝向数据包，但客户端里没有这个实体，取实体时拿到 null`,
        `，常见于实体被区块卸载或优化模组剔除后，数据包还在路上`,
      ]).join(""),
      steps: [
        "先去掉实体优化/剔除类模组（如 entityculling 之类的实体渲染剔除、区块优化），重启进游戏复现",
        `如果只在 ${mcNow} 的联机/服务器里出现，先在单人世界测试，判断是不是服务器端实体卸载与客户端不同步`,
        "把 OptiFine 换成不冲突的优化组合，或暂时移除 OptiFine 排查",
        "如果游戏仍然崩溃，请提供该日志和 crash-reports 中的崩溃报告，附上完整的 mods 列表",
      ],
      notes: [
        "这是客户端网络层收到未知实体的数据包，属于实体同步/剔除不同步，不是显卡或内存问题",
        "报错里 Suspected Mods: Unknown 是正常的，原版包处理器本身没问题，问题在实体已经不在客户端了",
        "不要只看最后的 NullPointerException，往前翻有没有实体被剔除、区块卸载的日志",
      ],
    };
  }

  if (e.type === "class_cast") {
    const shortType = (s) => String(s || "").split(".").pop();
    const from = shortType(e.fromClass);
    const to = shortType(e.toClass);
    if (e.castMod) {
      const target = e.castTarget || "它适配的目标模组";
      const isBlade = /slashblade/i.test(target);
      const targetName = isBlade ? "SlashBlade（拔刀剑）" : target;
      const shortTarget = isBlade ? "拔刀剑" : target;
      const modVer = e.castModVer ? ` ${e.castModVer}` : "";
      const targetVer = e.castTargetVer ? ` ${e.castTargetVer}` : "";
      return {
        fault: `${e.castMod} 与 ${targetName} 的版本可能不兼容`,
        evidence: `当前 ${e.castMod}${modVer} 按旧版${shortTarget}的接口调用（把 ${from} 当成 ${to}），${targetName}${targetVer} 已经改了接口`,
        steps: [
          `在 ${e.castMod} 的发布说明中核对支持的 ${targetName} 版本，同时确认两者支持当前 Minecraft 和模组加载器`,
          `去 ${e.castMod} 发布页核对它要求的${shortTarget}版本，装指定的那一版；或找支持当前${shortTarget}的 ${e.castMod}`,
          `找不到配套版本就删 ${e.castMod}：它只是${shortTarget}的兼容补丁，删了本体还能用`,
        ],
        notes: [
          "这是两个模组版本对不上，不是 Java、内存或手机问题",
          `删掉 ${e.castMod} 一般不影响${shortTarget}本体，只是少一些兼容功能；日志后面其它报错多半是连带`,
        ],
      };
    }
    return {
      fault: "模组接口可能不兼容（类型转换失败）",
      evidence: `${from} 无法转换成 ${to}：调用方按旧接口使用，目标模组已经换了类型`,
      steps: [
        "看堆栈里被转换的两个类分别来自哪个模组（同段 TRANSFORMER / jar 名）",
        "把这两个模组一起更新到同一 Minecraft 版本的配套版本，别只升一个",
        "仍报同样错误就删掉兼容补丁那个，保留被调用的本体模组",
      ],
      notes: ["这不是 Java 或内存问题，是模组接口版本不匹配"],
    };
  }

  if (e.type === "classtweaker_namespace") {
    const mod = e.ctModName ? `${e.ctModName}（${e.ctMod}）` : e.ctMod || "某个模组";
    return {
      fault: `模组 classTweaker 命名空间与当前游戏不匹配（${e.ctMod || "未知模组"}）`,
      evidence: A([
        `ClassTweakerFormatException: line ${e.ctLine || "1"}: Namespace (${e.ctNamespace || "intermediary"}) does not match current runtime namespace (${e.ctRuntimeNamespace || "official"})`,
        `，读取 ${mod} 的 classTweaker 文件时失败`,
        e.ctModVersion || e.ctJar ? `；该模组是 ${e.ctModVersion || "?"}（${e.ctJar || "?"}）` : "",
        e.mcVersion ? `，当前游戏是 Minecraft ${e.mcVersion}` : "",
      ]).join(""),
      steps: A([
        `把 ${e.ctMod || "该模组"} 换成适配当前 Minecraft 的版本；文件名带 1.21.1 的通常不能用于 26.x`,
        "连带升级同作者/同系列的前置（sodium、lib 等），版本要同一个 MC 分支",
        "不要只删 classTweaker 或整个 sodium，多数情况下换新版即可",
        "更新后仍报同样错误，就逐个回退最近更新的模组确认来源",
      ]),
      notes: ["这是模组版本与游戏版本不配套，不是 Java 或内存问题"],
    };
  }

  if (e.type === "mixin_compat_java") {
    const guess = Number(e.compatLevel) >= 21 ? "Java 25" : `Java ${e.compatLevel}`;
    return {
      fault: `Mixin 兼容级别 JAVA_${e.compatLevel} 无法启用（当前 Java / ASM 太旧）`,
      evidence: `IllegalArgumentException: The requested compatibility level JAVA_${e.compatLevel} could not be set；Level is not supported by the active JRE or ASM version（当前 Java ${e.javaVersion}、ASM ${e.asmVersion}）`,
      steps: A([
        `把实例 Java 换成 ${e.javaVersion && Number(e.javaVersion.split(".")[0]) >= Number(e.compatLevel) ? "更新的版本" : guess}，至少能支持 class file ${e.compatLevel}`,
        "同时把 Fabric Loader / NeoForge 更新到最新，旧 Loader 自带的 ASM 也不认新版本",
        "不支持换 Java 的设备就退回支持当前 Java 的游戏版本",
        "不要先移除模组：报错发生在 Mixin 初始化，与模组内容无关",
      ]),
      notes: [
        `class file ${e.compatLevel} 高于当前运行的 Java ${e.javaVersion}，Mixin 无法设置转换级别`,
        "如果 Java 已经够新还报同一句，就是 Loader / ASM 太旧，先升级 Loader",
      ],
    };
  }

  if (e.type === "java_too_new") {
    const javaFor = (v) => (v >= 49 ? v - 44 : null);
    const need = javaFor(e.classMajor);
    const target = e.mixinTarget ? `Mixin 转换 ${e.mixinTarget} 失败` : "Mixin 转换失败";
    return {
      fault: `Java 版本过高（Mixin / ASM 读不懂 class file ${e.classMajor}）`,
      evidence: A([
        `${target}：Unsupported class file major version ${e.classMajor}`,
        need ? `；class file ${e.classMajor} 对应 Java ${need}，当前 Mixin 的 ASM 版本还不支持` : "",
        e.javaVersion ? `（日志里 Java 版本为 ${e.javaVersion}）` : "",
      ]).join(""),
      steps: A([
        "在启动器里把该实例的 Java 换回 17 或 21（1.20.1 常用 17，1.20.6 / 1.21 常用 21），不要用 25",
        "升级 Fabric Loader / Forge / NeoForge 到支持新 Java 的版本后可以再试，但不保证所有模组都跟得上",
        "更换完成后启动游戏；这次崩溃发生在 Mixin 转换原版类，不用改模组配置",
      ]),
      notes: [
        "不是 Java 太低，恰恰是 Java 太新：Mixin 自带的 ASM 还不认识这个版本的 class 文件",
        "先核对 Java 版本，暂时无需修改模组或配置文件",
      ],
    };
  }

  if (e.type === "class_version") {
    const javaFor = (v) => (v >= 49 ? v - 44 : null);
    const need = javaFor(e.requiredClass);
    const cur = javaFor(e.currentClass);
    return {
      fault: need ? `Java 版本过低（需要 Java ${need}）` : "Java 版本过低",
      evidence: need
        ? `游戏/模组用 Java ${need} 编译（class file ${e.requiredClass}），当前 Java ${cur || "?"} 只支持到 ${e.currentClass}`
        : `class file ${e.requiredClass} 高于当前 Java 支持的 ${e.currentClass}`,
      steps: need
        ? [
            `在 FCL 版本设置里把 Java 换成 Java ${need}`,
            `列表里没有 Java ${need} 的话，先下载/导入再启动`,
          ]
        : ["在 FCL 里切换到更高的 Java 版本"],
    };
  }

  if (e.type === "file_locked") {
    const file = e.file || "对应的配置文件";
    return {
      fault: "配置文件被占用，无法写入",
      evidence: `写入 ${file} 时失败：另一个程序正在使用此文件`,
      steps: [
        "关闭其它正在运行的游戏/启动器实例，以及同步盘、杀毒软件对该目录的占用",
        `如果仍然失败，请备份后删除 ${file}，让游戏重新生成`,
      ],
    };
  }

  if (e.type === "missing_mixinbooter") {
    return {
      fault: "缺少 MixinBooter 前置",
      evidence: "Forge 加载 coremod 时找不到 zone.rong.mixinbooter.IEarlyMixinLoader",
      steps: [
        "下载对应 1.12.2 / Forge 版本的 MixinBooter，放进 mods 文件夹",
        "删除重复的 MixinBooter 或 MixinBootstrap，只保留一个版本",
        "CleanRoom / 整合包实例要确认 MixinBooter 与当前 Forge 构建匹配，再重新启动游戏",
      ],
    };
  }

  if (e.type === "fence_object") {
    return {
      fault: "渲染同步对象创建失败（Failed to create fence object）",
      evidence: A([
        e.fenceMod ? `渲染线程在 ${e.fenceMod} 的 postRender 回调里创建 fence 时抛出 RuntimeException` : "渲染线程创建 fence 同步对象时抛出 RuntimeException",
        e.angleVulkan ? "；日志里同时出现 ANGLE Vulkan error，说明渲染后端/驱动没能建出同步对象" : "；通常是当前渲染器/驱动不支持或显存状态异常",
      ]).join(""),
      steps: [
        "在启动器里换渲染器（MobileGlues 与 Zink/系统 GL 互换），换完重启",
        "把渲染距离/画质调低，关闭光影再进世界",
        "更新启动器和渲染优化模组（如 sodium），别混用不同版本",
        "如果仍然失败，请清掉该版本的渲染缓存或换一个启动器渲染后端",
      ],
      notes: ["这是渲染后端问题，不是存档或模组数据损坏"],
    };
  }

  if (e.type === "gl_framebuffer") {
    const r = String(e.renderer || "").toLowerCase();
    const first = /krypton/.test(r)
      ? "把渲染器从 Krypton 换成 MobileGlues（MG），重启后再试"
      : "换一个渲染器后重试（Krypton / MG）";
    return {
      fault: "帧缓冲不支持（GL_FRAMEBUFFER_UNSUPPORTED）",
      evidence: e.glCaller
        ? `${e.glCaller}${e.glMod ? `（模组 ${e.glMod}）` : ""} 请求模板缓冲时，当前渲染器创建帧缓冲失败（GL_FRAMEBUFFER_UNSUPPORTED）`
        : "模组要求带模板缓冲的帧缓冲，当前渲染器不支持（GL_FRAMEBUFFER_UNSUPPORTED）",
      steps: A([
        first,
        e.glMod ? `更新 ${e.glMod} 到与当前 Minecraft 和渲染器匹配的版本` : "更新触发崩溃的模组",
        e.glMod ? `不需要 ${e.glMod} 的话，移除它` : "如果仍然崩溃，请移除最近安装的渲染类模组",
      ]),
    };
  }

  if (e.exitCode === 137 || id === "exit-code-137") {
    return {
      fault: "游戏进程被系统杀死",
      evidence: "退出码 137，通常是内存不足触发 OOM Killer",
      steps: [
        "把最大内存调低，给系统留 1～2G；-Xmx 不是越大越好",
        "移动端关闭后台应用、清理缓存，确认剩余存储充足",
        "降低渲染距离和模拟距离，再启动",
      ],
    };
  }

  if (e.exitCode === 139 || id === "exit-code-139" || id === "sigsegv-sigabrt") {
    return {
      fault: "原生崩溃 / 段错误",
      evidence: "退出码 139 或 SIGSEGV/SIGABRT",
      steps: [
        "换渲染器：Krypton → MobileGlues → Zink → LTW",
        "关闭光影，降低渲染距离到 8 区块以下",
        e.mobile
          ? "更新 FCL 和渲染器插件，并检查 Android 系统更新"
          : "更新启动器、渲染器插件和显卡驱动",
        "如果仍然崩溃，再逐个移除最近安装的模组",
      ],
    };
  }

  if (e.exitCode === 6 || id === "exit-code-6") {
    const r = String(e.renderer || "").toLowerCase();
    let first;
    if (/krypton|kw/.test(r)) first = "当前是 Krypton Wrapper（KW），换成 MobileGlues（MG）后重启：FCL 长按“启动”选择 MobileGlues";
    else if (/mobileglues|\bmg\b/.test(r)) first = "当前渲染器是 MobileGlues。关闭其所有扩展，按 SoC 调整 ANGLE 后端；如果仍然崩溃，切换至 Zink";
    else if (/zink/.test(r)) first = "当前是 Zink：换成 MG（光影和兼容性优先），或检查 Mesa/Turnip 驱动";
    else if (/holy|virgl|angle|vgpu/.test(r)) first = "当前渲染器已不推荐，换成 MG 或 KW";
    else first = "优先换渲染器：KW → MG → Zink → LTW";
    return {
      fault: "移动端退出码 6（渲染器/原生库初始化失败）",
      evidence: A([
        e.renderer ? `当前渲染器：${e.renderer}` : "退出码 6，通常没有 Java 异常栈",
        e.stage ? `；日志最后记录的阶段：${e.stage}` : "",
        e.shaderMissing ? `；同时出现 ${e.shaderMissing}` : "",
      ]).join(""),
      steps: [
        first,
        "先关闭光影和 shaderpacks；MG 用户关闭所有扩展",
        "如果关闭光影后仍出现退出码 6，请使用文件管理器打开 .minecraft/shaderpacks，把启用的光影移出该目录或删除，再重新启动游戏",
        e.flywheel
          ? "日志里出现 Flywheel（飞轮）：更新到匹配版本，如果仍然崩溃，请暂时移除它"
          : "如果仍出现退出码 6，再检查渲染类模组：Flywheel（飞轮）、Sodium、Iris、Embeddium、Oculus",
        "Exynos / 麒麟 / 紫光展锐启用 ANGLE 后端；骁龙保持禁用",
        "更新 FCL 和渲染器插件；清理渲染器缓存",
        "如果同时有 SIGSEGV，按原生崩溃页处理（换渲染器顺序相同）",
      ],
    };
  }

  // 按文章兜底
  const fallback = {
    vulkan: ["在启动器里把图形后端切到 OpenGL", "关闭光影和 Vulkan 相关模组再启动", "桌面端更新显卡驱动；手机端更新系统版本，不能单独换 GPU 驱动"],
    gpudevicelossexception: ["把图形后端切到 OpenGL 后重启", "关闭光影、降低渲染距离", "如果游戏仍然崩溃，尝试切换至 MobileGlues 或 Zink 渲染器"],
    "npe-render": [
      "从堆栈找第一个非原版帧（TRANSFORMER/<模组>@ 或 jar 名），先更新那个模组",
      "关闭光影和优化模组逐个排查，别一次删一批",
      "如果游戏仍然崩溃，请将完整堆栈提交到对应模组的 GitHub Issues 页面",
    ],
    "no-class-def-sdl-lwjgl": [
      "把 FCL 更新到最新版，不要用旧版启动 26.2 及以后版本",
      "更新后重新启动该版本，让启动器重新下载 LWJGL 和 natives",
      "如果仍然失败，请在 FCL 中删除该版本后重新安装，让启动器重新生成 libraries",
    ],
    "mod-dependency-missing": [
      "搜日志里的 requires / which is missing，按点名的前置和版本去装",
      "前置已装就核对版本区间，别只改 mods.toml",
      "不需要依赖它的模组就移除，别留着半套依赖",
    ],
    "hs-err-access-violation": [
      "看 Problematic frame 里的 dll/so 属于哪个模组，先更新或移除它",
      "检查 Java 版本与架构（32/64 位、arm64/x86_64）是否和实例一致",
      "如果游戏仍然崩溃，请附上 hs_err 日志和完整的 latest.log 反馈",
    ],
  }[id];

  if (fallback && e.mobile && (id === "vulkan" || id === "gpudevicelossexception")) {
    fallback[0] = "检查系统更新和渲染器兼容性，可换用设备支持的渲染器测试";
  }

  if (id === "stitcher-texture-too-large") {
    return {
      fault: "材质图集过大（StitcherException: Unable to fit）",
      evidence: "高分辨率材质无法拼进一张图集，游戏在加载材质时退出",
      steps: [
        "先把 resourcepacks 里的高分辨率材质包移出，只留原版材质启动",
        "能进游戏后逐个加回，找出撑爆图集的那个包",
        "把该材质包换成与当前 Minecraft 版本对应的版本，或降低分辨率",
      ],
    };
  }

  if (id === "mod-loading-failed" || /Forge \/ NeoForge/.test(String(fault.title || ""))) {
    const loader = e.loaderName || "模组加载器";
    return {
      fault: `${loader} 模组加载失败（疑似依赖 / 版本问题）`,
      evidence: "日志没有给出更具体的模组名或异常；先看同篇日志里的 Failure message 或 Caused by",
      steps: [
        "打开完整崩溃报告，搜 Failure message、Missing or unsupported、Caused by 三段",
        "按日志点名的模组先更新或移除；缺前置就补前置，别先删一大批",
        "确认所有模组对应同一个 Minecraft 版本，Forge 与 Fabric 模组不能混装",
        "仍看不出就附完整 latest.log / crash-report，不要只发最后几行",
      ],
    };
  }

  if (fallback) {
    return {
      fault: fault.title,
      evidence: summarizeEvidence(id, e.evidence) || fault.title,
      steps: fallback,
      notes: id === "no-class-def-sdl-lwjgl"
        ? ["不要手动复制 libraries 里的 LWJGL，也不要混用不同启动器的运行库"]
        : undefined,
    };
  }

  const quick = Array.isArray(fault && fault.quickSteps) ? fault.quickSteps.filter(Boolean) : [];
  if (quick.length) {
    return { fault: fault.title, evidence: summarizeEvidence(id, e.evidence) || fault.title, steps: quick.slice(0, 4) };
  }

  return {
    fault: fault.title,
    evidence: summarizeEvidence(id, e.evidence) || "日志没有提供更具体的异常信息",
    steps: [
      "查看崩溃报告中的异常栈，沿 Caused by 查找底层异常及相关模组",
      "结合异常发生前的日志，对照对应错误页排查",
      "若日志不完整，请重新导出 latest.log 和同一时间的崩溃报告",
    ],
  };
}

/** 步骤只留动作：以“不要/别”开头的提醒和“无效/没意义”类结论统一进注意事项 */
export function buildSolution(fault, entities) {
  const sol = buildSolutionRaw(fault, entities);
  if (!sol) return sol;
  const moved = [];
  const steps = (sol.steps || []).filter((step) => {
    const t = String(step || "").trim();
    if (!t) return false;
    if (/^(?:不要|别)/.test(t) || /(?:通常无效|通常也没用|没意义|不会回档)/.test(t)) {
      moved.push(t);
      return false;
    }
    return true;
  });
  if (!moved.length) return sol;
  return { ...sol, steps, notes: A([...(sol.notes || []), ...moved]) };
}
