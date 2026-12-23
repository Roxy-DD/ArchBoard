import {useRef} from 'react';
import {AlertTriangle, Save} from 'lucide-react';
import {useDialogA11y} from '../../hooks/useDialogA11y';

interface ConfirmDiscardDialogProps {
  isOpen: boolean;
  actionLabel: string;
  projectName: string;
  onSaveAndContinue: () => void;
  onDiscardAndContinue: () => void;
  onCancel: () => void;
}

export function ConfirmDiscardDialog({
  isOpen,
  actionLabel,
  projectName,
  onSaveAndContinue,
  onDiscardAndContinue,
  onCancel,
}: ConfirmDiscardDialogProps) {
  const dialogRef = useRef<HTMLDivElement>(null);
  useDialogA11y(isOpen, dialogRef, onCancel);

  if (!isOpen) return null;

  return (
    <div
      className="fixed inset-0 z-[70] flex items-center justify-center bg-slate-950/45 p-4 backdrop-blur-[2px]"
      onClick={onCancel}
      role="alertdialog"
      aria-modal="true"
      aria-labelledby="confirm-discard-title"
      aria-describedby="confirm-discard-desc"
    >
      <div
        ref={dialogRef}
        tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-5 shadow-2xl focus:outline-none dark:border-slate-700 dark:bg-[#111a27]"
      >
        <div className="flex items-start gap-3">
          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-amber-50 text-amber-600 dark:bg-amber-950/60 dark:text-amber-400">
            <AlertTriangle className="h-5 w-5" />
          </div>
          <div className="min-w-0 flex-1">
            <h2
              id="confirm-discard-title"
              className="text-[15px] font-semibold text-slate-950 dark:text-white"
            >
              当前工程有未保存的修改
            </h2>
            <p
              id="confirm-discard-desc"
              className="mt-1.5 text-[12.5px] leading-relaxed text-slate-600 dark:text-slate-300"
            >
              即将执行「{actionLabel}」，当前工程{' '}
              <span className="font-mono text-slate-900 dark:text-slate-100">{projectName}</span>{' '}
              的未导出更改将被覆盖。是否先保存？
            </p>
          </div>
        </div>

        <div className="mt-5 flex flex-wrap items-center justify-end gap-2">
          <button
            type="button"
            onClick={onCancel}
            className="inline-flex h-8.5 cursor-pointer items-center rounded-lg border border-slate-200 bg-white px-3 text-[12px] font-medium text-slate-700 transition-colors hover:bg-slate-50 dark:border-slate-700 dark:bg-[#0d1520] dark:text-slate-200 dark:hover:bg-slate-800"
          >
            取消
          </button>
          <button
            type="button"
            onClick={onDiscardAndContinue}
            className="inline-flex h-8.5 cursor-pointer items-center rounded-lg border border-rose-200 bg-rose-50 px-3 text-[12px] font-medium text-rose-700 transition-colors hover:bg-rose-100 dark:border-rose-900/60 dark:bg-rose-950/50 dark:text-rose-300 dark:hover:bg-rose-950"
          >
            丢弃并继续
          </button>
          <button
            type="button"
            onClick={onSaveAndContinue}
            className="inline-flex h-8.5 cursor-pointer items-center gap-1.5 rounded-lg bg-slate-900 px-3.5 text-[12px] font-medium text-white transition-colors hover:bg-slate-800 dark:bg-sky-500 dark:text-slate-950 dark:hover:bg-sky-400"
          >
            <Save className="h-3.5 w-3.5" />
            保存后继续
          </button>
        </div>
      </div>
    </div>
  );
}
