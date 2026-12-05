import { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  ExternalLink,
  Eye,
  FileCheck2,
  Plus,
  Save,
  ShieldAlert,
  Sparkles,
  Trash2,
} from 'lucide-react';
import type {
  ActionItem,
  ActionPriority,
  Meeting,
  MeetingMinutes,
  MinutesDecision,
  MinutesGapOrConflict,
  MinutesOpenIssue,
  MinutesProposal,
  MinutesReferral,
  MinutesTaskCandidate,
  MinutesTopicDiscussion,
  Participant,
  TranscriptSegment,
} from '../../models';
import {
  buildMinutesExportData,
  downloadBlobFile,
  exportMinutesAsDocxBlob,
  renderMinutesToMarkdown,
  slugifyFileName,
} from '../../utils/exportMinutes';
import {
  downloadTextFile,
  exportMinutesAsTxt,
} from '../../utils/exportTranscript';
import {
  formatDateTimeBr,
  formatDurationClock,
  formatDurationSummary,
  getActionPriorityLabel,
  getModalityLabel,
} from '../../utils/formatters';
import { MinutesExportPreviewModal } from './MinutesExportPreviewModal';

interface StructuredMinutesTabProps {
  meeting: Meeting;
  participants: Participant[];
  transcriptSegments: TranscriptSegment[];
  actionItems: ActionItem[];
  minutes: MeetingMinutes | null;
  generating: boolean;
  onGenerateWithAi: () => Promise<void>;
  onSaveEdits: (draft: EditableMinutesPayload, wasApprovedBeforeEdit: boolean) => Promise<void>;
  onApproveMinutes: (approvedBy: string) => Promise<void>;
  onRequestDeleteMinutes?: () => void;
  onJumpToSegment: (segmentId: string) => void;
  onOpenActionPlanTab: () => void;
}

export interface EditableMinutesPayload {
  summary: string;
  topicDiscussions: MinutesTopicDiscussion[];
  proposals: MinutesProposal[];
  structuredDecisions: MinutesDecision[];
  referrals: MinutesReferral[];
  tasks: MinutesTaskCandidate[];
  openIssues: MinutesOpenIssue[];
  gapsAndConflicts: MinutesGapOrConflict[];
}

function makeLocalId(prefix: string): string {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
}

function SegmentRefs({
  segmentIds,
  segmentMap,
  onJumpToSegment,
}: {
  segmentIds: string[];
  segmentMap: Map<string, TranscriptSegment>;
  onJumpToSegment: (id: string) => void;
}) {
  const validRefs = segmentIds
    .map((id) => segmentMap.get(id))
    .filter((s): s is TranscriptSegment => Boolean(s));

  if (validRefs.length === 0) return null;

  return (
    <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-[#9BA3B4]">
      <span className="text-[#7E8799]">Origem:</span>
      {validRefs.map((seg) => (
        <button
          key={seg.id}
          type="button"
          onClick={() => onJumpToSegment(seg.id)}
          title={seg.text}
          className="inline-flex items-center gap-1 font-mono text-[#818CF8] hover:text-[#A5B4FC] underline decoration-[#6366F1]/40 underline-offset-2"
        >
          <span>[{formatDurationClock(seg.timestampSeconds)}]</span>
          {seg.speakerName && (
            <span className="font-sans text-[#C7D2FE]">· {seg.speakerName}</span>
          )}
          <ExternalLink className="h-2.5 w-2.5" aria-hidden="true" />
        </button>
      ))}
    </div>
  );
}

export function StructuredMinutesTab({
  meeting,
  participants,
  transcriptSegments,
  actionItems,
  minutes,
  generating,
  onGenerateWithAi,
  onSaveEdits,
  onApproveMinutes,
  onRequestDeleteMinutes,
  onJumpToSegment,
  onOpenActionPlanTab,
}: StructuredMinutesTabProps) {
  const [summary, setSummary] = useState('');
  const [topicDiscussions, setTopicDiscussions] = useState<MinutesTopicDiscussion[]>([]);
  const [proposals, setProposals] = useState<MinutesProposal[]>([]);
  const [structuredDecisions, setStructuredDecisions] = useState<MinutesDecision[]>([]);
  const [referrals, setReferrals] = useState<MinutesReferral[]>([]);
  const [tasks, setTasks] = useState<MinutesTaskCandidate[]>([]);
  const [openIssues, setOpenIssues] = useState<MinutesOpenIssue[]>([]);
  const [gapsAndConflicts, setGapsAndConflicts] = useState<MinutesGapOrConflict[]>([]);
  const [dirty, setDirty] = useState(false);
  const [approverInput, setApproverInput] = useState('');
  const [saving, setSaving] = useState(false);
  const [approving, setApproving] = useState(false);
  const [previewOpen, setPreviewOpen] = useState(false);
  const [exportingDocx, setExportingDocx] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);

  useEffect(() => {
    setSummary(minutes?.summary ?? '');
    if (minutes?.topicDiscussions && minutes.topicDiscussions.length > 0) {
      setTopicDiscussions(minutes.topicDiscussions);
    } else if (minutes?.keyPoints && minutes.keyPoints.length > 0) {
      setTopicDiscussions(
        minutes.keyPoints.map((kp, i) => ({
          id: `top_legacy_${i}`,
          topic: `Tópico ${i + 1}`,
          summary: kp,
          sourceSegmentIds: [],
        }))
      );
    } else {
      setTopicDiscussions([]);
    }

    setProposals(minutes?.proposals ?? []);

    if (minutes?.structuredDecisions && minutes.structuredDecisions.length > 0) {
      setStructuredDecisions(minutes.structuredDecisions);
    } else if (minutes?.decisions && minutes.decisions.length > 0) {
      setStructuredDecisions(
        minutes.decisions.map((d, i) => ({
          id: `dec_legacy_${i}`,
          description: d,
          sourceSegmentIds: [],
        }))
      );
    } else {
      setStructuredDecisions([]);
    }

    setReferrals(minutes?.referrals ?? []);
    setTasks(minutes?.tasks ?? []);
    setOpenIssues(minutes?.openIssues ?? []);
    setGapsAndConflicts(minutes?.gapsAndConflicts ?? []);
    setDirty(false);
  }, [minutes]);

  const segmentMap = new Map(transcriptSegments.map((s) => [s.id, s]));
  const finalSegmentCount = transcriptSegments.filter((s) => s.status !== 'partial').length;
  const partialSegmentCount = transcriptSegments.length - finalSegmentCount;

  const isApproved = minutes?.approvalStatus === 'aprovada';
  const effectiveStatusLabel =
    isApproved && !dirty ? 'Aprovada' : 'Minuta';

  const markDirty = () => {
    if (!dirty) setDirty(true);
  };

  const snap = minutes?.metadataSnapshot;
  const confirmedParticipantsList =
    snap?.confirmedParticipants && snap.confirmedParticipants.length > 0
      ? snap.confirmedParticipants
      : participants
          .filter((p) => p.attendanceStatus !== 'absent')
          .map((p) => (p.role ? `${p.name} (${p.role})` : p.name));

  const startTimeLabel =
    snap?.startTime ??
    (meeting.startedAt
      ? new Intl.DateTimeFormat('pt-BR', {
          hour: '2-digit',
          minute: '2-digit',
        }).format(new Date(meeting.startedAt))
      : null);

  const endTimeLabel =
    snap?.endTime ??
    (meeting.endedAt
      ? new Intl.DateTimeFormat('pt-BR', {
          hour: '2-digit',
          minute: '2-digit',
        }).format(new Date(meeting.endedAt))
      : null);

  const durationLabel =
    snap?.durationSummary ??
    (meeting.durationSeconds > 0 ? formatDurationSummary(meeting.durationSeconds) : null);

  const handleSaveClick = async () => {
    setSaving(true);
    try {
      await onSaveEdits(
        {
          summary,
          topicDiscussions: topicDiscussions.filter((t) => t.topic.trim() || t.summary.trim()),
          proposals: proposals.filter((p) => p.description.trim()),
          structuredDecisions: structuredDecisions.filter((d) => d.description.trim()),
          referrals: referrals.filter((r) => r.description.trim()),
          tasks: tasks.filter((t) => t.title.trim()),
          openIssues: openIssues.filter((o) => o.description.trim()),
          gapsAndConflicts: gapsAndConflicts.filter((g) => g.description.trim()),
        },
        Boolean(isApproved)
      );
      setDirty(false);
    } finally {
      setSaving(false);
    }
  };

  const handleApproveClick = async () => {
    setApproving(true);
    try {
      if (dirty) {
        await onSaveEdits(
          {
            summary,
            topicDiscussions: topicDiscussions.filter((t) => t.topic.trim() || t.summary.trim()),
            proposals: proposals.filter((p) => p.description.trim()),
            structuredDecisions: structuredDecisions.filter((d) => d.description.trim()),
            referrals: referrals.filter((r) => r.description.trim()),
            tasks: tasks.filter((t) => t.title.trim()),
            openIssues: openIssues.filter((o) => o.description.trim()),
            gapsAndConflicts: gapsAndConflicts.filter((g) => g.description.trim()),
          },
          Boolean(isApproved)
        );
        setDirty(false);
      }
      await onApproveMinutes(approverInput);
    } finally {
      setApproving(false);
    }
  };

  const pendingTasksCount = tasks.filter((t) => !t.approvedActionItemId).length;

  const effectiveMinutesForExport: MeetingMinutes | null = useMemo(() => {
    if (!minutes) return null;
    return {
      ...minutes,
      summary,
      topicDiscussions,
      proposals,
      structuredDecisions,
      decisions: structuredDecisions.map((d) => d.description).filter(Boolean),
      keyPoints: topicDiscussions.map((t) => `${t.topic}: ${t.summary}`).filter(Boolean),
      referrals,
      tasks,
      openIssues,
      gapsAndConflicts,
    };
  }, [
    minutes,
    summary,
    topicDiscussions,
    proposals,
    structuredDecisions,
    referrals,
    tasks,
    openIssues,
    gapsAndConflicts,
  ]);

  const exportData = useMemo(() => {
    if (!effectiveMinutesForExport) return null;
    return buildMinutesExportData({
      meeting,
      minutes: effectiveMinutesForExport,
      participants,
      actionItems,
      isDirty: dirty,
    });
  }, [effectiveMinutesForExport, meeting, participants, actionItems, dirty]);

  const handleQuickExportDocx = async () => {
    if (!exportData) return;
    setExportingDocx(true);
    setExportError(null);
    try {
      const blob = await exportMinutesAsDocxBlob(exportData);
      const baseName = `${slugifyFileName(exportData.title)}-ata${
        exportData.isDraftUnapproved ? '-minuta' : ''
      }`;
      downloadBlobFile(`${baseName}.docx`, blob);
    } catch (err) {
      setExportError(
        err instanceof Error ? err.message : 'Erro ao gerar arquivo DOCX.'
      );
    } finally {
      setExportingDocx(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Barra superior de ações, estado de aprovação e exportação */}
      <div className="flex flex-col gap-3 rounded-xl border border-[#262B38] bg-[#111318] p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <span
                className={`font-semibold ${
                  effectiveStatusLabel === 'Aprovada'
                    ? 'text-emerald-400'
                    : 'text-amber-400'
                }`}
              >
                Estado da ata: {effectiveStatusLabel}
              </span>
              {isApproved && !dirty && minutes?.approvedAt && (
                <span className="text-[#9BA3B4] tabular-nums">
                  · Aprovada em {formatDateTimeBr(minutes.approvedAt)}
                  {minutes.approvedBy ? ` por ${minutes.approvedBy}` : ''}
                </span>
              )}
              {isApproved && dirty && (
                <span className="text-amber-300">
                  · Edição em curso: salvar reverterá para Minuta
                </span>
              )}
            </div>
            <p className="text-xs text-[#7E8799] tabular-nums">
              {minutes
                ? `Atualizada em ${formatDateTimeBr(minutes.updatedAt)}${
                    minutes.modelUsed ? ` · Modelo: ${minutes.modelUsed}` : ''
                  }${
                    minutes.processedInParts
                      ? ` · ${minutes.processedInParts.totalSegmentsAnalyzed} segmentos finais (${minutes.processedInParts.totalParts} parte(s))`
                      : ''
                  }`
                : `Nenhuma ata gerada ainda · ${finalSegmentCount} segmento(s) final(is) disponível(is)${
                    partialSegmentCount > 0 ? ` (${partialSegmentCount} parcial(is) ignorado(s))` : ''
                  }`}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {minutes && exportData && (
              <>
                <button
                  type="button"
                  onClick={() => setPreviewOpen(true)}
                  className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-[#6366F1]/40 bg-[#6366F1]/15 px-3 text-xs font-medium text-[#C7D2FE] hover:bg-[#6366F1]/25"
                >
                  <Eye className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Prévia / PDF</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const baseName = `${slugifyFileName(exportData.title)}-ata${
                      exportData.isDraftUnapproved ? '-minuta' : ''
                    }`;
                    downloadTextFile(
                      `${baseName}.md`,
                      renderMinutesToMarkdown(exportData),
                      'text/markdown;charset=utf-8'
                    );
                  }}
                  className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-[#2B3140] bg-[#171A21] px-3 text-xs text-[#EEF0F6] hover:bg-[#222735]"
                >
                  <Download className="h-3.5 w-3.5 text-[#818CF8]" aria-hidden="true" />
                  <span>Markdown (.md)</span>
                </button>
                <button
                  type="button"
                  disabled={exportingDocx}
                  onClick={() => void handleQuickExportDocx()}
                  className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-[#2B3140] bg-[#171A21] px-3 text-xs text-[#EEF0F6] hover:bg-[#222735] disabled:opacity-50"
                >
                  <Download className="h-3.5 w-3.5 text-[#818CF8]" aria-hidden="true" />
                  <span>{exportingDocx ? 'DOCX...' : 'DOCX'}</span>
                </button>
                <button
                  type="button"
                  onClick={() =>
                    downloadTextFile(
                      `${slugifyFileName(meeting.title)}-ata.txt`,
                      exportMinutesAsTxt(meeting, minutes, participants)
                    )
                  }
                  className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-[#2B3140] bg-[#171A21] px-3 text-xs text-[#EEF0F6] hover:bg-[#222735]"
                >
                  <Download className="h-3.5 w-3.5 text-[#818CF8]" aria-hidden="true" />
                  <span>TXT</span>
                </button>
                <button
                  type="button"
                  onClick={() =>
                    downloadTextFile(
                      `${slugifyFileName(meeting.title)}-ata.json`,
                      JSON.stringify(minutes, null, 2),
                      'application/json;charset=utf-8'
                    )
                  }
                  className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-[#2B3140] bg-[#171A21] px-3 text-xs text-[#EEF0F6] hover:bg-[#222735]"
                >
                  <Download className="h-3.5 w-3.5 text-[#818CF8]" aria-hidden="true" />
                  <span>JSON</span>
                </button>
                {onRequestDeleteMinutes && (
                  <button
                    type="button"
                    onClick={onRequestDeleteMinutes}
                    className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-rose-500/30 bg-rose-950/25 px-3 text-xs font-medium text-rose-300 hover:bg-rose-950/50"
                  >
                    <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Excluir ata</span>
                  </button>
                )}
              </>
            )}

            <button
              type="button"
              disabled={generating}
              onClick={() => void onGenerateWithAi()}
              className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-[#6366F1] px-3.5 text-xs font-medium text-white hover:bg-[#5457E5] disabled:opacity-50 whitespace-nowrap"
            >
              <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
              <span>
                {generating
                  ? 'Gerando ata no servidor...'
                  : minutes
                    ? 'Regerar ata'
                    : 'Gerar ata'}
              </span>
            </button>
          </div>
        </div>

        {exportError && (
          <div className="rounded-lg border border-rose-500/30 bg-rose-950/30 px-3 py-2 text-xs text-rose-200">
            {exportError}
          </div>
        )}

        {/* Barra de aprovação explícita */}
        {minutes && (!isApproved || dirty) && (
          <div className="flex flex-col gap-2 border-t border-[#262B38] pt-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex items-center gap-2 text-xs text-[#9BA3B4]">
              <ShieldAlert className="h-4 w-4 shrink-0 text-amber-400" aria-hidden="true" />
              <span>
                <strong className="text-amber-300">MINUTA — não aprovada</strong>. Exportações atuais serão identificadas como minuta até a aprovação explícita.
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <input
                type="text"
                value={approverInput}
                onChange={(e) => setApproverInput(e.target.value)}
                placeholder="Aprovado por (opcional)"
                aria-label="Nome de quem aprova a ata"
                className="h-8 w-44 rounded-lg border border-[#2B3140] bg-[#171A21] px-2.5 text-xs text-[#EEF0F6] placeholder-[#5E6678]"
              />
              <button
                type="button"
                disabled={approving || saving}
                onClick={() => void handleApproveClick()}
                className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-emerald-600 px-3 text-xs font-medium text-white hover:bg-emerald-500 disabled:opacity-50 whitespace-nowrap"
              >
                <FileCheck2 className="h-3.5 w-3.5" aria-hidden="true" />
                <span>{approving ? 'Aprovando...' : 'Aprovar ata final'}</span>
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Cabeçalho estruturado derivado dos metadados reais */}
      <div className="rounded-xl border border-[#262B38] bg-[#111318] p-4 space-y-3">
        <h4 className="text-xs font-semibold uppercase tracking-wider text-[#9BA3B4]">
          Identificação e Metadados da Reunião
        </h4>
        <div className="grid grid-cols-1 gap-3 text-xs sm:grid-cols-2 lg:grid-cols-3 tabular-nums">
          <div>
            <span className="text-[#7E8799]">Título</span>
            <p className="mt-0.5 font-medium text-[#EEF0F6]">{snap?.title || meeting.title}</p>
          </div>
          <div>
            <span className="text-[#7E8799]">Data</span>
            <p className="mt-0.5 font-medium text-[#EEF0F6]">
              {formatDateTimeBr(snap?.date || meeting.scheduledAt)}
            </p>
          </div>
          <div>
            <span className="text-[#7E8799]">Horários / Duração</span>
            <p className="mt-0.5 font-medium text-[#EEF0F6]">
              Início: {startTimeLabel || 'a definir'} · Fim: {endTimeLabel || 'a definir'}
              {durationLabel ? ` · ${durationLabel}` : ''}
            </p>
          </div>
          <div>
            <span className="text-[#7E8799]">Modalidade</span>
            <p className="mt-0.5 font-medium text-[#EEF0F6]">
              {getModalityLabel(snap?.modality || meeting.modality)}
            </p>
          </div>
          <div className="sm:col-span-2">
            <span className="text-[#7E8799]">Participantes confirmados</span>
            <p className="mt-0.5 font-medium text-[#EEF0F6]">
              {confirmedParticipantsList.length > 0
                ? confirmedParticipantsList.join(', ')
                : 'a definir'}
            </p>
          </div>
          <div className="sm:col-span-2 lg:col-span-3">
            <span className="text-[#7E8799]">Objetivo</span>
            <p className="mt-0.5 text-[#D1D6E3]">
              {snap?.objective || meeting.objective || 'a definir'}
            </p>
          </div>
          <div className="sm:col-span-2 lg:col-span-3">
            <span className="text-[#7E8799]">Pauta</span>
            {meeting.agendaItems.length > 0 ? (
              <ol className="mt-1 space-y-0.5 text-[#D1D6E3]">
                {meeting.agendaItems.map((item, idx) => (
                  <li key={`${item}-${idx}`}>
                    {idx + 1}. {item}
                  </li>
                ))}
              </ol>
            ) : (
              <p className="mt-0.5 text-[#7E8799]">a definir</p>
            )}
          </div>
        </div>
      </div>

      {/* Resumo executivo */}
      <div className="space-y-1.5">
        <label className="block text-xs font-semibold uppercase tracking-wider text-[#9BA3B4]">
          Resumo Executivo
        </label>
        <textarea
          rows={4}
          value={summary}
          onChange={(e) => {
            setSummary(e.target.value);
            markDirty();
          }}
          placeholder="Resumo objetivo com base exclusiva nos fatos registrados na reunião..."
          className="w-full rounded-lg border border-[#2B3140] bg-[#111318] px-3 py-2.5 text-sm leading-relaxed text-[#EEF0F6]"
        />
      </div>

      {/* Discussão por assunto */}
      <section className="space-y-3 rounded-xl border border-[#262B38] bg-[#111318] p-4">
        <div className="flex items-center justify-between">
          <h4 className="text-xs font-semibold uppercase tracking-wider text-[#9BA3B4]">
            Discussão por Assunto ({topicDiscussions.length})
          </h4>
          <button
            type="button"
            onClick={() => {
              setTopicDiscussions((prev) => [
                ...prev,
                { id: makeLocalId('top'), topic: '', summary: '', sourceSegmentIds: [] },
              ]);
              markDirty();
            }}
            className="inline-flex h-7 items-center gap-1 rounded border border-[#2B3140] bg-[#171A21] px-2.5 text-xs text-[#C7D2FE] hover:bg-[#222735]"
          >
            <Plus className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Adicionar assunto</span>
          </button>
        </div>

        {topicDiscussions.length === 0 ? (
          <p className="text-xs text-[#7E8799]">Nenhuma discussão por assunto registrada.</p>
        ) : (
          <div className="space-y-3">
            {topicDiscussions.map((item, idx) => (
              <div
                key={item.id}
                className="rounded-lg border border-[#262B38] bg-[#171A21] p-3 space-y-2"
              >
                <div className="flex items-center gap-2">
                  <input
                    type="text"
                    value={item.topic}
                    onChange={(e) => {
                      const val = e.target.value;
                      setTopicDiscussions((prev) =>
                        prev.map((row, i) => (i === idx ? { ...row, topic: val } : row))
                      );
                      markDirty();
                    }}
                    placeholder="Assunto / tópico..."
                    className="h-8 flex-1 rounded border border-[#2B3140] bg-[#111318] px-2.5 text-sm font-medium text-[#EEF0F6]"
                  />
                  <button
                    type="button"
                    aria-label="Remover assunto"
                    onClick={() => {
                      setTopicDiscussions((prev) => prev.filter((_, i) => i !== idx));
                      markDirty();
                    }}
                    className="p-1 text-[#7E8799] hover:text-rose-400"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
                <textarea
                  rows={2}
                  value={item.summary}
                  onChange={(e) => {
                    const val = e.target.value;
                    setTopicDiscussions((prev) =>
                      prev.map((row, i) => (i === idx ? { ...row, summary: val } : row))
                    );
                    markDirty();
                  }}
                  placeholder="Síntese do que foi discutido neste assunto..."
                  className="w-full rounded border border-[#2B3140] bg-[#111318] px-2.5 py-1.5 text-xs leading-relaxed text-[#D1D6E3]"
                />
                <SegmentRefs
                  segmentIds={item.sourceSegmentIds}
                  segmentMap={segmentMap}
                  onJumpToSegment={onJumpToSegment}
                />
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Propostas vs Decisões */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        {/* Propostas */}
        <section className="space-y-3 rounded-xl border border-[#262B38] bg-[#111318] p-4">
          <div className="flex items-center justify-between gap-2">
            <div>
              <h4 className="text-xs font-semibold uppercase tracking-wider text-sky-300">
                Propostas ({proposals.length})
              </h4>
              <p className="text-[11px] text-[#7E8799]">
                Ideias ou sugestões debatidas sem consenso definitivo.
              </p>
            </div>
            <button
              type="button"
              onClick={() => {
                setProposals((prev) => [
                  ...prev,
                  {
                    id: makeLocalId('prop'),
                    description: '',
                    proponent: null,
                    statusNote: 'Em análise',
                    sourceSegmentIds: [],
                  },
                ]);
                markDirty();
              }}
              className="inline-flex h-7 items-center gap-1 rounded border border-[#2B3140] bg-[#171A21] px-2 text-xs text-[#C7D2FE]"
            >
              <Plus className="h-3.5 w-3.5" />
              <span>Proposta</span>
            </button>
          </div>

          {proposals.length === 0 ? (
            <p className="text-xs text-[#7E8799]">Nenhuma proposta registrada.</p>
          ) : (
            <div className="space-y-2.5">
              {proposals.map((prop, idx) => (
                <div
                  key={prop.id}
                  className="rounded-lg border border-[#262B38] bg-[#171A21] p-3 space-y-2"
                >
                  <div className="flex items-start gap-2">
                    <textarea
                      rows={2}
                      value={prop.description}
                      onChange={(e) => {
                        const val = e.target.value;
                        setProposals((prev) =>
                          prev.map((r, i) => (i === idx ? { ...r, description: val } : r))
                        );
                        markDirty();
                      }}
                      placeholder="Descrição da proposta..."
                      className="flex-1 rounded border border-[#2B3140] bg-[#111318] px-2.5 py-1.5 text-xs text-[#EEF0F6]"
                    />
                    <button
                      type="button"
                      aria-label="Remover proposta"
                      onClick={() => {
                        setProposals((prev) => prev.filter((_, i) => i !== idx));
                        markDirty();
                      }}
                      className="p-1 text-[#7E8799] hover:text-rose-400"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <input
                      type="text"
                      value={prop.proponent ?? ''}
                      onChange={(e) => {
                        const val = e.target.value.trim() ? e.target.value : null;
                        setProposals((prev) =>
                          prev.map((r, i) => (i === idx ? { ...r, proponent: val } : r))
                        );
                        markDirty();
                      }}
                      placeholder="Proponente (ou a definir)"
                      className="h-7 rounded border border-[#2B3140] bg-[#111318] px-2 text-xs text-[#D1D6E3]"
                    />
                    <input
                      type="text"
                      value={prop.statusNote}
                      onChange={(e) => {
                        const val = e.target.value;
                        setProposals((prev) =>
                          prev.map((r, i) => (i === idx ? { ...r, statusNote: val } : r))
                        );
                        markDirty();
                      }}
                      placeholder="Situação (ex.: em análise)"
                      className="h-7 rounded border border-[#2B3140] bg-[#111318] px-2 text-xs text-[#D1D6E3]"
                    />
                  </div>
                  <SegmentRefs
                    segmentIds={prop.sourceSegmentIds}
                    segmentMap={segmentMap}
                    onJumpToSegment={onJumpToSegment}
                  />
                </div>
              ))}
            </div>
          )}
        </section>

        {/* Decisões */}
        <section className="space-y-3 rounded-xl border border-[#262B38] bg-[#111318] p-4">
          <div className="flex items-center justify-between gap-2">
            <div>
              <h4 className="text-xs font-semibold uppercase tracking-wider text-emerald-400">
                Decisões ({structuredDecisions.length})
              </h4>
              <p className="text-[11px] text-[#7E8799]">
                Deliberações explicitamente acordadas. Clique no trecho para conferir a origem.
              </p>
            </div>
            <button
              type="button"
              onClick={() => {
                setStructuredDecisions((prev) => [
                  ...prev,
                  { id: makeLocalId('dec'), description: '', sourceSegmentIds: [] },
                ]);
                markDirty();
              }}
              className="inline-flex h-7 items-center gap-1 rounded border border-[#2B3140] bg-[#171A21] px-2 text-xs text-[#C7D2FE]"
            >
              <Plus className="h-3.5 w-3.5" />
              <span>Decisão</span>
            </button>
          </div>

          {structuredDecisions.length === 0 ? (
            <p className="text-xs text-[#7E8799]">Nenhuma decisão explícita registrada.</p>
          ) : (
            <div className="space-y-2.5">
              {structuredDecisions.map((dec, idx) => (
                <div
                  key={dec.id}
                  className="rounded-lg border border-[#262B38] bg-[#171A21] p-3 space-y-1.5"
                >
                  <div className="flex items-start gap-2">
                    <textarea
                      rows={2}
                      value={dec.description}
                      onChange={(e) => {
                        const val = e.target.value;
                        setStructuredDecisions((prev) =>
                          prev.map((r, i) => (i === idx ? { ...r, description: val } : r))
                        );
                        markDirty();
                      }}
                      placeholder="Decisão acordada..."
                      className="flex-1 rounded border border-[#2B3140] bg-[#111318] px-2.5 py-1.5 text-xs text-[#EEF0F6]"
                    />
                    <button
                      type="button"
                      aria-label="Remover decisão"
                      onClick={() => {
                        setStructuredDecisions((prev) => prev.filter((_, i) => i !== idx));
                        markDirty();
                      }}
                      className="p-1 text-[#7E8799] hover:text-rose-400"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                  <SegmentRefs
                    segmentIds={dec.sourceSegmentIds}
                    segmentMap={segmentMap}
                    onJumpToSegment={onJumpToSegment}
                  />
                </div>
              ))}
            </div>
          )}
        </section>
      </div>

      {/* Encaminhamentos */}
      <section className="space-y-3 rounded-xl border border-[#262B38] bg-[#111318] p-4">
        <div className="flex items-center justify-between">
          <h4 className="text-xs font-semibold uppercase tracking-wider text-[#9BA3B4]">
            Encaminhamentos ({referrals.length})
          </h4>
          <button
            type="button"
            onClick={() => {
              setReferrals((prev) => [
                ...prev,
                {
                  id: makeLocalId('ref'),
                  description: '',
                  assigneeName: null,
                  sourceSegmentIds: [],
                },
              ]);
              markDirty();
            }}
            className="inline-flex h-7 items-center gap-1 rounded border border-[#2B3140] bg-[#171A21] px-2 text-xs text-[#C7D2FE]"
          >
            <Plus className="h-3.5 w-3.5" />
            <span>Encaminhamento</span>
          </button>
        </div>

        {referrals.length === 0 ? (
          <p className="text-xs text-[#7E8799]">Nenhum encaminhamento registrado.</p>
        ) : (
          <div className="space-y-2.5">
            {referrals.map((refItem, idx) => (
              <div
                key={refItem.id}
                className="rounded-lg border border-[#262B38] bg-[#171A21] p-3 space-y-2"
              >
                <div className="flex flex-col gap-2 sm:flex-row">
                  <input
                    type="text"
                    value={refItem.description}
                    onChange={(e) => {
                      const val = e.target.value;
                      setReferrals((prev) =>
                        prev.map((r, i) => (i === idx ? { ...r, description: val } : r))
                      );
                      markDirty();
                    }}
                    placeholder="Encaminhamento..."
                    className="h-8 flex-1 rounded border border-[#2B3140] bg-[#111318] px-2.5 text-xs text-[#EEF0F6]"
                  />
                  <input
                    type="text"
                    value={refItem.assigneeName ?? ''}
                    onChange={(e) => {
                      const val = e.target.value.trim() ? e.target.value : null;
                      setReferrals((prev) =>
                        prev.map((r, i) => (i === idx ? { ...r, assigneeName: val } : r))
                      );
                      markDirty();
                    }}
                    placeholder="Responsável (ou a definir)"
                    className="h-8 sm:w-48 rounded border border-[#2B3140] bg-[#111318] px-2.5 text-xs text-[#D1D6E3]"
                  />
                  <button
                    type="button"
                    aria-label="Remover encaminhamento"
                    onClick={() => {
                      setReferrals((prev) => prev.filter((_, i) => i !== idx));
                      markDirty();
                    }}
                    className="p-1 text-[#7E8799] hover:text-rose-400 self-end sm:self-center"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
                <SegmentRefs
                  segmentIds={refItem.sourceSegmentIds}
                  segmentMap={segmentMap}
                  onJumpToSegment={onJumpToSegment}
                />
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Tarefas identificadas (não criadas automaticamente) */}
      <section className="space-y-3 rounded-xl border border-[#262B38] bg-[#111318] p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h4 className="text-xs font-semibold uppercase tracking-wider text-[#C7D2FE]">
              Tarefas Identificadas na Ata ({tasks.length})
            </h4>
            <p className="text-[11px] text-[#7E8799]">
              Tarefas NÃO são criadas automaticamente. {pendingTasksCount > 0
                ? `${pendingTasksCount} aguardando aprovação na aba Plano de ação.`
                : 'Todas as tarefas vinculadas estão revisadas.'}
            </p>
          </div>
          <div className="flex items-center gap-2">
            {tasks.length > 0 && (
              <button
                type="button"
                onClick={onOpenActionPlanTab}
                className="inline-flex h-7 items-center gap-1 rounded border border-[#6366F1]/40 bg-[#6366F1]/15 px-2.5 text-xs text-[#C7D2FE] hover:bg-[#6366F1]/25"
              >
                <CheckCircle2 className="h-3.5 w-3.5" />
                <span>Revisar no Plano de ação</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                setTasks((prev) => [
                  ...prev,
                  {
                    id: makeLocalId('tsk'),
                    title: '',
                    description: '',
                    assigneeName: null,
                    dueDateRaw: null,
                    dueDateAbsolute: null,
                    priority: 'medium',
                    approvedActionItemId: null,
                    sourceSegmentIds: [],
                  },
                ]);
                markDirty();
              }}
              className="inline-flex h-7 items-center gap-1 rounded border border-[#2B3140] bg-[#171A21] px-2 text-xs text-[#C7D2FE]"
            >
              <Plus className="h-3.5 w-3.5" />
              <span>Tarefa</span>
            </button>
          </div>
        </div>

        {tasks.length === 0 ? (
          <p className="text-xs text-[#7E8799]">Nenhuma tarefa identificada na ata.</p>
        ) : (
          <div className="space-y-3">
            {tasks.map((task, idx) => (
              <div
                key={task.id}
                className="rounded-lg border border-[#262B38] bg-[#171A21] p-3 space-y-2"
              >
                <div className="flex items-center justify-between gap-2">
                  <input
                    type="text"
                    value={task.title}
                    onChange={(e) => {
                      const val = e.target.value;
                      setTasks((prev) =>
                        prev.map((r, i) => (i === idx ? { ...r, title: val } : r))
                      );
                      markDirty();
                    }}
                    placeholder="Título da tarefa..."
                    className="h-8 flex-1 rounded border border-[#2B3140] bg-[#111318] px-2.5 text-sm font-medium text-[#EEF0F6]"
                  />
                  <span
                    className={`text-[11px] font-medium whitespace-nowrap ${
                      task.approvedActionItemId ? 'text-emerald-400' : 'text-amber-400'
                    }`}
                  >
                    {task.approvedActionItemId ? 'Enviada ao Plano de ação' : 'Aguardando aprovação'}
                  </span>
                  <button
                    type="button"
                    aria-label="Remover tarefa"
                    onClick={() => {
                      setTasks((prev) => prev.filter((_, i) => i !== idx));
                      markDirty();
                    }}
                    className="p-1 text-[#7E8799] hover:text-rose-400"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>

                <textarea
                  rows={2}
                  value={task.description}
                  onChange={(e) => {
                    const val = e.target.value;
                    setTasks((prev) =>
                      prev.map((r, i) => (i === idx ? { ...r, description: val } : r))
                    );
                    markDirty();
                  }}
                  placeholder="Detalhamento da tarefa..."
                  className="w-full rounded border border-[#2B3140] bg-[#111318] px-2.5 py-1.5 text-xs text-[#D1D6E3]"
                />

                <div className="grid grid-cols-1 gap-2 sm:grid-cols-4">
                  <div>
                    <label className="block text-[10px] text-[#7E8799] mb-0.5">
                      Responsável
                    </label>
                    <input
                      type="text"
                      value={task.assigneeName ?? ''}
                      onChange={(e) => {
                        const val = e.target.value.trim() ? e.target.value : null;
                        setTasks((prev) =>
                          prev.map((r, i) => (i === idx ? { ...r, assigneeName: val } : r))
                        );
                        markDirty();
                      }}
                      placeholder="a definir"
                      className="h-7 w-full rounded border border-[#2B3140] bg-[#111318] px-2 text-xs text-[#EEF0F6]"
                    />
                  </div>
                  <div>
                    <label className="block text-[10px] text-[#7E8799] mb-0.5">
                      Prazo original (relativo)
                    </label>
                    <input
                      type="text"
                      value={task.dueDateRaw ?? ''}
                      onChange={(e) => {
                        const val = e.target.value.trim() ? e.target.value : null;
                        setTasks((prev) =>
                          prev.map((r, i) => (i === idx ? { ...r, dueDateRaw: val } : r))
                        );
                        markDirty();
                      }}
                      placeholder="a definir"
                      className="h-7 w-full rounded border border-[#2B3140] bg-[#111318] px-2 text-xs text-[#D1D6E3]"
                    />
                  </div>
                  <div>
                    <label className="block text-[10px] text-[#7E8799] mb-0.5">
                      Data absoluta (YYYY-MM-DD)
                    </label>
                    <input
                      type="date"
                      value={task.dueDateAbsolute ?? ''}
                      onChange={(e) => {
                        const val = e.target.value.trim() ? e.target.value : null;
                        setTasks((prev) =>
                          prev.map((r, i) => (i === idx ? { ...r, dueDateAbsolute: val } : r))
                        );
                        markDirty();
                      }}
                      className="h-7 w-full rounded border border-[#2B3140] bg-[#111318] px-2 text-xs text-[#EEF0F6] tabular-nums"
                    />
                  </div>
                  <div>
                    <label className="block text-[10px] text-[#7E8799] mb-0.5">
                      Prioridade ({getActionPriorityLabel(task.priority)})
                    </label>
                    <select
                      value={task.priority}
                      onChange={(e) => {
                        const val = e.target.value as ActionPriority;
                        setTasks((prev) =>
                          prev.map((r, i) => (i === idx ? { ...r, priority: val } : r))
                        );
                        markDirty();
                      }}
                      className="h-7 w-full rounded border border-[#2B3140] bg-[#111318] px-2 text-xs text-[#EEF0F6]"
                    >
                      <option value="low">Baixa</option>
                      <option value="medium">Média</option>
                      <option value="high">Alta</option>
                    </select>
                  </div>
                </div>

                <SegmentRefs
                  segmentIds={task.sourceSegmentIds}
                  segmentMap={segmentMap}
                  onJumpToSegment={onJumpToSegment}
                />
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Pendências & Lacunas/Conflitos */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        {/* Pendências */}
        <section className="space-y-3 rounded-xl border border-[#262B38] bg-[#111318] p-4">
          <div className="flex items-center justify-between">
            <h4 className="text-xs font-semibold uppercase tracking-wider text-[#9BA3B4]">
              Pendências ({openIssues.length})
            </h4>
            <button
              type="button"
              onClick={() => {
                setOpenIssues((prev) => [
                  ...prev,
                  { id: makeLocalId('iss'), description: '', sourceSegmentIds: [] },
                ]);
                markDirty();
              }}
              className="inline-flex h-7 items-center gap-1 rounded border border-[#2B3140] bg-[#171A21] px-2 text-xs text-[#C7D2FE]"
            >
              <Plus className="h-3.5 w-3.5" />
              <span>Pendência</span>
            </button>
          </div>

          {openIssues.length === 0 ? (
            <p className="text-xs text-[#7E8799]">Nenhuma pendência em aberto.</p>
          ) : (
            <div className="space-y-2.5">
              {openIssues.map((iss, idx) => (
                <div
                  key={iss.id}
                  className="rounded-lg border border-[#262B38] bg-[#171A21] p-3 space-y-1.5"
                >
                  <div className="flex items-start gap-2">
                    <textarea
                      rows={2}
                      value={iss.description}
                      onChange={(e) => {
                        const val = e.target.value;
                        setOpenIssues((prev) =>
                          prev.map((r, i) => (i === idx ? { ...r, description: val } : r))
                        );
                        markDirty();
                      }}
                      placeholder="Questão em aberto..."
                      className="flex-1 rounded border border-[#2B3140] bg-[#111318] px-2.5 py-1.5 text-xs text-[#EEF0F6]"
                    />
                    <button
                      type="button"
                      aria-label="Remover pendência"
                      onClick={() => {
                        setOpenIssues((prev) => prev.filter((_, i) => i !== idx));
                        markDirty();
                      }}
                      className="p-1 text-[#7E8799] hover:text-rose-400"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                  <SegmentRefs
                    segmentIds={iss.sourceSegmentIds}
                    segmentMap={segmentMap}
                    onJumpToSegment={onJumpToSegment}
                  />
                </div>
              ))}
            </div>
          )}
        </section>

        {/* Lacunas e Conflitos */}
        <section className="space-y-3 rounded-xl border border-[#262B38] bg-[#111318] p-4">
          <div className="flex items-center justify-between">
            <h4 className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-amber-400">
              <AlertTriangle className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Lacunas e Conflitos ({gapsAndConflicts.length})</span>
            </h4>
            <button
              type="button"
              onClick={() => {
                setGapsAndConflicts((prev) => [
                  ...prev,
                  {
                    id: makeLocalId('gap'),
                    kind: 'lacuna',
                    description: '',
                    sourceSegmentIds: [],
                  },
                ]);
                markDirty();
              }}
              className="inline-flex h-7 items-center gap-1 rounded border border-[#2B3140] bg-[#171A21] px-2 text-xs text-[#C7D2FE]"
            >
              <Plus className="h-3.5 w-3.5" />
              <span>Sinalizar</span>
            </button>
          </div>

          {gapsAndConflicts.length === 0 ? (
            <p className="text-xs text-[#7E8799]">
              Nenhuma lacuna, conflito ou ambiguidade detectada.
            </p>
          ) : (
            <div className="space-y-2.5">
              {gapsAndConflicts.map((gap, idx) => (
                <div
                  key={gap.id}
                  className="rounded-lg border border-amber-500/25 bg-amber-950/15 p-3 space-y-2"
                >
                  <div className="flex items-center justify-between gap-2">
                    <select
                      value={gap.kind}
                      onChange={(e) => {
                        const val = e.target.value as 'lacuna' | 'conflito' | 'ambiguidade';
                        setGapsAndConflicts((prev) =>
                          prev.map((r, i) => (i === idx ? { ...r, kind: val } : r))
                        );
                        markDirty();
                      }}
                      className="h-7 rounded border border-[#2B3140] bg-[#111318] px-2 text-xs font-medium text-amber-200"
                    >
                      <option value="lacuna">Lacuna</option>
                      <option value="conflito">Conflito</option>
                      <option value="ambiguidade">Ambiguidade</option>
                    </select>
                    <button
                      type="button"
                      aria-label="Remover sinalização"
                      onClick={() => {
                        setGapsAndConflicts((prev) => prev.filter((_, i) => i !== idx));
                        markDirty();
                      }}
                      className="p-1 text-[#7E8799] hover:text-rose-400"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                  <textarea
                    rows={2}
                    value={gap.description}
                    onChange={(e) => {
                      const val = e.target.value;
                      setGapsAndConflicts((prev) =>
                        prev.map((r, i) => (i === idx ? { ...r, description: val } : r))
                      );
                      markDirty();
                    }}
                    placeholder="Descreva a lacuna, conflito ou trecho ausente..."
                    className="w-full rounded border border-[#2B3140] bg-[#111318] px-2.5 py-1.5 text-xs text-[#EEF0F6]"
                  />
                  <SegmentRefs
                    segmentIds={gap.sourceSegmentIds}
                    segmentMap={segmentMap}
                    onJumpToSegment={onJumpToSegment}
                  />
                </div>
              ))}
            </div>
          )}
        </section>
      </div>

      {/* Rodapé Salvar */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[#262B38] pt-4">
        <span className="text-xs text-[#7E8799]">
          {isApproved && dirty
            ? 'Atenção: salvar alterações em uma ata aprovada retorna automaticamente ao estado Minuta.'
            : 'Alterações são salvas localmente no IndexedDB.'}
        </span>
        <button
          type="button"
          disabled={saving}
          onClick={() => void handleSaveClick()}
          className="inline-flex h-10 items-center gap-2 rounded-lg bg-[#6366F1] px-4 text-sm font-medium text-white hover:bg-[#5457E5] disabled:opacity-50"
        >
          <Save className="h-4 w-4" aria-hidden="true" />
          <span>{saving ? 'Salvando...' : 'Salvar minuta da ata'}</span>
        </button>
      </div>

      <MinutesExportPreviewModal
        open={previewOpen}
        data={exportData}
        onClose={() => setPreviewOpen(false)}
      />
    </div>
  );
}
