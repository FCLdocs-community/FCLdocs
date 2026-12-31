/**
 * 日志实体抽取器（结构化现场事实）。
 * 只把日志原文转成实体字段；最终主题裁决交给 priority / evidence chain。
 */

import { extractEvidence } from "../evidence.js";
import { applyPriority, UPDATE_CHECK_NOISE_RE } from "../priority.js";
import {
  dedupeDeps,
  isNonFatalJsonWarning,
  parseMcVersionMismatch,
  parseFixAdd,
  parseFixReplace,
  parseFabricDepMismatch,
  cleanVersion,
  detectClassTransformers,
  parseModList,
  detectBrokenModClass,
  detectMissingCoremod,
  detectRequiredJava,
  versionNums,
  cmpVersion,
  modFromJar,
  parseForgeFailureMessages,
  recoverMaskedVersions,
  isHolyCrash,
} from "./shared.js";

export function extractEntities(text) {  const t = String(text || "");
  const e = {};
  const fv = t.match(/^FCL Version Code:\s*(\d+)/im);
  if (fv) e.fclVersionCode = fv[1];
  // 启动器会写成 “▷ Renderer: MobileGlues” 或 “Renderer: Krypton Wrapper”，前缀符号不能卡住
  const rm = t.match(/^[^\w\n]{0,3}Renderer:\s*([^\n]+)/im);
  if (rm) e.renderer = rm[1].trim();
  e.mobile = /\bAndroid\b|FCL Version Code|Build version:|^\s*Device:\s*\S+|^\s*设备[:：]\s*\S+/im.test(t);
  // 类转换器（TransformationService / Tweaker / INST_<X>=1）：会改写原版类，名字一律从日志里抽
  e.classTransformers = detectClassTransformers(t);
  if (e.classTransformers.length) {
    const ct = e.classTransformers[0];
    e.transformService = ct.service || "";
    e.transformMod = ct.mod || "";
    e.transformLabel = ct.name || "";
  }
  e.requiredJava = detectRequiredJava(t);
  // 光影 / 渲染优化类模组（JIT 崩溃排查、退出码 6 的排查建议）：
  // 不写死模组名，从模组列表行里挑名字像光影/渲染/优化的条目，名字和版本都用日志原文
  {
    const isRenderModName = (id) =>
      /(?:shader|shadow|iris|oculus|optifine|sodium|embeddium|rubidium|magnesium|nvidium|indium|lithium|phosphor|starlight|smooth|render|culling|entityculling|dynamic.?lights|voxy|distant|chunks|zoom|flywheel|feather|ferrite|immediatelyfast|enhancedblock|model)/i.test(id);
    const rm = new Map();
    for (const row of parseModList(t)) {
      if (!isRenderModName(row.id) && !isRenderModName(row.name)) continue;
      const key = String(row.id || row.name).toLowerCase();
      if (!key || rm.has(key)) continue;
      rm.set(key, row.version ? `${row.name || row.id} ${row.version}` : (row.name || row.id));
    }
    if (rm.size) e.renderMods = [...rm.values()].slice(0, 4);
  }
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
  else if (/net\.neoforged|neoforgeclient|--fml\.neoForgeVersion/i.test(t)) e.loaderName = "NeoForge";
  else if (/net\.minecraftforge|forgeclient|--fml\.forgeVersion|forge-1\./i.test(t)) e.loaderName = "Forge";
  else if (/neoforge-/i.test(t)) e.loaderName = "NeoForge";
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
  // 但崩溃报告若是 “Mod loading failures have occurred”，模型 JSON 只是 WARN，不能抢主因。
  const modLoadingCrash = /Mod loading failures have occurred|Mod loading error has occurred/i.test(t)
    || /ModLoadingCrashException:\s*Mod loading has failed/i.test(t);
  // 日志里已有 hs_err 原生崩溃（SIGSEGV 等）时，模型 JSON 解析失败只是资源加载阶段的错误，游戏会跳过
  const hasHsErr = /#\s*A fatal error has been detected by the Java Runtime Environment|#\s*(?:SIGSEGV|SIGILL|SIGABRT|SIGBUS)\s*\(0x|Problematic frame:\s*\n#/i.test(t);
  if (!e.type && !modLoadingCrash && !hasHsErr) {
    const modelJson = t.match(/Failed to load model\s+([^\s]+)[\s\S]{0,260}?(?:JsonParseException|JsonSyntaxException):\s*([^\n]*(?:Invalid rotation|Missing axis|Missing required field)[^\n]*)/i);
    // 多因日志里，模组加载阶段这条 WARN 常出现在真正崩溃（崩溃报告/致命异常）之前：
    // 只有崩溃报告本身就是模型解析失败时，才让 model_parse 当主因
    const crashIdx = t.indexOf("---- Minecraft Crash Report ----");
    const crashSeg = crashIdx >= 0 ? t.slice(crashIdx) : "";
    const crashFatal = crashIdx >= 0
      && /^\s*(?:Caused by:\s*)?(?:[a-z][\w$]*\.)+[A-Z][\w$]*(?:Error|Exception):/m.test(crashSeg);
    const modelInCrash = crashIdx >= 0 && /Failed to load model\s+/.test(crashSeg);
    // 崩溃报告里是 tick / 事件循环类的 NPE，与模型 JSON 是两条独立线索：
    // 此时仍应让 model_parse 保留，由优先级决定最终主题，而不是直接丢弃
    const crashTickLike = crashIdx >= 0
      && /^\s*java\.lang\.NullPointerException:/m.test(crashSeg)
      && /Description:\s*(?:Unexpected error|Ticking|Exception in server tick loop|Initializing game)/i.test(crashSeg);
    if (modelJson && (!crashFatal || modelInCrash || crashTickLike)) {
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
    const sl = t.match(/\bsession\.lock\b/i);
    if (sl) e.sessionLock = sl[0];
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

  // 0b2) 移动端模组调用 GLFW 的 X11 接口（Android 上未实现）导致初始化崩溃
  if (!e.type && /UnsupportedOperationException:\s*Not implemented/i.test(t) &&
      /GLFWNativeX11|glfwGetX11Window|glfwGetX11Display|glfwGetWaylandDisplay|GLFWNativeWayland/i.test(t)) {
    e.type = "mobile_x11_api";
    // 栈里紧跟在 GLFWNativeX11 调用后面的模组帧才是调用方（不要抓全文第一个 <clinit>）
    // 栈里紧跟 GLFWNativeX11 调用的下一帧才是调用方；跳过 org.lwjgl 和 net.minecraft（游戏本体）
    const callIdx = t.search(/org\.lwjgl\.glfw\.(?:GLFWNativeX11|GLFWNativeWayland)\.\w+/);
    const seg = callIdx >= 0 ? t.slice(callIdx, callIdx + 1500) : t.slice(0, 4000);
    let fm = null;
    for (const m of seg.matchAll(/\bat\s+(?:knot\/\/)?((?:com|net|org|io|dev|me|cn|top|xyz|moe)\.[\w.$]+)\.[\w$<>]+\s*\(/g)) {
      const cls = m[1];
      if (/^org\.lwjgl\./.test(cls)) continue;
      if (/^net\.minecraft\./.test(cls)) continue;
      fm = [m[0], cls];
      break;
    }
    if (fm) {
      e.x11Class = fm[1];
      e.x11Mod = fm[1].split(".").slice(0, 3).join(".");
    }
    const call = seg.match(/org\.lwjgl\.glfw\.(GLFWNativeX11\.\w+|GLFWNativeWayland\.\w+)/);
    if (call) e.x11Call = call[1];
    // 该调用方栈帧同一行的 [...] jar 才是它所属的 jar
    const callerLine = seg.split("\n").find((l) => fm && l.includes(fm[1])) || seg;
    const jar = callerLine.match(/\[([^\]]*?\.jar)[%\]!:;\s]/);
    // 调用方栈帧不带 jar 时，在同一异常栈里找带同名包前缀的帧的 jar
    if (!jar && e.x11Mod) {
      const pfx = e.x11Mod.split(".").slice(0, 3).join("\\.");
      const near = t.slice(Math.max(0, callIdx - 3000), callIdx + 3000);
      const f2 = near.match(new RegExp(`[^\\n]*${pfx}[^\\n]*\\[([^\\]]*?\\.jar)[%\\]!:;\\s]`));
      if (f2) {
        let n2 = f2[1].split(/[\\/]/).pop();
        try { n2 = decodeURIComponent(n2); } catch { /* 保留原样 */ }
        e.x11Jar = n2;
      }
    }
    // 日志里能直接找到 "Found mod file ..." 指向的 jar 时优先用它（按包名末段匹配）
    if (!e.x11Jar && e.x11Class) {
      const last = e.x11Class.split(".").filter((x) => x.length >= 3).pop();
      if (last) {
        const f = t.match(new RegExp(`Found mod file\\s+"?([^"\\n]*?${last}[^"\\n]*?\\.jar)"?`, "i"));
        if (f) e.x11Jar = f[1].trim().split(/[\\/]/).pop();
      }
    }
    if (jar && !e.x11Jar) {
      let name = jar[1].split(/[\\/]/).pop();
      try { name = decodeURIComponent(name); } catch { /* 保留原样 */ }
      // 栈帧里的 jar 名是 URL 编码的，优先用日志里 Found mod file 的原文写法
      const plain = t.match(new RegExp(`Found mod file\\s+(\\S*?${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")})`));
      e.x11Jar = plain ? plain[1] : name;
    }
    // Fabric 精简栈帧不带 jar：用包名末段去 Mods 列表（jar | modid | ver | LOADER）里找对应 jar
    if (!e.x11Jar && e.x11Class) {
      const segs = e.x11Class.split(".");
      for (let i = segs.length - 1; i >= 0 && !e.x11Jar; i--) {
        const key = segs[i].toLowerCase();
        if (key.length < 3) continue;
        const row = t.match(new RegExp(`(?:^|\\n)\\s*([^\\n|]*?)\\s*\\|\\s*${key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*\\|`, "i"));
        if (row) e.x11Jar = row[1].trim().split(/[\\/]/).pop();
      }
    }
  }

  // 0c) OSHI 系统信息库初始化失败（不要误判成移动端 JNA）
  // 但如果真正的崩溃报告是“Loading JNA + dlopen libc.so.6 not found”，OSHI 的 setutxent 只是 WARN，不算主因
  const jnaCrash = /Description:\s*Loading JNA[\s\S]{0,600}?dlopen failed: library "libc\.so\.6" not found/i.test(t)
    || /Description:\s*Loading JNA/i.test(t) && /UnsatisfiedLinkError[^\n]*libc\.so\.6[^\n]*not found/i.test(t);
  const pipelineCrash = /Failed to find or load pipeline\s+[\w:./-]+/i.test(t);
  const vulkanDeviceFail = /VK_ERROR_INITIALIZATION_FAILED[\s\S]{0,120}?Failed to get number of physical devices|Failed to get number of physical devices/i.test(t);
  if (!e.type && !jnaCrash && !pipelineCrash && !vulkanDeviceFail && /oshi\.software\.os\.linux\.LinuxOperatingSystemFFM|OshiLibcFunctionsStub|Symbol not found:\s*setutxent/i.test(t)) {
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

  // 0d2) Fabric 的入口点语言适配器缺失：Could not find adapter '<adapter>' (mod <id>!)
  //     Fabric 的入口点用 adapter（kotlin / java / scala …）来解析，实例里没装对应语言适配器时
  //     加载器在 setupMods 阶段直接抛异常。这里只抽取事实，具体怎么修看 adapter 类型。
  if (!e.type) {
    const fa = t.match(/Could not find adapter\s+'([\w.-]+)'\s*\(mod\s+([\w.-]+)!?\)/i);
    if (fa) {
      e.type = "fabric_adapter_missing";
      e.adapterName = fa[1];
      e.modId = fa[2];
      // “Failed to setup mod Zoomify (C:\...\zoomify-2.17.0+mc26.2-universal.jar)”
      const fsLine = t.match(/Failed to setup mod\s+([^\n]*?)\s+\(/i);
      if (fsLine) {
        const inner = fsLine[1].trim();
        if (inner) e.modName = inner;
        const jm = t.match(/Failed to setup mod[^\n]*?([^\\/\s()]+\.jar)/i);
        if (jm) e.modJar = jm[1];
      }
      // 只有 kotlin 适配器有专属错误页；其他语言适配器沿用通用入口点页面
      if (/^kotlin$/i.test(e.adapterName)) e.suspectPage = "kotlin-adapter-missing";
      else e.suspectPage = "fabric-entrypoint";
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
      const cx = t.slice(Math.max(0, cf.index - 500), cf.index + 6000).match(/ParsingException:\s*([^\r\n]+)/i);
      if (cx) e.configError = cx[1].split(/\s+at\s+/)[0].replace(/^[ \t]+|[ \t]+$/g, "");
    }
  }
  // 模组依赖缺失/版本不满足时，日志里同时出现的资源 JSON 损坏只是副产物
  const depFatal = /Missing or unsupported mandatory dependencies|Mod ID: '[\w.-]+', Requested by: '[\w.-]+', Expected range:/i.test(t);
  const packMetadata = t.match(/Couldn't load ([^\r\n]+?) pack metadata:\s*([^\r\n]*(?:MalformedJsonException|JsonSyntaxException)[^\r\n]*)/i);
  const packWarningBeforeCrash = !!packMetadata &&
    /Game crashed|Crash report saved to|---- Minecraft Crash Report ----/i.test(t) &&
    !/Caused by:\s*[^\r\n]*(?:MalformedJsonException|JsonSyntaxException)/i.test(t);
  // 贴图集放不下（TextureStitcherCannotFitException: Unable to fit）是致命错误，资源包元数据 JSON 报错只是附带
  const stitcherFatal = /(?:StitcherException|TextureStitcherCannotFitException):\s*Unable to fit/i.test(t);
  if (!e.type && !depFatal && !packWarningBeforeCrash && !stitcherFatal && /MalformedJsonException/i.test(t) && !/ParseMetadataException/i.test(t) && !/requires[\s\S]{0,80}?or above/i.test(t)) {
    // 明确的着色器链接失败是致命主因；前面的资源数据 JSON 只是在资源重载线程跳过单个文件。
    const shaderLink = t.match(/Link error:\s*(L\d+\s+Shader languages do not match\.?|(?:Error:\s*)?shader version mismatch\.?)/i);
    if (shaderLink) {
      e.type = "shader";
      e.shaderLink = shaderLink[1].trim();
    }
    // 崩溃报告里的存档会话锁优先；前面 WARN 级别的动画/数据包 JSON 不是本次崩溃
    const crashAt = t.search(/---- Minecraft Crash Report ----/);
    const crashTail = crashAt >= 0 ? t.slice(crashAt) : "";
    const crashOwns = crashTail && /Lock is no longer valid|Failed to check session lock/i.test(crashTail);
    // 语言文件 / 模型 JSON 里的损坏只会让该文件被跳过，不影响启动
    const mjHits = Array.from(t.matchAll(/^[^\n]*MalformedJsonException[^\n]*$/gm));
    const benignJson = (s, index) => ((/^\s+at\s/.test(s) || /Generated(?:Client)?ResourcePack|Skipped language file|Ignoring invalid|Failed to load model|Failed to load (?:blockstate|item model)|Failed to (?:parse|load) (?:entity custom name|block ?entity data)|Expected \w[\w:.-]* to be|was an array|using (?:the )?defaults?/i.test(s)
      // 资源包/数据包里的单个文件读不出来（动画 / 声音提示 / 配方 / 进度）只会跳过该文件
      || /Failed to load (?:sound cues|animation)|\.animation\.json|geckolib\/animations|Couldn't parse data file|Skipped .*animation|\[NoN Animation\]|\[NoN setup\]|afw_animdefs|non_entity_profiles|\[STDERR\][^\n]*JsonSyntaxException|\[STDERR\][^\n]*MalformedJson/i.test(s)) && !/resource pack/i.test(s)) || isNonFatalJsonWarning(t, index);
    const allBenign = mjHits.length > 0 && mjHits.every((m) => benignJson(m[0], m.index));
    if (!e.type && !crashOwns && !allBenign) {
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
    const benign = (s, index) => ((/^\s+at\s/.test(s) || /Generated(?:Client)?ResourcePack|Skipped language file|Ignoring invalid|Failed to load model|Failed to load (?:blockstate|item model)|Failed to (?:parse|load) (?:entity custom name|block ?entity data)|Expected \w[\w:.-]* to be|was an array|was a (?:string|number|boolean)|using (?:the )?defaults?/i.test(s)
      // 资源包/数据包里的单个文件读不出来（动画 / 声音提示 / 配方 / 进度）只会跳过该文件
      || /Failed to load (?:sound cues|animation)|\.animation\.json|geckolib\/animations|Couldn't parse data file|Skipped .*animation|\[NoN Animation\]|\[NoN setup\]|afw_animdefs|non_entity_profiles|\[STDERR\][^\n]*JsonSyntaxException|\[STDERR\][^\n]*MalformedJson/i.test(s)) && !/resource pack/i.test(s)) || isNonFatalJsonWarning(t, index);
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
    // 这个模组在 mod 表里对应的 jar 名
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

  // 0f) 模组文件夹里放了加载不了的 jar：不是合法模组文件 / 加载器不对（Fabric jar 放进 Forge 等）。
  // 这类“假 jar”会让对应的前置显示成 [MISSING]，所以要先于缺前置判断。
  if (!e.type) {
    const badJars = [];
    const pushBad = (jar, kind, reason) => {
      const name = String(jar || "").trim().replace(/^mods[\\/]/i, "");
      if (!name || !/\.jar$/i.test(name)) return;
      if (badJars.some((b) => b.jar === name)) return;
      badJars.push({ jar: name, kind, reason });
    };
    for (const x of t.matchAll(/InvalidModFileException:\s*Missing ModLoader in file\s*\(([^)]+\.jar)\)/gi)) {
      pushBad(x[1], "invalid", x[0].split("\n")[0].slice(0, 200));
    }
    for (const x of t.matchAll(/File\s+(mods[\\/][^\n]+?\.jar)\s+is not a valid mod file/gi)) {
      pushBad(x[1], "invalid", x[0].slice(0, 200));
    }
    for (const x of t.matchAll(/File\s+(mods[\\/][^\n]+?\.jar)\s+is a\s+(Fabric|Forge|NeoForge)\s+mod and cannot be loaded/gi)) {
      pushBad(x[1], "wrongLoader", x[0].slice(0, 200));
      if (badJars.length) {
        const last = badJars[badJars.length - 1];
        if (last.jar === String(x[1]).replace(/^mods[\\/]/i, "")) last.actualLoader = x[2];
      }
    }
    // “is not a valid mod file” 也可能是别的 jar 名写法（无 mods\ 前缀）
    for (const x of t.matchAll(/Failure message:\s*File\s+([^\s]+?\.jar)\s+is not a valid mod file/gi)) {
      pushBad(x[1], "invalid", x[0].slice(0, 200));
    }
    if (badJars.length) {
      e.type = "bad_mod_file";
      e.badJars = badJars;
      const mode = /Loading Minecraft[^\n]*with\s+(NeoForge|Forge|Fabric)/i.test(t)
        ? t.match(/Loading Minecraft[^\n]*with\s+(NeoForge|Forge|Fabric)/i)[1]
        : "";
      if (mode) e.loaderName = mode.replace(/ Fabric$/i, "Fabric");
    }
  }

  // 1) 缺失前置： - mod 'Trender' (trender) 1.0.17 requires any version of fabric-api, which is missing!
  let m = t.match(/mod '(.+?)'\s*\(([\w.-]+)\)[^\n]{0,140}?requires\s+([^\n]{0,80}?)\bof\s+([\w.-]+),?\s+which is missing/i);
  if (m) {
    e.type = "missing_dep";
    e.modName = m[1]; e.modId = m[2];
    e.depRange = m[3].trim(); e.depId = m[4];
  }

  // 1a) Quilt Loader 的缺失前置报告（格式与 Fabric 不同，且要求方可能只写 “N mods”）：
  //     “5 mods requires any version of lootintegrations, which is missing!”
  //     “Towns and Towers requires version [0.18.5, ∞) of fabricloader, which is missing!”
  //     “The Twilight Forest requires version [0.20.1, ∞) of fabricloader, but only wrong versions are present:”
  //     下面紧跟 “- <mods>/xxx.jar” 或 “- version X provided by Y from ...” 列表；
  //     同段里还可能列出 quilt_resource_loader / fabric-resource-loader-v0 的求解失败。
  if (!e.type) {
    const reqs = [];
    const qre = /([^\n]*?)\s+requires\s+(any version|version\s+[^\n]{0,80}?)\s+of\s+([\w.-]+),?\s+(which is missing|but only wrong versions are present:?)/gi;
    let qx;
    while ((qx = qre.exec(t)) !== null) {
      const who = qx[1].trim().replace(/^[-–—]\s*/, "");
      const cnt = who.match(/^(\d+)\s+mods?$/i);
      const dep = {
        name: cnt ? `${cnt[1]} 个模组` : who,
        id: qx[3],
        range: qx[2].replace(/^any version$/i, "任意版本").replace(/^version\s+/i, "").trim(),
      };
      if (/wrong versions/i.test(qx[4])) {
        const after = t.slice(qx.index + qx[0].length, qx.index + qx[0].length + 800);
        const block = after.split(/\n\s*\n/)[0] || after;
        const wrong = [];
        for (const wm of block.matchAll(/-\s*version\s+([\w.+-]+)\s+provided by\s+([^\n]+?)(?:\s+from\s+[^\n]+)?\s*$/gim)) {
          wrong.push({ version: wm[1].trim(), provider: wm[2].trim() });
        }
        dep.wrong = wrong.length ? wrong : [{ version: "", provider: "" }];
      }
      reqs.push(dep);
    }
    if (reqs.length) {
      const deps = dedupeDeps(reqs);
      e.type = "missing_dep";
      e.deps = deps;
      e.depId = deps[0].id;
      e.depRange = deps[0].range;
      e.modName = deps[0].name;
      e.modId = "";
      const qn = t.match(/Quilt Loader Version:\s*([\w.+-]+)/i);
      if (qn) e.quiltLoaderVersion = qn[1];
      const ql = t.match(/Loading Minecraft\s+([\w.+-]+)\s+with\s+Quilt Loader\s+([\w.+-]+)/i);
      if (ql) e.quiltMcVersion = ql[1];
      // Quilt 的求解失败里经常点名 resource loader 模块没有可用版本
      const qs = t.match(/Dependency for [^\n]*on (quilt_resource_loader|fabric-resource-loader-v0|quilt_loader) versions/i);
      if (qs) e.quiltMissingModule = qs[1];
      // FCL 日志顶部的 Mods 表：jar | id | version | 类型（NEO_FORGED/FORGE/QUILT…）。
      // Quilt Loader 启动 NeoForge/Forge 整合包时只认得 QUILT 模组，会把其余模组全当成未安装。
      if (ql) {
        const tableRows = [];
        for (const row of t.matchAll(/^([^\n|]+?)\s*\|\s*([\w.-]+)\s*\|\s*([^|\n]*?)\s*\|\s*(NEO_FORGED|FORGE|QUILT|FABRIC)\s*$/gm)) {
          tableRows.push({ jar: row[1].trim(), id: row[2].trim().toLowerCase(), version: row[3].trim(), type: row[4] });
        }
        const forgeRows = tableRows.filter((r) => r.type === "NEO_FORGED" || r.type === "FORGE");
        const quiltRows = tableRows.filter((r) => r.type === "QUILT" || r.type === "FABRIC");
        if (forgeRows.length >= 3 && forgeRows.length > quiltRows.length * 3) {
          const neoCount = tableRows.filter((r) => r.type === "NEO_FORGED").length;
          const forgeCount = tableRows.filter((r) => r.type === "FORGE").length;
          const present = deps
            .map((d) => d.id.toLowerCase())
            .filter((id) => forgeRows.some((r) => r.id === id));
          e.quiltWrongLoader = {
            loader: neoCount > forgeCount ? "NeoForge" : "Forge",
            neoCount,
            forgeCount,
            quiltCount: quiltRows.length,
            present: [...new Set(present)],
          };
        }
      }
    }
  }

  // 1b) 中文缺前置：安装 cobblemon，1.8.4+1.21.1 版本。
  if (!e.type) {
    m = t.match(/安装\s+([\w.-]+)[，,]\s*([\d][\w.+-]*)\s*版本/);
    if (m) {
      e.type = "missing_dep";
      e.depId = m[1];
      e.depRange = m[2];
      // Fabric 的 Fix 列表里还可能有“将 Java 替换为 25 及以上”“将 X 替换为兼容 minecraft 26.3”，一并记下来
      e.mcMismatch = parseMcVersionMismatch(t);
      // 同一份日志的“更多信息”段里通常写了是谁要它，把要求方也带上（之前只留 Fix 一行，证据太薄）
      const reqRe = /模组 '(.+?)' \(([\w.-]+)\)[^\n]{0,120}?需要 ([\w.-]+) 的 ([^\n，。]{1,40}?)，但没有安装它/g;
      const reqs = [];
      let rq;
      while ((rq = reqRe.exec(t)) !== null) reqs.push({ name: rq[1], modId: rq[2], id: rq[3], range: rq[4].trim() });
      if (reqs.length) {
        e.deps = dedupeDeps(reqs);
        e.modName = e.deps[0].name;
        e.modId = e.deps[0].modId;
      }
      const fixParts = parseFixAdd(t);
      if (fixParts.length) e.fixAdd = fixParts;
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
      const fixParts = parseFixAdd(t);
      if (fixParts.length) e.fixAdd = fixParts;
      e.modName = e.deps[0].name;
      e.modId = e.deps[0].modId;
      e.depId = e.deps[0].id;
      e.depRange = e.deps[0].range;
      e.mcMismatch = parseMcVersionMismatch(t);
      // 同一份 Fix 里还可能要求替换相关模组（如 Sodium 与 Iris 不兼容要换版本）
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
      e.mcMismatch = parseMcVersionMismatch(t);
    }
  }
  if (e.type === "missing_dep") {
    const fr = parseFixReplace(t);
    if (fr.length && !e.fixReplace) e.fixReplace = fr;
    const dw = parseFabricDepMismatch(t);
    if (dw.length) e.depWrong = dw;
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
      const isForgeModBlock = /-- MOD [\w.-]+ --/.test(t) && !/-- Mod loading issue for:/.test(t);
      const singleForgeModTarget = fmRows.length === 1 && isForgeModBlock
        && !/^(?:minecraft|forge|neoforge)$/i.test(fmRows[0].dep);
      const multiOldOnly = installed.length >= 2 && installed.length === fmRows.length;
      if (singleForgeModTarget || multiOldOnly) e.type = "missing_dep";
      else e.type = installed.length && !exactMiss.length ? "version_mismatch" : "missing_dep";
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
      // 崩溃报告里 “Failure message: Mod X requires Y ...” 原文，证据里直接引用
      const fmRaw = t.match(/Failure message:\s*Mod\s+[\w.-]+\s+(?:requires|only supports)\s+[\w.-]+[^\n]*/);
      if (fmRaw) e.fmRaw = fmRaw[0].trim().slice(0, 220);
    }
  }

  // 2) 版本范围不满足 / 缺前置：Mod ID / Requested by / Expected range / Actual version
  if (!e.type || e.type === "bad_mod_file") {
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
    if (firstReal && e.type !== "bad_mod_file") {
      e.type = "version_mismatch";
      e.target = firstReal.id;
      e.modId = firstReal.modId;
      e.expected = firstReal.range;
      e.actual = firstReal.actual;
      // 同一份“Missing or unsupported mandatory dependencies”里可能既有版本不对、
      // 也有根本没装的依赖：全都记下来，别只报第一个
      if (all.length > 1) {
        e.depIssues = dedupeDeps(all.map((x) => {
          let actual = x.actual;
          // “Actual version: '**.**.**.**'” 被脱敏时，用同一份日志里 “Currently, X is 1.2.3” 的真实版本补回来
          if (!x.missing && /\*/.test(actual)) {
            const id = x.id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
            const cy = t.match(new RegExp(`Currently,\\s*§?[\\w]*§?\\s*${id}§?[\\w]*§?[^\\n]{0,10}?is[^\\d\\n]{0,12}(\\d[\\w.+-]*)`, "i"));
            if (cy) actual = cy[1].replace(/[.,;]+$/, "");
          }
          return { id: x.id, modId: x.modId, range: x.range, actual, missing: x.missing };
        }));
      }
      recoverMaskedVersions(e, t);
      const broken = detectBrokenModClass(t);
      if (broken) e.brokenMod = broken;
    } else if (all.length && e.type === "bad_mod_file") {
      // 坏 jar 导致前置显示 [MISSING]：依赖信息作为“连带结果”一并列出
      e.deps = dedupeDeps(all.map((x) => ({ id: x.id, modId: x.modId, range: x.range })));
    } else if (all.length) {
      e.type = "missing_dep";
      e.deps = dedupeDeps(all.map((x) => ({ id: x.id, modId: x.modId, range: x.range })));
      e.modName = e.deps[0].modId;
      e.modId = e.deps[0].modId;
      e.depId = e.deps[0].id;
      e.depRange = e.deps[0].range;
      const broken2 = detectBrokenModClass(t);
      if (broken2) e.brokenMod = broken2;
      // 缺的是“本体/加载器”本身（minecraft、neoforge、forge、fabricloader），说明实例装的是别的版本：
      // 常见于 NeoForge 实例里塞了 Fabric 版模组（Sinytra Connector），它按 Fabric 的依赖表去查，
      // 本体和加载器的依赖自然全是 [MISSING]——这不是“缺前置”，装本体也没用。
      const loaderIds = /^(?:minecraft|neoforge|forge|fabricloader|fabric_loader|javafml|lowcodefml)$/i;
      const loaderDeps = e.deps.filter((d) => loaderIds.test(d.id));
      if (loaderDeps.length) {
        e.depLoaderMissing = {
          ids: [...new Set(loaderDeps.map((d) => d.id))],
          count: loaderDeps.length,
          total: e.deps.length,
          mods: [...new Set(loaderDeps.map((d) => d.modId))].slice(0, 6),
        };
        // 真正由 Fabric 版模组触发的证据：日志里同时出现 Fabric 模组 jar、Fabric 加载器解析器或 Sinytra Connector
        const fabJars = Array.from(t.matchAll(/Found mod file\s+"?([\w.+-]*(?:fabric|quilt)[\w.+-]*)\.jar/gi)).map((x) => x[1]);
        e.depLoaderIsFabric = fabJars.length > 0
          || /Sinytra Connector/i.test(t)
          || /\[FabricLoader\/\w+\]/.test(t)
          || /org\.sinytra\.connector/i.test(t);
        const conn = t.match(/Sinytra Connector\s+([\w.+-]+)/i) || t.match(/org\.sinytra\.connector-([\w.+-]+?)(?:-mod)?\.jar/i);
        if (conn) e.connectorVersion = conn[1];
        // 连游戏本体类都找不到：minecraft 报 [MISSING] 的同时日志里出现 net.minecraft.* 的
        // NoClassDefFoundError/ClassNotFoundException，说明客户端 jar 根本没进 classpath，
        // 不是“缺前置”，也不是 Fabric/NeoForge 模组混装。
        const mcDep = loaderDeps.some((d) => /^minecraft$/i.test(d.id));
        const mcClassMissing = t.match(/NoClassDefFoundError:\s*(?:java\.lang\.)?((?:net[./]minecraft[./])[\w./$]+)/)
          || t.match(/ClassNotFoundException:\s*(?:java\.lang\.)?((?:net[./]minecraft[./])[\w./$]+)/);
        if (mcDep && mcClassMissing) {
          e.depGameJarMissing = {
            className: mcClassMissing[1].replace(/[/]/g, "."),
            count: loaderDeps.filter((d) => /^minecraft$/i.test(d.id)).length,
            total: e.deps.length,
          };
        }
      }
    }
  }

  // 3) 依赖版本过低 / 不满足
  if (!e.type) {
    const em = t.match(/Mod '([^']+)'\s*\(([\w.-]+)\)\s+([\w.+-]+)\s+requires\s+version\s+([^\s]+)\s+or later\s+of\s+(?:mod\s+)?'([^']+)'\s*\(([\w.-]+)\)(?:[^\n]{0,80}?(?:present|is present)[^\d\n]{0,20}([\w.+-]+))?/i);
    if (em) {
      const want = em[4];
      const depId = em[6];
      const depName = em[5];
      const actual = em[7] || "";
      if (/^(?:fabricloader|fabric_loader|fabric-loader)$/i.test(depId) || /^fabric loader$/i.test(depName)) {
        const req = {
          name: em[1],
          id: em[2],
          version: em[3],
          target: depName,
          targetId: depId,
          range: `[${want},)`,
          actual,
        };
        e.type = "loader_too_old";
        e.reqs = [req];
        e.loaderReqs = [req];
        e.loaderVersion = actual;
        e.loaderRange = req.range;
      } else {
        e.type = "dep_version";
        e.modName = em[1];
        e.modId = em[2];
        e.depRange = want;
        e.depId = depName;
      }
    } else {
      m = t.match(/mod '(.+?)'\s*\(([\w.-]+)\)[^\n]{0,140}?requires\s+version\s+([^\s]+)\s+or later\s+of\s+(?:mod\s+)?'([^']+)'\s*\(([\w.-]+)\)/i);
      if (m) {
        e.type = "dep_version";
        e.modName = m[1]; e.modId = m[2]; e.depRange = m[3]; e.depId = m[4];
      }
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
    const dm = Array.from(t.matchAll(/Mod ID:\s*'([\w.-]+)'\s*from mod files:\s*([^\r\n]+)/gi));
    if (dm.length) {
      e.dupMods = dm.slice(0, 5).map((m) => ({
        id: m[1],
        files: m[2].split(/\s*,\s*/).map((x) => x.trim()).filter(Boolean).slice(0, 5),
      }));
      const fileCount = (t.match(/Found mod file\s/g) || []).length;
      const crossProject = e.dupMods.some((d) => {
        const stems = d.files.map((f) => f.replace(/\.jar$/i, "").replace(/[-_+].*$/, "").toLowerCase());
        return new Set(stems).size > 1;
      });
      e.type = crossProject && fileCount >= 40 ? "mismatched_mods" : "duplicate_mods";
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
    const fpnf = t.match(/(?:java\.io\.)?FileNotFoundException:\s*([^\r\n]+?)\s*\(Permission denied\)/i);
    const ad =
      t.match(/(?:java\.io\.)?IOException:\s*Cannot run program\s+"([^"]+)":\s*(error=\d+),\s*([^\n]+)/i) ||
      t.match(/(?:java\.io\.)?IOException:\s*(error=\d+),\s*([^\n]+)/i) ||
      t.match(/(?:android\.system\.)?ErrnoException:\s*(\w+)\s*\(([^)]+)\)/i) ||
      t.match(/(?:java\.nio\.file\.)?AccessDeniedException:\s*([^\n]+)/i) ||
      fpnf;
    const optionalSysfsRead = ad && /AccessDeniedException:\s*\/sys\/devices\/system\/cpu\//i.test(ad[0])
      && /Failed retrieving info for group processor|Failed to get system info for processor/i.test(t.slice(Math.max(0, ad.index - 500), ad.index + ad[0].length));
    // 检查型启动拦截（如 itlt 的 requirement 检查）会先在后台线程尝试拉起提示窗口，失败时打一条
    // IOException / Permission denied；真正导致退出的是后面的 “requirement isn't met”，不能把这条噪声当主因
    const requirementBlocked = /Can'?t launch the game as a requirement isn'?t met|The unmet requirement is:/i.test(t);
    const zipClose = t.match(/(?:java\.io\.)?IOException:\s*close failed:\s*(EIO|EACCES|ENOSPC|EROFS)\s*\(([^)]+)\)/i);
    if (zipClose) {
      e.type = "access_disk";
      e.accessZipClose = true;
      e.accessErr = `close failed: ${zipClose[1].toUpperCase()} (${zipClose[2]})`;
    } else if (ad && !optionalSysfsRead && !requirementBlocked && (/permission denied|no space left|read-only file system|enospc/i.test(ad[0]) || /AccessDeniedException/i.test(ad[0]))) {
      e.type = "access_disk";
      e.accessPath = ad[1] && /[\\/]/.test(ad[1]) ? ad[1] : "";
      const tickStack = /at\s+net\.minecraft\.client\.Minecraft\.(?:handler\$\w+\$onPreTick|m_91383_|m_91374_)\(/i.test(t);
      if (tickStack) e.accessStage = "tick";
      e.accessErr = fpnf && ad === fpnf
        ? `FileNotFoundException: ${ad[1].trim()} (Permission denied)`.slice(0, 300)
        : /AccessDeniedException/i.test(ad[0])
          ? `AccessDeniedException: ${ad[1].trim()}`.slice(0, 200)
          : (ad[2] && /error=/.test(ad[2]) ? `${ad[2]}, ` : "") + String(ad[3] || ad[2] || "").trim();
      if (fpnf && ad === fpnf) {
        const failedPath = ad[1].trim();
        e.accessModJar = /[\\/]/.test(failedPath) ? failedPath.split(/[\\/]/).pop() : "";
        if (/Mod discovery failed|Error analyzing|Incompatible mods found/i.test(t)) e.accessDiscovery = true;
      }
      const cr = t.match(/Unable to save releases to cache/i);
      if (cr) e.accessBy = "Cleanroom 重启动器写 releases 缓存";
      if (/ExitTrappedException/.test(t)) e.sawExitTrapped = true;
    }
  }

  // 启动前要求检查拦截（itlt / “Is That The Launcher” 这类模组会检查整合包要求，不满足就拒绝启动）
  // 通用写法：Can't launch the game as a requirement isn't met. / The unmet requirement is: "XXX"
  if (!e.type) {
    const req = t.match(/Can'?t launch the game as a requirement isn'?t met[\s\S]{0,400}?The unmet requirement is:\s*"([^"]+)"/i)
      || t.match(/The unmet requirement is:\s*"([^"]+)"/i);
    if (req) {
      e.type = "launch_requirement";
      e.reqName = req[1];
      const tt = t.match(/messageTitle:\s*([^\n]+)/);
      if (tt) e.reqTitle = tt[1].trim();
      const tb = t.match(/messageBody:\s*([^\n]+)/);
      if (tb) e.reqBody = tb[1].trim();
      const dl = t.match(/detectedLauncher:\s*(\S+)/);
      if (dl) e.reqLauncher = dl[1];
      const gu = t.match(/guideURL:\s*(\S+)/);
      if (gu) {
        const rr = gu[1].match(/reason=([\w-]+)/);
        if (rr) e.reqReason = rr[1];
        e.reqGuide = gu[1];
      }
      // 需求文本里的 GB 数（“requires at least 4GB but you appear to be allocating 2.3GB”）
      const gb = (e.reqBody || "").match(/at least\s*([\d.]+)\s*G[Bb]/i);
      if (gb) e.reqNeedGB = Number(gb[1]);
      const hb = (e.reqBody || "").match(/allocating\s*([\d.]+)\s*G[Bb]/i);
      if (hb) e.reqHaveGB = Number(hb[1]);
      const mx = t.match(/-Xmx(\d+)([MG])/i);
      if (mx && !e.xmxMB) e.xmxMB = mx[2].toUpperCase() === "G" ? Number(mx[1]) * 1024 : Number(mx[1]);
    }
  }

  // 磁盘写满（英文 No space left on device / 中文 "磁盘空间不足"）：常见于保存区块时
  if (!e.type && /(?:IOException|FileSystemException)[^\n]*(?:No space left on device|磁盘空间不足|空间不足|没有足够的磁盘空间)|ENOSPC|enospc|There is not enough space on the disk/i.test(t)) {
    e.type = "disk_full";
    const sp = t.match(/(Caused by:\s*)?(java\.io\.IOException:\s*[^\n]*(?:No space left on device|磁盘空间不足|空间不足)[^\n]*)/i);
    if (sp) e.accessErr = sp[2].trim().slice(0, 180);
    const wf = t.match(/(?:IOException|FileSystemException)[^\n]*(?:No space left on device|磁盘空间不足|空间不足)[\s\S]{0,1500}?at\s+(?:TRANSFORMER\/[\w.@+-]+\/)?((?:com|net|org|io)\.(?!minecraft)[\w.$]+)\.[\w$]+\s*\(/);
    if (wf) e.diskWriter = wf[1];
    const tw = t.match(/(?:Exception in thread|\[ERROR\])[^\n]*(?:save|write|storing|chunk|region)[^\n]*/i);
    if (tw) e.diskStage = tw[0].trim().slice(0, 120);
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
  m = t.match(/openjdk exited with code\s*:\s*(0x[0-9a-f]+|-?\d+)|exited with code\s*:?\s*(0x[0-9a-f]+|-?\d+)|exit with (0x[0-9a-f]+|\d+)|exit (?:code|status)\s*:?\s*(0x[0-9a-f]+|-?\d+)/i);
  if (m) {
    e.exitCodeRaw = m[1] || m[2] || m[3] || m[4];
    if (/^\d/.test(e.exitCodeRaw)) e.exitCode = Number(e.exitCodeRaw);
    const stageRe = /NeoForge mod loading[^\n]*|Loading Minecraft[^\n]*|Building game content classloader|Compatibility level set to [^\n]+|Initializing MixinExtras[^\n]*/g;
    let sm;
    let lastStage = "";
    let lastIdx = -1;
    while ((sm = stageRe.exec(t)) !== null) { lastStage = sm[0]; lastIdx = sm.index; }
    // 末尾几行有更明确的阶段（如 mod 自己的启动日志）时用它，别用几行之前的老阶段
    const tailLines = t.split(/\r?\n/).map((x) => x.trim()).filter((x) => x && !/^=+$/.test(x) && !/^(?:#\s*)?(?:Process exited|OpenJDK exited)/i.test(x));
    const tailLast = tailLines[tailLines.length - 1] || "";
    const tailCut = tailLast.lastIndexOf("]: ");
    const tailStage = (tailCut >= 0 ? tailLast.slice(tailCut + 3) : tailLast).trim();
    if (tailStage && tailStage.length >= 8 && !/^[\d:.]*$/.test(tailStage) && (lastIdx < 0 || lastIdx < t.length - tailStage.length - 200)) {
      e.stage = tailStage.slice(0, 140);
    } else if (lastStage) {
      e.stage = lastStage.trim().slice(0, 140);
    }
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
    if (e.totalMB && e.xmxMB && e.xmxMB > e.totalMB * 0.6) e.oomOverAlloc = true;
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
      t.match(/Registry (?:Object|entry) not present:\s*([\w.:-]+)/i) ||
      t.match(/Trying to access unbound value:\s*ResourceKey\[[^\]]*?\/\s*([\w.:-]+)\]/i) ||
      t.match(/ResourceKey\[[^\]]*?\/\s*([\w.:-]+)\]\s*is not registered yet/i) ||
      t.match(/Missing registry:\s*ResourceKey\[[^\]]*?\/\s*([\w.:-]+)\]/i) ||
      // Registry.get 找不到 key 时抛的 IllegalStateException（模组引用了注册表里不存在的条目）：
      // 原文形如 Missing key in ResourceKey[minecraft:root / minecraft:banner_pattern]: ResourceKey[minecraft:banner_pattern / hundred_years_war:english_sail_cross]
      // 真正缺失的是冒号后面的那个 ResourceKey（最内层），不是注册表名
      t.match(/Missing key in ResourceKey\[[^\]]*?\/\s*[\w.:-]+\]\s*:\s*ResourceKey\[[^\]]*?\/\s*([\w.:-]+)\]/i) ||
      t.match(/Missing key in ResourceKey\[[^\]]*?\/\s*[\w.:-]+\]\s*:\s*([\w.:-]+)/i) ||
      t.match(/Missing key in ResourceKey\[[^\]]*?\/\s*([\w.:-]+)\]/i);
    if (ro) {
      e.type = "registry_object_missing";
      e.regObject = ro[1];
      // 崩溃阶段：初始化/注册期取不到 = 模组版本不配套；游戏内事件里取不到 = 当前数据包里没有这个条目
      {
        const dm = t.match(/^Description:\s*([^\n]+)/im);
        const desc = dm ? dm[1].trim() : "";
        e.regCrashDesc = desc;
        e.regInGame = !!desc && !/Initializing game|Loading Minecraft|mod loading|Mod loading|Render thread|startup/i.test(desc);
      }
      for (const line of t.split("\n")) {
        if (!/^\s+at\s/.test(line)) continue;
        // 兼容 ModLauncher 的 TRANSFORMER/modid@ver/Class(File.java:12) ~[xxx.jar!/:?] 和普通栈帧
        const fm = line.match(/at\s+(?:TRANSFORMER\/([\w-]+)@[\w.+-]+\/)?((?:com|net|org|io|dev)\.[\w.$]+)\([^)]*\)/)
          || line.match(/at\s+(?:TRANSFORMER\/([\w-]+)@[\w.+-]+\/)?([\w.$]+)\([^)]*\)/);
        if (!fm) continue;
        if (/^(?:net\.minecraftforge|net\.minecraft|com\.mojang|org\.spongepowered|cpw\.|java\.|jdk\.)/i.test(fm[2])) continue;
        // 启动器/加载器自身的帧不是引用方
        if (/modrinth\.theseus|fabricmc\.loader|neoforged\.(?:fml|loading)|modlauncher/i.test(fm[2])) continue;
        e.regClass = fm[2];
        if (fm[1]) e.regMod = fm[1];
        const jar = line.match(/\[([^\]]*?\.jar)[%\]!:;\s]/) || line.match(/\[([^\]]*?\.jar)\]?$/);
        if (jar) e.regJar = jar[1].split(/[\\/]/).pop();
        else if (e.regMod) e.regJar = "";
        break;
      }
      // 崩溃报告里的 "Mod loading issue for: <modid>" / "Mod file: ...<jar>" 是引用方模组的权威来源
      const mli = t.match(/Mod loading issue for:\s*([\w.-]+)[\s\S]{0,600}?Mod file:\s*([^\n]+?\.jar)/i);
      if (mli) {
        e.regMod = mli[1];
        e.regJar = mli[2].split(/[\\/]/).pop();
      }
    }
  }
  if (!e.type && /BeltInventory\.getTransportedItems\(\)[\s\S]{0,240}?BeltBlockEntity\.getInventory\(\)[\s\S]{0,80}?is null/i.test(t)) {
    e.type = "create_belt_npe";
    e.modId = "create";
    const addon = t.match(/from\s+([\w.-]+)\.mixins?\.json\s+into\s+com\.simibubi\.create\.content\.kinetics\.belt\.transport\.BeltInventory/i);
    if (addon) e.createBeltAddon = addon[1];
  }

  // Minecraft 本体 jar 被改动/损坏：Forge/FML 启动早期校验 ClientBrandRetriever 失败
  if (!e.type && /The minecraft jar file:[^\n]*appears to be corrupt!/i.test(t)) {
    e.type = "mc_jar_corrupt";
    const rawLine = (t.match(/The minecraft jar file:[^\n]*appears to be corrupt![^\n]*/i) || [""])[0];
    e.mcJarRaw = rawLine.trim().slice(0, 360);
    const jm = rawLine.match(/([^/\\!\s:]+?\.jar)!/i);
    if (jm) e.mcJarName = jm[1];
    const cm = t.match(/Technical information:\s*The class\s+([\w.$]+)\s+should have been associated with the minecraft jar file/i)
      || rawLine.match(/!\/([\w/]+)\.class\s+appears to be corrupt/i);
    if (cm) {
      const rawCls = cm[1];
      e.mcJarClass = rawCls.includes("/") ? rawCls.replace(/\//g, ".") : rawCls;
    }
    if (/For your safety, FML will not launch minecraft/i.test(t)) e.mcJarFmlStop = true;
    if (/ignoreInvalidMinecraftCertificates=true/i.test(t)) e.mcJarIgnoreFlag = true;
  }

  const crashIdx = t.indexOf("---- Minecraft Crash Report ----");
  const crashHead = crashIdx >= 0 ? t.slice(crashIdx, crashIdx + 4000) : "";
  const fatalMixinSignal = crashIdx >= 0
    ? /MixinApplyError|InvalidInjectionException|MixinTransformerError|Mixin apply failed|Critical injection failure/i.test(crashHead)
    : /MixinApplyError|InvalidInjectionException|MixinTransformerError|Mixin apply failed|Critical injection failure/i.test(t);
  const worldTick = /ReportedException:\s*Exception ticking world|description:\s*exception ticking world/i.test(t);
  const tickEntityInWorld = worldTick
    && /Exception ticking world[\s\S]{0,3000}?ConcurrentModificationException[\s\S]{0,2500}?(?:shouldTickBlockEntity|BlockEntityTickMixin|EntityTickMixin|gateBETick)/i.test(t);
  const tickHead = /description:\s*ticking (?:block )?(?:entity|player)\b|exception in server tick loop|ReportedException:\s*Ticking (?:block )?(?:entity|player)\b|Encountered an unexpected exception\s*\nnet\.minecraft\.ReportedException: Ticking/i.test(t);
  const tickOom = (tickHead || worldTick) &&
    /(?:description:\s*ticking (?:block )?(?:entity|player)\b|exception in server tick loop|Ticking (?:block )?(?:entity|player)\b|Exception ticking world)[\s\S]{0,600}?(?:OutOfMemoryError|java heap space|GC overhead)/i.test(t);
  if (!e.type && !fatalMixinSignal && /AbstractDhServerWorld\.getLevel/i.test(t) && /AbstractDhServerLevel\.addPlayer/i.test(t)) {
    e.type = "dh_server_level_null";
    const dv = t.match(/Distant Horizons[^\n]{0,80}?([\d]+\.[\d.]+)/i);
    if (dv) e.dhVersion = dv[1];
    const iv = t.match(/iris[^\n]{0,40}?([\d]+\.[\d.]+)/i);
    if (iv) e.irisVersion = iv[1];
    e.suspectPage = "null-pointer-exception";
  }
  if (!e.type && !tickOom && !fatalMixinSignal && worldTick && !tickEntityInWorld) {
    e.type = "ticking_world";
    const lc = t.match(/Caused by:\s*(java\.lang\.IllegalStateException:\s*Can not retrieve LootModifierManager[^\n]*)/i);
    if (lc) e.worldCause = lc[1].trim().slice(0, 180);
    // Caused by 必须紧挨着 "Exception ticking world" 那一处，不能拿日志里其它线程的异常来当原因
    if (!e.worldCause) {
      const anchor = t.search(/ReportedException:\s*Exception ticking world/i);
      if (anchor >= 0) {
        const seg = t.slice(anchor, anchor + 3000);
        const cb = seg.match(/Caused by:\s*(java\.[^\n]+)/i);
        if (cb) e.worldCause = cb[1].trim().slice(0, 200);
        if (e.worldCause) {
          const wf = seg.slice(seg.search(/Caused by:\s*java\./i)).match(/Caused by:[^\n]*\n\s*at\s+(?:knot\/\/|TRANSFORMER\/[^/]+\/[^/]+\/)?([\w.$]+)\.([\w$<>]+)\(([^)]*)\)/);
          if (wf) e.worldFrame = `${wf[1]}.${wf[2]}(${wf[3]})`;
        }
      }
    }
    if (/beforeDestroyingBlock|FlowingFluid\.tick/i.test(t)) e.worldFluid = true;
    const fm = t.match(/at\s+TRANSFORMER\/([\w.-]+)@/);
    if (fm) e.worldMod = fm[1];
    const bl = t.match(/Block location:\s*World:\s*\((-?\d+),\s*(-?\d+),\s*(-?\d+)\)/i);
    if (bl) e.coords = `${bl[1]},${bl[2]},${bl[3]}`;
    const dim = t.match(/Level dimension:\s*([\w:.-]+)/);
    if (dim) e.levelDim = dim[1];
    // 崩溃点是否落在“生物群系 / 降水 / 天气”这类代码里（很多世界 tick 崩溃是天气类模组改坏了 biome 逻辑）
    e.worldBiome = /shouldFreeze|tickPrecipitation|precipitationAt|Biome\./.test(e.worldFrame || "") ||
      /Biome\.shouldFreeze|ServerLevel\.tickPrecipitation/.test(t);
  }
  // “Exception in server tick loop” 可能来自世界 tick / 存档加载等任意服务端异常，
  // 只有日志确实给出实体或方块实体的 tick 上下文时才判成 ticking_entity，
  // 否则留给 missing_class / linkage 等具体原因规则
  const tickEntityCtx = /(?:--\s*Entity being ticked\s*--|--\s*Block entity being ticked\s*--|--\s*Player being ticked\s*--|Ticking entity\b|Ticking block entity\b|Ticking player\b|ReportedException:\s*Ticking (?:block )?(?:entity|player)\b|Description:\s*Ticking (?:block )?(?:entity|player)\b)/i.test(t)
    // Forge 1.12 的服务端 tick 崩溃：Suspected Mods + 栈帧里是 xxx.tick / onServerTick
    || (/Suspected Mods:/i.test(t) && /(?:^|\s)at\s+[\w.$]+\.(?:onServerTick|tick)\(/m.test(t))
    || tickEntityInWorld;
  if (!e.type && !tickOom && !fatalMixinSignal && (!worldTick || tickEntityInWorld) && (tickHead || tickEntityInWorld) && tickEntityCtx) {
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
    const td = t.match(/Description:\s*(Ticking (?:block )?(?:entity|player)|Exception in server tick loop)/i)
      || t.match(/ReportedException:\s*(Ticking (?:block )?(?:entity|player))/i);
    if (td) e.tickDesc = td[1].trim();
    if (tickEntityInWorld) {
      e.tickDesc = e.tickDesc || "Exception ticking world";
      if (/ConcurrentModificationException/i.test(t)) e.suspectPage = "concurrentmodificationexception";
    }
    // 实体 tick 崩溃时顶层的链接类致命异常（NoSuchMethodError 等）：
    // 先锁定 Ticking entity 这一处崩溃（日志前面可能还有别的 NoSuchMethodError），
    // 再从异常后面的第一条非原版栈帧定位实际出错的模组和 jar，
    // 最后从异常签名定位被调用的类/方法。
    const tickAnchor = t.match(/Description:\s*Ticking (?:block )?(?:entity|player)\b|ReportedException:\s*Ticking (?:block )?(?:entity|player)\b|--\s*(?:Entity|Block entity|Player) being ticked\s*--/i);
    const tickScope = tickAnchor ? t.slice(tickAnchor.index, tickAnchor.index + 12000) : t;
    const skipCls = /^(?:java|javax|jdk|sun|com\.mojang|net\.minecraft|net\.minecraftforge|net\.neoforged|cpw\.|com\.modrinth\.theseus|org\.quiltmc|org\.spongepowered|org\.objectweb|org\.apache|com\.google|org\.lwjgl)/;
    const linkRe = /^(?:Caused by:\s*)?(?:[a-z][\w$]*\.)*(NoSuchMethodError|NoSuchFieldError|AbstractMethodError|IncompatibleClassChangeError|NoClassDefFoundError|ClassNotFoundException):\s*([^\n]*)/gm;
    let linkMatch = null;
    let linkErr = null;
    while ((linkMatch = linkRe.exec(tickScope)) !== null) {
      const afterErr = tickScope.slice(linkMatch.index + linkMatch[0].length);
      const err = { type: linkMatch[1], message: linkMatch[2].trim().slice(0, 220) };
      let foundCaller = false;
      for (const line of afterErr.split(/\r?\n/)) {
        if (!/^\s+at\s+/.test(line)) {
          if (/\S/.test(line)) break;
          continue;
        }
        const tr = line.match(/TRANSFORMER\/([\w.-]+)@([\w.+*-]+)\//);
        const fm = line.match(/^\s+at\s+(?:TRANSFORMER\/[\w.@+*-]+\/|knot\/\/|MC-BOOTSTRAP\/[^/]+\/)?([\w.$]+)\.([\w$<>-]+)\(/);
        if (!fm) continue;
        const embed = fm[2].match(/localvar\$\w+\$([\w.-]+)\$/i);
        if (skipCls.test(fm[1]) && !embed) continue;
        err.callerClass = fm[1];
        err.callerMethod = fm[2];
        const jarM = line.match(/\[([^\]!]+\.jar)/);
        if (jarM) err.callerJar = jarM[1].split(/[\\/]/).pop();
        if (tr) { err.callerId = tr[1]; err.callerVer = tr[2]; }
        else if (embed) err.callerId = embed[1];
        foundCaller = true;
        break;
      }
      if (foundCaller || !linkErr) {
        linkErr = err;
        if (foundCaller) break;
      }
    }
    if (linkErr) {
      const err = linkErr;
      const modRows = parseModList(t);
      const row = (err.callerId && modRows.find((r) => r.id && r.id.toLowerCase() === err.callerId.toLowerCase()))
        || (err.callerJar && modRows.find((r) => r.jar && r.jar.toLowerCase() === err.callerJar.toLowerCase()))
        || (err.callerJar && modRows.find((r) => {
          const base = String(r.jar || "").replace(/\.jar$/i, "").toLowerCase();
          const cj = err.callerJar.replace(/\.jar$/i, "").toLowerCase();
          return base && (base === cj || base.startsWith(cj) || cj.startsWith(base));
        }));
      if (row) {
        err.callerId = err.callerId || row.id;
        err.callerJar = err.callerJar || row.jar;
        err.callerName = row.name || row.id;
      }
      if (!err.callerName && err.callerJar) {
        const guess = err.callerJar.replace(/\.jar$/i, "").replace(/-(?:forge|fabric|neoforge|mod)(?:[-+].*)?$/i, "").replace(/[-_+]?\d[\w.+-]*$/, "");
        err.callerName = err.callerId || guess || err.callerJar;
      }
      if (!err.callerName) err.callerName = err.callerId || err.callerClass || "";
      const tgt = err.message.match(/([a-z][\w$]*(?:\.[\w$]+)+)\.([\w$<>]+)\(/);
      const nf = tgt ? null : err.message.match(/Class\s+([\w.$]+)\s+does not have member field\s+'([^']+)'/i);
      if (tgt || nf) {
        if (nf) {
          err.targetClass = nf[1];
          err.targetMemberRaw = nf[2].trim();
          err.targetMember = nf[2].trim().split(/\s+/).pop();
        } else {
          err.targetClass = tgt[1];
          err.targetMember = tgt[2];
        }
        const segs = err.targetClass.split(".");
        const hit = modRows.find((r) => r.id && segs.some((sg) => sg.toLowerCase() === r.id.toLowerCase()));
        if (hit) {
          err.targetId = hit.id;
          err.targetName = hit.name || hit.id;
          err.targetJar = hit.jar || "";
        } else {
          const cand = segs.slice(0, -1).filter((x) => !/^(?:com|net|org|io|dev|me|utils?|common|core|api|mod|client|server|world|entity)$/i.test(x));
          err.targetName = cand.length ? cand[cand.length - 1] : err.targetClass;
        }
      } else {
        // 也有 NoSuchFieldError 直接写 “Class A does not have member field 'T f'” 的情况
        const nf2 = err.message.match(/Class\s+([\w.$]+)\s+does not have member field\s+'([^']+)'/i);
        if (nf2) {
          err.targetClass = nf2[1];
          err.targetMember = nf2[2].trim().split(/\s+/).pop();
        }
      }
      e.tickLinkError = err;
      if (err.callerId || err.callerClass) {
        e.tickMod = err.callerId || e.tickMod;
        e.tickModVer = err.callerVer || e.tickModVer;
        e.tickClass = err.callerClass || e.tickClass;
        e.tickJar = err.callerJar || e.tickJar;
      }
    }
    const sr = t.match(/IllegalArgumentException:\s*(Start element[^\n]*)/i);
    if (sr && /LongAVLTreeSet|EntitySectionStorage/i.test(t)) {
      e.sectionOverflow = true;
      e.sectionRangeRaw = sr[1].trim().slice(0, 160);
      if (!e.npe) e.npe = sr[1].trim().slice(0, 160);
    }
    if (!e.tickLinkError) {
      const tc = tickScope.match(/(?:^|\n)Caused by:\s*(java\.[\w.$]+(?:Exception|Error))(?::\s*([^\n]+))?/)
        || tickScope.match(/(?:^|\n)(java\.[\w.$]+(?:Exception|Error))(?::\s*([^\n]+))?/);
      if (tc && !/ReportedException/.test(tc[1])) {
        e.tickErrorClass = tc[1];
        e.tickErrorKind = tc[1].split(".").pop();
        e.tickErrorMsg = tc[2] ? tc[2].trim().slice(0, 160) : "";
      }
    }
    // 无 Entity Type 的裸 Ticking entity：从这段崩溃的 TRANSFORMER 栈帧点名崩溃模组和类，
    // 不能用整篇日志里的第一帧（日志前面可能有别的功能的模组栈）。
    const tf = Array.from(tickScope.matchAll(/TRANSFORMER\/([\w-]+)@([\w.+*-]+)\/([\w.$]+)/g))
      .find((m) => !/^(?:minecraft|forge|neoforge)$/i.test(m[1]));
    if (tf && !e.tickLinkError) {
      e.tickMod = tf[1];
      e.tickModVer = tf[2];
      e.tickClass = tf[3];
      const hint = tf[3].replace(/\.execute$/, "");
      const tl = tickScope.split(/\r?\n/).find((l) => l.includes(hint) && /\.jar/.test(l) && !/Found mod file/.test(l));
      const tj = tl && tl.match(/\[([^\]%]+\.jar)/);
      if (tj) e.tickJar = tj[1].split(/[\\/]/).pop();
    }
    // 1.12.2 等旧版没有 TRANSFORMER 帧：取崩溃段第一条非原版栈帧和 Suspected Mods
    if (!e.tickClass) {
      const skip = /^(?:net\.minecraft|net\.minecraftforge|net\.neoforged|com\.mojang|cpw\.|org\.spongepowered|java\.|javax\.|jdk\.|sun\.|com\.google\.|org\.apache\.|org\.lwjgl|io\.netty\.|it\.unimi\.)/;
      for (const line of (tickScope || t).split(/\r?\n/)) {
        const fm = line.match(/^\s+at\s+((?:[a-z][\w$]*\.)+[A-Z][\w$]*)(?:\.[\w$]+)?\(/);
        if (!fm || skip.test(fm[1])) continue;
        e.tickClass = fm[1];
        break;
      }
      const sm = t.match(/Suspected Mods?:\s*(?:\r?\n)?\s*([^\n(]+?)\(([\w.-]+)\)(?:\s*,\s*Version:\s*([\w.+-]+))?/i)
        || t.match(/Suspected Mods?:\s*([^\n]+)/i);
      const smId = sm ? (sm[2] || (sm[1].match(/\(([\w.-]+)\)/) || [])[1]) : "";
      const smVer = sm ? sm[3] : "";
      if (smId && smId !== "minecraft") {
        e.tickMod = smId;
        if (smVer) e.tickModVer = smVer;
      }
      if (e.tickMod && e.tickClass) {
        const pkg = e.tickClass.split(".").slice(0, 3).join(".");
        const row = t.split(/\r?\n/).find((l) => new RegExp(`\\|\\s*${e.tickMod.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*\\|`, "i").test(l) && /\.jar\b/.test(l));
        const jm = row && row.match(/\|\s*([^\s|]+\.jar)\s*\|/g);
        if (jm && jm.length) e.tickJar = jm[jm.length - 1].replace(/\|/g, "").trim();
        e.tickPkg = pkg;
      }
    }
  }
  // “Exception in server tick loop”来自模组自己的服务端 tick 回调抛 NPE（没有实体/方块实体 tick 上下文）
  if (!e.type && !tickOom && !fatalMixinSignal && !worldTick && tickHead
      && /Description:\s*Exception in server tick loop/i.test(t)
      && /(?:^|\s)java\.lang\.NullPointerException(?::|\s|$)/m.test(t)) {
    const stAt = t.search(/Description:\s*Exception in server tick loop/i);
    const stSeg = stAt >= 0 ? t.slice(stAt, stAt + 12000) : t;
    const stNpe = stSeg.match(/(?:^|\s)java\.lang\.NullPointerException(?::\s*([^\r\n]+))?/m);
    const stFrameRe = /^\s*at\s+(?:TRANSFORMER\/([\w.-]+)@([\w.+-]+)\/)?((?:[\w$]+\.)+[\w$]+)\.([\w$<>]+)\(([^)]*)\)/;
    const stFw = /^(?:net\.minecraft|net\.minecraftforge|net\.neoforged|net\.fabricmc|org\.quiltmc|cpw\.|java\.|javax\.|jdk\.|sun\.|com\.mojang\.)/i;
    for (const line of stSeg.split(/\r?\n/)) {
      const fm = line.match(stFrameRe);
      if (!fm) continue;
      if (stFw.test(fm[3])) continue;
      e.type = "server_tick_npe";
      e.stMod = fm[1] || "";
      e.stVersion = fm[2] || "";
      e.stClass = fm[3];
      e.stMethod = fm[4];
      e.stLine = fm[5].slice(0, 120);
      // 崩溃报告里的栈帧没有 TRANSFORMER/ 前缀时，从行尾 ~[xxx.jar...] 取模组 jar
      const jfLine = line.match(/\[([^\]\s]*?\.jar)/i);
      if (jfLine) {
        e.stJar = jfLine[1].split(/[\\/]/).pop();
        const base = e.stJar.replace(/\.jar$/i, "");
        const mm = base.match(/^(.+?)[-_](\d[\w.+-]*)$/);
        if (!e.stMod) e.stMod = mm ? mm[1] : base;
        if (!e.stVersion && mm) e.stVersion = mm[2];
      }
      if (stNpe) e.stNpe = (stNpe[1] || "").trim().slice(0, 200);
      break;
    }
    if (e.type === "server_tick_npe") {
      const hm = stSeg.match(/^\s*at\s+(?:TRANSFORMER\/[^/\n]+\/)?((?:[\w$]+\.)+[\w$]+)\.(onServerTick|\w*tick)\(/im);
      if (hm) e.stHandler = `${hm[1]}.${hm[2]}`;
      if (!e.stJar && e.stMod) {
        const esc = e.stMod.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        const jf = t.match(new RegExp(`([^\\s\\[\\]]*?${esc}[^\\s\\[\\]]*?\\.jar)`, "i"));
        if (jf) e.stJar = jf[1].split(/[\\/]/).pop();
      }
    }
  }

  // tick 中加载类失败且底层是坏 zip：按损坏 jar 处理，比“实体 tick”更接近根因
  if (["zip_corrupt", undefined].includes(e.type) || tickHead) {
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
    const re = /模组 '(.+?)' \(([\w.-]+)\) ([\w.+-]+) 需要 (?:模组 )?'([^']+)' \(([\w.-]+)\) 的 ([\w.+-]+) 及以上版本，但已经安装了的版本 ([\w.+-]+(?:[/][\w.+-]+)*) 不对/g;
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
      // Fabric 的 Fix: replace [[<id> <ver>] -> add:<id> <ver> ([(-∞,∞)])]
      // 或中文提示“将 模组 'X' (id) ver 替换为与这一模组兼容的任意版本：\n - minecraft 1.21.3 \n - java 21”
      const fixRep = [];
      const fr = t.match(/replace\s*\[\s*\[([\w.-]+)\s+([\w.+-]+)\]\s*->\s*add:([\w.-]+)\s+([^\s\]]+)/i);
      if (fr) {
        fixRep.push({ id: fr[1], version: fr[2], newId: fr[3], newRange: fr[4] });
      }
      // 中文提示：“将 模组 'X' (id) ver 替换为 ...”，可能跨多行；按缩进只收当前块的子项
      const cl = t.split(/\r?\n/);
      const indentLen = (s) => s.match(/^[\t ]*/)[0].replace(/\t/g, "    ").length;
      for (let i = 0; i < cl.length; i++) {
        const cm = cl[i].match(/^\s*-\s*将\s*(?:模组\s*)?'([^']+)'\s*\(([\w.-]+)\)\s*(\S+)\s*替换为\s*(.*)$/);
        if (!cm) continue;
        const base = indentLen(cl[i]);
        const envs = [];
        for (let j = i + 1; j < cl.length; j++) {
          const ln = cl[j];
          if (!/^\s/.test(ln) || indentLen(ln) <= base) break;
          if (!/^\s*-\s*/.test(ln)) break;
          const sm = ln.match(/^\s*-\s*([\w.-]+)\s*[，,]?\s*([\w.+-]+)(?:\s*(?:及以上版本|及以上))?\s*$/);
          if (sm) envs.push(`${sm[1]} ${sm[2]}`);
        }
        const rest = cm[4].trim().replace(/[。；：:]\s*$/, "").trim();
        const item = { id: cm[2], name: cm[1], version: cm[3] };
        const rangeM = rest.match(/从\s*([\w.+-]+)\s*（含）\s*到\s*([\w.+-]+)\s*（不含）的任意版本/);
        if (rangeM) item.want = `从 ${rangeM[1]}（含）到 ${rangeM[2]}（不含）`;
        else if (/与这一模组兼容/.test(rest) && envs.length) item.envs = envs;
        else if (rest) item.want = /与这一模组兼容/.test(rest) ? rest : `换成 ${rest}`;
        fixRep.push(item);
      }
      if (fixRep.length) {
        // 同 id 的英文 Fix 行和中文“替换为兼容版本”块合并成一条，保留中文块里的环境信息
        const merged = [];
        for (const r of fixRep) {
          const hit = merged.find((x) => x.id === r.id);
          if (hit) {
            if (!hit.name && r.name) hit.name = r.name;
            if (!hit.envs && r.envs) hit.envs = r.envs;
            if (!hit.want && r.want) hit.want = r.want;
            if (!hit.version && r.version) hit.version = r.version;
          } else merged.push({ ...r });
        }
        e.fixReplace = merged;
      }
      // Fabric 给出的“确定了一种可能的解决方法”里，可能还建议移除相关模组
      const rmFix = [];
      for (const x of t.matchAll(/移除\s+模组 '(.+?)'\s*\(([\w-]+)\)[^\n]*/g)) {
        if (!rmFix.some((r) => r.id === x[2])) rmFix.push({ name: x[1], id: x[2] });
      }
      if (rmFix.length) e.fixRemove = rmFix;
      const loaderReqs = e.reqs.filter((r) => /fabric loader/i.test(r.target));
      const hasMcReq = e.reqs.some((r) => r.target === "Minecraft");
      const hasJavaReq = e.reqs.some((r) => /^Java$/i.test(r.target))
        || /\(java\)\s*的\s*[\d.]+\s*及以上版本|depends\s+java\s*@/i.test(t);
      const nonEnvReqs = e.reqs.filter((r) => !/^(?:Minecraft|Java|Fabric Loader|NeoForge|Forge)$/i.test(r.target));
      if (loaderReqs.length && !hasMcReq) {
        e.type = "loader_too_old";
        e.loaderReqs = loaderReqs;
        e.loaderVersion = loaderReqs[0].actual;
        e.loaderRange = loaderReqs[0].range;
      } else if (hasMcReq && !hasJavaReq && nonEnvReqs.length) {
        e.type = "fabric_version_mismatch";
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

  // 4.6b1) Java 版本要求是独立项，不能混进“模组互不兼容”列表
  {
    const javaReqs = [];
    for (const jm of t.matchAll(/模组 '(.+?)' \(([\w-]+)\)[^\n]{0,120}?需要 '[^']*'\s*\(java\) 的 ([\w.+-]+) 及以上版本，但已经安装了的版本 ([\w.+-]+) 不对/g)) {
      if (!javaReqs.some((r) => r.id === jm[2])) javaReqs.push({ name: jm[1], id: jm[2], range: `[${jm[3]},)`, actual: jm[4] });
    }
    if (javaReqs.length) e.javaReqs = javaReqs;
  }

  // 4.6b2) Fabric HARD_DEP / NEG_HARD_DEP（英文解析结果）
  if (!e.type) {
    const hard = [];
    const javaReqs2 = [];
    const reHard = /HARD_DEP(?:_NO_CANDIDATE)?\s+([\w.-]+)\s+(\S+)\s*\{depends\s+([\w.-]+)\s+@\s+\[([^\]]*)\]/g;
    let hm;
    while ((hm = reHard.exec(t)) !== null) {
      // java 是运行环境要求，不是模组依赖，单独记录
      if (/^java$/i.test(hm[3])) {
        if (!javaReqs2.some((r) => r.id === hm[1])) javaReqs2.push({ name: hm[1], id: hm[1], range: hm[4], actual: "" });
        continue;
      }
      hard.push({ mod: hm[1], version: hm[2], dep: hm[3], range: hm[4] });
    }
    if (javaReqs2.length) {
      const merged = e.javaReqs ? [...e.javaReqs] : [];
      for (const r of javaReqs2) if (!merged.some((x) => x.id === r.id)) merged.push(r);
      e.javaReqs = merged;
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
      const seenC = new Set();
      const pushC = (c) => {
        const k = `${c.aId}|${c.bId}|${c.range}|${c.installed}|${c.kind}`;
        if (seenC.has(k)) return;
        seenC.add(k);
        e.conflicts.push(c);
      };
      e.conflicts = [];
      // Fabric 自己给出的修复建议：“Replace mod 'Sodium' (sodium) 0.9.3 with any 0.9.x version that is compatible with: - iris 1.11.7”
      const fixRep = t.match(/Replace mod '([^']*)' \(([\w.-]+)\)\s+(\S+)\s+with any\s+([^\n]+?)\s+version that is compatible with:\s*\n?\s*-\s*([\w.-]+)\s+([\w.+-]+)/i);
      if (fixRep) {
        e.fixReplace = { name: fixRep[1], id: fixRep[2], from: fixRep[3], want: fixRep[4].trim(), peerId: fixRep[5], peerVersion: fixRep[6] };
      } else {
        // 中文原文：“将 模组 'MaLiLib' (malilib) 0.30.3 替换为与这一模组兼容的 从 0.30.3-（含）到 0.31.0-（不含）的任意版本： - litematica 0.29.1 - minihud 0.41.2”
        const fixCn = t.match(/将 模组 '([^']*)' \(([\w.-]+)\)\s*(\S+)\s*替换为与这一模组兼容的\s*从\s*([\w.+-]+)\s*（含）\s*到\s*([\w.+-]+)\s*（不含）的任意版本：([\s\S]{0,300})/);
        if (fixCn) {
          const peers = Array.from(fixCn[6].matchAll(/-\s*([\w.-]+)\s+([\w.+-]+)/g)).map((x) => ({ id: x[1], version: x[2] }));
          e.fixReplace = { name: fixCn[1], id: fixCn[2], from: fixCn[3], want: `${fixCn[4]} 到 ${fixCn[5]} 之间（含 ${fixCn[4]}，不含 ${fixCn[5]}）`, peerId: "", peerVersion: "", peers };
        }
      }
      for (const n of negs) pushC({ a: n.mod, aId: n.mod, b: n.other, bId: n.other, range: n.range, installed: n.version, kind: "pair" });
      for (const h of hard) {
        // HARD_DEP 只是“谁要求什么”；真正的冲突在 NEG_HARD_DEP 里。
        // 若当前装的版本本来就满足这个 HARD_DEP 范围，它就不是问题，列出来只会误导
        const anyPair = negs.some((n) => n.mod === h.dep || n.other === h.dep);
        if (anyPair) continue;
        pushC({ a: h.mod, aId: h.mod, b: h.dep, bId: h.dep, range: h.range, installed: negs[0].version, kind: "dep" });
      }
      // 用中文原文补上“已经安装了的版本”，NEG_HARD_DEP 里的 version 是被声明禁用的那个，不等于实际安装版本
      for (const c of e.conflicts) {
        if (c.kind !== "pair") continue;
        const esc = (x) => String(x).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        const pm = t.match(new RegExp(`模组 '[^']*' \\(${esc(c.aId)}\\)\\s*([\\w.+-]+)\\s*与 模组 '[^']*' \\(${esc(c.bId)}\\) 的 ([^\\n，。]{1,40}?) 不兼容，但已经安装了的版本是 ([\\w.+-]+)`));
        if (pm) {
          c.aVersion = pm[1];
          c.bMax = pm[2].replace(/\s*(?:及以下版本|以下任意版本|任意版本|或者?更早|及更低版本|或更低版本)$/, "").trim();
          c.installed = pm[3];
          c.declaredAny = true;
        }
        // 英文原文：Mod 'Sodium' (sodium) 0.9.3 is incompatible with version 1.12.0 or earlier of
        // mod 'Iris' (iris), yet a conflicting version is present: 1.11.7 —— 后半段才是真正装着的版本
        const em = t.match(new RegExp(`Mod '([^']*)' \\(${esc(c.aId)}\\)\\s+(\\S+)\\s+is incompatible with version\\s+(.+?)\\s+or earlier of\\s+mod '([^']*)' \\(${esc(c.bId)}\\)[^\\n]{0,60}?conflicting version is present:\\s*([\\w.+-]+)`, "i"));
        if (em) {
          c.aName = em[1];
          c.aVersion = em[2];
          c.installed = em[5];
          c.bInstalled = em[5];
          c.bVersion = em[5];
          c.bMax = em[3].trim();
          c.declaredAny = false;
        }
      }
    } else if (hard.length) {
      const installedBad = t.match(/但已经安装了的版本\s*([\w.+-]+)\s*不对/);
      const byDep = new Map();
      for (const h of hard) {
        if (!byDep.has(h.dep)) byDep.set(h.dep, []);
        const arr = byDep.get(h.dep);
        if (!arr.some((x) => x.mod === h.mod && x.range === h.range)) arr.push(h);
      }
      const multi = Array.from(byDep.entries()).filter(([, arr]) => arr.length > 1);
      const loaderOnly = hard.length > 0
        && hard.every((h) => /^(?:fabricloader|fabric_loader)$/i.test(h.dep))
        && !/depends\s+java\s*@|\(java\)\s*的\s*[\d.]+\s*及以上版本/i.test(t);
      if (installedBad && loaderOnly) {
        const normRange = (r) => (/^>=/.test(r) ? `[${r.slice(2)},)` : r);
        const rows = [];
        for (const h of hard) {
          const range = normRange(h.range);
          const row = { name: h.mod, id: h.mod, version: h.version, target: "Fabric Loader", targetId: h.dep, range, actual: installedBad[1] };
          if (!rows.some((x) => x.id === row.id && x.range === row.range)) rows.push(row);
        }
        e.type = "loader_too_old";
        e.reqs = rows;
        e.loaderReqs = rows;
        e.loaderVersion = installedBad[1];
        e.loaderRange = rows.reduce((best, r) => {
          if (!best) return r.range;
          const lo = (s) => (String(s).match(/^[[(]\s*([^,)\]]+)/) || [])[1] || "";
          const a = versionNums(lo(best));
          const b = versionNums(lo(r.range));
          return a && b && cmpVersion(b, a) > 0 ? r.range : best;
        }, "");
        const fr = parseFixReplace(t);
        if (fr.length) e.fixReplace = fr;
      } else if (multi.length) {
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
      } else if (installedBad) {
        // 单独一条 HARD_DEP，但日志明确说已经装了旧版本：是版本不对，不是没装前置
        const first = hard[0];
        e.type = "version_mismatch";
        e.modId = first.mod;
        e.target = first.dep;
        e.expected = first.range;
        e.actual = installedBad[1];
        recoverMaskedVersions(e, t);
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
    const seenC = new Set();
    const pushC = (c) => {
      const k = `${c.aId}|${c.bId}|${c.range}|${c.installed}|${c.kind}`;
      if (seenC.has(k)) return;
      seenC.add(k);
      conflicts.push(c);
    };
    const rePair = /模组 '(.+?)' \(([\w-]+)\)[^\n]{0,100}?与 模组 '(.+?)' \(([\w-]+)\) 的 ([^\n，。]{1,40}?) 不兼容，但已经安装了的版本是 ([\w.+-]+)/g;
    let cm;
    while ((cm = rePair.exec(t)) !== null) {
      pushC({ a: cm[1], aId: cm[2], b: cm[3], bId: cm[4], range: cm[5].trim(), installed: cm[6], kind: "pair" });
    }
    const reDep = /模组 '(.+?)' \(([\w-]+)\)[^\n]{0,100}?需要 模组 '(.+?)' \(([\w-]+)\) 的 ([^\n，。]{1,40}?) 版本，但已经安装了的版本 ([\w.+-]+) 不对/g;
    while ((cm = reDep.exec(t)) !== null) {
      pushC({ a: cm[1], aId: cm[2], b: cm[3], bId: cm[4], range: cm[5].trim(), installed: cm[6], kind: "dep" });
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
      // 崩溃报告里的游戏版本（进世界后崩溃的样本日志里常被过滤，但崩溃报告这段会保留）
      if (!e.mcVersion) {
        const mcv = t.match(/Minecraft Version:\s*([\w.]+)/i) || t.match(/Launched Version:\s*([\w.]+)/i);
        if (mcv) e.mcVersion = mcv[1];
      }
      const idx = t.search(/class [\w.$]+ cannot be cast to class/i);
      const tail = idx >= 0 ? t.slice(idx, idx + 5000) : t;
      const owner = tail.match(/TRANSFORMER\/([\w-]+)@/i);
      if (owner) e.castMod = owner[1];
      const modVer = tail.match(/TRANSFORMER\/[\w-]+@([\w.+-]+)/i);
      if (modVer) e.castModVer = modVer[1];
      const target = tail.match(/(?:is|are) in module ([\w-]+)@/i);
      if (target) e.castTarget = target[1];
      const targetVer = tail.match(/(?:is|are) in module [\w-]+@([\w.+-]+)/i);
      if (targetVer) e.castTargetVer = targetVer[1];
      const cf = tail.match(/at\s+(?:TRANSFORMER\/[\w-]+@[\w.+-]+\/)?([\w.$]+)\.([\w$<>]+)\(/);
      if (cf) e.castFrame = `${cf[1]}.${cf[2]}`;
      // 转换目标类型是调用方自己的命名空间（同包前缀），且被转换的是原版类：
      // 这不是两个模组 ABI 不匹配，而是模组自己的 mixin 没把接口织入原版类
      //   例：java.lang.ClassCastException: net.minecraft.client.Minecraft cannot be cast to xyz.daikirai.mixin.IMinecraft
      //       at xyz.daikirai.util.MoveUtils.timer(MoveUtils.java:60)
      if (!e.castMod && e.toClass && /^(?:net\.minecraft|com\.mojang|java\.)/.test(e.fromClass || "")) {
        const toSegs = e.toClass.split(".");
        const pkgPrefix = toSegs.slice(0, 2).join(".");
        const frames = Array.from(tail.matchAll(/\bat\s+([\w$.]+)\([\w$]+\.java:\d+\)/g))
          .map((m) => m[1])
          .filter((f) => !/^(?:net\.minecraft|com\.mojang|java\.|sun\.|jdk\.|org\.objectweb|net\.minecraftforge|cpw\.mods|org\.spongepowered|com\.modrinth)/.test(f));
        const owner = frames.find((f) => f === e.toClass || f.startsWith(`${pkgPrefix}.`));
        if (owner) {
          e.selfCastOwner = pkgPrefix;
          const stackStart = t.indexOf("ClassCastException");
          const stackSeg = stackStart >= 0 ? t.slice(stackStart, stackStart + 1600) : tail;
          e.selfCastFrame = Array.from(stackSeg.matchAll(/\bat\s+([\w$.]+\([\w$]+\.java:\d+\))/g))
            .map((m) => m[1])
            .filter((f) => f.startsWith(`${pkgPrefix}.`))
            .slice(0, 3);
          // 尽量拿到模组显示名/版本：1.8.9 模组表行（`clickgui{1.0.0} [NeoRaven] (minecraft.jar)`）
          // 或 "Client attempting to join with N mods : id@ver,..."，用包前缀/栈帧里的类名去匹配
          const rows = Array.from(t.matchAll(/^\s*\w*\t?\s*(\w+)\{([\d.*]+)\}\s*\[([^\]]+)\]\s*\(([^)]+)\)\s*$/gm));
          const cands = rows.filter((r) => !/^(?:mcp|FML|Forge)$/i.test(r[1]));
          const pkgLeaf = toSegs[2] || "";
          for (const r of cands) {
            const id = r[1];
            const name = r[3];
            if (id.toLowerCase() === pkgLeaf.toLowerCase()
              || name.replace(/\s+/g, "").toLowerCase() === pkgLeaf.toLowerCase()
              || frames.some((f) => f.toLowerCase().includes(id.toLowerCase()))) {
              e.selfCastMod = id;
              e.selfCastName = name;
              e.selfCastVer = r[2];
              break;
            }
          }
          delete e.suspectPage;
        }
      }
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
    const cv = t.match(/class file version ([^\s,)]+)[\s\S]{0,160}?class file versions up to (\d+)/i);
    if (cv) {
      e.type = "class_version";
      const cur = Number(cv[2]);
      e.currentClass = cur;
      const rawReq = cv[1].replace(/\.\d+$/, "");
      if (/^\d+$/.test(rawReq)) {
        e.requiredClass = Number(rawReq);
      } else if (/\{[A-Z_]+\}/.test(rawReq)) {
        // 上传脱敏把用户名里的数字也替换了（例如 {MINECRAFT_USERNAME}0.0）：
        // 用脱敏后的模式反推大于当前版本的最小合法 class 版本
        e.requiredClassMasked = true;
        const pat = new RegExp(`^${rawReq.replace(/[{}A-Z_]+/g, (x) => (x.startsWith("{") ? "\\d+" : x))}$`);
        for (let v = cur + 1; v <= 99; v += 1) {
          if (pat.test(String(v))) { e.requiredClass = v; break; }
        }
      }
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

  // 4.11) coremod 前置缺类（MixinBooter 这类让老版本 Forge 支持新 Mixin 的前置常见）
  // 类名和模组名都从日志里抽：不再写死具体前置的名字
  if (!e.type) {
    const cm = detectMissingCoremod(t);
    if (cm) {
      e.type = "missing_mixinbooter";
      e.coremodClass = cm.cls;
      e.coremodMod = cm.mod;
      e.coremodVer = cm.version;
      e.loaderLabel = /cleanroom/i.test(t) ? "CleanRoom" : (/neoforge/i.test(t) ? "NeoForge" : "Forge");
    }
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
    const st = t.match(/((?:StitcherException|TextureStitcherCannotFitException)):\s*Unable to fit:\s*(\S+)\s*-\s*size:\s*([\dx]+)/i);
    if (st) {
      e.type = "stitcher";
      e.stitcherErr = st[1];
      e.texture = st[2];
      e.textureSize = st[3];
      if (/Caught error loading resourcepacks|removing all selected resourcepacks/i.test(t)) e.stitcherRecovered = true;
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
    // 真正进入 SDL 后端初始化后缺 SDL / SDLPlatform 类时，主因是 LWJGL 太旧；
    // 只有加载器阶段仅报 Cacio + fillReport 连锁崩溃（没有 SDL 后端自身报错）才归为旧版 Cacio
    const sdlBackendFatal = /Description:\s*Loading library SDL/i.test(t)
      || /(?:NoClassDefFoundError|ClassNotFoundException):\s*org[/.]lwjgl[/.]sdl[/.]SDL(?!Platform)\b/i.test(t);
    const cacioSdlFailure = /sun\/java2d\/SurfaceManagerFactory/.test(t)
      && /CTCJavaAgent|CTCGraphicsEnvironment|caciocavallo/i.test(t)
      // 真的缺 libSDL3 本地库时以 SDL 库缺失为主因；Cacio 那条类是启动早期的非致命警告
      && !/Failed to locate library:\s*libSDL3/i.test(t)
      && !sdlBackendFatal;
    const sdlMissing = !cacioSdlFailure ? t.match(/Failed to locate library:\s*(libSDL3[^\s\]]*)/i) : null;
    const sdl = !cacioSdlFailure && (sdlMissing || t.match(/NoClassDefFoundError:\s*Could not initialize class org\.lwjgl\.sdl\.SDL|(?:NoClassDefFoundError|ClassNotFoundException):\s*org[/.]lwjgl[/.]sdl[/.]SDL(?:Platform)?/i));
    if (sdl) {
      e.type = "old_lwjgl_sdl";
      // 只有日志里真的出现“Failed to locate library: libSDL3...”才记具体库名，否则不能编造
      e.missingLib = sdlMissing ? sdlMissing[1] : "";
      e.sdlUnsatisfied = /java\.lang\.UnsatisfiedLinkError:\s*Failed to locate library:\s*libSDL3/i.test(t);
      const sdlClasses = Array.from(t.matchAll(/(?:NoClassDefFoundError|ClassNotFoundException):\s*org[/.]lwjgl[/.]sdl[/.]([\w$]+)/gi)).map((m) => m[1]);
      if (sdlClasses.length) e.sdlMissingClasses = Array.from(new Set(sdlClasses)).slice(0, 3);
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

  // 4.9k2) 26.3+ renderpearl 的 Vulkan 后端在 beginRenderPass 时空指针（常见于 VulkanCompat 兼容层）
  if (!e.type && /NullPointerException:\s*Initializing game/i.test(t) && /renderpearl/i.test(t)
      && /vulkancompat|beginRenderPass/i.test(t) && /VK13|vkCmdBeginRendering|VulkanCommandEncoder/i.test(t)) {
    e.type = "renderpearl_npe";
    e.renderpearlVulkan = true;
    const rc = t.match(/\bRenderer:\s*([^\n]+)/);
    if (rc) e.renderer = rc[1].trim();
    if (/VulkanCompat loaded|Legacy render pass fallback/i.test(t)) e.vulkanCompat = true;
    const vc = t.match(/\bvulkancompat:\s*([^\n]+)/i);
    if (vc) e.vulkanCompatVer = vc[1].trim();
    const be = t.match(/Using graphics backend\s+([^,\n]+)/i);
    if (be) e.graphicsBackend = be[1].trim();
    const bf = t.match(/at\s+(?:knot\/\/)?([\w.$]+)\.(redirect\$[\w$]+)\s*\(/);
    if (bf) e.vkFrame = `${bf[1]}.${bf[2]}`;
  }

  // 4.9k3) 26.x renderpearl 的 OpenGL 后端在动态缓冲扩容时映射显存缓冲失败（Failed to map buffer）
  // 发生在渲染区块阶段（DynamicGpuDataStorageMapped.resizeBuffers），与相关模组无关
  if (!e.type && /Failed to map buffer/i.test(t) && /(?:renderpearl|GlBuffer\$Direct\.map|MappableRingBuffer|DynamicGpuDataStorageMapped)/i.test(t)) {
    e.type = "renderpearl_map";
    const ml = t.match(/(?:Caused by:\s*)?(?:java\.lang\.)?IllegalStateException:\s*Failed to map buffer[^\n]*/);
    if (ml) e.mapError = ml[0].replace(/^Caused by:\s*/, "").trim().slice(0, 160);
    const desc = t.match(/Description:\s*([^\n]+)/);
    if (desc) e.mapDesc = desc[1].trim();
    // 崩溃帧里除原版与 com.mojang.renderpearl 之外的第一个调用方（通常是渲染优化模组）
    // 只看崩溃栈那一段（从 GlBuffer$Direct.map 起 1200 字符），别把日志里别处的栈算进来
    const skip = /^(?:java|javax|jdk|sun|net\.minecraft|com\.mojang|org\.lwjgl|it\.unimi|org\.spongepowered|cpw|mio\.Wrapper)\.?/;
    const mapAt = t.search(/GlBuffer\$Direct\.map/);
    const mapSeg = mapAt >= 0 ? t.slice(mapAt, mapAt + 1200) : "";
    for (const fr of mapSeg.matchAll(/^\s*at\s+(?:knot\/\/|TRANSFORMER\/[^\s/]+\/)?((?:[\w$]+\.)+[\w$]+)\.[\w$<>]+\(/gm)) {
      const cls = fr[1].replace(/^\$wrapper\./, "");
      if (skip.test(cls)) continue;
      e.mapCaller = cls;
      const parts = cls.split(".");
      const skipPkg = new Set(["com", "net", "org", "io", "dev", "me", "cn", "top", "xyz", "moe", "github", "gitlab", "evening", "mc", "libraries"]);
      const seg = parts.find((p2, i) => i > 0 && i < parts.length - 1 && /^[a-z][a-z0-9_]*$/.test(p2) && !skipPkg.has(p2));
      if (seg && !/^(?:internal|impl|util|utils|common|client|server|api|core|mixin|mixins|compat|platform|base)$/i.test(seg)) e.mapCallerMod = seg;
      break;
    }
    // 扩张容量时触发（日志里会有 Resizing ... UBO 行），说明是动态缓冲不够用了
    if (/Resizing\s+[\w ]+UBO[^\n]*capacity limit/i.test(t)) e.mapResized = true;
    // 渲染器：移动端看 POJAV_RENDERER / 启动器 Renderer 行
    const pj = t.match(/POJAV_RENDERER=([\w.-]+)/i);
    if (pj) {
      const pv = pj[1].toLowerCase();
      if (/mobileglues/.test(pv)) e.renderer = e.renderer || "MobileGlues";
      else if (/krypton/.test(pv)) e.renderer = e.renderer || "KW";
      else if (/zink/.test(pv)) e.renderer = e.renderer || "Zink";
      else if (/angle/.test(pv)) e.renderer = e.renderer || "ANGLE";
    }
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

  // 4.9k2) 启动时加载 GUI 管线失败（RenderSystem.getCompiledPipeline → loadCriticalShaders）
  if (!e.type && /Failed to find or load pipeline\s+[\w:./-]+/i.test(t) &&
      !/VK_ERROR_INITIALIZATION_FAILED|Failed to get number of physical devices/i.test(t)) {
    e.type = "render_pipeline_missing";
    const pl = t.match(/Failed to find or load pipeline\s+([\w:./-]+)/i);
    if (pl) e.pipelineId = pl[1];
    const fr = t.match(/at\s+(?:[\w-]+\/\/)?([\w.$]*\.getCompiledPipeline)\(/);
    if (fr) e.pipelineFrame = fr[1];
    const gd = t.match(/Graphics Drivers:\s*([^\n]+)/i);
    if (gd) e.glDriver = gd[1].trim().slice(0, 160);
    const gtype = t.match(/Graphics Device Type:\s*([^\n]+)/i);
    if (gtype) e.glType = gtype[1].trim();
  }

  // 4.9k3) render type 缺少 OIT 管线
  if (!e.type && /does not have OIT pipelines set up/i.test(t)) {
    e.type = "render_type_oit";
    const ise = t.match(/IllegalStateException:\s*([^\n]+)/);
    if (ise) e.npe = ise[1].trim().slice(0, 200);
    const rt = t.match(/Render type\s+([\w:.-]+)\s+does not have/i);
    if (rt) e.renderType = rt[1];
  }

  // 4.9k4) 渲染线程里模组 Mixin 注入帧抛出空指针（通用）：
  // NPE + 渲染崩溃上下文（Render Frame / 渲染类栈）+ handler$<hash>$<modid>$<method> 注入帧。
  // 注入方模组、宿主模组和版本都从日志动态抽取，不写死具体模组。
  if (!e.type && /NullPointerException/i.test(t)
    && !/MixinApplyError|InvalidInjectionException|Critical injection failure/i.test(t)
    // 必须是真正的渲染崩溃包装（崩溃报告里 Description: Render Frame 或 ReportedException: Render Frame），
    // 或者崩溃报告/控制台里明确有 handler$<hash>$<mod>$<method> 注入帧的崩溃；
    // 只在日志里随便出现 LevelRenderer/GameRenderer 类名（比如注册事件里的 Mixin 帧）不算
    && (/(?:ReportedException|Description):\s*Render Frame/i.test(t)
      || (/^\s*at\s+[^\n]*\.handler\$[0-9a-z]+\$[\w-]+\$[\w$]+\(/m.test(t)
        && /Unreported exception thrown!|Minecraft Crash Report|Reported exception thrown!/i.test(t)))
    && !/Trying to access unbound value|Failed to create mod instance|Mod loading failures have occurred/i.test(t)) {
    // 只从“异常类型行之后”的调用栈里找注入帧，避免误取别的栈（比如后面的 mcef 加载栈）
    const npeIdx = t.search(/(?:Caused by:\s*)?java\.lang\.NullPointerException/i);
    const npeStack = npeIdx >= 0 ? t.slice(npeIdx, npeIdx + 3000) : t;
    const hf = Array.from(
      npeStack.matchAll(/^\s*at\s+(?:[\w.-]+@[\w.+-]+\/|[\w-]+\/\/)?([\w.$]+)\.handler\$([0-9a-z]+)\$([\w-]+)\$([\w$]+)\(([^)]*)\)/gim)
    );
    let hostClass = "", mixinMod = "", mixinMethod = "", mixinHandler = "";
    if (hf.length) {
      const pick = hf[0];
      hostClass = pick[1];
      mixinMod = pick[3];
      mixinMethod = pick[4];
      mixinHandler = `handler$${pick[2]}$${pick[3]}$${pick[4]}`;
    } else {
      // 没有 handler$ 帧时的后备：NPE 栈里第一个非原版 TRANSFORMER 模组帧
      const tf = Array.from(npeStack.matchAll(/TRANSFORMER\/([\w-]+)@([\w.+-]+)\/([\w.$]+)/g))
        .find((m) => m[1] !== "minecraft");
      if (tf) {
        mixinMod = tf[1];
        e.renderMixinModVer = cleanVersion(tf[2]);
        hostClass = tf[3];
      }
    }
    if (hostClass || mixinMod) {
      e.type = "render_mixin_npe";
      e.suspectPage = "npe-render";
      e.renderHostClass = hostClass;
      e.renderMixinMod = mixinMod;
      e.renderMixinMethod = mixinMethod;
      e.renderMixinHandler = mixinHandler;
      const npeM = t.match(/(?:Caused by:\s*)?java\.lang\.NullPointerException(?::\s*([^\n]+))?/i);
      if (npeM) e.npe = (npeM[1] || "").trim().slice(0, 220);
      const wrap = t.match(/(?:ReportedException|Description):\s*(Render Frame|Render thread|Unexpected error)/i)
        || t.match(/Unreported exception thrown!/i);
      if (wrap) e.renderCrashWrapper = wrap[0].trim().slice(0, 80);
      const pk = t.match(/Failed to handle packet\s+([A-Za-z0-9_$]+)/);
      if (pk) e.renderPacket = pk[1];
      // 从模组列表抽取版本：- modid version / TRANSFORMER/modid@version/
      const verOf = (id) => {
        if (!id) return "";
        const esc = id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        const m = t.match(new RegExp(`(?:^|\\n)\\s*-\\s*${esc}\\s+([\\w.+~-]+)`, "i"))
          || t.match(new RegExp(`TRANSFORMER/${esc}@([\\w.+-]+)/`, "i"));
        return m ? cleanVersion(m[1]) : "";
      };
      if (mixinMod && !e.renderMixinModVer) e.renderMixinModVer = verOf(mixinMod);
      // 宿主模组：在 mod 列表里找 id 出现在宿主类名里的条目
      const modEntries = Array.from(t.matchAll(/(?:^|\n)\s*-\s+([a-z][a-z0-9_-]{1,40})\s+([0-9][\w.+~-]*)/g))
        .map((m) => ({ id: m[1], version: cleanVersion(m[2]) }));
      const hostLower = hostClass.toLowerCase();
      const hostEntry = modEntries.find((x) => x.id.length >= 3 && hostLower.includes(x.id.toLowerCase()));
      if (hostEntry) {
        e.renderHostMod = hostEntry.id;
        e.renderHostModVer = hostEntry.version;
      }
      e.renderModelJsonWarning = /Failed to load model/i.test(t) && /MalformedJsonException/i.test(t);
    }
  }

  // 4.9l) classpath 里重复的 ASM
  if (!e.type && /duplicate ASM classes found on classpath/i.test(t)) {
    e.type = "duplicate_asm";
    const jars = Array.from(t.matchAll(/([\w.-]+\.jar)!?\/org\/objectweb\/asm\//g)).map((m) => m[1]);
    e.asmJars = Array.from(new Set(jars));
  }

  // 4.9l0) Mixin 配置初始化失败（日志同时点出配置文件缺 minVersion / 配置解析告警）
  if (!e.type && /MixinInitialisationError/i.test(t)
      && /Mixin config [^\n]+ does not specify "minVersion" property|token recognition error/i.test(t)) {
    e.type = "mixin";
    e.suspect = true;
    e.mixinInitError = true;
    delete e.suspectPage;
    const mcf = t.match(/MixinInitialisationError:\s*Error initialising mixin config\s+([\w.$-]+\.json)/i);
    if (mcf) {
      e.mixinConfig = mcf[1];
      e.mixinName = mcf[1];
      e.modId = mcf[1].replace(/\.mixins?\.json$/i, "").replace(/^mixins\./i, "").split(".")[0];
    }
    const cl2 = t.match(/The requested compatibility level JAVA_(\d+) could not be set\.\s*Level is not supported by the active JRE or ASM version \(Java ([\d.]+), ASM ([\d.]+)/i);
    if (cl2) {
      e.compatLevel = cl2[1];
      e.javaVersion = cl2[2];
      e.asmVersion = cl2[3];
    }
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

  // 4.9m2) 兼容补丁要的类在当前目标类所在模组里不存在（Mod loading crash）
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

  // 4.9m0) 崩溃报告：Mod loading failures have occurred
  //  - Failure message 里出现 “X is incompatible with Y” / “Currently, Y is ...” 才是互不兼容；
  //  - 否则只是相关模组在事件派发里自己抛了异常（如 UnsupportedOperationException），归为模组初始化崩溃。
  if (!e.type && modLoadingCrash) {
    const issues = [];
    // 按 “-- MOD x --” / “-- Mod loading issue for: x --” 标题切块，别用固定字符窗口：
    // Forge 的 Caused by 栈帧可能很长，Failure message 距离标题超过 1500 字符也能取到，
    // 同时不会跨到下一个模模块的头去
    const issueHeads = Array.from(t.matchAll(/^--\s*(?:Mod loading issue for:|MOD)\s*([\w.-]+)\s*--\s*$/gim));
    for (let hi = 0; hi < issueHeads.length; hi++) {
      const head = issueHeads[hi];
      const blockStart = head.index + head[0].length;
      const nextStart = hi + 1 < issueHeads.length ? issueHeads[hi + 1].index : t.length;
      const blockEnd = Math.min(nextStart, blockStart + 12000);
      const block = t.slice(blockStart, blockEnd);
      const fm = block.match(/Failure message:\s*([^\n]+)(?:\n\s*Currently,\s*([\w.-]+)\s+is\s*([^\n]+))?(?:[\s\S]{0,300}?The reason is:\s*([^\n]+))?/i);
      if (!fm) continue;
      issues.push({
        mod: head[1].trim(),
        message: fm[1].trim().slice(0, 200),
        currentMod: fm[2] ? fm[2].trim() : "",
        currentVer: fm[3] ? fm[3].trim() : "",
        reason: fm[4] ? fm[4].trim().slice(0, 200) : "",
        start: head.index,
        end: blockEnd,
      });
    }
    if (issues.length) {
      const conflict = issues.find((it) =>
        /incompatible with|is not compatible with|cannot be used (?:if|with)|cannot coexist|will not work (?:with|if)/i.test(it.message)
        || (it.currentMod && /^(?:below|above|or above|at least|older|newer)/i.test(it.currentVer) === false && /incompatible/i.test(it.message)),
      );
      if (conflict) {
        e.type = "mod_incompatible";
        e.incompatibleIssues = issues;
        e.modId = conflict.mod;
        e.otherMod = conflict.currentMod || "";
        e.otherVersion = conflict.currentVer || "";
        e.reason = conflict.reason || conflict.message;
      } else if (!(/has failed to load correctly/i.test(issues[0].message) && (/Failed to register automatic subscribers/i.test(t) || /ConcurrentModificationException/i.test(t)))) {
        // 单个模组在初始化事件里抛异常：带上异常类型、模组名和崩溃帧
        const it = issues[0];
        const issueSection = typeof it.start === "number" ? t.slice(it.start, it.end || it.start + 4000) : t;
        e.type = "mod_init_crash";
        e.modId = it.mod;
        e.modName = (it.message.match(/^([^(]+?)\s*\(/i) || [])[1]?.trim() || it.mod;
        e.failureMessage = it.message;
        const ver = issueSection.match(/Mod version:\s*([\w.+-]+)/i);
        if (ver) e.modVersion = ver[1];
        const ex = issueSection.match(/(?:Caused by 0:\s*|Exception message:\s*)(?:java\.lang\.)?([\w.$]+(?:Error|Exception))(?::\s*([^\n]*))?/i);
        if (ex) {
          e.initCauseClass = ex[1];
          e.initCauseKind = ex[1].split(".").pop();
          e.initCauseDetail = ex[2] ? ex[2].trim().slice(0, 200) : "";
        }
        const modFrames = Array.from(issueSection.matchAll(/^\s*at\s+TRANSFORMER\/([\w.-]+)@[\w.+-]+\/([\w.$]+)\.([\w$<>]+)\(/gm));
        const own = modFrames.find((f) => f[1].toLowerCase() === it.mod.toLowerCase()) || modFrames[0];
        if (own) {
          e.initFrame = `${own[2]}.${own[3]}()`;
          e.initFrameMod = own[1];
        } else {
          const skipFrame = /^(?:java|javax|jdk|sun|com\.mojang|net\.minecraft|net\.minecraftforge|net\.neoforged|cpw\.|org\.spongepowered|org\.objectweb|org\.lwjgl|com\.google|it\.unimi)/;
          const plainFrames = Array.from(issueSection.matchAll(/^\s+at\s+([\w.$]+)\.([\w$<>]+)\(([\w$]*\.java:\d+)\)[^\n]*$/gm));
          const modLower = it.mod.toLowerCase();
          const ownPlain = plainFrames.find((f) => f[0].toLowerCase().includes(modLower) && !skipFrame.test(f[1]));
          const fr = ownPlain || plainFrames.find((f) => !skipFrame.test(f[1]));
          if (fr) e.initFrame = `${fr[1]}.${fr[2]}(${fr[3]})`;
        }
        const mj = issueSection.match(/Mod file:\s*([^\n]*?([\w.+-]+\.jar))\s*$/im);
        if (mj) e.modJar = mj[2];
        e.mixinApplyFailed = /Mixin apply.*failed|MixinApplyError|InvalidInjectionException/i.test(t);
        if (issues.length > 1) e.otherIssues = issues.slice(1);
      }
    } else {
      const fm = t.match(/Failure message:\s*([^\n]+)/i);
      if (fm) e.failureMessage = fm[1].trim().slice(0, 160);
      e.mixinApplyFailed = /Mixin apply.*failed|MixinApplyError|InvalidInjectionException/i.test(t);
      // 如果是 Mixin 应用失败，交给后面的 Mixin 规则处理（否则会丢掉 modId/mixinName）
      const isMixinFailure = fm && /Mixin application of|Mixin apply|InvalidInjectionException|MixinTransformerError|Critical injection failure/i.test(fm[1]);
      if (!isMixinFailure) e.type = "mod_load_failed";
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
  if (!e.type && /Invalid module name/i.test(t) && /ModDirTransformerDiscoverer|automatic module|SimpleJarMetadata|Jar\.computeDescriptor|ModuleDescriptor\.newAutomaticModule/i.test(t)) {
    e.type = "invalid_module_name";
    const im = t.match(/Invalid module name:\s*'([^']*)'\s+is not a Java identifier/i);
    e.invalidModuleName = im ? im[1] : "";
    const lm = t.match(/Loading mod:\s*([^\n]+\.jar)/i);
    if (lm) e.jarName = lm[1].trim();
    // 栈帧里有没有说明出错发生在哪个扫描阶段（启动器/加载器/模组目录）
    if (/ModDirTransformerDiscoverer\.(?:visitFile|scan|candidates)/i.test(t)) e.scanStage = "ModDirTransformerDiscoverer";
  }

  // 4.9o2) ASM 读取 class 失败（通常同时伴随坏 jar）
  const asmInvalidClass = /Invalid class file[\s\S]{0,300}?java\.lang\.IllegalArgumentException/i.test(t)
    || /java\.lang\.IllegalArgumentException[\s\S]{0,300}?Invalid class file/i.test(t);
  if ((!e.type || e.type === "loader_too_old") && (/Unable to read a class file correctly/i.test(t)
    || (asmInvalidClass && /org\.objectweb\.asm\.ClassReader\.<init>/i.test(t)))) {
    e.type = "asm_parse";
    if (asmInvalidClass) {
      e.asmInvalidClass = true;
      const ae = t.match(/(java\.lang\.IllegalArgumentException[^\n]*)/);
      if (ae) e.asmErrorLine = ae[1].trim().slice(0, 120);
    }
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
  if ((!e.type || e.type === "zip_corrupt" || (e.type === "version_mismatch" && modJarReadFail)) && /zip file is empty|zip END header not found|invalid LOC header|invalid CEN header|probably a corrupt zip|Error:\s*Invalid or corrupt jarfile/i.test(t)) {
    e.type = "zip_corrupt";
    const rf = t.match(/Failed to read Jar file\s+([^\n]+?)\s+in mods directory/i);
    if (rf) {
      e.file = rf[1].trim();
      e.files = [e.file];
    }
    e.zipEnd = /zip END header not found/i.test(t);
    const jf = t.match(/Error:\s*Invalid or corrupt jarfile\s+([^\r\n]+)/i);
    if (jf) e.zipJarfile = jf[1].trim().slice(0, 260);
    // 是否在 Forge scanMods 阶段就抛出（游戏还没开始加载）
    e.zipScan = /AbstractJarFileModLocator\.scanMods|ModDiscoverer\.discoverMods|beginModScan|ModDirTransformerDiscoverer|SecureJar\.from/i.test(t);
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
      const ul = tail.match(/Caused by:\s*(?:java\.lang\.)?UnsatisfiedLinkError:\s*([^\r\n]+)/i)
        || tail.match(/(?:java\.lang\.)?UnsatisfiedLinkError:\s*([^\r\n]+)/i);
      if (ul) {
        e.entryUnsatisfiedLink = ul[1].trim().slice(0, 300);
        const libFile = e.entryUnsatisfiedLink.match(/([^\s/:]+\.so)\b/);
        if (libFile) e.entryNativeLib = libFile[1];
        const miss = e.entryUnsatisfiedLink.match(/library\s+"([^"]+)"\s+not found/i);
        if (miss) e.entryMissingSo = miss[1];
        const idx2 = tail.indexOf(ul[0]);
        const after2 = idx2 >= 0 ? tail.slice(idx2, idx2 + 1200) : "";
        const frames2 = Array.from(after2.matchAll(/^\s*at\s+(?:knot\/\/)?([\w.$]+)\.([\w$<>]+)\([^)]*\)/gm));
        const useful = frames2.find((m) => !/^(?:java\.|javax\.|jdk\.|sun\.|com\.nativeutils\.|net\.fabricmc\.|net\.minecraft\.)/.test(m[1]));
        if (useful) e.entryNativeFrame = `${useful[1]}.${useful[2]}`;
      }
      const noiseLibs = Array.from(new Set(Array.from(t.matchAll(/lib(opus4j|rnnoise4j|speex4j|lame4j)\b/gi)).map((m) => m[1])));
      if (noiseLibs.length) {
        e.entryNoiseLibs = noiseLibs;
        if (/UnsatisfiedLinkError:[^\n]*lib(?:opus4j|rnnoise4j|speex4j|lame4j)[^\n]*library "libm\.so\.6" not found/i.test(t)) {
          e.entryNoiseMissingSo = "libm.so.6";
        }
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
      // 当前游戏版本 & 这个模组在依赖树里声明的 MC 版本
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
  const bootClassPathFail = /Error occurred during initialization of VM[\s\S]{0,400}?Failed setting boot class path|Failed setting boot class path[\s\S]{0,400}?Error occurred during initialization of VM/i.test(t);
  if ((!e.type || (bootClassPathFail && e.type === "config_parse")) && /Error occurred during initialization of VM/i.test(t)) {
    if (/NoClassDefFoundError:\s*java\/lang\/Object/i.test(t)) {
      e.type = "jvm_broken";
      const ins = t.match(/^# Instance:\s*(.+)$/im);
      if (ins) e.instance = ins[1].trim();
    } else if (bootClassPathFail) {
      e.type = "jvm_broken";
      e.bootClassPathFailed = true;
      const ins = t.match(/^# Instance:\s*(.+)$/im);
      if (ins) e.instance = ins[1].trim();
      delete e.suspectPage;
      delete e.configError;
      delete e.configPath;
      delete e.configFile;
      delete e.configMod;
      delete e.configType;
      delete e.configKind;
    } else if (/Could not find agent library instrument|Module java\.instrument may be missing|Can't find dependent libraries/i.test(t)) {
      e.type = "jvm_broken";
      e.javaModule = "java.instrument";
      const ins = t.match(/^# Instance:\s*(.+)$/im);
      if (ins) e.instance = ins[1].trim();
    }
  }

  // 4.10h2) Java 运行时目录里缺核心库（JLI 阶段找不到 libjava.so / Java SE Runtime Environment）
  // 常见于启动器指向的 java 目录被删/被裁剪，或运行时不完整；此时连 VM 都没起来
  if (!e.type && /Could not find Java SE Runtime Environment|Error:\s*could not find (?:libjava|java|jli)[\w.]*\.(?:so|dll|dylib)/i.test(t)) {
    e.type = "jvm_broken";
    e.javaSeMissing = true;
    const rt = t.match(/Java Runtime:\s*([^\n]+)/i);
    if (rt) e.javaRuntime = rt[1].trim();
    const mi = t.match(/Minecraft Info:\s*([^\n]+)/i);
    if (mi) e.mcVersion = mi[1].trim();
    const mv = t.match(/Missing (lib[\w.]+\.(?:so|dll|dylib))/i);
    if (mv) e.javaSeLib = mv[1];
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
      // "Invalid maximum heap size: -Xmx8396M / The specified size exceeds the maximum representable size"
      // 不是参数名写错，而是当前 JVM 的位数（常见 32 位 Java）装不下这么大的堆
      if (/Invalid maximum heap size/i.test(t)) e.jvmHeapInvalid = true;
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
      e.jvmMemArgs = Array.from(new Set((t.match(/-Xm[sx]\d+[KMGTP]?/gi) || []).map((x) => x)));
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
  if (!e.type && /waiting for VK semaphore|VK semaphore: Queue/i.test(t)) {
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
    const vbl = t.match(/Backend failure (?:message|reason):\s*([^\n]+)/i);
    if (vbl) {
      e.vkMessage = vbl[1].trim().slice(0, 160);
      e.vkBackendRaw = vbl[0].trim().slice(0, 200);
    }
    const vf = t.match(/at\s+(?:[\w-]+\/\/)?([\w.$]*VulkanBackend\.findPhysicalDevice)\(/);
    if (vf) e.vkFrame = vf[1];
    const pl = t.match(/Failed to find or load pipeline\s+([\w:./-]+)/i);
    if (pl) e.pipelineId = pl[1];
    const spv = t.match(/A required function is missing:\s*([\w$]+)/i);
    if (spv) e.vkSpvMissing = spv[1];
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

  // 4.11a2d2) 两个模块导出同一个包给目标类所在模组（Split package，常见于 Sodium 0.8 beta 拆分模块）
  // 两种句式：
  //   1) Modules A and B export package P to module T
  //   2) Module T contains package P, module M exports package P to T   （M 是导出方，T 是同时自带的模组）
  if (!e.type) {
    const sp = t.match(/java\.lang\.module\.ResolutionException:\s*Modules\s+([\w.]+)\s+and\s+([\w.]+)\s+export package\s+([\w.${}-]+)\s+to module\s+([\w.]+)/i);
    if (sp) {
      e.type = "module_split_package";
      e.splitModA = sp[1];
      e.splitModB = sp[2];
      e.splitPackage = sp[3];
      e.splitTarget = sp[4];
    }
    if (!e.type) {
      const cp = t.match(/java\.lang\.module\.ResolutionException:\s*Module\s+([\w.]+)\s+contains package\s+([\w.${}-]+),\s*module\s+([\w.]+)\s+exports package\s+([\w.${}-]+)\s+to\s+([\w.]+)/i);
      if (cp) {
        e.type = "module_split_package";
        // 目标是被同时导入的模组 T；两边是 T 和导出方 M
        e.splitTarget = cp[1];
        e.splitPackage = cp[2];
        e.splitModA = cp[1];
        e.splitModB = cp[3];
        e.splitMode = "contains";
      }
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
      e.suspectPage = cj[1].split(/\s*,\s*/).filter(Boolean).length > 1 ? "ioexception" : "filenotfoundexception";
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

  // 4.11a) 创建模组实例失败：模组主类缺少无参构造函数（NoSuchMethodException: Xxx.<init>()）
  // 这是模组自身打包/构建问题，和游戏注册表、存档无关
  if (!e.type || e.type === "mod_no_ctor" || e.type === "registry_object_missing") {
    // 两种写法：日志里的 "Failed to create mod instance. ModID: x" + NoSuchMethodException，
    // 或崩溃报告里的 "-- MOD x --" + "Failure message: ... has failed to load correctly" + NoSuchMethodException
    const fm0 = t.match(/Failed to create mod instance\.\s*ModID:\s*([\w.-]+)[\s\S]{0,600}?NoSuchMethodException:\s*([\w.$]+)\.<init>\(\)/i)
      || t.match(/-- MOD ([\w.-]+) --[\s\S]{0,400}?Failure message:\s*([^\n]+)[\s\S]{0,200}?NoSuchMethodException:\s*([\w.$]+)\.<init>\(\)/i);
    if (fm0) {
      if (e.type === "registry_object_missing") {
        delete e.regObject; delete e.regClass; delete e.regJar; delete e.regMod;
      }
      e.type = "mod_no_ctor";
      e.modId = fm0[1];
      e.noCtorClass = fm0[fm0.length - 1];
      if (fm0[2] && /failed to load correctly/i.test(fm0[2])) e.failureMessage = fm0[2].trim().slice(0, 160);
      const mf = t.match(/-- MOD [\w.-]+ --[\s\S]{0,400}?Mod File:\s*([^\n]+?\.jar)/);
      if (mf) e.modJar = mf[1].split(/[\\/]/).pop();
    }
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
  // 模型/配置解析错误只是启动早期的资源警告，出现 hs_err 原生崩溃时它不是真正导致退出的原因
  if (["model_parse", "config_parse"].includes(e.type)
    && /#\s*A fatal error has been detected by the Java Runtime Environment|Problematic frame:\s*\n#/i.test(t)) {
    delete e.type; delete e.modelResource; delete e.modelError; delete e.modelId;
    delete e.configFile; delete e.configError; delete e.configType; delete e.configMod;
    delete e.suspectPage;
  }
  if (!e.type) {
    // 日志被截断拼接时，“Problematic frame:” 的下一行可能夹着别的时间戳行，
    // 所以先在后一段里找真正的帧行（C [libxxx.so+0x...] / J ... / v ...）
    let pf = null;
    for (const mm of t.matchAll(/Problematic frame:/gi)) {
      const blk = t.slice(mm.index, mm.index + 1200);
      const f = blk.match(/^#\s*([A-Z])\s+\[([^\]+]+?)(?:\+([^\]]+))?\](?:\s+[^\n]*)?$/m);
      if (f) { pf = f; break; }
      const bare = blk.match(/^#\s*([A-Z])\s+(0x[0-9a-f]+)(?:\s+[^\n]*)?$/mi);
      if (bare) { pf = [bare[0], bare[1], bare[2], ""]; break; }
    }
    const pfBlock = (t.match(/Problematic frame:/i) || { index: -1 }).index >= 0
      ? t.slice(t.match(/Problematic frame:/i).index, t.match(/Problematic frame:/i).index + 1200) : "";
    let javaFrame = null;
    if (!pf) {
      javaFrame = pfBlock.match(/^#\s*([jJvV])\s+(.+?)\s*$/m);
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
      // Java frames 里第一行可能不是 JIT 帧：解释执行的 j 帧也可能没有帧号（j  jdk.internal...）
      const jf = t.match(/Java frames:[^\n]*\n(?:[^\n]*\n){0,3}?\s*[jJ]\s+(?:\d+\s+)?(?:c[12]\s+)?([^\n]*)/);
      if (jf) {
        const fm = jf[1].match(/((?:[a-z][\w$]*\.)+[\w$]+)(?:\+0x[0-9a-f]+)?(?:\.[\w$<>]+)?/i);
        if (fm) e.javaStackTop = fm[0];
      }
      if (pf) {
        e.nativeKind = pf[1];
        e.nativeModule = pf[2].trim();
        e.nativeOffset = (pf[3] || "").trim();
      } else {        e.nativeKind = javaFrame[1];
        e.nativeModule = javaFrame[2].trim();
        e.nativeOffset = "";
        e.javaFrame = true;
        e.javaFrameKind = javaFrame[1];
        const jmTail = javaFrame[2].match(/\s([A-Za-z][\w.-]*)@([\w.+-]+)\s*$/);
        if (jmTail) e.javaFrameMod = `${jmTail[1]}@${jmTail[2]}`;
        // hs_err 的 “J <id> c1/c2 <类.方法>` 帧：崩溃在 JIT 编译出来的代码里，属于 JVM 编译器问题，
        // 通常由相关模组的代码在编译后被错误优化触发，模组名从帧里的类名提取
        if (/^J\b/.test(e.nativeKind)) {
          e.jitFrame = true;
          e.jitCompiler = /^J\s+\d+\s+c1\b/i.test(e.nativeModule) ? "C1" : "C2";
          const jm = e.nativeModule.match(/((?:[a-z][\w$]*\.)+[\w$]+)(?:\.[\w$<>]+)?\(/);
          if (jm) {
            e.jitClass = jm[1];
            e.jitTopPackage = jm[1].split(".")[0];
            // 崩溃帧是原版 Minecraft / Mojang 类：不是模组，不能把包名前缀当模组名去查
            if (/^(?:net\.minecraft|com\.mojang)\./i.test(jm[1])) {
              e.jitVanilla = true;
              delete e.jitTopPackage;
            }
          }
        }
      }
      const gt = t.match(/Current thread[^\n]*?"(G1 Conc#\d+|G1 [A-Z][^"]*|GC Thread#\d+)"[^\n]*/);
      if (gt) e.gcThread = gt[1];
      if (/SurfaceException:\s*Cannot acquire minimized window/i.test(t)) e.surfaceWarn = true;
      const sig = t.match(/\b(SIGILL|SIGSEGV|SIGABRT|SIGBUS)\b/);
      if (sig) e.signal = sig[1];
      // hs_err 里的崩溃线程名和已经运行的时长，用于判断是启动阶段还是进游戏之后崩的
      const ct = t.match(/Current thread[^\n]*?:\s*\n?\s*JavaThread\s+"([^"]+)"/) || t.match(/Current thread[^\n]*?"([^"]+)"/);
      if (ct) e.hsThread = ct[1];
      const el = t.match(/elapsed time:\s*[\d.]+\s*seconds\s*\((\d+d \d+h \d+m \d+s)\)/i);
      if (el) e.hsElapsed = el[1];
      const jreLine = t.match(/#\s*JRE version:\s*([^\n]+)/);
      if (jreLine) e.hsJre = jreLine[1].trim();
      const lp = t.match(/The last pc belongs to\s+([\w.]+)/i);
      if (lp) e.lastPcInvoke = lp[1];
      e.hsHasJavaFrames = /^Java frames:/m.test(t);
      e.hsNativeOnlyBare = /Native frames:[^\n]*\n\s*C\s+0x[0-9a-f]+\s+\(no source info available\)\s*(?:\n|$)/i.test(t) && !e.hsHasJavaFrames;
      // 路径里可能含空格（如 /storage/.../versions/机械动力 航空学/hs_err_pid1.log），按行取最后一个 hs_err 路径
      const hf = t.match(/(?:\/|[A-Za-z]:\\)[^\n]*?hs_err_pid\d+\.log/) || t.match(/(?:\/|[A-Za-z]:\\)[^\s]*?hs_err_pid\d+\.log/);
      if (hf) e.hsErrPath = hf[0];
      const mx = t.match(/-Xmx(\d+)([MG])/i);
      if (mx) e.xmxMB = mx[2].toUpperCase() === "G" ? Number(mx[1]) * 1024 : Number(mx[1]);
      if (/Current thread[^\n]*C2 CompilerThread|Current CompileTask:\s*\nC2:/i.test(t)) {
        e.jitCompiler = "C2";
        const task = t.match(/Current CompileTask:\s*\nC2:[^\n]*?([\w.$]+::[\w$<>]+)/);
        if (task) {
          e.compileTask = task[1];
          const cls = task[1].slice(0, task[1].indexOf("::"));
          // 编译线程只说明“崩在编译过程中”，不能据此排除模组。
          // 只有 Current CompileTask 的完整类名足以区分 JDK、原版类和待查的非 JDK 类；
          // 单段混淆类名（如 din::a）保留原文，不猜它属于哪个模组。
          if (/^(?:java|javax|jdk|sun|com\.sun|jdk\.internal)\b/.test(cls)) {
            e.compileTaskScope = "jdk";
          } else if (/^(?:net\.minecraft|com\.mojang)\b/.test(cls)) {
            e.compileTaskScope = "vanilla";
          } else if (/^(?:net\.fabricmc|net\.minecraftforge|net\.neoforged|cpw\.mods|org\.spongepowered)\b/.test(cls)) {
            e.compileTaskScope = "loader";
          } else if (cls.includes(".")) {
            e.compileTaskScope = "mod";
            e.compileTaskClass = cls;
          } else {
            e.compileTaskScope = "unknown";
          }
        }
      }
      if (/libmobileglues|MobileGlues/i.test(t)) e.mobileGlues = true;
      // MobileGlues + ANGLE 崩溃：崩溃前的 Java 调用帧里来自哪个模组（Native frames 段里的 j 帧）
      // ANGLE 库或系统 GLES 驱动库（libGLESv2_mtk / libGLESv2_adreno / libGLESv2_mali …）崩溃时，
      // 都从 Native frames 段找崩溃前最后一个来自模组的 Java 帧，方便玩家定位是谁触发的
      if (/^lib(?:GLESv2|GLESv1|EGL)_(?:angle|mtk|adreno|mali|powervr|sgx|img)/i.test((pf && pf[2]) || "")) {
        const nfStart = t.search(/Native frames:/i);
        if (nfStart >= 0) {
          const nfBlk = t.slice(nfStart, nfStart + 4000);
          for (const jf of nfBlk.matchAll(/^\s*[jJ]\s+([a-z][\w$]*(?:\.[\w$]+){2,})\./gm)) {
            if (!/^(?:org\.lwjgl|com\.mojang|net\.minecraft|java|sun|com\.mojang\.blaze3d)/.test(jf[1])) {
              e.angleCallerClass = jf[1];
              // 帧行尾部会写模组 id（如 "xaerominimap@26.4.2"），玩家能直接认出来
              const line = nfBlk.slice(nfBlk.indexOf(jf[0])).split("\n")[0];
              const m = line.match(/\b([a-z][\w-]{2,})@[\d.]/);
              if (m) e.angleCallerJar = m[1];
              break;
            }
          }
        }
      }
      // macOS 的 OpenGL 框架（/System/Library/Frameworks/OpenGL.framework 下的 GLEngine.bundle）：
      // 苹果已废弃 OpenGL，这个实现只是把 GL 调用转成 Metal，崩溃在这里是图形栈的问题
      if (/GLEngine\.bundle|\/OpenGL\.framework\//i.test(t)) e.macGlFramework = true;
      if (/\buname:\s*Darwin\b/i.test(t) || /\bDarwin \d+\.\d+\.\d+/i.test(t)) e.macOs = true;
      const macHost = t.match(/^Host:\s*"([^"]+)"\s*(\w+),\s*(\d+) cores,\s*(\d+G),\s*Darwin ([\d.]+),\s*(macOS [^\n]+)$/m);
      if (macHost) {
        e.macModel = macHost[1];
        e.macCores = macHost[3];
        e.macMem = macHost[4];
        e.macOsVersion = macHost[6].trim();
      }
      const cpuBrand = t.match(/^machdep\.cpu\.brand_string:\s*([^\n]+)$/m);
      if (cpuBrand) e.cpuBrand = cpuBrand[1].trim();
      const glr = t.match(/OpenGL Renderer:\s*([^\n]+)/i);
      if (glr) e.glRenderer = glr[1].trim();
      const glv = t.match(/OpenGL Version:\s*([^\n]+)/i);
      if (glv) e.glVersion = glv[1].trim();
      if (/modernui/i.test(t)) e.modernui = true;
      if (/libinstrument/i.test(e.nativeModule || "")) {
        e.agentCrash = true;
        const agents = [];
        const re = /-javaagent:\/?\S*?\/([^/\s]+\.jar)/g;
        let am;
        while ((am = re.exec(t)) !== null) agents.push(am[1]);
        if (agents.length) e.agents = Array.from(new Set(agents));
        // 崩溃栈里如果出现模组帧，说明是模组调用 JVM 插桩接口触发，不能笼统归给启动器
        for (const line of t.split("\n")) {
          if (!/^\s*[jJ]\s+/.test(line)) continue;
          const tail = line.match(/\s([a-z][\w.-]*)@([\w.+-]+)\s*$/);
          if (!tail) continue;
          if (/^(?:java|jdk|sun|com\.mojang|net\.minecraft|org\.lwjgl|cpw\.mods|net\.minecraftforge)/.test(tail[1])) continue;
          const fm = line.match(/^\s*[jJ]\s+([a-z][\w$]*(?:\.[\w$]+)+)\.([\w$<>]+)\(/);
          e.agentCaller = {
            id: tail[1],
            ver: tail[2],
            frame: fm ? `${fm[1].split(".").pop()}.${fm[2]}` : "",
          };
          break;
        }
        const apiCands = Array.from(t.matchAll(/\bInstrumentationImpl\.(\w+)/g), (m) => m[1]);
        const apiName = apiCands.find((n) => !/0$/.test(n)) || apiCands[0];
        if (apiName) e.agentApi = apiName;
      }
    }
  }

  // 4.11d) 关闭游戏时看门狗超时
  if ((!e.type || e.type === "config_parse") && /Client shutdown from post-main|Client shutdown from window close callback|ClientShutdownWatchdog|Client shutdown watchdog/i.test(t)) {
    e.type = "shutdown_watchdog";
    delete e.suspectPage;
    delete e.configError;
    delete e.configPath;
    delete e.configFile;
    delete e.configMod;
    delete e.configType;
    delete e.configKind;
    const dims = Array.from(t.matchAll(/Saving chunks for level '[^']*'\/([\w:]+)/g), (m) => m[1]);
    if (dims.length) e.lastDimension = dims[dims.length - 1];
    const wi = t.search(/Client shutdown from post-main|Client shutdown from window close callback|ClientShutdownWatchdog|Client shutdown watchdog/i);
    const wseg = wi >= 0 ? t.slice(wi, wi + 2500) : t;
    const wd = wseg.match(/Description:\s*([^\n]+)/i) || t.match(/Description:\s*(Client shutdown[^\n]*)/i);
    if (wd) e.watchdogDesc = wd[1].trim().slice(0, 160);
    const we = wseg.match(/java\.lang\.Error:\s*([^\n]+)/i) || t.match(/java\.lang\.Error:\s*(Watchdog[^\n]*)/i);
    if (we) e.watchdogError = we[1].trim().slice(0, 160);
    const wt = t.match(/\[([^\]]*Client shutdown watchdog[^\]]*)\/(?:FATAL|ERROR)\]/i);
    if (wt) e.watchdogThread = wt[1].trim();
  }

  // 4.11d) hs_err Internal Error（没有 Problematic frame）
  if (!e.type && /#\s*Internal Error \(/i.test(t) && /(?:fatal error|A fatal error has been detected|hs_err)/i.test(t)) {
    e.type = "native_crash";
    const ie = t.match(/#\s*Internal Error \(([^)]+)\)[^\n]*\n?#?\s*(?:fatal error:\s*)?([^\n]*)/i);
    if (ie) e.internalError = `${ie[1]}${ie[2] ? `: ${ie[2].trim()}` : ""}`;
    const sig = t.match(/#\s*(SIGILL|SIGSEGV|SIGABRT|SIGBUS)\b/i);
    if (sig) e.signal = sig[1].toUpperCase();
  }

  // 4.11e) Fabric Renderer API 渲染插件尚未注册就被取用（常见于 Iris/渲染模组版本不匹配）
  if (!e.type && /UnsupportedOperationException:\s*Attempted to retrieve active rendering plug-in before one was registered/i.test(t)) {
    e.type = "renderer_plugin";
    const rm = t.match(/UnsupportedOperationException:\s*([^\n]+)/i);
    if (rm) e.pluginMessage = rm[1].trim();
    const api = t.match(/(fabric-renderer-api-v\d+)[^\n]{0,80}?(\d+\.\d+\.\d+[\w.+-]*)/i);
    if (api) {
      e.pluginApi = api[1];
      e.pluginApiVer = api[2];
    } else if (/fabric-renderer-api-v\d+/i.test(t)) {
      e.pluginApi = (t.match(/fabric-renderer-api-v\d+/i) || [])[0];
    }
    const irisRow = t.match(/^\s*([^\n|]+?)\s*\|\s*(iris)\s*\|\s*([^|\n]+?)\s*\|/im);
    if (irisRow) {
      e.pluginIris = irisRow[2].toLowerCase();
      e.pluginIrisVer = irisRow[3].trim();
    } else if (/\biris\b/i.test(t)) {
      e.pluginIris = "iris";
      const iv = t.match(/iris[^\n]{0,40}?(\d+\.\d+\.\d+[\w.+-]*)/i);
      if (iv) e.pluginIrisVer = iv[1];
    }
    const fr = t.match(/\bat\s+(?:knot\/\/)?([\w.$]+)\.(handler\$[^(\s]*\$fabric-renderer-api-v\d+\$[^(\s]*)\(/i);
    if (fr) {
      e.pluginCallClass = fr[1].split(".").pop();
      e.pluginCallMethod = fr[2];
    }
    e.suspectPage = "unsupportedoperationexception";
  }

  // 4.12) GL 帧缓冲不支持（常见于 Krypton + stencil）
  const glCheck = t.match(/glCheckFramebufferStatus returned (?:unknown )?status:(\d+)/i);
  const glStatusBad = glCheck && glCheck[1] !== "36053" && glCheck[1] !== "0";
  if (!e.type && (/GL_FRAMEBUFFER_UNSUPPORTED/i.test(t) || glStatusBad)) {
    e.type = "gl_framebuffer";
    if (glStatusBad) {
      e.glStatus = glCheck[1];
      e.glRaw = glCheck[0].trim();
    }
    const ei = /GL_FRAMEBUFFER_UNSUPPORTED/i.test(t)
      ? t.search(/GL_FRAMEBUFFER_UNSUPPORTED/i)
      : t.search(/glCheckFramebufferStatus returned/i);
    const tail = t.slice(ei, ei + 1800);
    // 先找显式的 TRANSFORMER 包装，再退回扫描栈里第一个非原版调用者
    const tr = tail.match(/TRANSFORMER\/([\w-]+)@[^\n]*?\/([\w$]+(?:\.[\w$]+)+)\.([\w$<>]+)\(/);
    if (tr) {
      e.glMod = tr[1];
      e.glCaller = tr[2];
      e.glClass = tr[2].split(".").pop();
    } else {
      const skipPkg = /^(?:java|javax|jdk|sun|net\.minecraft|com\.mojang|org\.lwjgl|it\.unimi|org\.spongepowered|net\.fabricmc|org\.quiltmc|com\.llamalad7|net\.neoforged|cpw\.|net\.minecraftforge)\./;
      for (const s of tail.matchAll(/\n\s*at\s+(?:[\w-]+\/\/)?((?:[\w$]+\.)+[\w$]+)\.([\w$<>]+)\(([^\n]*)/g)) {
        if (skipPkg.test(s[1])) continue;
        e.glCaller = s[1];
        e.glClass = s[1].split(".").pop();
        const jm = s[3].match(/~\[([^\]]+?\.jar)/) || s[3].match(/~\[([\w.-]+):[^\]]+\]/);
        const parts = s[1].split(".");
        if (jm) e.glMod = /\.jar$/i.test(jm[1]) ? modFromJar(jm[1]) : jm[1];
        else if (parts[0] === "com" && parts[1] === "simibubi") e.glMod = "create";
        else if (parts[0] === "net" && parts[1] === "createmod") e.glMod = "create";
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

  // 4.12a2) 启动时建帧缓冲失败：GL_FRAMEBUFFER_INCOMPLETE_ATTACHMENT
  // 常见于移动端渲染器（MobileGlues / SFPEW / ANGLE）对 RGBA 附件格式支持不全，
  // 原版 MainTarget 初始化就抛 RuntimeException，游戏进不了主菜单
  // 从包名取模组 id：默认取第二段（org.mtr.core.* → mtr），
  // 但 com/io/github 这类前缀后面常跟作者名（xyz.phanta.tconevo.* → tconevo），这时继续往后找
  const pickModId = (parts) => {
    const skip = new Set(["com", "net", "org", "io", "dev", "me", "cn", "top", "xyz", "moe", "github", "gitlab", "evening", "mc", "libraries"]);
    const pkgSegs = parts.filter((p2, i) => i > 0 && i < parts.length - 1 && /^[a-z][a-z0-9_]*$/.test(p2) && !skip.has(p2));
    if (!pkgSegs.length) return parts[1];
    // org.mtr.core.* → mtr（第二段）
    // xyz.phanta.tconevo.* / io.github.xxx.* → 前缀段后紧跟的是作者名，模组 id 再往后一段
    const rootPrefix = new Set(["xyz", "moe", "github", "gitlab", "evening", "mc", "libraries"]);
    if (rootPrefix.has((parts[0] || "").toLowerCase()) && pkgSegs.length > 1) return pkgSegs[1];
    return pkgSegs[0];
  };
  if (!e.type && /GL_FRAMEBUFFER_INCOMPLETE_ATTACHMENT/i.test(t)) {
    e.type = "gl_framebuffer";
    e.glFbIncomplete = true;
    const ap = t.match(/Backend API:\s*([^\n]+)/);
    if (ap) e.backendApi = ap[1].trim();
    const rn = t.match(/\bARM\s*\(([^)]+)\)/);
    if (rn) e.rendererHint = rn[1].trim();
    const dm = t.match(/Description:\s*([^\n]+)/);
    if (dm) e.fbDesc = dm[1].trim();
    // GL debug 里报的格式不合法，能说明是渲染器没实现该组合
    e.fbGlDebug = (t.match(/OpenGL debug message[^\n]*message='([^']+)'/g) || [])
      .map((x) => (x.match(/message='([^']+)'/) || [])[1])
      .filter(Boolean)
      .slice(0, 3);
    const cls = t.match(/at\s+([\w.$]+)\.[\w$<>]+\([^)]*\)[^\n]*GL_FRAMEBUFFER_INCOMPLETE_ATTACHMENT|GL_FRAMEBUFFER_INCOMPLETE_ATTACHMENT[\s\S]{0,600}?\n\s*at\s+([\w.$]+)\./);
    const c0 = (cls && (cls[1] || cls[2])) || "";
    if (c0 && /^com\.mojang\.blaze3d|^net\.minecraft\./i.test(c0)) e.fbCallerVanilla = true;
    e.fbHasMainTarget = /MainTarget/.test(t);
  }

  // 4.12b) 创建 GL fence 失败（常见于 Android 的 ANGLE/渲染器后端）
  if (!e.type && /Failed to create fence object/i.test(t)) {
    e.type = "fence_object";
    if (/\[ANGLE\]\s*Vulkan error/i.test(t)) e.angleVulkan = true;
    const ff = t.match(/at\s+([\w.$]+)\.handler\$[\w$]+\$(\w+)\$postRender\(/);
    if (ff) { e.fenceHost = ff[1]; e.fenceMod = ff[2]; }
  }

  // 4.10a0) Android 启动器加载 Java 运行时库失败：dlopen failed: cannot locate symbol "JVM_..."
  // 这些 JVM_/JNU_ 符号由 libjvm.so 导出，找不到说明启动器指向的 Java 运行时文件之间版本不一致
  if ((!e.type || (e.type === "jvm_broken" && !e.javaNativeMismatch)) && /DLOPEN:[\s\S]*dlopen failed:\s*cannot locate symbol/i.test(t)) {
    const dl = t.match(/DLOPEN:\s*([^\n]*?)\s*,\s*failed\s*\(\s*dlopen failed:\s*cannot locate symbol\s+"([^"]+)"[^\n]*\)/i);
    if (dl) {
      const lib = (dl[1].match(/([\w.-]+\.(?:so|dll|dylib))/i) || [])[1] || "";
      if (/^(?:libjava|libnet|libnio|libawt|libfontmanager|libjdwp|libjimage|libinstrument|libmanagement|libzip|libverify)\./i.test(lib)) {
        e.type = "jvm_broken";
        e.javaNativeMismatch = true;
        e.javaNativeSymbol = `dlopen failed: cannot locate symbol "${dl[2]}"`;
        e.javaNativeClass = "libjvm.so";
        e.javaNativeMethod = dl[2];
        if (lib) e.javaNativeLib = lib;
        e.javaSeMissing = false;
      }
    }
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
    // 优先选带绝对路径的 UnsatisfiedLinkError（.../xxx.so: dlopen failed），
    // 避免把日志前面非致命的 Caused by（如 HIDAPI 的 libudev）当成主因
    let pathErr = null;
    const peRe = /(?:java\.lang\.)?UnsatisfiedLinkError:\s*((?:(?:[A-Za-z]:[\\/])|\/)[^\n:]*?\.(?:so(?:\.\d+)*|dll|dylib))(?=\s*:)/gi;
    let pe;
    while ((pe = peRe.exec(t)) !== null) pathErr = pe;
    // Java 自带 AWT 等本地库缺文件：no awt in system library path: <java bin>
    const noAwt = t.match(/UnsatisfiedLinkError:\s*no\s+([\w.-]+)\s+in\s+system library path(?::\s*([^\n]*))?/i);
    m = dyn ? null : (noAwt
      || pathErr
      || t.match(/Failed to locate library:\s*([^\s\]'"()]+\.(?:dylib|so(?:\.\d+)*|dll))/i)
      || t.match(/UnsatisfiedLinkError:\s*((?:[A-Za-z]:)?[^\n]*?\.(?:dylib|so(?:\.\d+)*|dll))/i)
      || t.match(/UnsatisfiedLinkError[\s\S]{0,200}?library "([^"]+)"/i)
      || t.match(/UnsatisfiedLinkError[\s\S]{0,120}?Can't load library:?\s*([^\n]+)/i));
    if (dyn) {
      // Android/FCL 上的 LWJGL 桌面版 DynamicLinkLoader 缺少 ndlerror 符号（libc.so.6），
      // 这是平台差异的启动期警告：后面还有致命崩溃时它不是主因
      const androidNdl = /libc\.so(?:\.\d+)*/i.test(dyn[1])
        && (/Java_org_lwjgl_system_linux_DynamicLinkLoader_ndlerror/i.test(dyn[2] || "")
          || /dlopen failed:\s*library "libc\.so(?:\.\d+)*" not found/i.test(dyn[2] || ""))
        && /Android SDK:|FCL Version Code|com\.tungsten\.fcl|ZALITH_VERSION_CODE|com\.movtery\.zalith/i.test(t);
      // 只认真正独立的后续致命崩溃；libc.so.6 自身崩溃的崩溃报告也常写 Description: Initializing game，
      // 不能只凭这一行就把 native_lib 让给后面的错误。WARN 级的 Mixin 失败只是噪声，必须是 FATAL 或带崩溃报告标记。
      const fatalMixin = /\[[^\]]*\bFATAL\b[^\]]*\][^\n]*Mixin apply failed[^\n]*(?:Invalid\w*Exception|MixinApplyError)/i.test(t)
        || /Mixin apply failed[^\n]*(?:Invalid\w*Exception|MixinApplyError)[\s\S]{0,4000}?(?:Preparing crash report|Game crashed! Crash report saved to)/i.test(t);
      const laterFatal = (fatalMixin
        || /Unreported exception thrown!|Description:\s*(?:Rendering overlay|Ticking|Exception in server tick loop)/i.test(t))
        && /(?:OpenJDK exited with code|Process exited with status|Preparing crash report|Game crashed! Crash report saved to)/i.test(t);
      if (!(androidNdl && laterFatal)) {
        e.type = "native_lib";
        e.lib = dyn[1];
        e.libName = dyn[1].split(/[\\/]/).pop();
        if (dyn[2]) {
          const detail = dyn[2].trim();
          if (/undefined symbol:/i.test(detail)) e.libSymbol = detail;
          else e.libDynError = detail;
        }
      }
    } else if (m) {
      const libPath = (m[1] || m[2] || "").trim().replace(/^["']|["']$/g, "");
      const libName = libPath.split(/[\\/]/).pop() || libPath;
      const errAt = typeof m.index === "number" && m.index >= 0 ? m.index : Math.max(0, t.search(/UnsatisfiedLinkError/i));
      const errCtx = t.slice(errAt, errAt + 2500);
      const missingLib = (errCtx.match(/library "([^"]+)" not found/i) || [])[1] || "";
      // voicechat 的 opus/rnnoise/speex/lame 依赖 libm.so.6，在 Android 上加载失败只是语音模块不可用
      const voiceChatOnly = missingLib === "libm.so.6" && /libopus4j|librnnoise4j|libspeex4j|liblame4j/i.test(t);
      if (!voiceChatOnly) {
        e.type = "native_lib";
        e.lib = libPath;
        e.libName = libName;
        e.libErrAt = errAt;
        if (m === noAwt) {
          e.noAwt = true;
          e.javaLibPath = (m[2] || "").trim();
          e.lib = `no ${m[1]} in system library path`;
          e.libName = m[1];
        }
        if (missingLib) e.libMissing = missingLib;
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
      const LIB_PAGE = {
        "libc.so.6": "native-link-libc-so",
        "liblwjgl.so": "native-link-liblwjgl-so",
        "liblwjgl.dylib": "native-link-liblwjgl-so",
        "libsdl3.so": "native-link-libsdl3-so",
        "libdbus-1.so": "native-link-libdbus-1-so",
        "libdbus-1.so.3": "native-link-libdbus-1-so",
        "vulkan-1.dll": "native-link-vulkan-1-dll",
        "d3dcompiler_47.dll": "native-link-d3dcompiler-47-dll",
      };
      if (!e.suspectPage && LIB_PAGE[String(e.libName || "").toLowerCase()]) {
        e.suspectPage = LIB_PAGE[String(e.libName || "").toLowerCase()];
      }
      e.android = /Android SDK:|FCL Version Code|com\.tungsten\.fcl|ZALITH_VERSION_CODE|com\.movtery\.zalith|Device model:\s*\S+|Launcher version:\s*\d/i.test(t);
      if (/not accessible for the namespace/i.test(t)) e.dlopenNamespace = true;
      const after = t.slice(typeof e.libErrAt === "number" && e.libErrAt >= 0 ? e.libErrAt : Math.max(0, t.search(/UnsatisfiedLinkError/i)));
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

  // 5.3b) 配置文件（fabric.mod.json / mods.toml）损坏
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
      } else {
        const tc = t.match(/Mod candidate\s+(.+?\.jar)\s+contains a corrupt or misconfigured toml/i);
        if (tc) {
          e.type = "mod_metadata";
          e.metaJarName = tc[1].trim().split(/[\\/]/).pop();
          e.metaError = "contains a corrupt or misconfigured toml";
          e.metaTomlCorrupt = true;
        }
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

  // 4.11a4b) 渲染线程在屏幕渲染时重复执行全屏模糊（常见于光影加载失败后的 Iris 错误界面）
  if (!e.type && /Can only blur once per frame/i.test(t)
      && /Failed to load the shaderpack|shaderpack could not be loaded|FeatureMissingErrorScreen/i.test(t)) {
    e.type = "render_blur";
    e.suspectPage = "illegal-state-render-thread";
    e.blurError = "Can only blur once per frame";
    const sp = t.match(/Failed to load the shaderpack\s+"([^"]+)"/i) || t.match(/Using shaderpack:\s*([^\n]+)/i);
    if (sp) e.shaderpackName = sp[1].trim().slice(0, 160);
    const bc = t.match(/at\s+(?:knot\/\/)?([\w.$]*FeatureMissingErrorScreen)[.\w$]*\(/);
    if (bc) e.renderBlurCaller = bc[1];
    const fc = t.match(/at\s+(?:knot\/\/)?([\w.$]+GuiRenderState\.blurBeforeThisStratum)\(/);
    if (fc) e.blurFrame = fc[1];
    e.blurWithIris = /irisshaders|iris/i.test(t);
  }

  // 5.4) 26.x 必需着色器程序加载失败（渲染器 GL 能力不足）
  if (!e.type && /Failed to load required shader programs/i.test(t)) {
    e.type = "required_shaders";
    const pipes = Array.from(t.matchAll(/minecraft:(?:pipeline|core|post|shaders?)\/[\w_]+/g)).map((m) => m[0]).filter(Boolean);
    e.pipelines = Array.from(new Set(pipes));
    // 真正的着色器编译报错行（例：Couldn't compile fragment shader for pipeline (minecraft:core/terrain): 0:209: S0015: ...）
    const comp = Array.from(t.matchAll(/Couldn't compile (?:fragment|vertex|compute)?\s*shader for pipeline \(([^)]+)\):\s*([^\n]+)/gi))
      .map((m) => ({ pipeline: m[1].trim(), error: m[2].trim().slice(0, 180) }))
      .filter((x) => x.error);
    const uniqComp = [];
    for (const c of comp) {
      if (!uniqComp.some((u) => u.error === c.error)) uniqComp.push(c);
    }
    if (uniqComp.length) {
      e.shaderCompileErrors = uniqComp.slice(0, 4);
      e.shaderCompileCount = comp.length;
    }
    // 渲染器 / GL 版本（日志原文里出现的，用于说明是哪个转译层出的问题）
    const gv = t.match(/Targeting OpenGL (\d+\.\d+)/i);
    if (gv) e.glTargetVersion = gv[1];
    // MobileGlues / SFPEW 自己打出来的图形设备信息与版本号，玩家换渲染器时要照着这些核对
    const gd = t.match(/Graphics Device:\s*([^|\n]+?)\s*\|\s*(OpenGL[^\n]*?)\s*$/m);
    if (gd) {
      e.gpuDevice = gd[1].trim();
      // “OpenGL ES 3.2 (SFPEW 26.11-dev)” 括号里是转译层版本，不是驱动版本，只留 GL 号
      e.glesVersion = gd[2].trim().replace(/\s*\([^)]*\)\s*$/, "");
    } else {
      const es = t.match(/OpenGL ES Version:\s*(OpenGL[^\n]+)/i);
      if (es) e.glesVersion = es[1].trim();
    }
    const mgv = t.match(/Graphics Drivers:\s*(?:[\d.]+\s+)?(MobileGlues[^|\n]*?)(?:\s*\||\s*\(|$)/im);
    if (mgv) e.rendererVersion = mgv[1].trim();
    const cgl = t.match(/\[MobileGlues\]\s*Setting:\s*customGLVersion\s*=\s*([\d.]+)/i);
    if (cgl) e.customGlVersion = cgl[1];
    const ang = t.match(/\[MobileGlues\]\s*Setting:\s*enableAngle\s*=\s*(\w+)/i);
    if (ang) e.angleEnabled = /^(true|1)$/i.test(ang[1]);
    e.glesNoMultiDraw = /Not Detected GL_EXT_multi_draw_indirect/i.test(t);
    const gpuEnv = t.match(/^Env:\s*DRIVER_GPU=(\w+)/im);
    if (gpuEnv) e.driverGpu = gpuEnv[1];
    // 26.x 这类新版对图形能力要求更高：从版本目录 / 客户端 jar 的版本号认出来
    e.newMcRequiresGfx = /versions[\\/]26\.\d+/i.test(t)
      || /minecraft-client-patched[\\/]26\.\d+/i.test(t)
      || /\bLoading Minecraft 26\.\d+/i.test(t);
    e.shaderLogHasAuthNoise = /InvalidCredentialsException|RealmsServiceException|Status:\s*401/i.test(t);
    const compileCnt = Array.isArray(e.shaderCompileErrors) ? e.shaderCompileErrors.length : 0;
    const hasBackendFail = /Backend failure (?:message|reason):/i.test(t);
    const exitMatch = t.match(/OpenJDK exited with code\s*:\s*(-?\d+)/i);
    const statusMatch = t.match(/Process exited with status:\s*exit code:\s*(-?\d+)/i);
    const exitedNonZero = (exitMatch && Number(exitMatch[1]) !== 0)
      || (statusMatch && Number(statusMatch[1]) !== 0);
    const hasLinkError = /Error encountered when linking program containing/i.test(t);
    const mobileGlues = /(?:Renderer:\s*MobileGlues|POJAV_RENDERER=opengles3_mobileglues)/i.test(t);
    if ((compileCnt > 0 && hasBackendFail && exitedNonZero && mobileGlues)
        || (/Minecraft Crash Report/i.test(t) && hasLinkError)) {
      e.suspectPage = "shader-compile-failed";
    }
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
  // 启动器日志里没有 “Sound engine started”，但能看出进程正常跑完一段并正常退出（SIGTERM 143 / SIGINT 130 / 退出码 0）
  const quitCode = (t.match(/(?:Process exited with status:\s*(?:exit code|exit status)|OpenJDK exited with code)\s*:?\s*(-?\d+)/i) || [])[1];
  const quitNormally =
    (quitCode === "0" || quitCode === "143" || quitCode === "130")
    && !/Minecraft Crash Report|Crash report saved to|A fatal error has been detected|ReportedException|Unreported exception thrown|Mod loading has failed|Exception in thread/i.test(t);
  const ranLongEnough = (() => {
    const ts = Array.from(t.matchAll(/^\[(\d{1,2}):(\d{2}):(\d{2})\]/gm));
    if (ts.length < 2) return false;
    const mins = (m) => Number(m[1]) * 60 + Number(m[2]);
    return mins(ts[ts.length - 1]) - mins(ts[0]) >= 3;
  })();
  if (!e.type && !launchedOk && !(quitNormally && (ranLongEnough || quitCode === "143" || quitCode === "130")) && !/Mod ID/i.test(t) &&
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

  // 6.5a) 启动器重新拉起 JVM 时找不到主类（Exception in thread "main" + MinecraftLaunch.relaunch）
  // 说明版本目录里的主 jar / 版本 JSON 指定的入口类不存在，是版本安装不完整
  if (!e.type && /Exception in thread "main"/.test(t) && /MinecraftLaunch\.relaunch|com\.modrinth\.theseus/i.test(t)) {
    const mn = t.match(/ClassNotFoundException:\s*([\w.$]+)/);
    if (mn) {
      e.type = "bad_main_class";
      e.mainClass = mn[1];
      e.mainLaunchRelay = true;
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
        e.suspectPage = /NoSuchMethod/.test(e.linkKind)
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
      // 按包段在日志里找调用方 / 目标类的模组 jar（Forge 1.12 的栈帧不带 jar 名，只能查模组列表）
      const jarForSeg = (cls) => {
        if (!cls) return "";
        const segs = String(cls).split(".").filter((x) => x.length >= 3 && !/^(?:net|com|org|io|java|javax|mods|client|common|server|api|core|util|impl|render|model|item|block|main|event|handler)$/i.test(x));
        // 模组列表行：[状态 | modid | 版本 | jar 名 | ...]，jar 名常与 modid 不同（hbmspace → NTM-Space-...jar）
        const rows = Array.from(t.matchAll(/^[^\n]*?\|\s*[\w-]+\s*\|\s*([\w.-]+)\s*\|[^\n|]*\|\s*([^\n|]+\.jar)\s*\|/gim))
          .map((x) => ({ id: x[1].toLowerCase(), jar: x[2].trim().split(/[\\/]/).pop() }));
        const foundJars = Array.from(t.matchAll(/Found mod file\s+"?([^"\n]*?\.jar)"?/gi)).map((x) => x[1].split(/[\\/]/).pop());
        for (const sg of segs) {
          const lo = sg.toLowerCase();
          const row = rows.find((r) => r.id === lo);
          if (row) return row.jar;
        }
        for (const sg of segs) {
          const esc = sg.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
          const re = new RegExp(`(?:^|[^\\w-])${esc}(?:[^\\w-]|$)`, "i");
          const hit = foundJars.find((j) => re.test(j.replace(/\.jar$/i, "")));
          if (hit) return hit;
        }
        return "";
      };
      e.linkHostJar = jarForSeg(e.hostClass);
      // 目标成员所属类：NoSuchMethodError 的签名是 owner.method(descriptor)
      const own = e.member && e.member.match(/^([\w.$]+)\.[\w$<>]+(?:\()/);
      e.linkTargetJar = own ? jarForSeg(own[1]) : "";
    }
  }

  // 7b) AbstractMethodError（抽象方法未实现）：模组按旧 API 编译，编译时的方法在当前版本里是 abstract
  //     典型：compat 类 DummyVertexConsumerSodium.sodium$push(...) is abstract（PhysicsMod ↔ Sodium）
  //     与 Mixin 插件未实现 IMixinConfigPlugin 的情况区分开（那条在 8.9 单独处理）
  if (!e.type && /AbstractMethodError/i.test(t) && !/AbstractMethodError[\s\S]{0,600}?(?:IMixinConfigPlugin|IMixinPlugin|IMixinConfig)/i.test(t)) {
    const am = t.match(/AbstractMethodError:\s*(?:Method\s+)?([\w./$]+)\.([\w$<>]+)\(([^)]*)\)[^\n]*?is abstract/i)
      || t.match(/AbstractMethodError:[^\n]*?([\w./$]+)\.([\w$<>]+)\(/i);
    if (am) {
      e.type = "linkage";
      e.linkKind = "AbstractMethodError";
      e.absOwner = am[1].replace(/\//g, ".");
      e.absMethod = am[2];
      e.absDesc = (am[3] || "").trim();
      e.member = `${e.absOwner}.${e.absMethod}(${e.absDesc})`;
      // 被调用的抽象方法属于谁：方法名里常见 "<modid>$push" 这样的扩展点前缀；
      // 用当前实例加载的模组列表来验证，不写死具体模组名
      {
        const loadedMods = Array.from(t.matchAll(/^\s*-\s*([\w.-]+)\s+([\w.+§-]+)\s*$/gm)).map((x) => x[1].toLowerCase());
        const prefix = (e.absMethod.match(/^([a-z][\w]*)\$/) || [])[1];
        const ownerHit = loadedMods.find((m) => new RegExp(`(?:^|[./$])${m.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?:$|[./$])`, "i").test(e.absOwner))
          || (prefix && loadedMods.includes(prefix.toLowerCase()) ? prefix.toLowerCase() : "");
        e.absImpliedDep = ownerHit || "";
      }
      // 调用栈第一帧（抛出点）所属模组：compat 类一般在发起方模组里
      const frame = t.match(/AbstractMethodError[^\n]*\n\s*at\s+(?:knot\/\/|TRANSFORMER\/[\w.@+-]+\/)?([\w.$]+)\./);
      if (frame) {
        e.absCallerClass = frame[1];
        e.hostClass = frame[1];
        const jarRows = Array.from(t.matchAll(/^\s*-\s*([\w.-]+)\s+([\w.+§-]+)\s*$/gm))
          .map((x) => ({ id: x[1].toLowerCase(), ver: x[2] }));
        const parts = frame[1].split(".").filter((p) => p.length >= 3 && !/^(?:net|com|org|io|java|javax|mods|client|common|server|api|core|util|impl|render|model|item|block|main|event|handler|compat|mixins?|mixin)$/i.test(p));
        const row = jarRows.find((r) => parts.some((p) => r.id === p.toLowerCase()));
        if (row) {
          e.hostMod = row.id;
          e.hostVer = row.ver;
        }
      }
      // 调用栈后面几帧里可能有 mixin 处理器名 "xxxmod$onDeath"（模组自己的 mixin 后缀），
      // 这是最可靠的“发起方模组”线索（类名段常常不是 mod id）
      if (!e.hostMod) {
        const mixinTags = Array.from(t.matchAll(/handler\$\w+\$([\w.-]+?)\$/g)).map((x) => x[1].toLowerCase());
        const jarRows = Array.from(t.matchAll(/^\s*-\s*([\w.-]+)\s+([\w.+§-]+)\s*$/gm))
          .map((x) => ({ id: x[1].toLowerCase(), ver: x[2] }));
        const hit = jarRows.find((r) => mixinTags.includes(r.id));
        if (hit) {
          e.hostMod = hit.id;
          e.hostVer = hit.ver;
        }
      }
      if (!e.hostMod && e.absCallerClass) {
        const seg = e.absCallerClass.split(".").find((p) => !/^(?:net|com|org|io|java|javax|mods|client|common|server|api|core|util|impl|render|model|item|block|main|event|handler|compat|mixins?|mixin)$/i.test(p));
        if (seg) e.hostMod = seg;
      }
      e.suspectPage = "nosuchmethoderror";
    }
  }

  // 7a) Forge 模组初始化阶段崩溃（LoaderExceptionModCrash: Caught exception from <名称> (<modid>)）：
  //   Description 是 “There was a severe problem during mod loading”，
  //   真正的 Caused by（NoSuchFieldError / NoClassDefFoundError / ExceptionInInitializerError 等）紧跟其后。
  //   这种崩溃发生在模组 init 里，前面那些 WARN 级 “Mixin apply for mod ... failed” 只是非致命噪声。
  {
    const lc = t.match(/LoaderExceptionModCrash:\s*Caught exception from\s+([^\n(]*?)\s*\(([\w.-]+)\)/i);
    if (lc) {
      const jarRows = Array.from(t.matchAll(/^[^\n]*?\|\s*([\w.-]+)\s*\|\s*([^\n|]*?)\s*\|\s*([^\n|]+\.jar)\s*\|/gim))
        .map((x) => ({ id: x[1], ver: x[2].trim(), jar: x[3].trim().split(/[\\/]/).pop() }));
      const row = jarRows.find((r) => r.id === lc[2])
        || jarRows.find((r) => r.id.toLowerCase() === lc[2].toLowerCase());
      if (!row) {
        const short = t.match(/^[^\n]*?\|\s*([\w.-]+)\s*\|\s*([\w.+-]+)\s*\|\s*([\w.+-]+\.jar)\s*\|\s*FORGE/gim);
        if (short) {
          const r2 = short.map((x) => ({ id: x[1], ver: x[2], jar: x[3] })).find((r) => r.id.toLowerCase() === lc[2].toLowerCase());
          if (r2) jarRows.push(r2);
        }
      }
      const jarRow = jarRows.find((r) => r.id.toLowerCase() === lc[2].toLowerCase()) || row;
      const cause = t.match(/Caught exception from[^\n]*\n\s*Caused by:\s*([\w.$]+(?:Error|Exception))(?::\s*([^\n]*))?/i);
      const stackStart = t.indexOf(lc[0]);
      const after = stackStart >= 0 ? t.slice(stackStart, stackStart + 2500) : "";
      const frame = after.match(/^\s*at\s+([\w.$]+)\.([\w$<>]+)\(([\w$]*\.java:\d+)\)/m);
      e.type = "mod_init_crash";
      e.modId = lc[2];
      e.modName = lc[1].trim();
      e.mixinApplyFailed = /Mixin apply.*failed|MixinApplyError|InvalidInjectionException/i.test(t);
      e.modJar = (jarRow && jarRow.jar) || (t.match(/Found mod file\s+"?([^"\n]*\.jar)"?/i) ? "" : "");
      if (jarRow && jarRow.ver && !/\*/.test(jarRow.ver)) e.modVersion = jarRow.ver;
      if (cause) {
        e.initCauseKind = cause[1].split(".").pop();
        e.initCauseDetail = cause[2] ? cause[2].replace(/^'|'$/g, "").trim().slice(0, 200) : "";
      }
      if (frame) e.initFrame = `${frame[1]}.${frame[2]}(${frame[3]})`;
      if (/NoSuch(?:Field|Method)Error/i.test(e.initCauseKind || "")) {
        e.suspectPage = "nosuchfielderror";
      } else {
        delete e.suspectPage;
      }
    }
  }

  // 7b) 显卡驱动版本过低（Sodium 等会在启动早期直接拒绝启动）
  //   [ERROR]: The game failed to start because the currently installed NVIDIA Graphics Driver is not compatible.
  //   Installed version: 31.0.15.2756 / Required version: 536.23 (or newer)
  // 显卡驱动不兼容是启动早期最致命的原因，优先级高于 native_lib 等次级错误；
  // applyPriority 也可能已把类型设成 gpu_driver_old，字段仍要补全
  {
    const gd2 = t.match(/The game failed to start because the currently installed ([A-Za-z]+) Graphics Driver is not compatible/i);
    if (gd2) {
      e.type = "gpu_driver_old";
      // 之前按 native_lib 等次级错误设的字段清掉
      for (const k of ["nativeLib", "nativeLibError", "nativeLibCause"]) delete e[k];
      e.gpuVendor = gd2[1];
      const inst = t.match(/Installed version:\s*([\w.-]+)/i);
      const req = t.match(/Required version:\s*([\w.-]+(?:\s*\(or newer\))?)/i);
      if (inst) e.gpuDriverInstalled = inst[1];
      if (req) e.gpuDriverRequired = req[1].trim();
      const ad = t.match(/Found graphics adapter:[^\n]*?description='([^']+)'/i);
      if (ad) e.gpuName = ad[1];
      // 适配器行里的 openglIcdVersion 也可以当当前驱动版本
      if (!e.gpuDriverInstalled) {
        const iv = t.match(/Found graphics adapter:[^\n]*?openglIcdVersion=([\w.-]+)/i);
        if (iv) e.gpuDriverInstalled = iv[1];
      }
      delete e.suspectPage;
    }
  }

  // 8) 内存不足（Mixin/缺失字段只是外层包装时，OOM 才是根因）
  if (/OutOfMemoryError|java heap space|GC overhead/i.test(t)) {
    const od = t.match(/Description:\s*([^\n]+)/i);
    if (od) e.oomDuring = od[1].trim().slice(0, 120);
    if (!e.oomDuring && /Caught error loading resourcepacks/i.test(t)) e.oomDuring = "加载资源包";
    // 日志里到底写了哪种 OOM：不能一律写死成 “Java heap space”
    const oomLines = t.split("\n").filter((l) => /OutOfMemoryError/.test(l));
    const heapLine = oomLines.find((l) => /Java heap space/i.test(l));
    const pickLine = heapLine || oomLines.find((l) => !/thrown from the UncaughtExceptionHandler/i.test(l)) || oomLines[0];
    if (pickLine) {
      e.oomLine = pickLine
        .replace(/^(?:\[[^\]]*\]\s*)+/, "")
        .replace(/^.*?(?:Caused by:\s*)?(?:java\.lang\.)?(?=OutOfMemoryError)/, "")
        .trim()
        .slice(0, 160);
    }
    const oomThreads = Array.from(t.matchAll(/OutOfMemoryError thrown from the UncaughtExceptionHandler in thread "([^"]+)"/g))
      .map((m) => m[1]);
    if (oomThreads.length) e.oomThreads = Array.from(new Set(oomThreads));
    if (e.oomThreads && e.oomThreads.some((x) => /ResourceReload|Worker|IO-Worker/i.test(x))) e.oomDuring = e.oomDuring || "资源重载 / 后台工作线程";
    const mx = t.match(/-Xmx(\d+)([MG])/i);
    if (mx) e.xmxMB = mx[2].toUpperCase() === "G" ? Number(mx[1]) * 1024 : Number(mx[1]);
    const up = t.match(/Memory:[^\n]*?up to\s+(\d+)\s*bytes/i);
    if (up && !e.xmxMB) e.xmxMB = Math.round(Number(up[1]) / 1048576);
    if (/Android SDK|FCL Version Code|^\s*Device:\s*\S+/im.test(t)) e.mobile = true;
    // OOM 发生时卡在哪个类里（模型加载 / 贴图 / 渲染），以及之前有多少方块模型缺模型警告
    const oomStack = t.match(/OutOfMemoryError[^\n]*\n((?:[^\n]*\n){1,15})/);
    if (oomStack) {
      const frames = Array.from(oomStack[1].matchAll(/\bat\s+(?:[^\s/]+\/)*([a-zA-Z_$][\w$]*(?:\.[a-zA-Z_$][\w$]*)+)\.[\w$<>]+\(/g)).map((m) => m[1]);
      const isJdk = (f) => /^(?:java|javax|jdk|sun|com\.sun)\./.test(f);
      const isLoader = (f) => /^(?:cpw\.|net\.minecraftforge\.|net\.neoforged\.|net\.fabricmc\.|org\.quiltmc\.|org\.spongepowered\.|com\.mojang\.)/.test(f);
      const nonJdk = Array.from(new Set(frames.filter((f) => !isJdk(f))));
      e.oomAtClass = nonJdk.find((f) => /^net\.minecraft\./.test(f))
        || nonJdk.find((f) => !isLoader(f))
        || nonJdk.find((f) => !/^cpw\./.test(f))
        || "";
    }
    const bsWarn = t.match(/Exception loading blockstate definition/g);
    if (bsWarn) e.blockstateWarnCount = bsWarn.length;
    const firstBs = t.match(/Exception loading blockstate definition:\s*'([^']+)'/);
    if (firstBs) e.blockstateWarnExample = firstBs[1];
    if (!e.type || e.type === "linkage" || e.type === "oom" || e.type === "mobile_libc_jna" || e.type === "config_parse") {
      const prevType = e.type;
      e.type = "oom";
      if (prevType === "config_parse") {
        delete e.suspectPage;
        delete e.configFile; delete e.configMod; delete e.configKind; delete e.configError; delete e.configPath; delete e.configType;
      }
    }
  }
  // 8b) hs_err 里的原生内存 OOM（“insufficient memory for the Java Runtime Environment” /
  // “Native memory allocation (mmap) failed to map N bytes for G1 virtual space”）。
  // 有些日志只给头部这段，没有 SIGSEGV 也没有 Problematic frame，必须在这里兜住。
  if (!e.type || e.type === "missing_class" || e.type === "class_init" || e.type === "linkage" || e.type === "mobile_libc_jna" || e.type === "config_parse") {
    const nativeOom =
      /There is insufficient memory for the Java Runtime Environment|Native memory allocation \((?:mmap|malloc)\) failed|Out of Memory Error \((?:os_|native_|stack_)[\w.]+\.cpp:\d+\)|Out of Memory Error \(failed to allocate/i.test(t);
    if (nativeOom) {
      const prevType = e.type;
      e.type = "native_oom";
      if (prevType !== "native_oom") {
        delete e.suspectPage;
        delete e.configFile; delete e.configMod; delete e.configKind; delete e.configError; delete e.configPath; delete e.configType;
      }
      const ab = t.match(/failed to (?:allocate|map)\s+(\d+)\s*bytes/i);
      if (ab) e.allocBytes = Number(ab[1]);
      const sys = t.match(/system-wide physical (\d+)M \((\d+)M free\)/i);
      if (sys) {
        e.totalMB = Number(sys[1]);
        e.freeMB = Number(sys[2]);
      }
      const mx = t.match(/-Xmx(\d+)([MG])/i);
      if (mx) e.xmxMB = mx[2].toUpperCase() === "G" ? Number(mx[1]) * 1024 : Number(mx[1]);
      const vms = t.match(/Native memory allocation \((?:mmap|malloc)\) failed to (?:map|allocate) [^\n]*?for\s+([A-Za-z][\w ]{0,40})/i);
      if (vms) e.oomPurpose = vms[1].trim();
      // 机器总内存太少时（例如 7G 机器设 -Xmx8000M），单靠“降 Xmx”不够，要明确说降多少
      if (e.totalMB && e.xmxMB && e.xmxMB > e.totalMB * 0.6) e.oomOverAlloc = true;
    }
  }

  // 8.4a) Mixin 类被其它代码当成普通类直接加载（IllegalClassLoadError）
  if (!e.type) {
    const il = t.match(/IllegalClassLoadError:\s*Illegal classload request for\s+([\w.$]+)\.\s*Mixin is defined in\s+([\w.$-]+\.json)/i);
    if (il) {
      e.type = "mixin";
      e.suspect = true;
      e.illegalClassLoadError = true;
      e.illegalClass = il[1];
      e.mixinName = il[1].split(".").pop();
      e.mixinConfig = il[2];
      e.modId = il[2].replace(/\.mixins?\.json$/i, "").replace(/^mixins\./i, "").split(".")[0];
      e.mixinException = "IllegalClassLoadError";
      const hf = t.match(/at\s+(?:TRANSFORMER\/[^\s]+\/)?([\w.$]+\.handler\$\w+\$[\w-]+\$[\w$]+)\(/);
      if (hf) e.illegalClassFrame = hf[1];
    }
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
    // 报错模组实际加载的是哪份 jar：若加载的是 -sources.jar（源码包），这就是“类找不到”的直接原因
    if (e.modId) {
      const id = e.modId.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const jf = t.match(new RegExp(`Found mod file "?([^"\\n]*${id}[^"\\n]*?\\.jar)"?`, "i"));
      if (jf) {
        e.mixinJar = jf[1];
        if (/-sources\.jar$/i.test(jf[1])) e.mixinSourcesJar = jf[1];
      }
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
      // 崩溃报告里可能列了多个 Suspected Mod（调用方 + 被调用方），
      // 只有多选时“栈里最外层那个是调用方”才成立；单选时被标的就是它
      const smAt = t.search(/Suspected Mods?:\s*\n/);
      let smEnd = -1;
      if (smAt >= 0) {
        const a = t.indexOf("\nStacktrace:", smAt);
        const b = t.indexOf("\n-- ", smAt);
        smEnd = [a, b].filter((x) => x > smAt).sort((x, y) => x - y)[0] ?? -1;
      }
      const smBlock = smAt >= 0 && smEnd > smAt ? t.slice(smAt, smEnd) : "";
      const smMods = [];
      let curSuspect = null;
      for (const line of smBlock.split("\n")) {
        const nm = line.match(/^\s*([^\n]+?)\s*\(([\w.-]+)\), Version:\s*([^\n]*)/);
        if (nm) {
          const found = smMods.find((x) => x.id === nm[2]);
          if (found) curSuspect = found;
          else {
            curSuspect = { name: nm[1].trim(), id: nm[2].trim(), ver: nm[3].trim() };
            smMods.push(curSuspect);
          }
        } else if (curSuspect) {
          const smc = line.match(/Mixin class:\s*([\w.$]+)/);
          if (smc) curSuspect.mixinClass = smc[1];
          const smt = line.match(/Target:\s*([\w.$/]+)/);
          if (smt && !/^null$/i.test(smt[1])) curSuspect.targetClass = smt[1].split("/").pop();
        }
        const tr = line.match(/TRANSFORMER\/([\w.-]+)@([\w.*+~-]+)\/([\w.$]+)\(/);
        if (tr) {
          const hit = smMods.find((x) => x.id === tr[1]);
          if (hit) hit.cls = tr[3];
          else if (curSuspect && !curSuspect.cls) curSuspect.cls = tr[3];
        }
      }
      e.multiSuspected = smMods.length > 1;
      e.suspectMods = smMods;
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
        else if (/NoClassDefFoundError|ClassNotFoundException/i.test(ex[1])) e.suspectPage = "classnotfoundexception";
        else if (/ExceptionInInitializer/i.test(ex[1])) e.suspectPage = "exceptionininitializererror";
      }
      if (ex && e.exceptionType) {
        const segStart = typeof ex.index === "number" ? ex.index : 0;
        let causeSeg = t.slice(segStart, segStart + 12000);
        const nextReport = causeSeg.indexOf("---- Minecraft Crash Report ----", 100);
        if (nextReport > 0) causeSeg = causeSeg.slice(0, nextReport);
        const causeRe = /^\s*Caused by:\s*(?:[a-z][\w$]*\.)*([A-Z][\w$]*(?:Exception|Error|Throwable))(?::\s*([^\n]*))?/gm;
        let cm;
        let rootCause = null;
        while ((cm = causeRe.exec(causeSeg)) !== null) {
          if (cm[1] !== e.exceptionType) {
            rootCause = {
              type: cm[1],
              msg: (cm[2] || "").trim().slice(0, 120),
              line: cm[0].replace(/^\s*Caused by:\s*/, "").trim().slice(0, 160),
            };
          }
        }
        if (rootCause) {
          e.rootCauseType = rootCause.type;
          e.rootCauseMsg = rootCause.msg;
          e.rootCause = rootCause.line;
        }
      }
      const skipFrame = new Set([
        "minecraft", "client", "server", "forge", "neoforge", "fmlcore", "fmlloader",
        "bootstraplauncher", "securejarhandler", "mixin", "asm", "fastutil", "guava",
        "commons", "log4j", "slf4j", "netty", "lwjgl", "gson", "jackson", "jna", "oshi",
        "eventbus", "jopt", "typetools", "mergetool", "autoevaluator", "modlauncher",
        "earlydisplay", "javafmllanguage", "lowcodelanguage", "mclanguage",
      ]);
      // 优先从 Stacktrace 的 TRANSFORMER/<modid>@<ver>/<class> 帧里取最外层的模组：
      // 崩溃报告里 Suspected Mods 可能列了多个（调用方 + 被调用方），
      // 栈顶那个被调用的模组不一定是真正出问题的调用方
      const stIdx = t.search(/\nStacktrace:\s*\n/);
      let stSeg = stIdx >= 0 ? t.slice(stIdx, stIdx + 8000) : t;
      // 只在第一个 Stacktrace 段内找模组帧，避免把后面别的崩溃（Caused by / 其他段落）的 jar 算进来
      const nextSec = stSeg.search(/\n-- /);
      if (nextSec > 0) stSeg = stSeg.slice(0, nextSec);
      const tfRe = /at\s+TRANSFORMER\/([\w.-]+)@([\w.+~-]+)\/([\w.$]+)\(/g;
      let tf;
      const tfMods = [];
      while ((tf = tfRe.exec(stSeg)) !== null) {
        if (!tfMods.some((x) => x.mod === tf[1])) tfMods.push({ mod: tf[1], ver: tf[2], cls: tf[3] });
      }
      // 栈里第一个（最靠近异常）非框架模组帧 = 真正出问题的那一侧；
      // 但如果 Suspected Mods 里只列了它、而更外层有另一个模组调用它，取更外层的那个调用方
      const outer = tfMods.filter((x) => !skipFrame.has(x.mod));
      if (outer.length) {
        e.frameMod = outer[outer.length - 1].mod;
        e.frameModVer = outer[outer.length - 1].ver;
        e.frameModClass = outer[outer.length - 1].cls;
        if (outer.length > 1) {
          e.frameModCallee = outer[0].mod;
          e.frameModCalleeClass = outer[0].cls;
        }
      } else {
        const frameRe = /~\[([^\]]+?\.jar)/g;
        let fj;
        const modFrames = [];
        while ((fj = frameRe.exec(stSeg)) !== null) {
          const m = modFromJar(fj[1]);
          if (m && !skipFrame.has(m) && !/^\d/.test(m) && !modFrames.some((x) => x === m)) {
            modFrames.push(m);
          }
        }
        if (modFrames.length) {
          e.frameMod = modFrames[modFrames.length - 1];
          if (modFrames.length > 1) e.frameModCallee = modFrames[0];
        }
      }
      // 统一用 Suspected Mods 里的 id 展示，避免 jar 名（chapter-of-yuusha）和 modid（chapter_of_yuusha_3_core）两种写法混用：
      // 多个 Suspected Mod 时，崩溃报告按“被调用方 → 调用方”顺序列出；
      // 真正要处理的是列表里最后一个非框架模组（框架库只是事件分发 / 加载器）
      const smModsReal = (e.suspectMods || []).filter((x) => !skipFrame.has(x.id));
      if (e.multiSuspected && smModsReal.length) {
        const culprit = smModsReal[smModsReal.length - 1];
        e.frameMod = culprit.id;
        e.frameModClass = culprit.cls || e.frameModClass;
        if (smModsReal.length === 2) {
          e.frameModCallee = smModsReal[0].id;
          e.frameModCalleeClass = smModsReal[0].cls || e.frameModCalleeClass;
        } else {
          // 超过两个被怀疑的模组时，无法从列表顺序断定是哪个直接调用哪个
          e.frameModCallee = "";
          e.frameModCalleeClass = "";
        }
        if (culprit.mixinClass) e.mixinClass = culprit.mixinClass;
        if (culprit.targetClass) e.targetClass = culprit.targetClass;
      }
      // 从 Suspected Mods 块里的 TRANSFORMER 帧补上类名（Stacktrace 段常常没有这个格式）
      const smById = (id) => (e.suspectMods || []).find((x) => x.id === id && x.cls);
      if (e.frameMod && !e.frameModClass) {
        const hit = smById(e.frameMod);
        if (hit) e.frameModClass = hit.cls;
      }
      if (e.frameModCallee && !e.frameModCalleeClass) {
        const hit = smById(e.frameModCallee);
        if (hit) e.frameModCalleeClass = hit.cls;
      }
    }
    // 只有顶层/根异常确实是网络 IO 才归到网络页；日志前面的联网失败噪声不能覆盖真正的缺类崩溃
    const rootIsIo = /IOException/i.test(e.exceptionType || "") || /IOException/i.test(e.rootCauseType || "")
      || /^java\.io\.IOException:/i.test(e.exceptionMsg || "");
    if (rootIsIo && /連線|连接|connection reset|connection aborted/i.test(t)) {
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
        if (!/Found (?:mod|library|gamelibrary) file|\.jar\s*\|/.test(line)) continue;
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
        const generic = new Set(["api", "impl", "common", "client", "server", "core", "util", "utils", "entity", "entities", "item", "items", "block", "blocks", "world", "event", "events", "network", "packet", "packets", "render", "renderer", "renderers", "gui", "screen", "screens", "mixin", "mixins", "data", "config", "command", "commands", "registry", "capability", "capabilities", "feature", "features", "internal", "lib", "libs", "library", "mod", "mods", "platform", "compat", "integration", "proxy", "service", "services", "model", "models", "resource", "resources", "manager", "managers", "helper", "helpers", "lighting", "particle", "particles", "projectile", "projectiles", "sublevel", "versionless", "injector", "wrapoperation"]);
        const meaningful = tld.filter((x) => x && !generic.has(x.toLowerCase()));
        let owner = "";
        // MixinExtras 的类固定落在 com.llamalad7.mixinextras 下，不能把包段 wrapoperation 当成模组名
        if (/^com\.llamalad7\.mixinextras\./i.test(cls)) {
          owner = "mixinextras";
        } else {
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
        }
        if (owner) {
          e.metaMissingMod = owner;
          const ownerNorm = norm(owner);
          const ids = Object.keys(installedIds);
          e.metaInstalled = !!(installedIds[owner] || ids.some((id) => norm(id) === ownerNorm));
          if (owner.toLowerCase() === "mixinextras") {
            const mxJar = allJars.find((j) => /mixinextras/i.test(j));
            if (mxJar) {
              e.metaInstalled = true;
              e.metaJar = mxJar;
            }
          }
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

  // 8.9) Mixin 插件本身没实现接口方法（AbstractMethodError）：
  // 模组是针对旧版 Mixin API 编译的，当前 Mixin 版本里那个方法是抽象的
  if (!e.type && /AbstractMethodError[\s\S]{0,600}?(?:IMixinConfigPlugin|IMixinPlugin|IMixinConfig)/i.test(t)) {
    e.type = "mixin_plugin_abstract";
    const am = t.match(/(?:Receiver class|Receiver type)\s+([\w.$]+)\s+does not define or inherit an implementation of the resolved method\s+'([^']+)'\s+of interface\s+([\w.$]+)/i);
    if (am) {
      e.absPluginClass = am[1];
      e.absPluginMethod = am[2];
      e.absPluginIface = am[3].replace(/\.$/, "");
      const parts = am[1].split(".");
      e.absPluginMod = pickModId(parts);
    }
  }

  // 9) Mixin 失败（linkage 只是同一崩溃里的次要证据，Mixin 应用失败权重更高）
  // 9a) NeoForge/Fabric 的 “target ... was loaded too early”：目标类比 Mixin 先被加载，
  //     属于模组加载顺序/兼容补丁问题，不是缺前置
  if ((!e.type || e.type === "linkage" || e.type === "config_parse" || e.type === "suspected_mod" || e.type === "mixin" || e.type === "registry_object_missing" || e.type === "version_mismatch")
    && /Critical problem:[^\n]*was loaded too early|was loaded too early\.|class .* was loaded too early/i.test(t)) {
    // 有的加载器版本不写 “from mod X”（只有 “config:Name target pkg.Class was loaded too early.”）
    const te = t.match(/Critical problem:\s*([\w.$-]+?\.json):([\w.$]+)\s+(?:from (?:mod|owner)\s+([\w.-]+)\s+)?target\s+([\w.$]+)\s+was loaded too early/i);
    e.type = "mixin_early_load";
    delete e.regObject;
    delete e.regClass;
    delete e.regJar;
    delete e.regMod;
    delete e.suspectPage;
    if (te) {
      e.mixinConfig = te[1];
      e.mixinName = te[2];
      e.modId = te[3] || te[1].replace(/\.json$/i, "").replace(/^mixins\./i, "").split(".")[0].trim();
      e.targetClass = te[4];
      const mj = t.match(/mixins?\.json:Mixin[\w$]* from mod [\w.-]+->[^\n]*?\[([\w.-]+\.jar)/);
      if (mj) e.mixinJar = mj[1];
      const earlyClass = te[4].split(".").pop();
      const other = Array.from(t.matchAll(/from mod\s+([\w.-]+)\s+target\s+([\w.$]+)\s+was loaded too early/gi))
        .filter((m) => m[1] !== e.modId);
      if (other.length) e.earlyOthers = Array.from(new Set(other.map((m) => m[1])));
      if (!e.mixinJar && e.modId) {
        const esc = e.modId.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        const own = t.match(new RegExp(`([\\w.-]*${esc}[\\w.-]*\\.jar)`, "i"));
        if (own) e.mixinJar = own[1];
      }
      e.targetShort = earlyClass;
    }
  }
  // 崩溃报告本身已有致命异常（如服务端 tick 里的 NoClassDefFoundError）时，
  // modloading-worker 的 “Mixin apply for mod X failed” 只是 WARN，不当作主因
  const crashSeg = crashIdx >= 0 ? t.slice(crashIdx) : "";
  const crashHasOtherFatal = crashIdx >= 0
    && /^\s*(?:Caused by:\s*)?(?:[a-z][\w$]*\.)+[A-Z][\w$]*(?:Error|Exception):/m.test(crashHead)
    && !/Critical injection failure|MixinApplyError|InvalidInjectionException|MixinTransformerError/i.test(crashHead)
    // 外层异常只是 RuntimeException 时，真正的 Mixin 失败可能在崩溃报告更靠后的 Caused by 里
    && !/Caused by:[^\n]*(?:MixinApplyError|MixinTransformerError|InvalidInjectionException|InvalidAccessorException|Critical injection failure)/i.test(crashSeg);
  // 只有 WARN 级 Mixin apply failed、且没有其它致命崩溃标记时，游戏会跳过这个 Mixin 继续启动，不算故障
  const mafLines = Array.from(t.matchAll(/^[^\n]*Mixin apply failed[^\n]*$/gim));
  const onlyWarnMixin = mafLines.length > 0 && mafLines.every((m) => /\bWARN\b/i.test(m[0]))
    && !/InvalidMixinException|Critical injection failure|MixinApplyError|MixinTransformerError|InvalidAccessorException/i.test(t)
    && !/(?:---- Minecraft Crash Report ----|ReportedException|Unreported exception thrown!|Preparing crash report|Game crashed|OpenJDK exited with code|Process exited with status: exit code: [1-9])/i.test(t);
  if ((!e.type || e.type === "linkage" || e.type === "config_parse" || e.type === "suspected_mod" || e.type === "mixin" || e.type === "native_lib"
    || (e.type === "fabric_entrypoint" && /Critical injection failure|MixinApplyError|InvalidInjectionException|InvalidMixinException/i.test(t))) && !crashHasOtherFatal
    && !onlyWarnMixin
    && /Mixin apply failed|Mixin apply for mod \S+ failed|Invalid\w*MixinException|Critical injection failure|MixinApplyError|MixinTransformerError|InvalidAccessorException/i.test(t)
    // Forge 的 “LoaderExceptionModCrash: Caught exception from <Mod> (<modid>)” 才是致命主因，
    // 前面 WARN 级 “Mixin apply for mod ... failed” 只是非致命噪声
    && !(/LoaderExceptionModCrash:\s*Caught exception from/i.test(t) && /severe problem during mod loading/i.test(t))) {
    const fromEntrypoint = e.type === "fabric_entrypoint";
    e.type = "mixin";
    e.suspect = true;
    delete e.suspectPage;
    delete e.configError;
    delete e.configPath;
    delete e.configFile;
    delete e.configMod;
    delete e.configType;
    delete e.configKind;
    // 先解析 "Mixin apply failed mixins.mod.json:Mixin -> target" 本身
    const mx = t.match(/Mixin apply(?: for mod (\S+))? failed\s+([\w.$-]+?\.json):([\w.$]+)/i);
    if (mx) {
      e.mixinConfig = mx[2];
      if (!e.missingMetaClass) {
        e.mixinName = mx[3];
        e.modId = (mx[1] || mx[2].replace(/\.json$/, "").replace(/^mixins\./, "").split(".")[0]).trim();
      }
    }
    if (fromEntrypoint) {
      // entrypoint 里抛出的 Mixin 失败：若日志没给出具体 Mixin 配置，就不要把入口提供者当成 Mixin 所属模组
      e.entrypointMod = e.modId;
      if (!mx) delete e.modId;
      if (e.linkKind) delete e.suspectPage;
      const cm = t.match(/Critical injection failure:[^\n]*?\bin\s+([\w.$]+)/i);
      if (cm) e.mixinName = e.mixinName || cm[1];
    }
    const modFromCfg = (f) => String(f || "")
      .replace(/\.mixins?\.json$/i, "")
      .replace(/\.json$/i, "")
      .replace(/^mixins\./i, "")
      .split(".")[0];
    // 真正的失败原因在 MixinApplyError 的下一层 Caused by（InvalidInjectionException / InvalidAccessorException），
    // 优先取它而不是最外层的 MixinApplyError
    const mxe = t.match(/\b(Invalid(?:Injection|Mixin|Accessor|Descriptor)Exception|InvalidDescriptorException)\b/)
      || t.match(/\b(MixinApplyError|MixinTransformerError)\b/);
    if (mxe) {
      e.mixinException = mxe[1];
      // InvalidInjectionException 的 “Invalid descriptor on <cfg>:<Mixin>->@Inject::<callback>(<sig>)”
      // 说明回调方法签名与目标方法不匹配，是版本/签名对不上
      if (mxe[1] === "InvalidInjectionException") {
        const idesc = t.slice(mxe.index, mxe.index + 400).match(/Invalid descriptor on\s+([\w.$-]+?\.mixins?\.json):([\w.$]+?)(?:\s+from mod\s+[\w.$-]+)?->@(\w+)::([\w$]+)/);
        if (idesc) {
          e.mixinConfig = e.mixinConfig || idesc[1];
          e.mixinName = e.mixinName || idesc[2];
          e.modId = e.modId || idesc[1].replace(/\.mixins?\.json$/i, "").replace(/^mixins\./i, "").split(".")[0];
          e.invalidDescriptor = true;
          e.injectKind = idesc[3];
          e.mixinCallback = idesc[4];
          e.mixinDetail = `回调 ${idesc[4]} 的方法签名与目标方法不匹配（Invalid descriptor）`;
        }
      }
      // MixinTransformerError 只有一个外壳时，用“哪个类的静态初始化触发转换”定位
      if (mxe[1] === "MixinTransformerError") {
        const ic = t.match(/NoClassDefFoundError:\s*Could not initialize class\s*([\w.$]+)/);
        if (ic) e.initClass = ic[1];
        const ifr = t.match(/at\s+TRANSFORMER\/[^\n]*?\/([\w.$]+)\.\s*(?:\r?\n|$)/);
        if (ifr) e.initFrame = ifr[1];
        // 真正的失败 Mixin 在 Caused by 的 MixinPreProcessorException：
        // “Attach error for <cfg>:<Mixin> from mod <mod> during activity: [Transform -> Method <callback>(<sig>)...]”
        const pp = t.match(/MixinPreProcessorException:\s*Attach error for\s+([\w.$-]+?\.json):([\w.$]+?)(?:\s+from (?:mod|owner)\s+([\w.-]+))?\s+during activity:\s*\[Transform\s*->\s*(?:Method|Field)\s+([\w$]+)/i);
        if (pp) {
          e.mixinConfig = pp[1];
          e.mixinName = pp[2];
          e.modId = (pp[3] || pp[1].replace(/\.json$/i, "").replace(/^mixins\./i, "").split(".")[0]).trim();
          e.mixinCallback = pp[4];
          e.mixinException = "MixinPreProcessorException";
          delete e.suspectPage;
          // 失败原因是 Mixin 里引用了目标类所在模组已经删掉的类/字段
          const ppcnf = t.slice(t.indexOf(pp[0]), t.indexOf(pp[0]) + 2500).match(/ClassNotFoundException:\s*([\w.$]+)/);
          if (ppcnf) e.mixinMissingRefClass = ppcnf[1].replace(/\//g, ".");
          const ppnse = t.slice(t.indexOf(pp[0]), t.indexOf(pp[0]) + 2500).match(/NoSuch(?:Field|Method)Error:\s*([\w.$]+)/);
          if (ppnse) e.mixinMissingRefClass = ppnse[1].replace(/\//g, ".");
        }
      }
      const detail = e.invalidDescriptor ? null : t.slice(mxe.index + mxe[0].length).match(/^:\s*([^\n]{0,180})/);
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
    const cif = t.match(/Critical injection failure:[^\n]{0,300}?\bin\s+([\w.$-]+?\.json):([\w.$]+)\s+from mod\s+(\S+)/i)
      // 回调签名很长时（例如 Callback method x(...)V in a.json:B failed injection check, ... ），from mod 会被推远
      || t.match(/Critical injection failure:[^\n]{0,1200}?\bin\s+([\w.$-]+?\.json):([\w.$]+)\b[^\n]{0,1200}?\bfrom mod\s+(\S+)/i)
      // 有的写法只有 “in xxx.mixins.json:Y failed injection check, (0/1) succeeded. Scanned 1 target(s). Using refmap xxx.refmap.json”，没有 from mod
      || t.match(/Critical injection failure:[^\n]{0,1200}?\bin\s+([\w.$-]+?\.mixins?\.json):([\w.$]+)\b[^\n]{0,600}?failed injection check/i);
    if (cif) {
      e.injectionFailed = true;
      e.mixinException = "InjectionError";
      e.mixinConfig = cif[1];
      e.mixinName = cif[2];
      e.modId = (cif[3] || cif[1].replace(/\.mixins?\.json$/i, "").split(".")[0]).trim();
      e.mixinDetail = (t.slice(cif.index, cif.index + 900).match(/failed injection check[^\n]{0,140}/) || [""])[0].trim();
      const fm = t.match(/Failed to create mod instance\.\s*ModID:\s*([\w.-]+)/i);
      if (fm) e.failedMod = fm[1];
      const cb = t.slice(cif.index, cif.index + 400).match(/Crit(?:ical)? injection failure:\s*Callback method\s+([\w$]+)\s*\(/i)
        || t.slice(cif.index, cif.index + 400).match(/Callback method\s+([\w$]+)\s*\(/)
        || t.slice(cif.index, cif.index + 400).match(/(?:Redirector|ModifyArg|ModifyConstant|ModifyVariable|Injector)\s+([\w$]+)\s*\(/);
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
    const sc = t.match(/Scanned\s+(\d+)\s+target\(s\)/i);
    if (sc) e.scannedCount = Number(sc[1]);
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
    if (!e.failedMod) {
      const fm2 = t.match(/Failed to create mod instance\.\s*ModID:\s*([\w.-]+)/i);
      if (fm2) e.failedMod = fm2[1];
    }
    const redirect = t.match(/already redirected by\s+([\w.$-]+?)\.mixins?\.json:([\w.$]+)/i);
    if (redirect && !e.injectConflictKind) {
      e.redirectMod = redirect[1].split(".")[0];
      e.redirectMixin = redirect[2];
      const rs = t.match(/@Redirect conflict\.\s*Skipping\s+([\w.$-]+?)\.mixins?\.json/i);
      if (rs) e.redirectSource = rs[1].split(".")[0];
      if (!e.modId) e.modId = (t.match(/@Redirect conflict[\s\S]{0,200}?([\w.$-]+?)\.mixins?\.json:/i) || [])[1];
    }
    // 只在 “Mixin apply ... failed ... -> 类名” 这种同一行里取目标类，避免把更新检查的 "(-> mc26.3)" 当成类名
    const injected = t.match(/Mixin apply (?:for mod [^\n]*? )?failed[^\n]*?->\s*([\w.$]+)/i)
      || t.match(/(?:Mixin|MixinApplyError)[^\n]{0,200}->\s*((?:[a-z][\w$]*\.){2,}[\w$]+)/i);
    if (!injected) {
      const into = t.match(/\binto ([\w.$/]+)::/i);
      if (into && !(e.injectionFailed && e.targetClass)) e.targetClass = into[1].split(/[./]/).pop();
    }
    if (injected && !(e.injectionFailed && e.targetClass) && !/^APPLY$/i.test(injected[1])) e.targetClass = injected[1].split(/[./]/).pop();
    // 崩溃报告里的 "Mixin transformation of <类> failed" 是最权威的目标类
    const trf = t.match(/Mixin transformation of\s+([\w.$]+)\s+failed/i);
    if (trf) e.targetClass = trf[1];
    const missing = t.match(/could not find any targets matching '([^']+)'/i);
    if (missing) {
      e.missingMethod = missing[1];
      // 目标类在 “... in net/caffeinemc/...DefaultColorProviders$VanillaAdapter” 里可能是斜杠形式，
      // 直接取全限定名，避免前面的 “-> 类名” 只取到短名
      const tgAll = t.match(/could not find any targets matching '[^']+' in ([\w.$/]+)/i);
      if (tgAll) e.targetClass = tgAll[1].replace(/\.$/, "").replace(/\//g, ".");
    }
    const mergedLine = t.match(/InvalidInjectionException[:\s]*@At\([^\n]{0,400}?cannot inject into ([^\n]{0,200}?) merged by ([\w.$]+)/i);
    if (mergedLine) {
      // 只保留关键片段：@At 的类型、被注入的方法、被谁改过，避免超长引用把 merged by 截掉
      const at = (mergedLine[0].match(/@At\("(\w+)"\)/) || [])[1] || "";
      const onM = mergedLine[0].match(/on ([\w.$/:]+)::([\w$]+)/);
      const into = mergedLine[1].trim();
      const intoM = into.match(/::([\w$]+)(\([^)]*\))?/);
      e.mergedByRaw = `@At("${at}") 在 ${onM ? `${onM[1].split("/").pop()}::${onM[2]}` : "目标方法"} 上 cannot inject into ${intoM ? intoM[1] : into.slice(0, 80)}${intoM && intoM[2] ? intoM[2] : ""}，merged by ${mergedLine[2]}`;
      e.mergedTargetMethod = intoM ? intoM[1] : "";
    }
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
      // 目标类可能写成 net/caffeinemc/... 这种斜杠形式，[\w.$] 匹配不到 /
      const tg = t.match(/could not find any targets matching '[^']+' in ([\w.$/]+)/i);
      if (tg) e.targetClass = tg[1].replace(/\.$/, "").replace(/\//g, ".");
      else {
        // 不在 MixinApplyError 块里时也要从 could not find ... in 行取全限定名（斜杠形式）
        const tg2 = t.match(/could not find any targets matching '[^']+' in ([\w.$/]+)/i);
        if (tg2) e.targetClass = tg2[1].replace(/\.$/, "").replace(/\//g, ".");
      }
      const cm = t.match(/annotation on ([\w$]+) could not find any targets/i);
      if (cm) e.mixinCallback = cm[1];
    }
  }
  // 被注入的目标类所在模组：按 targetClass 的包段在日志的 Found mod file 行里找对应 jar
  // （例如 net.caffeinemc.mods.sodium... → 用 sodium 匹配 "sodium-neoforge-0.6.13+mc1.21.1.jar"）
  if (e.targetClass && !e.mixinTargetJar) {
    const segs = e.targetClass.split(".").filter((x) => x.length >= 4 && !/^(?:net|com|org|io|mods|client|common|server|api|core|util|impl|world)$/i.test(x));
    const foundLines = Array.from(t.matchAll(/Found mod file\s+"?([^"\n]*?\.jar)"?/gi)).map((x) => x[1]);
    const pick = segs.find((sg) => {
      const esc = sg.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      return foundLines.some((j) => new RegExp(`(?:^|[^\\w])${esc}(?:[^\\w]|$)`, "i").test(j.replace(/\.jar$/i, "")));
    });
    if (pick) {
      const esc = pick.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      e.mixinTargetJar = foundLines.find((j) => new RegExp(`(?:^|[^\\w])${esc}(?:[^\\w]|$)`, "i").test(j.replace(/\.jar$/i, ""))) || "";
    }
  }

  // 10) 着色器（只认明确的编译/链接失败，避免把 maxGlslCacheSize 之类设置项当成 GLSL 错误）
  // 10a) GLSL 程序链接失败：Link error: L0001 Shader languages do not match
  // 崩溃报告里的 Suspected Mods 先一步设成 suspected_mod 时，明确的 Link error 仍应判着色器
  if (!e.type || e.type === "suspected_mod" || (e.type === "shader" && !e.shaderCaller)) {
    const le = t.match(/Link error:\s*(L\d+\s+Shader languages do not match\.?|(?:Error:\s*)?shader version mismatch\.?)/i);
    if (le) {
      e.type = "shader";
      delete e.suspectPage;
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
  if ((!e.type || e.type === "shader" || (e.type === "mixin_early_load"
    && /(?:Description:\s*(?:Initializing game|Rendering overlay)|Crash Report)/i.test(t)))
    && /Failed to compile shader:?\s*\d*/i.test(t)) {
    const fc = t.match(/(Failed to compile shader:?\s*\d+)/i);
    e.type = "shader";
    e.shaderCompile = fc ? fc[1].trim() : "Failed to compile shader";
    // 模组列表有两种布局：
    //   Fabric：  jar | modid | version      Forge 1.12： | 状态 | modid | version | jar |
    // 用“含 .jar 的那一列”定位 jar，模组 id 取它前一个非空单元格
    const modTable = [];
    for (const line of t.split("\n")) {
      if (!line.includes("|")) continue;
      const cols = line.split("|").map((x) => x.trim());
      const ji = cols.findIndex((c) => /\.jar$/i.test(c.split(/\s+/).pop() || ""));
      if (ji < 0) continue;
      const file = cols[ji].split(/\s+/).pop();
      let mod = "";
      for (let k = ji - 1; k >= 0; k--) {
        const c = cols[k];
        // 跳过纯版本号、加载状态标记
        if (!/^[\w.-]+$/.test(c)) continue;
        if (/^v?\d+(?:\.\d+)*[A-Za-z]?$/.test(c)) continue;
        if (/^(?:LCH|LCHIJA|LCHI|None)$/i.test(c)) continue;
        mod = c;
        break;
      }
      if (!mod) continue;
      modTable.push({ jar: file, mod });
    }
    const frames = [];
    for (const line of t.slice(fc ? fc.index : 0).split("\n")) {
      if (frames.length && /^\[?\d/.test(line)) break;
      if (!/^\s+at\s/.test(line)) continue;
      const cm2 = line.match(/at\s+(?:[\w-]+\/\/?)?((?:[\w$]+\.)+[\w$]+)(?:\.<[\w$]+>)?\(/);
      if (!cm2) continue;
      if (/^(?:java|jdk|sun|net\.minecraft|com\.mojang|net\.fabricmc|org\.spongepowered|cpw\.|mio\.|net\.minecraftforge\.)/i.test(cm2[1])) continue;
      const jm = line.match(/\[([^\]]+\.jar)/);
      frames.push({ cls: cm2[1], jar: jm ? jm[1].split(/[\\/]/).pop() : "" });
    }
    const sf = frames[0];
    if (sf) {
      e.shaderClass = sf.cls.split(".").slice(-2, -1)[0] || sf.cls;
      const tbl = modTable.find((mm) => sf.cls.split(".").includes(mm.mod));
      // 启动器/加载器自己的 jar 不能当成模组
      const launcherJar = /^(?:MioLaunchWrapper|launchwrapper|forge|fml|modlauncher|securejarhandler|fmlloader|knot|fabric-loader)/i;
      const useJar = sf.jar || (frames.find((f) => f.jar && !launcherJar.test(f.jar)) || {}).jar || "";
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
    } else if (cls && !/^(?:java|javax|jdk|sun|javafx|org\.openjfx)\./.test(cls) && !/^icyllis\.modernui(?:\.|$)/i.test(cls) && !e.missingLib) {
      const segs = cls.split(".");
      const modIdx = segs.findIndex((x) => /^mods?$/i.test(x));
      const skipSeg = new Set(["com", "net", "org", "io", "dev", "me", "cn", "top", "client", "server", "common", "core", "api", "impl", "internal", "util", "utils", "lib", "libs", "mod", "mods"]);
      let dep = modIdx >= 0 && segs[modIdx + 1] ? segs[modIdx + 1] : "";
      if (!dep) dep = segs.slice(0, -1).find((x) => !skipSeg.has(x.toLowerCase()) && /^[a-z][a-z0-9_]{2,}$/.test(x)) || "";
      if (dep) {
        const prev = e.modId;
        e.type = "missing_dep";
        e.modName = prev;
        e.depId = dep;
        e.missingClass = cls;
        e.suspectPage = "noclassdeffounderror";
        e.suspect = true;
      }
    }
  }
  // 11.5) 渲染模组引用了未安装的 API 类（Iris/Embeddium 框架帧里 NoClassDefFoundError）
  {
    const occ = Array.from(t.matchAll(/(?:ClassNotFoundException|NoClassDefFoundError):\s*([\w.$/]+)/g)).filter((m) => {
      const start = t.lastIndexOf("\n", m.index) + 1;
      const end = t.indexOf("\n", m.index);
      const line = t.slice(start, end < 0 ? t.length : end);
      // “Error loading class: X (ClassNotFoundException: X)” 是 WARN 级的可选兼容层探测，不是缺前置
      return !/Error loading class:\s*[^\s(]+\s*\([^)]*(?:ClassNotFoundException|NoClassDefFoundError)/i.test(line)
        && !/\bMixin\/WARN\].*(?:Error loading class:|@Mixin target\b)/i.test(line);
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
  const modelLoaderHits = Array.from(t.matchAll(/Model loader '([^']+)' not found/g)).map((m) => m[1]);
  if (modelLoaderHits.length) {
    if (!e.modelId) e.modelId = modelLoaderHits[0];
    e.modelLoaders = modelLoaderHits.filter((v, i, arr) => arr.indexOf(v) === i);
  }
  if (/Porting Lib/i.test(t)) e.logHasPortingLib = true;
  if (!e.modelResource) {
    const mr = t.match(/Encountered an exception when loading model definition of model\s+([^\s]+)/i)
      || t.match(/FileNotFoundException:\s*([^\s]*(?:blockstates|models)\/[^\s]+\.json)/i);
    if (mr) e.modelResource = mr[1].trim();
  }
  if (!e.modelVariant) {
    const mv = t.match(/Exception loading model for variant\s+([^\s]+)/i)
      || t.match(/Exception loading blockstate for the variant\s+([^\s#]+)/i);
    if (mv) e.modelVariant = mv[1].trim();
  }
  if (e.modelResource && !e.modelError) {
    const esc = e.modelResource.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const me = t.match(new RegExp(`FileNotFoundException:\\s*${esc}`, "i"));
    if (me) e.modelError = me[0].trim();
  }
  if (/ModelBlockDefinition\$MissingVariantException/i.test(t)) e.modelMissingVariant = true;
  const ms = t.match(/Suppressed additional (\d+) model loading errors for domain (\S+)/i);
  if (ms) {
    e.modelSuppressedCount = ms[1];
    e.modelSuppressedDomain = ms[2];
  }
  if (!e.slot) {
    const sl = t.match(/Slot (\d+) not in valid range - \[(\d+),(\d+)\)/i);
    if (sl) {
      e.slot = Number(sl[1]);
      e.slotRange = `[${sl[2]}, ${sl[3]})`;
    }
  }
  if (!e.missingClass) {
    const cnHits = Array.from(t.matchAll(/^(?:\[[^\]]*\]\s*)*(?:Caused by: )?(?:java\.lang\.)?(?:ClassNotFoundException|NoClassDefFoundError): ([\w.$/]+)/gm));
    // Forge EventSubclassTransformer 异步给事件类找父类失败（Could not find parent ...）时会打一串缺类栈，
    // 但只是事件总线转换失败，游戏仍可继续启动；跳过这些命中避免误判成致命缺类
    const isEventSubclassNoise = (m) => {
      const before = t.slice(Math.max(0, m.index - 1200), m.index);
      return /(?:Could not find parent\s+\S+\s+for class\s+\S+|An error occurred building event handler)/i.test(before);
    };
    const cn = cnHits.find((m) => !/Error loading class:/.test(m[0]) && !isEventSubclassNoise(m));
    if (cn && !/Error loading class:/.test(cn[0])) {
      e.missingClass = cn[1].replace(/\//g, ".");
      // Forge 改写原版类时，一条原版类找不到往往跟着一串同样的 FATAL
      e.missingCount = (t.match(/Failed to find class\s+[\w.$]+/g) || []).length;
      if (!e.launchVersionArg) {
        const va = t.match(/--version,?\s+([\w.-]+)/);
        if (va) e.launchVersionArg = va[1];
      }
      const loaderClass = e.missingClass.match(/^(cpw\.mods\.bootstraplauncher\.BootstrapLauncher|net\.fabricmc\.loader\.impl\.launch\.knot\.Knot(?:Client|Server)|org\.quiltmc\.loader\.impl\.launch\.knot\.Knot(?:Client|Server))$/i);
      if (loaderClass) {
        e.type = "loader_class_missing";
        e.suspectPage = "loader-entry-class-missing";
        e.loaderName = /bootstraplauncher/i.test(e.missingClass) ? "Forge" : /quiltmc/i.test(e.missingClass) ? "Quilt" : "Fabric";
        // 启动参数里 -p 指向了 bootstraplauncher / securejarhandler，但 JVM 仍报 Unknown module：
        // 说明模块路径上的 jar 文件缺失或为空（libraries 没下全）
        const um = t.match(/Unknown module:\s*(cpw\.mods\.(?:bootstraplauncher|securejarhandler))/i);
        if (um) e.loaderModuleMissing = um[1];
        const lp = t.match(/cpw\/mods\/bootstraplauncher\/[\w.]+\/(bootstraplauncher-[\w.]+\.[Jj][Aa][Rr])/);
        if (lp) e.loaderModuleJar = lp[1];
        e.loaderJre = (t.match(/app_runtime\/java\/(jre\d+)\//i) || [])[1];
      } else if (/net\.minecraftforge\.fml\.common\.launcher\.FMLTweaker/.test(cn[1])) e.suspectPage = "forge-install-corrupted";
      // 缺类本身带着相关模组的包段（如 org.mtr.libraries.*），并且崩溃栈里有调用它的模组类：
      // 说明是这个模组的 jar 不完整 / 版本不对，而不是少装了一个前置
      {
        const headIdx = t.search(/Description:\s*(?:Exception in server tick loop|Ticking[^\n]*)|ExceptionInInitializerError|net\.minecraft\.crash\.ReportedException/);
        const mcAt = headIdx >= 0 ? headIdx : t.search(/(?:ClassNotFoundException|NoClassDefFoundError):\s*(?:java\.lang\.)?[\w.$/]*/i);
        if (mcAt >= 0) {
          const seg = t.slice(mcAt, mcAt + 6000);
          const fw = /^(?:java|javax|jdk|sun|net\.minecraft|net\.minecraftforge|net\.neoforged|net\.fabricmc|org\.quiltmc|org\.spongepowered|com\.google|com\.mojang|cpw|org\.apache|io\.netty)\./i;
          for (const fr of seg.matchAll(/^\s*at\s+(?:knot\/\/)?((?:[\w$]+\.)+[\w$]+)\.([\w$<>]+)\(/gm)) {
            // Forge 的 TransformerWrapper 会把 coremod 帧写成 $wrapper.xyz.phanta.tconevo.*
            const cls = fr[1].replace(/^\$wrapper\./, "");
            if (fw.test(cls)) continue;
            if (cls === e.missingClass) continue;
            e.missingCallerClass = `${cls}.${fr[2]}`;
            const parts = cls.split(".");
            const root = parts.slice(0, 2).join(".");
            // 模组 id 一般就是包名第二段（org.mtr.* → mtr），不是 shadow 库那一段；
            // 遇到 io.github.xxx / com.github.xxx 这类前缀时继续往后找
            const mid = pickModId(parts);
            if (mid && new RegExp(`(?:^|\\n)\\s*-\\s+${mid}\\s+[\\w.*+~-]+\\s*$`, "im").test(t)) e.missingCallerMod = mid;
            else {
              const escMid = mid.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
              const jm = Array.from(t.matchAll(/([^\s[\]'"/\\]+)\.jar/gi))
                .map((x) => x[1].split(/[\\/]/).pop())
                .find((j) => new RegExp(`(?:^|[-_])${escMid}(?:[-_.@+]|$)`, "i").test(j));
              if (jm) e.missingCallerMod = jm;
              // 模组列表和 jar 名里都没有这个 id 时（例如 coremod 只在 tweaker 里出现），
              // 用包名末段兜底，别让调用方变成 undefined
              else if (mid) e.missingCallerMod = mid;
            }
            e.missingCallerPkg = root;
            break;
          }
          // NeoForge / ModLauncher 的帧形如 TRANSFORMER/gimers_quest@1.0.0/dev.skilltree.lists.ItemLists.refreshQuestCaches(...)
          if (!e.missingCallerClass) {
            const tf = seg.match(/^\s*at\s+TRANSFORMER\/([\w.-]+)@[^/\n]*\/([\w.$]+)\.([\w$<>]+)\(/m);
            if (tf && !/^(?:java|javax|jdk|sun|net\.minecraft|net\.neoforged|net\.minecraftforge|net\.fabricmc|org\.spongepowered|com\.google|com\.mojang|cpw|org\.apache|io\.netty)\./i.test(tf[2])) {
              e.missingCallerClass = `${tf[2]}.${tf[3]}`;
              e.missingCallerPkg = tf[2].split(".").slice(0, 2).join(".");
              const listed = new RegExp(`(?:^|\\n)\\s*-\\s+${tf[1]}\\s+[\\w.+~-]+\\s*$`, "im").test(t)
                || new RegExp(`Found mod file "[^"]*${tf[1].replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`, "i").test(t)
                || new RegExp(`TRANSFORMER/${tf[1].replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}@`, "i").test(t);
              if (listed) e.missingCallerMod = tf[1];
            }
          }
        }
      }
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
    } else {
      // 另一种写法：InvalidMixinException: @Shadow field culling was not located in the target class dev.tr7zw.entityculling.CullTask. No refMap loaded.
      const sh2 = t.match(/@Shadow (method|field) ([\w$]+) was not located in the target class ([\w.$]+)/i);
      if (sh2) {
        e.shadowKind = sh2[1];
        e.missingMethod = sh2[2];
        // 优先用 @Shadow 行里的完整目标类名（前面 injected 分支可能只取了短名）
        e.targetClass = sh2[3].replace(/\.+$/, "");
        const ma = t.match(/Mixin apply for mod ([\w.-]+) failed ([\w.$-]+\.json):([\w.$]+)[^\n]{0,200}?->\s*([\w.$]+)/i);
        if (ma) {
          e.modId = e.modId || ma[1];
          e.mixinConfig = e.mixinConfig || ma[2];
          e.mixinName = e.mixinName || ma[3];
          e.targetClass = e.targetClass || ma[4];
        }
      }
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
      // 记录“哪个模组在引用这个类”：注册自动订阅者 / 创建模组实例时崩的模组，以及它的 jar
      const sub = t.match(/Failed to register automatic subscribers\.\s*ModID:\s*([\w.-]+)/i);
      if (sub) {
        e.mcOwner = sub[1];
        e.mcOwnerLine = sub[0].trim();
        // 崩溃报告里 -- MOD x -- 与 Mod File 之间可能隔着整段栈帧，窗口要放宽，但不能越过下一个模组段
        const secStart = t.search(new RegExp(`-- MOD ${sub[1].replace(/[.*+?^${}()|[\]\\]/g, "\\$&")} --`, "i"));
        const mf = secStart >= 0 ? t.slice(secStart, secStart + 6000).match(/Mod File:\s*([^\n]+?\.jar)/i) : null;
        if (mf) e.mcOwnerJar = mf[1].split(/[\\/]/).pop();
        const fm = t.match(/-- MOD [\w.-]+ --[\s\S]{0,400}?Failure message:\s*([^\n]+)/i);
        if (fm) e.mcOwnerFailure = fm[1].trim().slice(0, 160);
      }
      if (!e.mcOwner) {
        const cf = t.match(/Failed to create mod instance\.\s*ModID:\s*([\w.-]+)/i);
        if (cf) {
          e.mcOwner = cf[1];
          e.mcOwnerLine = cf[0].trim();
          const seg0 = t.slice(cf.index, cf.index + 2500);
          const jm0 = seg0.match(/\[([^\]]+?\.jar)/i);
          if (jm0) e.mcOwnerJar = jm0[1].split(/[\\/]/).pop();
        }
      }
      // 缺类所属的包名段（如 com.atsuishio.superbwarfare）在日志里是否还有别的痕迹
      // 跳过 api/client/core 这类通用段，免得把原版 client jar 当成缺失类所属模组
      const GENERIC_PKG = new Set(["client", "server", "common", "core", "api", "util", "utils", "lib", "libs", "library", "libraries", "minecraft", "forge", "fabric", "neoforge", "mod", "mods", "internal", "impl", "event", "events", "gui", "render", "rendering", "world", "entity", "entities", "block", "blocks", "item", "items", "network", "data", "config", "command", "commands", "text", "math", "json"]);
      const segs = e.missingClass.split(".").slice(0, -1).filter((x) => x.length >= 4 && !GENERIC_PKG.has(x.toLowerCase()));
      const segMatch = (seg) => {
        const esc = seg.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        const modListM = t.match(new RegExp(`(?:^|\\n)\\s*-\\s+${esc}\\s+([\\w.+~-]+)\\s*$`, "im"));
        const jarM = t.match(new RegExp(`(?:^|[^\\w-])(${esc}[-_][^\\s]*?\\.jar)`, "i"));
        const inFound = new RegExp(`Found mod file\\s+(?:[\\w.-]*-)?${esc}(?=[-_.\\s\\[])[^\\n]*?\\.jar`, "i").test(t);
        if (modListM || jarM || inFound) {
          let version = modListM ? modListM[1] : "";
          if (!version && jarM) {
            const v = jarM[1].replace(/\.jar$/i, "").match(/[-_](\d+(?:\.\d+)+(?:[-+][A-Za-z0-9.]+)?)/);
            if (v) version = v[1];
          }
          return { version };
        }
        // 共享命名空间（如 meldexun.asmutil2 与 meldexun.nothirium/renderlib）：
        // 从日志里同前缀的其它包名反查对应的已装 jar，优先带 lib/core/api/asm/util 的依赖 jar
        const subRe = new RegExp(`\\b${esc}\\.([a-z][a-z0-9_]+)`, "gi");
        const subs = new Set();
        let sm;
        while ((sm = subRe.exec(t)) !== null) subs.add(sm[1]);
        const jars = [];
        for (const sb of subs) {
          const jre = new RegExp(`([\\w.-]*${sb}[\\w.-]*\\.jar)`, "gi");
          let jm2;
          while ((jm2 = jre.exec(t)) !== null) {
            const base = jm2[1].split(/[\\/]/).pop();
            if (!jars.includes(base)) jars.push(base);
          }
        }
        const libJar = jars.find((j) => /lib|core|api|asm|util/i.test(j.replace(/\.jar$/i, "")));
        const pick = libJar || jars[0];
        if (!pick) return null;
        const nm = pick.replace(/\.jar$/i, "").replace(/[-_]\d[\w.+-]*$/, "");
        const vm = pick.replace(/\.jar$/i, "").match(/[-_](\d+(?:\.\d+)+(?:[-+][A-Za-z0-9.]+)?)$/);
        return { version: vm ? vm[1] : "", jar: pick, name: nm };
      };
      const installedSeg = segs.map((seg) => [seg, segMatch(seg)]).find(([, info]) => info);
      const missingPkg = installedSeg ? "" : segs.find((seg) => {
        const esc = seg.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        const hasJar = new RegExp(`(?:^|[^\\w-])${esc}[-_][^\\s]*?\\.jar`, "i").test(t);
        const inModList = new RegExp(`(?:^|\\n)\\s*-\\s+${esc}\\s+[\\w.+~-]+\\s*$`, "im").test(t);
        const inFound = new RegExp(`Found mod file\\s+(?:[\\w.-]*-)?${esc}(?=[-_.\\s\\[])[^\\n]*?\\.jar`, "i").test(t);
        return !hasJar && !inModList && !inFound;
      });
      if (installedSeg) {
        e.mcInstalledDep = installedSeg[1].name || installedSeg[0];
        e.mcInstalledVersion = installedSeg[1].version || "";
        e.mcInstalledJar = installedSeg[1].jar || "";
        e.mcPkgSeg = installedSeg[0];
      } else if (missingPkg) {
        e.mcPkgSeg = missingPkg;
        e.mcPkgOnlyInError = true;
      } else {
        e.mcPkgSeg = segs.length >= 2 ? segs[segs.length - 1] : "";
      }
      // 缺类本身带着相关模组的包段（如 org.mtr.libraries.*），并且崩溃栈里有调用它的模组类：
      // 说明是这个模组的 jar 不完整 / 版本不对，而不是少装了一个前置
      {
        // 从崩溃头开始找（缺类的 Caused by 段里只有加载器帧，真正调用它的模组帧在外层栈）
        const headIdx = t.search(/Description:\s*(?:Exception in server tick loop|Ticking[^\n]*)|ExceptionInInitializerError|net\.minecraft\.crash\.ReportedException/);
        const mcAt = headIdx >= 0 ? headIdx : t.search(/(?:ClassNotFoundException|NoClassDefFoundError):\s*(?:java\.lang\.)?[\w.$/]*/i);
        if (mcAt >= 0) {
          const seg = t.slice(mcAt, mcAt + 6000);
          const fw = /^(?:java|javax|jdk|sun|net\.minecraft|net\.minecraftforge|net\.neoforged|net\.fabricmc|org\.quiltmc|org\.spongepowered|com\.google|com\.mojang|cpw|org\.apache|io\.netty)\./i;
          for (const fr of seg.matchAll(/^\s*at\s+(?:knot\/\/)?((?:[\w$]+\.)+[\w$]+)\.([\w$<>]+)\(/gm)) {
            const cls = fr[1].replace(/^\$wrapper\./, "");
            if (fw.test(cls)) continue;
            if (cls === e.missingClass) continue;
            e.missingCallerClass = `${cls}.${fr[2]}`;
            const parts = cls.split(".");
            const root = parts.slice(0, 2).join(".");
            // 该包段对应的模组 id：模组列表里 “- mtr xxx” 或 jar 名
            const mid = pickModId(parts);
            if (mid && new RegExp(`(?:^|\\n)\\s*-\\s+${mid}\\s+[\\w.*+~-]+\\s*$`, "im").test(t)) e.missingCallerMod = mid;
            else {
              const escMid = mid.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
              const jm = Array.from(t.matchAll(/([^\s[\]'"/\\]+)\.jar/gi))
                .map((x) => x[1].split(/[\\/]/).pop())
                .find((j) => new RegExp(`(?:^|[-_])${escMid}(?:[-_.@+]|$)`, "i").test(j));
              if (jm) e.missingCallerMod = jm;
            }
            e.missingCallerPkg = root;
            break;
          }
        }
      }
    }
  }
  if (/ConcurrentModificationException/.test(t)) {
    const at = t.search(/ConcurrentModificationException/);
    const stack = t.slice(at, at + 7000);
    // ModLauncher 自身的 LaunchPluginHandler.computeLaunchPluginTransformerSet 在并发加载模组时
    // 遍历插件 HashMap 被修改：这不是相关模组的问题，而是加载器/启动阶段的竞态
    e.concurrentLoaderRace = /cpw\.mods\.modlauncher\.LaunchPluginHandler\.computeLaunchPluginTransformerSet/i.test(t)
      || /LaunchPluginHandler\.computeLaunchPluginTransformerSet\(/i.test(t);
    if (e.concurrentLoaderRace) {
      // 同时失败的所有模组（每个 “Failed to create mod instance. ModID: x”）
      const failed = Array.from(t.matchAll(/Failed to create mod instance\.\s*ModID:\s*([\w.-]+)/g)).map((m) => m[1]);
      e.concurrentFailedMods = Array.from(new Set(failed)).slice(0, 6);
    }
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

  // 只给“日志里确实提到了”的 JVM 参数/报告文件名打标记，文案里没提到就不提具体名字
  e.logHasAlwaysPreTouch = /AlwaysPreTouch/i.test(t);
  e.logHasTieredStop = /TieredStopAtLevel/i.test(t);
  e.logHasReplayPid = /replay_pid/i.test(t);
  e.logHasCrashReports = /crash-reports/i.test(t);
  e.logHasLatestLog = /latest\.log/i.test(t);
  e.logHasMobileGlues = /MobileGlues/i.test(t);
  e.logHasModsToml = /mods\.toml/i.test(t);
  e.logHasFabricModJson = /fabric\.mod\.json/i.test(t);
  e.logHasModMetaFile = e.logHasModsToml || e.logHasFabricModJson;
  e.logHasFabricApi = /fabric-api/i.test(t);
  e.logHasLibcSo = /libc\.so/i.test(t);
  e.logHasInvalidMixin = /InvalidMixinException/i.test(t);
  e.logHasKnot = /Knot(?:Client|Server)/.test(t);
  e.logHasSessionLock = /session\.lock/i.test(t);
  e.logHasForgeWord = /(?:minecraftforge|neoforged|fml\.(?:neo)?forgeb?Version|neoforge|(?:^|[^A-Za-z])(?:Neo)?Forge(?:$|[^A-Za-z]))/i.test(t);
  e.logHasNeoForge = /neoforge/i.test(t);
  e.logHasFabricLoader = /Fabric Loader|net\.fabricmc\.loader/i.test(t);
  e.logHasUnsatisfiedLinkError = /UnsatisfiedLinkError/.test(t);
  e.logHasFabricLanguageKotlin = /fabric-language-kotlin/i.test(t);

  // 同一份日志里可能有多处独立的 Mixin 失败（不同模组、不同目标类），逐条收集，别只讲最后一处
  {
    const fails = [];
    const seen = new Set();
    // condenseLog 会保留这种行：
    //   Caused by: ...MixinApplyError: Mixin [cfg:Name] from phase [DEFAULT] in config [cfg] FAILED during APPLY
    // 紧随其后的 Caused by 才是具体原因（InvalidAccessorException / InvalidInjectionException）
    const mRe = /Mixin \[([\w.$-]+?\.json):([\w.$]+)\] from phase \[[^\]]*\] in config \[([^\]]*)\] FAILED/g;
    let mm;
    while ((mm = mRe.exec(t)) !== null) {
      const cfg = mm[1];
      const mixin = mm[2];
      const mod = cfg.replace(/\.json$/, "").replace(/^mixins\./, "").split(".")[0].trim();
      // 目标类：同一段里 Mixin apply failed cfg:Name -> target
      const around = t.slice(Math.max(0, mm.index - 600), mm.index + 300);
      const tg = around.match(new RegExp(`Mixin apply failed\\s+${cfg.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}:${mixin.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*->\\s*([\\w.$]+)`));
      const target = tg ? tg[1] : "";
      // 窗口不能越过下一条 Mixin [...] 块，否则会把后面的异常错配到这一条上
      const after = t.slice(mm.index + mm[0].length, mm.index + mm[0].length + 4000);
      const nextMixin = after.search(/Mixin \[[\w.$-]+?\.json:[\w.$]+\]/);
      const win = t.slice(mm.index, mm.index + mm[0].length + (nextMixin >= 0 ? nextMixin : 4000));
      const exc = win.match(/Caused by:\s*[\w.]*?\.(Invalid\w*Exception)/);
      const excName = exc ? exc[1] : "";
      const acc = win.match(/\bInvalidAccessorException\b/);
      let detail = "";
      if (acc) {
        const w2 = win.slice(acc.index, acc.index + 400);
        const nf = w2.match(/No candidates were found matching\s+([\w$]+)\s*[:(]/);
        const at = w2.match(/\bin\s+([\w/$]+)\s+for\s+/);
        if (nf) detail = `${nf[1]}${at ? `（${at[1].replace(/\//g, ".")}）` : ""}`;
      }
      if (!detail) {
        const inj = win.match(/Critical injection failure:\s*(@\w+ annotation on [\w$]+|[^\n]{0,120})/);
        if (inj) {
          const raw = inj[1].trim();
          // 去掉被截断到一半的方法名（lambda$all 这种）
          detail = raw.replace(/matching\s+'?[^'\s]*$/, "").replace(/\s*$/, "").slice(0, 120);
        }
      }
      const key = `${cfg}@@${mixin}`;
      if (seen.has(key)) continue;
      seen.add(key);
      fails.push({ mod, cfg, mixin, target, exc: excName, detail });
    }
    if (fails.length > 1) e.mixinFailures = fails;
  }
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
      // 缺失类就在调用方自己的包里（例如 mcopilot 调 dev.chefe.mcopilot...UiDataFeed$WhenMappings）：
      // 是调用方 jar 自己少了类，不能把包段 ui/data 误当成某个依赖模组的 id
      const callerPkg = hostFull.replace(/\.[^.]+$/, "");
      if (cls === callerPkg || cls.startsWith(`${callerPkg}.`)) continue;
      const callerPkgSegs = callerPkg.split(".");
      let dep = "";
      for (const seg of segs) {
        if (seg.length < 3 || seg === callerMod || callerPkgSegs.includes(seg)) continue;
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
      // 异常常常是上一行的续行（上一行才是带 [线程名/级别] 的日志头），连上一行一起看
      const prevStart = t.lastIndexOf("\n", Math.max(0, lineStart - 2));
      const prevLine = lineStart > 0 ? t.slice(prevStart + 1, Math.max(prevStart + 1, lineStart - 1)) : "";
      const ctx = `${prevLine}\n${line}`;
      if (/Exception while fetching manifest/i.test(line) && /Using cached version or offline fallback/i.test(line)) return false;
      // WARN 级且明确写了“回退 / 用缓存继续”的联网失败：程序自己已经降级跑下去了，不是启动失败原因
      // 例如 I18nUpdate “V2 resource pipeline failed; falling back to V1: UnknownHostException ...”
      if (/\[(?:WARN|WARNING)\]/i.test(line) && /falling back|fallback|using cached|will retry|offline mode/i.test(line)) return false;
      // 非主线程/后台线程把联网异常 printStackTrace 到 STDERR：可选功能失败，不阻塞启动
      if (/STDERR/.test(line) && /Thread-\d+|ForkJoin|Worker|ContributorListLoader|VersionChecker|Patreon|Hub/i.test(line)) return false;
      // 异常来自后台线程（Thread-N / ForkJoinWorker / 模组自己的加载线程）：
      // 主线程还会继续加载，这类联网失败不是启动失败原因
      if (/\[(?:Thread-\d+|Worker[^\]/]*|[\w.-]*ForkJoin[^\]]*|[\w.-]*Contributor[^\]]*)[/\]]/.test(ctx)) return false;
      // 更新检查 / 遥测这类“连不上网也不影响游戏”的 WARN 块不是启动失败原因
      const before = t.slice(Math.max(0, m.index - 600), m.index);
      if (UPDATE_CHECK_NOISE_RE.test(before) || /VersionChecker/i.test(before)) return false;
      // 联网检查/拉取资料（Patreon、Hub、版本检查、模组在线信息）失败：游戏之后还在继续跑，不能当成启动失败
      if (/Failed to load patreon information|Failed to fetch hub info|Failed to check for updates|Connect timed out|Failed to fetch [\w.-]* ?mod info/i.test(before)) return false;
      // 同一条调用栈里出现后台线程帧（ForkJoinWorkerThread.run / Thread.run 等）：
      // 这个联网请求是后台线程发起的，主线程仍在继续，不是启动失败原因
      if (/(?:ForkJoinWorkerThread|Thread)\.run\((?:ForkJoinWorkerThread|Thread)\.java/.test(before)) return false;
      // 异常出现在日志中段、后面还有大量正常输出（资源重载 / 烘焙配方 / 渲染线程），说明游戏没被它卡住
      const after = t.slice(m.index + m[0].length);
      if (after.length > 4000 && !/(?:Minecraft Crash Report|Crash report saved|Unable to launch|Process exited with status:\s*exit code:\s*[1-9])/i.test(after)) return false;
      return true;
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
      // 启动器的登录服务（authlib-injector → 本机端口）连不上：这是启动器侧的问题，不是外网
      if (/authlib-?injector/i.test(t) && /Failed to fetch metadata/i.test(t)) {
        e.authlibProxy = true;
        const ap = t.match(/Authentication server:\s*(\S+)/i);
        if (ap) e.authlibServer = ap[1];
        e.authlibVer = (t.match(/\[authlib-injector\] \[INFO\] Version:\s*([\w.]+)/i) || [])[1] || "";
        e.authlibMetaError = (t.match(/Failed to fetch metadata:\s*([^\n]+)/i) || [])[1] || "";
        e.suspectPage = "connection-refused";
      }
    }
  }
  // 按键回调在客户端连接为 null 时调用 SimpleChannel.sendToServer（未进世界就按了键）：
  //   java.lang.NullPointerException: Cannot invoke "...ClientPacketListener.m_104910_()"
  //   because the return value of "...Minecraft.m_91403_()" is null
  //   at net.minecraftforge.network.simple.SimpleChannel.sendToServer(...)
  //   at <模组>.xxxKeyMappings...m_7249_(...)
  //   at net.minecraft.client.KeyMapping.m_90837_(...)
  // 栈里 KeyMapping 的上一帧就是发按键的模组；这是这个模组按键处理器没判断“是否已连接”
  if (/NullPointerException[^\n]*m_91403_\(\)/.test(t) || /Cannot invoke "net\.minecraft\.client\.multiplayer\.ClientPacketListener[^\n]*m_91403_\(\)/.test(t)) {
    const npeAt = t.search(/NullPointerException[^\n]*m_91403_\(\)/);
    const seg = npeAt >= 0 ? t.slice(npeAt, npeAt + 4000) : "";
    const keyFrameIdx = seg.search(/at net\.minecraft\.client\.KeyMapping\./);
    if (keyFrameIdx >= 0) {
      const frames = Array.from(seg.slice(0, keyFrameIdx).matchAll(/^\s*at\s+([\w.$]+)\.([\w$<>]+)\(/gm));
      const fw = /^(?:java|javax|jdk|sun|net\.minecraft|net\.minecraftforge|net\.neoforged|net\.fabricmc|org\.quiltmc|org\.spongepowered|com\.google|com\.mojang|cpw|org\.apache|io\.netty)\./i;
      const modFrame = frames.find((f) => !fw.test(f[1]));
      if (modFrame) {
        e.type = "keymapping_npe";
        e.keyModClass = modFrame[1];
        e.keyModMethod = modFrame[2];
        const parts = modFrame[1].split(".");
        e.keyModId = pickModId(parts);
        e.keyModPkg = parts.slice(0, 2).join(".");
        // 崩溃报告里描述里的类名（如 PasterdreamModKeyMappings$2）
        const desc = t.match(/Suspected Mod:\s*\n?\s*([^\n(]+)\s*\(([\w.-]+)\)/);
        if (desc) {
          e.keyModName = desc[1].trim();
          if (!e.keyModId || e.keyModId.length <= 2) e.keyModId = desc[2].trim();
        }
        // jar 名兜底（日志头里常见）
        if (!e.keyModId) {
          const jm = seg.match(/\[([^\]\s]*?\.jar)/);
          if (jm) e.keyModId = jm[1].split(/[\\/]/).pop().replace(/\.jar$/, "");
        }
        // 如果日志里没有 Joined world 之类，说明在主菜单/加载中就崩了
        e.keyNotInWorld = !/Joined world|joined the game|Connecting to .* as .*/i.test(t);
        delete e.suspectPage;
      }
    }
  }

  // 区块生成失败（Exception generating new chunk / Need at least 1 rule for a sequence）
  // 栈顶模组帧就是写坏了地形规则的那个模组；前面的 mixin @Shadow 缺失只是 WARN
  if ((!e.type || e.type === "chunk_gen_fail" || e.type === "mixin") && /Exception generating new chunk|Need at least 1 rule for a sequence/i.test(t)) {
    // 覆盖 applyPriority 抢到的 mixin 类型时，清掉它的 mixin 字段
    if (e.type === "mixin") {
      delete e.mixinConfig; delete e.mixinName; delete e.modId; delete e.mixinException;
      delete e.targetClass; delete e.shadowKind; delete e.missingMethod; delete e.priority; delete e.suspect;
    }
    e.type = "chunk_gen_fail";
    e.suspectPage = "data-parse-general";
    const cm = t.match(/Need at least 1 rule for a sequence/i) ? "Need at least 1 rule for a sequence" : "";
    if (cm) e.chunkGenErr = cm;
    const desc = t.match(/Description:\s*([^\n]+)/i);
    if (desc) e.chunkGenDesc = desc[1].trim().slice(0, 80);
    // 找第一个非游戏/加载器的模组帧：minecraft / neoforge / fml 这些是框架帧，不是写坏地形规则的模组
    const genIdx = t.search(/Exception generating new chunk/i);
    const seg2 = genIdx >= 0 ? t.slice(genIdx, genIdx + 6000) : "";
    for (const m of seg2.matchAll(/at\s+TRANSFORMER\/([\w.-]+)@([\w.+-]+)\/([\w.$]+)\(([^)]*)\)\s*~?\[([^\]\s]*?\.jar)/g)) {
      if (/^(?:minecraft|neoforge|forge|fmlcore|javafmllanguage|lowcodelanguage|mclanguage|client|server)$/i.test(m[1])) continue;
      e.chunkGenMod = m[1];
      e.chunkGenVer = m[2];
      e.chunkGenClass = m[3];
      e.chunkGenJar = m[5].split(/[\\/]/).pop();
      break;
    }
  }

  // 注册表数据文件解析失败（Registry loading errors / Failed to parse <res> from pack <jar>）
  // 这类错误在游戏启动/进入存档时致命，崩溃报告只会说 "Failed to load registries due to above errors"
  // applyPriority 可能已经把类型设成 registry_parse_fail（模型信号命中），这里补具体文件清单
  if ((!e.type || e.type === "registry_parse_fail") && (/Registry loading errors:/i.test(t) || /Failed to parse\s+[\w.:/-]+\s+from pack/i.test(t))) {
    const items = [];
    for (const m of t.matchAll(/Failed to parse\s+([\w.:/-]+)\s+from pack\s+([^\n]+?)(?:\n|$)/gi)) {
      items.push({ resource: m[1].trim(), pack: m[2].trim() });
    }
    if (items.length) {
      e.type = "registry_parse_fail";
      e.regParseItems = items.slice(0, 6);
      e.regParseRegistry = (t.match(/> Errors in registry\s+([\w:.-]+):/i) || [])[1] || "";
      e.regParsePack = items[0].pack;
      if (/Failed to create mod instance/.test(t)) e.regParseAlsoModInstance = true;
    }
  }

  // 日志截断 / 崩溃报告另存：分类器只能给泛化页面，这里补具体阶段
  if (!e.type) {
    const saved = t.match(/Crash report saved to:?\s+(?:#@!@#\s*)?([^\n]+?\.txt)/i);
    // 日志里已经有崩溃报告正文（Description + 异常栈）时，原因就在日志里，不能推给“报告另存”
    const hasBody = /^Description:\s*[^\n]+/im.test(t)
      && /^(?:\s*at\s+|\s*(?:Caused by|Suppressed):)/m.test(t.slice(t.search(/^Description:\s*[^\n]+/im)));
    if (saved && !hasBody) {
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
    // Forge 的 companion plugin 加载失败只跳过该 mixin config，游戏会继续，不算“有真实异常”
    // companion plugin 加载失败：从 “Error loading companion plugin class” 起到栈结束整块去掉
    .replace(/(?:^[^\n]*Error loading companion plugin class[^\n]*\n)(?:[^\n]*\n)*?(?=[^\n]*(?:\[|---- |# |Process exited)|\n\n|$)/gim, "")
    .replace(/^[^\n]*The plugin may be out of date:[^\n]*\n(?:\s+at[^\n]*\n)*/gm, "")
    .replace(/^.*(?:net\.java\.games\.input|Failed to acquire device|javax\.imageio\.IIOException|Can't read input file)[^\n]*$/gim, "")
    // 联网检查/拉取资料（Patreon、Hub、更新检查）或启动器下载超时：连不上网也会继续跑，不算“真实异常”
    .replace(/^[^\n]*(?:Failed to load patreon information|Failed to fetch hub info|Failed to check for updates|Failed to process update information|Error while downloading:)[^\n]*\n(?:\s+at[^\n]*\n|Caused by:[^\n]*\n|\s*\.\.\. \d+ more[^\n]*\n|[^\n]*Exception[^\n]*\n|[^\n]*PKIX[^\n]*\n|[^\n]*ValidatorException[^\n]*\n)*/gim, "")
    // 启动器下载文件超时（Error while downloading / SocketTimeoutException / ConnectException）：只影响下载，不阻塞启动
    .replace(/^[^\n]*(?:SocketTimeoutException|HttpConnectTimeoutException|SSLHandshakeException|UnknownHostException|ConnectException)[^\n]*\n(?:\s+at[^\n]*\n|Caused by:[^\n]*\n|\s*\.\.\. \d+ more[^\n]*\n|[^\n]*Exception[^\n]*\n|[^\n]*PKIX[^\n]*\n|[^\n]*ValidatorException[^\n]*\n)*/gim, "")
    // 版本更新检查（VersionChecker）的异常栈：连不上网只影响检查更新，不影响启动
    .replace(/^[^\n]*VersionChecker[^\n]*\n(?:[^\n]*\n)*?(?=[^\n]*(?:\[|---- |# |Process exited)|\n\n|$)/gim, "")
    // 非主线程（Thread-N / 各类后台线程）把异常 printStackTrace 到 STDERR 的栈：
    // 这类是模组/加载器后台线程的联网或可选功能失败，主线程会继续加载，不算启动失败
    .replace(/^[^\n]*\[(?:Thread-\d+|Worker[^\]/]*|[\w.-]+Thread)\/[^\]]*\][^\n]*STDERR[^\n]*\n(?:[^\n]*STDERR[^\n]*\n)*/gim, "")
    // PKIX 证书校验失败（联网拉资料/检查更新时的证书问题）：只影响联网功能，游戏会继续跑
    .replace(/^Caused by: (?:sun\.security\.validator\.ValidatorException: PKIX path building failed|sun\.security\.provider\.certpath\.SunCertPathBuilderException)[^\n]*\n(?:\s+at[^\n]*\n|\s*\.\.\. \d+ more[^\n]*\n|[^\n]*PKIX[^\n]*\n)*/gim, "")
    // 模组配置项格式与加载器预期不符（如某个 bool 被写成数字）：加载器会丢弃该配置项继续加载
    .replace(/^(?:com\.google\.gson\.)?JsonSyntaxException[^\n]*\n(?:Caused by:[^\n]*\n(?:\s+at[^\n]*\n|\s*\.\.\. \d+ more[^\n]*\n)*)?/gm, "")
    // 后台线程对本地 socket 的操作失败（如 IPC / 子进程通信）不是启动失败
    .replace(/^[^\n]*java\.net\.SocketException:[^\n]*没有那个文件或目录[^\n]*$/gm, "")
    // 可选集成（如 Discord Rich Presence）连不上客户端：只影响那个集成，不影响启动
    .replace(/^[^\n]*\.shadow\.jdrpc\.error\.ConnectionException:[^\n]*$/gm, "");
  const hasRealExc = /(?:^|[\s:(])(?:[a-z][\w$]*\.)+[A-Z][\w$]*(?:Exception|Error)\b|Caused by:|\bFATAL\]|OutOfMemoryError|Crash report saved/i.test(
    noMixWarn
      // 模型文件缺失的 WARN（FileNotFoundException 等）只跳过该模型，游戏会继续加载
      .replace(/^[^\n]*Unable to load model:[^\n]*$/gim, "")
      // “Suppressed additional N model loading errors” 只是模型缺失的汇总提示，不是致命错误
      .replace(/^[^\n]*Suppressed additional \d+ model loading errors[^\n]*$/gim, "")
      // Forge 1.12 的 “Exception loading model for variant ... skipping” 只是某个模型被跳过，游戏会继续跑
      .replace(/^[^\n]*Exception loading model for variant[^\n]*$/gim, "")
      .replace(/^[^\n]*(?:Caused by: )?net\.minecraftforge\.client\.model\.ModelLoaderRegistry\$LoaderException[^\n]*$/gim, "")
      .replace(/^[^\n]*Caused by: (?:net\.minecraft\.client\.renderer\.block\.model\.)?ModelBlockDefinition\$MissingVariantException[^\n]*$/gim, "")
      .replace(/^[^\n]*Caused by: java\.io\.FileNotFoundException: [\w.-]+:models\//gim, "")
      // INFO 日志里被模组 catch 后继续打印的异常（后面游戏仍在继续）不是致命错误
      .replace(/^[^\n]*\/INFO\][^\n]*[\s:(](?:[a-z][\w$]*\.)+[A-Z][\w$]*(?:Exception|Error)\b[^\n]*$/gm, "")
  );
  const normalWrapperClose = /^0xffffffff$/i.test(String(e.exitCodeRaw || ""))
    && /(?:Saving and pausing game|Saving chunks for level|Stopping server|Stopping singleplayer server)/i.test(t)
    && !/Minecraft Crash Report|Crash report saved to|OpenJDK exited with code|A fatal error has been detected|Unreported exception thrown|Mod loading has failed|Exception in thread|Dear ImGui Assertion Failed/i.test(t);
  if ((!e.type || (e.suspect && e.type === "model_parse")) && e.exitCodeRaw && ![6, 137, 139].includes(e.exitCode) && !hasRealExc && !normalWrapperClose) {
    e.type = "process_exit";
    // 退出码非 0，但日志末尾是“正常关服”序列（玩家断开 → 关服 → 存档 → 卸载维度）：
    // 说明游戏本身已经正常结束，进程随后被启动器/系统结束（不是崩溃）
    e.exitAfterStop = /(?:lost connection|Stopping singleplayer server|Saving chunks for level|Unloading dimension)/i.test(t)
      && /(?:Saving chunks for level|Stopping server|Unloading dimension)/i.test(t)
      && !/Minecraft Crash Report|Crash report saved to|A fatal error has been detected|OpenJDK exited with code\s*:?\s*(?!0\b|130\b|143\b)-?\d+/i.test(t);
    // 143/130 只有日志里没有崩溃证据时才是 SIGTERM/SIGINT 正常退出；
    // 与 matcher 的 detectOutcome / detectLaunchState 保持同一口径
    e.exitSignalStop = (e.exitCode === 143 || e.exitCode === 130)
      && !/Minecraft Crash Report|Crash report saved to|A fatal error has been detected|Unreported exception thrown|Mod loading has failed|Exception in thread/i.test(t);
    const tail = t.split("\n").map((x) => x.trim()).filter((x) => x && !/^=+$/.test(x) && !/^(?:#\s*)?(?:Process exited|OpenJDK exited)/i.test(x));
    if (!e.stage && tail.length) {
      const line = tail[tail.length - 1];
      const cut = line.lastIndexOf("]: ");
      e.stage = (cut >= 0 ? line.slice(cut + 3) : line).slice(0, 200);
    }
    // 日志末尾（最后 40 行）出现的模组名，且日志里确实有对应的 Found mod file xxx.jar，才拿来点名
    {
      // 只认真正收尾的最后几行（"最后输出自 X" 的 X 必须就在这几行里）
      const lastLines = t.split(/\r?\n/).filter((x) => x.trim()).slice(-3).join("\n");
      const foundJars = Array.from(t.matchAll(/Found mod file\s+"?([^"\n]*?\.jar)"?/gi)).map((x) => x[1].split(/[\\/]/).pop());
      // 加载器/游戏本体自身的 jar 不是“模组”，不能建议把 neoforge/forge/minecraft 移出 mods
      const notModJar = /^(?:neoforge|forge|minecraft|fml|modlauncher|securejarhandler|fmlloader|bootstraplauncher|sponge-mixin|launchwrapper|MioLaunchWrapper)/i;
      const hit = foundJars.find((j) => {
        if (notModJar.test(j)) return false;
        const base = j.replace(/\.jar$/i, "");
        const stem = base.replace(/[-_]\d.*$/, "");
        return stem.length >= 4 && new RegExp(`(?:^|[^\\w-])${stem.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?:[^\\w-]|$)`, "i").test(lastLines);
      });
      if (hit) e.exitModJar = hit;
    }
  }

  // 4.x) Forge Bootstrap 启动早期模块解析失败（还没进游戏就退出）：
  //   net.minecraftforge.bootstrap...Bootstrap.moduleMain -> java.lang.module.Configuration.resolveAndBind
  //   最常见原因是 Java 版本和 Forge 要求不一致（以日志/加载器里声明的 Java 要求为准）或 Forge 安装不完整。
  //   日志常被截断，只留下栈帧；这里按通用签名识别，不依赖具体异常类名。
  if (/net\.minecraftforge\.bootstrap[\w.@]*\.Bootstrap\.moduleMain/i.test(t)
    && /java\.lang\.module\.Configuration\.resolveAndBind/i.test(t)) {
    e.type = "forge_bootstrap_module";
    const bv = t.match(/net\.minecraftforge\.bootstrap@([\w.+-]+)/);
    if (bv) e.bootstrapVersion = bv[1];
    const inst = t.match(/^#\s*Instance:\s*([^\n]+?)\s*$/m);
    if (inst) e.instanceVersion = inst[1].trim();
    const fv = t.match(/(?:Forge|forge)\s+([\d.]+)/);
    if (fv) e.forgeVersion = fv[1];
    const jv = t.match(/Java is [^\n]*?version ([0-9._]+)/i) || t.match(/java version\s+(\d+(?:\.\d+)?)/i) || t.match(/Java Version:\s*(\d+(?:\.\d+)?)/i);
    if (jv) e.javaVersion = jv[1];
    delete e.stage;
    delete e.exitAfterStop;
    delete e.exitModJar;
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
  // 递归/深度过大导致的栈溢出：记录实际递归帧与相关模组，避免落回空泛兜底
  if (!e.type && /(?:java\.lang\.)?StackOverflowError\b/.test(t)) {
    e.type = "stack_overflow";
    const so = t.match(/(?:java\.lang\.)?StackOverflowError\s*(?::\s*([^\n]*))?/);
    if (so) {
      e.soRaw = so[0].split(/\s*:\s*/)[0].trim();
      if (so[1]) e.soMessage = so[1].trim().slice(0, 160);
    }
    const soIdx = t.search(/(?:java\.lang\.)?StackOverflowError\b/);
    const seg = t.slice(soIdx, soIdx + 20000);
    const frames = [];
    const counts = new Map();
    const mods = [];
    for (const fm of seg.matchAll(/^\s*at\s+(?:TRANSFORMER\/([\w.-]+)@[\w.+~-]+\/|(?:[A-Za-z]+-BOOTSTRAP\/)?)?((?:[\w$]+\.)+[\w$]+)\.([\w$<>]+)\(([^\n]*)\)([^\n]*)$/gm)) {
      const modId = fm[1];
      const cls = fm[2];
      const method = fm[3];
      const tail = `${fm[4] || ""} ${fm[5] || ""}`;
      const key = `${cls}.${method}`;
      if (!frames.includes(key)) frames.push(key);
      counts.set(key, (counts.get(key) || 0) + 1);
      if (modId && !/^(?:minecraft|forge|neoforge|fmlcore|fmlloader)$/i.test(modId) && !mods.includes(modId)) mods.push(modId);
      const jm = tail.match(/~(?:\[|\()([^\]:%]+\.jar)/);
      if (jm) {
        const mm = modFromJar(jm[1]);
        if (mm && !/^(?:minecraft|forge|neoforge)$/i.test(mm) && !mods.includes(mm)) mods.push(mm);
      }
    }
    const repeated = frames.filter((f) => (counts.get(f) || 0) >= 2);
    const pick = (repeated.length ? repeated : frames).slice(0, 2);
    if (pick.length) e.soCycle = pick;
    if (frames.length) e.soTop = frames[0];
    if (mods.length) e.soMod = mods[0];
    const cm = t.match(/Error occurred applying transform of coremod\s+([^\s]+)/i);
    if (cm) e.soCoremod = cm[1];
  }
  // ByteBuddy 运行时 attach 失败（JVM instrument 注入没连上目标 JVM）
  if (!e.type && /net\.bytebuddy\.agent|ByteBuddyAgent/i.test(t)
      && /Error during attachment|Target VM did not respond/i.test(t)) {
    e.type = "jvm_instrument";
    e.suspectPage = "jvm-instrument-assert";
    const ae = t.match(/(?:IllegalStateException:\s*)?(Error during attachment[^\r\n]*)/i);
    if (ae) e.jvmAttachError = ae[1].trim().slice(0, 220);
    const tv = t.match(/(Target VM did not respond:\s*\d+)/i);
    if (tv) e.jvmTargetError = tv[1].trim();
    const att = t.match(/\b(net\.bytebuddy\.agent\.[\w.$]+)/);
    if (att) e.jvmAttachClass = att[1];
    const caller = t.match(/at\s+(?:knot\/\/)?((?!java\.|jdk\.|sun\.|net\.bytebuddy\.)(?:[a-z][\w$]*\.)+[\w$]+)\.<clinit>\(/);
    if (caller) e.jvmAttachCaller = caller[1];
  }

  // 同一个进程里启动了多个服务器实例（XaeroLib / 服务端模组在 ServerStarting 阶段报错）
  if (!e.type && /Multiple servers running at once/i.test(t)) {
    e.type = "multi_server";
    e.suspectPage = "illegal-state-multiple-servers";
    e.multiServerRaw = (t.match(/IllegalStateException:\s*(Multiple servers running at once[^\r\n]*)/i) || [])[1] || "Multiple servers running at once is not supported!";
    const frame = t.match(/at\s+([\w.$]+)\.([\w$]+)\(([\w$]+\.java:\d+)\)[^\n]*?\[([^\]\s%]*\.jar)/);
    if (frame) {
      e.multiServerClass = `${frame[1]}.${frame[2]}`;
      e.multiServerJar = frame[4].split(/[\\/]/).pop();
      const modRow = t.split(/\r?\n/).find((l) => l.includes(frame[4]) && /\|/.test(l));
      if (modRow) {
        const cols = modRow.split("|").map((x) => x.trim());
        e.multiServerMod = cols[2] || cols[1] || "";
        e.multiServerModName = cols[1] || "";
      }
      if (!e.multiServerMod) {
        const m = frame[4].match(/^([a-z][\w-]*?)(?:-forge|-fabric|-neoforge|-\d)/i);
        if (m) e.multiServerMod = m[1];
      }
    }
    const evs = /ServerStarting|serverStarting|setServer/i.test(t) ? "ServerStarting" : "服务端启动";
    const mod = e.multiServerMod || "日志里的服务端模组";
    e.multiServerDetail = `${e.multiServerClass || "ServerConfigManager.setServer"} 来自 ${mod}${e.multiServerModName && e.multiServerModName.toLowerCase() !== mod.toLowerCase() ? `（${e.multiServerModName}）` : ""}，在 ${evs} 阶段重复登记服务器实例`;
  }

  // Optional.orElseThrow 取空（ArmorTrim 等按物品数据查不到结果）
  if (!e.type && /NoSuchElementException:\s*No value present/i.test(t) && /Optional\.orElseThrow/i.test(t)) {
    e.type = "nosuch_element";
    e.suspectPage = "nosuchelementexception";
    e.noSuchRaw = "java.util.NoSuchElementException: No value present";
    const frames = Array.from(t.matchAll(/^\s*at\s+(?:[^\s(]*\/)?([\w.$]+)\.([\w$<>]+)\(([\w$]+\.java:\d+)\)/gm))
      .map((m) => ({ cls: m[1], method: m[2], loc: m[3] }))
      .filter((x) => !/^(?:java\.|javax\.|jdk\.|sun\.)/.test(x.cls));
    const opt = frames.find((x) => /Optional$/.test(x.cls) && x.method === "orElseThrow");
    if (opt) e.noSuchOptFrame = `${opt.cls}.${opt.method}(${opt.loc})`;
    const trim = frames.find((x) => /ArmorTrim/.test(x.cls));
    if (trim) e.noSuchTrimFrame = `${trim.cls}.${trim.method}(${trim.loc})`;
    const modFrame = frames.find((x) => !/^(?:net\.minecraft\.|net\.minecraftforge\.|net\.neoforged\.)/.test(x.cls) && /[a-z]/.test(x.cls));
    if (modFrame) {
      e.noSuchModFrame = `${modFrame.cls}.${modFrame.method}(${modFrame.loc})`;
      const segs = modFrame.cls.split(".");
      const skip = new Set(["net", "com", "org", "io", "dev", "me", "client", "server", "common", "core", "api", "impl", "util", "gui", "render", "renderer"]);
      const cand = segs.slice(0, -1).filter((x) => !skip.has(x.toLowerCase()) && /^[a-z][a-z0-9_]{2,}$/.test(x)).pop();
      if (cand) e.noSuchMod = cand;
    }
  }

  // 资源包里的配方 JSON 解析失败（MalformedJson / JsonParseException）
  if (!e.type && /MalformedJsonException|JsonParseException|Parsing error loading recipe|Couldn't parse data file/i.test(t)) {
    const badRecipe = t.match(/Couldn't parse data file\s+([^\s]+)\s+from\s+([^\s]*recipe[^\s]*\.json)[\s\S]{0,2500}?MalformedJsonException:\s*([^\r\n]+)/i)
      || t.match(/Parsing error loading recipe\s+([^\s:]+):\s*[^\n]*?JsonParseException:\s*([^\r\n]+)/i);
    const recipeLine = t.match(/^(?:[^\n]*?)(?:Couldn't parse data file[^\n]*recipe[^\n]*|Parsing error loading recipe[^\n]*JsonParseException[^\n]*)/im);
    if (badRecipe && recipeLine) {
      e.type = "recipe_parse";
      e.suspectPage = "data-parse-recipe";
      if (/Couldn't parse data file/i.test(badRecipe[0])) {
        e.recipeId = badRecipe[1].trim();
        e.recipeFile = badRecipe[2].trim();
        e.recipeError = `MalformedJsonException: ${badRecipe[3].trim().slice(0, 160)}`;
      } else {
        e.recipeId = badRecipe[1].trim();
        e.recipeError = badRecipe[2].trim().slice(0, 160);
      }
      e.recipeMod = (e.recipeId || "").split(":")[0];
      e.recipeRaw = recipeLine[0].trim().slice(0, 240);
    }
  }

  // 联网失败里的 BindException（本机端口 / 权限被拒绝）
  if (/java\.net\.BindException/i.test(t)) {
    const bm = t.match(/(java\.net\.BindException:\s*[^\r\n]+)/);
    if (bm) e.netBindError = bm[1].trim().slice(0, 160);
  }

  // 401 / Realms 认证失败：日志里明确出现 InvalidCredentialsException Status 401 且不是正常关服时，
  // 即使前面有 ImGui 断言等次级噪声，也以认证失败为主题（n17/n30）
  const cleanShutdown = (/(?:^|\n)[^\n]*\bStopping!\s*(?:\r?\n|$)/.test(t)
      && /EGLBridge:\s*Terminating|Process exited with status:\s*exit code:\s*0|OpenJDK exited with code\s*:?\s*0/i.test(t))
    || /Process exited with status:\s*exit (?:status|code):\s*(?:0|130|143)\b|OpenJDK exited with code\s*:?\s*(?:0|130|143)\b/i.test(t);
  if ((!e.type || e.type === "imgui_assert") && !cleanShutdown
      && /InvalidCredentialsException:\s*Status:\s*401\b/i.test(t)) {
    e.type = "auth_401";
    e.priority = "auth_401";
    delete e.suspectPage;
    e.authError = "InvalidCredentialsException";
    if (/MinecraftClientHttpException:\s*Status:\s*401/i.test(t)) e.authHttpError = "MinecraftClientHttpException: Status: 401";
    if (/Failed to parse into SignedJWT/i.test(t)) e.signedJwt = true;
    const ap = t.match(/ErrorResponse\[path=([^,\]]+)/i);
    if (ap) e.authPath = ap[1];
  }

  e.evidence = extractEvidence(t);
  return e;
}
