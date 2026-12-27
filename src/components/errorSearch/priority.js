/**
 * 通用错误优先级表。
 *
 * 同一个日志里经常同时出现多个错误：session.lock、Mixin 注入失败、入口异常、
 * 着色器失败。这里用“因果优先级”决定最终主题，而不是看谁先被正则匹配到。
 *
 * 规则：只有高优先级信号的权重严格大于当前类型时才覆盖；同权重不覆盖。
 */

/**
 * 资源包/资源数据里单个文件读不出来（metadata / sounds.json / 模型 / 帧索引）只会跳过它，
 * 游戏照常启动，不能因此判成配置文件解析失败
 */
export const RESOURCE_JSON_DATA_WARN_RE = /Unable to parse metadata from|Invalid sounds\.json|Invalid [^\n]{0,60} in resource ?pack|Missing block model|Invalid frame index on sprite|Unused frames in sprite|Failed to load (?:model|blockstate|item model)|Skipped language file|Couldn[’']t parse (?:data file|element)/i;

/**
 * 模组/加载器“检查更新”失败的网络异常（连不上 GitHub/官网等）只是可选功能，
 * 不影响游戏启动，不能当成认证失败或启动失败的原因。
 */
export const UPDATE_CHECK_NOISE_RE = /Failed to (?:get|process|fetch) update(?:s| info(?:rmation)?)|Update Check[^\n]{0,80}Failed|Failed to check for updates?|Update check failed|VersionChecker|Failed to process update information/i;

export const TYPE_WEIGHT = {
  jit_log: 99,
  session_lock: 100,
  imgui_assert: 98,
  worldgen_state: 97,
  loader_class_missing: 97,
  invalid_rl: 96,
  asm_module_conflict: 96,
  jvm_broken: 96,
  jvm_instrument: 96,
  native_oom: 98,
  oom: 95,
  launch_requirement: 94,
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
  mixin_early_load: 94,
  stitcher: 96,
  gl_framebuffer: 96,
  class_version: 93,
  java_too_new: 96,
  java_path_missing: 94,
  access_disk: 94,
  slot_range: 93,
  config_parse: 92,
  shutdown_watchdog: 95,
  keymapping_npe: 88,
  module_missing: 92,
  module_split_package: 93,
  registry_object_missing: 89,
  damaged_mod_assets: 91,
  renderpearl_npe: 86,
  render_blur: 88,
  render_mixin_npe: 89,
  iris_sampler_npe: 86,
  render_type_oit: 93,
  render_pipeline_missing: 92,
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
  bad_mod_file: 93,
  renderer_plugin: 90,
  stack_overflow: 86,
  nosuch_element: 86,
  multi_server: 85,
  recipe_parse: 75,
  missing_dep: 86,
  version_mismatch: 84,
  cleanroom_relauncher_java8: 91,
  launcher_elf_loader: 92,
  fabric_version_mismatch: 85,
  fabric_conflict: 82,
  oshi_ffm: 80,
  kotlin_provider: 78,
  fabric_adapter_missing: 78,
  fabric_entrypoint: 50,
  required_shaders: 40,
  mobile_libc_jna: 88,
  mobile_x11_api: 86,
  ticking_world: 70,
  server_tick_npe: 90,
  ticking_entity: 92,
  mc_jar_corrupt: 96,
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
    id: "jvm_boot_class_path_failed",
    type: "jvm_broken",
    weight: 96,
    test: /Error occurred during initialization of VM[\s\S]{0,400}?Failed setting boot class path|Failed setting boot class path[\s\S]{0,400}?Error occurred during initialization of VM/i,
    soft: true,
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
    id: "native_oom",
    type: "native_oom",
    weight: 98,
    test: /There is insufficient memory for the Java Runtime Environment|Native memory allocation \((?:mmap|malloc)\) failed|Out of Memory Error \((?:os_|native_|stack_)[\w.]+\.cpp:\d+\)|Out of Memory Error \(failed to allocate/i,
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
    id: "bad_mod_file",
    type: "bad_mod_file",
    weight: 93,
    test: /InvalidModFileException:\s*Missing ModLoader in file|File\s+mods[\\/][^\n]+?\.jar\s+is not a valid mod file|File\s+mods[\\/][^\n]+?\.jar\s+is a\s+(?:Fabric|Forge|NeoForge)\s+mod and cannot be loaded/i,
    soft: false,
  },
  {
    id: "mixin_early_load",
    type: "mixin_early_load",
    weight: 94,
    // 只是加载期 WARN：日志后面游戏继续跑到了真正的崩溃报告（模组着色器/世界 tick）时，不是主因
    test: (t) => /Critical problem:[^\n]*was loaded too early|was loaded too early\./i.test(t)
      && !(/Failed to compile shader:?\s*\d*/i.test(t)
        && /(?:Description:\s*(?:Initializing game|Rendering overlay|Ticking|Exception in server tick loop)|Crash Report)/i.test(t)),
    soft: true,
  },
  {
    // 只有“架构不匹配”或“LWJGL 核心库（liblwjgl / libglfw / libopenal）加载失败”才会直接让游戏 Unable to launch；
    // 其它 UnsatisfiedLinkError（语音库、JNA libc、SDL）有自己的专门类型，不能在这里抢
    id: "native_lib",
    type: "native_lib",
    weight: 95,
    test: (t) => /(?:missing compatible architecture|fat file, but missing compatible architecture)/i.test(t)
      || /UnsatisfiedLinkError:\s*[^\n]*[\\/](?:liblwjgl|libglfw|libopenal|libjinput)[\w.]*\.(?:dylib|so(?:\.[\d.]+)*|dll)/i.test(t),
    soft: false,
  },
  {
    id: "mixin",
    type: "mixin",
    weight: 94,
    // Mixin apply failed 只是 modloading-worker 的 WARN，若崩溃报告本身是别的致命异常（如 AccessDeniedException），不是主因
    test: (t) => {
      if (!/MixinApplyError|InvalidInjectionException|Critical injection failure|InvalidMixinException|MixinTransformerError|Mixin apply failed|ClassMetadataNotFoundException/i.test(t)) return false;
      const maf = Array.from(t.matchAll(/^[^\n]*Mixin apply failed[^\n]*$/gim));
      if (maf.length && maf.every((m) => /\bWARN\b/i.test(m[0]))
        && !/(?:---- Minecraft Crash Report ----|Preparing crash report|Game crashed|Unreported exception thrown!|ReportedException|OpenJDK exited with code|Process exited with status: exit code: [1-9]|InvalidMixinException|Critical injection failure|MixinApplyError|MixinTransformerError|InvalidAccessorException)/i.test(t)) return false;
      if (/(?:Caused by:\s*)?(?:java\.nio\.file\.)?AccessDeniedException[^\n]*\/sys\/devices\/system\/cpu\//i.test(t)
        && /Description:\s*Unexpected error/i.test(t)) return false;
      // 崩溃报告是 GUI 管线加载失败时，前面那些 "The specified mixin ... was not found" 只是 WARN
      if (/Failed to find or load pipeline\s+[\w:./-]+/i.test(t)) return false;
      if (/VK_ERROR_INITIALIZATION_FAILED[\s\S]{0,120}?Failed to get number of physical devices|Failed to get number of physical devices/i.test(t)) return false;
      // 崩溃报告是移动端 X11 未实现时，Mixin apply failed 只是 WARN
      if (/UnsupportedOperationException:\s*Not implemented/i.test(t) && /GLFWNativeX11|glfwGetX11Window|GLFWNativeWayland/i.test(t)) return false;
      // 崩溃报告是区块生成/地形规则失败时，前面的 mixin @Shadow 缺失只是 WARN
      if (/Exception generating new chunk/i.test(t)) return false;
      // 崩溃报告是 Forge 模组初始化崩溃（LoaderExceptionModCrash）时，前面的 mixin 失败只是 WARN
      if (/LoaderExceptionModCrash:\s*Caught exception from/i.test(t) && /severe problem during mod loading/i.test(t)) return false;
      // 崩溃报告本身已经有别的致命异常（比如服务端 tick 里的 NoClassDefFoundError），
      // 前面 modloading-worker 的 “Mixin apply for mod X failed” 只是 WARN，不是主因。
      // 只看首个崩溃报告开头一段，避免被后面其它文件/后续 WARN 里的 Mixin 文本干扰。
      const crashIdx = t.indexOf("---- Minecraft Crash Report ----");
      if (crashIdx >= 0) {
        const head = t.slice(crashIdx, crashIdx + 4000);
        if (/^\s*(?:Caused by:\s*)?(?:[a-z][\w$]*\.)+[A-Z][\w$]*(?:Error|Exception):/m.test(head)
          && !/Critical injection failure|MixinApplyError|InvalidInjectionException|MixinTransformerError/i.test(head)) return false;
      }
      return true;
    },
    soft: true,
  },
  {
    id: "shutdown_watchdog",
    type: "shutdown_watchdog",
    weight: 95,
    test: /Client shutdown from post-main|Client shutdown from window close callback|ClientShutdownWatchdog|Client shutdown watchdog/i,
    soft: true,
  },
  {
    id: "mod_no_ctor",
    type: "mod_no_ctor",
    weight: 93,
    test: /(?:Failed to create mod instance[\s\S]{0,600}?|-- MOD [\w.-]+ --[\s\S]{0,600}?)NoSuchMethodException:\s*[\w.$]+\.<init>\(\)/i,
    soft: true,
  },
  {
    id: "disk_full",
    type: "disk_full",
    weight: 90,
    test: /IOException[^\n]*(?:No space left on device|磁盘空间不足)|No space left on device|There is not enough space on the disk/i,
    soft: true,
    onlyIfEmpty: true,
  },
  {
    id: "chunk_gen_fail",
    type: "chunk_gen_fail",
    weight: 91,
    test: /Exception generating new chunk|Need at least 1 rule for a sequence/i,
    soft: true,
    onlyIfEmpty: true,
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
    id: "registry_parse_fail",
    type: "registry_parse_fail",
    weight: 90,
    test: /Registry loading errors:|Failed to parse\s+[\w.:/-]+\s+from pack/i,
    soft: true,
    onlyIfEmpty: true,
  },
  {
    id: "registry_object_missing",
    type: "registry_object_missing",
    weight: 89,
    test: /Registry Object not present:|is not registered yet|Missing registry:\s*ResourceKey|Missing key in ResourceKey/i,
    soft: true,
    onlyIfEmpty: true,
  },
  {
    id: "renderpearl_npe",
    type: "renderpearl_npe",
    weight: 86,
    test: (t) => /because "bufferView" is null/i.test(t)
      || (/NullPointerException:\s*Initializing game/i.test(t) && /renderpearl/i.test(t) && /vulkancompat|beginRenderPass/i.test(t)),
    soft: true,
    onlyIfEmpty: true,
  },
  {
    // 26.x renderpearl OpenGL 后端在动态缓冲扩容时映射失败：游戏渲染区块时直接崩
    id: "renderpearl_map",
    type: "renderpearl_map",
    weight: 90,
    test: /Failed to map buffer/i,
    soft: false,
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
    test: /java\.lang\.module\.ResolutionException:\s*(?:Modules\s+[\w.]+\s+and\s+[\w.]+\s+export package|Module\s+[\w.]+\s+contains package\s+[\w.$]+,\s*module\s+[\w.]+\s+exports package)/i,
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
    // 真正的崩溃报告是 “Loading JNA + dlopen libc.so.6 not found” 时，OSHI 的 setutxent 只是 WARN
    test: (t) => /oshi\.software\.os\.linux\.LinuxOperatingSystemFFM|OshiLibcFunctionsStub|Symbol not found:\s*setutxent/i.test(t)
      && !(/Description:\s*Loading JNA/i.test(t) && /dlopen failed: library "libc\.so\.6" not found/i.test(t))
      && !/Failed to find or load pipeline\s+[\w:./-]+/i.test(t),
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
    // 只出现在侧线程 uncaughtException 的 INFO 日志里，而且日志有更靠前的模组加载崩溃时，不是主因
    test: (t) => /ConcurrentModificationException[\s\S]{0,400}?\bat\s+[a-z]/i.test(t)
      && !/(?:Description|ReportedException):\s*(?:Exception ticking world|Ticking (?:block )?(?:entity|player))|--\s*(?:Entity|Block entity|Player) being ticked\s*--/i.test(t)
      && !(/(?:Thread-\d+|Worker-\d+)[^\n]{0,20}\[java\.lang\.ThreadGroup:uncaughtException/i.test(t)
        && /ModLoadingException|encountered an error during the common_setup|Failure message:|Description:\s*Initializing game/i.test(t)),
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
    id: "mixin_init_config",
    type: "mixin",
    weight: 94,
    test: /MixinInitialisationError[\s\S]{0,4000}?(?:does not specify "minVersion"|token recognition error)/i,
    soft: true,
    onlyIfEmpty: true,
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
    test: /Unable to read a class file correctly|(?:Invalid class file[\s\S]{0,300}?java\.lang\.IllegalArgumentException|java\.lang\.IllegalArgumentException[\s\S]{0,300}?Invalid class file)[\s\S]{0,300}?org\.objectweb\.asm\.ClassReader\.<init>|org\.objectweb\.asm\.ClassReader\.<init>[\s\S]{0,120}?IllegalArgumentException/i,
    soft: true,
  },
  {
    id: "zip_end",
    type: "zip_corrupt",
    weight: 91,
    test: /zip END header not found|Error:\s*Invalid or corrupt jarfile/i,
    soft: false,
  },
  {
    id: "model_parse",
    type: "model_parse",
    weight: 89,
    // 崩溃报告是模组加载失败时，模型 JSON 只是 WARN
    test: (t) => /Model loader '[^']+' not found|ModelBlockDefinition\$MissingVariantException|Missing required field: "|Failed to load model [^\n]+\n(?:[^\n]*\n){0,2}[^\n]*(?:JsonParseException|JsonSyntaxException):[^\n]*(?:Invalid rotation|Missing axis|Missing required field)/i.test(t)
      && !/Mod loading failures have occurred|ModLoadingCrashException:\s*Mod loading has failed|Mod loading error has occurred|Missing or unsupported mandatory dependencies|Failure message:\s*Mod\s+[\w.-]+\s+(?:requires|only supports)/i.test(t)
      // Forge 1.12 里 “Exception loading model for variant ... skipping” 只是某个模型被跳过，游戏会继续跑
      && !(/Exception loading model for variant/i.test(t) && !/(?:---- Minecraft Crash Report ----|Caused by: [\w.]*(?:JsonParseException|JsonSyntaxException))/i.test(t))
      // Forge 模组初始化崩溃（LoaderExceptionModCrash）时，前面的模型/方块状态报错只是 WARN
      && !(/LoaderExceptionModCrash:\s*Caught exception from/i.test(t) && /severe problem during mod loading/i.test(t)),
    soft: true,
  },
  {
    // 显卡驱动版本过低：Sodium/Forge 直接拒绝启动，权重要高过 process_exit
    id: "gpu_driver_old",
    type: "gpu_driver_old",
    weight: 95,
    test: /The game failed to start because the currently installed [A-Za-z]+ Graphics Driver is not compatible/i,
    soft: false,
  },
  {
    id: "missing_class",
    type: "missing_class",
    weight: 87,
    // Forge 的 “Error loading companion plugin class ... The plugin may be out of date” 只跳过该 mixin config，
    // 游戏会继续跑，不能当成致命缺类；只有紧跟在 Caused by: 后面的 ClassNotFoundException 才是真崩点
    test: (t) => {
      const hits = Array.from(t.matchAll(/^(?:\s*at[^\n]*\n)?(?:Caused by: )?(?:java\.lang\.)?ClassNotFoundException: [\w.$]+/gm));
      return hits.some((m) => {
        const before = t.slice(Math.max(0, m.index - 1200), m.index);
        // Forge 只是跳过该 mixin config 的 companion plugin，不算启动失败
        if (/Error loading companion plugin class/i.test(before)) return false;
        // WARN 级的 “Error loading class: xxx (ClassNotFoundException: xxx)” 也是可跳过的噪声
        const lineStart = t.lastIndexOf("\n", m.index) + 1;
        const line = t.slice(lineStart, t.indexOf("\n", m.index) < 0 ? t.length : t.indexOf("\n", m.index));
        if (/Error loading class:/i.test(line) && !/Caused by:/i.test(line)) return false;
        // Forge EventSubclassTransformer 在异步线程给事件类找父类失败（Could not find parent ...）：
        // 只是运行时事件总线转换失败，游戏仍能继续启动，不算致命缺类
        if (/(?:Could not find parent\s+\S+\s+for class\s+\S+|An error occurred building event handler)/i.test(before)) return false;
        return true;
      });
    },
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
    // 模组自带的 ShaderProgram 在崩溃报告里编译失败：此时启动期 was loaded too early 只是 WARN
    id: "shader_compile",
    type: "shader",
    weight: 95,
    test: (t) => /Failed to compile shader:?\s*\d*/i.test(t)
      && (!/was loaded too early/i.test(t)
        || /(?:Description:\s*(?:Initializing game|Rendering overlay)|Crash Report)/i.test(t)),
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
    if (s.onlyIfEmpty && e.type) continue;
    if (s.weight <= current) continue;
    if ((benignJson || packMetadataBeforeCrash || explicitShaderLink) && (s.id === "json_parse" || s.id === "json_syntax_parse")) continue;
    if (explicitLinkageCrash && (s.id === "json_parse" || s.id === "json_syntax_parse")) continue;
    // 规则已经明确认定是 Forge 模组初始化崩溃，别再被次级信号（模型 JSON / Mixin WARN 等）顶掉
    if (e.type === "mod_init_crash" && s.type !== "mod_init_crash") continue;
    if (e.type === "forge_bootstrap_module" && s.type !== "forge_bootstrap_module") continue;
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
