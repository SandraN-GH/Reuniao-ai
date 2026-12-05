import type { Meeting, MeetingMinutes, Participant, TranscriptSegment } from '../models';
import { formatDateTimeBr, formatDurationClock } from './formatters';

function formatSrtTimestamp(ms: number): string {
  const safe = Math.max(0, Math.floor(ms));
  const hours = Math.floor(safe / 3600000);
  const minutes = Math.floor((safe % 3600000) / 60000);
  const seconds = Math.floor((safe % 60000) / 1000);
  const millis = safe % 1000;
  return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')},${String(millis).padStart(3, '0')}`;
}

function formatVttTimestamp(ms: number): string {
  const safe = Math.max(0, Math.floor(ms));
  const hours = Math.floor(safe / 3600000);
  const minutes = Math.floor((safe % 3600000) / 60000);
  const seconds = Math.floor((safe % 60000) / 1000);
  const millis = safe % 1000;
  return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}.${String(millis).padStart(3, '0')}`;
}

export function hasReliableSegmentTimestamps(
  segments: TranscriptSegment[]
): boolean {
  if (segments.length === 0) return false;
  return segments.some(
    (s) =>
      s.timestampsReliable === true ||
      (typeof s.startMs === 'number' && typeof s.endMs === 'number' && s.endMs > s.startMs)
  );
}

export function exportTranscriptAsTxt(
  meeting: Meeting,
  segments: TranscriptSegment[]
): string {
  const header = [
    `Reunião: ${meeting.title}`,
    `Data: ${formatDateTimeBr(meeting.scheduledAt)}`,
    meeting.importStatus === 'partial'
      ? 'Observação: Importação parcial (nem todos os blocos ou arquivos foram concluídos).'
      : '',
    '--- TRANSCRIÇÃO ---',
    '',
  ].filter(Boolean);

  const lines = segments.map((seg) => {
    const timeLabel = formatDurationClock(seg.timestampSeconds);
    const speaker = seg.speakerName ? `${seg.speakerName}: ` : '';
    const gapPrefix = seg.hasGap ? '[LACUNA] ' : '';
    const inaudibleTag = seg.inaudible ? ' [contém trecho inaudível]' : '';
    return `[${timeLabel}] ${gapPrefix}${speaker}${seg.text}${inaudibleTag}`;
  });

  return [...header, ...lines].join('\n');
}

export function exportTranscriptAsSrt(segments: TranscriptSegment[]): string {
  const valid = segments.filter((s) => s.text.trim().length > 0);
  return valid
    .map((seg, idx) => {
      const startMs =
        typeof seg.startMs === 'number' ? seg.startMs : seg.timestampSeconds * 1000;
      const fallbackEnd = startMs + 3000;
      const endMs =
        typeof seg.endMs === 'number' && seg.endMs > startMs ? seg.endMs : fallbackEnd;
      const speakerPrefix = seg.speakerName ? `${seg.speakerName}: ` : '';
      return `${idx + 1}\n${formatSrtTimestamp(startMs)} --> ${formatSrtTimestamp(endMs)}\n${speakerPrefix}${seg.text}\n`;
    })
    .join('\n');
}

export function exportTranscriptAsVtt(segments: TranscriptSegment[]): string {
  const valid = segments.filter((s) => s.text.trim().length > 0);
  const body = valid
    .map((seg) => {
      const startMs =
        typeof seg.startMs === 'number' ? seg.startMs : seg.timestampSeconds * 1000;
      const fallbackEnd = startMs + 3000;
      const endMs =
        typeof seg.endMs === 'number' && seg.endMs > startMs ? seg.endMs : fallbackEnd;
      const speakerPrefix = seg.speakerName ? `<v ${seg.speakerName}>` : '';
      return `${formatVttTimestamp(startMs)} --> ${formatVttTimestamp(endMs)}\n${speakerPrefix}${seg.text}\n`;
    })
    .join('\n');

  return `WEBVTT\n\n${body}`;
}

export function exportMinutesAsMarkdown(
  meeting: Meeting,
  minutes: MeetingMinutes,
  participants: Participant[]
): string {
  const snap = minutes.metadataSnapshot;
  const confirmed =
    snap?.confirmedParticipants && snap.confirmedParticipants.length > 0
      ? snap.confirmedParticipants.join(', ')
      : participants.filter((p) => p.attendanceStatus !== 'absent').map((p) => (p.role ? `${p.name} (${p.role})` : p.name)).join(', ') || 'a definir';

  const statusText =
    minutes.approvalStatus === 'aprovada'
      ? `Aprovada${minutes.approvedAt ? ` em ${formatDateTimeBr(minutes.approvedAt)}` : ''}${minutes.approvedBy ? ` por ${minutes.approvedBy}` : ''}`
      : 'Minuta (aguardando aprovação explícita)';

  const lines: string[] = [
    `# Ata — ${snap?.title || meeting.title}`,
    '',
    `- **Estado da ata**: ${statusText}`,
    `- **Data**: ${formatDateTimeBr(snap?.date || meeting.scheduledAt)}`,
    `- **Horários**: Início ${snap?.startTime || 'a definir'} | Término ${snap?.endTime || 'a definir'} | Duração ${snap?.durationSummary || 'a definir'}`,
    `- **Modalidade**: ${snap?.modality || meeting.modality}`,
    `- **Participantes confirmados**: ${confirmed}`,
    `- **Objetivo**: ${snap?.objective || meeting.objective || 'a definir'}`,
    '',
    '## Pauta',
    ...(meeting.agendaItems.length > 0
      ? meeting.agendaItems.map((a, idx) => `${idx + 1}. ${a}`)
      : ['_Nenhum tópico de pauta registrado._']),
    '',
    '## Resumo Executivo',
    minutes.summary || '_Sem resumo registrado._',
    '',
    '## Discussão por Assunto',
    ...(minutes.topicDiscussions && minutes.topicDiscussions.length > 0
      ? minutes.topicDiscussions.map(
          (t) =>
            `- **${t.topic}**: ${t.summary}${t.sourceSegmentIds.length ? ` _(Segmentos: ${t.sourceSegmentIds.join(', ')})_` : ''}`
        )
      : minutes.keyPoints.length > 0
        ? minutes.keyPoints.map((kp) => `- ${kp}`)
        : ['_Nenhuma discussão por assunto registrada._']),
    '',
    '## Propostas (em debate / não vinculantes)',
    ...(minutes.proposals && minutes.proposals.length > 0
      ? minutes.proposals.map(
          (p) =>
            `- ${p.description} (Proponente: ${p.proponent || 'a definir'} · Situação: ${p.statusNote})${p.sourceSegmentIds.length ? ` _(Segmentos: ${p.sourceSegmentIds.join(', ')})_` : ''}`
        )
      : ['_Nenhuma proposta registrada._']),
    '',
    '## Decisões',
    ...(minutes.structuredDecisions && minutes.structuredDecisions.length > 0
      ? minutes.structuredDecisions.map(
          (d) =>
            `- ${d.description}${d.sourceSegmentIds.length ? ` _(Segmentos: ${d.sourceSegmentIds.join(', ')})_` : ''}`
        )
      : minutes.decisions.length > 0
        ? minutes.decisions.map((d) => `- ${d}`)
        : ['_Nenhuma decisão explícita registrada._']),
    '',
    '## Encaminhamentos',
    ...(minutes.referrals && minutes.referrals.length > 0
      ? minutes.referrals.map(
          (r) =>
            `- ${r.description} (Responsável: ${r.assigneeName || 'a definir'})${r.sourceSegmentIds.length ? ` _(Segmentos: ${r.sourceSegmentIds.join(', ')})_` : ''}`
        )
      : ['_Nenhum encaminhamento registrado._']),
    '',
    '## Tarefas Identificadas',
    ...(minutes.tasks && minutes.tasks.length > 0
      ? minutes.tasks.map(
          (t) =>
            `- **${t.title}**: ${t.description || t.title} | Responsável: ${t.assigneeName || 'a definir'} | Prazo original: ${t.dueDateRaw || 'a definir'} | Data absoluta: ${t.dueDateAbsolute || 'a definir'}${t.sourceSegmentIds.length ? ` _(Segmentos: ${t.sourceSegmentIds.join(', ')})_` : ''}`
        )
      : ['_Nenhuma tarefa identificada na ata._']),
    '',
    '## Pendências',
    ...(minutes.openIssues && minutes.openIssues.length > 0
      ? minutes.openIssues.map(
          (o) =>
            `- ${o.description}${o.sourceSegmentIds.length ? ` _(Segmentos: ${o.sourceSegmentIds.join(', ')})_` : ''}`
        )
      : ['_Nenhuma pendência em aberto._']),
    '',
    '## Lacunas e Conflitos',
    ...(minutes.gapsAndConflicts && minutes.gapsAndConflicts.length > 0
      ? minutes.gapsAndConflicts.map(
          (g) =>
            `- **[${g.kind.toUpperCase()}]** ${g.description}${g.sourceSegmentIds.length ? ` _(Segmentos: ${g.sourceSegmentIds.join(', ')})_` : ''}`
        )
      : ['_Nenhuma lacuna ou conflito sinalizado._']),
    '',
  ];

  return lines.join('\n');
}

export function exportMinutesAsTxt(
  meeting: Meeting,
  minutes: MeetingMinutes,
  participants: Participant[]
): string {
  const snap = minutes.metadataSnapshot;
  const confirmed =
    snap?.confirmedParticipants && snap.confirmedParticipants.length > 0
      ? snap.confirmedParticipants.join(', ')
      : participants.filter((p) => p.attendanceStatus !== 'absent').map((p) => p.name).join(', ') || 'a definir';

  const statusText =
    minutes.approvalStatus === 'aprovada'
      ? `APROVADA${minutes.approvedAt ? ` em ${formatDateTimeBr(minutes.approvedAt)}` : ''}${minutes.approvedBy ? ` por ${minutes.approvedBy}` : ''}`
      : 'MINUTA (aguardando aprovação)';

  const lines: string[] = [
    `ATA DE REUNIÃO: ${snap?.title || meeting.title}`,
    `Estado: ${statusText}`,
    `Data: ${formatDateTimeBr(snap?.date || meeting.scheduledAt)}`,
    `Horários: Início ${snap?.startTime || 'a definir'} | Término ${snap?.endTime || 'a definir'} | Duração ${snap?.durationSummary || 'a definir'}`,
    `Modalidade: ${snap?.modality || meeting.modality}`,
    `Participantes confirmados: ${confirmed}`,
    `Objetivo: ${snap?.objective || meeting.objective || 'a definir'}`,
    '',
    'RESUMO EXECUTIVO:',
    minutes.summary || 'Sem resumo registrado.',
    '',
    'DISCUSSÃO POR ASSUNTO:',
    ...(minutes.topicDiscussions && minutes.topicDiscussions.length > 0
      ? minutes.topicDiscussions.map((t, i) => `${i + 1}. ${t.topic}: ${t.summary}`)
      : minutes.keyPoints.length > 0
        ? minutes.keyPoints.map((kp, i) => `${i + 1}. ${kp}`)
        : ['Nenhuma discussão registrada.']),
    '',
    'PROPOSTAS:',
    ...(minutes.proposals && minutes.proposals.length > 0
      ? minutes.proposals.map(
          (p, i) => `${i + 1}. ${p.description} [Proponente: ${p.proponent || 'a definir'} | ${p.statusNote}]`
        )
      : ['Nenhuma proposta registrada.']),
    '',
    'DECISÕES:',
    ...(minutes.structuredDecisions && minutes.structuredDecisions.length > 0
      ? minutes.structuredDecisions.map((d, i) => `${i + 1}. ${d.description}`)
      : minutes.decisions.length > 0
        ? minutes.decisions.map((d, i) => `${i + 1}. ${d}`)
        : ['Nenhuma decisão explícita registrada.']),
    '',
    'ENCAMINHAMENTOS:',
    ...(minutes.referrals && minutes.referrals.length > 0
      ? minutes.referrals.map(
          (r, i) => `${i + 1}. ${r.description} [Responsável: ${r.assigneeName || 'a definir'}]`
        )
      : ['Nenhum encaminhamento registrado.']),
    '',
    'TAREFAS:',
    ...(minutes.tasks && minutes.tasks.length > 0
      ? minutes.tasks.map(
          (t, i) =>
            `${i + 1}. ${t.title} | Resp.: ${t.assigneeName || 'a definir'} | Prazo orig.: ${t.dueDateRaw || 'a definir'} | Data abs.: ${t.dueDateAbsolute || 'a definir'}`
        )
      : ['Nenhuma tarefa registrada.']),
    '',
    'PENDÊNCIAS:',
    ...(minutes.openIssues && minutes.openIssues.length > 0
      ? minutes.openIssues.map((o, i) => `${i + 1}. ${o.description}`)
      : ['Nenhuma pendência registrada.']),
    '',
    'LACUNAS E CONFLITOS:',
    ...(minutes.gapsAndConflicts && minutes.gapsAndConflicts.length > 0
      ? minutes.gapsAndConflicts.map(
          (g, i) => `${i + 1}. [${g.kind.toUpperCase()}] ${g.description}`
        )
      : ['Nenhuma lacuna ou conflito sinalizado.']),
  ];

  return lines.join('\n');
}

export function downloadTextFile(
  fileName: string,
  content: string,
  mimeType: string = 'text/plain;charset=utf-8'
): void {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}
