import type {
  CompatLevel,
  CompatibilityReport,
  FrameworkFinding,
  MachOInspection,
  PermissionMapping,
  ResourceCategory,
} from '../types.ts';

interface FrameworkRule {
  match: string;
  category: FrameworkFinding['category'];
  level: CompatLevel;
  replacement: string;
  effort: FrameworkFinding['effort'];
  notes: string;
}

const FRAMEWORK_RULES: FrameworkRule[] = [
  {
    match: 'uikit',
    category: 'ui',
    level: 'migration_required',
    replacement: 'Jetpack Compose or Android View System (AppCompat / Material Components)',
    effort: 'high',
    notes: 'UIKit view controllers and Auto Layout must be rebuilt using Android UI toolkits.',
  },
  {
    match: 'swiftui',
    category: 'ui',
    level: 'unsupported',
    replacement: 'Jetpack Compose (manual declarative UI rewrite)',
    effort: 'high',
    notes: 'SwiftUI is Apple-proprietary with no direct Android runtime.',
  },
  {
    match: 'metal',
    category: 'graphics',
    level: 'unsupported',
    replacement: 'Vulkan or OpenGL ES 3.x (via NDK / Angle)',
    effort: 'high',
    notes: 'Metal shaders (.metallib) and command queues must be rewritten for Vulkan or GLSL/GLES.',
  },
  {
    match: 'scenekit',
    category: 'graphics',
    level: 'unsupported',
    replacement: 'Filament, Godot, Unity, or custom Vulkan/GLES engine',
    effort: 'high',
    notes: 'SceneKit is exclusive to Apple operating systems.',
  },
  {
    match: 'spritekit',
    category: 'graphics',
    level: 'unsupported',
    replacement: 'LibGDX, Godot, Unity, or custom Canvas/GLES renderer',
    effort: 'high',
    notes: 'SpriteKit scenes and physics require a cross-platform 2D engine rewrite.',
  },
  {
    match: 'arkit',
    category: 'graphics',
    level: 'unsupported',
    replacement: 'ARCore (Google AR SDK)',
    effort: 'high',
    notes: 'ARKit anchors and tracking require ARCore integration.',
  },
  {
    match: 'opengles',
    category: 'graphics',
    level: 'compatible',
    replacement: 'Android OpenGL ES 2.0 / 3.2 (EGL + NDK)',
    effort: 'low',
    notes: 'Shaders and draw logic are largely portable after EGL context adaptation.',
  },
  {
    match: 'coregraphics',
    category: 'graphics',
    level: 'migration_required',
    replacement: 'Android Canvas / Skia',
    effort: 'medium',
    notes: 'CGContext drawing calls map conceptually to Android Canvas or Skia.',
  },
  {
    match: 'quartzcore',
    category: 'graphics',
    level: 'migration_required',
    replacement: 'Android Animator / RenderNode / Compose animations',
    effort: 'medium',
    notes: 'Core Animation layers require Android animation APIs.',
  },
  {
    match: 'avfoundation',
    category: 'media',
    level: 'migration_required',
    replacement: 'AndroidX Media3 (ExoPlayer) / CameraX / AudioRecord',
    effort: 'medium',
    notes: 'Video/audio playback and camera pipelines require Media3 and CameraX.',
  },
  {
    match: 'audiotoolbox',
    category: 'audio',
    level: 'migration_required',
    replacement: 'Oboe / AAudio / OpenSL ES (NDK)',
    effort: 'medium',
    notes: 'Low-latency native audio can be rebuilt using Google Oboe.',
  },
  {
    match: 'coreaudio',
    category: 'audio',
    level: 'migration_required',
    replacement: 'Oboe / AAudio / Android AudioTrack',
    effort: 'medium',
    notes: 'Audio buffers and session routing must use Android audio APIs.',
  },
  {
    match: 'openal',
    category: 'audio',
    level: 'compatible',
    replacement: 'OpenAL-Soft (NDK) or Oboe',
    effort: 'low',
    notes: 'OpenAL-Soft compiles cleanly with Android NDK.',
  },
  {
    match: 'foundation',
    category: 'system',
    level: 'migration_required',
    replacement: 'Kotlin/Java stdlib or cross-platform C++',
    effort: 'medium',
    notes: 'NSString/NSDictionary/URLSession idioms require Kotlin/Java equivalents.',
  },
  {
    match: 'cfnetwork',
    category: 'networking',
    level: 'migration_required',
    replacement: 'OkHttp / Ktor / java.net.HttpURLConnection',
    effort: 'medium',
    notes: 'Replace CFNetwork streams and URL loading with OkHttp or Ktor.',
  },
  {
    match: 'coredata',
    category: 'storage',
    level: 'migration_required',
    replacement: 'AndroidX Room (SQLite)',
    effort: 'medium',
    notes: 'Managed object models map to Room entities and DAOs.',
  },
  {
    match: 'libsqlite3',
    category: 'storage',
    level: 'compatible',
    replacement: 'Android SQLiteDatabase / Room / bundled SQLite via NDK',
    effort: 'low',
    notes: 'Existing SQLite schema and queries are directly reusable.',
  },
  {
    match: 'corelocation',
    category: 'location',
    level: 'migration_required',
    replacement: 'Android LocationManager / Fused Location Provider',
    effort: 'medium',
    notes: 'Requires ACCESS_FINE_LOCATION / ACCESS_COARSE_LOCATION runtime permissions.',
  },
  {
    match: 'mapkit',
    category: 'location',
    level: 'migration_required',
    replacement: 'Google Maps SDK for Android or MapLibre',
    effort: 'medium',
    notes: 'Map overlays and annotations must be rebuilt for the target map SDK.',
  },
  {
    match: 'storekit',
    category: 'system',
    level: 'unsupported',
    replacement: 'Google Play Billing Library',
    effort: 'high',
    notes: 'In-app purchases and subscriptions require Play Billing backend validation.',
  },
  {
    match: 'gamekit',
    category: 'system',
    level: 'unsupported',
    replacement: 'Google Play Games Services',
    effort: 'high',
    notes: 'Achievements, leaderboards, and multiplayer differ from Game Center.',
  },
  {
    match: 'cloudkit',
    category: 'storage',
    level: 'unsupported',
    replacement: 'Firebase Firestore / custom REST cloud sync',
    effort: 'high',
    notes: 'iCloud private/public databases are exclusive to Apple accounts.',
  },
  {
    match: 'corehaptics',
    category: 'system',
    level: 'migration_required',
    replacement: 'Android Vibrator / VibrationEffect',
    effort: 'low',
    notes: 'Custom AHAP haptic patterns must be mapped to VibrationEffect waveforms.',
  },
  {
    match: 'security',
    category: 'security',
    level: 'migration_required',
    replacement: 'Android Keystore + EncryptedSharedPreferences',
    effort: 'medium',
    notes: 'iOS Keychain entries must migrate to Android Keystore-backed storage.',
  },
  {
    match: 'webkit',
    category: 'ui',
    level: 'migration_required',
    replacement: 'Android WebView (android.webkit.WebView)',
    effort: 'low',
    notes: 'WKWebView JS bridges require conversion to @JavascriptInterface.',
  },
  {
    match: 'usernotifications',
    category: 'system',
    level: 'migration_required',
    replacement: 'NotificationManagerCompat + Firebase Cloud Messaging',
    effort: 'medium',
    notes: 'Requires POST_NOTIFICATIONS runtime permission on Android 13+.',
  },
  {
    match: 'corebluetooth',
    category: 'system',
    level: 'migration_required',
    replacement: 'Android BluetoothGatt (BLUETOOTH_SCAN / BLUETOOTH_CONNECT)',
    effort: 'medium',
    notes: 'Android 12+ enforces granular runtime Bluetooth permissions.',
  },
  {
    match: 'photos',
    category: 'media',
    level: 'migration_required',
    replacement: 'Android Photo Picker / MediaStore',
    effort: 'low',
    notes: 'Use scoped storage / ActivityResultContracts.PickVisualMedia.',
  },
  {
    match: 'libswift',
    category: 'runtime',
    level: 'unsupported',
    replacement: 'Kotlin (or Swift-on-Android experimental toolchain for pure logic)',
    effort: 'high',
    notes: 'Swift runtime UI/Foundation bindings are not natively shipped on Android.',
  },
  {
    match: 'libobjc',
    category: 'runtime',
    level: 'unsupported',
    replacement: 'Kotlin / Java / JNI C++ bridge',
    effort: 'high',
    notes: 'Objective-C runtime (objc_msgSend) is Apple-platform specific.',
  },
  {
    match: 'libc++',
    category: 'runtime',
    level: 'compatible',
    replacement: 'Android NDK libc++_shared',
    effort: 'low',
    notes: 'Standard C++ libraries can be recompiled directly with Android NDK.',
  },
  {
    match: 'libz',
    category: 'system',
    level: 'compatible',
    replacement: 'Android NDK libz / java.util.zip',
    effort: 'none',
    notes: 'zlib is available natively on Android.',
  },
  {
    match: 'libsystem',
    category: 'system',
    level: 'migration_required',
    replacement: 'Android Bionic libc (POSIX subset)',
    effort: 'low',
    notes: 'Standard POSIX calls exist in Bionic; Darwin-specific syscalls do not.',
  },
  {
    match: 'libcurl',
    category: 'networking',
    level: 'compatible',
    replacement: 'Cross-compile libcurl via NDK or use OkHttp',
    effort: 'low',
    notes: 'Portable C networking library.',
  },
];

const PERMISSION_MAP: {
  iosKey: string;
  androidPermissions: string[];
  runtimeRequired: boolean;
  notes: string;
}[] = [
  {
    iosKey: 'NSCameraUsageDescription',
    androidPermissions: ['android.permission.CAMERA'],
    runtimeRequired: true,
    notes: 'Request at runtime before starting CameraX or camera preview.',
  },
  {
    iosKey: 'NSMicrophoneUsageDescription',
    androidPermissions: ['android.permission.RECORD_AUDIO'],
    runtimeRequired: true,
    notes: 'Request at runtime prior to AudioRecord / MediaRecorder capture.',
  },
  {
    iosKey: 'NSLocationWhenInUseUsageDescription',
    androidPermissions: [
      'android.permission.ACCESS_COARSE_LOCATION',
      'android.permission.ACCESS_FINE_LOCATION',
    ],
    runtimeRequired: true,
    notes: 'Runtime location dialog required on Android 6.0+ (API 23+).',
  },
  {
    iosKey: 'NSLocationAlwaysAndWhenInUseUsageDescription',
    androidPermissions: [
      'android.permission.ACCESS_FINE_LOCATION',
      'android.permission.ACCESS_BACKGROUND_LOCATION',
    ],
    runtimeRequired: true,
    notes: 'Background location requires separate disclosure and Play Store review.',
  },
  {
    iosKey: 'NSPhotoLibraryUsageDescription',
    androidPermissions: ['android.permission.READ_MEDIA_IMAGES', 'android.permission.READ_MEDIA_VIDEO'],
    runtimeRequired: true,
    notes: 'Prefer Android Photo Picker on Android 13+ when full library access is unnecessary.',
  },
  {
    iosKey: 'NSContactsUsageDescription',
    androidPermissions: ['android.permission.READ_CONTACTS'],
    runtimeRequired: true,
    notes: 'Requires runtime confirmation on API 23+.',
  },
  {
    iosKey: 'NSBluetoothAlwaysUsageDescription',
    androidPermissions: ['android.permission.BLUETOOTH_SCAN', 'android.permission.BLUETOOTH_CONNECT'],
    runtimeRequired: true,
    notes: 'Granular Bluetooth runtime permissions enforced on Android 12+ (API 31+).',
  },
  {
    iosKey: 'NSFaceIDUsageDescription',
    androidPermissions: ['android.permission.USE_BIOMETRIC'],
    runtimeRequired: false,
    notes: 'Map Face ID flows to AndroidX BiometricPrompt.',
  },
  {
    iosKey: 'NSCalendarsUsageDescription',
    androidPermissions: ['android.permission.READ_CALENDAR', 'android.permission.WRITE_CALENDAR'],
    runtimeRequired: true,
    notes: 'Requires runtime calendar access approval.',
  },
  {
    iosKey: 'NSMotionUsageDescription',
    androidPermissions: ['android.permission.ACTIVITY_RECOGNITION'],
    runtimeRequired: true,
    notes: 'Map CoreMotion activity queries to SensorManager / Activity Recognition API.',
  },
  {
    iosKey: 'NSLocalNetworkUsageDescription',
    androidPermissions: ['android.permission.INTERNET', 'android.permission.ACCESS_NETWORK_STATE'],
    runtimeRequired: false,
    notes: 'Local network discovery works with INTERNET/CHANGE_WIFI_MULTICAST_STATE.',
  },
];

export function analyzeCompatibility(input: {
  rawInfoPlist: Record<string, unknown>;
  mainExecutable: MachOInspection | null;
  embeddedBinaries: MachOInspection[];
  resourceCounts: Record<ResourceCategory, { count: number; bytes: number }>;
  hasSourceCode: boolean;
}): CompatibilityReport {
  const { rawInfoPlist, mainExecutable, embeddedBinaries, resourceCounts, hasSourceCode } = input;

  const seenFrameworks = new Set<string>();
  const frameworks: FrameworkFinding[] = [];

  const allBinaries = [mainExecutable, ...embeddedBinaries].filter((b): b is MachOInspection => Boolean(b));
  let drmEncrypted = false;

  for (const bin of allBinaries) {
    for (const slice of bin.slices) {
      if (slice.encrypted) drmEncrypted = true;
      for (const dylib of slice.loadDylibs) {
        const key = (dylib.frameworkName ?? dylib.name).toLowerCase();
        if (seenFrameworks.has(key)) continue;
        seenFrameworks.add(key);

        const matchedRule = FRAMEWORK_RULES.find((r) => dylib.name.toLowerCase().includes(r.match));
        if (matchedRule) {
          frameworks.push({
            name: dylib.frameworkName ?? dylib.name,
            source: dylib.name,
            category: matchedRule.category,
            level: matchedRule.level,
            androidReplacement: matchedRule.replacement,
            effort: matchedRule.effort,
            notes: matchedRule.notes,
          });
        } else if (!dylib.isSystem) {
          frameworks.push({
            name: dylib.frameworkName ?? dylib.name,
            source: dylib.name,
            category: 'third_party',
            level: 'missing_dependency',
            androidReplacement: 'Locate matching Android AAR/Maven dependency or rebuild library from source via NDK',
            effort: 'high',
            notes: 'Embedded third-party binary framework cannot be linked directly into an Android APK.',
          });
        } else {
          frameworks.push({
            name: dylib.frameworkName ?? dylib.name,
            source: dylib.name,
            category: 'system',
            level: 'migration_required',
            androidReplacement: 'Review Android SDK equivalent or remove unused iOS linkage',
            effort: 'medium',
            notes: 'Apple system library without an automated drop-in mapping rule.',
          });
        }
      }
    }
  }

  // Detect iOS-only shader/UI files in resources
  if ((resourceCounts.shader?.count ?? 0) > 0 && !seenFrameworks.has('metal')) {
    frameworks.push({
      name: 'Metal / Shader Assets',
      source: 'Bundle resources (.metallib / .metal)',
      category: 'graphics',
      level: 'unsupported',
      androidReplacement: 'Translate shaders to GLSL (OpenGL ES) or SPIR-V (Vulkan)',
      effort: 'high',
      notes: `${resourceCounts.shader.count} shader asset(s) detected in the archive.`,
    });
  }

  const permissions: PermissionMapping[] = [];
  for (const mapping of PERMISSION_MAP) {
    const val = rawInfoPlist[mapping.iosKey];
    if (typeof val === 'string' && val.trim().length > 0) {
      permissions.push({
        iosKey: mapping.iosKey,
        iosDescription: val.trim(),
        androidPermissions: mapping.androidPermissions,
        runtimeRequired: mapping.runtimeRequired,
        notes: mapping.notes,
      });
    }
  }

  const summaryCounts = {
    compatible: 0,
    migration_required: 0,
    unsupported: 0,
    missing_dependency: 0,
  };
  for (const fw of frameworks) {
    summaryCounts[fw.level] += 1;
  }

  const hasGraphics = frameworks.some((f) => f.category === 'graphics');
  const hasUnsupportedGraphics = frameworks.some(
    (f) => f.category === 'graphics' && f.level === 'unsupported',
  );
  const hasAudio = frameworks.some((f) => f.category === 'audio' || f.category === 'media');
  const hasNetworking = frameworks.some((f) => f.category === 'networking');
  const hasStorage = frameworks.some((f) => f.category === 'storage');

  const domainBreakdown: CompatibilityReport['domainBreakdown'] = [
    {
      domain: 'Native Executable & ABI',
      level: 'unsupported',
      detail: mainExecutable?.isMachO
        ? `Mach-O (${mainExecutable.architectures.join(', ')}) cannot run natively on Android ELF64/Bionic runtime.`
        : 'No valid Mach-O executable found for ABI assessment.',
    },
    {
      domain: 'Graphics Pipeline',
      level: hasUnsupportedGraphics ? 'unsupported' : hasGraphics ? 'migration_required' : 'compatible',
      detail: hasUnsupportedGraphics
        ? 'Apple-proprietary graphics APIs (e.g. Metal/SpriteKit/SceneKit) require Vulkan or GLES rewrite.'
        : hasGraphics
          ? 'Graphics APIs detected; EGL/Canvas adaptation needed.'
          : 'No proprietary 3D/GPU framework linkage detected.',
    },
    {
      domain: 'Audio & Media',
      level: hasAudio ? 'migration_required' : 'compatible',
      detail: hasAudio
        ? 'Map AVFoundation/CoreAudio calls to Media3 (ExoPlayer) and Oboe/AAudio.'
        : 'Audio assets (if present) can be migrated directly or transcoded with FFmpeg.',
    },
    {
      domain: 'File System & Storage',
      level: hasStorage ? 'migration_required' : 'compatible',
      detail: hasStorage
        ? 'Database/CoreData storage detected; SQLite schemas are reusable via AndroidX Room.'
        : 'Standard sandbox paths map to Context.getFilesDir(), getCacheDir(), and getObbDir().',
    },
    {
      domain: 'Networking',
      level: hasNetworking ? 'migration_required' : 'compatible',
      detail: hasNetworking
        ? 'Replace CFNetwork/URLSession calls with OkHttp/Ktor and declare INTERNET permission.'
        : 'No low-level Darwin networking dependency detected.',
    },
    {
      domain: 'Application Lifecycle',
      level: hasSourceCode ? 'migration_required' : 'unsupported',
      detail:
        'UIApplicationDelegate / UIScene lifecycle differs from Android Activity, Fragment, and Process lifecycle.',
    },
  ];

  // Transparent, deterministic compatibility score derived directly from real findings
  const totalReusableFiles =
    (resourceCounts.image?.count ?? 0) +
    (resourceCounts.audio?.count ?? 0) +
    (resourceCounts.video?.count ?? 0) +
    (resourceCounts.config?.count ?? 0) +
    (resourceCounts.localization?.count ?? 0) +
    (resourceCounts.font?.count ?? 0) +
    (resourceCounts.database?.count ?? 0);
  const totalFiles = Object.values(resourceCounts).reduce((acc, r) => acc + r.count, 0) || 1;
  const assetPortabilityRatio = Math.min(1, totalReusableFiles / totalFiles);

  let score = 20; // baseline project/manifest scaffolding
  score += Math.round(assetPortabilityRatio * 30); // up to +30 for portable assets
  if (hasSourceCode) score += 25; // source code available for real rebuild
  if (frameworks.length > 0) {
    const fwWeight =
      (summaryCounts.compatible * 1.0 +
        summaryCounts.migration_required * 0.45 +
        summaryCounts.missing_dependency * 0.15 +
        summaryCounts.unsupported * 0.0) /
      frameworks.length;
    score += Math.round(fwWeight * 25);
  } else {
    score += 15;
  }
  if (drmEncrypted) score = Math.min(score, 18);
  score = Math.max(0, Math.min(100, score));

  const blockers: string[] = [];
  if (drmEncrypted) {
    blockers.push(
      'FairPlay DRM encryption detected (cryptid != 0). Encrypted binaries cannot be inspected or decrypted by IPA2APK Studio.',
    );
  }
  if (mainExecutable?.isMachO && !hasSourceCode) {
    blockers.push(
      'Original application source code has not been imported. Only resources, localizations, metadata, and an Android project scaffold can be generated from the IPA alone.',
    );
  }
  for (const fw of frameworks.filter((f) => f.level === 'unsupported' || f.level === 'missing_dependency')) {
    blockers.push(`${fw.name}: ${fw.notes}`);
  }

  const recommendations: string[] = [];
  if (!hasSourceCode) {
    recommendations.push(
      'Import authorized Kotlin, Java, or cross-platform C/C++ source code (.zip) to enable native Android APK rebuilding.',
    );
  }
  if ((resourceCounts.localization?.count ?? 0) > 0) {
    recommendations.push(
      `Run Resource Extractor to convert ${resourceCounts.localization.count} Apple .strings file(s) into Android values-*/strings.xml.`,
    );
  }
  if (totalReusableFiles > 0) {
    recommendations.push(
      'Package large game/media assets into an Android OBB expansion archive and wire ObbAssetLoader.kt in the generated Gradle project.',
    );
  }
  if (frameworks.some((f) => f.name.toLowerCase().includes('metal'))) {
    recommendations.push(
      'Port Metal shaders and rendering pipelines to Vulkan or OpenGL ES 3.x before compiling native game modules.',
    );
  }
  if (permissions.length > 0) {
    recommendations.push(
      `Review ${permissions.length} mapped iOS privacy key(s) and implement Android runtime permission requests for API 23+.`,
    );
  }

  const executableVerdict = drmEncrypted
    ? 'FairPlay-encrypted Mach-O binary — processing restricted.'
    : mainExecutable?.isMachO
      ? `Mach-O ${mainExecutable.architectures.join(' / ')} binary requires full source rebuild for Android ELF64.`
      : 'No Mach-O main executable detected in Payload bundle.';

  return {
    generatedAt: new Date().toISOString(),
    score,
    scoreMethodology:
      'Computed from real asset portability ratio (30%), source-code availability (25%), framework compatibility weight (25%), and manifest scaffolding baseline (20%). Capped at 18 if FairPlay encryption is detected.',
    executableVerdict,
    drmEncrypted,
    hasSourceCode,
    summaryCounts,
    domainBreakdown,
    frameworks,
    permissions,
    blockers,
    recommendations,
  };
}
