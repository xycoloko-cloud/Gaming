import {
  Archive,
  Box,
  Cpu,
  Download,
  FileBarChart2,
  FileCode2,
  FolderArchive,
  FolderPlus,
  Hammer,
  History,
  LayoutDashboard,
  Layers,
  Microscope,
  SearchCode,
  Settings,
  ShieldCheck,
  TerminalSquare,
  Upload,
  X,
} from 'lucide-react';
import type { ComponentType } from 'react';
import type { NavSection } from '../types/studio.ts';
import { PWAInstallButton } from './PWAInstallButton.tsx';

interface NavGroup {
  label: string;
  items: { id: NavSection; label: string; icon: ComponentType<{ className?: string }> }[];
}

export const NAV_GROUPS: NavGroup[] = [
  {
    label: 'Workspace',
    items: [
      { id: 'dashboard', label: 'Dashboard', icon: LayoutDashboard },
      { id: 'new-project', label: 'New Project', icon: FolderPlus },
      { id: 'history', label: 'Project History', icon: History },
    ],
  },
  {
    label: 'Analysis',
    items: [
      { id: 'importer', label: 'IPA Importer', icon: Upload },
      { id: 'analyzer', label: 'IPA Analyzer', icon: SearchCode },
      { id: 'inspector', label: 'App Inspector', icon: Microscope },
      { id: 'architecture', label: 'Architecture', icon: Cpu },
      { id: 'compatibility', label: 'Compatibility', icon: ShieldCheck },
      { id: 'extractor', label: 'Resource Extractor', icon: FolderArchive },
    ],
  },
  {
    label: 'Porting & Build',
    items: [
      { id: 'android-engine', label: 'Android Engine', icon: FileCode2 },
      { id: 'obb-builder', label: 'OBB Builder', icon: Archive },
      { id: 'build-manager', label: 'Build Manager', icon: Hammer },
      { id: 'error-logs', label: 'Error Logs', icon: TerminalSquare },
    ],
  },
  {
    label: 'Outputs',
    items: [
      { id: 'reports', label: 'Reports', icon: FileBarChart2 },
      { id: 'output-manager', label: 'Output Manager', icon: Download },
      { id: 'settings', label: 'Settings', icon: Settings },
    ],
  },
];

export function Sidebar({
  active,
  onSelect,
  mobileOpen,
  onCloseMobile,
  hasProject,
}: {
  active: NavSection;
  onSelect: (section: NavSection) => void;
  mobileOpen: boolean;
  onCloseMobile: () => void;
  hasProject: boolean;
}) {
  const navContent = (
    <div className="flex h-full flex-col bg-[#11151E] border-r border-[#222938]">
      <div className="flex h-14 items-center justify-between px-5 border-b border-[#222938] shrink-0">
        <button
          type="button"
          onClick={() => {
            onSelect('dashboard');
            onCloseMobile();
          }}
          className="flex items-center gap-2.5 text-left whitespace-nowrap shrink-0"
        >
          <span className="flex h-7 w-7 items-center justify-center rounded-md bg-[#3B82F6]/15 text-[#60A5FA] border border-[#3B82F6]/30">
            <Box className="h-4 w-4" />
          </span>
          <span className="font-[Plus_Jakarta_Sans] text-[15px] font-semibold tracking-tight text-[#E6EBF5]">
            IPA2APK Studio
          </span>
        </button>
        <button
          type="button"
          onClick={onCloseMobile}
          aria-label="Close navigation"
          className="rounded-md p-1.5 text-[#9AA5B8] hover:bg-[#1A2130] hover:text-white lg:hidden"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      <nav className="flex-1 overflow-y-auto px-3 py-4 space-y-5">
        {NAV_GROUPS.map((group) => (
          <div key={group.label}>
            <div className="px-2.5 pb-2 text-[11px] font-medium tracking-wide text-[#6E7A90]">
              {group.label}
            </div>
            <ul className="space-y-0.5">
              {group.items.map((item) => {
                const Icon = item.icon;
                const isActive = active === item.id;
                const requiresProject =
                  group.label === 'Analysis' ||
                  group.label === 'Porting & Build' ||
                  item.id === 'reports' ||
                  item.id === 'output-manager';
                return (
                  <li key={item.id}>
                    <button
                      type="button"
                      onClick={() => {
                        onSelect(item.id);
                        onCloseMobile();
                      }}
                      className={`flex w-full items-center gap-2.5 rounded-md px-2.5 py-2 text-[13px] font-medium transition-colors whitespace-nowrap ${
                        isActive
                          ? 'bg-[#1D2536] text-white'
                          : 'text-[#9AA5B8] hover:bg-[#161B26] hover:text-[#E6EBF5]'
                      }`}
                    >
                      <Icon
                        className={`h-4 w-4 shrink-0 ${
                          isActive ? 'text-[#60A5FA]' : requiresProject && !hasProject ? 'text-[#4B5568]' : 'text-[#6E7A90]'
                        }`}
                      />
                      <span className="truncate">{item.label}</span>
                    </button>
                  </li>
                );
              })}
            </ul>
          </div>
        ))}
      </nav>

      <div className="border-t border-[#222938] px-3 py-3 space-y-2.5 shrink-0">
        <PWAInstallButton />
        <div className="px-2 flex items-center gap-2 text-[11px] text-[#6E7A90]">
          <Layers className="h-3.5 w-3.5 shrink-0" />
          <span className="truncate">Authorized porting only</span>
        </div>
      </div>
    </div>
  );

  return (
    <>
      <aside className="hidden lg:fixed lg:inset-y-0 lg:left-0 lg:z-30 lg:block lg:w-[248px]">
        {navContent}
      </aside>
      {mobileOpen ? (
        <div className="fixed inset-0 z-50 lg:hidden">
          <div className="fixed inset-0 bg-black/60" onClick={onCloseMobile} />
          <aside className="fixed inset-y-0 left-0 w-[264px] max-w-[85vw]">{navContent}</aside>
        </div>
      ) : null}
    </>
  );
}
