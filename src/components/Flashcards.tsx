import { useEffect, useMemo, useState, type FormEvent } from 'react';
import {
  BookOpen,
  CheckCircle2,
  Layers,
  Plus,
  RotateCw,
  Trash2,
} from 'lucide-react';
import {
  loadFlashcardsFromStorage,
  saveFlashcardsToStorage,
} from '../services/aiAssistant';
import type { FlashcardItem } from '../types';

function getNowTimestamp(): number {
  return new Date().getTime();
}

export default function Flashcards() {
  const [cards, setCards] = useState<FlashcardItem[]>(() =>
    loadFlashcardsFromStorage()
  );
  const [selectedSubject, setSelectedSubject] = useState<string>('Все');
  const [onlyReview, setOnlyReview] = useState(false);

  const [studyIndex, setStudyIndex] = useState(0);
  const [flipped, setFlipped] = useState(false);

  const [frontInput, setFrontInput] = useState('');
  const [backInput, setBackInput] = useState('');
  const [subjectInput, setSubjectInput] = useState('');
  const [showCreateForm, setShowCreateForm] = useState(false);

  useEffect(() => {
    const syncFromStorage = () => {
      setCards(loadFlashcardsFromStorage());
      setStudyIndex(0);
      setFlipped(false);
    };
    window.addEventListener('priority:data-updated', syncFromStorage);
    window.addEventListener('storage', syncFromStorage);
    return () => {
      window.removeEventListener('priority:data-updated', syncFromStorage);
      window.removeEventListener('storage', syncFromStorage);
    };
  }, []);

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

  const filteredCards = useMemo(() => {
    return cards.filter((c) => {
      if (activeSubject !== 'Все' && c.subjectName !== activeSubject) {
        return false;
      }
      if (onlyReview && !c.needsReview) {
        return false;
      }
      return true;
    });
  }, [cards, activeSubject, onlyReview]);

  const safeIndex =
    filteredCards.length === 0 ? 0 : studyIndex % filteredCards.length;
  const currentCard = filteredCards[safeIndex] ?? null;

  const updateCards = (next: FlashcardItem[]) => {
    setCards(next);
    saveFlashcardsToStorage(next);
  };

  const handleCreateCard = (e: FormEvent) => {
    e.preventDefault();
    const front = frontInput.trim();
    const back = backInput.trim();
    if (!front || !back) return;

    const now = getNowTimestamp();
    const created: FlashcardItem = {
      id: `fc-${now}-${Math.random().toString(36).slice(2, 6)}`,
      front,
      back,
      subjectName: subjectInput.trim() || 'Общее',
      source: 'manual',
      needsReview: true,
      createdAt: now,
    };

    updateCards([created, ...cards]);
    setFrontInput('');
    setBackInput('');
    setFlipped(false);
    setStudyIndex(0);
  };

  const handleMarkCard = (needsReview: boolean) => {
    if (!currentCard) return;
    const updated = cards.map((c) =>
      c.id === currentCard.id ? { ...c, needsReview } : c
    );
    updateCards(updated);
    setFlipped(false);
    setStudyIndex((prev) => prev + 1);
  };

  const handleDeleteCard = (id: string) => {
    const next = cards.filter((c) => c.id !== id);
    updateCards(next);
    setFlipped(false);
    setStudyIndex(0);
  };

  const reviewCount = useMemo(
    () => cards.filter((c) => c.needsReview).length,
    [cards]
  );

  return (
    <div className="mx-auto max-w-6xl space-y-3.5 px-1 sm:space-y-4 sm:px-2 md:px-1">
      <header className="flex flex-col gap-2.5 pl-10 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between sm:gap-3 sm:pl-12 md:pl-0">
        <div className="min-w-0">
          <h1 className="text-xl font-bold tracking-tight text-white sm:text-2xl">
            Карточки
          </h1>
          <p className="text-xs text-slate-400 sm:text-sm">
            Термины, формулы и разбор вопросов из тестов Priority AI · На
            повтор: {reviewCount}
          </p>
        </div>

        <button
          type="button"
          onClick={() => setShowCreateForm((prev) => !prev)}
          className="inline-flex min-h-[40px] w-full cursor-pointer items-center justify-center gap-2 rounded-xl border border-slate-700/90 bg-slate-900 px-3.5 py-2 text-xs font-medium text-slate-200 transition hover:border-emerald-500/40 hover:text-emerald-300 sm:w-auto"
        >
          <Plus className="h-4 w-4 text-emerald-400" />
          <span>Новая карточка</span>
        </button>
      </header>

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
            setOnlyReview((prev) => !prev);
            setStudyIndex(0);
            setFlipped(false);
          }}
          className={`inline-flex min-h-[36px] w-full cursor-pointer items-center justify-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-medium transition sm:w-auto ${
            onlyReview
              ? 'border-emerald-500/45 bg-emerald-500/15 text-emerald-200'
              : 'border-slate-800 bg-slate-900/60 text-slate-400 hover:border-slate-700 hover:text-slate-200'
          }`}
        >
          <Layers className="h-3.5 w-3.5 text-emerald-400" />
          <span>Только на повтор</span>
        </button>
      </div>

      {currentCard ? (
        <div className="space-y-3.5 rounded-2xl border border-slate-800/90 bg-slate-900/70 p-3.5 sm:p-5">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-400">
            <span className="inline-flex max-w-full items-center gap-1.5 truncate rounded-lg border border-slate-800 bg-slate-950/80 px-2.5 py-1 text-emerald-300">
              <BookOpen className="h-3.5 w-3.5 shrink-0" />
              <span className="truncate">{currentCard.subjectName}</span>
            </span>
            <span>
              Карточка {safeIndex + 1} из {filteredCards.length}
            </span>
          </div>

          <button
            type="button"
            onClick={() => setFlipped((prev) => !prev)}
            className="flex min-h-[175px] w-full cursor-pointer flex-col items-center justify-center rounded-2xl border border-slate-800 bg-slate-950/85 p-4 text-center transition hover:border-emerald-500/40 sm:min-h-[200px] sm:p-6"
          >
            <span className="mb-2 text-[11px] uppercase tracking-wider text-slate-500">
              {flipped ? 'Ответ' : 'Вопрос / термин'}
            </span>
            <p className="max-w-3xl whitespace-pre-wrap break-words text-sm font-medium text-white sm:text-base">
              {flipped ? currentCard.back : currentCard.front}
            </p>
            <span className="mt-4 inline-flex items-center gap-1.5 text-xs text-slate-400">
              <RotateCw className="h-3.5 w-3.5 text-emerald-400" />
              <span>Нажми, чтобы перевернуть</span>
            </span>
          </button>

          <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between">
            <div className="grid grid-cols-2 gap-2 sm:flex sm:flex-wrap">
              <button
                type="button"
                onClick={() => handleMarkCard(true)}
                className="min-h-[40px] cursor-pointer rounded-xl border border-amber-500/35 bg-amber-950/25 px-3.5 py-2 text-xs font-medium text-amber-200 transition hover:bg-amber-950/45 sm:px-4"
              >
                Повторить позже
              </button>
              <button
                type="button"
                onClick={() => handleMarkCard(false)}
                className="inline-flex min-h-[40px] cursor-pointer items-center justify-center gap-1.5 rounded-xl bg-emerald-600 px-3.5 py-2 text-xs font-semibold text-white transition hover:bg-emerald-500 sm:px-4"
              >
                <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                <span>Выучил</span>
              </button>
            </div>

            <button
              type="button"
              onClick={() => handleDeleteCard(currentCard.id)}
              className="inline-flex min-h-[40px] w-full cursor-pointer items-center justify-center gap-1.5 rounded-xl border border-slate-800 bg-slate-950/70 px-3 py-2 text-xs text-slate-400 transition hover:border-rose-500/40 hover:text-rose-300 sm:w-auto"
            >
              <Trash2 className="h-3.5 w-3.5" />
              <span>Удалить</span>
            </button>
          </div>
        </div>
      ) : (
        <div className="rounded-2xl border border-dashed border-slate-800 bg-slate-900/40 p-6 text-center text-sm text-slate-400 sm:p-8">
          Карточек пока нет. Создай вручную или пройди тест в{' '}
          <span className="font-medium text-emerald-300">Priority AI</span> и
          отправь вопросы сюда.
        </div>
      )}
    </div>
  );
}