import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type ClipboardEvent,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import {
  BookOpen,
  Check,
  CheckCircle2,
  Copy,
  Cpu,
  FileQuestion,
  History,
  ImagePlus,
  Layers,
  MessageSquarePlus,
  Mic,
  Pencil,
  RotateCcw,
  Search,
  Send,
  Settings,
  Sparkles,
  Square,
  Trash2,
  X,
} from 'lucide-react';
import { supabase } from '../lib/supabase';
import {
  addFlashcardsBatch,
  createNewAiChatSession,
  deleteAiChatSessionFromSupabase,
  getAvailableAiProviders,
  isPersistableChatSession,
  loadLocalAiChatSessions,
  loadSelectedAiProvider,
  resolveSupabaseUserId,
  sanitizeChatTitle,
  saveLocalAiChatSessions,
  saveSelectedAiProvider,
  sendAiMessage,
  syncAiChatSessions,
  upsertAiChatSessionToSupabase,
  type AiProviderId,
  type AttachedImagePayload,
} from '../services/aiAssistant';
import type {
  AiChatImagePreview,
  AiChatMessageItem,
  AiChatSession,
  AiQuizPayload,
} from '../types';

interface PendingAttachment extends AttachedImagePayload {
  id: string;
  previewUrl: string;
}

interface SpeechRecognitionResultLike {
  isFinal?: boolean;
  0?: { transcript?: string };
}

interface SpeechRecognitionInstance {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  onresult:
    | ((event: {
        resultIndex?: number;
        results: ArrayLike<SpeechRecognitionResultLike>;
      }) => void)
    | null;
  onerror: ((event: { error?: string }) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
}

type SpeechRecognitionConstructor = new () => SpeechRecognitionInstance;

interface TabSessionSnapshot {
  userKey: string;
  draftSession: AiChatSession;
  activeSessionId: string;
  showStartMenu: boolean;
}

const AI_DRAFT_PROMPT_STORAGE_KEY = 'priority_ai_draft_prompt_v1';
const CACHED_ACTIVE_USER_KEY = 'priority_active_user_v1';
const TAB_SNAPSHOT_STORAGE_KEY = 'priority_ai_tab_snapshot_v1';
const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
const MAX_IMAGES_PER_MESSAGE = 6;

let msgSeq = 0;

function getNowMs(): number {
  return new Date().getTime();
}

function makeMsgId(prefix: 'u' | 'a' | 'img'): string {
  msgSeq += 1;
  return `${prefix}-${msgSeq}-${Math.random().toString(36).slice(2, 7)}`;
}

function consumePendingAiPrompt(): string {
  try {
    const raw = window.localStorage.getItem(AI_DRAFT_PROMPT_STORAGE_KEY);
    if (raw && raw.trim()) {
      window.localStorage.removeItem(AI_DRAFT_PROMPT_STORAGE_KEY);
      return raw.trim();
    }
  } catch {
    // ignore
  }
  return '';
}

function getSpeechRecognitionCtor(): SpeechRecognitionConstructor | null {
  if (typeof window === 'undefined') return null;
  const win = window as unknown as {
    SpeechRecognition?: SpeechRecognitionConstructor;
    webkitSpeechRecognition?: SpeechRecognitionConstructor;
  };
  return win.SpeechRecognition || win.webkitSpeechRecognition || null;
}

function joinSpeechParts(base: string, spoken: string): string {
  const cleanBase = base.trim();
  const cleanSpoken = spoken.trim();
  if (!cleanBase) return cleanSpoken;
  if (!cleanSpoken) return cleanBase;
  return `${cleanBase} ${cleanSpoken}`;
}

function formatChatText(text: string): string {
  return text
    .replace(/\r\n/g, '\n')
    .replace(/\\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n');
}

function renderInlineFormatted(text: string) {
  const tokenPattern =
    /(==[^=\n]+==|!![^!\n]+!!|~~[^~\n]+~~|\^\^[^^\n]+\^\^|`[^`]+`|\*\*[^*]+\*\*|\*[^*\n]+\*|_[^_\n]+_)/g;
  const parts = text.split(tokenPattern);

  return parts.map((part, idx) => {
    if (!part) return null;

    if (part.startsWith('==') && part.endsWith('==') && part.length >= 4) {
      return (
        <span
          key={idx}
          className="rounded-md border border-emerald-400/35 bg-emerald-500/20 px-1.5 py-0.5 font-semibold text-emerald-200"
        >
          {part.slice(2, -2)}
        </span>
      );
    }

    if (part.startsWith('!!') && part.endsWith('!!') && part.length >= 4) {
      return (
        <span
          key={idx}
          className="rounded-md border border-rose-400/45 bg-rose-500/20 px-1.5 py-0.5 font-semibold text-rose-200"
        >
          {part.slice(2, -2)}
        </span>
      );
    }

    if (part.startsWith('~~') && part.endsWith('~~') && part.length >= 4) {
      return (
        <span
          key={idx}
          className="rounded-md border border-amber-400/35 bg-amber-500/20 px-1.5 py-0.5 font-semibold text-amber-200"
        >
          {part.slice(2, -2)}
        </span>
      );
    }

    if (part.startsWith('^^') && part.endsWith('^^') && part.length >= 4) {
      return (
        <span
          key={idx}
          className="rounded-md border border-sky-400/35 bg-sky-500/20 px-1.5 py-0.5 font-semibold text-sky-200"
        >
          {part.slice(2, -2)}
        </span>
      );
    }

    if (part.startsWith('`') && part.endsWith('`') && part.length >= 2) {
      return (
        <code
          key={idx}
          className="rounded-md border border-slate-700 bg-[#050811] px-1.5 py-0.5 font-mono text-xs font-medium text-emerald-300"
        >
          {part.slice(1, -1)}
        </code>
      );
    }

    if (part.startsWith('**') && part.endsWith('**') && part.length >= 4) {
      return (
        <strong key={idx} className="font-semibold text-white">
          {part.slice(2, -2)}
        </strong>
      );
    }

    if (
      (part.startsWith('*') && part.endsWith('*') && part.length >= 3) ||
      (part.startsWith('_') && part.endsWith('_') && part.length >= 3)
    ) {
      return (
        <em key={idx} className="italic text-slate-200">
          {part.slice(1, -1)}
        </em>
      );
    }

    return <span key={idx}>{part}</span>;
  });
}

function CodeBlockWindow({ code, lang }: { code: string; lang: string }) {
  const [copied, setCopied] = useState(false);

  const handleCopyCode = async () => {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      // ignore
    }
  };

  return (
    <div className="my-3 overflow-hidden rounded-xl border border-slate-700 bg-[#050811]">
      <div className="flex items-center justify-between border-b border-slate-800 bg-slate-900 px-3 py-1.5 text-xs text-slate-400">
        <span className="font-mono font-semibold uppercase tracking-wider text-emerald-400">
          {lang || 'код'}
        </span>
        <button
          type="button"
          onClick={() => void handleCopyCode()}
          className="inline-flex cursor-pointer items-center gap-1 rounded-md px-2 py-0.5 text-xs font-medium text-slate-200 transition hover:bg-slate-800 hover:text-white"
        >
          {copied ? (
            <>
              <Check className="h-3.5 w-3.5 text-emerald-400" />
              <span className="text-emerald-300">Скопировано</span>
            </>
          ) : (
            <>
              <Copy className="h-3.5 w-3.5" />
              <span>Копировать</span>
            </>
          )}
        </button>
      </div>
      <pre className="overflow-x-auto p-3 font-mono text-xs leading-relaxed text-emerald-100">
        <code>{code}</code>
      </pre>
    </div>
  );
}

function FormattedAiText({ rawText }: { rawText: string }) {
  const normalized = formatChatText(rawText);
  const blocks = useMemo(() => {
    const result: Array<
      | { type: 'code'; lang: string; code: string }
      | { type: 'text'; content: string }
    > = [];
    const codeRegex = /```([a-zA-Z0-9_-]*)\n?([\s\S]*?)```/g;
    let lastIndex = 0;
    let match: RegExpExecArray | null;

    while ((match = codeRegex.exec(normalized)) !== null) {
      if (match.index > lastIndex) {
        result.push({
          type: 'text',
          content: normalized.slice(lastIndex, match.index),
        });
      }
      result.push({
        type: 'code',
        lang: (match[1] || '').trim(),
        code: (match[2] || '').replace(/\n+$/, ''),
      });
      lastIndex = match.index + match[0].length;
    }

    if (lastIndex < normalized.length) {
      result.push({
        type: 'text',
        content: normalized.slice(lastIndex),
      });
    }

    return result;
  }, [normalized]);

  return (
    <div className="space-y-2.5 break-words text-sm leading-relaxed">
      {blocks.map((block, bIdx) => {
        if (block.type === 'code') {
          return (
            <CodeBlockWindow
              key={`code-${bIdx}`}
              code={block.code}
              lang={block.lang}
            />
          );
        }

        const lines = block.content.split('\n');
        const elements: ReactNode[] = [];
        let i = 0;

        while (i < lines.length) {
          const line = lines[i];
          const trimmed = line.trim();

          if (!trimmed) {
            i += 1;
            continue;
          }

          if (/^###\s+/.test(trimmed)) {
            elements.push(
              <h4
                key={`h4-${bIdx}-${i}`}
                className="pt-1 text-sm font-bold text-white sm:text-base"
              >
                {renderInlineFormatted(trimmed.replace(/^###\s+/, ''))}
              </h4>
            );
            i += 1;
            continue;
          }

          if (/^##\s+/.test(trimmed)) {
            elements.push(
              <h3
                key={`h3-${bIdx}-${i}`}
                className="pt-1 text-base font-bold text-emerald-300 sm:text-lg"
              >
                {renderInlineFormatted(trimmed.replace(/^##\s+/, ''))}
              </h3>
            );
            i += 1;
            continue;
          }

          if (/^#\s+/.test(trimmed)) {
            elements.push(
              <h2
                key={`h2-${bIdx}-${i}`}
                className="pt-1 text-lg font-bold text-white sm:text-xl"
              >
                {renderInlineFormatted(trimmed.replace(/^#\s+/, ''))}
              </h2>
            );
            i += 1;
            continue;
          }

          if (/^>\s?/.test(trimmed)) {
            const quoteLines: string[] = [];
            while (i < lines.length && /^>\s?/.test(lines[i].trim())) {
              quoteLines.push(lines[i].trim().replace(/^>\s?/, ''));
              i += 1;
            }
            elements.push(
              <blockquote
                key={`bq-${bIdx}-${i}`}
                className="rounded-r-xl border-l-2 border-emerald-400 bg-slate-900 px-3.5 py-2 italic text-slate-100"
              >
                {quoteLines.map((ql, qIdx) => (
                  <p key={qIdx}>{renderInlineFormatted(ql)}</p>
                ))}
              </blockquote>
            );
            continue;
          }

          if (/^\d+\.\s+/.test(trimmed)) {
            const items: string[] = [];
            while (i < lines.length && /^\d+\.\s+/.test(lines[i].trim())) {
              items.push(lines[i].trim().replace(/^\d+\.\s+/, ''));
              i += 1;
            }
            elements.push(
              <ol
                key={`ol-${bIdx}-${i}`}
                className="list-decimal space-y-1 pl-5 text-slate-100"
              >
                {items.map((item, idx) => (
                  <li key={idx}>{renderInlineFormatted(item)}</li>
                ))}
              </ol>
            );
            continue;
          }

          if (/^[-*•]\s+/.test(trimmed)) {
            const items: string[] = [];
            while (i < lines.length && /^[-*•]\s+/.test(lines[i].trim())) {
              items.push(lines[i].trim().replace(/^[-*•]\s+/, ''));
              i += 1;
            }
            elements.push(
              <ul
                key={`ul-${bIdx}-${i}`}
                className="list-disc space-y-1 pl-5 text-slate-100"
              >
                {items.map((item, idx) => (
                  <li key={idx}>{renderInlineFormatted(item)}</li>
                ))}
              </ul>
            );
            continue;
          }

          elements.push(
            <p key={`p-${bIdx}-${i}`} className="whitespace-pre-line text-slate-100">
              {renderInlineFormatted(line)}
            </p>
          );
          i += 1;
        }

        return (
          <div key={`txt-${bIdx}`} className="space-y-2">
            {elements}
          </div>
        );
      })}
    </div>
  );
}

function readCachedUserId(): string | null {
  try {
    const raw = window.localStorage.getItem(CACHED_ACTIVE_USER_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { id?: unknown };
    return typeof parsed.id === 'string' && parsed.id.trim()
      ? parsed.id
      : null;
  } catch {
    return null;
  }
}

function loadTabSnapshot(expectedUserKey: string): TabSessionSnapshot | null {
  try {
    const raw = window.sessionStorage.getItem(TAB_SNAPSHOT_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as TabSessionSnapshot;
    if (
      !parsed ||
      parsed.userKey !== expectedUserKey ||
      !parsed.draftSession ||
      typeof parsed.draftSession.id !== 'string' ||
      typeof parsed.activeSessionId !== 'string'
    ) {
      return null;
    }
    return {
      userKey: parsed.userKey,
      draftSession: parsed.draftSession,
      activeSessionId: parsed.activeSessionId,
      showStartMenu: Boolean(parsed.showStartMenu),
    };
  } catch {
    return null;
  }
}

function saveTabSnapshot(snapshot: TabSessionSnapshot): void {
  try {
    window.sessionStorage.setItem(
      TAB_SNAPSHOT_STORAGE_KEY,
      JSON.stringify(snapshot)
    );
  } catch {
    // ignore
  }
}

function readFileAsAttachment(file: File): Promise<PendingAttachment> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = typeof reader.result === 'string' ? reader.result : '';
      const commaIdx = result.indexOf(',');
      if (commaIdx === -1) {
        reject(new Error('Не удалось прочитать изображение.'));
        return;
      }
      resolve({
        id: makeMsgId('img'),
        previewUrl: result,
        base64Data: result.slice(commaIdx + 1),
        mimeType: file.type || 'image/jpeg',
        fileName: file.name || 'photo.jpg',
      });
    };
    reader.onerror = () => reject(new Error('Ошибка чтения файла изображения.'));
    reader.readAsDataURL(file);
  });
}

function InteractiveQuizBlock({
  quiz,
  onCreatedFlashcards,
  onRequestFeedback,
  disabled = false,
}: {
  quiz: AiQuizPayload;
  onCreatedFlashcards: (count: number) => void;
  onRequestFeedback?: (feedbackPrompt: string) => void;
  disabled?: boolean;
}) {
  const [selected, setSelected] = useState<Record<string, number>>({});
  const [submitted, setSubmitted] = useState(false);
  const [savedCount, setSavedCount] = useState<number | null>(null);

  const totalQuestions = quiz.questions.length;

  const correctCount = useMemo(() => {
    return quiz.questions.reduce((acc, q) => {
      return acc + (selected[q.id] === q.correctIndex ? 1 : 0);
    }, 0);
  }, [quiz.questions, selected]);

  const handleSelectOption = (questionId: string, optionIndex: number) => {
    if (submitted) return;
    setSelected((prev) => ({ ...prev, [questionId]: optionIndex }));
  };

  const handleCheckQuiz = () => {
    setSubmitted(true);
  };

  const handleMakeFlashcards = () => {
    const cardsToAdd = quiz.questions.map((q) => {
      const chosenIdx = selected[q.id];
      const chosenText =
        typeof chosenIdx === 'number' ? q.options[chosenIdx] : 'Не выбрано';
      const rightText = q.options[q.correctIndex] ?? '';
      const backParts = [`Ответ: ${rightText}`];
      if (submitted && chosenIdx !== q.correctIndex) {
        backParts.push(`Выбор в тесте: ${chosenText}`);
      }
      if (q.explanation) {
        backParts.push(q.explanation);
      }
      return {
        front: q.question,
        back: backParts.join('\n'),
        subjectName: quiz.subjectName || quiz.title,
        source: 'quiz' as const,
        needsReview: submitted ? chosenIdx !== q.correctIndex : true,
      };
    });

    const created = addFlashcardsBatch(cardsToAdd);
    setSavedCount(created.length);
    onCreatedFlashcards(created.length);
  };

  const handleAskFeedback = () => {
    if (!onRequestFeedback || !submitted) return;

    const details = quiz.questions
      .map((q, idx) => {
        const chosenIdx = selected[q.id];
        const userAnswer =
          typeof chosenIdx === 'number'
            ? (q.options[chosenIdx] ?? 'Не выбрано')
            : 'Не выбрано';
        const correctAnswer = q.options[q.correctIndex] ?? 'Не указан';
        const isOk = chosenIdx === q.correctIndex;

        return [
          `${idx + 1}. Вопрос: ${q.question}`,
          `   - Ответ пользователя: ${userAnswer} (${isOk ? 'верно' : 'ошибка'})`,
          `   - Правильный ответ: ${correctAnswer}`,
        ].join('\n');
      })
      .join('\n');

    const prompt = [
      `Разбери результаты теста «${quiz.title}» (${correctCount} из ${totalQuestions}).`,
      `Скажи по делу:`,
      `- где именно я ошибся и почему;`,
      `- что уже норм и закреплено;`,
      `- какие стороны стоит подтянуть дальше.`,
      ``,
      details,
    ].join('\n');

    onRequestFeedback(prompt);
  };

  return (
    <div className="w-full space-y-3 rounded-2xl border border-emerald-500/40 bg-slate-900 p-3 shadow-lg shadow-black/35 sm:space-y-3.5 sm:p-5">
      <div className="flex items-center justify-between gap-2 border-b border-slate-800 pb-2.5">
        <h3 className="min-w-0 break-words text-sm font-bold text-white sm:text-base">
          {quiz.title}
        </h3>
        {submitted && (
          <span className="shrink-0 rounded-lg border border-emerald-400/45 bg-emerald-500/20 px-2.5 py-1 font-mono text-xs font-bold text-emerald-200">
            {correctCount} / {totalQuestions}
          </span>
        )}
      </div>

      <div className="space-y-3 sm:space-y-3.5">
        {quiz.questions.map((q, qIdx) => {
          const picked = selected[q.id];
          return (
            <div
              key={q.id}
              className="space-y-2 rounded-xl border border-slate-800 bg-[#050811] p-2.5 sm:space-y-2.5 sm:p-3.5"
            >
              <p className="break-words text-[13px] font-semibold leading-snug text-white sm:text-sm">
                {qIdx + 1}. {q.question}
              </p>

              <div className="space-y-1.5 sm:space-y-2">
                {q.options.map((opt, optIdx) => {
                  const isPicked = picked === optIdx;
                  const isRight = optIdx === q.correctIndex;

                  let styleClass =
                    'border-slate-800 bg-slate-900 text-slate-100 hover:border-slate-600';
                  if (!submitted && isPicked) {
                    styleClass =
                      'border-emerald-400 bg-emerald-500/20 text-white font-medium';
                  } else if (submitted && isRight) {
                    styleClass =
                      'border-emerald-400 bg-emerald-500/20 text-emerald-100 font-medium';
                  } else if (submitted && isPicked && !isRight) {
                    styleClass =
                      'border-rose-400/70 bg-rose-950/75 text-rose-200';
                  }

                  return (
                    <button
                      key={`${q.id}-opt-${optIdx}`}
                      type="button"
                      disabled={submitted}
                      onClick={() => handleSelectOption(q.id, optIdx)}
                      className={`flex min-h-[42px] w-full cursor-pointer items-center justify-between gap-2 rounded-xl border px-3 py-2 text-left text-[13px] leading-snug transition disabled:cursor-default sm:px-3.5 sm:text-sm ${styleClass}`}
                    >
                      <span className="min-w-0 break-words">{opt}</span>
                      {submitted && isRight && (
                        <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-400" />
                      )}
                    </button>
                  );
                })}
              </div>

              {submitted && q.explanation && (
                <p className="break-words rounded-lg border border-slate-800 bg-slate-900 px-3 py-2 text-xs leading-relaxed text-slate-300 sm:text-[13px]">
                  {q.explanation}
                </p>
              )}
            </div>
          );
        })}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-800 pt-3">
        <div className="flex w-full flex-wrap items-center gap-2 sm:w-auto">
          {!submitted ? (
            <button
              type="button"
              disabled={Object.keys(selected).length === 0}
              onClick={handleCheckQuiz}
              className="inline-flex min-h-[38px] flex-1 cursor-pointer items-center justify-center gap-1.5 rounded-xl bg-emerald-500 px-3.5 py-1.5 text-xs font-bold text-slate-950 transition hover:bg-emerald-400 disabled:opacity-40 sm:flex-initial"
            >
              <Check className="h-4 w-4" />
              <span>Проверить</span>
            </button>
          ) : (
            <>
              {onRequestFeedback && (
                <button
                  type="button"
                  disabled={disabled}
                  onClick={handleAskFeedback}
                  className="inline-flex min-h-[38px] flex-1 cursor-pointer items-center justify-center gap-1.5 rounded-xl border border-emerald-400/50 bg-emerald-500/20 px-3 py-1.5 text-xs font-semibold text-emerald-200 transition hover:bg-emerald-500/30 disabled:opacity-40 sm:flex-initial sm:px-3.5"
                >
                  <Sparkles className="h-4 w-4 text-emerald-300" />
                  <span>Разбор ошибок</span>
                </button>
              )}

              <button
                type="button"
                onClick={() => {
                  setSubmitted(false);
                  setSelected({});
                }}
                className="inline-flex min-h-[38px] cursor-pointer items-center justify-center gap-1.5 rounded-xl border border-slate-700 bg-[#050811] px-3 py-1.5 text-xs font-medium text-slate-200 transition hover:border-slate-500 hover:text-white"
              >
                <RotateCcw className="h-4 w-4" />
                <span>Ещё раз</span>
              </button>
            </>
          )}

          <button
            type="button"
            onClick={handleMakeFlashcards}
            className="inline-flex min-h-[38px] cursor-pointer items-center justify-center gap-1.5 rounded-xl border border-slate-700 bg-[#050811] px-3 py-1.5 text-xs font-medium text-slate-100 transition hover:border-emerald-400/50 hover:text-emerald-200"
          >
            <Layers className="h-4 w-4 text-emerald-400" />
            <span>
              {savedCount !== null ? `В карточках (${savedCount})` : 'В карточки'}
            </span>
          </button>
        </div>

        {submitted && (
          <span className="font-mono text-xs font-bold text-emerald-300">
            {correctCount} / {totalQuestions}
          </span>
        )}
      </div>
    </div>
  );
}

export default function AiAssistant() {
  const providers = useMemo(() => getAvailableAiProviders(), []);
  const defaultProvider = useMemo(() => loadSelectedAiProvider(), []);
  const initialUserId = useMemo(() => readCachedUserId(), []);
  const initialUserKey = initialUserId || 'guest';

  const initialSnapshot = useMemo(
    () => loadTabSnapshot(initialUserKey),
    [initialUserKey]
  );

  const [initialDraftPrompt] = useState<string>(() => consumePendingAiPrompt());

  const [userId, setUserId] = useState<string | null>(initialUserId);
  const [savedSessions, setSavedSessions] = useState<AiChatSession[]>(() =>
    loadLocalAiChatSessions(initialUserId).filter(isPersistableChatSession)
  );

  const [draftSession, setDraftSession] = useState<AiChatSession>(
    () => initialSnapshot?.draftSession ?? createNewAiChatSession(defaultProvider)
  );
  const [activeSessionId, setActiveSessionId] = useState<string>(
    () => initialSnapshot?.activeSessionId ?? draftSession.id
  );

  const [showStartMenu, setShowStartMenu] = useState<boolean>(() =>
    initialDraftPrompt ? false : (initialSnapshot?.showStartMenu ?? true)
  );

  const activeSession = useMemo(() => {
    if (draftSession.id === activeSessionId) {
      return draftSession;
    }
    return (
      savedSessions.find((s) => s.id === activeSessionId) ?? draftSession
    );
  }, [draftSession, activeSessionId, savedSessions]);

  const currentProvider: AiProviderId =
    activeSession?.provider ?? defaultProvider;

  const [settingsOpen, setSettingsOpen] = useState(false);
  const [drawerTab, setDrawerTab] = useState<'provider' | 'history'>('history');
  const [popoverTopPx, setPopoverTopPx] = useState<number>(0);
  const [searchQuery, setSearchQuery] = useState('');

  const [editingChatId, setEditingChatId] = useState<string | null>(null);
  const [editingTitleValue, setEditingTitleValue] = useState('');
  const [confirmDeleteChatId, setConfirmDeleteChatId] = useState<string | null>(
    null
  );
  const [copiedMsgId, setCopiedMsgId] = useState<string | null>(null);

  const [input, setInput] = useState<string>(() => initialDraftPrompt);
  const [attachments, setAttachments] = useState<PendingAttachment[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [isRecording, setIsRecording] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const containerRef = useRef<HTMLDivElement | null>(null);
  const popoverRef = useRef<HTMLDivElement | null>(null);
  const controlsRef = useRef<HTMLDivElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const promptInputRef = useRef<HTMLInputElement | null>(null);
  const chatScrollRef = useRef<HTMLDivElement | null>(null);
  const recognitionRef = useRef<SpeechRecognitionInstance | null>(null);
  const voiceManualStopRef = useRef(true);
  const voiceBaseInputRef = useRef('');
  const voiceFinalChunksRef = useRef<string[]>([]);

  const isSpeechSupported = useMemo(() => Boolean(getSpeechRecognitionCtor()), []);

  useEffect(() => {
    if (!initialDraftPrompt) return;
    const timer = window.setTimeout(() => {
      promptInputRef.current?.focus();
    }, 60);
    return () => window.clearTimeout(timer);
  }, [initialDraftPrompt]);

  useEffect(() => {
    saveTabSnapshot({
      userKey: userId || 'guest',
      draftSession,
      activeSessionId,
      showStartMenu,
    });
  }, [userId, draftSession, activeSessionId, showStartMenu]);

  useEffect(() => {
    if (!settingsOpen) return;

    const updatePopoverPosition = () => {
      const containerEl = containerRef.current;
      const controlsEl = controlsRef.current;
      if (!containerEl || !controlsEl) return;

      const cRect = containerEl.getBoundingClientRect();
      const kRect = controlsEl.getBoundingClientRect();
      const desiredTop = kRect.top - cRect.top;
      const maxTop = Math.max(0, cRect.height - 260);
      const clampedTop = Math.max(0, Math.min(desiredTop, maxTop));
      setPopoverTopPx(clampedTop);
    };

    updatePopoverPosition();
    window.addEventListener('scroll', updatePopoverPosition, { passive: true });
    window.addEventListener('resize', updatePopoverPosition);

    const handleOutsidePointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (!target) return;
      if (
        popoverRef.current?.contains(target) ||
        controlsRef.current?.contains(target)
      ) {
        return;
      }
      setSettingsOpen(false);
      setConfirmDeleteChatId(null);
    };

    const handleEscape = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') {
        setSettingsOpen(false);
        setConfirmDeleteChatId(null);
      }
    };

    document.addEventListener('pointerdown', handleOutsidePointerDown);
    document.addEventListener('keydown', handleEscape);
    return () => {
      window.removeEventListener('scroll', updatePopoverPosition);
      window.removeEventListener('resize', updatePopoverPosition);
      document.removeEventListener('pointerdown', handleOutsidePointerDown);
      document.removeEventListener('keydown', handleEscape);
    };
  }, [settingsOpen]);

  useEffect(() => {
    return () => {
      voiceManualStopRef.current = true;
      recognitionRef.current?.stop();
      recognitionRef.current = null;
    };
  }, []);

  useEffect(() => {
    let active = true;

    const hydrateForUser = async (
      uid: string | null,
      accountChanged: boolean
    ) => {
      setUserId(uid);
      if (accountChanged) {
        try {
          window.sessionStorage.removeItem(TAB_SNAPSHOT_STORAGE_KEY);
        } catch {
          // ignore
        }
        const fresh = createNewAiChatSession(loadSelectedAiProvider());
        setDraftSession(fresh);
        setActiveSessionId(fresh.id);
        setShowStartMenu(true);
      }

      const localList = loadLocalAiChatSessions(uid).filter(
        isPersistableChatSession
      );
      if (!active) return;
      setSavedSessions(localList);

      const synced = await syncAiChatSessions(uid, localList);
      if (!active) return;
      setSavedSessions(synced.filter(isPersistableChatSession));
    };

    void resolveSupabaseUserId(initialUserId).then((resolved) =>
      hydrateForUser(resolved, Boolean(resolved && resolved !== initialUserId))
    );

    const authSub = supabase?.auth.onAuthStateChange((_event, session) => {
      const nextUid = session?.user?.id ?? readCachedUserId();
      void hydrateForUser(nextUid, Boolean(nextUid && nextUid !== userId));
    });

    return () => {
      active = false;
      authSub?.data.subscription.unsubscribe();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const el = chatScrollRef.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
  }, [activeSession?.messages.length, isLoading, showStartMenu]);

  const stopVoiceRecording = (focusInputAfter = false) => {
    voiceManualStopRef.current = true;
    const inst = recognitionRef.current;
    recognitionRef.current = null;
    setIsRecording(false);
    if (inst) {
      try {
        inst.stop();
      } catch {
        // ignore
      }
    }
    if (focusInputAfter) {
      promptInputRef.current?.focus();
    }
  };

  const startVoiceSession = (SpeechCtor: SpeechRecognitionConstructor) => {
    const recognition = new SpeechCtor();
    recognition.lang = 'ru-RU';
    recognition.interimResults = true;
    recognition.continuous = true;

    recognition.onresult = (event) => {
      if (voiceManualStopRef.current) return;

      let interimTranscript = '';
      const sessionFinals: string[] = [];

      for (let i = 0; i < event.results.length; i += 1) {
        const res = event.results[i];
        const piece = (res?.[0]?.transcript ?? '').trim();
        if (!piece) continue;
        if (res?.isFinal) {
          sessionFinals.push(piece);
        } else {
          interimTranscript = interimTranscript
            ? `${interimTranscript} ${piece}`
            : piece;
        }
      }

      const combinedSessionText = joinSpeechParts(
        joinSpeechParts('', voiceFinalChunksRef.current.join(' ')),
        joinSpeechParts(sessionFinals.join(' '), interimTranscript)
      );

      setInput(joinSpeechParts(voiceBaseInputRef.current, combinedSessionText));
    };

    recognition.onerror = (event) => {
      if (voiceManualStopRef.current || event?.error === 'aborted') {
        return;
      }
      if (
        event?.error === 'not-allowed' ||
        event?.error === 'service-not-allowed'
      ) {
        voiceManualStopRef.current = true;
        recognitionRef.current = null;
        setIsRecording(false);
        setError(
          'Доступ к микрофону запрещён — разреши его в настройках браузера.'
        );
        return;
      }
      if (event?.error === 'no-speech') {
        return;
      }
      setError('Не удалось распознать голос. Попробуй ещё раз.');
    };

    recognition.onend = () => {
      if (voiceManualStopRef.current) {
        setIsRecording(false);
        recognitionRef.current = null;
        return;
      }

      setInput((currentVal) => {
        const prefix = joinSpeechParts(voiceBaseInputRef.current, '');
        const delta = currentVal.startsWith(prefix)
          ? currentVal.slice(prefix.length).trim()
          : '';
        if (delta) {
          voiceFinalChunksRef.current = [delta];
        }
        return currentVal;
      });

      try {
        const nextInst = startVoiceSession(SpeechCtor);
        recognitionRef.current = nextInst;
        nextInst.start();
      } catch {
        voiceManualStopRef.current = true;
        recognitionRef.current = null;
        setIsRecording(false);
      }
    };

    return recognition;
  };

  const handleToggleVoice = () => {
    if (isLoading) return;

    if (isRecording) {
      stopVoiceRecording(true);
      return;
    }

    const SpeechCtor = getSpeechRecognitionCtor();
    if (!SpeechCtor) {
      setError('Голосовой ввод не поддерживается этим браузером.');
      return;
    }

    setError(null);
    setShowStartMenu(false);
    voiceManualStopRef.current = false;
    voiceBaseInputRef.current = input.trim();
    voiceFinalChunksRef.current = [];

    try {
      const recognition = startVoiceSession(SpeechCtor);
      recognitionRef.current = recognition;
      setIsRecording(true);
      recognition.start();
    } catch {
      voiceManualStopRef.current = true;
      recognitionRef.current = null;
      setIsRecording(false);
      setError('Не удалось запустить микрофон.');
    }
  };

  const persistSessionIfValid = (
    session: AiChatSession,
    baseList: readonly AiChatSession[]
  ) => {
    if (!isPersistableChatSession(session)) {
      if (draftSession.id === session.id) {
        setDraftSession(session);
      }
      return;
    }

    const existsInSaved = baseList.some((s) => s.id === session.id);
    const nextList = (
      existsInSaved
        ? baseList.map((s) => (s.id === session.id ? session : s))
        : [session, ...baseList]
    )
      .filter(isPersistableChatSession)
      .sort((a, b) => b.updatedAt - a.updatedAt);

    setSavedSessions(nextList);
    saveLocalAiChatSessions(userId, nextList);
    if (userId) {
      void upsertAiChatSessionToSupabase(userId, session);
    }
  };

  const openDrawer = (tab: 'history' | 'provider') => {
    setConfirmDeleteChatId(null);
    if (settingsOpen && drawerTab === tab) {
      setSettingsOpen(false);
    } else {
      const containerEl = containerRef.current;
      const controlsEl = controlsRef.current;
      if (containerEl && controlsEl) {
        const cRect = containerEl.getBoundingClientRect();
        const kRect = controlsEl.getBoundingClientRect();
        const desiredTop = kRect.top - cRect.top;
        const maxTop = Math.max(0, cRect.height - 260);
        setPopoverTopPx(Math.max(0, Math.min(desiredTop, maxTop)));
      }
      setDrawerTab(tab);
      setSettingsOpen(true);
    }
  };

  const applyProviderChange = (
    nextProvider: AiProviderId,
    updatedAtMs: number
  ) => {
    saveSelectedAiProvider(nextProvider);
    setError(null);
    setSettingsOpen(false);

    if (!activeSession) return;
    const updatedSession: AiChatSession = {
      ...activeSession,
      provider: nextProvider,
      updatedAt: updatedAtMs,
    };

    if (draftSession.id === updatedSession.id) {
      setDraftSession(updatedSession);
    }
    if (isPersistableChatSession(updatedSession)) {
      persistSessionIfValid(updatedSession, savedSessions);
    }
  };

  const handleCreateNewChat = () => {
    if (isLoading) return;
    stopVoiceRecording(false);
    const fresh = createNewAiChatSession(currentProvider);
    setDraftSession(fresh);
    setActiveSessionId(fresh.id);
    setShowStartMenu(true);
    setEditingChatId(null);
    setConfirmDeleteChatId(null);
    setSettingsOpen(false);
    setAttachments([]);
    setInput('');
    setError(null);
  };

  const handleQuickPreset = (
    presetText: string,
    options?: { openFilePicker?: boolean }
  ) => {
    if (isLoading) return;
    stopVoiceRecording(false);
    const fresh = createNewAiChatSession(currentProvider);
    setDraftSession(fresh);
    setActiveSessionId(fresh.id);
    setShowStartMenu(false);
    setSettingsOpen(false);
    setError(null);
    setInput(presetText);

    if (options?.openFilePicker) {
      window.setTimeout(() => {
        fileInputRef.current?.click();
      }, 60);
    } else {
      window.setTimeout(() => {
        promptInputRef.current?.focus();
      }, 60);
    }
  };

  const handleDeleteChat = (targetId: string) => {
    if (isLoading) return;
    if (editingChatId === targetId) {
      setEditingChatId(null);
    }
    setConfirmDeleteChatId(null);

    const remaining = savedSessions.filter((s) => s.id !== targetId);
    setSavedSessions(remaining);
    saveLocalAiChatSessions(userId, remaining);
    void deleteAiChatSessionFromSupabase(userId, targetId);

    if (activeSessionId === targetId) {
      const fresh = createNewAiChatSession(currentProvider);
      setDraftSession(fresh);
      setActiveSessionId(fresh.id);
      setShowStartMenu(true);
    }
  };

  const handleCopyMessage = async (msgId: string, rawText: string) => {
    const cleanText = formatChatText(rawText);
    try {
      await navigator.clipboard.writeText(cleanText);
      setCopiedMsgId(msgId);
      window.setTimeout(() => {
        setCopiedMsgId((prev) => (prev === msgId ? null : prev));
      }, 1800);
    } catch {
      setError('Не удалось скопировать ответ в буфер обмена.');
    }
  };

  const startRenameChat = (chatItem: AiChatSession) => {
    setConfirmDeleteChatId(null);
    setEditingChatId(chatItem.id);
    setEditingTitleValue(chatItem.title);
  };

  const saveRenameChat = (chatId: string, updatedAtMs: number) => {
    const trimmed = sanitizeChatTitle(editingTitleValue);
    setEditingChatId(null);
    if (!trimmed) return;

    const target =
      savedSessions.find((s) => s.id === chatId) ??
      (draftSession.id === chatId ? draftSession : null);
    if (!target) return;

    const updated: AiChatSession = {
      ...target,
      title: trimmed,
      updatedAt: updatedAtMs,
    };

    if (draftSession.id === chatId) {
      setDraftSession(updated);
    }
    persistSessionIfValid(updated, savedSessions);
  };

  const handleRenameKeyDown = (
    e: KeyboardEvent<HTMLInputElement>,
    chatId: string
  ) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      saveRenameChat(chatId, getNowMs());
    } else if (e.key === 'Escape') {
      e.preventDefault();
      setEditingChatId(null);
    }
  };

  const attachImageFiles = async (files: readonly File[]) => {
    if (files.length === 0) return;

    const remainingSlots = MAX_IMAGES_PER_MESSAGE - attachments.length;
    if (remainingSlots <= 0) {
      setError(
        `Можно прикрепить не более ${MAX_IMAGES_PER_MESSAGE} фото за одно сообщение.`
      );
      return;
    }

    const candidates = Array.from(files).slice(0, remainingSlots);
    const nextItems: PendingAttachment[] = [];
    let validationError: string | null = null;

    if (files.length > remainingSlots) {
      validationError = `Добавлено первых ${remainingSlots} фото (лимит — ${MAX_IMAGES_PER_MESSAGE} за раз).`;
    }

    for (const file of candidates) {
      if (!file.type.startsWith('image/')) {
        validationError =
          'Можно прикреплять только изображения (JPG, PNG, WEBP).';
        continue;
      }
      if (file.size > MAX_IMAGE_BYTES) {
        validationError = `Файл «${file.name || 'фото'}» больше 8 МБ — пропущен.`;
        continue;
      }
      try {
        const prepared = await readFileAsAttachment(file);
        nextItems.push(prepared);
      } catch (err) {
        validationError =
          err instanceof Error ? err.message : 'Не удалось загрузить фото.';
      }
    }

    if (nextItems.length > 0) {
      setAttachments((prev) => [...prev, ...nextItems]);
      setShowStartMenu(false);
    }
    setError(validationError);
  };

  const removeAttachment = (id: string) => {
    setAttachments((prev) => prev.filter((item) => item.id !== id));
  };

  const handleFileInputChange = async (e: ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files ? Array.from(e.target.files) : [];
    e.target.value = '';
    if (files.length === 0) return;
    await attachImageFiles(files);
  };

  const handlePaste = async (e: ClipboardEvent<HTMLInputElement>) => {
    const items = e.clipboardData?.items;
    if (!items) return;
    const pastedFiles: File[] = [];
    for (const item of items) {
      if (item.type.startsWith('image/')) {
        const file = item.getAsFile();
        if (file) pastedFiles.push(file);
      }
    }
    if (pastedFiles.length > 0) {
      e.preventDefault();
      await attachImageFiles(pastedFiles);
    }
  };

  const handleSend = async (textToSend?: string, stampedAt?: number) => {
    const rawSource = typeof textToSend === 'string' ? textToSend : input;
    const trimmedText = rawSource.trim();
    const currentAttachments =
      typeof textToSend === 'string' ? [] : attachments;

    if ((!trimmedText && currentAttachments.length === 0) || isLoading) return;

    stopVoiceRecording(false);
    setShowStartMenu(false);
    const sentTime = typeof stampedAt === 'number' ? stampedAt : getNowMs();
    const baseSession =
      activeSession ?? createNewAiChatSession(loadSelectedAiProvider());

    const displayUserText =
      trimmedText ||
      (currentAttachments.length > 1
        ? `Распознай текст со всех фото (${currentAttachments.length} шт.) и сделай краткий пересказ`
        : 'Распознай текст с фото и сделай краткий пересказ');

    const previewImages: AiChatImagePreview[] = currentAttachments.map(
      (img) => ({
        previewUrl: img.previewUrl,
        fileName: img.fileName,
      })
    );

    const userMsg: AiChatMessageItem = {
      id: makeMsgId('u'),
      role: 'user',
      text: displayUserText,
      images: previewImages.length > 0 ? previewImages : undefined,
      createdAt: sentTime,
    };

    const messagesWithUser = [...baseSession.messages, userMsg];
    const hasCustomTitle =
      Boolean(baseSession.title) && baseSession.title !== 'Новый чат';

    const sessionWithUser: AiChatSession = {
      ...baseSession,
      title: hasCustomTitle ? baseSession.title : 'Новый чат',
      messages: messagesWithUser,
      updatedAt: sentTime,
    };

    setActiveSessionId(sessionWithUser.id);
    if (draftSession.id === sessionWithUser.id) {
      setDraftSession(sessionWithUser);
    }
    if (isPersistableChatSession(sessionWithUser)) {
      persistSessionIfValid(sessionWithUser, savedSessions);
    }

    if (typeof textToSend !== 'string') {
      setInput('');
      setAttachments([]);
    }
    setError(null);
    setIsLoading(true);

    try {
      const payloadImages: AttachedImagePayload[] = currentAttachments.map(
        (img) => ({
          base64Data: img.base64Data,
          mimeType: img.mimeType,
          fileName: img.fileName,
        })
      );

      const result = await sendAiMessage(
        displayUserText,
        messagesWithUser.map((m) => ({
          role: m.role,
          text: m.text,
          quiz: m.quiz ?? null,
        })),
        baseSession.provider,
        payloadImages
      );

      const replyTime = getNowMs();
      const assistantMsg: AiChatMessageItem = {
        id: makeMsgId('a'),
        role: 'assistant',
        text: result.reply,
        quiz: result.quiz ?? undefined,
        appliedLogs: result.appliedLogs,
        createdAt: replyTime,
      };

      const finalMessages = [...messagesWithUser, assistantMsg];
      const aiTitle = sanitizeChatTitle(result.title);
      const nextTitle = hasCustomTitle
        ? sessionWithUser.title
        : aiTitle || 'Диалог без названия';

      const finalSession: AiChatSession = {
        ...sessionWithUser,
        title: nextTitle,
        messages: finalMessages,
        updatedAt: replyTime,
      };

      if (draftSession.id === finalSession.id) {
        setDraftSession(finalSession);
      }
      persistSessionIfValid(finalSession, savedSessions);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Не удалось получить ответ от ИИ.'
      );
    } finally {
      setIsLoading(false);
    }
  };

  const filteredSessions = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return savedSessions;
    return savedSessions.filter((s) => {
      if (s.title.toLowerCase().includes(q)) return true;
      return s.messages.some((m) => m.text.toLowerCase().includes(q));
    });
  }, [savedSessions, searchQuery]);

  const messagesToRender = activeSession?.messages ?? [];
  const lastAssistantMsgId = useMemo(() => {
    for (let i = messagesToRender.length - 1; i >= 0; i -= 1) {
      if (messagesToRender[i].role === 'assistant') {
        return messagesToRender[i].id;
      }
    }
    return null;
  }, [messagesToRender]);

  const currentProviderLabel =
    providers.find((p) => p.id === currentProvider)?.label ?? currentProvider;

  const activeHeaderTitle =
    activeSession?.title && activeSession.title !== 'Новый чат'
      ? activeSession.title
      : '';

  const renderControlButtons = () => (
    <div
      ref={controlsRef}
      className="flex items-center gap-1.5 rounded-xl border border-slate-700/90 bg-slate-900 p-1 md:flex-col md:p-1.5"
    >
      <button
        type="button"
        onClick={() => openDrawer('history')}
        aria-expanded={settingsOpen && drawerTab === 'history'}
        title="История чатов"
        className={`flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg border transition ${
          settingsOpen && drawerTab === 'history'
            ? 'border-emerald-400 bg-emerald-500/20 text-emerald-200'
            : 'border-slate-800 bg-[#050811] text-slate-200 hover:border-emerald-400/50 hover:text-emerald-300'
        }`}
      >
        <History className="h-4 w-4" />
      </button>

      <button
        type="button"
        onClick={handleCreateNewChat}
        title="Новый чат"
        className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg border border-slate-800 bg-[#050811] text-slate-200 transition hover:border-emerald-400/50 hover:text-emerald-300"
      >
        <MessageSquarePlus className="h-4 w-4" />
      </button>

      <button
        type="button"
        onClick={() => openDrawer('provider')}
        aria-expanded={settingsOpen && drawerTab === 'provider'}
        title="Выбор модели"
        className={`flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg border transition ${
          settingsOpen && drawerTab === 'provider'
            ? 'border-emerald-400 bg-emerald-500/20 text-emerald-200'
            : 'border-slate-800 bg-[#050811] text-slate-200 hover:border-emerald-400/50 hover:text-emerald-300'
        }`}
      >
        <Settings className="h-4 w-4" />
      </button>

      <button
        type="button"
        onClick={() => setShowStartMenu((prev) => !prev)}
        title={showStartMenu ? 'Скрыть меню сценариев' : 'С чего начнём'}
        className={`flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg border transition ${
          showStartMenu
            ? 'border-emerald-400 bg-emerald-500/20 text-emerald-200'
            : 'border-slate-800 bg-[#050811] text-slate-200 hover:border-emerald-400/50 hover:text-emerald-300'
        }`}
      >
        <Sparkles className="h-4 w-4" />
      </button>
    </div>
  );

  return (
    <div
      ref={containerRef}
      className="mx-auto flex w-full max-w-5xl flex-col gap-3 pb-28"
    >
      <div className="flex w-full items-center justify-between gap-2 px-0.5 md:hidden">
        {renderControlButtons()}
        {activeHeaderTitle && !showStartMenu && (
          <span className="max-w-[180px] truncate text-xs font-semibold text-white">
            {activeHeaderTitle}
          </span>
        )}
      </div>

      <div className="relative flex w-full flex-col gap-3 md:flex-row md:items-start md:gap-4">
        <aside className="hidden shrink-0 md:sticky md:top-20 md:block">
          {renderControlButtons()}
        </aside>

        {settingsOpen && (
          <div
            ref={popoverRef}
            style={{ top: `${popoverTopPx}px` }}
            className="absolute left-1 z-30 w-[min(20rem,calc(100vw-2rem))] rounded-2xl border border-slate-700 bg-slate-900 p-3 shadow-2xl shadow-black/75 md:left-14"
          >
            <div className="mb-2.5 flex items-center justify-between gap-2 border-b border-slate-800 pb-2">
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => setDrawerTab('history')}
                  className={`inline-flex h-7 cursor-pointer items-center gap-1 rounded-lg px-2.5 text-xs font-semibold transition ${
                    drawerTab === 'history'
                      ? 'bg-emerald-500/20 text-emerald-200 border border-emerald-400/40'
                      : 'text-slate-400 hover:text-white'
                  }`}
                >
                  <History className="h-3.5 w-3.5" />
                  <span>Чаты</span>
                </button>
                <button
                  type="button"
                  onClick={() => setDrawerTab('provider')}
                  className={`inline-flex h-7 cursor-pointer items-center gap-1 rounded-lg px-2.5 text-xs font-semibold transition ${
                    drawerTab === 'provider'
                      ? 'bg-emerald-500/20 text-emerald-200 border border-emerald-400/40'
                      : 'text-slate-400 hover:text-white'
                  }`}
                >
                  <Cpu className="h-3.5 w-3.5" />
                  <span>Модель</span>
                </button>
              </div>
              <button
                type="button"
                aria-label="Закрыть"
                onClick={() => setSettingsOpen(false)}
                className="cursor-pointer rounded-lg p-1 text-slate-400 hover:bg-slate-800 hover:text-white"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {drawerTab === 'provider' ? (
              <div className="space-y-1.5">
                {providers.map((p) => {
                  const selected = p.id === currentProvider;
                  return (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() => applyProviderChange(p.id, getNowMs())}
                      className={`w-full cursor-pointer rounded-xl border px-3 py-2 text-left transition ${
                        selected
                          ? 'border-emerald-400/60 bg-emerald-500/20 text-white'
                          : 'border-slate-800 bg-[#050811] text-slate-200 hover:border-slate-600'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2 text-xs font-semibold">
                        <span>{p.label}</span>
                        {!p.configured && (
                          <span className="text-[10px] font-medium text-amber-300">
                            нет ключа
                          </span>
                        )}
                      </div>
                      <p className="mt-0.5 text-[11px] text-slate-500">
                        {p.networkHint}
                      </p>
                    </button>
                  );
                })}
              </div>
            ) : (
              <div className="space-y-2">
                <div className="relative">
                  <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-slate-500" />
                  <input
                    type="text"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="Поиск по чатам..."
                    className="h-8 w-full rounded-xl border border-slate-800 bg-[#050811] pr-7 pl-8 text-xs text-white placeholder-slate-500 outline-none focus:border-emerald-400"
                  />
                  {searchQuery && (
                    <button
                      type="button"
                      aria-label="Сбросить поиск"
                      onClick={() => setSearchQuery('')}
                      className="absolute top-1/2 right-2 -translate-y-1/2 cursor-pointer text-slate-500 hover:text-slate-200"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>

                <div className="max-h-56 space-y-1.5 overflow-y-auto [-ms-overflow-style:none] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
                  {filteredSessions.length === 0 ? (
                    <p className="rounded-xl border border-dashed border-slate-800 p-3 text-center text-xs text-slate-500">
                      Сохранённых чатов пока нет
                    </p>
                  ) : (
                    filteredSessions.map((chatItem) => {
                      const isCurrent = chatItem.id === activeSession?.id;
                      const isRenaming = editingChatId === chatItem.id;
                      const isConfirmingDelete =
                        confirmDeleteChatId === chatItem.id;
                      const chatProvLabel =
                        providers.find((p) => p.id === chatItem.provider)
                          ?.label ?? chatItem.provider;

                      return (
                        <div
                          key={chatItem.id}
                          className={`rounded-xl border px-2.5 py-2 transition ${
                            isCurrent
                              ? 'border-emerald-400/60 bg-emerald-500/20 text-white'
                              : 'border-slate-800 bg-[#050811] text-slate-200 hover:border-slate-600'
                          }`}
                        >
                          {isRenaming ? (
                            <div className="flex min-w-0 flex-1 items-center gap-1">
                              <input
                                type="text"
                                value={editingTitleValue}
                                onChange={(e) =>
                                  setEditingTitleValue(e.target.value)
                                }
                                onKeyDown={(e) =>
                                  handleRenameKeyDown(e, chatItem.id)
                                }
                                autoFocus
                                className="h-7 min-w-0 flex-1 rounded-lg border border-emerald-400 bg-slate-900 px-2 text-xs text-white outline-none"
                              />
                              <button
                                type="button"
                                aria-label="Сохранить название"
                                onClick={() =>
                                  saveRenameChat(chatItem.id, getNowMs())
                                }
                                className="cursor-pointer rounded-lg p-1 text-emerald-400 hover:bg-slate-800"
                              >
                                <Check className="h-4 w-4" />
                              </button>
                            </div>
                          ) : isConfirmingDelete ? (
                            <div className="flex items-center justify-between gap-2 text-xs">
                              <span className="truncate font-medium text-rose-200">
                                Удалить чат?
                              </span>
                              <div className="flex shrink-0 items-center gap-1">
                                <button
                                  type="button"
                                  disabled={isLoading}
                                  onClick={() => handleDeleteChat(chatItem.id)}
                                  className="cursor-pointer rounded-lg bg-rose-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-rose-500 disabled:opacity-40"
                                >
                                  Да
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setConfirmDeleteChatId(null)}
                                  className="cursor-pointer rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1 text-[11px] text-slate-200 hover:text-white"
                                >
                                  Нет
                                </button>
                              </div>
                            </div>
                          ) : (
                            <div className="flex items-center justify-between gap-1">
                              <button
                                type="button"
                                onClick={() => {
                                  setConfirmDeleteChatId(null);
                                  setActiveSessionId(chatItem.id);
                                  setShowStartMenu(false);
                                  setSettingsOpen(false);
                                  setError(null);
                                }}
                                className="min-w-0 flex-1 cursor-pointer text-left"
                              >
                                <p className="truncate text-xs font-semibold">
                                  {chatItem.title}
                                </p>
                                <p className="truncate text-[10px] text-slate-500">
                                  {chatProvLabel}
                                </p>
                              </button>

                              <button
                                type="button"
                                aria-label="Переименовать чат"
                                onClick={() => startRenameChat(chatItem)}
                                className="shrink-0 cursor-pointer rounded-lg p-1 text-slate-400 hover:bg-slate-800 hover:text-white"
                              >
                                <Pencil className="h-3.5 w-3.5" />
                              </button>

                              <button
                                type="button"
                                aria-label="Удалить чат"
                                disabled={isLoading}
                                onClick={() =>
                                  setConfirmDeleteChatId(chatItem.id)
                                }
                                className="shrink-0 cursor-pointer rounded-lg p-1 text-slate-400 hover:bg-rose-950/60 hover:text-rose-200 disabled:opacity-40"
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </button>
                            </div>
                          )}
                        </div>
                      );
                    })
                  )}
                </div>
              </div>
            )}
          </div>
        )}

        <div className="min-w-0 flex-1">
          {showStartMenu ? (
            <div className="flex flex-col justify-between gap-4 rounded-2xl border border-slate-800 bg-slate-900 p-3.5 shadow-lg shadow-black/30 sm:p-5">
              <div className="space-y-3.5">
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-400/45 bg-emerald-500/15 px-2.5 py-0.5 text-[11px] font-semibold text-emerald-200">
                      <Sparkles className="h-3.5 w-3.5 text-emerald-300" />
                      <span>{currentProviderLabel}</span>
                    </span>
                    <h2 className="mt-2 text-lg font-bold text-white sm:text-xl">
                      С чего начнём?
                    </h2>
                    <p className="mt-1 text-xs text-slate-400 sm:text-sm">
                      Выбери сценарий или сразу напиши запрос в строке внизу.
                    </p>
                  </div>
                  <button
                    type="button"
                    aria-label="Закрыть меню"
                    onClick={() => setShowStartMenu(false)}
                    className="flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-lg border border-slate-800 bg-[#050811] text-slate-400 transition hover:text-white"
                  >
                    <X className="h-4 w-4" />
                  </button>
                </div>

                <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
                  <button
                    type="button"
                    onClick={() =>
                      handleQuickPreset(
                        'Разбери тему простыми словами, по шагам и без воды: '
                      )
                    }
                    className="flex cursor-pointer flex-col items-start gap-2 rounded-2xl border border-slate-800 bg-[#050811] p-3.5 text-left transition hover:border-emerald-400/60 hover:bg-slate-950"
                  >
                    <BookOpen className="h-5 w-5 text-emerald-400" />
                    <div>
                      <p className="text-xs font-bold text-white sm:text-sm">
                        Разобрать тему
                      </p>
                      <p className="mt-0.5 text-[11px] text-slate-400">
                        Понятный разбор теории или задачи
                      </p>
                    </div>
                  </button>

                  <button
                    type="button"
                    onClick={() =>
                      handleQuickPreset(
                        'Сделай короткий тест по теме с вариантами ответа и пояснениями: '
                      )
                    }
                    className="flex cursor-pointer flex-col items-start gap-2 rounded-2xl border border-slate-800 bg-[#050811] p-3.5 text-left transition hover:border-emerald-400/60 hover:bg-slate-950"
                  >
                    <FileQuestion className="h-5 w-5 text-emerald-400" />
                    <div>
                      <p className="text-xs font-bold text-white sm:text-sm">
                        Мини-тест
                      </p>
                      <p className="mt-0.5 text-[11px] text-slate-400">
                        Проверка знаний и карточки
                      </p>
                    </div>
                  </button>

                  <button
                    type="button"
                    onClick={() =>
                      handleQuickPreset('', { openFilePicker: true })
                    }
                    className="flex cursor-pointer flex-col items-start gap-2 rounded-2xl border border-slate-800 bg-[#050811] p-3.5 text-left transition hover:border-emerald-400/60 hover:bg-slate-950"
                  >
                    <ImagePlus className="h-5 w-5 text-emerald-400" />
                    <div>
                      <p className="text-xs font-bold text-white sm:text-sm">
                        Загрузить фото
                      </p>
                      <p className="mt-0.5 text-[11px] text-slate-400">
                        Расписание, конспект или ДЗ
                      </p>
                    </div>
                  </button>
                </div>
              </div>
            </div>
          ) : (
            <div ref={chatScrollRef} className="w-full space-y-4 py-1">
              {messagesToRender.map((msg) => {
                const isLastAssistant =
                  msg.role === 'assistant' && msg.id === lastAssistantMsgId;
                const isCopied = copiedMsgId === msg.id;

                if (msg.role === 'assistant') {
                  return (
                    <div
                      key={msg.id}
                      className="w-full rounded-2xl border border-slate-800/90 bg-slate-900/85 p-3.5 text-sm leading-relaxed text-slate-100 sm:p-4"
                    >
                      <FormattedAiText rawText={msg.text} />

                      {msg.quiz && (
                        <div className="mt-3">
                          <InteractiveQuizBlock
                            quiz={msg.quiz}
                            disabled={isLoading}
                            onRequestFeedback={(feedbackPrompt) => {
                              void handleSend(feedbackPrompt, getNowMs());
                            }}
                            onCreatedFlashcards={(count) => {
                              setError(null);
                              if (
                                activeSession &&
                                isPersistableChatSession(activeSession)
                              ) {
                                const updated: AiChatSession = {
                                  ...activeSession,
                                  updatedAt: getNowMs(),
                                };
                                persistSessionIfValid(updated, savedSessions);
                              }
                              void count;
                            }}
                          />
                        </div>
                      )}

                      {msg.appliedLogs && msg.appliedLogs.length > 0 && (
                        <div className="mt-3 space-y-1.5 border-t border-slate-800 pt-2.5 text-xs font-medium text-emerald-300">
                          {msg.appliedLogs.map((log, idx) => (
                            <div key={idx} className="flex items-start gap-1.5">
                              <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400" />
                              <span>{log}</span>
                            </div>
                          ))}
                        </div>
                      )}

                      {isLastAssistant && (
                        <div className="mt-2.5 flex justify-end">
                          <button
                            type="button"
                            onClick={() =>
                              void handleCopyMessage(msg.id, msg.text)
                            }
                            className="inline-flex min-h-[34px] cursor-pointer items-center gap-1.5 rounded-lg border border-slate-700 bg-[#050811] px-2.5 py-1 text-xs font-medium text-slate-200 transition hover:border-emerald-400/60 hover:text-emerald-200"
                          >
                            {isCopied ? (
                              <>
                                <Check className="h-4 w-4 text-emerald-400" />
                                <span className="text-emerald-300">
                                  Скопировано
                                </span>
                              </>
                            ) : (
                              <>
                                <Copy className="h-4 w-4" />
                                <span>Копировать</span>
                              </>
                            )}
                          </button>
                        </div>
                      )}
                    </div>
                  );
                }

                return (
                  <div
                    key={msg.id}
                    className="ml-auto max-w-[92%] rounded-2xl border border-emerald-400/50 bg-emerald-500/20 p-3.5 text-sm font-medium leading-relaxed text-white sm:max-w-2xl sm:p-4"
                  >
                    {msg.images && msg.images.length > 0 && (
                      <div className="mb-2.5 flex flex-wrap gap-2">
                        {msg.images.map((img, idx) => (
                          <div
                            key={`${msg.id}-img-${idx}`}
                            className="overflow-hidden rounded-xl border border-emerald-400/35 bg-[#050811]"
                          >
                            <img
                              src={img.previewUrl}
                              alt={img.fileName || `Фото ${idx + 1}`}
                              className="max-h-44 w-auto object-contain sm:max-h-48"
                            />
                          </div>
                        ))}
                      </div>
                    )}

                    <p className="whitespace-pre-wrap break-words">
                      {formatChatText(msg.text)}
                    </p>
                  </div>
                );
              })}

              {isLoading && (
                <div className="flex items-center gap-2.5 py-1 text-xs font-medium text-emerald-300">
                  <Sparkles className="h-4 w-4 shrink-0 animate-pulse text-emerald-400" />
                  <span>Думаю...</span>
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      <div className="fixed right-0 bottom-0 left-0 z-30 border-t border-slate-800 bg-[#050811]/95 px-2.5 py-2.5 backdrop-blur-md sm:px-6">
        <div className="mx-auto w-full max-w-5xl space-y-2">
          {error && (
            <p className="rounded-xl border border-rose-500/45 bg-rose-950/60 px-3.5 py-2 text-xs font-medium text-rose-200">
              {error}
            </p>
          )}

          <div className="w-full rounded-2xl border border-slate-700 bg-slate-900 p-2 shadow-xl shadow-black/60 sm:p-2.5">
            {attachments.length > 0 && (
              <div className="mb-2 flex flex-wrap gap-2">
                {attachments.map((item) => (
                  <div
                    key={item.id}
                    className="relative h-14 w-14 overflow-hidden rounded-xl border border-emerald-400/50 bg-[#050811] sm:h-16 sm:w-16"
                  >
                    <img
                      src={item.previewUrl}
                      alt={item.fileName || 'Фото'}
                      className="h-full w-full object-cover"
                    />
                    <button
                      type="button"
                      aria-label="Убрать фото"
                      onClick={() => removeAttachment(item.id)}
                      className="absolute top-1 right-1 flex h-5 w-5 cursor-pointer items-center justify-center rounded-full bg-[#050811]/90 text-slate-200 transition hover:bg-rose-950 hover:text-rose-200"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </div>
                ))}
              </div>
            )}

            <form
              onSubmit={(e) => {
                e.preventDefault();
                void handleSend(undefined, getNowMs());
              }}
              autoComplete="off"
              data-form-type="other"
              className="flex w-full items-center gap-1.5 sm:gap-2"
            >
              <input
                ref={fileInputRef}
                type="file"
                accept="image/*"
                multiple
                onChange={(e) => void handleFileInputChange(e)}
                className="hidden"
              />

              <button
                type="button"
                disabled={
                  isLoading || attachments.length >= MAX_IMAGES_PER_MESSAGE
                }
                onClick={() => fileInputRef.current?.click()}
                title="Прикрепить фото"
                className="inline-flex h-10 w-10 shrink-0 cursor-pointer items-center justify-center rounded-xl border border-slate-700 bg-[#050811] text-slate-200 transition hover:border-emerald-400/60 hover:text-emerald-300 disabled:opacity-40 sm:h-11 sm:w-11"
              >
                <ImagePlus className="h-4 w-4 sm:h-5 sm:w-5" />
              </button>

              {isSpeechSupported && (
                <button
                  type="button"
                  disabled={isLoading}
                  onClick={handleToggleVoice}
                  aria-label={
                    isRecording ? 'Остановить запись' : 'Надиктовать голосом'
                  }
                  title={
                    isRecording
                      ? 'Остановить запись (или нажми «Отправить»)'
                      : 'Надиктовать голосом'
                  }
                  className={`inline-flex h-10 w-10 shrink-0 cursor-pointer items-center justify-center rounded-xl border transition sm:h-11 sm:w-11 ${
                    isRecording
                      ? 'animate-pulse border-rose-400 bg-rose-500/25 text-rose-200'
                      : 'border-slate-700 bg-[#050811] text-slate-200 hover:border-emerald-400/60 hover:text-emerald-300 disabled:opacity-40'
                  }`}
                >
                  {isRecording ? (
                    <Square className="h-3.5 w-3.5 fill-current sm:h-4 sm:w-4" />
                  ) : (
                    <Mic className="h-4 w-4 sm:h-5 sm:w-5" />
                  )}
                </button>
              )}

              <input
                ref={promptInputRef}
                id="ai-chat-input"
                name="ai_chat_prompt"
                type="text"
                autoComplete="off"
                autoCorrect="on"
                autoCapitalize="sentences"
                spellCheck={false}
                enterKeyHint="send"
                inputMode="text"
                data-lpignore="true"
                data-1p-ignore="true"
                data-form-type="other"
                value={input}
                onChange={(e) => setInput(e.target.value)}
                onPaste={(e) => void handlePaste(e)}
                placeholder={
                  isRecording ? 'Запись идёт...' : 'Напиши вопрос...'
                }
                className="h-10 min-w-0 flex-1 bg-transparent px-1.5 text-sm text-white placeholder-slate-500 outline-none sm:h-11 sm:px-2"
              />

              <button
                type="submit"
                aria-label="Отправить"
                disabled={
                  isLoading || (!input.trim() && attachments.length === 0)
                }
                className="inline-flex h-10 shrink-0 cursor-pointer items-center justify-center gap-1.5 rounded-xl bg-emerald-500 px-3 text-sm font-bold text-slate-950 transition hover:bg-emerald-400 disabled:opacity-40 sm:h-11 sm:gap-2 sm:px-4"
              >
                <Send className="h-4 w-4 sm:h-5 sm:w-5" />
                <span className="hidden sm:inline">Отправить</span>
              </button>
            </form>
          </div>
        </div>
      </div>
    </div>
  );
}