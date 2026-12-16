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
  deriveChatTitleFromMessages,
  getAvailableAiProviders,
  loadLocalAiChatSessions,
  loadSelectedAiProvider,
  resolveSupabaseUserId,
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

const AI_DRAFT_PROMPT_STORAGE_KEY = 'priority_ai_draft_prompt_v1';
const CACHED_ACTIVE_USER_KEY = 'priority_active_user_v1';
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
  const tokenPattern = /(`[^`]+`|\*\*[^*]+\*\*|\*[^*\n]+\*|_[^_\n]+_)/g;
  const parts = text.split(tokenPattern);

  return parts.map((part, idx) => {
    if (!part) return null;

    if (part.startsWith('`') && part.endsWith('`') && part.length >= 2) {
      return (
        <code
          key={idx}
          className="rounded-md border border-slate-700/80 bg-slate-950 px-1.5 py-0.5 font-mono text-xs text-emerald-300"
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
    <div className="my-3 overflow-hidden rounded-xl border border-slate-700/80 bg-slate-950/95">
      <div className="flex items-center justify-between border-b border-slate-800/90 bg-slate-900/80 px-3 py-1.5 text-xs text-slate-400">
        <span className="font-mono uppercase tracking-wider text-emerald-400/90">
          {lang || 'код'}
        </span>
        <button
          type="button"
          onClick={() => void handleCopyCode()}
          className="inline-flex cursor-pointer items-center gap-1 rounded-md px-2 py-0.5 text-xs text-slate-300 transition hover:bg-slate-800 hover:text-white"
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
                className="pt-1 text-base font-bold text-emerald-200 sm:text-lg"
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
                className="rounded-r-xl border-l-2 border-emerald-400/80 bg-slate-950/65 px-3.5 py-2 italic text-slate-200"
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
                className="list-decimal space-y-1 pl-5 text-slate-200"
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
                className="list-disc space-y-1 pl-5 text-slate-200"
              >
                {items.map((item, idx) => (
                  <li key={idx}>{renderInlineFormatted(item)}</li>
                ))}
              </ul>
            );
            continue;
          }

          elements.push(
            <p key={`p-${bIdx}-${i}`} className="whitespace-pre-line">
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

function buildSmartAutoTitle(
  messages: readonly AiChatMessageItem[],
  replyText?: string
): string {
  if (replyText) {
    const firstLine = formatChatText(replyText)
      .split('\n')
      .map((line) => line.replace(/^[#*\-\d.)\s]+/, '').trim())
      .find((line) => line.length >= 4);
    if (firstLine) {
      const cleaned = firstLine.replace(/[*_`]+/g, '').trim();
      if (cleaned.length > 0) {
        return cleaned.length > 36
          ? `${cleaned.slice(0, 36).trim()}…`
          : cleaned;
      }
    }
  }
  return deriveChatTitleFromMessages(messages);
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
    <div className="w-full space-y-3 rounded-2xl border border-emerald-500/25 bg-slate-900/90 p-3 shadow-lg shadow-black/25 sm:space-y-3.5 sm:p-5">
      <div className="flex items-center justify-between gap-2 border-b border-slate-800/80 pb-2.5">
        <h3 className="min-w-0 break-words text-sm font-bold text-white sm:text-base">
          {quiz.title}
        </h3>
        {submitted && (
          <span className="shrink-0 rounded-lg border border-emerald-500/35 bg-emerald-500/15 px-2.5 py-1 font-mono text-xs font-semibold text-emerald-200">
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
              className="space-y-2 rounded-xl border border-slate-800 bg-slate-950/70 p-2.5 sm:space-y-2.5 sm:p-3.5"
            >
              <p className="break-words text-[13px] font-semibold leading-snug text-white sm:text-sm">
                {qIdx + 1}. {q.question}
              </p>

              <div className="space-y-1.5 sm:space-y-2">
                {q.options.map((opt, optIdx) => {
                  const isPicked = picked === optIdx;
                  const isRight = optIdx === q.correctIndex;

                  let styleClass =
                    'border-slate-800 bg-slate-900/85 text-slate-200 hover:border-slate-700';
                  if (!submitted && isPicked) {
                    styleClass =
                      'border-emerald-500/60 bg-emerald-500/15 text-emerald-100';
                  } else if (submitted && isRight) {
                    styleClass =
                      'border-emerald-500/60 bg-emerald-500/20 text-emerald-100';
                  } else if (submitted && isPicked && !isRight) {
                    styleClass =
                      'border-rose-500/60 bg-rose-950/50 text-rose-200';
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
                <p className="break-words rounded-lg border border-slate-800 bg-slate-900/90 px-3 py-2 text-xs leading-relaxed text-slate-300 sm:text-[13px]">
                  {q.explanation}
                </p>
              )}
            </div>
          );
        })}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-800/80 pt-3">
        <div className="flex w-full flex-wrap items-center gap-2 sm:w-auto">
          {!submitted ? (
            <button
              type="button"
              disabled={Object.keys(selected).length === 0}
              onClick={handleCheckQuiz}
              className="inline-flex min-h-[38px] flex-1 cursor-pointer items-center justify-center gap-1.5 rounded-xl bg-emerald-600 px-3.5 py-1.5 text-xs font-semibold text-white transition hover:bg-emerald-500 disabled:opacity-40 sm:flex-initial"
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
                  className="inline-flex min-h-[38px] flex-1 cursor-pointer items-center justify-center gap-1.5 rounded-xl border border-emerald-500/40 bg-emerald-500/15 px-3 py-1.5 text-xs font-semibold text-emerald-200 transition hover:bg-emerald-500/25 disabled:opacity-40 sm:flex-initial sm:px-3.5"
                >
                  <Sparkles className="h-4 w-4 text-emerald-400" />
                  <span>Разбор ошибок</span>
                </button>
              )}

              <button
                type="button"
                onClick={() => {
                  setSubmitted(false);
                  setSelected({});
                }}
                className="inline-flex min-h-[38px] cursor-pointer items-center justify-center gap-1.5 rounded-xl border border-slate-700/80 bg-slate-950/70 px-3 py-1.5 text-xs font-medium text-slate-300 transition hover:border-slate-600 hover:text-white"
              >
                <RotateCcw className="h-4 w-4" />
                <span>Ещё раз</span>
              </button>
            </>
          )}

          <button
            type="button"
            onClick={handleMakeFlashcards}
            className="inline-flex min-h-[38px] cursor-pointer items-center justify-center gap-1.5 rounded-xl border border-slate-700/80 bg-slate-950/70 px-3 py-1.5 text-xs font-medium text-slate-200 transition hover:border-emerald-500/40 hover:text-emerald-200"
          >
            <Layers className="h-4 w-4 text-emerald-400" />
            <span>
              {savedCount !== null ? `В карточках (${savedCount})` : 'В карточки'}
            </span>
          </button>
        </div>

        {submitted && (
          <span className="font-mono text-xs font-semibold text-emerald-300">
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

  const [userId, setUserId] = useState<string | null>(() => readCachedUserId());
  const [sessions, setSessions] = useState<AiChatSession[]>(() => {
    const initialUid = readCachedUserId();
    const cached = loadLocalAiChatSessions(initialUid);
    return cached.length > 0
      ? cached
      : [createNewAiChatSession(defaultProvider)];
  });
  const [activeSessionId, setActiveSessionId] = useState<string>(() => {
    const initialUid = readCachedUserId();
    const cached = loadLocalAiChatSessions(initialUid);
    return cached[0]?.id || '';
  });

  const [showStartMenu, setShowStartMenu] = useState<boolean>(() => {
    if (typeof window !== 'undefined' && window.innerWidth < 768) {
      return false;
    }
    return true;
  });

  const resolvedActiveSessionId = useMemo(() => {
    if (sessions.length === 0) return '';
    return sessions.some((s) => s.id === activeSessionId)
      ? activeSessionId
      : sessions[0].id;
  }, [sessions, activeSessionId]);

  const activeSession = useMemo(
    () =>
      sessions.find((s) => s.id === resolvedActiveSessionId) ?? sessions[0],
    [sessions, resolvedActiveSessionId]
  );

  const currentProvider: AiProviderId =
    activeSession?.provider ?? defaultProvider;

  const [settingsOpen, setSettingsOpen] = useState(false);
  const [drawerTab, setDrawerTab] = useState<'provider' | 'history'>('history');
  const [searchQuery, setSearchQuery] = useState('');

  const [editingChatId, setEditingChatId] = useState<string | null>(null);
  const [editingTitleValue, setEditingTitleValue] = useState('');
  const [confirmDeleteChatId, setConfirmDeleteChatId] = useState<string | null>(
    null
  );
  const [copiedMsgId, setCopiedMsgId] = useState<string | null>(null);

  const [input, setInput] = useState('');
  const [attachments, setAttachments] = useState<PendingAttachment[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [isRecording, setIsRecording] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const promptInputRef = useRef<HTMLInputElement | null>(null);
  const chatScrollRef = useRef<HTMLDivElement | null>(null);
  const recognitionRef = useRef<SpeechRecognitionInstance | null>(null);
  const voiceManualStopRef = useRef(true);
  const voiceBaseInputRef = useRef('');
  const voiceFinalChunksRef = useRef<string[]>([]);

  const isSpeechSupported = useMemo(() => Boolean(getSpeechRecognitionCtor()), []);

  useEffect(() => {
    return () => {
      voiceManualStopRef.current = true;
      recognitionRef.current?.stop();
      recognitionRef.current = null;
    };
  }, []);

  useEffect(() => {
    let active = true;

    const hydrateForUser = async (uid: string | null) => {
      setUserId(uid);
      const localList = loadLocalAiChatSessions(uid);
      const initialList =
        localList.length > 0
          ? localList
          : [createNewAiChatSession(loadSelectedAiProvider())];

      if (!active) return;
      setSessions(initialList);
      setActiveSessionId((prev) =>
        initialList.some((s) => s.id === prev) ? prev : initialList[0].id
      );

      const synced = await syncAiChatSessions(uid, initialList);
      if (!active) return;
      const finalList =
        synced.length > 0
          ? synced
          : [createNewAiChatSession(loadSelectedAiProvider())];
      setSessions(finalList);
      setActiveSessionId((prev) =>
        finalList.some((s) => s.id === prev) ? prev : finalList[0].id
      );
    };

    void resolveSupabaseUserId(readCachedUserId()).then(hydrateForUser);

    const authSub = supabase?.auth.onAuthStateChange((_event, session) => {
      void hydrateForUser(session?.user?.id ?? readCachedUserId());
    });

    return () => {
      active = false;
      authSub?.data.subscription.unsubscribe();
    };
  }, []);

  const isNearBottom = (el: HTMLDivElement) =>
    el.scrollHeight - el.scrollTop - el.clientHeight < 120;

  useEffect(() => {
    const el = chatScrollRef.current;
    if (!el) return;

    if (showStartMenu || isLoading || isNearBottom(el)) {
      el.scrollTop = el.scrollHeight;
    }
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
      if (event?.error === 'not-allowed' || event?.error === 'service-not-allowed') {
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

  const commitSessions = (
    nextSessions: AiChatSession[],
    touchedSession?: AiChatSession
  ) => {
    const sorted = [...nextSessions].sort((a, b) => b.updatedAt - a.updatedAt);
    setSessions(sorted);
    saveLocalAiChatSessions(userId, sorted);
    if (touchedSession && userId) {
      void upsertAiChatSessionToSupabase(userId, touchedSession);
    }
  };

  const openDrawer = (tab: 'history' | 'provider') => {
    setConfirmDeleteChatId(null);
    if (settingsOpen && drawerTab === tab) {
      setSettingsOpen(false);
    } else {
      setDrawerTab(tab);
      setSettingsOpen(true);
    }
  };

  const handleToggleSettingsFromAllChats = () => {
    setConfirmDeleteChatId(null);
    setSettingsOpen((prev) => {
      const next = !prev;
      if (next) {
        setDrawerTab('history');
      }
      return next;
    });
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
    const nextList = sessions.map((s) =>
      s.id === updatedSession.id ? updatedSession : s
    );
    commitSessions(nextList, updatedSession);
  };

  const handleCreateNewChat = () => {
    if (isLoading) return;
    stopVoiceRecording(false);
    const fresh = createNewAiChatSession(currentProvider);
    const nextList = [fresh, ...sessions];
    setActiveSessionId(fresh.id);
    setShowStartMenu(false);
    setEditingChatId(null);
    setConfirmDeleteChatId(null);
    setSettingsOpen(false);
    setAttachments([]);
    setInput('');
    setError(null);
    commitSessions(nextList, fresh);
  };

  const handleQuickPreset = (
    presetText: string,
    options?: { openFilePicker?: boolean }
  ) => {
    if (isLoading) return;
    stopVoiceRecording(false);
    const fresh = createNewAiChatSession(currentProvider);
    const nextList = [fresh, ...sessions];
    setActiveSessionId(fresh.id);
    setShowStartMenu(false);
    setSettingsOpen(false);
    setError(null);
    setInput(presetText);
    commitSessions(nextList, fresh);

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
    const remaining = sessions.filter((s) => s.id !== targetId);
    void deleteAiChatSessionFromSupabase(userId, targetId);

    if (remaining.length === 0) {
      const replacement = createNewAiChatSession(currentProvider);
      setActiveSessionId(replacement.id);
      commitSessions([replacement], replacement);
      return;
    }

    if (resolvedActiveSessionId === targetId) {
      setActiveSessionId(remaining[0].id);
    }
    commitSessions(remaining);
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
    const trimmed = editingTitleValue.replace(/\s+/g, ' ').trim();
    setEditingChatId(null);
    if (!trimmed) return;

    const target = sessions.find((s) => s.id === chatId);
    if (!target) return;

    const updated: AiChatSession = {
      ...target,
      title: trimmed,
      updatedAt: updatedAtMs,
    };
    const nextList = sessions.map((s) => (s.id === chatId ? updated : s));
    commitSessions(nextList, updated);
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
    const updatedTitle =
      baseSession.title === 'Новый чат'
        ? buildSmartAutoTitle(messagesWithUser)
        : baseSession.title;

    const sessionWithUser: AiChatSession = {
      ...baseSession,
      title: updatedTitle,
      messages: messagesWithUser,
      updatedAt: sentTime,
    };

    const nextAfterUser = sessions.some((s) => s.id === sessionWithUser.id)
      ? sessions.map((s) =>
          s.id === sessionWithUser.id ? sessionWithUser : s
        )
      : [sessionWithUser, ...sessions];

    setActiveSessionId(sessionWithUser.id);
    commitSessions(nextAfterUser, sessionWithUser);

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
      const shouldAutoName =
        sessionWithUser.title === 'Новый чат' ||
        sessionWithUser.title ===
          deriveChatTitleFromMessages(messagesWithUser);

      const finalSession: AiChatSession = {
        ...sessionWithUser,
        title: shouldAutoName
          ? buildSmartAutoTitle(finalMessages, result.reply)
          : sessionWithUser.title,
        messages: finalMessages,
        updatedAt: replyTime,
      };

      const nextFinalList = nextAfterUser.map((s) =>
        s.id === finalSession.id ? finalSession : s
      );
      commitSessions(nextFinalList, finalSession);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Не удалось получить ответ от ИИ.'
      );
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    let cancelled = false;
    let cleanDraft = '';

    try {
      const draft = window.localStorage.getItem(AI_DRAFT_PROMPT_STORAGE_KEY);
      if (typeof draft === 'string' && draft.trim()) {
        cleanDraft = draft.trim();
        window.localStorage.removeItem(AI_DRAFT_PROMPT_STORAGE_KEY);
      }
    } catch {
      // ignore
    }

    if (!cleanDraft) return;

    const timerId = window.setTimeout(() => {
      if (cancelled) return;
      setShowStartMenu(false);
      void handleSend(cleanDraft, getNowMs());
    }, 0);

    return () => {
      cancelled = true;
      window.clearTimeout(timerId);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const filteredSessions = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return sessions;
    return sessions.filter((s) => {
      if (s.title.toLowerCase().includes(q)) return true;
      return s.messages.some((m) => m.text.toLowerCase().includes(q));
    });
  }, [sessions, searchQuery]);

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

  return (
    <div className="mx-auto flex h-[calc(100dvh-3.75rem)] w-full max-w-5xl flex-col gap-2 sm:h-[calc(100dvh-5.5rem)] sm:gap-3">
      <div className="flex items-center justify-between gap-2 px-0.5">
        <h1 className="text-lg font-bold leading-none tracking-tight text-white sm:text-xl">
          Priority AI
        </h1>
      </div>

      <div className="relative flex min-h-0 w-full flex-1 flex-col gap-2">
        {/* Прозрачная панель в чате (в стиле верхней шапки), не сдвигает сообщения */}
        <div className="sticky top-0 z-20 flex w-full items-center justify-between gap-2 rounded-xl bg-gradient-to-b from-slate-950/90 via-slate-950/60 to-transparent px-1 py-1.5 backdrop-blur-md">
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => openDrawer('history')}
              aria-expanded={settingsOpen && drawerTab === 'history'}
              title="История чатов"
              className={`flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg border transition ${
                settingsOpen && drawerTab === 'history'
                  ? 'border-emerald-400/50 bg-emerald-500/15 text-emerald-300'
                  : 'border-slate-800/70 bg-slate-950/45 text-slate-300 hover:border-emerald-500/40 hover:text-emerald-300'
              }`}
            >
              <History className="h-4 w-4" />
            </button>

            <button
              type="button"
              onClick={handleCreateNewChat}
              title="Новый чат"
              className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg border border-slate-800/70 bg-slate-950/45 text-slate-300 transition hover:border-emerald-500/40 hover:text-emerald-300"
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
                  ? 'border-emerald-400/50 bg-emerald-500/15 text-emerald-300'
                  : 'border-slate-800/70 bg-slate-950/45 text-slate-300 hover:border-emerald-500/40 hover:text-emerald-300'
              }`}
            >
              <Settings className="h-4 w-4" />
            </button>

            <button
              type="button"
              onClick={() => setShowStartMenu((prev) => !prev)}
              title={showStartMenu ? 'Скрыть меню сценариев' : 'Меню сценариев'}
              className={`flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg border transition ${
                showStartMenu
                  ? 'border-emerald-400/50 bg-emerald-500/15 text-emerald-300'
                  : 'border-slate-800/70 bg-slate-950/45 text-slate-300 hover:border-emerald-500/40 hover:text-emerald-300'
              }`}
            >
              <Sparkles className="h-4 w-4" />
            </button>
          </div>

          {activeSession && !showStartMenu && (
            <span className="max-w-[150px] truncate text-xs text-slate-400 sm:max-w-xs">
              {activeSession.title}
            </span>
          )}
        </div>

        {settingsOpen && (
          <div className="absolute top-11 left-1 z-30 w-[min(20rem,calc(100vw-2rem))] rounded-2xl border border-slate-700/90 bg-slate-900/95 p-3 shadow-2xl shadow-black/60 backdrop-blur-md">
            <div className="mb-2.5 flex items-center justify-between gap-2 border-b border-slate-800 pb-2">
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => setDrawerTab('history')}
                  className={`inline-flex h-7 cursor-pointer items-center gap-1 rounded-lg px-2.5 text-xs font-medium transition ${
                    drawerTab === 'history'
                      ? 'bg-slate-800 text-white'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  <History className="h-3.5 w-3.5" />
                  <span>Чаты</span>
                </button>
                <button
                  type="button"
                  onClick={() => setDrawerTab('provider')}
                  className={`inline-flex h-7 cursor-pointer items-center gap-1 rounded-lg px-2.5 text-xs font-medium transition ${
                    drawerTab === 'provider'
                      ? 'bg-slate-800 text-white'
                      : 'text-slate-400 hover:text-slate-200'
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
                          ? 'border-emerald-500/45 bg-emerald-500/12 text-emerald-200'
                          : 'border-slate-800 bg-slate-950/75 text-slate-300 hover:border-slate-700'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2 text-xs font-medium">
                        <span>{p.label}</span>
                        {!p.configured && (
                          <span className="text-[10px] text-amber-400">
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
                    className="h-8 w-full rounded-xl border border-slate-800 bg-slate-950/90 pr-7 pl-8 text-xs text-slate-200 placeholder-slate-500 outline-none focus:border-emerald-500/60"
                  />
                  {searchQuery && (
                    <button
                      type="button"
                      aria-label="Сбросить поиск"
                      onClick={() => setSearchQuery('')}
                      className="absolute top-1/2 right-2 -translate-y-1/2 cursor-pointer text-slate-500 hover:text-slate-300"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>

                <div className="max-h-56 space-y-1.5 overflow-y-auto pr-0.5">
                  {filteredSessions.length === 0 ? (
                    <p className="rounded-xl border border-dashed border-slate-800 p-3 text-center text-xs text-slate-500">
                      Ничего не найдено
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
                              ? 'border-emerald-500/35 bg-emerald-500/10 text-emerald-100'
                              : 'border-slate-800/80 bg-slate-950/70 text-slate-300 hover:border-slate-700'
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
                                className="h-7 min-w-0 flex-1 rounded-lg border border-emerald-500/50 bg-slate-900 px-2 text-xs text-white outline-none"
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
                              <span className="truncate text-rose-200">
                                Удалить чат?
                              </span>
                              <div className="flex shrink-0 items-center gap-1">
                                <button
                                  type="button"
                                  disabled={isLoading}
                                  onClick={() => handleDeleteChat(chatItem.id)}
                                  className="cursor-pointer rounded-lg bg-rose-600/80 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-rose-600 disabled:opacity-40"
                                >
                                  Да
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setConfirmDeleteChatId(null)}
                                  className="cursor-pointer rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1 text-[11px] text-slate-300 hover:text-white"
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
                                <p className="truncate text-xs font-medium">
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
                                className="shrink-0 cursor-pointer rounded-lg p-1 text-slate-500 hover:bg-slate-800 hover:text-slate-200"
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
                                className="shrink-0 cursor-pointer rounded-lg p-1 text-slate-500 hover:bg-rose-950/40 hover:text-rose-300 disabled:opacity-40"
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

        {showStartMenu ? (
          <div className="flex min-h-0 flex-1 flex-col justify-between overflow-y-auto rounded-2xl border border-slate-800/90 bg-slate-900/55 p-3.5 sm:p-5">
            <div className="space-y-3.5">
              <div className="flex items-start justify-between gap-3">
                <div>
                  <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-0.5 text-[11px] font-medium text-emerald-300">
                    <Sparkles className="h-3.5 w-3.5" />
                    <span>Меню • {currentProviderLabel}</span>
                  </span>
                  <h2 className="mt-2 text-lg font-bold text-white sm:text-xl">
                    С чего начнём?
                  </h2>
                  <p className="mt-1 text-xs text-slate-400 sm:text-sm">
                    Выбери сценарий, открой чат или сразу напиши запрос внизу.
                  </p>
                </div>
                <button
                  type="button"
                  aria-label="Закрыть меню"
                  onClick={() => setShowStartMenu(false)}
                  className="flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-lg border border-slate-800 bg-slate-950/70 text-slate-400 transition hover:text-white"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>

              <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                <button
                  type="button"
                  onClick={() =>
                    handleQuickPreset(
                      'Разбери тему простыми словами, по шагам и без воды: '
                    )
                  }
                  className="flex cursor-pointer flex-col items-start gap-2 rounded-2xl border border-slate-800 bg-slate-950/75 p-3 text-left transition hover:border-emerald-500/40 hover:bg-slate-950"
                >
                  <BookOpen className="h-5 w-5 text-emerald-400" />
                  <div>
                    <p className="text-xs font-semibold text-white sm:text-sm">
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
                  className="flex cursor-pointer flex-col items-start gap-2 rounded-2xl border border-slate-800 bg-slate-950/75 p-3 text-left transition hover:border-emerald-500/40 hover:bg-slate-950"
                >
                  <FileQuestion className="h-5 w-5 text-emerald-400" />
                  <div>
                    <p className="text-xs font-semibold text-white sm:text-sm">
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
                  className="flex cursor-pointer flex-col items-start gap-2 rounded-2xl border border-slate-800 bg-slate-950/75 p-3 text-left transition hover:border-emerald-500/40 hover:bg-slate-950"
                >
                  <ImagePlus className="h-5 w-5 text-emerald-400" />
                  <div>
                    <p className="text-xs font-semibold text-white sm:text-sm">
                      Загрузить фото
                    </p>
                    <p className="mt-0.5 text-[11px] text-slate-400">
                      Расписание, конспект или ДЗ
                    </p>
                  </div>
                </button>
              </div>
            </div>

            <div className="mt-4 flex flex-col gap-2 border-t border-slate-800/80 pt-3.5 sm:flex-row sm:items-center sm:justify-between">
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={handleCreateNewChat}
                  className="inline-flex min-h-[38px] cursor-pointer items-center gap-1.5 rounded-xl bg-emerald-600 px-3.5 py-2 text-xs font-semibold text-white transition hover:bg-emerald-500"
                >
                  <MessageSquarePlus className="h-4 w-4" />
                  <span>Новый диалог</span>
                </button>

                {activeSession && (
                  <button
                    type="button"
                    onClick={() => setShowStartMenu(false)}
                    className="inline-flex min-h-[38px] cursor-pointer items-center gap-1.5 rounded-xl border border-slate-700 bg-slate-950/80 px-3.5 py-2 text-xs font-medium text-slate-200 transition hover:border-slate-600"
                  >
                    <History className="h-4 w-4 text-slate-400" />
                    <span className="max-w-[180px] truncate">
                      Открыть: {activeSession.title}
                    </span>
                  </button>
                )}
              </div>

              <button
                type="button"
                aria-expanded={settingsOpen}
                onClick={handleToggleSettingsFromAllChats}
                className={`inline-flex min-h-[38px] cursor-pointer items-center justify-center gap-1.5 rounded-xl border px-3 py-2 text-xs font-medium transition ${
                  settingsOpen
                    ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-200'
                    : 'border-slate-800 bg-slate-950/60 text-slate-300 hover:border-slate-700 hover:text-white'
                }`}
              >
                <span>Все чаты ({sessions.length})</span>
              </button>
            </div>
          </div>
        ) : (
          <div
            ref={chatScrollRef}
            className="min-h-0 flex-1 space-y-3 overflow-y-auto pr-0.5 sm:pr-1"
          >
            {messagesToRender.map((msg) => {
              const isLastAssistant =
                msg.role === 'assistant' && msg.id === lastAssistantMsgId;
              const isCopied = copiedMsgId === msg.id;

              if (msg.role === 'assistant' && msg.quiz) {
                return (
                  <div key={msg.id} className="w-full space-y-2.5">
                    {msg.text.trim() && (
                      <div className="w-full rounded-2xl border border-slate-800/90 bg-slate-900/75 p-3.5 text-sm leading-relaxed text-slate-200 sm:p-4">
                        <FormattedAiText rawText={msg.text} />
                      </div>
                    )}

                    <InteractiveQuizBlock
                      quiz={msg.quiz}
                      disabled={isLoading}
                      onRequestFeedback={(feedbackPrompt) => {
                        void handleSend(feedbackPrompt, getNowMs());
                      }}
                      onCreatedFlashcards={(count) => {
                        setError(null);
                        const active = sessions.find(
                          (s) => s.id === resolvedActiveSessionId
                        );
                        if (!active) return;
                        const updated: AiChatSession = {
                          ...active,
                          updatedAt: getNowMs(),
                        };
                        commitSessions(
                          sessions.map((s) =>
                            s.id === updated.id ? updated : s
                          ),
                          updated
                        );
                        void count;
                      }}
                    />

                    {isLastAssistant && (
                      <div className="flex justify-end">
                        <button
                          type="button"
                          onClick={() =>
                            void handleCopyMessage(msg.id, msg.text)
                          }
                          className="inline-flex min-h-[34px] cursor-pointer items-center gap-1.5 rounded-lg border border-slate-800 bg-slate-900/80 px-2.5 py-1 text-xs text-slate-300 transition hover:border-emerald-500/40 hover:text-emerald-300"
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
                  className={`rounded-2xl p-3.5 text-sm leading-relaxed sm:p-4 ${
                    msg.role === 'user'
                      ? 'ml-auto max-w-[92%] border border-emerald-500/30 bg-emerald-500/10 text-emerald-50 sm:max-w-2xl'
                      : 'mr-auto w-full border border-slate-800/90 bg-slate-900/75 text-slate-200 sm:max-w-4xl'
                  }`}
                >
                  {msg.images && msg.images.length > 0 && (
                    <div className="mb-2.5 flex flex-wrap gap-2">
                      {msg.images.map((img, idx) => (
                        <div
                          key={`${msg.id}-img-${idx}`}
                          className="overflow-hidden rounded-xl border border-emerald-500/20 bg-slate-950/60"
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

                  {msg.role === 'assistant' ? (
                    <FormattedAiText rawText={msg.text} />
                  ) : (
                    <p className="whitespace-pre-wrap break-words">
                      {formatChatText(msg.text)}
                    </p>
                  )}

                  {msg.appliedLogs && msg.appliedLogs.length > 0 && (
                    <div className="mt-3 space-y-1.5 border-t border-slate-800/80 pt-2.5 text-xs text-emerald-300">
                      {msg.appliedLogs.map((log, idx) => (
                        <div key={idx} className="flex items-start gap-1.5">
                          <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400" />
                          <span>{log}</span>
                        </div>
                      ))}
                    </div>
                  )}

                  {isLastAssistant && (
                    <div className="mt-3 flex justify-end border-t border-slate-800/60 pt-2">
                      <button
                        type="button"
                        onClick={() => void handleCopyMessage(msg.id, msg.text)}
                        className="inline-flex min-h-[34px] cursor-pointer items-center gap-1.5 rounded-lg border border-slate-800 bg-slate-950/70 px-2.5 py-1 text-xs text-slate-300 transition hover:border-emerald-500/40 hover:text-emerald-300"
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
            })}

            {isLoading && (
              <div className="mr-auto flex max-w-md items-center gap-2.5 rounded-2xl border border-slate-800/90 bg-slate-900/75 p-3.5 text-xs text-slate-400">
                <Sparkles className="h-4 w-4 shrink-0 animate-pulse text-emerald-400" />
                <span>Priority AI анализирует запрос...</span>
              </div>
            )}
          </div>
        )}

        <div className="w-full shrink-0 space-y-2">
          {error && (
            <p className="rounded-xl border border-rose-500/30 bg-rose-950/30 px-3.5 py-2 text-xs text-rose-300">
              {error}
            </p>
          )}

          <div className="w-full rounded-2xl border border-slate-800 bg-slate-900/90 p-2 shadow-lg shadow-black/30 sm:p-3">
            {attachments.length > 0 && (
              <div className="mb-2 flex flex-wrap gap-2">
                {attachments.map((item) => (
                  <div
                    key={item.id}
                    className="relative h-14 w-14 overflow-hidden rounded-xl border border-emerald-500/35 bg-slate-950 sm:h-16 sm:w-16"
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
                      className="absolute top-1 right-1 flex h-5 w-5 cursor-pointer items-center justify-center rounded-full bg-slate-950/85 text-slate-300 transition hover:bg-rose-950 hover:text-rose-200"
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
                className="inline-flex h-10 w-10 shrink-0 cursor-pointer items-center justify-center rounded-xl border border-slate-700/80 bg-slate-950 text-slate-300 transition hover:border-emerald-500/50 hover:text-emerald-300 disabled:opacity-40 sm:h-11 sm:w-11"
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
                      ? 'animate-pulse border-rose-500/60 bg-rose-500/20 text-rose-300'
                      : 'border-slate-700/80 bg-slate-950 text-slate-300 hover:border-emerald-500/50 hover:text-emerald-300 disabled:opacity-40'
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
                className="inline-flex h-10 shrink-0 cursor-pointer items-center justify-center gap-1.5 rounded-xl bg-emerald-600 px-3 text-sm font-medium text-white transition hover:bg-emerald-500 disabled:opacity-40 sm:h-11 sm:gap-2 sm:px-4"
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