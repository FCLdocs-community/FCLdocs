/**
 * 通用错误优先级表。
 *
 * 同一个日志里经常同时出现多个错误：session.lock、Mixin 注入失败、入口异常、
 * 着色器失败。这里用“因果优先级”决定最终主题，而不是看谁先被正则匹配到。
 *
 * 规则：只有高优先级信号的权重严格大于当前类型时才覆盖；同权重不覆盖。
 */

export const TYPE_WEIGHT = {
  jit_log: 99,
  session_lock: 100,
  imgui_assert: 98,
  worldgen_state: 97,
  loader_class_missing: 97,
  invalid_rl: 96,
  jvm_broken: 96,
  native_oom: 98,
  oom: 95,
  metaspace: 96,
  index_oob: 97,
  native_crash: 96,
  mixin_missing_mod: 96,
  mixin_class_missing: 95,
  mixin_config_conflict: 96,
  mod_metadata: 95,
  classtweaker_namespace: 95,
  concurrent_mod: 95,
  mixin: 94,
  stitcher: 96,
  gl_framebuffer: 96,
  class_version: 93,
  java_too_new: 96,
  java_path_missing: 94,
  slot_range: 93,
  config_parse: 92,
  module_missing: 92,
  module_split_package: 93,
  registry_object_missing: 89,
  renderpearl_npe: 86,
  iris_sampler_npe: 86,
  render_type_oit: 93,
  launcher_ui_token: 91,
  launcher_theme_appcompat: 92,
  burningwave_init: 91,
  unsupported_look_feel: 91,
  vulkan_device_init: 90,
  asm_parse: 91,
  zip_corrupt: 91,
  model_parse: 89,
  missing_class: 87,
  auth_cert: 90,
  loader_too_old: 88,
  class_cast: 88,
  entity_desync_npe: 87,
  compat_class_missing: 90,
  missing_dep: 86,
  version_mismatch: 84,
  cleanroom_relauncher_java8: 91,
  launcher_elf_loader: 92,
  fabric_version_mismatch: 85,
  fabric_conflict: 82,
  oshi_ffm: 80,
  kotlin_provider: 78,
  fabric_entrypoint: 50,
  required_shaders: 40,
  mobile_libc_jna: 30,
  ticking_world: 70,
  dh_server_level_null: 88,
  default: 0,
};

export const SIGNALS = [
  {
    id: "jit_log",
    type: "jit_log",
    weight: 99,
    test: /^(?:version 2\r?\n)?JvmtiExport can_access_local_variables[\s\S]{0,6000}?\n(?:instanceKlass|ciInstanceKlass|ciMethodData) /,
    soft: false,
  },
  {
    id: "session_lock",
    type: "session_lock",
    weight: 100,
    test: /Failed to check session lock|session\.lock[^\n]{0,80}aborting/i,
    soft: false,
  },
  {
    id: "imgui_assert",
    type: "imgui_assert",
    weight: 98,
    test: /Dear ImGui Assertion Failed[\s\S]{0,1200}?ImFontAtlas\.(?:nBuild|build)/i,
    soft: false,
  },
  {
    id: "worldgen_invalid_state",
    type: "worldgen_state",
    weight: 97,
    test: /(?:Description:\s*Feature placement|ReportedException:\s*Feature placement)[\s\S]{0,1200}?Cannot set property\s+[\w$]+Property[\s\S]{0,300}?it is not an allowed value/i,
    soft: false,
  },
  {
    id: "loader_entry_class_missing",
    type: "loader_class_missing",
    weight: 97,
    test: /(?:ClassNotFoundException|NoClassDefFoundError):\s*(?:cpw\.mods\.bootstraplauncher\.BootstrapLauncher|net\.fabricmc\.loader\.impl\.launch\.knot\.Knot(?:Client|Server)|org\.quiltmc\.loader\.impl\.launch\.knot\.Knot(?:Client|Server))\b/i,
    soft: false,
  },
  {
    id: "invalid_resource_identifier",
    type: "invalid_rl",
    weight: 96,
    test: /(?:ResourceLocationException|InvalidIdentifierException):[^\n]*?Non \[a-z0-9\/_\.-\] character in path of location:/i,
    soft: false,
  },
  {
    id: "jvm_native_runtime_mismatch",
    type: "jvm_broken",
    weight: 96,
    test: /UnsatisfiedLinkError:\s*'[^']*(?:java|jdk|sun)\.[\w.$]+\.\w+\([^']*\)'/i,
    soft: false,
  },
  {
    id: "ticking_world",
    type: "ticking_world",
    weight: 70,
    test: /ReportedException:\s*Exception ticking world|description:\s*exception ticking world/i,
    soft: true,
  },
  {
    id: "oom",
    type: "oom",
    weight: 95,
    test: /OutOfMemoryError|java heap space|GC overhead/i,
  },
  {
    id: "mixin_config_conflict",
    type: "mixin_config_conflict",
    weight: 96,
    test: /Non-unique Mixin config name\s+\S+\s+used by the mods\s+\S+\s+and\s+\S+/i,
    soft: false,
  },
  {
    id: "mixin",
    type: "mixin",
    weight: 94,
    test: /MixinApplyError|InvalidInjectionException|Critical injection failure|InvalidMixinException|MixinTransformerError|Mixin apply failed|ClassMetadataNotFoundException/i,
    soft: true,
  },
  {
    id: "config_parse",
    type: "config_parse",
    weight: 92,
    test: /ConfigFileTypeHandler\$ConfigLoadingException|Failed to load FML config|Failed to parse[^\n]{0,120}fabric_loader_dependencies\.json/i,
  },
  {
    id: "json_parse",
    type: "config_parse",
    weight: 70,
    test: /MalformedJsonException|com\.google\.gson\.stream\.MalformedJsonException/i,
  },
  {
    id: "json_syntax_parse",
    type: "config_parse",
    weight: 74,
    test: /com\.google\.gson\.JsonSyntaxException|JsonSyntaxException:\s*[^\n]{0,160}at line \d+ column \d+/i,
  },
  {
    id: "registry_object_missing",
    type: "registry_object_missing",
    weight: 89,
    test: /Registry Object not present:|is not registered yet|Missing registry:\s*ResourceKey/i,
    soft: true,
    onlyIfEmpty: true,
  },
  {
    id: "renderpearl_npe",
    type: "renderpearl_npe",
    weight: 86,
    test: /because "bufferView" is null/i,
    soft: true,
    onlyIfEmpty: true,
  },
  {
    id: "module_missing",
    type: "module_missing",
    weight: 92,
    test: /java\.lang\.module\.FindException:\s*Module\s+[\w.]+\s+not found/i,
    soft: true,
    onlyIfEmpty: true,
  },
  {
    id: "module_split_package",
    type: "module_split_package",
    weight: 93,
    test: /java\.lang\.module\.ResolutionException:\s*Modules\s+[\w.]+\s+and\s+[\w.]+\s+export package/i,
    soft: true,
    onlyIfEmpty: true,
  },
  {
    id: "vulkan_device_init",
    type: "vulkan_device_init",
    weight: 90,
    test: /Failed to get number of physical devices/i,
    soft: true,
    onlyIfEmpty: true,
  },
  {
    id: "launcher_ui_npe",
    type: "launcher_ui_npe",
    weight: 90,
    test: /android\.view\.View\.requestFocus\(\)' on a null object reference/i,
    soft: true,
    onlyIfEmpty: true,
  },
  {
    id: "launcher_ui_token",
    type: "launcher_ui_token",
    weight: 91,
    test: /BadTokenException:\s*Unable to add window/i,
    soft: true,
    onlyIfEmpty: true,
  },
  {
    id: "launcher_theme_appcompat",
    type: "launcher_theme_appcompat",
    weight: 92,
    test: /You need to use a Theme\.AppCompat theme \(or descendant\) with this activity/i,
    soft: true,
    onlyIfEmpty: true,
  },
  {
    id: "burningwave_init",
    type: "burningwave_init",
    weight: 91,
    test: /ObjectProvider\$BuildingException|Could not initialize class org\.burningwave\.|Could not initialize class io\.github\.toolfactory\./i,
    soft: true,
    onlyIfEmpty: true,
  },
  {
    id: "unsupported_look_feel",
    type: "unsupported_look_feel",
    weight: 91,
    test: /UnsupportedLookAndFeelException[\s\S]{0,200}?GTKLookAndFeel|GTKLookAndFeel[^\n]{0,120}not supported on this platform/i,
    soft: true,
    onlyIfEmpty: true,
  },
  {
    id: "auth_cert",
    type: "auth_cert",
    weight: 90,
    test: /CertificateExpiredException|PKIX path validation failed|validity check failed/i,
    soft: true,
  },
  {
    id: "oshi_ffm",
    type: "oshi_ffm",
    weight: 80,
    test: /oshi\.software\.os\.linux\.LinuxOperatingSystemFFM|OshiLibcFunctionsStub|Symbol not found:\s*setutxent/i,
    soft: true,
  },
  {
    id: "index_oob",
    type: "index_oob",
    weight: 97,
    test: /ReportedException: Batching sections/i,
    soft: true,
  },
  {
    id: "mod_metadata",
    type: "mod_metadata",
    weight: 95,
    test: /mods\.toml missing metadata for modid/i,
    soft: false,
  },
  {
    id: "concurrent_mod",
    type: "concurrent_mod",
    weight: 95,
    test: /ConcurrentModificationException[\s\S]{0,400}?\bat\s+[a-z]/i,
    soft: true,
  },
  {
    id: "java_path_missing",
    type: "java_path_missing",
    weight: 94,
    test: /Cannot run program\s+"[^"]*(?:java|javaw)[^"]*"[\s\S]{0,120}?CreateProcess error=2/i,
    soft: false,
  },
  {
    id: "classtweaker_namespace",
    type: "classtweaker_namespace",
    weight: 95,
    test: /ClassTweakerFormatException[\s\S]{0,200}?Namespace \(\w+\) does not match current runtime namespace/i,
    soft: false,
  },
  {
    id: "mixin_compat_java",
    type: "mixin_compat_java",
    weight: 93,
    test: /The requested compatibility level JAVA_\d+ could not be set/i,
    soft: true,
    onlyIfEmpty: true,
  },
  {
    id: "java_too_new",
    type: "java_too_new",
    weight: 96,
    test: /Unsupported class file major version \d+[\s\S]{0,2000}?(?:Mixin transformation of [\w.$]+ failed|Mixin apply(?: for mod \S+)? failed|ClassMetadataNotFoundException)/i,
    soft: true,
    onlyIfEmpty: true,
  },
  {
    id: "class_version",
    type: "class_version",
    weight: 93,
    test: /UnsupportedClassVersionError[\s\S]{0,200}?class file version/i,
    soft: false,
  },
  {
    id: "slot_range",
    type: "slot_range",
    weight: 93,
    test: /Slot \d+ not in valid range - \[\d+,\d+\)/i,
    soft: true,
  },
  {
    id: "asm_parse",
    type: "asm_parse",
    weight: 91,
    test: /Unable to read a class file correctly|org\.objectweb\.asm\.ClassReader\.<init>[\s\S]{0,120}?IllegalArgumentException/i,
    soft: true,
  },
  {
    id: "zip_end",
    type: "zip_corrupt",
    weight: 91,
    test: /zip END header not found/i,
    soft: false,
  },
  {
    id: "model_parse",
    type: "model_parse",
    weight: 89,
    test: /Model loader '[^']+' not found|ModelBlockDefinition\$MissingVariantException|Missing required field: "|Failed to load model [^\n]+\n(?:[^\n]*\n){0,2}[^\n]*(?:JsonParseException|JsonSyntaxException):[^\n]*(?:Invalid rotation|Missing axis|Missing required field)/i,
    soft: true,
  },
  {
    id: "missing_class",
    type: "missing_class",
    weight: 87,
    test: /^(?:Caused by: )?(?:java\.lang\.)?ClassNotFoundException: [\w.$]+/m,
    soft: true,
    onlyIfEmpty: true,
  },
  {
    id: "entity_desync_npe",
    type: "entity_desync_npe",
    weight: 87,
    test: /SPacketEntity(?:HeadLook)?\.getEntity\([^)]*\)[\s\S]{0,300}?handleEntity(?:Movement|Properties|HeadLook)\(/i,
    soft: true,
    onlyIfEmpty: true,
  },
  {
    id: "class_cast",
    type: "class_cast",
    weight: 88,
    test: /cannot be cast to (?:class )?[\w.$]+/i,
    soft: true,
    onlyIfEmpty: true,
  },
  {
    id: "compat_class_missing",
    type: "compat_class_missing",
    weight: 90,
    test: /Mod loading issue for:[\s\S]{0,600}?Caused by 0: (?:java\.lang\.)?NoClassDefFoundError/i,
    soft: true,
    onlyIfEmpty: true,
  },
  {
    id: "launcher_elf_loader",
    type: "launcher_elf_loader",
    weight: 92,
    test: /\[ELF_LOADER\][^\n]*undefined (?:system|global) symbol/i,
    soft: true,
    onlyIfEmpty: true,
  },
  {
    id: "mixin_class_missing",
    type: "mixin_class_missing",
    weight: 95,
    test: /The specified mixin '[\w.$]+' was not found/i,
    soft: true,
    onlyIfEmpty: true,
  },
  {
    id: "cleanroom_relauncher_java8",
    type: "cleanroom_relauncher_java8",
    weight: 91,
    test: /NoSuchFieldError:\s*TCP_KEEPIDLE/i,
    soft: true,
    onlyIfEmpty: true,
  },
  {
    id: "dh_server_level_null",
    type: "dh_server_level_null",
    weight: 88,
    test: /AbstractDhServerWorld\.getLevel/i,
    soft: true,
    onlyIfEmpty: true,
  },
  {
    id: "shader",
    type: "required_shaders",
    weight: 40,
    test: /Failed to load required shader programs/i,
  },
  {
    id: "iris_sampler_npe",
    type: "iris_sampler_npe",
    weight: 86,
    test: /IrisRenderSystem\.samplers"\s+is null/i,
  },
  {
    id: "render_type_oit",
    type: "render_type_oit",
    weight: 86,
    test: /does not have OIT pipelines set up/i,
  },
  {
    id: "entrypoint",
    type: "fabric_entrypoint",
    weight: 50,
    test: /Could not execute entrypoint/i,
  },
];

export function applyPriority(text, entities) {
  const e = entities || {};
  const t = String(text == null ? "" : text);
  const current = e.type ? (TYPE_WEIGHT[e.type] ?? 55) : 0;
  // 语言文件/模型 JSON 写错只会让该文件被跳过：这时不能按配置解析失败处理
  const jsonHits = Array.from(t.matchAll(/^[^\n]*(?:JsonSyntaxException|MalformedJsonException)[^\n]*$/gm));
  const hasNonFatalContext = (m) => {
    const before = t.slice(Math.max(0, m.index - 1800), m.index);
    return /Skipped language file|Ignoring invalid|Failed to load (?:model|blockstate|item model)|Unable to decode loot conditions|Could not decode GlobalLootModifier|Failed to process update information/i.test(before)
      || (/com\.mojang\.authlib[\s\S]{0,1400}?MinecraftClientException: Failed to read value (?:Bad Gateway|Service Unavailable|Gateway Timeout)/i.test(before)
        && /(?:SSLHandshakeException|HTTP_ERROR|status=5\d\d|Yggdrasil)/i.test(before));
  };
  const benignJson = jsonHits.length > 0 && jsonHits.every((m) =>
    /^\s+at\s/.test(m[0])
    || hasNonFatalContext(m)
    || ((/Skipped language file|Ignoring invalid|Failed to load model|Failed to load (?:blockstate|item model)|Expected \w[\w:.-]* to be|was an array|was a (?:string|number|boolean)/i.test(m[0])) && !/resource pack/i.test(m[0])));
  const packMetadataBeforeCrash = /Couldn't load [^\r\n]+? pack metadata:/i.test(t)
    && /Game crashed|Crash report saved to|---- Minecraft Crash Report ----/i.test(t)
    && !/Caused by:\s*[^\r\n]*(?:MalformedJsonException|JsonSyntaxException)/i.test(t);
  const explicitLinkageCrash = /(?:Unreported exception thrown!|Description:\s*Unexpected error)[\s\S]{0,1800}?(?:NoSuchMethodError|NoSuchFieldError|AbstractMethodError)/i.test(t);
  let best = null;
  for (const s of SIGNALS) {
    if (s.onlyIfEmpty && e.type) continue;
    if (s.weight <= current) continue;
    if ((benignJson || packMetadataBeforeCrash) && (s.id === "json_parse" || s.id === "json_syntax_parse")) continue;
    if (explicitLinkageCrash && (s.id === "json_parse" || s.id === "json_syntax_parse")) continue;
    if (!s.test.test(t)) continue;
    if (!best || s.weight > best.weight) best = s;
  }
  if (!best) return e;
  const previousType = e.type;
  e.type = best.type;
  e.priority = best.id;
  if (best.soft) e.suspect = true;
  // 细分页来自之前候选异常时，根因类型被更高优先级信号替换后必须重新匹配。
  if (e.suspectPage && best.type !== previousType) delete e.suspectPage;
  return e;
}
