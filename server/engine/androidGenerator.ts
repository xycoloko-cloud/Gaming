import { ZipArchive } from 'archiver';
import fs from 'node:fs';
import path from 'node:path';
import {
  getProjectDirs,
  resolveSafePath,
  sanitizeAndroidPackageId,
  sha256File,
} from '../storage.ts';
import type { OutputArtifact, PortingProject } from '../types.ts';
import { buildObbFileName } from './obbBuilder.ts';

function xmlEscape(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, "\\'");
}

function copyDirRecursive(src: string, dst: string): number {
  if (!fs.existsSync(src)) return 0;
  let copied = 0;
  fs.mkdirSync(dst, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const sPath = path.join(src, entry.name);
    const dPath = path.join(dst, entry.name);
    if (entry.isDirectory()) {
      copied += copyDirRecursive(sPath, dPath);
    } else if (entry.isFile()) {
      fs.copyFileSync(sPath, dPath);
      copied += 1;
    }
  }
  return copied;
}

export async function generateAndroidProject(project: PortingProject): Promise<{
  projectDir: string;
  filesCreated: number;
  zipArtifact: OutputArtifact;
}> {
  const dirs = getProjectDirs(project.id);
  const cfg = project.androidConfig;
  const packageId = sanitizeAndroidPackageId(cfg.packageId);
  const packagePath = packageId.replace(/\./g, '/');
  const obbFileName = buildObbFileName(cfg.versionCode, packageId);
  const appNameSafe = xmlEscape(cfg.appName || project.name || 'PortedApp');

  // Rebuild clean generated project folder (preserving final ZIP inside parent reports/output)
  const projectZipName = `${packageId.replace(/[^a-zA-Z0-9._-]/g, '_')}_v${cfg.versionName}_android_project.zip`;
  fs.rmSync(dirs.projectDir, { recursive: true, force: true });
  fs.mkdirSync(dirs.projectDir, { recursive: true });

  const writeFile = (rel: string, content: string) => {
    const full = resolveSafePath(dirs.projectDir, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content, 'utf8');
  };

  // Root Gradle config
  writeFile(
    'settings.gradle.kts',
    `pluginManagement {
    repositories {
        google()
        mavenCentral()
        gradlePluginPortal()
    }
}
dependencyResolutionManagement {
    repositoriesMode.set(RepositoriesMode.FAIL_ON_PROJECT_REPOS)
    repositories {
        google()
        mavenCentral()
    }
}
rootProject.name = "${appNameSafe.replace(/"/g, '')}"
include(":app")
`,
  );

  writeFile(
    'build.gradle.kts',
    `plugins {
    id("com.android.application") version "8.7.3" apply false
    ${cfg.language === 'kotlin' ? 'id("org.jetbrains.kotlin.android") version "2.0.21" apply false' : ''}
}
`,
  );

  writeFile(
    'gradle.properties',
    `org.gradle.jvmargs=-Xmx2048m -Dfile.encoding=UTF-8
android.useAndroidX=true
android.nonTransitiveRClass=true
kotlin.code.style=official
`,
  );

  writeFile(
    'gradle/wrapper/gradle-wrapper.properties',
    `distributionBase=GRADLE_USER_HOME
distributionPath=wrapper/dists
distributionUrl=https\\://services.gradle.org/distributions/gradle-8.9-bin.zip
zipStoreBase=GRADLE_USER_HOME
zipStorePath=wrapper/dists
`,
  );

  const abiFiltersList = (cfg.abis.length > 0 ? cfg.abis : ['arm64-v8a'])
    .map((a) => `"${a}"`)
    .join(', ');

  writeFile(
    'app/build.gradle.kts',
    `plugins {
    id("com.android.application")
    ${cfg.language === 'kotlin' ? 'id("org.jetbrains.kotlin.android")' : ''}
}

android {
    namespace = "${packageId}"
    compileSdk = ${cfg.compileSdk}

    defaultConfig {
        applicationId = "${packageId}"
        minSdk = ${cfg.minSdk}
        targetSdk = ${cfg.targetSdk}
        versionCode = ${Math.max(1, Math.floor(Number(cfg.versionCode) || 1))}
        versionName = "${cfg.versionName.replace(/"/g, '')}"

        ndk {
            abiFilters += listOf(${abiFiltersList})
        }
        ${
          cfg.enableNdk
            ? `
        externalNativeBuild {
            cmake {
                cppFlags += listOf("-std=c++17", "-O2")
            }
        }`
            : ''
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = ${cfg.enableProguard ? 'true' : 'false'}
            proguardFiles(
                getDefaultProguardFile("proguard-android-optimize.txt"),
                "proguard-rules.pro"
            )
        }
        debug {
            isMinifyEnabled = false
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    ${
      cfg.language === 'kotlin'
        ? `
    kotlinOptions {
        jvmTarget = "17"
    }`
        : ''
    }
    ${
      cfg.enableNdk
        ? `
    externalNativeBuild {
        cmake {
            path = file("src/main/cpp/CMakeLists.txt")
            version = "3.22.1"
        }
    }`
        : ''
    }
    buildFeatures {
        viewBinding = true
    }
}

dependencies {
    implementation("androidx.core:core-ktx:1.15.0")
    implementation("androidx.appcompat:appcompat:1.7.0")
    implementation("com.google.android.material:material:1.12.0")
    implementation("androidx.activity:activity-ktx:1.9.3")
    implementation("androidx.constraintlayout:constraintlayout:2.2.0")
}
`,
  );

  writeFile(
    'app/proguard-rules.pro',
    `# Generated by IPA2APK Studio
-keepattributes *Annotation*
-keep class ${packageId}.ObbAssetLoader { *; }
`,
  );

  // Permissions deduplicated
  const permSet = new Set<string>(cfg.permissions);
  if (cfg.enableObb) {
    permSet.add('android.permission.READ_EXTERNAL_STORAGE');
  }
  const permissionsXml = [...permSet]
    .map((p) => {
      if (p === 'android.permission.READ_EXTERNAL_STORAGE') {
        return `    <uses-permission android:name="${xmlEscape(p)}" android:maxSdkVersion="32" />`;
      }
      return `    <uses-permission android:name="${xmlEscape(p)}" />`;
    })
    .join('\n');

  writeFile(
    'app/src/main/AndroidManifest.xml',
    `<?xml version="1.0" encoding="utf-8"?>
<manifest xmlns:android="http://schemas.android.com/apk/res/android">

${permissionsXml}

    <application
        android:allowBackup="true"
        android:label="@string/app_name"
        android:icon="@mipmap/ic_launcher"
        android:supportsRtl="true"
        android:theme="@style/Theme.PortedApp">
        <activity
            android:name=".MainActivity"
            android:exported="true">
            <intent-filter>
                <action android:name="android.intent.action.MAIN" />
                <category android:name="android.intent.category.LAUNCHER" />
            </intent-filter>
        </activity>
    </application>
</manifest>
`,
  );

  // Copy migrated localized strings.xml from extraction if present
  let copiedResFiles = 0;
  const extractedResDir = path.join(dirs.extracted, 'android_res');
  if (fs.existsSync(extractedResDir)) {
    copiedResFiles += copyDirRecursive(
      extractedResDir,
      path.join(dirs.projectDir, 'app/src/main/res'),
    );
  }

  // Ensure baseline values/strings.xml exists with app_name
  const defaultStringsPath = path.join(dirs.projectDir, 'app/src/main/res/values/strings.xml');
  if (!fs.existsSync(defaultStringsPath)) {
    writeFile(
      'app/src/main/res/values/strings.xml',
      `<?xml version="1.0" encoding="utf-8"?>
<resources>
    <string name="app_name">${appNameSafe}</string>
</resources>
`,
    );
  } else {
    const existing = fs.readFileSync(defaultStringsPath, 'utf8');
    if (!existing.includes('name="app_name"')) {
      const updated = existing.replace(
        '<resources>',
        `<resources>\n    <string name="app_name">${appNameSafe}</string>`,
      );
      fs.writeFileSync(defaultStringsPath, updated, 'utf8');
    }
  }

  writeFile(
    'app/src/main/res/values/themes.xml',
    `<?xml version="1.0" encoding="utf-8"?>
<resources>
    <style name="Theme.PortedApp" parent="Theme.Material3.DayNight.NoActionBar" />
</resources>
`,
  );

  writeFile(
    'app/src/main/res/layout/activity_main.xml',
    `<?xml version="1.0" encoding="utf-8"?>
<LinearLayout xmlns:android="http://schemas.android.com/apk/res/android"
    android:layout_width="match_parent"
    android:layout_height="match_parent"
    android:orientation="vertical"
    android:padding="24dp"
    android:background="#0B0E14">

    <TextView
        android:id="@+id/titleView"
        android:layout_width="match_parent"
        android:layout_height="wrap_content"
        android:text="@string/app_name"
        android:textColor="#E6EBF5"
        android:textSize="22sp"
        android:textStyle="bold" />

    <TextView
        android:id="@+id/statusView"
        android:layout_width="match_parent"
        android:layout_height="wrap_content"
        android:layout_marginTop="12dp"
        android:textColor="#9AA5B8"
        android:textSize="14sp" />
</LinearLayout>
`,
  );

  // Copy icon asset into mipmap-xxxhdpi if an authorized PNG icon was found/extracted
  const iconDest = path.join(dirs.projectDir, 'app/src/main/res/mipmap-xxxhdpi/ic_launcher.png');
  fs.mkdirSync(path.dirname(iconDest), { recursive: true });
  let iconCopied = false;
  if (cfg.iconSourcePath) {
    try {
      const candidate = resolveSafePath(path.join(dirs.extracted, 'raw'), cfg.iconSourcePath);
      if (fs.existsSync(candidate)) {
        fs.copyFileSync(candidate, iconDest);
        iconCopied = true;
      }
    } catch {
      // ignore invalid icon path
    }
  }
  if (!iconCopied && project.analysis?.iconCandidates.length) {
    const rawIconRel = project.analysis.iconCandidates[0].replace(
      `${project.analysis.appBundleDir}/`,
      '',
    );
    try {
      const candidate = resolveSafePath(path.join(dirs.extracted, 'raw'), rawIconRel);
      if (fs.existsSync(candidate)) {
        fs.copyFileSync(candidate, iconDest);
        iconCopied = true;
      }
    } catch {
      // ignore
    }
  }
  if (!iconCopied) {
    // Fallback valid PNG icon so Android Gradle builds never fail on missing @mipmap/ic_launcher
    const fallbackIcon = path.resolve(process.cwd(), 'public/pwa-192x192.png');
    if (fs.existsSync(fallbackIcon)) {
      fs.copyFileSync(fallbackIcon, iconDest);
      iconCopied = true;
    }
  }

  // Copy non-OBB extracted resources into assets/ (configs, json, fonts, small images)
  let copiedAssetFiles = 0;
  const assetsDir = path.join(dirs.projectDir, 'app/src/main/assets');
  fs.mkdirSync(assetsDir, { recursive: true });
  if (project.extraction) {
    for (const item of project.extraction.items) {
      if (item.status !== 'extracted' && item.status !== 'converted') continue;
      if (item.outputPath.startsWith('android_res/')) continue;
      const srcPath = resolveSafePath(dirs.extracted, item.outputPath);
      if (!fs.existsSync(srcPath) || !fs.statSync(srcPath).isFile()) continue;
      // Avoid duplicating huge OBB payloads inside APK assets
      if (cfg.enableObb && cfg.obbIncludeCategories.includes(item.category)) continue;
      // Preserve converted extension (e.g. Info.plist -> Info.json) instead of keeping stale extension
      const assetRelPath = item.outputPath.startsWith('converted/')
        ? item.outputPath.slice('converted/'.length)
        : item.relativePath;
      const destPath = resolveSafePath(assetsDir, assetRelPath);
      fs.mkdirSync(path.dirname(destPath), { recursive: true });
      fs.copyFileSync(srcPath, destPath);
      copiedAssetFiles += 1;
    }
  }

  // Embed real migration manifest inside assets/
  writeFile(
    'app/src/main/assets/ipa2apk_migration_info.json',
    JSON.stringify(
      {
        generatedAt: new Date().toISOString(),
        sourceBundleId: project.analysis?.bundleId ?? null,
        sourceVersion: project.analysis?.version ?? null,
        androidPackageId: packageId,
        androidVersionCode: cfg.versionCode,
        obbEnabled: cfg.enableObb,
        obbFileName: cfg.enableObb ? obbFileName : null,
        ndkEnabled: cfg.enableNdk,
        hasImportedSourceCode: Boolean(project.sourcePackage),
      },
      null,
      2,
    ),
  );

  // Generate ObbAssetLoader and MainActivity in Kotlin or Java
  if (cfg.language === 'kotlin') {
    if (cfg.enableObb) {
      writeFile(
        `app/src/main/java/${packagePath}/ObbAssetLoader.kt`,
        `package ${packageId}

import android.content.Context
import java.io.File
import java.io.InputStream
import java.util.zip.ZipFile

/**
 * Reads expansion assets from ${obbFileName} stored in app-specific OBB directory.
 */
class ObbAssetLoader(private val context: Context) {
    private var zipFile: ZipFile? = null

    val expectedFileName: String = "${obbFileName}"

    fun getObbFile(): File {
        return File(context.obbDir, expectedFileName)
    }

    fun isAvailable(): Boolean {
        val file = getObbFile()
        return file.exists() && file.canRead()
    }

    fun open(): Boolean {
        val file = getObbFile()
        if (!file.exists()) return false
        zipFile?.close()
        zipFile = ZipFile(file, ZipFile.OPEN_READ)
        return true
    }

    fun listEntries(): List<String> {
        val zf = zipFile ?: if (open()) zipFile else null
        return zf?.entries()?.toList()?.map { it.name } ?: emptyList()
    }

    fun openEntry(relativePath: String): InputStream? {
        val zf = zipFile ?: if (open()) zipFile else null
        val entry = zf?.getEntry(relativePath) ?: return null
        return zf.getInputStream(entry)
    }

    fun close() {
        zipFile?.close()
        zipFile = null
    }
}
`,
      );
    }

    writeFile(
      `app/src/main/java/${packagePath}/MainActivity.kt`,
      `package ${packageId}

import android.os.Bundle
import android.widget.TextView
import androidx.appcompat.app.AppCompatActivity

/**
 * Porting host activity generated by IPA2APK Studio.
 * Replace this scaffold with your authorized Android application UI and engine loop.
 */
class MainActivity : AppCompatActivity() {
    ${cfg.enableObb ? 'private lateinit var obbLoader: ObbAssetLoader' : ''}
    ${cfg.enableNdk ? 'companion object { init { System.loadLibrary("native-lib") } }\n    private external fun engineStatus(): String' : ''}

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContentView(R.layout.activity_main)

        val statusView = findViewById<TextView>(R.id.statusView)
        val lines = mutableListOf<String>()
        lines.add("Package: ${packageId} (v${cfg.versionName})")
        ${
          cfg.enableObb
            ? `obbLoader = ObbAssetLoader(this)
        try {
            if (obbLoader.isAvailable()) {
                val count = obbLoader.listEntries().size
                lines.add("OBB ready: ${obbFileName} ($count entries)")
            } else {
                lines.add("OBB missing: copy ${obbFileName} to " + obbLoader.getObbFile().absolutePath)
            }
        } catch (e: Exception) {
            lines.add("OBB read error: " + (e.message ?: "unknown error"))
        }`
            : 'lines.add("OBB expansion disabled for this build.")'
        }
        ${cfg.enableNdk ? 'lines.add("NDK: " + engineStatus())' : ''}
        statusView.text = lines.joinToString("\\n")
    }

    override fun onDestroy() {
        ${cfg.enableObb ? 'obbLoader.close()' : ''}
        super.onDestroy()
    }
}
`,
    );
  } else {
    if (cfg.enableObb) {
      writeFile(
        `app/src/main/java/${packagePath}/ObbAssetLoader.java`,
        `package ${packageId};

import android.content.Context;
import java.io.File;
import java.io.IOException;
import java.io.InputStream;
import java.util.ArrayList;
import java.util.Enumeration;
import java.util.List;
import java.util.zip.ZipEntry;
import java.util.zip.ZipFile;

public class ObbAssetLoader {
    private final Context context;
    private ZipFile zipFile;
    public static final String EXPECTED_FILE = "${obbFileName}";

    public ObbAssetLoader(Context context) {
        this.context = context;
    }

    public File getObbFile() {
        return new File(context.getObbDir(), EXPECTED_FILE);
    }

    public boolean isAvailable() {
        File file = getObbFile();
        return file.exists() && file.canRead();
    }

    public boolean open() throws IOException {
        File file = getObbFile();
        if (!file.exists()) return false;
        close();
        zipFile = new ZipFile(file, ZipFile.OPEN_READ);
        return true;
    }

    public List<String> listEntries() throws IOException {
        if (zipFile == null && !open()) return new ArrayList<>();
        List<String> names = new ArrayList<>();
        Enumeration<? extends ZipEntry> entries = zipFile.entries();
        while (entries.hasMoreElements()) {
            names.add(entries.nextElement().getName());
        }
        return names;
    }

    public InputStream openEntry(String relativePath) throws IOException {
        if (zipFile == null && !open()) return null;
        ZipEntry entry = zipFile.getEntry(relativePath);
        return entry == null ? null : zipFile.getInputStream(entry);
    }

    public void close() {
        if (zipFile != null) {
            try { zipFile.close(); } catch (IOException ignored) {}
            zipFile = null;
        }
    }
}
`,
      );
    }

    writeFile(
      `app/src/main/java/${packagePath}/MainActivity.java`,
      `package ${packageId};

import android.os.Bundle;
import android.widget.TextView;
import androidx.appcompat.app.AppCompatActivity;

public class MainActivity extends AppCompatActivity {
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        setContentView(R.layout.activity_main);
        TextView statusView = findViewById(R.id.statusView);
        statusView.setText("Package: ${packageId} (v${cfg.versionName})");
    }
}
`,
    );
  }

  // Optional NDK CMake scaffold
  if (cfg.enableNdk) {
    writeFile(
      'app/src/main/cpp/CMakeLists.txt',
      `cmake_minimum_required(VERSION 3.22.1)
project("native-lib")

add_library(native-lib SHARED native-lib.cpp)

find_library(log-lib log)
target_link_libraries(native-lib \${log-lib})
`,
    );

    const jniMethodName = `Java_${packageId.replace(/_/g, '_1').replace(/\./g, '_')}_MainActivity_engineStatus`;
    writeFile(
      'app/src/main/cpp/native-lib.cpp',
      `#include <jni.h>
#include <string>

extern "C" JNIEXPORT jstring JNICALL
${jniMethodName}(JNIEnv* env, jobject /* this */) {
    std::string status = "Android NDK native bridge ready (${cfg.abis.join(', ')})";
    return env->NewStringUTF(status.c_str());
}
`,
    );
  }

  // Copy imported authorized source code package if present
  let copiedSourceFiles = 0;
  if (project.sourcePackage && fs.existsSync(dirs.source)) {
    copiedSourceFiles = copyDirRecursive(
      dirs.source,
      path.join(dirs.projectDir, 'imported_source'),
    );
  }

  // GitHub Actions workflow so users can compile a real APK in the cloud for free without a local PC
  writeFile(
    '.github/workflows/build-apk.yml',
    `name: Build Android APK

on:
  workflow_dispatch:
  push:
    branches: [main, master]

permissions:
  contents: read

jobs:
  build-apk:
    runs-on: ubuntu-latest
    steps:
      - name: Checkout project
        uses: actions/checkout@v4

      - name: Set up JDK 17
        uses: actions/setup-java@v4
        with:
          distribution: temurin
          java-version: '17'

      - name: Configure Android SDK (use preinstalled runner SDK)
        run: |
          SDK_DIR="\${ANDROID_HOME:-\${ANDROID_SDK_ROOT:-/usr/local/lib/android/sdk}}"
          echo "ANDROID_HOME=$SDK_DIR" >> "$GITHUB_ENV"
          echo "ANDROID_SDK_ROOT=$SDK_DIR" >> "$GITHUB_ENV"
          echo "sdk.dir=$SDK_DIR" > local.properties
          SDKMANAGER="$(find "$SDK_DIR/cmdline-tools" -type f -name sdkmanager 2>/dev/null | sort -V | tail -n 1 || true)"
          if [ -n "$SDKMANAGER" ]; then
            yes | "$SDKMANAGER" --sdk_root="$SDK_DIR" --licenses > /dev/null 2>&1 || true
            "$SDKMANAGER" --sdk_root="$SDK_DIR" "platforms;android-${cfg.compileSdk}" "build-tools;35.0.0"${cfg.enableNdk ? ' "cmake;3.22.1" "ndk;27.0.12077973"' : ''}
          fi

      - name: Set up Gradle 8.9
        uses: gradle/actions/setup-gradle@v4
        with:
          gradle-version: '8.9'

      - name: Build Debug APK
        run: gradle assembleDebug --no-daemon --stacktrace

      - name: Upload Compiled APK
        uses: actions/upload-artifact@v4
        with:
          name: ${packageId}-debug-apk
          path: app/build/outputs/apk/debug/*.apk
          if-no-files-found: error
`,
  );

  // Build README with honest instructions & local Gradle/SDK commands
  writeFile(
    'README_PORTING.md',
    `# ${cfg.appName} — Android Porting Project

Generated by IPA2APK Studio.

## Build Requirements
- JDK 17+
- Android SDK Platform ${cfg.compileSdk} & Build-Tools
- Gradle 8.9+ (or run \`gradle wrapper\` first)
${cfg.enableNdk ? '- Android NDK & CMake 3.22.1\n' : ''}
## Build Commands
\`\`\`bash
gradle assembleDebug
# Or for signed release:
# gradle assembleRelease
# zipalign -v -p 4 app/build/outputs/apk/release/app-release-unsigned.apk aligned.apk
# apksigner sign --ks my-release-key.jks --out ${packageId}.apk aligned.apk
\`\`\`

## OBB Expansion Deployment
${
  cfg.enableObb
    ? `Push \`${obbFileName}\` to the device:
\`\`\`bash
adb push ${obbFileName} /sdcard/Android/obb/${packageId}/${obbFileName}
\`\`\``
    : 'OBB expansion is disabled in this configuration.'
}

## Important Migration Notice
- This project migrates authorized resources, localizations, metadata, permissions, and Android build scaffolding.
- iOS Mach-O executables are **not** included because Darwin ARM64 binaries cannot run on Android.
- Imported source files copied to \`imported_source/\`: ${copiedSourceFiles}.
- Extracted resource files copied to \`app/src/main/assets/\`: ${copiedAssetFiles}.
- Localized/Android XML resources copied to \`app/src/main/res/\`: ${copiedResFiles}.
`,
  );

  // Zip complete Android project directory into IPA2APK_OUTPUT/PROJECT/<zip>
  const zipPath = resolveSafePath(dirs.projectDir, projectZipName);
  await new Promise<void>((resolve, reject) => {
    const out = fs.createWriteStream(zipPath);
    const archive = new ZipArchive({ zlib: { level: 6 } });
    out.on('close', () => resolve());
    out.on('error', reject);
    archive.on('error', reject);
    archive.pipe(out);
    archive.glob('**/*', {
      cwd: dirs.projectDir,
      ignore: [projectZipName],
      dot: true,
    });
    void archive.finalize();
  });

  const stat = fs.statSync(zipPath);
  const sha = await sha256File(zipPath);
  const zipArtifact: OutputArtifact = {
    id: `art_proj_${Date.now().toString(36)}`,
    folder: 'PROJECT',
    fileName: projectZipName,
    relativePath: `IPA2APK_OUTPUT/PROJECT/${projectZipName}`,
    sizeBytes: stat.size,
    sha256: sha,
    verified: stat.size > 0,
    createdAt: new Date().toISOString(),
    kind: 'android_project_zip',
  };

  return {
    projectDir: dirs.projectDir,
    filesCreated: 11 + copiedResFiles + copiedAssetFiles + copiedSourceFiles,
    zipArtifact,
  };
}
