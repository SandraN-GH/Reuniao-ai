import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Download,
  Edit3,
  ExternalLink,
  FileAudio,
  History,
  ListChecks,
  MessageSquareText,
  Play,
  Plus,
  Save,
  Search,
  Sparkles,
  Trash2,
  UserPlus,
} from 'lucide-react';
import type {
  ActionItem,
  ActionStatus,
  AppSection,
  Meeting,
  MeetingBundle,
  MeetingModality,
  MeetingStatus,
  MinutesTaskCandidate,
  TranscriptSegment,
} from '../../models';
import { aiService } from '../../services/aiService';
import { meetingService } from '../../services/meetingService';
import {
  downloadTextFile,
  exportTranscriptAsSrt,
  exportTranscriptAsTxt,
  exportTranscriptAsVtt,
  hasReliableSegmentTimestamps,
} from '../../utils/exportTranscript';
import {
  formatBytes,
  formatDateBr,
  formatDateTimeBr,
  formatDurationClock,
  formatDurationSummary,
  formatMsClock,
  getActionPriorityLabel,
  getActionStatusLabel,
  getMeetingStatusLabel,
  getMeetingStatusTextClass,
  getModalityLabel,
  getRecordingStatusLabel,
  getRecordingStatusTextClass,
  toLocalDateTimeInputValue,
} from '../../utils/formatters';
import { normalizePortugueseText } from '../../services/ragService';
import { ConfirmDialog } from '../common/ConfirmDialog';
import { EmptyState } from '../common/EmptyState';
import { ErrorBanner } from '../common/ErrorBanner';
import {
  StructuredMinutesTab,
  type EditableMinutesPayload,
} from './StructuredMinutesTab';

interface HistoryViewProps {
  initialMeetingId: string | null;
  initialSegmentId?: string | null;
  onClearInitialMeetingId: () => void;
  onClearInitialSegmentId?: () => void;
  onNavigate: (section: AppSection) => void;
  onOpenAiChatForMeeting: (meetingId: string) => void;
}

type DetailTab =
  | 'transcript'
  | 'summary'
  | 'minutes'
  | 'action-plan'
  | 'participants'
  | 'recordings';

interface MeetingSearchIndexEntry {
  metaText: string;
  agendaText: string;
  minutesText: string;
  transcriptText: string;
}

export function HistoryView({
  initialMeetingId,
  initialSegmentId = null,
  onClearInitialMeetingId,
  onClearInitialSegmentId,
  onNavigate,
  onOpenAiChatForMeeting,
}: HistoryViewProps) {
  const [meetings, setMeetings] = useState<Meeting[]>([]);
  const [searchIndexByMeeting, setSearchIndexByMeeting] = useState<
    Record<string, MeetingSearchIndexEntry>
  >({});
  const [selectedId, setSelectedId] = useState<string | null>(initialMeetingId);
  const [bundle, setBundle] = useState<MeetingBundle | null>(null);
  const [loadingList, setLoadingList] = useState(true);
  const [loadingBundle, setLoadingBundle] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  const [searchQuery, setSearchQuery] = useState('');
  const [modalityFilter, setModalityFilter] = useState<'all' | MeetingModality>('all');
  const [statusFilter, setStatusFilter] = useState<'all' | MeetingStatus>('all');
  const [dateFromFilter, setDateFromFilter] = useState('');
  const [dateToFilter, setDateToFilter] = useState('');
  const [detailTab, setDetailTab] = useState<DetailTab>('summary');

  // Edição de dados gerais
  const [editingOverview, setEditingOverview] = useState(false);
  const [editTitle, setEditTitle] = useState('');
  const [editObjective, setEditObjective] = useState('');
  const [editModality, setEditModality] = useState<MeetingModality>('online');
  const [editStatus, setEditStatus] = useState<MeetingStatus>('scheduled');
  const [editScheduledAt, setEditScheduledAt] = useState('');
  const [editAgendaText, setEditAgendaText] = useState('');

  // Segmentos de transcrição e destaque ao navegar da ata
  const [newSegSpeaker, setNewSegSpeaker] = useState('');
  const [newSegTime, setNewSegTime] = useState('00:00');
  const [newSegText, setNewSegText] = useState('');
  const [editingSegId, setEditingSegId] = useState<string | null>(null);
  const [editingSegText, setEditingSegText] = useState('');
  const [editingSegSpeaker, setEditingSegSpeaker] = useState('');
  const [highlightedSegmentId, setHighlightedSegmentId] = useState<string | null>(null);

  // Ata e aprovação de tarefas para o Plano de Ação
  const [generatingMinutes, setGeneratingMinutes] = useState(false);
  const [taskDueDateOverrides, setTaskDueDateOverrides] = useState<Record<string, string>>({});

  // Áudios retidos opcionalmente no IndexedDB
  const [retainedAudioUrls, setRetainedAudioUrls] = useState<Record<string, string>>({});
  const retainedUrlsRef = useRef<Record<string, string>>({});
  const historyAudioRefs = useRef<Record<string, HTMLAudioElement | null>>({});

  // Participantes
  const [partName, setPartName] = useState('');
  const [partEmail, setPartEmail] = useState('');
  const [partRole, setPartRole] = useState('');

  // Confirmações de exclusão e regras de preservação
  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false);
  const [deleteSegmentTarget, setDeleteSegmentTarget] = useState<TranscriptSegment | null>(null);
  const [confirmClearTranscriptOpen, setConfirmClearTranscriptOpen] = useState(false);
  const [clearTranscriptAlsoMinutes, setClearTranscriptAlsoMinutes] = useState(false);
  const [clearTranscriptAlsoActions, setClearTranscriptAlsoActions] = useState(false);

  const [confirmDeleteMinutesOpen, setConfirmDeleteMinutesOpen] = useState(false);
  const [deleteMinutesAlsoActions, setDeleteMinutesAlsoActions] = useState(false);

  const [confirmClearDerivedOpen, setConfirmClearDerivedOpen] = useState(false);
  const [derivedRemoveMinutes, setDerivedRemoveMinutes] = useState(true);
  const [derivedRemoveEmbeddings, setDerivedRemoveEmbeddings] = useState(true);
  const [derivedRemoveRetainedAudio, setDerivedRemoveRetainedAudio] = useState(true);
  const [derivedRemoveActions, setDerivedRemoveActions] = useState(false);

  const [deleteActionTarget, setDeleteActionTarget] = useState<ActionItem | null>(null);
  const [deleteRecordingTarget, setDeleteRecordingTarget] = useState<{
    id: string;
    fileName: string;
    mode: 'blob_only' | 'metadata_and_blob';
  } | null>(null);
  const [deletingBusy, setDeletingBusy] = useState(false);

  const loadMeetings = useCallback(async () => {
    setLoadingList(true);
    setError(null);
    try {
      const [list, allMinutes, allSegments] = await Promise.all([
        meetingService.listMeetings(),
        meetingService.listAllMinutes(),
        meetingService.listAllTranscriptSegments(),
      ]);

      const minutesByMeeting = new Map(allMinutes.map((m) => [m.meetingId, m]));
      const segmentsTextByMeeting = new Map<string, string[]>();
      for (const seg of allSegments) {
        if (seg.status === 'partial') continue;
        const arr = segmentsTextByMeeting.get(seg.meetingId) ?? [];
        arr.push(`${seg.speakerName} ${seg.text}`);
        segmentsTextByMeeting.set(seg.meetingId, arr);
      }

      const idxMap: Record<string, MeetingSearchIndexEntry> = {};
      for (const m of list) {
        const min = minutesByMeeting.get(m.id);
        const minTopics = (min?.topicDiscussions ?? [])
          .map((t) => `${t.topic} ${t.summary}`)
          .join(' ');
        const minDecisions = (min?.decisions ?? []).join(' ');
        idxMap[m.id] = {
          metaText: normalizePortugueseText(`${m.title} ${m.objective}`),
          agendaText: normalizePortugueseText(m.agendaItems.join(' ')),
          minutesText: normalizePortugueseText(
            min ? `${min.summary} ${minTopics} ${minDecisions}` : ''
          ),
          transcriptText: normalizePortugueseText(
            (segmentsTextByMeeting.get(m.id) ?? []).join(' ')
          ),
        };
      }

      setMeetings(list);
      setSearchIndexByMeeting(idxMap);
      setSelectedId((prev) => {
        if (initialMeetingId && list.some((m) => m.id === initialMeetingId)) {
          return initialMeetingId;
        }
        if (prev && list.some((m) => m.id === prev)) {
          return prev;
        }
        return list[0]?.id ?? null;
      });
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Erro ao carregar histórico de reuniões.'
      );
    } finally {
      setLoadingList(false);
    }
  }, [initialMeetingId]);

  const revokeRetainedUrls = useCallback(() => {
    Object.values(retainedUrlsRef.current).forEach((url) => URL.revokeObjectURL(url));
    retainedUrlsRef.current = {};
    setRetainedAudioUrls({});
  }, []);

  const loadBundle = useCallback(
    async (meetingId: string) => {
      setLoadingBundle(true);
      setError(null);
      revokeRetainedUrls();
      try {
        const [loaded, blobs] = await Promise.all([
          meetingService.getMeetingBundle(meetingId),
          meetingService.listRetainedMediaBlobsByMeeting(meetingId).catch(() => []),
        ]);
        setBundle(loaded);
        if (blobs.length > 0) {
          const map: Record<string, string> = {};
          blobs.forEach((b) => {
            map[b.id] = URL.createObjectURL(b.blob);
          });
          retainedUrlsRef.current = map;
          setRetainedAudioUrls(map);
        }
        if (loaded) {
          setEditTitle(loaded.meeting.title);
          setEditObjective(loaded.meeting.objective);
          setEditModality(loaded.meeting.modality);
          setEditStatus(loaded.meeting.status);
          setEditScheduledAt(
            toLocalDateTimeInputValue(new Date(loaded.meeting.scheduledAt))
          );
          setEditAgendaText(loaded.meeting.agendaItems.join('\n'));
          const dateMap: Record<string, string> = {};
          (loaded.minutes?.tasks ?? []).forEach((t) => {
            if (t.dueDateAbsolute) {
              dateMap[t.id] = t.dueDateAbsolute;
            }
          });
          setTaskDueDateOverrides(dateMap);
        }
      } catch (err) {
        setError(
          err instanceof Error ? err.message : 'Erro ao carregar detalhes da reunião.'
        );
      } finally {
        setLoadingBundle(false);
      }
    },
    [revokeRetainedUrls]
  );

  useEffect(() => {
    void loadMeetings();
  }, [loadMeetings]);

  useEffect(() => {
    return () => {
      revokeRetainedUrls();
    };
  }, [revokeRetainedUrls]);

  useEffect(() => {
    if (initialMeetingId) {
      setSelectedId(initialMeetingId);
      onClearInitialMeetingId();
    }
  }, [initialMeetingId, onClearInitialMeetingId]);

  useEffect(() => {
    if (selectedId) {
      setEditingOverview(false);
      if (!initialSegmentId) {
        setHighlightedSegmentId(null);
      }
      setFeedback(null);
      void loadBundle(selectedId);
    } else {
      revokeRetainedUrls();
      setBundle(null);
    }
  }, [selectedId, loadBundle, revokeRetainedUrls, initialSegmentId]);

  useEffect(() => {
    if (!initialSegmentId || !bundle) return;
    if (bundle.transcriptSegments.some((s) => s.id === initialSegmentId)) {
      setDetailTab('transcript');
      setHighlightedSegmentId(initialSegmentId);
      onClearInitialSegmentId?.();
    }
  }, [initialSegmentId, bundle, onClearInitialSegmentId]);

  useEffect(() => {
    if (detailTab !== 'transcript' || !highlightedSegmentId) return;
    const timer = window.setTimeout(() => {
      const el = document.getElementById(`transcript-seg-${highlightedSegmentId}`);
      if (el) {
        el.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
    }, 60);
    return () => window.clearTimeout(timer);
  }, [detailTab, highlightedSegmentId]);

  const filteredMeetings = useMemo(() => {
    const qNorm = normalizePortugueseText(searchQuery.trim());
    const terms = qNorm.split(/\s+/).filter(Boolean);

    return meetings
      .map((m) => {
        if (modalityFilter !== 'all' && m.modality !== modalityFilter) return null;
        if (statusFilter !== 'all' && m.status !== statusFilter) return null;
        const mDate = m.scheduledAt ? m.scheduledAt.slice(0, 10) : '';
        if (dateFromFilter && (!mDate || mDate < dateFromFilter)) return null;
        if (dateToFilter && (!mDate || mDate > dateToFilter)) return null;

        if (terms.length === 0) {
          return { meeting: m, matchAreas: [] as string[] };
        }

        const idx = searchIndexByMeeting[m.id];
        const meta = idx?.metaText ?? normalizePortugueseText(`${m.title} ${m.objective}`);
        const agenda = idx?.agendaText ?? normalizePortugueseText(m.agendaItems.join(' '));
        const minutes = idx?.minutesText ?? '';
        const transcript = idx?.transcriptText ?? '';
        const combined = `${meta} ${agenda} ${minutes} ${transcript}`;

        const allTermsMatch = terms.every((t) => combined.includes(t));
        if (!allTermsMatch) return null;

        const matchAreas: string[] = [];
        if (terms.some((t) => meta.includes(t))) matchAreas.push('Título/Objetivo');
        if (terms.some((t) => agenda.includes(t))) matchAreas.push('Pauta');
        if (terms.some((t) => minutes.includes(t))) matchAreas.push('Ata');
        if (terms.some((t) => transcript.includes(t))) matchAreas.push('Transcrição');

        return { meeting: m, matchAreas };
      })
      .filter((x): x is { meeting: Meeting; matchAreas: string[] } => x !== null);
  }, [
    meetings,
    searchIndexByMeeting,
    searchQuery,
    modalityFilter,
    statusFilter,
    dateFromFilter,
    dateToFilter,
  ]);

  const handleSaveOverview = async () => {
    if (!bundle) return;
    if (!editTitle.trim()) {
      setError('O título da reunião não pode ficar vazio.');
      return;
    }

    setError(null);
    try {
      const parsedDate = editScheduledAt ? new Date(editScheduledAt) : new Date();
      const updated = await meetingService.updateMeeting({
        ...bundle.meeting,
        title: editTitle.trim(),
        objective: editObjective.trim(),
        modality: editModality,
        status: editStatus,
        scheduledAt: Number.isNaN(parsedDate.getTime())
          ? bundle.meeting.scheduledAt
          : parsedDate.toISOString(),
        agendaItems: editAgendaText
          .split('\n')
          .map((l) => l.trim())
          .filter(Boolean),
      });
      setMeetings((prev) => prev.map((m) => (m.id === updated.id ? updated : m)));
      await loadBundle(updated.id);
      setEditingOverview(false);
      setFeedback('Alterações da reunião salvas.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao atualizar reunião.');
    }
  };

  const handleDeleteMeetingConfirmed = async () => {
    if (!bundle) return;
    setConfirmDeleteOpen(false);
    try {
      await meetingService.deleteMeeting(bundle.meeting.id);
      setFeedback('Reunião e registros vinculados removidos.');
      setSelectedId(null);
      await loadMeetings();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao excluir reunião.');
    }
  };

  const parseClockToSeconds = (clock: string): number => {
    const parts = clock.trim().split(':').map((n) => Number(n));
    if (parts.some((n) => Number.isNaN(n) || n < 0)) return 0;
    if (parts.length === 2) return parts[0] * 60 + parts[1];
    if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
    return parts[0] || 0;
  };

  const handleAddSegment = async () => {
    if (!bundle || !newSegText.trim()) return;
    setError(null);
    try {
      await meetingService.addTranscriptSegment({
        meetingId: bundle.meeting.id,
        participantId: null,
        speakerName: newSegSpeaker.trim(),
        timestampSeconds: parseClockToSeconds(newSegTime),
        text: newSegText.trim(),
        source: 'manual_edit',
        status: 'final',
      });
      setNewSegText('');
      await loadBundle(bundle.meeting.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao adicionar segmento.');
    }
  };

  const handleSaveSegmentEdit = async (seg: TranscriptSegment) => {
    if (!editingSegText.trim()) return;
    try {
      await meetingService.updateTranscriptSegment({
        ...seg,
        text: editingSegText.trim(),
        speakerName: editingSegSpeaker.trim(),
        source: 'manual_edit',
      });
      setEditingSegId(null);
      if (bundle) await loadBundle(bundle.meeting.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao atualizar segmento.');
    }
  };

  const handleDeleteSegmentConfirmed = async () => {
    if (!bundle || !deleteSegmentTarget) return;
    setDeletingBusy(true);
    try {
      await meetingService.deleteTranscriptSegment(deleteSegmentTarget.id);
      setDeleteSegmentTarget(null);
      await loadBundle(bundle.meeting.id);
      await loadMeetings();
      setFeedback(
        'Segmento de transcrição e índice vetorial removidos. Ata e tarefas já cadastradas foram preservadas.'
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao excluir segmento.');
    } finally {
      setDeletingBusy(false);
    }
  };

  const handleClearTranscriptConfirmed = async () => {
    if (!bundle) return;
    setDeletingBusy(true);
    setError(null);
    try {
      const res = await meetingService.deleteAllTranscriptSegmentsForMeeting(
        bundle.meeting.id,
        {
          deleteDerivedMinutes: clearTranscriptAlsoMinutes,
          deleteActionItems: clearTranscriptAlsoActions,
        }
      );
      setConfirmClearTranscriptOpen(false);
      await loadBundle(bundle.meeting.id);
      await loadMeetings();
      setFeedback(
        `Transcrição limpa (${res.deletedSegments} segmento(s) e ${res.deletedEmbeddings} índice(s)).${
          res.deletedMinutes > 0 ? ' Ata derivada excluída.' : ''
        }${
          res.preservedActionItems > 0
            ? ` ${res.preservedActionItems} tarefa(s) já cadastrada(s) no Plano de ação foram preservadas.`
            : res.deletedActionItems > 0
              ? ` ${res.deletedActionItems} tarefa(s) vinculada(s) também removida(s).`
              : ''
        }`
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao limpar transcrição.');
    } finally {
      setDeletingBusy(false);
    }
  };

  const handleDeleteMinutesConfirmed = async () => {
    if (!bundle) return;
    setDeletingBusy(true);
    setError(null);
    try {
      const res = await meetingService.deleteMinutesWithOptions(bundle.meeting.id, {
        deleteLinkedActionItems: deleteMinutesAlsoActions,
      });
      setConfirmDeleteMinutesOpen(false);
      await loadBundle(bundle.meeting.id);
      await loadMeetings();
      setFeedback(
        `Ata removida com sucesso.${
          res.preservedActionItems > 0
            ? ` Regra aplicada: ${res.preservedActionItems} tarefa(s) já cadastrada(s) no Plano de ação foram preservadas como itens independentes.`
            : res.deletedActionItems > 0
              ? ` ${res.deletedActionItems} tarefa(s) vinculada(s) também removida(s).`
              : ''
        }`
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao excluir ata.');
    } finally {
      setDeletingBusy(false);
    }
  };

  const handleClearDerivedConfirmed = async () => {
    if (!bundle) return;
    setDeletingBusy(true);
    setError(null);
    try {
      const res = await meetingService.clearDerivedDataForMeeting(bundle.meeting.id, {
        deleteMinutes: derivedRemoveMinutes,
        deleteEmbeddings: derivedRemoveEmbeddings,
        deleteRetainedAudio: derivedRemoveRetainedAudio,
        deleteActionItems: derivedRemoveActions,
      });
      setConfirmClearDerivedOpen(false);
      await loadBundle(bundle.meeting.id);
      await loadMeetings();
      setFeedback(
        `Dados derivados limpos (atas: ${res.deletedMinutes}, índices vetoriais: ${res.deletedEmbeddings}, áudios retidos: ${res.deletedRetainedAudio}).${
          res.preservedActionItems > 0
            ? ` ${res.preservedActionItems} tarefa(s) já cadastrada(s) foram preservadas.`
            : res.deletedActionItems > 0
              ? ` ${res.deletedActionItems} tarefa(s) removida(s).`
              : ''
        }`
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao limpar dados derivados.');
    } finally {
      setDeletingBusy(false);
    }
  };

  const handleDeleteActionConfirmed = async () => {
    if (!bundle || !deleteActionTarget) return;
    setDeletingBusy(true);
    try {
      await meetingService.deleteActionItem(deleteActionTarget.id);
      setDeleteActionTarget(null);
      await loadBundle(bundle.meeting.id);
      setFeedback('Tarefa removida do Plano de ação.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao excluir tarefa.');
    } finally {
      setDeletingBusy(false);
    }
  };

  const handleDeleteRecordingConfirmed = async () => {
    if (!bundle || !deleteRecordingTarget) return;
    setDeletingBusy(true);
    try {
      if (deleteRecordingTarget.mode === 'blob_only') {
        await meetingService.deleteRetainedMediaBlob(deleteRecordingTarget.id);
        setFeedback(
          `Cópia local de áudio de "${deleteRecordingTarget.fileName}" removida. Transcrição e tarefas foram preservadas.`
        );
      } else {
        await meetingService.deleteRecordingFile(deleteRecordingTarget.id);
        setFeedback(
          `Registro de gravação "${deleteRecordingTarget.fileName}" removido. Transcrição e tarefas já cadastradas foram preservadas.`
        );
      }
      setDeleteRecordingTarget(null);
      await loadBundle(bundle.meeting.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao excluir gravação.');
    } finally {
      setDeletingBusy(false);
    }
  };

  const handleJumpToSegment = (segmentId: string) => {
    setDetailTab('transcript');
    setHighlightedSegmentId(segmentId);
  };

  const handleSaveStructuredMinutesEdits = async (
    draft: EditableMinutesPayload,
    wasApprovedBeforeEdit: boolean
  ) => {
    if (!bundle) return;
    setError(null);
    try {
      await meetingService.saveMinutes({
        meetingId: bundle.meeting.id,
        existingId: bundle.minutes?.id,
        summary: draft.summary,
        decisions: draft.structuredDecisions.map((d) => d.description),
        keyPoints: draft.topicDiscussions.map((t) => `${t.topic}: ${t.summary}`),
        topicDiscussions: draft.topicDiscussions,
        proposals: draft.proposals,
        structuredDecisions: draft.structuredDecisions,
        referrals: draft.referrals,
        tasks: draft.tasks,
        openIssues: draft.openIssues,
        gapsAndConflicts: draft.gapsAndConflicts,
        generatedBy: bundle.minutes?.generatedBy ?? 'manual',
      });
      await loadBundle(bundle.meeting.id);
      setFeedback(
        wasApprovedBeforeEdit
          ? 'Alterações salvas. Como a ata aprovada foi modificada, o estado retornou automaticamente para Minuta e exige nova aprovação.'
          : 'Minuta da ata salva localmente no IndexedDB.'
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao salvar ata.');
    }
  };

  const handleApproveMinutes = async (approvedBy: string) => {
    if (!bundle) return;
    setError(null);
    try {
      await meetingService.approveMinutes(bundle.meeting.id, approvedBy);
      await loadBundle(bundle.meeting.id);
      setFeedback('Ata final aprovada explicitamente.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao aprovar ata final.');
    }
  };

  const handleGenerateMinutesWithServerAi = async () => {
    if (!bundle) return;
    const wasApproved = bundle.minutes?.approvalStatus === 'aprovada';
    setGeneratingMinutes(true);
    setError(null);
    setFeedback(null);
    try {
      const settings = await meetingService.getProviderSettings();
      const draft = await aiService.generateMinutesDraft({
        meetingBundle: bundle,
        modelId: settings.minutesModelId || settings.modelId,
      });

      await meetingService.saveMinutes({
        meetingId: bundle.meeting.id,
        existingId: bundle.minutes?.id,
        summary: draft.summary,
        decisions: draft.decisions,
        keyPoints: draft.keyPoints,
        metadataSnapshot: draft.metadataSnapshot,
        topicDiscussions: draft.topicDiscussions,
        proposals: draft.proposals,
        structuredDecisions: draft.structuredDecisions,
        referrals: draft.referrals,
        tasks: draft.tasks,
        openIssues: draft.openIssues,
        gapsAndConflicts: draft.gapsAndConflicts,
        modelUsed: draft.model,
        processedInParts: draft.processedInParts,
        generatedBy: 'server_ai',
      });

      await loadBundle(bundle.meeting.id);
      const pendingTasksCount = draft.tasks.length;
      const partsInfo =
        draft.processedInParts.totalParts > 1
          ? ` (consolidada em ${draft.processedInParts.totalParts} partes)`
          : '';
      setFeedback(
        `Ata gerada como Minuta via ${draft.model}${partsInfo}.${
          wasApproved ? ' A aprovação anterior foi revertida para Minuta.' : ''
        }${
          pendingTasksCount > 0
            ? ` ${pendingTasksCount} tarefa(s) identificada(s) aguardam sua revisão explícita na aba Plano de ação.`
            : ''
        }`
      );
    } catch (err) {
      // Em caso de falha da IA, transcrição e ata anterior permanecem intactas
      setError(
        err instanceof Error
          ? `${err.message} A transcrição e os registros anteriores foram preservados.`
          : 'Não foi possível gerar a ata pelo servidor. A transcrição foi preservada.'
      );
    } finally {
      setGeneratingMinutes(false);
    }
  };

  const handleApproveMinutesTaskToActionPlan = async (task: MinutesTaskCandidate) => {
    if (!bundle) return;
    setError(null);
    const chosenDate = (taskDueDateOverrides[task.id] ?? task.dueDateAbsolute ?? '').trim();
    if (chosenDate && !/^\d{4}-\d{2}-\d{2}$/.test(chosenDate)) {
      setError(
        `Informe uma data de prazo válida (AAAA-MM-DD) ou deixe em branco para a tarefa "${task.title}".`
      );
      return;
    }

    try {
      const matchedParticipant = bundle.participants.find(
        (p) =>
          task.assigneeName &&
          p.name.toLowerCase() === task.assigneeName.toLowerCase()
      );
      const deadlineNote = task.dueDateRaw
        ? `\nPrazo original citado na reunião: "${task.dueDateRaw}"`
        : '';

      const result = await meetingService.saveActionItemIdempotent({
        meetingId: bundle.meeting.id,
        sourceActionId: task.id,
        assigneeParticipantId: matchedParticipant?.id ?? null,
        assigneeName: matchedParticipant?.name || task.assigneeName || 'a definir',
        title: task.title,
        description: `${task.description || task.title}${deadlineNote}`.trim(),
        dueDate: chosenDate || null,
        dueDateRaw: task.dueDateRaw,
        evidenceSegmentIds: task.sourceSegmentIds,
        priority: task.priority,
        status: 'pending',
      });

      await loadBundle(bundle.meeting.id);
      setFeedback(
        result.duplicatePrevented
          ? `A tarefa "${task.title}" já estava vinculada ao Plano de ação (duplicidade evitada por idempotência).`
          : `Tarefa "${task.title}" aprovada e enviada ao Plano de ação.`
      );
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Erro ao criar item no Plano de ação.'
      );
    }
  };

  const handleToggleMeetingActionStatus = async (item: ActionItem) => {
    if (!bundle) return;
    const nextStatus: ActionStatus =
      item.status === 'pending'
        ? 'in_progress'
        : item.status === 'in_progress'
          ? 'completed'
          : 'pending';
    try {
      await meetingService.saveActionItem({ ...item, status: nextStatus });
      await loadBundle(bundle.meeting.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao atualizar status da tarefa.');
    }
  };

  const handleSeekRetainedAudio = (seg: TranscriptSegment) => {
    if (!seg.sourceFileId || typeof seg.fileOffsetMs !== 'number') return;
    const audioEl = historyAudioRefs.current[seg.sourceFileId];
    if (!audioEl) return;
    audioEl.currentTime = Math.max(0, seg.fileOffsetMs / 1000);
    void audioEl.play().catch(() => {});
  };

  const handleAddParticipant = async () => {
    if (!bundle || !partName.trim()) return;
    try {
      await meetingService.addParticipant(bundle.meeting.id, {
        name: partName,
        email: partEmail,
        role: partRole,
      });
      setPartName('');
      setPartEmail('');
      setPartRole('');
      await loadBundle(bundle.meeting.id);
      await loadMeetings();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao adicionar participante.');
    }
  };

  const handleRemoveParticipant = async (participantId: string) => {
    if (!bundle) return;
    try {
      await meetingService.removeParticipant(bundle.meeting.id, participantId);
      await loadBundle(bundle.meeting.id);
      await loadMeetings();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao remover participante.');
    }
  };

  if (loadingList) {
    return (
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12" aria-busy="true">
        <div className="h-96 animate-pulse rounded-xl border border-[#262B38] bg-[#171A21] lg:col-span-4" />
        <div className="h-96 animate-pulse rounded-xl border border-[#262B38] bg-[#171A21] lg:col-span-8" />
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-2xl font-bold tracking-tight text-[#EEF0F6]">
          Histórico de reuniões
        </h2>
        <p className="mt-1 text-sm text-[#9BA3B4]">
          Consulte, edite e gerencie reuniões registradas, transcrições, atas, participantes e anexos.
        </p>
      </div>

      {error && <ErrorBanner message={error} onDismiss={() => setError(null)} />}

      {feedback && (
        <div className="rounded-xl border border-emerald-500/30 bg-emerald-950/25 px-4 py-3 text-sm text-emerald-200">
          {feedback}
        </div>
      )}

      {meetings.length === 0 ? (
        <EmptyState
          icon={<History className="h-5 w-5" />}
          title="Nenhuma reunião no histórico"
          description="Crie uma nova reunião para começar a registrar pautas, participantes, transcrições e atas."
          actionLabel="Criar nova reunião"
          onAction={() => onNavigate('new-meeting')}
        />
      ) : (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
          {/* Lista lateral de reuniões */}
          <aside className="rounded-xl border border-[#262B38] bg-[#171A21] p-4 space-y-4 lg:col-span-4 lg:self-start">
            <div className="relative">
              <Search
                className="pointer-events-none absolute left-3 top-3 h-4 w-4 text-[#7E8799]"
                aria-hidden="true"
              />
              <input
                type="search"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Pesquisar por assunto, pauta, ata ou fala..."
                aria-label="Pesquisar reuniões por assunto"
                className="h-10 w-full rounded-lg border border-[#2B3140] bg-[#111318] pl-9 pr-3 text-sm text-[#EEF0F6] placeholder-[#5E6678] focus:border-[#6366F1] focus:outline-none"
              />
            </div>

            <div className="grid grid-cols-2 gap-2">
              <select
                value={modalityFilter}
                onChange={(e) =>
                  setModalityFilter(e.target.value as 'all' | MeetingModality)
                }
                aria-label="Filtrar por modalidade"
                className="h-9 rounded-lg border border-[#2B3140] bg-[#111318] px-2.5 text-xs text-[#D1D6E3] focus:border-[#6366F1] focus:outline-none"
              >
                <option value="all">Todas modalidades</option>
                <option value="in_person">Presencial</option>
                <option value="online">Online</option>
                <option value="recording_import">Importação</option>
              </select>

              <select
                value={statusFilter}
                onChange={(e) =>
                  setStatusFilter(e.target.value as 'all' | MeetingStatus)
                }
                aria-label="Filtrar por status"
                className="h-9 rounded-lg border border-[#2B3140] bg-[#111318] px-2.5 text-xs text-[#D1D6E3] focus:border-[#6366F1] focus:outline-none"
              >
                <option value="all">Todos status</option>
                <option value="scheduled">Agendada</option>
                <option value="in_progress">Em andamento</option>
                <option value="paused">Pausada</option>
                <option value="completed">Concluída</option>
                <option value="draft">Rascunho</option>
              </select>

              <div>
                <label className="block text-[10px] text-[#7E8799] mb-0.5">De</label>
                <input
                  type="date"
                  value={dateFromFilter}
                  onChange={(e) => setDateFromFilter(e.target.value)}
                  aria-label="Data inicial"
                  className="h-8 w-full rounded-lg border border-[#2B3140] bg-[#111318] px-2 text-xs text-[#D1D6E3] tabular-nums"
                />
              </div>

              <div>
                <label className="block text-[10px] text-[#7E8799] mb-0.5">Até</label>
                <input
                  type="date"
                  value={dateToFilter}
                  onChange={(e) => setDateToFilter(e.target.value)}
                  aria-label="Data final"
                  className="h-8 w-full rounded-lg border border-[#2B3140] bg-[#111318] px-2 text-xs text-[#D1D6E3] tabular-nums"
                />
              </div>
            </div>

            {(searchQuery || modalityFilter !== 'all' || statusFilter !== 'all' || dateFromFilter || dateToFilter) && (
              <div className="flex items-center justify-between text-[11px] text-[#9BA3B4]">
                <span className="tabular-nums">
                  {filteredMeetings.length} de {meetings.length} reunião(ões)
                </span>
                <button
                  type="button"
                  onClick={() => {
                    setSearchQuery('');
                    setModalityFilter('all');
                    setStatusFilter('all');
                    setDateFromFilter('');
                    setDateToFilter('');
                  }}
                  className="text-[#818CF8] hover:underline"
                >
                  Limpar filtros
                </button>
              </div>
            )}

            <div className="divide-y divide-[#262B38] max-h-[540px] overflow-y-auto">
              {filteredMeetings.length === 0 ? (
                <p className="py-8 text-center text-xs text-[#7E8799]">
                  Nenhuma reunião corresponde aos filtros aplicados.
                </p>
              ) : (
                filteredMeetings.map(({ meeting: m, matchAreas }) => {
                  const active = m.id === selectedId;
                  return (
                    <button
                      key={m.id}
                      type="button"
                      onClick={() => setSelectedId(m.id)}
                      className={`w-full px-3 py-3 text-left transition-colors rounded-lg ${
                        active
                          ? 'bg-[#6366F1]/16 text-[#EEF0F6]'
                          : 'hover:bg-[#1D212B]/70 text-[#D1D6E3]'
                      }`}
                    >
                      <p className="text-sm font-medium truncate">{m.title}</p>
                      <div className="mt-1 flex flex-wrap items-center gap-x-2 text-xs text-[#9BA3B4] tabular-nums">
                        <span>{formatDateTimeBr(m.scheduledAt)}</span>
                        <span aria-hidden="true">·</span>
                        <span className={getMeetingStatusTextClass(m.status)}>
                          {getMeetingStatusLabel(m.status)}
                        </span>
                      </div>
                      {matchAreas.length > 0 && (
                        <p className="mt-1 text-[11px] text-[#A5B4FC] truncate">
                          Assunto encontrado em: {matchAreas.join(', ')}
                        </p>
                      )}
                    </button>
                  );
                })
              )}
            </div>
          </aside>

          {/* Painel de detalhes da reunião selecionada */}
          <section className="rounded-xl border border-[#262B38] bg-[#171A21] p-6 lg:col-span-8">
            {loadingBundle || !bundle ? (
              <div className="py-12 text-center text-sm text-[#9BA3B4]">
                {loadingBundle
                  ? 'Carregando registros vinculados...'
                  : 'Selecione uma reunião na lista ao lado.'}
              </div>
            ) : (
              <div className="space-y-6">
                {/* Cabeçalho do detalhe */}
                <div className="flex flex-col gap-4 border-b border-[#262B38] pb-5 sm:flex-row sm:items-start sm:justify-between">
                  <div className="min-w-0">
                    <h3 className="text-xl font-bold text-[#EEF0F6] text-balance">
                      {bundle.meeting.title}
                    </h3>
                    <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-[#9BA3B4] tabular-nums">
                      <span>{getModalityLabel(bundle.meeting.modality)}</span>
                      <span aria-hidden="true">·</span>
                      <span>{formatDateTimeBr(bundle.meeting.scheduledAt)}</span>
                      <span aria-hidden="true">·</span>
                      <span>
                        Duração: {formatDurationSummary(bundle.meeting.durationSeconds)}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span className={getMeetingStatusTextClass(bundle.meeting.status)}>
                        {getMeetingStatusLabel(bundle.meeting.status)}
                      </span>
                      {bundle.meeting.importStatus === 'partial' && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="text-amber-400 font-medium">
                            Importação parcial
                          </span>
                        </>
                      )}
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => onOpenAiChatForMeeting(bundle.meeting.id)}
                      className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-[#6366F1]/40 bg-[#6366F1]/15 px-3 text-xs font-medium text-[#C7D2FE] hover:bg-[#6366F1]/25 whitespace-nowrap"
                    >
                      <MessageSquareText className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Perguntar à IA</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setDerivedRemoveMinutes(Boolean(bundle.minutes));
                        setDerivedRemoveEmbeddings(bundle.transcriptSegments.length > 0);
                        setDerivedRemoveRetainedAudio(
                          bundle.recordings.some((r) => Boolean(r.retainedLocally))
                        );
                        setDerivedRemoveActions(false);
                        setConfirmClearDerivedOpen(true);
                      }}
                      className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-[#2B3140] bg-[#111318] px-3 text-xs font-medium text-[#D1D6E3] hover:bg-[#222735] whitespace-nowrap"
                    >
                      <Trash2 className="h-3.5 w-3.5 text-amber-400" aria-hidden="true" />
                      <span>Limpar derivados</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmDeleteOpen(true)}
                      className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-rose-500/30 bg-rose-950/25 px-3 text-xs font-medium text-rose-300 hover:bg-rose-950/50 whitespace-nowrap"
                    >
                      <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Excluir reunião</span>
                    </button>
                  </div>
                </div>

                {/* Abas internas */}
                <div
                  role="tablist"
                  className="flex flex-wrap gap-1 rounded-lg border border-[#262B38] bg-[#111318] p-1"
                >
                  {(
                    [
                      {
                        id: 'transcript',
                        label: `Transcrição (${bundle.transcriptSegments.length})`,
                      },
                      { id: 'summary', label: 'Resumo' },
                      {
                        id: 'minutes',
                        label:
                          bundle.minutes?.approvalStatus === 'aprovada'
                            ? 'Ata · Aprovada'
                            : bundle.minutes
                              ? 'Ata · Minuta'
                              : 'Ata',
                      },
                      {
                        id: 'action-plan',
                        label: `Plano de ação (${bundle.actionItems.length})`,
                      },
                      {
                        id: 'participants',
                        label: `Participantes (${bundle.participants.length})`,
                      },
                      {
                        id: 'recordings',
                        label: `Gravações (${bundle.recordings.length})`,
                      },
                    ] as const
                  ).map((tab) => (
                    <button
                      key={tab.id}
                      type="button"
                      role="tab"
                      aria-selected={detailTab === tab.id}
                      onClick={() => setDetailTab(tab.id)}
                      className={`h-9 rounded-md px-3 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                        detailTab === tab.id
                          ? 'bg-[#6366F1] text-white'
                          : 'text-[#9BA3B4] hover:text-[#EEF0F6]'
                      }`}
                    >
                      {tab.label}
                    </button>
                  ))}
                </div>

                {/* Aba: Resumo */}
                {detailTab === 'summary' && (
                  <div className="space-y-5">
                    {!editingOverview ? (
                      <>
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="text-xs text-[#9BA3B4] tabular-nums">
                            {bundle.minutes ? (
                              <span
                                className={
                                  bundle.minutes.approvalStatus === 'aprovada'
                                    ? 'text-emerald-400 font-medium'
                                    : 'text-amber-400 font-medium'
                                }
                              >
                                Ata: {bundle.minutes.approvalStatus === 'aprovada' ? 'Aprovada' : 'Minuta'}
                              </span>
                            ) : (
                              <span>Ata ainda não gerada</span>
                            )}
                            {' · '}
                            <span>
                              {bundle.transcriptSegments.filter((s) => s.status !== 'partial').length} segmento(s) final(is)
                            </span>
                          </div>
                          <div className="flex items-center gap-2">
                            <button
                              type="button"
                              onClick={() => setDetailTab('minutes')}
                              className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-[#6366F1]/40 bg-[#6366F1]/15 px-3 text-xs font-medium text-[#C7D2FE] hover:bg-[#6366F1]/25"
                            >
                              <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
                              <span>{bundle.minutes ? 'Abrir ata' : 'Gerar ata'}</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => setEditingOverview(true)}
                              className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-[#2B3140] bg-[#1D212B] px-3 text-xs font-medium text-[#EEF0F6] hover:bg-[#252A37]"
                            >
                              <Edit3 className="h-3.5 w-3.5" aria-hidden="true" />
                              <span>Editar dados</span>
                            </button>
                          </div>
                        </div>

                        {bundle.minutes?.summary && (
                          <div className="rounded-xl border border-[#262B38] bg-[#111318] p-4 space-y-2">
                            <h4 className="text-xs font-semibold uppercase tracking-wider text-[#9BA3B4]">
                              Resumo Executivo da Ata
                            </h4>
                            <p className="text-sm leading-relaxed text-[#EEF0F6]">
                              {bundle.minutes.summary}
                            </p>
                            <div className="flex flex-wrap gap-x-4 gap-y-1 pt-2 border-t border-[#262B38] text-xs text-[#9BA3B4] tabular-nums">
                              <span>
                                Assuntos: {bundle.minutes.topicDiscussions?.length ?? bundle.minutes.keyPoints.length}
                              </span>
                              <span>
                                Propostas: {bundle.minutes.proposals?.length ?? 0}
                              </span>
                              <span>
                                Decisões: {bundle.minutes.structuredDecisions?.length ?? bundle.minutes.decisions.length}
                              </span>
                              <span>
                                Tarefas na ata: {bundle.minutes.tasks?.length ?? 0}
                              </span>
                              {(bundle.minutes.gapsAndConflicts?.length ?? 0) > 0 && (
                                <span className="text-amber-400">
                                  Lacunas/Conflitos: {bundle.minutes.gapsAndConflicts?.length}
                                </span>
                              )}
                            </div>
                          </div>
                        )}

                        <div>
                          <h4 className="text-xs font-medium text-[#9BA3B4]">
                            Objetivo
                          </h4>
                          <p className="mt-1.5 text-sm leading-relaxed text-[#D1D6E3]">
                            {bundle.meeting.objective || 'Nenhum objetivo informado.'}
                          </p>
                        </div>

                        <div className="border-t border-[#262B38] pt-4">
                          <h4 className="text-xs font-medium text-[#9BA3B4]">
                            Pauta ({bundle.meeting.agendaItems.length})
                          </h4>
                          {bundle.meeting.agendaItems.length === 0 ? (
                            <p className="mt-1.5 text-sm text-[#7E8799]">
                              Nenhum tópico cadastrado na pauta.
                            </p>
                          ) : (
                            <ol className="mt-2 space-y-1.5 text-sm text-[#D1D6E3]">
                              {bundle.meeting.agendaItems.map((item, i) => (
                                <li key={`${item}-${i}`}>
                                  <span className="font-mono text-xs text-[#7E8799] mr-2 tabular-nums">
                                    {String(i + 1).padStart(2, '0')}.
                                  </span>
                                  {item}
                                </li>
                              ))}
                            </ol>
                          )}
                        </div>

                        <div className="border-t border-[#262B38] pt-4">
                          <div className="flex items-center justify-between">
                            <h4 className="text-xs font-medium text-[#9BA3B4]">
                              Itens de ação vinculados ({bundle.actionItems.length})
                            </h4>
                            <button
                              type="button"
                              onClick={() => setDetailTab('action-plan')}
                              className="text-xs text-[#818CF8] hover:text-[#A5B4FC]"
                            >
                              Gerenciar no Plano de ação
                            </button>
                          </div>
                          {bundle.actionItems.length === 0 ? (
                            <p className="mt-1.5 text-sm text-[#7E8799]">
                              Nenhum item de ação vinculado a esta reunião.
                            </p>
                          ) : (
                            <ul className="mt-2 divide-y divide-[#262B38]">
                              {bundle.actionItems.map((act) => (
                                <li
                                  key={act.id}
                                  className="flex items-center justify-between py-2 text-sm"
                                >
                                  <span className="text-[#EEF0F6]">{act.title}</span>
                                  <span className="text-xs text-[#9BA3B4] tabular-nums">
                                    {act.assigneeName} · {getActionStatusLabel(act.status)}
                                  </span>
                                </li>
                              ))}
                            </ul>
                          )}
                        </div>
                      </>
                    ) : (
                      <div className="space-y-4">
                        <div>
                          <label className="block text-xs font-medium text-[#9BA3B4] mb-1">
                            Título
                          </label>
                          <input
                            type="text"
                            value={editTitle}
                            onChange={(e) => setEditTitle(e.target.value)}
                            className="h-10 w-full rounded-lg border border-[#2B3140] bg-[#111318] px-3 text-sm text-[#EEF0F6]"
                          />
                        </div>
                        <div>
                          <label className="block text-xs font-medium text-[#9BA3B4] mb-1">
                            Objetivo
                          </label>
                          <textarea
                            rows={3}
                            value={editObjective}
                            onChange={(e) => setEditObjective(e.target.value)}
                            className="w-full rounded-lg border border-[#2B3140] bg-[#111318] px-3 py-2 text-sm text-[#EEF0F6]"
                          />
                        </div>
                        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                          <div>
                            <label className="block text-xs font-medium text-[#9BA3B4] mb-1">
                              Modalidade
                            </label>
                            <select
                              value={editModality}
                              onChange={(e) =>
                                setEditModality(e.target.value as MeetingModality)
                              }
                              className="h-10 w-full rounded-lg border border-[#2B3140] bg-[#111318] px-3 text-sm text-[#EEF0F6]"
                            >
                              <option value="in_person">Presencial</option>
                              <option value="online">Online</option>
                              <option value="recording_import">
                                Importação de gravações
                              </option>
                            </select>
                          </div>
                          <div>
                            <label className="block text-xs font-medium text-[#9BA3B4] mb-1">
                              Status
                            </label>
                            <select
                              value={editStatus}
                              onChange={(e) =>
                                setEditStatus(e.target.value as MeetingStatus)
                              }
                              className="h-10 w-full rounded-lg border border-[#2B3140] bg-[#111318] px-3 text-sm text-[#EEF0F6]"
                            >
                              <option value="draft">Rascunho</option>
                              <option value="scheduled">Agendada</option>
                              <option value="in_progress">Em andamento</option>
                              <option value="paused">Pausada</option>
                              <option value="completed">Concluída</option>
                            </select>
                          </div>
                          <div>
                            <label className="block text-xs font-medium text-[#9BA3B4] mb-1">
                              Data e hora
                            </label>
                            <input
                              type="datetime-local"
                              value={editScheduledAt}
                              onChange={(e) => setEditScheduledAt(e.target.value)}
                              className="h-10 w-full rounded-lg border border-[#2B3140] bg-[#111318] px-3 text-sm text-[#EEF0F6]"
                            />
                          </div>
                        </div>
                        <div>
                          <label className="block text-xs font-medium text-[#9BA3B4] mb-1">
                            Tópicos da pauta (um por linha)
                          </label>
                          <textarea
                            rows={4}
                            value={editAgendaText}
                            onChange={(e) => setEditAgendaText(e.target.value)}
                            className="w-full rounded-lg border border-[#2B3140] bg-[#111318] px-3 py-2 text-sm text-[#EEF0F6]"
                          />
                        </div>
                        <div className="flex justify-end gap-2">
                          <button
                            type="button"
                            onClick={() => setEditingOverview(false)}
                            className="h-10 rounded-lg border border-[#2B3140] bg-[#1D212B] px-4 text-sm text-[#D1D6E3]"
                          >
                            Cancelar
                          </button>
                          <button
                            type="button"
                            onClick={handleSaveOverview}
                            className="inline-flex h-10 items-center gap-1.5 rounded-lg bg-[#6366F1] px-4 text-sm font-medium text-white hover:bg-[#5457E5]"
                          >
                            <Save className="h-4 w-4" aria-hidden="true" />
                            <span>Salvar alterações</span>
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                )}

                {/* Aba: Transcrição */}
                {detailTab === 'transcript' && (
                  <div className="space-y-5">
                    {bundle.transcriptSegments.length > 0 && (
                      <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-[#262B38] bg-[#111318] px-3.5 py-2.5">
                        <span className="text-xs text-[#9BA3B4]">
                          Exportação da transcrição
                          {!hasReliableSegmentTimestamps(bundle.transcriptSegments) &&
                            ' (SRT/VTT indisponíveis sem timestamps confiáveis)'}
                        </span>
                        <div className="flex flex-wrap items-center gap-2">
                          <button
                            type="button"
                            onClick={() =>
                              downloadTextFile(
                                `${bundle.meeting.title.replace(/\s+/g, '-').toLowerCase()}-transcricao.txt`,
                                exportTranscriptAsTxt(bundle.meeting, bundle.transcriptSegments)
                              )
                            }
                            className="inline-flex h-8 items-center gap-1.5 rounded border border-[#2B3140] bg-[#171A21] px-2.5 text-xs text-[#EEF0F6] hover:bg-[#222735]"
                          >
                            <Download className="h-3.5 w-3.5 text-[#818CF8]" aria-hidden="true" />
                            <span>TXT</span>
                          </button>
                          <button
                            type="button"
                            disabled={!hasReliableSegmentTimestamps(bundle.transcriptSegments)}
                            onClick={() =>
                              downloadTextFile(
                                `${bundle.meeting.title.replace(/\s+/g, '-').toLowerCase()}-transcricao.srt`,
                                exportTranscriptAsSrt(bundle.transcriptSegments)
                              )
                            }
                            className="inline-flex h-8 items-center gap-1.5 rounded border border-[#2B3140] bg-[#171A21] px-2.5 text-xs text-[#EEF0F6] hover:bg-[#222735] disabled:cursor-not-allowed disabled:opacity-40"
                          >
                            <Download className="h-3.5 w-3.5 text-[#818CF8]" aria-hidden="true" />
                            <span>SRT</span>
                          </button>
                          <button
                            type="button"
                            disabled={!hasReliableSegmentTimestamps(bundle.transcriptSegments)}
                            onClick={() =>
                              downloadTextFile(
                                `${bundle.meeting.title.replace(/\s+/g, '-').toLowerCase()}-transcricao.vtt`,
                                exportTranscriptAsVtt(bundle.transcriptSegments),
                                'text/vtt;charset=utf-8'
                              )
                            }
                            className="inline-flex h-8 items-center gap-1.5 rounded border border-[#2B3140] bg-[#171A21] px-2.5 text-xs text-[#EEF0F6] hover:bg-[#222735] disabled:cursor-not-allowed disabled:opacity-40"
                          >
                            <Download className="h-3.5 w-3.5 text-[#818CF8]" aria-hidden="true" />
                            <span>VTT</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setClearTranscriptAlsoMinutes(false);
                              setClearTranscriptAlsoActions(false);
                              setConfirmClearTranscriptOpen(true);
                            }}
                            className="inline-flex h-8 items-center gap-1.5 rounded border border-rose-500/30 bg-rose-950/25 px-2.5 text-xs text-rose-300 hover:bg-rose-950/50"
                          >
                            <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                            <span>Limpar transcrição</span>
                          </button>
                        </div>
                      </div>
                    )}

                    <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-12">
                      <input
                        type="text"
                        value={newSegSpeaker}
                        onChange={(e) => setNewSegSpeaker(e.target.value)}
                        placeholder="Interlocutor"
                        aria-label="Interlocutor"
                        className="h-10 rounded-lg border border-[#2B3140] bg-[#111318] px-3 text-sm text-[#EEF0F6] sm:col-span-4"
                      />
                      <input
                        type="text"
                        value={newSegTime}
                        onChange={(e) => setNewSegTime(e.target.value)}
                        placeholder="MM:SS"
                        aria-label="Tempo no formato MM:SS"
                        className="h-10 rounded-lg border border-[#2B3140] bg-[#111318] px-3 font-mono text-sm text-[#EEF0F6] tabular-nums sm:col-span-2"
                      />
                      <input
                        type="text"
                        value={newSegText}
                        onChange={(e) => setNewSegText(e.target.value)}
                        placeholder="Registrar fala ou trecho transcrito..."
                        aria-label="Conteúdo do segmento"
                        className="h-10 rounded-lg border border-[#2B3140] bg-[#111318] px-3 text-sm text-[#EEF0F6] sm:col-span-4"
                      />
                      <button
                        type="button"
                        onClick={handleAddSegment}
                        disabled={!newSegText.trim()}
                        className="inline-flex h-10 items-center justify-center gap-1.5 rounded-lg bg-[#6366F1] px-3 text-xs font-medium text-white hover:bg-[#5457E5] disabled:opacity-40 sm:col-span-2"
                      >
                        <Plus className="h-4 w-4" aria-hidden="true" />
                        <span>Inserir</span>
                      </button>
                    </div>

                    {bundle.transcriptSegments.length === 0 ? (
                      <p className="rounded-lg border border-[#262B38] bg-[#111318] py-8 text-center text-sm text-[#7E8799]">
                        Nenhum segmento de transcrição registrado para esta reunião.
                      </p>
                    ) : (
                      <div className="divide-y divide-[#262B38] rounded-lg border border-[#262B38] bg-[#111318]">
                        {bundle.transcriptSegments.map((seg) => {
                          const sourceRec = bundle.recordings.find(
                            (r) => r.id === seg.sourceFileId
                          );
                          const hasRetainedAudio = Boolean(
                            seg.sourceFileId && retainedAudioUrls[seg.sourceFileId]
                          );
                          const canSeek =
                            hasRetainedAudio &&
                            seg.timestampsReliable === true &&
                            typeof seg.fileOffsetMs === 'number';

                          return (
                            <div
                              key={seg.id}
                              id={`transcript-seg-${seg.id}`}
                              className={`p-3.5 transition-colors ${
                                highlightedSegmentId === seg.id
                                  ? 'bg-[#6366F1]/14 ring-1 ring-inset ring-[#6366F1]'
                                  : ''
                              }`}
                            >
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <div className="flex flex-wrap items-center gap-2 text-xs tabular-nums text-[#9BA3B4]">
                                  <span className="font-mono text-[#818CF8]">
                                    [{formatDurationClock(seg.timestampSeconds)}]
                                  </span>
                                  {highlightedSegmentId === seg.id && (
                                    <span className="font-medium text-[#C7D2FE]">
                                      · Trecho referenciado
                                    </span>
                                  )}
                                  {typeof seg.fileOffsetMs === 'number' && (
                                    <span>
                                      · Arquivo: {formatMsClock(seg.fileOffsetMs)}
                                    </span>
                                  )}
                                  {sourceRec && (
                                    <span className="truncate max-w-[180px]">
                                      · {sourceRec.fileName}
                                    </span>
                                  )}
                                  {seg.speakerName && (
                                    <span className="font-semibold text-[#EEF0F6]">
                                      {seg.speakerName}
                                    </span>
                                  )}
                                  {seg.hasGap && (
                                    <span className="inline-flex items-center gap-1 text-amber-400">
                                      <AlertTriangle className="h-3 w-3" aria-hidden="true" />
                                      Lacuna
                                    </span>
                                  )}
                                </div>
                                <div className="flex items-center gap-1">
                                  {canSeek && (
                                    <button
                                      type="button"
                                      onClick={() => {
                                        setDetailTab('recordings');
                                        window.setTimeout(() => handleSeekRetainedAudio(seg), 50);
                                      }}
                                      className="inline-flex h-7 items-center gap-1 rounded border border-[#2B3140] bg-[#171A21] px-2 text-[11px] text-[#C7D2FE] hover:bg-[#222735]"
                                    >
                                      <Play className="h-3 w-3" aria-hidden="true" />
                                      <span>Ouvir</span>
                                    </button>
                                  )}
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setEditingSegId(seg.id);
                                      setEditingSegText(seg.text);
                                      setEditingSegSpeaker(seg.speakerName);
                                    }}
                                    aria-label="Editar segmento"
                                    className="p-1 text-[#7E8799] hover:text-[#EEF0F6]"
                                  >
                                    <Edit3 className="h-3.5 w-3.5" />
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => setDeleteSegmentTarget(seg)}
                                    aria-label="Excluir segmento"
                                    className="p-1 text-[#7E8799] hover:text-rose-400"
                                  >
                                    <Trash2 className="h-3.5 w-3.5" />
                                  </button>
                                </div>
                              </div>

                              {editingSegId === seg.id ? (
                                <div className="mt-2 space-y-2">
                                  <input
                                    type="text"
                                    value={editingSegSpeaker}
                                    onChange={(e) => setEditingSegSpeaker(e.target.value)}
                                    placeholder="Falante / nome (opcional)"
                                    className="h-8 w-full rounded-md border border-[#2B3140] bg-[#171A21] px-2.5 text-xs text-[#EEF0F6]"
                                  />
                                  <div className="flex gap-2">
                                    <input
                                      type="text"
                                      value={editingSegText}
                                      onChange={(e) => setEditingSegText(e.target.value)}
                                      className="h-9 flex-1 rounded-md border border-[#2B3140] bg-[#171A21] px-2.5 text-sm text-[#EEF0F6]"
                                    />
                                    <button
                                      type="button"
                                      onClick={() => handleSaveSegmentEdit(seg)}
                                      className="inline-flex h-9 items-center gap-1 rounded-md bg-[#6366F1] px-3 text-xs font-medium text-white"
                                    >
                                      <Check className="h-3.5 w-3.5" />
                                      <span>Salvar</span>
                                    </button>
                                  </div>
                                </div>
                              ) : (
                                <p className="mt-1.5 text-sm leading-relaxed text-[#D1D6E3]">
                                  {seg.text}
                                </p>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                )}

                {/* Aba: Ata */}
                {detailTab === 'minutes' && (
                  <StructuredMinutesTab
                    meeting={bundle.meeting}
                    participants={bundle.participants}
                    transcriptSegments={bundle.transcriptSegments}
                    actionItems={bundle.actionItems}
                    minutes={bundle.minutes}
                    generating={generatingMinutes}
                    onGenerateWithAi={handleGenerateMinutesWithServerAi}
                    onSaveEdits={handleSaveStructuredMinutesEdits}
                    onApproveMinutes={handleApproveMinutes}
                    onRequestDeleteMinutes={() => {
                      setDeleteMinutesAlsoActions(false);
                      setConfirmDeleteMinutesOpen(true);
                    }}
                    onJumpToSegment={handleJumpToSegment}
                    onOpenActionPlanTab={() => setDetailTab('action-plan')}
                  />
                )}

                {/* Aba: Plano de ação da reunião */}
                {detailTab === 'action-plan' && (
                  <div className="space-y-6">
                    {/* Tarefas identificadas na ata aguardando aprovação explícita */}
                    <div className="space-y-3 rounded-xl border border-[#262B38] bg-[#111318] p-4">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div>
                          <h4 className="text-xs font-semibold uppercase tracking-wider text-[#C7D2FE]">
                            Tarefas da Ata Aguardando Aprovação
                          </h4>
                          <p className="text-xs text-[#7E8799]">
                            Nenhuma tarefa é criada automaticamente ao gerar a ata. Revise prazo/responsável e aprove cada item individualmente.
                          </p>
                        </div>
                        <button
                          type="button"
                          onClick={() => onNavigate('action-plan')}
                          className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-[#2B3140] bg-[#171A21] px-3 text-xs text-[#EEF0F6] hover:bg-[#222735]"
                        >
                          <ListChecks className="h-3.5 w-3.5 text-[#818CF8]" />
                          <span>Abrir Plano de ação geral</span>
                        </button>
                      </div>

                      {!bundle.minutes || (bundle.minutes.tasks ?? []).filter((t) => !t.approvedActionItemId).length === 0 ? (
                        <p className="text-xs text-[#7E8799] py-2">
                          {bundle.minutes
                            ? 'Nenhuma tarefa pendente de aprovação na ata desta reunião.'
                            : 'Gere ou cadastre uma ata na aba Ata para identificar tarefas.'}
                        </p>
                      ) : (
                        <div className="divide-y divide-[#262B38] rounded-lg border border-[#262B38] bg-[#171A21]">
                          {(bundle.minutes.tasks ?? [])
                            .filter((t) => !t.approvedActionItemId)
                            .map((task) => {
                              const dateVal =
                                taskDueDateOverrides[task.id] ?? task.dueDateAbsolute ?? '';
                              const refs = task.sourceSegmentIds
                                .map((id) =>
                                  bundle.transcriptSegments.find((s) => s.id === id)
                                )
                                .filter((s): s is TranscriptSegment => Boolean(s));

                              return (
                                <div key={task.id} className="p-3.5 space-y-2.5 text-xs">
                                  <div className="flex flex-wrap items-start justify-between gap-3">
                                    <div className="space-y-1 min-w-0 flex-1">
                                      <p className="text-sm font-medium text-[#EEF0F6]">
                                        {task.title}
                                      </p>
                                      {task.description && (
                                        <p className="text-[#9BA3B4]">{task.description}</p>
                                      )}
                                      <p className="text-[#D1D6E3]">
                                        Responsável: {task.assigneeName || 'a definir'} · Prioridade: {getActionPriorityLabel(task.priority)} · Prazo citado: {task.dueDateRaw || 'a definir'}
                                      </p>
                                      {refs.length > 0 && (
                                        <div className="flex flex-wrap items-center gap-2 pt-0.5">
                                          <span className="text-[#7E8799]">Origem:</span>
                                          {refs.map((seg) => (
                                            <button
                                              key={seg.id}
                                              type="button"
                                              onClick={() => handleJumpToSegment(seg.id)}
                                              className="inline-flex items-center gap-1 font-mono text-[#818CF8] hover:text-[#A5B4FC]"
                                            >
                                              <span>[{formatDurationClock(seg.timestampSeconds)}]</span>
                                              <ExternalLink className="h-2.5 w-2.5" />
                                            </button>
                                          ))}
                                        </div>
                                      )}
                                    </div>

                                    <div className="flex flex-wrap items-end gap-2 shrink-0">
                                      <div>
                                        <label className="block text-[10px] text-[#7E8799] mb-0.5">
                                          Prazo (opcional)
                                        </label>
                                        <input
                                          type="date"
                                          value={dateVal}
                                          onChange={(e) =>
                                            setTaskDueDateOverrides((prev) => ({
                                              ...prev,
                                              [task.id]: e.target.value,
                                            }))
                                          }
                                          className="h-8 rounded border border-[#2B3140] bg-[#111318] px-2 text-xs text-[#EEF0F6] tabular-nums"
                                        />
                                      </div>
                                      <button
                                        type="button"
                                        onClick={() =>
                                          void handleApproveMinutesTaskToActionPlan(task)
                                        }
                                        className="inline-flex h-8 items-center gap-1 rounded bg-[#6366F1] px-3 text-xs font-medium text-white hover:bg-[#5457E5]"
                                      >
                                        <Check className="h-3.5 w-3.5" />
                                        <span>Aprovar e criar</span>
                                      </button>
                                    </div>
                                  </div>
                                </div>
                              );
                            })}
                        </div>
                      )}
                    </div>

                    {/* Itens de ação persistidos desta reunião */}
                    <div className="space-y-3">
                      <h4 className="text-xs font-semibold uppercase tracking-wider text-[#9BA3B4]">
                        Itens Salvos no Plano de Ação ({bundle.actionItems.length})
                      </h4>
                      {bundle.actionItems.length === 0 ? (
                        <p className="rounded-lg border border-[#262B38] bg-[#111318] py-8 text-center text-sm text-[#7E8799]">
                          Nenhum item de ação salvo para esta reunião.
                        </p>
                      ) : (
                        <div className="divide-y divide-[#262B38] rounded-lg border border-[#262B38] bg-[#111318]">
                          {bundle.actionItems.map((act) => (
                            <div
                              key={act.id}
                              className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 text-sm"
                            >
                              <div className="min-w-0 flex-1 space-y-0.5">
                                <p
                                  className={`font-medium ${
                                    act.status === 'completed'
                                      ? 'line-through text-[#7E8799]'
                                      : 'text-[#EEF0F6]'
                                  }`}
                                >
                                  {act.title}
                                </p>
                                <p className="text-xs text-[#9BA3B4] tabular-nums">
                                  {act.assigneeName} · Prazo: {formatDateBr(act.dueDate)} · Prioridade: {getActionPriorityLabel(act.priority)}
                                </p>
                              </div>
                              <div className="flex items-center gap-2 shrink-0">
                                <button
                                  type="button"
                                  onClick={() => void handleToggleMeetingActionStatus(act)}
                                  className={`inline-flex h-8 items-center gap-1 rounded border px-2.5 text-xs ${
                                    act.status === 'completed'
                                      ? 'border-emerald-500/30 bg-emerald-950/30 text-emerald-300'
                                      : 'border-[#2B3140] bg-[#171A21] text-[#D1D6E3] hover:text-white'
                                  }`}
                                >
                                  <CheckCircle2 className="h-3.5 w-3.5" />
                                  <span>{getActionStatusLabel(act.status)}</span>
                                </button>
                                <button
                                  type="button"
                                  aria-label={`Excluir ${act.title}`}
                                  onClick={() => setDeleteActionTarget(act)}
                                  className="p-1 text-[#7E8799] hover:text-rose-400"
                                >
                                  <Trash2 className="h-4 w-4" />
                                </button>
                              </div>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>
                )}

                {/* Aba: Participantes */}
                {detailTab === 'participants' && (
                  <div className="space-y-4">
                    <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
                      <input
                        type="text"
                        value={partName}
                        onChange={(e) => setPartName(e.target.value)}
                        placeholder="Nome *"
                        className="h-10 rounded-lg border border-[#2B3140] bg-[#111318] px-3 text-sm text-[#EEF0F6]"
                      />
                      <input
                        type="email"
                        value={partEmail}
                        onChange={(e) => setPartEmail(e.target.value)}
                        placeholder="E-mail"
                        className="h-10 rounded-lg border border-[#2B3140] bg-[#111318] px-3 text-sm text-[#EEF0F6]"
                      />
                      <div className="flex gap-2">
                        <input
                          type="text"
                          value={partRole}
                          onChange={(e) => setPartRole(e.target.value)}
                          placeholder="Cargo"
                          className="h-10 min-w-0 flex-1 rounded-lg border border-[#2B3140] bg-[#111318] px-3 text-sm text-[#EEF0F6]"
                        />
                        <button
                          type="button"
                          onClick={handleAddParticipant}
                          disabled={!partName.trim()}
                          aria-label="Adicionar participante"
                          className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-[#6366F1] text-white hover:bg-[#5457E5] disabled:opacity-40"
                        >
                          <UserPlus className="h-4 w-4" />
                        </button>
                      </div>
                    </div>

                    {bundle.participants.length === 0 ? (
                      <p className="rounded-lg border border-[#262B38] bg-[#111318] py-8 text-center text-sm text-[#7E8799]">
                        Nenhum participante vinculado.
                      </p>
                    ) : (
                      <div className="divide-y divide-[#262B38] rounded-lg border border-[#262B38] bg-[#111318]">
                        {bundle.participants.map((p) => (
                          <div
                            key={p.id}
                            className="flex items-center justify-between gap-3 px-4 py-3 text-sm"
                          >
                            <div className="min-w-0">
                              <p className="font-medium text-[#EEF0F6] truncate">
                                {p.name}
                              </p>
                              <p className="text-xs text-[#9BA3B4] truncate">
                                {[p.role, p.email].filter(Boolean).join(' · ') ||
                                  'Sem função/e-mail informado'}
                              </p>
                            </div>
                            <button
                              type="button"
                              onClick={() => handleRemoveParticipant(p.id)}
                              aria-label={`Remover ${p.name}`}
                              className="p-1 text-[#7E8799] hover:text-rose-400"
                            >
                              <Trash2 className="h-4 w-4" />
                            </button>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}

                {/* Aba: Gravações */}
                {detailTab === 'recordings' && (
                  <div className="space-y-4">
                    {bundle.recordings.length === 0 ? (
                      <div className="rounded-lg border border-[#262B38] bg-[#111318] py-8 text-center text-sm text-[#7E8799]">
                        <FileAudio className="mx-auto mb-2 h-5 w-5 text-[#7E8799]" />
                        Nenhum metadado de arquivo de gravação vinculado a esta reunião.
                      </div>
                    ) : (
                      <div className="divide-y divide-[#262B38] rounded-lg border border-[#262B38] bg-[#111318]">
                        {bundle.recordings.map((rec, idx) => {
                          const localAudioUrl = retainedAudioUrls[rec.id];
                          return (
                            <div key={rec.id} className="px-4 py-3.5 text-sm space-y-2.5">
                              <div className="flex items-start justify-between gap-3">
                                <div className="min-w-0">
                                  <div className="flex flex-wrap items-center gap-2">
                                    <span className="font-mono text-xs text-[#818CF8]">
                                      #{String((rec.orderIndex ?? idx) + 1).padStart(2, '0')}
                                    </span>
                                    <p className="font-medium text-[#EEF0F6] truncate">
                                      {rec.fileName}
                                    </p>
                                    <span
                                      className={`text-xs font-medium ${getRecordingStatusTextClass(
                                        rec.processingStatus
                                      )}`}
                                    >
                                      · {getRecordingStatusLabel(rec.processingStatus)}
                                    </span>
                                  </div>
                                  <p className="mt-0.5 text-xs text-[#9BA3B4] tabular-nums">
                                    {rec.mimeType} · {formatBytes(rec.sizeBytes)}
                                    {rec.durationSeconds !== null
                                      ? ` · ${formatDurationClock(rec.durationSeconds)}`
                                      : ''}
                                    {typeof rec.chunksTotal === 'number' && rec.chunksTotal > 0
                                      ? ` · Blocos: ${rec.chunksCompleted ?? 0}/${rec.chunksTotal}`
                                      : ''}
                                    {rec.retainedLocally
                                      ? ' · Cópia local retida mediante autorização'
                                      : ' · Áudio bruto não retido'}
                                  </p>
                                  {rec.errorMessage && (
                                    <p className="mt-1 text-xs text-rose-300">
                                      {rec.errorMessage}
                                    </p>
                                  )}
                                </div>
                                <div className="flex items-center gap-2 shrink-0">
                                  {localAudioUrl && (
                                    <button
                                      type="button"
                                      onClick={() =>
                                        setDeleteRecordingTarget({
                                          id: rec.id,
                                          fileName: rec.fileName,
                                          mode: 'blob_only',
                                        })
                                      }
                                      className="h-8 rounded border border-[#2B3140] bg-[#171A21] px-2.5 text-xs text-[#D1D6E3] hover:text-rose-300"
                                    >
                                      Apagar áudio retido
                                    </button>
                                  )}
                                  <button
                                    type="button"
                                    onClick={() =>
                                      setDeleteRecordingTarget({
                                        id: rec.id,
                                        fileName: rec.fileName,
                                        mode: 'metadata_and_blob',
                                      })
                                    }
                                    aria-label={`Remover ${rec.fileName}`}
                                    className="p-1 text-[#7E8799] hover:text-rose-400"
                                  >
                                    <Trash2 className="h-4 w-4" />
                                  </button>
                                </div>
                              </div>

                              {localAudioUrl && (
                                <audio
                                  ref={(el) => {
                                    historyAudioRefs.current[rec.id] = el;
                                  }}
                                  controls
                                  preload="metadata"
                                  src={localAudioUrl}
                                  className="h-8 w-full"
                                />
                              )}
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}
          </section>
        </div>
      )}

      {/* Confirmação: excluir reunião inteira */}
      <ConfirmDialog
        open={confirmDeleteOpen}
        title="Excluir reunião completa"
        description="Esta ação removerá permanentemente a reunião selecionada e todos os registros vinculados: participantes, transcrição, índices vetoriais, ata, gravações/áudios retidos, tarefas do plano de ação e eventos da agenda."
        confirmLabel="Excluir reunião"
        disabled={deletingBusy}
        onConfirm={() => void handleDeleteMeetingConfirmed()}
        onCancel={() => setConfirmDeleteOpen(false)}
      />

      {/* Confirmação: excluir segmento individual */}
      <ConfirmDialog
        open={Boolean(deleteSegmentTarget)}
        title="Excluir segmento da transcrição"
        description="O trecho selecionado e seu índice de busca semântica serão removidos permanentemente."
        confirmLabel="Excluir segmento"
        disabled={deletingBusy}
        onConfirm={() => void handleDeleteSegmentConfirmed()}
        onCancel={() => setDeleteSegmentTarget(null)}
      >
        {deleteSegmentTarget && (
          <div className="rounded-lg border border-[#262B38] bg-[#111318] p-3 text-xs text-[#D1D6E3]">
            <p className="font-mono text-[#818CF8]">
              [{formatDurationClock(deleteSegmentTarget.timestampSeconds)}]
              {deleteSegmentTarget.speakerName ? ` ${deleteSegmentTarget.speakerName}` : ''}
            </p>
            <p className="mt-1 line-clamp-3 text-[#9BA3B4]">{deleteSegmentTarget.text}</p>
            <p className="mt-2 border-t border-[#262B38] pt-2 text-[11px] text-emerald-300">
              Regra de preservação: a ata já gerada e as tarefas cadastradas no Plano de ação não serão alteradas.
            </p>
          </div>
        )}
      </ConfirmDialog>

      {/* Confirmação: limpar toda a transcrição */}
      <ConfirmDialog
        open={confirmClearTranscriptOpen}
        title="Excluir toda a transcrição da reunião"
        description={`Serão removidos ${bundle?.transcriptSegments.length ?? 0} segmento(s) de transcrição e seus índices vetoriais no IndexedDB.`}
        confirmLabel="Limpar transcrição"
        disabled={deletingBusy}
        onConfirm={() => void handleClearTranscriptConfirmed()}
        onCancel={() => setConfirmClearTranscriptOpen(false)}
      >
        {bundle && (
          <div className="space-y-3 text-xs">
            <div className="rounded-lg border border-emerald-500/30 bg-emerald-950/20 p-3 text-emerald-200">
              <strong>Regra para tarefas já cadastradas:</strong>{' '}
              {bundle.actionItems.length > 0
                ? `As ${bundle.actionItems.length} tarefa(s) já cadastrada(s) no Plano de ação são preservadas por padrão mesmo após excluir a transcrição.`
                : 'Nenhuma tarefa cadastrada vinculada a esta reunião.'}
            </div>

            {bundle.minutes && (
              <label className="flex items-start gap-2 rounded-lg border border-[#262B38] bg-[#111318] p-2.5 text-[#D1D6E3] cursor-pointer">
                <input
                  type="checkbox"
                  checked={clearTranscriptAlsoMinutes}
                  onChange={(e) => setClearTranscriptAlsoMinutes(e.target.checked)}
                  className="mt-0.5 rounded border-[#2B3140] bg-[#171A21]"
                />
                <span>
                  Excluir também a ata derivada desta transcrição (estado atual:{' '}
                  {bundle.minutes.approvalStatus === 'aprovada' ? 'Aprovada' : 'Minuta'})
                </span>
              </label>
            )}

            {bundle.actionItems.length > 0 && (
              <label className="flex items-start gap-2 rounded-lg border border-rose-500/30 bg-rose-950/15 p-2.5 text-rose-200 cursor-pointer">
                <input
                  type="checkbox"
                  checked={clearTranscriptAlsoActions}
                  onChange={(e) => setClearTranscriptAlsoActions(e.target.checked)}
                  className="mt-0.5 rounded border-[#2B3140] bg-[#171A21]"
                />
                <span>
                  Excluir também as {bundle.actionItems.length} tarefa(s) já cadastrada(s) no Plano de ação
                </span>
              </label>
            )}
          </div>
        )}
      </ConfirmDialog>

      {/* Confirmação: excluir ata da reunião */}
      <ConfirmDialog
        open={confirmDeleteMinutesOpen}
        title="Excluir ata da reunião"
        description={
          bundle?.minutes?.approvalStatus === 'aprovada'
            ? 'Esta ata está marcada como Aprovada. A exclusão removerá permanentemente o documento da ata desta reunião.'
            : 'Esta minuta da ata será removida permanentemente. A transcrição original permanecerá intacta.'
        }
        confirmLabel="Excluir ata"
        disabled={deletingBusy}
        onConfirm={() => void handleDeleteMinutesConfirmed()}
        onCancel={() => setConfirmDeleteMinutesOpen(false)}
      >
        {bundle && (
          <div className="space-y-3 text-xs">
            <div className="rounded-lg border border-emerald-500/30 bg-emerald-950/20 p-3 text-emerald-200">
              <strong>Regra para tarefas já cadastradas:</strong>{' '}
              {bundle.actionItems.length > 0
                ? `As ${bundle.actionItems.length} tarefa(s) já aprovada(s) no Plano de ação serão preservadas por padrão como itens independentes (desvinculando apenas o identificador da minuta removida).`
                : 'Não há tarefas cadastradas vinculadas a esta reunião.'}
            </div>

            {bundle.actionItems.length > 0 && (
              <label className="flex items-start gap-2 rounded-lg border border-rose-500/30 bg-rose-950/15 p-2.5 text-rose-200 cursor-pointer">
                <input
                  type="checkbox"
                  checked={deleteMinutesAlsoActions}
                  onChange={(e) => setDeleteMinutesAlsoActions(e.target.checked)}
                  className="mt-0.5 rounded border-[#2B3140] bg-[#171A21]"
                />
                <span>
                  Excluir também as {bundle.actionItems.length} tarefa(s) já cadastrada(s) no Plano de ação
                </span>
              </label>
            )}
          </div>
        )}
      </ConfirmDialog>

      {/* Confirmação: limpar dados derivados */}
      <ConfirmDialog
        open={confirmClearDerivedOpen}
        title="Limpar dados derivados da reunião"
        description="Selecione quais artefatos derivados deseja remover localmente. A transcrição original e os metadados da reunião são mantidos."
        confirmLabel="Limpar selecionados"
        disabled={
          deletingBusy ||
          (!derivedRemoveMinutes &&
            !derivedRemoveEmbeddings &&
            !derivedRemoveRetainedAudio &&
            !derivedRemoveActions)
        }
        onConfirm={() => void handleClearDerivedConfirmed()}
        onCancel={() => setConfirmClearDerivedOpen(false)}
      >
        {bundle && (
          <div className="space-y-2.5 text-xs">
            <label className="flex items-start gap-2 rounded-lg border border-[#262B38] bg-[#111318] p-2.5 text-[#D1D6E3] cursor-pointer">
              <input
                type="checkbox"
                checked={derivedRemoveMinutes}
                disabled={!bundle.minutes}
                onChange={(e) => setDerivedRemoveMinutes(e.target.checked)}
                className="mt-0.5"
              />
              <span className={!bundle.minutes ? 'opacity-50' : ''}>
                Ata gerada / editada ({bundle.minutes ? '1 registro' : 'nenhuma'})
              </span>
            </label>

            <label className="flex items-start gap-2 rounded-lg border border-[#262B38] bg-[#111318] p-2.5 text-[#D1D6E3] cursor-pointer">
              <input
                type="checkbox"
                checked={derivedRemoveEmbeddings}
                onChange={(e) => setDerivedRemoveEmbeddings(e.target.checked)}
                className="mt-0.5"
              />
              <span>
                Índices vetoriais / embeddings da busca semântica no chat
              </span>
            </label>

            <label className="flex items-start gap-2 rounded-lg border border-[#262B38] bg-[#111318] p-2.5 text-[#D1D6E3] cursor-pointer">
              <input
                type="checkbox"
                checked={derivedRemoveRetainedAudio}
                disabled={!bundle.recordings.some((r) => r.retainedLocally)}
                onChange={(e) => setDerivedRemoveRetainedAudio(e.target.checked)}
                className="mt-0.5"
              />
              <span
                className={
                  !bundle.recordings.some((r) => r.retainedLocally) ? 'opacity-50' : ''
                }
              >
                Cópias locais de áudio retido (
                {bundle.recordings.filter((r) => r.retainedLocally).length} arquivo(s))
              </span>
            </label>

            <div className="rounded-lg border border-emerald-500/30 bg-emerald-950/20 p-3 text-emerald-200">
              <strong>Regra para tarefas já cadastradas:</strong>{' '}
              {bundle.actionItems.length > 0
                ? `Tarefas já cadastradas (${bundle.actionItems.length}) NÃO são excluídas automaticamente ao limpar dados derivados.`
                : 'Nenhuma tarefa cadastrada nesta reunião.'}
            </div>

            {bundle.actionItems.length > 0 && (
              <label className="flex items-start gap-2 rounded-lg border border-rose-500/30 bg-rose-950/15 p-2.5 text-rose-200 cursor-pointer">
                <input
                  type="checkbox"
                  checked={derivedRemoveActions}
                  onChange={(e) => setDerivedRemoveActions(e.target.checked)}
                  className="mt-0.5"
                />
                <span>
                  Excluir também as {bundle.actionItems.length} tarefa(s) já cadastrada(s) no Plano de ação
                </span>
              </label>
            )}
          </div>
        )}
      </ConfirmDialog>

      {/* Confirmação: excluir tarefa individual */}
      <ConfirmDialog
        open={Boolean(deleteActionTarget)}
        title="Excluir tarefa do Plano de ação"
        description={
          deleteActionTarget
            ? `Confirma a exclusão da tarefa "${deleteActionTarget.title}"? Caso ela tenha vindo da ata, voltará ao estado pendente de revisão na minuta.`
            : ''
        }
        confirmLabel="Excluir tarefa"
        disabled={deletingBusy}
        onConfirm={() => void handleDeleteActionConfirmed()}
        onCancel={() => setDeleteActionTarget(null)}
      />

      {/* Confirmação: excluir gravação ou áudio retido */}
      <ConfirmDialog
        open={Boolean(deleteRecordingTarget)}
        title={
          deleteRecordingTarget?.mode === 'blob_only'
            ? 'Apagar cópia local de áudio retido'
            : 'Remover arquivo de gravação'
        }
        description={
          deleteRecordingTarget?.mode === 'blob_only'
            ? `A cópia de áudio "${deleteRecordingTarget.fileName}" será removida do IndexedDB. Os segmentos já transcritos, a ata e as tarefas cadastradas permanecem preservados.`
            : `O registro de gravação "${deleteRecordingTarget?.fileName ?? ''}" e eventual áudio retido serão removidos. A transcrição já salva e as tarefas cadastradas permanecem preservadas.`
        }
        confirmLabel="Confirmar exclusão"
        disabled={deletingBusy}
        onConfirm={() => void handleDeleteRecordingConfirmed()}
        onCancel={() => setDeleteRecordingTarget(null)}
      />
    </div>
  );
}
