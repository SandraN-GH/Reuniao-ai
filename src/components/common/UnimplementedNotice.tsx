import { Info } from 'lucide-react';

interface UnimplementedNoticeProps {
  title: string;
  description: string;
}

export function UnimplementedNotice({ title, description }: UnimplementedNoticeProps) {
  return (
    <div className="rounded-xl border border-amber-500/25 bg-amber-950/20 px-4 py-3.5 text-sm">
      <div className="flex items-start gap-2.5">
        <Info className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" aria-hidden="true" />
        <div>
          <p className="font-medium text-amber-200">
            Recurso ainda não implementado: {title}
          </p>
          <p className="mt-1 text-xs leading-relaxed text-amber-200/80">
            {description}
          </p>
        </div>
      </div>
    </div>
  );
}
