import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  Info,
  Loader2,
  MinusCircle,
  ShieldAlert,
  XCircle,
} from 'lucide-react';
import type { ReactNode } from 'react';
import type { BuildStageResult, CompatLevel, ProjectStatus } from '../types/studio.ts';

export function SectionHeader({
  title,
  description,
  actions,
}: {
  title: string;
  description?: string;
  actions?: ReactNode;
}) {
  return (
    <div className="flex flex-col gap-4 border-b border-[#222938] pb-5 sm:flex-row sm:items-end sm:justify-between">
      <div className="min-w-0">
        <h1 className="text-2xl font-semibold text-[#E6EBF5] tracking-tight">{title}</h1>
        {description ? (
          <p className="mt-1.5 max-w-3xl text-sm text-[#9AA5B8] leading-relaxed">{description}</p>
        ) : null}
      </div>
      {actions ? <div className="flex flex-wrap items-center gap-2.5 shrink-0">{actions}</div> : null}
    </div>
  );
}

export function EmptyState({
  title,
  description,
  actionLabel,
  onAction,
  icon,
}: {
  title: string;
  description: string;
  actionLabel?: string;
  onAction?: () => void;
  icon?: ReactNode;
}) {
  return (
    <div className="flex flex-col items-center justify-center rounded-lg border border-dashed border-[#2A3347] bg-[#11151E]/60 px-6 py-16 text-center">
      {icon ? <div className="mb-4 text-[#6E7A90]">{icon}</div> : null}
      <h3 className="text-base font-semibold text-[#E6EBF5]">{title}</h3>
      <p className="mt-2 max-w-md text-sm text-[#9AA5B8] leading-relaxed">{description}</p>
      {actionLabel && onAction ? (
        <button
          type="button"
          onClick={onAction}
          className="mt-6 rounded-md bg-[#3B82F6] px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-[#2563EB] whitespace-nowrap"
        >
          {actionLabel}
        </button>
      ) : null}
    </div>
  );
}

export function CompatStatusText({ level }: { level: CompatLevel }) {
  switch (level) {
    case 'compatible':
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[#22C55E] whitespace-nowrap">
          <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
          Compatible
        </span>
      );
    case 'migration_required':
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[#F59E0B] whitespace-nowrap">
          <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
          Migration Required
        </span>
      );
    case 'missing_dependency':
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[#FB923C] whitespace-nowrap">
          <MinusCircle className="h-3.5 w-3.5 shrink-0" />
          Missing Dependency
        </span>
      );
    case 'unsupported':
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[#EF4444] whitespace-nowrap">
          <XCircle className="h-3.5 w-3.5 shrink-0" />
          Unsupported
        </span>
      );
  }
}

export function ProjectStatusText({ status }: { status: ProjectStatus }) {
  switch (status) {
    case 'succeeded':
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[#22C55E] whitespace-nowrap">
          <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
          Succeeded
        </span>
      );
    case 'partial_outputs_ready':
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[#F59E0B] whitespace-nowrap">
          <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
          Partial Outputs Ready
        </span>
      );
    case 'building':
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[#60A5FA] whitespace-nowrap">
          <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin" />
          Building
        </span>
      );
    case 'failed':
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[#EF4444] whitespace-nowrap">
          <XCircle className="h-3.5 w-3.5 shrink-0" />
          Failed
        </span>
      );
    case 'configured':
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[#60A5FA] whitespace-nowrap">
          <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
          Configured
        </span>
      );
    case 'extracted':
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[#60A5FA] whitespace-nowrap">
          <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
          Extracted
        </span>
      );
    case 'analyzed':
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[#22C55E] whitespace-nowrap">
          <Info className="h-3.5 w-3.5 shrink-0" />
          Analyzed
        </span>
      );
    case 'imported':
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[#9AA5B8] whitespace-nowrap">
          <Info className="h-3.5 w-3.5 shrink-0" />
          Imported
        </span>
      );
    default:
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[#9AA5B8] whitespace-nowrap">
          <Clock className="h-3.5 w-3.5 shrink-0" />
          Created
        </span>
      );
  }
}

export function StageStatusText({ status }: { status: BuildStageResult['status'] }) {
  switch (status) {
    case 'completed':
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[#22C55E] whitespace-nowrap">
          <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
          Completed
        </span>
      );
    case 'skipped_cache':
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[#60A5FA] whitespace-nowrap">
          <Info className="h-3.5 w-3.5 shrink-0" />
          Cached / Skipped
        </span>
      );
    case 'running':
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[#60A5FA] whitespace-nowrap">
          <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin" />
          Running
        </span>
      );
    case 'blocked_toolchain':
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[#F59E0B] whitespace-nowrap">
          <ShieldAlert className="h-3.5 w-3.5 shrink-0" />
          Toolchain Required
        </span>
      );
    case 'failed':
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[#EF4444] whitespace-nowrap">
          <XCircle className="h-3.5 w-3.5 shrink-0" />
          Failed
        </span>
      );
    default:
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[#6E7A90] whitespace-nowrap">
          <Clock className="h-3.5 w-3.5 shrink-0" />
          Pending
        </span>
      );
  }
}
