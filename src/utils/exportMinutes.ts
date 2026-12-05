import {
  AlignmentType,
  BorderStyle,
  Document,
  Footer,
  Header,
  HeadingLevel,
  Packer,
  PageNumber,
  Paragraph,
  ShadingType,
  Table,
  TableCell,
  TableRow,
  TextRun,
  WidthType,
} from 'docx';
import type {
  ActionItem,
  Meeting,
  MeetingMinutes,
  Participant,
} from '../models';
import {
  formatDateBr,
  formatDateTimeBr,
  formatDurationSummary,
  getActionPriorityLabel,
  getActionStatusLabel,
  getModalityLabel,
} from './formatters';

export interface MinutesExportInput {
  meeting: Meeting;
  minutes: MeetingMinutes;
  participants: Participant[];
  actionItems: ActionItem[];
  isDirty?: boolean;
}

export interface MinutesExportActionRow {
  source: 'registered' | 'candidate';
  title: string;
  description: string;
  assigneeName: string;
  dueDateLabel: string;
  dueDateRawLabel: string | null;
  priorityLabel: string;
  statusLabel: string;
  sourceSegmentIds: string[];
}

export interface MinutesExportData {
  meetingId: string;
  title: string;
  dateFormatted: string;
  startTimeLabel: string;
  endTimeLabel: string;
  durationLabel: string;
  modalityLabel: string;
  confirmedParticipants: string[];
  objective: string;
  agendaItems: string[];
  isDraftUnapproved: boolean;
  hasUnsavedEdits: boolean;
  approvalBadgeText: string;
  approvalDetailText: string;
  approvedAtFormatted: string;
  approvedByLabel: string;
  updatedAtFormatted: string;
  modelUsedLabel: string;
  summary: string;
  topicDiscussions: Array<{
    topic: string;
    summary: string;
    sourceSegmentIds: string[];
  }>;
  proposals: Array<{
    description: string;
    proponent: string;
    statusNote: string;
    sourceSegmentIds: string[];
  }>;
  decisions: Array<{
    description: string;
    sourceSegmentIds: string[];
  }>;
  referrals: Array<{
    description: string;
    assigneeName: string;
    sourceSegmentIds: string[];
  }>;
  registeredActionItems: MinutesExportActionRow[];
  candidateTasks: MinutesExportActionRow[];
  openIssues: Array<{
    description: string;
    sourceSegmentIds: string[];
  }>;
  gapsAndConflicts: Array<{
    kindLabel: string;
    description: string;
    sourceSegmentIds: string[];
  }>;
  exportedAtFormatted: string;
}

export function slugifyFileName(title: string): string {
  const normalized = title
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return normalized || 'reuniao';
}

export function buildMinutesExportData(input: MinutesExportInput): MinutesExportData {
  const { meeting, minutes, isDirty = false } = input;
  const snap = minutes.metadataSnapshot;

  // Escopo estrito na reunião selecionada
  const meetingParticipants = input.participants.filter(
    (p) => p.meetingId === meeting.id
  );
  const meetingActionItems = input.actionItems.filter(
    (a) => a.meetingId === meeting.id
  );

  const confirmedParticipants =
    snap?.confirmedParticipants && snap.confirmedParticipants.length > 0
      ? snap.confirmedParticipants
      : meetingParticipants
          .filter((p) => p.attendanceStatus !== 'absent')
          .map((p) => (p.role ? `${p.name} (${p.role})` : p.name));

  const startTimeLabel =
    snap?.startTime ??
    (meeting.startedAt
      ? new Intl.DateTimeFormat('pt-BR', {
          hour: '2-digit',
          minute: '2-digit',
        }).format(new Date(meeting.startedAt))
      : 'a definir');

  const endTimeLabel =
    snap?.endTime ??
    (meeting.endedAt
      ? new Intl.DateTimeFormat('pt-BR', {
          hour: '2-digit',
          minute: '2-digit',
        }).format(new Date(meeting.endedAt))
      : 'a definir');

  const durationLabel =
    snap?.durationSummary ??
    (meeting.durationSeconds > 0
      ? formatDurationSummary(meeting.durationSeconds)
      : 'a definir');

  const isExplicitlyApproved = minutes.approvalStatus === 'aprovada';
  const isDraftUnapproved = !isExplicitlyApproved || isDirty;

  const approvalBadgeText = isDraftUnapproved
    ? 'MINUTA — não aprovada'
    : 'ATA APROVADA';

  let approvalDetailText = 'Minuta aguardando revisão e aprovação explícita.';
  if (isExplicitlyApproved && isDirty) {
    approvalDetailText =
      'MINUTA — não aprovada (há alterações locais ainda não salvas nem reaprovadas após a última aprovação).';
  } else if (isExplicitlyApproved && !isDirty) {
    const when = minutes.approvedAt ? formatDateTimeBr(minutes.approvedAt) : 'data não informada';
    const who = minutes.approvedBy?.trim() || 'responsável não identificado';
    approvalDetailText = `Aprovada explicitamente em ${when} por ${who}.`;
  }

  const topicDiscussions =
    minutes.topicDiscussions && minutes.topicDiscussions.length > 0
      ? minutes.topicDiscussions.map((t) => ({
          topic: t.topic || 'Assunto sem título',
          summary: t.summary || '—',
          sourceSegmentIds: t.sourceSegmentIds ?? [],
        }))
      : minutes.keyPoints.map((kp, i) => ({
          topic: `Tópico ${i + 1}`,
          summary: kp,
          sourceSegmentIds: [] as string[],
        }));

  const proposals = (minutes.proposals ?? []).map((p) => ({
    description: p.description,
    proponent: p.proponent?.trim() || 'a definir',
    statusNote: p.statusNote?.trim() || 'Em análise',
    sourceSegmentIds: p.sourceSegmentIds ?? [],
  }));

  const decisions =
    minutes.structuredDecisions && minutes.structuredDecisions.length > 0
      ? minutes.structuredDecisions.map((d) => ({
          description: d.description,
          sourceSegmentIds: d.sourceSegmentIds ?? [],
        }))
      : minutes.decisions.map((d) => ({
          description: d,
          sourceSegmentIds: [] as string[],
        }));

  const referrals = (minutes.referrals ?? []).map((r) => ({
    description: r.description,
    assigneeName: r.assigneeName?.trim() || 'a definir',
    sourceSegmentIds: r.sourceSegmentIds ?? [],
  }));

  const registeredActionItems: MinutesExportActionRow[] = meetingActionItems.map(
    (act) => ({
      source: 'registered',
      title: act.title,
      description: act.description || '',
      assigneeName: act.assigneeName?.trim() || 'a definir',
      dueDateLabel: act.dueDate ? formatDateBr(act.dueDate) : 'a definir',
      dueDateRawLabel: act.dueDateRaw ?? null,
      priorityLabel: getActionPriorityLabel(act.priority),
      statusLabel: getActionStatusLabel(act.status),
      sourceSegmentIds: act.evidenceSegmentIds ?? [],
    })
  );

  const candidateTasks: MinutesExportActionRow[] = (minutes.tasks ?? []).map(
    (t) => ({
      source: 'candidate',
      title: t.title,
      description: t.description || '',
      assigneeName: t.assigneeName?.trim() || 'a definir',
      dueDateLabel: t.dueDateAbsolute ? formatDateBr(t.dueDateAbsolute) : 'a definir',
      dueDateRawLabel: t.dueDateRaw ?? null,
      priorityLabel: getActionPriorityLabel(t.priority),
      statusLabel: t.approvedActionItemId
        ? 'Vinculada ao Plano de ação'
        : 'Pendente de aprovação',
      sourceSegmentIds: t.sourceSegmentIds ?? [],
    })
  );

  const openIssues = (minutes.openIssues ?? []).map((o) => ({
    description: o.description,
    sourceSegmentIds: o.sourceSegmentIds ?? [],
  }));

  const gapsAndConflicts = (minutes.gapsAndConflicts ?? []).map((g) => ({
    kindLabel:
      g.kind === 'conflito'
        ? 'CONFLITO'
        : g.kind === 'ambiguidade'
          ? 'AMBIGUIDADE'
          : 'LACUNA',
    description: g.description,
    sourceSegmentIds: g.sourceSegmentIds ?? [],
  }));

  return {
    meetingId: meeting.id,
    title: snap?.title || meeting.title,
    dateFormatted: formatDateTimeBr(snap?.date || meeting.scheduledAt),
    startTimeLabel,
    endTimeLabel,
    durationLabel,
    modalityLabel: getModalityLabel(snap?.modality || meeting.modality),
    confirmedParticipants,
    objective: snap?.objective || meeting.objective || 'a definir',
    agendaItems:
      snap?.agendaItems && snap.agendaItems.length > 0
        ? snap.agendaItems
        : meeting.agendaItems,
    isDraftUnapproved,
    hasUnsavedEdits: isDirty,
    approvalBadgeText,
    approvalDetailText,
    approvedAtFormatted:
      !isDraftUnapproved && minutes.approvedAt
        ? formatDateTimeBr(minutes.approvedAt)
        : 'Pendente de aprovação explícita',
    approvedByLabel:
      !isDraftUnapproved && minutes.approvedBy?.trim()
        ? minutes.approvedBy.trim()
        : 'a definir',
    updatedAtFormatted: formatDateTimeBr(minutes.updatedAt),
    modelUsedLabel: minutes.modelUsed || 'Registro manual / edição local',
    summary: minutes.summary || '',
    topicDiscussions,
    proposals,
    decisions,
    referrals,
    registeredActionItems,
    candidateTasks,
    openIssues,
    gapsAndConflicts,
    exportedAtFormatted: formatDateTimeBr(new Date().toISOString()),
  };
}

export function renderMinutesToMarkdown(data: MinutesExportData): string {
  const lines: string[] = [];

  if (data.isDraftUnapproved) {
    lines.push(`> **AVISO: ${data.approvalBadgeText}**`);
    lines.push(`> ${data.approvalDetailText}`);
    lines.push('');
  }

  lines.push(`# Ata de Reunião — ${data.title}`);
  lines.push('');
  lines.push('## Metadados da Reunião');
  lines.push(`- **Situação da ata**: ${data.approvalBadgeText}`);
  lines.push(`- **Data**: ${data.dateFormatted}`);
  lines.push(
    `- **Horários**: Início ${data.startTimeLabel} | Término ${data.endTimeLabel} | Duração ${data.durationLabel}`
  );
  lines.push(`- **Modalidade**: ${data.modalityLabel}`);
  lines.push(
    `- **Participantes confirmados**: ${
      data.confirmedParticipants.length > 0
        ? data.confirmedParticipants.join(', ')
        : 'a definir'
    }`
  );
  lines.push(`- **Objetivo**: ${data.objective}`);
  lines.push(`- **Última atualização da ata**: ${data.updatedAtFormatted}`);
  lines.push(`- **Origem / Modelo**: ${data.modelUsedLabel}`);
  lines.push('');

  lines.push('## Pauta');
  if (data.agendaItems.length > 0) {
    data.agendaItems.forEach((item, idx) => lines.push(`${idx + 1}. ${item}`));
  } else {
    lines.push('_Nenhum tópico de pauta registrado._');
  }
  lines.push('');

  lines.push('## Resumo Executivo');
  lines.push(data.summary || '_Sem resumo registrado._');
  lines.push('');

  lines.push('## Discussão por Assunto');
  if (data.topicDiscussions.length > 0) {
    data.topicDiscussions.forEach((t) => {
      const refs = t.sourceSegmentIds.length
        ? ` _(Segmentos: ${t.sourceSegmentIds.join(', ')})_`
        : '';
      lines.push(`- **${t.topic}**: ${t.summary}${refs}`);
    });
  } else {
    lines.push('_Nenhuma discussão por assunto registrada._');
  }
  lines.push('');

  lines.push('## Propostas (em debate / não vinculantes)');
  if (data.proposals.length > 0) {
    data.proposals.forEach((p) => {
      const refs = p.sourceSegmentIds.length
        ? ` _(Segmentos: ${p.sourceSegmentIds.join(', ')})_`
        : '';
      lines.push(
        `- ${p.description} (Proponente: ${p.proponent} · Situação: ${p.statusNote})${refs}`
      );
    });
  } else {
    lines.push('_Nenhuma proposta registrada._');
  }
  lines.push('');

  lines.push('## Decisões');
  if (data.decisions.length > 0) {
    data.decisions.forEach((d, idx) => {
      const refs = d.sourceSegmentIds.length
        ? ` _(Segmentos: ${d.sourceSegmentIds.join(', ')})_`
        : '';
      lines.push(`${idx + 1}. ${d.description}${refs}`);
    });
  } else {
    lines.push('_Nenhuma decisão explícita registrada._');
  }
  lines.push('');

  lines.push('## Encaminhamentos');
  if (data.referrals.length > 0) {
    data.referrals.forEach((r) => {
      const refs = r.sourceSegmentIds.length
        ? ` _(Segmentos: ${r.sourceSegmentIds.join(', ')})_`
        : '';
      lines.push(`- ${r.description} (Responsável: ${r.assigneeName})${refs}`);
    });
  } else {
    lines.push('_Nenhum encaminhamento registrado._');
  }
  lines.push('');

  lines.push('## Plano de Ação');
  lines.push('### Tarefas Cadastradas no Plano de Ação desta Reunião');
  if (data.registeredActionItems.length > 0) {
    lines.push('| Tarefa | Responsável | Prazo | Prioridade | Status |');
    lines.push('| --- | --- | --- | --- | --- |');
    data.registeredActionItems.forEach((row) => {
      lines.push(
        `| ${row.title.replace(/\|/g, '/')} | ${row.assigneeName.replace(/\|/g, '/')} | ${row.dueDateLabel} | ${row.priorityLabel} | ${row.statusLabel} |`
      );
    });
  } else {
    lines.push('_Nenhuma tarefa cadastrada no Plano de ação para esta reunião._');
  }
  lines.push('');

  lines.push('### Tarefas Identificadas na Ata (Revisão / Triagem)');
  if (data.candidateTasks.length > 0) {
    data.candidateTasks.forEach((t) => {
      const refs = t.sourceSegmentIds.length
        ? ` _(Segmentos: ${t.sourceSegmentIds.join(', ')})_`
        : '';
      lines.push(
        `- **${t.title}** — Responsável: ${t.assigneeName} · Prazo citado: ${t.dueDateRawLabel || 'a definir'} · Data absoluta: ${t.dueDateLabel} · Prioridade: ${t.priorityLabel} · Situação: ${t.statusLabel}${refs}`
      );
    });
  } else {
    lines.push('_Nenhuma tarefa identificada na ata._');
  }
  lines.push('');

  lines.push('## Pendências e Lacunas');
  lines.push('### Pendências em Aberto');
  if (data.openIssues.length > 0) {
    data.openIssues.forEach((o) => {
      const refs = o.sourceSegmentIds.length
        ? ` _(Segmentos: ${o.sourceSegmentIds.join(', ')})_`
        : '';
      lines.push(`- ${o.description}${refs}`);
    });
  } else {
    lines.push('_Nenhuma pendência em aberto registrada._');
  }
  lines.push('');

  lines.push('### Lacunas, Conflitos e Ambiguidades');
  if (data.gapsAndConflicts.length > 0) {
    data.gapsAndConflicts.forEach((g) => {
      const refs = g.sourceSegmentIds.length
        ? ` _(Segmentos: ${g.sourceSegmentIds.join(', ')})_`
        : '';
      lines.push(`- **[${g.kindLabel}]** ${g.description}${refs}`);
    });
  } else {
    lines.push('_Nenhuma lacuna ou conflito sinalizado._');
  }
  lines.push('');

  lines.push('## Campos de Aprovação');
  lines.push(`- **Estado documental**: ${data.approvalBadgeText}`);
  lines.push(`- **Detalhe da validação**: ${data.approvalDetailText}`);
  lines.push(`- **Aprovado por**: ${data.approvedByLabel}`);
  lines.push(`- **Data/hora da aprovação**: ${data.approvedAtFormatted}`);
  lines.push(`- **Exportado em**: ${data.exportedAtFormatted}`);
  lines.push('');

  return lines.join('\n');
}

function makeDocxSectionHeading(text: string): Paragraph {
  return new Paragraph({
    heading: HeadingLevel.HEADING_2,
    spacing: { before: 260, after: 100 },
    border: {
      bottom: { color: 'CBD5E1', space: 4, style: BorderStyle.SINGLE, size: 6 },
    },
    children: [
      new TextRun({
        text: text.toUpperCase(),
        bold: true,
        size: 22,
        color: '1E293B',
      }),
    ],
  });
}

function makeDocxCell(
  text: string,
  options?: { bold?: boolean; fill?: string; widthPct?: number; color?: string }
): TableCell {
  return new TableCell({
    width: options?.widthPct
      ? { size: options.widthPct, type: WidthType.PERCENTAGE }
      : undefined,
    shading: options?.fill
      ? { type: ShadingType.CLEAR, color: 'auto', fill: options.fill }
      : undefined,
    margins: { top: 90, bottom: 90, left: 120, right: 120 },
    children: [
      new Paragraph({
        spacing: { before: 0, after: 0 },
        children: [
          new TextRun({
            text,
            bold: options?.bold ?? false,
            size: 19,
            color: options?.color ?? '1F2937',
          }),
        ],
      }),
    ],
  });
}

export async function exportMinutesAsDocxBlob(
  data: MinutesExportData
): Promise<Blob> {
  const children: Array<Paragraph | Table> = [];

  if (data.isDraftUnapproved) {
    children.push(
      new Table({
        width: { size: 100, type: WidthType.PERCENTAGE },
        rows: [
          new TableRow({
            children: [
              new TableCell({
                shading: { type: ShadingType.CLEAR, color: 'auto', fill: 'FEF3C7' },
                margins: { top: 120, bottom: 120, left: 160, right: 160 },
                borders: {
                  top: { style: BorderStyle.SINGLE, size: 8, color: 'D97706' },
                  bottom: { style: BorderStyle.SINGLE, size: 8, color: 'D97706' },
                  left: { style: BorderStyle.SINGLE, size: 18, color: 'D97706' },
                  right: { style: BorderStyle.SINGLE, size: 8, color: 'D97706' },
                },
                children: [
                  new Paragraph({
                    spacing: { before: 0, after: 40 },
                    children: [
                      new TextRun({
                        text: data.approvalBadgeText,
                        bold: true,
                        size: 22,
                        color: '92400E',
                      }),
                    ],
                  }),
                  new Paragraph({
                    spacing: { before: 0, after: 0 },
                    children: [
                      new TextRun({
                        text: data.approvalDetailText,
                        size: 18,
                        color: '78350F',
                      }),
                    ],
                  }),
                ],
              }),
            ],
          }),
        ],
      })
    );
  }

  children.push(
    new Paragraph({
      heading: HeadingLevel.HEADING_1,
      spacing: { before: 180, after: 80 },
      children: [
        new TextRun({
          text: `Ata de Reunião — ${data.title}`,
          bold: true,
          size: 30,
          color: '0F172A',
        }),
      ],
    })
  );

  children.push(
    new Paragraph({
      spacing: { before: 0, after: 160 },
      children: [
        new TextRun({
          text: `Situação: ${data.approvalBadgeText} · Reunião ID: ${data.meetingId}`,
          size: 18,
          color: data.isDraftUnapproved ? 'B45309' : '047857',
          bold: true,
        }),
      ],
    })
  );

  // Tabela de metadados
  children.push(makeDocxSectionHeading('Identificação e Metadados'));
  const metadataRows: Array<[string, string]> = [
    ['Título', data.title],
    ['Data', data.dateFormatted],
    [
      'Horários e duração',
      `Início: ${data.startTimeLabel} | Término: ${data.endTimeLabel} | Duração: ${data.durationLabel}`,
    ],
    ['Modalidade', data.modalityLabel],
    [
      'Participantes confirmados',
      data.confirmedParticipants.length > 0
        ? data.confirmedParticipants.join(', ')
        : 'a definir',
    ],
    ['Objetivo', data.objective],
    ['Origem / Modelo', data.modelUsedLabel],
  ];

  children.push(
    new Table({
      width: { size: 100, type: WidthType.PERCENTAGE },
      rows: metadataRows.map(
        ([label, value]) =>
          new TableRow({
            children: [
              makeDocxCell(label, { bold: true, fill: 'F1F5F9', widthPct: 28 }),
              makeDocxCell(value, { widthPct: 72 }),
            ],
          })
      ),
    })
  );

  // Pauta
  children.push(makeDocxSectionHeading('Pauta'));
  if (data.agendaItems.length > 0) {
    data.agendaItems.forEach((item, idx) => {
      children.push(
        new Paragraph({
          spacing: { before: 40, after: 40 },
          children: [new TextRun({ text: `${idx + 1}. ${item}`, size: 20 })],
        })
      );
    });
  } else {
    children.push(
      new Paragraph({
        children: [
          new TextRun({ text: 'Nenhum tópico de pauta registrado.', italics: true, size: 19, color: '64748B' }),
        ],
      })
    );
  }

  // Resumo
  children.push(makeDocxSectionHeading('Resumo Executivo'));
  children.push(
    new Paragraph({
      spacing: { before: 40, after: 80 },
      children: [
        new TextRun({
          text: data.summary || 'Sem resumo registrado.',
          size: 20,
          italics: !data.summary,
          color: data.summary ? '1E293B' : '64748B',
        }),
      ],
    })
  );

  // Discussão por assunto
  children.push(makeDocxSectionHeading('Discussão por Assunto'));
  if (data.topicDiscussions.length > 0) {
    data.topicDiscussions.forEach((topic) => {
      children.push(
        new Paragraph({
          spacing: { before: 80, after: 30 },
          children: [new TextRun({ text: topic.topic, bold: true, size: 20, color: '0F172A' })],
        })
      );
      children.push(
        new Paragraph({
          spacing: { before: 0, after: 60 },
          children: [
            new TextRun({ text: topic.summary, size: 19, color: '334155' }),
            ...(topic.sourceSegmentIds.length > 0
              ? [
                  new TextRun({
                    text: ` [Segmentos: ${topic.sourceSegmentIds.join(', ')}]`,
                    size: 16,
                    color: '64748B',
                    italics: true,
                  }),
                ]
              : []),
          ],
        })
      );
    });
  } else {
    children.push(
      new Paragraph({
        children: [
          new TextRun({ text: 'Nenhuma discussão por assunto registrada.', italics: true, size: 19, color: '64748B' }),
        ],
      })
    );
  }

  // Propostas
  children.push(makeDocxSectionHeading('Propostas (em debate)'));
  if (data.proposals.length > 0) {
    data.proposals.forEach((p, idx) => {
      children.push(
        new Paragraph({
          spacing: { before: 40, after: 50 },
          children: [
            new TextRun({ text: `${idx + 1}. ${p.description} `, size: 20 }),
            new TextRun({
              text: `(Proponente: ${p.proponent} · Situação: ${p.statusNote})`,
              size: 18,
              color: '475569',
              italics: true,
            }),
          ],
        })
      );
    });
  } else {
    children.push(
      new Paragraph({
        children: [
          new TextRun({ text: 'Nenhuma proposta registrada.', italics: true, size: 19, color: '64748B' }),
        ],
      })
    );
  }

  // Decisões
  children.push(makeDocxSectionHeading('Decisões'));
  if (data.decisions.length > 0) {
    data.decisions.forEach((dec, idx) => {
      children.push(
        new Paragraph({
          spacing: { before: 50, after: 50 },
          children: [
            new TextRun({ text: `${idx + 1}. ${dec.description}`, bold: true, size: 20, color: '0F172A' }),
            ...(dec.sourceSegmentIds.length > 0
              ? [
                  new TextRun({
                    text: ` [Segmentos: ${dec.sourceSegmentIds.join(', ')}]`,
                    size: 16,
                    color: '64748B',
                    italics: true,
                  }),
                ]
              : []),
          ],
        })
      );
    });
  } else {
    children.push(
      new Paragraph({
        children: [
          new TextRun({ text: 'Nenhuma decisão explícita registrada.', italics: true, size: 19, color: '64748B' }),
        ],
      })
    );
  }

  // Encaminhamentos
  children.push(makeDocxSectionHeading('Encaminhamentos'));
  if (data.referrals.length > 0) {
    data.referrals.forEach((ref, idx) => {
      children.push(
        new Paragraph({
          spacing: { before: 40, after: 40 },
          children: [
            new TextRun({ text: `${idx + 1}. ${ref.description} `, size: 20 }),
            new TextRun({
              text: `(Responsável: ${ref.assigneeName})`,
              size: 18,
              color: '475569',
            }),
          ],
        })
      );
    });
  } else {
    children.push(
      new Paragraph({
        children: [
          new TextRun({ text: 'Nenhum encaminhamento registrado.', italics: true, size: 19, color: '64748B' }),
        ],
      })
    );
  }

  // Plano de ação
  children.push(makeDocxSectionHeading('Plano de Ação'));
  const combinedRows = [
    ...data.registeredActionItems.map((r) => ({ ...r, originLabel: 'Plano de ação' })),
    ...data.candidateTasks.map((r) => ({ ...r, originLabel: 'Ata (triagem)' })),
  ];

  if (combinedRows.length > 0) {
    children.push(
      new Table({
        width: { size: 100, type: WidthType.PERCENTAGE },
        rows: [
          new TableRow({
            tableHeader: true,
            children: [
              makeDocxCell('Tarefa', { bold: true, fill: 'E2E8F0', widthPct: 32 }),
              makeDocxCell('Responsável', { bold: true, fill: 'E2E8F0', widthPct: 20 }),
              makeDocxCell('Prazo', { bold: true, fill: 'E2E8F0', widthPct: 16 }),
              makeDocxCell('Prioridade', { bold: true, fill: 'E2E8F0', widthPct: 14 }),
              makeDocxCell('Status / Origem', { bold: true, fill: 'E2E8F0', widthPct: 18 }),
            ],
          }),
          ...combinedRows.map(
            (row) =>
              new TableRow({
                children: [
                  makeDocxCell(
                    row.description ? `${row.title} — ${row.description}` : row.title,
                    { widthPct: 32 }
                  ),
                  makeDocxCell(row.assigneeName, { widthPct: 20 }),
                  makeDocxCell(
                    row.dueDateRawLabel && row.dueDateRawLabel !== row.dueDateLabel
                      ? `${row.dueDateLabel} (${row.dueDateRawLabel})`
                      : row.dueDateLabel,
                    { widthPct: 16 }
                  ),
                  makeDocxCell(row.priorityLabel, { widthPct: 14 }),
                  makeDocxCell(`${row.statusLabel} · ${row.originLabel}`, { widthPct: 18 }),
                ],
              })
          ),
        ],
      })
    );
  } else {
    children.push(
      new Paragraph({
        children: [
          new TextRun({ text: 'Nenhuma tarefa registrada ou identificada para esta reunião.', italics: true, size: 19, color: '64748B' }),
        ],
      })
    );
  }

  // Pendências e Lacunas
  children.push(makeDocxSectionHeading('Pendências, Lacunas e Conflitos'));
  if (data.openIssues.length === 0 && data.gapsAndConflicts.length === 0) {
    children.push(
      new Paragraph({
        children: [
          new TextRun({ text: 'Nenhuma pendência, lacuna ou conflito registrado.', italics: true, size: 19, color: '64748B' }),
        ],
      })
    );
  } else {
    data.openIssues.forEach((o, idx) => {
      children.push(
        new Paragraph({
          spacing: { before: 40, after: 40 },
          children: [new TextRun({ text: `Pendência ${idx + 1}: ${o.description}`, size: 19 })],
        })
      );
    });
    data.gapsAndConflicts.forEach((g) => {
      children.push(
        new Paragraph({
          spacing: { before: 40, after: 40 },
          children: [
            new TextRun({ text: `[${g.kindLabel}] `, bold: true, size: 19, color: 'B45309' }),
            new TextRun({ text: g.description, size: 19 }),
          ],
        })
      );
    });
  }

  // Campos de aprovação
  children.push(makeDocxSectionHeading('Aprovação e Validação'));
  children.push(
    new Table({
      width: { size: 100, type: WidthType.PERCENTAGE },
      rows: [
        new TableRow({
          children: [
            makeDocxCell('Estado documental', { bold: true, fill: 'F8FAFC', widthPct: 32 }),
            makeDocxCell(data.approvalBadgeText, {
              bold: true,
              widthPct: 68,
              color: data.isDraftUnapproved ? 'B45309' : '047857',
            }),
          ],
        }),
        new TableRow({
          children: [
            makeDocxCell('Observação de validação', { bold: true, fill: 'F8FAFC', widthPct: 32 }),
            makeDocxCell(data.approvalDetailText, { widthPct: 68 }),
          ],
        }),
        new TableRow({
          children: [
            makeDocxCell('Aprovado por', { bold: true, fill: 'F8FAFC', widthPct: 32 }),
            makeDocxCell(data.approvedByLabel, { widthPct: 68 }),
          ],
        }),
        new TableRow({
          children: [
            makeDocxCell('Data e hora da aprovação', { bold: true, fill: 'F8FAFC', widthPct: 32 }),
            makeDocxCell(data.approvedAtFormatted, { widthPct: 68 }),
          ],
        }),
        new TableRow({
          children: [
            makeDocxCell('Exportado em', { bold: true, fill: 'F8FAFC', widthPct: 32 }),
            makeDocxCell(data.exportedAtFormatted, { widthPct: 68 }),
          ],
        }),
      ],
    })
  );

  const doc = new Document({
    title: `Ata — ${data.title}`,
    description: `Ata estruturada da reunião ${data.title} (${data.approvalBadgeText})`,
    creator: 'Meeting AI — Assistente Inteligente de Reuniões',
    sections: [
      {
        headers: {
          default: new Header({
            children: [
              new Paragraph({
                alignment: AlignmentType.RIGHT,
                children: [
                  new TextRun({
                    text: data.isDraftUnapproved
                      ? `${data.title} · MINUTA — NÃO APROVADA`
                      : `${data.title} · ATA APROVADA`,
                    size: 16,
                    color: data.isDraftUnapproved ? 'B45309' : '64748B',
                    bold: data.isDraftUnapproved,
                  }),
                ],
              }),
            ],
          }),
        },
        footers: {
          default: new Footer({
            children: [
              new Paragraph({
                alignment: AlignmentType.CENTER,
                children: [
                  new TextRun({
                    text: 'Meeting AI · Página ',
                    size: 16,
                    color: '64748B',
                  }),
                  new TextRun({
                    children: [PageNumber.CURRENT],
                    size: 16,
                    color: '64748B',
                  }),
                  new TextRun({
                    text: ' de ',
                    size: 16,
                    color: '64748B',
                  }),
                  new TextRun({
                    children: [PageNumber.TOTAL_PAGES],
                    size: 16,
                    color: '64748B',
                  }),
                ],
              }),
            ],
          }),
        },
        children,
      },
    ],
  });

  return Packer.toBlob(doc);
}

export function downloadBlobFile(fileName: string, blob: Blob): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}
