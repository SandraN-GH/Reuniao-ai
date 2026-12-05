import type {
  ActionPriority,
  ActionStatus,
  CalendarEventStatus,
  MeetingModality,
  MeetingStatus,
  RecordingFileStatus,
} from '../models';

export function formatDateTimeBr(isoString: string | null | undefined): string {
  if (!isoString) return '—';
  const date = new Date(isoString);
  if (Number.isNaN(date.getTime())) return 'Data inválida';
  return new Intl.DateTimeFormat('pt-BR', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }).format(date);
}

export function formatDateBr(isoString: string | null | undefined): string {
  if (!isoString) return '—';
  const normalized = isoString.length === 10 ? `${isoString}T12:00:00` : isoString;
  const date = new Date(normalized);
  if (Number.isNaN(date.getTime())) return 'Data inválida';
  return new Intl.DateTimeFormat('pt-BR', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  }).format(date);
}

export function formatDurationClock(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const hours = Math.floor(safe / 3600);
  const minutes = Math.floor((safe % 3600) / 60);
  const seconds = safe % 60;
  if (hours > 0) {
    return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
  }
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
}

export function formatMsClock(ms: number | null | undefined): string {
  if (typeof ms !== 'number' || !Number.isFinite(ms) || ms < 0) {
    return '—';
  }
  return formatDurationClock(Math.floor(ms / 1000));
}

export function formatDurationSummary(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  if (safe < 60) return `${safe}s`;
  const hours = Math.floor(safe / 3600);
  const minutes = Math.floor((safe % 3600) / 60);
  if (hours === 0) return `${minutes} min`;
  return `${hours}h ${String(minutes).padStart(2, '0')}m`;
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb.toFixed(1)} KB`;
  const mb = kb / 1024;
  if (mb < 1024) return `${mb.toFixed(1)} MB`;
  return `${(mb / 1024).toFixed(2)} GB`;
}

export function toLocalDateTimeInputValue(date: Date = new Date()): string {
  const offset = date.getTimezoneOffset() * 60000;
  return new Date(date.getTime() - offset).toISOString().slice(0, 16);
}

export function getModalityLabel(modality: MeetingModality): string {
  switch (modality) {
    case 'in_person':
      return 'Presencial';
    case 'online':
      return 'Online';
    case 'recording_import':
      return 'Importação de gravações';
  }
}

export function getMeetingStatusLabel(status: MeetingStatus): string {
  switch (status) {
    case 'draft':
      return 'Rascunho';
    case 'scheduled':
      return 'Agendada';
    case 'in_progress':
      return 'Em andamento';
    case 'paused':
      return 'Pausada';
    case 'completed':
      return 'Concluída';
  }
}

export function getMeetingStatusTextClass(status: MeetingStatus): string {
  switch (status) {
    case 'completed':
      return 'text-emerald-400';
    case 'in_progress':
      return 'text-indigo-300';
    case 'paused':
      return 'text-amber-400';
    case 'scheduled':
      return 'text-sky-300';
    case 'draft':
      return 'text-[#9BA3B4]';
  }
}

export function getActionStatusLabel(status: ActionStatus): string {
  switch (status) {
    case 'pending':
      return 'Pendente';
    case 'in_progress':
      return 'Em andamento';
    case 'completed':
      return 'Concluída';
  }
}

export function getActionPriorityLabel(priority: ActionPriority): string {
  switch (priority) {
    case 'low':
      return 'Baixa';
    case 'medium':
      return 'Média';
    case 'high':
      return 'Alta';
  }
}

export function getCalendarStatusLabel(status: CalendarEventStatus): string {
  switch (status) {
    case 'scheduled':
      return 'Agendado';
    case 'completed':
      return 'Realizado';
    case 'cancelled':
      return 'Cancelado';
  }
}

export function getTranscriptionStatusLabel(
  status:
    | 'nao_configurado'
    | 'pronto'
    | 'conectando'
    | 'indisponivel'
    | 'cota_esgotada'
): string {
  switch (status) {
    case 'nao_configurado':
      return 'Não configurado';
    case 'pronto':
      return 'Pronto';
    case 'conectando':
      return 'Conectando';
    case 'indisponivel':
      return 'Indisponível';
    case 'cota_esgotada':
      return 'Cota esgotada';
  }
}

export function getTranscriptionStatusTextClass(
  status:
    | 'nao_configurado'
    | 'pronto'
    | 'conectando'
    | 'indisponivel'
    | 'cota_esgotada'
): string {
  switch (status) {
    case 'pronto':
      return 'text-emerald-400';
    case 'conectando':
      return 'text-indigo-300';
    case 'nao_configurado':
      return 'text-amber-400';
    case 'cota_esgotada':
      return 'text-rose-400';
    case 'indisponivel':
      return 'text-[#9BA3B4]';
  }
}

export function getRecordingStatusLabel(status: RecordingFileStatus): string {
  switch (status) {
    case 'metadata_only_pending_backend':
      return 'Somente metadados';
    case 'pendente':
      return 'Pendente';
    case 'validando':
      return 'Validando';
    case 'convertendo':
      return 'Extraindo áudio';
    case 'dividindo':
      return 'Dividindo blocos';
    case 'transcrevendo':
      return 'Transcrevendo';
    case 'concluido':
      return 'Concluído';
    case 'parcial':
      return 'Parcial';
    case 'erro':
      return 'Erro';
    case 'cancelado':
      return 'Cancelado';
  }
}

export function getRecordingStatusTextClass(status: RecordingFileStatus): string {
  switch (status) {
    case 'concluido':
      return 'text-emerald-400';
    case 'validando':
    case 'convertendo':
    case 'dividindo':
    case 'transcrevendo':
      return 'text-indigo-300';
    case 'parcial':
    case 'cancelado':
      return 'text-amber-400';
    case 'erro':
      return 'text-rose-400';
    default:
      return 'text-[#9BA3B4]';
  }
}
