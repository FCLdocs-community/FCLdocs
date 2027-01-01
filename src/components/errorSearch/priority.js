/**
 * 通用错误优先级裁决入口。
 * 规则数据在 priority/rules.js，这里只保留 applyPriority 裁决逻辑。
 */

import { RESOURCE_JSON_DATA_WARN_RE, UPDATE_CHECK_NOISE_RE, TYPE_WEIGHT, SIGNALS } from "./priority/rules.js";

export { RESOURCE_JSON_DATA_WARN_RE, UPDATE_CHECK_NOISE_RE, TYPE_WEIGHT, SIGNALS };

export function applyPriority(text, entities) {
  const e = entities || {};
  const t = String(text == null ? "" : text);
  const current = e.type ? (TYPE_WEIGHT[e.type] ?? 55) : 0;
  // 语言文件/模型 JSON 写错只会让该文件被跳过：这时不能按配置解析失败处理
  const jsonHits = Array.from(t.matchAll(/^[^\n]*(?:JsonSyntaxException|MalformedJsonException)[^\n]*$/gm));
  const hasNonFatalContext = (m) => {
    // 模型 JSON 报错的 Caused by 行可能距离 “Failed to load model” 超过 1800 字符（栈帧很长），
    // 这里放到 5000 字符，但遇到崩溃/配置加载异常标记就截断，避免把真正的配置崩溃当警告
    const before = t.slice(Math.max(0, m.index - 5000), m.index);
    const fatalAt = Math.max(
      before.lastIndexOf("---- Minecraft Crash Report ----"),
      before.lastIndexOf("ConfigLoadingException"),
      before.lastIndexOf("Crash report saved"),
    );
    const window = fatalAt >= 0 ? before.slice(fatalAt) : before;
    // authlib 用 ObjectMapper 查询玩家档案/皮肤时，服务器返回任意非 JSON 响应（404/文本/网关错误）都会抛 JsonSyntaxException，
    // 只是登录资料拉取失败，游戏仍会继续；栈里可能隔着 ProfileResolver / UkuButtonRenderer 等长栈帧
    const authCtx = t.slice(Math.max(0, m.index - 8000), m.index + 8000);
    const authlibNoise = /com\.mojang\.authlib\.minecraft\.client\.ObjectMapper\.readValue|MinecraftClientException:\s*Failed to read value/i.test(authCtx)
      && /(?:Yggdrasil|fetchProfile|ProfileResolver|fetchSkinTextures|UkuButtonRenderer|MinecraftClientException)/i.test(authCtx);
    return authlibNoise
      || /Skipped language file|Ignoring invalid|Failed to load (?:model|blockstate|item model|sound cues|animation)|Unable to decode loot conditions|Could not decode GlobalLootModifier|Failed to process update information|Couldn['’]t parse (?:data file|element)|Parsing error loading recipe|Failed to parse data from network|\[NoN Animation\]|\[NoN setup\]|afw_animdefs|non_entity_profiles|using (?:the )?default (?:config(?:uration)?|settings?|values?)/i.test(window)
      || (/com\.mojang\.authlib[\s\S]{0,2400}?MinecraftClientException: Failed to read value (?:Bad Gateway|Service Unavailable|Gateway Timeout)/i.test(before)
        && /(?:SSLHandshakeException|HTTP_ERROR|status=5\d\d|Yggdrasil)/i.test(before));
  };
  const benignLine = (s, index) => {
    // “读取失败但回退到默认值/跳过”是单个文件问题，不影响启动（例如 autoconfig 的 using default!）
    const ls = t.lastIndexOf('\n', Math.max(0, index - 1)) + 1;
    const pe = ls - 1;
    const ps = t.lastIndexOf('\n', Math.max(0, pe - 1)) + 1;
    const prev = pe > 0 ? t.slice(Math.max(0, ps), Math.max(0, pe)) : '';
    // 回退默认配置的声明也可能紧跟在异常行下一行（例如 “Using default configuration...”）
    const lineEnd = t.indexOf('\n', index + s.length);
    const nextEnd = lineEnd >= 0 ? t.indexOf('\n', lineEnd + 1) : -1;
    const next = lineEnd >= 0 ? t.slice(lineEnd + 1, nextEnd < 0 ? t.length : nextEnd) : '';
    const both = `${prev}\n${s}\n${next}`;
    if (RESOURCE_JSON_DATA_WARN_RE.test(both)) return true;
    if (/using (?:the )?defaults?|using (?:the )?default (?:config(?:uration)?|settings?|values?)|falling back to (?:the )?defaults?/i.test(both)) return true;
    if (/(?:skipping|ignoring|ignored) (?:this )?(?:file|config|entry|datapack|resource)/i.test(both)) return true;
    if (/Failed to (?:parse|load) (?:entity custom name|block ?entity data|entity data|block entity)/i.test(both)) return true;
    // 实体/方块实体 NBT 里的 JSON 字符串解析失败只是取默认值，不会让游戏退出
    {
      const after = t.slice(index, index + 3000);
      if (/com\.google\.gson\.stream\.MalformedJsonException|com\.google\.gson\.JsonSyntaxException/.test(s)
        && /(?:class_1297|class_1299|class_2561|net\.minecraft\.world\.entity|net\.minecraft\.network\.chat\.Component|EntityType\.by|EntityUtils\.|createEntityFromNBT|SchematicPlacingUtils|BlockEntity)/i.test(after)) return true;
    }
    // “using default!” 后面的 Caused by / 栈帧也属于同一个非致命块
    {
      const before = t.slice(Math.max(0, index - 14000), index);
      const lines = before.split('\n');
      for (let i = lines.length - 2; i >= 0 && i >= lines.length - 200; i -= 1) {
        const l = lines[i];
        if (!l) continue;
        if (/---- Minecraft Crash Report ----|ConfigLoadingException|Crash report saved|A fatal error has been detected/i.test(l)) break;
        if (RESOURCE_JSON_DATA_WARN_RE.test(l)) return true;
        if (/using (?:the )?defaults?|using (?:the )?default (?:config(?:uration)?|settings?|values?)|falling back to (?:the )?defaults?|(?:skipping|ignoring|ignored) (?:this )?(?:file|config|entry)|Failed to (?:parse|load) (?:entity custom name|block ?entity data|entity data|block entity)/i.test(l)) return true;
      }
    }
    return /^\s+at\s/.test(s) || ((/Generated(?:Client)?ResourcePack|Skipped language file|Ignoring invalid|Failed to load model|Failed to load (?:blockstate|item model)|Expected \w[\w:.-]* to be|was an array|was a (?:string|number|boolean)/i.test(s)) && !/resource pack/i.test(s))
      // 资源包/数据包里的单个文件读不出来（动画 / 声音提示 / 配方 / 进度）只会跳过该文件
      || (/Failed to load (?:sound cues|animation)|\.animation\.json|geckolib\/animations|Couldn't parse data file|Skipped .*animation|\[NoN Animation\]|\[NoN setup\]|afw_animdefs|non_entity_profiles/i.test(s) && !/resource pack/i.test(s))
      // Worker 线程捕获打印（[STDERR]）的 JSON 报错：模组自己读资源文件失败并跳过
      || (/\[STDERR\]/.test(s) && /(?:JsonSyntaxException|MalformedJsonException)/i.test(s));
  };
  const benignJson = jsonHits.length > 0 && jsonHits.every((m) => benignLine(m[0], m.index) || hasNonFatalContext(m));
  const packMetadataBeforeCrash = /Couldn't load [^\r\n]+? pack metadata:/i.test(t)
    && /Game crashed|Crash report saved to|---- Minecraft Crash Report ----/i.test(t)
    && !/Caused by:\s*[^\r\n]*(?:MalformedJsonException|JsonSyntaxException)/i.test(t);
  const explicitLinkageCrash = /(?:Unreported exception thrown!|Description:\s*Unexpected error)[\s\S]{0,1800}?(?:NoSuchMethodError|NoSuchFieldError|AbstractMethodError)/i.test(t);
  const explicitShaderLink = /Link error:\s*(?:L\d+\s+Shader languages do not match\.?|(?:Error:\s*)?shader version mismatch\.?)/i.test(t);
  let best = null;
  for (const s of SIGNALS) {
    if (e.type === "resource_data_error") continue;
    if (s.onlyIfEmpty && e.type) continue;
    if (s.weight <= current) continue;
    if ((benignJson || packMetadataBeforeCrash || explicitShaderLink || e.type === "resource_data_error") && (s.id === "json_parse" || s.id === "json_syntax_parse")) continue;
    if (explicitLinkageCrash && (s.id === "json_parse" || s.id === "json_syntax_parse")) continue;
    // 规则已经明确认定是 Forge 模组初始化崩溃，别再被次级信号（模型 JSON / Mixin WARN 等）顶掉
    if (e.type === "mod_init_crash" && s.type !== "mod_init_crash") continue;
    if (e.type === "forge_bootstrap_module" && s.type !== "forge_bootstrap_module") continue;
    // 加载器版本不足已经明确阻止启动时，旁边被跳过的其它加载器 jar 只是次要问题。
    if (s.type === "zip_corrupt" && e.depIssues?.length
      && /Error during pre-loading phase|ModLoadingException|Some of your mods are incompatible/i.test(t)
      && !/Minecraft Crash Report/i.test(t)) continue;
    if (s.type === "bad_mod_file" && e.type === "version_mismatch"
      && /Missing or unsupported mandatory dependencies/i.test(t)
      && /^(?:minecraft|neoforge|forge|fabricloader|fabric_loader|javafml)$/i.test(e.target || "")) continue;
    if (typeof s.test === "function" ? !s.test(t) : !s.test.test(t)) continue;
    if (!best || s.weight > best.weight) best = s;
  }
  if (!best) return e;
  const previousType = e.type;
  e.type = best.type;
  e.priority = best.id;
  if (best.soft) e.suspect = true;
  // 细分页/旧配置字段来自之前候选异常时，根因类型被更高优先级信号替换后必须重新匹配。
  if (best.type !== previousType) {
    delete e.suspectPage;
    delete e.configError;
    delete e.configPath;
    delete e.configFile;
    delete e.configMod;
    delete e.configType;
    delete e.configKind;
  }
  return e;
}
