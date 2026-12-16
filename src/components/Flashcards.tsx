import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  type FormEvent,
} from 'react';
import {
  BookOpen,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Eye,
  HelpCircle,
  Layers,
  Pencil,
  Plus,
  RotateCw,
  Shuffle,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import { supabase } from '../lib/supabase';
import {
  deleteFlashcardFromSupabase,
  loadFlashcardsFromStorage,
  resolveSupabaseUserId,
  saveFlashcardsToStorage,
  syncFlashcardsWithSupabase,
  upsertFlashcardToSupabase,
} from '../services/aiAssistant';
import type { FlashcardItem } from '../types';

type AnkiRating = 'again' | 'hard' | 'good' | 'easy';

interface SchedulingState {
  intervalDays: number;
  ease: number;
  reps: number;
  dueAt: number;
}

const DAY_MS = 24 * 60 * 60 * 1000;
const TEN_MIN_MS = 10 * 60 * 1000;
const CACHED_ACTIVE_USER_KEY = 'priority_active_user_v1';
const AUTO_POLL_INTERVAL_MS = 30_000;

function readCachedUserId(): string | null {
  try {
    const raw = window.localStorage.getItem(CACHED_ACTIVE_USER_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { id?: unknown };
    return typeof parsed.id === 'string' && parsed.id.trim()
      ? parsed.id.trim()
      : null;
  } catch {
    return null;
  }
}

function readScheduling(card: FlashcardItem, fallbackNow: number): SchedulingState {
  const rec = card as FlashcardItem & Partial<SchedulingState>;
  const intervalDays =
    typeof rec.intervalDays === 'number' &&
    Number.isFinite(rec.intervalDays) &&
    rec.intervalDays >= 0
      ? rec.intervalDays
      : card.needsReview
        ? 0
        : 3;
  const ease =
    typeof rec.ease === 'number' && Number.isFinite(rec.ease) && rec.ease >= 1.3
      ? rec.ease
      : 2.5;
  const reps =
    typeof rec.reps === 'number' && Number.isFinite(rec.reps) && rec.reps >= 0
      ? rec.reps
      : card.needsReview
        ? 0
        : 2;
  const dueAt =
    typeof rec.dueAt === 'number' && Number.isFinite(rec.dueAt)
      ? rec.dueAt
      : card.needsReview
        ? 0
        : (card.createdAt || fallbackNow) + 3 * DAY_MS;

  return { intervalDays, ease, reps, dueAt };
}

function isCardDue(card: FlashcardItem, now: number): boolean {
  if (card.needsReview) return true;
  const sched = readScheduling(card, now);
  return sched.dueAt <= now;
}

function formatIntervalLabel(days: number, isMinutes = false): string {
  if (isMinutes) return '10 мин';
  if (days < 1) {
    const hours = Math.max(1, Math.round(days * 24));
    return `${hours} ч`;
  }
  const rounded = Math.round(days * 10) / 10;
  if (Number.isInteger(rounded)) {
    if (rounded === 1) return '1 день';
    if (rounded >= 2 && rounded <= 4) return `${rounded} дня`;
    return `${rounded} дней`;
  }
  return `${rounded} дн.`;
}

function computeNextSchedule(
  card: FlashcardItem,
  rating: AnkiRating,
  now: number
): {
  needsReview: boolean;
  intervalDays: number;
  ease: number;
  reps: number;
  dueAt: number;
} {
  const prev = readScheduling(card, now);
  let ease = prev.ease;
  let reps = prev.reps;
  let intervalDays = prev.intervalDays;

  if (rating === 'again') {
    reps = 0;
    intervalDays = 0;
    ease = Math.max(1.3, Number((ease - 0.2).toFixed(2)));
    return {
      needsReview: true,
      intervalDays,
      ease,
      reps,
      dueAt: now + TEN_MIN_MS,
    };
  }

  if (rating === 'hard') {
    ease = Math.max(1.3, Number((ease - 0.15).toFixed(2)));
    if (reps === 0) {
      intervalDays = 0.5;
    } else if (reps === 1) {
      intervalDays = 1;
    } else {
      intervalDays = Math.max(1, Number((intervalDays * 1.2).toFixed(1)));
    }
    reps += 1;
    return {
      needsReview: true,
      intervalDays,
      ease,
      reps,
      dueAt: now + intervalDays * DAY_MS,
    };
  }

  if (rating === 'good') {
    if (reps === 0) {
      intervalDays = 1;
    } else if (reps === 1) {
      intervalDays = 3;
    } else {
      intervalDays = Math.max(2, Math.round(intervalDays * ease));
    }
    reps += 1;
    return {
      needsReview: intervalDays < 3,
      intervalDays,
      ease,
      reps,
      dueAt: now + intervalDays * DAY_MS,
    };
  }

  ease = Math.min(3.2, Number((ease + 0.15).toFixed(2)));
  if (reps === 0) {
    intervalDays = 4;
  } else if (reps === 1) {
    intervalDays = 7;
  } else {
    intervalDays = Math.max(4, Math.round(intervalDays * ease * 1.3));
  }
  reps += 1;
  return {
    needsReview: false,
    intervalDays,
    ease,
    reps,
    dueAt: now + intervalDays * DAY_MS,
  };
}

function getRatingHint(
  card: FlashcardItem,
  rating: AnkiRating,
  now: number
): string {
  const prev = readScheduling(card, now);
  if (rating === 'again') return '10 мин';
  if (rating === 'hard') {
    if (prev.reps === 0) return '12 ч';
    if (prev.reps === 1) return '1 день';
    return formatIntervalLabel(
      Math.max(1, Number((prev.intervalDays * 1.2).toFixed(1)))
    );
  }
  if (rating === 'good') {
    if (prev.reps === 0) return '1 день';
    if (prev.reps === 1) return '3 дня';
    return formatIntervalLabel(
      Math.max(2, Math.round(prev.intervalDays * prev.ease))
    );
  }
  if (prev.reps === 0) return '4 дня';
  if (prev.reps === 1) return '7 дней';
  return formatIntervalLabel(
    Math.max(4, Math.round(prev.intervalDays * prev.ease * 1.3))
  );
}

export default function Flashcards() {
  const initialUserId = useMemo(() => readCachedUserId(), []);
  const [userId, setUserId] = useState<string | null>(initialUserId);

  const [cards, setCards] = useState<FlashcardItem[]>(() =>
    loadFlashcardsFromStorage()
  );
  const [nowTs, setNowTs] = useState<number>(() => Date.now());
  const [selectedSubject, setSelectedSubject] = useState<string>('Все');
  const [onlyDue, setOnlyDue] = useState(true);
  const [explainOpen, setExplainOpen] = useState(false);

  const [studyIndex, setStudyIndex] = useState(0);
  const [flipped, setFlipped] = useState(false);
  const [selfCheckInput, setSelfCheckInput] = useState('');
  const [shuffledOrder, setShuffledOrder] = useState<string[] | null>(null);

  const [frontInput, setFrontInput] = useState('');
  const [backInput, setBackInput] = useState('');
  const [subjectInput, setSubjectInput] = useState('');
  const [showCreateForm, setShowCreateForm] = useState(false);

  const [editingId, setEditingId] = useState<string | null>(null);
  const [editFront, setEditFront] = useState('');
  const [editBack, setEditBack] = useState('');
  const [editSubject, setEditSubject] = useState('');

  const pullLatestFlashcards = useCallback(
    async (uidHint?: string | null) => {
      const resolvedUid = await resolveSupabaseUserId(uidHint ?? userId);
      if (resolvedUid) {
        setUserId(resolvedUid);
      }
      const merged = await syncFlashcardsWithSupabase(
        loadFlashcardsFromStorage(),
        resolvedUid
      );
      setNowTs(Date.now());
      setCards(merged);
      return merged;
    },
    [userId]
  );

  useEffect(() => {
    let active = true;

    const syncFromStorage = () => {
      if (!active) return;
      setNowTs(Date.now());
      setCards(loadFlashcardsFromStorage());
      setStudyIndex(0);
      setFlipped(false);
      setSelfCheckInput('');
    };

    const runSyncForUser = async (uidHint?: string | null) => {
      const resolvedUid = await resolveSupabaseUserId(uidHint);
      if (!active) return;
      if (resolvedUid) setUserId(resolvedUid);
      const merged = await syncFlashcardsWithSupabase(
        loadFlashcardsFromStorage(),
        resolvedUid
      );
      if (active) {
        setNowTs(Date.now());
        setCards(merged);
      }
    };

    void runSyncForUser(initialUserId);

    const authSub = supabase?.auth.onAuthStateChange((_event, session) => {
      const uid = session?.user?.id ?? readCachedUserId();
      if (!active) return;
      setUserId(uid);
      void runSyncForUser(uid);
    });

    const handleVisibilityOrFocus = () => {
      if (document.visibilityState === 'visible') {
        void runSyncForUser(readCachedUserId());
      }
    };

    const pollTimer = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        void runSyncForUser(readCachedUserId());
      }
    }, AUTO_POLL_INTERVAL_MS);

    window.addEventListener('priority:data-updated', syncFromStorage);
    window.addEventListener('storage', syncFromStorage);
    window.addEventListener('focus', handleVisibilityOrFocus);
    document.addEventListener('visibilitychange', handleVisibilityOrFocus);

    return () => {
      active = false;
      window.clearInterval(pollTimer);
      authSub?.data.subscription.unsubscribe();
      window.removeEventListener('priority:data-updated', syncFromStorage);
      window.removeEventListener('storage', syncFromStorage);
      window.removeEventListener('focus', handleVisibilityOrFocus);
      document.removeEventListener('visibilitychange', handleVisibilityOrFocus);
    };
  }, [initialUserId]);

  const subjects = useMemo(() => {
    const set = new Set<string>(['Все']);
    for (const c of cards) {
      if (c.subjectName) set.add(c.subjectName);
    }
    return Array.from(set);
  }, [cards]);

  const activeSubject = subjects.includes(selectedSubject)
    ? selectedSubject
    : 'Все';

  const scopePool = useMemo(() => {
    if (activeSubject === 'Все') return cards;
    return cards.filter((c) => c.subjectName === activeSubject);
  }, [cards, activeSubject]);

  const dueCount = useMemo(
    () => scopePool.filter((c) => isCardDue(c, nowTs)).length,
    [scopePool, nowTs]
  );

  const newCount = useMemo(
    () => scopePool.filter((c) => readScheduling(c, nowTs).reps === 0).length,
    [scopePool, nowTs]
  );

  const learnedCount = useMemo(
    () => scopePool.filter((c) => !isCardDue(c, nowTs)).length,
    [scopePool, nowTs]
  );

  const masteryPercent = useMemo(() => {
    if (scopePool.length === 0) return 0;
    return Math.round((learnedCount / scopePool.length) * 100);
  }, [scopePool.length, learnedCount]);

  const filteredCards = useMemo(() => {
    const base = scopePool.filter((c) => {
      if (onlyDue && !isCardDue(c, nowTs)) {
        return false;
      }
      return true;
    });

    if (!shuffledOrder || shuffledOrder.length === 0) {
      return base;
    }

    const rank = new Map<string, number>();
    shuffledOrder.forEach((id, idx) => rank.set(id, idx));
    return [...base].sort((a, b) => {
      const ra = rank.get(a.id) ?? Number.MAX_SAFE_INTEGER;
      const rb = rank.get(b.id) ?? Number.MAX_SAFE_INTEGER;
      return ra - rb;
    });
  }, [scopePool, onlyDue, nowTs, shuffledOrder]);

  const safeIndex =
    filteredCards.length === 0 ? 0 : studyIndex % filteredCards.length;
  const currentCard = filteredCards[safeIndex] ?? null;

  const updateCardsAndPush = (
    next: FlashcardItem[],
    changedCards: readonly FlashcardItem[]
  ) => {
    setNowTs(Date.now());
    setCards(next);
    saveFlashcardsToStorage(next);
    void (async () => {
      for (const card of changedCards) {
        await upsertFlashcardToSupabase(card, userId);
      }
      await pullLatestFlashcards(userId);
    })();
  };

  const handleShuffleDeck = () => {
    const ids = filteredCards.map((c) => c.id);
    for (let i = ids.length - 1; i > 0; i -= 1) {
      const j = Math.floor(Math.random() * (i + 1));
      [ids[i], ids[j]] = [ids[j], ids[i]];
    }
    setShuffledOrder(ids);
    setStudyIndex(0);
    setFlipped(false);
    setSelfCheckInput('');
  };

  const handleResetProgressInScope = () => {
    const scopeIds = new Set(scopePool.map((c) => c.id));
    const resetOnes: FlashcardItem[] = [];
    const next = cards.map((c) => {
      if (!scopeIds.has(c.id)) return c;
      const updated = {
        ...c,
        needsReview: true,
        intervalDays: 0,
        ease: 2.5,
        reps: 0,
        dueAt: 0,
      } as FlashcardItem;
      resetOnes.push(updated);
      return updated;
    });
    updateCardsAndPush(next, resetOnes);
    setStudyIndex(0);
    setFlipped(false);
    setSelfCheckInput('');
  };

  const handleCreateCard = (e: FormEvent) => {
    e.preventDefault();
    const front = frontInput.trim();
    const back = backInput.trim();
    if (!front || !back) return;

    const now = Date.now();
    const created = {
      id: `fc-${now}-${Math.random().toString(36).slice(2, 6)}`,
      front,
      back,
      subjectName: subjectInput.trim() || 'Общее',
      source: 'manual' as const,
      needsReview: true,
      createdAt: now,
      intervalDays: 0,
      ease: 2.5,
      reps: 0,
      dueAt: 0,
    } satisfies FlashcardItem & SchedulingState;

    updateCardsAndPush([created, ...cards], [created]);
    setShuffledOrder(null);
    setFrontInput('');
    setBackInput('');
    setFlipped(false);
    setSelfCheckInput('');
    setStudyIndex(0);
  };

  const handleRateCard = useCallback(
    (rating: AnkiRating) => {
      if (!currentCard) return;
      const now = Date.now();
      const nextSched = computeNextSchedule(currentCard, rating, now);
      let updatedCard: FlashcardItem | null = null;

      const updated = cards.map((c) => {
        if (c.id !== currentCard.id) return c;
        updatedCard = {
          ...c,
          needsReview: nextSched.needsReview,
          intervalDays: nextSched.intervalDays,
          ease: nextSched.ease,
          reps: nextSched.reps,
          dueAt: nextSched.dueAt,
        } as FlashcardItem;
        return updatedCard;
      });

      updateCardsAndPush(updated, updatedCard ? [updatedCard] : []);
      setFlipped(false);
      setSelfCheckInput('');
      setStudyIndex((prev) => prev + 1);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [currentCard, cards, userId]
  );

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (
        tag === 'INPUT' ||
        tag === 'TEXTAREA' ||
        (e.target as HTMLElement | null)?.isContentEditable
      ) {
        return;
      }
      if (!currentCard || editingId) return;

      if (e.code === 'Space') {
        e.preventDefault();
        setFlipped((prev) => !prev);
      } else if (flipped) {
        if (e.key === '1') handleRateCard('again');
        else if (e.key === '2') handleRateCard('hard');
        else if (e.key === '3') handleRateCard('good');
        else if (e.key === '4') handleRateCard('easy');
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [currentCard, editingId, flipped, handleRateCard]);

  const handleDeleteCard = (id: string) => {
    const next = cards.filter((c) => c.id !== id);
    setNowTs(Date.now());
    setCards(next);
    saveFlashcardsToStorage(next);
    void (async () => {
      await deleteFlashcardFromSupabase(id, userId);
      await pullLatestFlashcards(userId);
    })();
    setFlipped(false);
    setSelfCheckInput('');
    setStudyIndex(0);
  };

  const startEditCurrent = () => {
    if (!currentCard) return;
    setEditingId(currentCard.id);
    setEditFront(currentCard.front);
    setEditBack(currentCard.back);
    setEditSubject(currentCard.subjectName);
  };

  const handleSaveEdit = (e: FormEvent) => {
    e.preventDefault();
    if (!editingId || !editFront.trim() || !editBack.trim()) return;
    let editedCard: FlashcardItem | null = null;
    const next = cards.map((c) => {
      if (c.id !== editingId) return c;
      editedCard = {
        ...c,
        front: editFront.trim(),
        back: editBack.trim(),
        subjectName: editSubject.trim() || 'Общее',
      };
      return editedCard;
    });
    updateCardsAndPush(next, editedCard ? [editedCard] : []);
    setEditingId(null);
  };

  const currentSched = currentCard
    ? readScheduling(currentCard, nowTs)
    : null;

  return (
    <div className="mx-auto max-w-6xl space-y-3.5 px-0.5 pb-6 sm:space-y-4 sm:px-2 md:px-1">
      <header className="flex flex-col gap-2.5 pl-12 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between sm:gap-3 sm:pl-14 md:pl-0">
        <div className="min-w-0">
          <h1 className="text-xl font-bold tracking-tight text-white sm:text-2xl">
            Карточки
          </h1>
          <p className="text-xs text-slate-400 sm:text-sm">
            К повтору: {dueCount} · Освоено: {masteryPercent}%
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-1.5 sm:gap-2">
          <button
            type="button"
            onClick={() => setExplainOpen((prev) => !prev)}
            className={`inline-flex min-h-[38px] cursor-pointer items-center gap-1.5 rounded-xl border px-2.5 py-1.5 text-xs font-medium transition sm:px-3 ${
              explainOpen
                ? 'border-sky-500/45 bg-sky-500/15 text-sky-200'
                : 'border-slate-800 bg-slate-900/80 text-slate-200 hover:border-sky-500/40 hover:text-sky-200'
            }`}
          >
            <HelpCircle className="h-3.5 w-3.5 shrink-0 text-sky-400" />
            <span>Что это?</span>
            {explainOpen ? (
              <ChevronUp className="h-3.5 w-3.5 shrink-0 text-slate-400" />
            ) : (
              <ChevronDown className="h-3.5 w-3.5 shrink-0 text-slate-400" />
            )}
          </button>

          {filteredCards.length > 1 && (
            <button
              type="button"
              onClick={handleShuffleDeck}
              className="inline-flex min-h-[38px] cursor-pointer items-center gap-1.5 rounded-xl border border-slate-800 bg-slate-900/80 px-2.5 py-1.5 text-xs font-medium text-slate-200 transition hover:border-emerald-500/40 hover:text-emerald-300 sm:px-3"
            >
              <Shuffle className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
              <span>Перемешать</span>
            </button>
          )}

          {scopePool.some(
            (c) => !isCardDue(c, nowTs) || readScheduling(c, nowTs).reps > 0
          ) && (
            <button
              type="button"
              onClick={handleResetProgressInScope}
              className="inline-flex min-h-[38px] cursor-pointer items-center gap-1.5 rounded-xl border border-slate-800 bg-slate-900/80 px-2.5 py-1.5 text-xs font-medium text-slate-300 transition hover:border-amber-500/40 hover:text-amber-200 sm:px-3"
            >
              <RotateCw className="h-3.5 w-3.5 shrink-0 text-amber-400" />
              <span>Сбросить</span>
            </button>
          )}

          <button
            type="button"
            onClick={() => setShowCreateForm((prev) => !prev)}
            className="inline-flex min-h-[40px] cursor-pointer items-center justify-center gap-1.5 rounded-xl bg-emerald-600 px-3 py-2 text-xs font-semibold text-white transition hover:bg-emerald-500 sm:px-3.5"
          >
            <Plus className="h-4 w-4 shrink-0" />
            <span>Новая карточка</span>
          </button>
        </div>
      </header>

      {explainOpen && (
        <section className="space-y-2.5 rounded-2xl border border-sky-500/25 bg-slate-900/85 p-3.5 text-xs leading-relaxed text-slate-300 shadow-lg shadow-black/20 sm:p-4 sm:text-sm">
          <div className="flex items-start justify-between gap-2">
            <div className="flex items-center gap-2 font-semibold text-sky-200">
              <Sparkles className="h-4 w-4 shrink-0 text-sky-400" />
              <span>Что такое карточки и зачем они нужны?</span>
            </div>
            <button
              type="button"
              aria-label="Скрыть пояснение"
              onClick={() => setExplainOpen(false)}
              className="cursor-pointer rounded-lg p-1 text-slate-400 hover:bg-slate-800 hover:text-white"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          <p>
            <strong className="text-white">Учебные карточки</strong> — это
            тренажёр для долгой памяти по принципу{' '}
            <strong className="text-emerald-300">
              активного вспоминания и интервальных повторений
            </strong>
            , как в AnkiDroid. На лицевой стороне — вопрос, термин или формула,
            на обратной — ответ и пояснение.
          </p>

          <ul className="list-disc space-y-1 pl-5 text-xs text-slate-300 sm:text-[13px]">
            <li>
              <strong className="text-white">Не просто перечитываешь</strong>, а
              сначала сам пытаешься вспомнить ответ — мозг быстрее строит
              прочные связи.
            </li>
            <li>
              <strong className="text-white">
                Повторяешь ровно перед забыванием:
              </strong>{' '}
              если вспомнил легко, карточка вернётся через несколько дней; если
              забыл — через 10 минут или завтра.
            </li>
            <li>
              <strong className="text-white">
                Экономишь время перед контрольной и экзаменом:
              </strong>{' '}
              не тратишь часы на то, что уже знаешь железобетонно, а добиваешь
              слабые места.
            </li>
          </ul>
        </section>
      )}

      <div className="grid grid-cols-3 gap-2 sm:grid-cols-4">
        <div className="rounded-2xl border border-slate-800/80 bg-slate-900/60 px-2.5 py-2.5 sm:px-3">
          <p className="text-[11px] text-slate-400">Новые</p>
          <p className="mt-0.5 font-mono text-base font-bold text-sky-300 sm:text-lg">
            {newCount}
          </p>
        </div>

        <div className="rounded-2xl border border-slate-800/80 bg-slate-900/60 px-2.5 py-2.5 sm:px-3">
          <p className="text-[11px] text-slate-400">К повтору</p>
          <p className="mt-0.5 font-mono text-base font-bold text-amber-300 sm:text-lg">
            {dueCount}
          </p>
        </div>

        <div className="rounded-2xl border border-slate-800/80 bg-slate-900/60 px-2.5 py-2.5 sm:px-3">
          <p className="text-[11px] text-slate-400">Освоено</p>
          <p className="mt-0.5 font-mono text-base font-bold text-emerald-300 sm:text-lg">
            {learnedCount} / {scopePool.length}
          </p>
        </div>

        <div className="col-span-3 flex flex-col justify-center rounded-2xl border border-slate-800/80 bg-slate-900/60 px-3 py-2.5 sm:col-span-1">
          <div className="flex items-center justify-between gap-2 text-[11px] text-slate-400">
            <span className="truncate">Прогресс ({activeSubject})</span>
            <span className="shrink-0 font-mono font-semibold text-emerald-300">
              {masteryPercent}%
            </span>
          </div>
          <div className="mt-1.5 h-2 w-full overflow-hidden rounded-full bg-slate-950">
            <div
              className="h-full rounded-full bg-emerald-500 transition-all duration-300"
              style={{ width: `${masteryPercent}%` }}
            />
          </div>
        </div>
      </div>

      {showCreateForm && (
        <form
          onSubmit={handleCreateCard}
          className="grid gap-2.5 rounded-2xl border border-slate-800 bg-slate-900/75 p-3.5 sm:grid-cols-2 sm:p-4 lg:grid-cols-3"
        >
          <input
            type="text"
            value={subjectInput}
            onChange={(e) => setSubjectInput(e.target.value)}
            placeholder="Предмет (например, Физика)"
            className="h-11 rounded-xl border border-slate-800 bg-slate-950 px-3.5 text-sm text-white placeholder-slate-500 outline-none focus:border-emerald-500"
          />
          <input
            type="text"
            value={frontInput}
            onChange={(e) => setFrontInput(e.target.value)}
            placeholder="Вопрос или термин"
            className="h-11 rounded-xl border border-slate-800 bg-slate-950 px-3.5 text-sm text-white placeholder-slate-500 outline-none focus:border-emerald-500"
          />
          <div className="flex flex-col gap-2 sm:col-span-2 sm:flex-row lg:col-span-1">
            <input
              type="text"
              value={backInput}
              onChange={(e) => setBackInput(e.target.value)}
              placeholder="Ответ или определение"
              className="h-11 min-w-0 flex-1 rounded-xl border border-slate-800 bg-slate-950 px-3.5 text-sm text-white placeholder-slate-500 outline-none focus:border-emerald-500"
            />
            <button
              type="submit"
              disabled={!frontInput.trim() || !backInput.trim()}
              className="inline-flex h-11 shrink-0 cursor-pointer items-center justify-center rounded-xl bg-emerald-600 px-4 text-xs font-semibold text-white transition hover:bg-emerald-500 disabled:opacity-40"
            >
              Добавить
            </button>
          </div>
        </form>
      )}

      <div className="flex flex-col gap-2.5 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between">
        <div className="flex flex-wrap gap-1.5">
          {subjects.map((subj) => {
            const active = activeSubject === subj;
            return (
              <button
                key={subj}
                type="button"
                onClick={() => {
                  setSelectedSubject(subj);
                  setStudyIndex(0);
                  setFlipped(false);
                  setSelfCheckInput('');
                }}
                className={`min-h-[36px] cursor-pointer rounded-xl border px-3 py-1.5 text-xs font-medium transition ${
                  active
                    ? 'border-emerald-500/45 bg-emerald-500/15 text-emerald-200'
                    : 'border-slate-800 bg-slate-900/60 text-slate-400 hover:border-slate-700 hover:text-slate-200'
                }`}
              >
                {subj}
              </button>
            );
          })}
        </div>

        <button
          type="button"
          onClick={() => {
            setOnlyDue((prev) => !prev);
            setStudyIndex(0);
            setFlipped(false);
            setSelfCheckInput('');
          }}
          className={`inline-flex min-h-[38px] w-full cursor-pointer items-center justify-center gap-1.5 rounded-xl border px-3.5 py-1.5 text-xs font-medium transition sm:w-auto ${
            onlyDue
              ? 'border-emerald-500/45 bg-emerald-500/15 text-emerald-200'
              : 'border-slate-800 bg-slate-900/60 text-slate-400 hover:border-slate-700 hover:text-slate-200'
          }`}
        >
          <Layers className="h-3.5 w-3.5 text-emerald-400" />
          <span>{onlyDue ? 'Очередь к повтору' : 'Все карточки'}</span>
        </button>
      </div>

      {currentCard && currentSched ? (
        <div className="space-y-3.5 rounded-2xl border border-slate-800/90 bg-slate-900/70 p-3.5 sm:p-5">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-400">
            <div className="flex min-w-0 flex-wrap items-center gap-2">
              <span className="inline-flex max-w-full items-center gap-1.5 truncate rounded-lg border border-slate-800 bg-slate-950/80 px-2.5 py-1 text-emerald-300">
                <BookOpen className="h-3.5 w-3.5 shrink-0" />
                <span className="truncate">{currentCard.subjectName}</span>
              </span>
              <span
                className={`rounded-lg border px-2 py-0.5 text-[11px] font-medium ${
                  currentSched.reps === 0
                    ? 'border-sky-500/35 bg-sky-500/10 text-sky-200'
                    : isCardDue(currentCard, nowTs)
                      ? 'border-amber-500/35 bg-amber-500/10 text-amber-200'
                      : 'border-emerald-500/35 bg-emerald-500/10 text-emerald-200'
                }`}
              >
                {currentSched.reps === 0
                  ? 'Новая'
                  : isCardDue(currentCard, nowTs)
                    ? 'К повтору'
                    : `Интервал: ${formatIntervalLabel(currentSched.intervalDays)}`}
              </span>
            </div>

            <span className="font-mono text-xs">
              {safeIndex + 1} / {filteredCards.length}
            </span>
          </div>

          {editingId === currentCard.id ? (
            <form
              onSubmit={handleSaveEdit}
              className="space-y-2.5 rounded-2xl border border-emerald-500/30 bg-slate-950/85 p-4"
            >
              <input
                type="text"
                value={editSubject}
                onChange={(e) => setEditSubject(e.target.value)}
                placeholder="Предмет"
                className="h-11 w-full rounded-xl border border-slate-800 bg-slate-900 px-3 text-sm text-white outline-none focus:border-emerald-500"
              />
              <input
                type="text"
                value={editFront}
                onChange={(e) => setEditFront(e.target.value)}
                placeholder="Вопрос или термин"
                className="h-11 w-full rounded-xl border border-slate-800 bg-slate-900 px-3 text-sm text-white outline-none focus:border-emerald-500"
              />
              <textarea
                rows={3}
                value={editBack}
                onChange={(e) => setEditBack(e.target.value)}
                placeholder="Ответ"
                className="w-full rounded-xl border border-slate-800 bg-slate-900 p-3 text-sm text-white outline-none focus:border-emerald-500"
              />
              <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
                <button
                  type="button"
                  onClick={() => setEditingId(null)}
                  className="inline-flex min-h-[40px] cursor-pointer items-center justify-center gap-1 rounded-xl border border-slate-700 px-3 py-1.5 text-xs text-slate-300 hover:text-white"
                >
                  <X className="h-3.5 w-3.5" />
                  <span>Отмена</span>
                </button>
                <button
                  type="submit"
                  className="inline-flex min-h-[40px] cursor-pointer items-center justify-center gap-1 rounded-xl bg-emerald-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-emerald-500"
                >
                  <Check className="h-3.5 w-3.5" />
                  <span>Сохранить</span>
                </button>
              </div>
            </form>
          ) : (
            <>
              <button
                type="button"
                onClick={() => setFlipped((prev) => !prev)}
                className="flex min-h-[180px] w-full cursor-pointer flex-col items-center justify-center rounded-2xl border border-slate-800 bg-slate-950/85 p-4 text-center transition hover:border-emerald-500/40 sm:min-h-[220px] sm:p-6"
              >
                <span className="mb-2 text-[11px] font-medium uppercase tracking-wider text-slate-500">
                  {flipped ? 'Ответ' : 'Вопрос / термин'}
                </span>
                <p className="max-w-3xl whitespace-pre-wrap break-words text-sm font-medium leading-relaxed text-white sm:text-base">
                  {flipped ? currentCard.back : currentCard.front}
                </p>
                <span className="mt-4 inline-flex items-center gap-1.5 text-xs text-slate-400">
                  <RotateCw className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
                  <span>
                    {flipped
                      ? 'Нажми, чтобы вернуться к вопросу'
                      : 'Нажми, чтобы показать ответ (или Space)'}
                  </span>
                </span>
              </button>

              {!flipped && (
                <div className="flex flex-col gap-2 sm:flex-row">
                  <input
                    type="text"
                    value={selfCheckInput}
                    onChange={(e) => setSelfCheckInput(e.target.value)}
                    placeholder="Напиши ответ для самопроверки (необязательно)..."
                    className="h-11 min-w-0 flex-1 rounded-xl border border-slate-800 bg-slate-950 px-3.5 text-xs text-white placeholder-slate-500 outline-none focus:border-emerald-500 sm:text-sm"
                  />
                  <button
                    type="button"
                    onClick={() => setFlipped(true)}
                    className="inline-flex h-11 shrink-0 cursor-pointer items-center justify-center gap-1.5 rounded-xl border border-emerald-500/40 bg-emerald-500/15 px-4 text-xs font-semibold text-emerald-200 transition hover:bg-emerald-500/25"
                  >
                    <Eye className="h-4 w-4 text-emerald-400" />
                    <span>Показать ответ</span>
                  </button>
                </div>
              )}

              {flipped && selfCheckInput.trim() && (
                <div className="rounded-xl border border-slate-800 bg-slate-950/60 px-3.5 py-2.5 text-xs text-slate-300">
                  <span className="font-semibold text-slate-400">
                    Твой ответ:{' '}
                  </span>
                  <span className="break-words">{selfCheckInput.trim()}</span>
                </div>
              )}
            </>
          )}

          {flipped && !editingId ? (
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              <button
                type="button"
                onClick={() => handleRateCard('again')}
                className="flex min-h-[50px] cursor-pointer flex-col items-center justify-center rounded-xl border border-rose-500/35 bg-rose-950/25 px-3 py-2 text-rose-200 transition hover:bg-rose-950/45"
              >
                <span className="text-xs font-semibold">1 · Снова</span>
                <span className="font-mono text-[11px] text-rose-300/80">
                  {getRatingHint(currentCard, 'again', nowTs)}
                </span>
              </button>

              <button
                type="button"
                onClick={() => handleRateCard('hard')}
                className="flex min-h-[50px] cursor-pointer flex-col items-center justify-center rounded-xl border border-amber-500/35 bg-amber-950/25 px-3 py-2 text-amber-200 transition hover:bg-amber-950/45"
              >
                <span className="text-xs font-semibold">2 · Трудно</span>
                <span className="font-mono text-[11px] text-amber-300/80">
                  {getRatingHint(currentCard, 'hard', nowTs)}
                </span>
              </button>

              <button
                type="button"
                onClick={() => handleRateCard('good')}
                className="flex min-h-[50px] cursor-pointer flex-col items-center justify-center rounded-xl border border-emerald-500/40 bg-emerald-600/25 px-3 py-2 text-emerald-100 transition hover:bg-emerald-600/35"
              >
                <span className="text-xs font-semibold">3 · Хорошо</span>
                <span className="font-mono text-[11px] text-emerald-300">
                  {getRatingHint(currentCard, 'good', nowTs)}
                </span>
              </button>

              <button
                type="button"
                onClick={() => handleRateCard('easy')}
                className="flex min-h-[50px] cursor-pointer flex-col items-center justify-center rounded-xl border border-sky-500/35 bg-sky-950/25 px-3 py-2 text-sky-200 transition hover:bg-sky-950/45"
              >
                <span className="text-xs font-semibold">4 · Легко</span>
                <span className="font-mono text-[11px] text-sky-300/80">
                  {getRatingHint(currentCard, 'easy', nowTs)}
                </span>
              </button>
            </div>
          ) : (
            !editingId && (
              <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                <button
                  type="button"
                  onClick={() => handleRateCard('good')}
                  className="inline-flex min-h-[42px] w-full cursor-pointer items-center justify-center gap-1.5 rounded-xl bg-emerald-600 px-4 py-2 text-xs font-semibold text-white transition hover:bg-emerald-500 sm:w-auto"
                >
                  <CheckCircle2 className="h-4 w-4 shrink-0" />
                  <span>
                    Уже знаю ({getRatingHint(currentCard, 'good', nowTs)})
                  </span>
                </button>
              </div>
            )
          )}

          <div className="flex items-center justify-end gap-2 border-t border-slate-800/80 pt-2.5">
            <button
              type="button"
              onClick={startEditCurrent}
              className="inline-flex min-h-[40px] flex-1 cursor-pointer items-center justify-center gap-1.5 rounded-xl border border-slate-800 bg-slate-950/70 px-3 py-2 text-xs text-slate-300 transition hover:border-emerald-500/40 hover:text-emerald-300 sm:flex-initial"
            >
              <Pencil className="h-3.5 w-3.5" />
              <span>Изменить</span>
            </button>

            <button
              type="button"
              onClick={() => handleDeleteCard(currentCard.id)}
              className="inline-flex min-h-[40px] flex-1 cursor-pointer items-center justify-center gap-1.5 rounded-xl border border-slate-800 bg-slate-950/70 px-3 py-2 text-xs text-slate-400 transition hover:border-rose-500/40 hover:text-rose-300 sm:flex-initial"
            >
              <Trash2 className="h-3.5 w-3.5" />
              <span>Удалить</span>
            </button>
          </div>
        </div>
      ) : (
        <div className="space-y-2 rounded-2xl border border-dashed border-slate-800 bg-slate-900/40 p-6 text-center text-sm text-slate-400 sm:p-8">
          {onlyDue && scopePool.length > 0 ? (
            <>
              <p className="font-medium text-emerald-300">
                На сегодня все карточки в очереди повторены!
              </p>
              <p className="text-xs text-slate-400">
                Переключи режим на «Все карточки», чтобы повторить любую карточку
                вне очереди, или создай новую.
              </p>
            </>
          ) : (
            <p>
              Карточек пока нет. Создай вручную или попроси{' '}
              <span className="font-medium text-emerald-300">Priority AI</span>{' '}
              сделать карточки по теме.
            </p>
          )}
        </div>
      )}
    </div>
  );
}