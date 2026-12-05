import { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Edit3,
  ExternalLink,
  FileAudio,
  Mic,
  MicOff,
  Pause,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  Save,
  ShieldCheck,
  Square,
  Trash2,
  Upload,
  UserPlus,
} from 'lucide-react';
import type {
  Meeting,
  MeetingModality,
  Participant,
  ProviderSettings,
  RecordedProviderRuntimeState,
  RecordingFile,
  TranscriptSegment,
  TranscriptionProviderRuntimeState,
} from '../../models';
import { aiService } from '../../services/aiService';
import {
  DEFAULT_PROVIDER_SETTINGS,
  meetingService,
} from '../../services/meetingService';
import type { AudioCaptureSource } from '../../services/transcription/audioCapture';
import { createTranscriptionProvider } from '../../services/transcription/providerFactory';
import {
  getProviderDescriptor,
  type ITranscriptionProvider,
  type TranscriptionGapNotice,
} from '../../services/transcription/types';
import {
  formatBytes,
  formatDurationClock,
  getMeetingStatusLabel,
  getMeetingStatusTextClass,
  getModalityLabel,
  getTranscriptionStatusLabel,
  getTranscriptionStatusTextClass,
  toLocalDateTimeInputValue,
} from '../../utils/formatters';
import { ErrorBanner } from '../common/ErrorBanner';
import { UnimplementedNotice } from '../common/UnimplementedNotice';
import { RecordedImportWorkspace } from './RecordedImportWorkspace';

interface DraftParticipant {
  localKey: string;
  name: string;
  email: string;
  role: string;
}

interface DraftRecordingMeta {
  localKey: string;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  durationSeconds: number | null;
  notes: string;
}

interface NewMeetingViewProps {
  onMeetingCompletedOrSaved: (meetingId: string) => void;
}

async function readMediaDurationMetadata(file: File): Promise<number | null> {
  if (!file.type.startsWith('audio/') && !file.type.startsWith('video/')) {
    return null;
  }

  return new Promise((resolve) => {
    const objectUrl = URL.createObjectURL(file);
    const mediaEl = document.createElement(
      file.type.startsWith('video/') ? 'video' : 'audio'
    );
    mediaEl.preload = 'metadata';

    const cleanup = () => {
      URL.revokeObjectURL(objectUrl);
      mediaEl.removeAttribute('src');
      mediaEl.load();
    };

    mediaEl.onloadedmetadata = () => {
      const dur = Number.isFinite(mediaEl.duration)
        ? Math.round(mediaEl.duration)
        : null;
      cleanup();
      resolve(dur);
    };

    mediaEl.onerror = () => {
      cleanup();
      resolve(null);
    };

    mediaEl.src = objectUrl;
  });
}

export function NewMeetingView({ onMeetingCompletedOrSaved }: NewMeetingViewProps) {
  const [title, setTitle] = useState('');
  const [objective, setObjective] = useState('');
  const [modality, setModality] = useState<MeetingModality>('online');
  const [scheduledAt, setScheduledAt] = useState(() => toLocalDateTimeInputValue());
  const [createCalendarEvent, setCreateCalendarEvent] = useState(true);
  const [locationOrLink, setLocationOrLink] = useState('');

  const [agendaInput, setAgendaInput] = useState('');
  const [agendaItems, setAgendaItems] = useState<string[]>([]);

  const [partName, setPartName] = useState('');
  const [partEmail, setPartEmail] = useState('');
  const [partRole, setPartRole] = useState('');
  const [draftParticipants, setDraftParticipants] = useState<DraftParticipant[]>([]);

  const [draftRecordings, setDraftRecordings] = useState<DraftRecordingMeta[]>([]);

  // Estado persistido quando a reunião já foi criada/iniciada
  const [activeMeeting, setActiveMeeting] = useState<Meeting | null>(null);
  const [savedParticipants, setSavedParticipants] = useState<Participant[]>([]);
  const [savedRecordings, setSavedRecordings] = useState<RecordingFile[]>([]);
  const [segments, setSegments] = useState<TranscriptSegment[]>([]);

  // Provedor configurado, consentimento explícito e captura de áudio real
  const [providerSettings, setProviderSettings] = useState<ProviderSettings>(
    DEFAULT_PROVIDER_SETTINGS
  );
  const [providerRuntime, setProviderRuntime] =
    useState<TranscriptionProviderRuntimeState | null>(null);
  const [recordedRuntime, setRecordedRuntime] =
    useState<RecordedProviderRuntimeState | null>(null);
  const [ffmpegAvailable, setFfmpegAvailable] = useState(true);
  const [captureLiveAudio, setCaptureLiveAudio] = useState(true);
  const [audioSource, setAudioSource] =
    useState<AudioCaptureSource>('microphone');
  const [participantsConsented, setParticipantsConsented] = useState(false);

  const [audioLevel, setAudioLevel] = useState(0);
  const [partialLiveText, setPartialLiveText] = useState('');
  const [liveStatus, setLiveStatus] = useState<
    | 'inativo'
    | 'conectando'
    | 'pronto'
    | 'pausado'
    | 'reconectando'
    | 'finalizando'
    | 'encerrado'
  >('inativo');
  const [gaps, setGaps] = useState<TranscriptionGapNotice[]>([]);
  const [canManualReconnect, setCanManualReconnect] = useState(false);

  // Cronômetro e estado da sessão de transcrição
  const [sessionState, setSessionState] = useState<
    'idle' | 'running' | 'paused' | 'ended'
  >('idle');
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const elapsedSecondsRef = useRef(0);

  // Entrada e edição manual de segmentos
  const [selectedSpeakerId, setSelectedSpeakerId] = useState<string>('');
  const [customSpeakerName, setCustomSpeakerName] = useState('');
  const [segmentText, setSegmentText] = useState('');
  const [editingSegId, setEditingSegId] = useState<string | null>(null);
  const [editingSegText, setEditingSegText] = useState('');
  const [editingSegSpeaker, setEditingSegSpeaker] = useState('');

  const [saving, setSaving] = useState(false);
  const [finalizingSession, setFinalizingSession] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const providerRef = useRef<ITranscriptionProvider | null>(null);

  const isInsideIframe =
    typeof window !== 'undefined' && window.self !== window.top;
  const isSecureContextOk =
    typeof window === 'undefined' || window.isSecureContext;

  useEffect(() => {
    elapsedSecondsRef.current = elapsedSeconds;
  }, [elapsedSeconds]);

  useEffect(() => {
    let mounted = true;
    void (async () => {
      try {
        const [loadedSettings, providersResp] = await Promise.all([
          meetingService.getProviderSettings(),
          aiService.fetchTranscriptionProviders().catch(() => null),
        ]);
        if (!mounted) return;
        setProviderSettings(loadedSettings);
        if (providersResp) {
          setFfmpegAvailable(providersResp.ffmpegAvailable);
          const foundLive = providersResp.providers.find(
            (p) => p.id === loadedSettings.transcriptionProviderId
          );
          if (foundLive) {
            setProviderRuntime(foundLive);
            if (foundLive.status !== 'pronto') {
              setCaptureLiveAudio(false);
            }
          }
          const foundRecorded = providersResp.recordedProviders?.find(
            (p) => p.id === loadedSettings.recordedProviderId
          );
          if (foundRecorded) {
            setRecordedRuntime(foundRecorded);
          }
        }
      } catch {
        // fallback já inicializado
      }
    })();

    return () => {
      mounted = false;
      void providerRef.current?.stop();
    };
  }, []);

  useEffect(() => {
    if (sessionState !== 'running') return;
    const interval = window.setInterval(() => {
      setElapsedSeconds((prev) => prev + 1);
    }, 1000);
    return () => window.clearInterval(interval);
  }, [sessionState]);

  const activeProviderDescriptor = getProviderDescriptor(
    providerSettings.transcriptionProviderId
  );

  const handleAddAgendaItem = () => {
    const trimmed = agendaInput.trim();
    if (!trimmed) return;
    setAgendaItems((prev) => [...prev, trimmed]);
    setAgendaInput('');
  };

  const handleRemoveAgendaItem = (index: number) => {
    setAgendaItems((prev) => prev.filter((_, idx) => idx !== index));
  };

  const handleAddParticipant = async () => {
    const name = partName.trim();
    if (!name) {
      setError('Informe ao menos o nome do participante.');
      return;
    }
    setError(null);

    if (activeMeeting) {
      try {
        const created = await meetingService.addParticipant(activeMeeting.id, {
          name,
          email: partEmail.trim(),
          role: partRole.trim(),
        });
        setSavedParticipants((prev) => [...prev, created]);
        setActiveMeeting((prev) =>
          prev
            ? { ...prev, participantIds: [...prev.participantIds, created.id] }
            : prev
        );
      } catch (err) {
        setError(
          err instanceof Error ? err.message : 'Erro ao adicionar participante.'
        );
        return;
      }
    } else {
      setDraftParticipants((prev) => [
        ...prev,
        {
          localKey: `p_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          name,
          email: partEmail.trim(),
          role: partRole.trim(),
        },
      ]);
    }

    setPartName('');
    setPartEmail('');
    setPartRole('');
  };

  const handleRemoveParticipant = async (idOrKey: string) => {
    if (activeMeeting) {
      try {
        await meetingService.removeParticipant(activeMeeting.id, idOrKey);
        setSavedParticipants((prev) => prev.filter((p) => p.id !== idOrKey));
      } catch (err) {
        setError(
          err instanceof Error ? err.message : 'Erro ao remover participante.'
        );
      }
    } else {
      setDraftParticipants((prev) => prev.filter((p) => p.localKey !== idOrKey));
    }
  };

  const handleSelectRecordingFiles = async (
    event: React.ChangeEvent<HTMLInputElement>
  ) => {
    const files = event.target.files;
    if (!files || files.length === 0) return;

    setError(null);
    const items: DraftRecordingMeta[] = [];

    for (const file of Array.from(files)) {
      const durationSeconds = await readMediaDurationMetadata(file);
      items.push({
        localKey: `r_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        fileName: file.name,
        mimeType: file.type || 'application/octet-stream',
        sizeBytes: file.size,
        durationSeconds,
        notes: '',
      });
    }

    if (activeMeeting) {
      try {
        const persisted = await Promise.all(
          items.map((item) =>
            meetingService.addRecordingFileMetadata(activeMeeting.id, item)
          )
        );
        setSavedRecordings((prev) => [...persisted, ...prev]);
      } catch (err) {
        setError(
          err instanceof Error
            ? err.message
            : 'Erro ao registrar metadados do arquivo.'
        );
      }
    } else {
      setDraftRecordings((prev) => [...items, ...prev]);
    }

    event.target.value = '';
  };

  const handleRemoveRecording = async (idOrKey: string) => {
    if (activeMeeting) {
      try {
        await meetingService.deleteRecordingFile(idOrKey);
        setSavedRecordings((prev) => prev.filter((r) => r.id !== idOrKey));
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Erro ao remover arquivo.');
      }
    } else {
      setDraftRecordings((prev) => prev.filter((r) => r.localKey !== idOrKey));
    }
  };

  const persistMeetingRecord = async (initialStatus: 'scheduled' | 'in_progress') => {
    if (!title.trim()) {
      setError('Informe o título da reunião antes de salvar ou iniciar.');
      return null;
    }

    setSaving(true);
    setError(null);

    try {
      const parsedDate = scheduledAt ? new Date(scheduledAt) : new Date();
      const isoScheduled = Number.isNaN(parsedDate.getTime())
        ? new Date().toISOString()
        : parsedDate.toISOString();

      if (!activeMeeting) {
        const bundle = await meetingService.createMeeting({
          title,
          objective,
          agendaItems,
          modality,
          scheduledAt: isoScheduled,
          status: initialStatus,
          participants: draftParticipants.map((p) => ({
            name: p.name,
            email: p.email,
            role: p.role,
          })),
          recordings: draftRecordings,
          createCalendarEvent,
          locationOrLink,
        });

        let finalMeeting = bundle.meeting;
        if (initialStatus === 'in_progress') {
          finalMeeting = await meetingService.updateMeeting({
            ...bundle.meeting,
            startedAt: new Date().toISOString(),
          });
        }

        setActiveMeeting(finalMeeting);
        setSavedParticipants(bundle.participants);
        setSavedRecordings(bundle.recordings);
        setDraftParticipants([]);
        setDraftRecordings([]);
        return finalMeeting;
      }

      const updated = await meetingService.updateMeeting({
        ...activeMeeting,
        title: title.trim(),
        objective: objective.trim(),
        agendaItems,
        modality,
        scheduledAt: isoScheduled,
        status: initialStatus,
        startedAt:
          initialStatus === 'in_progress' && !activeMeeting.startedAt
            ? new Date().toISOString()
            : activeMeeting.startedAt,
      });
      setActiveMeeting(updated);
      return updated;
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha ao salvar reunião.');
      return null;
    } finally {
      setSaving(false);
    }
  };

  const handleSaveScheduled = async () => {
    const saved = await persistMeetingRecord('scheduled');
    if (saved) {
      setFeedback('Reunião salva com sucesso no armazenamento local.');
    }
  };

  const handleStartTranscription = async () => {
    setFeedback(null);
    setError(null);

    if (captureLiveAudio && !participantsConsented) {
      setError(
        `Confirme antes de iniciar que todos os participantes foram informados e autorizaram o envio de áudio para ${activeProviderDescriptor.displayName} (${activeProviderDescriptor.modelId}).`
      );
      return;
    }

    const meeting = await persistMeetingRecord('in_progress');
    if (!meeting) return;

    setSessionState('running');
    setCanManualReconnect(false);

    if (captureLiveAudio) {
      const provider = createTranscriptionProvider(
        providerSettings.transcriptionProviderId
      );
      providerRef.current = provider;
      setLiveStatus('conectando');

      provider.onStateChange?.((st) => {
        setLiveStatus(st);
        if (st === 'pronto') {
          setCanManualReconnect(false);
        }
      });

      provider.onAudioLevel?.((rms) => {
        setAudioLevel(rms);
      });

      provider.onGap?.((gap) => {
        setGaps((prev) => {
          const exists = prev.some((g) => g.id === gap.id);
          if (exists) {
            return prev.map((g) => (g.id === gap.id ? gap : g));
          }
          return [...prev, gap];
        });
      });

      provider.onResult((normalized) => {
        if (normalized.status === 'partial') {
          setPartialLiveText(normalized.text);
          return;
        }
        setPartialLiveText('');
        if (!normalized.text.trim()) return;

        // Só preenche falante se o provedor fornecer diarização confiável explícita; nunca inventa nomes
        const reliableSpeaker = normalized.speakerId || '';
        const timestampSeconds =
          typeof normalized.endMs === 'number'
            ? Math.floor(normalized.endMs / 1000)
            : elapsedSecondsRef.current;

        void meetingService
          .addTranscriptSegment({
            meetingId: meeting.id,
            participantId: null,
            speakerName: reliableSpeaker,
            timestampSeconds,
            text: normalized.text,
            source: 'live_provider',
            status: 'final',
            provider: provider.id,
            startMs: normalized.startMs,
            endMs: normalized.endMs,
            speakerId: normalized.speakerId,
          })
          .then((persisted) => {
            setSegments((prev) => [...prev, persisted]);
          })
          .catch((err) => {
            setError(
              err instanceof Error
                ? err.message
                : 'Erro ao salvar segmento transcrito.'
            );
          });
      });

      provider.onError((provErr) => {
        setError(provErr.message);
        if (provErr.code === 'WS_RECONNECT_EXHAUSTED') {
          setCanManualReconnect(true);
        }
        setProviderRuntime((prev) => ({
          ...(prev ?? {
            id: providerSettings.transcriptionProviderId,
            configuredInServer: provErr.status !== 'nao_configurado',
          }),
          id: providerSettings.transcriptionProviderId,
          status: provErr.status,
          message: provErr.message,
          checkedAt: new Date().toISOString(),
        }));
      });

      try {
        await provider.start({
          meetingId: meeting.id,
          language: 'pt-BR',
          autoDetectLanguage: providerSettings.autoDetectLanguage,
          audioSource,
          getElapsedSeconds: () => elapsedSecondsRef.current,
        });
        setFeedback(
          `Sessão ao vivo ativa via ${activeProviderDescriptor.displayName} (${activeProviderDescriptor.modelId}).`
        );
      } catch (err) {
        setLiveStatus('inativo');
        setAudioLevel(0);
        setError(
          err instanceof Error
            ? err.message
            : 'Falha ao iniciar sessão ao vivo. O registro manual continua disponível.'
        );
      }
    } else {
      setFeedback('Sessão iniciada em modo de registro manual.');
    }
  };

  const handlePauseTranscription = async () => {
    if (!activeMeeting) return;
    setSessionState('paused');
    setAudioLevel(0);
    providerRef.current?.pause();
    try {
      const updated = await meetingService.updateMeeting({
        ...activeMeeting,
        status: 'paused',
        durationSeconds: elapsedSeconds,
      });
      setActiveMeeting(updated);
      setFeedback('Sessão pausada e envio de áudio interrompido.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao pausar sessão.');
    }
  };

  const handleResumeTranscription = async () => {
    if (!activeMeeting) return;
    setSessionState('running');
    providerRef.current?.resume();
    try {
      const updated = await meetingService.updateMeeting({
        ...activeMeeting,
        status: 'in_progress',
      });
      setActiveMeeting(updated);
      setFeedback('Sessão retomada.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao retomar sessão.');
    }
  };

  const handleManualReconnect = async () => {
    if (!providerRef.current?.reconnect) return;
    setError(null);
    setCanManualReconnect(false);
    try {
      await providerRef.current.reconnect();
      setFeedback('Conexão restabelecida com o mesmo provedor.');
    } catch (err) {
      setCanManualReconnect(true);
      setError(
        err instanceof Error ? err.message : 'Falha ao tentar reconectar.'
      );
    }
  };

  const handleEndTranscription = async () => {
    if (!activeMeeting) return;
    setFinalizingSession(true);
    setSessionState('ended');
    setAudioLevel(0);
    setCanManualReconnect(false);

    if (providerRef.current) {
      await providerRef.current.stop();
      providerRef.current = null;
    }
    setPartialLiveText('');

    try {
      const updated = await meetingService.updateMeeting({
        ...activeMeeting,
        status: 'completed',
        endedAt: new Date().toISOString(),
        durationSeconds: elapsedSeconds,
      });
      setActiveMeeting(updated);
      setFeedback(
        'Reunião encerrada, faixas/sockets liberados e segmentos finais preservados no histórico.'
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao encerrar reunião.');
    } finally {
      setFinalizingSession(false);
    }
  };

  const handleAddTranscriptSegment = async () => {
    if (!activeMeeting) {
      setError('Inicie a sessão antes de registrar segmentos de transcrição.');
      return;
    }
    const cleanText = segmentText.trim();
    if (!cleanText) return;

    const chosenParticipant = savedParticipants.find(
      (p) => p.id === selectedSpeakerId
    );
    const speakerName =
      chosenParticipant?.name || customSpeakerName.trim() || '';

    setError(null);
    try {
      const created = await meetingService.addTranscriptSegment({
        meetingId: activeMeeting.id,
        participantId: chosenParticipant ? chosenParticipant.id : null,
        speakerName,
        timestampSeconds: elapsedSeconds,
        text: cleanText,
        source: 'manual_live',
        status: 'final',
        ...(chosenParticipant ? { speakerId: chosenParticipant.id } : {}),
      });
      setSegments((prev) => [...prev, created]);
      setSegmentText('');
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Erro ao registrar segmento.'
      );
    }
  };

  const handleSaveSegmentEdit = async (seg: TranscriptSegment) => {
    if (!editingSegText.trim()) return;
    try {
      const updated = await meetingService.updateTranscriptSegment({
        ...seg,
        text: editingSegText.trim(),
        speakerName: editingSegSpeaker.trim(),
        source: 'manual_edit',
      });
      setSegments((prev) => prev.map((s) => (s.id === updated.id ? updated : s)));
      setEditingSegId(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao atualizar segmento.');
    }
  };

  const handleDeleteSegment = async (segmentId: string) => {
    try {
      await meetingService.deleteTranscriptSegment(segmentId);
      setSegments((prev) => prev.filter((s) => s.id !== segmentId));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao excluir segmento.');
    }
  };

  const currentParticipants = activeMeeting
    ? savedParticipants.map((p) => ({
        key: p.id,
        name: p.name,
        email: p.email,
        role: p.role,
      }))
    : draftParticipants.map((p) => ({
        key: p.localKey,
        name: p.name,
        email: p.email,
        role: p.role,
      }));

  const currentRecordings = activeMeeting
    ? savedRecordings.map((r) => ({
        key: r.id,
        fileName: r.fileName,
        mimeType: r.mimeType,
        sizeBytes: r.sizeBytes,
        durationSeconds: r.durationSeconds,
      }))
    : draftRecordings.map((r) => ({
        key: r.localKey,
        fileName: r.fileName,
        mimeType: r.mimeType,
        sizeBytes: r.sizeBytes,
        durationSeconds: r.durationSeconds,
      }));

  const isStreamingActive = liveStatus === 'pronto' && sessionState === 'running';

  return (
    <div className="space-y-8">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h2 className="text-2xl font-bold tracking-tight text-[#EEF0F6] text-balance">
            Nova reunião e sessão de transcrição
          </h2>
          <p className="mt-1 text-sm text-[#9BA3B4]">
            Configure pauta, modalidade e participantes para conduzir transcrição ao vivo (Presencial/Online) ou importar gravações (áudio/vídeo) independentemente.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          {activeMeeting && (
            <button
              type="button"
              onClick={() => onMeetingCompletedOrSaved(activeMeeting.id)}
              className="inline-flex h-10 items-center gap-2 rounded-lg border border-[#262B38] bg-[#171A21] px-4 text-sm font-medium text-[#D1D6E3] hover:bg-[#1D212B] whitespace-nowrap shrink-0"
            >
              <span>Abrir no histórico</span>
            </button>
          )}
          <button
            type="button"
            disabled={saving}
            onClick={handleSaveScheduled}
            className="inline-flex h-10 items-center gap-2 rounded-lg bg-[#6366F1] px-4 text-sm font-medium text-white transition-colors hover:bg-[#5457E5] disabled:opacity-50 whitespace-nowrap shrink-0"
          >
            <Save className="h-4 w-4" aria-hidden="true" />
            <span>{activeMeeting ? 'Atualizar dados' : 'Salvar reunião'}</span>
          </button>
        </div>
      </div>

      {error && <ErrorBanner message={error} onDismiss={() => setError(null)} />}

      {feedback && (
        <div className="flex items-center gap-2.5 rounded-xl border border-emerald-500/30 bg-emerald-950/25 px-4 py-3 text-sm text-emerald-200">
          <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-400" aria-hidden="true" />
          <span>{feedback}</span>
        </div>
      )}

      <div className="grid grid-cols-1 gap-6 xl:grid-cols-12">
        {/* Coluna esquerda: Formulário estruturado */}
        <div className="space-y-6 xl:col-span-7">
          <section className="rounded-xl border border-[#262B38] bg-[#171A21] p-6 space-y-5">
            <h3 className="text-base font-semibold text-[#EEF0F6]">
              Dados gerais da reunião
            </h3>

            <div className="space-y-4">
              <div>
                <label
                  htmlFor="meeting-title"
                  className="block text-xs font-medium text-[#9BA3B4] mb-1.5"
                >
                  Título da reunião *
                </label>
                <input
                  id="meeting-title"
                  type="text"
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder="Ex.: Alinhamento semanal de produto"
                  className="h-10 w-full rounded-lg border border-[#2B3140] bg-[#111318] px-3 text-sm text-[#EEF0F6] placeholder-[#5E6678] focus:border-[#6366F1] focus:outline-none"
                />
              </div>

              <div>
                <label
                  htmlFor="meeting-objective"
                  className="block text-xs font-medium text-[#9BA3B4] mb-1.5"
                >
                  Objetivo
                </label>
                <textarea
                  id="meeting-objective"
                  rows={3}
                  value={objective}
                  onChange={(e) => setObjective(e.target.value)}
                  placeholder="Descreva o propósito principal e decisões esperadas."
                  className="w-full rounded-lg border border-[#2B3140] bg-[#111318] px-3 py-2.5 text-sm text-[#EEF0F6] placeholder-[#5E6678] focus:border-[#6366F1] focus:outline-none"
                />
              </div>

              <div>
                <span className="block text-xs font-medium text-[#9BA3B4] mb-1.5">
                  Modalidade
                </span>
                <div
                  role="group"
                  aria-label="Modalidade da reunião"
                  className="grid grid-cols-1 gap-2 rounded-lg bg-[#111318] p-1 border border-[#262B38] sm:grid-cols-3"
                >
                  {(
                    [
                      { id: 'in_person', label: 'Presencial' },
                      { id: 'online', label: 'Online' },
                      { id: 'recording_import', label: 'Importação de gravações' },
                    ] as const
                  ).map((opt) => {
                    const active = modality === opt.id;
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => setModality(opt.id)}
                        className={`h-9 rounded-md px-3 text-xs font-medium transition-colors whitespace-nowrap truncate ${
                          active
                            ? 'bg-[#6366F1] text-white'
                            : 'text-[#9BA3B4] hover:text-[#EEF0F6]'
                        }`}
                      >
                        {opt.label}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div>
                  <label
                    htmlFor="meeting-date"
                    className="block text-xs font-medium text-[#9BA3B4] mb-1.5"
                  >
                    {modality === 'recording_import'
                      ? 'Data e horário original da reunião'
                      : 'Data e horário'}
                  </label>
                  <input
                    id="meeting-date"
                    type="datetime-local"
                    value={scheduledAt}
                    onChange={(e) => setScheduledAt(e.target.value)}
                    className="h-10 w-full rounded-lg border border-[#2B3140] bg-[#111318] px-3 text-sm text-[#EEF0F6] tabular-nums focus:border-[#6366F1] focus:outline-none"
                  />
                </div>

                <div>
                  <label
                    htmlFor="meeting-location"
                    className="block text-xs font-medium text-[#9BA3B4] mb-1.5"
                  >
                    Local ou link (opcional)
                  </label>
                  <input
                    id="meeting-location"
                    type="text"
                    value={locationOrLink}
                    onChange={(e) => setLocationOrLink(e.target.value)}
                    placeholder={
                      modality === 'in_person'
                        ? 'Sala de reunião 02'
                        : 'Link da videoconferência'
                    }
                    className="h-10 w-full rounded-lg border border-[#2B3140] bg-[#111318] px-3 text-sm text-[#EEF0F6] placeholder-[#5E6678] focus:border-[#6366F1] focus:outline-none"
                  />
                </div>
              </div>

              {!activeMeeting && (
                <label className="flex items-center gap-2.5 text-sm text-[#D1D6E3] cursor-pointer pt-1">
                  <input
                    type="checkbox"
                    checked={createCalendarEvent}
                    onChange={(e) => setCreateCalendarEvent(e.target.checked)}
                    className="h-4 w-4 rounded border-[#2B3140] bg-[#111318] accent-[#6366F1]"
                  />
                  <span>Registrar evento correspondente na Agenda</span>
                </label>
              )}
            </div>

            <div className="border-t border-[#262B38] pt-5">
              <label
                htmlFor="agenda-input"
                className="block text-xs font-medium text-[#9BA3B4] mb-1.5"
              >
                Pauta da reunião
              </label>
              <div className="flex gap-2">
                <input
                  id="agenda-input"
                  type="text"
                  value={agendaInput}
                  onChange={(e) => setAgendaInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      handleAddAgendaItem();
                    }
                  }}
                  placeholder="Adicionar tópico à pauta"
                  className="h-10 flex-1 rounded-lg border border-[#2B3140] bg-[#111318] px-3 text-sm text-[#EEF0F6] placeholder-[#5E6678] focus:border-[#6366F1] focus:outline-none"
                />
                <button
                  type="button"
                  onClick={handleAddAgendaItem}
                  className="inline-flex h-10 items-center gap-1.5 rounded-lg border border-[#2B3140] bg-[#1D212B] px-3.5 text-sm font-medium text-[#EEF0F6] hover:bg-[#252A37] whitespace-nowrap shrink-0"
                >
                  <Plus className="h-4 w-4" aria-hidden="true" />
                  <span>Adicionar</span>
                </button>
              </div>

              {agendaItems.length > 0 && (
                <ol className="mt-3 divide-y divide-[#262B38] rounded-lg border border-[#262B38] bg-[#111318]">
                  {agendaItems.map((item, idx) => (
                    <li
                      key={`${item}-${idx}`}
                      className="flex items-center justify-between gap-3 px-3 py-2.5 text-sm"
                    >
                      <span className="text-[#D1D6E3]">
                        <span className="font-mono text-xs text-[#7E8799] mr-2 tabular-nums">
                          {String(idx + 1).padStart(2, '0')}.
                        </span>
                        {item}
                      </span>
                      <button
                        type="button"
                        onClick={() => handleRemoveAgendaItem(idx)}
                        aria-label={`Remover tópico ${item}`}
                        className="text-[#7E8799] hover:text-rose-400 p-1"
                      >
                        <Trash2 className="h-4 w-4" />
                      </button>
                    </li>
                  ))}
                </ol>
              )}
            </div>
          </section>

          {/* Participantes informados manualmente */}
          <section className="rounded-xl border border-[#262B38] bg-[#171A21] p-6 space-y-4">
            <div>
              <h3 className="text-base font-semibold text-[#EEF0F6]">
                Participantes (cadastro manual)
              </h3>
              <p className="mt-0.5 text-xs text-[#7E8799]">
                Informe os participantes manualmente para vincular falas e responsáveis de ação.
              </p>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <input
                type="text"
                value={partName}
                onChange={(e) => setPartName(e.target.value)}
                placeholder="Nome completo *"
                aria-label="Nome do participante"
                className="h-10 rounded-lg border border-[#2B3140] bg-[#111318] px-3 text-sm text-[#EEF0F6] placeholder-[#5E6678] focus:border-[#6366F1] focus:outline-none"
              />
              <input
                type="email"
                value={partEmail}
                onChange={(e) => setPartEmail(e.target.value)}
                placeholder="E-mail (opcional)"
                aria-label="E-mail do participante"
                className="h-10 rounded-lg border border-[#2B3140] bg-[#111318] px-3 text-sm text-[#EEF0F6] placeholder-[#5E6678] focus:border-[#6366F1] focus:outline-none"
              />
              <div className="flex gap-2">
                <input
                  type="text"
                  value={partRole}
                  onChange={(e) => setPartRole(e.target.value)}
                  placeholder="Cargo / função"
                  aria-label="Cargo do participante"
                  className="h-10 min-w-0 flex-1 rounded-lg border border-[#2B3140] bg-[#111318] px-3 text-sm text-[#EEF0F6] placeholder-[#5E6678] focus:border-[#6366F1] focus:outline-none"
                />
                <button
                  type="button"
                  onClick={handleAddParticipant}
                  aria-label="Adicionar participante"
                  className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-[#6366F1] text-white hover:bg-[#5457E5]"
                >
                  <UserPlus className="h-4 w-4" />
                </button>
              </div>
            </div>

            {currentParticipants.length === 0 ? (
              <p className="text-xs text-[#7E8799]">
                Nenhum participante adicionado até o momento.
              </p>
            ) : (
              <div className="divide-y divide-[#262B38] rounded-lg border border-[#262B38] bg-[#111318]">
                {currentParticipants.map((p) => (
                  <div
                    key={p.key}
                    className="flex items-center justify-between gap-3 px-3.5 py-2.5 text-sm"
                  >
                    <div className="min-w-0">
                      <p className="font-medium text-[#EEF0F6] truncate">{p.name}</p>
                      {(p.role || p.email) && (
                        <p className="text-xs text-[#9BA3B4] truncate">
                          {[p.role, p.email].filter(Boolean).join(' · ')}
                        </p>
                      )}
                    </div>
                    <button
                      type="button"
                      onClick={() => handleRemoveParticipant(p.key)}
                      aria-label={`Remover ${p.name}`}
                      className="text-[#7E8799] hover:text-rose-400 p-1 shrink-0"
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </section>

          {/* Anexos opcionais em modo Presencial/Online (para importação completa, use a modalidade Importação de gravações) */}
          {modality !== 'recording_import' && (
            <section className="rounded-xl border border-[#262B38] bg-[#171A21] p-6 space-y-4">
              <div className="flex items-start justify-between gap-4">
                <div>
                  <h3 className="text-base font-semibold text-[#EEF0F6]">
                    Arquivos vinculados (opcional)
                  </h3>
                  <p className="mt-0.5 text-xs text-[#7E8799]">
                    Para transcrever arquivos MP3, WAV, M4A, OGG/OPUS, MP4 ou WEBM automaticamente, selecione a modalidade <strong className="text-[#D1D6E3]">Importação de gravações</strong> acima.
                  </p>
                </div>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept="audio/*,video/*"
                  multiple
                  onChange={handleSelectRecordingFiles}
                  className="hidden"
                />
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="inline-flex h-10 items-center gap-2 rounded-lg border border-[#2B3140] bg-[#1D212B] px-3.5 text-sm font-medium text-[#EEF0F6] hover:bg-[#252A37] whitespace-nowrap shrink-0"
                >
                  <Upload className="h-4 w-4 text-[#818CF8]" aria-hidden="true" />
                  <span>Anexar metadado</span>
                </button>
              </div>

              {currentRecordings.length > 0 && (
                <div className="divide-y divide-[#262B38] rounded-lg border border-[#262B38] bg-[#111318]">
                  {currentRecordings.map((rec) => (
                    <div
                      key={rec.key}
                      className="flex items-center justify-between gap-3 px-3.5 py-2.5 text-sm"
                    >
                      <div className="min-w-0">
                        <p className="font-medium text-[#EEF0F6] truncate">
                          {rec.fileName}
                        </p>
                        <p className="text-xs text-[#9BA3B4] tabular-nums">
                          {rec.mimeType} · {formatBytes(rec.sizeBytes)}
                          {rec.durationSeconds !== null
                            ? ` · ${formatDurationClock(rec.durationSeconds)}`
                            : ''}
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => handleRemoveRecording(rec.key)}
                        aria-label={`Remover arquivo ${rec.fileName}`}
                        className="text-[#7E8799] hover:text-rose-400 p-1 shrink-0"
                      >
                        <Trash2 className="h-4 w-4" />
                      </button>
                    </div>
                  ))}
                </div>
              )}

              <button
                type="button"
                onClick={() => setModality('recording_import')}
                className="inline-flex h-9 items-center gap-2 rounded-lg border border-[#6366F1]/40 bg-[#6366F1]/12 px-3 text-xs font-medium text-[#C7D2FE] hover:bg-[#6366F1]/22"
              >
                <FileAudio className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Alternar para Importação de gravações</span>
              </button>
            </section>
          )}
        </div>

        {/* Coluna direita: Importação de gravações (sem microfone) OU Painel de transcrição ao vivo */}
        <div className="space-y-6 xl:col-span-5">
          {modality === 'recording_import' ? (
            <RecordedImportWorkspace
              title={title}
              objective={objective}
              agendaItems={agendaItems}
              scheduledAt={scheduledAt}
              createCalendarEvent={createCalendarEvent}
              locationOrLink={locationOrLink}
              draftParticipants={draftParticipants}
              activeMeeting={activeMeeting}
              savedParticipants={savedParticipants}
              providerSettings={providerSettings}
              recordedRuntime={recordedRuntime}
              ffmpegAvailable={ffmpegAvailable}
              onMeetingInitialized={(b) => {
                setActiveMeeting(b.meeting);
                setSavedParticipants(b.participants);
                setSavedRecordings(b.recordings);
              }}
              onOpenHistory={onMeetingCompletedOrSaved}
              onError={setError}
              onFeedback={setFeedback}
            />
          ) : (
            <section className="rounded-xl border border-[#262B38] bg-[#171A21] p-6 space-y-5">
              <div className="flex items-center justify-between gap-3 border-b border-[#262B38] pb-4">
                <div>
                  <h3 className="text-base font-semibold text-[#EEF0F6]">
                    Painel de transcrição
                  </h3>
                <p className="mt-0.5 text-xs text-[#9BA3B4]">
                  {activeMeeting
                    ? `${getModalityLabel(activeMeeting.modality)} · Status: `
                    : 'Nunca inicia automaticamente · '}
                  {activeMeeting && (
                    <span className={getMeetingStatusTextClass(activeMeeting.status)}>
                      {getMeetingStatusLabel(activeMeeting.status)}
                    </span>
                  )}
                </p>
              </div>
              <span className="font-mono text-lg font-semibold text-[#EEF0F6] tabular-nums">
                {formatDurationClock(elapsedSeconds)}
              </span>
            </div>

            {/* Configuração da fonte de áudio, provedor e consentimento obrigatório */}
            <div className="rounded-lg border border-[#262B38] bg-[#111318] p-4 space-y-3.5">
              <div className="flex items-center justify-between gap-2 text-xs">
                <span className="font-medium text-[#EEF0F6] truncate">
                  Fornecedor: {activeProviderDescriptor.displayName} (
                  {activeProviderDescriptor.modelId})
                </span>
                <span
                  className={`font-medium whitespace-nowrap ${
                    providerRuntime
                      ? getTranscriptionStatusTextClass(providerRuntime.status)
                      : 'text-[#9BA3B4]'
                  }`}
                >
                  {providerRuntime
                    ? getTranscriptionStatusLabel(providerRuntime.status)
                    : 'Verificando'}
                </span>
              </div>

              <p className="text-[11px] text-[#9BA3B4]">
                Modo: <strong className="text-[#D1D6E3]">{activeProviderDescriptor.modeLabel}</strong>
                {sessionState !== 'idle' &&
                  ' · Fornecedor travado nesta sessão (troca permitida apenas em nova reunião com autorização).'}
              </p>

              <label className="flex items-center gap-2.5 text-xs text-[#D1D6E3] cursor-pointer">
                <input
                  type="checkbox"
                  disabled={sessionState !== 'idle'}
                  checked={captureLiveAudio}
                  onChange={(e) => setCaptureLiveAudio(e.target.checked)}
                  className="h-4 w-4 rounded border-[#2B3140] bg-[#171A21] accent-[#6366F1]"
                />
                <span className="inline-flex items-center gap-1.5">
                  {captureLiveAudio ? (
                    <Mic className="h-3.5 w-3.5 text-[#818CF8]" aria-hidden="true" />
                  ) : (
                    <MicOff className="h-3.5 w-3.5 text-[#7E8799]" aria-hidden="true" />
                  )}
                  <span>Capturar áudio ao vivo para transcrição</span>
                </span>
              </label>

              {captureLiveAudio && (
                <>
                  <div>
                    <span className="block text-[11px] font-medium text-[#9BA3B4] mb-1.5">
                      Fonte de áudio (sem envio de vídeo/imagens da tela)
                    </span>
                    <div className="grid grid-cols-3 gap-1 rounded-md border border-[#262B38] bg-[#171A21] p-1">
                      {(
                        [
                          { id: 'microphone', label: 'Microfone' },
                          { id: 'tab_audio', label: 'Aba compartilhada' },
                          { id: 'both', label: 'Ambos' },
                        ] as const
                      ).map((src) => (
                        <button
                          key={src.id}
                          type="button"
                          disabled={sessionState !== 'idle'}
                          onClick={() => setAudioSource(src.id)}
                          className={`h-8 rounded px-2 text-[11px] font-medium transition-colors whitespace-nowrap truncate ${
                            audioSource === src.id
                              ? 'bg-[#6366F1] text-white'
                              : 'text-[#9BA3B4] hover:text-[#EEF0F6]'
                          } disabled:opacity-50`}
                        >
                          {src.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  {/* Aviso de consentimento obrigatório antes de iniciar */}
                  <div className="rounded-md border border-[#2B3140] bg-[#171A21] p-3 space-y-2">
                    <div className="flex items-start gap-2 text-xs text-[#D1D6E3]">
                      <ShieldCheck
                        className="mt-0.5 h-4 w-4 shrink-0 text-[#818CF8]"
                        aria-hidden="true"
                      />
                      <p className="leading-relaxed">
                        O áudio capturado será transmitido via servidor seguro para{' '}
                        <strong>
                          {activeProviderDescriptor.displayName} ({activeProviderDescriptor.modelId})
                        </strong>
                        {activeProviderDescriptor.mode === 'batch_chunks'
                          ? ' em segmentos WAV de ~7,5s (não streaming nativo)'
                          : ''}
                        . Nenhum áudio bruto é salvo por padrão e nenhuma troca automática de fornecedor ou cobrança é ativada.
                      </p>
                    </div>

                    <label className="flex items-start gap-2 text-xs text-[#EEF0F6] cursor-pointer pt-1">
                      <input
                        type="checkbox"
                        disabled={sessionState !== 'idle'}
                        checked={participantsConsented}
                        onChange={(e) => setParticipantsConsented(e.target.checked)}
                        className="mt-0.5 h-4 w-4 rounded border-[#2B3140] bg-[#111318] accent-[#6366F1]"
                      />
                      <span className="leading-relaxed">
                        Confirmo que todos os participantes foram informados e autorizaram a captura e transcrição de áudio.
                      </span>
                    </label>
                  </div>
                </>
              )}

              {/* Indicador real de captura e medidor de nível de áudio */}
              <div className="space-y-1.5 pt-1">
                <div className="flex items-center justify-between text-xs">
                  <div className="flex items-center gap-2">
                    {isStreamingActive && (
                      <span
                        className="h-2.5 w-2.5 rounded-full bg-emerald-400 animate-pulse"
                        aria-hidden="true"
                      />
                    )}
                    <span className="text-[#D1D6E3]">
                      Captura: {liveStatus}
                    </span>
                  </div>
                  <span className="font-mono text-[11px] text-[#9BA3B4] tabular-nums">
                    Nível: {Math.round(audioLevel * 100)}%
                  </span>
                </div>
                <div
                  className="h-2 w-full overflow-hidden rounded-full bg-[#1D212B]"
                  role="progressbar"
                  aria-label="Nível real de entrada de áudio"
                  aria-valuenow={Math.round(audioLevel * 100)}
                  aria-valuemin={0}
                  aria-valuemax={100}
                >
                  <div
                    className="h-full bg-[#6366F1] transition-[width] duration-75"
                    style={{ width: `${Math.round(audioLevel * 100)}%` }}
                  />
                </div>
              </div>
            </div>

            {(isInsideIframe || !isSecureContextOk) && (
              <div className="rounded-lg border border-[#262B38] bg-[#111318] px-3.5 py-2.5 text-xs text-[#9BA3B4] flex items-center justify-between gap-3">
                <span>
                  Se o preview em iframe ou HTTP restringir <code className="font-mono">getDisplayMedia</code>/<code className="font-mono">getUserMedia</code>, teste fora do preview em HTTPS.
                </span>
                <a
                  href={typeof window !== 'undefined' ? window.location.href : '#'}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 font-medium text-[#818CF8] hover:text-[#A5B4FC] whitespace-nowrap shrink-0"
                >
                  <span>Abrir em nova aba</span>
                  <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                </a>
              </div>
            )}

            {/* Botões de controle: Iniciar, Pausar, Retomar, Encerrar */}
            <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
              <button
                type="button"
                disabled={
                  saving ||
                  finalizingSession ||
                  sessionState === 'running' ||
                  sessionState === 'paused' ||
                  sessionState === 'ended'
                }
                onClick={handleStartTranscription}
                className="inline-flex h-10 items-center justify-center gap-1.5 rounded-lg bg-[#6366F1] px-3 text-xs font-medium text-white transition-colors hover:bg-[#5457E5] disabled:cursor-not-allowed disabled:opacity-40 whitespace-nowrap"
              >
                <Play className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Iniciar</span>
              </button>

              <button
                type="button"
                disabled={sessionState !== 'running' || finalizingSession}
                onClick={handlePauseTranscription}
                className="inline-flex h-10 items-center justify-center gap-1.5 rounded-lg border border-[#2B3140] bg-[#1D212B] px-3 text-xs font-medium text-[#EEF0F6] transition-colors hover:bg-[#252A37] disabled:cursor-not-allowed disabled:opacity-40 whitespace-nowrap"
              >
                <Pause className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Pausar</span>
              </button>

              <button
                type="button"
                disabled={sessionState !== 'paused' || finalizingSession}
                onClick={handleResumeTranscription}
                className="inline-flex h-10 items-center justify-center gap-1.5 rounded-lg border border-[#2B3140] bg-[#1D212B] px-3 text-xs font-medium text-[#EEF0F6] transition-colors hover:bg-[#252A37] disabled:cursor-not-allowed disabled:opacity-40 whitespace-nowrap"
              >
                <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Retomar</span>
              </button>

              <button
                type="button"
                disabled={
                  finalizingSession ||
                  (sessionState !== 'running' && sessionState !== 'paused')
                }
                onClick={handleEndTranscription}
                className="inline-flex h-10 items-center justify-center gap-1.5 rounded-lg bg-rose-600/90 px-3 text-xs font-medium text-white transition-colors hover:bg-rose-500 disabled:cursor-not-allowed disabled:opacity-40 whitespace-nowrap"
              >
                <Square className="h-3.5 w-3.5" aria-hidden="true" />
                <span>{finalizingSession ? 'Finalizando...' : 'Encerrar'}</span>
              </button>
            </div>

            {canManualReconnect && (
              <button
                type="button"
                onClick={handleManualReconnect}
                className="inline-flex h-9 w-full items-center justify-center gap-2 rounded-lg border border-amber-500/40 bg-amber-950/30 px-3 text-xs font-medium text-amber-200 hover:bg-amber-950/50"
              >
                <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Reconectar ao provedor ({activeProviderDescriptor.displayName})</span>
              </button>
            )}

            {gaps.length > 0 && (
              <div className="space-y-1.5 rounded-lg border border-amber-500/30 bg-amber-950/20 p-3 text-xs text-amber-200">
                <div className="flex items-center gap-1.5 font-medium">
                  <AlertTriangle className="h-3.5 w-3.5 text-amber-400" aria-hidden="true" />
                  <span>Lacunas sinalizadas na sessão ({gaps.length})</span>
                </div>
                <ul className="space-y-1 text-[11px] text-amber-200/85 tabular-nums">
                  {gaps.map((g) => (
                    <li key={g.id}>
                      [{formatDurationClock(g.startedAtSeconds)}
                      {g.endedAtSeconds !== null
                        ? ` – ${formatDurationClock(g.endedAtSeconds)}`
                        : ' – em aberto'}
                      ] {g.reason}
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {!activeProviderDescriptor.protocolImplemented ? (
              <UnimplementedNotice
                title={`${activeProviderDescriptor.displayName} (${activeProviderDescriptor.modelId})`}
                description={activeProviderDescriptor.protocolNote}
              />
            ) : (
              <UnimplementedNotice
                title={
                  activeProviderDescriptor.mode === 'batch_chunks'
                    ? 'Modo por segmentos (~5–10s), não streaming nativo'
                    : 'Diarização automática nominal'
                }
                description={
                  activeProviderDescriptor.mode === 'batch_chunks'
                    ? `${activeProviderDescriptor.protocolNote} Falantes não são atribuídos automaticamente e podem ser editados nos segmentos abaixo.`
                    : `${activeProviderDescriptor.protocolNote} Nomes de participantes nunca são inventados automaticamente e podem ser editados nos segmentos abaixo.`
                }
              />
            )}

            {/* Prévia parcial temporária (não persistida e não duplicada nos finais) */}
            {partialLiveText && (
              <div className="rounded-lg border border-[#6366F1]/40 bg-[#6366F1]/10 px-3.5 py-2.5 text-xs text-[#C7D2FE]">
                <span className="font-medium">Parcial temporário: </span>
                <span>{partialLiveText}</span>
              </div>
            )}

            {/* Registro manual de falas na transcrição */}
            <div className="space-y-3 border-t border-[#262B38] pt-4">
              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                <div>
                  <label
                    htmlFor="speaker-select"
                    className="block text-xs font-medium text-[#9BA3B4] mb-1"
                  >
                    Participante vinculado
                  </label>
                  <select
                    id="speaker-select"
                    value={selectedSpeakerId}
                    onChange={(e) => setSelectedSpeakerId(e.target.value)}
                    disabled={!activeMeeting || sessionState === 'ended'}
                    className="h-10 w-full rounded-lg border border-[#2B3140] bg-[#111318] px-3 text-sm text-[#EEF0F6] focus:border-[#6366F1] focus:outline-none disabled:opacity-50"
                  >
                    <option value="">Sem vínculo / informar nome</option>
                    {savedParticipants.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label
                    htmlFor="speaker-custom"
                    className="block text-xs font-medium text-[#9BA3B4] mb-1"
                  >
                    Nome do interlocutor (opcional)
                  </label>
                  <input
                    id="speaker-custom"
                    type="text"
                    value={customSpeakerName}
                    onChange={(e) => setCustomSpeakerName(e.target.value)}
                    disabled={
                      !activeMeeting ||
                      sessionState === 'ended' ||
                      Boolean(selectedSpeakerId)
                    }
                    placeholder="Ex.: Ana (Product)"
                    className="h-10 w-full rounded-lg border border-[#2B3140] bg-[#111318] px-3 text-sm text-[#EEF0F6] placeholder-[#5E6678] focus:border-[#6366F1] focus:outline-none disabled:opacity-50"
                  />
                </div>
              </div>

              <div>
                <label
                  htmlFor="segment-text"
                  className="block text-xs font-medium text-[#9BA3B4] mb-1"
                >
                  Anotação ou fala manual
                </label>
                <div className="flex flex-col gap-2">
                  <textarea
                    id="segment-text"
                    rows={2}
                    value={segmentText}
                    onChange={(e) => setSegmentText(e.target.value)}
                    disabled={!activeMeeting || sessionState === 'ended'}
                    placeholder={
                      activeMeeting
                        ? 'Registre manualmente uma fala ou decisão no momento atual...'
                        : 'Clique em Iniciar para liberar o registro de segmentos.'
                    }
                    className="w-full rounded-lg border border-[#2B3140] bg-[#111318] px-3 py-2 text-sm text-[#EEF0F6] placeholder-[#5E6678] focus:border-[#6366F1] focus:outline-none disabled:opacity-50"
                  />
                  <button
                    type="button"
                    disabled={
                      !activeMeeting ||
                      sessionState === 'ended' ||
                      !segmentText.trim()
                    }
                    onClick={handleAddTranscriptSegment}
                    className="inline-flex h-10 items-center justify-center gap-2 rounded-lg border border-[#6366F1]/40 bg-[#6366F1]/15 px-4 text-sm font-medium text-[#C7D2FE] hover:bg-[#6366F1]/25 disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    <Plus className="h-4 w-4" aria-hidden="true" />
                    <span>Registrar segmento em {formatDurationClock(elapsedSeconds)}</span>
                  </button>
                </div>
              </div>
            </div>

            {/* Lista de segmentos finais persistidos com edição */}
            <div className="border-t border-[#262B38] pt-4">
              <div className="flex items-center justify-between mb-3">
                <h4 className="text-xs font-semibold text-[#9BA3B4]">
                  Segmentos finais persistidos ({segments.length})
                </h4>
              </div>

              {segments.length === 0 ? (
                <p className="rounded-lg border border-[#262B38] bg-[#111318] px-4 py-6 text-center text-xs text-[#7E8799]">
                  Nenhum segmento finalizado registrado nesta sessão.
                </p>
              ) : (
                <div className="max-h-72 space-y-2 overflow-y-auto pr-1">
                  {segments.map((seg) => (
                    <div
                      key={seg.id}
                      className="rounded-lg border border-[#262B38] bg-[#111318] p-3 text-sm"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-2 text-xs text-[#9BA3B4] tabular-nums">
                          <span className="font-mono text-[#818CF8]">
                            [{formatDurationClock(seg.timestampSeconds)}]
                          </span>
                          {seg.speakerName && (
                            <span className="font-medium text-[#EEF0F6]">
                              {seg.speakerName}
                            </span>
                          )}
                          {seg.provider && <span>· {seg.provider}</span>}
                        </div>
                        <div className="flex items-center gap-1">
                          <button
                            type="button"
                            onClick={() => {
                              setEditingSegId(seg.id);
                              setEditingSegText(seg.text);
                              setEditingSegSpeaker(seg.speakerName);
                            }}
                            aria-label="Editar segmento"
                            className="text-[#7E8799] hover:text-[#EEF0F6] p-1"
                          >
                            <Edit3 className="h-3.5 w-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => handleDeleteSegment(seg.id)}
                            aria-label="Excluir segmento"
                            className="text-[#7E8799] hover:text-rose-400 p-1"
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
                              onClick={() => handleSaveSegmentEdit(seg)}
                              className="inline-flex h-9 items-center gap-1 rounded bg-[#6366F1] px-3 text-xs font-medium text-white"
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
                  ))}
                </div>
              )}
            </div>
          </section>
          )}
        </div>
      </div>
    </div>
  );
}
