import { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  Check,
  CheckCircle2,
  Edit3,
  FileAudio,
  Loader2,
  Play,
  RefreshCw,
  ShieldCheck,
  Square,
  Trash2,
  Upload,
  WifiOff,
} from 'lucide-react';
import type {
  Meeting,
  Participant,
  ProviderSettings,
  RecordedProviderRuntimeState,
  RecordingFile,
  RecordingFileStatus,
  TranscriptSegment,
} from '../../models';
import { meetingService } from '../../services/meetingService';
import { createRecordedTranscriptionProvider } from '../../services/transcription/ServerRecordedTranscriptionProvider';
import {
  consolidateOverlappingSegment,
  getRecordedProviderDescriptor,
  type PreparedAudioChunk,
  type PreparedRecordingJob,
} from '../../services/transcription/recordedTypes';
import {
  formatBytes,
  formatDurationClock,
  formatMsClock,
  getRecordingStatusLabel,
  getRecordingStatusTextClass,
  getTranscriptionStatusLabel,
  getTranscriptionStatusTextClass,
} from '../../utils/formatters';

const ALLOWED_EXTENSIONS = new Set([
  '.mp3',
  '.wav',
  '.m4a',
  '.ogg',
  '.opus',
  '.mp4',
  '.webm',
]);
const MAX_CLIENT_FILE_BYTES = 150 * 1024 * 1024;
const CHUNK_CONCURRENCY = 2;

export interface QueuedImportFile {
  localId: string;
  file: File;
  objectUrl: string;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  durationSeconds: number | null;
  browserCanDecode: boolean;
  isVideo: boolean;
  status: RecordingFileStatus;
  statusDetail: string;
  errorMessage?: string;
  preparedJob?: PreparedRecordingJob;
  failedChunkIds: string[];
  completedChunkIds: string[];
  totalChunks: number;
  cumulativeStartOffsetMs: number;
}

interface RecordedImportWorkspaceProps {
  title: string;
  objective: string;
  agendaItems: string[];
  scheduledAt: string;
  createCalendarEvent: boolean;
  locationOrLink: string;
  draftParticipants: Array<{ localKey: string; name: string; email: string; role: string }>;
  activeMeeting: Meeting | null;
  savedParticipants: Participant[];
  providerSettings: ProviderSettings;
  recordedRuntime: RecordedProviderRuntimeState | null;
  ffmpegAvailable: boolean;
  onMeetingInitialized: (bundle: {
    meeting: Meeting;
    participants: Participant[];
    recordings: RecordingFile[];
  }) => void;
  onOpenHistory: (meetingId: string) => void;
  onError: (msg: string | null) => void;
  onFeedback: (msg: string | null) => void;
}

function getFileExtension(name: string): string {
  const idx = name.lastIndexOf('.');
  return idx >= 0 ? name.slice(idx).toLowerCase() : '';
}

async function probeClientMedia(file: File): Promise<{
  durationSeconds: number | null;
  browserCanDecode: boolean;
  isVideo: boolean;
}> {
  const ext = getFileExtension(file.name);
  const isVideo =
    file.type.startsWith('video/') || ext === '.mp4' || ext === '.webm';
  const objectUrl = URL.createObjectURL(file);

  return new Promise((resolve) => {
    const el = document.createElement(isVideo ? 'video' : 'audio');
    el.preload = 'metadata';

    const timer = window.setTimeout(() => {
      cleanup();
      resolve({ durationSeconds: null, browserCanDecode: false, isVideo });
    }, 3500);

    const cleanup = () => {
      window.clearTimeout(timer);
      URL.revokeObjectURL(objectUrl);
      el.removeAttribute('src');
      el.load();
    };

    el.onloadedmetadata = () => {
      const dur =
        Number.isFinite(el.duration) && el.duration > 0
          ? Math.round(el.duration)
          : null;
      cleanup();
      resolve({ durationSeconds: dur, browserCanDecode: true, isVideo });
    };

    el.onerror = () => {
      cleanup();
      resolve({ durationSeconds: null, browserCanDecode: false, isVideo });
    };

    el.src = objectUrl;
  });
}

export function RecordedImportWorkspace({
  title,
  objective,
  agendaItems,
  scheduledAt,
  createCalendarEvent,
  locationOrLink,
  draftParticipants,
  activeMeeting,
  savedParticipants,
  providerSettings,
  recordedRuntime,
  ffmpegAvailable,
  onMeetingInitialized,
  onOpenHistory,
  onError,
  onFeedback,
}: RecordedImportWorkspaceProps) {
  const [queue, setQueue] = useState<QueuedImportFile[]>([]);
  const [isDragging, setIsDragging] = useState(false);
  const [retainLocallyOptIn, setRetainLocallyOptIn] = useState(false);
  const [authorizationConfirmed, setAuthorizationConfirmed] = useState(false);

  const [isProcessing, setIsProcessing] = useState(false);
  const [cancelRequested, setCancelRequested] = useState(false);
  const [isOnline, setIsOnline] = useState(
    typeof navigator !== 'undefined' ? navigator.onLine : true
  );

  const [importedSegments, setImportedSegments] = useState<TranscriptSegment[]>([]);
  const [editingSegId, setEditingSegId] = useState<string | null>(null);
  const [editingSegText, setEditingSegText] = useState('');
  const [editingSegSpeaker, setEditingSegSpeaker] = useState('');

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const audioRefs = useRef<Record<string, HTMLAudioElement | null>>({});
  const abortControllerRef = useRef<AbortController | null>(null);
  const cancelFlagRef = useRef(false);
  const queueRef = useRef<QueuedImportFile[]>([]);

  useEffect(() => {
    queueRef.current = queue;
  }, [queue]);

  useEffect(() => {
    const handleOnline = () => setIsOnline(true);
    const handleOffline = () => setIsOnline(false);
    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, []);

  // Revoga ObjectURLs ao desmontar o componente
  useEffect(() => {
    return () => {
      abortControllerRef.current?.abort();
      queueRef.current.forEach((item) => {
        URL.revokeObjectURL(item.objectUrl);
      });
    };
  }, []);

  const descriptor = getRecordedProviderDescriptor(
    providerSettings.recordedProviderId
  );

  const addFilesToQueue = async (fileList: FileList | File[]) => {
    const incoming = Array.from(fileList);
    if (incoming.length === 0) return;
    onError(null);

    const rejectedMessages: string[] = [];
    const accepted: QueuedImportFile[] = [];

    for (const file of incoming) {
      const ext = getFileExtension(file.name);
      if (!ALLOWED_EXTENSIONS.has(ext)) {
        rejectedMessages.push(
          `${file.name}: extensão não suportada (aceitos: MP3, WAV, M4A, OGG/OPUS, MP4, WEBM).`
        );
        continue;
      }
      if (file.size <= 0) {
        rejectedMessages.push(`${file.name}: arquivo vazio (0 bytes).`);
        continue;
      }
      if (file.size > MAX_CLIENT_FILE_BYTES) {
        rejectedMessages.push(
          `${file.name}: excede o limite de 150 MB por arquivo.`
        );
        continue;
      }

      const probe = await probeClientMedia(file);
      // Só aceita quando o navegador decodifica ou o servidor dispõe de FFmpeg para converter/validar
      if (!probe.browserCanDecode && !ffmpegAvailable) {
        rejectedMessages.push(
          `${file.name}: o navegador não conseguiu decodificar este formato e a conversão no servidor (FFmpeg) está indisponível.`
        );
        continue;
      }

      const objectUrl = URL.createObjectURL(file);
      accepted.push({
        localId: `rec_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
        file,
        objectUrl,
        fileName: file.name,
        mimeType: file.type || (ext === '.opus' ? 'audio/ogg' : 'application/octet-stream'),
        sizeBytes: file.size,
        durationSeconds: probe.durationSeconds,
        browserCanDecode: probe.browserCanDecode,
        isVideo: probe.isVideo,
        status: 'pendente',
        statusDetail: probe.browserCanDecode
          ? 'Pronto para validação e envio'
          : 'Aguardando conversão no servidor (FFmpeg)',
        failedChunkIds: [],
        completedChunkIds: [],
        totalChunks: 0,
        cumulativeStartOffsetMs: 0,
      });
    }

    if (accepted.length > 0) {
      setQueue((prev) => [...prev, ...accepted]);
    }
    if (rejectedMessages.length > 0) {
      onError(rejectedMessages.join(' '));
    }
  };

  const handleMoveFile = (index: number, direction: -1 | 1) => {
    if (isProcessing) return;
    const target = index + direction;
    if (target < 0 || target >= queue.length) return;
    setQueue((prev) => {
      const next = [...prev];
      const [item] = next.splice(index, 1);
      next.splice(target, 0, item);
      return next;
    });
  };

  const handleRemoveFile = (localId: string) => {
    if (isProcessing) return;
    setQueue((prev) => {
      const target = prev.find((f) => f.localId === localId);
      if (target) {
        URL.revokeObjectURL(target.objectUrl);
        if (target.preparedJob?.jobId) {
          const prov = createRecordedTranscriptionProvider(
            providerSettings.recordedProviderId
          );
          void prov.cleanupJob(target.preparedJob.jobId);
        }
      }
      return prev.filter((f) => f.localId !== localId);
    });
  };

  const updateQueueItem = (
    localId: string,
    updater: (item: QueuedImportFile) => QueuedImportFile
  ) => {
    setQueue((prev) => prev.map((it) => (it.localId === localId ? updater(it) : it)));
  };

  const ensurePersistedMeeting = async (
    itemsToSave: QueuedImportFile[]
  ): Promise<{ meeting: Meeting; recordings: RecordingFile[] } | null> => {
    if (!title.trim()) {
      onError('Informe o título da reunião antes de iniciar a transcrição dos arquivos.');
      return null;
    }

    const parsedDate = scheduledAt ? new Date(scheduledAt) : new Date();
    const isoScheduled = Number.isNaN(parsedDate.getTime())
      ? new Date().toISOString()
      : parsedDate.toISOString();

    if (!activeMeeting) {
      const bundle = await meetingService.createMeeting({
        title,
        objective,
        agendaItems,
        modality: 'recording_import',
        scheduledAt: isoScheduled,
        status: 'in_progress',
        importStatus: 'partial',
        participants: draftParticipants.map((p) => ({
          name: p.name,
          email: p.email,
          role: p.role,
        })),
        recordings: itemsToSave.map((item, idx) => ({
          id: item.localId,
          fileName: item.fileName,
          mimeType: item.mimeType,
          sizeBytes: item.sizeBytes,
          durationSeconds: item.durationSeconds,
          orderIndex: idx,
          processingStatus: 'pendente',
        })),
        createCalendarEvent,
        locationOrLink,
      });

      onMeetingInitialized({
        meeting: bundle.meeting,
        participants: bundle.participants,
        recordings: bundle.recordings,
      });

      return { meeting: bundle.meeting, recordings: bundle.recordings };
    }

    // Reunião já existente: garante RecordingFile para cada arquivo na fila
    const existingBundle = await meetingService.getMeetingBundle(activeMeeting.id);
    const existingRecs = existingBundle?.recordings ?? [];
    const recordings: RecordingFile[] = [];

    for (let idx = 0; idx < itemsToSave.length; idx++) {
      const item = itemsToSave[idx];
      const found = existingRecs.find((r) => r.id === item.localId);
      if (found) {
        const updated = await meetingService.updateRecordingFile({
          ...found,
          orderIndex: idx,
        });
        recordings.push(updated);
      } else {
        const created = await meetingService.addRecordingFileMetadata(
          activeMeeting.id,
          {
            id: item.localId,
            fileName: item.fileName,
            mimeType: item.mimeType,
            sizeBytes: item.sizeBytes,
            durationSeconds: item.durationSeconds,
            orderIndex: idx,
            processingStatus: item.status,
          }
        );
        recordings.push(created);
      }
    }

    const updatedMeeting = await meetingService.updateMeeting({
      ...activeMeeting,
      title: title.trim(),
      objective: objective.trim(),
      agendaItems,
      modality: 'recording_import',
      scheduledAt: isoScheduled,
    });

    onMeetingInitialized({
      meeting: updatedMeeting,
      participants: existingBundle?.participants ?? savedParticipants,
      recordings,
    });

    return { meeting: updatedMeeting, recordings };
  };

  const runImportPipeline = async (retryOnlyFailed: boolean) => {
    onError(null);
    onFeedback(null);

    if (queue.length === 0) {
      onError('Adicione ao menos um arquivo de áudio ou vídeo antes de iniciar.');
      return;
    }

    if (!authorizationConfirmed) {
      onError(
        `Confirme antes de enviar que todos os participantes autorizaram o processamento em ${descriptor.displayName} (${descriptor.modelId}).`
      );
      return;
    }

    if (!isOnline && !descriptor.isLocal) {
      onError(
        'Sem conexão com a internet. Os arquivos continuam disponíveis localmente para organização e reprodução; conecte-se ou use um servidor local Faster-Whisper.'
      );
      return;
    }

    const ctx = await ensurePersistedMeeting(queue);
    if (!ctx) return;

    const { meeting } = ctx;
    const provider = createRecordedTranscriptionProvider(
      providerSettings.recordedProviderId
    );

    const abortController = new AbortController();
    abortControllerRef.current = abortController;
    cancelFlagRef.current = false;
    setCancelRequested(false);
    setIsProcessing(true);

    // Retenção local opcional (desativada por padrão)
    if (retainLocallyOptIn) {
      for (const item of queue) {
        try {
          await meetingService.saveRetainedMediaBlob({
            recordingId: item.localId,
            meetingId: meeting.id,
            fileName: item.fileName,
            mimeType: item.mimeType,
            sizeBytes: item.sizeBytes,
            blob: item.file,
          });
          const rec = (await meetingService.getMeetingBundle(meeting.id))?.recordings.find(
            (r) => r.id === item.localId
          );
          if (rec) {
            await meetingService.updateRecordingFile({
              ...rec,
              retainedLocally: true,
            });
          }
        } catch {
          // Segue mesmo se cota de IndexedDB limitar retenção local de mídia
        }
      }
    }

    let cumulativeBaseMs = 0;
    let totalDurationKnownSeconds = 0;
    let anyErrorOrPartial = false;

    const currentSnapshot = [...queue];

    for (let idx = 0; idx < currentSnapshot.length; idx++) {
      const item = currentSnapshot[idx];
      const shouldProcessItem = retryOnlyFailed
        ? item.status === 'erro' ||
          item.status === 'parcial' ||
          item.status === 'cancelado' ||
          item.failedChunkIds.length > 0
        : item.status !== 'concluido';

      // Atualiza deslocamento acumulado apenas com durações conhecidas dos arquivos anteriores
      if (!shouldProcessItem) {
        if (typeof item.durationSeconds === 'number' && item.durationSeconds > 0) {
          cumulativeBaseMs += item.durationSeconds * 1000;
          totalDurationKnownSeconds += item.durationSeconds;
        }
        continue;
      }

      if (cancelFlagRef.current) {
        anyErrorOrPartial = true;
        updateQueueItem(item.localId, (it) => ({
          ...it,
          status: 'cancelado',
          statusDetail: 'Envio cancelado antes do processamento deste arquivo.',
        }));
        continue;
      }

      const fileOffsetBaseMs = cumulativeBaseMs;
      let job: PreparedRecordingJob | undefined = item.preparedJob;

      // Etapa 1: Validação, extração de áudio e divisão no servidor
      if (!job) {
        updateQueueItem(item.localId, (it) => ({
          ...it,
          status: item.isVideo ? 'convertendo' : 'validando',
          statusDetail: item.isVideo
            ? 'Validando e extraindo somente áudio no servidor...'
            : 'Validando formato real e dividindo em blocos...',
          errorMessage: undefined,
          cumulativeStartOffsetMs: fileOffsetBaseMs,
        }));

        try {
          job = await provider.prepareFile(item.file, abortController.signal);
          const resolvedDuration =
            job.durationSeconds ?? item.durationSeconds ?? null;

          updateQueueItem(item.localId, (it) => ({
            ...it,
            durationSeconds: resolvedDuration,
            preparedJob: job,
            totalChunks: job!.chunks.length,
            status: 'dividindo',
            statusDetail: `${job!.chunks.length} bloco(s) de áudio preparado(s) (${job!.detectedFormat}).`,
          }));

          const existingRec = (
            await meetingService.getMeetingBundle(meeting.id)
          )?.recordings.find((r) => r.id === item.localId);
          if (existingRec) {
            await meetingService.updateRecordingFile({
              ...existingRec,
              durationSeconds: resolvedDuration,
              chunksTotal: job.chunks.length,
              chunksCompleted: 0,
              providerId: provider.id,
              cumulativeStartOffsetMs: fileOffsetBaseMs,
              processingStatus: 'transcrevendo',
            });
          }
        } catch (err) {
          if (abortController.signal.aborted || cancelFlagRef.current) {
            anyErrorOrPartial = true;
            updateQueueItem(item.localId, (it) => ({
              ...it,
              status: 'cancelado',
              statusDetail: 'Preparo cancelado pelo usuário.',
            }));
            continue;
          }
          anyErrorOrPartial = true;
          const msg =
            err instanceof Error
              ? err.message
              : 'Falha ao validar ou converter o arquivo.';
          updateQueueItem(item.localId, (it) => ({
            ...it,
            status: 'erro',
            statusDetail: 'Arquivo rejeitado ou falha na conversão.',
            errorMessage: msg,
          }));
          const existingRec = (
            await meetingService.getMeetingBundle(meeting.id)
          )?.recordings.find((r) => r.id === item.localId);
          if (existingRec) {
            await meetingService.updateRecordingFile({
              ...existingRec,
              processingStatus: 'erro',
              errorMessage: msg,
            });
          }
          continue;
        }
      }

      if (typeof job.durationSeconds === 'number' && job.durationSeconds > 0) {
        cumulativeBaseMs += job.durationSeconds * 1000;
        totalDurationKnownSeconds += job.durationSeconds;
      } else if (typeof item.durationSeconds === 'number' && item.durationSeconds > 0) {
        cumulativeBaseMs += item.durationSeconds * 1000;
        totalDurationKnownSeconds += item.durationSeconds;
      }

      // Etapa 2: Fila com concorrência limitada para os blocos pendentes/com falha
      const targetChunks: PreparedAudioChunk[] = retryOnlyFailed
        ? job.chunks.filter(
            (c) =>
              item.failedChunkIds.includes(c.chunkId) ||
              !item.completedChunkIds.includes(c.chunkId)
          )
        : job.chunks.filter((c) => !item.completedChunkIds.includes(c.chunkId));

      updateQueueItem(item.localId, (it) => ({
        ...it,
        status: 'transcrevendo',
        statusDetail: `Transcrevendo ${job!.chunks.length} bloco(s) via ${descriptor.modelId}...`,
      }));

      const chunkResults = new Map<
        string,
        Awaited<ReturnType<typeof provider.transcribeChunk>>
      >();
      const failedChunks: Array<{ chunk: PreparedAudioChunk; error: string }> = [];
      const completedSet = new Set<string>(item.completedChunkIds);

      let cursor = 0;
      const worker = async () => {
        while (cursor < targetChunks.length) {
          if (cancelFlagRef.current) break;
          const nextIdx = cursor++;
          const chunk = targetChunks[nextIdx];
          try {
            const res = await provider.transcribeChunk({
              meetingId: meeting.id,
              sourceFileId: item.localId,
              jobId: job!.jobId,
              chunk,
              cumulativeFileBaseMs: fileOffsetBaseMs,
              providerId: provider.id,
              language: 'pt-BR',
              autoDetectLanguage: providerSettings.autoDetectLanguage,
              signal: abortController.signal,
            });
            chunkResults.set(chunk.chunkId, res);
            completedSet.add(chunk.chunkId);
            updateQueueItem(item.localId, (it) => ({
              ...it,
              completedChunkIds: Array.from(completedSet),
              failedChunkIds: it.failedChunkIds.filter((id) => id !== chunk.chunkId),
              statusDetail: `Concluído bloco ${completedSet.size} de ${job!.chunks.length}`,
            }));
          } catch (err) {
            if (abortController.signal.aborted || cancelFlagRef.current) {
              break;
            }
            const msg =
              err instanceof Error ? err.message : 'Erro ao transcrever bloco.';
            failedChunks.push({ chunk, error: msg });
          }
        }
      };

      const workerCount = Math.min(CHUNK_CONCURRENCY, Math.max(1, targetChunks.length));
      await Promise.all(Array.from({ length: workerCount }, () => worker()));

      // Consolida em ordem de bloco e persiste segmentos finais idempotentes no IndexedDB
      const orderedCompleted = job.chunks.filter((c) => chunkResults.has(c.chunkId));
      let previousLastText = '';

      for (let cIdx = 0; cIdx < orderedCompleted.length; cIdx++) {
        const chunk = orderedCompleted[cIdx];
        const res = chunkResults.get(chunk.chunkId)!;
        const isOverlapBoundary = chunk.orderIndex > 0;

        for (let sIdx = 0; sIdx < res.segments.length; sIdx++) {
          const seg = res.segments[sIdx];
          const consolidatedText =
            sIdx === 0 && isOverlapBoundary
              ? consolidateOverlappingSegment(previousLastText, seg.text, true)
              : seg.text;

          if (!consolidatedText) continue;
          previousLastText = consolidatedText;

          const startMs = seg.startMs ?? fileOffsetBaseMs + chunk.startOffsetMs;
          const persisted = await meetingService.addTranscriptSegment({
            id: seg.id,
            meetingId: meeting.id,
            participantId: null,
            speakerName: seg.speakerId || '',
            timestampSeconds: Math.floor(startMs / 1000),
            text: consolidatedText,
            source: 'recorded_import',
            status: 'final',
            recordedProvider: provider.id,
            sourceFileId: item.localId,
            chunkId: chunk.chunkId,
            fileOffsetMs: seg.fileOffsetMs,
            inFileEndMs: seg.inFileEndMs,
            startMs,
            endMs: seg.endMs,
            timestampsReliable: seg.timestampsReliable,
            inaudible: seg.inaudible,
            speakerId: seg.speakerId,
          });

          setImportedSegments((prev) => {
            const exists = prev.some((p) => p.id === persisted.id);
            const next = exists
              ? prev.map((p) => (p.id === persisted.id ? persisted : p))
              : [...prev, persisted];
            return next.sort(
              (a, b) =>
                (a.startMs ?? a.timestampSeconds * 1000) -
                (b.startMs ?? b.timestampSeconds * 1000)
            );
          });
        }
      }

      // Sinaliza lacunas caso blocos tenham falhado
      for (const failed of failedChunks) {
        anyErrorOrPartial = true;
        const gapStartMs = fileOffsetBaseMs + failed.chunk.startOffsetMs;
        const gapEndMs = fileOffsetBaseMs + failed.chunk.endOffsetMs;
        const gapSeg = await meetingService.addTranscriptSegment({
          id: `gap_${item.localId}_${failed.chunk.chunkId}`,
          meetingId: meeting.id,
          participantId: null,
          speakerName: '',
          timestampSeconds: Math.floor(gapStartMs / 1000),
          text: `[Lacuna na transcrição do bloco ${failed.chunk.chunkId}: ${failed.error}]`,
          source: 'recorded_import',
          status: 'final',
          recordedProvider: provider.id,
          sourceFileId: item.localId,
          chunkId: failed.chunk.chunkId,
          fileOffsetMs: failed.chunk.startOffsetMs,
          inFileEndMs: failed.chunk.endOffsetMs,
          startMs: gapStartMs,
          endMs: gapEndMs,
          timestampsReliable: true,
          hasGap: true,
        });
        setImportedSegments((prev) => {
          const exists = prev.some((p) => p.id === gapSeg.id);
          return exists
            ? prev.map((p) => (p.id === gapSeg.id ? gapSeg : p))
            : [...prev, gapSeg];
        });
      }

      const failedIds = failedChunks.map((f) => f.chunk.chunkId);
      const finalFileStatus: RecordingFileStatus = cancelFlagRef.current
        ? completedSet.size > 0
          ? 'parcial'
          : 'cancelado'
        : failedIds.length === 0
          ? 'concluido'
          : completedSet.size > 0
            ? 'parcial'
            : 'erro';

      const firstErr = failedChunks[0]?.error;

      // Limpa temporários do servidor somente se o arquivo concluiu 100% ou foi cancelado
      if (finalFileStatus === 'concluido' || finalFileStatus === 'cancelado') {
        await provider.cleanupJob(job.jobId);
      }

      updateQueueItem(item.localId, (it) => ({
        ...it,
        status: finalFileStatus,
        failedChunkIds: failedIds,
        completedChunkIds: Array.from(completedSet),
        errorMessage: firstErr,
        statusDetail:
          finalFileStatus === 'concluido'
            ? `Concluído (${job!.chunks.length}/${job!.chunks.length} blocos)`
            : finalFileStatus === 'parcial'
              ? `Parcial (${completedSet.size}/${job!.chunks.length} blocos concluídos)`
              : finalFileStatus === 'cancelado'
                ? 'Novos envios cancelados pelo usuário'
                : firstErr || 'Falha ao transcrever arquivo',
      }));

      const recRecord = (
        await meetingService.getMeetingBundle(meeting.id)
      )?.recordings.find((r) => r.id === item.localId);
      if (recRecord) {
        await meetingService.updateRecordingFile({
          ...recRecord,
          processingStatus: finalFileStatus,
          chunksTotal: job.chunks.length,
          chunksCompleted: completedSet.size,
          providerId: provider.id,
          errorMessage: firstErr,
        });
      }
    }

    const updatedMeeting = await meetingService.updateMeeting({
      ...meeting,
      status: anyErrorOrPartial ? 'paused' : 'completed',
      importStatus: anyErrorOrPartial ? 'partial' : 'complete',
      durationSeconds:
        totalDurationKnownSeconds > 0
          ? totalDurationKnownSeconds
          : meeting.durationSeconds,
      endedAt: anyErrorOrPartial ? null : new Date().toISOString(),
    });

    const refreshed = await meetingService.getMeetingBundle(updatedMeeting.id);
    if (refreshed) {
      onMeetingInitialized({
        meeting: refreshed.meeting,
        participants: refreshed.participants,
        recordings: refreshed.recordings,
      });
    }

    setIsProcessing(false);
    if (cancelFlagRef.current) {
      onFeedback(
        'Novos envios cancelados. Segmentos já concluídos foram preservados como importação parcial (solicitações já em trânsito podem ter concluído no provedor).'
      );
    } else if (anyErrorOrPartial) {
      onError(
        'A importação terminou parcialmente porque um ou mais arquivos/blocos falharam. Use "Tentar novamente itens com falha" para reprocessar apenas o que falhou.'
      );
    } else {
      onFeedback(
        `Importação concluída via ${descriptor.displayName} (${descriptor.modelId}). Revise a transcrição abaixo ou abra no Histórico para gerar a ata.`
      );
    }
  };

  const handleCancelNewSubmissions = () => {
    cancelFlagRef.current = true;
    setCancelRequested(true);
    abortControllerRef.current?.abort();
  };

  const handleSeekAudioToSegment = (seg: TranscriptSegment) => {
    if (!seg.sourceFileId || typeof seg.fileOffsetMs !== 'number') return;
    const audioEl = audioRefs.current[seg.sourceFileId];
    if (!audioEl) return;
    audioEl.currentTime = Math.max(0, seg.fileOffsetMs / 1000);
    void audioEl.play().catch(() => {});
  };

  const handleSaveSegEdit = async (seg: TranscriptSegment) => {
    if (!editingSegText.trim()) return;
    const updated = await meetingService.updateTranscriptSegment({
      ...seg,
      text: editingSegText.trim(),
      speakerName: editingSegSpeaker.trim(),
      source: 'manual_edit',
    });
    setImportedSegments((prev) =>
      prev.map((s) => (s.id === updated.id ? updated : s))
    );
    setEditingSegId(null);
  };

  const handleDeleteSeg = async (segId: string) => {
    await meetingService.deleteTranscriptSegment(segId);
    setImportedSegments((prev) => prev.filter((s) => s.id !== segId));
  };

  const hasFailedOrPartial = queue.some(
    (q) =>
      q.status === 'erro' ||
      q.status === 'parcial' ||
      q.status === 'cancelado' ||
      q.failedChunkIds.length > 0
  );

  const totalChunksAll = queue.reduce((acc, q) => acc + q.totalChunks, 0);
  const completedChunksAll = queue.reduce(
    (acc, q) => acc + q.completedChunkIds.length,
    0
  );

  return (
    <div className="space-y-6">
      <section className="rounded-xl border border-[#262B38] bg-[#171A21] p-6 space-y-5">
        <div className="flex flex-col gap-3 border-b border-[#262B38] pb-4 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h3 className="text-base font-semibold text-[#EEF0F6]">
              Importação de reunião gravada
            </h3>
            <p className="mt-0.5 text-xs text-[#9BA3B4]">
              Aceita MP3, WAV, M4A, OGG/OPUS (incluindo áudios exportados manualmente do WhatsApp), MP4 e WEBM (máx. 150 MB por arquivo).
            </p>
          </div>
          <input
            ref={fileInputRef}
            type="file"
            accept=".mp3,.wav,.m4a,.ogg,.opus,.mp4,.webm,audio/*,video/mp4,video/webm"
            multiple
            disabled={isProcessing}
            onChange={(e) => {
              if (e.target.files) {
                void addFilesToQueue(e.target.files);
              }
              e.target.value = '';
            }}
            className="hidden"
          />
          <button
            type="button"
            disabled={isProcessing}
            onClick={() => fileInputRef.current?.click()}
            className="inline-flex h-10 items-center gap-2 rounded-lg border border-[#2B3140] bg-[#1D212B] px-3.5 text-sm font-medium text-[#EEF0F6] hover:bg-[#252A37] disabled:opacity-50 whitespace-nowrap shrink-0"
          >
            <Upload className="h-4 w-4 text-[#818CF8]" aria-hidden="true" />
            <span>Selecionar arquivos</span>
          </button>
        </div>

        {/* Área Drag-and-Drop */}
        <div
          role="button"
          tabIndex={0}
          onClick={() => !isProcessing && fileInputRef.current?.click()}
          onKeyDown={(e) => {
            if ((e.key === 'Enter' || e.key === ' ') && !isProcessing) {
              e.preventDefault();
              fileInputRef.current?.click();
            }
          }}
          onDragOver={(e) => {
            e.preventDefault();
            if (!isProcessing) setIsDragging(true);
          }}
          onDragLeave={() => setIsDragging(false)}
          onDrop={(e) => {
            e.preventDefault();
            setIsDragging(false);
            if (!isProcessing && e.dataTransfer.files) {
              void addFilesToQueue(e.dataTransfer.files);
            }
          }}
          className={`flex w-full cursor-pointer flex-col items-center justify-center rounded-lg border border-dashed px-4 py-7 text-center transition-colors ${
            isDragging
              ? 'border-[#6366F1] bg-[#6366F1]/10'
              : 'border-[#343B4E] bg-[#111318] hover:border-[#6366F1]/60'
          }`}
        >
          <FileAudio className="h-6 w-6 text-[#818CF8]" aria-hidden="true" />
          <span className="mt-2 text-sm font-medium text-[#D1D6E3]">
            Arraste e solte arquivos aqui ou clique para selecionar múltiplos
          </span>
          <span className="mt-1 text-xs text-[#7E8799]">
            O sistema nunca acessa contas do WhatsApp automaticamente; selecione arquivos já exportados. Vídeos MP4/WEBM têm apenas o áudio extraído no servidor (nenhum quadro de vídeo é enviado).
          </span>
        </div>

        {/* Aviso Offline */}
        {!isOnline && (
          <div className="flex items-start gap-2.5 rounded-lg border border-amber-500/35 bg-amber-950/25 px-4 py-3 text-xs text-amber-200">
            <WifiOff className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" aria-hidden="true" />
            <div className="space-y-1">
              <p className="font-medium">Modo offline detectado</p>
              <p>
                Você pode adicionar, reordenar, remover e reproduzir arquivos localmente.{' '}
                {descriptor.isLocal
                  ? 'O provedor local Faster-Whisper está selecionado; se o servidor local estiver acessível na rede, a transcrição poderá ser testada sem nuvem externa.'
                  : 'Provedores em nuvem e a geração de ata via Gemini requerem conexão com a internet.'}
              </p>
            </div>
          </div>
        )}

        {/* Fila de Arquivos */}
        {queue.length > 0 && (
          <div className="space-y-3">
            <div className="flex items-center justify-between text-xs text-[#9BA3B4]">
              <span>Arquivos na ordem de processamento ({queue.length})</span>
              <span className="tabular-nums">
                {totalChunksAll > 0
                  ? `${completedChunksAll} de ${totalChunksAll} bloco(s) concluído(s)`
                  : 'Reordene antes de processar'}
              </span>
            </div>

            {isProcessing && (
              <div className="space-y-1">
                <div className="h-2 w-full overflow-hidden rounded-full bg-[#111318]">
                  {totalChunksAll > 0 ? (
                    <div
                      className="h-full bg-[#6366F1] transition-all duration-300"
                      style={{
                        width: `${Math.round((completedChunksAll / totalChunksAll) * 100)}%`,
                      }}
                    />
                  ) : (
                    <div className="h-full w-1/3 animate-pulse rounded-full bg-[#6366F1]" />
                  )}
                </div>
                <p className="text-[11px] text-[#9BA3B4]">
                  {totalChunksAll > 0
                    ? `Progresso de blocos concluídos: ${completedChunksAll}/${totalChunksAll}`
                    : 'Enviando, validando e preparando áudio no servidor (progresso indeterminado)...'}
                </p>
              </div>
            )}

            <div className="divide-y divide-[#262B38] rounded-lg border border-[#262B38] bg-[#111318]">
              {queue.map((item, idx) => (
                <div key={item.localId} className="p-3.5 space-y-2.5">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                        <span className="font-mono text-xs text-[#818CF8] tabular-nums">
                          #{String(idx + 1).padStart(2, '0')}
                        </span>
                        <p className="text-sm font-medium text-[#EEF0F6] truncate">
                          {item.fileName}
                        </p>
                        <span
                          className={`text-xs font-medium ${getRecordingStatusTextClass(
                            item.status
                          )}`}
                        >
                          · {getRecordingStatusLabel(item.status)}
                        </span>
                      </div>

                      <p className="mt-0.5 text-xs text-[#9BA3B4] tabular-nums">
                        {formatBytes(item.sizeBytes)}
                        {item.durationSeconds !== null
                          ? ` · Duração: ${formatDurationClock(item.durationSeconds)}`
                          : ' · Duração será apurada no servidor'}
                        {' · '}
                        {item.statusDetail}
                      </p>

                      {item.errorMessage && (
                        <p className="mt-1 text-xs text-rose-300">
                          {item.errorMessage}
                        </p>
                      )}
                    </div>

                    <div className="flex items-center gap-1 shrink-0">
                      <button
                        type="button"
                        disabled={isProcessing || idx === 0}
                        onClick={() => handleMoveFile(idx, -1)}
                        aria-label={`Mover ${item.fileName} para cima`}
                        className="p-1.5 text-[#9BA3B4] hover:text-[#EEF0F6] disabled:opacity-30"
                      >
                        <ArrowUp className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        disabled={isProcessing || idx === queue.length - 1}
                        onClick={() => handleMoveFile(idx, 1)}
                        aria-label={`Mover ${item.fileName} para baixo`}
                        className="p-1.5 text-[#9BA3B4] hover:text-[#EEF0F6] disabled:opacity-30"
                      >
                        <ArrowDown className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        disabled={isProcessing}
                        onClick={() => handleRemoveFile(item.localId)}
                        aria-label={`Remover ${item.fileName}`}
                        className="p-1.5 text-[#7E8799] hover:text-rose-400 disabled:opacity-30"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>

                  {/* Player local via ObjectURL temporário */}
                  <div className="space-y-1">
                    <audio
                      ref={(el) => {
                        audioRefs.current[item.localId] = el;
                      }}
                      controls
                      preload="metadata"
                      src={item.objectUrl}
                      className="h-8 w-full"
                    />
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Política de retenção + Provedor separado + Consentimento obrigatório */}
        <div className="rounded-lg border border-[#262B38] bg-[#111318] p-4 space-y-3.5">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <span className="font-medium text-[#EEF0F6]">
              Provedor para arquivos gravados: {descriptor.displayName} (
              <code className="font-mono text-[#818CF8]">{descriptor.modelId}</code>)
            </span>
            <span
              className={`font-medium ${
                recordedRuntime
                  ? getTranscriptionStatusTextClass(recordedRuntime.status)
                  : 'text-[#9BA3B4]'
              }`}
            >
              {recordedRuntime
                ? getTranscriptionStatusLabel(recordedRuntime.status)
                : 'Verificando'}
            </span>
          </div>

          <p className="text-xs text-[#9BA3B4] leading-relaxed">
            Configurado separadamente do streaming ao vivo. Os arquivos temporários extraídos no servidor são excluídos automaticamente ao concluir ou cancelar. Ao recarregar a página, o reprodutor local perde o arquivo temporário, salvo se você autorizar abaixo a cópia local explícita.
          </p>

          <label className="flex items-start gap-2.5 text-xs text-[#D1D6E3] cursor-pointer">
            <input
              type="checkbox"
              disabled={isProcessing}
              checked={retainLocallyOptIn}
              onChange={(e) => setRetainLocallyOptIn(e.target.checked)}
              className="mt-0.5 h-4 w-4 rounded border-[#2B3140] bg-[#171A21] accent-[#6366F1]"
            />
            <span>
              Autorizo opcionalmente reter cópia local deste áudio no IndexedDB do navegador para reprodução após recarregar (desativado por padrão; pode ser apagada no Histórico).
            </span>
          </label>

          <div className="rounded-md border border-[#2B3140] bg-[#171A21] p-3 space-y-2">
            <div className="flex items-start gap-2 text-xs text-[#D1D6E3]">
              <ShieldCheck
                className="mt-0.5 h-4 w-4 shrink-0 text-[#818CF8]"
                aria-hidden="true"
              />
              <p className="leading-relaxed">
                Antes do envio, confirme abaixo que o áudio será processado por{' '}
                <strong>
                  {descriptor.displayName} ({descriptor.modelId})
                </strong>{' '}
                e utilize apenas gravações fictícias ou devidamente autorizadas em aula.
              </p>
            </div>

            <label className="flex items-start gap-2 text-xs text-[#EEF0F6] cursor-pointer pt-1">
              <input
                type="checkbox"
                disabled={isProcessing}
                checked={authorizationConfirmed}
                onChange={(e) => setAuthorizationConfirmed(e.target.checked)}
                className="mt-0.5 h-4 w-4 rounded border-[#2B3140] bg-[#111318] accent-[#6366F1]"
              />
              <span className="leading-relaxed">
                Confirmo que todos os participantes foram informados e autorizaram o envio e a transcrição destas gravações (usando apenas gravações fictícias em aula).
              </span>
            </label>
          </div>

          <div className="flex flex-wrap items-center gap-3 pt-1">
            <button
              type="button"
              disabled={
                isProcessing ||
                queue.length === 0 ||
                !authorizationConfirmed ||
                (!isOnline && !descriptor.isLocal)
              }
              onClick={() => void runImportPipeline(false)}
              className="inline-flex h-10 items-center gap-2 rounded-lg bg-[#6366F1] px-4 text-sm font-medium text-white hover:bg-[#5457E5] disabled:cursor-not-allowed disabled:opacity-45 whitespace-nowrap"
            >
              {isProcessing ? (
                <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
              ) : (
                <Play className="h-4 w-4" aria-hidden="true" />
              )}
              <span>
                {isProcessing
                  ? 'Processando gravações...'
                  : 'Iniciar transcrição dos arquivos'}
              </span>
            </button>

            {isProcessing && (
              <button
                type="button"
                disabled={cancelRequested}
                onClick={handleCancelNewSubmissions}
                className="inline-flex h-10 items-center gap-2 rounded-lg border border-rose-500/40 bg-rose-950/30 px-4 text-sm font-medium text-rose-200 hover:bg-rose-950/55 disabled:opacity-50 whitespace-nowrap"
              >
                <Square className="h-3.5 w-3.5" aria-hidden="true" />
                <span>
                  {cancelRequested
                    ? 'Cancelando novos envios...'
                    : 'Cancelar novos envios'}
                </span>
              </button>
            )}

            {!isProcessing && hasFailedOrPartial && (
              <button
                type="button"
                disabled={!authorizationConfirmed || (!isOnline && !descriptor.isLocal)}
                onClick={() => void runImportPipeline(true)}
                className="inline-flex h-10 items-center gap-2 rounded-lg border border-amber-500/40 bg-amber-950/25 px-4 text-sm font-medium text-amber-200 hover:bg-amber-950/45 disabled:opacity-45 whitespace-nowrap"
              >
                <RefreshCw className="h-4 w-4" aria-hidden="true" />
                <span>Tentar novamente itens com falha</span>
              </button>
            )}
          </div>

          {isProcessing && (
            <p className="text-[11px] text-[#7E8799]">
              Nota: cancelar interrompe novos uploads e blocos pendentes; solicitações já enviadas ao servidor remoto podem não ser canceláveis em voo.
            </p>
          )}
        </div>
      </section>

      {/* Revisão e edição dos segmentos importados */}
      <section className="rounded-xl border border-[#262B38] bg-[#171A21] p-6 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#262B38] pb-3.5">
          <div>
            <h3 className="text-base font-semibold text-[#EEF0F6]">
              Transcrição consolidada ({importedSegments.length})
            </h3>
            <p className="mt-0.5 text-xs text-[#9BA3B4]">
              Exibe tempo acumulado da reunião, posição no arquivo original e vínculo com o reprodutor local.
            </p>
          </div>
          {activeMeeting && (
            <button
              type="button"
              onClick={() => onOpenHistory(activeMeeting.id)}
              className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-[#6366F1]/40 bg-[#6366F1]/15 px-3 text-xs font-medium text-[#C7D2FE] hover:bg-[#6366F1]/25 whitespace-nowrap"
            >
              <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Abrir no Histórico (Ata e Exportação)</span>
            </button>
          )}
        </div>

        {importedSegments.length === 0 ? (
          <p className="rounded-lg border border-[#262B38] bg-[#111318] py-8 text-center text-xs text-[#7E8799]">
            Os segmentos transcritos das gravações importadas aparecerão aqui após o processamento.
          </p>
        ) : (
          <div className="max-h-[460px] space-y-2.5 overflow-y-auto pr-1">
            {importedSegments.map((seg) => {
              const sourceItem = queue.find((q) => q.localId === seg.sourceFileId);
              const canSeek =
                Boolean(sourceItem) &&
                seg.timestampsReliable === true &&
                typeof seg.fileOffsetMs === 'number';

              return (
                <div
                  key={seg.id}
                  className="rounded-lg border border-[#262B38] bg-[#111318] p-3.5 space-y-2"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2 text-xs text-[#9BA3B4] tabular-nums">
                      <span className="font-mono text-[#818CF8]">
                        Acum.: {formatMsClock(seg.startMs ?? seg.timestampSeconds * 1000)}
                      </span>
                      {typeof seg.fileOffsetMs === 'number' && (
                        <span>
                          · Arquivo: {formatMsClock(seg.fileOffsetMs)}
                        </span>
                      )}
                      {sourceItem && (
                        <span className="truncate max-w-[180px]">
                          · {sourceItem.fileName}
                        </span>
                      )}
                      {seg.speakerName && (
                        <span className="font-medium text-[#EEF0F6]">
                          · {seg.speakerName}
                        </span>
                      )}
                      {seg.hasGap && (
                        <span className="inline-flex items-center gap-1 text-amber-400">
                          <AlertTriangle className="h-3 w-3" aria-hidden="true" />
                          Lacuna
                        </span>
                      )}
                    </div>

                    <div className="flex items-center gap-1.5">
                      {canSeek && (
                        <button
                          type="button"
                          onClick={() => handleSeekAudioToSegment(seg)}
                          className="inline-flex h-7 items-center gap-1 rounded border border-[#2B3140] bg-[#171A21] px-2 text-[11px] text-[#C7D2FE] hover:bg-[#222735]"
                        >
                          <Play className="h-3 w-3" aria-hidden="true" />
                          <span>Ouvir trecho</span>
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
                        onClick={() => void handleDeleteSeg(seg.id)}
                        aria-label="Excluir segmento"
                        className="p-1 text-[#7E8799] hover:text-rose-400"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>

                  {editingSegId === seg.id ? (
                    <div className="space-y-2 pt-1">
                      <input
                        type="text"
                        value={editingSegSpeaker}
                        onChange={(e) => setEditingSegSpeaker(e.target.value)}
                        placeholder="Falante / nome (opcional)"
                        className="h-8 w-full rounded border border-[#2B3140] bg-[#171A21] px-2.5 text-xs text-[#EEF0F6]"
                      />
                      <div className="flex gap-2">
                        <input
                          type="text"
                          value={editingSegText}
                          onChange={(e) => setEditingSegText(e.target.value)}
                          className="h-9 flex-1 rounded border border-[#2B3140] bg-[#171A21] px-2.5 text-sm text-[#EEF0F6]"
                        />
                        <button
                          type="button"
                          onClick={() => void handleSaveSegEdit(seg)}
                          className="inline-flex h-9 items-center gap-1 rounded bg-[#6366F1] px-3 text-xs font-medium text-white"
                        >
                          <Check className="h-3.5 w-3.5" />
                          <span>Salvar</span>
                        </button>
                      </div>
                    </div>
                  ) : (
                    <p className="text-sm leading-relaxed text-[#D1D6E3]">
                      {seg.text}
                    </p>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
