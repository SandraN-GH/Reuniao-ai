import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  CalendarDays,
  Download,
  Edit3,
  ExternalLink,
  MapPin,
  Plus,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import type {
  CalendarEvent,
  CalendarEventStatus,
  Meeting,
  MeetingModality,
} from '../../models';
import { meetingService } from '../../services/meetingService';
import { downloadTextFile } from '../../utils/exportTranscript';
import {
  formatDateTimeBr,
  getCalendarStatusLabel,
  getModalityLabel,
  toLocalDateTimeInputValue,
} from '../../utils/formatters';
import { ConfirmDialog } from '../common/ConfirmDialog';
import { EmptyState } from '../common/EmptyState';
import { ErrorBanner } from '../common/ErrorBanner';

interface AgendaViewProps {
  onOpenMeetingHistory?: (meetingId: string) => void;
}

function buildIcsContent(ev: CalendarEvent): string {
  if (!ev.startAt) return '';
  const start = new Date(ev.startAt);
  const end = ev.endAt ? new Date(ev.endAt) : new Date(start.getTime() + 3600000);
  const fmt = (d: Date) =>
    d.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
  const escapeIcs = (s: string) =>
    s.replace(/\\/g, '\\\\').replace(/\n/g, '\\n').replace(/,/g, '\\,').replace(/;/g, '\\;');

  return [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Meeting AI//Agenda Local//PT-BR',
    'BEGIN:VEVENT',
    `UID:${ev.id}@meeting-ai.local`,
    `DTSTAMP:${fmt(new Date())}`,
    `DTSTART:${fmt(start)}`,
    `DTEND:${fmt(end)}`,
    `SUMMARY:${escapeIcs(ev.title)}`,
    ev.description ? `DESCRIPTION:${escapeIcs(ev.description)}` : '',
    ev.locationOrLink ? `LOCATION:${escapeIcs(ev.locationOrLink)}` : '',
    'END:VEVENT',
    'END:VCALENDAR',
  ]
    .filter(Boolean)
    .join('\r\n');
}

export function AgendaView({ onOpenMeetingHistory }: AgendaViewProps) {
  const [events, setEvents] = useState<CalendarEvent[]>([]);
  const [meetings, setMeetings] = useState<Meeting[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  // Filtros completos
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | CalendarEventStatus>('all');
  const [modalityFilter, setModalityFilter] = useState<'all' | MeetingModality>('all');
  const [meetingFilter, setMeetingFilter] = useState<string>('all');
  const [assigneeFilter, setAssigneeFilter] = useState<string>('all');
  const [periodFilter, setPeriodFilter] = useState<
    'all' | 'upcoming' | 'past' | 'no_date'
  >('all');

  // Formulário CRUD
  const [formOpen, setFormOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [formMeetingId, setFormMeetingId] = useState<string>('');
  const [formTitle, setFormTitle] = useState('');
  const [formDescription, setFormDescription] = useState('');
  const [formAssigneeName, setFormAssigneeName] = useState('');
  const [formNoDate, setFormNoDate] = useState(false);
  const [formStartAt, setFormStartAt] = useState(() => toLocalDateTimeInputValue());
  const [formEndAt, setFormEndAt] = useState(() =>
    toLocalDateTimeInputValue(new Date(Date.now() + 60 * 60 * 1000))
  );
  const [formModality, setFormModality] = useState<MeetingModality>('online');
  const [formLocationOrLink, setFormLocationOrLink] = useState('');
  const [formStatus, setFormStatus] = useState<CalendarEventStatus>('scheduled');

  const [deleteTargetId, setDeleteTargetId] = useState<string | null>(null);

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [loadedEvents, loadedMeetings] = await Promise.all([
        meetingService.listCalendarEvents(),
        meetingService.listMeetings(),
      ]);
      setEvents(loadedEvents);
      setMeetings(loadedMeetings);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao carregar agenda.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const meetingMap = useMemo(() => {
    const map = new Map<string, Meeting>();
    meetings.forEach((m) => map.set(m.id, m));
    return map;
  }, [meetings]);

  const distinctAssignees = useMemo(() => {
    const set = new Set<string>();
    events.forEach((ev) => {
      if (ev.assigneeName?.trim()) set.add(ev.assigneeName.trim());
    });
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }, [events]);

  const nowIso = new Date().toISOString();

  const filteredEvents = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return events.filter((ev) => {
      if (statusFilter !== 'all' && ev.status !== statusFilter) return false;
      if (modalityFilter !== 'all' && ev.modality !== modalityFilter) return false;
      if (meetingFilter === 'independent' && ev.meetingId !== null) return false;
      if (
        meetingFilter !== 'all' &&
        meetingFilter !== 'independent' &&
        ev.meetingId !== meetingFilter
      ) {
        return false;
      }
      if (
        assigneeFilter !== 'all' &&
        (ev.assigneeName || 'a definir') !== assigneeFilter
      ) {
        return false;
      }
      if (periodFilter === 'no_date' && ev.startAt !== null) return false;
      if (periodFilter === 'upcoming' && (!ev.startAt || ev.startAt < nowIso)) return false;
      if (periodFilter === 'past' && (!ev.startAt || ev.startAt >= nowIso)) return false;
      if (!q) return true;
      return (
        ev.title.toLowerCase().includes(q) ||
        ev.description.toLowerCase().includes(q) ||
        ev.locationOrLink.toLowerCase().includes(q) ||
        (ev.assigneeName || '').toLowerCase().includes(q)
      );
    });
  }, [
    events,
    searchQuery,
    statusFilter,
    modalityFilter,
    meetingFilter,
    assigneeFilter,
    periodFilter,
    nowIso,
  ]);

  const openCreateForm = () => {
    const now = new Date();
    const oneHourLater = new Date(now.getTime() + 60 * 60 * 1000);
    setEditingId(null);
    setFormMeetingId('');
    setFormTitle('');
    setFormDescription('');
    setFormAssigneeName('');
    setFormNoDate(false);
    setFormStartAt(toLocalDateTimeInputValue(now));
    setFormEndAt(toLocalDateTimeInputValue(oneHourLater));
    setFormModality('online');
    setFormLocationOrLink('');
    setFormStatus('scheduled');
    setFormOpen(true);
  };

  const openEditForm = (ev: CalendarEvent) => {
    setEditingId(ev.id);
    setFormMeetingId(ev.meetingId ?? '');
    setFormTitle(ev.title);
    setFormDescription(ev.description);
    setFormAssigneeName(ev.assigneeName ?? '');
    if (!ev.startAt) {
      setFormNoDate(true);
      setFormStartAt(toLocalDateTimeInputValue());
      setFormEndAt(toLocalDateTimeInputValue(new Date(Date.now() + 60 * 60 * 1000)));
    } else {
      setFormNoDate(false);
      setFormStartAt(toLocalDateTimeInputValue(new Date(ev.startAt)));
      setFormEndAt(
        ev.endAt
          ? toLocalDateTimeInputValue(new Date(ev.endAt))
          : toLocalDateTimeInputValue(new Date(new Date(ev.startAt).getTime() + 3600000))
      );
    }
    setFormModality(ev.modality);
    setFormLocationOrLink(ev.locationOrLink);
    setFormStatus(ev.status);
    setFormOpen(true);
  };

  const handleSaveEvent = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!formTitle.trim()) {
      setError('Informe o título do evento.');
      return;
    }

    let startIso: string | null = null;
    let endIso: string | null = null;

    if (!formNoDate) {
      const startDate = new Date(formStartAt);
      const endDate = formEndAt ? new Date(formEndAt) : null;
      if (Number.isNaN(startDate.getTime())) {
        setError('Informe uma data/hora de início válida ou marque "Horário a definir".');
        return;
      }
      if (endDate && Number.isNaN(endDate.getTime())) {
        setError('Informe uma data/hora de término válida.');
        return;
      }
      if (endDate && endDate.getTime() < startDate.getTime()) {
        setError('O horário de término deve ser igual ou posterior ao de início.');
        return;
      }
      startIso = startDate.toISOString();
      endIso = endDate ? endDate.toISOString() : null;
    }

    setError(null);
    const linkedMeeting = formMeetingId ? meetingMap.get(formMeetingId) : undefined;

    try {
      await meetingService.saveCalendarEvent({
        id: editingId ?? undefined,
        meetingId: formMeetingId || null,
        title: formTitle,
        description: formDescription,
        startAt: startIso,
        endAt: endIso,
        locationOrLink: formLocationOrLink,
        modality: formModality,
        assigneeName: formAssigneeName.trim() || null,
        participantIds: linkedMeeting?.participantIds ?? [],
        status: formStatus,
      });
      setFormOpen(false);
      setFeedback(editingId ? 'Compromisso atualizado.' : 'Compromisso salvo na agenda local.');
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao salvar evento.');
    }
  };

  const handleConfirmDelete = async () => {
    if (!deleteTargetId) return;
    try {
      await meetingService.deleteCalendarEvent(deleteTargetId);
      setDeleteTargetId(null);
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao excluir evento.');
    }
  };

  if (loading) {
    return (
      <div className="space-y-4" aria-busy="true">
        <div className="h-24 animate-pulse rounded-xl border border-[#262B38] bg-[#171A21]" />
        <div className="h-64 animate-pulse rounded-xl border border-[#262B38] bg-[#171A21]" />
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h2 className="text-2xl font-bold tracking-tight text-[#EEF0F6]">
            Agenda de reuniões
          </h2>
          <p className="mt-1 text-sm text-[#9BA3B4]">
            Organize compromissos locais com responsáveis, prazos opcionais e vínculo às reuniões.
          </p>
        </div>
        <button
          type="button"
          onClick={openCreateForm}
          className="inline-flex h-10 items-center gap-2 rounded-lg bg-[#6366F1] px-4 text-sm font-medium text-white hover:bg-[#5457E5] whitespace-nowrap shrink-0"
        >
          <Plus className="h-4 w-4" aria-hidden="true" />
          <span>Agendar evento</span>
        </button>
      </div>

      {error && <ErrorBanner message={error} onDismiss={() => setError(null)} />}

      {feedback && (
        <div className="rounded-xl border border-emerald-500/30 bg-emerald-950/25 px-4 py-3 text-sm text-emerald-200">
          {feedback}
        </div>
      )}

      <div className="rounded-xl border border-[#262B38] bg-[#171A21] px-4 py-3 text-xs text-[#9BA3B4]">
        <span className="font-semibold text-[#EEF0F6]">Agenda local ativa:</span> funciona integralmente no IndexedDB sem depender do Google Calendar. Integração via OAuth com calendários externos é apenas uma extensão opcional; você pode exportar compromissos datados em <span className="font-mono text-[#C7D2FE]">.ics</span> a qualquer momento.
      </div>

      {formOpen && (
        <form
          onSubmit={handleSaveEvent}
          className="rounded-xl border border-[#6366F1]/40 bg-[#171A21] p-6 space-y-4"
        >
          <div className="flex items-center justify-between border-b border-[#262B38] pb-3">
            <h3 className="text-base font-semibold text-[#EEF0F6]">
              {editingId ? 'Editar compromisso' : 'Novo compromisso na agenda'}
            </h3>
            <button
              type="button"
              onClick={() => setFormOpen(false)}
              aria-label="Fechar formulário"
              className="text-[#9BA3B4] hover:text-white p-1"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label className="block text-xs font-medium text-[#9BA3B4] mb-1">
                Título do evento *
              </label>
              <input
                type="text"
                value={formTitle}
                onChange={(e) => setFormTitle(e.target.value)}
                placeholder="Ex.: Revisão trimestral"
                className="h-10 w-full rounded-lg border border-[#2B3140] bg-[#111318] px-3 text-sm text-[#EEF0F6]"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-[#9BA3B4] mb-1">
                Vincular a uma reunião (opcional)
              </label>
              <select
                value={formMeetingId}
                onChange={(e) => {
                  const id = e.target.value;
                  setFormMeetingId(id);
                  const found = meetingMap.get(id);
                  if (found && !formTitle.trim()) {
                    setFormTitle(found.title);
                    setFormModality(found.modality);
                  }
                }}
                className="h-10 w-full rounded-lg border border-[#2B3140] bg-[#111318] px-3 text-sm text-[#EEF0F6]"
              >
                <option value="">Evento independente</option>
                {meetings.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.title}
                  </option>
                ))}
              </select>
            </div>

            <div className="sm:col-span-2">
              <label className="inline-flex items-center gap-2 text-xs text-[#D1D6E3]">
                <input
                  type="checkbox"
                  checked={formNoDate}
                  onChange={(e) => setFormNoDate(e.target.checked)}
                  className="h-4 w-4 rounded border-[#2B3140] bg-[#111318] accent-[#6366F1]"
                />
                <span>Horário a definir (manter prazo/data opcional)</span>
              </label>
            </div>

            {!formNoDate && (
              <>
                <div>
                  <label className="block text-xs font-medium text-[#9BA3B4] mb-1">
                    Início *
                  </label>
                  <input
                    type="datetime-local"
                    value={formStartAt}
                    onChange={(e) => setFormStartAt(e.target.value)}
                    className="h-10 w-full rounded-lg border border-[#2B3140] bg-[#111318] px-3 text-sm text-[#EEF0F6] tabular-nums"
                  />
                </div>

                <div>
                  <label className="block text-xs font-medium text-[#9BA3B4] mb-1">
                    Término (opcional)
                  </label>
                  <input
                    type="datetime-local"
                    value={formEndAt}
                    onChange={(e) => setFormEndAt(e.target.value)}
                    className="h-10 w-full rounded-lg border border-[#2B3140] bg-[#111318] px-3 text-sm text-[#EEF0F6] tabular-nums"
                  />
                </div>
              </>
            )}

            <div>
              <label className="block text-xs font-medium text-[#9BA3B4] mb-1">
                Responsável / organizador (opcional)
              </label>
              <input
                type="text"
                value={formAssigneeName}
                onChange={(e) => setFormAssigneeName(e.target.value)}
                placeholder="a definir"
                className="h-10 w-full rounded-lg border border-[#2B3140] bg-[#111318] px-3 text-sm text-[#EEF0F6]"
              />
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-[#9BA3B4] mb-1">
                  Modalidade
                </label>
                <select
                  value={formModality}
                  onChange={(e) => setFormModality(e.target.value as MeetingModality)}
                  className="h-10 w-full rounded-lg border border-[#2B3140] bg-[#111318] px-3 text-sm text-[#EEF0F6]"
                >
                  <option value="online">Online</option>
                  <option value="in_person">Presencial</option>
                  <option value="recording_import">Importação</option>
                </select>
              </div>

              <div>
                <label className="block text-xs font-medium text-[#9BA3B4] mb-1">
                  Status
                </label>
                <select
                  value={formStatus}
                  onChange={(e) => setFormStatus(e.target.value as CalendarEventStatus)}
                  className="h-10 w-full rounded-lg border border-[#2B3140] bg-[#111318] px-3 text-sm text-[#EEF0F6]"
                >
                  <option value="scheduled">Agendado</option>
                  <option value="completed">Realizado</option>
                  <option value="cancelled">Cancelado</option>
                </select>
              </div>
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-[#9BA3B4] mb-1">
              Local físico ou link da sala
            </label>
            <input
              type="text"
              value={formLocationOrLink}
              onChange={(e) => setFormLocationOrLink(e.target.value)}
              placeholder="Ex.: Sala 03 ou link da chamada"
              className="h-10 w-full rounded-lg border border-[#2B3140] bg-[#111318] px-3 text-sm text-[#EEF0F6]"
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-[#9BA3B4] mb-1">
              Observações
            </label>
            <textarea
              rows={2}
              value={formDescription}
              onChange={(e) => setFormDescription(e.target.value)}
              className="w-full rounded-lg border border-[#2B3140] bg-[#111318] px-3 py-2 text-sm text-[#EEF0F6]"
            />
          </div>

          <div className="flex justify-end gap-3">
            <button
              type="button"
              onClick={() => setFormOpen(false)}
              className="h-10 rounded-lg border border-[#2B3140] bg-[#1D212B] px-4 text-sm text-[#D1D6E3]"
            >
              Cancelar
            </button>
            <button
              type="submit"
              className="h-10 rounded-lg bg-[#6366F1] px-4 text-sm font-medium text-white hover:bg-[#5457E5]"
            >
              {editingId ? 'Salvar evento' : 'Confirmar agendamento'}
            </button>
          </div>
        </form>
      )}

      <section className="rounded-xl border border-[#262B38] bg-[#171A21] p-5 space-y-4">
        <div className="flex flex-col gap-3 border-b border-[#262B38] pb-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="relative flex-1 min-w-[220px] max-w-md">
              <Search
                className="pointer-events-none absolute left-3 top-3 h-4 w-4 text-[#7E8799]"
                aria-hidden="true"
              />
              <input
                type="search"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Buscar por título, local, responsável..."
                className="h-10 w-full rounded-lg border border-[#2B3140] bg-[#111318] pl-9 pr-3 text-sm text-[#EEF0F6] placeholder-[#5E6678]"
              />
            </div>
            <span className="text-xs text-[#7E8799] tabular-nums">
              {filteredEvents.length} evento(s)
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <select
              value={statusFilter}
              onChange={(e) =>
                setStatusFilter(e.target.value as 'all' | CalendarEventStatus)
              }
              aria-label="Filtrar por status"
              className="h-9 rounded-lg border border-[#2B3140] bg-[#111318] px-3 text-xs text-[#D1D6E3]"
            >
              <option value="all">Todos status</option>
              <option value="scheduled">Agendados</option>
              <option value="completed">Realizados</option>
              <option value="cancelled">Cancelados</option>
            </select>

            <select
              value={modalityFilter}
              onChange={(e) =>
                setModalityFilter(e.target.value as 'all' | MeetingModality)
              }
              aria-label="Filtrar por modalidade"
              className="h-9 rounded-lg border border-[#2B3140] bg-[#111318] px-3 text-xs text-[#D1D6E3]"
            >
              <option value="all">Todas modalidades</option>
              <option value="online">Online</option>
              <option value="in_person">Presencial</option>
              <option value="recording_import">Importação</option>
            </select>

            <select
              value={periodFilter}
              onChange={(e) =>
                setPeriodFilter(
                  e.target.value as 'all' | 'upcoming' | 'past' | 'no_date'
                )
              }
              aria-label="Filtrar por período"
              className="h-9 rounded-lg border border-[#2B3140] bg-[#111318] px-3 text-xs text-[#D1D6E3]"
            >
              <option value="all">Todos períodos</option>
              <option value="upcoming">Próximos</option>
              <option value="past">Passados</option>
              <option value="no_date">Horário a definir</option>
            </select>

            <select
              value={assigneeFilter}
              onChange={(e) => setAssigneeFilter(e.target.value)}
              aria-label="Filtrar por responsável"
              className="h-9 max-w-[190px] rounded-lg border border-[#2B3140] bg-[#111318] px-3 text-xs text-[#D1D6E3]"
            >
              <option value="all">Todos responsáveis</option>
              {distinctAssignees.map((name) => (
                <option key={name} value={name}>
                  {name}
                </option>
              ))}
            </select>

            <select
              value={meetingFilter}
              onChange={(e) => setMeetingFilter(e.target.value)}
              aria-label="Filtrar por reunião"
              className="h-9 max-w-[220px] rounded-lg border border-[#2B3140] bg-[#111318] px-3 text-xs text-[#D1D6E3]"
            >
              <option value="all">Todas reuniões</option>
              <option value="independent">Eventos independentes</option>
              {meetings.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.title}
                </option>
              ))}
            </select>
          </div>
        </div>

        {filteredEvents.length === 0 ? (
          <EmptyState
            icon={<CalendarDays className="h-5 w-5" />}
            title="Nenhum evento na agenda"
            description="Agende uma reunião ou vincule um compromisso para acompanhar seus horários."
            actionLabel="Agendar primeiro evento"
            onAction={openCreateForm}
          />
        ) : (
          <div className="divide-y divide-[#262B38]">
            {filteredEvents.map((ev) => {
              const linkedMeeting = ev.meetingId
                ? meetingMap.get(ev.meetingId)
                : undefined;
              return (
                <div
                  key={ev.id}
                  className="flex flex-col gap-3 py-4 sm:flex-row sm:items-center sm:justify-between"
                >
                  <div className="min-w-0">
                    <p className="text-sm font-semibold text-[#EEF0F6]">
                      {ev.title}
                    </p>
                    <div className="mt-1 flex flex-wrap items-center gap-x-2 text-xs text-[#9BA3B4] tabular-nums">
                      <span>
                        {ev.startAt
                          ? ev.endAt
                            ? `${formatDateTimeBr(ev.startAt)} até ${formatDateTimeBr(ev.endAt)}`
                            : formatDateTimeBr(ev.startAt)
                          : 'Horário a definir'}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span>{getModalityLabel(ev.modality)}</span>
                      <span aria-hidden="true">·</span>
                      <span>Responsável: {ev.assigneeName || 'a definir'}</span>
                      <span aria-hidden="true">·</span>
                      <span
                        className={
                          ev.status === 'completed'
                            ? 'text-emerald-400'
                            : ev.status === 'cancelled'
                              ? 'text-rose-400'
                              : 'text-sky-300'
                        }
                      >
                        {getCalendarStatusLabel(ev.status)}
                      </span>
                    </div>

                    {(ev.locationOrLink || linkedMeeting || ev.description) && (
                      <div className="mt-1.5 space-y-1 text-xs text-[#7E8799]">
                        {ev.locationOrLink && (
                          <p className="flex items-center gap-1.5 text-[#9BA3B4]">
                            <MapPin className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                            <span>{ev.locationOrLink}</span>
                          </p>
                        )}
                        {linkedMeeting && (
                          <p className="flex items-center gap-1.5">
                            <span>Reunião vinculada:</span>
                            {onOpenMeetingHistory ? (
                              <button
                                type="button"
                                onClick={() => onOpenMeetingHistory(linkedMeeting.id)}
                                className="inline-flex items-center gap-1 text-[#818CF8] hover:text-[#A5B4FC]"
                              >
                                <span>{linkedMeeting.title}</span>
                                <ExternalLink className="h-3 w-3" />
                              </button>
                            ) : (
                              <span>{linkedMeeting.title}</span>
                            )}
                          </p>
                        )}
                        {ev.description && <p>{ev.description}</p>}
                      </div>
                    )}
                  </div>

                  <div className="flex items-center gap-2 shrink-0 self-end sm:self-center">
                    {ev.startAt && (
                      <button
                        type="button"
                        onClick={() =>
                          downloadTextFile(
                            `${ev.title.replace(/\s+/g, '-').toLowerCase()}.ics`,
                            buildIcsContent(ev),
                            'text/calendar;charset=utf-8'
                          )
                        }
                        className="inline-flex h-9 items-center gap-1 rounded-lg border border-[#2B3140] bg-[#111318] px-2.5 text-xs text-[#D1D6E3] hover:bg-[#1D212B]"
                      >
                        <Download className="h-3.5 w-3.5 text-[#818CF8]" />
                        <span>.ICS</span>
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => openEditForm(ev)}
                      className="inline-flex h-9 items-center gap-1 rounded-lg border border-[#2B3140] bg-[#111318] px-2.5 text-xs text-[#D1D6E3] hover:bg-[#1D212B]"
                    >
                      <Edit3 className="h-3.5 w-3.5" />
                      <span>Editar</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setDeleteTargetId(ev.id)}
                      aria-label={`Excluir ${ev.title}`}
                      className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-[#2B3140] bg-[#111318] text-[#7E8799] hover:text-rose-400"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      <ConfirmDialog
        open={Boolean(deleteTargetId)}
        title="Excluir evento da agenda"
        description="Deseja realmente remover este evento da agenda?"
        confirmLabel="Excluir evento"
        onConfirm={handleConfirmDelete}
        onCancel={() => setDeleteTargetId(null)}
      />
    </div>
  );
}
