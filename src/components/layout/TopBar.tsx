import { Menu, Plus } from 'lucide-react';
import type { AppSection } from '../../models';

const SECTION_TITLES: Record<AppSection, string> = {
  dashboard: 'Dashboard',
  'new-meeting': 'Nova reunião',
  history: 'Histórico',
  'action-plan': 'Plano de ação',
  agenda: 'Agenda',
  'ai-chat': 'Chat com IA',
  settings: 'Configurações',
};

interface TopBarProps {
  activeSection: AppSection;
  onOpenMobileMenu: () => void;
  onStartNewMeeting: () => void;
}

export function TopBar({
  activeSection,
  onOpenMobileMenu,
  onStartNewMeeting,
}: TopBarProps) {
  return (
    <header className="sticky top-0 z-30 flex h-16 items-center justify-between gap-4 border-b border-[#262B38] bg-[#111318]/90 px-4 backdrop-blur-md sm:px-6 lg:px-8">
      <div className="flex items-center gap-3 min-w-0">
        <button
          type="button"
          onClick={onOpenMobileMenu}
          aria-label="Abrir menu lateral"
          className="flex h-10 w-10 items-center justify-center rounded-lg border border-[#262B38] bg-[#171A21] text-[#D1D6E3] hover:bg-[#1D212B] lg:hidden shrink-0"
        >
          <Menu className="h-5 w-5" />
        </button>
        <div className="flex items-center gap-2 text-sm min-w-0">
          <span className="hidden text-[#7E8799] sm:inline whitespace-nowrap">
            Meeting AI
          </span>
          <span className="hidden text-[#4C556A] sm:inline" aria-hidden="true">
            /
          </span>
          <h1 className="text-base font-semibold text-[#EEF0F6] truncate">
            {SECTION_TITLES[activeSection]}
          </h1>
        </div>
      </div>

      {activeSection !== 'new-meeting' && (
        <button
          type="button"
          onClick={onStartNewMeeting}
          className="inline-flex h-10 items-center gap-2 rounded-lg bg-[#6366F1] px-4 text-sm font-medium text-white transition-colors hover:bg-[#5457E5] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#818CF8] whitespace-nowrap shrink-0"
        >
          <Plus className="h-4 w-4" aria-hidden="true" />
          <span>Nova reunião</span>
        </button>
      )}
    </header>
  );
}
