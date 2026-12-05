import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Check,
  CheckCircle2,
  CheckSquare,
  Circle,
  Clock,
  Edit3,
  ExternalLink,
  Plus,
  Quote,
  Search,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import type {
  ActionItem,
  ActionPriority,
  ActionStatus,
  AppSection,
  Meeting,
  MeetingMinutes,
  Participant,
  TranscriptSegment,
} from '../../models';
import { meetingService } from '../../services/meetingService';
import {
  formatDateBr,
  formatDurationClock,
  getActionPriorityLabel,
  getActionStatusLabel,
} from '../../utils/formatters';
import { ConfirmDialog } from '../common/ConfirmDialog';
import { EmptyState } from '../common/EmptyState';
import { ErrorBanner } from '../common/ErrorBanner';

interface ActionPlanViewProps {
  onNavigate: (section: AppSection) => void;
  onOpenMeetingHistory?: (meetingId: string) => void;
}

interface SuggestedDraftRow {
  key: string; // `${meetingId}::${taskId}`
  meetingId: string;
  meetingTitle: string;
  sourceActionId: string;
  title: string;
  description: string;
  assigneeName: string;
  dueDate: string; // YYYY-MM-DD ou '' (opcional)
  dueDateRaw: string | null;
  priority: ActionPriority;
  sourceSegmentIds: string[];
  evidences: Array<{ id: string; clock: string; speaker: string; text: string }>;
  selected: boolean;
}

export function ActionPlanView({
  onNavigate,
  onOpenMeetingHistory,
}: ActionPlanViewProps) {
  const [actions, setActions] = useState<ActionItem[]>([]);
  const [meetings, setMeetings] = useState<Meeting[]>([]);
  const [participants, setParticipants] = useState<Participant[]>([]);
  const [allMinutes, setAllMinutes] = useState<MeetingMinutes[]>([]);
  const [allSegments, setAllSegments] = useState<TranscriptSegment[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  // Filtros
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | ActionStatus>('all');
  const [priorityFilter, setPriorityFilter] = useState<'all' | ActionPriority>('all');
  const [meetingFilter, setMeetingFilter] = useState<string>('all');
  const [assigneeFilter, setAssigneeFilter] = useState<string>('all');
  const [deadlineFilter, setDeadlineFilter] = useState<
    'all' | 'with_deadline' | 'without_deadline' | 'overdue'
  >('all');

  // Sugestões das atas editáveis e selecionáveis antes da confirmação
  const [suggestedDrafts, setSuggestedDrafts] = useState<SuggestedDraftRow[]>([]);
  const [confirmingSelected, setConfirmingSelected] = useState(false);
  const [previewConfirmOpen, setPreviewConfirmOpen] = useState(false);

  // Formulário CRUD
  const [formOpen, setFormOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [formMeetingId, setFormMeetingId] = useState('');
  const [formParticipantId, setFormParticipantId] = useState('');
  const [formAssigneeName, setFormAssigneeName] = useState('');
  const [formTitle, setFormTitle] = useState('');
  const [formDescription, setFormDescription] = useState('');
  const [formDueDate, setFormDueDate] = useState('');
  const [formPriority, setFormPriority] = useState<ActionPriority>('medium');
  const [formStatus, setFormStatus] = useState<ActionStatus>('pending');

  const [deleteTargetId, setDeleteTargetId] = useState<string | null>(null);

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [
        loadedActions,
        loadedMeetings,
        loadedParticipants,
        loadedMinutes,
        loadedSegments,
      ] = await Promise.all([
        meetingService.listActionItems(),
        meetingService.listMeetings(),
        meetingService.listAllParticipants(),
        meetingService.listAllMinutes(),
        meetingService.listAllTranscriptSegments(),
      ]);
      setActions(loadedActions);
      setMeetings(loadedMeetings);
      setParticipants(loadedParticipants);
      setAllMinutes(loadedMinutes);
      setAllSegments(loadedSegments);
      if (loadedMeetings.length > 0 && !formMeetingId) {
        setFormMeetingId(loadedMeetings[0].id);
      }
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Erro ao carregar plano de ação.'
      );
    } finally {
      setLoading(false);
    }
  }, [formMeetingId]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const meetingMap = useMemo(() => {
    const map = new Map<string, Meeting>();
    meetings.forEach((m) => map.set(m.id, m));
    return map;
  }, [meetings]);

  // Constrói lista editável/selecionável de tarefas sugeridas pendentes das atas
  useEffect(() => {
    const segMap = new Map(allSegments.map((s) => [s.id, s]));
    const existingKeys = new Set(
      actions
        .filter((a) => Boolean(a.sourceActionId))
        .map((a) => `${a.meetingId}::${a.sourceActionId}`)
    );

    const rows: SuggestedDraftRow[] = [];
    for (const min of allMinutes) {
      const mtg = meetingMap.get(min.meetingId);
      for (const task of min.tasks ?? []) {
        const key = `${min.meetingId}::${task.id}`;
        if (task.approvedActionItemId || existingKeys.has(key)) {
          continue;
        }
        const evidences = (task.sourceSegmentIds ?? [])
          .map((segId) => segMap.get(segId))
          .filter((s): s is TranscriptSegment => Boolean(s))
          .map((s) => ({
            id: s.id,
            clock: formatDurationClock(s.timestampSeconds),
            speaker: s.speakerName || 'Interlocutor',
            text: s.text,
          }));

        rows.push({
          key,
          meetingId: min.meetingId,
          meetingTitle: mtg?.title ?? 'Reunião vinculada',
          sourceActionId: task.id,
          title: task.title,
          description: task.description || '',
          assigneeName: task.assigneeName ?? '',
          dueDate: task.dueDateAbsolute ?? '',
          dueDateRaw: task.dueDateRaw ?? null,
          priority: task.priority,
          sourceSegmentIds: task.sourceSegmentIds ?? [],
          evidences,
          selected: false,
        });
      }
    }
    setSuggestedDrafts(rows);
  }, [allMinutes, allSegments, actions, meetingMap]);

  const meetingParticipants = useMemo(
    () => participants.filter((p) => p.meetingId === formMeetingId),
    [participants, formMeetingId]
  );

  const distinctAssignees = useMemo(() => {
    const set = new Set<string>();
    actions.forEach((a) => {
      if (a.assigneeName?.trim()) set.add(a.assigneeName.trim());
    });
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }, [actions]);

  const todayYmd = new Date().toISOString().slice(0, 10);

  const filteredActions = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return actions.filter((item) => {
      if (statusFilter !== 'all' && item.status !== statusFilter) return false;
      if (priorityFilter !== 'all' && item.priority !== priorityFilter) return false;
      if (meetingFilter !== 'all' && item.meetingId !== meetingFilter) return false;
      if (assigneeFilter !== 'all' && item.assigneeName !== assigneeFilter) return false;
      if (deadlineFilter === 'with_deadline' && !item.dueDate) return false;
      if (deadlineFilter === 'without_deadline' && Boolean(item.dueDate)) return false;
      if (
        deadlineFilter === 'overdue' &&
        (!item.dueDate || item.dueDate >= todayYmd || item.status === 'completed')
      ) {
        return false;
      }
      if (!q) return true;
      return (
        item.title.toLowerCase().includes(q) ||
        item.assigneeName.toLowerCase().includes(q) ||
        item.description.toLowerCase().includes(q)
      );
    });
  }, [
    actions,
    searchQuery,
    statusFilter,
    priorityFilter,
    meetingFilter,
    assigneeFilter,
    deadlineFilter,
    todayYmd,
  ]);

  const summaryCounts = useMemo(() => {
    return {
      total: actions.length,
      pending: actions.filter((a) => a.status === 'pending').length,
      inProgress: actions.filter((a) => a.status === 'in_progress').length,
      completed: actions.filter((a) => a.status === 'completed').length,
    };
  }, [actions]);

  const openCreateForm = () => {
    setEditingId(null);
    setFormMeetingId(meetings[0]?.id ?? '');
    setFormParticipantId('');
    setFormAssigneeName('');
    setFormTitle('');
    setFormDescription('');
    setFormDueDate(''); // Prazo opcional: nunca inventar data padrão
    setFormPriority('medium');
    setFormStatus('pending');
    setFormOpen(true);
  };

  const openEditForm = (item: ActionItem) => {
    setEditingId(item.id);
    setFormMeetingId(item.meetingId);
    setFormParticipantId(item.assigneeParticipantId ?? '');
    setFormAssigneeName(item.assigneeName === 'a definir' ? '' : item.assigneeName);
    setFormTitle(item.title);
    setFormDescription(item.description);
    setFormDueDate(item.dueDate ?? '');
    setFormPriority(item.priority);
    setFormStatus(item.status);
    setFormOpen(true);
  };

  const handleSaveAction = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!formTitle.trim()) {
      setError('Informe o título do item de ação.');
      return;
    }
    if (!formMeetingId) {
      setError('Selecione uma reunião de origem para vincular o item de ação.');
      return;
    }
    if (formDueDate.trim() && !/^\d{4}-\d{2}-\d{2}$/.test(formDueDate.trim())) {
      setError('Formato de prazo inválido. Use YYYY-MM-DD ou deixe em branco.');
      return;
    }

    const linkedParticipant = participants.find((p) => p.id === formParticipantId);
    const resolvedAssignee =
      linkedParticipant?.name || formAssigneeName.trim() || 'a definir';

    setError(null);
    try {
      await meetingService.saveActionItem({
        id: editingId ?? undefined,
        meetingId: formMeetingId,
        assigneeParticipantId: linkedParticipant ? linkedParticipant.id : null,
        assigneeName: resolvedAssignee,
        title: formTitle,
        description: formDescription,
        dueDate: formDueDate.trim() || null,
        priority: formPriority,
        status: formStatus,
      });
      setFormOpen(false);
      setFeedback(editingId ? 'Item de ação atualizado.' : 'Item de ação criado.');
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao salvar item de ação.');
    }
  };

  const handleConfirmSuggestedRows = async (rowsToConfirm: SuggestedDraftRow[]) => {
    if (rowsToConfirm.length === 0) return;
    setError(null);
    setFeedback(null);
    setConfirmingSelected(true);
    try {
      let createdCount = 0;
      let preventedCount = 0;

      for (const row of rowsToConfirm) {
        if (!row.title.trim()) {
          throw new Error('Todas as tarefas selecionadas precisam ter título preenchido.');
        }
        if (row.dueDate.trim() && !/^\d{4}-\d{2}-\d{2}$/.test(row.dueDate.trim())) {
          throw new Error(`Data inválida na tarefa "${row.title}". Use YYYY-MM-DD ou deixe sem prazo.`);
        }

        const matchedParticipant = participants.find(
          (p) =>
            p.meetingId === row.meetingId &&
            row.assigneeName.trim() &&
            p.name.toLowerCase() === row.assigneeName.trim().toLowerCase()
        );

        const deadlineNote = row.dueDateRaw
          ? `\nPrazo citado originalmente: "${row.dueDateRaw}"`
          : '';

        const res = await meetingService.saveActionItemIdempotent({
          meetingId: row.meetingId,
          sourceActionId: row.sourceActionId,
          assigneeParticipantId: matchedParticipant?.id ?? null,
          assigneeName: matchedParticipant?.name || row.assigneeName.trim() || 'a definir',
          title: row.title.trim(),
          description: `${row.description.trim()}${deadlineNote}`.trim(),
          dueDate: row.dueDate.trim() || null,
          dueDateRaw: row.dueDateRaw,
          evidenceSegmentIds: row.sourceSegmentIds,
          priority: row.priority,
          status: 'pending',
        });

        if (res.created) createdCount++;
        if (res.duplicatePrevented) preventedCount++;
      }

      setPreviewConfirmOpen(false);
      await loadData();
      setFeedback(
        `${createdCount} tarefa(s) confirmada(s) e salva(s) no Plano de ação.${
          preventedCount > 0
            ? ` ${preventedCount} duplicação(ões) evitada(s) por idempotência (reunião + ação).`
            : ''
        }`
      );
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Erro ao confirmar tarefas sugeridas.'
      );
    } finally {
      setConfirmingSelected(false);
    }
  };

  const handleCycleStatus = async (item: ActionItem) => {
    const nextStatus: ActionStatus =
      item.status === 'pending'
        ? 'in_progress'
        : item.status === 'in_progress'
          ? 'completed'
          : 'pending';
    try {
      await meetingService.saveActionItem({
        ...item,
        status: nextStatus,
      });
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao atualizar status.');
    }
  };

  const handleConfirmDelete = async () => {
    if (!deleteTargetId) return;
    try {
      await meetingService.deleteActionItem(deleteTargetId);
      setDeleteTargetId(null);
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao excluir item de ação.');
    }
  };

  const selectedSuggestedRows = suggestedDrafts.filter((r) => r.selected);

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
            Plano de ação
          </h2>
          <p className="mt-1 text-sm text-[#9BA3B4]">
            Gerencie tarefas, responsáveis, prazos opcionais e aprove sugestões das atas com evidência.
          </p>
        </div>
        {meetings.length > 0 && (
          <button
            type="button"
            onClick={openCreateForm}
            className="inline-flex h-10 items-center gap-2 rounded-lg bg-[#6366F1] px-4 text-sm font-medium text-white hover:bg-[#5457E5] whitespace-nowrap shrink-0"
          >
            <Plus className="h-4 w-4" aria-hidden="true" />
            <span>Novo item de ação</span>
          </button>
        )}
      </div>

      {error && <ErrorBanner message={error} onDismiss={() => setError(null)} />}

      {feedback && (
        <div className="rounded-xl border border-emerald-500/30 bg-emerald-950/25 px-4 py-3 text-sm text-emerald-200">
          {feedback}
        </div>
      )}

      {/* Resumo numérico */}
      <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
        <div className="rounded-xl border border-[#262B38] bg-[#171A21] p-4">
          <span className="text-xs text-[#9BA3B4]">Total de itens</span>
          <p className="mt-1.5 text-2xl font-bold text-[#EEF0F6] tabular-nums">
            {summaryCounts.total}
          </p>
        </div>
        <div className="rounded-xl border border-[#262B38] bg-[#171A21] p-4">
          <span className="text-xs text-[#9BA3B4]">Pendentes</span>
          <p className="mt-1.5 text-2xl font-bold text-amber-400 tabular-nums">
            {summaryCounts.pending}
          </p>
        </div>
        <div className="rounded-xl border border-[#262B38] bg-[#171A21] p-4">
          <span className="text-xs text-[#9BA3B4]">Em andamento</span>
          <p className="mt-1.5 text-2xl font-bold text-indigo-300 tabular-nums">
            {summaryCounts.inProgress}
          </p>
        </div>
        <div className="rounded-xl border border-[#262B38] bg-[#171A21] p-4">
          <span className="text-xs text-[#9BA3B4]">Concluídas</span>
          <p className="mt-1.5 text-2xl font-bold text-emerald-400 tabular-nums">
            {summaryCounts.completed}
          </p>
        </div>
      </div>

      {/* Tarefas sugeridas das atas com evidências (editáveis e selecionáveis antes de confirmar) */}
      {suggestedDrafts.length > 0 && (
        <section className="rounded-xl border border-[#6366F1]/40 bg-[#171A21] p-5 space-y-4">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between border-b border-[#262B38] pb-3.5">
            <div>
              <h3 className="flex items-center gap-2 text-base font-semibold text-[#EEF0F6]">
                <Sparkles className="h-4 w-4 text-[#818CF8]" aria-hidden="true" />
                <span>
                  Tarefas sugeridas das atas ({suggestedDrafts.length})
                </span>
              </h3>
              <p className="mt-0.5 text-xs text-[#9BA3B4]">
                Edite os campos desejados, consulte as evidências da transcrição e selecione antes de confirmar.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  const allSelected = suggestedDrafts.every((r) => r.selected);
                  setSuggestedDrafts((prev) =>
                    prev.map((r) => ({ ...r, selected: !allSelected }))
                  );
                }}
                className="h-9 rounded-lg border border-[#2B3140] bg-[#111318] px-3 text-xs text-[#D1D6E3] hover:bg-[#1D212B]"
              >
                {suggestedDrafts.every((r) => r.selected)
                  ? 'Desmarcar todas'
                  : 'Selecionar todas'}
              </button>
              <button
                type="button"
                disabled={selectedSuggestedRows.length === 0 || confirmingSelected}
                onClick={() => setPreviewConfirmOpen(true)}
                className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-[#6366F1] px-3.5 text-xs font-medium text-white hover:bg-[#5457E5] disabled:opacity-40"
              >
                <Check className="h-3.5 w-3.5" aria-hidden="true" />
                <span>
                  Revisar e confirmar ({selectedSuggestedRows.length})
                </span>
              </button>
            </div>
          </div>

          <div className="space-y-3">
            {suggestedDrafts.map((row, idx) => (
              <div
                key={row.key}
                className={`rounded-lg border p-4 space-y-3 transition-colors ${
                  row.selected
                    ? 'border-[#6366F1] bg-[#111318]'
                    : 'border-[#262B38] bg-[#111318]/75'
                }`}
              >
                <div className="flex items-start gap-3">
                  <input
                    type="checkbox"
                    checked={row.selected}
                    onChange={(e) => {
                      const checked = e.target.checked;
                      setSuggestedDrafts((prev) =>
                        prev.map((r, i) => (i === idx ? { ...r, selected: checked } : r))
                      );
                    }}
                    aria-label={`Selecionar tarefa ${row.title}`}
                    className="mt-2 h-4 w-4 rounded border-[#2B3140] bg-[#171A21] accent-[#6366F1]"
                  />

                  <div className="flex-1 space-y-2.5 min-w-0">
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[#9BA3B4]">
                      <span>Reunião: {row.meetingTitle}</span>
                      {onOpenMeetingHistory && (
                        <button
                          type="button"
                          onClick={() => onOpenMeetingHistory(row.meetingId)}
                          className="inline-flex items-center gap-1 text-[#818CF8] hover:text-[#A5B4FC]"
                        >
                          <span>Ver reunião</span>
                          <ExternalLink className="h-3 w-3" />
                        </button>
                      )}
                    </div>

                    <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-12">
                      <div className="sm:col-span-5">
                        <label className="block text-[10px] text-[#7E8799] mb-0.5">
                          Título *
                        </label>
                        <input
                          type="text"
                          value={row.title}
                          onChange={(e) => {
                            const val = e.target.value;
                            setSuggestedDrafts((prev) =>
                              prev.map((r, i) => (i === idx ? { ...r, title: val } : r))
                            );
                          }}
                          className="h-8 w-full rounded border border-[#2B3140] bg-[#171A21] px-2.5 text-xs font-medium text-[#EEF0F6]"
                        />
                      </div>
                      <div className="sm:col-span-3">
                        <label className="block text-[10px] text-[#7E8799] mb-0.5">
                          Responsável (opcional)
                        </label>
                        <input
                          type="text"
                          value={row.assigneeName}
                          onChange={(e) => {
                            const val = e.target.value;
                            setSuggestedDrafts((prev) =>
                              prev.map((r, i) =>
                                i === idx ? { ...r, assigneeName: val } : r
                              )
                            );
                          }}
                          placeholder="a definir"
                          className="h-8 w-full rounded border border-[#2B3140] bg-[#171A21] px-2.5 text-xs text-[#EEF0F6]"
                        />
                      </div>
                      <div className="sm:col-span-2">
                        <label className="block text-[10px] text-[#7E8799] mb-0.5">
                          Prazo (opcional)
                        </label>
                        <input
                          type="date"
                          value={row.dueDate}
                          onChange={(e) => {
                            const val = e.target.value;
                            setSuggestedDrafts((prev) =>
                              prev.map((r, i) => (i === idx ? { ...r, dueDate: val } : r))
                            );
                          }}
                          className="h-8 w-full rounded border border-[#2B3140] bg-[#171A21] px-2 text-xs text-[#EEF0F6] tabular-nums"
                        />
                      </div>
                      <div className="sm:col-span-2">
                        <label className="block text-[10px] text-[#7E8799] mb-0.5">
                          Prioridade
                        </label>
                        <select
                          value={row.priority}
                          onChange={(e) => {
                            const val = e.target.value as ActionPriority;
                            setSuggestedDrafts((prev) =>
                              prev.map((r, i) => (i === idx ? { ...r, priority: val } : r))
                            );
                          }}
                          className="h-8 w-full rounded border border-[#2B3140] bg-[#171A21] px-2 text-xs text-[#EEF0F6]"
                        >
                          <option value="low">Baixa</option>
                          <option value="medium">Média</option>
                          <option value="high">Alta</option>
                        </select>
                      </div>
                    </div>

                    {row.dueDateRaw && (
                      <p className="text-[11px] text-[#9BA3B4]">
                        Expressão de prazo na fala: &ldquo;{row.dueDateRaw}&rdquo;
                      </p>
                    )}

                    {row.evidences.length > 0 && (
                      <div className="rounded border border-[#262B38] bg-[#171A21]/80 p-2.5 space-y-1">
                        <span className="flex items-center gap-1.5 text-[11px] font-medium text-[#818CF8]">
                          <Quote className="h-3 w-3" aria-hidden="true" />
                          <span>Evidências reais da transcrição</span>
                        </span>
                        {row.evidences.map((ev) => (
                          <p key={ev.id} className="text-xs text-[#D1D6E3]">
                            <span className="font-mono text-[#818CF8]">[{ev.clock}]</span>{' '}
                            <span className="font-medium text-[#EEF0F6]">{ev.speaker}:</span>{' '}
                            &ldquo;{ev.text}&rdquo;
                          </p>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Formulário inline de criação/edição */}
      {formOpen && (
        <form
          onSubmit={handleSaveAction}
          className="rounded-xl border border-[#6366F1]/40 bg-[#171A21] p-6 space-y-4"
        >
          <div className="flex items-center justify-between border-b border-[#262B38] pb-3">
            <h3 className="text-base font-semibold text-[#EEF0F6]">
              {editingId ? 'Editar item de ação' : 'Novo item de ação'}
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
                Reunião de origem *
              </label>
              <select
                value={formMeetingId}
                onChange={(e) => {
                  setFormMeetingId(e.target.value);
                  setFormParticipantId('');
                }}
                className="h-10 w-full rounded-lg border border-[#2B3140] bg-[#111318] px-3 text-sm text-[#EEF0F6]"
              >
                {meetings.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.title}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium text-[#9BA3B4] mb-1">
                Título da tarefa *
              </label>
              <input
                type="text"
                value={formTitle}
                onChange={(e) => setFormTitle(e.target.value)}
                placeholder="Ex.: Enviar cronograma revisado"
                className="h-10 w-full rounded-lg border border-[#2B3140] bg-[#111318] px-3 text-sm text-[#EEF0F6]"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-[#9BA3B4] mb-1">
                Participante responsável (vinculado)
              </label>
              <select
                value={formParticipantId}
                onChange={(e) => setFormParticipantId(e.target.value)}
                className="h-10 w-full rounded-lg border border-[#2B3140] bg-[#111318] px-3 text-sm text-[#EEF0F6]"
              >
                <option value="">Informar manualmente ou deixar a definir</option>
                {meetingParticipants.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium text-[#9BA3B4] mb-1">
                Nome do responsável (opcional)
              </label>
              <input
                type="text"
                value={formAssigneeName}
                onChange={(e) => setFormAssigneeName(e.target.value)}
                disabled={Boolean(formParticipantId)}
                placeholder="a definir"
                className="h-10 w-full rounded-lg border border-[#2B3140] bg-[#111318] px-3 text-sm text-[#EEF0F6] disabled:opacity-50"
              />
            </div>

            <div>
              <div className="flex items-center justify-between mb-1">
                <label className="block text-xs font-medium text-[#9BA3B4]">
                  Prazo (opcional)
                </label>
                {formDueDate && (
                  <button
                    type="button"
                    onClick={() => setFormDueDate('')}
                    className="text-[11px] text-[#818CF8] hover:text-[#A5B4FC]"
                  >
                    Remover prazo
                  </button>
                )}
              </div>
              <input
                type="date"
                value={formDueDate}
                onChange={(e) => setFormDueDate(e.target.value)}
                className="h-10 w-full rounded-lg border border-[#2B3140] bg-[#111318] px-3 text-sm text-[#EEF0F6] tabular-nums"
              />
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-[#9BA3B4] mb-1">
                  Prioridade
                </label>
                <select
                  value={formPriority}
                  onChange={(e) => setFormPriority(e.target.value as ActionPriority)}
                  className="h-10 w-full rounded-lg border border-[#2B3140] bg-[#111318] px-3 text-sm text-[#EEF0F6]"
                >
                  <option value="low">Baixa</option>
                  <option value="medium">Média</option>
                  <option value="high">Alta</option>
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-[#9BA3B4] mb-1">
                  Status
                </label>
                <select
                  value={formStatus}
                  onChange={(e) => setFormStatus(e.target.value as ActionStatus)}
                  className="h-10 w-full rounded-lg border border-[#2B3140] bg-[#111318] px-3 text-sm text-[#EEF0F6]"
                >
                  <option value="pending">Pendente</option>
                  <option value="in_progress">Em andamento</option>
                  <option value="completed">Concluída</option>
                </select>
              </div>
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-[#9BA3B4] mb-1">
              Descrição / contexto
            </label>
            <textarea
              rows={2}
              value={formDescription}
              onChange={(e) => setFormDescription(e.target.value)}
              placeholder="Detalhes do entregável esperado..."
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
              {editingId ? 'Salvar alterações' : 'Criar item'}
            </button>
          </div>
        </form>
      )}

      {meetings.length === 0 ? (
        <EmptyState
          icon={<CheckSquare className="h-5 w-5" />}
          title="Crie uma reunião para vincular itens de ação"
          description="Os itens do plano de ação são relacionados por ID às reuniões registradas."
          actionLabel="Ir para Nova reunião"
          onAction={() => onNavigate('new-meeting')}
        />
      ) : (
        <section className="rounded-xl border border-[#262B38] bg-[#171A21] p-5 space-y-4">
          <div className="flex flex-col gap-3">
            <div className="relative max-w-md">
              <Search
                className="pointer-events-none absolute left-3 top-3 h-4 w-4 text-[#7E8799]"
                aria-hidden="true"
              />
              <input
                type="search"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Buscar por tarefa, descrição ou responsável..."
                className="h-10 w-full rounded-lg border border-[#2B3140] bg-[#111318] pl-9 pr-3 text-sm text-[#EEF0F6] placeholder-[#5E6678]"
              />
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <select
                value={statusFilter}
                onChange={(e) =>
                  setStatusFilter(e.target.value as 'all' | ActionStatus)
                }
                aria-label="Filtrar por status"
                className="h-9 rounded-lg border border-[#2B3140] bg-[#111318] px-3 text-xs text-[#D1D6E3]"
              >
                <option value="all">Todos status</option>
                <option value="pending">Pendente</option>
                <option value="in_progress">Em andamento</option>
                <option value="completed">Concluída</option>
              </select>

              <select
                value={priorityFilter}
                onChange={(e) =>
                  setPriorityFilter(e.target.value as 'all' | ActionPriority)
                }
                aria-label="Filtrar por prioridade"
                className="h-9 rounded-lg border border-[#2B3140] bg-[#111318] px-3 text-xs text-[#D1D6E3]"
              >
                <option value="all">Todas prioridades</option>
                <option value="high">Alta</option>
                <option value="medium">Média</option>
                <option value="low">Baixa</option>
              </select>

              <select
                value={assigneeFilter}
                onChange={(e) => setAssigneeFilter(e.target.value)}
                aria-label="Filtrar por responsável"
                className="h-9 max-w-[200px] rounded-lg border border-[#2B3140] bg-[#111318] px-3 text-xs text-[#D1D6E3]"
              >
                <option value="all">Todos responsáveis</option>
                {distinctAssignees.map((name) => (
                  <option key={name} value={name}>
                    {name}
                  </option>
                ))}
              </select>

              <select
                value={deadlineFilter}
                onChange={(e) =>
                  setDeadlineFilter(
                    e.target.value as
                      | 'all'
                      | 'with_deadline'
                      | 'without_deadline'
                      | 'overdue'
                  )
                }
                aria-label="Filtrar por prazo"
                className="h-9 rounded-lg border border-[#2B3140] bg-[#111318] px-3 text-xs text-[#D1D6E3]"
              >
                <option value="all">Todos prazos</option>
                <option value="with_deadline">Com prazo definido</option>
                <option value="without_deadline">Sem prazo (a definir)</option>
                <option value="overdue">Em atraso</option>
              </select>

              <select
                value={meetingFilter}
                onChange={(e) => setMeetingFilter(e.target.value)}
                aria-label="Filtrar por reunião"
                className="h-9 max-w-[220px] rounded-lg border border-[#2B3140] bg-[#111318] px-3 text-xs text-[#D1D6E3]"
              >
                <option value="all">Todas as reuniões</option>
                {meetings.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.title}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {filteredActions.length === 0 ? (
            <EmptyState
              icon={<CheckSquare className="h-5 w-5" />}
              title="Nenhum item de ação encontrado"
              description="Cadastre tarefas de acompanhamento vinculadas às suas reuniões ou ajuste os filtros."
              actionLabel="Adicionar item de ação"
              onAction={openCreateForm}
            />
          ) : (
            <div className="divide-y divide-[#262B38]">
              {filteredActions.map((item) => {
                const meetingTitle =
                  meetingMap.get(item.meetingId)?.title ?? 'Reunião vinculada';
                return (
                  <div
                    key={item.id}
                    className="flex flex-col gap-3 py-4 sm:flex-row sm:items-center sm:justify-between"
                  >
                    <div className="flex items-start gap-3 min-w-0">
                      <button
                        type="button"
                        onClick={() => handleCycleStatus(item)}
                        aria-label={`Alternar status de ${item.title}`}
                        className="mt-0.5 shrink-0 text-[#818CF8] hover:text-[#A5B4FC]"
                      >
                        {item.status === 'completed' ? (
                          <CheckCircle2 className="h-5 w-5 text-emerald-400" />
                        ) : item.status === 'in_progress' ? (
                          <Clock className="h-5 w-5 text-indigo-300" />
                        ) : (
                          <Circle className="h-5 w-5 text-[#6D7689]" />
                        )}
                      </button>

                      <div className="min-w-0">
                        <p
                          className={`text-sm font-medium ${
                            item.status === 'completed'
                              ? 'line-through text-[#7E8799]'
                              : 'text-[#EEF0F6]'
                          }`}
                        >
                          {item.title}
                        </p>
                        {item.description && (
                          <p className="mt-0.5 text-xs text-[#9BA3B4] whitespace-pre-line">
                            {item.description}
                          </p>
                        )}
                        <div className="mt-1.5 flex flex-wrap items-center gap-x-2 text-xs text-[#9BA3B4] tabular-nums">
                          {onOpenMeetingHistory ? (
                            <button
                              type="button"
                              onClick={() => onOpenMeetingHistory(item.meetingId)}
                              className="text-[#818CF8] hover:text-[#A5B4FC] hover:underline"
                            >
                              {meetingTitle}
                            </button>
                          ) : (
                            <span>{meetingTitle}</span>
                          )}
                          <span aria-hidden="true">·</span>
                          <span>Responsável: {item.assigneeName || 'a definir'}</span>
                          <span aria-hidden="true">·</span>
                          <span
                            className={
                              item.priority === 'high'
                                ? 'text-rose-400'
                                : item.priority === 'medium'
                                  ? 'text-amber-400'
                                  : 'text-[#9BA3B4]'
                            }
                          >
                            Prioridade {getActionPriorityLabel(item.priority)}
                          </span>
                          <span aria-hidden="true">·</span>
                          <span>{getActionStatusLabel(item.status)}</span>
                          <span aria-hidden="true">·</span>
                          <span>
                            Prazo: {item.dueDate ? formatDateBr(item.dueDate) : 'a definir'}
                          </span>
                        </div>
                      </div>
                    </div>

                    <div className="flex items-center gap-2 shrink-0 self-end sm:self-center">
                      <button
                        type="button"
                        onClick={() => openEditForm(item)}
                        aria-label={`Editar ${item.title}`}
                        className="inline-flex h-9 items-center gap-1 rounded-lg border border-[#2B3140] bg-[#111318] px-2.5 text-xs text-[#D1D6E3] hover:bg-[#1D212B]"
                      >
                        <Edit3 className="h-3.5 w-3.5" />
                        <span>Editar</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => setDeleteTargetId(item.id)}
                        aria-label={`Excluir ${item.title}`}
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
      )}

      {/* Prévia de confirmação explícita em lote */}
      {previewConfirmOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="preview-tasks-title"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4"
        >
          <div className="w-full max-w-xl rounded-xl border border-[#262B38] bg-[#171A21] p-6 space-y-4">
            <h3 id="preview-tasks-title" className="text-base font-semibold text-[#EEF0F6]">
              Prévia de confirmação ({selectedSuggestedRows.length} tarefa(s))
            </h3>
            <p className="text-xs text-[#9BA3B4]">
              Confirme os itens abaixo para gravar no Plano de ação. A chave (reunião + ID da ação) garante idempotência sem duplicações.
            </p>
            <div className="max-h-72 overflow-y-auto divide-y divide-[#262B38] rounded-lg border border-[#262B38] bg-[#111318]">
              {selectedSuggestedRows.map((row) => (
                <div key={row.key} className="p-3 text-xs space-y-1">
                  <p className="font-medium text-[#EEF0F6]">{row.title}</p>
                  <p className="text-[#9BA3B4] tabular-nums">
                    Reunião: {row.meetingTitle} · Responsável: {row.assigneeName.trim() || 'a definir'} · Prazo: {row.dueDate ? formatDateBr(row.dueDate) : 'a definir'} · Prioridade: {getActionPriorityLabel(row.priority)}
                  </p>
                </div>
              ))}
            </div>
            <div className="flex justify-end gap-3 pt-2">
              <button
                type="button"
                onClick={() => setPreviewConfirmOpen(false)}
                className="h-9 rounded-lg border border-[#2B3140] bg-[#1D212B] px-4 text-xs text-[#D1D6E3]"
              >
                Voltar
              </button>
              <button
                type="button"
                disabled={confirmingSelected}
                onClick={() => void handleConfirmSuggestedRows(selectedSuggestedRows)}
                className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-[#6366F1] px-4 text-xs font-medium text-white hover:bg-[#5457E5] disabled:opacity-50"
              >
                <Check className="h-3.5 w-3.5" />
                <span>{confirmingSelected ? 'Salvando...' : 'Confirmar criação'}</span>
              </button>
            </div>
          </div>
        </div>
      )}

      <ConfirmDialog
        open={Boolean(deleteTargetId)}
        title="Excluir item de ação"
        description="Tem certeza de que deseja remover este item do plano de ação?"
        confirmLabel="Excluir item"
        onConfirm={handleConfirmDelete}
        onCancel={() => setDeleteTargetId(null)}
      />
    </div>
  );
}
