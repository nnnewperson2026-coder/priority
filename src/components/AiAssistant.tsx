import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type ClipboardEvent,
  type KeyboardEvent,
} from 'react';
import {
  Check,
  CheckCircle2,
  Copy,
  Cpu,
  Settings,
  History,
  ImagePlus,
  Layers,
  MessageSquarePlus,
  Pencil,
  Search,
  Send,
  Sparkles,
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
          className="rounded-md border border-slate-700/80 bg-slate-950 px-1.5 py-0.5 font-mono text-[12px] text-emerald-300"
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
      <div className="flex items-center justify-between border-b border-slate-800/90 bg-slate-900/80 px-3 py-1.5 text-[11px] text-slate-400">
        <span className="font-mono uppercase tracking-wider text-emerald-400/90">
          {lang || 'код'}
        </span>
        <button
          type="button"
          onClick={() => void handleCopyCode()}
          className="inline-flex cursor-pointer items-center gap-1 rounded-md px-2 py-0.5 text-[11px] text-slate-300 transition hover:bg-slate-800 hover:text-white"
        >
          {copied ? (
            <>
              <Check className="h-3 w-3 text-emerald-400" />
              <span className="text-emerald-300">Скопировано</span>
            </>
          ) : (
            <>
              <Copy className="h-3 w-3" />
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
        const elements: React.ReactNode[] = [];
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
}: {
  quiz: AiQuizPayload;
  onCreatedFlashcards: (count: number) => void;
}) {
  const [selected, setSelected] = useState<Record<string, number>>({});
  const [submitted, setSubmitted] = useState(false);
  const [savedCount, setSavedCount] = useState<number | null>(null);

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
        backParts.push(`Твой выбор: ${chosenText}`);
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

  return (
    <div className="mt-4 space-y-3.5 rounded-2xl border border-emerald-500/25 bg-slate-950/80 p-3.5 sm:p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <p className="text-xs font-semibold uppercase tracking-wider text-emerald-400">
            Интерактивный тест
          </p>
          <h3 className="text-sm font-semibold text-white">{quiz.title}</h3>
        </div>
        {submitted && (
          <span className="rounded-lg border border-emerald-500/35 bg-emerald-500/15 px-2.5 py-1 text-xs font-medium text-emerald-200">
            Результат: {correctCount} из {quiz.questions.length}
          </span>
        )}
      </div>

      <div className="space-y-3.5">
        {quiz.questions.map((q, qIdx) => {
          const picked = selected[q.id];
          return (
            <div
              key={q.id}
              className="space-y-2 rounded-xl border border-slate-800/90 bg-slate-900/70 p-3"
            >
              <p className="text-xs font-medium text-slate-100 sm:text-sm">
                {qIdx + 1}. {q.question}
              </p>

              <div className="space-y-1.5">
                {q.options.map((opt, optIdx) => {
                  const isPicked = picked === optIdx;
                  const isRight = optIdx === q.correctIndex;

                  let styleClass =
                    'border-slate-800 bg-slate-950/75 text-slate-300 hover:border-slate-700';
                  if (!submitted && isPicked) {
                    styleClass =
                      'border-emerald-500/50 bg-emerald-500/15 text-emerald-100';
                  } else if (submitted && isRight) {
                    styleClass =
                      'border-emerald-500/60 bg-emerald-500/20 text-emerald-100';
                  } else if (submitted && isPicked && !isRight) {
                    styleClass =
                      'border-rose-500/60 bg-rose-950/45 text-rose-200';
                  }

                  return (
                    <button
                      key={`${q.id}-opt-${optIdx}`}
                      type="button"
                      disabled={submitted}
                      onClick={() => handleSelectOption(q.id, optIdx)}
                      className={`flex min-h-[38px] w-full cursor-pointer items-center justify-between gap-2 rounded-xl border px-3 py-2 text-left text-xs transition disabled:cursor-default ${styleClass}`}
                    >
                      <span>{opt}</span>
                      {submitted && isRight && (
                        <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-400" />
                      )}
                    </button>
                  );
                })}
              </div>

              {submitted && q.explanation && (
                <p className="rounded-lg border border-slate-800/80 bg-slate-950/70 px-3 py-2 text-xs text-slate-300">
                  {q.explanation}
                </p>
              )}
            </div>
          );
        })}
      </div>

      <div className="flex flex-col gap-2 pt-1 sm:flex-row sm:flex-wrap sm:items-center">
        {!submitted ? (
          <button
            type="button"
            disabled={Object.keys(selected).length === 0}
            onClick={handleCheckQuiz}
            className="inline-flex min-h-[38px] cursor-pointer items-center justify-center gap-1.5 rounded-xl bg-emerald-600 px-4 py-2 text-xs font-medium text-white transition hover:bg-emerald-500 disabled:opacity-40"
          >
            <Check className="h-3.5 w-3.5" />
            <span>Проверить ответы</span>
          </button>
        ) : (
          <button
            type="button"
            onClick={() => {
              setSubmitted(false);
              setSelected({});
            }}
            className="min-h-[38px] cursor-pointer rounded-xl border border-slate-700 bg-slate-900 px-3.5 py-2 text-xs font-medium text-slate-200 transition hover:border-slate-600"
          >
            Пройти заново
          </button>
        )}

        <button
          type="button"
          onClick={handleMakeFlashcards}
          className="inline-flex min-h-[38px] cursor-pointer items-center justify-center gap-1.5 rounded-xl border border-emerald-500/35 bg-emerald-500/10 px-3.5 py-2 text-xs font-medium text-emerald-200 transition hover:bg-emerald-500/20"
        >
          <Layers className="h-3.5 w-3.5 text-emerald-400" />
          <span>
            {savedCount !== null
              ? `Добавлено карточек: ${savedCount}`
              : 'Создать карточки из теста'}
          </span>
        </button>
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
  const [error, setError] = useState<string | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const chatScrollRef = useRef<HTMLDivElement | null>(null);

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

  useEffect(() => {
    const el = chatScrollRef.current;
    if (el) {
      el.scrollTop = el.scrollHeight;
    }
  }, [activeSession?.messages, isLoading]);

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

  const handleFlagToggle = () => {
    setConfirmDeleteChatId(null);
    setSettingsOpen((prev) => !prev);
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
    const fresh = createNewAiChatSession(currentProvider);
    const nextList = [fresh, ...sessions];
    setActiveSessionId(fresh.id);
    setEditingChatId(null);
    setConfirmDeleteChatId(null);
    setSettingsOpen(false);
    setAttachments([]);
    setInput('');
    setError(null);
    commitSessions(nextList, fresh);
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
    try {
      const draft = window.localStorage.getItem(AI_DRAFT_PROMPT_STORAGE_KEY);
      if (typeof draft === 'string' && draft.trim()) {
        const cleanDraft = draft.trim();
        window.localStorage.removeItem(AI_DRAFT_PROMPT_STORAGE_KEY);
        queueMicrotask(() => {
          void handleSend(cleanDraft, getNowMs());
        });
      }
    } catch {
      // ignore
    }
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

  return (
    <div className="mx-auto max-w-5xl space-y-4 sm:space-y-6">
      <header className="flex items-center justify-between gap-3 pl-14 sm:pl-16 md:pl-0">
        <h1 className="text-xl font-bold leading-none tracking-tight text-white sm:text-2xl">
          Priority AI
        </h1>
        {activeSession && (
          <span className="max-w-[160px] truncate text-xs text-slate-400 sm:max-w-xs">
            {activeSession.title}
          </span>
        )}
      </header>

      <div className="flex flex-col items-stretch gap-4 md:flex-row md:items-start md:gap-5">
        <aside
          className={`shrink-0 rounded-2xl border border-slate-800/80 bg-slate-900/50 p-2 transition-all duration-200 ${
            settingsOpen ? 'w-full md:w-72' : 'w-full md:w-12'
          }`}
        >
          <div className="flex items-center justify-between gap-1.5">
            <button
              type="button"
              onClick={handleFlagToggle}
              aria-expanded={settingsOpen}
              title={
                settingsOpen ? 'Закрыть настройки' : 'Открыть настройки чата'
              }
              className={`flex h-9 w-9 shrink-0 cursor-pointer items-center justify-center rounded-lg border transition md:h-8 md:w-8 ${
                settingsOpen
                  ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300'
                  : 'border-slate-800 bg-slate-950/70 text-slate-300 hover:border-emerald-500/40 hover:text-emerald-300'
              }`}
            >
              <Settings className="h-4 w-4" />
            </button>

            {settingsOpen && (
              <div className="flex flex-wrap items-center gap-1">
                <button
                  type="button"
                  onClick={() => setDrawerTab('history')}
                  title="История чатов"
                  className={`inline-flex h-8 cursor-pointer items-center gap-1 rounded-lg px-2 text-xs font-medium transition ${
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
                  title="Выбор нейронки"
                  className={`inline-flex h-8 cursor-pointer items-center gap-1 rounded-lg px-2 text-xs font-medium transition ${
                    drawerTab === 'provider'
                      ? 'bg-slate-800 text-white'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  <Cpu className="h-3.5 w-3.5" />
                  <span>Модель</span>
                </button>

                <button
                  type="button"
                  onClick={handleCreateNewChat}
                  disabled={isLoading}
                  title="Новый чат"
                  className="inline-flex h-8 cursor-pointer items-center gap-1 rounded-lg border border-slate-800 bg-slate-950/70 px-2 text-xs font-medium text-slate-300 transition hover:border-slate-700 hover:text-white disabled:opacity-40"
                >
                  <MessageSquarePlus className="h-3.5 w-3.5" />
                  <span>Новый</span>
                </button>
              </div>
            )}
          </div>

          {settingsOpen && drawerTab === 'provider' && (
            <div className="mt-3 space-y-2 border-t border-slate-800/90 pt-3">
              <p className="text-[11px] font-medium text-slate-400">
                Нейросеть для чата
              </p>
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
                          : 'border-slate-800 bg-slate-950/70 text-slate-300 hover:border-slate-700'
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
            </div>
          )}

          {settingsOpen && drawerTab === 'history' && (
            <div className="mt-3 space-y-2.5 border-t border-slate-800/90 pt-3">
              <div className="relative">
                <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-slate-500" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Поиск по чатам..."
                  className="h-9 w-full rounded-xl border border-slate-800 bg-slate-950/85 pr-7 pl-8 text-xs text-slate-200 placeholder-slate-500 outline-none focus:border-emerald-500/60"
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

              <div className="max-h-56 space-y-1.5 overflow-y-auto pr-0.5 sm:max-h-72">
                {filteredSessions.length === 0 ? (
                  <p className="rounded-xl border border-dashed border-slate-800/90 p-3 text-center text-xs text-slate-500">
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
                            : 'border-slate-800/80 bg-slate-950/65 text-slate-300 hover:border-slate-700'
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
                              className="h-8 min-w-0 flex-1 rounded-lg border border-emerald-500/50 bg-slate-900 px-2 text-xs text-white outline-none"
                            />
                            <button
                              type="button"
                              aria-label="Сохранить название"
                              onClick={() =>
                                saveRenameChat(chatItem.id, getNowMs())
                              }
                              className="cursor-pointer rounded-lg p-1.5 text-emerald-400 hover:bg-slate-800"
                            >
                              <Check className="h-3.5 w-3.5" />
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
                                className="cursor-pointer rounded-lg bg-rose-600/80 px-2.5 py-1 text-[11px] font-medium text-white transition hover:bg-rose-600 disabled:opacity-40"
                              >
                                Да
                              </button>
                              <button
                                type="button"
                                onClick={() => setConfirmDeleteChatId(null)}
                                className="cursor-pointer rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1 text-[11px] text-slate-300 transition hover:text-white"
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
                              className="shrink-0 cursor-pointer rounded-lg p-1.5 text-slate-500 transition hover:bg-slate-800 hover:text-slate-200"
                            >
                              <Pencil className="h-3.5 w-3.5" />
                            </button>

                            <button
                              type="button"
                              aria-label="Удалить чат"
                              disabled={isLoading}
                              onClick={() => setConfirmDeleteChatId(chatItem.id)}
                              className="shrink-0 cursor-pointer rounded-lg p-1.5 text-slate-500 transition hover:bg-rose-950/40 hover:text-rose-300 disabled:opacity-40"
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
        </aside>

        <div className="flex min-h-[58dvh] min-w-0 flex-1 flex-col justify-between gap-3.5 sm:min-h-[520px] sm:gap-5">
          <div
            ref={chatScrollRef}
            className="max-h-[60dvh] space-y-3.5 overflow-y-auto pr-0.5 sm:max-h-[62vh] sm:space-y-4 sm:pr-1"
          >
            {messagesToRender.map((msg) => {
              const isLastAssistant =
                msg.role === 'assistant' && msg.id === lastAssistantMsgId;
              const isCopied = copiedMsgId === msg.id;

              return (
                <div
                  key={msg.id}
                  className={`rounded-2xl p-3.5 text-sm leading-relaxed sm:p-4 ${
                    msg.role === 'user'
                      ? 'ml-auto max-w-[92%] border border-emerald-500/30 bg-emerald-500/10 text-emerald-50 sm:max-w-2xl'
                      : 'mr-auto max-w-full border border-slate-800/90 bg-slate-900/75 text-slate-200 sm:max-w-3xl'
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

                  {msg.role === 'assistant' && msg.quiz && (
                    <InteractiveQuizBlock
                      quiz={msg.quiz}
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
                  )}

                  {msg.appliedLogs && msg.appliedLogs.length > 0 && (
                    <div className="mt-3 space-y-1.5 border-t border-slate-800/80 pt-2.5 text-xs text-emerald-300">
                      {msg.appliedLogs.map((log, idx) => (
                        <div key={idx} className="flex items-start gap-1.5">
                          <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-400" />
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
                            <Check className="h-3.5 w-3.5 text-emerald-400" />
                            <span className="text-emerald-300">
                              Скопировано
                            </span>
                          </>
                        ) : (
                          <>
                            <Copy className="h-3.5 w-3.5" />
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

          <div className="space-y-2">
            {error && (
              <p className="rounded-xl border border-rose-500/30 bg-rose-950/30 px-3.5 py-2.5 text-xs text-rose-300">
                {error}
              </p>
            )}

            <div className="rounded-2xl border border-slate-800 bg-slate-900/85 p-2.5 shadow-lg shadow-black/25 sm:p-3">
              {attachments.length > 0 && (
                <div className="mb-2.5 flex flex-wrap gap-2">
                  {attachments.map((item) => (
                    <div
                      key={item.id}
                      className="relative h-16 w-16 overflow-hidden rounded-xl border border-emerald-500/35 bg-slate-950"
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
                        <X className="h-3 w-3" />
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
                className="flex items-center gap-1.5 sm:gap-2"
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
                  className="inline-flex h-10 w-10 shrink-0 cursor-pointer items-center justify-center rounded-xl border border-slate-700/80 bg-slate-950 text-slate-300 transition hover:border-emerald-500/50 hover:text-emerald-300 disabled:opacity-40"
                >
                  <ImagePlus className="h-4 w-4" />
                </button>

                <input
                  type="text"
                  value={input}
                  onChange={(e) => setInput(e.target.value)}
                  onPaste={(e) => void handlePaste(e)}
                  placeholder="Напиши вопрос или прикрепи фото..."
                  className="h-10 min-w-0 flex-1 bg-transparent px-1.5 text-sm text-white placeholder-slate-500 outline-none sm:px-2"
                />

                <button
                  type="submit"
                  aria-label="Отправить"
                  disabled={
                    isLoading || (!input.trim() && attachments.length === 0)
                  }
                  className="inline-flex h-10 shrink-0 cursor-pointer items-center justify-center gap-1.5 rounded-xl bg-emerald-600 px-3 text-sm font-medium text-white transition hover:bg-emerald-500 disabled:opacity-40 sm:gap-2 sm:px-4"
                >
                  <Send className="h-4 w-4" />
                  <span className="hidden sm:inline">Отправить</span>
                </button>
              </form>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}