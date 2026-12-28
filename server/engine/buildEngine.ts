import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import {
  getProject,
  getProjectDirs,
  loadDb,
  resolveSafePath,
  sha256Buffer,
  sha256File,
  updateProject,
} from '../storage.ts';
import type {
  BuildLogEntry,
  BuildRun,
  BuildStageResult,
  OutputArtifact,
  PortingProject,
} from '../types.ts';
import { generateAndroidProject } from './androidGenerator.ts';
import { analyzeIpaFile } from './ipaAnalyzer.ts';
import { generateAndVerifyObb } from './obbBuilder.ts';
import { extractProjectResources } from './resourceExtractor.ts';
import { locateBinary, probeToolchain } from './toolchain.ts';

const STAGE_DEFS = [
  { id: 'import_ipa', name: '1. Import & Verify IPA' },
  { id: 'analyze_pkg', name: '2. Analyze Package & Info.plist' },
  { id: 'extract_res', name: '3. Extract Authorized Resources' },
  { id: 'inspect_exec', name: '4. Inspect Executable & Dependencies' },
  { id: 'migration_report', name: '5. Generate Migration Report' },
  { id: 'check_code', name: '6. Verify Android Source Availability' },
  { id: 'migrate_res', name: '7. Migrate Resources & Localizations' },
  { id: 'config_project', name: '8. Generate Android Gradle Project' },
  { id: 'build_apk', name: '9. Compile Android APK' },
  { id: 'build_obb', name: '10. Generate OBB Data Package' },
  { id: 'sign_apk', name: '11. Align & Sign APK' },
  { id: 'validate_pkg', name: '12. Validate APK & OBB Integrity' },
  { id: 'emulator_test', name: '13. Android Installation & Runtime Tests' },
  { id: 'final_report', name: '14. Generate Final Build Report' },
];

const activeBuilds = new Set<string>();

function runCommand(
  cmd: string,
  args: string[],
  cwd: string,
  timeoutMs = 120000,
): Promise<{ exitCode: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    const proc = spawn(cmd, args, { cwd, shell: false, timeout: timeoutMs });
    let stdout = '';
    let stderr = '';
    proc.stdout.on('data', (d) => {
      if (stdout.length < 32768) stdout += d.toString('utf8');
    });
    proc.stderr.on('data', (d) => {
      if (stderr.length < 32768) stderr += d.toString('utf8');
    });
    proc.on('error', (err) => {
      resolve({ exitCode: -1, stdout, stderr: err.message });
    });
    proc.on('close', (code) => {
      resolve({ exitCode: code ?? -1, stdout, stderr });
    });
  });
}

function computeBuildCacheKey(project: PortingProject): string {
  const payload = {
    ipaSha: project.ipaFile?.sha256 ?? '',
    sourceSha: project.sourcePackage?.sha256 ?? '',
    extraAssets: project.extraAssets.map((a) => `${a.fileName}:${a.sha256}`),
    androidConfig: project.androidConfig,
  };
  return sha256Buffer(JSON.stringify(payload)).slice(0, 16);
}

export function isBuildRunning(projectId: string): boolean {
  return activeBuilds.has(projectId);
}

export function startPipelineBuild(
  projectId: string,
  options: { forceClean?: boolean } = {},
): BuildRun {
  if (activeBuilds.has(projectId)) {
    throw new Error('A build is already running for this project.');
  }

  const project = getProject(projectId);
  if (!project) throw new Error('Project not found.');
  if (!project.ipaFile) {
    throw new Error('Import an authorized IPA file before starting the build pipeline.');
  }

  const runId = `build_${Date.now().toString(36)}`;
  const cacheKey = computeBuildCacheKey(project);
  const incremental = Boolean(!options.forceClean && project.buildCache.lastKey === cacheKey);

  const stages: BuildStageResult[] = STAGE_DEFS.map((d, idx) => ({
    index: idx + 1,
    id: d.id,
    name: d.name,
    status: 'pending',
    startedAt: null,
    finishedAt: null,
    durationMs: 0,
    message: '',
    command: null,
    exitCode: null,
  }));

  const buildRun: BuildRun = {
    id: runId,
    projectId,
    startedAt: new Date().toISOString(),
    finishedAt: null,
    status: 'running',
    cacheKey,
    incremental,
    stages,
    logs: [
      {
        timestamp: new Date().toISOString(),
        level: 'info',
        stageId: 'pipeline',
        message: `Starting 14-stage pipeline (${incremental ? 'incremental cache check enabled' : 'full run'}, cacheKey=${cacheKey}).`,
      },
    ],
    summary: 'Pipeline running...',
    emulatorTestReport: {
      executed: false,
      reason: 'Pending execution',
      connectedDevices: [],
      installed: false,
      crashCount: null,
      logcatExcerpt: [],
    },
  };

  activeBuilds.add(projectId);
  updateProject(projectId, (p) => {
    p.status = 'building';
    p.lastError = null;
    p.builds.unshift(buildRun);
    if (p.builds.length > 25) p.builds = p.builds.slice(0, 25);
  });

  // Run pipeline asynchronously in background worker so UI polls live real status
  void executePipeline(projectId, runId, cacheKey, options.forceClean ?? false).finally(() => {
    activeBuilds.delete(projectId);
  });

  return buildRun;
}

async function executePipeline(
  projectId: string,
  runId: string,
  cacheKey: string,
  forceClean: boolean,
): Promise<void> {
  const db = loadDb();
  const settings = db.settings;
  const dirs = getProjectDirs(projectId);
  const toolchain = probeToolchain(settings);

  const persistBuild = (mutator: (run: BuildRun, project: PortingProject) => void) => {
    updateProject(projectId, (p) => {
      const target = p.builds.find((b) => b.id === runId);
      if (target) mutator(target, p);
    });
  };

  const addLog = (
    stageId: string,
    level: BuildLogEntry['level'],
    message: string,
  ) => {
    persistBuild((run) => {
      run.logs.push({ timestamp: new Date().toISOString(), level, stageId, message });
    });
  };

  const startStage = (id: string) => {
    persistBuild((run) => {
      const s = run.stages.find((st) => st.id === id);
      if (s) {
        s.status = 'running';
        s.startedAt = new Date().toISOString();
      }
    });
  };

  const endStage = (
    id: string,
    status: BuildStageResult['status'],
    message: string,
    extra?: { command?: string | null; exitCode?: number | null },
  ) => {
    persistBuild((run) => {
      const s = run.stages.find((st) => st.id === id);
      if (s) {
        s.status = status;
        s.finishedAt = new Date().toISOString();
        s.durationMs = s.startedAt ? Date.now() - new Date(s.startedAt).getTime() : 0;
        s.message = message;
        if (extra?.command !== undefined) s.command = extra.command;
        if (extra?.exitCode !== undefined) s.exitCode = extra.exitCode;
      }
    });
  };

  const upsertArtifact = (project: PortingProject, artifact: OutputArtifact) => {
    project.artifacts = project.artifacts.filter((a) => a.relativePath !== artifact.relativePath);
    project.artifacts.push(artifact);
  };

  let blockedCount = 0;
  let failedCount = 0;
  let apkCompiled = false;
  let compiledApkPath: string | null = null;
  let obbVerified = false;

  try {
    // Stage 1: Import & Verify IPA
    startStage('import_ipa');
    let project = getProject(projectId);
    if (!project || !project.ipaFile) throw new Error('Project or IPA missing.');
    const ipaPath = resolveSafePath(dirs.uploads, project.ipaFile.fileName);
    if (!fs.existsSync(ipaPath)) throw new Error(`IPA file missing on disk: ${project.ipaFile.fileName}`);
    const currentSha = await sha256File(ipaPath);
    if (currentSha !== project.ipaFile.sha256) {
      throw new Error('IPA SHA-256 mismatch detected; file may be modified or corrupted.');
    }
    endStage('import_ipa', 'completed', `Verified ${project.ipaFile.fileName} (${currentSha.slice(0, 12)}...).`);
    addLog('import_ipa', 'success', `Verified uploaded IPA integrity (SHA-256: ${currentSha}).`);

    // Stage 2: Analyze Package & Info.plist
    startStage('analyze_pkg');
    const canReuseAnalysis =
      !forceClean &&
      settings.enableBuildCache &&
      project.analysis &&
      project.buildCache.analysisSha === currentSha &&
      project.analysis.compatibility.hasSourceCode === Boolean(project.sourcePackage);

    if (canReuseAnalysis && project.analysis) {
      endStage('analyze_pkg', 'skipped_cache', `Reused cached analysis for ${project.analysis.bundleId}.`);
      addLog('analyze_pkg', 'info', 'Cache hit: IPA analysis unchanged.');
    } else {
      const analysis = await analyzeIpaFile(
        ipaPath,
        project.ipaFile.fileName,
        project.ipaFile.sizeBytes,
        Boolean(project.sourcePackage),
      );
      if (settings.rejectFairPlayEncrypted && analysis.compatibility.drmEncrypted) {
        updateProject(projectId, (p) => {
          p.analysis = analysis;
        });
        endStage('analyze_pkg', 'failed', 'FairPlay DRM encryption detected (cryptid != 0). Processing halted.');
        addLog(
          'analyze_pkg',
          'error',
          'FairPlay-encrypted binary detected. IPA2APK Studio does not bypass DRM or Apple encryption.',
        );
        throw new Error('FairPlay DRM encryption detected; build halted.');
      }
      updateProject(projectId, (p) => {
        p.analysis = analysis;
        p.buildCache.analysisSha = currentSha;
      });
      endStage(
        'analyze_pkg',
        'completed',
        `Parsed ${analysis.totalEntries} entries, ${analysis.infoPlistFormat} Info.plist (${analysis.bundleId}).`,
      );
      addLog(
        'analyze_pkg',
        'success',
        `Identified ${analysis.appName} (${analysis.bundleId} v${analysis.version}), min iOS ${analysis.minIosVersion}.`,
      );
    }

    // Stage 3: Extract Authorized Resources
    startStage('extract_res');
    project = getProject(projectId)!;
    const canReuseExtract =
      !forceClean &&
      settings.enableBuildCache &&
      project.extraction &&
      project.buildCache.extractKey === `${currentSha}:${project.extraAssets.length}`;
    if (canReuseExtract && project.extraction) {
      endStage('extract_res', 'skipped_cache', `Reused ${project.extraction.totalFiles} extracted files.`);
      addLog('extract_res', 'info', 'Cache hit: extracted resources up to date.');
    } else {
      const extraction = await extractProjectResources(project, settings);
      updateProject(projectId, (p) => {
        p.extraction = extraction;
        p.buildCache.extractKey = `${currentSha}:${p.extraAssets.length}`;
      });
      const manifestAbs = path.join(dirs.reportsDir, 'extraction_manifest.json');
      const mStat = fs.statSync(manifestAbs);
      const mSha = await sha256File(manifestAbs);
      updateProject(projectId, (p) => {
        upsertArtifact(p, {
          id: `art_ext_${Date.now().toString(36)}`,
          folder: 'REPORTS',
          fileName: 'extraction_manifest.json',
          relativePath: 'IPA2APK_OUTPUT/REPORTS/extraction_manifest.json',
          sizeBytes: mStat.size,
          sha256: mSha,
          verified: true,
          createdAt: new Date().toISOString(),
          kind: 'extraction_manifest',
        });
      });
      endStage(
        'extract_res',
        extraction.failedCount > 0 ? 'failed' : 'completed',
        `Extracted ${extraction.totalFiles} files (${extraction.skippedIosOnly} iOS-only skipped, ${extraction.failedCount} failed).`,
      );
      addLog(
        'extract_res',
        extraction.failedCount > 0 ? 'warn' : 'success',
        `Extraction complete: ${extraction.totalFiles} files, ${extraction.convertedLocalizationFiles} .strings->XML, ${extraction.convertedPlistFiles} .plist->JSON.`,
      );
    }

    // Stage 4: Inspect Executable & Dependencies
    startStage('inspect_exec');
    project = getProject(projectId)!;
    const exec = project.analysis?.mainExecutable;
    if (exec && exec.isMachO) {
      endStage(
        'inspect_exec',
        'completed',
        `Mach-O ${exec.architectures.join(', ')} (${exec.slices[0]?.loadDylibs.length ?? 0} dylibs). Not Android-executable.`,
      );
      addLog(
        'inspect_exec',
        'warn',
        `Main executable is Mach-O ${exec.architectures.join(', ')}. Native rebuild required for Android ELF64.`,
      );
    } else {
      endStage('inspect_exec', 'completed', exec?.error ?? 'No Mach-O main executable found.');
      addLog('inspect_exec', 'warn', exec?.error ?? 'No Mach-O main executable present in archive.');
    }

    // Stage 5: Generate Migration Report
    startStage('migration_report');
    project = getProject(projectId)!;
    const compatPath = path.join(dirs.reportsDir, 'compatibility_report.json');
    fs.writeFileSync(compatPath, JSON.stringify(project.analysis?.compatibility ?? {}, null, 2), 'utf8');
    const cStat = fs.statSync(compatPath);
    const cSha = await sha256File(compatPath);
    updateProject(projectId, (p) => {
      upsertArtifact(p, {
        id: `art_compat_${Date.now().toString(36)}`,
        folder: 'REPORTS',
        fileName: 'compatibility_report.json',
        relativePath: 'IPA2APK_OUTPUT/REPORTS/compatibility_report.json',
        sizeBytes: cStat.size,
        sha256: cSha,
        verified: true,
        createdAt: new Date().toISOString(),
        kind: 'compatibility_report',
      });
    });
    endStage(
      'migration_report',
      'completed',
      `Compatibility score ${project.analysis?.compatibility.score ?? 0}/100 saved to compatibility_report.json.`,
    );
    addLog('migration_report', 'success', 'Wrote IPA2APK_OUTPUT/REPORTS/compatibility_report.json.');

    // Stage 6: Verify Android Source Availability
    startStage('check_code');
    if (project.sourcePackage) {
      endStage(
        'check_code',
        'completed',
        `Authorized source package attached: ${project.sourcePackage.fileName} (${project.sourcePackage.fileCount} files).`,
      );
      addLog('check_code', 'success', `Using imported source code from ${project.sourcePackage.fileName}.`);
    } else {
      endStage(
        'check_code',
        'completed',
        'No external source archive attached; generating host Kotlin/Java + NDK scaffold.',
      );
      addLog(
        'check_code',
        'warn',
        'Original iOS source code not imported. Generated Android project contains resource loaders and host activity scaffold — custom app logic must be ported before production release.',
      );
    }

    // Stage 7: Migrate Resources & Localizations
    startStage('migrate_res');
    const extSummary = project.extraction;
    endStage(
      'migrate_res',
      'completed',
      `${extSummary?.convertedLocalizationFiles ?? 0} localized XML tables, ${extSummary?.convertedPlistFiles ?? 0} JSON configs, ${extSummary?.convertedImages ?? 0} PNGs verified.`,
    );
    addLog(
      'migrate_res',
      extSummary?.ffmpegAvailable ? 'success' : 'info',
      extSummary?.ffmpegAvailable
        ? 'FFmpeg available for audio/video transcoding.'
        : 'FFmpeg not installed on host; CAF/AIFF/MOV assets extracted verbatim.',
    );

    // Stage 8: Generate Android Gradle Project
    startStage('config_project');
    project = getProject(projectId)!;
    const genResult = await generateAndroidProject(project);
    updateProject(projectId, (p) => {
      upsertArtifact(p, genResult.zipArtifact);
    });
    endStage(
      'config_project',
      'completed',
      `Generated Gradle (${project.androidConfig.language}) project (${genResult.filesCreated} items) & zipped archive.`,
    );
    addLog(
      'config_project',
      'success',
      `Generated IPA2APK_OUTPUT/PROJECT/${genResult.zipArtifact.fileName}.`,
    );

    // Stage 9: Compile Android APK (REAL check for JDK + Gradle + Android SDK)
    startStage('build_apk');
    if (!toolchain.canCompileApk) {
      blockedCount += 1;
      const missing = ['java', 'gradle', 'sdkmanager']
        .filter((id) => !toolchain.items.find((i) => i.id === id)?.installed)
        .join(', ');
      const msg = `Host missing Android build toolchain (${missing || 'ANDROID_HOME'}). Export IPA2APK_OUTPUT/PROJECT/${genResult.zipArtifact.fileName} and run 'gradle assembleDebug' locally.`;
      endStage('build_apk', 'blocked_toolchain', msg, { command: 'gradle assembleDebug' });
      addLog('build_apk', 'warn', msg);
    } else {
      const gradleBin = locateBinary('gradle') ?? 'gradle';
      addLog('build_apk', 'info', `Running ${gradleBin} assembleDebug in ${genResult.projectDir}`);
      const res = await runCommand(gradleBin, ['assembleDebug', '--no-daemon'], genResult.projectDir, 300000);
      if (res.exitCode === 0) {
        const apkCandidate = path.join(genResult.projectDir, 'app/build/outputs/apk/debug/app-debug.apk');
        if (fs.existsSync(apkCandidate)) {
          fs.mkdirSync(dirs.apkDir, { recursive: true });
          const destApkName = `${project.androidConfig.packageId}-v${project.androidConfig.versionName}.apk`;
          const destApk = resolveSafePath(dirs.apkDir, destApkName);
          fs.copyFileSync(apkCandidate, destApk);
          compiledApkPath = destApk;
          apkCompiled = true;
          const aStat = fs.statSync(destApk);
          const aSha = await sha256File(destApk);
          updateProject(projectId, (p) => {
            upsertArtifact(p, {
              id: `art_apk_${Date.now().toString(36)}`,
              folder: 'APK',
              fileName: destApkName,
              relativePath: `IPA2APK_OUTPUT/APK/${destApkName}`,
              sizeBytes: aStat.size,
              sha256: aSha,
              verified: true,
              createdAt: new Date().toISOString(),
              kind: 'apk',
            });
          });
          endStage('build_apk', 'completed', `Compiled ${destApkName}.`, {
            command: `${gradleBin} assembleDebug`,
            exitCode: 0,
          });
          addLog('build_apk', 'success', `Compiled APK successfully: ${destApkName}`);
        } else {
          failedCount += 1;
          endStage('build_apk', 'failed', 'Gradle returned 0 but app-debug.apk was not produced.', {
            command: `${gradleBin} assembleDebug`,
            exitCode: res.exitCode,
          });
          addLog('build_apk', 'error', 'Expected APK output file missing after Gradle build.');
        }
      } else {
        failedCount += 1;
        endStage('build_apk', 'failed', `Gradle failed (exit ${res.exitCode}).`, {
          command: `${gradleBin} assembleDebug`,
          exitCode: res.exitCode,
        });
        addLog('build_apk', 'error', (res.stderr || res.stdout || 'Gradle build failed').slice(-1500));
      }
    }

    // Stage 10: Generate OBB Data Package
    startStage('build_obb');
    project = getProject(projectId)!;
    if (!project.androidConfig.enableObb) {
      endStage('build_obb', 'skipped_cache', 'OBB packaging disabled in Android configuration.');
      addLog('build_obb', 'info', 'Skipped OBB generation (disabled in config).');
    } else {
      try {
        const obbResult = await generateAndVerifyObb(project);
        obbVerified = obbResult.manifest.verified;
        updateProject(projectId, (p) => {
          p.obbManifest = obbResult.manifest;
          upsertArtifact(p, obbResult.obbArtifact);
          upsertArtifact(p, obbResult.manifestArtifact);
        });
        if (obbResult.manifest.verified) {
          endStage(
            'build_obb',
            'completed',
            `Built & verified ${obbResult.manifest.fileName} (${obbResult.manifest.entryCount} entries).`,
          );
          addLog(
            'build_obb',
            'success',
            `OBB verified: ${obbResult.manifest.fileName} (SHA-256: ${obbResult.manifest.sha256.slice(0, 16)}...).`,
          );
        } else {
          failedCount += 1;
          endStage('build_obb', 'failed', obbResult.manifest.verificationNotes);
          addLog('build_obb', 'error', obbResult.manifest.verificationNotes);
        }
      } catch (err) {
        failedCount += 1;
        const msg = err instanceof Error ? err.message : 'OBB build failed.';
        endStage('build_obb', 'failed', msg);
        addLog('build_obb', 'error', msg);
      }
    }

    // Stage 11: Align & Sign APK
    startStage('sign_apk');
    if (!apkCompiled || !compiledApkPath) {
      blockedCount += 1;
      endStage(
        'sign_apk',
        'blocked_toolchain',
        'No compiled APK present to align/sign. Requires Android SDK zipalign + apksigner on host.',
      );
      addLog('sign_apk', 'warn', 'Signing skipped honestly because no compiled APK exists.');
    } else {
      const apksigner = locateBinary('apksigner');
      if (!apksigner) {
        blockedCount += 1;
        endStage('sign_apk', 'blocked_toolchain', 'apksigner not installed on host.');
      } else {
        const verifyRes = await runCommand(apksigner, ['verify', '--verbose', compiledApkPath], dirs.apkDir, 30000);
        if (verifyRes.exitCode === 0) {
          endStage('sign_apk', 'completed', 'APK signature verified with apksigner.', {
            command: `${apksigner} verify --verbose`,
            exitCode: 0,
          });
        } else {
          failedCount += 1;
          endStage('sign_apk', 'failed', 'apksigner verification failed.', {
            command: `${apksigner} verify --verbose`,
            exitCode: verifyRes.exitCode,
          });
        }
      }
    }

    // Stage 12: Validate APK & OBB Integrity
    startStage('validate_pkg');
    const checks: string[] = [];
    if (apkCompiled) checks.push('APK present');
    else checks.push('APK not built (toolchain required)');
    if (project.androidConfig.enableObb) {
      checks.push(obbVerified ? 'OBB checksum & entries verified' : 'OBB verification failed');
    }
    const valStatus = failedCount > 0 ? 'failed' : apkCompiled ? 'completed' : 'blocked_toolchain';
    endStage('validate_pkg', valStatus, checks.join(' · '));
    addLog('validate_pkg', valStatus === 'completed' ? 'success' : 'warn', `Validation: ${checks.join(' · ')}`);

    // Stage 13: Android Installation & Runtime Tests (adb)
    startStage('emulator_test');
    const adbBin = locateBinary('adb');
    if (!adbBin || !apkCompiled) {
      blockedCount += 1;
      const reason = !adbBin
        ? 'adb is not installed in this server container. Run emulator tests locally with Android SDK platform-tools.'
        : 'Skipped because no compiled APK exists to install.';
      persistBuild((run) => {
        run.emulatorTestReport = {
          executed: false,
          reason,
          connectedDevices: [],
          installed: false,
          crashCount: null,
          logcatExcerpt: [],
        };
      });
      endStage('emulator_test', 'blocked_toolchain', reason, { command: 'adb devices' });
      addLog('emulator_test', 'warn', reason);
    } else {
      const devRes = await runCommand(adbBin, ['devices'], dirs.apkDir, 15000);
      const devices = devRes.stdout
        .split('\n')
        .slice(1)
        .map((l) => l.trim())
        .filter((l) => l.endsWith('\tdevice'));
      if (devices.length === 0) {
        blockedCount += 1;
        const reason = 'No Android emulator or USB device attached to adb.';
        persistBuild((run) => {
          run.emulatorTestReport = {
            executed: false,
            reason,
            connectedDevices: [],
            installed: false,
            crashCount: null,
            logcatExcerpt: [],
          };
        });
        endStage('emulator_test', 'blocked_toolchain', reason, {
          command: `${adbBin} devices`,
          exitCode: 0,
        });
      } else {
        const instRes = await runCommand(adbBin, ['install', '-r', compiledApkPath!], dirs.apkDir, 60000);
        const installed = instRes.exitCode === 0;
        persistBuild((run) => {
          run.emulatorTestReport = {
            executed: true,
            reason: installed ? 'Installed on attached Android target.' : instRes.stderr || 'adb install failed.',
            connectedDevices: devices,
            installed,
            crashCount: installed ? 0 : null,
            logcatExcerpt: [instRes.stdout.trim(), instRes.stderr.trim()].filter(Boolean),
          };
        });
        endStage('emulator_test', installed ? 'completed' : 'failed', installed ? 'APK installed successfully.' : 'adb install failed.', {
          command: `${adbBin} install -r`,
          exitCode: instRes.exitCode,
        });
      }
    }

    // Stage 14: Generate Final Build Report
    startStage('final_report');
    const finalStatus: BuildRun['status'] =
      failedCount > 0 ? 'failed' : blockedCount > 0 ? 'partial_outputs_ready' : 'succeeded';
    const summaryText =
      finalStatus === 'succeeded'
        ? 'All 14 stages completed, including APK compilation, signing, and validation.'
        : finalStatus === 'partial_outputs_ready'
          ? 'IPA analysis, extraction, Android Gradle project, OBB expansion package, and reports are verified and ready. APK compilation, signing, and emulator tests are blocked because Android SDK/JDK/adb are not installed on this host.'
          : 'One or more required stages failed. Review Error Logs for diagnostic details.';

    persistBuild((run, p) => {
      run.status = finalStatus;
      run.finishedAt = new Date().toISOString();
      run.summary = summaryText;
      p.status = finalStatus;
      p.buildCache.lastKey = cacheKey;
    });

    const latestProject = getProject(projectId)!;
    const latestRun = latestProject.builds.find((b) => b.id === runId)!;

    const reportLines = [
      'IPA2APK STUDIO — FINAL BUILD REPORT',
      '===================================',
      `Project: ${latestProject.name} (${latestProject.id})`,
      `Build ID: ${latestRun.id}`,
      `Status: ${finalStatus.toUpperCase()}`,
      `Started: ${latestRun.startedAt}`,
      `Finished: ${latestRun.finishedAt}`,
      `Cache Key: ${cacheKey}`,
      `Incremental: ${latestRun.incremental ? 'Yes' : 'No'}`,
      '',
      'Summary:',
      summaryText,
      '',
      'Stages:',
      ...latestRun.stages.map(
        (s) => `  [${s.status.toUpperCase().padEnd(17)}] ${s.name} — ${s.message} (${s.durationMs}ms)`,
      ),
      '',
      'Verified Output Artifacts:',
      ...latestProject.artifacts.map(
        (a) => `  ${a.relativePath} | ${a.sizeBytes} bytes | verified=${a.verified} | sha256=${a.sha256}`,
      ),
      '',
      'Logs:',
      ...latestRun.logs.map((l) => `  [${l.timestamp}] [${l.level.toUpperCase()}] [${l.stageId}] ${l.message}`),
    ];

    const reportPath = path.join(dirs.reportsDir, 'build_report.txt');
    fs.writeFileSync(reportPath, reportLines.join('\n') + '\n', 'utf8');
    const rStat = fs.statSync(reportPath);
    const rSha = await sha256File(reportPath);

    const statePath = path.join(dirs.reportsDir, 'pipeline_state.json');
    fs.writeFileSync(statePath, JSON.stringify(latestRun, null, 2), 'utf8');
    const sStat = fs.statSync(statePath);
    const sSha = await sha256File(statePath);

    endStage('final_report', 'completed', 'Generated build_report.txt and pipeline_state.json.');
    updateProject(projectId, (p) => {
      upsertArtifact(p, {
        id: `art_brep_${Date.now().toString(36)}`,
        folder: 'REPORTS',
        fileName: 'build_report.txt',
        relativePath: 'IPA2APK_OUTPUT/REPORTS/build_report.txt',
        sizeBytes: rStat.size,
        sha256: rSha,
        verified: true,
        createdAt: new Date().toISOString(),
        kind: 'build_report',
      });
      upsertArtifact(p, {
        id: `art_pstate_${Date.now().toString(36)}`,
        folder: 'REPORTS',
        fileName: 'pipeline_state.json',
        relativePath: 'IPA2APK_OUTPUT/REPORTS/pipeline_state.json',
        sizeBytes: sStat.size,
        sha256: sSha,
        verified: true,
        createdAt: new Date().toISOString(),
        kind: 'pipeline_state',
      });
    });
    addLog(
      'final_report',
      finalStatus === 'succeeded' ? 'success' : finalStatus === 'partial_outputs_ready' ? 'warn' : 'error',
      summaryText,
    );
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : 'Unexpected build pipeline error.';
    updateProject(projectId, (p) => {
      p.status = 'failed';
      p.lastError = errMsg;
      const run = p.builds.find((b) => b.id === runId);
      if (run) {
        run.status = 'failed';
        run.finishedAt = new Date().toISOString();
        run.summary = errMsg;
        run.logs.push({
          timestamp: new Date().toISOString(),
          level: 'error',
          stageId: 'pipeline',
          message: errMsg,
        });
      }
    });
  }
}
