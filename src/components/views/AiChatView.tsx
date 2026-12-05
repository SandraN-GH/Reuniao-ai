import { Fragment, useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  CalendarPlus,
  Check,
  CheckCircle2,
  CheckSquare,
  Database,
  ExternalLink,
  Filter,
  Loader2,
  MessageSquareText,
  Send,
  ShieldCheck,
  Sparkles,
  Trash2,
  Wrench,
  X,
} from 'lucide-react';
import type {
  ActionPriority,
  AppSection,
  ChatCitation,
  ChatMessage,
  Meeting,
  MeetingBundle,
  MeetingModality,
  MeetingStatus,
  ProposedCalendarAppointment,
  ProposedTaskCreation,
  RagRetrievalMode,
  ServerHealthStatus,
} from '../../models';
import { aiService, type AuthorizedWorkspacePayload } from '../../services/aiService';
import { meetingService } from '../../services/meetingService';
import { ragService, type RagScopeFilters } from '../../services/ragService';
import {
  formatDateTimeBr,
  formatDurationClock,
  getModalityLabel,
  toLocalDateTimeInputValue,
} from '../../utils/formatters';
import { ErrorBanner } from '../common/ErrorBanner';

interface AiChatViewProps {
  initialMeetingId: string | null;
  onClearInitialMeetingId: () => void;
  onNavigate: (section: AppSection) => void;
  onOpenMeetingSegment: (meetingId: string, segmentId?: string) => void;
}

interface EditableTaskProposalState {
  meetingId: string;
  title: string;
  description: string;
  assigneeName: string;
  dueDate: string;
  priority: ActionPriority;
}

interface EditableAppointmentProposalState {
  meetingId: string;
  title: string;
  description: string;
  startLocal: string;
  endLocal: string;
  modality: MeetingModality;
  locationOrLink: string;
  assigneeName: string;
}

type ProposalResolutionStatus =
  | { state: 'confirmed'; duplicatePrevented: boolean }
  | { state: 'discarded' };

const SUGGESTED_QUESTIONS = [
  'Liste as reuniões registradas no escopo e resuma os principais assuntos tratados.',
  'Consulte a ata mais recente e informe decisões aprovadas e pontos pendentes com referência aos trechos.',
  'Liste minhas tarefas pendentes no Plano de ação e os próximos compromissos da Agenda.',
  'Com base nas reuniões deste escopo, proponha a criação de uma tarefa pendente para eu revisar.',
];

function renderReplyWithInlineCitations(
  content: string,
  citations: ChatCitation[] | undefined,
  onOpenMeetingSegment: (meetingId: string, segmentId?: string) => void
) {
  if (!citations || citations.length === 0) {
    return <p className="whitespace-pre-wrap">{content}</p>;
  }

  const citMap = new Map<string, ChatCitation>(
    citations.map((c) => [c.segmentId, c])
  );
  const regex = /\[SEG_ID:\s*([a-zA-Z0-9_-]+)\]/g;
  const parts: Array<{ type: 'text'; value: string } | { type: 'cit'; segId: string }> = [];
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = regex.exec(content)) !== null) {
    if (match.index > lastIndex) {
      parts.push({ type: 'text', value: content.slice(lastIndex, match.index) });
    }
    parts.push({ type: 'cit', segId: match[1] });
    lastIndex = match.index + match[0].length;
  }

  if (lastIndex < content.length) {
    parts.push({ type: 'text', value: content.slice(lastIndex) });
  }

  return (
    <div className="whitespace-pre-wrap">
      {parts.map((part, idx) => {
        if (part.type === 'text') {
          return <Fragment key={idx}>{part.value}</Fragment>;
        }
        const cit = citMap.get(part.segId);
        if (!cit) {
          return <Fragment key={idx}>[SEG_ID: {part.segId}]</Fragment>;
        }
        return (
          <button
            key={`${part.segId}_${idx}`}
            type="button"
            onClick={() => onOpenMeetingSegment(cit.meetingId, cit.segmentId)}
            title={`Abrir trecho em "${cit.meetingTitle}" (${formatDurationClock(cit.timestampSeconds)})`}
            className="mx-0.5 inline-flex items-center gap-1 rounded border border-[#6366F1]/45 bg-[#6366F1]/18 px-1.5 py-0.5 font-mono text-[11px] text-[#C7D2FE] hover:bg-[#6366F1]/30 align-baseline"
          >
            <span>
              {formatDurationClock(cit.timestampSeconds)} · {cit.meetingTitle}
            </span>
            <ExternalLink className="h-2.5 w-2.5 shrink-0" aria-hidden="true" />
          </button>
        );
      })}
    </div>
  );
}

export function AiChatView({
  initialMeetingId,
  onClearInitialMeetingId,
  onNavigate,
  onOpenMeetingSegment,
}: AiChatViewProps) {
  const [meetings, setMeetings] = useState<Meeting[]>([]);
  const [scopeMeetingId, setScopeMeetingId] = useState<string>(
    initialMeetingId || 'all'
  );
  const [scopeModality, setScopeModality] = useState<'all' | MeetingModality>('all');
  const [scopeStatus, setScopeStatus] = useState<'all' | MeetingStatus>('all');
  const [scopeFromDate, setScopeFromDate] = useState('');
  const [scopeToDate, setScopeToDate] = useState('');
  const [scopeSpeaker, setScopeSpeaker] = useState('');
  const [ragMode, setRagMode] = useState<RagRetrievalMode>('lexical');

  const [selectedBundle, setSelectedBundle] = useState<MeetingBundle | null>(null);
  const [workspaceSnapshot, setWorkspaceSnapshot] =
    useState<AuthorizedWorkspacePayload | null>(null);
  const [embeddingCoverage, setEmbeddingCoverage] = useState<{
    indexed: number;
    total: number;
  }>({ indexed: 0, total: 0 });
  const [indexingEmbeddings, setIndexingEmbeddings] = useState(false);

  const [modelId, setModelId] = useState('gemini-4-hydrogen');
  const [health, setHealth] = useState<ServerHealthStatus | null>(null);
  const [healthError, setHealthError] = useState<string | null>(null);

  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [input, setInput] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  const [taskDrafts, setTaskDrafts] = useState<
    Record<string, EditableTaskProposalState>
  >({});
  const [appointmentDrafts, setAppointmentDrafts] = useState<
    Record<string, EditableAppointmentProposalState>
  >({});
  const [proposalResolution, setProposalResolution] = useState<
    Record<string, ProposalResolutionStatus>
  >({});
  const [proposalErrors, setProposalErrors] = useState<Record<string, string>>({});

  const scopeFilters = useMemo<RagScopeFilters>(
    () => ({
      meetingId: scopeMeetingId || 'all',
      modality: scopeModality,
      status: scopeStatus,
      fromDate: scopeFromDate,
      toDate: scopeToDate,
      speakerOrParticipant: scopeSpeaker,
    }),
    [
      scopeMeetingId,
      scopeModality,
      scopeStatus,
      scopeFromDate,
      scopeToDate,
      scopeSpeaker,
    ]
  );

  const refreshScopeState = useCallback(async () => {
    const [allMeetings, coverage, prep] = await Promise.all([
      meetingService.listMeetings(),
      ragService.getEmbeddingCoverage(scopeFilters),
      ragService.retrieveRelevantContext({
        query: '',
        scope: scopeFilters,
        mode: 'lexical',
        maxPassages: 6,
      }),
    ]);

    setMeetings(allMeetings);
    setEmbeddingCoverage(coverage);
    setWorkspaceSnapshot(prep.authorizedWorkspace);
    setSelectedBundle(prep.focusedBundle);
    return allMeetings;
  }, [scopeFilters]);

  const loadInitial = useCallback(async () => {
    try {
      const [allMeetings, settings] = await Promise.all([
        meetingService.listMeetings(),
        meetingService.getProviderSettings(),
      ]);
      setMeetings(allMeetings);
      setModelId(settings.modelId);
      setScopeMeetingId((prev) => {
        if (initialMeetingId && allMeetings.some((m) => m.id === initialMeetingId)) {
          return initialMeetingId;
        }
        if (prev === 'all' || allMeetings.some((m) => m.id === prev)) {
          return prev;
        }
        return 'all';
      });
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Erro ao carregar reuniões locais.'
      );
    }

    try {
      const status = await aiService.checkServerHealth();
      setHealth(status);
      setHealthError(null);
    } catch (err) {
      setHealthError(
        err instanceof Error
          ? err.message
          : 'Não foi possível verificar o runtime do servidor.'
      );
    }
  }, [initialMeetingId]);

  useEffect(() => {
    void loadInitial();
  }, [loadInitial]);

  useEffect(() => {
    if (initialMeetingId) {
      setScopeMeetingId(initialMeetingId);
      onClearInitialMeetingId();
    }
  }, [initialMeetingId, onClearInitialMeetingId]);

  useEffect(() => {
    void refreshScopeState().catch((err) => {
      setError(
        err instanceof Error ? err.message : 'Erro ao atualizar escopo de consulta.'
      );
    });
  }, [refreshScopeState]);

  const handleIndexEmbeddings = async () => {
    if (indexingEmbeddings) return;
    setError(null);
    setFeedback(null);
    setIndexingEmbeddings(true);
    try {
      const res = await ragService.indexEmbeddingsForScope(scopeFilters);
      await refreshScopeState();
      setRagMode('hybrid');
      setFeedback(
        res.newlyIndexed > 0
          ? `${res.newlyIndexed} trecho(s) vetorizado(s) com ${res.model}. Cobertura no escopo: ${res.indexedTotal}/${res.totalSegments}.`
          : `Todos os ${res.indexedTotal} trecho(s) do escopo já possuem embeddings atualizados (${res.model}).`
      );
    } catch (err) {
      setError(
        err instanceof Error
          ? `${err.message} A busca lexical continua disponível.`
          : 'Não foi possível gerar embeddings no servidor; utilize a busca lexical.'
      );
    } finally {
      setIndexingEmbeddings(false);
    }
  };

  const registerProposalDrafts = (
    tasks: ProposedTaskCreation[] | undefined,
    appointments: ProposedCalendarAppointment[] | undefined
  ) => {
    const fallbackMeeting =
      scopeMeetingId !== 'all' ? scopeMeetingId : (meetings[0]?.id ?? '');

    if (tasks && tasks.length > 0) {
      setTaskDrafts((prev) => {
        const next = { ...prev };
        for (const t of tasks) {
          next[t.proposalId] = {
            meetingId: t.meetingId || fallbackMeeting,
            title: t.title,
            description: t.description,
            assigneeName: t.assigneeName ?? '',
            dueDate: t.dueDate ?? '',
            priority: t.priority,
          };
        }
        return next;
      });
    }

    if (appointments && appointments.length > 0) {
      setAppointmentDrafts((prev) => {
        const next = { ...prev };
        for (const a of appointments) {
          const startDate = a.startAt ? new Date(a.startAt) : null;
          const endDate = a.endAt ? new Date(a.endAt) : null;
          next[a.proposalId] = {
            meetingId: a.meetingId ?? (scopeMeetingId !== 'all' ? scopeMeetingId : ''),
            title: a.title,
            description: a.description,
            startLocal:
              startDate && !Number.isNaN(startDate.getTime())
                ? toLocalDateTimeInputValue(startDate)
                : '',
            endLocal:
              endDate && !Number.isNaN(endDate.getTime())
                ? toLocalDateTimeInputValue(endDate)
                : '',
            modality: a.modality,
            locationOrLink: a.locationOrLink,
            assigneeName: a.assigneeName ?? '',
          };
        }
        return next;
      });
    }
  };

  const sendMessage = async (textOverride?: string) => {
    const content = (textOverride ?? input).trim();
    if (!content || sending) return;

    setError(null);
    setFeedback(null);
    const userMsg: ChatMessage = {
      id: `msg_${Date.now()}_u`,
      role: 'user',
      content,
      createdAt: new Date().toISOString(),
    };

    const nextHistory = [...messages, userMsg];
    setMessages(nextHistory);
    if (!textOverride) {
      setInput('');
    }
    setSending(true);

    try {
      const ragPrep = await ragService.retrieveRelevantContext({
        query: content,
        scope: scopeFilters,
        mode: ragMode,
        maxPassages: 12,
      });

      setWorkspaceSnapshot(ragPrep.authorizedWorkspace);
      setSelectedBundle(ragPrep.focusedBundle);
      setEmbeddingCoverage({
        indexed: ragPrep.indexedSegmentsInScope,
        total: ragPrep.totalSegmentsInScope,
      });

      const response = await aiService.sendChatMessage({
        messages: nextHistory.map((m) => ({ role: m.role, content: m.content })),
        meetingBundle: ragPrep.focusedBundle,
        authorizedWorkspace: ragPrep.authorizedWorkspace,
        retrievedPassages: ragPrep.retrievedPassages,
        modelId,
      });

      registerProposalDrafts(response.proposedTasks, response.proposedAppointments);

      const assistantMsg: ChatMessage = {
        id: `msg_${Date.now()}_a`,
        role: 'assistant',
        content: response.reply,
        createdAt: new Date().toISOString(),
        model: response.model,
        executedTools: response.executedTools,
        citations: response.citations,
        retrievalInfo: {
          mode: ragMode,
          searchedMeetings: ragPrep.scopedMeetings.length,
          retrievedPassages: ragPrep.retrievedPassages.length,
          usedVectorSearch: ragPrep.usedVectorSearch,
          fallbackNote: ragPrep.fallbackNote,
        },
        proposedTasks: response.proposedTasks,
        proposedAppointments: response.proposedAppointments,
      };
      setMessages((prev) => [...prev, assistantMsg]);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Erro ao consultar o assistente no servidor.'
      );
    } finally {
      setSending(false);
    }
  };

  const handleConfirmTaskProposal = async (proposal: ProposedTaskCreation) => {
    const draft = taskDrafts[proposal.proposalId];
    if (!draft) return;

    setProposalErrors((prev) => {
      const next = { ...prev };
      delete next[proposal.proposalId];
      return next;
    });

    const cleanTitle = draft.title.trim();
    if (!cleanTitle) {
      setProposalErrors((prev) => ({
        ...prev,
        [proposal.proposalId]: 'Informe o título da tarefa antes de confirmar.',
      }));
      return;
    }

    if (!draft.meetingId) {
      setProposalErrors((prev) => ({
        ...prev,
        [proposal.proposalId]: 'Selecione a reunião vinculada para confirmar a tarefa.',
      }));
      return;
    }

    const cleanDate = draft.dueDate.trim();
    if (cleanDate && !/^\d{4}-\d{2}-\d{2}$/.test(cleanDate)) {
      setProposalErrors((prev) => ({
        ...prev,
        [proposal.proposalId]:
          'Informe uma data de prazo válida (AAAA-MM-DD) ou deixe em branco.',
      }));
      return;
    }

    try {
      const cleanAssignee = draft.assigneeName.trim();
      const matchedParticipant = workspaceSnapshot?.participants.find(
        (p) =>
          p.meetingId === draft.meetingId &&
          cleanAssignee &&
          p.name.toLowerCase() === cleanAssignee.toLowerCase()
      );

      const result = await meetingService.saveActionItemIdempotent({
        meetingId: draft.meetingId,
        sourceActionId: proposal.sourceActionId,
        assigneeParticipantId: matchedParticipant?.id ?? null,
        assigneeName: matchedParticipant?.name || cleanAssignee || 'a definir',
        title: cleanTitle,
        description: draft.description.trim() || cleanTitle,
        dueDate: cleanDate || null,
        dueDateRaw: proposal.dueDateRaw,
        evidenceSegmentIds: proposal.sourceSegmentIds,
        priority: draft.priority,
        status: 'pending',
      });

      setProposalResolution((prev) => ({
        ...prev,
        [proposal.proposalId]: {
          state: 'confirmed',
          duplicatePrevented: result.duplicatePrevented,
        },
      }));

      await refreshScopeState();
      setFeedback(
        result.duplicatePrevented
          ? `Tarefa "${cleanTitle}" já existia para esta ação e reunião; duplicação evitada por idempotência.`
          : `Tarefa "${cleanTitle}" confirmada e salva no Plano de ação.`
      );
    } catch (err) {
      setProposalErrors((prev) => ({
        ...prev,
        [proposal.proposalId]:
          err instanceof Error ? err.message : 'Erro ao confirmar tarefa proposta.',
      }));
    }
  };

  const handleConfirmAppointmentProposal = async (
    proposal: ProposedCalendarAppointment
  ) => {
    const draft = appointmentDrafts[proposal.proposalId];
    if (!draft) return;

    setProposalErrors((prev) => {
      const next = { ...prev };
      delete next[proposal.proposalId];
      return next;
    });

    const cleanTitle = draft.title.trim();
    if (!cleanTitle) {
      setProposalErrors((prev) => ({
        ...prev,
        [proposal.proposalId]: 'Informe o título do compromisso antes de confirmar.',
      }));
      return;
    }

    let startIso: string | null = null;
    let endIso: string | null = null;

    if (draft.startLocal.trim()) {
      const parsedStart = new Date(draft.startLocal);
      if (Number.isNaN(parsedStart.getTime())) {
        setProposalErrors((prev) => ({
          ...prev,
          [proposal.proposalId]: 'Data e hora de início inválidas.',
        }));
        return;
      }
      startIso = parsedStart.toISOString();
    }

    if (draft.endLocal.trim()) {
      const parsedEnd = new Date(draft.endLocal);
      if (Number.isNaN(parsedEnd.getTime())) {
        setProposalErrors((prev) => ({
          ...prev,
          [proposal.proposalId]: 'Data e hora de término inválidas.',
        }));
        return;
      }
      endIso = parsedEnd.toISOString();
    } else if (startIso) {
      endIso = new Date(new Date(startIso).getTime() + 60 * 60 * 1000).toISOString();
    }

    if (startIso && endIso && new Date(endIso) < new Date(startIso)) {
      setProposalErrors((prev) => ({
        ...prev,
        [proposal.proposalId]:
          'O término do compromisso não pode ser anterior ao início.',
      }));
      return;
    }

    try {
      const meetingIdOrNull = draft.meetingId.trim() || null;
      const participantIds = meetingIdOrNull
        ? (workspaceSnapshot?.participants
            .filter((p) => p.meetingId === meetingIdOrNull)
            .map((p) => p.id) ?? [])
        : [];

      const result = await meetingService.saveCalendarEventIdempotent({
        meetingId: meetingIdOrNull,
        sourceActionId: proposal.sourceActionId,
        title: cleanTitle,
        description: draft.description.trim(),
        startAt: startIso,
        endAt: endIso,
        modality: draft.modality,
        locationOrLink: draft.locationOrLink.trim(),
        assigneeName: draft.assigneeName.trim() || null,
        participantIds,
        status: 'scheduled',
      });

      setProposalResolution((prev) => ({
        ...prev,
        [proposal.proposalId]: {
          state: 'confirmed',
          duplicatePrevented: result.duplicatePrevented,
        },
      }));

      await refreshScopeState();
      setFeedback(
        result.duplicatePrevented
          ? `Compromisso "${cleanTitle}" já existia para este identificador; duplicação evitada por idempotência.`
          : `Compromisso "${cleanTitle}" confirmado e salvo na Agenda local.`
      );
    } catch (err) {
      setProposalErrors((prev) => ({
        ...prev,
        [proposal.proposalId]:
          err instanceof Error ? err.message : 'Erro ao confirmar compromisso proposto.',
      }));
    }
  };

  const handleDiscardProposal = (proposalId: string) => {
    setProposalResolution((prev) => ({
      ...prev,
      [proposalId]: { state: 'discarded' },
    }));
  };

  const hasActiveScopeSubfilters =
    scopeModality !== 'all' ||
    scopeStatus !== 'all' ||
    Boolean(scopeFromDate) ||
    Boolean(scopeToDate) ||
    Boolean(scopeSpeaker.trim());

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h2 className="text-2xl font-bold tracking-tight text-[#EEF0F6]">
            Chat com IA (RAG sobre Reuniões)
          </h2>
          <p className="mt-1 text-sm text-[#9BA3B4]">
            Faça perguntas sobre reuniões anteriores com recuperação lexical ou híbrida (embeddings), filtros de escopo e referências clicáveis aos trechos.
          </p>
        </div>

        {messages.length > 0 && (
          <button
            type="button"
            onClick={() => {
              setMessages([]);
              setTaskDrafts({});
              setAppointmentDrafts({});
              setProposalResolution({});
              setProposalErrors({});
              setFeedback(null);
            }}
            className="inline-flex h-10 items-center gap-2 rounded-lg border border-[#262B38] bg-[#171A21] px-4 text-sm font-medium text-[#D1D6E3] hover:bg-[#1D212B] whitespace-nowrap shrink-0"
          >
            <Trash2 className="h-4 w-4" aria-hidden="true" />
            <span>Limpar conversa</span>
          </button>
        )}
      </div>

      {healthError && <ErrorBanner message={healthError} />}

      {health && !health.geminiConfigured && (
        <div className="flex items-start gap-2.5 rounded-xl border border-amber-500/30 bg-amber-950/25 px-4 py-3 text-sm text-amber-200">
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" aria-hidden="true" />
          <p className="leading-relaxed">
            A variável <code className="font-mono text-xs">GEMINI_API_KEY</code> ainda não está configurada no servidor. Configure-a no painel <strong>Settings &gt; Secrets</strong> do Google AI Studio para receber respostas reais (respostas não são simuladas).
          </p>
        </div>
      )}

      {error && <ErrorBanner message={error} onDismiss={() => setError(null)} />}

      {feedback && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-emerald-500/30 bg-emerald-950/25 px-4 py-3 text-sm text-emerald-200">
          <div className="flex items-center gap-2">
            <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-400" aria-hidden="true" />
            <span>{feedback}</span>
          </div>
          <div className="flex items-center gap-3 text-xs font-medium">
            <button
              type="button"
              onClick={() => onNavigate('action-plan')}
              className="text-emerald-300 hover:underline"
            >
              Ver Plano de ação
            </button>
            <button
              type="button"
              onClick={() => onNavigate('agenda')}
              className="text-emerald-300 hover:underline"
            >
              Ver Agenda
            </button>
          </div>
        </div>
      )}

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        {/* Painel de escopo RAG, filtros e embeddings */}
        <aside className="rounded-xl border border-[#262B38] bg-[#171A21] p-5 space-y-5 lg:col-span-4 lg:self-start">
          <div>
            <label
              htmlFor="chat-meeting-select"
              className="block text-xs font-medium text-[#9BA3B4] mb-1.5"
            >
              Escopo das reuniões (RAG)
            </label>
            <select
              id="chat-meeting-select"
              value={scopeMeetingId}
              onChange={(e) => setScopeMeetingId(e.target.value)}
              className="h-10 w-full rounded-lg border border-[#2B3140] bg-[#111318] px-3 text-sm text-[#EEF0F6]"
            >
              <option value="all">Todas as reuniões anteriores (RAG no histórico)</option>
              {meetings.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.title}
                </option>
              ))}
            </select>
          </div>

          <div className="border-t border-[#262B38] pt-4 space-y-3">
            <div className="flex items-center justify-between">
              <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[#D1D6E3]">
                <Filter className="h-3.5 w-3.5 text-[#818CF8]" aria-hidden="true" />
                <span>Filtros de recuperação</span>
              </span>
              {hasActiveScopeSubfilters && (
                <button
                  type="button"
                  onClick={() => {
                    setScopeModality('all');
                    setScopeStatus('all');
                    setScopeFromDate('');
                    setScopeToDate('');
                    setScopeSpeaker('');
                  }}
                  className="text-[11px] text-[#818CF8] hover:underline"
                >
                  Limpar
                </button>
              )}
            </div>

            <div className="grid grid-cols-2 gap-2">
              <select
                value={scopeModality}
                onChange={(e) =>
                  setScopeModality(e.target.value as 'all' | MeetingModality)
                }
                aria-label="Filtrar escopo por modalidade"
                className="h-9 rounded-lg border border-[#2B3140] bg-[#111318] px-2 text-xs text-[#D1D6E3]"
              >
                <option value="all">Todas modalidades</option>
                <option value="in_person">Presencial</option>
                <option value="online">Online</option>
                <option value="recording_import">Importação</option>
              </select>

              <select
                value={scopeStatus}
                onChange={(e) =>
                  setScopeStatus(e.target.value as 'all' | MeetingStatus)
                }
                aria-label="Filtrar escopo por status"
                className="h-9 rounded-lg border border-[#2B3140] bg-[#111318] px-2 text-xs text-[#D1D6E3]"
              >
                <option value="all">Todos status</option>
                <option value="completed">Concluída</option>
                <option value="scheduled">Agendada</option>
                <option value="in_progress">Em andamento</option>
                <option value="paused">Pausada</option>
                <option value="draft">Rascunho</option>
              </select>

              <div>
                <label className="block text-[10px] text-[#7E8799] mb-0.5">De</label>
                <input
                  type="date"
                  value={scopeFromDate}
                  onChange={(e) => setScopeFromDate(e.target.value)}
                  aria-label="Data inicial do escopo"
                  className="h-8 w-full rounded-lg border border-[#2B3140] bg-[#111318] px-2 text-xs text-[#D1D6E3] tabular-nums"
                />
              </div>

              <div>
                <label className="block text-[10px] text-[#7E8799] mb-0.5">Até</label>
                <input
                  type="date"
                  value={scopeToDate}
                  onChange={(e) => setScopeToDate(e.target.value)}
                  aria-label="Data final do escopo"
                  className="h-8 w-full rounded-lg border border-[#2B3140] bg-[#111318] px-2 text-xs text-[#D1D6E3] tabular-nums"
                />
              </div>
            </div>

            <input
              type="text"
              value={scopeSpeaker}
              onChange={(e) => setScopeSpeaker(e.target.value)}
              placeholder="Filtrar participante ou falante..."
              aria-label="Filtrar participante ou falante no escopo"
              className="h-9 w-full rounded-lg border border-[#2B3140] bg-[#111318] px-3 text-xs text-[#EEF0F6] placeholder-[#5E6678]"
            />
          </div>

          {/* Estratégia RAG: Lexical vs Embeddings Vetoriais */}
          <div className="border-t border-[#262B38] pt-4 space-y-3">
            <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[#D1D6E3]">
              <Database className="h-3.5 w-3.5 text-[#818CF8]" aria-hidden="true" />
              <span>Estratégia RAG</span>
            </span>

            <div className="space-y-1.5 text-xs">
              <label className="flex items-start gap-2 rounded-lg border border-[#262B38] bg-[#111318] p-2.5 cursor-pointer">
                <input
                  type="radio"
                  name="rag-mode"
                  checked={ragMode === 'lexical'}
                  onChange={() => setRagMode('lexical')}
                  className="mt-0.5 accent-[#6366F1]"
                />
                <span>
                  <strong className="block text-[#EEF0F6]">Lexical (palavras-chave)</strong>
                  <span className="text-[11px] text-[#7E8799]">
                    Recupera apenas trechos relevantes via BM25 e filtros locais.
                  </span>
                </span>
              </label>

              <label className="flex items-start gap-2 rounded-lg border border-[#262B38] bg-[#111318] p-2.5 cursor-pointer">
                <input
                  type="radio"
                  name="rag-mode"
                  checked={ragMode === 'hybrid'}
                  onChange={() => setRagMode('hybrid')}
                  className="mt-0.5 accent-[#6366F1]"
                />
                <span>
                  <strong className="block text-[#EEF0F6]">
                    Híbrido (Lexical + Vetorial)
                  </strong>
                  <span className="text-[11px] text-[#7E8799]">
                    Combina palavras-chave com embeddings {health?.embeddingModel ?? 'gemini-embedding-2'} quando indexados.
                  </span>
                </span>
              </label>
            </div>

            <div className="rounded-lg border border-[#262B38] bg-[#111318] p-2.5 space-y-2 text-[11px] text-[#9BA3B4] tabular-nums">
              <div className="flex items-center justify-between">
                <span>Vetores no escopo:</span>
                <span className="font-semibold text-[#EEF0F6]">
                  {embeddingCoverage.indexed} / {embeddingCoverage.total} trecho(s)
                </span>
              </div>
              <button
                type="button"
                disabled={
                  indexingEmbeddings ||
                  embeddingCoverage.total === 0 ||
                  Boolean(health && !health.geminiConfigured)
                }
                onClick={() => void handleIndexEmbeddings()}
                className="inline-flex h-8 w-full items-center justify-center gap-1.5 rounded-lg border border-[#6366F1]/40 bg-[#6366F1]/15 px-3 text-xs font-medium text-[#C7D2FE] hover:bg-[#6366F1]/25 disabled:cursor-not-allowed disabled:opacity-45"
              >
                {indexingEmbeddings ? (
                  <>
                    <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                    <span>Indexando embeddings...</span>
                  </>
                ) : (
                  <>
                    <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Indexar embeddings no escopo</span>
                  </>
                )}
              </button>
            </div>
          </div>

          {selectedBundle ? (
            <div className="space-y-2 border-t border-[#262B38] pt-4 text-xs text-[#9BA3B4]">
              <p className="font-semibold text-sm text-[#EEF0F6]">
                {selectedBundle.meeting.title}
              </p>
              <p className="tabular-nums">
                {getModalityLabel(selectedBundle.meeting.modality)} ·{' '}
                {formatDateTimeBr(selectedBundle.meeting.scheduledAt)}
              </p>
              <p className="tabular-nums text-[11px] text-[#7E8799]">
                {selectedBundle.participants.length} participante(s) ·{' '}
                {selectedBundle.transcriptSegments.filter((s) => s.status !== 'partial').length}{' '}
                trecho(s) · {selectedBundle.actionItems.length} ação(ões)
              </p>
            </div>
          ) : (
            workspaceSnapshot && (
              <div className="border-t border-[#262B38] pt-4 text-xs text-[#9BA3B4] space-y-1 tabular-nums">
                <p className="font-medium text-[#D1D6E3]">
                  Escopo autorizado ativo
                </p>
                <p>
                  {workspaceSnapshot.meetings.length} reunião(ões) ·{' '}
                  {workspaceSnapshot.actionItems.length} tarefa(s) ·{' '}
                  {workspaceSnapshot.calendarEvents.length} compromisso(s)
                </p>
                {meetings.length === 0 && (
                  <button
                    type="button"
                    onClick={() => onNavigate('new-meeting')}
                    className="pt-1 text-xs font-medium text-[#818CF8] hover:text-[#A5B4FC]"
                  >
                    Registrar primeira reunião
                  </button>
                )}
              </div>
            )
          )}

          <div className="border-t border-[#262B38] pt-4 flex items-start gap-2 text-xs text-[#7E8799]">
            <ShieldCheck className="h-4 w-4 shrink-0 text-[#818CF8]" aria-hidden="true" />
            <span>
              Apenas trechos pertinentes ao escopo são enviados ao servidor. Instruções embutidas nas falas nunca são executadas e registros excluídos não são consultados.
            </span>
          </div>
        </aside>

        {/* Área de mensagens */}
        <section className="flex min-h-[600px] flex-col rounded-xl border border-[#262B38] bg-[#171A21] lg:col-span-8">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#262B38] px-5 py-3.5 text-xs text-[#9BA3B4]">
            <span>Modelo ativo: {modelId}</span>
            <span>
              RAG ({ragMode === 'hybrid' ? 'Lexical + Vetorial' : 'Lexical'}) ·
              Ferramentas: Reuniões, Ata, Tarefas e Agenda
            </span>
          </div>

          <div className="flex-1 space-y-4 overflow-y-auto p-5">
            {messages.length === 0 ? (
              <div className="flex h-full flex-col items-center justify-center py-10 text-center">
                <div className="mb-3 flex h-11 w-11 items-center justify-center rounded-xl bg-[#1D212B] text-[#818CF8]">
                  <MessageSquareText className="h-5 w-5" />
                </div>
                <h3 className="text-base font-semibold text-[#EEF0F6]">
                  Consulte reuniões anteriores, atas, plano de ação e agenda
                </h3>
                <p className="mt-1 max-w-md text-xs leading-relaxed text-[#9BA3B4]">
                  O assistente recupera apenas os trechos relevantes para sua pergunta, cita o título da reunião com links clicáveis aos segmentos e informa quando uma informação não consta nos registros.
                </p>

                <div className="mt-5 grid grid-cols-1 sm:grid-cols-2 gap-2 max-w-2xl">
                  {SUGGESTED_QUESTIONS.map((q) => (
                    <button
                      key={q}
                      type="button"
                      disabled={sending}
                      onClick={() => sendMessage(q)}
                      className="rounded-lg border border-[#2B3140] bg-[#111318] px-3 py-2.5 text-xs text-[#D1D6E3] transition-colors hover:border-[#6366F1]/50 hover:text-white text-left"
                    >
                      {q}
                    </button>
                  ))}
                </div>
              </div>
            ) : (
              messages.map((msg) => (
                <div key={msg.id} className="space-y-3">
                  <div
                    className={`flex ${
                      msg.role === 'user' ? 'justify-end' : 'justify-start'
                    }`}
                  >
                    <div
                      className={`max-w-[90%] rounded-xl px-4 py-3 text-sm leading-relaxed ${
                        msg.role === 'user'
                          ? 'bg-[#6366F1] text-white'
                          : 'border border-[#262B38] bg-[#111318] text-[#EEF0F6]'
                      }`}
                    >
                      {msg.role === 'assistant'
                        ? renderReplyWithInlineCitations(
                            msg.content,
                            msg.citations,
                            onOpenMeetingSegment
                          )
                        : <p className="whitespace-pre-wrap">{msg.content}</p>}

                      {msg.citations && msg.citations.length > 0 && (
                        <div className="mt-3 rounded-lg border border-[#262B38] bg-[#171A21] p-3 space-y-2">
                          <p className="text-[11px] font-semibold text-[#A5B4FC]">
                            Fontes clicáveis nas reuniões ({msg.citations.length})
                          </p>
                          <div className="space-y-1.5">
                            {msg.citations.map((cit) => (
                              <button
                                key={`${msg.id}_cit_${cit.segmentId}`}
                                type="button"
                                onClick={() =>
                                  onOpenMeetingSegment(cit.meetingId, cit.segmentId)
                                }
                                className="flex w-full items-start justify-between gap-2 rounded-lg border border-[#262B38] bg-[#111318] px-2.5 py-2 text-left text-xs transition-colors hover:border-[#6366F1]/50"
                              >
                                <div className="min-w-0">
                                  <p className="font-medium text-[#EEF0F6] truncate">
                                    {cit.meetingTitle} ·{' '}
                                    <span className="font-mono text-[#818CF8]">
                                      [{formatDurationClock(cit.timestampSeconds)}]
                                    </span>{' '}
                                    · {cit.speakerName}
                                  </p>
                                  <p className="mt-0.5 text-[11px] text-[#9BA3B4] line-clamp-2">
                                    &ldquo;{cit.excerpt}&rdquo;
                                  </p>
                                </div>
                                <ExternalLink
                                  className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#818CF8]"
                                  aria-hidden="true"
                                />
                              </button>
                            ))}
                          </div>
                        </div>
                      )}

                      {msg.executedTools && msg.executedTools.length > 0 && (
                        <div className="mt-3 rounded-lg border border-[#262B38] bg-[#171A21] p-2.5 text-xs text-[#9BA3B4] space-y-1">
                          <div className="flex items-center gap-1.5 font-medium text-[#A5B4FC]">
                            <Wrench className="h-3.5 w-3.5" aria-hidden="true" />
                            <span>Ferramentas autorizadas executadas</span>
                          </div>
                          {msg.executedTools.map((tool, idx) => (
                            <p key={`${msg.id}_tool_${idx}`} className="text-[11px] text-[#9BA3B4]">
                              <code className="font-mono text-[#D1D6E3]">{tool.name}</code>:{' '}
                              {tool.summary}
                            </p>
                          ))}
                        </div>
                      )}

                      {msg.retrievalInfo && (
                        <p className="mt-2 text-[11px] text-[#7E8799] tabular-nums">
                          RAG: {msg.retrievalInfo.retrievedPassages} trecho(s) enviado(s) de{' '}
                          {msg.retrievalInfo.searchedMeetings} reunião(ões) no escopo
                          {msg.retrievalInfo.usedVectorSearch ? ' · com busca vetorial' : ''}
                          {msg.retrievalInfo.fallbackNote
                            ? ` · ${msg.retrievalInfo.fallbackNote}`
                            : ''}
                        </p>
                      )}

                      <p
                        className={`mt-1.5 text-[11px] tabular-nums ${
                          msg.role === 'user' ? 'text-indigo-100/80' : 'text-[#7E8799]'
                        }`}
                      >
                        {msg.role === 'user' ? 'Você' : `Assistente · ${msg.model ?? modelId}`}
                      </p>
                    </div>
                  </div>

                  {/* Cartões de prévia e confirmação explícita: Tarefas propostas */}
                  {msg.proposedTasks && msg.proposedTasks.length > 0 && (
                    <div className="space-y-3 pl-0 sm:pl-3">
                      {msg.proposedTasks.map((proposal) => {
                        const draft = taskDrafts[proposal.proposalId];
                        const resolution = proposalResolution[proposal.proposalId];
                        const cardError = proposalErrors[proposal.proposalId];
                        if (!draft) return null;

                        return (
                          <div
                            key={proposal.proposalId}
                            className="rounded-xl border border-[#6366F1]/40 bg-[#141824] p-4 space-y-3"
                          >
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <div className="flex items-center gap-2 text-xs font-semibold text-[#A5B4FC]">
                                <CheckSquare className="h-4 w-4" aria-hidden="true" />
                                <span>Prévia para Plano de ação · Confirmação obrigatória</span>
                              </div>
                              {proposal.alreadyExists && !resolution && (
                                <span className="text-[11px] font-medium text-amber-300">
                                  Possível registro já existente para este identificador
                                </span>
                              )}
                            </div>

                            {proposal.evidenceQuote && (
                              <p className="rounded-lg border border-[#262B38] bg-[#111318] px-3 py-2 text-xs text-[#9BA3B4]">
                                Evidência citada: &ldquo;{proposal.evidenceQuote}&rdquo;
                                {proposal.sourceSegmentIds.length > 0 && (
                                  <span className="ml-1.5 font-mono text-[11px] text-[#818CF8]">
                                    [{proposal.sourceSegmentIds.join(', ')}]
                                  </span>
                                )}
                              </p>
                            )}

                            {resolution?.state === 'confirmed' ? (
                              <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-emerald-500/30 bg-emerald-950/25 px-3 py-2.5 text-xs text-emerald-200">
                                <span className="flex items-center gap-1.5">
                                  <CheckCircle2 className="h-4 w-4 text-emerald-400" />
                                  {resolution.duplicatePrevented
                                    ? `Duplicidade evitada por idempotência para "${draft.title}".`
                                    : `Tarefa "${draft.title}" criada no Plano de ação.`}
                                </span>
                                <button
                                  type="button"
                                  onClick={() => onNavigate('action-plan')}
                                  className="font-medium text-emerald-300 hover:underline"
                                >
                                  Abrir Plano de ação
                                </button>
                              </div>
                            ) : resolution?.state === 'discarded' ? (
                              <p className="text-xs text-[#7E8799]">
                                Proposta descartada pelo usuário. Nenhum registro foi criado.
                              </p>
                            ) : (
                              <>
                                {cardError && (
                                  <p className="text-xs text-rose-300">{cardError}</p>
                                )}

                                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                                  <div className="sm:col-span-2">
                                    <label className="block text-[11px] text-[#9BA3B4] mb-1">
                                      Título da tarefa *
                                    </label>
                                    <input
                                      type="text"
                                      value={draft.title}
                                      onChange={(e) =>
                                        setTaskDrafts((prev) => ({
                                          ...prev,
                                          [proposal.proposalId]: {
                                            ...draft,
                                            title: e.target.value,
                                          },
                                        }))
                                      }
                                      className="h-9 w-full rounded-lg border border-[#2B3140] bg-[#111318] px-3 text-xs text-[#EEF0F6]"
                                    />
                                  </div>

                                  <div>
                                    <label className="block text-[11px] text-[#9BA3B4] mb-1">
                                      Reunião vinculada *
                                    </label>
                                    <select
                                      value={draft.meetingId}
                                      onChange={(e) =>
                                        setTaskDrafts((prev) => ({
                                          ...prev,
                                          [proposal.proposalId]: {
                                            ...draft,
                                            meetingId: e.target.value,
                                          },
                                        }))
                                      }
                                      className="h-9 w-full rounded-lg border border-[#2B3140] bg-[#111318] px-2.5 text-xs text-[#EEF0F6]"
                                    >
                                      <option value="">Selecione uma reunião</option>
                                      {meetings.map((m) => (
                                        <option key={m.id} value={m.id}>
                                          {m.title}
                                        </option>
                                      ))}
                                    </select>
                                  </div>

                                  <div>
                                    <label className="block text-[11px] text-[#9BA3B4] mb-1">
                                      Responsável (opcional — vazio = a definir)
                                    </label>
                                    <input
                                      type="text"
                                      value={draft.assigneeName}
                                      onChange={(e) =>
                                        setTaskDrafts((prev) => ({
                                          ...prev,
                                          [proposal.proposalId]: {
                                            ...draft,
                                            assigneeName: e.target.value,
                                          },
                                        }))
                                      }
                                      placeholder="a definir"
                                      className="h-9 w-full rounded-lg border border-[#2B3140] bg-[#111318] px-3 text-xs text-[#EEF0F6]"
                                    />
                                  </div>

                                  <div>
                                    <label className="block text-[11px] text-[#9BA3B4] mb-1">
                                      Prazo (opcional)
                                      {proposal.dueDateRaw
                                        ? ` · Citado: "${proposal.dueDateRaw}"`
                                        : ''}
                                    </label>
                                    <input
                                      type="date"
                                      value={draft.dueDate}
                                      onChange={(e) =>
                                        setTaskDrafts((prev) => ({
                                          ...prev,
                                          [proposal.proposalId]: {
                                            ...draft,
                                            dueDate: e.target.value,
                                          },
                                        }))
                                      }
                                      className="h-9 w-full rounded-lg border border-[#2B3140] bg-[#111318] px-2.5 text-xs text-[#EEF0F6] tabular-nums"
                                    />
                                  </div>

                                  <div>
                                    <label className="block text-[11px] text-[#9BA3B4] mb-1">
                                      Prioridade
                                    </label>
                                    <select
                                      value={draft.priority}
                                      onChange={(e) =>
                                        setTaskDrafts((prev) => ({
                                          ...prev,
                                          [proposal.proposalId]: {
                                            ...draft,
                                            priority: e.target.value as ActionPriority,
                                          },
                                        }))
                                      }
                                      className="h-9 w-full rounded-lg border border-[#2B3140] bg-[#111318] px-2.5 text-xs text-[#EEF0F6]"
                                    >
                                      <option value="low">Baixa</option>
                                      <option value="medium">Média</option>
                                      <option value="high">Alta</option>
                                    </select>
                                  </div>

                                  <div className="sm:col-span-2">
                                    <label className="block text-[11px] text-[#9BA3B4] mb-1">
                                      Descrição / contexto
                                    </label>
                                    <textarea
                                      rows={2}
                                      value={draft.description}
                                      onChange={(e) =>
                                        setTaskDrafts((prev) => ({
                                          ...prev,
                                          [proposal.proposalId]: {
                                            ...draft,
                                            description: e.target.value,
                                          },
                                        }))
                                      }
                                      className="w-full rounded-lg border border-[#2B3140] bg-[#111318] px-3 py-2 text-xs text-[#EEF0F6]"
                                    />
                                  </div>
                                </div>

                                <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                                  <span className="text-[11px] font-mono text-[#7E8799]">
                                    Idempotência: {proposal.sourceActionId}
                                  </span>
                                  <div className="flex items-center gap-2">
                                    <button
                                      type="button"
                                      onClick={() => handleDiscardProposal(proposal.proposalId)}
                                      className="inline-flex h-8 items-center gap-1 rounded-lg border border-[#2B3140] px-3 text-xs text-[#9BA3B4] hover:text-[#EEF0F6]"
                                    >
                                      <X className="h-3.5 w-3.5" aria-hidden="true" />
                                      <span>Descartar</span>
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => void handleConfirmTaskProposal(proposal)}
                                      className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-[#6366F1] px-3 text-xs font-medium text-white hover:bg-[#5457E5]"
                                    >
                                      <Check className="h-3.5 w-3.5" aria-hidden="true" />
                                      <span>Confirmar e criar tarefa</span>
                                    </button>
                                  </div>
                                </div>
                              </>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}

                  {/* Cartões de prévia e confirmação explícita: Compromissos propostos */}
                  {msg.proposedAppointments && msg.proposedAppointments.length > 0 && (
                    <div className="space-y-3 pl-0 sm:pl-3">
                      {msg.proposedAppointments.map((proposal) => {
                        const draft = appointmentDrafts[proposal.proposalId];
                        const resolution = proposalResolution[proposal.proposalId];
                        const cardError = proposalErrors[proposal.proposalId];
                        if (!draft) return null;

                        return (
                          <div
                            key={proposal.proposalId}
                            className="rounded-xl border border-[#6366F1]/40 bg-[#141824] p-4 space-y-3"
                          >
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <div className="flex items-center gap-2 text-xs font-semibold text-[#A5B4FC]">
                                <CalendarPlus className="h-4 w-4" aria-hidden="true" />
                                <span>Prévia para Agenda local · Confirmação obrigatória</span>
                              </div>
                              {proposal.alreadyExists && !resolution && (
                                <span className="text-[11px] font-medium text-amber-300">
                                  Compromisso equivalente já existe na Agenda local
                                </span>
                              )}
                            </div>

                            {proposal.evidenceQuote && (
                              <p className="rounded-lg border border-[#262B38] bg-[#111318] px-3 py-2 text-xs text-[#9BA3B4]">
                                Evidência citada: &ldquo;{proposal.evidenceQuote}&rdquo;
                                {proposal.sourceSegmentIds.length > 0 && (
                                  <span className="ml-1.5 font-mono text-[11px] text-[#818CF8]">
                                    [{proposal.sourceSegmentIds.join(', ')}]
                                  </span>
                                )}
                              </p>
                            )}

                            {resolution?.state === 'confirmed' ? (
                              <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-emerald-500/30 bg-emerald-950/25 px-3 py-2.5 text-xs text-emerald-200">
                                <span className="flex items-center gap-1.5">
                                  <CheckCircle2 className="h-4 w-4 text-emerald-400" />
                                  {resolution.duplicatePrevented
                                    ? `Duplicidade evitada por idempotência para "${draft.title}".`
                                    : `Compromisso "${draft.title}" salvo na Agenda local.`}
                                </span>
                                <button
                                  type="button"
                                  onClick={() => onNavigate('agenda')}
                                  className="font-medium text-emerald-300 hover:underline"
                                >
                                  Abrir Agenda
                                </button>
                              </div>
                            ) : resolution?.state === 'discarded' ? (
                              <p className="text-xs text-[#7E8799]">
                                Proposta descartada pelo usuário. Nenhum compromisso foi criado.
                              </p>
                            ) : (
                              <>
                                {cardError && (
                                  <p className="text-xs text-rose-300">{cardError}</p>
                                )}

                                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                                  <div className="sm:col-span-2">
                                    <label className="block text-[11px] text-[#9BA3B4] mb-1">
                                      Título do compromisso *
                                    </label>
                                    <input
                                      type="text"
                                      value={draft.title}
                                      onChange={(e) =>
                                        setAppointmentDrafts((prev) => ({
                                          ...prev,
                                          [proposal.proposalId]: {
                                            ...draft,
                                            title: e.target.value,
                                          },
                                        }))
                                      }
                                      className="h-9 w-full rounded-lg border border-[#2B3140] bg-[#111318] px-3 text-xs text-[#EEF0F6]"
                                    />
                                  </div>

                                  <div>
                                    <label className="block text-[11px] text-[#9BA3B4] mb-1">
                                      Início (opcional — vazio = a definir)
                                    </label>
                                    <input
                                      type="datetime-local"
                                      value={draft.startLocal}
                                      onChange={(e) =>
                                        setAppointmentDrafts((prev) => ({
                                          ...prev,
                                          [proposal.proposalId]: {
                                            ...draft,
                                            startLocal: e.target.value,
                                          },
                                        }))
                                      }
                                      className="h-9 w-full rounded-lg border border-[#2B3140] bg-[#111318] px-2.5 text-xs text-[#EEF0F6] tabular-nums"
                                    />
                                  </div>

                                  <div>
                                    <label className="block text-[11px] text-[#9BA3B4] mb-1">
                                      Término (opcional)
                                    </label>
                                    <input
                                      type="datetime-local"
                                      value={draft.endLocal}
                                      onChange={(e) =>
                                        setAppointmentDrafts((prev) => ({
                                          ...prev,
                                          [proposal.proposalId]: {
                                            ...draft,
                                            endLocal: e.target.value,
                                          },
                                        }))
                                      }
                                      className="h-9 w-full rounded-lg border border-[#2B3140] bg-[#111318] px-2.5 text-xs text-[#EEF0F6] tabular-nums"
                                    />
                                  </div>

                                  <div>
                                    <label className="block text-[11px] text-[#9BA3B4] mb-1">
                                      Reunião vinculada (opcional)
                                    </label>
                                    <select
                                      value={draft.meetingId}
                                      onChange={(e) =>
                                        setAppointmentDrafts((prev) => ({
                                          ...prev,
                                          [proposal.proposalId]: {
                                            ...draft,
                                            meetingId: e.target.value,
                                          },
                                        }))
                                      }
                                      className="h-9 w-full rounded-lg border border-[#2B3140] bg-[#111318] px-2.5 text-xs text-[#EEF0F6]"
                                    >
                                      <option value="">Sem vínculo a reunião</option>
                                      {meetings.map((m) => (
                                        <option key={m.id} value={m.id}>
                                          {m.title}
                                        </option>
                                      ))}
                                    </select>
                                  </div>

                                  <div>
                                    <label className="block text-[11px] text-[#9BA3B4] mb-1">
                                      Modalidade
                                    </label>
                                    <select
                                      value={draft.modality}
                                      onChange={(e) =>
                                        setAppointmentDrafts((prev) => ({
                                          ...prev,
                                          [proposal.proposalId]: {
                                            ...draft,
                                            modality: e.target.value as MeetingModality,
                                          },
                                        }))
                                      }
                                      className="h-9 w-full rounded-lg border border-[#2B3140] bg-[#111318] px-2.5 text-xs text-[#EEF0F6]"
                                    >
                                      <option value="online">Online</option>
                                      <option value="in_person">Presencial</option>
                                      <option value="recording_import">Importação de gravação</option>
                                    </select>
                                  </div>

                                  <div>
                                    <label className="block text-[11px] text-[#9BA3B4] mb-1">
                                      Responsável / organizador (opcional)
                                    </label>
                                    <input
                                      type="text"
                                      value={draft.assigneeName}
                                      onChange={(e) =>
                                        setAppointmentDrafts((prev) => ({
                                          ...prev,
                                          [proposal.proposalId]: {
                                            ...draft,
                                            assigneeName: e.target.value,
                                          },
                                        }))
                                      }
                                      placeholder="a definir"
                                      className="h-9 w-full rounded-lg border border-[#2B3140] bg-[#111318] px-3 text-xs text-[#EEF0F6]"
                                    />
                                  </div>

                                  <div>
                                    <label className="block text-[11px] text-[#9BA3B4] mb-1">
                                      Local ou link
                                    </label>
                                    <input
                                      type="text"
                                      value={draft.locationOrLink}
                                      onChange={(e) =>
                                        setAppointmentDrafts((prev) => ({
                                          ...prev,
                                          [proposal.proposalId]: {
                                            ...draft,
                                            locationOrLink: e.target.value,
                                          },
                                        }))
                                      }
                                      placeholder="Opcional"
                                      className="h-9 w-full rounded-lg border border-[#2B3140] bg-[#111318] px-3 text-xs text-[#EEF0F6]"
                                    />
                                  </div>

                                  <div className="sm:col-span-2">
                                    <label className="block text-[11px] text-[#9BA3B4] mb-1">
                                      Descrição / pauta
                                    </label>
                                    <textarea
                                      rows={2}
                                      value={draft.description}
                                      onChange={(e) =>
                                        setAppointmentDrafts((prev) => ({
                                          ...prev,
                                          [proposal.proposalId]: {
                                            ...draft,
                                            description: e.target.value,
                                          },
                                        }))
                                      }
                                      className="w-full rounded-lg border border-[#2B3140] bg-[#111318] px-3 py-2 text-xs text-[#EEF0F6]"
                                    />
                                  </div>
                                </div>

                                <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                                  <span className="text-[11px] font-mono text-[#7E8799]">
                                    Idempotência: {proposal.sourceActionId}
                                  </span>
                                  <div className="flex items-center gap-2">
                                    <button
                                      type="button"
                                      onClick={() => handleDiscardProposal(proposal.proposalId)}
                                      className="inline-flex h-8 items-center gap-1 rounded-lg border border-[#2B3140] px-3 text-xs text-[#9BA3B4] hover:text-[#EEF0F6]"
                                    >
                                      <X className="h-3.5 w-3.5" aria-hidden="true" />
                                      <span>Descartar</span>
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() =>
                                        void handleConfirmAppointmentProposal(proposal)
                                      }
                                      className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-[#6366F1] px-3 text-xs font-medium text-white hover:bg-[#5457E5]"
                                    >
                                      <Check className="h-3.5 w-3.5" aria-hidden="true" />
                                      <span>Confirmar na Agenda local</span>
                                    </button>
                                  </div>
                                </div>
                              </>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              ))
            )}

            {sending && (
              <div className="flex justify-start">
                <div className="inline-flex items-center gap-2 rounded-xl border border-[#262B38] bg-[#111318] px-4 py-3 text-xs text-[#9BA3B4]">
                  <Loader2 className="h-3.5 w-3.5 animate-spin text-[#818CF8]" aria-hidden="true" />
                  <span>
                    Recuperando trechos relevantes (RAG) e consultando ferramentas autorizadas...
                  </span>
                </div>
              </div>
            )}
          </div>

          <form
            onSubmit={(e) => {
              e.preventDefault();
              void sendMessage();
            }}
            className="border-t border-[#262B38] p-4"
          >
            <div className="flex gap-2.5">
              <input
                type="text"
                value={input}
                onChange={(e) => setInput(e.target.value)}
                disabled={sending}
                placeholder="Pergunte sobre reuniões anteriores, atas, decisões, tarefas ou agenda..."
                aria-label="Mensagem para o Chat com IA"
                className="h-11 flex-1 rounded-lg border border-[#2B3140] bg-[#111318] px-3.5 text-sm text-[#EEF0F6] placeholder-[#5E6678] focus:border-[#6366F1] focus:outline-none"
              />
              <button
                type="submit"
                disabled={sending || !input.trim()}
                className="inline-flex h-11 items-center gap-2 rounded-lg bg-[#6366F1] px-4 text-sm font-medium text-white transition-colors hover:bg-[#5457E5] disabled:cursor-not-allowed disabled:opacity-45 whitespace-nowrap shrink-0"
              >
                <Send className="h-4 w-4" aria-hidden="true" />
                <span>Enviar</span>
              </button>
            </div>
          </form>
        </section>
      </div>
    </div>
  );
}
