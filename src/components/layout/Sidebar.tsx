import {
  CalendarDays,
  CheckSquare,
  History,
  LayoutDashboard,
  MessageSquareText,
  PlusCircle,
  Settings,
  X,
} from 'lucide-react';
import type { ReactNode } from 'react';
import type { AppSection } from '../../models';

interface NavItem {
  id: AppSection;
  label: string;
  icon: ReactNode;
}

const NAV_ITEMS: NavItem[] = [
  { id: 'dashboard', label: 'Dashboard', icon: <LayoutDashboard className="h-4 w-4" /> },
  { id: 'new-meeting', label: 'Nova reunião', icon: <PlusCircle className="h-4 w-4" /> },
  { id: 'history', label: 'Histórico', icon: <History className="h-4 w-4" /> },
  { id: 'action-plan', label: 'Plano de ação', icon: <CheckSquare className="h-4 w-4" /> },
  { id: 'agenda', label: 'Agenda', icon: <CalendarDays className="h-4 w-4" /> },
  { id: 'ai-chat', label: 'Chat com IA', icon: <MessageSquareText className="h-4 w-4" /> },
  { id: 'settings', label: 'Configurações', icon: <Settings className="h-4 w-4" /> },
];

interface SidebarProps {
  activeSection: AppSection;
  onSelectSection: (section: AppSection) => void;
  mobileOpen: boolean;
  onCloseMobile: () => void;
}

export function Sidebar({
  activeSection,
  onSelectSection,
  mobileOpen,
  onCloseMobile,
}: SidebarProps) {
  const handleSelect = (section: AppSection) => {
    onSelectSection(section);
    onCloseMobile();
  };

  const navContent = (
    <div className="flex h-full flex-col justify-between bg-[#151820] px-4 py-5">
      <div>
        <div className="flex items-center justify-between px-2 pb-6">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-gradient-to-br from-[#6366F1] to-[#7C3AED] text-white font-semibold text-sm">
              M
            </div>
            <span className="text-base font-bold tracking-tight text-[#EEF0F6] whitespace-nowrap truncate">
              Meeting AI
            </span>
          </div>
          <button
            type="button"
            onClick={onCloseMobile}
            aria-label="Fechar menu lateral"
            className="flex h-9 w-9 items-center justify-center rounded-lg text-[#9BA3B4] hover:bg-[#1D212B] hover:text-white lg:hidden"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <nav aria-label="Navegação principal" className="space-y-1">
          {NAV_ITEMS.map((item) => {
            const isActive = activeSection === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => handleSelect(item.id)}
                aria-current={isActive ? 'page' : undefined}
                className={`flex h-10 w-full items-center gap-3 rounded-lg px-3 text-sm font-medium transition-colors whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#818CF8] ${
                  isActive
                    ? 'bg-[#6366F1]/18 text-[#C7D2FE] ring-1 ring-inset ring-[#6366F1]/35'
                    : 'text-[#9BA3B4] hover:bg-[#1D212B] hover:text-[#EEF0F6]'
                }`}
              >
                <span className={isActive ? 'text-[#818CF8]' : 'text-[#737B8C]'}>
                  {item.icon}
                </span>
                <span className="truncate">{item.label}</span>
              </button>
            );
          })}
        </nav>
      </div>

      <div className="border-t border-[#262B38] pt-4 px-2">
        <p className="text-xs leading-relaxed text-[#7E8799]">
          Dados estruturados em IndexedDB local. Sem áudio bruto ou segredos no navegador.
        </p>
      </div>
    </div>
  );

  return (
    <>
      <aside className="hidden w-[256px] shrink-0 border-r border-[#262B38] lg:block">
        <div className="sticky top-0 h-screen">{navContent}</div>
      </aside>

      {mobileOpen && (
        <div className="fixed inset-0 z-40 flex lg:hidden">
          <div
            className="fixed inset-0 bg-black/65"
            onClick={onCloseMobile}
            aria-hidden="true"
          />
          <aside className="relative z-50 w-[268px] max-w-[85vw] border-r border-[#262B38]">
            {navContent}
          </aside>
        </div>
      )}
    </>
  );
}
