
import type { LucideIcon } from 'lucide-react';

interface PlaceholderProps {
  title: string;
  description: string;
  icon: LucideIcon;
}

export default function Placeholder({
  title,
  description,
  icon: Icon,
}: PlaceholderProps) {
  return (
    <div className="mx-auto max-w-6xl">
      <div className="pl-14 sm:pl-16 md:pl-0">
        <h2 className="mb-1 text-xl font-bold text-white sm:text-2xl">
          {title}
        </h2>
        <p className="mb-6 text-sm text-slate-400 sm:mb-8">{description}</p>
      </div>

      <div className="flex flex-col items-center justify-center rounded-2xl border border-dashed border-slate-700 bg-slate-900/75 px-4 py-14 text-center sm:py-20">
        <div className="mb-4 flex h-14 w-14 items-center justify-center rounded-2xl border border-slate-700 bg-[#050811] sm:h-16 sm:w-16">
          <Icon className="h-6 w-6 text-slate-400 sm:h-7 sm:w-7" />
        </div>
        <p className="text-sm font-medium text-slate-300">Этот раздел скоро появится</p>
      </div>
    </div>
  );
}