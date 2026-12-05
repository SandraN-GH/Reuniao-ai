import { useCallback, useEffect, useState } from 'react';
import {
  ArrowRight,
  CalendarDays,
  CheckSquare,
  Clock,
  FileText,
  FolderOpen,
  Plus,
} from 'lucide-react';
import type { ActionItem, AppSection, CalendarEvent, DashboardMetrics, Meeting } from '../../models';
import { meetingService } from '../../services/meetingService';
import {
  formatDateBr,
  formatDateTimeBr,
  formatDurationSummary,
  getActionPriorityLabel,
  getMeetingStatusLabel,
  getMeetingStatusTextClass,
  getModalityLabel,
} from '../../utils/formatters';
import { EmptyState } from '../common/EmptyState';
import { ErrorBanner } from '../common/ErrorBanner';

interface DashboardViewProps {
  onNavigate: (section: AppSection) => void;
  onOpenMeetingHistory: (meetingId: string) => void;
}

export function DashboardView({
  onNavigate,
  onOpenMeetingHistory,
}: DashboardViewProps) {
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [metrics, setMetrics] = useState<DashboardMetrics | null>(null);
  const [recentMeetings, setRecentMeetings] = useState<Meeting[]>([]);
  const [pendingActions, setPendingActions] = useState<ActionItem[]>([]);
  const [upcomingEvents, setUpcomingEvents] = useState<CalendarEvent[]>([]);

  const loadDashboard = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await meetingService.getDashboardData();
      setMetrics(data.metrics);
      setRecentMeetings(data.recentMeetings);
      setPendingActions(data.pendingActions);
      setUpcomingEvents(data.upcomingEvents);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Não foi possível carregar os indicadores do painel.'
      );
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadDashboard();
  }, [loadDashboard]);

  if (loading) {
    return (
      <div className="space-y-6" aria-busy="true" aria-label="Carregando painel">
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
          {[0, 1, 2, 3].map((idx) => (
            <div
              key={idx}
              className="h-28 animate-pulse rounded-xl border border-[#262B38] bg-[#171A21]"
            />
          ))}
        </div>
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
          <div className="h-80 animate-pulse rounded-xl border border-[#262B38] bg-[#171A21] lg:col-span-2" />
          <div className="h-80 animate-pulse rounded-xl border border-[#262B38] bg-[#171A21]" />
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-8">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h2 className="text-2xl font-bold tracking-tight text-[#EEF0F6] text-balance">
            Visão geral das reuniões
          </h2>
          <p className="mt-1 text-sm text-[#9BA3B4]">
            Indicadores calculados em tempo real a partir dos registros armazenados localmente.
          </p>
        </div>
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={() => onNavigate('history')}
            className="inline-flex h-10 items-center gap-2 rounded-lg border border-[#262B38] bg-[#171A21] px-4 text-sm font-medium text-[#D1D6E3] transition-colors hover:bg-[#1D212B] whitespace-nowrap shrink-0"
          >
            Ver histórico
          </button>
        </div>
      </div>

      {error && <ErrorBanner message={error} onDismiss={() => setError(null)} />}

      <section aria-label="Indicadores principais">
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
          <div className="rounded-xl border border-[#262B38] bg-[#171A21] p-5">
            <div className="flex items-center justify-between text-xs font-medium text-[#9BA3B4]">
              <span>Reuniões registradas</span>
              <FileText className="h-4 w-4 text-[#818CF8]" aria-hidden="true" />
            </div>
            <p className="mt-3 text-3xl font-bold tracking-tight text-[#EEF0F6] tabular-nums">
              {metrics?.totalMeetings ?? 0}
            </p>
            <p className="mt-2 text-xs text-[#7E8799] tabular-nums">
              {metrics?.completedMeetings ?? 0} concluídas ·{' '}
              {metrics?.activeOrScheduledMeetings ?? 0} ativas ou agendadas
            </p>
          </div>

          <div className="rounded-xl border border-[#262B38] bg-[#171A21] p-5">
            <div className="flex items-center justify-between text-xs font-medium text-[#9BA3B4]">
              <span>Tempo acumulado</span>
              <Clock className="h-4 w-4 text-[#818CF8]" aria-hidden="true" />
            </div>
            <p className="mt-3 text-3xl font-bold tracking-tight text-[#EEF0F6] tabular-nums">
              {formatDurationSummary(metrics?.totalDurationSeconds ?? 0)}
            </p>
            <p className="mt-2 text-xs text-[#7E8799] tabular-nums">
              {metrics?.totalTranscriptSegments ?? 0} segmentos transcritos
            </p>
          </div>

          <div className="rounded-xl border border-[#262B38] bg-[#171A21] p-5">
            <div className="flex items-center justify-between text-xs font-medium text-[#9BA3B4]">
              <span>Ações pendentes</span>
              <CheckSquare className="h-4 w-4 text-[#818CF8]" aria-hidden="true" />
            </div>
            <p className="mt-3 text-3xl font-bold tracking-tight text-[#EEF0F6] tabular-nums">
              {metrics?.pendingActionItems ?? 0}
            </p>
            <p className="mt-2 text-xs text-[#7E8799] tabular-nums">
              {metrics?.completedActionItems ?? 0} concluídas no plano de ação
            </p>
          </div>

          <div className="rounded-xl border border-[#262B38] bg-[#171A21] p-5">
            <div className="flex items-center justify-between text-xs font-medium text-[#9BA3B4]">
              <span>Agenda futura</span>
              <CalendarDays className="h-4 w-4 text-[#818CF8]" aria-hidden="true" />
            </div>
            <p className="mt-3 text-3xl font-bold tracking-tight text-[#EEF0F6] tabular-nums">
              {metrics?.upcomingEventsCount ?? 0}
            </p>
            <p className="mt-2 text-xs text-[#7E8799] tabular-nums">
              {metrics?.totalParticipants ?? 0} participantes vinculados
            </p>
          </div>
        </div>
      </section>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
        <section className="rounded-xl border border-[#262B38] bg-[#171A21] p-5 lg:col-span-2">
          <div className="flex items-center justify-between gap-4 border-b border-[#262B38] pb-4">
            <div>
              <h3 className="text-base font-semibold text-[#EEF0F6]">
                Reuniões recentes
              </h3>
              <p className="mt-0.5 text-xs text-[#7E8799]">
                Últimos registros ordenados por data agendada
              </p>
            </div>
            {recentMeetings.length > 0 && (
              <button
                type="button"
                onClick={() => onNavigate('history')}
                className="inline-flex items-center gap-1.5 text-xs font-medium text-[#818CF8] hover:text-[#A5B4FC] whitespace-nowrap shrink-0"
              >
                <span>Ver todas</span>
                <ArrowRight className="h-3.5 w-3.5" />
              </button>
            )}
          </div>

          {recentMeetings.length === 0 ? (
            <div className="pt-5">
              <EmptyState
                icon={<FolderOpen className="h-5 w-5" />}
                title="Nenhuma reunião registrada"
                description="Os indicadores e a lista de reuniões recentes são preenchidos exclusivamente com dados reais cadastrados por você."
                actionLabel="Registrar primeira reunião"
                onAction={() => onNavigate('new-meeting')}
              />
            </div>
          ) : (
            <div className="divide-y divide-[#262B38]">
              {recentMeetings.map((meeting) => (
                <button
                  key={meeting.id}
                  type="button"
                  onClick={() => onOpenMeetingHistory(meeting.id)}
                  className="flex w-full items-center justify-between gap-4 py-3.5 text-left transition-colors hover:bg-[#1D212B]/60 px-2 -mx-2 rounded-lg"
                >
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-medium text-[#EEF0F6] truncate">
                      {meeting.title}
                    </p>
                    <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-[#9BA3B4] tabular-nums">
                      <span>{getModalityLabel(meeting.modality)}</span>
                      <span aria-hidden="true">·</span>
                      <span>{formatDateTimeBr(meeting.scheduledAt)}</span>
                      <span aria-hidden="true">·</span>
                      <span>{meeting.participantIds.length} participantes</span>
                      {meeting.durationSeconds > 0 && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span>{formatDurationSummary(meeting.durationSeconds)}</span>
                        </>
                      )}
                    </div>
                  </div>
                  <div className="flex items-center gap-3 shrink-0">
                    <span
                      className={`text-xs font-medium whitespace-nowrap ${getMeetingStatusTextClass(
                        meeting.status
                      )}`}
                    >
                      {getMeetingStatusLabel(meeting.status)}
                    </span>
                    <ArrowRight className="h-4 w-4 text-[#5E6678]" aria-hidden="true" />
                  </div>
                </button>
              ))}
            </div>
          )}
        </section>

        <div className="space-y-6">
          <section className="rounded-xl border border-[#262B38] bg-[#171A21] p-5">
            <div className="flex items-center justify-between gap-3 border-b border-[#262B38] pb-3.5">
              <h3 className="text-base font-semibold text-[#EEF0F6]">
                Ações prioritárias
              </h3>
              <button
                type="button"
                onClick={() => onNavigate('action-plan')}
                className="text-xs font-medium text-[#818CF8] hover:text-[#A5B4FC] whitespace-nowrap shrink-0"
              >
                Plano completo
              </button>
            </div>

            {pendingActions.length === 0 ? (
              <div className="py-6 text-center">
                <p className="text-sm text-[#9BA3B4]">
                  Nenhum item de ação pendente no momento.
                </p>
                <button
                  type="button"
                  onClick={() => onNavigate('action-plan')}
                  className="mt-3 inline-flex items-center gap-1.5 text-xs font-medium text-[#818CF8] hover:text-[#A5B4FC]"
                >
                  <Plus className="h-3.5 w-3.5" />
                  <span>Adicionar tarefa</span>
                </button>
              </div>
            ) : (
              <ul className="divide-y divide-[#262B38]">
                {pendingActions.map((item) => (
                  <li key={item.id} className="py-3">
                    <p className="text-sm font-medium text-[#EEF0F6] truncate">
                      {item.title}
                    </p>
                    <div className="mt-1 flex items-center gap-2 text-xs text-[#9BA3B4] tabular-nums">
                      <span>{item.assigneeName}</span>
                      <span aria-hidden="true">·</span>
                      <span>Prioridade {getActionPriorityLabel(item.priority)}</span>
                      {item.dueDate && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span>Até {formatDateBr(item.dueDate)}</span>
                        </>
                      )}
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section className="rounded-xl border border-[#262B38] bg-[#171A21] p-5">
            <div className="flex items-center justify-between gap-3 border-b border-[#262B38] pb-3.5">
              <h3 className="text-base font-semibold text-[#EEF0F6]">
                Próximos eventos
              </h3>
              <button
                type="button"
                onClick={() => onNavigate('agenda')}
                className="text-xs font-medium text-[#818CF8] hover:text-[#A5B4FC] whitespace-nowrap shrink-0"
              >
                Ver agenda
              </button>
            </div>

            {upcomingEvents.length === 0 ? (
              <div className="py-6 text-center">
                <p className="text-sm text-[#9BA3B4]">
                  Nenhum evento futuro agendado.
                </p>
                <button
                  type="button"
                  onClick={() => onNavigate('agenda')}
                  className="mt-3 inline-flex items-center gap-1.5 text-xs font-medium text-[#818CF8] hover:text-[#A5B4FC]"
                >
                  <Plus className="h-3.5 w-3.5" />
                  <span>Agendar evento</span>
                </button>
              </div>
            ) : (
              <ul className="divide-y divide-[#262B38]">
                {upcomingEvents.map((ev) => (
                  <li key={ev.id} className="py-3">
                    <p className="text-sm font-medium text-[#EEF0F6] truncate">
                      {ev.title}
                    </p>
                    <div className="mt-1 flex items-center gap-2 text-xs text-[#9BA3B4] tabular-nums">
                      <span>
                        {ev.startAt ? formatDateTimeBr(ev.startAt) : 'Horário a definir'}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span>{getModalityLabel(ev.modality)}</span>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}
