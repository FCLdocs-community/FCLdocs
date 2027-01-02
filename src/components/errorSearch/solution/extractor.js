/**
 * 日志实体抽取器（结构化现场事实）。
 * 只把日志原文转成实体字段；最终主题裁决交给 priority / evidence chain。
 */

import { extractEvidence } from "../evidence.js";
import { buildFactInterface } from "../factInterface.js";
import { detectLaunchState, hasRecoveredBackgroundMixinFailure } from "../matcher.js";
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
  detectCoremodLibraryMismatch,
  detectRequiredJava,
  versionNums,
  cmpVersion,
  rangePosition,
  modFromJar,
  modIdFromClass,
  parseForgeFailureMessages,
  recoverMaskedVersions,
  isHolyCrash,
} from "./shared.js";

// 崩溃报告常把 jar 名 URL 编码，并带 “[显示名] 实际文件名” 前缀；只保留可读的实际文件名。
// handler$前缀$模组$方法 明确给出模组；只有两段时要排除 onClick/onSetGuiScale 等方法名。
const handlerModOwner = (text) => {
  const m = String(text || "").match(/handler\$([^$\s]+)\$([\w-]+)(?:\$([\w$]+))?/);
  if (!m) return "";
  return m[3] || !/^(?:on[A-Z]|lambda\$|method_|m_|handler|clinit$|<)/.test(m[2]) ? m[2] : "";
};

const readableJarName = (name) => {
  let value = String(name || "").split(/[\\/]/).pop();
  for (let i = 0; i < 2; i += 1) {
    try { value = decodeURIComponent(value); } catch { break; }
  }
  return value.replace(/^.*?\]\s*/, "").replace(/^[~[\s]+/, "");
};

const findRealMissingCaller = (t, missingClass) => {
  const wanted = String(missingClass || "").replace(/\//g, ".").toLowerCase();
  if (!wanted) return null;
  const rows = Array.from(t.matchAll(/(?:ClassNotFoundException|NoClassDefFoundError):\s*(?:java\.lang\.)?([\w.$/]+)/gi))
    .filter((m) => m[1].replace(/\//g, ".").toLowerCase() === wanted);
  for (const row of rows.reverse()) {
    const frames = Array.from(t.slice(row.index, row.index + 6000).matchAll(/^[ \t]*at\s+TRANSFORMER\/([\w.-]+)@([\w.+~-]+)\/((?:[\w$]+\.)+[\w$]+)\.([\w$<>]+)\(/gm));
    const real = frames.find((fr) => !/^(?:minecraft|forge|neoforge|fml|fmlloader|modlauncher|securejarhandler|bootstraplauncher|eventbus)$/i.test(fr[1])
      && !/^(?:java|javax|jdk|sun|net\.minecraft|net\.minecraftforge|net\.neoforged|net\.fabricmc|org\.quiltmc|org\.spongepowered|com\.google|com\.mojang|cpw|org\.apache|io\.netty)\./i.test(fr[3]));
    if (real) return real;
    const listed = parseModList(t);
    // Forge 普通帧常把真实 jar 写在同一行；只有该 jar 确实出现在模组清单中才归属，
    // 避免把实例目录、Minecraft 本体或启动器包装 jar 当成调用方。
    const jarFrame = Array.from(t.slice(row.index, row.index + 6000).matchAll(/^[ \t]*at\s+((?:[\w$]+\.)+[\w$]+)\.([\w$<>]+)\([^\n]*~\[([^\]\n]+\.jar)(?::|\])/gm))
      .find((fr) => {
        const cls = fr[1];
        if (/^(?:java|javax|jdk|sun|net\.minecraft|net\.minecraftforge|net\.neoforged|net\.fabricmc|org\.quiltmc|org\.spongepowered|com\.google|com\.mojang|cpw|org\.apache|io\.netty|mio)\./i.test(cls)) return false;
        const jarName = readableJarName(fr[3]);
        return listed.some((mod) => String(mod.jar || "").split(/[\\/]/).pop() === jarName);
      });
    if (jarFrame) {
      const jarName = readableJarName(jarFrame[3]);
      const mod = listed.find((item) => String(item.jar || "").split(/[\\/]/).pop() === jarName);
      return [jarFrame[0], mod.id, mod.version || "", jarFrame[1], jarFrame[2]];
    }
    const knot = Array.from(t.slice(row.index, row.index + 6000).matchAll(/^[ \t]*at\s+(?:knot\/\/)?((?:[\w$]+\.)+[\w$]+)\.([\w$<>]+)\(/gm))
      .find((fr) => {
        if (/^(?:java|javax|jdk|sun|net\.minecraft|net\.minecraftforge|net\.neoforged|net\.fabricmc|org\.quiltmc|org\.spongepowered|com\.google|com\.mojang|cpw|org\.apache|io\.netty|mio)\./i.test(fr[1])) return false;
        return fr[1].split(".").some((part) => listed.some((r) => r.id?.toLowerCase() === part.toLowerCase()));
      });
    if (knot) {
      const modId = knot[1].split(".").find((part) => listed.some((r) => r.id?.toLowerCase() === part.toLowerCase()));
      const version = listed.find((r) => r.id.toLowerCase() === modId.toLowerCase())?.version || "";
      return [knot[0], modId, version, knot[1], knot[2]];
    }
  }
  return null;
};

function packageMod(cls, t = '') {
  const normalize = (x) => String(x || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  const ids = new Set(Array.from(t.matchAll(/\|\s*([\w.-]+)\s*\|/g), (x) => normalize(x[1])));
  for (const m of t.matchAll(/^[ \t]*-\s+([\w.-]+)(?:\s|$)/gm)) ids.add(normalize(m[1]));
  const jarNames = Array.from(t.matchAll(/Found mod file\s+([^\s]+\.jar)/gi), (m) => normalize(String(m[1]).split(/[\\/]/).pop().replace(/\.jar$/i, '')));
  for (const m of t.matchAll(/^[ \t]*([^\s|]+\.jar)\s*\|/gm)) jarNames.push(normalize(String(m[1]).split(/[\\/]/).pop().replace(/\.jar$/i, '')));
  const parts = cls.split('.').slice(1, -1);
  const matched = parts.map(normalize).find((x) => ids.has(x) || jarNames.some((jar) => jar.startsWith(x)));
  if (matched) return matched;
  const generic = /^(?:com|net|org|java|javax|jdk|sun|minecraft|forge|fabric|github|api|mod|common|client|server|world|entity|util|core|internal|runtime)$/i;
  return parts.filter((x) => x.length > 4 && !generic.test(x))[0] || '';
}

export function extractEntities(text) {  const t = String(text || "");
  const e = {};
  const externalProgram = t.match(/Cannot run program\s+"([^"]+)"/i);
  if (externalProgram) e.externalProgram = externalProgram[1];
  e.worldEntered = /加入了游戏|logged in with entity id|Connected to a server|at\s+net\.minecraft\.client\.network\.ClientPlayNetworkHandler\.(?:onGameJoin|handleServerPlayReady)\(/i.test(t);
  const fv = t.match(/^FCL Version Code:\s*(\d+)/im);
  if (fv) e.fclVersionCode = fv[1];
  // 启动器会写成 “▷ Renderer: MobileGlues” 或 “Renderer: Krypton Wrapper”，前缀符号不能卡住
  const rm = t.match(/^[^\w\n]{0,3}Renderer:\s*([^\n]+)/im);
  if (rm) e.renderer = rm[1].trim();
  e.mobile = /\bAndroid\b|FCL Version Code|Build version:|^[ \t]*Device:\s*\S+|^[ \t]*设备[:：]\s*\S+/im.test(t);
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
    if (rm.size) e.renderMods = Array.from(rm.values()).slice(0, 4);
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
  else if (/net\.minecraftforge|forgeclient|--fml\.forgeVersion|fmlloader@|fml_loader@/i.test(t)) e.loaderName = "Forge";
  else if (/INST_FABRIC\s*=\s*1/i.test(t) && !/net\.minecraftforge|forgeclient|--fml\.forgeVersion/i.test(t)) e.loaderName = "Fabric";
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


  // 正常游玩时的 dex/数据添加失败是可选功能故障，保留 warning 方案。
  if (!e.type && /Unable to apply dex addition[^\n]*sub-dex[^\n]*does not exist/i.test(t)
      && /Sound engine started|logged in with entity id|加入了游戏|Created:\s*\d+x\d+.*atlas/i.test(t)) {
    e.type = "data_parse_general";
    e.dexAdditionRaw = t.match(/Unable to apply dex addition[^\n]*sub-dex[^\n]*does not exist/i)?.[0].trim() || "";
    e.warningOnly = true;
  }

  // palette mask 可恢复错误：后续明确完成资源生成/重载且没有致命终止时只是资源警告。
  if (!e.type && /fromAnimatedImage\s*-\s*Palette mask/i.test(t)
      && /Finished runtime resources generation|Client resource reload complete!/i.test(t)
      && !/---- Minecraft Crash Report ----|#\s*A fatal error has been detected|\[(?:main\/)?FATAL\]|Process exited with status:\s*exit (?:code|status):\s*[1-9]|OpenJDK exited with code\s*:?\s*[1-9]/i.test(t)) {
    const paletteRaw = t.match(/[^\r\n]*fromAnimatedImage\s*-\s*Palette mask[^\r\n]*/i)?.[0].trim() || '';
    const paletteLine = t.slice(0, t.indexOf(paletteRaw)).split(/\r?\n/).length;
    e.type = "data_parse_general";
    e.warningOnly = true;
    e.finalEvidence = { id: "palette-mask-warning", lineNo: paletteLine, raw: paletteRaw, kind: "resource", stage: "resource", severity: "warning", role: "secondary", exception: "" };
  }

  // ModelManager 明确报告模型 JSON 的非法字段时，不要把普通 JsonSyntaxException 当成 TOML 配置失败。
  // 但崩溃报告若是 “Mod loading failures have occurred”，模型 JSON 只是 WARN，不能抢主因。
  const depFatal = /Missing or unsupported mandatory dependencies|Mod ID:\s*'[\w.-]+',\s*Requested by:\s*'[\w.-]+',\s*Expected range:/i.test(t);
  const modLoadingCrash = /Mod loading failures have occurred|Mod loading error has occurred/i.test(t)
    || /ModLoadingCrashException:\s*Mod loading has failed/i.test(t);
  const accessTransformerMissing = t.match(/Access transformer file\s+(\S+)\s+provided by mod\s+([\w.-]+)\s+does not exist/i);
  if (accessTransformerMissing && !depFatal) {
    e.type = "access_transformer_missing";
    e.modId = accessTransformerMissing[2];
    e.modName = accessTransformerMissing[2];
    e.accessTransformer = accessTransformerMissing[1];
    e.accessTransformerRaw = accessTransformerMissing[0].trim();
  }
  // 后台配置任务打印的 JSON 空根错误：后续仍完成启动时只说明该配置任务失败。
  const backgroundJsonNull = t.match(/[^\r\n]*IllegalStateException:\s*Not a JSON Object:\s*null[^\r\n]*/i);
  if (backgroundJsonNull && /Sound engine started|Loaded \d+ advancements|Launch took [\d.]+s \(JVM start to title-screen-operable\)/i.test(t)
      && !/Minecraft Crash Report|A fatal error has been detected|hs_err_pid|Process exited with status:\s*exit (?:code|status):\s*[1-9]|OpenJDK exited with code\s*:?\s*-?[1-9]/i.test(t)) {
    const frameOwner = t.slice(backgroundJsonNull.index, backgroundJsonNull.index + 3000).match(/TRANSFORMER\/([\w.-]+)@/i)?.[1] || '';
    e.type = 'config_parse';
    e.warningOnly = true;
    e.configKind = 'background-json-null';
    e.configError = backgroundJsonNull[0].trim();
    e.configMod = frameOwner || undefined;
    e.finalEvidence = { id: 'background-json-null', lineNo: t.slice(0, backgroundJsonNull.index).split(/\r?\n/).length, raw: e.configError, kind: 'error', stage: 'mod-loading', severity: 'warning', role: 'secondary', exception: 'IllegalStateException' };
  }
  // 日志里已有 hs_err 原生崩溃（SIGSEGV 等）时，模型 JSON 解析失败只是资源加载阶段的错误，游戏会跳过
  const hasHsErr = /#\s*A fatal error has been detected by the Java Runtime Environment|#\s*(?:SIGSEGV|SIGILL|SIGABRT|SIGBUS)\s*\(0x|Problematic frame:\s*\n#/i.test(t);
  if (!e.type && !depFatal && !modLoadingCrash && !hasHsErr) {
    const modelJson = t.match(/Failed to load model\s+([^\s]+)[\s\S]{0,260}?(?:JsonParseException|JsonSyntaxException):\s*([^\n]*(?:Invalid rotation|Missing axis|Missing required field)[^\n]*)/i);
    // 多因日志里，模组加载阶段这条 WARN 常出现在真正崩溃（崩溃报告/致命异常）之前：
    // 只有崩溃报告本身就是模型解析失败时，才让 model_parse 当主因
    const crashIdx = t.indexOf("---- Minecraft Crash Report ----");
    const crashSeg = crashIdx >= 0 ? t.slice(crashIdx) : "";
    const crashFatal = crashIdx >= 0
      && /^[ \t]*(?:Caused by:\s*)?(?:[a-z][\w$]*\.)+[A-Z][\w$]*(?:Error|Exception):/m.test(crashSeg);
    const modelInCrash = crashIdx >= 0 && /Failed to load model\s+/.test(crashSeg);
    // 崩溃报告里是 tick / 事件循环类的 NPE，与模型 JSON 是两条独立线索：
    // 此时仍应让 model_parse 保留，由优先级决定最终主题，而不是直接丢弃
    const crashTickLike = crashIdx >= 0
      && /^[ \t]*java\.lang\.NullPointerException:/m.test(crashSeg)
      && /Description:\s*(?:Unexpected error|Ticking|Exception in server tick loop|Initializing game)/i.test(crashSeg);
    if (modelJson && (!crashFatal || modelInCrash || crashTickLike)) {
      e.type = "model_parse";
      e.modelResource = modelJson[1].trim();
      e.modelError = modelJson[2].trim().slice(0, 180);
    }
    const missingModel = t.match(/Exception baking\s+([^\s:]+:[^\s]+):[^\n]*ModelMissingException/i)
      || t.match(/(?:there is no corresponding model file|Unable to load model)\s*:?\s*([\w.-]+:[\w./#=-]+)/i);
    if (missingModel && (!e.type || (e.type === "model_parse" && modelJson && missingModel.index > modelJson.index)) && !crashFatal) {
      const directModelMissing = /Exception baking[^\n]*ModelMissingException/i.test(missingModel[0]);
      e.type = directModelMissing ? "model_missing" : "model_parse";
      e.modelResource = missingModel[1].trim();
      e.modelMissingVariant = true;
      e.modelError = directModelMissing ? "模型烘焙时找不到对应模型" : "对应模型文件缺失";
      e.modelErrorRaw = missingModel[0].trim();
      const suppressedSummary = t.match(/Suppressed additional\s+(\d+)\s+model loading errors for domain\s+([\w.-]+)/i);
      e.modelSuppressedCount = suppressedSummary ? Number(suppressedSummary[1]) : 0;
      e.modelSuppressedDomain = suppressedSummary?.[2] || "";
      delete e.modelResources;
    }
    // 已正常运行时，模型烘焙/缺图故障是功能警告，不能被正常卡清空。
    if (!e.type && /Sound engine started|logged in with entity id|加入了游戏|Created:\s*\d+x\d+.*atlas/i.test(t)) {
      const bakedModels = Array.from(t.matchAll(/(?:Exception baking|Unable to bake item model:?)\s*['"]?([^\s:'"]+:[^\s'"]+)/gi))
        .map((m) => m[1].trim());
      if (bakedModels.length) {
        e.type = "model_parse";
        e.modelResources = Array.from(new Set(bakedModels));
        e.modelResource = e.modelResources[0];
        e.modelMissingVariant = /ModelMissingException|no corresponding model file/i.test(t);
        e.modelError = e.modelMissingVariant ? "模型烘焙失败：对应模型文件缺失" : "模型烘焙失败（Unable to bake item model）";
        e.warningOnly = true;
      }
    }
  }

  // 同一模型引用多个纹理图集是模型定义错误，保留全部图集和模型 ID，不能误报为缺模型。
  const multipleAtlases = Array.from(t.matchAll(/IllegalStateException:\s*Multiple atlases used in model, expected\s+([^,]+),\s*but also got\s+([^\r\n]+)/gi)).pop();
  if (multipleAtlases && (!e.type || ["model_parse", "process_exit", "log_truncated"].includes(e.type))) {
    const modelScope = t.slice(Math.max(0, multipleAtlases.index - 1200), multipleAtlases.index + 5000);
    const modelId = (modelScope.match(/(?:Exception baking|Unable to bake item model:?)\s*['"]?([^\s:'"]+:[^\s'"]+)/i) || [])[1] || "";
    e.type = "model_atlases";
    e.modelResource = modelId;
    e.modelResources = Array.from(new Set(Array.from(t.matchAll(/Unable to bake item model:?\s*['"]?([^\s:'"]+:[^\s'"]+)/gi)).map((m) => m[1])));
    e.modelAtlases = [multipleAtlases[1].trim(), ...Array.from(multipleAtlases[2].matchAll(/[\w.-]+:[\w./-]+/g)).map((m) => m[0])];
    e.modelError = `Multiple atlases used in model, expected ${multipleAtlases[1].trim()}, but also got ${multipleAtlases[2].trim()}`;
    e.warningOnly = /Sound engine started|logged in with entity id|加入了游戏/i.test(t) && !/Minecraft Crash Report/.test(t);
    delete e.priority; delete e.suspectPage;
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
    } else {
      const crashAt = t.search(/---- Minecraft Crash Report ----/);
      const scope = crashAt >= 0 ? t.slice(crashAt) : t;
      const featureScope = scope.match(/Description:\s*Feature placement[\s\S]{0,5000}/i)?.[0] || scope;
      const frame = Array.from(featureScope.matchAll(/^[ \t]*at\s+(?:TRANSFORMER\/|[\w-]+\/\/?)?([\w.$]+)\.[\w$<>]+\([^\n]*?\[([\w.-]+):[\w.+-]+\]/gm))
        .find((m) => !/^(?:minecraft|forge|neoforge|fabricloader)$/i.test(m[2]));
      if (frame && /NullPointerException/i.test(featureScope)) {
        e.type = "worldgen_npe";
        e.worldgenMod = frame[2];
        e.worldgenClass = frame[1];
        e.worldgenErrorRaw = (featureScope.match(/Description:\s*Feature placement/i) || [])[0] || "Feature placement";
        delete e.priority; delete e.suspectPage;
      }
    }
  }

  // 0a) 存档 session.lock：优先于着色器、tick 等次级错误
  if (!e.type && /Failed to check session lock|session\.lock[^\n]{0,80}aborting|Lock is no longer valid/i.test(t)) {
    e.type = "session_lock";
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
    const beforeCall = callIdx >= 0 ? t.slice(Math.max(0, callIdx - 6000), callIdx) : "";
    const outerFrame = Array.from(beforeCall.matchAll(/(?:^|\n)[\w.$]+(?:Error|Exception):[^\n]*\n\s*at\s+(?:knot\/\/)?([\w.$]+)\.[\w$<>]+\s*\(/g)).pop()
      || Array.from(beforeCall.matchAll(/\bat\s+(?:knot\/\/)?([\w.$]+)\.[\w$<>]+\s*\(/g))
        .filter((m) => !/^(?:mio\.Wrapper|org\.lwjgl\.|net\.minecraft\.)/.test(m[1])).pop();
    if (outerFrame) e.x11OuterStackTop = outerFrame[1];
    const seg = callIdx >= 0 ? t.slice(callIdx, callIdx + 1500) : t.slice(0, 4000);
    let fm = null;
    for (const m of seg.matchAll(/\bat\s+(?:knot\/\/|TRANSFORMER\/([\w.-]+)@[\w.+~-]+\/)?((?:com|net|org|io|dev|me|cn|top|xyz|moe)\.[\w.$]+)\.[\w$<>]+\s*\(/g)) {
      const cls = m[2];
      if (/^org\.lwjgl\./.test(cls)) continue;
      if (/^net\.minecraft\./.test(cls)) continue;
      if (/^(?:org\.spongepowered|org\.objectweb|cpw\.|net\.fabricmc|net\.minecraftforge|net\.neoforged)\./.test(cls)) continue;
      fm = [m[0], cls];
      if (m[1]) e.x11Mod = m[1];
      break;
    }
    if (fm) {
      e.x11Class = fm[1];
      if (!e.x11Mod) e.x11Mod = fm[1].split(".").slice(0, 3).join(".");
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
        const row = t.match(new RegExp(`(?:^|\\n)\\s*([^\\n|]*?)\\s*\\|[ \t]*${key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*\\|`, "i"));
        if (row) e.x11Jar = row[1].trim().split(/[\\/]/).pop();
      }
    }
  }

  // 0c) OSHI 系统信息库初始化失败（不要误判成移动端 JNA）
  // 但如果真正的崩溃报告是“Loading JNA + dlopen libc.so.6 not found”，OSHI 的 setutxent 只是 WARN，不算主因
  const jnaMismatch = /Description:\s*Loading JNA[\s\S]{0,1200}?incompatible JNA native library[\s\S]{0,300}?Expected:\s*([\w.-]+)[\s\S]{0,120}?Found:\s*([\w.-]+)/i.exec(t);
  const jnaCrash = Boolean(jnaMismatch) || /Description:\s*Loading JNA[\s\S]{0,600}?dlopen failed: library "libc\.so\.6" not found/i.test(t)
    || /Description:\s*Loading JNA/i.test(t) && /UnsatisfiedLinkError[^\n]*libc\.so\.6[^\n]*not found/i.test(t);
  if (jnaMismatch) {
    e.type = 'jna_native_mismatch';
    e.jnaExpected = jnaMismatch[1];
    e.jnaFound = jnaMismatch[2];
    e.jnaPath = (t.slice(jnaMismatch.index, jnaMismatch.index + 1600).match(/\(at\s+([^)]+libjnidispatch\.so)\)/i) || [])[1] || '';
  }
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
      const uniqueProviders = Array.from(new Map(kps.map((x) => [`${x.file}|${x.provider}|${x.version}`, x])).values());
      const found = t.match(new RegExp(`Missing language\\s+${kps[0].provider.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s+version\\s+\\[([\\w.]+),\\)[^\\n]*?found\\s+([\\w.+-]+)`, "i"));
      e.provider = kps[0].provider;
      e.providerVersion = found ? found[2] : kps[0].version;
      if (!/^(?:kotlin|klf)/i.test(e.provider)) {
        e.type = "language_provider";
        e.languageFiles = uniqueProviders;
        e.languageProvider = { provider: e.provider, minimum: kps[0].version, actual: found ? found[2] : "" };
        e.modId = modFromJar(kps[0].file.split(/[\\/]/).pop());
        delete e.kotlinFiles;
      } else {
        e.type = "kotlin_provider";
        e.kotlinFiles = uniqueProviders;
        e.kotlinInstalled = /(?:Found mod file|Mod File)\s+[^\n]*kotlin(?:forforge|-for-forge)|Kotlin For Forge\s+[\w.+-]+\s*\(kotlinforforge\)|thedarkcolour\.kff(?:mod|lang)-[\w.-]+\.jar/i.test(t);
      }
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
  const packMetadata = t.match(/Couldn't load ([^\r\n]+?) pack metadata:\s*([^\r\n]*(?:MalformedJsonException|JsonSyntaxException)[^\r\n]*)/i);
  const packWarningBeforeCrash = !!packMetadata &&
    /Game crashed|Crash report saved to|---- Minecraft Crash Report ----/i.test(t) &&
    !/Caused by:\s*[^\r\n]*(?:MalformedJsonException|JsonSyntaxException)/i.test(t);
  // Gca 在初始化自己的 residents.json 时记录配置名与解析调用帧；不能退化成数据包/模型候选。
  const gcaConfig = /Initializing config:\s*(residents\.json)/i.test(t) && /GcaConfig\.tryInit/i.test(t);
  if (gcaConfig && /MalformedJsonException|JsonSyntaxException/i.test(t)) {
    e.type = "config_parse";
    e.configFile = "residents.json";
    e.configMod = "gca";
    e.configFrame = "GcaConfig.tryInit";
    const detail = t.match(/(?:MalformedJsonException|JsonSyntaxException):\s*([^\n]+)/i);
    e.configError = detail ? detail[0].trim() : "JSON 配置损坏";
  }
  const builtInAdvancement = Array.from(t.matchAll(/Parsing error loading built-in advancement\s+([\w.-]+:[\w/.-]+)[^\n]*\n\s*(?:com\.google\.gson\.)?JsonSyntaxException:\s*([^\n]+)/gi)).pop();
  if (builtInAdvancement && (!e.type || e.type === "config_parse" || e.type === "data_parse_general")) {
    e.type = "data_parse_general"; e.advancementId = builtInAdvancement[1]; e.dataError = builtInAdvancement[0].trim();
    e.warningOnly = !/---- Minecraft Crash Report ----|A fatal error has been detected|OpenJDK exited with code\s*:?\s*-?[1-9]/i.test(t);
    delete e.configFile; delete e.configMod; delete e.configKind; delete e.configError; delete e.configPath; delete e.configType;
  }
  // 贴图 Atlas 放不下是致命错误，资源包元数据 JSON 报错只是附带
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
    const benignJson = (s, index) => ((/^[ \t]+at\s/.test(s) || /Generated(?:Client)?ResourcePack|Skipped language file|Ignoring invalid|Failed to load model|Failed to load (?:blockstate|item model)|Failed to (?:parse|load) (?:entity custom name|block ?entity data)|Expected \w[\w:.-]* to be|was an array|using (?:the )?defaults?/i.test(s)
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
    const benign = (s, index) => ((/^[ \t]+at\s/.test(s) || /Generated(?:Client)?ResourcePack|Skipped language file|Ignoring invalid|Failed to load model|Failed to load (?:blockstate|item model)|Failed to (?:parse|load) (?:entity custom name|block ?entity data)|Expected \w[\w:.-]* to be|was an array|was a (?:string|number|boolean)|using (?:the )?defaults?/i.test(s)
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
  // 数据包网络同步的 JSON 异常常省略行列号；保留最后一条直接异常，避免方案引用另一条数据事件。
  if (!e.type && /Failed to parse data from network/i.test(t)) {
    const rows = Array.from(t.matchAll(/^[^\r\n]*(?:JsonSyntaxException|JsonParseException):[^\r\n]*$/gim));
    const skipped = (raw) => /^[ \t]+at\s+|using (?:the )?defaults?|Failed to load model|Skipped language file/i.test(raw);
    const direct = rows.filter((row) => !skipped(row[0])).pop();
    if (direct) {
      e.type = "config_parse";
      e.resourceDataWarning = true;
      e.configMod = (t.match(/Failed to parse data from network for\s+\w+\s+([\w.-]+):/i) || [])[1] || e.configMod;
      e.configError = direct[0].trim();
      e.suspectPage = "data-parse-general";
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
      const jars = Array.from(t.matchAll(/^[ \t]*([^\s|]+?\.jar)\s*\|([^|]+)\|([\w.-]+)\s*\|/gm), (r) => r[1]);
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
    for (const x of t.matchAll(/(?:Skipping jar\.\s*)?File\s+(mods[\\/][^\n]+?\.jar)\s+is a\s+(Fabric|Forge|NeoForge)\s+mod and cannot be loaded/gi)) {
      const original = String(x[1]).replace(/^mods[\\/]/i, "");
      const stem = original.replace(/\.jar$/i, "").replace(/[^a-z0-9]/gi, "");
      // 兼容加载器可能先跳过原 Fabric jar，再由 Connector 生成并加载 mapped 工件。
      // 只要日志证明对应 mapped 工件已被发现，这条 WARN 就不是最终坏 jar。
      const connectorMapped = !e.worldEntered && stem.length >= 5 && /org\.sinytra\.connector\.locator\.ConnectorLocator/i.test(t)
        && Array.from(t.matchAll(/Found (?:mod|gamelibrary) file\s+"([^"]+\.jar)"[^\n]*ConnectorLocator/gi))
          .some((m) => String(m[1]).replace(/\.jar$/i, "").toLowerCase().includes(original.replace(/\.jar$/i, "").toLowerCase()));
      if (connectorMapped) {
        if (!(e.skippedCompatJars || []).some((j) => j.jar === original)) {
          e.skippedCompatJars = [...(e.skippedCompatJars || []), { jar: original, actualLoader: x[2] }];
        }
        continue;
      }
      pushBad(x[1], "wrongLoader", x[0].slice(0, 200));
      if (badJars.length) {
        const last = badJars[badJars.length - 1];
        if (last.jar === original) last.actualLoader = x[2];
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
    // 逐行匹配依赖声明，避免跨行懒惰匹配在超长日志上产生组合回溯。
    const qre = /([^\n]*?)\s+requires\s+(any version|version\s+[^\n]{0,80}?)\s+of\s+([\w.-]+),?\s+(which is missing|but only wrong versions are present:?)/gi;
    let lineOffset = 0;
    for (const sourceLine of t.split(/(?<=\n)/)) {
      const currentOffset = lineOffset;
      lineOffset += sourceLine.length;
      const line = sourceLine.replace(/[\r\n]+$/, "");
      const qx = qre.exec(line);
      qre.lastIndex = 0;
      if (!qx) continue;
      const who = qx[1].trim().replace(/^[-–—]\s*/, "");
      const cnt = who.match(/^(\d+)\s+mods?$/i);
      const dep = {
        name: cnt ? `${cnt[1]} 个模组` : who,
        id: qx[3],
        range: qx[2].replace(/^any version$/i, "任意版本").replace(/^version\s+/i, "").trim(),
      };
      if (/wrong versions/i.test(qx[4])) {
        const after = t.slice(currentOffset + sourceLine.length, currentOffset + sourceLine.length + 800);
        const block = after.split(/\n\s*\n/)[0] || after;
        const wrong = [];
        for (const wm of block.matchAll(/-\s*version\s+([\w.+-]+)\s+provided by\s+([^\n]+?)(?:\s+from\s+[^\n]+)?[ \t]*$/gim)) {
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
        for (const row of t.matchAll(/^([^\n|]+?)\s*\|\s*([\w.-]+)\s*\|\s*([^|\n]*?)\s*\|\s*(NEO_FORGED|FORGE|QUILT|FABRIC)[ \t]*$/gm)) {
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
            present: Array.from(new Set(present)),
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
      const corroborated = Array.from(t.matchAll(new RegExp(`(?:NoClassDefFoundError|ClassNotFoundException):[^\\n]*${esc}`, "gi")))
        .some((hit) => {
          const lineStart = t.lastIndexOf("\n", hit.index) + 1;
          // Mixin 的可选类探测 WARN 不是最终异常，不能证明建议依赖是启动阻塞项。
          return !/Error loading class:/i.test(t.slice(lineStart, hit.index));
        });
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
        const envs = Array.from(new Set(Array.from(t.matchAll(/^[ \t]*-\s*(minecraft|java)\s+([\w.+-]+)[ \t]*$/gim)).map((x) => `${x[1].toLowerCase()} ${x[2]}`)));
        e.replaceMod = { name: rep[1], id: rep[2], version: rep[3], want: /^任意(?:版本)?$/.test(rep[4].trim()) ? "" : rep[4].trim(), peer: rep[5], envs };
      }
      const nx = t.match(/模组 '(.+?)' \(([\w.-]+)\)\s*([\w.+-]+)\s*与\s*(?:模组 '(.+?)' \(([\w.-]+)\)|(Minecraft|Java|Forge|NeoForge|Fabric Loader))\s*的\s*([^\n，。]{1,40}?)\s*不兼容，但已经安装了的版本是\s*([\w.+-]+)/);
      if (nx && !e.replaceMod && !/^(?:minecraft|java|forge|neoforge|fabricloader|fabric_loader)$/i.test(nx[5] || nx[6] || "")) {
        e.replaceMod = { name: nx[1], id: nx[2], version: nx[3], peer: nx[4], peerId: nx[5], peerRange: (nx[6] || "").trim(), installedPeer: nx[7] || "" };
        if (nx[6] && !nx[4]) {
          e.replaceMod.peer = nx[6];
          e.replaceMod.peerRange = (nx[7] || "").trim();
          e.replaceMod.installedPeer = nx[8] || "";
        }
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
    if (e.depId) {
      const mavenRange = t.match(new RegExp(`(?:depends|requires)\\s+${e.depId.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*@\\s*(\\[[^\\]\\n]+\\])`, "i"));
      if (mavenRange && /</.test(mavenRange[1])) e.depMavenRange = mavenRange[1];
    }
    const fr = parseFixReplace(t);
    if (fr.length && !e.fixReplace) e.fixReplace = fr;
    const dw = parseFabricDepMismatch(t);
    if (dw.length) e.depWrong = dw;
    const rmFix = [];
    for (const x of t.matchAll(/移除\s+模组\s+'(.+?)'\s*\(([\w.-]+)\)\s*([\w.+-]+)?/g)) {
      if (!rmFix.some((r) => r.id === x[2])) rmFix.push({ name: x[1], id: x[2], version: x[3] || "" });
    }
    if (rmFix.length) {
      e.fixRemove = rmFix;
      if (rmFix.some((r) => r.id === e.replaceMod?.peerId)) delete e.replaceMod;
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
    // 压缩日志可能只留下部分 Failure message；有真实失败行时，用同一份 Loading errors 列表补齐缺失项。
    // 没有 Failure message 的依赖摘要仍交给下方公共分析，保留加载器、本体和缺失模组归属。
    if (fmRows.length) for (const row of t.matchAll(/Mod ID:\s*'([^']+)',\s*Requested by:\s*'([^']+)',\s*Expected range:\s*'([^']*)',\s*Actual version:\s*'\[MISSING\]'/gi)) {
      if (!fmRows.some((r) => r.mod === row[2] && r.dep === row[1])) {
        fmRows.push({ key: `${row[2]}\u0000${row[1]}\u0000${row[3]}\u0000missing`, mod: row[2], dep: row[1], range: row[3], actual: "missing", missing: true, exact: false });
      }
    }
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
        // Forge 的摘要可能只重复第一条，但 Loading errors 列表里的缺失项必须全部保留。
        e.deps = dedupeDeps(rows2.map((r) => ({ id: r.dep, modId: r.mod, range: r.range })));
      }
      // 崩溃报告里 “Failure message: Mod X requires Y ...” 原文，证据里直接引用
      const fmRaw = t.match(/Failure message:\s*Mod\s+[\w.-]+\s+(?:requires|only supports)\s+[\w.-]+[^\n]*/);
      if (fmRaw) e.fmRaw = fmRaw[0].trim().slice(0, 220);
    }
  }

  // 2) 版本范围不满足 / 缺前置：Mod ID / Requested by / Expected range / Actual version
  if (!e.type || e.type === "bad_mod_file") {
    const all = [];
    const reAll = /Mod ID:\s*'([^']+)'[\s\S]{0,240}?Requested by:\s*'([^']+)'[\s\S]{0,240}?Expected range:\s*'([^']*)'[\s\S]{0,240}?Actual version:\s*'([^']+)'/gi;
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
    const firstReal = all.find((x) => !x.missing && x.range.trim());
    e.depIssues = dedupeDeps(all.map((x) => ({ id: x.id, modId: x.modId, range: x.range, actual: x.actual, missing: x.missing })));
    const loaderIds = /^(?:minecraft|neoforge|forge|fabricloader|fabric_loader|javafml|lowcodefml)$/i;
    const skippedFabricWithLoaderFailure = e.type === "bad_mod_file"
      && (e.badJars || []).some((j) => j.kind === "wrongLoader")
      && all.some((x) => loaderIds.test(x.id))
      && firstReal != null;
    if (firstReal && (e.type !== "bad_mod_file" || skippedFabricWithLoaderFailure)) {
      if (skippedFabricWithLoaderFailure) {
        e.skippedWrongLoader = (e.badJars || []).filter((j) => j.kind === "wrongLoader").map((j) => j.jar);
        const loaderClass = t.match(/NoClassDefFoundError:\s*(?:java\.lang\.)?((?:net[./]minecraft[./])[\w./$]+)/i);
        if (loaderClass) e.loaderClassMissing = loaderClass[1].replace(/\//g, ".");
      }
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
            const cy = t.match(new RegExp(`Currently,\\s*§?[\\w]*§?[ \t]*${id}§?[\\w]*§?[^\\n]{0,10}?is[^\\d\\n]{0,12}(\\d[\\w.+-]*)`, "i"));
            if (cy) actual = cy[1].replace(/[.,;]+$/, "");
          }
          return { id: x.id, modId: x.modId, range: x.range, actual, missing: x.missing };
        }));
      }
      const missingRows = all.filter((x) => x.missing);
      if (missingRows.length) e.deps = dedupeDeps(missingRows.map((x) => ({ id: x.id, modId: x.modId, range: x.range })));
      recoverMaskedVersions(e, t);
      const broken = detectBrokenModClass(t);
      if (broken) e.brokenMod = broken;
    } else if (all.length && e.type === "bad_mod_file") {
      // 坏 jar 导致前置显示 [MISSING]：依赖信息作为“连带结果”一并列出
      e.deps = dedupeDeps(all.map((x) => ({ id: x.id, modId: x.modId, range: x.range })));
    } else if (all.some((x) => x.missing)) {
      e.type = "missing_dep";
      e.deps = dedupeDeps(all.filter((x) => x.missing).map((x) => ({ id: x.id, modId: x.modId, range: x.range })));
      e.modName = e.deps[0].modId;
      e.modId = e.deps[0].modId;
      // 首个 Requested by 只是依赖请求方；本体/加载器缺失时不能冒充故障模组。
      if (e.deps.every((d) => /^(?:minecraft|neoforge|forge|fabricloader|fabric_loader|javafml|lowcodefml)$/i.test(d.id))) {
        delete e.modName; delete e.modId;
      }
      e.depId = e.deps[0].id;
      e.depRange = e.deps[0].range;
      const broken2 = detectBrokenModClass(t);
      if (broken2) e.brokenMod = broken2;
    }
  }
  // 依赖事实可能由更早的专门分支建立；加载器/Connector 汇总仍须依据 deps 执行。
  if ((e.deps || []).length) {
    const loaderIds = /^(?:minecraft|neoforge|forge|fabricloader|fabric_loader|javafml|lowcodefml)$/i;
    const loaderDeps = e.deps.filter((d) => loaderIds.test(d.id));
    if (loaderDeps.length && !e.quiltLoaderVersion) {
      e.depLoaderMissing = {
        ids: Array.from(new Set(loaderDeps.map((d) => d.id))),
        count: loaderDeps.length,
        total: e.deps.length,
        mods: Array.from(new Set(loaderDeps.map((d) => d.modId))).slice(0, 6),
      };
      // 仅出现 Fabric 命名的 jar 或 Connector 文件不能证明 Fabric 依赖由 Connector 实际接管；
      // 还需要 Fabric API/加载器活动记录，避免把客户端 jar 缺失误判成 Connector 兼容问题。
      e.depLoaderIsFabric = Boolean(e.sawFabricApi) && (/Sinytra Connector/i.test(t) || /org\.sinytra\.connector/i.test(t))
        || /\[FabricLoader\/\w+\]/.test(t);
      const conn = t.match(/Sinytra Connector\s+([\w.+-]+)/i) || t.match(/org\.sinytra\.connector-([\w.+-]+?)(?:-mod)?\.jar/i);
      if (conn) e.connectorVersion = conn[1];
      const mcDep = loaderDeps.some((d) => /^minecraft$/i.test(d.id));
      const mcClassMissing = t.match(/NoClassDefFoundError:\s*(?:java\.lang\.)?((?:net[./]minecraft[./])[\w./$]+)/)
        || t.match(/ClassNotFoundException:\s*(?:java\.lang\.)?((?:net[./]minecraft[./])[\w./$]+)/);
      if (mcDep && mcClassMissing) {
        e.depGameJarMissing = { className: mcClassMissing[1].replace(/[/]/g, "."),
          count: loaderDeps.filter((d) => /^minecraft$/i.test(d.id)).length, total: e.deps.length };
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
    for (const m2 of t.matchAll(/^[ \t]*([^\s|]+)\s*\|\s*(ferritecore|radium)\s*\|\s*([^|]+)\|/gim)) {
      if (m2[2].toLowerCase() === "ferritecore") e.ferriteVer = m2[3].trim();
      else e.radiumVer = m2[3].trim();
    }
    for (const m2 of t.matchAll(/^[ \t]*-\s*(ferritecore|radium)\s+([\w.+-]+)/gim)) {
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
      const namespaceOwner = parseModList(t).find((row) => row.id.toLowerCase() === e.rlNamespace.toLowerCase());
      e.rlMod = e.rlMod || namespaceOwner?.id || "";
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
      const vm = t.match(new RegExp(`^\\s*-[ \t]*${id}\\s+([\\w.+-]+)`, "m"));
      return vm ? vm[1] : "";
    });
  }

  // 同一 Mod ID 多份 jar：先于“找不到 system mod minecraft”，后者只是连带结果
  const listedModRows = Array.from(t.matchAll(/^[ \t]*([^\s|]+)\s*\|\s*([\w.-]+)\s*\|\s*([\w.*+~-]+)\s*\|\s*(FORGE|NEO_FORGED|FABRIC)[ \t]*$/gim))
    .map((m) => ({ id: m[2], jar: m[1], loader: m[4].toUpperCase(), version: m[3] }));
  const listedDuplicates = Array.from(listedModRows.reduce((m, row) => {
    const key = String(row.id || "").toLowerCase();
    if (!key) return m;
    const rows = m.get(key) || [];
    if (!rows.some((r) => r.jar === row.jar)) rows.push(row);
    m.set(key, rows); return m;
  }, new Map()).values()).filter((rows) => rows.length > 1).map((rows) => ({ id: rows[0].id, files: rows.map((r) => r.jar) }));
  if (listedDuplicates.length) e.dupMods = listedDuplicates;
  if (/Found duplicate mods|Duplicate mods found/i.test(t)) {
    const dm = Array.from(t.matchAll(/Mod ID:\s*'([\w.-]+)'\s*from mod files:\s*([^\r\n]+)/gi));
    const neo = Array.from(t.matchAll(/fml\.modloadingissue\.duplicate_mod\s*\[([\w.-]+);\s*([^\]]+)\]/gi));
    const rows = dm.length ? dm.slice(0, 5).map((m) => ({
      id: m[1], files: m[2].split(/\s*,\s*/).map((x) => x.trim()).filter(Boolean).slice(0, 5),
    })) : neo.slice(0, 5).map((m) => ({ id: m[1], files: m[2].split(/\s*,\s*/).map((x) => x.trim()).filter(Boolean).slice(0, 5) }));
    if (rows.length) {
      e.dupMods = rows;
      if (!e.type) e.type = "duplicate_mods";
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
      t.match(/(?:java\.io\.)?IOException:\s*Cannot run program\s+"([^"]+)":\s*\(?\s*(error=\d+)\)?,\s*([^\n]+)/i) ||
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
    if (ad && /Cannot run program\s+"([^"]+)"/i.test(ad[0]) && /UIUtils\.runSysCommand|imblocker\.common\.LinuxIMFramework/.test(t)) {
      e.type = "access_disk";
      e.externalCommandFailed = true;
      e.externalProgram = ad[1];
      e.externalCommandMod = /UIUtils\.runSysCommand/.test(t) ? "bbs_mod" : "imblocker";
      e.accessErr = ad[0].trim().slice(0, 240);
      delete e.suspectPage;
    } else if (zipClose) {
      e.type = "access_disk";
      e.accessZipClose = true;
      e.accessErr = `close failed: ${zipClose[1].toUpperCase()} (${zipClose[2]})`;
    } else if (ad && !optionalSysfsRead && !requirementBlocked && (/permission denied|no space left|read-only file system|enospc/i.test(ad[0]) || /AccessDeniedException/i.test(ad[0]))) {
      e.type = "access_disk";
      e.accessPath = ad[1] && /[\\/]/.test(ad[1]) ? ad[1] : "";
      const tickStack = /at\s+net\.minecraft\.client\.Minecraft\.(?:handler\$\w+\$onPreTick|m_91383_|m_91374_)\(/i.test(t);
      if (tickStack) e.accessStage = "tick";
      if (/[\\/]config[\\/]fml\.toml[ \t]*$/i.test(e.accessPath || "") && /nightconfig.*ConfigWriter\.write|ConfigWriter\.write/i.test(t)) e.accessConfigWrite = true;
      e.accessErr = fpnf && ad === fpnf
        ? `FileNotFoundException: ${ad[1].trim()} (Permission denied)`.slice(0, 300)
        : /AccessDeniedException/i.test(ad[0])
          ? `AccessDeniedException: ${ad[1].trim()}`.slice(0, 200)
          : (ad[2] && /error=/.test(ad[2]) ? `${ad[2]}, ` : "") + String(ad[3] || ad[2] || "").trim();
      if (fpnf && ad === fpnf) {
        const failedPath = ad[1].trim();
        e.accessModJar = /[\\/]/.test(failedPath) ? failedPath.split(/[\\/]/).pop() : "";
        if (/Mod discovery failed|Error analyzing|Incompatible mods found/i.test(t)) {
          e.accessDiscovery = true;
          e.accessDeniedJars = Array.from(new Set(Array.from(t.matchAll(/Error analyzing \[([^\]]+\.jar)\][^\n]*Permission denied/gi)).map((m) => m[1].split(/[\\/]/).pop())));
        }
      }
      const cr = t.match(/Unable to save releases to cache/i);
      if (cr) e.accessBy = "Cleanroom 重启动器写 releases 缓存";
      if (/ExitTrappedException/.test(t)) e.sawExitTrapped = true;
    }
  }

  // 启动前要求检查拦截（itlt / “Is That The Launcher” 这类模组会检查整合包要求，不满足就拒绝启动）
  // 通用写法：Can't launch the game as a requirement isn't met. / The unmet requirement is: "XXX"
  {
    const req = t.match(/Can'?t launch the game as a requirement isn'?t met[\s\S]{0,400}?The unmet requirement is:\s*"([^"]+)"/i)
      || t.match(/The unmet requirement is:\s*"([^"]+)"/i);
    if (req) {
      e.type = "launch_requirement";
      for (const key of ["missingClass", "missingClassError", "missingCallerClass", "missingCallerMod", "deps", "depIssues", "dependencyIssues", "remappableShadow", "mixinException", "mixinConfig", "mixinName", "modId", "modName", "finalAttributedMod"]) delete e[key];
      e.suspectPage = undefined;
      e.type = "launch_requirement";
      e.reqName = req[1];
      const reqAt = req.index || 0;
      const reqLine = t.slice(reqAt).split(/\r?\n/)[0] || '';
      e.reqStage = /ResourceReload|Lightspeed-Reload/.test(reqLine) || /Client resource reload complete!/i.test(t.slice(Math.max(0, reqAt - 12000), reqAt)) ? 'resource-reload' : 'startup';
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
  const fdsan = t.match(/^.*fdsan:\s*(attempted to close file descriptor[^\n]*)$/im);
  if (fdsan) {
    e.fdsanRaw = fdsan[1].trim();
    e.fdsanLine = t.slice(0, fdsan.index).split(/\r?\n/).length;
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
        if (!/^[ \t]+at\s/.test(line)) continue;
        // 兼容 ModLauncher 的 TRANSFORMER/modid@ver/Class(File.java:12) ~[xxx.jar!/:?] 和普通栈帧
        const fm = line.match(/at\s+(?:TRANSFORMER\/([\w-]+)@[\w.+-]+\/)?((?:com|net|org|io|dev)\.[\w.$]+)\([^)]*\)/)
          || line.match(/at\s+(?:TRANSFORMER\/([\w-]+)@[\w.+-]+\/)?([\w.$]+)\([^)]*\)/);
        if (!fm) continue;
        if (/^(?:net\.minecraftforge|net\.minecraft|com\.mojang|org\.spongepowered|cpw\.|java\.|jdk\.)/i.test(fm[2])) continue;
        // 启动器/加载器自身的帧不是引用方
        if (/modrinth\.theseus|fabricmc\.loader|neoforged\.(?:fml|loading)|modlauncher|thedarkcolour\.kotlinforforge|eventbus\.|com\.google\.common/i.test(fm[2])) continue;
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
  // 最终崩溃报告优先于前面的警告/后台异常。使用最后一份报告，避免早期报告或附加日志抢走根因。
  // 只认真实报告行（可带时间戳/线程前缀）；Mod List 常引用 “!!!Scroll up ... ---- Minecraft Crash Report ----”，
  // 用普通 lastIndexOf 会把引用文本误当最终报告，丢失真正的崩溃头。
  let finalCrashIdx = -1;
  for (const m of t.matchAll(/^(?!.*(?:Scroll up|!!!)).*---- Minecraft Crash Report ----[ \t]*$/gm)) {
    const candidate = t.slice(m.index, m.index + 12000);
    // 日志末尾可能重复打印报告标题；只有后面确实带有 Description 和异常才算一份完整报告。
    if (/Description:[^\n]*\n[\s\S]{0,6000}?(?:[\w$]+\.)*(?:Exception|Error)\b/i.test(candidate)) finalCrashIdx = m.index;
  }
  const finalCrashTail = finalCrashIdx >= 0 ? t.slice(finalCrashIdx) : "";
  // System Details 之后可能拼接同次运行的其他日志；它们不属于最终异常树。
  const finalDetailsAt = finalCrashTail.search(/^-- System Details --/im);
  const finalCrash = finalDetailsAt >= 0 ? finalCrashTail.slice(0, finalDetailsAt) : finalCrashTail;
  const kubeScriptError = Array.from(t.matchAll(/(src\/[^\s]+\.js)#(\d+)[^\n]*IndexOutOfBoundsException:\s*([^\n]+)/gi)).pop();
  if (kubeScriptError && /KubeJSClientEventHandler\.itemTooltip/.test(t) && !finalCrash
      && !/Exception in thread|Unreported exception thrown|OpenJDK exited with code\s*:?\s*-?[1-9]/i.test(t)) {
    e.type = "kubejs_script_error";
    e.kubeScript = kubeScriptError[1];
    e.kubeLine = kubeScriptError[2];
    e.kubeError = kubeScriptError[3].trim();
    e.warningOnly = true;
    e.suspectPage = "indexoutofboundsexception";
  }
  // 只有最终报告的首个直接异常是链接错误才能覆盖早期类型；报告后段的 Caused by/附带栈不能抢根因。
  const finalLinkage = /Description:[^\n]*\n\s*(?:Caused by:\s*)?(?:[\w$]+\.)*NoSuch(?:Method|Field)(?:Error|Exception):/i.test(finalCrash);
  // 最终报告明确是实体/方块实体 tick 时，前面被捕获的权限、配置等警告不能阻止抽取实体现场。
  if ((!e.type || ["access_disk", "config_parse", "native_lib"].includes(e.type))
      && /Description:\s*Ticking (?:block )?(?:entity|player)\b/i.test(finalCrash)) {
    delete e.type;
    delete e.priority;
    delete e.suspectPage;
  }

  // ZIP 文件系统会先把文件名放进 URI；方括号等字符即使能作为普通文件名存在，也可能无法通过 URI 解析。
  const illegalUriPath = (finalCrash || t).match(/(?:java\.net\.)?URISyntaxException:\s*Illegal character in path at index \d+:\s*(\S+\.jar)/i)
    || (finalCrash || t).match(/java\.lang\.IllegalArgumentException:\s*Illegal character in path at index \d+:\s*(\S+\.jar)/i);
  if (!e.type && illegalUriPath) {
    e.type = "invalid_path";
    e.invalidPathRaw = illegalUriPath[0].trim().slice(0, 300);
    e.invalidPathMessage = illegalUriPath[0].trim().slice(0, 240);
    e.invalidPathJar = String(illegalUriPath[1]).split(/[\\/]/).pop();
    const pathText = finalCrash || t;
    const pathAnchor = pathText.match(/java\.lang\.IllegalArgumentException:\s*Illegal character in path at index \d+:\s*\S+\.jar/i) || illegalUriPath;
    const pathScope = pathText.slice(pathAnchor.index || 0);
    const pathFrames = Array.from(pathScope.matchAll(/^[ \t]*at\s+(?:[\w.$@+-]+\/)*([\w.$]+)\.[\w$<>]+\(/gm))
      .filter((frame) => !/^(?:java|javax|jdk|sun)\./i.test(frame[1]));
    const pathFrame = pathFrames.find((frame) => /Discoverer\.visitFile\(/.test(frame[0])) || pathFrames[0];
    e.invalidPathCaller = pathFrame?.[1] || "";
    delete e.suspectPage;
  }

  // 启动期路径非法：boot layer 失败不等于 Java 运行时损坏，异常已经明确指出非法路径。
  if (!e.type && /(?:java\.nio\.file\.)?InvalidPathException:\s*Illegal char\b/i.test(finalCrash || t)) {
    const ip = (finalCrash || t).match(/(?:java\.nio\.file\.)?InvalidPathException:\s*([^\r\n]+)/i);
    e.type = "invalid_path";
    e.invalidPathRaw = ip ? ip[0].trim().slice(0, 300) : "InvalidPathException: Illegal char";
    e.invalidPathMessage = ip ? ip[1].trim().slice(0, 240) : "Illegal char";
    const pathScope = (finalCrash || t).slice(ip?.index || 0);
    const pathFrame = pathScope.match(/^[ \t]*at\s+(?:knot\/\/)?([\w.$]+)\.[\w$<>]+\(/m);
    e.invalidPathCaller = pathFrame?.[1] || "";
    const pathInstalled = parseModList(t).find((row) => {
      const id = row.id.toLowerCase();
      return id && pathFrame && (id === "gdarp" || pathFrame[1].toLowerCase().includes(`.${id}.`));
    });
    e.invalidPathMod = pathInstalled?.id || (/gdarp/i.test(pathFrame?.[1] || "") ? "gdarp" : "");
    e.invalidPathEncoded = /__THESEUS_UTF8__:/i.test(e.invalidPathRaw);
    delete e.suspectPage;
  }

  // JDK 强封装导致模组/JSON 库无法反射访问 JDK 字段：给出日志里的 opens 模块，不武断归因于缺前置。
  if (!e.type && finalCrash && /InaccessibleObjectException:\s*Unable to make[^\n]*does not "opens [\w.]+"/i.test(finalCrash)) {
    const ia = finalCrash.match(/InaccessibleObjectException:\s*([^\r\n]+)/i);
    const opens = ia && ia[1].match(/does not "opens ([\w.]+)"/i);
    const caller = Array.from(finalCrash.matchAll(/^[ \t]*at\s+(?:knot\/\/)?([\w.$]+)\.([\w$<>]+)\(/gm))
      .find((fm) => !/^(?:java|javax|jdk|sun|com\.google\.gson)\./.test(fm[1]));
    e.type = "reflection_access";
    e.reflectionRaw = ia ? ia[0].trim().slice(0, 320) : "";
    e.reflectionOpens = opens ? opens[1] : "";
    if (caller) e.reflectionCaller = `${caller[1]}.${caller[2]}`;
    e.suspectPage = "runtimeexception";
    delete e.missingClass;
  }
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
  if ((!e.type || e.type === "model_parse") && !tickOom && !fatalMixinSignal && worldTick && !tickEntityInWorld) {
    delete e.modelParse; delete e.modelResource;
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
    const npe = tickScope.match(/(?:Caused by:\s*)?java\.lang\.NullPointerException:\s*([^\n]+)/i);
    if (npe) e.npe = npe[1].trim().slice(0, 160);
    const skipCls = /^(?:java|javax|jdk|sun|com\.mojang|net\.minecraft|net\.minecraftforge|net\.neoforged|cpw\.|com\.modrinth\.theseus|org\.quiltmc|org\.spongepowered|org\.objectweb|org\.apache|com\.google|org\.lwjgl)/;
    const linkRe = /^(?:Caused by:\s*)?(?:[a-z][\w$]*\.)*(NoSuchMethodError|NoSuchFieldError|AbstractMethodError|IncompatibleClassChangeError|NoClassDefFoundError|ClassNotFoundException):\s*([^\n]*)/gm;
    let linkMatch = null;
    let linkErr = null;
    // NPE 已是这段 tick 的直接根因时，压缩日志附加在后面的无关缺类不能回写成链接故障。
    const linkScope = npe ? tickScope.slice(0, npe.index) : tickScope;
    while ((linkMatch = linkRe.exec(linkScope)) !== null) {
      const afterErr = tickScope.slice(linkMatch.index + linkMatch[0].length);
      const err = { type: linkMatch[1], message: linkMatch[2].trim().slice(0, 220) };
      let foundCaller = false;
      for (const line of afterErr.split(/\r?\n/)) {
        if (!/^[ \t]+at\s+/.test(line)) {
          if (/\S/.test(line)) break;
          continue;
        }
        const tr = line.match(/TRANSFORMER\/([\w.-]+)@([\w.+*-]+)\//);
        const fm = line.match(/^[ \t]+at\s+(?:TRANSFORMER\/[\w.@+*-]+\/|knot\/\/|MC-BOOTSTRAP\/[^/]+\/)?([\w.$]+)\.([\w$<>-]+)\(/);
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
        const fm = line.match(/^[ \t]+at\s+((?:[a-z][\w$]*\.)+[A-Z][\w$]*)(?:\.[\w$]+)?\(/);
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
        const row = t.split(/\r?\n/).find((l) => new RegExp(`\\|[ \t]*${e.tickMod.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*\\|`, "i").test(l) && /\.jar\b/.test(l));
        const jm = row && row.match(/\|\s*([^\s|]+\.jar)\s*\|/g);
        if (jm && jm.length) e.tickJar = jm[jm.length - 1].replace(/\|/g, "").trim();
        e.tickPkg = pkg;
      }
    }
  }
  // “Exception in server tick loop”来自模组自己的服务端 tick 回调抛 NPE（没有实体/方块实体 tick 上下文）
  if (!e.type && !tickOom && !fatalMixinSignal && !worldTick && tickHead
      && /Description:\s*Exception in server tick loop/i.test(t)
      && /(?:^|\s)java\.lang\.NullPointerException(?::|\s|$)/m.test(t)
      && !finalLinkage) {
    const stAt = t.search(/Description:\s*Exception in server tick loop/i);
    const stSeg = stAt >= 0 ? t.slice(stAt, stAt + 12000) : t;
    const stNpe = stSeg.match(/(?:^|\s)java\.lang\.NullPointerException(?::\s*([^\r\n]+))?/m);
    const stFrameRe = /^[ \t]*at\s+(?:TRANSFORMER\/([\w.-]+)@([\w.+-]+)\/)?((?:[\w$]+\.)+[\w$]+)\.([\w$<>]+)\(([^)]*)\)/;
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
        e.stJar = readableJarName(jfLine[1]);
        const base = e.stJar.replace(/\.jar$/i, "");
        const mm = base.match(/^(.+?)[-_](\d[\w.+-]*)(?:[-_].*)?$/);
        if (!e.stMod) e.stMod = mm ? mm[1] : base;
        if (!e.stVersion && mm) e.stVersion = mm[2];
      }
      if (stNpe) e.stNpe = (stNpe[1] || "").trim().slice(0, 200);
      break;
    }
    if (e.type === "server_tick_npe") {
      // 1.12 栈帧没有 TRANSFORMER 前缀时，可用类包根匹配模组表中的库模组。
      // 例如 codechicken.lib.* 对应 codechickenlib；不能把类名当模组名输出。
      if (!e.stMod && e.stClass) {
        const root = e.stClass.split(".")[0].toLowerCase().replace(/[^a-z0-9]/g, "");
        for (const row of stSeg.matchAll(/^[ \t]*\|\s*[^|\n]+\|\s*([\w.-]+)\s*\|\s*([^|\n]+)\|\s*([^|\n]+\.jar)\s*\|/gm)) {
          const id = row[1].toLowerCase().replace(/[^a-z0-9]/g, "");
          if (!root || !id.startsWith(root) || !/^(?:lib|core|api|util)$/.test(id.slice(root.length))) continue;
          e.stMod = row[1];
          const version = row[2].trim();
          if (version && !/^\*/.test(version)) e.stVersion = version;
          e.stJar = row[3].trim();
          break;
        }
      }
      const hm = stSeg.match(/^[ \t]*at\s+(?:TRANSFORMER\/[^/\n]+\/)?((?:[\w$]+\.)+[\w$]+)\.(onServerTick|\w*tick)\(/im);
      if (hm) e.stHandler = `${hm[1]}.${hm[2]}`;
      if (!e.stJar && e.stMod) {
        const esc = e.stMod.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        const jf = t.match(new RegExp(`([^\\s\\[\\]]*?${esc}[^\\s\\[\\]]*?\\.jar)`, "i"));
        if (jf) e.stJar = readableJarName(jf[1]);
      }
    }
  }

  // 实例主 jar 的读取失败是最终启动故障，不能被泛化的无异常退出模板覆盖。
  const unreadableMainJar = t.match(/(?:Failed to (?:read|open|load)|Error reading|Exception reading)\s+([^\r\n]+?\.jar)[^\r\n]*[\s\S]{0,1200}?ZipException:\s*([^\r\n]+)/i);
  if (unreadableMainJar) {
    e.type = "zip_corrupt";
    e.corruptJarName = unreadableMainJar[1].trim().split(/[\\/]/).pop();
    e.zipError = unreadableMainJar[2].trim().slice(0, 180);
    delete e.suspectPage;
    delete e.priority;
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
  // 读取模组 jar 的 zipfs 提供方缺失不等于首次重映射；真实调用栈决定方案边界。
  if (/ProviderNotFoundException:\s*Provider "jar" not found/i.test(t)
      && /FileSystemUtil\.getJarFileSystem[\s\S]{0,1200}ModContainerImpl[\s\S]{0,1200}loadAccessWideners/i.test(t)
      && !/remappedJars|RemappingSource|ModContainerTransformer|FabricLauncherBase\.setupRemappedJars/i.test(t)) {
    e.type = 'fabric_jar_provider';
    e.finalAttributedMod = '';
    delete e.priority; delete e.suspectPage;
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
  if (!e.type && (/loading jna/i.test(t) && /libc\.so\.6/i.test(t)
      || /[\\/]jna[\\/][^\r\n]*\.tmp[^\r\n]*dlopen failed:\s*library\s+"libc\.so\.6"\s+not found/i.test(t))) {
    e.type = "mobile_libc_jna";
    e.suspectPage = "native-link-libc-so";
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

  // 原生注册明确 aborting 且进程非零退出时，保留真实失败行，不套 Holy-GL4ES 或 Mixin 模板。
  const nativeRegistration = t.match(/Native registration unable to find class\s+'([^']+)';\s*aborting\.\.\./i);
  if (nativeRegistration && /OpenJDK exited with code\s*:\s*[1-9]|Process exited with status:\s*exit (?:code|status):\s*[1-9]/i.test(t)
      && (!e.type || ["process_exit", "log_truncated"].includes(e.type))) {
    e.type = "launcher_native_registration";
    e.nativeRegistrationClass = nativeRegistration[1];
    delete e.priority; delete e.suspectPage;
  }

  // LWJGL 版本检查会直接终止启动，不能被最后的帮助链接判成日志截断。
  if (/The game failed to start because the currently active LWJGL version is not compatible/i.test(t)) {
    e.type = "lwjgl_version_mismatch";
    e.lwjglInstalled = (t.match(/Installed version:\s*([\w.-]+)/i) || [])[1] || "";
    e.lwjglRequired = (t.match(/Required version:\s*([\w.-]+)/i) || [])[1] || "";
    delete e.logPhase; delete e.lastStage; delete e.priority; delete e.suspectPage;
  }

  // 4.6a) Fabric/Forge 的“X 及以上版本”要求（可能同时有多个目标）
  // 独立 Java 环境阻塞优先于缺前置；同时要求更换 Minecraft 时保留原依赖/Fix 路线。
  if (!e.type || (e.type === "missing_dep" && /需要 'OpenJDK[^\n]*\(java\)/i.test(t)
      && !/需要 'Minecraft'|depends\s+minecraft\s*@/i.test(t))) {
    const reqs = [];
    const re = /模组 '(.+?)' \(([\w.-]+)\) (\S+) 需要 (?:模组 )?'([^']+)' \(([\w.-]+)\) 的 ([\w.+-]+) 及以上版本，但已经安装了的版本 ([\w.+-]+(?:[/][\w.+-]+)*) 不对/g;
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
        const cm = cl[i].match(/^[ \t]*-\s*将\s*(?:模组\s*)?'((?:[^']|'(?!\s*\())+)'\s*\(([\w.-]+)\)\s*(\S+)\s*替换为\s*(.*)$/);
        if (!cm) continue;
        const base = indentLen(cl[i]);
        const envs = [];
        for (let j = i + 1; j < cl.length; j++) {
          const ln = cl[j];
          if (!/^\s/.test(ln) || indentLen(ln) <= base) break;
          if (!/^[ \t]*-\s*/.test(ln)) break;
          const sm = ln.match(/^[ \t]*-\s*([\w.-]+)\s*[，,]?\s*([\w.+-]+)(?:\s*(?:及以上版本|及以上))?[ \t]*$/);
          if (sm) envs.push(`${sm[1]} ${sm[2]}`);
        }
        const rest = cm[4].trim().replace(/[。；：:][ \t]*$/, "").trim();
        const item = { id: cm[2], name: cm[1], version: cm[3] };
        const rangeM = rest.match(/从\s*([\w.+-]+)\s*（含）\s*到\s*([\w.+-]+)\s*（不含）的任意版本/);
        if (rangeM) item.want = `从 ${rangeM[1]}（含）到 ${rangeM[2]}（不含）`;
        else if (/与这一模组兼容/.test(rest) && envs.length) item.envs = envs;
        else if (rest) item.want = /与这一模组兼容/.test(rest) ? rest : `换成 ${rest}`;
        if (/与这一模组兼容/.test(rest) && /\d/.test(rest)) item.want = rest;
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
      } else if (hasMcReq && !hasJavaReq && !loaderReqs.length && reqs.length === 1
          && !/HARD_DEP(?:_NO_CANDIDATE)?\s+[\w.-]+\s+\S+\s*\{depends\s+(?!minecraft\b)/i.test(t)) {
        // 只有 Minecraft 约束时也属于 Fabric 实例版本不匹配；旧字段 env_version_mismatch
        // 会生成缺少 modId/depId 的依赖方案。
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
    // 同一份报告还会列出“以上任意版本”和精确版本要求，不能因为先匹配到其它条目就漏掉。
    const reAbove = /模组 '(.+?)' \(([\w-]+)\) ([\d][\w.+-]*) 需要 'Minecraft' \(minecraft\) 的 ([\d.]+) 以上任意版本，但已经安装了的版本 ([\w.+-]+) 不对/g;
    while ((mm = reAbove.exec(t)) !== null) {
      badMods.push({ name: mm[1], id: mm[2], version: mm[3], range: `${mm[4]} 以上`, actual: mm[5] });
    }
    const reExact = /模组 '(.+?)' \(([\w-]+)\) ([\d][\w.+-]*) 需要 'Minecraft' \(minecraft\) 的 ([\d.]+) 版本，但已经安装了的版本 ([\w.+-]+) 不对/g;
    while ((mm = reExact.exec(t)) !== null) {
      badMods.push({ name: mm[1], id: mm[2], version: mm[3], range: `=${mm[4]}`, actual: mm[5] });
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
      const pair = t.match(/模组 '(.+?)' \(([\w.-]+)\)[^\n]{0,120}?与 模组 '(.+?)' \(([\w.-]+)\) 的 ([^\n，。]{1,500}?) 不兼容，但已经安装了的版本是 ([\w.+-]+)/);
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
  if (!e.type || e.type === "fabric_version_mismatch"
      || (e.type === "version_mismatch" && /HARD_DEP/.test(t) && /但已经安装了的版本\s*[\w.+-]+\s*不对/.test(t))
      || (e.type === "env_version_mismatch" && /但已经安装了的版本\s*[\w.+-]+\s*不对/.test(t))
      || (e.type === "bad_mod_file" && /Incompatible mods found!/i.test(t) && /NEG_HARD_DEP/i.test(t))) {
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
      const installedJava = t.match(/已经安装了的版本\s*(?:是\s*)?([\w.+-]+)\s*不对/);
      const javaLine = t.split(/\r?\n/).find((line) => /\(java\)/i.test(line) && /\d/.test(line));
      const javaLineVersions = javaLine ? Array.from(javaLine.matchAll(/\d+(?:\.\d+)*/g)).map((m) => m[0]) : [];
      const javaActual = installedJava?.[1] || javaLineVersions.at(-1) || '';
      for (const r of javaReqs2) {
        const row = merged.find((x) => x.id === r.id);
        if (row) { if (!row.actual && javaActual) row.actual = javaActual; }
        else merged.push({ ...r, actual: javaActual });
      }
      e.javaReqs = merged;
      for (const issue of e.dependencyIssues || []) {
        if (/^java$/i.test(issue.target)) {
          const req = merged.find((row) => row.id === issue.requester);
          if (req?.actual) issue.actual = req.actual;
        }
      }
      for (const issue of e.depIssues || []) {
        if (/^java$/i.test(issue.id)) {
          const req = merged.find((row) => row.id === issue.modId);
          if (req?.actual) { issue.actual = req.actual; issue.missing = false; }
        }
      }
    }
    const negs = [];
    const reNeg = /NEG_HARD_DEP\s+([\w.-]+)\s+(\S+)\s*\{breaks\s+([\w.-]+)\s+@\s+\[([^\]]*)\]/g;
    let nm;
    while ((nm = reNeg.exec(t)) !== null) {
      negs.push({ mod: nm[1], version: nm[2], other: nm[3], range: nm[4] });
    }
    if (negs.length) {
      const machineRemove = t.match(/Fix:\s*add\s*\[[^\]]*],\s*remove\s*\[([^\]]*)\],\s*replace\s*\[/i);
      if (machineRemove) {
        e.fixRemove = machineRemove[1].split(",").map((x) => x.trim()).filter(Boolean).map((x) => {
          const parts = x.split(/\s+/);
          return { id: parts[0], version: parts.slice(1).join(" ") };
        });
      }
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
      const fixRep = t.match(/Replace mod '(.+?)' \(([\w.-]+)\)\s+(\S+)\s+with any\s+([^\n]+?)\s+version that is compatible with:\s*\n?\s*-\s*([\w.-]+)\s+([\w.+-]+)/i);
      if (fixRep) {
        e.fixReplace = { name: fixRep[1], id: fixRep[2], from: fixRep[3], want: fixRep[4].trim(), peerId: fixRep[5], peerVersion: fixRep[6] };
      } else {
        // 中文原文：“将 模组 'MaLiLib' (malilib) 0.30.3 替换为与这一模组兼容的 从 0.30.3-（含）到 0.31.0-（不含）的任意版本： - litematica 0.29.1 - minihud 0.41.2”
        const fixCn = t.match(/将 模组 '(.+?)' \(([\w.-]+)\)\s*(\S+)\s*替换为与这一模组兼容的\s*从\s*([\w.+-]+)\s*（含）\s*到\s*([\w.+-]+)\s*（不含）的任意版本：([\s\S]{0,300})/);
        if (fixCn) {
          const peers = Array.from(fixCn[6].matchAll(/-\s*([\w.-]+)\s+([\w.+-]+)/g)).map((x) => ({ id: x[1], version: x[2] }));
          e.fixReplace = { name: fixCn[1], id: fixCn[2], from: fixCn[3], want: `${fixCn[4]} 到 ${fixCn[5]} 之间（含 ${fixCn[4]}，不含 ${fixCn[5]}）`, peerId: "", peerVersion: "", peers };
        } else {
          // 未写范围时不能只回一句“任意版本”：从冲突明细提取对端的最低版本要求。
          const fixAny = t.match(/将 模组 '(.+?)' \(([\w.-]+)\)\s*(\S+)\s*替换为与这一模组兼容的\s*任意版本：([\s\S]{0,300})/);
          if (fixAny && e.pairConflict && e.pairConflict.aId === fixAny[2]) {
            const peers = Array.from(fixAny[4].matchAll(/-\s*([\w.-]+)\s+([\w.+-]+)/g)).map((x) => ({ id: x[1], version: x[2] }));
            const min = e.pairConflict.range.match(/^([\d.]+)\s*(?:以下|及以下)/);
            e.fixReplace = {
              name: fixAny[1], id: fixAny[2], from: fixAny[3],
              want: min ? `${min[1]} 及以上` : "满足冲突要求的版本",
              peerId: "", peerVersion: "", peers,
            };
          }
        }
      }
      if ((e.type === "fabric_version_mismatch" || e.type === "fabric_conflict")
          && /replace\s*\[\[[^\n]+?\]\s*->\s*add:/i.test(t)) {
        const fixes = parseFixReplace(t);
        if (fixes.length) e.fixReplace = fixes;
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
        const pm = t.match(new RegExp(`模组 '[^']*' \\(${esc(c.aId)}\\)(?:\\s+([\\w.+-]+))?\\s*与 模组 '[^']*' \\(${esc(c.bId)}\\) 的 ([^\\n，。]{1,500}?) 不兼容，但已经安装了的版本是 ([\\w.+-]+)`));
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
      // 仅过滤明确 caret 区间且实际版本已满足的历史声明；其它 Fabric 声明仍按原文保留。
      const beforeCaretFilter = e.conflicts.length;
      e.conflicts = e.conflicts.filter((c) => !/^\^/.test(String(c.range || "")) || rangePosition(c.range, c.installed) !== "in");
      if (e.conflicts.length !== beforeCaretFilter && !e.conflicts.length && e.type === "fabric_version_mismatch" && !e.badMods?.length && !e.javaReqs?.length) {
        delete e.type;
        delete e.pairConflict;
      }
    } else if (hard.length && (!e.type || (e.type === "env_version_mismatch" && /但已经安装了的版本\s*([\w.+-]+)\s*不对/.test(t)))) {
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
          const actualFor = (dep) => {
            const esc = String(dep).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
            return t.match(new RegExp(`需要\\s+(?:模组\\s*)?'[^']*'\\s*\\(${esc}\\)\\s*的\\s*[^\\n，。]+?，但已经安装了的版本\\s*([\\w.+-]+)\\s*不对`))?.[1]
              || t.match(new RegExp(`需要\\s+'[^']*'\\s*\\(${esc}\\)\\s*的\\s*[^\\n，。]+?，但已经安装了的版本\\s*([\\w.+-]+)\\s*不对`))?.[1]
              || e.actual;
          };
          e.depIssues = Array.from(byDep.values()).map((arr) => {
            const h = arr[0];
            return { id: h.dep, modId: h.mod, range: h.range, actual: actualFor(h.dep), missing: false };
          }).filter((row) => rangePosition(row.range, row.actual) !== "in");
          const chineseRows = [];
          const cnDep = /-\s*模组 '([^']+)' \(([\w.-]+)\)\s+(\S+)\s+需要\s+(?:模组 '([^']+)' \(([\w.-]+)\)|([\w.-]+))\s+的\s+([^，。\n]+?)(?:，但已经安装了的版本\s+([\w.+-]+)\s+不对|，但没有安装它)！/g;
          for (const row of t.matchAll(cnDep)) {
            chineseRows.push({
              id: row[5] || row[6], modId: row[2], name: row[1], requesterVersion: row[3],
              range: row[7] === "任意版本" ? "" : row[7].replace(/\s*及以上版本$/, ""),
              actual: row[8] || "[MISSING]", missing: !row[8],
            });
          }
          if (chineseRows.length) e.depIssues = chineseRows;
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
        e.type = e.badMods && e.badMods.length ? "fabric_version_mismatch" : "version_mismatch";
        e.modId = first.mod;
        e.target = first.dep;
        e.expected = first.range;
        e.actual = installedBad[1];
        if (byDep.size > 1) {
          const actualFor = (dep) => {
            const esc = String(dep).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
            return t.match(new RegExp(`需要\\s+(?:模组\\s*)?'[^']*'\\s*\\(${esc}\\)\\s*的\\s*[^\\n，。]+?，但已经安装了的版本\\s*([\\w.+-]+)\\s*不对`))?.[1]
              || t.match(new RegExp(`需要\\s+'[^']*'\\s*\\(${esc}\\)\\s*的\\s*[^\\n，。]+?，但已经安装了的版本\\s*([\\w.+-]+)\\s*不对`))?.[1]
              || e.actual;
          };
          e.depIssues = Array.from(byDep.values()).map((arr) => {
            const h = arr[0];
            return { id: h.dep, modId: h.mod, range: h.range, actual: actualFor(h.dep), missing: false };
          });
        }
        recoverMaskedVersions(e, t);
        const fabricFix = parseFixReplace(t);
        if (fabricFix.length) e.fixReplace = fabricFix;
      } else {
        e.type = "missing_dep";
        const first = hard[0];
        e.modName = first.mod;
        e.modId = first.mod;
        e.depId = first.dep;
        e.depRange = first.range === "*" ? "" : first.range;
        e.deps = hard.filter((row, index, rows) => rows.findIndex((x) => x.mod === row.mod && x.dep === row.dep && x.range === row.range) === index)
          .map((row) => ({ id: row.dep, modId: row.mod, range: row.range === "*" ? "" : row.range }));
      }
    }
    if (e.depIssues?.length) {
      e.depIssues = dedupeDeps(e.depIssues);
      e.deps = dedupeDeps(e.depIssues.map((row) => ({ id: row.id, modId: row.modId, name: row.name, range: row.range })));
    }
  }

  // Java 运行环境不满足是所有模组共同的前置阻塞，不能归给第一个缺前置的请求方。
  // 仅在独立 Java 环境阻塞（不混有 Minecraft 版本替换）时提升；纯 Fabric 缺前置清单保留请求方和完整 Fix。
  if (e.javaReqs?.length && e.depIssues?.length && !e.mcMismatch?.length
      && !/需要 'Minecraft'|depends\s+minecraft\s*@/i.test(t)
      && ["missing_dep", "version_mismatch"].includes(e.type)) {
    e.type = "env_version_mismatch";
    e.reqs = e.javaReqs.map((r) => ({ ...r, target: "Java", targetId: "java", actual: r.actual || e.actual || "日志未给出" }));
    delete e.priority; delete e.suspectPage;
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
    const rePair = /模组 '(.+?)' \(([\w-]+)\)[^\n]{0,100}?与 模组 '(.+?)' \(([\w-]+)\) 的 ([^\n，。]{1,500}?) 不兼容，但已经安装了的版本是 ([\w.+-]+)/g;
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

  // 最终崩溃里的直接异常优先于此前被事件总线捕获的后台异常。
  // 例如工具提示事件反复抛 CME，但真正终止游戏的最后一份报告是 GUI 里的类型转换失败。
  const finalCast = finalCrash.match(/class ([\w.$]+) cannot be cast to class ([\w.$]+)|([\w.$]+) cannot be cast to (?:class )?([\w.$]+)/i);
  if (e.type === "concurrent_mod" && finalCast) {
    delete e.type;
    delete e.suspectPage;
  }

  // 4.8) ClassCastException：模组之间 ABI/版本不匹配
  if (!e.type) {
    // 只解析最终报告里的异常，避免把报告前另一处独立 ClassCastException 的类型/栈帧混进来。
    // WARN 里的 “class A cannot be cast to class B” 可能只是被捕获的渲染兼容性提示，不能凭空补成致命 ClassCastException。
    const castSource = finalCrash || (/(?:java\.lang\.)?ClassCastException:\s*/i.test(t) ? t : "");
    const cc = castSource.match(/class ([\w.$]+) cannot be cast to class ([\w.$]+)|([\w.$]+) cannot be cast to (?:class )?([\w.$]+)/i);
    if (cc) {
      e.type = "class_cast";
      e.fromClass = cc[1] || cc[3];
      e.toClass = cc[2] || cc[4];
      // 崩溃报告里的游戏版本（进世界后崩溃的样本日志里常被过滤，但崩溃报告这段会保留）
      if (!e.mcVersion) {
        const mcv = t.match(/Minecraft Version:\s*([\w.]+)/i) || t.match(/Launched Version:\s*([\w.]+)/i);
        if (mcv) e.mcVersion = mcv[1];
      }
      const idx = castSource.search(/class [\w.$]+ cannot be cast to class/i);
      const tail = idx >= 0 ? castSource.slice(idx, idx + 5000) : castSource;
      const owner = tail.match(/TRANSFORMER\/([\w-]+)@/i);
      if (owner) e.castMod = owner[1];
      if (!e.castMod) {
        const callerFrame = tail.match(/\bat\s+(?:knot\/\/|app\/\/)?([\w.$]+)\.[\w$<>]+\(/i)?.[1] || '';
        const infrastructureCaller = /^(?:java\.|javax\.|jdk\.|sun\.|com\.sun\.|javafx\.|net\.minecraft|com\.mojang|net\.minecraftforge|cpw\.mods|org\.spongepowered|com\.llamalad7|net\.fabricmc|org\.objectweb|com\.google\.|org\.apache\.|io\.netty\.)/i.test(callerFrame);
        const modRows = parseModList(t);
        const configOwner = !infrastructureCaller && modRows.find((row) => new RegExp(`mixin config \\[${String(row.id).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\.`, 'i').test(t));
        if (configOwner && callerFrame) e.castMod = configOwner.id;
      }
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
          const stackStart = castSource.indexOf("ClassCastException");
          const stackSeg = stackStart >= 0 ? castSource.slice(stackStart, stackStart + 1600) : tail;
          e.selfCastFrame = Array.from(stackSeg.matchAll(/\bat\s+([\w$.]+\([\w$]+\.java:\d+\))/g))
            .map((m) => m[1])
            .filter((f) => f.startsWith(`${pkgPrefix}.`))
            .slice(0, 3);
          // 尽量拿到模组显示名/版本：1.8.9 模组表行（`clickgui{1.0.0} [NeoRaven] (minecraft.jar)`）
          // 或 "Client attempting to join with N mods : id@ver,..."，用包前缀/栈帧里的类名去匹配
          const rows = Array.from(t.matchAll(/^[ \t]*\w*\t?\s*(\w+)\{([\d.*]+)\}\s*\[([^\]]+)\]\s*\(([^)]+)\)[ \t]*$/gm));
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
        // 没有真实调用方时，早期“@Mixin target ... was not found”只是可选依赖探测，不能拿来命名 Mixin。
        if (!e.modId) {
          delete e.modId;
          delete e.modName;
          delete e.mixinName;
          delete e.mixinConfig;
        }
        delete e.suspectPage;
      }
    }
  }

  // 4.8d) 客户端任务循环里的 NPE：即使启动已完成，重复 fatal task 也必须保留 warning 方案。
  if (!e.type && /Error executing task/i.test(t) && /(?:Caused by:\s*)?(?:java\.lang\.)?NullPointerException/i.test(t)
      && !/NetHandlerPlayClient\.handleEntity\w*|SPacketEntity(?:HeadLook)?\.getEntity/i.test(t)) {
    const tasks = Array.from(t.matchAll(/Error executing task[^\n]*/gi));
    const scopes = tasks.map((task) => t.slice(task.index, task.index + 5000));
    const scope = scopes.find((part) => /PositionedSoundRecord\.<init>|WorldClient\.playSound|NetHandlerPlayClient\.handleSoundEffect/.test(part)) || scopes.at(-1) || t;
    e.type = "runtime_task_npe";
    e.taskCount = tasks.length;
    const soundFrame = t.match(/^[ \t]*at\s+((?:net\.minecraft\.client\.audio\.)?PositionedSoundRecord\.<init>\([^\n]+)/m)?.[1]?.trim() || "";
    e.runtimeFrame = soundFrame || Array.from(scope.matchAll(/^[ \t]*at\s+([^\n]+)/gm)).map((m) => m[1].trim())
      .find((frame) => !/^(?:java\.util\.concurrent\.(?:FutureTask|ForkJoinTask|Executors|ThreadPoolExecutor)|jdk\.internal\.|net\.minecraft\.util\.Util\.runTask|net\.minecraft\.client\.Minecraft\.(?:runGameLoop|run)\()/.test(frame)) || "";
    e.npe = scope.match(/(?:Caused by:\s*)?(?:java\.lang\.)?NullPointerException(?::\s*([^\n]*))?/i)?.[1]?.trim() || "";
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
      const lv = t.match(/fabric-loader(?:\/|-)([\d.]+)/i)
        || t.match(/(?:fmlloader|fml_loader)@([\w.+-]+)/i);
      if (lv) e.loaderVersion = lv[1];
      if (e.loaderName === "Forge") e.suspectPage = "unsupported-class-version";
      const jv = t.match(/ModLauncher[^\n]*java version\s+([\w.+-]+)/i)
        || t.match(/Java Runtime:\s*([\w.+-]+)/i);
      if (jv) e.javaVersion = jv[1];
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
    const coreLib = detectCoremodLibraryMismatch(t);
    if (coreLib) {
      e.type = "coremod_library_missing";
      Object.assign(e, coreLib);
      e.suspectPage = "mod-dependency-missing";
    }
    const cm = coreLib ? null : detectMissingCoremod(t);
    if (cm) {
      e.type = cm.declaredClassOwner ? "missing_class" : "missing_mixinbooter";
      e.coremodClass = cm.cls;
      e.coremodMod = cm.mod;
      e.coremodVer = cm.version;
      if (cm.declaredClassOwner || (cm.callerClass && cm.ownerJar)) {
        e.type = "missing_class";
        e.missingClass = cm.cls; e.missingClassError = cm.classError;
        e.ownModIncomplete = cm.declaredClassOwner; e.missingCallerMod = cm.mod;
        e.missingCallerJar = cm.ownerJar; e.missingCallerClass = cm.callerClass;
        e.suspectPage = "classnotfoundexception";
      }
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
  const earlyConfigScope = finalCrash ? finalCrash.split(/^-- Head --|^Recovery reason:/m)[0] : t;
  if (!e.type && /Cannot get config value before config is loaded/i.test(earlyConfigScope)) {
    const idx = earlyConfigScope.search(/ModConfigSpec\$ConfigValue\.get/);
    const tail = idx >= 0 ? earlyConfigScope.slice(idx, idx + 2500) : earlyConfigScope;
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

  // 4.9f) Forge 早期窗口逐个尝试 GL 版本均失败：保留实际尝试列表，不能只给空泛渲染建议。
  if (!e.type && /Failed to find any valid GLFW profile|Failed to create a GLFW window with any profile/i.test(t)) {
    e.type = "glfw_profile";
    e.suspectPage = "opengl-glfw";
    e.glfwProfiles = Array.from(new Set(Array.from(t.matchAll(/Trying GL version\s+([\d.]+)/gi)).map((m) => m[1])));
  }

  // 4.9f2) Kilt 混合加载器（Fabric 注入 Forge 模组）
  // KnotClassLoader 的通用提示在普通 Fabric 也会出现，不能据此认定 Kilt；
  // 必须有 Kilt 自己的加载记录或明确的模组注入输出。
  if (!e.type && /loaded by kilt|kilt_forge_injects|Injecting loaded Knit mods into Fabric/i.test(t) &&
      /Minecraft has crashed|NoClassDefFoundError|ExceptionInInitializerError|Reported exception/i.test(t)) {
    e.type = "kilt_hybrid";
    const kiltLine = t.match(/^[^\n]*(?:loaded by kilt|kilt_forge_injects|Injecting loaded Knit mods into Fabric)[^\n]*/im);
    if (kiltLine) e.kiltEvidence = kiltLine[0].trim().slice(0, 240);
  }

  // 4.9g) 旧版启动器的 LWJGL 缺少 SDL3
  if (!e.type) {
    // 真正进入 SDL 后端初始化后缺 SDL / SDLPlatform 类时，主因是 LWJGL 太旧；
    // 只有加载器阶段仅报 Cacio + fillReport 连锁崩溃（没有 SDL 后端自身报错）才归为旧版 Cacio
    const sdlBackendFatal = /Description:\s*Loading library SDL/i.test(t)
      || /(?:NoClassDefFoundError|ClassNotFoundException):\s*org[/.]lwjgl[/.]sdl[/.]SDL(?!Platform)\b/i.test(t);
    const cacioSdlFailure = /sun[/.]java2d[/.]SurfaceManagerFactory/.test(t)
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
    }
  }

  // 4.9h) 模组 jar 损坏（Missing fallback icons）
  if (/Missing fallback icons\. The mod is damaged/i.test(t)) {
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
    for (const fr of mapSeg.matchAll(/^[ \t]*at\s+(?:knot\/\/|TRANSFORMER\/[^\s/]+\/)?((?:[\w$]+\.)+[\w$]+)\.[\w$<>]+\(/gm)) {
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
  const finalPipelineMissing = finalCrash && /Description:[^\n]*\n\s*java\.lang\.IllegalStateException:\s*Failed to find or load pipeline\s+[\w:./-]+/i.test(finalCrash);
  if (!e.type && /Failed to find or load pipeline\s+[\w:./-]+/i.test(t)
      && (finalPipelineMissing || !/VK_ERROR_INITIALIZATION_FAILED|Failed to get number of physical devices/i.test(t))) {
    // 最终报告直接缺少管线时压过设备枚举背景；没有最终管线崩溃时保留旧行为。
    e.type = "render_pipeline_missing";
    const pl = t.match(/Failed to find or load pipeline\s+([\w:./-]+)/i);
    if (pl) e.pipelineId = pl[1];
    const fr = t.match(/at\s+(?:[\w-]+\/\/)?([\w.$]*\.getCompiledPipeline)\(/);
    if (fr) e.pipelineFrame = fr[1];
    const gd = t.match(/Graphics Drivers:\s*([^\n]+)/i);
    if (gd) e.glDriver = gd[1].trim().slice(0, 160);
    const gtype = t.match(/Graphics Device Type:\s*([^\n]+)/i);
    if (gtype) e.glType = gtype[1].trim();
    const pipelineAt = t.search(/Failed to find or load pipeline/i);
    const compileScope = pipelineAt >= 0 ? t.slice(Math.max(0, pipelineAt - 30000)) : t;
    const compileErrors = Array.from(compileScope.matchAll(/Couldn't compile (?:fragment|vertex|compute)?\s*shader for pipeline \(([^)]+)\):\s*([^\n]+)/gi));
    if (compileErrors.length && /Failed to find or load pipeline/i.test(compileScope)) {
      e.shaderCompileErrors = Array.from(new Map(compileErrors.map((m) => [m[2].trim(), { pipeline: m[1], error: m[2].trim().slice(0, 220) }])).values()).slice(0, 8);
      e.shaderCompileCount = compileErrors.length;
      e.suspectPage = "shader-compile-failed";
    }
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
      || (/^[ \t]*at\s+[^\n]*\.handler\$[0-9a-z]+\$[\w-]+\$[\w$]+\(/m.test(t)
        && /Unreported exception thrown!|Minecraft Crash Report|Reported exception thrown!/i.test(t)))
    && !/Trying to access unbound value|Failed to create mod instance|Mod loading failures have occurred/i.test(t)) {
    // 只从“异常类型行之后”的调用栈里找注入帧，避免误取别的栈（比如后面的 mcef 加载栈）
    const npeIdx = t.search(/(?:Caused by:\s*)?java\.lang\.NullPointerException/i);
    const npeStack = npeIdx >= 0 ? t.slice(npeIdx, npeIdx + 3000) : t;
    const hf = Array.from(
      npeStack.matchAll(/^[ \t]*at\s+(?:[\w.-]+@[\w.+-]+\/|[\w-]+\/\/)?([\w.$]+)\.handler\$([0-9a-z]+)\$([\w-]+)\$([\w$]+)\(([^)]*)\)/gim)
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
        const m = t.match(new RegExp(`(?:^|\\n)\\s*-[ \t]*${esc}\\s+([\\w.+~-]+)`, "i"))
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

  // 脱敏或词法错误破坏 Mixin 初始化包装时，明确的兼容级别失败优先于普通 Mixin 错误。
  {
    const cl = t.match(/The requested compatibility level JAVA_(\d+) could not be set\.\s*Level is not .{0,50}? by the active JRE or ASM version \(Java ([\d.]+), ASM ([\d.]+)[^)]*\)/i);
    if (cl && /\{MINECRAFT_USERNAME\}pported/i.test(t)) {
      e.type = "mixin_compat_java";
      e.compatLevel = cl[1];
      e.javaVersion = cl[2];
      e.asmVersion = cl[3];
      e.suspectPage = "unsupported-class-version";
      const mixinConfig = t.match(/MixinInitialisationError:\s*Error initialising mixin config\s+([\w.$-]+\.json)/i)
        || t.match(/Error parsing or using Mixin config\s+([\w.$-]+\.json)\s+for mod\s+([\w.-]+)/i);
      if (mixinConfig) {
        e.mixinConfig = mixinConfig[1];
        e.mixinName = mixinConfig[1];
        e.modId = mixinConfig[2] || mixinConfig[1].replace(/\.mixins?\.json$/i, "").replace(/^mixins\./i, "").split(".")[0];
      }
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
    const cl2 = t.match(/The requested compatibility level JAVA_(\d+) could not be set\.\s*Level is not supported by the active JRE or ASM version \(Java ([\d.]+), ASM ([\d.]+)[^)]*\)/i);
    if (cl2) {
      e.compatLevel = cl2[1];
      e.javaVersion = cl2[2];
      e.asmVersion = cl2[3];
    }
  }

  // 4.9l1) MixinExtras 兼容级别高于当前 Java / ASM，直接崩在启动
  if (!e.type) {
    const cl = t.match(/The requested compatibility level JAVA_(\d+) could not be set\. Level is not supported by the active JRE or ASM version \(Java ([\d.]+), ASM ([\d.]+)[^)]*\)/i);
    if (cl) {
      e.type = "mixin_compat_java";
      e.compatLevel = cl[1];
      e.javaVersion = cl[2];
      e.asmVersion = cl[3];
      e.suspectPage = "unsupported-class-version";
      const mixinConfig = t.match(/Error parsing or using Mixin config\s+([\w.$-]+\.json)\s+for mod\s+([\w.-]+)/i);
      if (mixinConfig) {
        e.mixinConfig = mixinConfig[1];
        e.mixinName = mixinConfig[1];
        e.modId = mixinConfig[2];
      }
    }
  }

  // 4.9l2) Mod loading issue 里要求更高的加载器版本
  if (!e.type) {
    const lr = t.match(/(?:Failure message:\s*)?Mod ([\w-]+) requires (neoforge|forge) (\S+) or above[\s\S]{0,200}?Currently, \2 is (\S+)/i);
    // 已安装版本被遮挡时没有可比较的版本，不能凭星号断定版本过低。
    if (lr && !/[*{]|\bMINECRAFT_USERNAME\b/i.test(lr[4])) {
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
  if ((!e.type || (e.type === "bad_mod_file" && /Error during pre-loading phase:\s*Mod\s+[\w.-]+\s+is incompatible/i.test(t))) && modLoadingCrash) {
    const issues = [];
    // 按 “-- MOD x --” / “-- Mod loading issue for: x --” 标题切块，别用固定字符窗口：
    // Forge 的 Caused by 栈帧可能很长，Failure message 距离标题超过 1500 字符也能取到，
    // 同时不会跨到下一个模模块的头去
    const issueHeads = Array.from(t.matchAll(/^--\s*(?:Mod loading issue for:|MOD)\s*([\w.-]+)\s*--[ \t]*$/gim));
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
        const modFrames = Array.from(issueSection.matchAll(/^[ \t]*at\s+TRANSFORMER\/([\w.-]+)@[\w.+-]+\/([\w.$]+)\.([\w$<>]+)\(/gm));
        const own = modFrames.find((f) => f[1].toLowerCase() === it.mod.toLowerCase()) || modFrames[0];
        if (own) {
          e.initFrame = `${own[2]}.${own[3]}()`;
          e.initFrameMod = own[1];
        } else {
          const skipFrame = /^(?:java|javax|jdk|sun|com\.mojang|net\.minecraft|net\.minecraftforge|net\.neoforged|cpw\.|org\.spongepowered|org\.objectweb|org\.lwjgl|com\.google|it\.unimi)/;
          const plainFrames = Array.from(issueSection.matchAll(/^[ \t]+at\s+([\w.$]+)\.([\w$<>]+)\(([\w$]*\.java:\d+)\)[^\n]*$/gm));
          const modLower = it.mod.toLowerCase();
          const ownPlain = plainFrames.find((f) => f[0].toLowerCase().includes(modLower) && !skipFrame.test(f[1]));
          const fr = ownPlain || plainFrames.find((f) => !skipFrame.test(f[1]));
          if (fr) e.initFrame = `${fr[1]}.${fr[2]}(${fr[3]})`;
        }
        const mj = issueSection.match(/Mod file:\s*([^\n]*?([\w.+-]+\.jar))[ \t]*$/im);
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
      if (!isMixinFailure && e.type !== "bad_mod_file") e.type = "mod_load_failed";
    }
  }

  // 4.9m) NeoForge 模组间不兼容（Mod loading issue）；硬冲突优先于同时被跳过的 Fabric jar。
  if (!e.type || (e.type === "bad_mod_file" && /Mod\s+'?[\w.-]+'?\s+is incompatible with\s+'?[\w.-]+'?/i.test(t))) {
    const rangeMismatch = t.match(/(?:^|\n)[^\n]{0,180}?\bMod\s+([\w-]+)\s+is incompatible with\s+([\w-]+)\s+(below|above)\s+([\w.+-]+)[\s\S]{0,220}?Currently,\s*\2\s+is\s+([\w.+-]+)/i);
    if (rangeMismatch) {
      e.type = "version_mismatch";
      e.modId = rangeMismatch[1];
      e.target = rangeMismatch[2];
      e.expected = rangeMismatch[3].toLowerCase() === "below"
        ? `[${rangeMismatch[4]},)`
        : `(,${rangeMismatch[4]}]`;
      e.actual = rangeMismatch[5];
      delete e.priority;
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
    e.asmRuntimeLibrary = /app_runtime[\\/]lwjgl[\\/]/i.test(t);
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
      e.asmJar = pick[2].replace(/\s+-\s+probably a corrupt zip[ \t]*$/i, "").trim();
      e.asmEntryCorrupt = /corrupt zip/i.test(pick[2]);
    }
    const zerr = t.match(/ZipException:\s*([^\n]+)/i);
    if (zerr) e.zipError = zerr[1].trim().slice(0, 160);
  }

  // 4.9o3) 模组的 classTweaker 命名空间与运行时不一致（旧版本模组装进新版本）
  if (!e.type && /ClassTweakerFormatException/i.test(t)) {
    e.type = "classtweaker_namespace";
    const cm = t.match(/Failed to read classTweaker file from mod\s+([\w.-]+?)(?=\s|->|@|\[|:|]|$)/i);
    if (cm) e.ctMod = cm[1];
    const ns = t.match(/Namespace \((\w+)\) does not match current runtime namespace \((\w+)\)/i);
    if (ns) {
      e.ctNamespace = ns[1];
      e.ctRuntimeNamespace = ns[2];
    }
    const cf = t.match(/line (\d+):/) || t.match(/ClassTweakerFormatException:\s*line (\d+)/i);
    if (cf) e.ctLine = cf[1];
    if (e.ctMod) {
      const nested = t.match(new RegExp(`^\\s*(?:\\|--|\\\\--|-)\\s+${e.ctMod.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s+(\\d[\\w.+-]*)`, "im"));
      if (nested) e.ctModVersion = nested[1];
      const simple = Array.from(t.matchAll(/^[ \t]*([^\s|]+)\s*\|\s*([\w.-]+)\s*\|\s*([^|]+)\|/gm))
        .find((r) => r[2] === e.ctMod);
      if (simple) {
        e.ctJar = simple[1].split(/[\\/]/).pop();
        e.ctModVersion = simple[3].trim();
      } else {
        const row = Array.from(t.matchAll(/^[ \t]*([^\s|]+\.jar)\s*\|([^|]*)\|\s*([\w.-]+)\s*\|([^|]*)\|/gm))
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
  if ((!e.type || e.type === "zip_corrupt" || e.type === "registry_parse_fail" || (e.type === "version_mismatch" && modJarReadFail)) && /zip file is empty|zip END header not found|invalid LOC header|invalid loc\s+\d+\s+for entry reading|invalid CEN header|probably a corrupt zip|Error:\s*Invalid or corrupt jarfile/i.test(t)) {
    e.type = "zip_corrupt";
    const rf = t.match(/Failed to read Jar file\s+([^\n]+?)\s+in mods directory/i)
      || t.match(/Error analyzing\s+\[([^\]\n]+\.jar)\]/i)
      || t.match(/Failed to load extension from ZIP\s+([^\r\n]+?\.zip)\b/i);
    if (rf) {
      e.file = rf[1].trim();
      if (/Failed to load extension from ZIP/i.test(rf[0])) e.file = (rf[1].match(/([^\uFFFD\\/]+\.zip)$/i) || [])[1] || rf[1];
      e.files = [e.file];
    }
    e.zipEnd = /zip END header not found/i.test(t);
    const jf = t.match(/Error:\s*Invalid or corrupt jarfile\s+([^\r\n]+)/i);
    if (jf) e.zipJarfile = jf[1].trim().slice(0, 260);
    const readJar = t.match(/(?:error reading|Failed to read Jar file)\s+([^\r\n]+?\.jar)(?:\r?\n|$)/i);
    if (readJar) {
      e.zipJarfile = readJar[1].trim();
      e.zipReadFailure = true;
      e.file = e.zipJarfile.split(/[\\/]/).pop();
      e.files = [e.file];
    }
    if (e.zipJarfile && !/\.jar$/i.test(e.zipJarfile.split(/[\\/]/).pop())) e.suspectPage = "launcher-game-not-found";
    // 是否在 Forge scanMods 阶段就抛出（游戏还没开始加载）
    e.zipScan = /AbstractJarFileModLocator\.scanMods|ModDiscoverer\.(?:discoverMods|lambda\$discoverMods)|beginModScan|ModDirTransformerDiscoverer|SecureJar\.from/i.test(t);
    e.zipScanStage = (t.match(/AbstractJarFileModLocator\.scanMods|ModDiscoverer\.(?:discoverMods|lambda\$discoverMods)|beginModScan|ModDirTransformerDiscoverer|SecureJar\.from/i) || [])[0] || "";
    const zerr = t.match(/(?:java\.util\.zip\.)?Zip(?:Exception|Error):\s*([^\n]+)/i);
    if (zerr) {
      e.zipError = zerr[1].trim().slice(0, 160);
      e.zipClass = zerr[0].split(":")[0];
    }
    if (/invalid CEN header \(encrypted entry\)/i.test(t)) e.zipEncrypted = true;
    if (/ModpackHelper\.readModpackManifest|LocalModpackPage/i.test(t)) e.zipModpack = true;
    const zipPack = t.match(/Couldn't read [^\n]* in data pack\s+([\w.-]+)[^\n]*\n[^\n]*invalid loc[\s\S]{0,120}?entry reading/i)
      || (/invalid loc\s+\d+\s+for entry reading/i.test(t)
        ? t.match(/from pack\s+([\w.-]+)/i) : null);
    if (zipPack) {
      e.zipDataPack = zipPack[1];
      const packPath = t.match(new RegExp(`Failed to open pack\\s+([^\\n]*${zipPack[1].replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}[^\\n]*\\.zip)`, "i"));
      if (packPath) e.files = [packPath[1].trim()];
      else e.files = [zipPack[1]];
      e.file = e.files[0];
    }
    const bad = t.match(/There was a problem reading the entry\s+\S+\s+in the jar\s+([^\n]+?)\s+-\s+probably a corrupt zip/i);
    if (bad) {
      e.files = [bad[1].trim()];
      e.file = e.files[0];
    } else {
      const zs = Array.from(t.matchAll(/Error analyzing \[([\s\S]{0,700}?)\]:\s*java\.util\.zip\.ZipException:\s*zip file is empty/gi)).map((m) => m[1]);
      if (zs.length) {
        const canonicalBadJars = zs.map((name) => readableJarName(name).match(/([^\]\s]+\.jar)$/i)?.[1] || readableJarName(name));
        e.files = Array.from(new Set(canonicalBadJars));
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

  // 模组构造器明确拒绝当前 Java 并终止生命周期时，它比资源包 ZIP 等次要错误更直接。
  const modJavaReq = t.match(/Failed to create mod instance\. ModID:\s*([\w.-]+)[\s\S]{0,1200}?IllegalStateException:\s*(.+?)\s+requires Java\s+(\d+)\.\s*Detected Java\s+(\d+)/i);
  if (modJavaReq && /Failed to complete lifecycle event|severe problem during mod loading|Mod loading has failed/i.test(t)) {
    e.type = "mod_init_crash";
    e.modId = modJavaReq[1];
    e.modName = modJavaReq[1];
    e.initCauseClass = "java.lang.IllegalStateException";
    e.initCauseKind = "IllegalStateException";
    e.initCauseDetail = `${modJavaReq[2].trim()} requires Java ${modJavaReq[3]}. Detected Java ${modJavaReq[4]}`.slice(0, 220);
    e.modJavaReq = { required: modJavaReq[3], actual: modJavaReq[4] };
    const javaFrame = t.match(new RegExp(`at\\s+TRANSFORMER/${modJavaReq[1].replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}@[\\w.+-]+/([\\w.$]+\\.[\\w$<>]+)\\(`, "i"));
    if (javaFrame) e.initFrame = javaFrame[1];
    delete e.priority;
    delete e.suspectPage;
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
        const frames2 = Array.from(after2.matchAll(/^[ \t]*at\s+(?:knot\/\/)?([\w.$]+)\.([\w$<>]+)\([^)]*\)/gm));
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
  if ((!e.type || e.type === "missing_class")
    && /sun[/.]java2d[/.]SurfaceManagerFactory/.test(t)
    && /CTCJavaAgent|CTCGraphicsEnvironment|caciocavallo/i.test(t)
    && !/Loading Minecraft\s+\S+\s+with\s+(?:Fabric|Forge|NeoForge|Quilt)/i.test(t)) {
    e.type = "old_fcl_cacio";
    const mcArg = t.match(/Minecraft argument:\s*--fml\.mcVersion\s*\nMinecraft argument:\s*([\w.-]+)/i);
    const workDir = t.match(/^Working directory:\s*([^\n]+)/m);
    const dirVersion = workDir && workDir[1].split(/[\\/]/).filter(Boolean).pop();
    if (mcArg) e.mcVersion = mcArg[1];
    else if (dirVersion && /\d/.test(dirVersion)) e.mcVersion = dirVersion;
    const cacioJava = t.match(/JAVA_HOME=[^\n]*?jre(\d+)\b/i) || t.match(/JVM info:\s*[^\n]*?(\d+)[.-]/i);
    if (cacioJava) e.cacioJavaMajor = Number(cacioJava[1]);
    const ldr = e.loaderName || (/26\.3-Forge/.test(t) ? "26.3-Forge" : /net\.neoforged/.test(t) ? "NeoForge" : "");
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
    } else if (/UnsatisfiedLinkError:\s*no zip in java\.library\.path/i.test(t)) {
      e.type = "jvm_broken";
      e.javaSeLib = "zip";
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

  // 4.11a2) JVM 不认识启动参数 / 堆参数非法 / 实验参数未按顺序解锁
  // 堆预留失败发生在 VM 初始化阶段，不能退化成“日志里没有 Java 异常”的普通进程退出。
  if (!e.type && /MultipleArgumentsForOptionException/i.test(t)) {
    const duplicate = t.match(/MultipleArgumentsForOptionException:\s*Found multiple arguments for option\s+([\w.-]+)/i);
    if (duplicate) {
      e.type = "jvm_option_duplicate";
      e.duplicateOption = duplicate[1];
      const argumentCounts = new Map();
      for (const am of t.matchAll(/^Minecraft argument:\s*(--[\w.-]+)/gm)) {
        argumentCounts.set(am[1], (argumentCounts.get(am[1]) || 0) + 1);
      }
      e.duplicateOptions = Array.from(argumentCounts).filter(([, count]) => count > 1).map(([option]) => option);
      e.suspectPage = "multipleargumentsforoptionexception";
    }
  }
  if (!e.type && /Could not reserve enough space for\s+\d+\s*KB object heap/i.test(t)) {
    e.type = "jvm_option_invalid";
    e.jvmHeapReserve = true;
    const heap = t.match(/Could not reserve enough space for\s+(\d+)\s*KB object heap/i);
    if (heap) e.jvmHeapKB = Number(heap[1]);
    const xmx = t.match(/-Xmx(\d+[KMGTP]?)/i);
    if (xmx) e.jvmOption = `-Xmx${xmx[1]}`;
    e.suspectPage = "jvm-option-invalid";
  }
  if (!e.type && /Unrecognized (?:VM )?option|Invalid (?:maximum|initial) heap size|Could not create the Java Virtual Machine|is experimental and must be enabled via/i.test(t)) {
    const joRaw = t.match(/Unrecognized (?:VM )?option:?\s*'?([^\s'\n]+)'?/i)
      || t.match(/Improperly specified VM option\s*'([^'\n]+)/i)
      || t.match(/VM option\s*'([^'\n]+)'\s*is experimental/i)
      || t.match(/Invalid maximum heap size:?\s*'?([^\s'\n]+)'?/i)
      || t.match(/Invalid initial heap size:?\s*'?([^\s'\n]+)'?/i);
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
      const improperOption = t.match(/Improperly specified VM option\s*'([^'\n]+)/i);
      if (improperOption) e.vmOptionError = improperOption[0].trim();
      // "Invalid maximum heap size: -Xmx8396M / The specified size exceeds the maximum representable size"
      // 不是参数名写错，而是当前 JVM 的位数（常见 32 位 Java）装不下这么大的堆
      if (/Invalid maximum heap size/i.test(t)) {
        e.jvmHeapInvalid = true;
        e.jvmHeapErrorRaw = (t.match(/Invalid maximum heap size:[^\n]*(?:\n[^\n]*The specified size[^\n]*)?/i) || [""])[0];
      }
      if (/Invalid initial heap size/i.test(t)) {
        e.jvmHeapInitial = true;
        e.jvmHeapErrorRaw = (t.match(/Invalid initial heap size:[^\n]*/i) || [""])[0];
      }
      if (/Improperly specified VM option/i.test(t)) e.jvmOptionMalformed = true;
      const experimental = t.match(/VM option\s*'([^'\n]+)'\s*is experimental and must be enabled via\s*([^.\n]+)/i);
      if (experimental) {
        e.jvmOptionExperimental = true;
        e.jvmOptionUnlock = experimental[2].trim();
      }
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
      e.suspectPage = "jvm-option-invalid";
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

  // 模块名重复：自动模块按 jar 名推导模块名，多个 jar 含同名 Reflect 时无法完成解析。
  if (!e.type) {
    const mn = t.match(/java\.lang\.module\.ResolutionException:\s*Module\s+([\w.]+)\s+reads more than one module named\s+([\w.]+)/i)
      || t.match(/java\.lang\.module\.ResolutionException:\s*Module\s+([\w.]+)\s+reads another module named\s+([\w.]+)/i);
    if (mn) {
      e.type = "module_name_conflict";
      e.moduleName = mn[1];
      e.duplicateModuleName = mn[2];
      e.moduleConflictMessage = mn[0].trim();
      e.suspectPage = "resolutionexception";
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

  // Android 启动器焦点分发失败没有游戏/模组语义，不能套用游戏运行时异常方案。
  if (!e.type && /focus search returned a view that wasn't able to take focus/i.test(t)
      && /^\s*at\s+android\.(?:widget|view)\./m.test(t)) {
    e.type = "launcher_ui_focus";
    const frame = t.match(/at\s+(android\.[\w.$]+)\(/);
    if (frame) e.uiFrame = frame[1];
    const device = t.match(/^Device:\s*([^\n]+)/m);
    if (device) e.device = device[1].trim();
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
      e.suspectPage = "unionfilesystem-nosuchfileexception";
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

  // 4.11a3) Forge 找不到核心 jar（Invalid paths argument）；完整最终报告已有其它根因时，早期路径错误只是背景。
  if (!e.type && (!finalCrash || /Invalid paths argument, contained no existing paths:/i.test(finalCrash))) {
    const cj = t.match(/Invalid paths argument, contained no existing paths:\s*\[([^\]\n]+)\]/i);
    if (cj) {
      e.type = "core_jar_missing";
      e.corePath = cj[1].trim().slice(0, 1600);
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
      const f = blk.match(/^#\s*([A-Z])\s+\[([^\]+]+?)(?:\+([^\]]+))?\](?:\s+[^\n]*)?$/m)
        || blk.match(/^[ \t]*\[([^\]+]+?)(?:\+([^\]]+))?\][ \t]*$/m);
      if (f) { pf = f[1] && f[1].length === 1 ? f : [f[0], "C", f[1], f[2] || ""]; break; }
      const bare = blk.match(/^#\s*([A-Z])\s+(0x[0-9a-f]+)(?:\s+[^\n]*)?$/mi);
      if (bare) { pf = [bare[0], bare[1], bare[2], ""]; break; }
    }
    const pfBlock = (t.match(/Problematic frame:/i) || { index: -1 }).index >= 0
      ? t.slice(t.match(/Problematic frame:/i).index, t.match(/Problematic frame:/i).index + 1200) : "";
    let javaFrame = null;
    if (!pf) {
      javaFrame = pfBlock.match(/^#\s*([jJvV])\s+(.+?)[ \t]*$/m);
    }
    if (pf || javaFrame) {
      e.type = "native_crash";
      const internal = t.match(/#\s*Internal Error \(([^)]+)\)[^\n]*\n?#?\s*(?:fatal error:\s*)?([^\n]*)/i);
      if (internal) e.internalError = `${internal[1]}: ${(internal[2] || "").trim()}`.trim();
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
        const javaBlock = t.slice(jf.index, jf.index + 7000);
        const shadercFrame = javaBlock.split(/\r?\n/).find((line) => /shaderc|Shaderc|nshaderc_compile_into_spv/i.test(line));
        if (shadercFrame) e.nativeJavaBusinessFrame = shadercFrame.trim().replace(/^[jJvV]\s+(?:\d+\s+)?(?:c[12]\s+)?/, '');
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
        const jmTail = javaFrame[2].match(/\s([A-Za-z][\w.-]*)@([\w.+-]+)[ \t]*$/);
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
      e.hsHasJavaFrames = /^Java frames:/m.test(t) || /^j\s+[\w.$]+\(/m.test(t);
      if (e.javaFrame && /^j\s+[\w.$]+\(/m.test(t)) {
        const nativeScope = (t.match(/Native frames:[\s\S]*?(?=\n(?:VM Arguments|VM State|Internal exceptions|Event Hooks|Dynamic libraries|VM Options|Heap:|[A-Za-z ]+:[ \t]*$))/i) || [t])[0];
        const callFrames = Array.from(nativeScope.matchAll(/^j\s+((?:[\w$]+\.)+[\w$]+)\.([\w$<>]+)\(/gm)).map((m) => `${m[1]}.${m[2]}`);
        if (callFrames.length) e.jitCallStack = callFrames.slice(0, 8);
        const caller = callFrames.find((f) => !/^(?:java|javax|jdk|sun|org\.lwjgl|com\.mojang|net\.minecraft|org\.spongepowered|net\.fabricmc|org\.quiltmc|cpw|net\.minecraftforge|net\.neoforged)\./.test(f));
        if (caller) e.jitCallerClass = caller;
      }
      e.hsNativeOnlyBare = /Native frames:[^\n]*\n\s*C\s+0x[0-9a-f]+\s+\(no source info available\)\s*(?:\n|$)/i.test(t) && !e.hsHasJavaFrames;
      // 路径里可能含空格（如 /storage/.../versions/机械动力 航空学/hs_err_pid1.log），按行取最后一个 hs_err 路径
      const hf = t.match(/(?:\/|[A-Za-z]:\\)[^\n]*?hs_err_pid\d+\.log/) || t.match(/(?:\/|[A-Za-z]:\\)[^\s]*?hs_err_pid\d+\.log/);
      if (hf) e.hsErrPath = hf[0];
      const mx = t.match(/-Xmx(\d+)([MG])/i);
      if (mx) e.xmxMB = mx[2].toUpperCase() === "G" ? Number(mx[1]) * 1024 : Number(mx[1]);
      if (/Current thread[^\n]*C[12] CompilerThread|Current CompileTask:\s*\nC[12]:/i.test(t)) {
        e.jitCompiler = /Current thread[^\n]*C1 CompilerThread|Current CompileTask:\s*\nC1:/i.test(t) ? "C1" : "C2";
        const task = t.match(/Current CompileTask:\s*\n#?\s*C[12]:[^\n]*?([\w.$]+::[\w$<>]+)/i);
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
          for (const jf of nfBlk.matchAll(/^[ \t]*[jJ]\s+([a-z][\w$]*(?:\.[\w$]+){2,})\./gm)) {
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
          if (!/^[ \t]*[jJ]\s+/.test(line)) continue;
          const tail = line.match(/\s([a-z][\w.-]*)@([\w.+-]+)[ \t]*$/);
          if (!tail) continue;
          if (/^(?:java|jdk|sun|com\.mojang|net\.minecraft|org\.lwjgl|cpw\.mods|net\.minecraftforge)/.test(tail[1])) continue;
          const fm = line.match(/^[ \t]*[jJ]\s+([a-z][\w$]*(?:\.[\w$]+)+)\.([\w$<>]+)\(/);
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
    if (/Saving chunks for level|Saving level|保存世界/i.test(t)) e.watchdogSaving = true;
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
  if (/#\s*Internal Error \(/i.test(t) && /(?:fatal error|A fatal error has been detected|hs_err)/i.test(t)) {
    e.type = "native_crash";
    delete e.warningOnly;
    delete e.resourceDataWarning;
    delete e.suspectPage;
    const ie = t.match(/#\s*Internal Error \(([^)]+)\)[^\n]*\n?#?\s*(?:fatal error:\s*)?([^\n]*)/i);
    if (ie) e.internalError = `${ie[1]}${ie[2] ? `: ${ie[2].trim()}` : ""}`;
    if (/Current thread[^\n]*C1 CompilerThread|Current CompileTask:\s*\nC1:/i.test(t)) e.jitCompiler = "C1";
    else if (/Current thread[^\n]*C2 CompilerThread|Current CompileTask:\s*\nC2:/i.test(t)) e.jitCompiler = "C2";
    const task = t.match(/Current CompileTask:\s*\n#?\s*C[12]:[^\n]*?([\w.$]+::[\w$<>]+)/i);
    if (task) {
      e.compileTask = task[1];
      const cls = task[1].slice(0, task[1].indexOf("::"));
      if (/^(?:java|javax|jdk|sun|com\.sun|jdk\.internal)\b/.test(cls)) e.compileTaskScope = "jdk";
      else if (/^(?:net\.minecraft|com\.mojang)\b/.test(cls)) e.compileTaskScope = "vanilla";
      else if (/^(?:net\.fabricmc|net\.minecraftforge|net\.neoforged|cpw\.mods|org\.spongepowered)\b/.test(cls)) e.compileTaskScope = "loader";
      else if (cls.includes(".")) { e.compileTaskScope = "mod"; e.compileTaskClass = cls; }
      else e.compileTaskScope = "unknown";
    }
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
    const irisRow = t.match(/^[ \t]*([^\n|]+?)\s*\|\s*(iris)\s*\|\s*([^|\n]+?)\s*\|/im);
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
  if ((!e.type || (e.type === "bad_mod_file" && /Description:[^\n]*\n\s*java\.lang\.RuntimeException:\s*GL_FRAMEBUFFER_UNSUPPORTED/i.test(finalCrash)))
      && (/GL_FRAMEBUFFER_UNSUPPORTED/i.test(t) || glStatusBad)) {
    e.type = "gl_framebuffer";
    if (glStatusBad) {
      e.glStatus = glCheck[1];
      e.glRaw = glCheck[0].trim();
    }
    const ei = /GL_FRAMEBUFFER_UNSUPPORTED/i.test(t)
      ? t.search(/GL_FRAMEBUFFER_UNSUPPORTED/i)
      : t.search(/glCheckFramebufferStatus returned/i);
    const tail = t.slice(ei, ei + 8000);
    // 先找显式的 TRANSFORMER 包装，再退回扫描栈里第一个非原版调用者
    const tr = Array.from(tail.matchAll(/TRANSFORMER\/([\w-]+)@[^\n]*?\/([\w$]+(?:\.[\w$]+)+)\.([\w$<>]+)\(/g))
      .find((frame) => !/^(?:minecraft|forge|neoforge|fml|fmlloader)$/i.test(frame[1]));
    if (tr) {
      e.glMod = tr[1];
      e.glCaller = tr[2];
      e.glClass = tr[2].split(".").pop();
      e.glFrames = Array.from(tail.matchAll(/TRANSFORMER\/([\w-]+)@[^\n]*?\/([\w$]+(?:\.[\w$]+)+)\.([\w$<>]+)\(/g))
        .slice(0, 10)
        .map((frame) => `${frame[2]}.${frame[3]}`)
        .filter((frame, i, all) => all.indexOf(frame) === i);
    } else {
      const skipPkg = /^(?:java|javax|jdk|sun|net\.minecraft|com\.mojang|org\.lwjgl|it\.unimi|org\.spongepowered|net\.fabricmc|org\.quiltmc|com\.llamalad7|net\.neoforged|cpw\.|net\.minecraftforge)\./;
      const plainFrames = Array.from(tail.matchAll(/\n\s*at\s+(?:[\w-]+\/\/)?((?:[\w$]+\.)+[\w$]+)\.([\w$<>]+)\(([^\n]*)/g))
        .filter((s) => !skipPkg.test(s[1]));
      e.glFrames = plainFrames.slice(0, 10)
        .map((s) => `${s[1]}.${s[2]}`)
        .filter((frame, i, all) => all.indexOf(frame) === i);
      for (const s of plainFrames) {
        e.glCaller = s[1];
        e.glClass = s[1].split(".").pop();
        const jm = s[3].match(/~\[([^\]]+?\.jar)/) || s[3].match(/~\[([\w.-]+):[^\]]+\]/);
        const parts = s[1].split(".");
        if (jm) e.glMod = /\.jar$/i.test(jm[1]) ? modFromJar(jm[1].split(":")[0]).toLowerCase() : jm[1].split(":")[0].toLowerCase();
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
    const vanillaFrame = tail.match(/at\s+(com\.mojang\.blaze3d\.pipeline\.[\w$]+)\.[\w$<>]+\(/);
    if (!e.glMod && vanillaFrame) { e.glCaller = vanillaFrame[1]; e.glClass = vanillaFrame[1].split(".").pop(); }
  }

  // 4.12a2) 启动时建帧缓冲失败：GL_FRAMEBUFFER_INCOMPLETE_ATTACHMENT
  // 常见于移动端渲染器（MobileGlues / SFPEW / ANGLE）对 RGBA 附件格式支持不全，
  // 原版 MainTarget 初始化就抛 RuntimeException，游戏进不了主菜单
  // 从包名取模组 id：默认取第二段（org.mtr.core.* → mtr），
  // 但 com/io/github 这类前缀后面常跟作者名（xyz.phanta.tconevo.* → tconevo），这时继续往后找
  const pickModId = (parts) => {
    const skip = new Set(["com", "net", "org", "io", "dev", "me", "cn", "top", "xyz", "moe", "github", "gitlab", "evening", "mc", "libraries", "mcreator"]);
    const pkgSegs = parts.filter((p2, i) => i > 0 && i < parts.length - 1 && /^[a-z][a-z0-9_]*$/.test(p2) && !skip.has(p2));
    if (!pkgSegs.length) return parts[1];
    // org.mtr.core.* → mtr（第二段）
    // xyz.phanta.tconevo.* / io.github.xxx.* → 前缀段后紧跟的是作者名，模组 id 再往后一段
    const rootPrefix = new Set(["xyz", "moe", "github", "gitlab", "evening", "mc", "libraries"]);
    if (rootPrefix.has((parts[0] || "").toLowerCase()) && pkgSegs.length > 1) return pkgSegs[1];
    return pkgSegs[0];
  };
  if (!e.type && /GL_FRAMEBUFFER_INCOMPLETE_ATTACHMENT/i.test(t)) {
    e.type = "gl_framebuffer_attachment";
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
        if (!hasHsErr && !(e.internalError && e.jitCompiler)) e.type = "native_lib";
        e.jniSymbol = ji[1].trim().slice(0, 180);
        const symPkg = (ji[1].match(/((?:[\w$]+\.)+)[\w$]+_/) || [])[1] || "";
        const frames = [];
        for (const line of t.slice(ji.index).split("\n")) {
          if (frames.length && /^\[?\d/.test(line)) break;
          if (!/^[ \t]+at\s/.test(line)) continue;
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
  // 游戏启动后的辅助进程权限错误不是启动崩溃；最终报告若明确指向 .so，则原生库错误优先。
  if (!e.type || e.type === "fabric_entrypoint" || e.type === "ticking_entity"
    || (e.type === "access_disk" && /UnsatisfiedLinkError:[^\n]*\.(?:so|dll|dylib)/i.test(finalCrash))) {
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
      if (!(androidNdl && laterFatal && !(dyn[2] && /undefined symbol:/i.test(dyn[2])
        && /Failed to create mod instance[\s\S]{0,800}?NoClassDefFoundError:\s*Could not initialize class/i.test(t)))) {
        if (!hasHsErr && !(e.internalError && e.jitCompiler)) e.type = "native_lib";
        e.lib = dyn[1];
        e.libName = dyn[1].split(/[\\/]/).pop();
        e.libErrAt = typeof dyn.index === "number" ? dyn.index : 0;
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
        if (!hasHsErr && !(e.internalError && e.jitCompiler)) e.type = "native_lib";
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
        if (/dlopen failed:[\s\S]{0,200}?file size:\s*0\b/i.test(errCtx)) {
          e.libZeroSize = true;
          e.libSizeRaw = (errCtx.match(/file offset[^\n]*file size:\s*\d+[^\n]*/i) || [""])[0].trim();
          const cache = libPath.match(/^(.*\/cache\/[^/]+\/[^/]+\/)/i);
          if (cache) e.nativeCacheDir = cache[1];
        }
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
        // Android linker 的 ELF 架构错误：直接保留 EM_* 名称和数值，避免把任意架构问题都写成 x86_64。
        const elfArch = errCtx.match(/is for\s+(EM_[A-Z0-9_]+)\s*\((\d+)\)\s*instead of\s+(EM_[A-Z0-9_]+)\s*\((\d+)\)/i);
        if (elfArch) {
          e.archMismatch = true;
          e.haveArch = `${elfArch[1]} (${elfArch[2]})`;
          e.needArch = `${elfArch[3]} (${elfArch[4]})`;
          e.libArchRaw = elfArch[0];
        }
        const bitsArch = errCtx.match(/is\s+(32|64)-bit\s+instead of\s+(32|64)-bit[^\n]*(?:can't load\s+IA\s+32\s+\.so on a\s+(AARCH64)\s+platform)?/i);
        if (bitsArch) {
          e.libraryBitsMismatch = true;
          e.libraryBits = Number(bitsArch[1]);
          e.runtimeBits = Number(bitsArch[2]);
          const platform = bitsArch[3] || errCtx.match(/\b(AARCH64)\s+platform/i)?.[1];
          if (platform) e.runtimePlatform = platform.toUpperCase();
          e.libArchRaw = bitsArch[0].trim();
          const cacheDir = e.lib?.match(/^(.*\/cache\/[^/]+\/[^/]+\/)/i);
          if (cacheDir) e.nativeCacheDir = cacheDir[1];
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
      const after = t.slice(typeof e.libErrAt === "number" && e.libErrAt >= 0 ? e.libErrAt : Math.max(0, t.search(/UnsatisfiedLinkError/i)));
      // 只能由本次原生库错误自己的上下文证明命名空间限制；早期另一模组的
      // dlopen 命名空间 WARN 不能污染最终 libc/LWJGL 崩溃的证据。
      if (/not accessible for the namespace/i.test(after.slice(0, 5000))) e.dlopenNamespace = true;
      else delete e.dlopenNamespace;
      const tf = after.match(/at TRANSFORMER\/([\w-]+)@/);
      if (tf) e.libMod = tf[1];
      if (!e.libMod) {
        const known = new Set();
        for (const x of Array.from(t.matchAll(/^[ \t]*-\s+([\w-]+)\s+/gm))) known.add(x[1]);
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
      const nativeFrames = Array.from(after.slice(0, 5000).matchAll(/^[ \t]*at\s+(?:knot\/\/|app\/\/)?((?:[\w$]+\.)+[\w$<>]+)\([^\n]*/gm)).map((f) => f[1]);
      const nativeFrame = nativeFrames.find((f) => !/^(?:java|javax|jdk|sun|org\.lwjgl|net\.minecraft|net\.fabricmc|com\.mojang|cpw\.|mio\.)/i.test(f))
        || nativeFrames.find((f) => /^org\.lwjgl\.system\.Library\.loadSystem$/.test(f));
      if (nativeFrame) e.nativeCallerFrame = nativeFrame;
    }
  }

  // 5.3) 启动时通过 LibLoader / CoreMod 拉取依赖文件失败（Maven 仓库 404）
  if (!e.type) {
    const fm = t.match(/FileNotFoundException:\s*(https?:\/\/[^\s\n]+)/i);
    const downloadScope = fm ? t.slice(Math.max(0, fm.index - 5000), fm.index + 5000) : "";
    if (fm && /CoreModManager|LibLoader|Unable to launch|ExitTrappedException/i.test(downloadScope)) {
      e.type = "file_not_found";
      e.url = fm[1];
      e.downloadKind = "dependency";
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
  if (!e.type && /Failed to load required shader programs/i.test(t) && (!finalCrash || /Failed to load required shader programs/i.test(finalCrash))) {
    e.type = "required_shaders";
    const pipes = Array.from(t.matchAll(/minecraft:(?:pipeline|core|post|shaders?)\/[\w_]+/g)).map((m) => m[0]).filter(Boolean);
    e.pipelines = Array.from(new Set(pipes));
    const requiredLines = t.split(/\r?\n/);
    const requiredHeader = requiredLines.findIndex((line) => /Failed to load required shader programs/i.test(line));
    const requiredRows = [];
    for (let i = requiredHeader + 1; requiredHeader >= 0 && i < requiredLines.length; i++) {
      if (!/^[ \t]*(?:-\s*)?(?:minecraft:[\w/-]+|$)/.test(requiredLines[i])) break;
      requiredRows.push(requiredLines[i]);
    }
    const requiredBlock = requiredRows.join("\n");
    e.requiredPipelines = Array.from(new Set(Array.from(requiredBlock.matchAll(/minecraft:(?:pipeline|core|post|shaders?)\/[\w_-]+/g)).map((m) => m[0])));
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
      e.suspectPage = "runtimeexception";
    }
    // 渲染器 / GL 版本（日志原文里出现的，用于说明是哪个转译层出的问题）
    const gv = t.match(/Targeting OpenGL (\d+\.\d+)/i);
    if (gv) e.glTargetVersion = gv[1];
    // MobileGlues / SFPEW 自己打出来的图形设备信息与版本号，玩家换渲染器时要照着这些核对
    const gd = t.match(/Graphics Device:\s*([^|\n]+?)\s*\|\s*((?:OpenGL|Vulkan)[^\n]*?)[ \t]*$/m);
    if (gd) {
      e.gpuDevice = gd[1].trim();
      // “OpenGL ES 3.2 (SFPEW 26.11-dev)” 括号里是转译层版本，不是驱动版本，只留 GL 号
      e.glesVersion = gd[2].trim().replace(/\s*\([^)]*\)[ \t]*$/, "");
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
    const backendMessage = t.match(/Backend failure message:\s*([^\n]+)/i);
    const backendReason = t.match(/Backend failure reason:\s*([^\n]+)/i);
    const backendMissing = t.match(/Backend failure missing capabilities:\s*([^\n]+)/i);
    if (backendMessage) e.backendFailureMessage = backendMessage[1].trim();
    if (backendReason) e.backendFailureReason = backendReason[1].trim();
    if (backendMissing) e.backendMissingCapabilities = backendMissing[1].trim();
    const exitMatch = t.match(/OpenJDK exited with code\s*:\s*(-?\d+)/i);
    const statusMatch = t.match(/Process exited with status:\s*exit code:\s*(-?\d+)/i);
    const exitedNonZero = (exitMatch && Number(exitMatch[1]) !== 0)
      || (statusMatch && Number(statusMatch[1]) !== 0);
    const hasLinkError = /Error encountered when linking program containing/i.test(t);
    const mobileGlues = /(?:Renderer:\s*MobileGlues|POJAV_RENDERER=opengles3_mobileglues)/i.test(t);
    if ((compileCnt > 0 && hasBackendFail && exitedNonZero && mobileGlues)
        || (/Minecraft Crash Report/i.test(t) && hasLinkError)) {
      const directRequiredRuntime = /Description:[^\n]*\n\s*(?:java\.lang\.)?RuntimeException:\s*Failed to load required shader programs/i.test(finalCrash);
      if (!directRequiredRuntime || !/Device missing capabilities|vulkan_missing_extension/i.test(t)) e.suspectPage = "shader-compile-failed";
    }
  }

  // 5.5) Vulkan 缺少必需特性（可能在启动时记录，最后在渲染帧提交时崩）
  if (!e.type) {
    const vm = t.match(/Device \[([^\]]+)\] does not support required (?:features|extensions)/i);
    if (vm || /Device missing capabilities|vulkan_missing_extension/i.test(t)) {
      e.type = "vulkan_missing";
      if (vm) e.gpu = vm[1];
      const miss = t.match(/(?:missing|missing capabilities):\s*\[([^\]]+)\]/i);
      if (miss) e.missing = miss[1].replace(/\s+/g, " ").trim();
      const bf = t.match(/Backend failure (?:message|reason):\s*([^\n]+)/i);
      if (bf) e.backend = bf[1].trim();
    }
  }

  // 后端创建失败若明确缺少 Vulkan 能力，应保留具体能力诊断，不能仅归为泛化 BackendCreation/GLFW。
  if (["window_context_failed", "graphics_backend"].includes(e.type)
      && /Device missing capabilities|vulkan_missing_extension/i.test(t)) {
    e.type = "vulkan_missing";
    const miss = t.match(/missing:\s*\[([^\]]+)\]/i);
    if (miss) e.missing = miss[1].replace(/\s+/g, " ").trim();
    delete e.suspectPage; delete e.priority;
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
  const launchedOk = /Created:\s*\d+x\d+.*atlas|Sound engine started|Time from main menu to in-game|Total time to load game|Loaded \d+ advancements/i.test(t);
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
  if (!e.type && !(quitNormally && !launchedOk && (ranLongEnough || quitCode === "143" || quitCode === "130")) && !/Mod ID/i.test(t) &&
      !/---- Minecraft Crash Report|ReportedException|A fatal error has been detected|Game crashed|Could not execute entrypoint|broken implementation of/i.test(t)) {
    const strongAuth =
      /NotAuthorizedException|HttpAuthenticationException|\bAuthenticationException\b|401\s*Unauthorized|Unauthorized\s*\(?401\)?|HTTP[^\n]{0,30}\b401\b|response\s*code\s*[:=]?\s*401\b|status(?:\s*code)?\s*[=:]?\s*401\b/i.test(t)
      || /Realms?ServiceException[^\n]{0,180}\b401\b/i.test(t);
    const authContext =
      /(?:auth(?:entication|orization)?|login|log\s*in|token|session(?:server)?|yggdrasil|mojang|minecraftservices|api\.mojang|littleskin|realms)[^\n]{0,60}\b401\b|\b401\b[^\n]{0,60}(?:auth|login|token|session|realm|unauthorized)/i.test(t);
    if (strongAuth || authContext) {
      e.type = "auth_401";
      if (launchedOk) {
        e.warningOnly = true;
        e.auth401Warning = true;
      }
      const ae = t.match(/\b(?:InvalidCredentialsException|NotAuthorizedException|Realms\w*Exception|AuthenticationException)\b/);
      if (ae) e.authError = ae[0];
      const ap = t.match(/ErrorResponse\[path=([^,\]]+)/i) || t.match(/\bpath=(\/[\w/.-]+)/i);
      if (ap) e.authPath = ap[1];
      if (/Failed to parse into SignedJWT/i.test(t)) e.signedJwt = true;
    } else if (/AuthenticationUnavailableException|Services are unavailable|Minecraft Services Discovery/i.test(t)) {
      e.type = "auth_unavailable";
      e.authError = (t.match(/\bAuthenticationUnavailableException\b/) || [])[0] || "Services are unavailable";
      e.authService = (t.match(/https:\/\/discovery\.minecraftservices\.com[^\s]*/i) || [])[0] || "";
    }
  }

  // Apotheosis 的战利品规则执行失败是独立内容错误，不能被更早的配方越界抢占方案。
  if (!e.type && /Failed to execute LootRule\s+([^\r\n]+)/i.test(t)) {
    e.type = 'loot_rule';
    e.lootRuleRaw = (t.match(/Failed to execute LootRule\s+([^\r\n]+)/i) || [''])[0].trim();
    e.lootRule = e.lootRuleRaw.replace(/^Failed to execute LootRule\s+/i, '').replace(/!$/, '');
    e.modId = 'apotheosis'; e.modName = 'apotheosis';
    e.suspectPage = 'runtimeexception';
  }

  // Realms 后台认证解析失败不一定带 401；保留为认证警告，不能伪称返回了 401。
  if (!e.type && !finalCrash && !/A fatal error has been detected|Game crashed|Preparing crash report/i.test(t)
      && /Realms[^\n]*Could not authorize|Could not authorize you against Realms/i.test(t)
      && /Failed to parse into SignedJWT/i.test(t)) {
    e.type = "auth_warning";
    e.authError = "Realms SignedJWT 解析失败";
    e.signedJwt = true;
    e.warningOnly = true;
    e.suspectPage = "auth-general";
  }

  const loaderGuiFailure = t.match(/FabricGuiEntry\.displayError[\s\S]{0,80}?\b(Incompatible mods!\s*(?:null)?)/i);
  if (loaderGuiFailure) e.loaderGuiError = loaderGuiFailure[1].trim();

  // Sodium 在 PojavLauncher 环境下主动拒绝启动是兼容检查，不是入口类缺失。
  if (!e.type && /PojavLauncher/i.test(t) && /Sodium[^\n]{0,300}(?:RuntimeException|configuration|compatib)|RuntimeException:[^\n]{0,300}PojavLauncher/i.test(t)) {
    e.type = "runtimeexception";
    e.suspectPage = "sodium-config-broken";
  }

  // 6.5) 启动参数损坏：主类名变成一个奇怪的值
  const manifestFailure = t.match(/no main manifest attribute,?\s*in\s+([^\r\n]+)/i);
  if (manifestFailure) {
    const jarPath = manifestFailure[1].trim();
    e.type = "bad_main_class";
    e.mainManifestJar = true;
    e.mainJarName = jarPath.split(/[\\/]/).pop().trim();
    e.mainClass = "";
    e.suspectPage = "launcher-invalid-executable-jar";
  }
  const corruptTarget = t.match(/Error:\s*Invalid or corrupt jarfile\s+([^\r\n]+)/i);
  if (corruptTarget && /Jar Executor argument:\s*-jar/i.test(t)) {
    e.type = "zip_corrupt";
    e.corruptJarName = corruptTarget[1].trim().split(/[\\/]/).pop();
    delete e.suspectPage;
    delete e.priority;
  }
  if (!e.type) {
    const mc = t.match(/Error: Could not find or load main class\s+(\S+)/i)
      || t.match(/(?:找不到或无法加载主类|找不到主类)\s+([\w.$]+)/i);
    if (mc) {
      e.type = "bad_main_class";
      e.mainClass = mc[1];
      if (/^mio\.Wrapper$/.test(e.mainClass) && /MioLaunchWrapper\.jar/i.test(t)) {
        e.type = "launcher_wrapper";
        e.suspectPage = "launcher-launch-failed";
      } else if (/^\d+$/.test(mc[1])) e.suspectPage = new RegExp(`Minecraft argument:[ \t]*${mc[1]}[ \t]*$`, "m").test(t) ? "launcher-game-not-found" : "jvm-option-invalid";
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

  // 7) 方法/字段缺失：同一日志可能先打印旧的/损坏的副本，最终崩溃报告里的最后一次才可靠。
  if ((!e.type || finalLinkage)
      && !/NoSuchMethodException:\s*[\w.$]+\.<init>\(/i.test(finalCrash)) {
    if (finalLinkage) {
      // 早期配置/权限规则留下的页面只是旧主题，不能和最终链接错误混在一起。
      delete e.suspectPage;
      delete e.priority;
    }
    // crash report 尾部的 “Suspicious classes: ... NoSuchFieldException” 是汇总字段，
    // 不是本次直接异常；不能让它抢走真正缺类/其它崩溃的归属。
    const linkageScope = (scope) => String(scope || "").replace(/^[^\n]*Suspicious classes:[^\n]*$/gim, "");
    const linkScope = finalCrash && /NoSuch(?:Method|Field)(?:Error|Exception):/i.test(finalCrash) ? linkageScope(finalCrash) : linkageScope(t);
    const linkMatches = Array.from(linkScope.matchAll(/NoSuch(?:Method|Field)(?:Error|Exception):\s*([^\n]+)/gi));
    m = linkMatches[linkMatches.length - 1];
    if (m) {
      e.type = "linkage";
      e.linkKind = m[0].split(":")[0].trim();
      e.member = m[1].replace(/^'|'$/g, "").trim().slice(0, 500);
      if (!e.suspectPage) {
        e.suspectPage = /NoSuchMethod/.test(e.linkKind) ? "nosuchmethoderror" : "nosuchfieldexception";
      }
      const mix = linkScope.match(/pl:mixin:APP:([\w.-]+?)\.mixins?\.[\w.-]*\.json:([\w.$]+)/);
      if (mix) {
        e.mixinConfig = mix[1];
        e.mixinClass = mix[2];
      }
      const host = linkScope.match(/(?:NoSuchFieldError|NoSuchMethodError)[^\n]*\n\s*at\s+[^\n]*?~\[([^\]%]+?\.jar)/);
      if (host) e.hostMod = modFromJar(host[1]);
      if (!e.hostMod) {
        const linkErrorAt = linkScope.indexOf(m[0]);
        const transformerFrames = Array.from(linkScope.slice(linkErrorAt).matchAll(/^[ \t]*at\s+TRANSFORMER\/([\w.-]+)@([^\s/]+)/gm));
        const th = transformerFrames.find((row) => !/^(?:minecraft|forge|neoforge|fml|fmlloader|modlauncher|securejarhandler|bootstraplauncher)$/i.test(row[1]))
          || transformerFrames[0];
        if (th) {
          e.hostMod = th[1];
          e.hostVer = th[2];
          const libOwner = String(e.member || "").match(/^[\w$]+\.([\w$]+)\.lib\./i)?.[1] || "";
          const libraryStem = libOwner.replace(/^mr[_-]/i, "");
          const libraryJar = libraryStem ? (t.match(new RegExp(`Loading mod:\\s*([^\\n]*${libraryStem}[_-]?lib[^\\n]*\\.jar)`, "i")) || [])[1] : "";
          if (libraryJar) e.hostLibraryJar = libraryJar.trim();
        }
      }
      const hf = linkScope.match(/NoSuch(?:Method|Field)(?:Error|Exception)[^\n]*\n(?:[^\n]*\n){0,3}?[^\n]*?at\s+(?:TRANSFORMER\/[\w.@+-]+\/)?((?!(?:java|javax|jdk|sun|net\.minecraft|net\.minecraftforge|net\.neoforged|cpw)\.)[\w.$]+)\.(?:lambda\$[\w$]+|<clinit>|[\w$]+)\(/);
      if (hf) e.hostClass = hf[1];
      // 加载器链接错误的成员所有者就是目标类，不能把 Guava 等中间调用帧当成 Forge 本体。
      if (/^(?:forge|neoforge)$/i.test(e.hostMod || "")) {
        const memberOwner = (e.member || "").match(/^([\w.$]+)\.[\w$<>]+\(/);
        if (memberOwner) e.hostClass = memberOwner[1];
        const loaderJar = (e.linkHostJar || "").match(/^(?:forge|neoforge)[-_](\d[\w.+-]*)/i);
        if (loaderJar) e.hostVer = loaderJar[1];
      }
      // 最终崩溃报告的调用方栈帧可直接给出 jar；URL 编码和显示名前缀要还原。
      const callerJar = linkScope.slice(m.index).match(/~\s*\[([^\]\s]*\.jar)/i);
      if (callerJar && /^(?:forge|neoforge)$/i.test(e.hostMod || "")) {
        e.linkHostJar = readableJarName(callerJar[1]);
        const memberOwner = (e.member || "").match(/^([\w.$]+)\.[\w$<>]+\(/);
        if (memberOwner) e.hostClass = memberOwner[1];
        const loaderJar = e.linkHostJar.match(/^(?:forge|neoforge)[-_](\d[\w.+-]*)/i);
        if (loaderJar) e.hostVer = loaderJar[1].replace(/[-_]universal\.jar$/i, "");
      }
      if (callerJar) {
        e.linkHostJar = readableJarName(callerJar[1]);
        const cm = e.linkHostJar.match(/^(.+?)[-_](\d[\w.+-]*)(?:[-_].*)?$/);
        if (cm && !e.hostMod) {
          e.hostMod = cm[1];
          e.hostVer = cm[2];
        }
      }
      // 按包段在日志里找调用方 / 目标类的模组 jar（Forge 1.12 的栈帧不带 jar 名，只能查模组列表）
      const jarForSeg = (cls) => {
        if (!cls) return "";
        const segs = String(cls).split(".").filter((x) => x.length >= 3 && !/^(?:net|com|org|io|java|javax|mods|client|common|server|api|core|util|impl|render|model|item|block|main|event|handler)$/i.test(x));
        // 模组列表行：[状态 | modid | 版本 | jar 名 | ...]，jar 名常与 modid 不同（hbmspace → NTM-Space-...jar）
        const rows = Array.from(t.matchAll(/^[^\n]*?\|\s*[\w-]+\s*\|\s*([\w.-]+)\s*\|[^\n|]*\|\s*([^\n|]+\.jar)\s*\|/gim))
          .map((x) => ({ id: x[1].toLowerCase(), jar: x[2].trim().split(/[\\/]/).pop() }));
        const foundJars = Array.from(t.matchAll(/Found mod file\s+"?([^"\n]*?\.jar)"?/gi)).map((x) => readableJarName(x[1]));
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
      if (!e.linkHostJar) e.linkHostJar = jarForSeg(e.hostClass);
      // 目标成员所属类：NoSuchMethodError 的签名是 owner.method(descriptor)
      const own = e.member && e.member.match(/^([\w.$]+)\.[\w$<>]+(?:\()/);
      e.linkTargetJar = own ? jarForSeg(own[1]) : "";
    }
  }

  // 7b) AbstractMethodError（抽象方法未实现）：模组按旧 API 编译，编译时的方法在当前版本里是 abstract
  //     典型：compat 类 DummyVertexConsumerSodium.sodium$push(...) is abstract（PhysicsMod ↔ Sodium）
  //     与 Mixin 插件未实现 IMixinConfigPlugin 的情况区分开（那条在 8.9 单独处理）
  // 多因日志优先解析最终崩溃报告里的 AbstractMethodError，不能拿早期兼容入口警告替代最终原因。
  // 最终报告里的业务方法调用不能被后面的 IMixinConfig 类名误判成 Mixin 插件自身未实现接口。
  const amScope = /AbstractMethodError/i.test(finalCrash) ? finalCrash : t;
  const amIsPlugin = !/AbstractMethodError/i.test(finalCrash)
    && /AbstractMethodError[\s\S]{0,600}?(?:IMixinConfigPlugin|IMixinPlugin|IMixinConfig)/i.test(amScope);
  if ((!e.type || (e.type === "suspected_mod" && /AbstractMethodError/i.test(finalCrash)))
    && /AbstractMethodError/i.test(amScope) && !amIsPlugin) {
    const amLine = amScope.match(/AbstractMethodError:\s*([^\r\n]+)/i);
    // 新格式在引号内只写“返回类型 方法名(参数)”，接口全名单独跟在 of interface 后。
    const resolvedMethod = amLine && amLine[0].match(/resolved method\s+'[^']*?([\w$<>]+)\(([^)]*)\)'/i);
    const resolvedOwner = amLine && amLine[0].match(/of interface\s+([\w.$]+)/i);
    const am = amLine && (
      amLine[0].match(/AbstractMethodError:\s*(?:Method\s+)?([\w./$]+)\.([\w$<>]+)\(([^)]*)\)[^\n]*?is abstract/i)
      || amLine[0].match(/AbstractMethodError:[^\n]*?([\w./$]+)\.([\w$<>]+)\(/i)
      || (resolvedMethod ? [resolvedMethod[0], (resolvedOwner && resolvedOwner[1].replace(/\.$/, "")) || "", resolvedMethod[1], resolvedMethod[2]] : null)
    );
    if (am) {
      e.type = "linkage";
      e.linkKind = "AbstractMethodError";
      e.absOwner = am[1].replace(/\//g, ".");
      e.absMethod = am[2];
      e.absDesc = (am[3] || "").trim();
      e.member = `${e.absOwner}.${e.absMethod}(${e.absDesc})`;
      e.absRaw = amLine[0].trim().slice(0, 360);
      const receiver = amLine[0].match(/Receiver (?:class|type)\s+([\w.$]+)/i);
      const iface = amLine[0].match(/of interface\s+([\w.$]+)/i);
      if (receiver) e.absReceiver = receiver[1];
      if (iface) e.absIface = iface[1].replace(/\.$/, "");
      // 被调用的抽象方法属于谁：方法名里常见 "<modid>$push" 这样的扩展点前缀；
      // 用当前实例加载的模组列表来验证，不写死具体模组名
      {
        const loadedMods = Array.from(amScope.matchAll(/^[ \t]*-\s*([\w.-]+)\s+([\w.+§-]+)[ \t]*$/gm)).map((x) => x[1].toLowerCase());
        const prefix = (e.absMethod.match(/^([a-z][\w]*)\$/) || [])[1];
        const ownerHit = loadedMods.find((m) => new RegExp(`(?:^|[./$])${m.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?:$|[./$])`, "i").test(e.absOwner))
          || (prefix && loadedMods.includes(prefix.toLowerCase()) ? prefix.toLowerCase() : "");
        e.absImpliedDep = ownerHit || "";
      }
      // 调用栈第一帧（抛出点）所属模组：compat 类一般在发起方模组里
      const frame = amScope.match(/AbstractMethodError[^\n]*\n\s*at\s+(?:knot\/\/|TRANSFORMER\/[\w.@+-]+\/)?([\w.$]+)\./);
      if (frame) {
        e.absCallerClass = frame[1];
        e.hostClass = frame[1];
        const jarRows = Array.from(amScope.matchAll(/^[ \t]*-\s*([\w.-]+)\s+([\w.+§-]+)[ \t]*$/gm))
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
        const mixinTags = Array.from(amScope.matchAll(/handler\$\w+\$([\w.-]+?)\$/g)).map((x) => x[1].toLowerCase());
        const jarRows = Array.from(amScope.matchAll(/^[ \t]*-\s*([\w.-]+)\s+([\w.+§-]+)[ \t]*$/gm))
          .map((x) => ({ id: x[1].toLowerCase(), ver: x[2] }));
        const hit = jarRows.find((r) => mixinTags.includes(r.id));
        if (hit) {
          e.hostMod = hit.id;
          e.hostVer = hit.ver;
        }
      }
      if (!e.hostMod && e.absCallerClass && !/^(?:net\.minecraft|java\.|javax\.|jdk\.|sun\.|net\.fabricmc|net\.minecraftforge|net\.neoforged|cpw\.)/i.test(e.absCallerClass)) {
        const seg = e.absCallerClass.split(".").find((p) => !/^(?:net|com|org|io|java|javax|mods|client|common|server|api|core|util|impl|render|model|item|block|main|event|handler|compat|mixins?|mixin)$/i.test(p));
        if (seg) e.hostMod = seg;
      }
      const frameMods = Array.from(amScope.matchAll(/(?:from mod\s+|TRANSFORMER\/)([\w.-]+)/g)).map((x) => x[1])
        .filter((id) => !/^(?:minecraft|forge|neoforge|fmlcore|java|client|server)$/i.test(id));
      e.absAffectedMods = Array.from(new Set(frameMods)).slice(0, 6);
      e.absWorldgen = /Aquifer|FluidPicker|NoiseBasedChunkGenerator|ChunkGenerator|worldgen/i.test(amLine[0]);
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
      const frame = after.match(/^[ \t]*at\s+([\w.$]+)\.([\w$<>]+)\(([\w$]*\.java:\d+)\)/m);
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
      if (/NoSuchMethodError/i.test(e.initCauseKind || "")) {
        e.suspectPage = "nosuchmethoderror";
      } else if (/NoSuchFieldError/i.test(e.initCauseKind || "")) {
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
      e.gpuHelpUrl = (t.match(/https:\/\/link\.caffeinemc\.net\/help\/sodium\/graphics-driver\/[^\s]+/i) || [])[1] || "";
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
    const primaryOomThreads = Array.from(t.matchAll(/Exception in thread "([^"]+)"[^\n]*OutOfMemoryError/g)).map((m) => m[1]);
    const oomThreads = primaryOomThreads.length
      ? primaryOomThreads
      : Array.from(t.matchAll(/OutOfMemoryError thrown from the UncaughtExceptionHandler in thread "([^"]+)"/g)).map((m) => m[1]);
    if (oomThreads.length) e.oomThreads = Array.from(new Set(oomThreads));
    if (e.oomThreads && e.oomThreads.some((x) => /ResourceReload|Worker|IO-Worker/i.test(x))) e.oomDuring = e.oomDuring || "资源重载 / 后台工作线程";
    const mx = t.match(/-Xmx(\d+)([MG])/i);
    if (mx) e.xmxMB = mx[2].toUpperCase() === "G" ? Number(mx[1]) * 1024 : Number(mx[1]);
    const up = t.match(/Memory:[^\n]*?up to\s+(\d+)\s*bytes/i);
    if (up && !e.xmxMB) e.xmxMB = Math.round(Number(up[1]) / 1048576);
    if (/Android SDK|FCL Version Code|^[ \t]*Device:\s*\S+/im.test(t)) e.mobile = true;
    // OOM 发生时卡在哪个类里（模型加载 / 贴图 / 渲染），以及之前有多少方块模型缺模型警告
    // FCL 会给后台线程的每一行加日志前缀；先还原原始堆栈再识别真实调用方。
    const oomText = t.replace(/^\[[^\n]*?\[java\.lang\.ThreadGroup:uncaughtException:\d+\]:\s*/gm, "");
    const oomStack = Array.from(oomText.matchAll(/OutOfMemoryError[^\n]*\n((?:[^\n]*(?:\n|$)){1,15})/g)).pop();
    if (oomStack) {
      const frames = Array.from(oomStack[1].matchAll(/\bat\s+(?:[^\s/]+\/)*([a-zA-Z_$][\w$]*(?:\.[a-zA-Z_$][\w$]*)+)\.[\w$<>]+\(/g)).map((m) => m[1]);
      const isJdk = (f) => /^(?:java|javax|jdk|sun|com\.sun)\./.test(f);
      const isLoader = (f) => /^(?:cpw\.|net\.minecraftforge\.|net\.neoforged\.|net\.fabricmc\.|org\.quiltmc\.|org\.spongepowered\.|com\.mojang\.|org\.lwjgl\.)/.test(f);
      const nonJdk = Array.from(new Set(frames.filter((f) => !isJdk(f))));
      e.oomAtClass = nonJdk.find((f) => /^net\.minecraft\./.test(f))
        || nonJdk.find((f) => !isLoader(f))
        || nonJdk.find((f) => !/^cpw\./.test(f))
        || "";
      const caller = nonJdk.find((f) => !isLoader(f));
      if (caller && oomThreads.length <= 1) {
        e.oomCaller = caller;
        // 同一个真实调用类可能在后面的完整 crash report 中才带 jar / TRANSFORMER 标记。
        const escaped = caller.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        const callerLine = Array.from(t.matchAll(new RegExp(`[^\\n]*${escaped}\\.\\w+[^\\n]*`, "g")))
          .find((m) => /TRANSFORMER\/|\.jar(?:!|%23)/i.test(m[0]));
        const oomMod = callerLine && (callerLine[0].match(/TRANSFORMER\/([\w.-]+)@[\w.+~-]+\//) || callerLine[0].match(/\[([\w.+-]+)\.jar(?:!|%23)/i));
        if (oomMod && !/^(?:minecraft|forge|neoforge|fml|fmlloader)$/i.test(oomMod[1])) {
          e.oomMod = /\.jar(?:!|%23)/i.test(oomMod[0]) ? modFromJar(`${oomMod[1]}.jar`) : oomMod[1];
        }
      }
      const oomMod = (oomStack[1].match(/TRANSFORMER\/([\w.-]+)@[\w.+~-]+\//) || [])[1];
      if (oomMod && !/^(?:minecraft|forge|neoforge|fml|fmlloader)$/i.test(oomMod)) e.oomMod = oomMod;
      e.oomUnresolved = !/Minecraft Crash Report|has crashed!|Unreported exception thrown|Reported exception thrown|A fatal error has been detected|hs_err_pid/i.test(t)
        && !/(?:OpenJDK|Process|Java|游戏进程)[^\n]*(?:exited|Exit code|退出码)|exited with (?:code|status)\s*:?\s*[1-9]\d*/i.test(t)
        && /ThreadGroup:uncaughtException/i.test(t);
      if (/Failed to resize buffer/i.test(e.oomLine || "") && !/Java heap space|GC overhead/i.test(e.oomLine)) e.suspectPage = "out-of-memory-native";
    }
    if (/com\.tungsten\.fclcore\.[\w.$]*(?:FileUtils\.readText|ControllerManagePage\.importController)/i.test(t)) {
      e.launcherConfigOom = true;
      e.launcherConfigClass = "com.tungsten.fclcore.util.io.FileUtils.readText";
      e.oomAtClass = e.launcherConfigClass;
      delete e.oomCaller; delete e.oomMod; delete e.suspectPage;
    }
    const bsWarn = t.match(/Exception loading blockstate definition/g);
    const condensedStats = t.match(/^__FCL_CONDENSE_STATS__\s*(\{[^\n]+\})/m);
    if (condensedStats) {
      try {
        const stats = JSON.parse(condensedStats[1]);
        const count = stats.blockstateWarnCount;
        const missingModelCount = stats.blockstateMissingModelWarnCount;
        if (Number.isInteger(count) && count >= 0) e.blockstateWarnCount = count;
        if (Number.isInteger(missingModelCount) && missingModelCount >= 0) e.blockstateMissingModelWarnCount = missingModelCount;
      } catch { /* 统计标记损坏时退回可见样本数 */ }
    } else if (bsWarn) {
      e.blockstateWarnCount = bsWarn.length;
      e.blockstateMissingModelWarnCount = (t.match(/^[^\n]*Exception loading blockstate definition[^\n]*missing model[^\n]*$/gim) || []).length;
    }
    const firstBs = t.match(/Exception loading blockstate definition:\s*'([^']+)'/);
    if (firstBs) e.blockstateWarnExample = firstBs[1];
    const initOom = t.match(/Failed to create mod instance\.\s*ModID:\s*([\w.-]+)/i)
      || t.match(/Caught exception from\s+.+?\s*\(([\w.-]+)\)/i);
    const initOomScope = initOom ? t.slice(Math.max(0, initOom.index - 5000), initOom.index + 5000) : "";
    if (initOom && /OutOfMemoryError/i.test(initOomScope)
        && /Failed to create mod instance|Caught exception from|Failed to complete lifecycle event|severe problem during mod loading/i.test(t)) e.oomInitMod = initOom[1];
    const nativeBufferStack = (/MemoryUtil\.(?:nmemReallocChecked|memRealloc)/.test(oomStack?.[1] || "")
      || (/Failed to resize buffer/.test(oomStack?.[1] || "") && !e.oomMod))
      && !/Java heap space|GC overhead/i.test(e.oomLine || "");
    if (!e.type || ["linkage", "oom", "native_oom", "mobile_libc_jna", "config_parse", "invalid_rl", "model_parse"].includes(e.type)
        || (e.type === "mod_init_crash" && e.oomInitMod)) {
      const prevType = e.type;
      e.type = nativeBufferStack ? "native_oom" : "oom";
      e.oomNativeBuffer = nativeBufferStack;
      if (nativeBufferStack) e.nativeAllocRaw = e.oomLine || "OutOfMemoryError";
      if (prevType === "config_parse") {
        delete e.suspectPage;
        delete e.configFile; delete e.configMod; delete e.configKind; delete e.configError; delete e.configPath; delete e.configType;
      }
    }
    // 后续初始化/崩溃报告包装可能重新缩窄类型；最终调用栈已证明的缓冲区扩容路径不能退回普通 OOM。
    if (nativeBufferStack) {
      e.type = "native_oom"; e.oomNativeBuffer = true; e.nativeAllocRaw = e.oomLine || "OutOfMemoryError";
      delete e.priority; delete e.suspectPage;
    }
  }
  // 8b) hs_err 里的原生内存 OOM（“insufficient memory for the Java Runtime Environment” /
  // “Native memory allocation (mmap) failed to map N bytes for G1 virtual space”）。
  // 有些日志只给头部这段，没有 SIGSEGV 也没有 Problematic frame，必须在这里兜住。
  if (!e.type || ["missing_class", "class_init", "linkage", "mobile_libc_jna", "config_parse", "native_oom"].includes(e.type)) {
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
      const nativeAllocation = t.match(/Native memory allocation \((mmap|malloc)\) failed to (?:map|allocate)\s+(\d+)\s*bytes[^\n]*/i);
      if (nativeAllocation) {
        e.nativeAllocKind = nativeAllocation[1].toLowerCase();
        e.nativeAllocRaw = nativeAllocation[0].trim();
      }
      const sys = t.match(/system-wide physical (\d+)M \((\d+)M free\)/i);
      if (sys) {
        e.totalMB = Number(sys[1]);
        e.freeMB = Number(sys[2]);
      }
      const mx = t.match(/-Xmx(\d+)([MG])/i);
      if (mx) e.xmxMB = mx[2].toUpperCase() === "G" ? Number(mx[1]) * 1024 : Number(mx[1]);
      const vms = t.match(/Native memory allocation \((?:mmap|malloc)\) failed to (?:map|allocate) [^\n]*?for\s+([A-Za-z][\w ]{0,40})/i);
      if (vms) e.oomPurpose = vms[1].trim();
      const allocDetail = t.match(/Error detail:\s*([^\n]+)/i);
      if (allocDetail) e.oomPurpose = allocDetail[1].trim();
      // 机器总内存太少时（例如 7G 机器设 -Xmx8000M），单靠“降 Xmx”不够，要明确说降多少
      if (e.totalMB && e.xmxMB && e.xmxMB > e.totalMB * 0.6) e.oomOverAlloc = true;
    }
  }

  // Mixin 在映射前给 @Shadow 标注 remappable，属于该模组的 Mixin 配置错误；
  // 不能被前面大量非致命的 “target ... was not found” 警告抢走归属。
  if (/Found a remappable @Shadow annotation on\s+([\w$]+)/i.test(t)) {
    const rm = t.match(/([\w.$-]+\.json):([\w.$]+)\s+from mod\s+([\w.-]+?)(?=\s|->|@|\[|:|]|$):\s*Found a remappable @Shadow annotation on\s+([\w$]+)/i);
    e.type = "mixin_remappable_shadow";
    delete e.suspectPage;
    delete e.priority;
    if (rm) {
      e.mixinConfig = rm[1];
      e.mixinName = rm[2];
      e.modId = rm[3];
      e.remappableShadow = rm[4];
    } else {
      const method = t.match(/Found a remappable @Shadow annotation on\s+([\w$]+)/i);
      if (method) e.remappableShadow = method[1];
    }
    e.mixinException = "InvalidMixinException";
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
  if ((!e.type || ["mixin", "mixin_class_missing"].includes(e.type)) && /The specified mixin '[\w.$]+' was not found/i.test(t)) {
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

  // GeckoLib 模型资源版本不支持是最终加载失败；早期声音库警告不是根因。
  const geometryScope = finalCrash || t;
  const geometryUnsupported = geometryScope.match(/GeckoLibException:\s*([^\n]+): Error loading model file/i);
  const geometryVersion = geometryScope.match(/Unsupported geometry json version\. Supported versions:\s*([^\n]+)/i);
  if (geometryUnsupported && geometryVersion) {
    e.type = "model_version_unsupported";
    e.modelFile = geometryUnsupported[1].trim();
    e.modelSupportedVersion = geometryVersion[1].trim();
    const suspect = geometryScope.match(/Suspected Mods?:\s*\n\s*([^\n]+?)\s*\(([\w.-]+)\), Version:\s*([^\n]+)/);
    if (suspect) {
      e.modName = suspect[1].trim();
      e.modId = suspect[2].trim();
      e.modVersion = suspect[3].trim();
    }
    e.suspectPage = "illegalargumentexception";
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
        const nm = line.match(/^[ \t]*([^\n]+?)\s*\(([\w.-]+)\), Version:\s*([^\n]*)/);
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
        const causeRe = /^[ \t]*Caused by:\s*(?:[a-z][\w$]*\.)*([A-Z][\w$]*(?:Exception|Error|Throwable))(?::\s*([^\n]*))?/gm;
        let cm;
        let rootCause = null;
        while ((cm = causeRe.exec(causeSeg)) !== null) {
          if (cm[1] !== e.exceptionType) {
            rootCause = {
              type: cm[1],
              msg: (cm[2] || "").trim().slice(0, 120),
              line: cm[0].replace(/^[ \t]*Caused by:\s*/, "").trim().slice(0, 160),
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
        const culprit = smModsReal.find((x) => x.id === e.frameMod) || smModsReal[smModsReal.length - 1];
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
      // RenderTargets 已销毁：直接抛错的是光影目标实现，调用它的是 Voxy 渲染管线；
      // 更外层的 Embeddium 只是被注入了兼容入口，不能仅凭栈位置把它当故障发起者。
      if (e.type === "suspected_mod" && /Tried to use destroyed RenderTargets/i.test(t)) {
        const target = smModsReal.find((x) => /RenderTargets\.getOrCreate/.test(x.cls || ""));
        const caller = smModsReal.find((x) => /IrisVoxyRenderPipeline/.test(x.cls || ""));
        if (target && caller) {
          e.frameMod = caller.id;
          e.frameModClass = caller.cls;
          e.frameModCallee = target.id;
          e.frameModCalleeClass = target.cls;
          e.renderTargetLifecycle = true;
        }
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
    const mx = t.match(/Mixin apply(?: for mod (\S+))? failed\s+([\w.$/-]+?\.json):([\w.$]+)/i);
    if (mx) {
      e.mixinConfig = mx[2];
      e.mixinName = mx[3];
      e.modId = (mx[1] || (mx[2].startsWith("modernfix-") ? "modernfix" : mx[2].replace(/\.json$/, "").split(".")[0])).trim();
    }
    if ((!e.modId || !e.mixinName) && failIdx >= 0) {
      const head = t.slice(0, failIdx);
      const mix = Array.from(head.matchAll(/Mixing\s+([\w.$]+)\s+from\s+([\w.$/-]+?\.json)\s+into\s+([\w.$]+)/g));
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
      const mc = t.match(/Minecraft Info:\s*([^\n]+)/i);
      if (mc) e.mcVersion = mc[1].split(/,\s*(?:Forge|NeoForge|Fabric)\b/i)[0].trim();
      delete e.suspectPage;
    } else if (e.missingMetaClass) {
      const cls = e.missingMetaClass;
      const isVanilla = /^(?:net\.minecraft|com\.mojang)\./.test(cls);
      const isLoader = /^(?:net\.minecraftforge|net\.neoforged|cpw\.mods)\./.test(cls);
      if (isVanilla) e.metaVanilla = true;
      if (isLoader) e.metaLoader = true;
      const installedIds = {};
      for (const m2 of Array.from(t.matchAll(/^[ \t]*-\s+([\w-]+)\s+([\w.+~-]+)[ \t]*$/gm))) {
        if (!installedIds[m2[1]]) installedIds[m2[1]] = m2[2];
      }
      const tableRows = Array.from(t.matchAll(/^[ \t]*([^\s|]+?\.jar)\s*\|([^|]+)\|([\w.-]+)\s*\|([^|]*)\|/gm))
        .map((r3) => ({ jar: r3[1].trim(), name: r3[2].trim(), id: r3[3].trim(), ver: r3[4].trim() }));
      for (const r3 of tableRows) if (!installedIds[r3.id]) installedIds[r3.id] = r3.ver;
      const norm = (x) => String(x).toLowerCase().replace(/[^a-z0-9]/g, "");
      const badJar = /^(?:mixin|sponge-mixin|forge|fmlcore|javafmllanguage|eventbus|securejarhandler|modlauncher|bootstraplauncher|theseus|loader|neoforge|launchwrapper)/i;
      const allJars = [];
      for (const line of t.split(/\r?\n/)) {
        if (!/Found (?:mod|library|gamelibrary) file|Loading mod:|\.jar\s*\|/.test(line)) continue;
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
        const generic = new Set(["api", "impl", "common", "client", "server", "core", "util", "utils", "entity", "entities", "item", "items", "block", "blocks", "world", "event", "events", "network", "packet", "packets", "render", "renderer", "renderers", "gui", "screen", "screens", "mixin", "mixins", "data", "config", "command", "commands", "registry", "capability", "capabilities", "feature", "features", "internal", "lib", "libs", "library", "mod", "mods", "platform", "compat", "integration", "proxy", "service", "services", "model", "models", "resource", "resources", "manager", "managers", "helper", "helpers", "lighting", "particle", "particles", "projectile", "projectiles", "sublevel", "versionless", "access", "wideners", "injector", "wrapoperation"]);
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
          // 包段可能是多组件 modid 的一部分（如 prefix-startup），不能据此断言整个模组未安装。
          const componentRow = tableRows.find((r) => r.id.toLowerCase().split(/[-_]/).includes(owner.toLowerCase()))
            || (() => {
              const componentJar = allJars.find((j) => j.toLowerCase().split(/[-_]/).some((part) => norm(part) === ownerNorm));
              return componentJar ? { jar: componentJar, id: owner } : null;
            })();
          if (componentRow) {
            e.metaInstalled = true;
            e.metaJar = componentRow.jar.split(/[\\/]/).pop();
          }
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
        const j = line.match(/~\[([^\]:%]+\.jar)/) || line.match(/^[ \t]*([^\s|]+\.jar)\s*\|/);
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
      if (!e.suspectPage) e.suspectPage = "mixin-accessor";
      const compatOwner = e.modId || e.triggerMod;
      if (compatOwner && !e.compatJar) {
        const row = Array.from(t.matchAll(/^[ \t]*([^\s|]+\.jar)\s*\|([^|]+)\|([\w.-]+)\s*\|/gm))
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
    const te = t.match(/Critical problem:\s*([\w.$/-]+?\.json):([\w.$]+)\s+(?:from (?:mod|owner)\s+([\w.-]+)\s+)?target\s+([\w.$]+)\s+was loaded too early/i);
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
      const other = Array.from(t.matchAll(/from mod\s+([\w.-]+?)(?=\s|->|@|\[|:|]|$)\s+target\s+([\w.$]+)\s+was loaded too early/gi))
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
    && /^[ \t]*(?:Caused by:\s*)?(?:[a-z][\w$]*\.)+[A-Z][\w$]*(?:Error|Exception):/m.test(crashHead)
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
    const mx = t.match(/Mixin apply(?: for mod (\S+))? failed\s+([\w.$/-]+?\.json):([\w.$]+)/i);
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
        const idesc = t.slice(mxe.index, mxe.index + 400).match(/Invalid descriptor on\s+([\w.$-]+?\.mixins?\.json):([\w.$]+?)(?:\s+from mod\s+[\w.$-]+)?\s*->@(\w+)::([\w$]+)/);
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
        const pp = t.match(/MixinPreProcessorException:\s*Attach error for\s+([\w.$/-]+?\.json):([\w.$]+?)(?:\s+from (?:mod|owner)\s+([\w.-]+))?\s+during activity:\s*\[Transform\s*->\s*(?:Method|Field)\s+([\w$]+)/i);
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
        if (nf) {
          e.accessorField = nf[1];
          const memberMatch = win2.match(/No candidates were found matching\s+([\w$]+:[^\s;]+;)/);
          if (memberMatch) e.accessorMember = memberMatch[1];
        }
        const at = win2.match(/\bin\s+([\w/$]+)\s+for\s+/);
        if (at) e.accessorTarget = at[1].replace(/\//g, ".");
        const am = win2.match(/@(?:Accessor|Invoker)\[(\w+)\]::([\w$]+)/);
        if (am) { e.accessorKind = am[1]; e.accessorMethod = am[2]; }
        if (e.accessorField) {
          e.mixinDetail = e.accessorMember || e.accessorField;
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
    const cif = t.match(/Critical injection failure:[^\n]{0,300}?\bin\s+([\w.$/-]+?\.json):([\w.$]+)\s+from mod\s+(\S+)/i)
      // 回调签名很长时（例如 Callback method x(...)V in a.json:B failed injection check, ... ），from mod 会被推远
      || t.match(/Critical injection failure:[^\n]{0,1200}?\bin\s+([\w.$/-]+?\.json):([\w.$]+)\b[^\n]{0,1200}?\bfrom mod\s+(\S+)/i)
      // 有的写法只有 “in xxx.mixins.json:Y failed injection check, (0/1) succeeded. Scanned 1 target(s). Using refmap xxx.refmap.json”，没有 from mod
      || t.match(/Critical injection failure:[^\n]{0,1200}?\bin\s+([\w.$-]+?\.mixins?\.json):([\w.$]+)\b[^\n]{0,600}?failed injection check/i);
    if (cif) {
      // 最终 Critical injection failure 覆盖前面非致命访问器失败，避免标题和方案引用另一个 Mixin。
      delete e.accessorField;
      delete e.accessorTarget;
      delete e.accessorMethod;
      delete e.accessorKind;
      delete e.accessorDetail;
      e.injectionFailed = true;
      e.mixinException = "InjectionError";
      e.mixinConfig = cif[1];
      e.mixinName = cif[2];
      e.modId = (cif[3] || cif[1].replace(/\.mixins?\.json$/i, "").split(".")[0]).trim();
      e.mixinDetail = (t.slice(cif.index, cif.index + 900).match(/failed injection check[^\n]{0,140}/) || [""])[0].trim();
      const injectionCounts = t.slice(cif.index, cif.index + 900).match(/failed injection check,\s*\((\d+)\/(\d+)\) succeeded/i);
      e.injectionSucceeded = injectionCounts?.[1];
      e.injectionTotal = injectionCounts?.[2];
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
        const hm2 = t.slice(cim.index).match(/Critical injection failure:\s*(Constant modifier method|Redirector|ModifyArgInjector|Injector)\s+([\w$]+)(\([^)]*\)\S*)/i);
        if (hm2) {
          e.injectorKind = hm2[1];
          e.injectorMethod = hm2[2];
          e.injectorSig = hm2[3];
        }
        if (hm2 && /Constant modifier method/i.test(hm2[1])) e.injectConflictKind = "ModifyConstant";
        // Scanned 0 target(s) 指注入点未匹配，不等于目标类缺失；目标类以实际 Mixing 行为准。
        const mixingTarget = Array.from(t.matchAll(/Mixing\s+([\w.$]+)\s+from\s+([\w.$-]+\.mixins?\.json)\s+into\s+([\w.$]+)/gi))
          .find((mm) => mm[2] === `${e.injectKindByMethod}.mixins.json` && mm[1] === e.injectMixinByMethod);
        if (mixingTarget) e.targetClass = mixingTarget[3];
        if (e.injectionFailed && (e.worldEntered || /net\.minecraft\.client\.Minecraft\.runTick|renderWithTooltip/.test(finalCrash))) e.mixinRuntime = true;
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
    const mae = t.match(/MixinApplyError:\s*Mixin\s+\[([\w.$/-]+?\.json):([\w.$]+)(?:\s+from mod\s+(\S+?))?\][^\n]*FAILED during APPLY/i);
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
  if (e.targetClass && /^net\.minecraft(?:\.|$)/i.test(e.targetClass)) {
    e.mixinTargetVanilla = true;
    const patched = (e.mixinTargetJar || t).match(/minecraft-client-patched-([\w.]+)\.jar/i);
    if (patched) e.mixinTargetVersion = patched[1];
  }

  // 10) 着色器（只认明确的编译/链接失败，避免把 maxGlslCacheSize 之类设置项当成 GLSL 错误）
  // 10a) GLSL 程序链接失败：错误文案随驱动/光影而变，不能只枚举两种已知消息。
  // 最终异常里的明确 Link error 优先于早期配置解析、Mixin 或 Suspected Mods 线索。
  if (!e.type || e.type === "suspected_mod" || e.type === "config_parse" || (e.type === "shader" && !e.shaderCaller)) {
    const linkScope = finalCrash || t;
    const le = linkScope.match(/Link error:\s*([^\r\n]+)/i);
    if (le) {
      e.type = "shader";
      delete e.suspectPage;
      e.shaderLink = le[1].trim().slice(0, 240);
      const caller = linkScope.match(/at\s+(?:[\w-]+\/\/)?([\w.$]+\.[\w$]+)\([\w$]+\.java:/);
      if (caller) e.shaderCaller = caller[1];
      const cm = linkScope.match(/at\s+(?:[\w-]+\/\/)?(?:[\w$]+\.)*?(fun\.qu_an\.minecraft\.asyncparticles)[\w.$]*\./i);
      if (cm) e.shaderMod = "asyncparticles";
      const cls = linkScope.match(/at\s+(?:[\w-]+\/\/)?(?:[\w.$]+\.)?([\w$]*Shader[\w$]*)\.<init>\(/);
      if (cls) e.shaderClass = cls[1];
    }
  }
  // 10b) 模组的 shader json 编译失败：Invalid shaders/xxx.json: Couldn't compile fragment program (ns, ns:name) : ERROR: 0:226: ...
  if (!e.type) {
    const sc = t.match(/Invalid\s+(shaders?\/[^:\s]+\.json):\s*Couldn't compile\s+(\w+)\s+program\s*\(([^)]*)\)\s*:\s*((?:ERROR|[A-Z]\d{4}):[^\n]+)/i);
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
      if (!/^[ \t]+at\s/.test(line)) continue;
      const cm2 = line.match(/at\s+(?:[\w-]+\/\/?)?((?:[\w$]+\.)+[\w$]+)(?:\.<[\w$]+>)?\(/);
      if (!cm2) continue;
      if (/^(?:java|jdk|sun|net\.minecraft|com\.mojang|net\.fabricmc|org\.spongepowered|cpw\.|mio\.|net\.minecraftforge\.)/i.test(cm2[1])) continue;
      const jm = line.match(/\[([^\]]+\.jar)/);
      frames.push({ cls: cm2[1], jar: jm ? jm[1].split(/[\\/]/).pop() : "" });
    }
    const sf = frames[0];
    if (sf) {
      e.shaderClass = sf.cls.split(".").pop() || sf.cls;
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

  // 最终报告直接以 Invalid shaders/... 崩溃时，按具体 shader 文件处理。
  // 不能把 Suspected Mods、早期 JSON 配置警告或 CancellationException 当成根因。
  if (finalCrash) {
    // 只看最终报告的首个异常块，不能把后段附带异常里的 shader 当成根因。
    const shaderHead = finalCrash.split(/\n\s*Caused by:/)[0].split(/\nSuspected Mods?:/)[0].split(/\nStacktrace:/)[0];
    const invalidShader = shaderHead.match(/(?:ChainedJsonException|JsonException):\s*(?:Invalid\s+)?(shaders?\/[^:\r\n]+\.json):\s*([^\r\n]+)/i);
    if (invalidShader && e.type !== "shader") {
      e.type = "shader";
      delete e.suspectPage;
      e.shaderFile = invalidShader[1].trim();
      e.shaderError = invalidShader[2].trim().slice(0, 240);
      const owner = finalCrash.match(/at\s+TRANSFORMER\/([\w.-]+)@[^/\r\n]+\/[\w.$]+/);
      if (owner && !/^(?:minecraft|forge|neoforge|fml|mixi?n|asm)$/i.test(owner[1])) e.shaderMod = owner[1];
    }
  }

  // 11) 跨类别优先级：session.lock / Mixin / 证书 / OSHI 等
  if (e.type === "fabric_entrypoint" && /Critical injection failure|MixinApplyError|InvalidInjectionException|InvalidMixinException/i.test(t)) {
    e.entrypointMod = e.modId;
    delete e.modId;
    e.type = "mixin"; 
    e.suspect = true;
    if (e.linkKind) delete e.suspectPage;
    const mixinScope = finalCrash || t;
    const cm = mixinScope.match(/Critical injection failure:[^\n]*?\bin\s+([\w.$]+)/i);
    if (cm) e.mixinName = cm[1];
    const applyOwner = mixinScope.match(/Mixin \[[^\]\n]*\bfrom mod\s+([\w.-]+?)(?=\s|->|@|\[|:|]|$)\]/i);
    if (applyOwner) { e.modId = applyOwner[1]; e.modName = applyOwner[1]; }
    const mixinConfig = mixinScope.match(/Mixin \[([\w.-]+\.json):/i);
    if (mixinConfig) { e.mixinConfig = mixinConfig[1]; e.mixinName = (mixinScope.match(/Mixin \[[^:\n]+:([\w.$]+)\s+from mod/i) || [])[1] || e.mixinName; }
    // “The specified mixin ...” 是异常说明，不是缺失类名；只有可定位类标识时才设置 missingClass。
    if (/^(?:The|Could)\b/i.test(e.missingClass || "")) delete e.missingClass;
  }
  // 入口加载时缺类：fabric-api 类=缺前置；Minecraft 类=模组版本不对
  if (e.type === "fabric_entrypoint" && /ClassNotFoundException|NoClassDefFoundError/i.test(t)) {
    const miss = t.match(/(?:ClassNotFoundException|NoClassDefFoundError):\s*([\w.$/]+)/);
    const cls = miss ? miss[1].replace(/\//g, ".") : "";
    if (/^Could not initialize class\b/i.test(cls)) {
      e.type = "class_init";
      e.initClass = (t.match(/NoClassDefFoundError:\s*Could not initialize class\s+([\w.$/]+)/i) || [])[1]?.replace(/\//g, ".") || "";
      e.suspectPage = "noclassdeffounderror";
      delete e.depId;
    } else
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
        && !/\bMixin\/WARN\].*(?:Error loading class:|@Mixin target\b)/i.test(line)
        && !/^Could not initialize class\b/i.test(m[1]);
    });
    const depOf = (c) => (/^net\.caffeinemc\.mods\.sodium\./.test(c) ? "sodium"
      : /^net\.irisshaders\.(?:iris|oculus)\./.test(c) ? "iris"
      : /^org\.embeddedt\.embeddium\./.test(c) ? "embeddium"
      : /^(?:me\.jellysquid\.mods\.sodium|net\.caffeinemc\.mods\.sodium)\./.test(c) ? "sodium"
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
    const me = t.match(new RegExp(`FileNotFoundException:[ \t]*${esc}`, "i"));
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
        const mcAt = t.search(/(?:ClassNotFoundException|NoClassDefFoundError):\s*(?:java\.lang\.)?[\w.$/]*/i);
        if (mcAt >= 0) {
          const seg = t.slice(Math.min(headIdx >= 0 ? headIdx : mcAt, mcAt), mcAt + 6000);
          const fw = /^(?:java|javax|jdk|sun|net\.minecraft|net\.minecraftforge|net\.neoforged|net\.fabricmc|org\.quiltmc|org\.spongepowered|com\.google|com\.mojang|cpw|org\.apache|io\.netty)\./i;
          for (const fr of seg.matchAll(/^[ \t]*at\s+(?:knot\/\/)?((?:[\w$]+\.)+[\w$]+)\.([\w$<>]+)\(/gm)) {
            // Forge 的 TransformerWrapper 会把 coremod 帧写成 $wrapper.xyz.phanta.tconevo.*
            const cls = fr[1].replace(/^\$wrapper\./, "");
            if (fw.test(cls)) continue;
            if (cls === e.missingClass || /^mio\./.test(cls)) continue;
            e.missingCallerClass = `${cls}.${fr[2]}`;
            const parts = cls.split(".");
            const root = parts.slice(0, 2).join(".");
            // 模组 id 一般就是包名第二段（org.mtr.* → mtr），不是 shadow 库那一段；
            // 遇到 io.github.xxx / com.github.xxx 这类前缀时继续往后找
            const mid = pickModId(parts);
            if (mid && new RegExp(`(?:^|\\n)\\s*-\\s+${mid}\\s+[\\w.*+~-]+[ \t]*$`, "im").test(t)) e.missingCallerMod = mid;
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
          // 即使普通帧已取到调用类，TRANSFORMER 标签仍能提供准确的模组 id，优先于 jar 文件名。
          {
            const tf = seg.match(/^[ \t]*at\s+TRANSFORMER\/([\w.-]+)@[^/\n]*\/([\w.$]+)\.([\w$<>]+)\(/m);
            if (tf && !/^(?:java|javax|jdk|sun|net\.minecraft|net\.neoforged|net\.minecraftforge|net\.fabricmc|org\.spongepowered|com\.google|com\.mojang|cpw|org\.apache|io\.netty)\./i.test(tf[2])) {
              if (!e.missingCallerClass) e.missingCallerClass = `${tf[2]}.${tf[3]}`;
              if (!e.missingCallerPkg) e.missingCallerPkg = tf[2].split(".").slice(0, 2).join(".");
              const listed = new RegExp(`(?:^|\\n)\\s*-\\s+${tf[1]}\\s+[\\w.+~-]+[ \t]*$`, "im").test(t)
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
        const ma = t.match(/Mixin apply for mod ([\w.-]+) failed\s+([\w.$-]+\.json):([\w.$]+)[^\n]{0,200}?->\s*([\w.$]+)/i);
        if (ma) {
          e.modId = ma[1];
          e.mixinConfig = ma[2];
          e.mixinName = ma[3];
          e.targetClass = ma[4];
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
    const missing = Array.from(t.matchAll(/NoClassDefFoundError:\s*([\w.$/]+)/gi)).pop();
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
      // Forge 的加载失败报告可能同时记录多个坏模组，不能只展示第一个。
      const ownerIssues = [];
      for (const section of t.matchAll(/-- MOD ([\w.-]+) --([\s\S]*?)(?=-- MOD [\w.-]+ --|$)/g)) {
        const cm = section[2].match(/Caused by \d+:\s*java\.lang\.NoClassDefFoundError:\s*([\w.$/]+)/i);
        if (!cm) continue;
        const jm = section[2].match(/Mod File:\s*([^\n]+?\.jar)/i);
        ownerIssues.push({ id: section[1], className: cm[1].replace(/\//g, "."), jar: jm ? jm[1].split(/[\\/]/).pop() : "" });
      }
      if (ownerIssues.length) e.mcOwnerIssues = ownerIssues;
      // 缺类所属的包名段（如 com.atsuishio.superbwarfare）在日志里是否还有别的痕迹
      // 跳过 api/client/core 这类通用段，免得把原版 client jar 当成缺失类所属模组
      const GENERIC_PKG = new Set(["client", "server", "common", "core", "api", "util", "utils", "lib", "libs", "library", "libraries", "minecraft", "forge", "fabric", "neoforge", "mod", "mods", "internal", "impl", "event", "events", "gui", "render", "rendering", "world", "entity", "entities", "block", "blocks", "item", "items", "network", "data", "config", "command", "commands", "text", "math", "json"]);
      const segs = e.missingClass.split(".").slice(0, -1).filter((x) => x.length >= 4 && !GENERIC_PKG.has(x.toLowerCase()) && !["github", "gitlab"].includes(x.toLowerCase()));
      const segMatch = (seg) => {
        const esc = seg.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        const normSeg = seg.replace(/[^a-z0-9]/gi, "").toLowerCase();
        const listedSeg = parseModList(t).find((r) => r.id.replace(/[^a-z0-9]/gi, "").toLowerCase() === normSeg);
        const jarSeg = Array.from(t.matchAll(/([^\s[\]'"/\\]+)\.jar/gi))
          .map((x) => x[1].split(/[\\/]/).pop())
          .find((j) => j.replace(/[^a-z0-9]/gi, "").toLowerCase().startsWith(normSeg));
        if (listedSeg) return { version: listedSeg.version, name: listedSeg.id };
        const modListM = t.match(new RegExp(`(?:^|\\n)\\s*-\\s+${esc}\\s+([\\w.+~-]+)[ \t]*$`, "im"));
        const jarM = jarSeg
          ? ["", `${jarSeg}.jar`]
          : t.match(new RegExp(`(?:^|[^\\w-])(${esc}[-_][^\\s]*?\\.jar)`, "i"));
        const inFound = !!jarSeg || new RegExp(`Found mod file\\s+(?:[\\w.-]*-)?${esc}(?=[-_.\\s\\[])[^\\n]*?\\.jar`, "i").test(t);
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
        const jarNames = Array.from(t.matchAll(/([^\s[\]'"/\\]+)\.jar/gi)).map((x) => x[1].split(/[\\/]/).pop());
        for (const sb of subs) {
          // jar 名里的库名也必须有分隔符边界：不能把 jutils.jar 当成 parasites 包的 utils 依赖。
          const part = new RegExp(`(?:^|[-_.])${sb}(?:[-_.]|$)`, "i");
          for (const base of jarNames) {
            if (part.test(base) && !jars.includes(base)) jars.push(base);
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
        const inModList = new RegExp(`(?:^|\\n)\\s*-\\s+${esc}\\s+[\\w.+~-]+[ \t]*$`, "im").test(t);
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
        const mcAt = t.search(/(?:ClassNotFoundException|NoClassDefFoundError):\s*(?:java\.lang\.)?[\w.$/]*/i);
        if (mcAt >= 0) {
          const seg = t.slice(Math.min(headIdx >= 0 ? headIdx : mcAt, mcAt), mcAt + 6000);
          const fw = /^(?:java|javax|jdk|sun|net\.minecraft|net\.minecraftforge|net\.neoforged|net\.fabricmc|org\.quiltmc|org\.spongepowered|com\.google|com\.mojang|cpw|org\.apache|io\.netty)\./i;
          for (const fr of seg.matchAll(/^[ \t]*at\s+(?:TRANSFORMER\/([\w.-]+)@[\w.+~-]+\/|knot\/\/)?((?:[\w$]+\.)+[\w$]+)\.([\w$<>]+)\(/gm)) {
            const cls = fr[2].replace(/^\$wrapper\./, "");
            if (fw.test(cls)) continue;
            if (cls === e.missingClass || /^mio\./.test(cls)) continue;
            e.missingCallerClass = `${cls}.${fr[3]}`;
            const parts = cls.split(".");
            const root = parts.slice(0, 2).join(".");
            // 该包段对应的模组 id：模组列表里 “- mtr xxx” 或 jar 名
            const mid = pickModId(parts);
            const listed = parseModList(t);
            // 优先采用调用类包路径中能与模组列表精确对应的片段；
            // 包根（如 cn.only317）未必是模组 id，不能直接当成模组点名。
            const exactSegment = [...parts].reverse().find((p) => listed.some((r) => r.id.toLowerCase() === p.toLowerCase()));
            if (exactSegment) e.missingCallerMod = exactSegment;
            else if (mid && new RegExp(`(?:^|\\n)\\s*-\\s+${mid}\\s+[\\w.*+~-]+[ \t]*$`, "im").test(t)) e.missingCallerMod = mid;
            else {
              const escMid = mid.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
              const jm = Array.from(t.matchAll(/([^\s[\]'"/\\]+)\.jar/gi))
                .map((x) => x[1].split(/[\\/]/).pop())
                .find((j) => new RegExp(`(?:^|[-_])${escMid}(?:[-_.@+]|$)`, "i").test(j));
              if (jm) e.missingCallerMod = jm;
            }
            e.missingCallerPkg = root;
            if (fr[1] && parseModList(t).some((r) => r.id.toLowerCase() === fr[1].toLowerCase())) e.missingCallerMod = fr[1];
            break;
          }
        }
      }
      // 最终 Forge 报告只有一个 E（Errored）模组时，它就是本次缺类的失败方；
      // 不能因为栈里出现 mio.Wrapper 就把启动器包装类误认成模组。
      const errored = Array.from((finalCrash || "").matchAll(/^[ \t]*\|\s*[^\n|]*E[^\n|]*\|\s*([\w.-]+)\s*\|\s*([^|\n]+)\|([^|\n]+)/gm));
      if (errored.length === 1) {
        const modId = errored[0][1];
        const jar = errored[0][3].trim();
        const missingNorm = String(e.missingClass || "").toLowerCase().replace(/[^a-z0-9]/g, "");
        const idNorm = modId.toLowerCase().replace(/[^a-z0-9]/g, "");
        const jarNorm = jar.replace(/\.jar$/i, "").replace(/[-_]\d[\w.+-]*$/, "").toLowerCase().replace(/[^a-z0-9]/g, "");
        // 只有一个 E 只说明加载失败方，不证明缺类属于它；还需类名与模组标识相符。
        if (missingNorm && ((idNorm.length >= 4 && missingNorm.includes(idNorm)) || (jarNorm.length >= 4 && missingNorm.includes(jarNorm)))) {
          e.ownModIncomplete = true;
        }
        e.missingCallerMod = modId;
        e.missingCallerJar = jar;
        e.missingCallerClass = e.missingCallerClass && !/^mio\./.test(e.missingCallerClass) ? e.missingCallerClass : "";
      }
    }
  }
  // TRANSFORMER 标签是加载器记录的真实归属，优先于 jar 文件名。
  const callerMissingAt = e.missingClass ? t.search(/(?:ClassNotFoundException|NoClassDefFoundError):\s*(?:java\.lang\.)?[\w.$/]*/i) : -1;
  const callerScope = callerMissingAt >= 0 ? t.slice(Math.max(0, callerMissingAt - 6000), callerMissingAt + 6000) : "";
  const callerTransformer = callerScope.match(/^[ \t]*at\s+TRANSFORMER\/([\w.-]+)@[\w.+~-]+\/((?:[\w$]+\.)+[\w$]+)\.([\w$<>]+)\(/m);
  if (callerTransformer && parseModList(t).some((r) => r.id.toLowerCase() === callerTransformer[1].toLowerCase())) {
    e.missingCallerMod = callerTransformer[1];
    e.missingCallerClass = `${callerTransformer[2]}.${callerTransformer[3]}`;
  }
  // 日志可能先记录另一处缺类，最后一次同类缺类之后才有真实模组调用帧。
  // 从后向前找，跳过加载器/原版 TRANSFORMER，避免把 forge 或 GameData 当成失败模组。
  if (e.missingClass) {
    const priorMod = e.missingCallerMod;
    const real = findRealMissingCaller(t, e.missingClass);
    if (real) {
      e.missingCallerMod = real[1];
      e.missingCallerClass = `${real[3]}.${real[4]}`;
      if (!priorMod || /^(?:forge|minecraft|neoforge|fml|fmlloader|modlauncher)$/i.test(priorMod)) e.modId = real[1];
    }
  }
  // jar 文件名不一定等于模组 id（huajian-jianzhi-1.0.0.jar → huajian）。
  // 仅在模组列表能唯一确认前缀关系时替换，避免把共享包或兼容库猜成其它模组。
  if (e.missingCallerMod && /\.jar$/i.test(e.missingCallerMod)) {
    const base = e.missingCallerMod.replace(/\.jar$/i, "");
    const rows = parseModList(t);
    const matches = rows.filter((r) => new RegExp(`^${r.id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}[-_]`, "i").test(base));
    if (matches.length === 1) e.missingCallerMod = matches[0].id;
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
    const transformer = stack.match(/^[ \t]*at\s+TRANSFORMER\/([^@/]+)@([^/\s]+)\/([\w.$]+)\.([\w$<>]+)\(/m);
    if (transformer) {
      e.concurrentMod = transformer[1];
      e.concurrentVersion = transformer[2];
      e.concurrentClass = transformer[3].split(".").pop();
      e.concurrentMethod = transformer[4];
    } else {
      const framework = /^(?:java|javax|jdk|sun|net\.minecraft|net\.minecraftforge|net\.neoforged|net\.fabricmc|org\.quiltmc|org\.spongepowered|com\.google|com\.mojang|cpw|org\.apache|io\.netty)\./i;
      for (const frame of stack.matchAll(/^[ \t]*at\s+((?:[\w$]+\.)+[\w$]+)\.([\w$<>]+)\([^\n]*?\)([^\n]*)/gm)) {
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

  // 同一份日志里可能有多处独立的 Mixin 失败（不同模组、不同目标类），逐条收集，别只讲最后一处
  {
    const fails = [];
    const seen = new Set();
    // condenseLog 会保留这种行：
    //   Caused by: ...MixinApplyError: Mixin [cfg:Name] from phase [DEFAULT] in config [cfg] FAILED during APPLY
    // 紧随其后的 Caused by 才是具体原因（InvalidAccessorException / InvalidInjectionException）
    const mRe = /Mixin \[([\w.$/-]+?\.json):([\w.$]+)\] from phase \[[^\]]*\] in config \[([^\]]*)\] FAILED/g;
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
          detail = raw.replace(/matching\s+'?[^'\s]*$/, "").replace(/[ \t]*$/, "").slice(0, 120);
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
    for (const m of Array.from(t.matchAll(/^[ \t]*-\s+([\w-]+)\s+([\w.+~-]+)[ \t]*$/gm))) {
      if (!installed[m[1]]) installed[m[1]] = m[2];
    }
    const ncs = Array.from(t.matchAll(/NoClassDefFoundError:\s*([\w./$]+)/g));
    for (const m of ncs) {
      const cls = m[1].replace(/\//g, ".");
      const segs = cls.split(".");
      const frame = t.slice(m.index, m.index + 2000);
      const tf = frame.match(/at (?:TRANSFORMER\/)?([\w-]+)@[^/\n]*\/([\w.$]+)\.([\w$]+)\(/);
      if (!tf) continue;
      const handlerOwner = frame.match(/handler\$\w+\$([\w-]+)\$(\w+)\(/);
      const callerMod = handlerOwner?.[1] || tf[1];
      const hostFull = tf[2];
      const method = handlerOwner?.[2] || tf[3];
      // 缺失类就在调用方自己的包里（例如 mcopilot 调 dev.chefe.mcopilot...UiDataFeed$WhenMappings）：
      // 是调用方 jar 自己少了类，不能把包段 ui/data 误当成某个依赖模组的 id
      const callerPkg = hostFull.replace(/\.[^.]+$/, "");
      if (cls === callerPkg || cls.startsWith(`${callerPkg}.`)) continue;
      const callerPkgSegs = callerPkg.split(".");
      let dep = "";
      for (const seg of dep ? [] : segs) {
        // net/objectweb 等是 Java 包或库命名空间，不能仅凭同名 jar 当成业务模组。
        if (seg.length < 3 || seg === callerMod || callerPkgSegs.includes(seg)
            || /^(?:net|org|com|io|dev|objectweb|asm)$/i.test(seg)) continue;
        const jarRe = new RegExp(`(?:^|[^\\w-])${seg}[-_][^\\s]*?\\.jar`, "i");
        if (installed[seg] || jarRe.test(t) || new RegExp(`from mod ${seg}\\b`, "i").test(t)
            || (seg === 'sodium' && /^net\.caffeinemc\.mods\.sodium\./.test(cls))) {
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
      e.apiCaller = e.apiDepOwner || e.apiDepFrameMod || callerMod;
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
      // 模组菜单等可选更新检查在后台线程运行，SSL 失败不阻塞游戏，也不是随后退出的根因。
      if (/Mod Menu\/(?:Fabric )?Update Checker/i.test(ctx)) return false;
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
      // 只接受异常同一行或紧邻的下载地址；日志其它地方出现的 GitHub/文档链接与本次连接无关。
      const lineStart = t.lastIndexOf("\n", ne.index) + 1;
      const prevLine = lineStart > 0 ? t.slice(t.lastIndexOf("\n", lineStart - 2) + 1, lineStart) : "";
      const url = `${prevLine}\n${ne[0]}`.match(/https?:\/\/[^\s"'<>）)]+/i);
      if (url) {
        e.netUrl = url[0];
        const host = url[0].match(/^https?:\/\/([^/\s:]+)/i);
        if (host) e.netHost = host[1];
      }
      const netScope = t.slice(ne.index, ne.index + 5000);
      const unresolved = netScope.match(/Caused by:\s*(?:[\w$]+\.)*UnresolvedAddressException(?::\s*([^\n]*))?/i);
      if (unresolved) {
        e.netRootCause = "UnresolvedAddressException";
        e.netMessage = (unresolved[1] || "无法解析下载服务器地址").trim().slice(0, 160);
        e.suspectPage = "network-dns";
      } else if (/UnknownHostException/.test(ne[1])) e.suspectPage = "network-dns";
      else if (/ConnectException/.test(ne[1])) e.suspectPage = /timed?\s*out/i.test(e.netMessage) ? "sockettimeoutexception" : "connection-refused";
      else if (/TimeoutException/.test(ne[1])) e.suspectPage = "sockettimeoutexception";
      // 启动器的登录服务（authlib-injector → 本机端口）连不上：这是启动器侧的问题，不是外网
      if (/authlib-?injector/i.test(t) && /Failed to fetch metadata/i.test(t)) {
        e.authlibProxy = true;
        const ap = t.match(/Authentication server:\s*(\S+)/i);
        if (ap) e.authlibServer = ap[1];
        e.authlibVer = (t.match(/\[authlib-injector\] \[INFO\] Version:\s*([\w.]+)/i) || [])[1] || "";
        e.authlibMetaError = (t.match(/Failed to fetch metadata:\s*([^\n]+)/i) || [])[1] || "";
        e.suspectPage = /timed?\s*out|timeout/i.test(e.authlibMetaError || e.netMessage) ? "sockettimeoutexception" : "connection-refused";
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
      const frames = Array.from(seg.slice(0, keyFrameIdx).matchAll(/^[ \t]*at\s+(?:TRANSFORMER\/[\w.-]+@[\w.+~-]+\/|knot\/\/)?([\w.$]+)\.([\w$<>]+)\(/gm));
      const fw = /^(?:java|javax|jdk|sun|net\.minecraft|net\.minecraftforge|net\.neoforged|net\.fabricmc|org\.quiltmc|org\.spongepowered|com\.google|com\.mojang|cpw|org\.apache|io\.netty)\./i;
      const modFrame = frames.find((f) => !fw.test(f[1]));
      if (modFrame) {
        e.type = "keymapping_npe";
        e.keyNpeLine = (seg.match(/NullPointerException:[^\n]+/i) || [""])[0].trim().slice(0, 300);
        e.keyModClass = modFrame[1];
        e.keyModMethod = modFrame[2];
        const parts = modFrame[1].split(".");
        const transformedOwner = modFrame[0].match(/TRANSFORMER\/([\w.-]+)@/i)?.[1] || "";
        const installedRows = parseModList(t);
        e.keyModId = installedRows.find((row) => row.id.toLowerCase() === transformedOwner.toLowerCase())?.id
          || pickModId(parts);
        e.keyModPkg = parts.slice(0, 2).join(".");
        const installedKeyMod = parseModList(t).find((row) => row.id.toLowerCase() === String(e.keyModId || "").toLowerCase());
        if (installedKeyMod) e.keyModName = installedKeyMod.name || installedKeyMod.id;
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

  // 资源重载里已被游戏捕获的异常不是最终崩溃；后面的注册表失败才是终止原因。
  // 必须按最终 Failed to load registries 汇总覆盖早期 recovery reason。
  if (/Failed to load registries due to above errors/i.test(t) && /Failed to parse\s+[\w.:/-]+\s+from pack/i.test(t)) {
    const items = Array.from(t.matchAll(/Failed to parse\s+([\w.:/-]+)\s+from pack\s+([^\n]+?)(?:\n|$)/gi))
      .map((m) => ({ resource: m[1].trim(), pack: m[2].trim() }));
    if (items.length) {
      e.type = "registry_parse_fail";
      e.registryFinal = true;
      e.regParseItems = items.slice(0, 6);
      e.regParseRegistry = (t.match(/> Errors in registry\s+([\w:.-]+):/i) || [])[1] || "";
      e.regParsePack = items[0].pack;
      delete e.suspectPage;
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
      // 只认真正的最后一条有效输出：前一条可能属于另一个模组，不能跨行借名字归因。
      let outputStart = tail.length - 1;
      // 无前缀的末行只允许借用紧邻的上一条带标签输出，不能继续跨越其它裸行。
      const taggedOutput = /^(?:\[\d{1,2}:\d{2}:\d{2}\]\s+)?\[[^\]]+\/(?:INFO|WARN|ERROR|DEBUG)\]:|^(?:\[\d{1,2}:\d{2}:\d{2}\]\s+)?\[[^\]]+\]:/;
      if (outputStart > 0
          && !taggedOutput.test(tail[outputStart])
          && taggedOutput.test(tail[outputStart - 1])) outputStart -= 1;
      const outputLines = tail.slice(outputStart).join("\n");
      const foundJars = Array.from(t.matchAll(/Found mod file\s+"?([^"\n]*?\.jar)"?/gi)).map((x) => readableJarName(x[1]));
      // 加载器/游戏本体自身的 jar 不是“模组”，不能建议把 neoforge/forge/minecraft 移出 mods
      const notModJar = /^(?:neoforge|forge|minecraft|client(?:[-_]|$)|fml|modlauncher|securejarhandler|fmlloader|bootstraplauncher|sponge-mixin|launchwrapper|MioLaunchWrapper)/i;
      const hit = foundJars.find((j) => {
        if (notModJar.test(j)) return false;
        const base = j.replace(/\.jar$/i, "");
        const stem = base.replace(/[-_]\d.*$/, "");
        return stem.length >= 4 && new RegExp(`(?:^|[^\\w-])${stem.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?:[^\\w-]|$)`, "i").test(outputLines);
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
    e.bootstrapError = t.split(/\r\n|\r|\n/).filter((line) => /Bootstrap\.moduleMain|java\.lang\.module\.Configuration\.resolveAndBind/.test(line)).join("\n");
    const inst = t.match(/^#\s*Instance:\s*([^\n]+?)[ \t]*$/m);
    if (inst) e.instanceVersion = inst[1].trim();
    const fv = t.match(/(?:Forge|forge)\s+([\d.]+)/);
    if (fv) e.forgeVersion = fv[1];
    const jv = t.match(/Java is [^\n]*?version ([0-9._]+)/i) || t.match(/java version\s+(\d+(?:\.\d+)?)/i) || t.match(/Java Version:\s*(\d+(?:\.\d+)?)/i);
    if (jv) e.javaVersion = jv[1];
    delete e.stage;
    delete e.exitAfterStop;
    delete e.exitModJar;
  }

  const bootMark = /ModLauncher running|Launching target '|Trying GL version|Loading Minecraft \d|Magic cookie|MappingManager|FMLTweaker|Building game content classloader|Mixing .* from .* into|authlib-injector|EGL initialized successfully|OpenGL ES Version/i.test(t);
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
  if ((!e.type || /(?:java\.lang\.)?StackOverflowError\b/.test(finalCrash)) && /(?:java\.lang\.)?StackOverflowError\b/.test(t)) {
    e.type = "stack_overflow";
    const so = t.match(/(?:java\.lang\.)?StackOverflowError\s*(?::\s*([^\n]*))?/);
    if (so) {
      e.soRaw = so[0].split(/\s*:\s*/)[0].trim();
      if (so[1]) e.soMessage = so[1].trim().slice(0, 160);
    }
    const soIdx = t.search(/(?:java\.lang\.)?StackOverflowError\b/);
    const soTail = t.slice(soIdx, soIdx + 20000);
    // Head 会重复打印同一份栈；附录副本不能证明原栈存在递归环。
    const seg = soTail.split(/A detailed walkthrough of the error|^-- (?:Head|Initialization) --/m)[0];
    const frames = [];
    const counts = new Map();
    const mods = [];
    for (const fm of seg.matchAll(/^[ \t]*at\s+(?:TRANSFORMER\/([\w.-]+)@[\w.+~-]+\/|(?:[A-Za-z]+-BOOTSTRAP\/)?)?((?:[\w$]+\.)+[\w$]+)\.([\w$<>]+)\(([^\n]*)\)([^\n]*)$/gm)) {
      const modId = fm[1];
      const cls = fm[2];
      const method = fm[3];
      const tail = `${fm[4] || ""} ${fm[5] || ""}`;
      const key = `${cls}.${method}`;
      if (!frames.includes(key)) frames.push(key);
      counts.set(key, (counts.get(key) || 0) + 1);
      if (modId && !/^(?:minecraft|forge|neoforge|fmlcore|fmlloader|net\.minecraftforge\.(?:forge|neoforge)|net\.fabricmc\.fabric-loader)$/i.test(modId) && !mods.includes(modId)) mods.push(modId);
      const jm = tail.match(/~(?:\[|\()([^\]:%]+\.jar)/);
      if (jm) {
        const mm = modFromJar(jm[1]);
        if (mm && !/^(?:minecraft|forge|neoforge|net\.minecraftforge\.(?:forge|neoforge)|net\.fabricmc\.fabric-loader)$/i.test(mm) && !mods.includes(mm)) mods.push(mm);
      }
    }
    const repeated = frames.filter((f) => (counts.get(f) || 0) >= 2);
    // 只有真实重复帧才能证明递归环；首帧与后续调用帧不是循环。
    const pick = repeated.slice(0, 2);
    if (pick.length) e.soCycle = pick;
    if (frames.length) e.soTop = frames[0];
    if (mods.length) e.soMod = mods[0];
    const runtimeRows = Array.from(t.matchAll(/^[ \t]*[^|\n]+\.jar\s*\|\s*([^|\n]+?)\s*\|\s*([\w.-]+)\s*\|\s*([\w.+~-]+)\s*\|/gm))
      .map((r) => ({ name: r[1].trim(), id: r[2], version: r[3] }))
      .filter((r) => /^(?:minecraft|forge|neoforge)$/i.test(r.id));
    if (runtimeRows.length && !listedModRows.some((r) => !/^(?:minecraft|forge|neoforge)$/i.test(r.id))) {
      e.soOnlyCore = true;
      e.soCoreVersions = Array.from(new Map(runtimeRows.map((r) => [`${r.id}:${r.version}`, `${r.name} ${r.version}`])).values()).join("、");
    }
    const outdated = t.match(/Found status:\s*OUTDATED\s+Current:\s*([\w.+~-]+)\s+Target:\s*([\w.+~-]+)/i);
    if (outdated && runtimeRows.some((r) => r.version === outdated[1])) e.soCoreUpdateTarget = outdated[2];
    const cm = t.match(/Error occurred applying transform of coremod\s+([^\s]+)/i);
    if (cm) e.soCoremod = cm[1];
  }
  // ByteBuddy 运行时 attach 失败（JVM instrument 注入没连上目标 JVM）
  if (!e.type && /net\.bytebuddy\.agent|ByteBuddyAgent/i.test(t)
      && /Error during attachment|Target VM did not respond|Could not self-attach to current VM using external process/i.test(t)) {
    e.type = "jvm_instrument";
    e.suspectPage = /Could not self-attach to current VM using external process/i.test(t) ? "exceptionininitializererror" : "jvm-instrument-assert";
    const ae = t.match(/(?:IllegalStateException:\s*)?((?:Error during attachment|Could not self-attach to current VM using external process)[^\r\n]*)/i);
    if (ae) e.jvmAttachError = ae[1].trim().slice(0, 220);
    const tv = t.match(/(Target VM did not respond:\s*\d+)/i);
    if (tv) e.jvmTargetError = tv[1].trim();
    const att = t.match(/\b(net\.bytebuddy\.agent\.[\w.$]+)/);
    if (att) e.jvmAttachClass = att[1];
    const caller = t.match(/at\s+(?:knot\/\/)?((?!java\.|jdk\.|sun\.|net\.bytebuddy\.)(?:[a-z][\w$]*\.)+[\w$]+)\.<clinit>\(/);
    if (caller) {
      e.jvmAttachCaller = caller[1];
      const attachRow = parseModList(t).find((r) => r.id && caller[1].toLowerCase().includes(r.id.toLowerCase()));
      if (attachRow) e.jvmAttachMod = attachRow.name || attachRow.id;
    }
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
    const frames = Array.from(t.matchAll(/^[ \t]*at\s+(?:[^\s(]*\/)?([\w.$]+)\.([\w$<>]+)\(([\w$]+\.java:\d+)\)/gm))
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
  if ((!e.type || ["config_parse", "model_parse"].includes(e.type)) && /MalformedJsonException|JsonParseException|JsonSyntaxException|Parsing error loading recipe|Couldn't parse data file/i.test(t)) {
    const headers = Array.from(t.matchAll(/^(?:[^\n]*?)(?:Couldn't parse data file[^\n]*recipe[^\n]*|Parsing error loading recipe[^\n]*Json(?:Parse|Syntax)Exception[^\n]*)/gim));
    const recipeLine = headers.at(-1);
    if (recipeLine) {
      const recipeScope = t.slice(recipeLine.index, recipeLine.index + 2500);
      const badRecipe = /Couldn't parse data file/i.test(recipeLine[0])
        ? recipeScope.match(/Couldn't parse data file\s+([^\s]+)\s+from\s+([^\s]*recipe[^\s]*\.json)[\s\S]{0,2500}?MalformedJsonException:\s*([^\r\n]+)/i)
        : recipeScope.match(/Parsing error loading recipe\s+([^\s:]+:[^\s:]+):?\s*[^\n]*?Json(?:Parse|Syntax)Exception:\s*([^\r\n]+)/i);
      if (badRecipe) {
        e.type = "recipe_parse";
        e.suspectPage = "data-parse-recipe";
        e.recipeId = badRecipe[1].trim();
        if (/Couldn't parse data file/i.test(badRecipe[0])) {
          e.recipeFile = badRecipe[2].trim();
          e.recipeError = `MalformedJsonException: ${badRecipe[3].trim().slice(0, 160)}`;
        } else {
          e.recipeError = badRecipe[2].trim().slice(0, 160);
        }
        e.recipeMod = e.recipeId.split(":")[0];
        e.recipeRaw = recipeLine[0].trim().slice(0, 240);
      }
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
  if ((!e.type || e.type === "imgui_assert"
      || (launchedOk && !finalCrash && ["vulkan_missing", "gpu_oom", "net_timeout", "process_exit"].includes(e.type)))
      && (!cleanShutdown || launchedOk)
      && /InvalidCredentialsException:\s*Status:\s*401\b/i.test(t)) {
    e.type = "auth_401";
    e.priority = "auth_401";
    delete e.suspectPage;
    e.authError = "InvalidCredentialsException";
    if (/MinecraftClientHttpException:\s*Status:\s*401/i.test(t)) e.authHttpError = "MinecraftClientHttpException: Status: 401";
    if (/Failed to parse into SignedJWT/i.test(t)) e.signedJwt = true;
    if (/Friends service unauthorized \(401\)/i.test(t)) e.friendsUnauthorized = true;
    if (launchedOk) {
      e.warningOnly = true;
      e.auth401Warning = true;
      delete e.priority;
    }
    const ap = t.match(/ErrorResponse\[path=([^,\]]+)/i);
    if (ap) e.authPath = ap[1];
  }

  // applyPriority 会在抽取后段重新裁决类型；最终报告的直接异常仍须压过被捕获的后台异常。
  if (e.type === "concurrent_mod" && finalCast && /(?:java\.lang\.)?ClassCastException:\s*/i.test(finalCrash || t)) {
    e.type = "class_cast";
    delete e.suspectPage;
  }

  // 没有标准 Crash Report 时，启动器仍可能原样保留最后的 Caused by 链。
  // 例如模组版本检查先打印一行不兼容提示，随后 ModLauncher/ASM 才真正终止进程。
  const fatalClass = /Unsupported class file major version \d+[\s\S]{0,3000}?org\.objectweb\.asm/i.test(t)
    ? t.match(/Unsupported class file major version (\d+)/i)
    : null;
  if (e.type === "version_mismatch" && fatalClass) {
    e.type = "loader_too_old";
    e.classMajor = fatalClass[1];
    if (!/net\.neoforged|neoforgeclient|--fml\.neoForgeVersion|Loading Minecraft[^\n]*with NeoForge/i.test(t)
      && /fmlloader|fml_loader|net\.minecraftforge|Minecraft Info:[^\n]*Forge/i.test(t)) e.loaderName = "Forge";
    const loaderMatch = t.match(/(?:fmlloader|fml_loader)@([\w.+-]+)/i);
    const javaMatch = t.match(/ModLauncher[^\n]*java version\s+([\w.+-]+)/i)
      || t.match(/Java Runtime:\s*([\w.+-]+)/i);
    if (loaderMatch) e.loaderVersion = loaderMatch[1];
    if (javaMatch) e.javaVersion = javaMatch[1];
    if (e.loaderName === "Forge") e.suspectPage = "unsupported-class-version";
    else delete e.suspectPage;
  }

  // 早期“某个 Fabric jar 被跳过”只是警告时，以最后一份崩溃报告的实际调用帧为准。
  if (e.type === "bad_mod_file" && finalCrash) {
    const reportEx = finalCrash.match(/Description:[^\n]*\n\s*((?:[\w$]+\.)*[\w$]+(?:Exception|Error)):\s*([^\n]*)/);
    const causes = Array.from(finalCrash.matchAll(/^[ \t]*Caused by:\s*((?:[\w$]+\.)*[\w$]+(?:Exception|Error)):\s*([^\n]*)/gm));
    const cause = causes[causes.length - 1];
    const ownerFrame = Array.from(finalCrash.matchAll(/at\s+TRANSFORMER\/([\w.-]+)@([\w.*+~-]+)\/([\w.$]+)/g))
      .find((fm) => !/^(?:minecraft|forge|neoforge|fml|fmlloader|mixin|asm)$/i.test(fm[1]));
    if (reportEx && cause && ownerFrame) {
      e.type = "suspected_mod";
      e.exceptionType = reportEx[1].split(".").pop();
      e.exceptionMsg = reportEx[2].trim().slice(0, 120);
      e.rootCauseType = cause[1].split(".").pop();
      e.rootCauseMsg = cause[2].trim().slice(0, 120);
      e.rootCause = `${e.rootCauseType}: ${e.rootCauseMsg}`;
      e.modId = ownerFrame[1];
      e.modName = ownerFrame[1];
      e.modVersion = ownerFrame[2];
      e.frameMod = ownerFrame[1];
      e.frameModClass = ownerFrame[3];
      e.finalFrameAttribution = true;
      e.suspectPage = "exceptionininitializererror";
      delete e.badModFiles;
    }
  }

  // 最终服务器 tick 直接异常优先于早期 coremod/Mixin 警告；早期记录不能改变已发生的最终崩溃。
  if (finalCrash && e.type && /^mixin/.test(e.type) && /loaded too early/i.test(t)
      && /Description:\s*Exception in server tick loop/i.test(finalCrash)
      && /Description:[\s\S]{0,80}?java\.lang\.NullPointerException:/i.test(finalCrash)) {
    e.type = "server_tick_npe";
    delete e.priority;
    delete e.suspectPage;
    delete e.suspect;
  }

  // ASM 扫描阶段被忽略的库不等于最终崩溃根因。若最终报告明确以缺类终止加载，
  // 改按最终缺类处理，并清除早期 ASM 文件归属，避免把无关 jar 点名成罪魁祸首。
  if (["asm_parse", "zip_corrupt"].includes(e.type) && finalCrash
      && /Description:\s*There was a severe problem during mod loading/i.test(finalCrash)) {
    const finalMissing = finalCrash.match(/(?:LoaderException:\s*java\.lang\.)?NoClassDefFoundError:\s*([\w.$/]+)/i);
    if (finalMissing) {
      e.type = "missing_class";
      e.missingClass = finalMissing[1].replace(/\//g, ".");
      e.missingClassError = "NoClassDefFoundError";
      delete e.suspectPage;
      delete e.priority;
      delete e.asmJar;
      delete e.asmEntry;
      delete e.mcInstalledDep;
      delete e.mcInstalledVersion;
      delete e.mcInstalledJar;
    }
  }

  // 模组事件分发时初始化失败会终止启动；后面的模型加载警告不能替代它。
  const modEventFailure = t.match(/Caught exception during event\s+[^\n]*?for modid\s+([\w.-]+)[\s\S]{0,9000}?((?:[\w$]+\.)*[\w$]*ExceptionInInitializerError):\s*([^\n]*)/i);
  if (modEventFailure && (!e.type || ["model_parse", "invalid_rl", "missing_dep", "missing_class", "bad_mod_file"].includes(e.type))) {
    const scope = t.slice(modEventFailure.index, modEventFailure.index + 9000);
    const ownFrame = Array.from(scope.matchAll(/^[ \t]*at\s+TRANSFORMER\/([\w.-]+)@([\w.+~*-]+)\/([\w.$]+)\.([\w$<>]+)\(/gm))
      .find((f) => f[1].toLowerCase() === modEventFailure[1].toLowerCase());
    const nested = Array.from(scope.matchAll(/Caused by:\s*((?:[\w$]+\.)*[\w$]*(?:Error|Exception)):\s*([^\n]*)/gi)).pop();
    e.type = "mod_init_crash";
    e.modId = modEventFailure[1];
    e.modName = e.modId;
    e.modVersion = ownFrame?.[2] || "";
    e.failureMessage = modEventFailure[0].split("\n")[0].trim();
    e.initCauseClass = nested?.[1] || modEventFailure[2];
    e.initCauseKind = (nested?.[1] || modEventFailure[2]).split(".").pop();
    e.initCauseDetail = (nested?.[2] || modEventFailure[3] || "").trim().slice(0, 220);
    e.initMissingClass = (e.initCauseDetail.match(/^(?:[\w$]+\.)*[\w$]+$/) && /ClassNotFoundException/i.test(e.initCauseKind)) ? e.initCauseDetail : "";
    e.initFrame = ownFrame ? `${ownFrame[3]}.${ownFrame[4]}` : "";
    e.initFrameMod = ownFrame?.[1] || "";
    delete e.priority; delete e.suspectPage; delete e.suspect;
  }

  // 只有在线检查超时、没有最终异常时，异常退出原因仍未确认，不能把网络建议当崩溃根因。
  if ((!e.type || e.type === "net_timeout" || e.type === "process_exit")
      && /io exception while checking (?:patreon|versions):/i.test(t)
      && /Process exited with status:\s*exit code:\s*(?:0x[0-9a-f]+|[1-9])/i.test(t)
      && !/Minecraft Crash Report|Unreported exception thrown|Exception in thread "[^"]+"\s+[\w.$]*(?:Exception|Error):|ReportedException:|\[(?:main\/)?FATAL\]|ModLoadingException|OutOfMemoryError/i.test(t)) {
    e.type = "log_truncated";
    delete e.netError; delete e.netMessage; delete e.netUrl; delete e.netHost;
    delete e.priority; delete e.suspectPage;
  }

  // 最终模块解析异常压过早期缺前置检查；模块名冲突不是普通依赖缺失。
  const finalModuleConflict = t.match(/java\.lang\.module\.ResolutionException:\s*Module\s+([\w.]+)\s+reads more than one module named\s+([\w.]+)/i);
  if (finalModuleConflict) {
    e.type = "module_name_conflict";
    e.moduleName = finalModuleConflict[1];
    e.duplicateModuleName = finalModuleConflict[2];
    e.suspectPage = "resolutionexception";
    delete e.priority;
  }
  const finalModuleSplit = t.match(/java\.lang\.module\.ResolutionException:\s*Modules\s+([\w.]+)\s+and\s+([\w.]+)\s+export package\s+([\w.${}-]+)\s+to module\s+([\w.]+)/i);
  if (finalModuleSplit) {
    e.type = "module_split_package";
    e.splitModA = finalModuleSplit[1];
    e.splitModB = finalModuleSplit[2];
    e.splitPackage = finalModuleSplit[3];
    e.splitTarget = finalModuleSplit[4];
    delete e.priority; delete e.suspectPage;
  }

  // 跳过 Fabric jar 后又因加载器版本不足缺客户端类时，不能继续按坏 jar 模板只列前三个文件。
  if (e.skippedWrongLoader && e.loaderClassMissing) {
    e.type = "version_mismatch";
    delete e.priority;
    delete e.suspectPage;
  }

  // 后段的 native_lib 等规则可能再次覆盖类型；只要最终报告和已抽取的实体 tick 现场一致，就恢复最终崩溃主题。
  if (e.tickDesc && /Description:\s*Ticking (?:block )?(?:entity|player)\b/i.test(finalCrash)
      && ["access_disk", "config_parse", "native_lib"].includes(e.type)) {
    e.type = "ticking_entity";
    delete e.priority;
    delete e.suspectPage;
  }

  // 没有崩溃报告的实时渲染异常也可能以 JSON 警告开场、以明确 Link error 终止。
  // 最终致命着色器错误不能被后面的通用配置优先级重新压回 config_parse。
  if (e.type === "config_parse" && e.shaderLink
      && /Unreported exception thrown|ExceptionInInitializerError/i.test(t)) {
    e.type = "shader";
    delete e.suspectPage;
    delete e.priority;
  }

  // 最终报告已明确某个模组加载失败时，早期共享命名空间扫描猜出的“已安装依赖”不能保留。
  if (e.type === 'mixin' && e.targetClass === 'json' && e.accessorTarget) e.targetClass = e.accessorTarget;
  if (e.ownModIncomplete) {
    delete e.mcInstalledDep;
    delete e.mcInstalledVersion;
    delete e.mcInstalledJar;
    delete e.mcPkgOnlyInError;
  }

  // 最终致命 Mixin 失败可能发生在早期 JNA/类版本警告之后；若前面的通用规则只记录了类型，
  // 在这里按真实失败行补全归属和访问器细节，不能把 CrashAssistant 等后台组件当成根因。
  const finalMixinFailure = /Mixin apply(?: for mod (?:\([\w.-]+\)|[\w.-]+))? failed|Mixin transformation of[\s\S]*?failed|InvalidAccessorException|MixinApplyError|MixinTransformerError|Critical injection failure/i.test(t)
    && /Mixin transformation of[\s\S]*?failed|InvalidAccessorException|MixinApplyError|InvalidInjectionException:?\s*Critical injection failure|\[(?:main\/)?FATAL\]|OpenJDK exited with code\s*:?\s*[1-9]|Process exited with status: exit code: [1-9]/i.test(t);
  // 最终报告里的 Mixin transformation failed 是致命项，前面的 ViaVersion 等错误不能抢走它。
  const finalMixinScope = /Mixin apply(?: for mod (?:\([\w.-]+\)|[\w.-]+))? failed|Mixin transformation of[\s\S]*?failed|InvalidAccessorException|MixinApplyError|MixinTransformerError|Critical injection failure/i.test(finalCrash) ? finalCrash : t;
  if (finalMixinFailure && e.type !== "mod_metadata" && !e.castMixinExtras) {
    const mfCandidates = Array.from(finalMixinScope.matchAll(/Mixin apply(?: for mod (\([\w.-]+\)|[\w.-]+))? failed\s+([\w.$/-]+?\.json):([\w.$]+)/gi));
    const finalMixinTarget = (finalCrash.match(/Mixin transformation of\s+([\w.$]+)\s+failed/i) || [])[1] || "";
    let mf = mfCandidates.filter((x) => !finalMixinTarget || x[0].includes(finalMixinTarget)).pop()
      || (finalMixinScope === t ? mfCandidates.pop() : null);
    if (!mf && finalMixinTarget) mf = Array.from(t.matchAll(/Mixin apply(?: for mod (\([\w.-]+\)|[\w.-]+))? failed\s+([\w.$/-]+?\.json):([\w.$]+)[^\n]*/gi))
      .filter((x) => x[0].includes(finalMixinTarget)).pop() || null;
    const accMatches = Array.from(finalMixinScope.matchAll(/InvalidAccessorException:?\s*No candidates were found matching\s+([\w$]+)\s*[:(]([^\n]*)/gi));
    const acc = accMatches.filter((x) => !mf || x.index >= mf.index).pop() || null;
    // 前面的坏 jar / 缺类规则可能已占住 type；最终 Critical injection failure 仍须补全真实归属。
    const cif = Array.from(finalMixinScope.matchAll(/Critical injection failure:[^\n]{0,1200}?\bin\s+([\w.${}-]+?\.json):([\w.${}-]+)([^\n]*)/gi)).pop();
    if (mf || acc || cif || finalMixinTarget) {
      e.type = "mixin";
      e.suspect = true;
      delete e.priority;
      delete e.suspectPage;
      // 只保留最后一次真实失败对应的字段，不能混入早期另一个 Mixin 的回调或成员。
      for (const key of ["accessorField", "accessorTarget", "accessorKind", "accessorMethod", "accessorDetail", "injectionFailed", "missingMethod", "shadowKind"]) delete e[key];
      if (!cif) delete e.injectConflictKind;
      if (mf) {
        const declaredOwner = (mf[1] || "").replace(/[()]/g, "");
        e.modId = !declaredOwner || /^unknown(?:-owner)?$/i.test(declaredOwner)
          ? mf[2].replace(/\.json$/i, "").replace(/^mixins\./i, "").split(".")[0]
          : declaredOwner;
        e.mixinConfig = mf[2];
        e.mixinName = mf[3];
        const failureLine = finalMixinScope.slice(mf.index).split(/\r?\n/, 1)[0];
        const appliedTarget = failureLine.match(/(?:->\s*|\s+into\s+)([\w.$]+)/i);
        if (appliedTarget) e.targetClass = appliedTarget[1];
        // 当前失败行里的目标才是归属事实；后续报告标题可能复述另一个被转换类。
        if (!mf && finalMixinTarget) e.targetClass = finalMixinTarget;
        // 当前失败才是目标；清除早期其它 Mixin 的“加载太早”字段，避免套错目标类。
        delete e.earlyOthers;
        delete e.targetShort;
        delete e.missingMethod;
        delete e.shadowKind;
        delete e.mixinCallback;
        delete e.mixinDetail;
        const criticalDetail = failureLine.match(/Critical injection failure:\s*([^\n]+)/i);
        if (criticalDetail) {
          e.injectionFailed = true;
          e.mixinDetail = `Critical injection failure: ${criticalDetail[1].trim().slice(0, 500)}`;
        }
        const callbackContext = finalMixinScope.slice(mf.index, mf.index + 1800);
        const redirectCallback = callbackContext.match(/@(?:Redirect|DirectInject|Inject(?:or)?|ModifyArg|ModifyConstant|ModifyVariable|Redirector)\s*(?:annotation on\s+|::)([\w$]+)/i);
        if (redirectCallback) e.mixinCallback = redirectCallback[1];
        const currentMissing = callbackContext.match(/could not find any targets matching '([^']+)'/i);
        if (currentMissing && e.mixinTargetJar) {
          e.missingMethod = currentMissing[1];
          const targetInDetail = callbackContext.match(/could not find any targets matching '[^']+' in ([\w.$/]+)/i);
          if (targetInDetail) e.targetClass = targetInDetail[1].replace(/\.$/, "").replace(/\//g, ".");
        }
        if (e.invalidDescriptor) {
          const descriptorDetail = callbackContext.match(/InvalidInjectionException:\s*(Invalid descriptor[^\n]+)/i);
          if (descriptorDetail) e.mixinDetail = e.mixinCallback
            ? `回调 ${e.mixinCallback} 的方法签名与目标方法不匹配（Invalid descriptor）`
            : "Mixin 回调的方法签名与目标方法不匹配（Invalid descriptor）";
        }
      }
      if (acc) {
        delete e.missingMethod;
        delete e.shadowKind;
        e.mixinException = "InvalidAccessorException";
        e.accessorField = acc[1];
        e.accessorDetail = acc[2].split(/\s+for\s+/i)[0].trim().slice(0, 180);
        const at = acc[2].match(/\bin\s+([\w/$]+)\s+for\s+/i);
        if (at) e.accessorTarget = at[1].replace(/\//g, ".");
        if (e.accessorTarget && !e.mixinTargetVanilla) e.targetClass = e.accessorTarget;
        const am = acc[2].match(/@(?:Accessor|Invoker)\[(\w+)\]::([\w$]+)/i);
        if (am) { e.accessorKind = am[1]; e.accessorMethod = am[2]; }
        const accOwner = acc[2].match(/\bfor\s+([\w.$-]+\.json):([\w.$]+)/i);
        if (accOwner) {
          e.mixinConfig = accOwner[1];
          e.mixinName = accOwner[2];
          const sameFailureLine = mf && !finalMixinScope.slice(mf.index, acc.index).includes("\n");
          if (!mf || (acc.index > mf.index && !sameFailureLine)) {
            e.modId = accOwner[1].replace(/\.json$/i, "").replace(/^mixins\./i, "").split(".")[0];
            delete e.mixinCallback;
            delete e.mixinDetail;
            delete e.injectionFailed;
          }
        }
      }
      if (cif) {
        delete e.accessorField;
        delete e.accessorTarget;
        delete e.accessorKind;
        delete e.accessorMethod;
        delete e.accessorDetail;
        e.injectionFailed = true;
        e.mixinException = "InjectionError";
        e.mixinConfig = cif[1];
        e.mixinName = cif[2];
        if (finalMixinTarget) e.targetClass = finalMixinTarget;
        else delete e.targetClass;
        e.modId = (cif[3].match(/\bfrom mod\s+([\w.-]+?)(?=\s|->|@|\[|:|]|$)/i)?.[1] || cif[1].replace(/\.json$/i, "").replace(/^mixins[._-]?/i, "").replace(/\.mixins?$/i, "")).trim();
        const callback = cif[0].match(/(?:Callback method|Argument modifier method|Redirector|ModifyArg|ModifyConstant|ModifyVariable|Injector)\s+([\w$]+)\s*\(/i);
        if (callback) e.mixinCallback = callback[1];
        const detail = cif[0].match(/failed injection check[^\n]{0,140}/i);
        if (detail) e.mixinDetail = detail[0].trim();
      }
      delete e.missingClass;
    }
  }
  if (/This won['’]t cause any issues to the main game process/i.test(t)) e.nonFatalCompanion = true;

  // 最终报告的首个直接异常及调用帧，压过早期已恢复的文件锁、注册项等警告。
  // 部分启动器只保留 Reported exception 栈而未保存报告标题，此时同样使用最后一段实时异常。
  const liveReportedAnchor = Array.from(t.matchAll(/(?:Reported exception thrown![^\n]*|Unreported exception thrown![^\n]*|Encountered an unexpected exception[^\n]*\n(?:[\w$]+\.)*ReportedException:[^\n]*)/gi)).pop();
  const reportedSource = finalCrash || (liveReportedAnchor ? t.slice(liveReportedAnchor.index) : "")
    || (/IllegalArgumentException:\s*No model for layer/i.test(t) ? t.slice(t.search(/IllegalArgumentException:\s*No model for layer/i)) : "");
  let directReported = reportedSource.match(/(?:Description:[^\n]*\n)?\s*((?:[\w$]+\.)*[\w$]*(?:Exception|Error)):\s*([^\n]*)/i);
  if (directReported && /(?:^|\.)ReportedException$/.test(directReported[1])) {
    const caused = reportedSource.slice(directReported.index + directReported[0].length).match(/Caused by:\s*((?:[\w$]+\.)*[\w$]*(?:Error|Exception)):\s*([^\n]*)/i);
    if (caused) directReported = Object.assign([caused[0], caused[1], caused[2]], { index: directReported.index + directReported[0].length + caused.index });
  }
  const reportedScope = directReported ? reportedSource.slice(directReported.index) : "";
  const reportedFrames = Array.from(reportedScope.slice(0, 5000).matchAll(/^[ \t]*at\s+(?:TRANSFORMER\/([\w.-]+)@([\w.+~-]+)\/|MC-BOOTSTRAP\/[^/]+\/|knot\/\/)?([\w.$]+)\.([\w$<>]+)\(([^\n]*)/gm));
  // 最终实时渲染/纹理/世界生成异常同样压过早期认证、链接和权限警告。
  const renderCompat = reportedScope.match(/The class\s+([\w.$]+)\s+does not implement interface\s+([\w.$]+),\s+which is required for compatibility with\s+([\w.-]+)/i)
    || t.match(/The class\s+([\w.$]+)\s+does not implement interface\s+([\w.$]+),\s+which is required for compatibility with\s+([\w.-]+)/i);
  if (renderCompat && /(?:Rendering|renderParticles|CrashException)/i.test(reportedScope || t)) {
    e.type = "render_mod_incompatible";
    e.renderCompatClass = renderCompat[1];
    e.renderCompatInterface = renderCompat[2];
    e.renderCompatRequiredMod = renderCompat[3];
    e.renderCompatMessage = renderCompat[0].trim();
    const owner = renderCompat[1].split(".");
    e.runtimeMod = owner.length >= 3 ? owner[owner.length - 3] : "";
    e.finalAttributedMod = renderCompat[3];
    e.suspectPage = "illegalargumentexception";
  }
  const reportedCause = reportedScope.match(/Caused by:\s*((?:[\w$]+\.)*[\w$]*(?:Error|Exception)):\s*([^\n]*)/i);
  if (reportedCause && /(?:^|\.)OpenGLException$/.test(reportedCause[1]) && /OpenGL error:\s*\d+/i.test(reportedCause[2])) {
    const handler = handlerModOwner(reportedFrames.map((f) => `${f[3]}.${f[4]}`).join("\n"));
    const xaeroFrame = reportedFrames.find((f) => /^xaero\./i.test(f[3]));
    e.type = "render_opengl_error";
    e.openglError = reportedCause[2].trim().slice(0, 200);
    e.openglFrame = handler || xaeroFrame?.[3] || "";
    e.modId = handler;
    delete e.priority; delete e.suspectPage; delete e.suspect;
  }
  const liveWindowContext = t.match(/(?:java\.lang\.)?IllegalArgumentException:\s*(No window pointer found[^\n]*)/i);
  const glfwWindowFailure = t.match(/Window\$WindowInitFailed:\s*([^\n]*GLFW error[^\n]*)/i);
  const backendContext = t.match(/BackendCreationException:\s*([^\n]*eglChooseConfig[^\n]*)/i);
  if (liveWindowContext || glfwWindowFailure || backendContext || (directReported && /(?:^|\.)IllegalArgumentException$/.test(directReported[1]) && /No window pointer found/i.test(directReported[2]))) {
    e.type = "window_context_failed";
    e.windowContextMessage = (liveWindowContext?.[1] || glfwWindowFailure?.[1] || backendContext?.[1] || directReported?.[2] || "").trim().slice(0, 220);
    e.windowContextRenderer = (t.match(/^Renderer:\s*([^\r\n]+)/im) || [])[1] || "";
    e.windowContextFrame = (t.match(/\bat\s+([\w.$]+\.glfwGetFramebufferSize)\s*\(/) || [])[1] || "";
    e.modId = "";
    delete e.priority; delete e.suspectPage; delete e.suspect;
    if (glfwWindowFailure) e.suspectPage = "opengl-glfw";
  }
  if (directReported && /(?:^|\.)IllegalStateException$/.test(directReported[1]) && /OpenGL error:?\s*\d+/i.test(directReported[2])) {
    const coreGlFrame = reportedFrames.find((f) => /^com\.mojang\.blaze3d\.opengl\.GlDevice$/.test(f[3]) && f[4] === "createBuffer");
    e.type = "render_opengl_error";
    e.openglError = directReported[2].trim().slice(0, 200);
    e.openglDirect = true;
    e.openglFrame = coreGlFrame ? `${coreGlFrame[3]}.${coreGlFrame[4]}` : "";
    e.modId = "";
    delete e.priority; delete e.suspectPage; delete e.suspect;
  }
  if (directReported && /(?:^|\.)IllegalStateException$/.test(directReported[1]) && /Unable to allocate texture of size\s+\d+x\d+/i.test(directReported[2])) {
    e.type = "texture_alloc_failed";
    e.textureAllocation = directReported[2].trim().slice(0, 220);
    e.textureFrame = reportedFrames.find((f) => /NativeImage|GameRenderer/.test(f[3]))?.[3] || "";
    e.textureScreenshot = reportedFrames.some((f) => /GameRenderer/.test(f[3]) && /takeAutoScreenshot/.test(f[4]));
    delete e.priority; delete e.suspectPage; delete e.suspect;
  }
  if (directReported && /(?:^|\.)NegativeArraySizeException$/.test(directReported[1]) && /nbits\s*<\s*0/i.test(directReported[2])) {
    const ownerFrame = reportedFrames.find((f) => !/^(?:java|javax|jdk|sun|net\.minecraft)\./.test(f[3]));
    const ownerJar = ownerFrame?.[5].match(/~\[([^\]\n]+\.jar)/);
    const ownerRow = (ownerJar && parseModList(t).find((r) => r.jar?.toLowerCase() === ownerJar[1].toLowerCase()))
      || parseModList(t).find((r) => r.id && ownerFrame?.[3].toLowerCase().includes(`.${r.id.toLowerCase()}.`));
    e.type = "worldgen_negative_size";
    e.worldgenError = directReported[2].trim().slice(0, 200);
    e.worldgenFrame = ownerFrame ? `${ownerFrame[3]}.${ownerFrame[4]}` : "";
    e.modId = ownerFrame?.[1] || ownerRow?.id || (ownerJar ? modFromJar(ownerJar[1]) : "");
    delete e.priority; delete e.suspectPage; delete e.suspect;
  }
  const attributedFrame = reportedFrames.find((fm) => fm[1] && !/^(?:minecraft|forge|neoforge|fml|fmlloader)$/i.test(fm[1]))
    || reportedFrames.find((fm) => !/^(?:java|javax|jdk|sun|net\.minecraft|net\.minecraftforge|net\.neoforged|net\.fabricmc|org\.spongepowered|com\.google|org\.apache|cpw\.)/i.test(fm[3]))
    || reportedFrames[0];
  if (attributedFrame) {
    const rawJarOwner = attributedFrame[5].match(/\[([\w.-]+):[\w.+~-]+\]/)
      || attributedFrame[5].match(/~\[([\w.-]+)-[\w.+~-]+\.jar/);
    const coreJar = /^(?:client|forge|fmlcore|modlauncher|bootstraplauncher|securejarhandler)[-_]|^\d+\.\d+(?:\.\d+)?[-+]/i;
    const jarOwner = rawJarOwner && !coreJar.test(rawJarOwner[1]) ? rawJarOwner : null;
    e.finalExceptionClass = attributedFrame[3];
    e.finalExceptionMethod = `${attributedFrame[3]}.${attributedFrame[4]}`;
    e.finalAttributedMod = attributedFrame[1] || jarOwner?.[1] || "";
    if (!e.finalAttributedMod && attributedFrame[3]) {
      const parts = attributedFrame[3].split(".");
      const installedIds = new Set(Array.from(t.matchAll(/\|\s*([\w.-]+)\s*\|/g), (x) => x[1].toLowerCase()));
      for (const m of t.matchAll(/^[ \t]*-\s*([\w.-]+)(?:\s|$)/gm)) installedIds.add(m[1].toLowerCase());
      e.finalAttributedMod = parts.slice(1, -1).map((p) => p.toLowerCase()).find((p) => installedIds.has(p)) || "";
    }
    e.finalAttributedFrame = `${attributedFrame[3]}.${attributedFrame[4]}`;
  }
  const modelLayer = /No model for layer/i.test(reportedSource)
    ? Array.from(reportedSource.matchAll(/(?:java\.lang\.)?IllegalArgumentException:\s*No model for layer\s+([\w.:-]+#[^\s]+)/gi)).pop()
    : /Failed to create model for/i.test(reportedSource)
      ? reportedSource.match(/Caused by:\s*java\.lang\.IllegalArgumentException:\s*No model for layer\s+([\w.:-]+#[^\s]+)/i)
      : null;
  if (modelLayer && !["mod_metadata", "class_version"].includes(e.type)) {
    const layer = modelLayer[1];
    const layerScope = reportedSource.slice(modelLayer.index, modelLayer.index + 12000);
    const allLayerFrames = Array.from(layerScope.matchAll(/^[ \t]*at\s+(?:TRANSFORMER\/([\w.-]+)@([\w.+~-]+)\/|knot\/\/|MC-BOOTSTRAP\/[^/]+\/)?([\w.$]+)\.([\w$<>]+)\(([^\n]*)/gm));
    const ownerFrame = allLayerFrames.find((f) => !/^(?:java|javax|jdk|sun|net\.minecraft|net\.minecraftforge|net\.neoforged|net\.fabricmc|org\.spongepowered|com\.google|com\.mojang|cpw|org\.apache|io\.netty)\./i.test(f[3]));
    const mixinFrame = allLayerFrames.find((f) => /pl:mixin:/.test(f[5]));
    const mixinOwner = layerScope.match(/pl:mixin:APP:([\w.-]+\.json):([\w$<>]+)/i);
    e.type = "model_layer_missing";
    e.modelLayer = layer;
    if (mixinOwner) {
      e.mixinConfig = mixinOwner[1];
      e.modelLayerMixin = mixinOwner[2];
    }
    e.modelLayerPriorSsl = /SSLHandshakeException/i.test(t);
    e.modId = ownerFrame?.[1] || (mixinOwner && mixinOwner[1] !== "minecraft" ? mixinOwner[1].replace(/\.json$/i, "").replace(/^mixins[._-]?/i, "").replace(/\.mixins?$/i, "") : "")
      || (layer.split(":")[0] === "minecraft" ? (e.finalAttributedMod || (ownerFrame ? modIdFromClass(ownerFrame[3]) : "")) : layer.split(":")[0]);
    e.modelLayerOwner = e.modId;
    const modelFrame = mixinFrame || ownerFrame;
    if (modelFrame) e.finalAttributedFrame = `${modelFrame[3]}.${modelFrame[4]}`;
    delete e.priority;
    delete e.suspectPage;
  }
  if (directReported && /NullPointerException/i.test(directReported[1]) && /Description:\s*Exception in server tick loop/i.test(reportedSource)
      && /\.onServerTick\(/.test(reportedScope) && /ASMEventHandler/.test(reportedScope)) {
    const frame = reportedScope.match(/^[ \t]*at\s+([\w.$]+)\.([\w$<>]+)\(([^\n]*)/m);
    e.type = 'server_tick_npe';
    e.stClass = frame?.[1] || '';
    e.stMethod = frame?.[2] || '';
    e.stLine = (frame?.[3] || '').replace(/\)[ \t]*$/, '');
    e.stJar = (frame?.[3].match(/\[([^\]]+\.jar)/i) || [])[1] || '';
    const owner = parseModList(t).find((row) => String(row.jar || '').split(/[\\/]/).pop() === e.stJar.split(/[\\/]/).pop());
    e.stMod = owner?.id || packageMod(e.stClass, t);
    e.finalEvidence = { id: 'server-tick-npe', lineNo: (t.slice(0, t.indexOf(directReported[0])).match(/\n/g) || []).length + 1, raw: directReported[0].trim(), kind: 'exception', stage: 'world-tick', severity: 'error', role: 'primary', exception: 'NullPointerException' };
    delete e.priority; delete e.suspectPage;
  }
  if (directReported && /IncompatibleClassChangeError/i.test(directReported[1]) && e.finalAttributedMod) {
    e.type = "linkage";
    e.linkKind = "IncompatibleClassChangeError";
    e.absRaw = `java.lang.IncompatibleClassChangeError: ${directReported[2].trim()}`;
    e.absCallerClass = e.finalExceptionClass;
    e.linkageCallerMod = e.finalAttributedMod;
    e.suspectPage = "incompatibleclasschangeerror";
    delete e.priority;
    delete e.mixinClass;
    delete e.targetClass;
    delete e.suspectMods;
  }
  const languageKey = (finalCrash || t).match(/Caused by:\s*java\.lang\.NullPointerException:\s*No language key provided for\s+([\w.:-]+)/i);
  if (languageKey && languageKey[1].includes("carpet.")) {
    const owner = (finalCrash || t).match(/at\s+knot\/\/([\w.$]+)\.Mod\.onGameStarted/);
    e.type = "language_key_missing";
    e.languageKey = languageKey[1];
    e.modId = owner ? owner[1].split(".").slice(-2, -1)[0] : "";
    const languageFrame = owner ? owner[0].replace(/^[ \t]*at\s+(?:knot\/\/)?/, "").replace(/\($/, "") : "";
    if (languageFrame) e.finalAttributedFrame = languageFrame;
    delete e.priority;
    delete e.suspectPage;
  }
  const corruptJar = finalCrash.match(/at\s+org\.groovymc\.gml\.mappings\.MappingsProvider\.loadLayeredMappings[^\n]*\[([^\]\s]+\.jar)/i);
  if (corruptJar && e.type === "zip_corrupt") {
    e.zipJar = corruptJar[1];
    e.zipJarfile = corruptJar[1];
  }

  // 最终报告的直接 NPE 是实际崩溃根因；早期的链接错误、依赖检查或后台异常不能覆盖它。
  // 只从该 NPE 的真实调用栈取模组，Suspected Mod 仅作为归属线索。
  const reportedNpe = finalCrash.match(/Description:[^\n]*\n\s*(?:Caused by:\s*)?(?:[\w$]+\.)*NullPointerException:\s*([^\n]*)/i);
  let liveNpe = !finalCrash && directReported && /(?:^|\.)NullPointerException$/.test(directReported[1])
    ? Object.assign([directReported[0], directReported[2]], { index: (liveReportedAnchor?.index || 0) + directReported.index })
    : (!finalCrash ? t.match(/Unreported exception thrown![^\n]*\n\s*(?:[\w$]+\.)*NullPointerException:\s*([^\n]*)/i) : null);
  if (!finalCrash && !liveNpe && /Process exited with status:\s*exit code:\s*(?:1|0xffffffff)\b|OpenJDK exited with code\s*:?\s*-?[1-9]/i.test(t)) {
    const npeRe = /(?:java\.lang\.)?NullPointerException:\s*([^\n]*)/gi;
    let nm;
    while ((nm = npeRe.exec(t)) !== null) liveNpe = nm;
  }
  const reportedNestedNpe = !reportedNpe && finalCrash
    ? Array.from(finalCrash.matchAll(/Caused by:\s*(?:[\w$]+\.)*NullPointerException:\s*([^\n]*)/gi)).pop() : null;
  const finalNpe = reportedNpe || reportedNestedNpe || (liveNpe && liveNpe[1] && liveNpe[1].length ? liveNpe : null);
  const npeOwnerScope = finalNpe ? (reportedNpe ? finalCrash : t).slice(finalNpe.index, finalNpe.index + 5000) : "";
  const directNpeOwner = /^[ \t]*at\s+(?!TRANSFORMER\/(?:minecraft|forge|neoforge|fml|fmlloader)@)(?!java\.|javax\.|jdk\.|sun\.|net\.minecraft\.|net\.minecraftforge\.|net\.neoforged\.|net\.fabricmc\.|org\.spongepowered\.|com\.google\.|com\.mojang\.|cpw\.|org\.lwjgl\.)(?:TRANSFORMER\/[\w.-]+@[\w.+~*-]+\/|knot\/\/|MC-BOOTSTRAP\/[^/]+\/)?[\w.$]+\./m.test(npeOwnerScope);
  const rawNpeScope = finalNpe ? (reportedNpe ? finalCrash : t).slice(finalNpe.index, finalNpe.index + 5000) : "";
  const npeContext = finalNpe ? (reportedNpe ? finalCrash : t).slice(Math.max(0, finalNpe.index - 500), finalNpe.index + 5000) : "";
  if (/Description:\s*Exception ticking world/i.test(npeContext) && /net\.minecraft\.world\.ticks\.LevelTicks\./.test(rawNpeScope)) {
    e.npeWorldTick = true;
    e.npeWorldFrame = rawNpeScope.match(/net\.minecraft\.world\.ticks\.LevelTicks\.[\w$<>]+\([^\n]*/i)?.[0] || "net.minecraft.world.ticks.LevelTicks";
  }
  if (finalNpe && e.type !== "ticking_world" && (!e.type || ["linkage", "class_cast", "config_parse", "native_lib", "access_disk", "file_locked", "suspected_mod", "auth_401", "missing_dep", "bad_mod_file", "render_mixin_npe", "mixin", "mod_load_failed"].includes(e.type) || (e.type === "ticking_entity" && directNpeOwner && e.finalAttributedMod && e.finalAttributedMod !== e.tickMod) || (liveNpe && e.type === "model_parse"))) {
    e.type = "runtime_npe";
    e.runtimeLive = !reportedNpe;
    e.runtimeAnchor = (reportedSource.match(/^(?:Reported exception thrown!|Unreported exception thrown!|Encountered an unexpected exception)/im) || [])[1] || "";
    e.npe = finalNpe[1].trim().slice(0, 220);
    e.runtimeDesc = reportedNpe ? ((finalCrash.match(/Description:\s*([^\n]+)/i) || [])[1] || "") : (reportedSource.match(/ReportedException:\s*([^\n]+)/i)?.[1] || "游戏渲染线程");
    const earlierCast = t.match(/ClassCastException:\s*([^\n]+)/i);
    if (earlierCast) e.earlierClassCast = earlierCast[1].trim().slice(0, 220);
    const topNpeFrame = rawNpeScope.match(/^[ \t]*at\s+([^\n]+)/m);
    if (topNpeFrame) e.runtimeFrame = topNpeFrame[1].trim();
    const npeScope = liveNpe
      ? rawNpeScope.split(/\r?\n(?=(?:\[[^\n]+\]\s*)?(?:Caused by:\s*)?(?:[\w$]+\.)*[A-Z][\w$]*(?:Error|Exception):)/).slice(0, 2).join("\n")
      : rawNpeScope;
    const missingConfigMod = (finalNpe[1] || "").match(/Mod with id\s+([\w.-]+)\s+not found in ModList/i);
    if (missingConfigMod) {
      e.configRegistrationMod = missingConfigMod[1];
      const callerFrame = finalCrash.slice(finalNpe.index, finalNpe.index + 5000).match(/^[ \t]*at\s+(?:knot\/\/)?([\w.$]+)\.[\w$<>]+\(/m);
      const installed = parseModList(t).find((row) => row.id && callerFrame?.[1].toLowerCase().includes(`.${row.id.toLowerCase()}.`));
      e.configRegistrationCaller = installed?.id || e.finalAttributedMod || "";
    }
    const sm = finalCrash.match(/Suspected Mods?:\s*\n\s*([^\n]+?)\s*\(([\w.-]+)\), Version:\s*([^\n]+)/);
    if (sm) {
      e.runtimeModName = sm[1].trim();
      e.runtimeMod = sm[2].trim();
      e.runtimeVersion = sm[3].trim();
    }
    const framework = /^(?:java|javax|jdk|sun|net\.minecraft|net\.minecraftforge|net\.neoforged|net\.fabricmc|org\.quiltmc|org\.spongepowered|com\.google|com\.mojang|com\.modrinth|cpw|org\.apache|io\.netty|org\.lwjgl|mio)\./i;
    for (const line of npeScope.split(/\r?\n/)) {
      const fm = line.match(/^[ \t]*at\s+(?:TRANSFORMER\/[\w.-]+@[\w.+~*-]+\/|knot\/\/|MC-BOOTSTRAP\/[^/]+\/)?([\w.$]+)\.([\w$<>]+)\([^)]*\)(.*)$/);
      if (!fm) continue;
      const handler = handlerModOwner(`${fm[1]}.${fm[2]} ${fm[3]}`);
      if (framework.test(fm[1]) && !handler) continue;
      e.runtimeClass = fm[1];
      e.runtimeFrame = `${fm[1]}.${fm[2]}`;
      e.runtimeModConfirmed = true;
      const tagged = fm[3].match(/\[([\w.-]+):([\w.+~-]+)\]/);
      const runtimeJar = fm[3].match(/~\[([\w.-]+)-[\w.+~-]+\.jar/);
      const runtimeTransformer = line.match(/TRANSFORMER\/([\w.-]+)@/);
      if (handler) e.runtimeMod = handler;
      else if (runtimeTransformer) e.runtimeMod = runtimeTransformer[1];
      else if (tagged) {
        e.runtimeMod = tagged[1];
        e.runtimeVersion = e.runtimeVersion || tagged[2];
      } else if (runtimeJar) {
        e.runtimeMod = modFromJar(runtimeJar[1]);
      } else if (!e.runtimeMod) {
        const guessedMod = pickModId(fm[1].split("."));
        const packageRoot = fm[1].split(".")[0];
        const namespaceRoots = /^(?:com|net|org|io|dev|me|cn|top|xyz|moe|github|gitlab)$/i;
        e.runtimeMod = /^(?:feature|api|mod|common|client|server|world|entity|util|utils|core)$/i.test(guessedMod || "") && !namespaceRoots.test(packageRoot)
          ? packageRoot
          : guessedMod;
      }
      break;
    }
    // 普通映射栈只给出包名时，feature/api 等通用包段不是模组 ID；没有真实归属就不点名。
    if (e.runtimeModConfirmed && /^(?:feature|api|mod|common|client|server|world|entity|util|utils|core)$/i.test(e.runtimeMod || "")) {
      delete e.runtimeMod;
      delete e.runtimeModName;
      delete e.runtimeVersion;
      e.runtimeModConfirmed = false;
    }
    if (liveNpe && !reportedNpe && e.finalAttributedMod && !e.runtimeMod && e.runtimeFrame === e.finalAttributedFrame) {
      e.runtimeMod = e.finalAttributedMod;
      e.runtimeModConfirmed = true;
    }
    // 真实调用帧优先于 Suspected Mods 的名称和版本；不能把另一个列在后面的模组版本套到顶帧上。
    if (e.runtimeModConfirmed && e.runtimeMod) {
      const modRows = parseModList(t);
      const row = modRows.find((r) => String(r.id).toLowerCase() === String(e.runtimeMod).toLowerCase())
        || modRows.find((r) => String(r.name).toLowerCase() === String(e.runtimeMod).toLowerCase());
      if (row) {
        e.runtimeMod = row.id || e.runtimeMod;
        e.runtimeModName = row.name || e.runtimeMod;
        e.runtimeVersion = row.version || "";
      } else {
        const suspect = sm && sm[2].trim().toLowerCase() === String(e.runtimeMod).toLowerCase() ? sm : null;
        e.runtimeModName = suspect ? suspect[1].trim() : e.runtimeMod;
        e.runtimeVersion = suspect ? suspect[3].trim() : "";
      }
      if (/\*\.\*|版本.*遮挡|redacted/i.test(e.runtimeVersion || "")) delete e.runtimeVersion;
    }
    // 原版 Window 等框架帧只有同时存在 Mixin 配置与异常类包相互印证时，才采用 Suspected Mods。
    if (!e.runtimeModConfirmed && sm) {
      const suspectScope = finalCrash.slice(sm.index, sm.index + 1800);
      const mixinClass = suspectScope.match(/Mixin class:\s*([\w.$]+)/i)?.[1] || "";
      const ownerPackage = mixinClass.split(".").slice(0, 2).join(".");
      if (ownerPackage.length > 3 && (e.npe || "").includes(`${ownerPackage}.`)) {
        e.runtimeMod = sm[2].trim();
        e.runtimeModName = sm[1].trim();
        e.runtimeModConfirmed = true;
        const firstFrame = rawNpeScope.match(/^[ \t]*at\s+([\w.$]+\.[\w$<>]+)\([^\n]*/m);
        if (firstFrame) e.runtimeFrame = firstFrame[1];
        if (/\*\.\*|版本.*遮挡|redacted/i.test(e.runtimeVersion || "")) delete e.runtimeVersion;
      }
    }
    delete e.priority;
    delete e.suspectPage;
    delete e.suspect;
  }

  // 区块生成/加载异常是服务器实际停止原因；随后 “Exception stopping the server” 的 NPE 只是清理连带异常。
  const chunkGeneration = t.match(/(?:net\.minecraft\.)?class_148:\s*Exception chunk generation\/loading|ReportedException:\s*Exception chunk generation\/loading/i);
  if (chunkGeneration && (!e.type || ["runtime_npe", "model_parse", "invalid_rl"].includes(e.type))) {
    const scope = t.slice(chunkGeneration.index, chunkGeneration.index + 6000);
    const cause = scope.match(/Caused by:\s*((?:[\w$]+\.)*[\w$]*(?:Error|Exception)):\s*([^\n]*)/i);
    const frame = Array.from(scope.matchAll(/^[ \t]*at\s+(?:knot\/\/|TRANSFORMER\/[^/]+\/)?([\w.$]+)\.([\w$<>]+)\(/gm))
      .find((f) => !/^(?:java|javax|jdk|sun|net\.minecraft|net\.fabricmc|org\.spongepowered|com\.google|cpw\.)/i.test(f[1]));
    e.type = "chunk_generation_crash";
    e.chunkCauseClass = cause?.[1] || "java.lang.IllegalStateException";
    e.chunkCauseKind = (cause?.[1] || "java.lang.IllegalStateException").split(".").pop();
    e.chunkCauseDetail = (cause?.[2] || "").trim().slice(0, 220);
    e.chunkCaller = frame ? `${frame[1]}.${frame[2]}` : "";
    delete e.priority; delete e.suspectPage; delete e.suspect;
  }

  // JVM 在游戏启动前加载 -javaagent 失败：这是代理类缺失，不是图形后端或渲染器故障。
  const javaAgentFailure = /FATAL ERROR in native method:\s*processing of -javaagent failed/i.test(t)
    && /ClassNotFoundException:\s*([\w.$]+)/i.test(t);
  if (javaAgentFailure && (!e.type || e.type === "missing_class" || e.type === "class_init")) {
    e.type = "jvm_instrument";
    e.suspectPage = "jvm-instrument-assert";
    delete e.priority;
    const agentClass = t.match(/ClassNotFoundException:\s*([\w.$]+)/i);
    if (agentClass) e.jvmAgentClass = agentClass[1];
    const assertion = t.match(/\*\*\* java\.lang\.instrument ASSERTION FAILED \*\*\*:\s*"([^"]+)"[^\n]*/i);
    if (assertion) e.jvmAgentAssertion = assertion[1];
  }

  // 最终报告直接给出的配置读取异常是真实崩溃根因，早期 401 / Mixin 失败不能替代它。
  const finalConfigEarly = finalCrash && finalCrash.match(/Description:[^\n]*\n\s*java\.lang\.IllegalStateException:\s*Cannot get config value before config is loaded\.?/i);
  if (finalConfigEarly && (!e.type || ["auth_401", "mixin", "registry_object_missing", "concurrent_mod"].includes(e.type))) {
    e.type = "config_early";
    delete e.priority;
    delete e.suspectPage;
    delete e.authError;
    delete e.authPath;
    delete e.signedJwt;
    const configScope = finalCrash.slice(finalConfigEarly.index, finalConfigEarly.index + 6000);
    const configFrames = Array.from(configScope.matchAll(/at\s+TRANSFORMER\/([\w-]+)@[^\n]*?\/([\w.$]+)\.([\w$<>]+)\(/g));
    const cm = configFrames.find((fm) => !/^(?:minecraft|neoforge|forge|fmlcore|fmlloader|bootstraplauncher|securejarhandler)$/i.test(fm[1])) || configFrames[0];
    const handlerOwner = handlerModOwner(configScope);
    if (cm && (handlerOwner || !/^(?:minecraft|neoforge|forge|fmlcore|fmlloader|bootstraplauncher|securejarhandler)$/i.test(cm[1]))) {
      e.modId = handlerOwner || cm[1];
      e.cls = cm[2].split(".").pop();
      e.method = cm[3];
      e.configFrame = `${cm[2]}.${cm[3]}`;
    }
  }

  // 最终 AutoConfig 提供者未注册：早期已捕获的模组初始化缺类不是这次渲染崩溃的根因。
  const finalConfigUnregistered = finalCrash && finalCrash.match(/Description:[^\n]*\n\s*java\.lang\.RuntimeException:\s*Config\s+'class\s+([\w.$]+)'\s+has not been registered/i);
  if (finalConfigUnregistered) {
    const configScope = finalCrash.slice(finalConfigUnregistered.index, finalConfigUnregistered.index + 6000);
    const configClass = finalConfigUnregistered[1];
    const configFrame = configScope.match(/at\s+((?:[\w$]+\.)+[\w$]+)\.client\(/);
    const ownerRows = parseModList(t);
    const owner = ownerRows.find((r) => configClass.toLowerCase().includes(`.${r.id.toLowerCase()}.`))
      || ownerRows.find((r) => configFrame?.[1].toLowerCase().includes(`.${r.id.toLowerCase()}.`))
      || (configClass.toLowerCase().includes(".timeclock.") ? { id: "timeclock", name: "Timeclock" } : null);
    e.type = "config_not_loaded";
    e.configReason = "not_registered";
    e.configClass = configClass;
    e.configMod = owner?.name || owner?.id || "";
    e.configFrame = configFrame?.[1] || "";
    for (const key of ["priority", "suspectPage", "suspect", "modId", "modJar", "initCauseDetail", "missingClass", "missingCallerMod", "deps"]) delete e[key];
  }

  // 最终 shaderc/SPIR-V 初始化失败是渲染库能力问题，OSHI 等系统信息采集警告不能覆盖它。
  const finalShaderc = finalCrash && finalCrash.match(/Caused by:\s*java\.lang\.NullPointerException:\s*A required function is missing:\s*([\w$]+)/i);
  if (finalShaderc && /org\.lwjgl\.util\.shaderc\.SPV/i.test(finalCrash)
      && (!e.type || ["oshi_ffm", "native_lib", "config_parse", "missing_class", "runtime_npe"].includes(e.type))) {
    e.type = "shaderc_native_api";
    e.shadercMissingFunction = finalShaderc[1];
    delete e.priority;
    delete e.suspectPage;
  }

  // 最终 Vulkan 管线编译失败压过启动期间的 401 等后台异常；只记录报告和调用帧里真实出现的管线。
  const finalPipeline = finalCrash && finalCrash.match(/Caused by:\s*java\.lang\.IllegalStateException:\s*(VK_ERROR_\w+:\s*Can['’]t compile pipeline\s+([\w:./-]+))/i);
  if (finalPipeline && (!e.type || ["auth_401", "config_parse", "native_lib"].includes(e.type))) {
    e.type = "render_pipeline_compile";
    e.pipelineError = finalPipeline[1].trim().slice(0, 220);
    e.pipelineId = finalPipeline[2];
    const pipelineFrame = finalCrash.slice(finalPipeline.index, finalPipeline.index + 2500).match(/at\s+([\w.$]+VulkanRenderPipeline)\.([\w$<>]+)\(/i);
    e.pipelineFrame = pipelineFrame ? `${pipelineFrame[1]}.${pipelineFrame[2]}` : "";
    delete e.priority;
    delete e.suspectPage;
    delete e.authError;
    delete e.authPath;
    delete e.signedJwt;
  }

  // 最终启动链缺的是 CustomSkinLoader 自己的接口类时，早期依赖版本检查不是根因。
  const cslFinal = /NoClassDefFoundError:\s*customskinloader\/fake\/itf\/IFakeIResourceManager\$V1/i.test(t)
    && /ClassNotFoundException:\s*customskinloader\.fake\.itf\.IFakeIResourceManager\$V1/i.test(t)
    && /Launching target|CommonLaunchHandler\.runTarget|CommonClientLaunchHandler/i.test(t);
  if (cslFinal && ["version_mismatch", "dep_version_mismatch", "missing_dep", "missing_class", "bad_mod_file", "zip_corrupt", "registry_parse_fail"].includes(e.type)) {
    e.type = "missing_class";
    e.missingClass = "customskinloader.fake.itf.IFakeIResourceManager$V1";
    e.missingClassError = "NoClassDefFoundError";
    e.modId = "customskinloader";
    e.modName = "customskinloader";
    e.ownModIncomplete = true;
    e.missingCallerMod = "customskinloader";
    e.suspectPage = "classnotfound-customskinloader";
    delete e.priority;
    delete e.mcOwner;
    delete e.mcOwnerIssues;
    delete e.mcPkgOnlyInError;
  }
  // 实时缺类栈同时给出调用方和提供方 jar 时，按这两个真实组件判版本/完整性问题，不把建议依赖当根因。
  if (e.missingClass && e.type === "missing_class") {
    const missAt = t.lastIndexOf(`NoClassDefFoundError: ${e.missingClass.replace(/\./g, "/")}`);
    const scope = missAt >= 0 ? t.slice(missAt, missAt + 5000) : finalCrash;
    const jars = Array.from(scope.matchAll(/~\[([^\]\n]+\.jar)(?::|\])/gi)).map((m) => m[1]);
    if (jars.length >= 2 && jars[0] !== jars[1]) {
      const mods = parseModList(t);
      const normJar = (jar) => String(jar).replace(/\.jar$/i, "").replace(/[^a-z0-9]/gi, "").toLowerCase();
      const owner = (jar) => {
        const direct = mods.find((r) => r.jar === jar || String(r.jar).split(/[\\/]/).pop() === jar);
        if (direct) return direct.id;
        const named = mods.filter((r) => {
          const name = normJar(r.name);
          return name.length >= 4 && (normJar(jar).startsWith(name) || name.startsWith(normJar(jar)));
        }).sort((a, b) => normJar(b.name).length - normJar(a.name).length)[0];
        return named?.id || jar.replace(/\.jar$/i, "").replace(/[-_](?:fabric|forge|neoforge|mc)\b.*$/i, "");
      };
      const callerMod = owner(jars[0]);
      const callerListed = mods.some((r) => r.id === callerMod || String(r.jar).split(/[\\/]/).pop() === readableJarName(jars[0]));
      // 首个 jar 可能只是实例目录或启动器包装；没有模组清单支持时不能覆盖真实调用方。
      if (callerListed && !/^(?:minecraft|forge|neoforge|fml|fmlloader|modlauncher|securejarhandler|mio)$/i.test(callerMod)) {
        e.depMismatch = { callerJar: jars[0], callerMod, providerJar: jars[1], providerMod: owner(jars[1]) };
        e.missingCallerMod = callerMod;
        e.missingCallerJar = jars[0];
      }
    }
  }

  // NeoForge 构造多个模组失败时，一次列出全部缺失 API 的调用方，不能只保留第一条。
  const apiFailures = Array.from(t.matchAll(/Failed to create mod instance\. ModID:\s*([\w.-]+)[\s\S]{0,1800}?NoClassDefFoundError:\s*([\w.$/]+)/gi));
  if (apiFailures.length && /Failed to wait for future Mod Construction/i.test(t)) {
    e.type = "api_mismatch";
    e.apiCallers = Array.from(new Set(apiFailures.map((m) => m[1])));
    e.apiClasses = Array.from(new Set(apiFailures.map((m) => m[2].replace(/\//g, "."))));
    e.apiCaller = e.apiCallers.join("、");
    e.apiClass = e.apiClasses[0];
    const providerSeg = e.apiClass.split(".").find((seg) => parseModList(t).some((r) => String(r.id).toLowerCase() === seg.toLowerCase()));
    e.apiDep = providerSeg || "所属模组";
    // 兼容层变换原版 Main 时，调用帧显示 minecraft；缺失类位于已安装兼容层自身，
    // 不能把被变换的 vanilla Main 当成 API 请求方。
    if (e.apiCaller === "minecraft" && providerSeg) e.apiCaller = providerSeg;
    e.apiDepUnknown = !providerSeg;
    e.suspectPage = "classnotfoundexception";
    delete e.priority;
  }
  // 加载器明确列出 [MISSING] 前置且没有后续致命异常时，不按坏 jar 模板推荐删除无关文件。
  if (e.type === "bad_mod_file" && !(e.badJars || []).some((j) => j.kind === "invalid") && /Actual version:\s*['"]?\[MISSING\]/i.test(t)
      && !/Exception in thread|Reported exception thrown|Minecraft Crash Report|Failed to create mod instance|ModLoadingException/i.test(t)) {
    e.type = "missing_dep";
    const missingDep = t.match(/Mod ID:\s*'([\w.-]+)',\s*Requested by:\s*'([\w.-]+)',\s*Expected range:\s*'([^']*)',\s*Actual version:\s*['"]?\[MISSING\]/i);
    if (missingDep) e.missingDep = { id: missingDep[1], requester: missingDep[2], range: missingDep[3] };
    delete e.priority;
    delete e.suspectPage;
    delete e.badModFiles;
  }
  // 没有最终致命异常时，mixin 的“Error loading class” WARN 不能反推缺前置。
  if (e.type === "missing_mixinbooter" && !/Exception in thread|Reported exception thrown|Minecraft Crash Report|Failed to create mod instance|ModLoadingException|\[(?:main\/)?FATAL\]/i.test(t)) {
    delete e.type;
    delete e.priority;
    delete e.suspectPage;
  }
  // 缺 minecraft 本体类不是普通模组前置问题；即使通用缺类规则先命中，也按本体 jar 未加载处理。
  if (e.depGameJarMissing && ["missing_class", "missing_dep", "bad_mod_file", "version_mismatch"].includes(e.type)
      && !(e.type === "version_mismatch" && (e.badJars || []).some((j) => j.kind === "wrongLoader"))) {
    e.type = "game_jar_missing";
    for (const key of ['modId', 'modName', 'finalAttributedMod', 'missingCallerMod', 'depId', 'depRange', 'depActual']) delete e[key];
  }
  if (e.type === "game_jar_missing" || (e.type === "missing_dep" && e.loaderClassMissing)) e.suspectPage = "classnotfound-vanilla-version";
  // SDL 初始化失败只是后续表现；直接 UnsatisfiedLinkError 仍使用本地库页面。
  if (["old_lwjgl_sdl", "sdl_lwjgl_missing"].includes(e.type) && /Description:\s*Loading library SDL/i.test(finalCrash)
      && /UnsatisfiedLinkError:\s*Failed to locate library:\s*libSDL3\.so/i.test(finalCrash)) {
    e.suspectPage = "native-link-libsdl3-so";
  }
  if (e.type === "native_lib" && /imgui-moulberry92/i.test(e.libName || "")
      && /provided by 'axiom'/i.test(finalCrash)) {
    e.libMod = "axiom";
    e.nativeCallerMod = "axiom";
  }
  // 进入世界后的 NVIDIA GL_OUT_OF_MEMORY 不能被已捕获的 JEI 类型转换警告覆盖。
  const gpuOom = t.match(/GL_OUT_OF_MEMORY[^\n]*Failed to allocate memory for buffer data/i)
    || t.match(/VK_ERROR_OUT_OF_DEVICE_MEMORY[^\n]*Failed to create image/i);
  const finalGpuOom = finalCrash.match(/(?:com\.mojang\.blaze3d\.)?GpuOutOfMemoryException:\s*([^\n]+)/i)
    || finalCrash.match(/VK_ERROR_OUT_OF_DEVICE_MEMORY[^\n]*Failed to create image[^\n]*/i);
  if (gpuOom || finalGpuOom) {
    e.type = "gpu_oom";
    e.gpuAllocation = finalGpuOom ? finalGpuOom[0].trim().slice(0, 300) : gpuOom[0].trim();
    const gpuScope = finalGpuOom ? finalCrash.slice(finalGpuOom.index, finalGpuOom.index + 5000) : "";
    const gpuFrame = gpuScope.match(/^[ \t]*at\s+(?:knot\/\/)?(net\.caffeinemc\.mods\.[\w.$]+)\.([\w$<>]+)\(/m);
    if (gpuFrame) {
      e.gpuCaller = `${gpuFrame[1]}.${gpuFrame[2]}`;
      e.modId = "sodium";
    }
    delete e.priority;
    delete e.suspectPage;
  }

  // 可选更新检查失败后进程退出：没有致命 Java 异常，只能报告异常退出，不能把 SSL 更新检查当根因。
  if ((!e.type || e.type === "net_timeout") && e.exitCodeRaw
      && /Mod Menu\/(?:Fabric )?Update Checker/i.test(t) && /SSLHandshakeException/i.test(t)
      && !/Minecraft Crash Report|Unreported exception thrown|Exception in thread|\[(?:main\/)?FATAL\]|ModLoadingException|OutOfMemoryError/i.test(t)) {
    e.type = "process_exit";
    delete e.netError;
    delete e.netMessage;
    delete e.netUrl;
    delete e.netHost;
    delete e.suspectPage;
  }

  // 日志只有 Mixin 的可选类探测 WARN、没有最终异常：保留“日志不完整”的保守结论，不由包名猜模组。
  // 但明确的非零进程退出码仍是终止事实，不能因可选缺类警告降级为“日志截断”。
  const explicitExit = t.match(/Process exited with status:\s*exit code:\s*([\w]+)/i);
  const explicitNonZero = explicitExit && !/^(?:0+|0xffffffff)$/i.test(explicitExit[1]);
  if ((!e.type || e.type === "process_exit") && !explicitNonZero && /Error loading class:/i.test(t) && /Process exited with status:/i.test(t)
      && !/Mod Menu\/(?:Fabric )?Update Checker/i.test(t)
      && !/Exception in thread|Reported exception thrown|Unreported exception thrown|Minecraft Crash Report|Failed to create mod instance|ModLoadingException|\[(?:main\/)?FATAL\]/i.test(t)) {
    e.type = "log_truncated";
    e.logPhase = "boot";
    e.lastStage = (Array.from(t.matchAll(/^.*Error loading class:[^\n]*/gim)).pop() || [""])[0].slice(0, 200);
  }

  // 安装器仍在拆分客户端、日志就结束：没有异常或退出结果，不能把缓存 Miss 当成核心 jar 缺失。
  if (!e.type && !e.exitCode && /MainClass:\s*net\.minecraftforge\.installertools\.ConsoleTool/i.test(t)
      && /(?:Slim|Extra) Cache Miss/i.test(t) && /^[ \t]*(?:Slim|Data|Extra)\s+\S+/m.test(t)
      && !/(?:OpenJDK|Process) exited|Minecraft Crash Report|Exception in thread|Caused by:/i.test(t)) {
    e.incompleteForgeInstall = true;
  }

  const mergedFailure = t.match(/InvalidInjectionException[^\n]*?cannot inject into\s+([\w.$/]+)::([\w$]+)(\([^)]*\))?[\w$]*\s+merged by\s+([\w.$]+)/i);
  if (mergedFailure) {
    e.conflictMixin = mergedFailure[4];
    e.targetClass = mergedFailure[1].replace(/\//g, ".");
    e.mergedTargetMethod = mergedFailure[2];
    e.mergedByRaw = mergedFailure[0].slice(0, 700);
    for (const cfg of mergedFailure[4].split(".").filter((x) => /^[\w-]+$/.test(x))) {
      const skipped = t.match(new RegExp(`@Redirect conflict\\.\\s*Skipping\\s+${cfg}\\.mixins?\\.json[^\\n]*?from mod\\s+([\\w.-]+?)(?=\\s|->|,|$)`, "i"));
      if (skipped) { e.mergedConflictMod = skipped[1]; break; }
    }
  }

  const modifyArgFailure = t.match(/Specified index\s+(\d+)\s+for\s+@ModifyArg\s+is invalid for args\s*\((L[^)]*)\),\s*expected\s+(L[^;]+);\s*on\s+([\w.$/]+)::([\w$<>]+)/i);
  if (modifyArgFailure) {
    e.modifyArgIndex = Number(modifyArgFailure[1]);
    e.modifyArgActual = modifyArgFailure[2];
    e.modifyArgExpected = modifyArgFailure[3];
    e.modifyArgOwner = modifyArgFailure[4];
    e.modifyArgMethod = modifyArgFailure[5];
    const actualArgs = e.modifyArgActual.match(/L([^;]+);/g) || [];
    e.modifyArgActualType = actualArgs[e.modifyArgIndex]?.slice(1, -1).replace(/\//g, ".") || "";
    e.modifyArgExpectedType = e.modifyArgExpected.slice(1).replace(/;$/, "").replace(/\//g, ".");
  }

  // 最终报告的直接异常优先于早期警告和已捕获的后台异常。
  const reportedHead = finalCrash && finalCrash.match(/Description:[^\n]*\n\s*([\w.$]+(?:Error|Exception)):\s*([^\n]*)/i);
  const liveFatal = !finalCrash && (directReported || (() => {
    const m = Array.from(t.matchAll(/(?:java\.lang\.)?(VerifyError|InternalError):\s*([^\n]+)/g)).pop();
    return m ? [m[0], m[1], m[2]] : null;
  })());
  const fatalKind = String(reportedHead ? reportedHead[1] : liveFatal && liveFatal[1] || "").split(".").pop();
  const fatalMessage = reportedHead ? reportedHead[2].trim() : liveFatal && liveFatal[2].trim();
  const fatalScope = reportedHead ? finalCrash.slice(reportedHead.index, reportedHead.index + 7000) : liveFatal ? t.slice((liveReportedAnchor?.index || 0) + liveFatal.index, (liveReportedAnchor?.index || 0) + liveFatal.index + 5000) : "";
  if (fatalKind === "VerifyError") {
    e.type = "verify_error";
    const verifyLocation = (fatalScope.match(/Location:\s*\n?\s*([\w.$/]+)/i) || [])[1] || "";
    e.verifyClass = verifyLocation.replace(/\//g, ".");
    e.verifyLocation = verifyLocation;
    e.verifyMessage = fatalMessage;
    e.verifyHasResourceWarnings = /Failed to load|Missing fallback|配方|JSON/i.test(t);
    const vf = fatalScope.match(/at\s+(?:TRANSFORMER\/[\w.-]+@[^/]+\/)?([\w.$]+)\.([\w$<>]+)\(/);
    if (vf) {
      e.verifyFrame = `${vf[1]}.${vf[2]}`;
      const handler = `${vf[1]}.${vf[2]}`.match(/handler\$[^$]+\$([\w-]+)\$[\w$]+$/)
        || `${vf[1]}.${vf[2]}`.match(/redirect\$[^$]+\$(?:[^$]+\$)*([\w-]+?)_[a-z][\w$]*$/);
      e.verifyOwner = handler ? handler[1] : pickModId((e.verifyClass || vf[1]).split("."));
    }
    delete e.priority; delete e.suspectPage; delete e.suspect;
  }
  const providerCast = (fatalScope || t).match(/InternalError:\s*cannot create instance of ([\w.$]+)\s*:\s*(?:java\.lang\.)?ClassCastException:\s*([\w.$]+) cannot be cast to ([\w.$]+)/i)
    || (fatalMessage && fatalMessage.match(/^cannot create instance of ([\w.$]+)\s*:\s*(?:java\.lang\.)?ClassCastException:\s*([\w.$]+) cannot be cast to ([\w.$]+)/i));
  if (fatalKind === "InternalError" && providerCast) {
    e.type = "provider_internal_cast";
    e.providerClass = providerCast[1];
    e.fromClass = providerCast[2];
    e.toClass = providerCast[3];
    e.providerCastRaw = `InternalError: cannot create instance of ${providerCast[1]} : ClassCastException: ${providerCast[2]} cannot be cast to ${providerCast[3]}`;
    delete e.priority; delete e.suspectPage; delete e.suspect;
  }
  const finalMapBuffer = finalCrash && finalCrash.match(/Description:[^\n]*\n\s*(?:Caused by:\s*)?java\.lang\.IllegalStateException:\s*Failed to map buffer/i);
  if (finalMapBuffer) {
    e.type = "renderpearl_map";
    e.mapError = "java.lang.IllegalStateException: Failed to map buffer";
    e.mapDesc = (finalCrash.match(/Description:\s*([^\n]+)/i) || [])[1] || "";
    delete e.priority; delete e.suspectPage; delete e.glMod;
  }
  const finalEntrypointMissing = finalCrash && finalCrash.match(/provided by '([\w.-]+)' at '([^']+)'[\s\S]{0,6000}?Caused by:\s*java\.lang\.NoClassDefFoundError:\s*([\w.$/]+)/i);
  if (finalEntrypointMissing && /net\/minecraft\/class_\d+|net\.minecraft\.class_\d+/i.test(finalEntrypointMissing[3])) {
    e.type = "mapping_missing_class";
    e.mappingMod = finalEntrypointMissing[1];
    e.mappingEntry = finalEntrypointMissing[2];
    e.missingClass = finalEntrypointMissing[3].replace(/\//g, ".");
    e.missingClassError = "NoClassDefFoundError";
    delete e.priority; delete e.suspectPage; delete e.suspect;
  }
  const nullConfig = reportedNpe && reportedNpe[1].match(/Cannot read field\s+"[^"]+"\s+because\s+"([\w.$]+\.config)"\s+is null/i);
  if (nullConfig) {
    e.type = "config_init_npe";
    e.configClass = nullConfig[1];
    e.npe = reportedNpe[1].trim();
    e.configHasClassVersion = /UnsupportedClassVersionError|Unsupported major\.minor version/i.test(t);
    const cfgScope = finalCrash.slice(reportedNpe.index, reportedNpe.index + 5000);
    const cfgFrames = Array.from(cfgScope.matchAll(/at\s+TRANSFORMER\/([\w.-]+)@[^/]+\/([\w.$]+)\.([\w$<>]+)\(/g));
    const cfgOwner = cfgFrames.find((f) => !/^(?:minecraft|forge|neoforge|fml|fmlloader)$/i.test(f[1]));
    const cfgHandler = cfgScope.match(/handler\$[^$]+\$([\w-]+)\$[\w$]+$/)
      || cfgScope.match(/redirect\$[^$]+\$(?:[^$]+\$)*([\w-]+?)_[a-z][\w$]*$/)
      || cfgScope.match(/from mod ([\w.-]+)/);
    e.modId = cfgHandler ? cfgHandler[1] : cfgOwner ? cfgOwner[1] : "";
    e.runtimeFrame = cfgOwner ? `${cfgOwner[2]}.${cfgOwner[3]}` : "";
    e.runtimeModConfirmed = !!e.modId;
    delete e.priority; delete e.suspectPage; delete e.suspect;
  }
  // 最终报告的直接成员链接错误：早期注册项、依赖检查或后台异常不能替代它。
  const finalMemberTarget = (fatalMessage || "").match(/^'[\w$]+\s+([\w.$]+)\.([\w$<>]+)\(/)
    || (fatalMessage || "").match(/Class\s+([\w.$]+)\s+does not have member field/i);
  if ((fatalKind === "NoSuchMethodError" || fatalKind === "NoSuchFieldError")
      && ((e.type !== "linkage" || !e.hostMod) || /\.api\./i.test(finalMemberTarget?.[1] || ""))) {
    const frame = fatalScope.match(/^[ \t]*at\s+(?:TRANSFORMER\/([\w.-]+)@([\w.+~-]+)\/|knot\/\/|MC-BOOTSTRAP\/[^/]+\/)?([\w.$]+)\.([\w$<>]+)\([^\n]*/m);
    const fw = /^(?:java|javax|jdk|sun|net\.minecraft|net\.minecraftforge|net\.neoforged|net\.fabricmc|org\.quiltmc|org\.spongepowered|com\.google|com\.mojang|cpw|org\.lwjgl)\./i;
    if (frame && !fw.test(frame[3])) {
      const rows = parseModList(t);
      const target = finalMemberTarget;
      const targetClass = target ? target[1] : "";
      const callerSourceJar = readableJarName((t.match(new RegExp(`${frame[3].replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}[^\\n]*?([^/\\\\\\s]+\\.jar)`, "i")) || [])[1] || "");
      const rawRow = Array.from(t.matchAll(/^[ \t]*(?:\[[^\]\n]+\]\s+)?([^|\n]+?)\s*\|\s*([\w.-]+)\s*\|\s*([^|\n]+)/gm))
        .find((r) => r[2].toLowerCase() === frame[1]?.toLowerCase()
          || (r[1].trim() !== "State" && frame[3].toLowerCase().includes(r[2].toLowerCase())));
      const concreteRows = rows.filter((r) => !/^(?:minecraft|forge|neoforge|fmlcore|fmlloader|fabricloader)$/i.test(r.id || ""));
      const callerSegments = frame[3].toLowerCase().split(".").filter((x) => !targetClass.toLowerCase().split(".").includes(x));
      // 类名包含被调用方包（如 quickcraft.litematica）时，不能据此把目标模组误认成调用方。
      const fuzzyCaller = !callerSourceJar && !frame[1] && concreteRows.filter((r) => {
        const stem = modFromJar(r.jar || r.id || "").toLowerCase().replace(/[^a-z0-9]/g, "");
        const callerName = frame[3].split(".").pop().toLowerCase();
        return stem.length >= 5 && callerName.startsWith(stem.slice(0, 5));
      });
      const callerParts = frame[3].toLowerCase().split(".");
      const targetAt = callerParts.findIndex((x) => targetClass.toLowerCase().split(".").includes(x));
      const genericCallerPart = /^(?:com|net|org|io|dev|me|cn|top|xyz|moe|github|client|common|core|api|mods|util|impl|internal|mixin|mod|addon|forge|fabric|neoforge|loader|launch|config)$/;
      const packageCallerId = (targetAt > 0 ? callerParts.slice(0, targetAt).reverse().find((x) => !genericCallerPart.test(x)) : "")
        || callerParts.slice(1, -1).find((x) => concreteRows.some((r) => r.id?.toLowerCase() === x))
        || "";
      const packageCaller = packageCallerId ? { modId: packageCallerId, modName: packageCallerId } : null;
      const row = (frame[1] && concreteRows.find((r) => r.id?.toLowerCase() === frame[1].toLowerCase()))
        || (callerSourceJar && concreteRows.find((r) => r.jar?.toLowerCase() === callerSourceJar.toLowerCase()))
        || concreteRows.find((r) => r.id && callerSegments.includes(r.id.toLowerCase()))
        || (fuzzyCaller?.length === 1 && fuzzyCaller[0])
        || (packageCaller && { id: packageCaller.modId, name: packageCaller.modName, version: "", jar: "" })
        || (callerSourceJar && { id: modFromJar(callerSourceJar), version: (callerSourceJar.match(/-(\d[\w.+-]*)\.jar$/i) || [])[1] || "", jar: callerSourceJar, name: modFromJar(callerSourceJar) })
        || (rawRow && !/^(?:minecraft|forge|neoforge)$/i.test(rawRow[2]) && { id: rawRow[2], version: rawRow[3].trim(), jar: rawRow[1].trim(), name: rawRow[2] });
      const callerVersionLine = row?.id ? t.match(new RegExp(`\\b${row.id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}@([\\w.+-]+)`, "i")) : null;
      const rowVer = row?.version || frame[2] || callerVersionLine?.[1] || "";
      const targetSegments = targetClass.toLowerCase().split(".");
      const targetRow = concreteRows.find((r) => r.id && targetSegments.includes(r.id.toLowerCase()));
      e.memberTargetOwner = targetRow?.id || targetSegments.find((x) => /^[a-z][\w-]+$/.test(x) && !/^(?:com|net|org|io|dev|me|cn|top|xyz|moe|config|client|common|core|api)$/.test(x)) || "";
      e.memberTargetVersion = targetRow?.version || "";
      e.memberTargetClass = targetClass;
      const frameLine = fatalScope.slice(frame.index).split(/\r?\n/, 1)[0];
      const frameJar = readableJarName((frameLine.match(/~\[([^\]\n]+\.jar)/) || [])[1] || "");
      e.type = "final_member_mismatch";
      e.memberKind = fatalKind;
      e.suspectPage = fatalKind === "NoSuchFieldError" ? "nosuchfielderror" : "nosuchmethoderror";
      e.memberRaw = `${fatalKind}: ${fatalMessage}`;
      e.member = fatalMessage;
      e.memberClass = target ? target[1] : "net.minecraft";
      e.memberMethod = target ? target[2] : "";
      e.memberCallerFrame = `${frame[3]}.${frame[4]}`;
      e.memberOwner = row?.id || frame[1] || "";
      e.memberOwnerName = row?.name || e.memberOwner || frame[3].split(".").slice(0, 2).join(".");
      e.memberVersion = rowVer;
      e.memberJar = frameJar || (rows.find((r) => r.id?.toLowerCase() === e.memberOwner?.toLowerCase())?.jar || "");
      // 调用方与目标类可能由同一发布组的不同 jar 提供（如 DH 与 DhApi）。
      // 只有报告里带目标包的真实帧能证明提供方，不能把调用方版本套到目标类上。
      const targetPackage = targetClass.split(".").slice(0, 3).join(".");
      const targetParts = targetClass.split(".");
      const providerFrame = Array.from(t.matchAll(/^[ \t]*at\s+[^\n]*?([\w.$]+)\.[\w$<>]+\([^\n]*(?:~)?\[([^\]\n]+\.jar)/gm))
        .filter((pf) => pf[1].startsWith(`${targetPackage}.`) && readableJarName(pf[2]) !== e.memberJar)
        .sort((a, b) => {
          const common = (parts) => targetParts.findIndex((part, i) => parts[i] !== part);
          return common(b[1].split(".")) - common(a[1].split("."));
        })[0];
      if (providerFrame) {
        const providerJar = readableJarName(providerFrame[2]);
        const providerRow = listedModRows.find((r) => r.jar.replace(/\.jar$/i, "") === providerJar.replace(/\.jar$/i, ""));
        if (providerRow && providerRow.id !== e.memberOwner) {
          e.memberTargetOwner = providerRow.id;
          e.memberTargetVersion = providerRow.version || "";
          e.memberTargetJar = providerJar;
        }
      }
      if (!e.memberTargetJar && /\.api\./i.test(targetClass)) {
        const apiProvider = listedModRows.find((r) => r.id !== e.memberOwner && targetParts.some((part) => part.length >= 5 && `${r.jar} ${r.id} ${r.name}`.toLowerCase().includes(part.toLowerCase())));
        if (apiProvider) {
          e.memberTargetOwner = apiProvider.id;
          e.memberTargetVersion = apiProvider.version || "";
          e.memberTargetJar = apiProvider.jar;
        }
      }
      const mcTarget = rowVer.match(/(?:mc|\+)(1\.\d+(?:\.\d+)?)/i);
      const gameVer = (t.match(/(?:Minecraft\s+)?Version:\s*(1\.\d+(?:\.\d+)?)/i) || t.match(/Loading Minecraft\s+((?:1|26)\.\d+(?:\.\d+)?)/i) || [])[1] || "";
      const suffixTarget = rowVer.match(/-(26\.\d+(?:\.\d+)?)(?:[-+]|$)/i);
      e.memberGameVersion = gameVer;
      e.memberGameTargetVersion = mcTarget ? mcTarget[1] : suffixTarget ? suffixTarget[1] : "";
      e.memberMismatch = !!(gameVer && e.memberGameTargetVersion && gameVer !== e.memberGameTargetVersion);
      delete e.priority; delete e.suspect;
    }
  }

  // Tab-Stats 把同一玩家的 ServerStatsCounter 合并两次，是服务端 tick 中的重复键，不是资源包问题。
  const duplicateStats = finalCrash && finalCrash.match(/IllegalStateException:\s*Duplicate key\s+\{[^\n]*ServerStatsCounter/i);
  if (duplicateStats) {
    const ownerFrame = Array.from(finalCrash.slice(duplicateStats.index, duplicateStats.index + 4000)
      .matchAll(/^[ \t]*at\s+(?:TRANSFORMER\/([\w.-]+)@([\w.+~-]+)\/|knot\/\/)?([\w.$]+)\.([\w$<>]+)\([^\n]*/gm))
      .find((f) => !/^(?:java|javax|jdk|sun|net\.minecraft|net\.minecraftforge|org\.spongepowered|com\.google|cpw)\./.test(f[3]));
    const ownerId = ownerFrame?.[1] || (ownerFrame?.[3].includes(".tabstats.") ? "tabstats" : "");
    const row = parseModList(t).find((r) => r.id?.toLowerCase() === ownerId.toLowerCase());
    e.type = "duplicate_player_stats";
    e.statsOwner = row?.id || ownerId;
    e.statsVersion = row?.version || ownerFrame?.[2] || "";
    e.statsFrame = ownerFrame ? `${ownerFrame[3]}.${ownerFrame[4]}` : "";
    e.statsError = duplicateStats[0].trim();
    delete e.priority; delete e.suspectPage; delete e.suspect;
  }

  // 区块调色板条目缺失会由服务端保存/读取区块抛出；账号 401 和模型警告都不是最终根因。
  const paletteScope = finalCrash || (t.match(/Encountered an unexpected exception[\s\S]*?Missing Palette entry for index\s+\d+[\s\S]{0,12000}/i) || [""])[0];
  const missingPalette = paletteScope.match(/(?:Caused by:\s*)?(?:net\.minecraft\.[\w$]+:\s*)?Missing Palette entry for index\s+(\d+)/i);
  if (missingPalette) {
    e.type = "chunk_palette_missing";
    e.paletteIndex = missingPalette[1];
    delete e.priority; delete e.suspectPage; delete e.suspect;
  }

  // FCL/FCLLibrary 自己的视图类型转换失败不是 Minecraft 模组接口问题。
  const fclUiCast = /MaterialTextView cannot be cast to (?:com\.tungsten\.fcllibrary\.[\w.]+\.)?FCLTextView/i.test(t)
    && /at\s+com\.tungsten\.fcl(?:library)?\./i.test(t);
  if (fclUiCast && !/Loading Minecraft\s+\S+\s+with\s+(?:Fabric|Forge|NeoForge|Quilt)/i.test(t)) {
    e.type = "fcl_ui_crash";
    e.fclUiOperation = (t.match(/at\s+(com\.tungsten\.fcl\.[\w.$]+)\.(onCheckedChanged)\(/i) || [])[1] || "";
    e.fclUiCastRaw = "java.lang.ClassCastException: com.google.android.material.textview.MaterialTextView cannot be cast to com.tungsten.fcllibrary.component.view.FCLTextView";
    delete e.priority; delete e.suspectPage; delete e.suspect;
  }

  // optional dependency 只是版本建议；没有致命异常时不能把启动截断归因于它。
  const optionalDeps = Array.from(t.matchAll(/Unsupported installed optional dependencies:[\s\S]{0,1200}?Mod ID:\s*'([\w.-]+)',\s*Requested by:\s*'([\w.-]+)',\s*Expected range:\s*'([^']*)',\s*Actual version:\s*'([^']+)'/gi))
    .map((m) => ({ id: m[1], requester: m[2], range: m[3], actual: m[4] }));
  if (optionalDeps.length && !/Exception in thread|Reported exception thrown|Unreported exception thrown|Minecraft Crash Report|Failed to create mod instance|ModLoadingException|\[(?:main\/)?FATAL\]/i.test(t)) {
    e.type = "optional_dependency_warning";
    e.optionalDeps = optionalDeps;
    delete e.priority; delete e.suspectPage; delete e.suspect;
  }

  // 已进入游戏且没有最终致命异常：图形后端回退和 GL 显存警告不能继续标成崩溃实体。
  if (["vulkan_missing", "gpu_oom", "net_timeout"].includes(e.type) && e.worldEntered
      && !finalCrash && !liveReportedAnchor && !/OpenJDK exited with code\s*:?\s*(?!0\b|130\b|143\b)-?\d+|Process exited with status:\s*exit code:\s*(?!0\b)-?\d+|Reported exception thrown|Unreported exception thrown|Mixin apply[^\n]*failed/i.test(t)) {
    delete e.type;
    delete e.suspectPage;
    delete e.priority;
  }

  if (e.type === "mixin_early_load") {
    const early = t.match(/Critical problem:\s*([\w.$/-]+?\.json):([\w.$]+)\s+(?:from (?:mod|owner)\s+([\w.-]+)\s+)?target\s+([\w.$]+)\s+was loaded too early/i);
    if (early) {
      e.mixinConfig = early[1]; e.mixinName = early[2]; e.modId = early[3] || early[1].replace(/\.json$/i, "").replace(/^mixins\./i, "").split(".")[0];
      e.targetClass = early[4];
    }
  }
  // 旧版实时栈没有 TRANSFORMER 前缀时，注册项命名空间与自身调用包一致可确认是模组自身注册缺失。
  if (e.type === "registry_object_missing" && e.regObject?.includes(":") && !e.regMod) {
    const ns = e.regObject.split(":")[0].toLowerCase();
    const foundJar = t.match(new RegExp(`Found mod file\\s+([^\\s"\\n]*${ns.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}[^\\s"\\n]*\\.jar)`, "i"));
    const row = parseModList(t).find((r) => r.id?.toLowerCase() === ns)
      || (foundJar && { id: ns, jar: foundJar[1].split(/[\\/]/).pop(), name: ns, version: (foundJar[1].match(/-(\d[\w.+-]*)\.jar$/i) || [])[1] || "" });
    const callerPkg = (e.regClass || "").toLowerCase().split(".");
    const callerMatchesNamespace = callerPkg.join("").includes(ns.replace(/[^a-z0-9]/g, ""));
    if (row && callerMatchesNamespace) {
      e.regMod = row.id;
      e.regJar = row.jar || "";
      e.regInGame = false;
    }
  }

  // 最终 FATAL 的必需依赖要求压过可选依赖版本建议和其它已跳过的 jar。
  const earlyFatal = !finalCrash && !liveReportedAnchor && t.match(/ModLoadingException:\s*Mod[\s\S]{0,400}?or above/i);
  if (earlyFatal) {
    const allRows = Array.from(t.matchAll(/Mod ID:\s*'([\w.-]+)',\s*Requested by:\s*'([\w.-]+)',\s*Expected range:\s*'([^']*)',\s*Actual version:\s*'([^']*)'/gi))
      .map((m) => ({ id: m[1], modId: m[2], range: m[3], actual: m[4] }));
    const rows = allRows.filter((r) => r.actual === "[MISSING]" && earlyFatal[0].toLowerCase().includes(r.id.toLowerCase()));
    const root = rows[0];
    if (root) {
      e.type = "missing_dep";
      e.deps = rows;
      e.modId = root.modId;
      e.modName = root.modId;
      e.depId = root.id;
      e.depRange = root.range;
      e.earlyFatal = earlyFatal[0].trim();
      delete e.depWrong;
      delete e.priority; delete e.suspectPage; delete e.suspect;
    }
  }

  // 已安装但版本不符的前置不能被“Fabric jar 被跳过”的坏文件分类覆盖。
  const installedDepMismatch = /Mod ID:\s*'([\w.-]+)',\s*Requested by:\s*'([\w.-]+)',\s*Expected range:\s*'([^']*)',\s*Actual version:\s*'([^']+)'/i.exec(t);
  if (installedDepMismatch && installedDepMismatch[3].trim() && installedDepMismatch[4] !== "[MISSING]"
      && !e.ownModIncomplete && ["bad_mod_file", "missing_dep", "missing_class"].includes(e.type)
      && !/^(?:forge|neoforge|fabricloader|java|minecraft)$/i.test(installedDepMismatch[1])
      && !/Minecraft Crash Report|Exception in thread|Reported exception thrown/i.test(t)) {
    e.type = "dep_version_mismatch";
    e.modId = installedDepMismatch[2]; e.depId = installedDepMismatch[1];
    e.depRange = installedDepMismatch[3]; e.current = installedDepMismatch[4];
    e.depActual = installedDepMismatch[4];
    e.deps = [{ id: installedDepMismatch[1], modId: installedDepMismatch[2], range: installedDepMismatch[3], actual: installedDepMismatch[4], missing: false, status: "version_mismatch" }];
    e.secondarySkippedJars = Array.from(new Set(Array.from(t.matchAll(/File\s+([^\r\n]+?\.jar)\s+is a Fabric mod and cannot be loaded/gi)).map((m) => m[1].split(/[\\/]/).pop())));
    delete e.priority; delete e.suspectPage;
  }
  // Fabric 解析器的本地化“更多信息”包含全部冲突；保留完整集合而非第一条前置。
  if (/HARD_DEP|NEG_HARD_DEP/.test(t) && /Immediate reason:/.test(t)) {
    const issues = [];
    const structuredFixRows = Array.isArray(e.fixReplace) ? e.fixReplace : e.fixReplace ? [e.fixReplace] : [];
    const parsedFixRows = parseFixReplace(t, true);
    // 中文 Fix 还保留每条真实 installed 版本和“任意版本”的 peers 约束；结构化摘要不能丢掉它们。
    const fixRows = parsedFixRows.length ? parsedFixRows.map((row) => {
      const structured = structuredFixRows.find((x) => x.id === row.id) || {};
      return { ...row, ...structured };
    }) : structuredFixRows;
    if (fixRows.length === 1) e.fixReplace = Array.isArray(e.fixReplace) ? fixRows : fixRows[0];
    else if (fixRows.length > 1) e.fixReplace = fixRows;
    for (const m of t.matchAll(/模组 '(.+?)' \(([\w.-]+)\)(?:\s+([\w.+-]+))?\s+需要\s+模组 '([^']+)' \(([\w.-]+)\)\s+的\s+([^\n，。]+?)(?:，?但已经安装了的版本\s+([\w.+/-]+)\s+不对|，?但没有安装它)/g)) {
      issues.push({ requester: m[2], requesterName: m[1], requesterVersion: m[3] || "", target: m[5], targetName: m[4], range: m[6].trim(), actual: m[7] || "[MISSING]", relation: "requires" });
    }
    for (const m of t.matchAll(/模组 '(.+?)' \(([\w.-]+)\)(?:\s+([\w.+-]+))?\s+需要\s+(?:模组\s+)?([\w.-]+)\s+的\s+([^，。\n]+?)，?但没有安装它/g)) {
      issues.push({ requester: m[2], requesterName: m[1], requesterVersion: m[3] || "", target: m[4], targetName: m[4], range: m[5].trim(), actual: "[MISSING]", relation: "requires" });
    }
    for (const m of t.matchAll(/模组 '(.+?)' \(([\w.-]+)\)(?:\s+[\w.+-]+)?\s+与\s+模组 '(.+?)' \(([\w.-]+)\)\s+的\s+([^，。\n]+?)\s+不兼容，但已经安装了的版本是\s+([\w.+-]+)/g)) {
      issues.push({ requester: m[2], requesterName: m[1], target: m[4], targetName: m[3], range: m[5].trim(), actual: m[6], relation: "breaks" });
    }
    for (const m of t.matchAll(/模组 '([^']+)' \(([\w.-]+)\)\s+([\w.+-]+)\s+需要\s+(?:模组\s+)?'Minecraft' \(minecraft\) 的\s+([^\n]+?)，?但已经安装了的版本\s+([\w.+-]+)\s+不对/g)) {
      issues.push({ requester: m[2], requesterName: m[1], requesterVersion: m[3], target: "minecraft", targetName: "Minecraft", range: m[4].trim(), actual: m[5], relation: "requires" });
    }
    // Java 的本地化句子不带“模组”前缀，但仍是和其它 HARD_DEP 同批的环境约束。
    for (const m of t.matchAll(/模组 '(.+?)' \(([\w.-]+)\)(?:\s+([\w.+-]+))?\s+需要 'OpenJDK 64-Bit Server VM' \(java\) 的\s+([^，。\n]+?)，?但已经安装了的版本\s+([\w.+-]+)\s+不对/g)) {
      issues.push({ requester: m[2], requesterName: m[1], requesterVersion: m[3] || "", target: "java", targetName: "Java", range: m[4].trim(), actual: m[5], relation: "requires" });
    }
    // 英文 Unmet dependency listing 保留完整名称、真实 actual 和全部跨版本模组；不能只读机器行的首条。
    for (const m of t.matchAll(/-\s*Mod '([^']*)' \(([\w.-]+)\)\s+(\S+)\s+requires\s+(.+?)\s+of\s+(?:mod )?'[^']*' \(([\w.-]+)\), but only the wrong version is present:\s*([\w.+-]+)!/g)) {
      const requirement = m[4].trim();
      const later = requirement.match(/^version\s+(\S+)\s+or later$/i);
      const anyVersion = requirement.match(/^any\s+(.+?)\s+version$/i);
      const exactVersion = requirement.match(/^version\s+(\S+)$/i);
      const range = later ? `>=${later[1]}` : anyVersion ? anyVersion[1] : exactVersion ? exactVersion[1] : requirement;
      issues.push({ requester: m[2], requesterName: m[1], requesterVersion: m[3], target: m[5], targetName: m[5], range, actual: m[6], relation: "requires" });
    }
    const actualById = new Map(issues.filter((x) => x.actual !== "[MISSING]").map((x) => [x.target, x.actual]));
    const environment = t.match(/Loading Minecraft\s+([\w.+-]+)\s+with Fabric Loader\s+([\w.+-]+)/i);
    if (environment?.[1]) actualById.set("minecraft", environment[1]);
    if (environment?.[2]) actualById.set("fabricloader", environment[2]);
    // 先收集全部互斥方的真实安装版本，再处理 requires；日志顺序可能是 HARD_DEP 在前、NEG_HARD_DEP 在后。
    // ROOT_FORCELOAD_SINGLE 是加载器最终选中的真实安装版本；NEG_HARD_DEP 的版本只是被排除声明。
    for (const m of t.matchAll(/ROOT_FORCELOAD_SINGLE\s+([\w.-]+)\s+([\w.*+~-]+)/g)) actualById.set(m[1], m[2]);
    for (const m of t.matchAll(/NEG_HARD_DEP\s+([\w.-]+)\s+([\w.*+~-]+)\s+\{([^}]+)\}/g)) {
      if (!actualById.has(m[1])) actualById.set(m[1], m[2]);
    }
    // Fix 的 - 子项可能记录目标模组的真实安装版本（如 Open Parties 0.25.8）。
    for (const row of fixRows) for (const peer of row.peers || []) {
      if (peer.version && /\d/.test(peer.version) && !actualById.has(peer.id)) actualById.set(peer.id, peer.version);
    }
    for (const m of t.matchAll(/(HARD_DEP(?!_)|NEG_HARD_DEP)\s+([\w.-]+)\s+([\w.*+~-]+)\s+\{([^}]+)\}/g)) {
      // HARD_DEP 左侧是已安装的要求方；NEG_HARD_DEP 左侧可能是被排除的声明版本，不能一律当 actual。
      if (/^HARD_DEP$/.test(m[1]) && !actualById.has(m[2])) actualById.set(m[2], m[3]);
      for (const d of m[4].matchAll(/(depends|breaks)\s+([\w.-]+)\s*@\s*\[([^\]]+)\]/g)) {
        if (!issues.some((x) => x.requester === m[2] && x.target === d[2] && x.relation === (d[1] === "breaks" ? "breaks" : "requires"))) {
          const replacements = fixRows.filter((x) => x.id === d[2]);
          const replacement = replacements[0];
          const actual = actualById.get(d[2]) || replacement?.from || "[MISSING]";
          const mustReplace = !!replacement && !issues.some((x) => x.requester === m[2] && x.target === d[2]);
          const position = /^\*$/.test(d[3].trim()) ? "in" : rangePosition(d[3], actual);
          // breaks 排除的是区间内版本；requires 不满足的是区间外版本，二者判定方向相反。
          const violated = d[1] === "breaks" ? position === "in" : ["low", "high"].includes(position);
          if (actual === "[MISSING]" || mustReplace || violated) issues.push({ requester: m[2], requesterName: m[2], requesterVersion: m[3], target: d[2], targetName: d[2], range: d[3], actual, relation: d[1] === "breaks" ? "breaks" : "requires", replacementVersion: replacement?.want || "" });
        }
      }
    }
    if (issues.length) {
      for (const issue of issues) {
        if (actualById.has(issue.target)) issue.actual = actualById.get(issue.target);
      }
      e.dependencyIssues = Array.from(new Map(issues.map((x) => [`${x.requester}:${x.target}:${x.range}:${x.actual}:${x.relation}`, x])).values());
      for (const conflict of e.conflicts || []) {
        const issue = e.dependencyIssues.find((x) => x.relation === "breaks" && x.requester === conflict.aId && x.target === conflict.bId);
        if (issue) conflict.installed = issue.actual;
      }
      e.modIncompatibilities = e.dependencyIssues.filter((x) => x.relation === "breaks");
      const requiresIssues = e.dependencyIssues.some((x) => x.relation === "requires");
      // 已明确判为 Fabric 成对互斥时，即使同时存在普通 requires，也保留该结论；
      // 只有原本的坏 jar / 通用依赖冲突才升级为完整组合模板。
      const onlyMinecraftRequires = e.dependencyIssues.every((x) => /^minecraft$/i.test(x.target));
      const installedLoaderIssue = e.dependencyIssues.some((x) => /^fabricloader$/i.test(x.target) && x.actual !== "[MISSING]");
      const explicitMissingText = /但没有安装它|which is missing/i.test(t);
      const conflictUpgrade = ["bad_mod_file", "dep_version_mismatch"].includes(e.type)
        || (e.type === "fabric_conflict" && (e.modIncompatibilities.length > 1 || explicitMissingText))
        || (["missing_dep", "loader_too_old"].includes(e.type) && fixRows.length > 1 && e.dependencyIssues.some((x) => /^(?:minecraft|fabric-api)$/i.test(x.target)))
        || (e.type === "fabric_conflict" && installedLoaderIssue && fixRows.length > 0);
      if (e.type !== "game_jar_missing" && !(e.type === "fabric_version_mismatch" && onlyMinecraftRequires) && requiresIssues
          && (conflictUpgrade || (["missing_dep", "fabric_version_mismatch"].includes(e.type) && installedLoaderIssue))
          && !/Minecraft Crash Report|Exception in thread|Reported exception thrown|\[(?:main\/)?FATAL\][^\n]*(?:Exception|Error):/i.test(t)) e.type = "dep_version_mismatch";
      // 纯 MISSING requires 是缺前置，不是已安装版本互斥；Fix 的安装目标仍要保留。
      const pureMissing = e.dependencyIssues.length > 0 && e.dependencyIssues.every((x) => x.relation === "requires" && x.actual === "[MISSING]");
      if (pureMissing) {
        e.type = "missing_dep";
        e.missingDepRows = e.dependencyIssues.map((x) => ({ id: x.target, modId: x.requester, range: x.range, actual: x.actual }));
        const additions = [
          ...fixRows.filter((x) => e.dependencyIssues.some((d) => d.target === x.id)).map((x) => `${x.id}${x.want ? ` ${x.want}` : ""}`),
          ...Array.from(t.matchAll(/Fix:\s*add\s*\[[^\n]*?add:([\w.-]+)\s+([\w.+/-]+)/gi)).map((m) => `${m[1]} ${m[2]}`),
        ];
        const knownFixTargets = new Set((e.fixAdd || []).map((item) => String(item).split(/\s+/)[0]));
        if (additions.length) e.fixAdd = Array.from(new Set([...(e.fixAdd || []), ...additions.filter((item) => !knownFixTargets.has(String(item).split(/\s+/)[0]))]));
        delete e.conflicts; delete e.depWrong;
      }
      delete e.priority; delete e.suspectPage;
    }
  }
  const explicitModConflict = t.match(/Mod '([\w.-]+)' is incompatible with '([\w.-]+)', versions:\s*'([^']+)'; Version found:\s*'([^']+)'/i);
  const languageNeed = t.match(/Missing language ([\w.-]+) version \[([\w.]+),\) wanted by ([^\r\n]+)/i);
  if (languageNeed && !e.languageNeed) {
    e.languageNeed = { provider: languageNeed[1], minimum: languageNeed[2], requester: languageNeed[3].replace(/,\s*found\s+[\w.+-]+$/i, "").trim() };
    const found = languageNeed[3].match(/,\s*found\s+([\w.+-]+)[ \t]*$/i);
    if (found) e.languageNeed.actual = found[2];
  }
  if (e.languageNeed && !e.languageNeed.actual) {
    const found = t.match(/Missing language\s+[\w.-]+\s+version\s+\[[\w.]+,\)[^\r\n]*?\bfound\s+([\w.+-]+)/i);
    if (found) e.languageNeed.actual = found[1];
  }
  if (launchedOk && e.type === "config_parse" && !finalCrash) {
    e.warningOnly = true;
    e.resourceDataWarning = /GsonHelper|Failed to parse (?:recipe|loot)|Couldn't load certain entries|Loot(?:Table|Data)Exception/i.test(t);
    if (e.resourceDataWarning) e.suspectPage = "data-parse-general";
    e.auth401Warning = /InvalidCredentialsException:\s*Status:\s*401\b/i.test(t);
  }
  if (explicitModConflict && languageNeed) {
    e.type = "fatal_mod_combo";
    e.languageNeed = { provider: languageNeed[1], minimum: languageNeed[2], requester: languageNeed[3].replace(/,\s*found\s+[\w.+-]+$/i, "").trim() };
    e.explicitConflict = { a: explicitModConflict[1], b: explicitModConflict[2], incompatible: explicitModConflict[3], actual: explicitModConflict[4] };
    e.secondarySkippedJars = Array.from(new Set(Array.from(t.matchAll(/File\s+([^\r\n]+?\.jar)\s+is a Fabric mod and cannot be loaded/gi)).map((m) => m[1].split(/[\\/]/).pop())));
    delete e.priority; delete e.suspectPage; delete e.suspect;
  }
  if (e.type === "missing_class" && e.missingClassError === "NoClassDefFoundError" && e.ownModIncomplete && !e.depGameJarMissing && !e.loaderClassMissing) e.suspectPage = e.missingCallerMod === "customskinloader" ? "classnotfound-customskinloader" : "noclassdeffounderror";
  if (e.type === "gl_framebuffer" && (e.glMod === "minecraft" || /^com\.mojang\.blaze3d\.pipeline\./.test(e.glCaller || ""))) {
    delete e.glMod;
    e.fbCallerVanilla = true;
    const realCaller = (finalCrash || t).match(/at\s+TRANSFORMER\/([\w.-]+)@[^\n]*?enableStencil\(/i);
    if (realCaller && !/^(?:minecraft|forge|neoforge)$/i.test(realCaller[1])) e.glMod = realCaller[1];
  }
  if (e.type === "native_crash" && /^(?:org|com|net|java|javax|jdk|sun)(?:\.|$)/i.test(e.jitTopPackage || "")) {
    e.jitFrame = false; e.jitCompiler = ""; e.jitTopPackage = "";
  }

  // 直接异常比 Ticking player / entity 的包装描述更具体；FoodList 的缺失能力不是附近实体坏了。
  const foodFailure = (finalCrash || t).match(/^[ \t]*(?:Caused by:\s*)?(?:[\w$]+\.)*FoodList\$FoodListNotFoundException:\s*([^\n]+)/im);
  if (foodFailure) {
    e.type = "foodlist_capability";
    e.foodCapabilityError = foodFailure[1].trim().slice(0, 220);
    e.modId = e.finalAttributedMod || e.tickMod || e.runtimeMod || "solcarrot";
    e.runtimeMod = e.modId;
    e.tickDesc = (finalCrash.match(/Description:\s*([^\n]+)/i) || [])[1] || e.tickDesc || "";
    delete e.priority;
    e.suspectPage = "foodlist-foodlistnotfoundexception";
  }

  // 所有图形后端都创建失败是窗口初始化根因，不能被通用进程退出规则写成 JVM 参数问题。
  if (/Window\$WindowInitFailed:\s*No supported graphics backend was found/i.test(t)) {
    e.type = "graphics_backend";
    delete e.priority;
    e.suspectPage = "opengl-glfw";
  }

  // 显示创建失败后的 OpenGlHelper 空指针只是连带结果，不能作为独立根因。
  if (/Couldn['’]t set pixel format|Failed to create Display window/i.test(t)
      && /(?:NullPointerException:\s*Initializing game|No context is current)/i.test(finalCrash || t)) {
    e.type = "lwjgl_pixel_format";
    e.pixelFormatError = (t.match(/org\.lwjgl\.LWJGLException:\s*([^\n]+)/i) || [])[1] || "Failed to create Display window";
    delete e.priority;
    e.suspectPage = "lwjgl-pixel-format";
  }

  // 核心文件缺失发生在依赖检查之前；后面的 [MISSING] / 模组版本要求都是级联结果。
  const requiredFile = t.match(/Failed to find required file\s+([^\n]+?\.jar)/i);
  const missingClasspathJar = t.match(/Class path entries reference missing files:\s*([^\n]+?\.jar)/i);
  if ((requiredFile || missingClasspathJar)
      && (!e.type || ["missing_dep", "dep_version_mismatch", "version_mismatch", "env_version_mismatch", "bad_mod_file", "missing_class", "process_exit", "log_truncated", "core_jar_missing"].includes(e.type))) {
    e.type = "core_jar_missing";
    e.corePath = (requiredFile || missingClasspathJar)[1].trim();
    e.coreKind = missingClasspathJar ? "fabric" : "neoforge";
    e.coreFile = e.corePath.split(/[\\/]/).pop();
    delete e.priority;
    e.suspectPage = "launcher-game-not-found";
    if (!e.coreKind) e.suspectPage = "launcher-game-not-found";
  }
  // Forge 自身 relauncher 接口缺失且调用栈来自 Forge/LaunchWrapper 时，是安装混杂，不是某个模组缺类。
  if (/NoClassDefFoundError:\s*net\/minecraftforge\/fml\/relauncher\/IFMLLoadingPlugin/i.test(t)
      && /cpw\.mods\.fml\.relauncher\.CoreModManager\.loadCoreMod/i.test(t)) {
    const forgeJar = t.match(/\[(forge-[\w.+-]+\.jar)(?::|\])/i);
    e.type = "core_jar_missing";
    e.coreKind = "forge-loader";
    e.coreClass = "net.minecraftforge.fml.relauncher.IFMLLoadingPlugin";
    e.coreFile = forgeJar ? forgeJar[1] : "Forge 核心 jar";
    e.corePath = e.coreFile;
    delete e.missingClass;
    delete e.priority;
    e.suspectPage = "classnotfound-vanilla-version";
  }

  // 旧版 MixinBooter 不记录配置所属 mod；包名、配置名与已加载模组表相互印证时才补归属。
  if (e.type === "mixin" && (!e.modId || e.modId === "unknown-owner")
      && /mixins\.celeritas\.json/i.test(t) && /org\.taumc\.celeritas\.[\w.$]*RenderGlobalMixin/i.test(t)
      && /\|\s*embeddiumlegacy\s*\|/i.test(t)) {
    e.modId = "embeddiumlegacy";
  }

  // 早期 Mixin 可能已经填过 injectionFailed；所有优先级裁决后，最终 apply 失败行仍须校正目标和归属。
  if (finalMixinFailure && e.type === "mixin") {
    const applied = Array.from(finalMixinScope.matchAll(/Mixin apply(?: for mod (\([\w.-]+\)|[\w.-]+))? failed\s+([\w.$/-]+?\.json):([\w.$]+)[^\n]*/gi)).pop();
    const finalCif = Array.from(finalMixinScope.matchAll(/Critical injection failure:[^\n]{0,1200}?\bin\s+([\w.${}-]+?\.json):([\w.${}-]+)([^\n]*)/gi)).pop();
    const laterAccessor = Array.from(finalMixinScope.matchAll(/InvalidAccessorException:?\s*No candidates were found matching\s+([\w$]+)\s*[:(]([^\n]*)/gi))
      .find((x) => !applied || (x.index > applied.index && finalMixinScope.slice(applied.index, x.index).includes("\n")));
    if (laterAccessor) {
      const owner = laterAccessor[2].match(/\bfor\s+([\w.$-]+\.json):([\w.$]+)/i);
      if (owner) {
        e.mixinConfig = owner[1];
        e.mixinName = owner[2];
        e.modId = owner[1].replace(/\.json$/i, "").replace(/^mixins\./i, "").split(".")[0];
        e.accessorField = laterAccessor[1];
      }
    } else if (applied && !(finalCif && finalCif.index > applied.index)) {
      const target = applied[0].match(/(?:->\s*|\s+into\s+)([\w.$]+)/i);
      if (target) e.targetClass = target[1];
      const appliedOwner = (applied[1] || "").replace(/[()]/g, "");
      e.mixinConfig = applied[2];
      e.mixinName = applied[3];
      if (!appliedOwner || /^unknown(?:-owner)?$/i.test(appliedOwner)) e.modId = applied[2].replace(/\.json$/i, "").replace(/^mixins\./i, "").split(".")[0];
      if ((!e.modId || e.modId === "unknown-owner") && /^mixins\.celeritas\.json$/i.test(applied[2])
          && /org\.taumc\.celeritas\.[\w.$]*RenderGlobalMixin/i.test(finalMixinScope)
          && parseModList(t).some((r) => r.id?.toLowerCase() === "embeddiumlegacy")) {
        e.modId = "embeddiumlegacy";
      }
      const failure = applied[0].match(/(InvalidInjectionException|InvalidAccessorException|MixinTransformerError|MixinApplyError|InjectionError):\s*([^\n]+)/i);
      if (failure) {
        e.mixinException = failure[1];
        if (!e.mixinDetail) e.mixinDetail = failure[2].trim().slice(0, 220);
        const callback = failure[2].match(/@Inject annotation on\s+([\w$]+)/i);
        if (callback && !e.mixinCallback) e.mixinCallback = callback[1];
      }
    }
  }

  // Forge 早期显示提供器超时是窗口/图形初始化失败，后续 IllegalStateException 只是包装。
  if ((/Failed to initialize graphics window with current settings[\s\S]{0,500}?Timed out trying to setup the Game Window/i.test(t)
      || /ERROR DISPLAY[\s\S]{0,1200}?Timed out trying to setup the Game Window/i.test(t))
      && /DisplayWindow\.initWindow|ImmediateWindowHandler|ERROR DISPLAY/i.test(t)) {
    e.type = "window_init_timeout";
    e.windowTimeout = true;
    delete e.priority; delete e.suspectPage; delete e.suspect;
  }
  // Fabric 本地化清单同时包含加载器、Minecraft 与 Java 约束时，保留完整组合，不能只修第一项。
  if (!e.ownModIncomplete && ["version_mismatch", "loader_too_old"].includes(e.type) && e.dependencyIssues?.length > 1
      && (e.javaReqs?.length || e.dependencyIssues.some((x) => x.target === "java"))
      && e.dependencyIssues.some((x) => x.target === "minecraft")) {
    e.type = "dep_version_mismatch";
    e.actual = e.dependencyIssues.find((x) => x.target === e.target)?.actual || e.actual;
    delete e.priority; delete e.suspectPage;
  }
  // 通用优先级可能先命中模型/配置信号；最终 class 版本异常仍须补齐版本与真实出错的类。
  if (e.type === "class_version") {
    const cv = t.match(/class file version ([^\s,)]+)[\s\S]{0,160}?class file versions up to (\d+)/i);
    if (cv) {
      e.currentClass = Number(cv[2]);
      const rawReq = cv[1].replace(/\.\d+$/, "");
      if (/^\d+$/.test(rawReq)) {
        e.requiredClass = Number(rawReq);
        delete e.requiredClassMasked;
      }
    }
    const owner = t.match(/UnsupportedClassVersionError:\s*([\w/$]+)/i);
    if (owner) e.classOwner = owner[1];
    const named = t.match(/ModLoadingException:\s*([^\r\n]+?)\s+has class loading errors/i);
    if (named) e.classModName = named[1];
    if (e.classOwner) {
      const simple = e.classOwner.split("/").pop().toLowerCase();
      const pkg = e.classOwner.split("/")[0].toLowerCase();
      const row = parseModList(t).find((r) => r.id?.toLowerCase() === simple
        || r.jar?.replace(/\.jar$/i, "").toLowerCase().startsWith(simple)
        || (pkg.length > 2 && r.id?.toLowerCase() === pkg));
      if (row) {
        e.classModId = row.id;
        e.classModVersion = row.version || "";
        e.classModName = e.classModName || row.name || row.id;
      }
    }
  }
  if (e.type === "oom" && /Failed to resize buffer/i.test(e.oomLine || "") && !/Java heap space|GC overhead/i.test(e.oomLine)) {
    e.suspectPage = "out-of-memory-native";
  }
  if (e.type === "session_lock" && /Failed to check session lock/i.test(t) && !/Lock is no longer valid/i.test(t)) {
    e.suspectPage = "ioexception";
  }
  // Log4j 在崩溃报告扩展栈格式化阶段缺方法，是日志组件配套问题，不能点名游戏模组。
  if (/NoSuchMethodError:\s*org\.apache\.logging\.log4j\.core\.impl\.ThrowableProxy\.formatExtendedStackTraceTo/i.test(t)
      && /TransformingThrowablePatternConverter|CrashReportExtender/i.test(t)) {
    e.type = "log4j_linkage";
    e.log4jMember = (t.match(/NoSuchMethodError:\s*(org\.apache\.logging\.log4j\.core\.impl\.ThrowableProxy\.formatExtendedStackTraceTo[^\r\n]*)/i) || [])[1] || "";
    delete e.priority; delete e.suspectPage; delete e.suspect;
  }
  // 世界 tick 的直接 Caused by 是并发修改时，使用具体异常页，不套战利品表或加载器修复路线。
  const worldCme = t.match(/(?:ReportedException:\s*Exception ticking world|Description:\s*Exception ticking world)[\s\S]{0,2500}?Caused by:\s*java\.util\.ConcurrentModificationException\s*\n((?:[^\n]*(?:\n|$)){1,12})/i);
  if (worldCme) {
    e.type = "concurrent_world";
    e.worldCause = "java.util.ConcurrentModificationException";
    e.worldFrames = Array.from(worldCme[1].matchAll(/^[ \t]*at\s+([\w.$]+)\.([\w$<>]+)\(([^\n]*)/gm))
      .map((f) => `${f[1]}.${f[2]}(${f[3].replace(/\s*~\[[^\n]*/, "").replace(/\)[ \t]*$/, "")})`);
    e.worldFrame = e.worldFrames.find((f) => /DistanceManager|ServerChunkCache/.test(f)) || e.worldFrames[0] || "";
    delete e.priority; delete e.suspectPage; delete e.suspect;
  }
  // 加载器给出实际版本、但 Expected range 为空：只能确认依赖不受支持，不能断言版本过低。
  const unsupportedRows = (e.depIssues || []).filter((x) => !x.missing && !String(x.range || "").trim());
  if (unsupportedRows.length && /Missing or unsupported mandatory dependencies/i.test(t) && !e.ownModIncomplete
      && !(e.depIssues || []).some((x) => !x.missing && String(x.range || "").trim())) {
    e.type = "missing_dep";
    e.unsupportedDependencies = unsupportedRows;
    e.deps = unsupportedRows.map((x) => ({ id: x.id, modId: x.modId, range: "", actual: x.actual }));
    delete e.priority; delete e.suspectPage;
  }
  // Forge 摘要可能被后面的 Fabric 依赖表覆盖；真实缺失行更多时保留全部请求方。
  const realMissing = (e.depIssues || []).filter((x) => x.missing);
  if (realMissing.length > (e.deps || []).length) {
    e.deps = dedupeDeps(realMissing.map((x) => ({ id: x.id, modId: x.modId, range: x.range })));
  }
  if (!(e.mcMismatch || []).length) {
    e.mcMismatch = parseMcVersionMismatch(t);
    if (!e.mcMismatch.length) e.mcMismatch = (e.depIssues || []).filter((x) => x.target === "minecraft" || (/^minecraft$/i.test(x.id) && !x.missing))
      .map((x) => ({ id: x.modId, name: x.modId, range: x.range, actual: x.actual }));
  }

  // 原生 JNI 库架构错误必须保留具体库名和 ELF 架构，不能被外层模组初始化异常掩盖。
  const physxArch = t.match(/UnsatisfiedLinkError:\s*([^\n]*libPhysXJniBindings[^\n]*is for EM_X86_64 \(62\) instead of EM_AARCH64 \(183\)[^\n]*)/i);
  if (physxArch && /Failed to create mod instance/i.test(t) && !/Missing fallback icons/i.test(t)) {
    if (!hasHsErr && !(e.internalError && e.jitCompiler)) e.type = "native_lib";
    e.archMismatch = true;
    e.libArchRaw = physxArch[1].trim().slice(0, 500);
    e.libName = (physxArch[1].match(/(libPhysXJniBindings_64\.so)/i) || [])[1] || "PhysX JNI";
    e.lib = e.libName;
    e.haveArch = "x86_64（EM_X86_64 / 62）";
    e.needArch = "ARM64（EM_AARCH64 / 183）";
    e.secondaryNativeFailures = Array.from(t.matchAll(/Failed to create mod instance\. ModID:\s*([\w.-]+)[\s\S]{0,5000}?UnsatisfiedLinkError:\s*([^\n]+)/gi))
      .filter((m) => !/libPhysXJniBindings/i.test(m[2]))
      .map((m) => ({ modId: m[1], detail: m[2].trim().slice(0, 400) }));
    delete e.priority; delete e.suspectPage;
  }

  if (e.type === "native_crash" && /OSMesaCreateContextAttribs/i.test(t) && /glfwCreateWindow/i.test(t)) {
    e.osMesaContextCrash = true;
    e.nativeContextLib = (t.match(/(libOSMesa[^+\s]*\.so)/i) || [])[1] || "libOSMesa_8.so";
    e.nativeJavaFrames = (t.match(/Java frames:[\s\S]{0,1200}/i) || [])[0].slice(0, 1200);
  }

  // 非法 Java 包名发生在读取模组 jar 时，不是资源或 TOML 配置错误。
  const invalidPackage = t.match(/Invalid package name:\s*'([^']+)' is not a Java identifier/i);
  if (invalidPackage) {
    e.type = "invalid_package_name";
    e.invalidPackage = invalidPackage[1];
    const packageOwner = invalidPackage[1].split(".")[0];
    const before = t.slice(0, invalidPackage.index);
    const loadingRows = Array.from(before.matchAll(/Loading mod:\s*([^\n]+\.jar)/gi));
    const ownerRow = loadingRows.find((row) => row[1].toLowerCase().includes(packageOwner.toLowerCase()));
    e.invalidPackageJar = (ownerRow || loadingRows[loadingRows.length - 1])?.[1].trim() || "";
    delete e.priority; delete e.suspectPage;
  }
  // Missing ModLoader 是扫描阶段明确的元数据错误，即使随后保存崩溃报告也以该文件为首要问题。
  const missingLoaderJars = Array.from(t.matchAll(/(?:InvalidModFileException:\s*Missing ModLoader in file\s*\(([^)]+\.jar)\)|File\s+(mods[\\/][^\n]+?\.jar)\s+is not a valid mod file)/gi))
    .map((m) => ({ jar: (m[1] || m[2]).replace(/^mods[\\/]/i, ""), kind: "invalid", reason: m[1] ? "Missing ModLoader in file" : "is not a valid mod file" }));
  if (missingLoaderJars.length) {
    if (e.type !== "bad_mod_file") e.badJars = [];
    e.type = "bad_mod_file";
    e.badJars = [...(e.badJars || []), ...missingLoaderJars.filter((j) => !(e.badJars || []).some((x) => x.jar === j.jar))];
    delete e.priority; delete e.suspectPage;
  }

  // 最终初始化失败的末级根因覆盖后面某个模组顺带打印的反射异常。
  const initFailures = Array.from(t.matchAll(/Failed to create mod instance\. ModID:\s*([\w.-]+)[\s\S]{0,9000}?((?:[\w$]+\.)*[\w$]*(?:Exception|Error)):\s*([^\n]*)/gi));
  const initFailure = !finalCrash ? initFailures[0] : null;
  const initialNext = initFailure ? initFailures[1] : null;
  const initialScope = initFailure ? t.slice(initFailure.index, initialNext ? initialNext.index : initFailure.index + 9000) : "";
  if (initFailure && /ArrayIndexOutOfBoundsException/.test(initialScope)) {
    const initScope = initialScope;
    const causes = Array.from(initScope.matchAll(/Caused by:\s*((?:[\w$]+\.)*[\w$]*(?:Exception|Error)):\s*([^\n]*)/gi));
    const root = causes[causes.length - 1];
    e.type = "mod_init_crash";
    e.modId = initFailure[1];
    e.initFailureRaw = initFailure[0].split("\n")[0].trim().slice(0, 240);
    const initRow = parseModList(t).find((r) => String(r.id).toLowerCase() === e.modId.toLowerCase());
    e.modName = initRow?.name || e.modId;
    e.modJar = initRow?.jar || "";
    e.initCauseClass = (root?.[1] || initFailure[2]).replace(/^java\.lang\./, "java.lang.");
    e.initCauseKind = e.initCauseClass.split(".").pop();
    e.initCauseDetail = (root?.[2] || initFailure[3] || "").replace(/^null$/i, "").trim().slice(0, 240);
    const initFrameScope = root ? initScope.slice(root.index) : initScope;
    e.initFrame = (initFrameScope.match(/^[ \t]*at\s+((?:TRANSFORMER\/[\w.-]+@[^/]+\/)?[\w.$]+\.([\w$<>]+)\([^\n]*)/m) || [])[1] || "";
    delete e.priority; delete e.suspectPage;
  }

  // Redirector 处理目标类时的 insnNode 空指针是字节码变换故障；注入方法名中的 $coo$ 不是调用方归属。
  const redirectorNpe = /Cannot assign field "index" because "insnNode" is null/i.test(t)
    && /com\.teampotato\.redirector\.RedirectorLaunchPluginService\.processClass/i.test(t);
  if (redirectorNpe) {
    e.type = "transform_npe";
    e.transformTool = "Redirector";
    e.transformToolClass = "com.teampotato.redirector.RedirectorLaunchPluginService";
    const targetFrame = t.match(/TRANSFORMER\/([\w.-]+)@([\w.+~-]+)\/([\w.$]+)\.<clinit>/i);
    if (targetFrame) {
      e.transformTargetMod = targetFrame[1];
      e.transformTargetVersion = targetFrame[2];
      e.transformTargetClass = targetFrame[3];
    }
    delete e.priority; delete e.suspectPage; delete e.suspectMods;
  }

  // 最终 NPE 可以是早期模组初始化失败后的连带表现；根因页面不变，但保留独立加载错误供排查。
  if (e.type === "runtime_npe") {
    const earlierInit = t.match(/Failed to create mod instance\. ModID:\s*([\w.-]+)[\s\S]{0,5000}?(NoSuchFieldError|NoSuchMethodError):\s*([^\n]+)/i);
    if (earlierInit) e.earlierInitFailure = { modId: earlierInit[1], kind: earlierInit[2], detail: earlierInit[3].trim().slice(0, 300) };
    if (/ClientboundStartConfigurationPacket/i.test(t) && /gameMode.*is null/i.test(e.npe || "")) {
      e.configurationNpe = true;
      e.configurationCause = (t.match(/Failed to handle packet[^\n]*ClientboundStartConfigurationPacket[\s\S]{0,500}?NullPointerException:\s*([^\n]+)/i) || [])[1] || "";
    }
  }

  // 实时崩溃报告的直接根因是配置尚未初始化，不能被先前 401 抢占。
  const configBeforeLoad = /Cannot get config value before config is loaded\./i.test(t)
    && /Reported exception thrown|Unreported exception thrown/i.test(t);
  if (configBeforeLoad) {
    const injected = (t.match(/(?:handler|redirect|modify|inject)\$[\w$]*\$([\w.-]+)\$/i) || [])[1] || "";
    e.type = "config_not_loaded";
    e.configMod = injected;
    e.configError = "Cannot get config value before config is loaded.";
    delete e.priority; delete e.suspectPage;
  }

  // OpenGL 后端创建失败后的无 GL 能力对象是根因，Iris 只是第一个访问者。
  if (/Failed to create backend OpenGL/i.test(t)
      && /No GLCapabilities instance set for the current thread/i.test(t)) {
    e.type = "gl_context_missing";
    e.glError = (t.match(/BackendCreationException:\s*([^\n]+)/i) || [])[1] || "";
    e.glContextRaw = (t.match(/IllegalStateException:\s*No GLCapabilities instance set for the current thread[^\n]*/i) || [])[0]?.trim() || "";
    delete e.priority; delete e.suspectPage;
  }
  // 最终 GLFW/LWJGL Library 初始化失败优先于此前的非致命 Mixin 警告。
  if (/Could not initialize class org\.lwjgl\.system\.Library/i.test(t)
      && /Could not initialize class org\.lwjgl\.glfw\.GLFW/i.test(t)
      && /Minecraft has crashed!|Process exited with status/i.test(t)) {
    e.type = "lwjgl_library_init";
    e.initClass = "org.lwjgl.system.Library";
    const optionalNative = t.match(/dlopen failed:\s*library\s+"([^"]+)"\s+not found[\s\S]{0,2500}?dev\.isxander\.controlify/i);
    if (optionalNative) e.optionalNativeLib = optionalNative[1];
    delete e.priority; delete e.suspectPage;
  }

  if (e.castMixinExtras && !e.mixinCaller) {
    delete e.mixinName; delete e.mixinConfig; delete e.modId; delete e.modName; delete e.modJar;
  }

  if (e.type === "runtime_npe" && /PreparableReloadListener\$SharedState\.get|ModelManager\.reload/.test(finalCrash || t)) {
    e.runtimeReloadState = true;
  }

  // 只有 WARN 光影变量和最终原生退出码时，不能断言变量警告就是原生崩溃根因。
  const shaderUnknown = /Unknown variable:\s*([\w]+)/i.exec(t);
  if (shaderUnknown && /Process exited with status:\s*exit code:\s*0x[0-9a-f]+/i.test(t)
      && !/Minecraft Crash Report|Unreported exception thrown|Reported exception thrown|ExceptionInInitializerError|Failed to create mod instance/i.test(t)) {
    e.type = "process_exit";
    e.shaderWarnings = Array.from(new Set(Array.from(t.matchAll(/Unknown variable:\s*([\w]+)/gi)).map((m) => m[1])));
    e.exitCodeRaw = (t.match(/Process exited with status:\s*exit code:\s*(0x[0-9a-f]+)/i) || [])[1] || "";
    delete e.priority; delete e.suspectPage;
  }

  for (const issue of e.depIssues || []) {
    if (!issue.missing) continue;
    const normalized = (x) => String(x || "").toLowerCase().replace(/[^a-z0-9]/g, "");
    const installed = parseModList(t).find((row) => normalized(row.id) === normalized(issue.id));
    if (installed) {
      issue.aliasId = installed.id;
      issue.aliasVersion = installed.version;
    }
  }
  e.secondaryDepIssues = dedupeDeps((e.depIssues || []).filter((x) => !x.missing && !/^minecraft$/i.test(x.id)));
  e.secondaryModIncompatibilities = Array.from(t.matchAll(/Mod '([\w.-]+)' is incompatible with '([\w.-]+)', versions:\s*'([^']+)'; Version found:\s*'([^']+)'/gi))
    .map((m) => ({ a: m[1], b: m[2], range: m[3], actual: m[4] }));
  if (e.type === "dep_version_mismatch" && !e.fixReplace) {
    const fixes = parseFixReplace(t);
    if (fixes.length) e.fixReplace = fixes;
  }
  for (const fix of parseFixReplace(t)) {
    const issue = e.dependencyIssues?.find((x) => x.target === fix.id && x.actual === fix.from);
    if (issue) issue.replacementVersion = fix.want;
  }
  if (!e.fixRemove) {
    const removals = Array.from(t.matchAll(/Fix:\s*add\s*\[[^\]]*],\s*remove\s*\[([^\]]*)\]/gi)).flatMap((m) => m[1].split(","));
    e.fixRemove = removals.map((x) => x.trim()).filter(Boolean).map((x) => {
      const parts = x.split(/\s+/);
      return { id: parts[0], version: parts.slice(1).join(" ") };
    });
    if (!e.fixRemove.length) delete e.fixRemove;
  }

  // 最终实时异常不能被更早的 ASM 扫描、可选依赖探测或后台警告盖住。
  const liveAnchors = Array.from(t.matchAll(/(?:Encountered an unexpected exception[^\n]*|Reported exception thrown!|Unreported exception thrown!|Exception in thread "[^"]+"\s+[\w.$]*(?:Exception|Error):?)/gi));
  const finalLiveAnchor = liveAnchors.pop();
  const finalLive = finalLiveAnchor ? t.slice(finalLiveAnchor.index) : "";
  const previousLive = liveAnchors.pop();
  const previousLiveScope = previousLive && finalLiveAnchor ? t.slice(previousLive.index, finalLiveAnchor.index) : "";
  const directFinal = finalCrash.match(/Description:[^\n]*\n\s*((?:[\w$]+\.)*[\w$]*(?:Exception|Error)):\s*([^\n]*)/i);
  const liveDirect = finalLive.match(/^[^\n]*\n[ \t]*(?:[\w$]+\.)*ReportedException:[^\n]*\n[ \t]*((?:[\w$]+\.)*[\w$]*(?:Exception|Error)):?[ \t]*([^\n]*)/i)
    || finalLive.match(/(?:^|\n)[ \t]*((?:[\w$]+\.)*[\w$]*(?:Exception|Error)):?[ \t]*([^\n]*)/i);
  const directEnd = directFinal || liveDirect;
  const endScope = directFinal ? finalCrash.slice((directFinal.index || 0) + directFinal[0].length) : finalLive;
  // 最终实时缺类压过早期 [MISSING] 前置；前置仍是独立背景，但不能冒充本次直接根因。
  // ModLauncher 外层可能是 RuntimeException/InvocationTargetException，真正末端缺类在 Caused by 链中。
  const kotlinEntry = (finalCrash || t).match(/Could not execute entrypoint stage 'client'[^\n]*provided by '([\w.-]+)'/i);
  const kotlinLink = (finalCrash || t).match(/NoSuchMethodError:\s*'java\.lang\.Object\[\]\s+kotlin\.jvm\.internal\.CallableReference\.getBoundContextArguments\(\)'/);
  if (kotlinEntry && kotlinLink) {
    e.type = "kotlin_linkage";
    e.modId = kotlinEntry[1];
    e.kotlinLinkage = true;
    e.suspectPage = "fabric-entrypoint";
    for (const key of ["missingClass", "missingClassError", "missingCallerClass", "missingCallerMod", "depIssues"]) delete e[key];
  }
  const finalMissingLink = Array.from((finalCrash || finalLive || t).matchAll(/(?:^|\n)\s*Caused by:\s*(?:java\.lang\.)?NoClassDefFoundError:\s*([\w.$/]+)/g)).pop();
  const finalMissingClass = finalMissingLink?.[1] || (directEnd && /(?:^|\.)NoClassDefFoundError$/.test(directEnd[1]) ? directEnd[2] : "");
  const finalBrokenMod = e.brokenMod || detectBrokenModClass(t);
  if (finalMissingClass && finalBrokenMod
      && /Launching target 'forgeclient'[\s\S]*MC-BOOTSTRAP[\s\S]*CommonLaunchHandler/i.test(t)
      && !/customskinloader/i.test(`${finalBrokenMod.modClass || ""} ${finalBrokenMod.modId || ""}`)
      && finalBrokenMod.modClass?.replace(/\//g, ".") === finalMissingClass.trim().replace(/\//g, ".")) {
    e.type = "missing_class";
    e.missingClass = finalBrokenMod.modClass.replace(/\//g, ".");
    e.missingClassError = "NoClassDefFoundError";
    e.finalOwnClassMod = finalBrokenMod.modName || finalBrokenMod.modId || e.finalAttributedMod || "";
    e.finalOwnClassJar = finalBrokenMod.modJar || "";
    e.suspectPage = "noclassdeffounderror";
    delete e.priority; delete e.suspect;
    delete e.brokenMod;
  }
  if (cslFinal) e.suspectPage = "classnotfound-customskinloader";
  // 最终实时缺类压过更早的后台链接错误；调用方只取异常之后的第一条真实模组帧。
  if (directEnd && /(?:^|\.)NoClassDefFoundError$/.test(directEnd[1]) && e.finalAttributedMod && e.type === "linkage") {
    const missing = (directEnd[2] || "").trim().replace(/^Could not initialize class\s+/, "");
    const missingFrame = endScope.match(/^[ \t]*at\s+(?:TRANSFORMER\/([\w.-]+)@([\w.+~-]+)\/|knot\/\/)?([\w.$]+)\.([\w$<>]+)\(/m);
    if (missing && missingFrame && !/^(?:java|javax|jdk|sun|net\.minecraft|net\.fabricmc|org\.spongepowered|com\.google|org\.apache|cpw)\./i.test(missingFrame[3])) {
      const callerClass = `${missingFrame[3]}.${missingFrame[4]}`;
      const callerJar = readableJarName((endScope.slice(missingFrame.index).match(/~\[([^\]\n]+\.jar)/) || [])[1] || "");
      const callerRows = parseModList(t);
      const callerCompact = callerClass.toLowerCase().replace(/[^a-z0-9]/g, "");
      const callerRow = callerRows.find((r) => r.id?.toLowerCase() === (missingFrame[1] || "").toLowerCase()
        || (callerJar && r.jar?.toLowerCase() === callerJar.toLowerCase())
        || (r.id && r.id.length >= 4 && callerCompact.includes(r.id.toLowerCase().replace(/[^a-z0-9]/g, ""))));
      const rawCallerId = missingFrame[1] || callerRow?.id || modFromJar(callerJar) || e.finalAttributedMod;
      const callerId = rawCallerId.replace(/-(?:forge|neoforge|fabric)$/i, "");
      const callerPkg = callerClass.split(".").slice(0, 2).join(".");
      const missingDots = missing.replace(/\//g, ".");
      e.type = "missing_class";
      e.missingClass = missingDots;
      e.missingClassError = "NoClassDefFoundError";
      e.missingCallerMod = callerId;
      e.missingCallerClass = callerClass;
      e.missingCallerPkg = callerPkg;
      e.missingClassFrame = callerClass;
      e.ownModIncomplete = missingDots.toLowerCase().startsWith(`${callerPkg.toLowerCase()}.`);
      e.suspectPage = "noclassdeffounderror";
      for (const key of ["linkKind", "member", "hostMod", "hostClass", "hostVer", "linkHostJar", "linkTargetJar", "tickLinkError", "missingLib", "missingDep"]) delete e[key];
      delete e.priority; delete e.suspect;
    }
  }
  const rootEnd = Array.from(endScope.matchAll(/^[ \t]*Caused by:\s*((?:[\w$]+\.)*[\w$]*(?:Exception|Error)):?[ \t]*([^\n]*)/gim)).pop() || directEnd;
  // 反射注册失败的对象类型不匹配是最终初始化根因；companion MixinPlugin 的 WARN 只是另一条线索。
  if (rootEnd && /(?:^|\.)IllegalArgumentException$/.test(rootEnd[1])
      && /object is not an instance of declaring class/i.test(rootEnd[2] || "")) {
    const reflectionScope = endScope.slice(rootEnd.index || 0);
    const reflectionFrames = Array.from(reflectionScope.matchAll(/^[ \t]*at\s+(?:TRANSFORMER\/([\w.-]+)@([\w.+~-]+)\/|knot\/\/)?([\w.$]+)\.([\w$<>]+)\(/gm));
    const reflectionFrame = reflectionFrames.find((f) => !/^(?:java|javax|jdk|sun|net\.minecraft|net\.fabricmc|org\.spongepowered|com\.google|org\.apache|cpw)\./i.test(f[3]));
    if (reflectionFrame) {
      const callerCompact = reflectionFrame[3].toLowerCase().replace(/[^a-z0-9]/g, "");
      const ownerRow = parseModList(t).find((r) => r.id?.toLowerCase() === reflectionFrame[1]?.toLowerCase()
        || (r.id && r.id.length >= 4 && callerCompact.includes(r.id.toLowerCase().replace(/[^a-z0-9]/g, ""))));
      e.type = "mod_init_crash";
      e.modId = reflectionFrame[1] || ownerRow?.id || "";
      e.modName = ownerRow?.name || e.modId;
      e.modVersion = reflectionFrame[2] || ownerRow?.version || "";
      e.initCauseClass = rootEnd[1];
      e.initCauseKind = "IllegalArgumentException";
      e.initCauseDetail = rootEnd[2].trim().slice(0, 220);
      e.initFrame = `${reflectionFrame[3]}.${reflectionFrame[4]}`;
      e.initFrameMod = e.modId;
      e.initReflection = true;
      delete e.priority; delete e.suspectPage; delete e.suspect;
    }
  }
  const endOwner = e.finalAttributedMod || packageMod((endScope.match(/^[ \t]*at\s+(?:TRANSFORMER\/([\w.-]+)@[\w.+~-]+\/|knot\/\/)?([\w.$]+)\.[\w$<>]+\(/m) || [])[2] || "", t);
  // 最终崩溃报告中的窗口尺寸越界是终止原因；先前的认证或后台警告不能替代它。
  const windowBounds = (rootEnd && /(?:^|\.)IllegalArgumentException$/.test(rootEnd[1])
    ? rootEnd[2] : directFinal?.[2] || "").match(/Window\s+(\d+)x(\d+)\s+size out of bounds\s*\(max\. size:\s*(\d+)\)/i);
  if (windowBounds) {
    e.type = "window_size_oob";
    e.windowWidth = windowBounds[1];
    e.windowHeight = windowBounds[2];
    e.windowMax = windowBounds[3];
    e.windowCallerFrame = (Array.from(endScope.matchAll(/^[ \t]*at\s+(?:TRANSFORMER\/[\w.-]+@[\w.+~-]+\/|knot\/\/)?([\w.$]+)\.[\w$<>]+\(/gm))
      .find((f) => !/^(?:java|javax|jdk|sun|net\.minecraft|net\.fabricmc|cpw)\./.test(f[1])) || [])[1] || "";
    e.suspectPage = "illegalargumentexception";
    delete e.priority; delete e.suspectPageOverride;
  }
  // ModernFix 的资源包缓存数组越界与早期可恢复的原生库探测失败不是同一因果链。
  if (rootEnd && /(?:^|\.)ArrayIndexOutOfBoundsException$/.test(rootEnd[1])
      && /PackResourcesCacheEngine/.test(endScope) && /Rendering overlay|VeilResourceManager|PathPackResources/i.test(endScope)) {
    e.type = "resource_pack_aioobe";
    e.resourcePackFrame = (endScope.match(/^[ \t]*at\s+(?:TRANSFORMER\/([\w.-]+)@[\w.+~-]+\/|knot\/\/)?([\w.$]+\.[\w$<>]+)\(/m) || [])[2] || "";
    const resourceFrame = (endScope.match(/^[ \t]*at\s+(?:TRANSFORMER\/([\w.-]+)@[\w.+~-]+\/|knot\/\/)?([\w.$]+\.[\w$<>]+)\(/m) || [])[2] || "";
    const resourceId = /modernfix/i.test(resourceFrame) ? "modernfix" : (endScope.match(/TRANSFORMER\/([\w.-]+)@/) || [])[1] || "modernfix";
    e.resourcePackMod = parseModList(t).find((r) => r.id?.toLowerCase() === resourceId.toLowerCase())?.name || resourceId;
    e.suspectPage = "indexoutofboundsexception";
    delete e.priority;
  }
  if (directFinal && /Exception in server tick loop/i.test(directFinal[0]) && /UnsupportedOperationException/i.test(directFinal[1])) {
    const tickFrames = Array.from(endScope.matchAll(/^[ \t]*at\s+(?:TRANSFORMER\/([\w.-]+)@[\w.+~-]+\/|knot\/\/)?([\w.$]+)\.([\w$<>]+)\(/gm));
    const tickThrower = tickFrames[0];
    const tickCaller = tickFrames.find((f) => !/^(?:java|javax|jdk|sun|net\.minecraft|net\.fabricmc|cpw|me\.jellysquid)/.test(f[2]));
    const tickCallerClass = tickCaller?.[2] || "";
    const tickCallerRow = parseModList(t).find((r) => r.id && r.id.length >= 4 && tickCallerClass.toLowerCase().includes(r.id.toLowerCase()));
    e.type = "server_tick_uoe";
    e.tickUoeMod = tickCallerRow?.id || tickCaller?.[1] || packageMod(tickCallerClass, t) || "日志中的 tick 模组";
    e.tickUoeFrame = tickCaller ? `${tickCaller[2]}.${tickCaller[3]}` : "";
    e.tickUoeThrower = tickThrower ? `${tickThrower[2]}.${tickThrower[3]}` : "";
    e.suspectPage = "unsupportedoperationexception";
    delete e.priority;
  }
  if (directFinal && /Exception in server tick loop/i.test(directFinal[0]) && /IllegalArgumentException/i.test(directFinal[1])) {
    e.type = "mod_runtime_exception";
    e.runtimeErrorClass = directFinal[1].split(".").pop();
    e.runtimeErrorMsg = directFinal[2].trim().slice(0, 240);
    e.runtimeMod = endOwner || packageMod((endScope.match(/^[ \t]*at\s+(?:knot\/\/)?([\w.$]+)\.[\w$<>]+\(/m) || [])[1] || "", t);
    e.runtimeFrame = (endScope.match(/^[ \t]*at\s+(?:TRANSFORMER\/[\w.-]+@[\w.+~-]+\/|knot\/\/)?([\w.$]+\.[\w$<>]+)\(/m) || [])[1] || "";
    e.runtimeChain = Array.from(endScope.matchAll(/^[ \t]*at\s+(?:knot\/\/)?([\w.$]+)\.[\w$<>]+\(/gm)).slice(0, 7).map((x) => x[1]).join(" → ");
    delete e.priority; delete e.suspectPage; delete e.suspectMods;
  }
  const luaRoot = rootEnd && /LuaError/i.test(rootEnd[1])
    ? rootEnd
    : Array.from(t.matchAll(/^[ \t]*Caused by:\s*((?:[\w$]+\.)*[\w$]*LuaError):?[ \t]*([^\n]*)/gim)).pop();
  const luaScope = endScope || t;
  if (luaRoot && /Ticking entity/i.test(finalCrash || finalLive || t)) {
    e.tickRootCause = `${luaRoot[1]}: ${luaRoot[2].trim()}`;
    const reloadFrames = Array.from(luaScope.matchAll(/^[ \t]*at\s+(?:TRANSFORMER\/([\w.-]+)@[\w.+~-]+\/)?([\w.$]+)\.([\w$<>]+)\(/gm))
      .filter((x) => /reload/i.test(x[3]));
    e.tickReloadMods = Array.from(new Set(reloadFrames.map((x) => x[1] || packageMod(x[2], t)).filter((x) => x && !/^luaj/i.test(x))));
    if (e.tickReloadMods.length) e.tickMod = e.tickReloadMods[0];
    delete e.priority; delete e.suspectPage;
  }
  const directCme = Array.from(t.matchAll(/Unreported exception thrown![\s\S]{0,120}?java\.util\.ConcurrentModificationException\b[^\n]*/gi)).pop();
  if (directCme && /SoundEngine\.m_|SoundManager\.m_/.test(t.slice(directCme.index, directCme.index + 6000))) {
    e.type = "concurrent_mod"; e.concurrentSoundEngine = true;
    delete e.priority; delete e.suspectPage;
  }
  const cmeRoot = Array.from(t.matchAll(/Caused by:\s*java\.util\.ConcurrentModificationException\b[^\n]*/gi)).pop();
  const cmeScope = cmeRoot ? t.slice(Math.max(0, cmeRoot.index - 1200), cmeRoot.index + 6000) : previousLiveScope;
  if (cmeRoot && /Ticking entity|CompoundTag\.equals|LivingEntity\.collectEquipmentChanges/i.test(cmeScope)) {
    e.type = "concurrent_mod";
    e.concurrentMod = e.tickMod || endOwner;
    e.concurrentEntityEquipment = true;
    const equipmentFrames = Array.from(cmeScope.matchAll(/^[ \t]*at\s+(?:TRANSFORMER\/([\w.-]+)@[\w.+~-]+\/)?([\w.$]+)\.([\w$<>]+)\(/gm));
    const entityFrame = equipmentFrames.find((x) => x[1] && !/^(?:minecraft|forge|neoforge)$/i.test(x[1]) && /EntityMaid|LivingEntity|Entity\./.test(x[2]))
      || equipmentFrames.find((x) => /EntityMaid|LivingEntity|Entity\./.test(x[2]));
    const tagFrame = equipmentFrames.find((x) => /CompoundTag|ItemStack/.test(x[2]));
    e.concurrentClass = entityFrame?.[2] || e.finalExceptionClass || "";
    e.concurrentMethod = entityFrame?.[3] || e.finalExceptionMethod || "";
    e.concurrentCaller = entityFrame ? `${entityFrame[2]}.${entityFrame[3]}` : "";
    e.concurrentMod = entityFrame?.[1] || e.tickMod || endOwner;
    const tagIndex = equipmentFrames.findIndex((x) => /CompoundTag|ItemStack/.test(x[2]));
    const maidIndex = equipmentFrames.findIndex((x) => x[1] && !/^(?:minecraft|forge|neoforge)$/i.test(x[1]) && /EntityMaid|LivingEntity|Entity\./.test(x[2]));
    e.concurrentEquipmentChain = equipmentFrames.slice(tagIndex >= 0 ? tagIndex : 0, maidIndex >= tagIndex ? maidIndex + 1 : tagIndex >= 0 ? tagIndex + 9 : 9).map((x) => `${x[2]}.${x[3]}`).join(" → ");
    e.concurrentTagFrame = tagFrame?.[2] || "";
    delete e.priority; delete e.suspectPage;
  }
  if (liveDirect && /NullPointerException/i.test(liveDirect[1]) && /onServerTick|ServerTickEvent|Exception in server tick loop/i.test(finalLive)
      && !/Minecraft Crash Report|Reported exception thrown|Unreported exception thrown/i.test(finalLive.slice(0, liveDirect.index))) {
    const frame = finalLive.slice(liveDirect.index + liveDirect[0].length).match(/^[ \t]*at\s+([\w.$]+)\.([\w$<>]+)\(([^\n]*)/m);
    e.type = "server_tick_npe";
    e.stClass = frame?.[1] || "";
    e.stMethod = frame?.[2] || "";
    e.stLine = (frame?.[3] || "").replace(/\)[ \t]*$/, "");
    e.stMod = packageMod(e.stClass, t);
    e.stLive = true;
    e.stJar = (frame?.[3].match(/\[([^\]]+\.jar)/i) || [])[1] || "";
    delete e.priority; delete e.suspectPage;
  }
  const icc = Array.from(t.matchAll(/(?:Caused by:\s*)?java\.lang\.IncompatibleClassChangeError:\s*class\s+([\w.$]+)\s+overrides final method\s+([\w.$]+)/gi)).pop();
  if ((directEnd && /IncompatibleClassChangeError/i.test(directEnd[1])) || icc) {
    const classes = (directEnd?.[2] || "").match(/class\s+([\w.$]+)\s+overrides final method\s+([\w.$]+)/i);
    const ownerClasses = classes || (icc ? [icc[0], icc[1], icc[2]] : null);
    e.type = "linkage";
    e.linkKind = "IncompatibleClassChangeError";
    e.absRaw = icc ? icc[0].replace(/^Caused by:\s*/i, "").trim() : `${directEnd[1]}: ${directEnd[2].trim()}`;
    if (ownerClasses) {
      e.iccCallerClass = ownerClasses[1];
      const targetClass = String(ownerClasses[2]).match(/^([\w.$]+)\.[\w$<>]+(?:\(|$)/)?.[1] || ownerClasses[2];
      e.iccTargetClass = targetClass;
      e.linkageCallerMod = packageMod(ownerClasses[1], t);
      e.iccTargetMod = packageMod(targetClass, t);
    }
    const rawCallerFrame = t.slice(icc?.index || 0).match(/^[ \t]*at\s+TRANSFORMER\/([\w.-]+)@([\w.+~-]+)\/([\w.$]+)\(([^\n]*)/m);
    const callerFrame = rawCallerFrame ? [...rawCallerFrame] : null;
    if (callerFrame) {
      const frameParts = callerFrame[3].split(".");
      e.linkageCallerMod = callerFrame[1];
      e.finalAttributedMod = callerFrame[1];
      e.finalAttributedFrame = `${frameParts.slice(0, -1).join(".")}.${frameParts.pop()}`;
    }
    const interfaceFailure = (directEnd?.[2] || icc?.[0] || '').match(/Class\s+([\w.$]+)\s+does not implement (?:the requested interface|interface)\s+([\w.$]+)/i);
    if (interfaceFailure) {
      e.iccKind = 'interface';
      e.iccCallerClass = interfaceFailure[1];
      e.iccInterface = interfaceFailure[2];
      const firstBusinessFrame = t.slice(directEnd?.index || 0).match(/^[ \t]*at\s+([\w.$]+)\.[\w$<>]+\([^\n]*~\[([^\]\n]+\.jar)/m);
      if (firstBusinessFrame && !/^(?:java|javax|jdk|sun|net\.minecraft|cpw\.|org\.spongepowered)/i.test(firstBusinessFrame[1])) {
        const jar = firstBusinessFrame[2].split(/[\\/]/).pop();
        const owner = parseModList(t).find((row) => String(row.jar || '').split(/[\\/]/).pop() === jar);
        e.linkageCallerMod = owner?.id || jar.replace(/\.jar$/i, '').replace(/[-_](?:fabric|forge|neoforge|mc)\b.*$/i, '');
        e.finalAttributedFrame = `${firstBusinessFrame[1]}.${firstBusinessFrame[0].match(/\.([\w$<>]+)\(/)?.[1] || ''}`;
      }
      delete e.iccTargetMod;
    }
    e.downstreamNpe = /Registry Object not present/i.test(t);
    e.suspectPage = "incompatibleclasschangeerror";
    delete e.priority;
  }
  if (((rootEnd && /IllegalStateException/i.test(rootEnd[1]) && /Close the existing render pass/i.test(rootEnd[2] || ""))
      || (directEnd && /IllegalStateException/i.test(directEnd[1]) && /Close the existing render pass/i.test(directEnd[2] || "")))
      && !/ReportedException: Exception ticking world/i.test(finalLive)
      // 同一实时异常段里已有世界 tick 根因时，后发的渲染线程 Caused by 不能反向覆盖它。
      && !/ReportedException: Exception ticking world/i.test(previousLiveScope)) {
    e.type = "renderpearl_pass";
    const caller = finalLive.match(/^[ \t]*at\s+(?:knot\/\/)?((?:net\.irisshaders|com\.seibel\.distanthorizons)[\w.$]+)\.[\w$<>]+\(/m);
    e.passCaller = caller?.[1] || "";
    delete e.priority; delete e.suspectPage;
  }
  if (/has not been correctly initialised[\s\S]{0,300}?calling setScreen on the wrong thread/i.test(finalLive)) {
    const screen = finalLive.match(/The current screen \(([\w.$]+)\)/i);
    e.type = "screen_thread_misuse";
    e.screenClass = screen?.[1] || "";
    e.screenMod = packageMod(e.screenClass, t);
    e.screenCause = (finalLive.match(/IllegalStateException:\s*([^\n]+)/i) || [])[1] || "";
    delete e.priority; delete e.suspectPage;
  }
  const finalReadFailure = (finalLive.match(/Caused by:\s*java\.lang\.RuntimeException:\s*Failed to load file:\s*([^\n]+)/i)
    || t.match(/Caused by:\s*java\.lang\.RuntimeException:\s*Failed to load file:\s*([^\n]+)/i));
  if (finalReadFailure) {
    const readFrame = t.slice(finalReadFailure.index).match(/^[ \t]*at\s+(?:knot\/\/)?([\w.$]+)\.[\w$<>]+\(/m);
    e.type = "config_parse";
    e.configFile = finalReadFailure[1].trim().replace(/\.$/, "");
    e.configMod = packageMod(readFrame?.[1] || "", t) || e.modId || "";
    e.configError = finalReadFailure[0].replace(/^[ \t]*Caused by:\s*/, "").trim();
    e.configReadFailure = true;
    delete e.priority; delete e.suspectPage;
  }
  const wrappedMissing = (finalLive.match(/Caused by:\s*java\.lang\.RuntimeException:\s*java\.lang\.NoClassDefFoundError:\s*([\w.$/]+)/i)
    || t.match(/Caused by:\s*java\.lang\.RuntimeException:\s*java\.lang\.NoClassDefFoundError:\s*([\w.$/]+)/i));
  if (wrappedMissing && /Process exited with status:\s*exit code:\s*[1-9]/i.test(t)) {
    const missingFrame = t.slice(wrappedMissing.index).match(/^[ \t]*at\s+TRANSFORMER\/([\w.-]+)@([\w.+~-]+)\/([\w.$]+)\.[\w$<>]+\(/m);
    const missingName = wrappedMissing[1].replace(/\//g, ".");
    const priorCaller = e.missingClass === missingName ? e.missingCallerMod : "";
    const realCaller = findRealMissingCaller(t, missingName);
    const callerMod = priorCaller || realCaller?.[1] || "";
    const callerClass = priorCaller ? e.missingCallerClass : realCaller ? `${realCaller[3]}.${realCaller[4]}` : missingFrame?.[3] || "";
    const frameMod = missingFrame?.[1] || "";
    e.type = "missing_class";
    e.missingClass = missingName;
    e.missingClassError = "NoClassDefFoundError";
    e.modId = callerMod && !/^(?:minecraft|forge|neoforge|fml|fmlloader|modlauncher)$/i.test(callerMod)
      ? callerMod : !/^(?:minecraft|forge|neoforge|fml|fmlloader|modlauncher)$/i.test(frameMod) ? frameMod : e.modId || "";
    e.missingCallerMod = callerMod || frameMod;
    e.missingCallerClass = callerClass;
    e.missingClassFrame = realCaller ? `${realCaller[3]}.${realCaller[4]}` : missingFrame ? `${missingFrame[3]}.${missingFrame[4]}` : "";
    e.earlyMixinDependency = (t.match(/ClassNotFoundException:\s*([\w.$]+ApplyCheckMixinConfigPlugin)/i) || [])[1] || "";
    delete e.badMainClass;
    delete e.priority; delete e.suspectPage;
  }
  // 崩溃报告外层可能是 RuntimeException；最终 CIF 的 config 段才是失败方，不能被更早的 accessor 失败遮住。
  const finalCif = Array.from(t.matchAll(/Critical injection failure:[^\n]{0,1200}?\bin\s+([\w.${}-]+?\.json):([\w.${}-]+)/gi)).pop();
  if (finalCif) {
    e.type = "mixin";
    e.injectionFailed = true;
    e.mixinException = "InjectionError";
    const cifLine = t.slice(finalCif.index).split(/\r?\n/, 1)[0];
    const cifDetail = t.slice(finalCif.index, finalCif.index + 4000);
    e.mixinConfig = finalCif[1];
    e.mixinName = finalCif[2];
    const explicitCifMod = (cifLine.match(/\bfrom mod\s+([\w.-]+?)(?=\s|->|@|\[|:|]|$)/i) || [])[1];
    const sameConfigOwner = e.mixinConfig === finalCif[1];
    e.modId = e.injectConflictKind ? e.modId : explicitCifMod || (sameConfigOwner && e.modId) || finalCif[1].replace(/\.json$/i, "").split(".")[0];
    const cifCount = cifDetail.match(/Scanned\s+(\d+)\s+target\(s\)/i);
    e.scannedCount = cifCount ? Number(cifCount[1]) : e.scannedCount;
    e.scannedZero = /Scanned 0 target\(s\)/i.test(cifDetail);
    const injectionCounts = cifLine.match(/failed injection check,\s*\((\d+)\/(\d+)\) succeeded/i);
    if (injectionCounts) {
      e.injectionSucceeded = injectionCounts[1];
      e.injectionTotal = injectionCounts[2];
    } else {
      delete e.injectionSucceeded;
      delete e.injectionTotal;
    }
    e.mixinDetail = (cifLine.match(/failed injection check[^\r\n]*/i) || [""])[0].trim();
    e.mixinCallback = (finalCif[0].match(/Callback method\s+([\w$]+)\s*\(/i) || [])[1] || e.mixinCallback || "";
    const lvtOpcode = cifDetail.match(/LVT[^\n]*opcode\s+(\d+)/i)?.[1];
    if (lvtOpcode) {
      e.mixinLvtOpcode = Number(lvtOpcode);
      e.mixinExpected = cifDetail.match(/Expected:\s*([^\n]+)/i)?.[1]?.trim() || "";
      e.mixinFound = cifDetail.match(/Found:\s*([^\n]+)/i)?.[1]?.trim() || "";
      e.mixinAvailable = cifDetail.match(/Available:\s*([^\n]+)/i)?.[1]?.trim() || "";
      e.mixinDetail = `LVT opcode ${lvtOpcode}：Expected ${e.mixinExpected}；Found ${e.mixinFound}`;
    }
    e.targetClass = (t.match(/Mixin transformation of\s+([\w.${}]+)\s+failed/i) || [])[1]
      || (Array.from(t.matchAll(/Mixing\s+([\w.${}]+)\s+from\s+([\w.${}-]+\.mixins?\.json)\s+into\s+([\w.${}]+)/gi)).find((m) => m[2] === finalCif[1] && m[1] === finalCif[2]) || [])[3]
      || cifLine.match(/Callback method\s+[\w$]+\s*\(\s*L([^;]+);/i)?.[1]?.replace(/\//g, '.')
      || e.targetClass || "";
    for (const key of ["accessorField", "accessorTarget", "accessorMethod", "accessorKind", "accessorDetail", "missingMethod"]) delete e[key];
    delete e.priority; delete e.suspectPage;
  }
  const lvtFailure = Array.from(t.matchAll(/InjectionError:\s*LVT\s+in\s+([^\n]+)/gi)).pop();
  if (lvtFailure && e.type === "mixin") {
    const detail = t.slice(lvtFailure.index, lvtFailure.index + 5000);
    e.type = "mixin";
    e.mixinLvtOpcode = Number(detail.match(/opcode\s+(\d+)/i)?.[1] || 0);
    e.mixinExpected = detail.match(/Expected:\s*([^\n]+)/i)?.[1]?.trim() || "";
    e.mixinFound = detail.match(/Found:\s*([^\n]+)/i)?.[1]?.trim() || "";
    e.mixinAvailable = detail.match(/Available:\s*([^\n]+)/i)?.[1]?.trim() || "";
    const owner = detail.match(/from mod\s+([\w.-]+?)(?=\s|->|@|\[|:|]|$)/i);
    const callback = detail.match(/@Inject::([\w$]+)/i);
    e.modId = owner?.[1] || e.modId;
    e.mixinName = detail.match(/LVT\s+in\s+\S+::\S+\s+in callback\s+([\w.$/-]+\.json):([\w.$]+)/i)?.[2] || e.mixinName;
    e.mixinCallback = callback?.[1] || e.mixinCallback;
    e.mixinDetail = `LVT opcode ${e.mixinLvtOpcode}：Expected ${e.mixinExpected}；Found ${e.mixinFound}`;
  }
  // 资源重载直接报告数据文件缺字段/解析失败，且进程在启动完成前退出：保留具体资源问题，
  // 不能输出空结论，也不能把它说成已证实的致命 Java 异常。
  if ((!e.type || ["process_exit", "model_parse"].includes(e.type))
      && /Process exited with status:\s*exit code:\s*(?:1|0xcfffffff|0xffffffff)\b/i.test(t)) {
    const dataFailure = Array.from(t.matchAll(/(?:^|\n)([^\n]*(?:Parsing error loading (?:recipe|resource)|Failed to load (?:raid boss|data file))[^\n]*)\n\s*(?:com\.google\.gson\.)?(Json(?:Parse|Syntax)Exception):\s*([^\n]+)/gi)).pop();
    if (dataFailure) {
      e.type = "resource_data_error";
      e.dataResource = dataFailure[1].trim().slice(0, 260);
      e.dataError = `${dataFailure[2]}: ${dataFailure[3].trim().slice(0, 300)}`;
      delete e.priority;
      delete e.suspectPage;
    }
  }
  if (/Caught error loading resourcepacks, removing all selected resourcepacks/i.test(t) && /Stopping!/i.test(t)) {
    e.resourcePackOomRecovered = true;
  }
  if ((hasHsErr || (e.internalError && e.jitCompiler)) && !["native_crash", "native_oom", "vulkan_exit_crash"].includes(e.type)) {
    e.type = "native_crash";
    delete e.priority; delete e.suspectPage;
  }
  if (e.type === "native_crash") {
    e.nativeCode = (t.match(/#\s*(SIGSEGV|SIGILL|SIGABRT|SIGBUS)\s*\(/i) || [])[1] || e.nativeCode || "";
    if (/^SIGILL$/i.test(e.nativeCode)) e.suspectPage = "hs-err-sigill";
    if (/Problematic frame:/i.test(t)) {
    const pf = Array.from(t.matchAll(/Problematic frame:/gi)).map((m) => t.slice(m.index, m.index + 1200).match(/^#\s*([A-Z])\s+\[([^\]]+)\](?:[ \t]+([^\n]*))?/m)).find(Boolean);
    if (pf) {
      const module = pf[2].match(/^([^\]+]+)(?:\+([^\]]+))?$/);
      // 有些移动端日志把进程退出摘要插进 Problematic frame 与库帧之间；只接受真正的库/地址帧。
      const interleavedLibrary = !pf[2].trim() && t.slice(pf.index + pf[0].length, pf.index + pf[0].length + 500).match(/^[ \t]*\[([^\]]+)\]/m)?.[1];
      e.nativeKind = pf[1];
      e.nativeModule = (module?.[1] || interleavedLibrary || pf[2]).trim();
      e.nativeOffset = (module?.[2] || "").trim();
      e.nativeFrame = `${e.nativeModule}${e.nativeOffset ? `+${e.nativeOffset}` : ""}${pf[3]?.trim() ? ` ${pf[3].trim()}` : ""}`;
      e.gpuRendererName = (t.match(/GL info:\s*([^|\r\n]+)/i) || [])[1]?.trim() || "";
      e.nativeEarlyContext = /Cacio|gl4es|Holy-GL4ES/i.test(t) ? "Cacio / gl4es" : "";
    }
    }
  }
  // 后台可选联网任务失败后游戏仍继续初始化；最后只剩 JNI 警告和退出码时，不能把后台连接失败当根因。
  if (e.type === "net_timeout" && /Unsupported JNI version detected/i.test(t)) {
    e.type = "process_exit";
    for (const key of ["netError", "netMessage", "netUrl", "netHost", "suspectPage"]) delete e[key];
  }
  const multiplayerReset = t.match(/Client disconnected with reason:[^\n]*java\.net\.SocketException:\s*Connection reset/i);
  if (multiplayerReset) {
    e.type = "net_timeout";
    e.netError = "SocketException";
    e.netMessage = "Connection reset";
    e.netRootCause = "SocketException";
    e.multiplayerDisconnect = true;
    e.suspectPage = "connection-refused";
    delete e.priority;
  }
  const finalExit = Array.from(t.matchAll(/Process exited with status:\s*exit code:\s*(0x[0-9a-f]+|[1-9]\d*)/gi)).pop();
  if (finalExit && /logged in with entity id|加入了游戏|joined server/i.test(t)
      && !/Minecraft Crash Report/.test(finalCrash) && !finalLiveAnchor && !finalMixinFailure && !multiplayerReset) {
    e.type = "process_exit";
    e.exitCodeRaw = finalExit[1];
    e.playedBeforeExit = true;
    delete e.priority; delete e.suspectPage;
  }
  // 完整静态初始化链不是“没有 Java 异常”：外层 EII 与内层 NPE 都要保留。
  const finalInitializerFailure = Array.from(t.matchAll(/Caused by:\s*(?:java\.lang\.)?ExceptionInInitializerError(?::[^\n]*)?/gi)).pop();
  if (e.type === "process_exit" && finalInitializerFailure) {
    const initScope = t.slice(finalInitializerFailure.index, finalInitializerFailure.index + 9000);
    const initNpe = initScope.match(/Caused by:\s*(?:java\.lang\.)?NullPointerException:?\s*([^\n]*)/i);
    const initFrames = Array.from(initScope.matchAll(/^[^\n]*?\bat\s+(?:TRANSFORMER\/([\w.-]+)@([\w.+~-]+)\/|knot\/\/)?([\w.$]+)\.([\w$<>]+)\(/gm));
    const initOwner = initFrames.filter((f) => f[1] && !/^(?:minecraft|forge|neoforge|fml|fmlloader)$/i.test(f[1])).pop();
    const npeFrame = initNpe ? initScope.slice(initNpe.index).match(/^[^\n]*?\bat\s+(?:TRANSFORMER\/([\w.-]+)@([\w.+~-]+)\/|knot\/\/)?([\w.$]+)\.([\w$<>]+)\(/m) : null;
    if (initOwner && initNpe) {
      e.type = "config_init_npe";
      e.modId = initOwner[1];
      e.configClass = npeFrame?.[3] || "";
      e.npe = (initNpe[1] || "").trim();
      e.runtimeFrame = npeFrame ? `${npeFrame[3]}.${npeFrame[4]}` : "";
      e.runtimeModConfirmed = true;
      e.suspectPage = "null-pointer-exception";
      delete e.priority; delete e.suspect;
    }
  }

  // 最终加载失败覆盖后台线程的 ZIP/权限等早期异常；依赖行才是阻止启动的现场。
  if (e.depIssues?.length && ["zip_corrupt", "access_disk", "config_parse", "process_exit", "log_truncated"].includes(e.type)
      && /Error during pre-loading phase|ModLoadingException|Some of your mods are incompatible/i.test(t)
      && !/Minecraft Crash Report/.test(finalCrash)) {
    const dep = e.depIssues[0];
    e.type = dep.missing ? "missing_dep" : "version_mismatch";
    e.target = dep.id;
    e.modId = dep.modId;
    e.expected = dep.range;
    e.actual = dep.actual;
    delete e.priority; delete e.suspectPage;
  }

  // 主线程重启动失败时保留直接缺类调用方；深层 Caused by 作为第二条证据，不能反客为主。
  const directCoreMissing = Array.from(t.matchAll(/(?:Caused by:\s*)?java\.lang\.NoClassDefFoundError:\s*([\w.$/]+)/gi))
    .find((m) => /iceandfire.*patcher/i.test(m[1]));
  if (directCoreMissing) {
    const scope = t.slice(directCoreMissing.index, directCoreMissing.index + 4000);
    const caller = scope.match(/([\w.$]+)\.getASMTransformerClass\(/);
    const rootMissing = scope.match(/(?:Caused by:\s*)?java\.lang\.(?:NoClassDefFoundError|ClassNotFoundException):\s*(net\.ilexiconn\.[\w.$/]+)/i);
    e.type = "missing_class";
    e.missingClass = directCoreMissing[1].replace(/\//g, ".");
    e.missingClassError = "NoClassDefFoundError";
    e.missingCallerClass = caller?.[1] || "";
    e.missingClassChain = rootMissing?.[1].replace(/\//g, ".") || "";
    e.missingCallerMod = /iceandfire/i.test(e.missingClass) ? "iceandfire" : e.missingCallerMod || "";
    delete e.priority; delete e.suspectPage;
  }

  // 资源重载线程最终缺方法并终止进程：早期 Vulkan 能力探测和 Realms 401 只是背景。
  const soundPhysicsMember = Array.from(t.matchAll(/NoSuchMethodError:\s*([^\n]*org\.lwjgl\.openal\.ALC10\.alcGetCurrentContext\([^\n]*)/gi)).pop();
  if (soundPhysicsMember && /Stopping!\s*\r?\nEGLBridge:\s*Terminating/i.test(t)) {
    const memberScope = t.slice(soundPhysicsMember.index, soundPhysicsMember.index + 5000);
    const caller = memberScope.match(/^[ \t]*at\s+(?:knot\/\/)?(com\.sonicether\.soundphysics\.SoundPhysics)\.([\w$<>]+)\(/m);
    e.type = "final_member_mismatch";
    e.memberKind = "NoSuchMethodError";
    e.memberRaw = `NoSuchMethodError: ${soundPhysicsMember[1].trim()}`;
    e.member = soundPhysicsMember[1].trim();
    e.memberClass = "org.lwjgl.openal.ALC10";
    e.memberMethod = "alcGetCurrentContext";
    e.memberCallerFrame = caller ? `${caller[1]}.${caller[2]}` : "";
    e.memberOwner = "soundphysics";
    e.memberOwnerName = "SoundPhysics";
    e.memberTargetOwner = "LWJGL 原生库";
    e.memberTargetClass = "org.lwjgl.openal.ALC10";
    e.memberNativeLibrary = true;
    e.suspectPage = "nosuchmethoderror";
    delete e.priority;
  }

  // 多个最终缺失依赖必须全部进入方案，不能只展开加载器建议修复的第一条。
  const finalMissingRows = Array.from(t.matchAll(/Mod ID:\s*'([\w.-]+)',\s*Requested by:\s*'([\w.-]+)',\s*Expected range:\s*'([^']*)',\s*Actual version:\s*'\[MISSING\]'/gi))
    .map((m) => ({ id: m[1], modId: m[2], range: m[3], actual: "[MISSING]", missing: true }));
  if (finalMissingRows.length >= 1 && /Error during pre-loading phase|Some of your mods are incompatible|Failed to start FML/i.test(t)
      && !(e.depIssues || []).some((x) => !x.missing && String(x.range || "").trim())) {
    e.type = "missing_dep";
    e.missingDepRows = finalMissingRows;
    delete e.priority; delete e.suspectPage;
  }

  // 最终报告的直接原生库/帧缓冲异常覆盖早期可恢复权限、配置和后台异常。
  if (reportedHead && /(?:^|\.)UnsatisfiedLinkError$/.test(reportedHead[1]) && /not accessible for the namespace/i.test(reportedHead[2])) {
    const nativeScope = finalCrash.slice(reportedHead.index, reportedHead.index + 6000);
    const nativeFrame = nativeScope.match(/^[ \t]*at\s+TRANSFORMER\/([\w.-]+)@[^/]+\/([\w.$]+)\.([\w$<>]+)\(/m);
    const libPath = reportedHead[2].match(/^([^:]+\.so):/);
    if (!hasHsErr && !(e.internalError && e.jitCompiler)) e.type = "native_lib";
    e.libMod = nativeFrame?.[1] || e.finalAttributedMod || "";
    e.lib = libPath?.[1] || reportedHead[2].slice(0, 240);
    e.libName = (e.lib.split(/[\\/]/).pop() || "").replace(/:$/, "");
    e.dlopenNamespace = true;
    e.nativeCallerMod = e.libMod;
    delete e.priority; delete e.suspectPage;
  }
  if (reportedHead && /(?:^|\.)RuntimeException$/.test(reportedHead[1]) && /GL_FRAMEBUFFER_UNSUPPORTED/i.test(reportedHead[2])) {
    const fbScope = finalCrash.slice(reportedHead.index, reportedHead.index + 9000);
    const fbFrames = Array.from(fbScope.matchAll(/^[ \t]*at\s+([\w.$]+)\.([\w$<>]+)\(([^\n]*)/gm));
    const caller = fbFrames.find((f) => {
      const jar = (f[3].match(/~\[([^\]\n]+)/) || [])[1] || "";
      return jar && !/^(?:client-|forge-|fmlcore-|modlauncher-|bootstraplauncher-)/i.test(jar);
    });
    e.type = "gl_framebuffer";
    e.glStatus = "GL_FRAMEBUFFER_UNSUPPORTED";
    e.glRaw = "GL_FRAMEBUFFER_UNSUPPORTED";
    const transformerOwner = Array.from(fbScope.matchAll(/^[ \t]*at\s+TRANSFORMER\/([\w.-]+)@[^/]+\/([\w.$]+)\.[\w$<>]+\(/gm))
      .find((f) => !/^(?:minecraft|forge|neoforge|fml|fmlloader)$/i.test(f[1]));
    e.glMod = transformerOwner?.[1] || (caller ? modFromJar(((caller[3].match(/~\[([^\]\n]+)/) || [])[1] || "").split(/[!%:]/)[0]).toLowerCase() : "");
    if (!e.glMod) delete e.glMod;
    e.glCaller = transformerOwner ? `${transformerOwner[2]}.${(transformerOwner[0].match(/\.([\w$<>]+)\(/) || [])[1] || ""}`.replace(/\.$/, "") : caller?.[1] || "";
    e.glFrames = fbFrames.filter((f) => !/^(?:java\.|javax\.|jdk\.|sun\.|net\.minecraft\.|com\.mojang\.)/.test(f[1]))
      .slice(0, 6).map((f) => `${f[1]}.${f[2]}`);
    delete e.priority; delete e.suspectPage;
  }

  // 生命周期校验阶段的注册项异常：命名空间不是模组提供方，先前着色器失败也不能拼成实时归属。
  const finalRegistry = finalCrash.match(/Caused by:\s*(?:java\.lang\.)?NullPointerException:\s*Registry Object not present:\s*([\w.-]+:[\w./-]+)/i);
  if (finalRegistry && /GameData\$AttributeCallbacks\.onValidate|ForgeRegistry\.validateContent/.test(finalCrash)) {
    const shaderMissing = finalCrash.match(/Caused by:\s*java\.io\.FileNotFoundException:\s*([^\n]*owo:shaders\/[^\n]+)/i);
    e.type = "registry_object_missing";
    e.regObject = finalRegistry[1];
    e.regInGame = false;
    e.regClass = "net.minecraftforge.registries.RegistryObject.get";
    e.registryLifecycle = true;
    e.lifecycleFailure = /Failed to complete lifecycle event CONSTRUCT/i.test(t);
    e.priorShaderFailure = shaderMissing?.[1] || "";
    delete e.regJar; delete e.regMod;
    delete e.priority; delete e.suspectPage;
  }

  // 最终 ModLoadingException 只是外层包装时，直接 Caused by 的实时 NPE 才是根因；
  // 早期另一线程的缺类/Mixin 警告不能拼进这份最终异常。
  if (reportedHead && /(?:^|\.)ModLoadingException$/.test(reportedHead[1])) {
    const wrappedNpe = Array.from(finalCrash.matchAll(/Caused by:\s*(?:java\.lang\.)?NullPointerException:\s*([^\n]*)/gi)).pop();
    if (wrappedNpe) {
      const scope = finalCrash.slice(wrappedNpe.index, wrappedNpe.index + 4500);
      const frame = Array.from(scope.matchAll(/^[ \t]*at\s+(?:TRANSFORMER\/([\w.-]+)@([\w.+~-]+)\/|knot\/\/)?([\w.$]+)\.([\w$<>]+)\([^\n]*~\[([^\]\n]+\.jar)/gm))
        .find((f) => !/^(?:java|javax|jdk|sun|net\.minecraft|net\.minecraftforge|net\.neoforged|net\.fabricmc|org\.spongepowered|com\.google|com\.mojang|cpw|org\.lwjgl)\./.test(f[3]));
      e.type = "runtime_npe";
      e.runtimeLive = false;
      e.npe = wrappedNpe[1].trim().slice(0, 220);
      e.runtimeDesc = (finalCrash.match(/Description:\s*([^\n]+)/i) || [])[1] || "";
      e.runtimeClass = frame?.[3] || "";
      e.runtimeFrame = frame ? `${frame[3]}.${frame[4]}` : "";
      e.runtimeMod = frame?.[1] || (frame?.[5] ? modFromJar(frame[5]) : "");
      e.runtimeModName = e.runtimeMod;
      e.runtimeVersion = frame?.[2] || "";
      e.runtimeModConfirmed = !!e.runtimeMod;
      e.wrappedFinalNpe = true;
      for (const key of ["missingClass", "missingClassError", "missingCallerClass", "missingCallerMod", "mixinName", "mixinConfig", "rootCause", "rootCauseType", "exceptionType", "exceptionMsg"]) delete e[key];
      delete e.priority; delete e.suspectPage; delete e.suspect;
    }
  }

  // Mixin attach 阶段的最终 ClassNotFoundException 是致命根因；早先另一 Mixin 的
  // remappable @Shadow 校验错误即使已打印，也不能覆盖后面真正终止启动的 attach 失败。
  const attachMissing = Array.from((finalCrash || t).matchAll(/MixinPreProcessorException:\s*Attach error for\s+([\w.${}-]+\.json):([\w.$]+)\s+from mod\s+([\w.-]+?)(?=\s|->|@|\[|:|]|$)[^\n]*/gi)).pop();
  if (attachMissing) {
    const attachScope = (finalCrash || t).slice(attachMissing.index, attachMissing.index + 18000);
    const attachClass = Array.from(attachScope.matchAll(/Caused by:\s*(?:java\.lang\.)?ClassNotFoundException:\s*([\w.$/]+)/g)).pop();
    if (attachClass) {
      if (!e.type || !["mixin", "mixin_missing_mod"].includes(e.type)) e.type = "mixin";
      e.mixinAttachMissing = true;
      e.mixinConfig = attachMissing[1];
      e.mixinName = attachMissing[2];
      e.modId = attachMissing[3];
      e.missingClass = attachClass[1].replace(/\//g, ".");
      e.missingClassOwner = e.missingClass.match(/\.mods\.([\w-]+)\./i)?.[1] || "";
      e.missingClassError = "ClassNotFoundException";
      e.suspectPage = "classnotfoundexception";
      for (const key of ["mixinDetail", "targetClass", "injectionFailed", "remappableShadow", "priority", "suspect", "finalAttributedMod"]) delete e[key];
    }
  }

  // Kilt 的最终加载汇总是根因；后台账号 401 与它没有因果关系。
  const kiltLoading = /Kilt:\s*Failed to load NeoForge mods![\s\S]{0,5000}?ModLoadingException:\s*Loading errors encountered:/i.test(t);
  if (kiltLoading) {
    const loadingRows = Array.from(t.matchAll(/^[ \t]*-\s*.+?\s+\(([\w.-]+)\)\s+has failed to load correctly\s*\n\s*([\w.$]+):\s*([^\n]+)/gm));
    if (loadingRows.length) {
      e.type = "mod_registration_failed";
      e.loadingErrors = Array.from(new Map(loadingRows.map((m) => [`${m[1]}|${m[2]}|${m[3].trim()}`, { mod: m[1], errorType: m[2], message: m[3].trim() }])).values());
      e.loadingMod = loadingRows[0][1];
      e.loadingErrorType = loadingRows[0][2];
      e.loadingMessage = loadingRows[0][3].trim();
      e.suspectPage = "mod-loading-failed";
      for (const key of ["authError", "authPath", "signedJwt", "priority", "suspect"]) delete e[key];
    }
  }

  // Forge 明确报告依赖环时，即使日志随后截断，也不能只写“未知原因”。
  if (/Mod Sorting failed\.\s*\r?\n\s*Detected Cycles:/i.test(t)) {
    const cycleText = (t.match(/Detected Cycles:\s*([^\n]+)/i) || [])[1] || "";
    e.type = "mod_sort_failed";
    e.sortCycleCount = cycleText ? cycleText.split(/\],\s*\[/).length : 0;
    e.sortCycleEvidence = cycleText.trim().slice(0, 500);
    e.suspectPage = "mod-loading-failed";
    delete e.priority; delete e.suspect;
  }

  // 最终 MixinApplyError 的配置/模组和末端 InvalidMixinException 已明确时，直接采用，
  // 不让更早的目标类缺失 WARN 保留模糊归属。
  const finalMixinCaused = Array.from((finalCrash || t).matchAll(/Caused by:\s*(?:org\.spongepowered\.asm\.mixin(?:\.[\w$]+)*\.)?MixinApplyError:\s*Mixin\s*\[([\w.${}-]+\.json):([\w.$]+)\s+from mod\s+([\w.-]+?)(?=\s|->|@|\[|:|]|$)\]/gi)).pop();
  if (finalMixinCaused) {
    const scope = (finalCrash || t).slice(finalMixinCaused.index, finalMixinCaused.index + 16000);
    const invalid = scope.match(/(?:InvalidMixinException|InvalidInjectionException):\s*([^\n]+)/i);
    const missingMixinClass = (invalid?.[1] || "").match(/The specified mixin '([\w.$]+)' was not found/i);
    const missingAnnotation = /missing an @Mixin annotation/i.test(invalid?.[1] || "");
    e.type = missingMixinClass ? "mixin_class_missing" : missingAnnotation ? "mixin_annotation_missing" : "mixin";
    if (missingAnnotation) {
      delete e.targetClass;
      e.suspectPage = "mixin-class-target-missing";
    }
    e.mixinConfig = finalMixinCaused[1];
    e.mixinName = finalMixinCaused[2];
    e.modId = finalMixinCaused[3];
    e.mixinException = "MixinApplyError";
    e.mixinStage = /FAILED during APPLY/i.test(scope) ? "APPLY" : "PREPARE";
    e.mixinDetail = invalid?.[1]?.trim().slice(0, 220) || `Mixin ${e.mixinStage} 失败`;
    if (missingMixinClass) {
      e.mixinClass = missingMixinClass[1];
      const escapedId = e.modId.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const sourceJar = t.match(new RegExp(`Found mod file "?([^"\\n]*${escapedId}[^"\\n]*?-sources\\.jar)"?`, "i"));
      if (sourceJar) { e.mixinJar = sourceJar[1]; e.mixinSourcesJar = sourceJar[1]; }
    }
    // 下游渲染症状不是首个 Mixin 失败的归属；不能让核心 jar 或受害模组覆盖真实 Mixin 来源。
    delete e.finalAttributedMod;
    delete e.finalExceptionClass;
    delete e.finalExceptionMethod;
    delete e.finalAttributedFrame;
    delete e.priority; delete e.suspect; delete e.suspectPage;
    if (e.type === "mixin_annotation_missing") e.suspectPage = "mixin-class-target-missing";
  }

  // LiteLoader/LaunchWrapper 混用旧 Mixin：最终配置版本校验失败不能被 SecurityManager 的 ExitTrapped 噪声覆盖。
  const mixinSubsystemMismatch = t.match(/MixinInitialisationError:\s*Required mixin config\s+([\w.$-]+\.json)\s+requires mixin subsystem version\s+([\d.]+)(?:\s+but\s+([\d.]+)\s+was found)?/i);
  if (mixinSubsystemMismatch) {
    e.type = "mixin";
    e.mixinConfig = mixinSubsystemMismatch[1];
    e.mixinName = mixinSubsystemMismatch[1];
    e.modId = mixinSubsystemMismatch[1].replace(/^mixins\./i, "").replace(/\.json$/i, "");
    e.mixinException = "MixinInitialisationError";
    e.mixinDetail = `Required mixin config ${mixinSubsystemMismatch[1]} requires mixin subsystem version ${mixinSubsystemMismatch[2]}${mixinSubsystemMismatch[3] ? ` but ${mixinSubsystemMismatch[3]} was found` : ""}`;
    e.mixinVersionRequired = mixinSubsystemMismatch[2];
    e.mixinVersionActual = mixinSubsystemMismatch[3] || (t.match(/\bbut\s+([\d.]+)\s+was found/i) || [])[1] || (t.match(/MIXIN Subsystem Version=([\d.]+)/i) || [])[1] || "";
    const owner = Array.from(t.slice(mixinSubsystemMismatch.index, mixinSubsystemMismatch.index + 5000).matchAll(/^[ \t]*at\s+([\w.$]+)\.([\w$<>]+)\([^\n]*?\)(?:\s+\[([^\]\n]+\.jar[^\]\n]*)\])?/gm))
      .find((f) => !/^(?:java|javax|jdk|sun|org\.spongepowered|net\.minecraft|net\.minecraftforge|cpw|org\.apache|io\.netty)\./i.test(f[1]));
    if (owner) {
      e.mixinConfigFrame = `${owner[1]}.${owner[2]}`;
      if (owner[3]) e.mixinJar = owner[3];
    }
    delete e.priority; delete e.suspect; delete e.suspectPage;
  }

  // NeoForge 的 FATAL Mixin prepare 失败：具体配置、模组和插件 NPE 已点明，不能只保留“相关模组”。
  const fatalMixinPrepare = Array.from(t.matchAll(/\[[^\]\n]*FATAL[^\]\n]*\]:\s*Mixin prepare for mod\s+([\w.-]+)\s+failed preparing\s+([\w.$-]+)\s+in\s+([\w.${}-]+\.json):\s*([^\n]+)/gi)).pop();
  if (fatalMixinPrepare && !(hasHsErr || (e.internalError && e.jitCompiler))) {
    const scope = t.slice(fatalMixinPrepare.index, fatalMixinPrepare.index + 12000);
    const ownerFrame = Array.from(scope.matchAll(/^[ \t]*at\s+(?:TRANSFORMER\/([\w.-]+)@([\w.+~-]+)\/)?([\w.$]+)\.([\w$<>]+)\(/gm))
      .find((f) => f[1] === fatalMixinPrepare[1]);
    const missingClass = (fatalMixinPrepare[4].match(/The specified mixin '([\w.$]+)' was not found/i)
      || scope.match(/The specified mixin '([\w.$]+)' was not found/i) || [])[1] || "";
    e.type = missingClass ? "mixin_class_missing" : "mixin";
    e.modId = fatalMixinPrepare[1];
    e.mixinConfig = fatalMixinPrepare[3];
    e.mixinName = missingClass ? fatalMixinPrepare[2].split(".").pop() : fatalMixinPrepare[2];
    e.mixinException = "InvalidMixinException";
    e.mixinStage = "PREPARE";
    e.mixinDetail = fatalMixinPrepare[4].trim().slice(0, 300);
    if (missingClass) e.mixinClass = missingClass;
    const sourceJar = t.match(new RegExp(`Found mod file "?([^"\\n]*${e.modId.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}[^"\\n]*?-sources\\.jar)"?`, "i"));
    if (sourceJar) { e.mixinJar = sourceJar[1]; e.mixinSourcesJar = sourceJar[1]; }
    e.mixinNpe = /ModList\.get\(\)[\s\S]{0,160}is null/i.test(scope);
    e.fatalMixinNpeFrame = ownerFrame ? `${ownerFrame[3]}.${ownerFrame[4]}` : "";
    e.finalAttributedMod = fatalMixinPrepare[1];
    e.finalAttributedFrame = ownerFrame ? `${ownerFrame[3]}.${ownerFrame[4]}` : "";
    delete e.priority; delete e.suspect; delete e.suspectPage;
  }

  // 无实时崩溃报告的 IndexOutOfBounds 仍要有明确类型；只有原版/Loader 帧时不虚构模组。
  const unreportedIndex = t.match(/Unreported exception thrown![^\n]*\n\s*(?:java\.lang\.)?IndexOutOfBoundsException(?::\s*([^\n]*))?/i);
  if (unreportedIndex) {
    const scope = t.slice(unreportedIndex.index, unreportedIndex.index + 8000);
    e.type = "runtime_index";
    e.indexMessage = (unreportedIndex[1] || "").trim();
    e.indexFrames = Array.from(scope.matchAll(/^[ \t]*at\s+(?:knot\/\/)?((?:net\.minecraft|com\.mojang|net\.fabricmc)\.[\w.$]+)\.([\w$<>]+)\(/gm))
      .slice(0, 8).map((f) => `${f[1]}.${f[2]}`);
    delete e.priority; delete e.suspectPage; delete e.suspect;
  }

  // 启动器 DataStore 的 ENOSPC 只能证明应用数据写入失败，不能自动说成游戏存档保存失败。
  if (/ENOSPC\s*\(No space left on device\)/i.test(t) && /androidx\.datastore|DataStoreImpl|OkioStorage/i.test(t)) {
    e.diskWriteContext = "Android DataStore 写入应用数据";
    e.diskWriteFrames = Array.from(t.matchAll(/^[ \t]*at\s+([\w.$]+)\.([\w$<>]+)\(/gm)).slice(0, 8)
      .map((f) => `${f[1]}.${f[2]}`).filter((f) => /datastore|okio/i.test(f));
  }

  // 最终实时异常压过早期重复记录的另一异常。归属只取这一段真实调用帧，
  // 包名中的 collection/gui 等通用段不是模组 ID。
  const finalExceptionOwner = (scope) => {
    const rows = parseModList(t);
    const installedIds = new Set(Array.from(t.matchAll(/\|\s*([\w.-]+)\s*\|/g), (x) => x[1].toLowerCase()));
    const frames = Array.from(scope.matchAll(/^[ \t]*at\s+(?:TRANSFORMER\/([\w.-]+)@([\w.+~-]+)\/|knot\/\/)?([\w.$]+)\.([\w$<>]+)\(([^\n]*)/gm));
    for (const f of frames) {
      if (f[1] && !/^(?:minecraft|forge|neoforge|fml|fmlloader)$/i.test(f[1])) {
        return { mod: f[1], frame: `${f[3]}.${f[4]}`, jar: "" };
      }
    }
    for (const f of frames) {
      if (/^(?:java|javax|jdk|sun|net\.minecraft|net\.minecraftforge|net\.neoforged|net\.fabricmc|org\.spongepowered|com\.mojang|cpw|org\.lwjgl|com\.google|org\.apache)\./i.test(f[3])) continue;
      const jar = (f[5].match(/~\[([^\]\n]+\.jar)/) || f[5].match(/\[([^\]\n]+\.jar)/) || [])[1];
      if (jar && !/^(?:client-|forge-|fmlcore-|modlauncher-|bootstraplauncher-|securejarhandler-)/i.test(jar)) {
        const row = rows.find((r) => r.jar?.toLowerCase() === jar.split(/[!%:]/)[0].split(/[\\/]/).pop().toLowerCase());
        return { mod: row?.id || modFromJar(jar.split(/[!%:]/)[0].split(/[\\/]/).pop()), frame: `${f[3]}.${f[4]}`, jar };
      }
    }
    for (const f of frames) {
      if (/^(?:java|javax|jdk|sun|net\.minecraft|net\.minecraftforge|net\.neoforged|net\.fabricmc|org\.spongepowered|com\.mojang|cpw|org\.lwjgl|com\.google|org\.apache)\./i.test(f[3])) continue;
      const row = rows.find((r) => r.id && f[3].toLowerCase().includes(`.${r.id.toLowerCase()}.`));
      const installed = f[3].split(".").map((x) => x.toLowerCase()).find((x) => installedIds.has(x));
      if (row || installed) return { mod: row?.id || installed, frame: `${f[3]}.${f[4]}`, jar: row?.jar || "" };
    }
    return { mod: "", frame: "", jar: "" };
  };
  // 以下实时失败不属于早期 Mixin/模型警告；每段都从自己的真实调用帧取归属。
  const tickConnection = directFinal && /(?:^|\.)IllegalStateException$/.test(directFinal[1]) && /Connection between node/i.test(directFinal[2] || "")
    ? endScope.match(/^[ \t]*at\s+TRANSFORMER\/([\w.-]+)@[^/]+\/([\w.$]*FrequencyBandManager)\.([\w$<>]+)\(/m)
    : Array.from(t.matchAll(/java\.lang\.IllegalStateException:\s*Connection between node[^\n]*\n(?:[\s\S]*?)^[ \t]*at\s+TRANSFORMER\/([\w.-]+)@[^/]+\/([\w.$]*FrequencyBandManager)\.([\w$<>]+)\(/gm)).pop();
  if (tickConnection) {
    e.type = "server_tick_illegal_state";
    e.tickStateMod = tickConnection[1];
    e.tickStateFrame = `${tickConnection[2]}.${tickConnection[3]}`;
    e.tickStateMessage = (directFinal?.[2] || tickConnection[0].match(/java\.lang\.IllegalStateException:\s*([^\n]+)/)?.[1] || "").trim().slice(0, 300);
    for (const key of ["mixinName", "mixinConfig", "mixinDetail", "targetClass", "injectionFailed"]) delete e[key];
    delete e.priority; delete e.suspectPage; delete e.suspect;
  }
  const lowJavaInit = Array.from(t.matchAll(/Failed to create mod instance\.\s*ModID:\s*([\w.-]+)[^\n]*\n\s*((?:[\w$]+\.)*[\w$]*(?:Exception|Error)):\s*Java runtime version too low:\s*([^\n]+)/gi)).pop();
  if (lowJavaInit) {
    e.type = "mod_java_too_low";
    e.lowJavaMod = lowJavaInit[1];
    e.lowJavaVersion = lowJavaInit[3].trim().slice(0, 80);
    e.lowJavaClass = (t.slice(lowJavaInit.index, lowJavaInit.index + 3000).match(/^[ \t]*at\s+([\w.$]+)\.<init>\(/m) || [])[1] || "";
    delete e.priority; delete e.suspectPage; delete e.suspect;
  }
  const nameCacheSave = Array.from(t.matchAll(/^[ \t]*at\s+TRANSFORMER\/([\w.-]+)@[^/]+\/([\w.$]*NameCacheManager)\.(save|onLevelSave)\([^\n]*\n(?:[\s\S]*?)^[ \t]*Caused by:\s*java\.io\.IOException:\s*([^\n]+)/gm)).pop();
  if (nameCacheSave && /onLevelSave|LevelEvent\$Save/.test(t.slice(Math.max(0, nameCacheSave.index - 1200), nameCacheSave.index + 3000))) {
    e.type = "server_save_io";
    e.saveIoMod = nameCacheSave[1];
    e.saveIoFrame = `${nameCacheSave[2]}.${nameCacheSave[3]}`;
    e.saveIoMessage = nameCacheSave[4].trim().slice(0, 220);
    delete e.priority; delete e.suspectPage; delete e.suspect;
  }
  const screenshotGl = Array.from(t.matchAll(/java\.lang\.IllegalStateException:\s*Couldn't perform copyTobuffer[^\n]*\n(?:[\s\S]*?)^[ \t]*at\s+(?:knot\/\/)?([\w.$]+)\.(grab)\([^\n]*\n(?:[\s\S]*?)^[ \t]*at\s+(?:knot\/\/)?([\w.$]+)\.(handleScreenshotKeyPressed)\(/gm)).pop();
  if (screenshotGl) {
    e.type = "screenshot_gl_error";
    e.screenshotFrame = `${screenshotGl[1]}.${screenshotGl[2]}`;
    e.screenshotModFrame = `${screenshotGl[3]}.${screenshotGl[4]}`;
    e.screenshotMessage = screenshotGl[0].match(/java\.lang\.IllegalStateException:\s*([^\n]+)/)?.[1]?.trim().slice(0, 220) || "";
    for (const key of ["missingClass", "missingClassError", "missingCallerClass", "missingCallerMod"]) delete e[key];
    delete e.priority; delete e.suspectPage; delete e.suspect;
  }
  // 资源/模型加载错误后只有失败退出码、没有最终异常时，根因仍未知，不能把早期 IllegalArgumentException 当致命项。
  if ((["illegalargumentexception", "model_parse"].includes(e.type) || (!e.type && /there is no corresponding model file/i.test(t)))
      && /Process exited with status:\s*exit code:\s*(?:1|0xffffffff)\b/i.test(t)
      && !/Minecraft Crash Report|Reported exception thrown|Unreported exception thrown|Encountered an unexpected exception|Exception in thread|ModLoadingException|\[(?:main\/)?FATAL\][^\n]*(?:Exception|Error):/i.test(t)) {
    e.type = "process_exit";
    delete e.priority; delete e.suspectPage; delete e.suspect;
  }

  const finalNsee = reportedSource.match(/Caused by:\s*((?:[\w$]+\.)*NoSuchElementException):\s*([^\n]*)/i)
    || (directReported && /(?:^|\.)NoSuchElementException$/.test(directReported[1]) ? directReported : null);
  if (finalNsee) {
    const scope = reportedSource.slice(finalNsee.index, finalNsee.index + 6000);
    const owner = finalExceptionOwner(scope);
    e.type = "nosuch_element";
    e.noSuchRaw = `${finalNsee[1]}: ${finalNsee[2].trim()}`.trim();
    e.noSuchMod = owner.mod;
    e.noSuchModFrame = owner.frame;
    e.noSuchTrimFrame = scope.match(/^[ \t]*at\s+(?:knot\/\/)?([\w.$]+\.(?:ArmorTrim|renderArmorTrim)[\w.$]*)\([^\n]*/m)?.[1] || "";
    delete e.priority; delete e.suspectPage; delete e.suspect;
  }
  const finalInitializer = reportedSource.match(/Description:[^\n]*\n\s*((?:[\w$]+\.)*ExceptionInInitializerError)(?::\s*([^\n]*))?(?=\s*(?:\r?\n|$))/i);
  if (finalInitializer && !/A required function is missing|spvSoftwareVersionString/i.test(reportedSource.slice(finalInitializer.index, finalInitializer.index + 2000))) {
    const cause = reportedSource.slice(finalInitializer.index).match(/Caused by:\s*(?:java\.lang\.)?NullPointerException(?::\s*([^\n]*))?/i);
    if (cause) {
      const scope = reportedSource.slice(finalInitializer.index, finalInitializer.index + 7000);
      const causeScope = reportedSource.slice(finalInitializer.index + cause.index + cause[0].length);
      const rootFrame = Array.from(causeScope.matchAll(/^[ \t]*at\s+(?:knot\/\/)?([\w.$]+)\.([\w$<>]+)\([^\n]*/gm))
        .find((frame) => !/^(?:java|javax|jdk|sun|com\.sun|com\.modrinth\.theseus|net\.minecraft|net\.fabricmc|com\.mojang|cpw\.|mio\.|org\.spongepowered)(?:\.|$)/i.test(frame[1]));
      const owner = finalExceptionOwner(scope);
      e.type = "runtime_npe";
      e.runtimeLive = !finalCrash;
      e.npe = (cause[1] || "").trim().slice(0, 220);
      e.runtimeDesc = (reportedSource.match(/Description:\s*([^\n]+)/i) || [])[1] || "类初始化失败";
      e.runtimeClass = owner.frame.split(".").slice(0, -1).join(".");
      e.runtimeFrame = owner.frame;
      e.runtimeMod = owner.mod;
      e.runtimeModConfirmed = !!owner.mod;
      e.npeRootClass = rootFrame?.[1] || "";
      e.classInitRoot = finalInitializer[1];
      for (const key of ["netError", "netMessage", "netUrl", "netHost", "configFile", "configMod", "configError"]) delete e[key];
      delete e.priority; delete e.suspectPage; delete e.suspect;
    }
  }
  if (directReported && /(?:^|\.)IllegalStateException$/.test(directReported[1])
      && /is not valid in current registry set/i.test(directReported[2]) && /Saving entity NBT/i.test(reportedSource)) {
    const registry = directReported[2].match(/ResourceKey\[minecraft:enchantment\s*\/\s*([\w:.-]+)\]/i)
      || directReported[2].match(/([\w.-]+:[\w./-]+)/);
    const item = reportedSource.match(/Error saving \[[^\]]*?([\w.-]+:[\w./-]+)\]/i);
    e.type = "save_registry_missing";
    e.saveRegistry = registry?.[1] || "";
    e.saveItem = item?.[1] || "";
    e.saveRegistryDetail = directReported[2].trim().slice(0, 300);
    e.saveDesc = (reportedSource.match(/Description:\s*([^\n]+)/i) || [])[1] || "Saving entity NBT";
    for (const key of ["configFile", "configMod", "configError", "configFrame", "regMod", "regJar", "modId"]) delete e[key];
    delete e.priority; delete e.suspectPage; delete e.suspect;
  }
  // 无完整报告时，模组实例化失败及其首个模组栈帧仍是明确根因；后续崩溃报告保存提示不能替代它。
  if (!finalCrash) {
    const init = t.match(/Failed to create mod instance\.\s*ModID:\s*([\w.-]+)[^\n]*\n\s*((?:[\w$]+\.)*[\w$]*(?:Exception|Error)):\s*([^\n]*)/i);
    if (init && /ArrayIndexOutOfBoundsException/.test(init[2])) {
      const scope = t.slice(init.index, init.index + 5000);
      const owner = finalExceptionOwner(scope);
      const dependency = scope.match(/TRANSFORMER\/([\w.-]+)@/i);
      e.type = "mod_init_crash";
      e.modId = init[1];
      e.initCauseClass = init[2];
      e.initCauseKind = init[2].split(".").pop();
      e.initCauseDetail = init[3].trim().slice(0, 240);
      const modFrame = scope.match(new RegExp(`^\\s*at\\s+(TRANSFORMER/${e.modId.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}@[^\\n]+)`, "mi"));
      e.initFrame = modFrame?.[1] || owner.frame || (scope.match(/^[ \t]*at\s+(TRANSFORMER\/[^\n]+)/m) || [])[1] || "";
      if (dependency && dependency[1] !== e.modId) e.initDependencyMod = dependency[1];
      delete e.priority; delete e.suspectPage; delete e.suspect;
    }
  }

  // 生命周期 CONSTRUCT 中多个模组在 ASM ClassReader 失败：列出全部真实失败模组，不把它误报成 TOML 配置解析。
  if (/Failed to complete lifecycle event CONSTRUCT/i.test(t) && /Failed to create mod instance\.\s*ModID:/i.test(t)) {
    const constructMods = t.split(/(?=Failed to create mod instance\.)/i).map((block) => {
      const x = block.match(/Failed to create mod instance\.\s*ModID:\s*([\w.-]+),\s*class\s+([\w.$]+)/i);
      return x && /IllegalArgumentException[\s\S]{0,1800}?org\.objectweb\.asm[\w.@]*\/?org\.objectweb\.asm\.ClassReader|<init>\(ClassReader\.java:/i.test(block.slice(0, 1800))
        ? { id: x[1], className: x[2] } : null;
    }).filter(Boolean);
    if (constructMods.length) {
      e.type = "mod_construct_failed";
      e.constructMods = constructMods;
      e.constructPackWarning = /Missing pack_format|pack_format[^\n]{0,80}(?:missing|缺少)/i.test(t);
      delete e.priority; delete e.suspectPage; delete e.suspect;
      delete e.configFile; delete e.configMod; delete e.configError; delete e.configFrame;
    }
  }

  // 实时服务器缺类：保留直接调用方，Kotlin 标准库类缺失不能只说“组件未知”。
  const runtimeMissing = t.match(/Encountered an unexpected exception[\s\S]{0,300}?java\.lang\.NoClassDefFoundError:\s*([\w$./-]+)/i);
  if (runtimeMissing && /^kotlin[./]/i.test(runtimeMissing[1])) {
    const scope = t.slice(runtimeMissing.index, runtimeMissing.index + 7000);
    const owner = finalExceptionOwner(scope);
    if (owner.mod) {
      e.type = "missing_class";
      e.missingClass = runtimeMissing[1];
      e.missingClassError = "NoClassDefFoundError";
      e.runtimeMissingMod = owner.mod;
      e.runtimeMissingInWorld = /logged in with entity id|joined the game|加入了游戏/i.test(t.slice(0, runtimeMissing.index));
      e.missingCallerClass = owner.frame;
      e.suspectPage = "noclassdeffounderror";
      delete e.priority; delete e.suspect;
    }
  }

  // LWJGL 报“当前线程无 GL 上下文”并令 JVM abort：这是图形初始化失败，不是后台 OSHI NPE。
  if (/FATAL ERROR in native method:[\s\S]{0,500}?No context is current/i.test(t)) {
    e.type = "gl_context_missing";
    e.glFatalRaw = (t.match(/FATAL ERROR in native method:[^\n]+/i) || [""])[0].trim();
    const glStart = t.indexOf(e.glFatalRaw);
    e.glFatalFrames = Array.from(t.slice(glStart, glStart + 3000).matchAll(/^[ \t]*at\s+(?:knot\/\/)?([\w.$]+)\.([\w$<>]+)\(/gm))
      .slice(0, 5).map((f) => `${f[1]}.${f[2]}`);
    e.glNativeAbort = true;
    delete e.priority; delete e.suspectPage; delete e.suspect;
  }

  // 游戏版本依赖仍是首要阻塞；同时出现的 API 缺失作为后续验证项，不虚构 OptiFine 等组件。
  if (e.type === "version_mismatch" && /^minecraft$/i.test(e.target || "")) {
    const apiMissing = Array.from(t.matchAll(/NoSuchMethodError:\s*([^\n]+)/gi)).pop();
    if (apiMissing) e.apiMismatch = apiMissing[1].trim().slice(0, 260);
  }

  // 最终 Fabric 入口异常中的真实缺类优先于此前的 Mixin 警告；早期 WARN 不能替代最终崩溃根因。
  const finalEntry = Array.from(t.matchAll(/Could not execute entrypoint stage '[^']*' due to errors, provided by '([\w.-]+)'/gi))
    .filter((m) => /Caused by:\s*(?:java\.lang\.)?(?:NoClassDefFoundError|ClassNotFoundException)/i.test(t.slice(m.index + m[0].length, m.index + m[0].length + 8000)))
    .pop();
  if (finalEntry && !/Mod ID:\s*'[\w.-]+',\s*Requested by:/i.test(t)) {
    // 一个入口可汇总多个 preLaunch 错误；只取该入口自己的错误块，不能跨到下一个入口。
    const nextEntry = t.slice(finalEntry.index + finalEntry[0].length).search(/Could not execute entrypoint stage/i);
    const entryScope = t.slice(finalEntry.index, nextEntry >= 0 ? finalEntry.index + finalEntry[0].length + nextEntry : finalEntry.index + 8000);
    const entryMissingRows = Array.from(entryScope.matchAll(/Caused by:\s*(?:java\.lang\.)?(?:NoClassDefFoundError|ClassNotFoundException):\s*([\w$./-]+)/gi));
    // 同一入口聚合多个 Suppressed 时以最终叶子原因为准；普通单根入口保留首个 NoClassDef 的原始斜杠类名。
    const entryMissing = /Suppressed:/i.test(entryScope)
      ? entryMissingRows.pop()
      : entryMissingRows.find((row) => /NoClassDefFoundError/i.test(row[0])) || entryMissingRows[0];
    if (entryMissing && !/^(?:net[./]minecraft|net[./]fabricmc)[./]/i.test(entryMissing[1])) {
      // 第三方库类缺失不是名为 google 等包段的“前置模组”；只有加载器/API 专用归属才使用入口模板。
      e.type = /^(?:org[./]slf4j|org[./]apache|com[./]google)/i.test(entryMissing[1]) ? "missing_class" : "fabric_entrypoint";
      e.modId = finalEntry[1];
      // 入口块之前的通用抽取可能尚未看到真实提供方；只补日志清单中明确对应的版本与名称。
      const missingOwner = entryMissing[1].replace(/\//g, ".").split(".")[0];
      const ownerRow = t.match(new RegExp(`^[ \t]*${missingOwner.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}:\\s*(.*?)\\s+([\\w.+~-]+)[ \t]*$`, "im"));
      if (ownerRow) { e.mcInstalledDep = missingOwner; e.mcInstalledVersion = ownerRow[2]; }
      const callerRow = t.match(new RegExp(`^[ \t]*${e.modId.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}:\\s*(.*?)\\s+([\\w.+~-]+)[ \t]*$`, "im"));
      if (callerRow) e.missingCallerName = callerRow[1];
      if (e.missingClass !== entryMissing[1]) delete e.missingLib;
      e.missingClass = entryMissing[1];
      // 入口 owner 只是外层；最接近缺类的真实业务调用帧才属于本次失败。
      const isBusinessFrame = (cls) => !/^(?:java|javax|jdk|sun|net\.fabricmc|net\.minecraft|cpw\.|org\.spongepowered|mio\.)/i.test(cls);
      const callerFrame = entryMissingRows.map((row) => Array.from(entryScope.slice(row.index, row.index + 3000).matchAll(/^[ \t]*at\s+(?:knot\/\/)?([\w.$]+)\.[\w$<>]+\(/gm))
        .map((frame) => frame[1]).find(isBusinessFrame)
        || Array.from(entryScope.slice(Math.max(0, row.index - 6000), row.index).matchAll(/^[ \t]*at\s+(?:knot\/\/)?([\w.$]+)\.[\w$<>]+\(/gm))
          .map((frame) => frame[1]).reverse().find((cls) => isBusinessFrame(cls) && cls !== finalEntry[2]
            && parseModList(t).some((mod) => mod.id && cls.toLowerCase().includes(`.${mod.id.toLowerCase()}.`)))).find(Boolean);
      if (callerFrame && !/^(?:java|javax|jdk|sun|com\.sun|javafx|net\.fabricmc\.fabric\.api)[./]/i.test(entryMissing[1])) {
        const callerId = parseModList(t).find((row) => row.id && callerFrame.toLowerCase().includes(`.${row.id.toLowerCase()}.`))?.id || modIdFromClass(callerFrame);
        if (callerId && callerId !== finalEntry[1]) {
          e.type = "missing_class"; e.modId = callerId;
          e.missingCallerMod = callerId; e.missingCallerClass = callerFrame;
          e.suspectPage = /ClassNotFoundException/i.test(entryMissing[0]) ? "classnotfoundexception" : "noclassdeffounderror";
        }
      }
      const libOwner = entryMissing[1].replace(/\//g, ".").match(/^dev\.ftb\.mods\.([\w-]+)\./i);
      if (libOwner) e.missingLib = libOwner[1];
      for (const key of ["mixinName", "mixinConfig", "mixinClass", "mixinSourcesJar", "targetClass", "injectionMethod", "priority", "suspectPage", "suspect", "depId", "modName"]) delete e[key];
    }
  }

  // 资源加载中途结束不是“启动早期”；保留实际末行，不能把它改写成占位阶段。
  if (["log_truncated", "process_exit"].includes(e.type) && (!e.logPhase || e.logPhase === "boot") && /TextureAtlas\/INFO|Reloaded text layout engine|Reloading ResourceManager|Injecting existing registry data/i.test(t)) {
    e.logPhase = "resource";
    const tailLines = t.split(/\r?\n/).map((x) => x.trim()).filter((x) => x && !/^=+$/.test(x) && !/^(?:#\s*)?(?:Process exited|OpenJDK exited)/i.test(x));
    e.lastStage = (tailLines[tailLines.length - 1] || e.lastStage || "").slice(0, 200);
  }

  // 所有错加载器 WARN 都已被兼容加载器的 mapped 工件接管时，不能保留空的坏 jar 结论。
  if (e.type === "bad_mod_file" && !(e.badJars || []).length && (e.skippedCompatJars || []).length
      && !e.worldEntered
      && !/Minecraft Crash Report|Unreported exception thrown|Reported exception thrown|Exception in thread|Process exited with status/i.test(t)) {
    e.type = "log_truncated";
    e.logPhase = "boot";
    const tail = t.split(/\r?\n/).map((x) => x.trim()).filter((x) => x && !/^=+$/.test(x));
    e.lastStage = (tail[tail.length - 1] || "").slice(0, 200);
    delete e.priority; delete e.suspectPage;
  }

  // 后台可恢复的写入失败不是最终根因；后面只有退出码时保留为进程退出，不冒充配置损坏。
  if (e.type === "file_locked" && /preflight failed[\s\S]{0,500}FileSystemException/i.test(t)
      && !/Minecraft Crash Report|Unreported exception thrown|Reported exception thrown|Exception in thread|Failed to complete lifecycle event/i.test(t)) {
    e.type = "process_exit";
    delete e.file; delete e.priority; delete e.suspectPage;
  }

  // 生命周期失败段的最终缺类压过资源加载期间的模型/动画 WARN；归属继续使用真实异常栈。
  if (e.type === "model_parse" && /Failed to complete lifecycle event SIDED_SETUP/i.test(t)
      && e.missingClass && e.missingCallerClass && !/Minecraft Crash Report|Unreported exception thrown|Reported exception thrown/i.test(t)) {
    e.type = "missing_class";
    e.suspectPage = e.missingClassError === "NoClassDefFoundError" ? "noclassdeffounderror" : "classnotfoundexception";
    delete e.priority; delete e.suspect;
  }

  // 初始化包装器可能先把类型定为 mod_init_crash；真实 OOM 仍是最终根因，不能被后续初始化模板缩窄成普通更新建议。
  if (e.oomInitMod && /OutOfMemoryError|GC overhead limit exceeded/i.test(t) && e.type !== "oom") {
    e.type = "oom";
    delete e.priority; delete e.suspectPage;
  }

  // 同一加载轮次可能对不同包方向分别关键注入失败；全部列出，不能只保留最后一条。
  if (e.type === "mixin" && !(e.mixinFailures || []).length) {
    const criticalRows = [];
    const seenCritical = new Set();
    for (const row of t.matchAll(/Critical injection failure:([^\n]*?)\bin\s+([\w.${}-]+?\.json):([\w.${}-]+)[^\n]*?\bfrom mod\s+([\w.${}-]+)/gi)) {
      const key = `${row[2]}@@${row[3]}`;
      if (seenCritical.has(key)) continue;
      seenCritical.add(key);
      criticalRows.push({ mod: row[4], cfg: row[2], mixin: row[3], target: "", exc: "", detail: `Critical injection failure: ${row[1].trim()}`.slice(0, 240) });
    }
    if (criticalRows.length > 1) e.mixinFailures = criticalRows;
  }

  // 原版类缺失需要把调用方构建与实例真实 Minecraft 版本对照，不能只写“当前版本”。
  if (e.type === "missing_class" && !e.mcVersion) {
    const launchMc = t.match(/Minecraft argument:\s*--fml\.mcVersion\s*\nMinecraft argument:\s*([\w.-]+)/i);
    if (launchMc) e.mcVersion = launchMc[1];
  }

  // 启动器头部比压缩后的加载器横幅更完整；Java 过新时必须保留真实游戏版本，才能给出降级目标。
  if (e.type === "java_too_new" && !e.mcVersion) {
    const mc = t.match(/Minecraft Info:\s*([^\n]+)/i);
    if (mc) e.mcVersion = mc[1].split(/,\s*(?:Forge|NeoForge|Fabric)\b/i)[0].trim();
  }

  // 实体 tick 已锁定直接 NPE 时，压缩日志中附加的无关缺类不再保留为根因字段。
  if (e.type === "ticking_entity" && e.npe && !e.tickLinkError) {
    delete e.missingClass;
    delete e.missingClassError;
    delete e.missingCallerClass;
    delete e.missingCallerMod;
    delete e.missingClassFrame;
  }

  // 最终实时 NPE 接管后，早期缺类只能作为背景，不能在字段或方案里继续冒充根因。
  if (e.type === "runtime_npe" && e.runtimeLive && e.runtimeModConfirmed && e.finalAttributedMod === e.runtimeMod) {
    delete e.missingClass;
    delete e.missingClassError;
    delete e.missingCallerClass;
    delete e.missingCallerMod;
    delete e.missingClassFrame;
    delete e.tickLinkError;
  }

  // 致命 Mixin 的根因已由配置和注入失败锁定；后面的渲染/实例化症状不能借 finalAttributedMod 改写归属。
  if (/^mixin/.test(e.type || "") && e.modId) {
    delete e.finalAttributedMod;
    delete e.finalExceptionClass;
    delete e.finalExceptionMethod;
    delete e.finalAttributedFrame;
  }

  // 实体 tick 的异常帧与触发它的投射物可能属于不同模组；后者只说明触发路径，不替代直接根因。
  if (e.type === "runtime_npe" && (e.tickMod || e.runtimeMod)) {
    const owner = e.tickMod || e.runtimeMod;
    const trigger = Array.from(endScope.matchAll(/^[ \t]*at\s+TRANSFORMER\/([\w.-]+)@([\w.+~-]+)\/([\w.$]+)\.([\w$<>]+)\(/gm))
      .find((f) => !/^(?:minecraft|forge|neoforge|fml|fmlloader)$/i.test(f[1]) && f[1] !== owner && /entity|projectile/i.test(f[3]));
    if (trigger) {
      e.runtimeTriggerMod = trigger[1];
      e.runtimeTriggerFrame = `${trigger[3]}.${trigger[4]}`;
    }
  }

  e.launcherName = (t.match(/--versionType\s*\r?\n[▷>\s]*([^\r\n]+)/i) || t.match(/\b(ZalithLauncher[^\s]*|FCL[^\s]*|PCL[^\s]*)/i) || [])[1]?.trim() || "";
  const unsupportedMajors = Array.from(t.matchAll(/Unsupported class file major version (\d+)/gi));
  if (unsupportedMajors.length >= 3 && /(?:java\/lang\/|java\.lang\.|java\/util\/|java\.util\.)/i.test(t)) {
    e.type = "java_too_new";
    e.classMajor = Number(unsupportedMajors[0][1]);
    e.mixinTarget = (t.match(/Mixin transformation of ([\w.$]+) failed/i) || [])[1] || "";
    delete e.priority; delete e.suspectPage;
  }
  const directBadJars = [
    ...Array.from(t.matchAll(/(?:File\s+)([^\s"']+\.jar)\s+is not a jar file|error reading[^\n]*?([^\s"']+\.jar)/gi)),
    ...Array.from(t.matchAll(/Failed to read\s+([^\r\n]+?\.jar)\s+as a zip file:\s*invalid literal\/length code/gi)),
  ];
  if (directBadJars.length) {
    const badFiles = directBadJars.map((m) => readableJarName(m[1] || m[2])).filter(Boolean);
    e.file = badFiles[0];
    e.files = Array.from(new Set([...(e.files || []), ...badFiles]));
    if (/ZipException:\s*(?:invalid literal\/length code|zip file is empty|zip END header not found|invalid LOC header)/i.test(t)) {
      e.type = "zip_corrupt";
      e.zipError = (t.match(/ZipException:\s*([^\r\n]+)/i) || [])[1]?.trim().slice(0, 180) || "ZIP 数据损坏";
      delete e.priority; delete e.suspectPage;
    }
  }
  let finalResourceScope = finalCrash;
  const companionPlugin = t.match(/Error loading companion plugin class\s*\[([^\]]+)\][^\n]*/i);
  const companionConfig = companionPlugin && (companionPlugin[0].match(/mixin config\s*\[([^\]]+)\]/i)
    || companionPlugin[0].match(/(?:for|from)\s+([\w.-]+\.json)/i));
  if (companionPlugin && companionConfig && (!e.type || ["process_exit", "mixin"].includes(e.type))) {
    e.type = "mixin";
    e.companionPlugin = companionPlugin[1];
    e.mixinConfig = companionConfig[1];
    e.modId = companionConfig[1].replace(/\.json$/i, "").replace(/^mixins\./i, "").split(".")[0];
    e.modName = e.modId;
    delete e.priority; delete e.suspectPage;
  }
  if (e.type === "mixin" && !e.mixinConfig) {
    const warning = Array.from(t.matchAll(/Mixin apply failed\s+([\w.$/-]+\.json):([\w.$]+)/gi)).pop();
    if (warning) { e.mixinConfig = warning[1]; e.mixinName = warning[2]; }
  }
  if (e.type === "mixin" && !e.modId) {
    const owner = (t.match(/Mixin[^\n]*from owner\s+([\w.-]+)/i) || [])[1] || "";
    const configOwner = (String(e.mixinConfig || "").match(/^([\w-]+?)(?:[._]mixins?\.json|\.mixins?\.json)$/i) || [])[1] || "";
    e.mixinOwner = owner || configOwner;
    if (e.mixinOwner) { e.modId = e.mixinOwner; e.modName = e.mixinOwner; }
  }
  if (/Failed to map buffer/i.test(finalResourceScope) && /GuiRenderer|StagedVertexBuffer/.test(finalResourceScope)) e.mapGui = true;
  const recoveryIndex = t.search(/Recovery reason/i);
  const liveShaderScope = recoveryIndex >= 0 ? t.slice(0, recoveryIndex) : t;
  const recoveryInFinal = finalResourceScope.search(/Recovery reason/i);
  if (recoveryInFinal >= 0) finalResourceScope = finalResourceScope.slice(0, recoveryInFinal);
  const lastRequired = liveShaderScope.lastIndexOf("Failed to load required shader programs");
  const shaderResourceScope = lastRequired >= 0 ? liveShaderScope.slice(lastRequired) : finalResourceScope || liveShaderScope;
  const missingShaderResource = Array.from(shaderResourceScope.matchAll(/FileNotFoundException:\s*([\w.-]+:shaders\/[^\s]+)/gi)).pop();
  if (missingShaderResource && e.type !== "class_version") {
    e.type = "required_shaders";
    e.shaderResourceMissing = missingShaderResource[1];
    e.shaderResourceOwner = missingShaderResource[1].split(":")[0];
    e.requiredPipelines = [];
    e.requiredPipelineCount = 0;
    e.pipelines = [];
    delete e.priority; delete e.suspectPage;
  }
  const duplicateOption = t.match(/MultipleArgumentsForOptionException:\s*Found multiple arguments for option\s*\[([^\]]+)\]/i);
  if (duplicateOption) {
    e.type = "duplicate_jvm_option";
    e.duplicateOption = duplicateOption[1].replace(/^['"]|['"]$/g, "");
    const optionLines = t.split(/\r\n|\r|\n/);
    const optionPattern = new RegExp(`--${e.duplicateOption.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`, "i");
    e.duplicateOptionValues = optionLines.flatMap((line, index) => {
      if (!optionPattern.test(line)) return [];
      const inline = line.match(new RegExp(`--${e.duplicateOption.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s+([^\\s"']+)`, "i"));
      if (inline) return [inline[1]];
      return [(optionLines[index + 1] || "").trim()].filter((value) => value && !/^▷|^>/.test(value));
    });
    delete e.priority; delete e.suspectPage;
  }
  if (/Error opening JAR file|error in opening JAR file/i.test(t) && /\brt\.jar\b/i.test(t)) {
    e.type = "jvm_broken";
    const jvmErrorScope = t.slice(Math.max(0, t.search(/Error occurred during initialization of VM|Error opening JAR file|error in opening JAR file/i)), t.search(/Error occurred during initialization of VM|Error opening JAR file|error in opening JAR file/i) + 500);
    e.jvmRuntimeError = (jvmErrorScope.match(/Error occurred during initialization of VM[^\r\n]*(?:[\r\n]+java\/lang\/ClassNotFoundException:[^\r\n]*)?|Error opening JAR file[^\r\n]*|error in opening JAR file[^\r\n]*/i) || [])[0]?.trim() || "";
    delete e.priority; delete e.suspectPage;
  }
  if (launchedOk && !e.type && /config[\\/][^\n]+(?:系统找不到指定的文件|No such file|not found)|\(系统找不到指定的文件。\)/i.test(t)) {
    e.type = "config_io";
    e.warningOnly = true;
    e.configFile = (t.match(/config[\\/][^\n]+?\.json/i) || [])[0] || "模组配置文件";
    delete e.priority;
  }
  const finalShaderLink = finalCrash.match(/Caused by:\s*java\.lang\.(?:IllegalStateException|RuntimeException):\s*(Link error:\s*(?:L\d+\s+Shader languages do not match\.?|(?:Error:\s*)?shader version mismatch\.?))/i);
  if (finalShaderLink && !/native_crash|native_oom|session_lock/.test(e.type || "")) {
    e.type = "shader";
    e.shaderLink = finalShaderLink[1].trim();
    e.shaderReload = false;
    delete e.priority; delete e.suspectPage;
    delete e.auth401Warning;
    delete e.warningOnly;
  }
  // 已正常进入主菜单/世界后，后台联网、亮度和标签引用错误仍保留可执行 warning 方案。
  if (launchedOk && !finalCrash && !hasHsErr && !/Process exited with status:\s*exit (?:code|status):\s*(?!0(?:\s|$))/i.test(t)) {
    if (/io exception while checking patreon:\s*Read timed out|SocketTimeoutException:\s*Read timed out/i.test(t)
        && (!e.type || ["auth_401", "auth_warning", "net_timeout", "process_exit", "log_truncated"].includes(e.type))) {
      e.type = "net_timeout"; e.warningOnly = true; e.netError = e.netError || "连接超时"; e.netMessage = e.netMessage || "Read timed out"; delete e.priority; delete e.suspectPage;
    }
    if (/Error saving option\s+[^:\n]+:\s*Value\s+([\d.]+)\s+outside of range\s*\[([^\]]+)\]/i.test(t)
        && (!e.type || ["config_parse", "process_exit", "log_truncated"].includes(e.type))) {
      const option = t.match(/Error saving option\s+([^:\n]+):\s*Value\s*([\d.]+)\s*outside of range\s*\[([^\]]+)\]/i);
      e.type = "config_option_range"; e.optionName = option[1].trim(); e.optionValue = option[2]; e.optionRange = option[3];
      e.warningOnly = true; delete e.priority; delete e.suspectPage;
    }
    const recreatedEntityModel = Array.from(t.matchAll(/\[EMF\]:\s*model attempted creation more than \d+ times\s*\{([^\r\n}\]]+)[}\]]/gi)).pop();
    if (recreatedEntityModel && (!e.type || ["auth_401", "auth_warning", "auth_cert", "config_parse", "model_parse"].includes(e.type))) {
      e.type = "entity_model_recreation"; e.entityModel = recreatedEntityModel[1].trim();
      e.entityModelRaw = recreatedEntityModel[0].trim(); e.warningOnly = true;
      delete e.priority; delete e.suspectPage;
    }
    const missingTag = Array.from(t.matchAll(/Couldn't load tag\s+([\w.-]+:[\w./-]+)\s+as it is missing following references:\s*([^\r\n]+)/gi)).pop();
    if (missingTag && (!e.type || ["config_parse", "process_exit", "log_truncated"].includes(e.type))) {
      e.type = "tag_reference_missing"; e.tagId = missingTag[1]; e.tagMissing = missingTag[2].trim();
      e.warningOnly = true; delete e.priority; delete e.suspectPage;
    }
  }

  // 已正常进入主菜单/世界后，后台并发加载警告与 401 不能被当成致命崩溃；
  // 但真实配置/数据解析错误仍须作为警告保留，不能隐藏成“完全正常”。
  if (launchedOk && (!e.type || ["config_parse", "concurrent_mod", "auth_401", "auth_warning"].includes(e.type)) && !finalCrash && !/A fatal error has been detected|Error during pre-loading phase/i.test(t)
      && !(e.dependencyIssues || []).length && !(e.secondaryDepIssues || []).length
      && /JsonSyntaxException|JsonParseException|MalformedJsonException/.test(t)
      && /GsonHelper|Parsing error loading recipe|Failed to parse (?:recipe|loot)|Couldn't load certain entries|Loot(?:Table|Data)Exception|Unknown item|Expected name to be an item/i.test(t)) {
    e.type = "config_parse";
    e.warningOnly = true;
    e.resourceDataWarning = true;
    e.suspectPage = "data-parse-general";
    e.auth401Warning = /InvalidCredentialsException:\s*Status:\s*401\b/i.test(t);
    const failedResource = Array.from(t.matchAll(/(?:Parsing error loading (?:recipe|resource)[^\n]*)/gi)).pop();
    if (failedResource) e.configFile = failedResource[0].match(/Parsing error loading (?:recipe|resource)\s+([^\s]+)/i)?.[1] || failedResource[0].trim().slice(0, 260);
    e.configError = e.configError && /Unknown item|Expected name to be an item|recipe|Loot/i.test(e.configError)
      ? e.configError
      : (t.match(/JsonSyntaxException:[^\n]*(?:Unknown item|Expected name to be an item)[^\n]*/i) || [])[0]
        || (t.match(/(?:JsonSyntaxException|JsonParseException|MalformedJsonException):\s*([^\n]+)/i) || [])[1] || "JsonSyntaxException";
    delete e.priority;
  }
  const fatalMissingLaunch = e.missingClass && /FormattedException:[^\n]*NoClassDefFoundError|Minecraft has crashed!|FabricGuiEntry\.displayError/i.test(t);
  if ((launchedOk || fatalMissingLaunch) && e.type === "auth_401" && e.missingClass && e.missingCallerMod && !finalCrash
      && (t.includes(`NoClassDefFoundError: ${e.missingClass.replace(/\./g, "/")}`)
        || t.includes(`NoClassDefFoundError: ${e.missingClass}`))) {
    e.type = "missing_class";
    delete e.warningOnly;
    delete e.auth401Warning;
    delete e.priority;
  }
  if (!e.type && /Pack declares support for version newer than \d+, but is missing mandatory fields min_format and max_format/i.test(t)) {
    e.type = "resource_pack_metadata";
    e.packMetadataError = (t.match(/com\.google\.gson\.JsonParseException:\s*(Pack declares support for version newer than \d+, but is missing mandatory fields min_format and max_format)/i) || [])[1]
      || "资源包声明了新版版本格式字段，但缺少 min_format 和 max_format";
    e.warningOnly = true;
    e.suspectPage = "resource-pack-metadata";
    delete e.priority;
  }
  if (launchedOk && !e.internalError && ["auth_401", "config_parse"].includes(e.type)
      && !/Error during pre-loading phase/i.test(t)
      && /InvalidCredentialsException:\s*Status:\s*401\b/i.test(t) && !e.resourceDataWarning) {
    e.type = "auth_401";
    e.warningOnly = true;
    e.auth401Warning = true;
    e.authError = e.authError || "InvalidCredentialsException";
    delete e.priority; delete e.suspectPage;
  }
  if (e.type === "auth_401" && launchedOk && !finalCrash) {
    e.warningOnly = true;
    e.auth401Warning = true;
  }
  const realmsTimeout = launchedOk && !finalCrash
    && /RealmsServiceException:[^\n]*(?:Realms service error \(500\)|Connect timed out)/i.test(t)
    && /(?:Connect timed out|SocketTimeoutException)/i.test(t);
  if (realmsTimeout) {
    e.type = "net_timeout";
    e.warningOnly = true;
    e.netError = "RealmsServiceException";
    e.netMessage = (t.match(/RealmsServiceException:[^\n]*/i) || [])[0]?.trim().slice(0, 220) || "Realms service error (500): Connect timed out";
    e.suspectPage = "sockettimeoutexception";
    delete e.auth401Warning; delete e.authError; delete e.priority;
  }
  // 直接 libc 动态库 JNI 符号错误优先于后续“类初始化失败”包装和旧 API 分类。
  const initSymbolFailure = t.match(/UnsatisfiedLinkError:\s*Failed to dynamically load library:\s*(libc\.so(?:\.\d+)*)(?:\(error\s*=\s*([^)]+)\))?/i);
  if (initSymbolFailure && /undefined symbol:/i.test(initSymbolFailure[2] || "")
      && /NoClassDefFoundError:\s*Could not initialize class/i.test(t)) {
    if (!hasHsErr && !(e.internalError && e.jitCompiler)) e.type = "native_lib";
    e.lib = initSymbolFailure[1];
    e.libName = initSymbolFailure[1];
    e.libSymbol = initSymbolFailure[2].trim();
    e.suspectPage = "native-link-libc-so";
    const caller = t.slice(initSymbolFailure.index, initSymbolFailure.index + 2500).match(/TRANSFORMER\/([\w-]+)@/);
    if (caller) e.libMod = caller[1];
    else {
      const entryOwner = Array.from(t.slice(Math.max(0, initSymbolFailure.index - 2500), initSymbolFailure.index)
        .matchAll(/provided by '([\w.-]+)'/gi)).pop();
      if (entryOwner) e.libMod = entryOwner[1];
    }
    delete e.apiCaller; delete e.apiDep; delete e.apiDepVersion; delete e.apiClass;
    delete e.apiHost; delete e.apiMethod; delete e.missingClass; delete e.missingCallerClass;
    delete e.priority;
  }

  // 最终 apply 行与 @Shadow 成员同属一个错误时，以该行校正归属；
  // 不能被日志后面其它模组的 Critical injection failure 或旧 Mixin 缓存覆盖。
  if (e.type === "mixin" && /@Shadow\s+(?:method|field)\s+[\w$]+/i.test(t)) {
    const shadowAt = t.search(/@Shadow\s+(?:method|field)\s+[\w$]+[^\n]{0,160}?(?:in\s+[\w.-]+\.json:|was not located in the target class)/i);
    if (shadowAt >= 0) {
      const shadow = t.slice(shadowAt).match(/@Shadow\s+(method|field)\s+([\w$]+)/i);
      if (shadow) { e.shadowKind = shadow[1].toLowerCase(); e.missingMethod = shadow[2]; }
      const before = t.slice(0, shadowAt + 600);
      const applied = Array.from(before.matchAll(/Mixin apply for mod ([\w.-]+) failed\s+([\w.$/-]+\.json):([\w.$]+)[^\n]*?->\s*([\w.$]+)/gi)).pop();
      if (applied) {
        e.modId = applied[1];
        e.mixinConfig = applied[2];
        e.mixinName = applied[3];
        e.targetClass = applied[4];
        e.mixinTargetVanilla = /^(?:net\.minecraft|com\.mojang)\./i.test(applied[4]);
        const shadow = applied[0].match(/@Shadow\s+(method|field)\s+([\w$]+)/i);
        if (shadow) { e.shadowKind = shadow[1].toLowerCase(); e.missingMethod = shadow[2]; }
      }
    }
  }
  if (e.type === "mixin" && e.targetClass) {
    e.mixinTargetVanilla = /^(?:net\.minecraft|com\.mojang)\./i.test(e.targetClass);
  }
  // 初始化失败包装前面的 libc JNI 缺符号是直接原因，不能解析成 API 类“Could”。
  if (e.libSymbol && /NoClassDefFoundError:\s*Could not initialize class/i.test(t)) {
    if (!hasHsErr && !(e.internalError && e.jitCompiler)) e.type = "native_lib";
    e.suspectPage = "native-link-libc-so";
    delete e.apiCaller; delete e.apiDep; delete e.apiDepVersion; delete e.apiClass;
    delete e.apiHost; delete e.apiMethod; delete e.missingClass; delete e.missingCallerClass;
  }

  if (e.type === "mixin_missing_mod") e.suspectPage = "mod-dependency-missing";
  else if (e.type === "bad_main_class" && !/^\d+$/.test(e.mainClass || "") && !e.mainLaunchRelay) e.suspectPage = "classnotfoundexception";
  else if (e.type === "shaderc_native_api") e.suspectPage = "null-pointer-exception";
  else if (e.finalOwnClassMod) e.suspectPage = "noclassdeffounderror";

  // 入口阶段最终原生库格式错误压过早期 Mixin 注入失败；错误格式按 magic 原文描述，不猜架构。
  const finalBadElf = Array.from(t.matchAll(/(?:Caused by:\s*)?(?:java\.lang\.)?UnsatisfiedLinkError:\s*([^\r\n]+?\.(?:so|dylib|dll)):\s*dlopen failed:[^\r\n]*has bad ELF magic:\s*([0-9a-f]+)/gi)).pop();
  if (finalBadElf && /Could not execute entrypoint stage 'client'/i.test(t)) {
    if (!hasHsErr && !(e.internalError && e.jitCompiler)) e.type = "native_lib";
    e.lib = finalBadElf[1];
    e.libName = e.lib.split(/[\\/]/).pop();
    e.libErrAt = finalBadElf.index;
    e.libNativeFormat = `bad ELF magic: ${finalBadElf[2]}`;
    if (/\.dylib$/i.test(e.libName)) e.libNativeFormat += "（macOS dylib 文件头）";
    const entryOwner = Array.from(t.slice(Math.max(0, finalBadElf.index - 2500), finalBadElf.index)
      .matchAll(/provided by '([\w.-]+)'/gi)).pop();
    if (entryOwner) e.libMod = entryOwner[1];
    e.nativeCallerMod = e.libMod;
    delete e.priority; delete e.suspectPage;
    for (const key of ["mixinName", "mixinConfig", "mixinClass", "mixinSourcesJar", "targetClass", "injectionMethod", "finalAttributedMod"]) delete e[key];
  }

  // 最终崩溃报告里的独立致命原因压过早期非致命扫描/资源警告。
  const endReported = finalCrash.match(/Description:[\s\S]{0,6000}?^[ \t]*([\w.$]+(?:Error|Exception)):\s*([^\n]*)/im);
  if (finalCrash && endReported && /(?:^|\.)UnsatisfiedLinkError$/.test(endReported[1])
      && /Distant Horizons critical setup error|libzstd-jni/i.test(finalCrash)) {
    const nativeFrame = finalCrash.match(/\bat\s+(?:[\w.$]+\/)*([\w.$]+)\.([\w$<>]+)\([^\n]*~\[([^\]]+\.jar)/);
    const nativeJar = nativeFrame?.[3] || "";
    const missingNative = finalCrash.match(/library "([^"]+)" not found/i);
    const nativeLibrary = finalCrash.match(/UnsatisfiedLinkError:\s*([^\n]+?\.so(?:\.\d+)*):\s*dlopen failed/i);
    if (!hasHsErr && !(e.internalError && e.jitCompiler)) e.type = "native_lib";
    e.lib = nativeLibrary?.[1] || nativeJar || e.lib || "";
    e.libName = e.lib.split(/[\\/]/).pop() || e.libName || "";
    if (missingNative) e.libMissing = missingNative[1];
    e.libMod = /Distant Horizons|libzstd-jni/i.test(finalCrash) ? "distanthorizons" : e.libMod || (nativeJar ? modFromJar(nativeJar) : "");
    if (e.libMod === "distanthorizons") e.libOwnerMod = "distanthorizons";
    delete e.priority; delete e.suspectPage;
  }
  if (/Failed to save level[\s\S]{0,3000}?java\.io\.IOException/i.test(t)
      && /Preparing crash report|Stopping server|Minecraft Crash Report/i.test(t)
      && /(?:No space left on device|磁盘空间不足|空间不足|ENOSPC|IOException:\s*(?:\uFFFD|[\u3400-\u9FFF]))/i.test(t)) {
    e.type = "disk_full";
    e.diskStage = (finalCrash.match(/Description:\s*([^\n]+)/i) || [])[1] || "保存世界";
    e.accessErr = (t.match(/(?:java\.io\.IOException|FileSystemException):\s*([^\n]+)/i) || [])[1] || "磁盘空间不足";
    e.secondaryResourceErrors = (t.match(/Failed to parse JSON[^\n]*/gi) || []).slice(0, 2);
    delete e.priority; delete e.suspectPage;
  }
  if (finalCrash && /ComparableVersion\.parseVersion/.test(finalCrash)) {
    const versionOwner = finalCrash.match(/\n\s*U\t[\w.-]+\{null\}[^\n]*\(([^)]+\.jar)\)/i);
    const dependencyJar = t.match(/Zip file\s+([^\r\n]+?\.jar)\s+failed to read properly[^\n]*\n[^\n]*LoaderException: Unable to parse dependency string/i);
    const wrongLoaderJars = listedModRows.filter((r) => /neoforge/i.test(r.loader || "") || /neoforge/i.test(r.jar || "")).map((r) => r.jar);
    e.type = "dependency_version_parse";
    e.versionOwnerJar = versionOwner?.[1] || dependencyJar?.[1] || "";
    e.dependencyJar = dependencyJar?.[1] || "";
    e.incompatibleJars = Array.from(new Set(wrongLoaderJars)).slice(0, 5);
    e.asmParseFailure = /org\.objectweb\.asm\.ClassReader\.<init>/.test(t);
    delete e.priority; delete e.suspectPage;
  }
  if (e.type === "oom" && (e.oomThreads?.length || 0) > 1) {
    // 多线程先后 OOM 是全局堆压力，不能把早期后台线程的调用帧当成唯一责任模组。
    e.globalHeapPressure = true;
    delete e.oomMod; delete e.oomCaller; delete e.oomAtClass;
  }
  // Fabric 的整套 Fix：保留“任意版本”替换项供目标环境说明，不能把它当成可执行版本号。
  const anyFixRows = parseFixReplace(t, true).filter((x) => !x.fixRange && /任意/.test(x.want || ""));
  if (anyFixRows.length) e.fixReplaceAny = anyFixRows;
  if (["fabric_conflict", "fabric_version_mismatch", "dep_version_mismatch", "version_mismatch"].includes(e.type)) {
    const parsed = parseFixReplace(t, true).map((x) => !x.fixRange && x.want === "1"
      ? { ...x, want: "任意版本" }
      : x);
    const existing = Array.isArray(e.fixReplace) ? e.fixReplace : e.fixReplace ? [e.fixReplace] : [];
    const keepArray = Array.isArray(e.fixReplace);
    const merged = [...existing];
    for (const row of parsed) {
      const index = merged.findIndex((x) => x.id === row.id);
      if (index < 0) merged.push(row);
      else merged[index] = { ...row, ...merged[index] };
    }
    if (merged.length === 1) e.fixReplace = keepArray ? merged : merged[0];
    else if (merged.length > 1) e.fixReplace = merged;
  }

  // 最终崩溃里的 GL 查询校验失败是实时渲染故障，优先于已经进入世界前的后台 401。
  const glQueryFailure = finalCrash.match(/IllegalArgumentException:\s*The validated expression is false[\s\S]{0,1200}?at\s+[^\n]*GlQueryObject\.fetchQueryResult\(/i);
  if (glQueryFailure) {
    const knownOwner = /qouteall\.imm_ptl\.core\.render\.GlQueryObject/.test(glQueryFailure[0]) ? "immersive_portals" : "";
    const jar = (glQueryFailure[0].match(/~\[([^\]\n]+\.jar)/i) || [])[1] || "";
    const modRow = knownOwner
      ? listedModRows.find((r) => r.id === knownOwner)
      : jar ? listedModRows.find((r) => r.jar === readableJarName(jar)) : null;
    e.type = "render_gl_query_failed";
    e.modId = modRow?.id || knownOwner || (jar ? modFromJar(jar) : "");
    e.modName = modRow?.id || e.modId;
    e.modVersion = modRow?.version || "";
    e.renderFailureClass = "qouteall.imm_ptl.core.render.GlQueryObject";
    e.renderFailureMethod = "fetchQueryResult";
    e.renderFailureJar = modRow?.jar || (jar ? readableJarName(jar) : "");
    delete e.priority; delete e.suspectPage;
  }

  const installedModRow = (id) => listedModRows.find((r) => r.id.toLowerCase() === id.toLowerCase()) || (() => {
    const row = t.match(new RegExp(`^[ \t]*${id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}:\\s*.*?\\s([\\w.+~-]+)[ \t]*$`, "im"));
    return row ? { id, version: row[1] } : null;
  })();
  // 入口阶段提供的模组与最终 NoClassDefFoundError 才是同一失败链；早期可选类警告不能取而代之。
  const entrypointMissing = finalCrash && e.type === "missing_dep"
    ? finalCrash.match(/provided by '([\w.-]+)' at '([\w.$]+)'[\s\S]{0,1200}?Caused by:\s*java\.lang\.NoClassDefFoundError:\s*([\w./$]+)/i)
    : null;
  if (entrypointMissing) {
    const missingClass = entrypointMissing[3].replace(/\//g, ".");
    const depId = missingClass.split(".")[0];
    const depRow = installedModRow(depId);
    e.type = "missing_class";
    e.missingClassError = "NoClassDefFoundError";
    e.missingClass = missingClass;
    e.missingCallerMod = entrypointMissing[1];
    e.missingCallerClass = entrypointMissing[2];
    const callerRow = t.match(new RegExp(`^[ \t]*${e.missingCallerMod.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}:\\s*(.*?)\\s+([\\w.+~-]+)[ \t]*$`, "im"));
    if (callerRow) e.missingCallerName = callerRow[1];
    if (depRow) {
      e.mcInstalledDep = depRow.id;
      e.mcInstalledVersion = depRow.version;
      delete e.mcPkgOnlyInError; delete e.mcPkgSeg;
    } else {
      e.mcPkgSeg = depId;
      e.mcPkgOnlyInError = true;
    }
    delete e.depId; delete e.depRange; delete e.priority; delete e.suspectPage;
  }

  // 注册项缺失若发生在首个缺类之后，只是注册回滚的级联现象；根因应回到首个真实缺类调用帧。
  if (e.type === "registry_object_missing") {
    const firstMissing = t.match(/java\.lang\.NoClassDefFoundError:\s*([\w./$]+)/i);
    const firstRegistry = t.search(/Registry Object not present/i);
    if (firstMissing && (firstRegistry < 0 || firstMissing.index < firstRegistry)) {
      const callerFrame = t.slice(firstMissing.index).match(/\n\s*at\s+(?:TRANSFORMER\/([\w.-]+)@[\w.+~-]+\/)?([\w.$]+)\.([\w$<>]+)\([^\n]*~\[([^\]\n]+\.jar)/);
      if (callerFrame) {
        const missingClass = firstMissing[1].replace(/\//g, ".");
        const depId = missingClass.split(".")[0];
        const depRow = installedModRow(depId);
        e.type = "missing_class";
        e.missingClassError = "NoClassDefFoundError";
        e.missingClass = missingClass;
        e.missingCallerMod = callerFrame[1] || modFromJar(readableJarName(callerFrame[4]));
        e.missingCallerClass = `${callerFrame[2]}.${callerFrame[3]}`;
        if (depRow) {
          e.mcInstalledDep = depRow.id;
          e.mcInstalledVersion = depRow.version;
          delete e.mcPkgOnlyInError; delete e.mcPkgSeg;
        } else {
          e.mcPkgSeg = depId;
          e.mcPkgOnlyInError = true;
        }
        delete e.regObject; delete e.regClass; delete e.regMod; delete e.priority; delete e.suspectPage;
      }
    }
  }

  const redirectConflict = t.match(/@Redirect conflict\.\s*Skipping\s+([\w.-]+)\.mixins\.json[^\n]*from mod\s+([\w.-]+?)->[^\n]*already redirected by\s+([\w.-]+\.json)[^\n]*from mod\s+(\(unknown\)|[\w.-]+)/i);
  if (redirectConflict && redirectConflict[4] === "(unknown)" && /Critical injection failure/i.test(t)) {
    const redirectConfig = redirectConflict[3];
    const redirectConfigId = redirectConfig.replace(/^mixins\./i, "").replace(/\.mixins\.json$/i, "").replace(/\.json$/i, "");
    e.conflictMixin = redirectConfig;
    e.mergedConflictMod = redirectConflict[4] === "(unknown)" ? redirectConfigId : redirectConflict[4];
    e.redirectConflictOwner = redirectConflict[2];
    e.injectConflictKind = "Redirect";
    e.injectConflictMod = redirectConflict[2];
    e.redirectMod = e.mergedConflictMod;
    e.injectConflictMixin = redirectConflict[1].split(".").pop();
    e.injectorMethod = (t.match(/Skipping\s+[\w.-]+\.mixins\.json:[^\s]+\s+from mod\s+[\w.-]+->@Redirect::(\w+)/i) || [])[1] || "";
    e.failedMod = "";
    e.injectionFailed = false;
    delete e.injectKindByMethod;
    e.targetClass = (t.match(/already redirected by[\s\S]*?@Redirect::\w+\(L([^;]+);/) || [])[1]?.replace(/\//g, ".") || e.targetClass;
    delete e.injectConflictMod;
  }
  if (e.type === "mixin" && e.mixinConfig && (!e.modId || /^(?:mixins?|related)$/i.test(e.modId))) {
    e.modId = e.mixinConfig.replace(/\.json$/i, "").replace(/^mixins[._-]?/i, "").replace(/\.mixins?$/i, "");
  }
  if (!e.gameVersion && !e.mcVersion) {
    const loadingVersion = t.match(/Loading Minecraft\s+([\w.+-]+)/i);
    if (loadingVersion) e.gameVersion = loadingVersion[1];
  }
  // Legacy Connector 捕获 JDK 强封装失败后继续运行：保留具体模块访问问题，但不伪装成最终崩溃。
  if (/Legacy Connector:[\s\S]*InaccessibleObjectException/i.test(t)
      && !/Minecraft Crash Report|Preparing crash report|Unreported exception thrown|ReportedException\s*:|A fatal error has been detected/i.test(t)) {
    const ia = t.match(/InaccessibleObjectException:\s*([^\r\n]+)/i);
    const opens = ia?.[1].match(/does not "opens ([\w.]+)"/i);
    const caller = t.match(/coremod plugin\s+([\w.$]+)\s+of\s+([^\s]+)/i);
    e.type = "reflection_access";
    e.reflectionRaw = ia?.[0].trim().slice(0, 360) || "InaccessibleObjectException";
    e.reflectionOpens = opens?.[1] || "";
    e.reflectionCaller = caller?.[1] || "";
    e.reflectionWarningOnly = true;
    delete e.priority; delete e.suspectPage;
  }

  const dependencySection = (before) => {
    const source = before.toLowerCase();
    const mandatory = source.lastIndexOf('missing or unsupported mandatory dependencies');
    const optional = source.lastIndexOf('unsupported installed optional dependencies');
    return mandatory < 0 && optional < 0 ? '' : mandatory > optional ? 'mandatory' : 'optional';
  };
  // 必需依赖失败会跳过后续初始化；可选依赖建议只是次要信息。
  const mandatoryRows = Array.from(t.matchAll(/Mod ID:\s*'([\w.-]+)',\s*Requested by:\s*'([\w.-]+)',\s*Expected range:\s*'([^']*)',\s*Actual version:\s*'([^']*)'/gi))
    .filter((row) => dependencySection(t.slice(Math.max(0, row.index - 500), row.index)) === 'mandatory')
    .map((row) => ({ id: row[1], modId: row[2], range: row[3], actual: row[4], missing: /^\[MISSING\]$/.test(row[4]) }));
  if (mandatoryRows.length && /Missing or unsupported mandatory dependencies/i.test(t)) {
    if (e.type === "optional_dependency_warning") e.type = "missing_dep";
    // 后续 mandatory 汇总不能丢掉前面从 Forge 英文原文恢复的真实当前版本。
    const recoveredRows = new Map((e.depIssues || []).map((row) => [`${row.modId}:${row.id}:${row.range}`, row]));
    for (const row of mandatoryRows) {
      const recovered = recoveredRows.get(`${row.modId}:${row.id}:${row.range}`);
      if (!row.missing && /\*/.test(row.actual) && recovered?.actual && !/\*/.test(recovered.actual)) row.actual = recovered.actual;
    }
    e.requiredDependencyRows = mandatoryRows;
    // mandatory 与 optional 分开；可选版本不符不能混入启动阻塞清单。
    const optionalRows = Array.from(t.matchAll(/Mod ID:\s*'([\w.-]+)',\s*Requested by:\s*'([\w.-]+)',\s*Expected range:\s*'([^']*)',\s*Actual version:\s*'([^']*)'/gi))
      .filter((row) => dependencySection(t.slice(Math.max(0, row.index - 500), row.index)) === 'optional')
      .map((row) => ({ id: row[1], modId: row[2], range: row[3], actual: row[4], missing: false, optional: true }));
    if (optionalRows.length) e.secondaryDepIssues = optionalRows;
    if (e.type === "version_mismatch" && mandatoryRows.some((row) => !row.missing && row.range)) e.type = "version_mismatch";
    // 没有 optional 行时也要清掉此前从全部依赖计算出的次要清单，避免 mandatory 重复出现。
    e.secondaryDepIssues = dedupeDeps(optionalRows);
    e.depIssues = dedupeDeps(mandatoryRows);
    e.missingDepRows = Array.from(new Map(mandatoryRows.filter((row) => row.missing)
      .map((row) => [`${row.modId}:${row.id}:${row.range}:${row.actual}`, row])).values());
    if (e.type === "missing_dep") { delete e.priority; delete e.suspectPage; }
  }

  if (["auth_warning", "auth_401"].includes(e.type)) e.launchState = detectLaunchState(t);

  // 最终渲染阶段的 shader 重载失败压过早期认证错误；Mixin 标注只说明改写位置，不单独证明因果。
  const shaderReload = finalCrash?.match(/Description:\s*Rendering overlay[\s\S]{0,1200}?java\.lang\.RuntimeException:\s*could not reload shaders/i);
  if (shaderReload) {
    const scope = finalCrash.slice(shaderReload.index || 0);
    const mixinOwner = scope.match(/pl:mixin:APP:([\w.-]+)\.mixins\.json:/i);
    e.type = "shader";
    e.shaderReload = true;
    e.shaderRaw = "java.lang.RuntimeException: could not reload shaders";
    e.shaderMod = mixinOwner?.[1] || "";
    e.shaderMixinConfig = mixinOwner ? `${mixinOwner[1]}.mixins.json` : "";
    e.authCompanion = /InvalidCredentialsException|HTTP[^\n]*401/i.test(t);
    delete e.priority; delete e.suspectPage;
  }

  // WARN 级 Mixin apply failed 会被加载器跳过；没有最终致命证据时不能说“真正致命”。
  if (/^[^\n]*\bWARN\b[^\n]*Mixin apply failed/gim.test(t)
      && !/Minecraft Crash Report|Preparing crash report|Crash report saved to|This crash report has been saved|Encountered an unexpected exception|Unreported exception thrown|ReportedException\s*:|A fatal error has been detected|\[(?:main\/)?FATAL\]/i.test(t)) {
    e.mixinWarningOnly = true;
  }

  // 压缩日志会截断重复警告；统计标记保留压缩前的原始总数，避免把可见样本数冒充总数。
  if (e.type === "oom" && e.blockstateWarnCount) e.blockstateWarnCondensed = true;

  // 注册表失败按数据包聚合，避免只展示前六个文件而遗漏其它模组。
  if (e.type === "registry_parse_fail" && /Failed to load registries due to above errors/i.test(t)) {
    const allItems = Array.from(t.matchAll(/Failed to parse\s+([\w.:/-]+)\s+from pack\s+([^\n]+?)(?:\n|$)/gi))
      .map((row) => ({ resource: row[1].trim(), pack: row[2].trim() }));
    const grouped = new Map();
    for (const item of allItems) {
      const pack = item.pack.split(/[\\/]/).pop();
      if (!grouped.has(pack)) grouped.set(pack, { pack, resources: new Set(), examples: [] });
      const group = grouped.get(pack);
      group.resources.add(item.resource);
      if (group.examples.length < 2 && !group.examples.includes(item.resource)) group.examples.push(item.resource);
    }
    const condensedStats = t.match(/^__FCL_CONDENSE_STATS__\s*(\{[^\n]+\})/m);
    let statsPacks = [];
    if (condensedStats) {
      try { statsPacks = JSON.parse(condensedStats[1]).registryParsePacks || []; } catch { /* 损坏时退回可见样本 */ }
    }
    e.regParsePacks = statsPacks.length ? statsPacks : Array.from(grouped.values()).map((g) => ({ pack: g.pack, count: g.resources.size, examples: g.examples }));
    e.regParseCount = e.regParsePacks.reduce((sum, group) => sum + group.count, 0);
  }

  // 原生库架构不匹配必须保留完整 ELF 机器类型和缓存库路径，不能被通用初始化文案吞掉。
  if (e.type === "mod_init_crash") {
    const arch = t.match(/\.so["']?\s+is for\s+(EM_[A-Z0-9_]+)\s*\(\d+\)\s+instead of\s+(EM_[A-Z0-9_]+)\s*\(\d+\)/i);
    if (arch) {
      e.nativeArch = { actual: arch[1], expected: arch[2] };
      e.nativeArchLibrary = (t.match(/UnsatisfiedLinkError:\s*([^\n]+?\.so)/i) || [])[1] || "";
    }
  }

  // 通用缺类分支可能先拿到 SurfaceManagerFactory；若同一日志明确来自 Cacio agent，
  // 最终仍应保留启动器兼容层根因和后续二次异常，而不是把它当普通模组缺类。
  if (e.type === "missing_class"
      && /sun[/.]java2d[/.]SurfaceManagerFactory/.test(t)
      && /CTCJavaAgent|CTCGraphicsEnvironment|caciocavallo/i.test(t)
      && !/Loading Minecraft\s+\S+\s+with\s+(?:Fabric|Forge|NeoForge|Quilt)/i.test(t)) {
    e.type = "old_fcl_cacio";
    const mcArg = t.match(/Minecraft argument:\s*--fml\.mcVersion\s*\nMinecraft argument:\s*([\w.-]+)/i);
    const workDir = t.match(/^Working directory:\s*([^\n]+)/m);
    const dirVersion = workDir && workDir[1].split(/[\\/]/).filter(Boolean).pop();
    if (mcArg) e.mcVersion = mcArg[1];
    else if (dirVersion && /\d/.test(dirVersion)) e.mcVersion = dirVersion;
    const cacioJava = t.match(/JAVA_HOME=[^\n]*?jre(\d+)\b/i) || t.match(/JVM info:\s*[^\n]*?(\d+)[.-]/i);
    if (cacioJava) e.cacioJavaMajor = Number(cacioJava[1]);
    if (/because "this\.rendererFuture" is null/.test(t)) {
      e.cacioCascade = `随后 ${e.loaderName || (/net\.neoforged/.test(t) ? "NeoForge" : "加载器")} 错误界面又因 NullPointerException: Cannot invoke "java.util.concurrent.Future.get(long, java.util.concurrent.TimeUnit)" because "this.rendererFuture" is null 二次崩溃`;
    }
    delete e.priority; delete e.suspectPage;
  }

  // priority 可能先识别其它异常、再选中元数据信号；此时仍须从原文恢复元数据归属。
  if (e.type === "mod_metadata" && !e.metaFile && !e.metaModId) {
    const metadataFile = t.match(/ParseMetadataException:\s*Error reading (fabric\.mod\.json) file for mod at\s+(.+?\.jar):\s*([^\n]+)/i);
    const metadataToml = t.match(/Failed to parse metadata (META-INF\/mods\.toml) in\s+(.+?\.jar):\s*([^\n]+)/i);
    const metadataMissing = t.match(/mods\.toml missing metadata for modid\s+([\w.-]+)/i);
    if (metadataFile) {
      e.metaFile = metadataFile[1]; e.metaJarName = metadataFile[2].split(/[\\/]/).pop(); e.metaError = metadataFile[3].split(/\s+at\s+/)[0].trim();
    } else if (metadataToml) {
      e.metaFile = metadataToml[1]; e.metaJarName = metadataToml[2].split(/[\\/]/).pop(); e.metaError = metadataToml[3].split(/\s+at\s+/)[0].trim();
    } else if (metadataMissing) {
      e.metaFile = "META-INF/mods.toml"; e.metaModId = metadataMissing[1]; e.metaError = "缺少必填元数据";
    }
  }
  // 创建世界时注册表未绑定是最终加载失败，不能被更早的资源 JSON / 配置警告覆盖。
  const finalUnboundRegistry = Array.from((finalCrash || t).matchAll(/IllegalStateException:\s*Unbound values in registry\s+ResourceKey\[[^\]]*?\/\s*([\w.:/-]+)\]:\s*\[([^\]]*)\]/gi)).pop();
  if (finalUnboundRegistry && !/Failed to parse\s+[\w.:/-]+\s+from pack/i.test(finalCrash || "")) {
    e.type = "registry_unbound_structure";
    e.regObject = finalUnboundRegistry[1];
    e.unboundKeys = finalUnboundRegistry[2].split(",").map((x) => x.trim()).filter(Boolean);
    const namespace = e.unboundKeys[0]?.split(":")[0] || "";
    e.regMod = namespace && !/^(?:minecraft|forge|neoforge|fml)$/i.test(namespace) ? namespace : "";
    e.suspectPage = "registry-unbound-structure";
    delete e.priority;
  }
  if (finalCrash && /Failed to load registries/i.test(finalCrash) && /Failed to parse\s+([\w.:/-]+)\s+from pack\s+([^\n]+)/i.test(finalCrash)) {
    const items = Array.from(finalCrash.matchAll(/Failed to parse\s+([\w.:/-]+)\s+from pack\s+([^\n]+)/gi))
      .map((m) => ({ resource: m[1].trim(), pack: m[2].trim() }));
    e.type = "registry_parse_fail";
    e.registryFinal = true;
    e.regParseItems = items;
    e.regParsePack = items[0].pack;
    e.regParseRegistry = (finalCrash.match(/> Errors in registry\s+([\w:.-]+):/i) || [])[1] || "";
    delete e.suspectPage;
    delete e.priority;
  }
  // 最终类字节码冲突不能被早期 Log4j/JVM 警告或主类错误覆盖。
  const finalFormat = finalCrash.match(/ClassFormatError:\s*Duplicate method name\s+"([^"]+)"\s+with signature\s+"([^"]+)"\s+in class file\s+([\w/$]+)/i);
  if (finalFormat) {
    e.type = "class_format_error";
    e.classFormatMethod = finalFormat[1];
    e.classFormatSignature = finalFormat[2];
    e.classFormatClass = finalFormat[3].replace(/\//g, ".");
    e.suspectPage = "classformat-error";
    e.finalAttributedFrame = (endScope.match(/^[ \t]*at\s+(?:TRANSFORMER\/([\w.-]+)@[\w.+~-]+\/|SECURE-BOOTSTRAP\/[\w.-]+@[\w.+~-]+\/)?([\w.$]+)\.([\w$<>]+)\(/m) || []).slice(2).join(".") || "";
    delete e.priority;
  }
  // 模组自己的 shader 初始化失败，保留资源路径与真实调用类。
  const finalModShader = Array.from(t.matchAll(/RuntimeException:\s*Error creating vertex shader:\s*([^\s]+)/gi)).pop();
  if (finalModShader) {
    const namespace = finalModShader[1].split(":")[0];
    const shaderRow = parseModList(t).find((r) => r.id?.toLowerCase() === namespace.toLowerCase());
    e.type = "mod_shader_init";
    e.modId = namespace;
    e.modName = shaderRow?.name || namespace;
    e.modVersion = shaderRow?.version || "";
    e.shaderResource = finalModShader[1];
    const shaderScope = t.slice(finalModShader.index + finalModShader[0].length, finalModShader.index + 8000);
    const shaderFrames = Array.from(shaderScope.matchAll(/^[ \t]*at\s+((?:[\w$]+\.)+[\w$]+)\.([\w$<>]+)\(/gm));
    const shaderPrefix = t.slice(Math.max(0, finalModShader.index - 8000), finalModShader.index);
    const shaderWrappers = Array.from(shaderPrefix.matchAll(/^[^\n]*(?:ExceptionInInitializerError|Unreported exception thrown|Encountered an unexpected exception)[^\n]*\r?\n\s*at\s+((?:[\w$]+\.)+[\w$]+)\.([\w$<>]+)\(/gm));
    e.shaderEntryFrame = shaderWrappers.length ? `${shaderWrappers.at(-1)[1]}.${shaderWrappers.at(-1)[2]}` : (shaderFrames[0] ? `${shaderFrames[0][1]}.${shaderFrames[0][2]}` : "");
    const shaderLoader = shaderFrames.find((fr) => /\.ShaderLoader\.loadShader$/.test(`${fr[1]}.${fr[2]}`));
    e.shaderCaller = shaderLoader ? `${shaderLoader[1]}.${shaderLoader[2]}` : e.shaderEntryFrame;
    e.suspectPage = "shader-compile-failed";
    delete e.priority;
  }
  // Mio 包装器已启动，但它要加载的 LaunchWrapper 入口不在运行时 classpath。
  const launcherDep = t.match(/ClassNotFoundException:\s*(net\.minecraft\.launchwrapper\.Launch)/i);
  if (launcherDep && /at\s+mio\.Wrapper\.main\(Wrapper\.java:12\)/i.test(t) && !finalCrash) {
    e.type = "launcher_dependency_missing";
    e.mainClass = launcherDep[1];
    e.suspectPage = "classnotfoundexception";
    delete e.priority;
  }
  // 模组初始化时读取自身 JSON 的根节点类型错误，保留具体组件与真实调用帧。
  const modJsonRoot = t.match(/JsonSyntaxException:\s*Expected a com\.google\.gson\.JsonObject but was com\.google\.gson\.JsonPrimitive;\s*at path\s+\$/i);
  if (e.type === "config_parse" && modJsonRoot) {
    const rootFrame = t.slice(modJsonRoot.index).match(/TRANSFORMER\/([\w.-]+)@([\w.+~-]+)\/([\w.$]+)\.([\w$<>]+)\(/i);
    const rootRow = rootFrame && parseModList(t).find((r) => r.id?.toLowerCase() === rootFrame[1].toLowerCase());
    e.configError = `JsonSyntaxException: ${modJsonRoot[0].replace(/^JsonSyntaxException:\s*/i, "").trim()}`;
    e.configMod = rootRow?.name || rootFrame?.[1] || e.configMod || "相关模组";
    e.configModId = rootFrame?.[1] || "";
    e.configModVersion = rootFrame?.[2] || rootRow?.version || "";
    e.configFrame = rootFrame ? `${rootFrame[3]}.${rootFrame[4]}` : "";
    e.configRootType = true;
    if (rootFrame) {
      // 早期 Access transformer / 依赖警告可能来自别的模组；最终 JSON 调用帧才归属本次配置错误。
      e.modId = rootFrame[1];
      e.modName = rootRow?.name || rootFrame[1];
      e.modVersion = rootFrame[2] || rootRow?.version || "";
    }
    e.suspectPage = "jsonsyntaxexception";
    delete e.priority;
  }
  if (e.finalAttributedFrame && !e.finalAttributedMod) {
    const frameClass = e.finalAttributedFrame.replace(/\.[\w$<>]+$/, "");
    if (!/^(?:net\.minecraft|net\.minecraftforge|net\.neoforged|net\.fabricmc|java\.|jdk\.|sun\.|org\.spongepowered|com\.mojang|cpw\.)/i.test(frameClass)) {
      const listed = parseModList(t).find((row) => row.id && frameClass.toLowerCase().includes(`.${row.id.toLowerCase()}.`));
      e.finalAttributedMod = listed?.id || modIdFromClass(frameClass) || "";
      if (e.finalAttributedMod) e.modId = e.modId || e.finalAttributedMod;
    }
  }
  if (e.type === "loader_too_old" && (e.mcMismatch || []).length) e.suspectPage = "fabric-incompatible";
  // 只安装了 Forgified Fabric API 的某个组成模块时，不得把该模块版本冒充完整 Fabric API 版本。
  if (e.type === "api_mismatch" && /^(?:fabric|fabric-api-base|fabric-api)$/i.test(e.apiDep || "") && e.mcInstalledDep) {
    const apiComponent = String(e.apiClass || "").match(/^net\.fabricmc\.fabric\.api\.(networking|transfer|resource|events)/i)?.[1]?.toLowerCase();
    const componentIds = { networking: "fabric-networking-api-v1", transfer: "fabric-transfer-api-v1", resource: "fabric-resource-loader-v1", events: "fabric-events-interaction-v0" };
    e.fabricApiListedDep = e.mcInstalledDep;
    e.apiDep = componentIds[apiComponent] || e.mcInstalledDep;
    e.apiDepInferred = Boolean(componentIds[apiComponent] && componentIds[apiComponent] !== e.mcInstalledDep);
    e.apiDepVersion = e.mcInstalledVersion || "";
    e.fabricApiComponentOnly = true;
  }
  // 兼容级别是最终启动失败的直接原因，不能被普通 Mixin 初始化包装分支覆盖。
  const finalJavaCompat = t.match(/The requested compatibility level JAVA_(\d+) could not be set\.\s*Level is not supported by the active JRE or ASM version \(Java ([\d.]+), ASM ([\d.]+)[^)]*\)/i);
  if (finalJavaCompat) {
    e.type = "mixin_compat_java";
    e.compatLevel = finalJavaCompat[1];
    e.javaVersion = finalJavaCompat[2];
    e.asmVersion = finalJavaCompat[3];
    e.suspectPage = "unsupported-class-version";
    const config = t.match(/MixinInitialisationError:\s*Error initialising mixin config\s+([\w.$-]+\.json)/i);
    if (config) { e.mixinConfig = config[1]; e.mixinName = config[1]; e.modId = e.modId || config[1].replace(/\.mixins?\.json$/i, "").replace(/^mixins\./i, "").split(".")[0]; }
    const compatRow = parseModList(t).find((r) => r.id?.toLowerCase() === e.modId?.toLowerCase());
    const compatGame = compatRow?.version?.match(/\bmc(\d+(?:\.\d+)+)/i)?.[1];
    const currentGame = e.gameVersion || (t.match(/Loading Minecraft\s+(\d+(?:\.\d+)+)/i) || [])[1];
    if (compatGame && currentGame && compatGame !== currentGame) {
      e.modGameMismatch = { modId: e.modId, modVersion: compatRow.version, modGame: compatGame, gameVersion: currentGame };
      e.suspectPage = "illegalargumentexception";
    }
    delete e.priority;
  }
  // Cacio agent 缺类之后，FML 错误报告界面自身又因 rendererFuture 为空而退出。
  // 最终异常是早期显示窗口 NPE，不是启动器拉起失败；Cacio 只保留为待验证候选。
  const cacioRendererNpe = t.match(/Caused by:\s*java\.lang\.NullPointerException:\s*([^\n]*because "this\.rendererFuture" is null[^\n]*)[\s\S]{0,500}?\bat\s+(net\.neoforged\.fml\.earlydisplay\.DisplayWindow\.shutdownAutomaticRenderer\([^)]*\))/i);
  if (cacioRendererNpe && /CTCJavaAgent|CTCGraphicsEnvironment|caciocavallo/i.test(t)
      && !/Loading Minecraft\s+\S+\s+with\s+(?:Fabric|Forge|NeoForge|Quilt)/i.test(t)) {
    e.type = "runtime_npe";
    e.cacioFailure = true;
    e.runtimeLive = true;
    e.runtimeAnchor = "FatalErrorReporting.reportFatalError";
    e.runtimeDesc = /net\.neoforged\.fml\.earlydisplay/.test(t) ? "NeoForge/FML 早期显示窗口" : "FML 早期显示窗口";
    e.npe = cacioRendererNpe[1].trim().slice(0, 220);
    e.runtimeFrame = cacioRendererNpe[2];
    e.runtimeModConfirmed = false;
    delete e.runtimeMod; delete e.runtimeModName; delete e.runtimeVersion;
    delete e.priority; delete e.suspectPage;
  }

  // Forge Patcher 拿到空 class data 是版本 jar/补丁输入损坏，不是 shader 或后续 ExitTrappedException。
  const patcherEmpty = t.match(/Patcher expecting non-empty class data file for\s+([\w.$]+),\s*but received empty/i);
  if (patcherEmpty && /Unable to launch|Failed to start FML|OpenJDK exited with code\s*:\s*[1-9]/i.test(t)) {
    e.type = "forge_patcher_empty";
    e.patcherClass = patcherEmpty[1];
    delete e.priority; delete e.suspectPage;
  }

  // 最终渲染现场优先于早期配置/Cacio 警告；谓词只使用最终异常树中的错误结构。
  const lastCrashMarker = Array.from(t.matchAll(/^(?!.*(?:Scroll up|!!!)).*---- Minecraft Crash Report ----[ \t]*$/gm)).pop();
  const fallbackFaultTail = lastCrashMarker ? t.slice(lastCrashMarker.index) : "";
  const fallbackDetailsAt = fallbackFaultTail.search(/^-- System Details --/im);
  const finalFaultScope = finalCrash || (fallbackDetailsAt >= 0 ? fallbackFaultTail.slice(0, fallbackDetailsAt) : fallbackFaultTail);
  // 新增最终裁决只读取异常树；Recovery reason / Head 是历史附录。
  const decisiveScope = finalFaultScope.split(/^-- Head --|^Recovery reason:/m)[0];
  if (finalFaultScope && /GL_FRAMEBUFFER_INCOMPLETE_ATTACHMENT\b/i.test(finalFaultScope)) {
    e.type = "gl_framebuffer_attachment"; e.glFbIncomplete = true;
    e.glFbRaw = finalFaultScope.match(/^[\w.$]*(?:Exception|Error):[^\r\n]*GL_FRAMEBUFFER_INCOMPLETE_ATTACHMENT[^\r\n]*/im)?.[0]?.trim() || "";
    e.suspectPage = "gl-framebuffer-incomplete-attachment"; delete e.priority;
  }
  // Recovery reason 是崩溃报告附录里的历史失败，不属于最终异常树。
  const finalNativeScope = finalFaultScope.split(/^-- Head --|^Recovery reason:/m)[0];
  if (finalNativeScope && /(?:java\.lang\.)?UnsatisfiedLinkError:/i.test(finalNativeScope) && e.lib) {
    if (!hasHsErr && !(e.internalError && e.jitCompiler)) e.type = "native_lib"; delete e.priority; delete e.suspectPage;
    if (/Java_org_lwjgl_system_linux_DynamicLinkLoader_ndlerror/i.test(e.libSymbol || "")) e.suspectPage = "native-link-libc-so";
  }
  const illegalAccess = finalFaultScope.match(/IllegalAccessError:\s*class\s+([\w.$]+)\s+tried to access\s+(method|field)\s+'([^']+)'\s*\(([^\n]+)/i);
  if (illegalAccess) {
    const ownerClass = (illegalAccess[4].match(/[\w.$]+\s+and\s+([\w.$]+)\s+are in\s/) || [])[1] || "";
    e.type = "illegal_access"; e.illegalAccessClass = illegalAccess[1];
    e.illegalAccessMethod = illegalAccess[3]; e.illegalAccessDetail = illegalAccess[0].trim();
    if (ownerClass) { e.illegalAccessOwner = ownerClass; e.illegalAccessOther = modIdFromClass(ownerClass) || ownerClass; }
    if (e.finalAttributedMod) e.modId = e.finalAttributedMod;
    else {
      const accessFrame = finalFaultScope.match(/^[ \t]*at\s+(?:knot\/\/)?([\w.$]+)\.[\w$<>]+\(/m);
      if (accessFrame && !/^(?:net\.minecraft|net\.fabricmc|java\.|jdk\.|org\.spongepowered)/i.test(accessFrame[1])) e.modId = modIdFromClass(accessFrame[1]) || "";
    }
    e.suspectPage = "illegalaccesserror"; delete e.priority;
  }
  const shaderFinalScope = (finalFaultScope || t).split(/^-- Head --|^Recovery reason:/m)[0];
  if (/Failed to load required shader programs/i.test(shaderFinalScope) && e.type !== "session_lock" && (!finalCrash || /Failed to load required shader programs/i.test(shaderFinalScope))) {
    e.type = "required_shaders"; delete e.missingClass;
    const requiredPipelines = [];
    const seenPipelines = new Set();
    let inList = false;
    for (const line of shaderFinalScope.split(/\r?\n/)) {
      if (/Failed to load required shader programs:/i.test(line)) { inList = true; continue; }
      if (!inList) continue;
      if (!line.trim()) continue;
      const item = line.match(/^[ \t]*(?:-\s*)?([\w.-]+:(?:pipeline|core|post|shaders?)\/[\w_-]+)/);
      if (item) {
        if (!seenPipelines.has(item[1])) { seenPipelines.add(item[1]); requiredPipelines.push(item[1]); }
        continue;
      }
      if (/^[ \t]*(?:at\s|Caused by:|Suppressed:|\[[^\]]+\/(?:ERROR|FATAL|WARN|INFO)\])/.test(line)) inList = false;
    }
    e.requiredPipelines = requiredPipelines;
    e.requiredPipelineCount = requiredPipelines.length;
    const shaderFailureScopeLastReload = Array.from(t.matchAll(/Reloading ResourceManager|Reloading Resource Packs/gi)).pop();
    const lastRequiredAt = Array.from(t.matchAll(/Failed to load required shader programs/gi)).pop();
    const liveShaderFailureScope = finalLive || (lastRequiredAt ? t.slice(Math.max(0, lastRequiredAt.index - 30000)) : "");
    const shaderFailureScope = shaderFailureScopeLastReload && (!finalCrash || shaderFailureScopeLastReload.index < finalCrashIdx)
      ? t.slice(shaderFailureScopeLastReload.index)
      : liveShaderFailureScope;
    const shaderErrors = Array.from(shaderFailureScope.matchAll(/Couldn't compile (?:fragment|vertex|compute)?\s*shader for pipeline \(([^)]+)\):\s*([^\n]+)/gi));
    e.shaderCompileCount = shaderErrors.length;
    e.shaderCompileErrors = Array.from(new Map(shaderErrors.map((m) => [m[2].trim(), { pipeline: m[1], error: m[2].trim().slice(0, 180) }])).values()).slice(0, 8);
    const directRequiredRuntime = /Description:[^\n]*\n\s*(?:java\.lang\.)?RuntimeException:\s*Failed to load required shader programs/i.test(finalFaultScope);
    const directRequiredCause = /(?:^|\n)\s*Caused by:\s*(?:java\.lang\.)?RuntimeException:\s*Failed to load required shader programs/i.test(finalFaultScope);
    const backendMissing = /Device missing capabilities|Backend failure missing capabilities:|vulkan_missing_extension/i.test(finalFaultScope);
    const backendMessage = finalFaultScope.match(/Backend failure message:\s*([^\n]+)/i);
    const backendReason = finalFaultScope.match(/Backend failure reason:\s*([^\n]+)/i);
    const backendCapabilities = finalFaultScope.match(/Backend failure missing capabilities:\s*([^\n]+)/i);
    if (backendMessage) e.backendFailureMessage = backendMessage[1].trim();
    if (backendReason) e.backendFailureReason = backendReason[1].trim();
    if (backendCapabilities) e.backendMissingCapabilities = backendCapabilities[1].trim();
    if ((directRequiredRuntime || directRequiredCause) && backendMissing) e.suspectPage = "required-shader-backend-capability";
    else if (shaderErrors.length && (directRequiredRuntime || directRequiredCause)) e.suspectPage = "shader-compile-failed";
    else if (!e.suspectPage && backendMissing && /Error encountered when linking program/i.test(finalFaultScope)) e.suspectPage = "required-shader-backend-capability";
    delete e.priority;
  }
  const shaderRegistration = t.match(/Invalid (shaders\/[^\s:]+\.json):\s*(The call [^\n]+ is not cancellable)[\s\S]{0,500}?dispatch for modid\s+([\w.-]+)/i);
  if (shaderRegistration) {
    e.type = "shader_registration_mixin"; e.modId = shaderRegistration[3];
    e.shaderResource = shaderRegistration[1]; e.shaderRegistrationDetail = shaderRegistration[2];
    e.suspectPage = "mod-shader-registration-failed"; delete e.priority;
  }
  const entrypointFailure = finalFaultScope.match(/(?:Could not execute entrypoint stage|RuntimeException: Could not execute entrypoint stage)[^\n]*provided by '([\w.-]+)'(?:\s+at\s+'([\w.$]+)')?/i);
  if (entrypointFailure && !e.depIssues?.length && e.type !== "mixin") {
    const entryMissingRows = Array.from(finalFaultScope.matchAll(/(ClassNotFoundException|NoClassDefFoundError):\s*([\w.$/]+)/gi));
    const entryMissing = /Suppressed:/i.test(finalFaultScope)
      ? entryMissingRows.pop() : entryMissingRows[0];
    // JDK/JavaFX 与 Fabric API 已有专用归属；不能把加载器或运行时命名空间当成普通模组前置。
    const specialMissingNamespace = entryMissing && /^(?:java|javax|jdk|sun|com\.sun|javafx|net\.fabricmc\.fabric\.api)\./i.test(entryMissing[2].replace(/\//g, "."));
    const hasEntrypointFrame = entrypointFailure[2] && new RegExp(`at\\s+${entrypointFailure[2].replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\.[\\w$<>]+\\(`).test(finalFaultScope);
    if (entryMissing && !specialMissingNamespace && entrypointFailure[2] && (hasEntrypointFrame || /FabricLoaderImpl\.invokeEntrypoints|EntrypointStorage\.invokeEntrypoints/i.test(finalFaultScope))) {
      const callerPkg = entrypointFailure[2].split(".").slice(0, 2).join(".").toLowerCase();
      const missingDots = entryMissing[2].replace(/\//g, ".");
      const ownMissingClass = missingDots.toLowerCase().startsWith(`${callerPkg}.`);
      const providerId = modIdFromClass(missingDots);
      const invalidClassName = /^Could not initialize class\b/i.test(missingDots) || !/^[a-z][\w$]*(?:\.[a-z_$][\w$]*)+$/i.test(missingDots);
      const missingSegments = missingDots.toLowerCase().split(".").filter(Boolean);
      const fabricModsAt = t.search(/^[ \t]*Fabric Mods:[ \t]*$/im);
      const fabricModRows = fabricModsAt >= 0
        ? Array.from(t.slice(fabricModsAt).matchAll(/^[ \t]{2,}([\w.-]+):[ \t]+\S/gm)).map((m) => ({ id: m[1] }))
        : [];
      const modInventory = [...parseModList(t), ...fabricModRows];
      const genericProviderSegments = new Set(["client", "common", "core", "api", "mods", "util", "impl", "internal", "mixin", "mod", "addon", "animation", "manager", "ui"]);
      const providerInstalled = modInventory.some((row) => {
        const id = String(row.id || "").toLowerCase();
        return id === String(providerId || "").toLowerCase()
          || (id.length >= 4 && !genericProviderSegments.has(id) && missingSegments.includes(id));
      });
      // 只有日志给出模组清单时，清单中缺少明确提供方 ID 才能证明“未安装”；无清单不能凭空断言缺失。
      const missingDependency = !invalidClassName && !ownMissingClass && !!providerId && modInventory.length > 0 && !providerInstalled;
      const missingError = entryMissing[1];
      if (invalidClassName && /NoClassDefFoundError/i.test(missingError)) {
        e.type = "class_init";
        e.initClass = (missingDots.match(/^Could not initialize class\s+([\w.$/]+)/i) || [])[1] || "";
        delete e.depId;
        e.suspectPage = "noclassdeffounderror";
        delete e.priority;
      } else
      e.type = missingDependency ? "missing_dep" : "missing_class";
      e.modId = entrypointFailure[1];
      e.missingClass = missingDots;
      e.missingClassError = missingError;
      e.entrypointMissingError = missingError;
      e.missingCallerMod = entrypointFailure[1]; e.missingCallerClass = entrypointFailure[2];
      if (missingDependency) e.depId = providerId;
      else delete e.depId;
      e.suspectPage = missingError === "ClassNotFoundException" ? "classnotfoundexception" : "noclassdeffounderror"; delete e.priority;
    } else if (entryMissing && e.type !== "mixin" && !specialMissingNamespace && !/Suppressed:[\s\S]*EntrypointException/i.test(finalFaultScope)
        && !/NoSuchMethodError|UnsupportedClassVersionError|Critical injection failure|Mixin transformation of/i.test(finalCrash)) {
      e.type = "fabric_entrypoint"; e.modId = entrypointFailure[1]; e.fabricEntrypoint = true;
      e.entrypointMissingClass = entryMissing[2]; e.entrypointMissingError = entryMissing[1];
      e.suspectPage = "fabric-entrypoint"; delete e.priority;
    }
  }
  // Fabric GUI 入口可能重新打印最后一条包装异常；真实 Mixin owner 以最终失败块为准。
  const finalMixinApply = Array.from(t.matchAll(/MixinApplyError:\s*Mixin \[([^\]\n]*\bfrom mod\s+([\w.-]+?)(?=\s|->|@|\[|:|]|$)[^\]]*)\]/gi)).pop();
  if (finalMixinApply && /\[(?:main\/)?FATAL\]|OpenJDK exited with code\s*:?\s*[1-9]|Process exited with status:\s*exit code:\s*[1-9]/i.test(t.slice(finalMixinApply.index))) {
    e.type = "mixin";
    e.entrypointMod = e.modId && e.modId !== finalMixinApply[2] ? e.modId : e.entrypointMod;
    e.modId = finalMixinApply[2]; e.modName = finalMixinApply[2];
    e.mixinConfig = (finalMixinApply[1].match(/^([\w.-]+\.json):/) || [])[1] || e.mixinConfig || "";
    e.mixinName = (finalMixinApply[1].match(/\.json:([\w.$]+)\s+from mod/) || [])[1] || e.mixinName;
    e.mixinException = "MixinApplyError";
    if (/^(?:The|Could)\b/i.test(e.missingClass || "")) delete e.missingClass;
    delete e.suspectPage; delete e.priority;
  }
  // 类初始化包装里的最终 UnsatisfiedLinkError 是原生根因；不得把 “Could not initialize class” 拆成前置。
  if (finalCrash && ["class_init", "missing_dep", "missing_class", "linkage", "fabric_entrypoint", "mobile_libc_jna"].includes(e.type)) {
    const nativeCauses = Array.from(finalCrash.matchAll(/(?:Caused by:\s*)?(?:java\.lang\.)?UnsatisfiedLinkError:\s*([^\r\n]+)/gi));
    const nativeCause = nativeCauses[nativeCauses.length - 1];
    if (nativeCause) {
      const scope = finalCrash.slice(nativeCause.index, nativeCause.index + 5000);
      const libName = nativeCause[1].match(/(?:library\s*[:"]?\s*)?([\w.+/-]+\.(?:so(?:\.[\d.]+)?|dll|dylib))/i)?.[1] || "";
      const caller = scope.match(/^[ \t]*at\s+(?:TRANSFORMER\/([\w.-]+)@[^/\n]+\/|knot\/\/)?([\w.$]+)\.([\w$<>]+)\(/m);
      e.priorType = e.type;
      e.type = /loading jna/i.test(finalCrash) && /libc\.so\.6/i.test(nativeCause[1]) ? "mobile_libc_jna" : "native_lib";
      e.lib = nativeCause[1].trim().slice(0, 300);
      e.libName = libName;
      e.libMod = caller?.[1] && !/^(?:minecraft|forge|neoforge|fml|java)$/i.test(caller[1]) ? caller[1] : "";
      e.nativeCallerFrame = caller ? `${caller[2]}.${caller[3]}` : "";
      e.suspectPage = /libc\.so\.6/i.test(e.lib) ? "native-link-libc-so" : "unsatisfied-link-error";
      delete e.depId; delete e.missingClass; delete e.priority;
    }
  }
  const finalCoremod = detectMissingCoremod(t);
  if (finalCoremod && !e.depIssues?.length && e.type !== "coremod_library_missing") {
    if (finalCoremod.declaredClassOwner || (finalCoremod.callerClass && finalCoremod.ownerJar)) {
      e.type = "missing_class"; e.missingClass = finalCoremod.cls; e.missingClassError = finalCoremod.classError;
      e.missingCallerMod = finalCoremod.mod; e.missingCallerJar = finalCoremod.ownerJar;
      e.missingCallerClass = finalCoremod.callerClass; e.ownModIncomplete = finalCoremod.declaredClassOwner;
      e.suspectPage = "classnotfoundexception"; delete e.priority;
    } else if (!e.type || e.type === "missing_class") {
      e.type = "missing_mixinbooter"; e.coremodClass = finalCoremod.cls; e.coremodMod = finalCoremod.mod;
    }
  }
  const registryCopyFailure = finalCrash.match(/RuntimeException:\s*One of more entry values did not copy to the correct id[^\r\n]*/i);
  if (registryCopyFailure) {
    e.type = "registry_entry_mismatch"; e.suspectPage = "runtimeexception"; delete e.priority;
  }
  const mixinCancellation = finalCrash.match(/CancellationException:\s*(The call\s+[\w$<>]+\s+is not cancellable\.?)/i);
  if (mixinCancellation && /ShaderInstance|Invalid shaders[\\/]/i.test(finalCrash)) {
    e.type = "mixin"; e.mixinCancellation = mixinCancellation[1].trim(); e.suspectPage = "mixin-apply-failed"; delete e.priority;
    e.shaderResource = finalCrash.match(/Invalid\s+((?:shaders|core)[\\/][^\s:]+\.json)/i)?.[1] || e.shaderResource || "";
    const cancelScope = finalCrash.slice(Math.max(0, mixinCancellation.index - 2500), mixinCancellation.index + 5000);
    const ownerFrames = Array.from(cancelScope.matchAll(/^[ \t]*at\s+(?:[\w.-]+\/\/?)?([\w.$]+)\.[\w$<>]+\([^\n]*~\[([^\]\n]+)/gm))
      .filter((row) => !/^(?:java|javax|jdk|sun|com\.sun|org\.lwjgl|net\.minecraft|net\.fabricmc|com\.mojang|cpw\.|mio\.|org\.spongepowered)/i.test(row[1]));
    const ownerFrame = ownerFrames.pop();
    const ownerClass = ownerFrame?.[1] || "";
    const owner = parseModList(t).find((row) => row.id && ownerClass.toLowerCase().includes(`.${row.id.toLowerCase()}.`))?.id
      || readableJarName(ownerFrame?.[2]).replace(/\.jar$/i, "").replace(/[-_](?:fabric|forge|neoforge|mc)\b.*$/i, "");
    if (owner) { e.modId = owner; e.modName = owner; }
    e.mixinConfig = cancelScope.match(/pl:mixin:APP:([\w.-]+\.json)/i)?.[1] || e.mixinConfig || "";
  }
  const runtimeNamespace = t.match(/Requested target namespace\s+(\w+)\s+not loaded/i);
  if (runtimeNamespace && (!e.type || ["illegalstateexception", "classtweaker_namespace"].includes(e.type))) {
    e.type = "mappings_namespace_mismatch"; e.targetNamespace = runtimeNamespace[1];
    e.suspectPage = "illegalstateexception"; delete e.priority;
  }
  const missingSign = t.match(/Missing \+\/- setting for VM option '([^']+)'/i);
  if (missingSign) {
    e.type = "jvm_option_invalid"; e.jvmOption = missingSign[1]; e.jvmOptionMalformed = true;
    e.suspectPage = "jvm-option-invalid"; delete e.priority; delete e.jvmBroken;
  }
  if (e.type === "model_parse") {
    const missingModelFile = Array.from(t.matchAll(/Unable to load model[^\r\n]*FileNotFoundException:\s*([\w.-]+:(?:models|blockstates)[\\/][^\s:]+\.json)/gi)).pop();
    if (missingModelFile) {
      e.modelResource = missingModelFile[1]; e.modelMissingVariant = true;
      e.modelReferrer = missingModelFile[0].match(/referenced from:\s*([\w.-]+):/i)?.[1] || '';
      if (e.modelReferrer) {
        e.modelLoaders = (e.modelLoaders || []).filter((x) => String(x).split(':')[0] === e.modelReferrer);
        if (e.modelId && String(e.modelId).split(':')[0] !== e.modelReferrer) delete e.modelId;
      }
      e.modelError = missingModelFile[0].trim(); e.modelErrorRaw = missingModelFile[0].trim();
      delete e.modelResources;
    }
  }
  // 最终报告里的文件缺失是独立故障；不能被早期 native/认证/资源警告覆盖。
  const finalFileMissing = decisiveScope.match(/FileNotFoundException:\s*([^\r\n]+?\.jar)\s*\(No such file or directory\)/i);
  if (finalFileMissing && finalCrash) {
    e.type = "mod_file_missing"; e.missingModFile = finalFileMissing[1].trim();
    const missingFrames = Array.from(decisiveScope.matchAll(/^[ \t]*at\s+(?:TRANSFORMER\/([\w.-]+)@[^/\n]+\/|knot\/\/)?([\w.$]+)\.[\w$<>]+\([^\n]*~\[([^\]\n]+)/gm));
    const owner = missingFrames.find((frame) => !/^(?:java|javax|jdk|sun|net\.minecraft|cpw\.|org\.spongepowered)/i.test(frame[2])
      && frame[3] && !/^[?:]+$/.test(frame[3]));
    if (owner?.[1]) e.modId = owner[1];
    else if (owner?.[3]) {
      const ownerJar = readableJarName((owner[3].match(/([^/\\!\s]+\.jar)/i) || [])[1] || "");
      e.modId = e.finalAttributedMod || (ownerJar && modFromJar(ownerJar)) || "";
    }
    e.suspectPage = "mod-loading-failed"; delete e.priority;
  }
  // 配置生命周期异常已有真实 TRANSFORMER 帧时保留归属，不退化为空 actor。
  const configLifecycle = decisiveScope.match(/Cannot get config value before config is loaded\.?/i);
  if (configLifecycle) {
    e.type = "config_early"; e.configError = "Cannot get config value before config is loaded.";
    e.configMod = Array.from(decisiveScope.matchAll(/TRANSFORMER\/([\w.-]+)@/gi)).map((m) => m[1])
      .find((id) => !/^(?:minecraft|neoforge|forge|fml|fmlloader|bootstraplauncher|securejarhandler)$/i.test(id)) || e.configMod || "";
    if (e.configMod) e.modId = e.configMod;
    e.suspectPage = "illegal-state-config-not-loaded"; delete e.priority;
  }
  // Fabric 入口只是外层：缺类调用帧属于另一模组时，按真实调用方归属。
  if (entrypointFailure && ["fabric_entrypoint", "missing_class", "class_init"].includes(e.type)) {
    const entryMissing = Array.from(decisiveScope.matchAll(/(ClassNotFoundException|NoClassDefFoundError):\s*([\w.$/]+)/gi))
      .filter((m) => !/^(?:java|javax|jdk|sun|com\.sun|javafx|net\.fabricmc\.fabric\.api)\./i.test(m[2].replace(/\//g, "."))).pop();
    if (entryMissing) {
      const entryCauseAt = entryMissing.index;
      const callerFrame = Array.from(decisiveScope.slice(Math.max(0, entryCauseAt - 6000), entryCauseAt).matchAll(/^[ \t]*at\s+(?:knot\/\/)?([\w.$]+)\.[\w$<>]+\(/gm))
        .map((m) => m[1]).reverse().find((cls) => cls !== entrypointFailure[2]
          && !/^(?:java|javax|jdk|sun|net\.fabricmc|net\.minecraft|net\.neoforged|cpw\.|org\.spongepowered|mio\.)/i.test(cls));
      if (callerFrame) {
        const inventory = parseModList(t);
        // 没有真实模组清单时不能用包段猜归属；公共 API/加载器包不是模组。
        const callerId = inventory.find((row) => row.id && callerFrame.toLowerCase().includes(`.${row.id.toLowerCase()}.`))?.id;
        if (callerId && callerId !== entrypointFailure[1]) {
          e.modId = callerId;
          e.missingCallerMod = callerId; e.missingCallerClass = callerFrame;
          e.type = "missing_class"; e.suspectPage = entryMissing[1] === "ClassNotFoundException" ? "classnotfoundexception" : "noclassdeffounderror";
        }
      }
    }
  }
  // 入口初始化链后段的真实 Mixin 失败优先于通用类初始化/缺类包装。
  const phaseMixinApply = t.match(/MixinApplyError:\s*Mixin\s+\[([\w.$/-]+\.json):([\w.$]+)\][^\n]*in config\s+\[([\w.$/-]+\.json)\]/i);
  if (phaseMixinApply && e.type === "mixin") {
    e.mixinConfig = phaseMixinApply[3]; e.mixinName = phaseMixinApply[2];
    const phaseTarget = decisiveScope.slice(phaseMixinApply.index, phaseMixinApply.index + 5000)
      .match(/matching\s+'[^']+'\s+in\s+([\w.$]+)\./i)?.[1];
    if (phaseTarget) e.targetClass = phaseTarget;
    else e.targetClass = String(e.targetClass || '').replace(/\.$/, '');
    e.modId = phaseMixinApply[3].replace(/\.json$/i, '').replace(/^mixins\./i, '').replace(/\.mixins?$/i, '');
    e.modName = e.modId; e.finalAttributedMod = e.modId; delete e.finalAttributedFrame;
  }
  const finalMixinApplyOwner = decisiveScope.match(/MixinApplyError:[\s\S]{0,700}?from mod\s+([\w.-]+?)(?=\s|->|@|\[|:|]|$)/i);
  if (finalMixinApplyOwner && /InvalidAccessorException|InvalidInjectionException|MixinApplyError/i.test(decisiveScope)) {
    e.type = "mixin"; e.modId = finalMixinApplyOwner[1]; e.modName = e.modId;
    e.mixinDetail = (decisiveScope.match(/InvalidAccessorException:[^\r\n]+/i) || finalMixinApplyOwner)[0].trim();
    e.suspectPage = "mixin-apply-failed"; delete e.priority;
  }
  // 自定义启动保护是主动拒绝，不是可选类探测缺依赖。
  if (/副本附属已停止启动|检测到未放行的本体附属或 API 引用/.test(decisiveScope || t)) {
    e.type = "custom_mod_guard"; e.guardMod = entrypointFailure?.[1] || e.modId || "";
    e.guardDetail = ((decisiveScope || t).match(/检测到未放行的本体附属或 API 引用：[\s\S]{0,500}?请移除列出的模组后重新启动/) || [""])[0].trim();
    e.suspectPage = "mod-loading-failed"; delete e.priority; delete e.depId;
  }
  // 类初始化报告可省略原始异常；仅当早期 UnsatisfiedLinkError 的栈与最终
  // ExceptionInInitializerError 栈存在共同调用帧时，才恢复原生因果。
  const initializerMatch = decisiveScope.match(/ExceptionInInitializerError:[^\r\n]*/i);
  if (initializerMatch) {
    const initScope = decisiveScope.slice(initializerMatch.index, initializerMatch.index + 12000);
    const initFrames = Array.from(initScope.matchAll(/^[ \t]*at\s+(?:TRANSFORMER\/([\w.-]+)@[^/\n]+\/|knot\/\/)?([\w.$]+)\.([\w$<>]+)\(/gm));
    const initKeys = initFrames.map((m) => `${m[2]}.${m[3]}`).filter((key) => !/^(?:java|javax|jdk|sun|net\.minecraft|net\.fabricmc|org\.spongepowered|cpw\.)/.test(key));
    const nativeRows = Array.from(t.matchAll(/(?:Caused by:\s*)?(?:java\.lang\.)?UnsatisfiedLinkError:\s*([^\r\n]+)/gi));
    for (let i = nativeRows.length - 1; i >= 0; i -= 1) {
      const row = nativeRows[i];
      const finalScopeStart = finalCrashIdx >= 0 ? finalCrashIdx : lastCrashMarker?.index || 0;
      if (row.index > finalScopeStart) continue;
      const nativeScope = t.slice(row.index, row.index + 12000);
      const shared = initKeys.find((key) => nativeScope.includes(`${key}(`));
      if (!shared) continue;
      const ownerFrame = nativeScope.match(/^[ \t]*at\s+TRANSFORMER\/([\w.-]+)@[^/\n]+\//m);
      if (!hasHsErr && !(e.internalError && e.jitCompiler)) e.type = "native_lib"; e.priorType = e.type || ""; e.lib = row[1].trim().slice(0, 300);
      e.libName = e.lib.match(/([\w.+/-]+\.(?:so(?:\.[\d.]+)?|dll|dylib))/i)?.[1] || "";
      e.libMod = ownerFrame?.[1] || ""; e.nativeInitializer = true;
      e.libDlopenMissing = /dlopen failed/i.test(e.lib);
      e.dlopenNamespace = /not accessible for the namespace/i.test(row[1]) ? row[1].match(/namespace\s+["']?([\w-]+)/i)?.[1] || "" : "";
      e.suspectPage = "unsatisfied-link-error"; delete e.priority;
      break;
    }
  }
  // 原生符号与 JNA 临时目录都不是“文件损坏”；分别给出可验证的环境修复。
  const nativeFinal = decisiveScope || t;
  const nativeSymbol = nativeFinal.match(/cannot locate symbol\s+["']([^"']+)["']/i);
  if (nativeSymbol && /UnsatisfiedLinkError/.test(nativeFinal)) {
    if (!hasHsErr && !(e.internalError && e.jitCompiler)) e.type = "native_lib"; e.libSymbol = nativeSymbol[1];
    e.lib = (nativeFinal.match(/UnsatisfiedLinkError:\s*([^\r\n]+)/i) || [])[1]?.trim() || e.lib || "";
    e.suspectPage = "unsatisfied-link-error"; delete e.priority;
  }
  const jnaTemp = nativeFinal.match(/JNA temporary directory\s+'([^']+)'\s+does not exist/i);
  if (jnaTemp) {
    e.type = "native_jna_temp"; e.jnaTempDir = jnaTemp[1];
    e.lib = (nativeFinal.match(/UnsatisfiedLinkError:\s*([^\r\n]+)/i) || [])[1]?.trim() || "";
    e.suspectPage = "unsatisfied-link-error"; delete e.priority;
  }
  // 多个并列坏 jar 必须聚合；不能只修首个 Caused by。
  const failedFileSystems = Array.from(t.matchAll(/Failed to open file system from path\s+([^\r\n]+?\.jar)/gi)).map((m) => m[1].trim().split(/[\\/]/).pop());
  if (failedFileSystems.length && /zip END header not found/i.test(t)) {
    e.type = "zip_corrupt"; e.files = Array.from(new Set(failedFileSystems)); e.file = e.files[0];
    e.zipEnd = true; e.zipScan = /AbstractJarFileModLocator\.scanMods|ModDiscoverer\.(?:discoverMods|lambda\$discoverMods)|beginModScan|ModDirTransformerDiscoverer|SecureJar\.from/i.test(t);
    e.zipScanStage = (t.match(/AbstractJarFileModLocator\.scanMods|ModDiscoverer\.(?:discoverMods|lambda\$discoverMods)|beginModScan|ModDirTransformerDiscoverer|SecureJar\.from/i) || [])[0] || "";
    e.zipError = "zip END header not found"; delete e.priority;
  }
  // 数据包编码失败是功能性网络故障；在最终裁决前恢复它，避免被可恢复 PNG 回退盖掉。
  const packetBlocks = Array.from(t.matchAll(/Encoding packet:\s*\n\s*((?:[\w$]+\.)+)?EncoderException:\s*Sending unknown packet '([^']+)'/gi));
  const packetInFinalScene = Boolean(finalCrash && /Encoding packet:[\s\S]{0,500}?EncoderException:\s*Sending unknown packet/i.test(finalCrash));
  if (packetBlocks.length && (!finalCrash || packetInFinalScene)) {
    const lastPacket = packetBlocks[packetBlocks.length - 1];
    const packetScope = t.slice(Math.max(0, lastPacket.index - 200), lastPacket.index + 4000);
    const frames = Array.from(packetScope.matchAll(/^[ \t]*at\s+(?:TRANSFORMER\/([\w.-]+)@([\w.+~-]+)\/|knot\/\/)?((?:[\w$]+\.)+[\w$]+)\.([\w$<>]+)\(/gm));
    const caller = frames.find((f) => !/^(?:java|javax|jdk|sun|io\.netty|net\.minecraft|net\.minecraftforge|net\.neoforged|net\.fabricmc|org\.quiltmc|org\.spongepowered|com\.google|com\.mojang|cpw|org\.apache)\./i.test(f[3]));
    const listed = parseModList(t);
    const callerMod = caller ? listed.find((row) => caller[3].toLowerCase().includes(`${String(row.id).toLowerCase()}.`)) : null;
    e.type = "network_packet_encode";
    e.packetIds = Array.from(new Set(packetBlocks.map((m) => m[2])));
    e.packetError = `EncoderException: Sending unknown packet '${lastPacket[2]}'`;
    if (callerMod) { e.packetModId = callerMod.id; e.packetModName = callerMod.name || callerMod.id; }
    else if (caller?.[1]) { e.packetModId = caller[1]; e.packetModName = caller[1]; }
    e.warningOnly = e.worldEntered && !/---- Minecraft Crash Report ----|A fatal error has been detected|Process exited with status:\s*exit code:\s*[1-9]|OpenJDK exited with code\s*:?\s*[1-9]/i.test(t);
    delete e.suspectPage;
  }
  // 资源包内 PNG 的 ZIP 校验失败与 pack_format 元数据是两类问题。
  const resourceZip = t.match(/Failed to open pack\s+([^\r\n]+?\.zip)/i);
  const pngZip = t.match(/Suppressed ZIP exception loading PNG[^\r\n]+:\s*(incorrect data check|invalid CEN header[^\r\n]*)/i);
  if (pngZip && !finalCrash && e.type !== "network_packet_encode") {
    e.type = "zip_corrupt"; e.zipPngError = true;
    e.zipResourcePack = resourceZip?.[1]?.trim() || "";
    e.files = e.zipResourcePack ? [e.zipResourcePack] : []; e.file = e.zipResourcePack;
    e.zipError = pngZip[1]; e.zipClass = "ZipException"; e.warningOnly = true;
    e.suspectPage = "zip-end-header"; delete e.priority;
  }
  if (resourceZip && !finalCrash && /invalid CEN header|zip END header not found|zip file is empty/i.test(t) && e.type !== "network_packet_encode") {
    e.type = "zip_corrupt"; e.zipResourcePack = resourceZip[1].trim();
    e.files = [e.zipResourcePack]; e.file = e.zipResourcePack; e.warningOnly = true;
    e.suspectPage = "zip-end-header"; delete e.priority;
  }
  const coremodRedirect = (decisiveScope || t).match(/IllegalStateException:\s*((?:Field\s+\w+\s+is not private and an instance field|Unable to find method\s+\(\)L[^\r\n]+))/i);
  if (coremodRedirect && !/\[[^\]\n]*FATAL[^\]\n]*\][^\n]*Mixin apply(?: for mod \S+)? failed/i.test(decisiveScope || t)
      && !/MixinApplyError:[\s\S]{0,500}FAILED during/i.test(decisiveScope || t)
      && /ASMAPI\.redirectFieldToMethod|FieldToMethodTransformer\.redirectFieldToMethod/.test(decisiveScope || t)) {
    e.type = "coremod_redirect"; e.coremodRedirectDetail = coremodRedirect[1].trim();
    e.suspectPage = "illegalstateexception"; delete e.priority;
  }
  const movesetMismatch = (decisiveScope || t).match(/IllegalStateException:\s*(Move\s+[\w.-]+:[\w/.-]+\s+is incompatible with attacker\s+[\w.-]+:[\w.-]+)/i);
  if (movesetMismatch) {
    e.type = "mod_data_mismatch"; e.modDataMismatch = movesetMismatch[1].trim();
    e.modId = movesetMismatch[1].match(/attacker\s+([\w.-]+):/i)?.[1] || e.modId || "";
    e.suspectPage = "data-parse-general"; delete e.priority;
  }
  if (/ClassCircularityError:/.test(decisiveScope || t)) {
    e.type = "class_circularity"; e.classCircularity = ((decisiveScope || t).match(/ClassCircularityError:\s*([^\r\n]+)/i) || [])[1]?.trim() || "";
    e.suspectPage = "mod-loading-failed"; delete e.priority;
  }
  if (/VK_ERROR_OUT_OF_DEVICE_MEMORY[^\n]*Failed to create image/i.test(t)) {
    e.type = "gpu_oom";
    e.gpuAllocation = (t.match(/VK_ERROR_OUT_OF_DEVICE_MEMORY[^\n]*Failed to create image[^\n]*/i) || [])[0]?.trim().slice(0, 300) || "";
    delete e.priority; delete e.suspectPage;
  }
  if (e.type === "mixin_compat_java" && !e.modGameMismatch) e.suspectPage = "mixin-compatibility-level";
  const invalidMixinResource = t.match(/The specified resource\s+['"](mixins[\w.-]+\.json)['"]\s+was invalid or could not be read/i);
  if (invalidMixinResource && (!e.type || ["illegalargumentexception", "mixin"].includes(e.type))) {
    e.type = "mixin"; e.mixinConfig = invalidMixinResource[1]; e.mixinResourceInvalid = true;
    e.modId = invalidMixinResource[1].replace(/^mixins[._-]?/i, "").replace(/\.json$/i, "").replace(/\.mixins?$/i, "");
    e.modName = e.modId; e.suspectPage = "mixin-apply-failed"; delete e.priority;
  }
  const descriptorDetail = t.match(/Invalid descriptor on[^\n]*\bExpected\b[^\n]*\bfound\b[^\n]*/i);
  if (descriptorDetail && e.type === "mixin") {
    e.mixinDetail = descriptorDetail[0].trim(); e.invalidDescriptor = true;
    const descriptorMod = descriptorDetail[0].match(/\bfrom mod\s+([\w.-]+?)(?=\s|->|$)/i);
    if (descriptorMod) { e.modId = descriptorMod[1]; e.modName = descriptorMod[1]; }
  }
  if (e.libSymbol && /NoClassDefFoundError:\s*Could not initialize class/i.test(finalCrash)) e.libInitCascade = true;
  if (e.type === "mobile_x11_api" && !e.x11OuterStackTop) {
    const outer = t.match(/^[ \t]*at\s+([\w$]+)\.[\w$<>]+\(/m);
    if (outer) e.x11OuterStackTop = outer[1];
  }
  // 已继续运行的捕获故障仍须显示 warning 方案；不能用“最终正常卡”把可操作证据隐藏掉。
  // 正常状态也可能由“已捕获 lifecycle 故障 + 后续重载”证明，不能只检查启动完成标记。
  const launchStateNormal = detectLaunchState(t) === "normal";
  if (launchStateNormal && !finalCrash && /Failed to set ALSOFT_CONF,\s*sound limit may not increase/i.test(t)
      && /UnsatisfiedLinkError:/i.test(t)) {
    e.warningOnly = true; delete e.priority;
  }
  if (launchStateNormal && !finalCrash && /Caught an error from mod plugin:/i.test(t)
      && /NoSuchMethodError:/i.test(t)) {
    e.warningOnly = true; delete e.priority;
    if (!e.suspectPage && e.type === "linkage") e.suspectPage = "nosuchmethoderror";
  }

  // JVM 启动目标的读取/清单错误是最后一步失败，不能被日志中较早的模组异常覆盖。
  if (e.mainManifestJar === true) {
    e.type = "bad_main_class";
    e.suspectPage = "launcher-invalid-executable-jar";
    delete e.priority;
  }
  if (e.corruptJarName && /Error:\s*Invalid or corrupt jarfile/i.test(t)) {
    e.type = "zip_corrupt";
    delete e.suspectPage;
    delete e.priority;
  }
  // 加载器完成更新后主动请求重启，ExitTrappedException 只是 System.exit 的包装。
  if (/ForkedNeedsRestartUI\.exit[\s\S]{0,6000}FMLSecurityManager\$ExitTrappedException/i.test(t)) {
    e.type = "loader_restart";
    delete e.priority; delete e.suspectPage;
  }
  // 仅有早期 Mixin WARN 和最终异常退出码时，退出码是确定事实；不能把未捕获的
  // MixinApplyError/FATAL 现场补出来。根因保持未知，由 process-exit 页面说明。
  const terminalExit = Array.from(t.matchAll(/Process exited with status:\s*exit code:\s*(0x[0-9a-f]+|[1-9]\d*)/gi)).pop();
  const uncaughtMixin = Array.from(t.matchAll(/[^\n]*(?:MixinApplyError|MixinTransformerError|InvalidInjectionException|InjectionError):[^\n]*/gi))
    .some((m) => !/\[[^\]\n]*WARN[^\]\n]*\]/i.test(m[0]));
  if (terminalExit && e.type === "mixin" && !finalCrash && !uncaughtMixin && e.worldEntered) {
    e.type = "process_exit"; e.exitCodeRaw = terminalExit[1];
    delete e.priority; delete e.suspectPage;
  }
  if (e.type === "mixin" && hasRecoveredBackgroundMixinFailure(t)) {
    e.warningOnly = true;
    delete e.priority;
  }
  // 最终裁决可能替换过类型；CMN 始终需要 accessor 页面，不能被 priority 清理掉。
  if (/The unmet requirement is:|Can'?t launch the game as a requirement isn'?t met/i.test(t)) {
    e.type = "launch_requirement";
    for (const key of ["missingClass", "missingClassError", "missingCallerClass", "missingCallerMod", "deps", "depIssues", "dependencyIssues", "remappableShadow", "mixinException", "mixinConfig", "mixinName", "modId", "modName", "finalAttributedMod", "finalAttributedFrame"]) delete e[key];
    delete e.suspectPage;
  }
  if (e.type === "mixin" && e.missingMetaClass && !e.suspectPage) e.suspectPage = "mixin-accessor";
  if (!e.type && /(?:MixinApplyError|InvalidInjectionException|InjectionError):/i.test(t)) e.type = "mixin";
  if (e.type === "mixin" && !e.modId) {
    const injections = Array.from(t.matchAll(/(?:callback\s+)?([\w.$/-]+\.json):([\w.$]+)\s+from mod\s+([\w.-]+?)(?=\s|->|@|\[|:|]|$)/gi));
    const injection = injections[injections.length - 1];
    if (injection) {
      e.mixinConfig = e.mixinConfig || injection[1]; e.mixinName = e.mixinName || injection[2];
      e.modId = injection[3]; e.modName = injection[3]; e.finalAttributedMod = injection[3]; delete e.finalAttributedFrame;
    }
  }
  // 加载器明确判定安装损坏时，依赖缺失只是级联症状。
  if (/Your (?:NeoForge|Forge) installation is corrupted/i.test(t)
      && ["missing_dep", "dep_version_mismatch", "version_mismatch", "env_version_mismatch"].includes(e.type)) {
    e.type = "forge_patch_missing";
    const mf = t.match(/Failed to find required file\s+([^\n]+?\.jar)/i);
    if (mf) e.patchMissingFile = mf[1].trim();
    delete e.priority; e.suspectPage = "forge-install-corrupted";
  }
  const missingModule = Array.from(t.matchAll(/Module\s+([\w.-]+)\s+did not load due to issue:\s*Mod with modid:\s*([\w.-]+)\s+was not found/gi)).pop();
  if (missingModule) {
    e.type = "missing_dep"; e.missingModule = missingModule[1]; e.missingModId = missingModule[2];
    e.modId = missingModule[1]; e.depId = missingModule[2];
    e.deps = [{ id: missingModule[2], modId: missingModule[1], range: "任意版本" }];
    e.requiredDependencyRows = [{ id: missingModule[2], modId: missingModule[1], range: "任意版本", missing: true }];
    delete e.priority; e.suspectPage = undefined;
    delete e.missingModuleName;
  }
  // 核心 jar 缺失后的依赖检查只是级联结果，不能把修复方向改成安装前置模组。
  if (e.corePath && ["missing_dep", "dep_version_mismatch", "version_mismatch", "env_version_mismatch"].includes(e.type)) {
    e.type = "core_jar_missing"; e.suspectPage = "launcher-game-not-found";
    delete e.priority;
  }
  if (/GpuDeviceLossException:\s*VK_ERROR_DEVICE_LOST/i.test(finalCrash || t)
      && !["native_crash", "native_oom"].includes(e.type)) {
    e.type = "gpu_device_loss";
    e.suspectPage = "gpudevicelossexception";
    delete e.priority;
  }
  // 打开暂停菜单后的正常自动保存不是截断；末尾停在保存分维度日志也不能推断崩溃。
  if (["log_truncated", "bad_mod_file"].includes(e.type) && /Saving and pausing game/i.test(t)
      && /Saving chunks for level/i.test(t)
      && !/Minecraft Crash Report|A fatal error has been detected|Unreported exception thrown|Exception in thread|\[(?:main\/)?FATAL\]/i.test(t)) {
    delete e.type; delete e.priority; delete e.suspectPage; delete e.suspect;
    e.cleanPause = true; e.logPhase = "runtime";
  }
  // 完整保存并正常 Stopping! 不是日志截断；单人世界登出停服也覆盖早期 ASM 扫描噪声。
  const cleanLogoutShutdown = /(?:logged out|Stopping singleplayer server as player logged out)/i.test(t)
    && /Stopping (?:singleplayer server|server)/i.test(t) && /Saving players/i.test(t)
    && /Saving worlds/i.test(t) && /Holder lookups applied/i.test(t)
    && !/Minecraft Crash Report|A fatal error has been detected|Unreported exception thrown|Exception in thread|\[(?:main\/)?FATAL\]/i.test(t);
  if ((["log_truncated", "bad_mod_file", "asm_parse"].includes(e.type))
      && (cleanLogoutShutdown || (/Stopping!/i.test(t) && /All chunks are saved|All dimensions are saved|Closing Server/i.test(t)))
      && !/Minecraft Crash Report|A fatal error has been detected|Unreported exception thrown|Exception in thread|\[(?:main\/)?FATAL\]/i.test(t)) {
    e.type = "process_exit"; e.logPhase = "stop"; e.cleanShutdown = true;
    delete e.priority; delete e.suspectPage; delete e.suspect;
  }
  if (e.type === "process_exit" && cleanLogoutShutdown) {
    e.cleanShutdown = true;
    e.logPhase = "stop";
  }
  // 旧版 MixinBooter 会写成 from mod (unknown)；仅当配置名前缀与已加载模组表唯一吻合时补归属。
  if (e.type === "mixin" && (!e.modId || /^\(?unknown(?:-owner)?\)?$/i.test(e.modId)) && e.mixinConfig) {
    const stem = e.mixinConfig.replace(/\.json$/i, "").replace(/^mixins?\./i, "");
    const prefix = stem.split(/[.-]/)[0];
    const listedIds = [
      ...parseModList(t).map((row) => row.id),
      ...t.split(/\r?\n/).flatMap((line) => {
        const cols = line.split("|").map((part) => part.trim());
        return cols.length >= 3 && /^[\w.-]+$/.test(cols[1] || "") && cols[0].toLowerCase().startsWith(cols[1].toLowerCase()) ? [cols[1]] : [];
      }),
    ].filter(Boolean);
    const owners = Array.from(new Set(listedIds.filter((id) => id.toLowerCase() === prefix.toLowerCase())));
    if (owners.length === 1) { e.modId = owners[0]; e.mixinOwnerInferred = true; }
  }
  // 通用 FileNotFoundException 的异常类不能替代上下文：URL/依赖下载不是贴图或模型缺失。
  const urlDownload = t.match(/FileNotFoundException:\s*(https?:\/\/[^\s\n]+)/i);
  if (urlDownload && (!e.type || e.type === "file_not_found")) e.url = e.url || urlDownload[1];
  const urlLine = e.url ? (t.split(/\r?\n/).find((line) => line.includes(e.url)) || "") : "";
  const optionalUrlFailure = !e.type && e.url && !/\[[^\]\n]*\/INFO\][^\n]*FileNotFoundException/i.test(urlLine)
    && !/update(?:\.json|[-_]check)/i.test((e.url.split("/").pop() || "").split("?")[0]);
  if ((e.type === "file_not_found" || optionalUrlFailure) && e.url && /^https?:\/\//i.test(e.url)) {
    e.type = "download_failed";
    e.downloadKind = e.downloadKind || "optional-resource";
    e.fileName = e.fileName || decodeURIComponent((e.url.split("/").pop() || "").split("?")[0]);
    e.suspectPage = "network-general";
    delete e.priority;
  }
  // JSON 异常页必须跟随实际解析来源，不能一律显示成 Forge 配置损坏。
  if (e.type === "config_parse") {
    if (e.configKind === "background-json-null") e.suspectPage = "data-parse-general";
    else if (e.configKind === "resourcepack") e.suspectPage = "resource-pack-metadata";
    else if (/Failed to load model|Unable to load model|ModelResourceLocation|textures[\\/]|BlockModel\$Deserializer/i.test(t)) {
      e.configKind = "model"; e.suspectPage = "data-parse-general";
    } else if (/VersionChecker|version check|Starting AE2 VersionChecker/i.test(t)) {
      e.configKind = "versioncheck"; e.suspectPage = "data-parse-general";
    }
  }
  if (e.type === "concurrent_mod" && /Stopping!\s*(?:\r?\n|$)[\s\S]{0,6000}?Shutdown failure!/i.test(t)) e.concurrentShutdown = true;
  if (e.type === "native_lib" && /mcef-libraries/i.test(e.lib || "")) e.mcef = true;
  if (e.type === "native_lib" && /Can't load library:[^\n]*mcef-libraries/i.test(e.lib || "")) { e.mcef = true; e.libMod = e.libMod || "mcef"; }
  if (e.type === "native_crash" && /thread \d+ also had an error/i.test(e.nativeModule || "")) {
    delete e.nativeModule; delete e.nativeOffset; delete e.nativeFrame;
  }
  // 已进入游戏后，输入法/界面调用外部命令失败不是启动器文件权限问题。
  if (e.externalProgram && /UIUtils\.runSysCommand|imblocker\.common\.LinuxIMFramework/.test(t)) {
    e.externalCommandFailed = true;
    e.externalCommandMod = /UIUtils\.runSysCommand/.test(t) ? "bbs_mod" : "imblocker";
  }
  if (e.castMixinExtras && !e.mixinCaller) {
    delete e.mixinName; delete e.mixinConfig; delete e.modId; delete e.modName; delete e.modJar;
    delete e.mixinOwner; delete e.finalAttributedMod;
  }
  // 初始化期间打印的反射字段警告不是最终链接错误；没有后续实质异常时只作 warning。
  const lastCrashHeader = t.lastIndexOf("---- Minecraft Crash Report ----");
  const crashEvidenceText = (lastCrashHeader >= 0 ? t.slice(lastCrashHeader) : finalCrash).split(/-- System Details --/)[0];
  if (/java\.lang\.NoSuchFieldException:/i.test(t) && !/[\w$]*(?:Exception|Error)\b/.test(crashEvidenceText)
      && !/Unreported exception thrown!|A fatal error has been detected/i.test(t)) {
    e.reflectionFieldWarning = true;
    e.warningOnly = true;
    e.linkKind = "NoSuchFieldException";
    e.member = (t.match(/java\.lang\.NoSuchFieldException:\s*([\w$]+)/i) || [])[1] || "";
    e.hostClass = (t.match(/\[([\w.$]+):<clinit>:\d+\]:\s*java\.lang\.NoSuchFieldException:/i) || [])[1] || e.hostClass || "";
  }
  e.evidence = extractEvidence(t);
  // Sodium 配置缺失明确自称包装故障；日志已有更早的 FATAL Mixin 时回到真实首因。
  if (/Sodium's config could not be found/i.test(t)) {
    const lines = t.split(/\r?\n/);
    const mixinAt = lines.findLastIndex((line) => /\[[^\]\n]*FATAL[^\]\n]*\][^\n]*Mixin apply (?:for mod \S+ )?failed/i.test(line));
    if (mixinAt >= 0 && !/Process exited with status|OpenJDK exited with code/i.test(lines.slice(mixinAt + 1).join('\n'))) {
      const line = lines[mixinAt];
      const mm = line.match(/Mixin apply(?: for mod (?:\([\w.-]+\)|[\w.-]+))? failed\s+([\w.$/-]+\.json):([\w.$]+)/i);
      e.type = 'mixin'; e.mixinConfig = mm?.[1] || ''; e.mixinName = mm?.[2] || '';
      e.modId = (line.match(/for mod\s+([\w.-]+)/i)?.[1] || mm?.[1]?.replace(/\.json$/i, '').replace(/^mixins\./i, '').replace(/\.mixins?$/i, '') || '').replace(/[()]/g, '');
      e.mixinException = (line.match(/(Invalid\w+Exception)/) || [])[1] || 'InvalidMixinException';
      e.finalAttributedMod = e.modId;
      delete e.finalAttributedFrame;
      const shadowMethod = line.match(/@Shadow method\s+([\w$]+)/i)?.[1] || '';
      if (shadowMethod) e.missingMethod = shadowMethod;
      e.mixinDetail = line.slice(line.indexOf(e.mixinException) + e.mixinException.length).trim().slice(0, 500);
      const target = line.match(/->\s*([\w.$]+)/)?.[1] || '';
      if (target) e.targetClass = target;
      e.finalEvidence = { id: 'mixin-apply', lineNo: mixinAt + 1, raw: line, kind: 'mixin', stage: 'mod-loading', severity: 'error', role: 'primary', exception: e.mixinException };
      delete e.priority; delete e.suspectPage;
    }
  }
  // 早期依赖版本行之后若最终因缺类失败，采用最后的实质异常，不保留旧依赖主诊断。
  if (['version_mismatch', 'missing_dep'].includes(e.type) && !(e.depIssues || []).some((issue) => issue.missing)
      && /Process exited with status:\s*exit code:\s*[1-9]|OpenJDK exited with code\s*:?\s*-?[1-9]/i.test(t)) {
    const miss = Array.from(t.matchAll(/(?:Caused by:\s*)?java\.lang\.ClassNotFoundException:\s*([\w.$]+)/gi)).pop();
    if (miss) {
      e.type = 'missing_class'; e.missingClass = miss[1]; e.missingClassError = 'ClassNotFoundException';
      const before = t.slice(0, miss.index); const lineNo = (before.match(/\n/g) || []).length + 1;
      e.finalEvidence = { id: 'missing-class-evidence', lineNo, raw: miss[0].trim(), kind: 'exception', stage: 'runtime', severity: 'error', role: 'primary', exception: 'ClassNotFoundException' };
      delete e.priority; delete e.suspectPage;
    }
  }
  // 最终缺类可能到报告尾段才被识别；Sodium 的包命名空间可明确提供方，
  // handler$...$iris$... 同时证明调用方，不能把 net 或外层 minecraft 当模组。
  if (e.type === 'missing_class' && /^(?:net|objectweb)$/i.test(e.apiDep || '')) delete e.apiDep;
  const sodiumMissing = e.type === 'missing_class'
    && /^(?:Caused by:\s*)?(?:java\.lang\.)?(?:NoClassDefFoundError|ClassNotFoundException):\s*net[./]caffeinemc[./]mods[./]sodium[./]/m.test(t)
    && /handler\$\w+\$iris\$\w+\(/.test(t);
  if (sodiumMissing) {
    const miss = Array.from(t.matchAll(/(?:Caused by:\s*)?(?:java\.lang\.)?(?:NoClassDefFoundError|ClassNotFoundException):\s*([\w.$/]+)/g)).pop();
    const host = t.match(/([\w.$]+)\.handler\$\w+\$iris\$(\w+)\(/);
    e.type = 'api_mismatch'; e.apiDep = 'sodium'; e.apiDepUnknown = false;
    e.apiCaller = 'iris'; e.apiCallerMod = 'iris'; e.apiDepOwner = 'iris';
    e.apiClass = miss?.[1].replace(/\//g, '.') || e.missingClass;
    e.apiHost = host?.[1].split('.').pop() || 'SystemReport'; e.apiMethod = host?.[2] || '';
    e.modId = 'iris'; e.modName = 'iris'; e.finalAttributedMod = 'iris';
    e.missingClass = e.apiClass; delete e.suspectPage; delete e.priority;
  }
  e.evidence = extractEvidence(t);
  // 稳定结构化事实接口是模板读取日志事实的唯一来源，不再输出旧扁平字段。
  e.factInterface = buildFactInterface({ entities: e, text: t });
  if (e.javaReqs?.length) {
    e.dependencyIssues = (e.dependencyIssues || []).map((issue) => {
      if (!/^java$/i.test(issue.target)) return issue;
      const req = e.javaReqs.find((row) => row.id === issue.requester);
      return req?.actual ? { ...issue, actual: req.actual } : issue;
    });
  }
  return e;
}
