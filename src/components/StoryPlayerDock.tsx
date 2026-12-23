import {useEffect} from 'react';
import {ChevronLeft, ChevronRight, Pause, Play, X} from 'lucide-react';
import {useArchStore} from '../store/useArchStore';

const STORY_AUTOPLAY_INTERVAL_MS = 5500;

export function StoryPlayerDock() {
  const stories = useArchStore((s) => s.stories);
  const storyActive = useArchStore((s) => s.storyActive);
  const storyStepIndex = useArchStore((s) => s.storyStepIndex);
  const storyPlaying = useArchStore((s) => s.storyPlaying);

  const stopStoryMode = useArchStore((s) => s.stopStoryMode);
  const setStoryStepIndex = useArchStore((s) => s.setStoryStepIndex);
  const nextStoryStep = useArchStore((s) => s.nextStoryStep);
  const prevStoryStep = useArchStore((s) => s.prevStoryStep);
  const toggleStoryPlaying = useArchStore((s) => s.toggleStoryPlaying);

  const hasBlockingModal = useArchStore(
    (s) => s.isCommandOpen || s.isHelpOpen || s.isExportOpen
  );

  const currentStep =
    storyActive && stories.length > 0
      ? stories[Math.max(0, Math.min(stories.length - 1, storyStepIndex))]
      : null;

  useEffect(() => {
    if (!storyActive || !storyPlaying || stories.length <= 1 || hasBlockingModal) return;
    const timer = window.setInterval(() => {
      nextStoryStep();
    }, STORY_AUTOPLAY_INTERVAL_MS);
    return () => window.clearInterval(timer);
  }, [storyActive, storyPlaying, stories.length, hasBlockingModal, nextStoryStep]);

  useEffect(() => {
    if (!storyActive || hasBlockingModal) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return;
      }
      if (e.key === 'ArrowRight') {
        e.preventDefault();
        nextStoryStep();
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        prevStoryStep();
      } else if (e.key === ' ') {
        e.preventDefault();
        toggleStoryPlaying();
      } else if (e.key === 'Escape') {
        e.preventDefault();
        stopStoryMode();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [storyActive, hasBlockingModal, nextStoryStep, prevStoryStep, toggleStoryPlaying, stopStoryMode]);

  if (!currentStep) return null;

  const total = stories.length;
  const displayIdx = String(storyStepIndex + 1).padStart(2, '0');
  const displayTotal = String(total).padStart(2, '0');

  return (
    <section
      aria-label="分步架构导览播放器"
      className="pointer-events-auto absolute bottom-3 left-1/2 z-30 w-[min(560px,calc(100%-2rem))] -translate-x-1/2 rounded-xl border border-slate-300 bg-white/95 p-3.5 shadow-md backdrop-blur-sm transition-[left,width] duration-150 md:bottom-11 md:w-[min(560px,calc(100%-9rem))] md:group-data-[inspector-expanded=true]/workspace:left-[calc(36px+(100%-412px)/2)] md:group-data-[inspector-expanded=true]/workspace:w-[min(520px,calc(100%-460px))] max-md:group-data-[inspector-expanded=true]/workspace:hidden dark:border-slate-700 dark:bg-[#111a27]/95"
    >
      {/* Top row: Step counter + title + close */}
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <span className="shrink-0 font-mono text-[11px] font-semibold text-sky-700 tabular-nums dark:text-sky-400">
              第 {displayIdx} / {displayTotal} 步
            </span>
            <h3 className="truncate text-[13px] font-semibold text-slate-900 dark:text-slate-100">
              {currentStep.title}
            </h3>
          </div>
          <p className="mt-1.5 text-[12px] leading-relaxed text-slate-600 dark:text-slate-300">
            {currentStep.narrative}
          </p>
        </div>

        <button
          type="button"
          onClick={stopStoryMode}
          aria-label="退出分步导览"
          className="inline-flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-md text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-white"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      {/* Step progress segments with generous vertical hit target */}
      <div
        className="mt-1.5 flex items-center gap-1"
        role="tablist"
        aria-label="导览步骤进度"
      >
        {stories.map((st, idx) => {
          const isCurrent = idx === storyStepIndex;
          const isVisited = idx < storyStepIndex;
          return (
            <button
              key={st.id}
              type="button"
              role="tab"
              aria-selected={isCurrent}
              aria-label={`第 ${idx + 1} 步：${st.title}`}
              onClick={() => setStoryStepIndex(idx)}
              className="group flex flex-1 cursor-pointer items-center py-2"
            >
              <span
                className={`block h-1.5 w-full rounded-xs transition-colors ${
                  isCurrent
                    ? 'bg-sky-600 dark:bg-sky-400'
                    : isVisited
                      ? 'bg-slate-400 group-hover:bg-slate-500 dark:bg-slate-600 dark:group-hover:bg-slate-500'
                      : 'bg-slate-200 group-hover:bg-slate-300 dark:bg-slate-800 dark:group-hover:bg-slate-700'
                }`}
              />
            </button>
          );
        })}
      </div>

      {/* Transport controls */}
      <div className="mt-1 flex flex-wrap items-center justify-between gap-2">
        <span className="hidden font-mono text-[11px] text-slate-400 sm:inline dark:text-slate-500">
          ← / → 切换 · Space 播放 · Esc 退出
        </span>

        <div className="ml-auto flex items-center gap-1.5">
          <button
            type="button"
            disabled={storyStepIndex <= 0}
            onClick={prevStoryStep}
            className="inline-flex h-8 cursor-pointer items-center gap-1 rounded-md border border-slate-200 bg-white px-2.5 text-[12px] font-medium text-slate-700 transition-colors hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-40 whitespace-nowrap shrink-0 dark:border-slate-700 dark:bg-[#0d1520] dark:text-slate-200 dark:hover:bg-slate-800"
          >
            <ChevronLeft className="h-3.5 w-3.5" />
            <span>上一步</span>
          </button>

          <button
            type="button"
            onClick={toggleStoryPlaying}
            className="inline-flex h-8 cursor-pointer items-center gap-1 rounded-md border border-slate-200 bg-white px-2.5 text-[12px] font-medium text-slate-700 transition-colors hover:bg-slate-50 whitespace-nowrap shrink-0 dark:border-slate-700 dark:bg-[#0d1520] dark:text-slate-200 dark:hover:bg-slate-800"
          >
            {storyPlaying ? (
              <>
                <Pause className="h-3.5 w-3.5" />
                <span>暂停</span>
              </>
            ) : (
              <>
                <Play className="h-3.5 w-3.5" />
                <span>自动播放</span>
              </>
            )}
          </button>

          <button
            type="button"
            disabled={storyStepIndex >= total - 1}
            onClick={nextStoryStep}
            className="inline-flex h-8 cursor-pointer items-center gap-1 rounded-md bg-slate-900 px-2.5 text-[12px] font-medium text-white transition-colors hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-40 whitespace-nowrap shrink-0 dark:bg-sky-500 dark:text-slate-950 dark:hover:bg-sky-400"
          >
            <span>下一步</span>
            <ChevronRight className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>
    </section>
  );
}
