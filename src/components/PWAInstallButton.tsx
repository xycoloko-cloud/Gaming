import { Smartphone, WifiOff, X } from 'lucide-react';
import { useState } from 'react';
import { useOnlineStatus, usePWAInstall } from '../hooks/usePWAInstall.ts';
import { isEmbeddedOfflineApk } from '../lib/api.ts';

export function PWAInstallButton() {
  const { isInstallable, isInstalled, isIOS, install } = usePWAInstall();
  const [showGuide, setShowGuide] = useState(false);

  if (isInstalled || isEmbeddedOfflineApk()) return null;

  const handleClick = () => {
    if (isInstallable) {
      void install();
    } else {
      setShowGuide(true);
    }
  };

  return (
    <>
      <button
        type="button"
        onClick={handleClick}
        className="flex w-full items-center justify-center gap-2 rounded-md border border-[#2A3347] bg-[#161B26] px-3 py-2 text-xs font-medium text-[#E6EBF5] transition-colors hover:border-[#3B82F6] hover:bg-[#1C2332] whitespace-nowrap"
      >
        <Smartphone className="h-3.5 w-3.5 text-[#60A5FA] shrink-0" />
        Install on Phone
      </button>

      {showGuide ? (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4">
          <div className="w-full max-w-sm rounded-lg border border-[#222938] bg-[#11151E] p-6 text-left">
            <div className="flex items-start justify-between gap-3">
              <h3 className="text-base font-semibold text-[#E6EBF5]">
                {isIOS ? 'Install on iPhone / iPad' : 'Install on Android Phone'}
              </h3>
              <button
                type="button"
                onClick={() => setShowGuide(false)}
                aria-label="Close instructions"
                className="rounded p-1 text-[#9AA5B8] hover:bg-[#161B26] hover:text-white"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            {isIOS ? (
              <ol className="mt-3 space-y-2 text-xs text-[#9AA5B8] leading-relaxed list-decimal pl-4">
                <li>Open this page in Safari on your iPhone or iPad.</li>
                <li>Tap the Share button in the browser toolbar.</li>
                <li>Scroll down and tap <strong className="text-[#E6EBF5]">Add to Home Screen</strong>.</li>
              </ol>
            ) : (
              <ol className="mt-3 space-y-2 text-xs text-[#9AA5B8] leading-relaxed list-decimal pl-4">
                <li>Open this app URL in Chrome on your Android phone.</li>
                <li>Tap the browser menu (<strong className="text-[#E6EBF5]">⋮</strong>) in the top-right corner.</li>
                <li>Tap <strong className="text-[#E6EBF5]">Install app</strong> or <strong className="text-[#E6EBF5]">Add to Home screen</strong>.</li>
              </ol>
            )}
            <p className="mt-3 text-[11px] text-[#6E7A90] leading-relaxed">
              This installs IPA2APK Studio as a standalone mobile web app. To compile a native .apk for a ported project, export the Gradle ZIP and run the included GitHub Actions workflow or Android Studio.
            </p>
            <button
              type="button"
              onClick={() => setShowGuide(false)}
              className="mt-4 w-full rounded-md bg-[#3B82F6] py-2 text-xs font-medium text-white hover:bg-[#2563EB]"
            >
              Got it
            </button>
          </div>
        </div>
      ) : null}
    </>
  );
}

export function OfflineIndicator() {
  const isOnline = useOnlineStatus();
  if (isOnline || isEmbeddedOfflineApk()) return null;

  return (
    <div
      role="status"
      className="fixed bottom-5 left-5 z-50 flex items-center gap-2 rounded-md border border-[#F59E0B]/40 bg-[#1C1810] px-3.5 py-2 text-xs font-medium text-[#FDE68A]"
    >
      <WifiOff className="h-3.5 w-3.5 text-[#F59E0B] shrink-0" />
      Offline mode — cached interface active.
    </div>
  );
}
