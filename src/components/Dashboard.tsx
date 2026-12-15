import {
  TrendingUp,
  Clock,
  Target,
} from 'lucide-react';
export default function Dashboard() {
  return (
    <div className="max-w-6xl mx-auto">
      <div className="mb-8">
        <h2 className="text-2xl font-bold text-white mb-1">Привет, ученик!</h2>
        <p className="text-slate-400">
          Это твой умный помощник по учёбе. Выбери раздел, чтобы начать.
        </p>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4 mb-8">
        <div className="bg-slate-800/50 border border-slate-800 rounded-xl p-5">
          <div className="flex items-center gap-3 mb-2">
            <div className="w-9 h-9 rounded-lg bg-emerald-500/15 flex items-center justify-center">
              <TrendingUp className="w-4 h-4 text-emerald-400" />
            </div>
            <span className="text-sm text-slate-400">Средний балл</span>
          </div>
          <p className="text-3xl font-bold text-white">—</p>
          <p className="text-xs text-slate-500 mt-1">Пока нет оценок</p>
        </div>

        <div className="bg-slate-800/50 border border-slate-800 rounded-xl p-5">
          <div className="flex items-center gap-3 mb-2">
            <div className="w-9 h-9 rounded-lg bg-sky-500/15 flex items-center justify-center">
              <Clock className="w-4 h-4 text-sky-400" />
            </div>
            <span className="text-sm text-slate-400">Активных заданий</span>
          </div>
          <p className="text-3xl font-bold text-white">0</p>
          <p className="text-xs text-slate-500 mt-1">Нечего делать</p>
        </div>

        <div className="bg-slate-800/50 border border-slate-800 rounded-xl p-5">
          <div className="flex items-center gap-3 mb-2">
            <div className="w-9 h-9 rounded-lg bg-amber-500/15 flex items-center justify-center">
              <Target className="w-4 h-4 text-amber-400" />
            </div>
            <span className="text-sm text-slate-400">Предметов</span>
          </div>
          <p className="text-3xl font-bold text-white">0</p>
          <p className="text-xs text-slate-500 mt-1">Добавьте первый предмет</p>
        </div>
      </div>

      <div className="rounded-2xl border border-slate-800 bg-slate-800/30 p-6 sm:p-8">
        <h3 className="text-lg font-semibold text-white mb-2">Рабочее пространство</h3>
        <p className="max-w-xl text-sm leading-6 text-slate-400">
          Здесь будет выбранный раздел. Открой меню по кнопке с тремя полосками, чтобы перейти к предметам, расписанию, оценкам, заданиям или тестам.
        </p>
      </div>
    </div>
  );
}
