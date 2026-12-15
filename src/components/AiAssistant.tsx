import { useEffect, useMemo, useState } from 'react';
import { Bot, CheckCircle2, Send, Sparkles, Trash2 } from 'lucide-react';
import type { HomeworkItem } from '../types';
import {
  getAvailableAiProviders,
  loadHomeworkFromStorage,
  loadSelectedAiProvider,
  saveHomeworkToStorage,
  saveSelectedAiProvider,
  sendAiMessage,
  type AiProviderId,
} from '../services/aiAssistant';

interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  providerLabel?: string;
  appliedLogs?: string[];
}

const QUICK_PROMPTS = [
  'Задали по физике §14 закон Ома, а по математике №142',
  'Получил 8 по физике за самостоятельную',
  'Кратко разбери закон Ома и задай 3 вопроса для проверки',
];
const AI_DRAFT_PROMPT_STORAGE_KEY = 'priority_ai_draft_prompt_v1';

let msgSeq = 0;

function makeMsgId(prefix: 'u' | 'a'): string {
  msgSeq += 1;
  return `${prefix}-${msgSeq}-${Math.random().toString(36).slice(2, 7)}`;
}

function formatChatText(text: string): string {
  return text
    .replace(/\r\n/g, '\n')
    .replace(/\\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n');
}

export default function AiAssistant() {
  const providers = useMemo(() => getAvailableAiProviders(), []);
  const [selectedProvider, setSelectedProvider] = useState<AiProviderId>(() =>
    loadSelectedAiProvider()
  );

  const activeProviderMeta = useMemo(
    () =>
      providers.find((p) => p.id === selectedProvider) ?? providers[0],
    [providers, selectedProvider]
  );

  const [messages, setMessages] = useState<ChatMessage[]>([
    {
      id: 'welcome',
      role: 'assistant',
      text: 'Напиши, что задали или какие оценки получил — я сам раскидаю это по данным и подскажу, с чего начать.',
    },
  ]);

  const [input, setInput] = useState('');
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [homework, setHomework] = useState<HomeworkItem[]>(() =>
    loadHomeworkFromStorage()
  );

  const handleProviderChange = (nextProvider: AiProviderId) => {
    setSelectedProvider(nextProvider);
    saveSelectedAiProvider(nextProvider);
    setError(null);
  };

  const toggleHomeworkDone = (id: string) => {
    const next = homework.map((item) =>
      item.id === id ? { ...item, completed: !item.completed } : item
    );
    setHomework(next);
    saveHomeworkToStorage(next);
  };

  const deleteHomework = (id: string) => {
    const next = homework.filter((item) => item.id !== id);
    setHomework(next);
    saveHomeworkToStorage(next);
  };

  const handleSend = async (textToSend?: string) => {
    const rawSource = typeof textToSend === 'string' ? textToSend : input;
    const content = rawSource.trim();
    if (!content || isLoading) return;

    const userMsg: ChatMessage = {
      id: makeMsgId('u'),
      role: 'user',
      text: content,
    };

    const nextHistory = [...messages, userMsg];
    setMessages(nextHistory);
    if (typeof textToSend !== 'string') setInput('');
    setError(null);
    setIsLoading(true);

    try {
      const result = await sendAiMessage(
        content,
        nextHistory.map((m) => ({ role: m.role, text: m.text })),
        selectedProvider
      );
      setMessages((prev) => [
        ...prev,
        {
          id: makeMsgId('a'),
          role: 'assistant',
          text: result.reply,
          providerLabel: activeProviderMeta?.label,
          appliedLogs: result.appliedLogs,
        },
      ]);
      setHomework(loadHomeworkFromStorage());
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
          void handleSend(cleanDraft);
        });
      }
    } catch {
      // ignore
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div className="mx-auto max-w-5xl space-y-6">
      <header className="flex flex-wrap items-center justify-between gap-3 pl-14 sm:pl-16 md:pl-0">
        <div className="flex items-center gap-3">
          <div className="flex h-11 w-11 items-center justify-center rounded-xl border border-emerald-500/30 bg-emerald-500/10 text-emerald-400">
            <Bot className="h-5 w-5" />
          </div>
          <div>
            <h1 className="text-2xl font-bold text-white">ИИ-центр</h1>
            <p className="text-sm text-slate-400">
              Запись оценок и ДЗ в один клик, разбор тем и мини-тесты
            </p>
          </div>
        </div>

        <div className="flex flex-col items-start sm:items-end">
          <div className="flex items-center gap-2">
            <label
              htmlFor="ai-provider-select"
              className="text-xs text-slate-400"
            >
              Модель:
            </label>
            <select
              id="ai-provider-select"
              value={selectedProvider}
              onChange={(e) =>
                handleProviderChange(e.target.value as AiProviderId)
              }
              className="cursor-pointer rounded-xl border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-medium text-slate-200 outline-none transition hover:border-emerald-500/50 focus:border-emerald-500"
            >
              {providers.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.label} ({p.modelName})
                  {p.configured ? '' : ' • нет ключа'}
                </option>
              ))}
            </select>
          </div>
          {activeProviderMeta && (
            <span className="mt-1 text-[11px] text-slate-500">
              {activeProviderMeta.networkHint}
            </span>
          )}
        </div>
      </header>

      <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
        <div className="flex min-h-[460px] flex-col justify-between rounded-2xl border border-slate-800 bg-slate-900/60 p-4 sm:p-5 lg:col-span-8">
          <div className="space-y-3 overflow-y-auto pr-1">
            {messages.map((msg) => (
              <div
                key={msg.id}
                className={`rounded-2xl p-3.5 text-sm leading-relaxed ${
                  msg.role === 'user'
                    ? 'ml-8 border border-emerald-500/30 bg-emerald-500/10 text-emerald-50'
                    : 'mr-4 border border-slate-800 bg-slate-950/80 text-slate-200'
                }`}
              >
                {msg.role === 'assistant' && msg.providerLabel && (
                  <p className="mb-1 text-[11px] text-slate-500">
                    {msg.providerLabel}
                  </p>
                )}
                <p className="whitespace-pre-wrap">{formatChatText(msg.text)}</p>
                {msg.appliedLogs && msg.appliedLogs.length > 0 && (
                  <div className="mt-2.5 space-y-1 border-t border-slate-800/80 pt-2 text-xs text-emerald-300">
                    {msg.appliedLogs.map((log, idx) => (
                      <div key={idx} className="flex items-center gap-1.5">
                        <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
                        <span>{log}</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            ))}

            {isLoading && (
              <div className="mr-4 flex items-center gap-2 rounded-2xl border border-slate-800 bg-slate-950/80 p-3.5 text-xs text-slate-400">
                <Sparkles className="h-4 w-4 animate-pulse text-emerald-400" />
                <span>Думаю и сверяюсь с твоими данными...</span>
              </div>
            )}
          </div>

          <div className="mt-4 space-y-3 border-t border-slate-800 pt-3">
            <div className="flex flex-wrap gap-1.5">
              {QUICK_PROMPTS.map((prompt) => (
                <button
                  key={prompt}
                  type="button"
                  disabled={isLoading}
                  onClick={() => void handleSend(prompt)}
                  className="cursor-pointer rounded-xl border border-slate-800 bg-slate-950/80 px-2.5 py-1.5 text-left text-xs text-slate-400 transition hover:border-emerald-500/40 hover:text-emerald-300"
                >
                  {prompt}
                </button>
              ))}
            </div>

            {error && (
              <p className="rounded-xl border border-rose-500/30 bg-rose-950/30 px-3 py-2 text-xs text-rose-300">
                {error}
              </p>
            )}

            <form
              onSubmit={(e) => {
                e.preventDefault();
                void handleSend();
              }}
              className="flex items-center gap-2"
            >
              <input
                type="text"
                value={input}
                onChange={(e) => setInput(e.target.value)}
                placeholder="Напиши, что задали, какие оценки получил или попроси тест..."
                className="min-w-0 flex-1 rounded-xl border border-slate-700 bg-slate-950 px-3.5 py-2.5 text-sm text-white placeholder-slate-500 outline-none focus:border-emerald-500"
              />
              <button
                type="submit"
                disabled={isLoading || !input.trim()}
                className="inline-flex cursor-pointer items-center gap-2 rounded-xl bg-emerald-600 px-4 py-2.5 text-sm font-medium text-white transition hover:bg-emerald-500 disabled:opacity-40"
              >
                <Send className="h-4 w-4" />
                <span>Отправить</span>
              </button>
            </form>
          </div>
        </div>

        <aside className="rounded-2xl border border-slate-800 bg-slate-900/60 p-4 sm:p-5 lg:col-span-4">
          <h2 className="text-sm font-semibold text-white">Задачи от ИИ</h2>
          <p className="mt-0.5 text-xs text-slate-400">
            То, что нейронка записала из переписки
          </p>

          {homework.length === 0 ? (
            <p className="mt-4 rounded-xl border border-dashed border-slate-800 p-4 text-xs text-slate-500">
              Пока пусто. Напиши в чат, что задали по предметам.
            </p>
          ) : (
            <div className="mt-4 space-y-2.5">
              {homework.map((item) => (
                <div
                  key={item.id}
                  className="rounded-xl border border-slate-800 bg-slate-950/75 p-3"
                >
                  <div className="flex items-start justify-between gap-2">
                    <button
                      type="button"
                      onClick={() => toggleHomeworkDone(item.id)}
                      className="cursor-pointer text-left"
                    >
                      <p className="text-xs font-semibold text-emerald-400">
                        {item.subjectName} •{' '}
                        <span className="uppercase text-slate-400">
                          {item.priority}
                        </span>
                      </p>
                      <p
                        className={`mt-1 text-xs ${
                          item.completed
                            ? 'text-slate-500 line-through'
                            : 'text-slate-200'
                        }`}
                      >
                        {item.task}
                      </p>
                    </button>
                    <button
                      type="button"
                      aria-label="Удалить задачу"
                      onClick={() => deleteHomework(item.id)}
                      className="cursor-pointer rounded-lg p-1 text-slate-500 hover:bg-rose-950/40 hover:text-rose-300"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </aside>
      </div>
    </div>
  );
}