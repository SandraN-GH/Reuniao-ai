import { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Cpu,
  Download,
  FileAudio,
  Loader2,
  Lock,
  Radio,
  RotateCcw,
  Save,
  Server,
  ShieldCheck,
  Trash2,
  Wifi,
} from 'lucide-react';
import type {
  ProviderSettings,
  RecordedProviderId,
  RecordedProviderRuntimeState,
  ServerHealthStatus,
  TranscriptionProviderId,
  TranscriptionProviderRuntimeState,
} from '../../models';
import {
  aiService,
  type BenchmarkComparisonResponse,
  type BenchmarkReferenceResponse,
} from '../../services/aiService';
import {
  DEFAULT_PROVIDER_SETTINGS,
  meetingService,
} from '../../services/meetingService';
import { RECORDED_PROVIDER_CATALOG } from '../../services/transcription/recordedTypes';
import { TRANSCRIPTION_PROVIDER_CATALOG } from '../../services/transcription/types';
import {
  formatDateTimeBr,
  getTranscriptionStatusLabel,
  getTranscriptionStatusTextClass,
} from '../../utils/formatters';
import { ConfirmDialog } from '../common/ConfirmDialog';
import { ErrorBanner } from '../common/ErrorBanner';

type SettingsTab = 'ai-transcription' | 'storage-privacy';

export function SettingsView() {
  const [activeTab, setActiveTab] = useState<SettingsTab>('ai-transcription');
  const [settings, setSettings] = useState<ProviderSettings | null>(null);
  const [health, setHealth] = useState<ServerHealthStatus | null>(null);
  const [providerStates, setProviderStates] = useState<
    Record<string, TranscriptionProviderRuntimeState>
  >({});
  const [recordedStates, setRecordedStates] = useState<
    Record<string, RecordedProviderRuntimeState>
  >({});
  const [ffmpegAvailable, setFfmpegAvailable] = useState(true);
  const [testingProviderId, setTestingProviderId] = useState<
    TranscriptionProviderId | RecordedProviderId | null
  >(null);

  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [confirmResetOpen, setConfirmResetOpen] = useState(false);

  const [benchmarkRef, setBenchmarkRef] =
    useState<BenchmarkReferenceResponse | null>(null);
  const [benchProviderA, setBenchProviderA] = useState('gemini_live_stt');
  const [benchProviderB, setBenchProviderB] = useState('gemini_file_stt');
  const [runningBenchmark, setRunningBenchmark] = useState(false);
  const [benchmarkResult, setBenchmarkResult] =
    useState<BenchmarkComparisonResponse | null>(null);

  const loadAll = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [loadedSettings, serverStatus, providersPayload, refPayload] =
        await Promise.all([
          meetingService.getProviderSettings(),
          aiService.checkServerHealth().catch(() => null),
          aiService.fetchTranscriptionProviders().catch(() => null),
          aiService.fetchBenchmarkReference().catch(() => null),
        ]);

      setSettings(loadedSettings);
      setHealth(serverStatus);
      if (refPayload) {
        setBenchmarkRef(refPayload);
        const configured = refPayload.supportedProviders.filter((p) => p.configured);
        if (configured.length >= 2) {
          setBenchProviderA(configured[0].id);
          setBenchProviderB(configured[1].id);
        }
      }

      if (providersPayload) {
        setFfmpegAvailable(providersPayload.ffmpegAvailable);
        if (providersPayload.providers) {
          const mapped: Record<string, TranscriptionProviderRuntimeState> = {};
          providersPayload.providers.forEach((p) => {
            mapped[p.id] = p;
          });
          setProviderStates(mapped);
        }
        if (providersPayload.recordedProviders) {
          const mappedRec: Record<string, RecordedProviderRuntimeState> = {};
          providersPayload.recordedProviders.forEach((p) => {
            mappedRec[p.id] = p;
          });
          setRecordedStates(mappedRec);
        }
      }
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Erro ao carregar configurações.'
      );
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const handleSelectTranscriptionProvider = (id: TranscriptionProviderId) => {
    if (!settings) return;
    const descriptor = TRANSCRIPTION_PROVIDER_CATALOG.find((p) => p.id === id);
    if (!descriptor) return;

    setSettings({
      ...settings,
      transcriptionProviderId: id,
      transcriptionModelId: descriptor.modelId,
      autoDetectLanguage: descriptor.autoDetectSupported
        ? settings.autoDetectLanguage
        : false,
    });
    setFeedback(null);
  };

  const handleSelectRecordedProvider = (id: RecordedProviderId) => {
    if (!settings) return;
    const descriptor = RECORDED_PROVIDER_CATALOG.find((p) => p.id === id);
    if (!descriptor) return;

    setSettings({
      ...settings,
      recordedProviderId: id,
      recordedModelId: descriptor.modelId,
    });
    setFeedback(null);
  };

  const handleTestConnection = async (
    targetId?: TranscriptionProviderId | RecordedProviderId,
    isRecorded: boolean = false
  ) => {
    if (!settings) return;
    const providerId = targetId ?? settings.transcriptionProviderId;
    setTestingProviderId(providerId);
    setError(null);
    setFeedback(null);

    if (isRecorded) {
      setRecordedStates((prev) => ({
        ...prev,
        [providerId]: {
          ...(prev[providerId] ?? {
            id: providerId as RecordedProviderId,
            configuredInServer: false,
            message: '',
          }),
          id: providerId as RecordedProviderId,
          status: 'conectando',
          message: 'Executando validação real do conector de arquivo no servidor...',
        },
      }));
    } else {
      setProviderStates((prev) => ({
        ...prev,
        [providerId]: {
          ...(prev[providerId] ?? {
            id: providerId as TranscriptionProviderId,
            configuredInServer: false,
            message: '',
          }),
          id: providerId as TranscriptionProviderId,
          status: 'conectando',
          message: 'Executando teste real de conexão no servidor...',
        },
      }));
    }

    try {
      const result = await aiService.testTranscriptionConnection({
        providerId,
        autoDetectLanguage: settings.autoDetectLanguage,
        language: 'pt-BR',
      });
      if (isRecorded) {
        setRecordedStates((prev) => ({
          ...prev,
          [providerId]: result as RecordedProviderRuntimeState,
        }));
      } else {
        setProviderStates((prev) => ({
          ...prev,
          [providerId]: result as TranscriptionProviderRuntimeState,
        }));
      }
      setFeedback(result.message);
    } catch (err) {
      const message =
        err instanceof Error
          ? err.message
          : 'Erro ao testar conexão com o servidor.';
      if (isRecorded) {
        setRecordedStates((prev) => ({
          ...prev,
          [providerId]: {
            id: providerId as RecordedProviderId,
            configuredInServer: false,
            status: 'indisponivel',
            message,
            checkedAt: new Date().toISOString(),
          },
        }));
      } else {
        setProviderStates((prev) => ({
          ...prev,
          [providerId]: {
            id: providerId as TranscriptionProviderId,
            configuredInServer: false,
            status: 'indisponivel',
            message,
            checkedAt: new Date().toISOString(),
          },
        }));
      }
      setError(message);
    } finally {
      setTestingProviderId(null);
    }
  };

  const handleSaveSettings = async () => {
    if (!settings) return;
    setSaving(true);
    setError(null);
    setFeedback(null);
    try {
      const saved = await meetingService.saveProviderSettings({
        modelId: settings.modelId,
        minutesModelId: settings.minutesModelId,
        transcriptionProviderId: settings.transcriptionProviderId,
        transcriptionModelId: settings.transcriptionModelId,
        recordedProviderId: settings.recordedProviderId,
        recordedModelId: settings.recordedModelId,
        retainRecordedAudioByDefault: false,
        autoDetectLanguage: settings.autoDetectLanguage,
        language: 'pt-BR',
        includeTimestampsInMinutes: settings.includeTimestampsInMinutes,
        confirmBeforeDelete: settings.confirmBeforeDelete,
      });
      setSettings(saved);
      setFeedback(
        'Preferências não sensíveis salvas localmente no IndexedDB.'
      );
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Erro ao salvar configurações.'
      );
    } finally {
      setSaving(false);
    }
  };

  const handleRestoreDefaults = async () => {
    setSaving(true);
    setError(null);
    setFeedback(null);
    try {
      const restored = await meetingService.saveProviderSettings({
        modelId: DEFAULT_PROVIDER_SETTINGS.modelId,
        minutesModelId: DEFAULT_PROVIDER_SETTINGS.minutesModelId,
        transcriptionProviderId: DEFAULT_PROVIDER_SETTINGS.transcriptionProviderId,
        transcriptionModelId: DEFAULT_PROVIDER_SETTINGS.transcriptionModelId,
        recordedProviderId: DEFAULT_PROVIDER_SETTINGS.recordedProviderId,
        recordedModelId: DEFAULT_PROVIDER_SETTINGS.recordedModelId,
        retainRecordedAudioByDefault: false,
        autoDetectLanguage: DEFAULT_PROVIDER_SETTINGS.autoDetectLanguage,
        language: 'pt-BR',
        includeTimestampsInMinutes:
          DEFAULT_PROVIDER_SETTINGS.includeTimestampsInMinutes,
        confirmBeforeDelete: DEFAULT_PROVIDER_SETTINGS.confirmBeforeDelete,
      });
      setSettings(restored);
      setFeedback(
        'Padrão restaurado: Gemini ao vivo (gemini-3.5-transcribe-live), arquivos gravados (gemini-3.5-transcribe) e atas com gemini-4-hydrogen.'
      );
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Erro ao restaurar padrões.'
      );
    } finally {
      setSaving(false);
    }
  };

  const handleRunBenchmark = async () => {
    setError(null);
    setFeedback(null);
    setRunningBenchmark(true);
    try {
      const result = await aiService.runProviderBenchmark({
        providerA: benchProviderA,
        providerB: benchProviderB,
      });
      setBenchmarkResult(result);
      setFeedback(
        'Comparativo real executado sobre o mesmo áudio fictício em português.'
      );
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Erro ao executar comparativo com áudio fictício.'
      );
    } finally {
      setRunningBenchmark(false);
    }
  };

  const handleExportBackup = async () => {
    setError(null);
    try {
      const json = await meetingService.exportAllData();
      const blob = new Blob([json], { type: 'application/json;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `meeting-ai-backup-${new Date().toISOString().slice(0, 10)}.json`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(url);
      setFeedback('Backup estruturado exportado com sucesso.');
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Falha ao exportar dados locais.'
      );
    }
  };

  const handleConfirmReset = async () => {
    setConfirmResetOpen(false);
    setError(null);
    try {
      await meetingService.resetAllData();
      await loadAll();
      setFeedback('Todos os dados locais foram removidos.');
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Erro ao redefinir banco local.'
      );
    }
  };

  if (loading || !settings) {
    return (
      <div className="space-y-4" aria-busy="true">
        <div className="h-44 animate-pulse rounded-xl border border-[#262B38] bg-[#171A21]" />
        <div className="h-64 animate-pulse rounded-xl border border-[#262B38] bg-[#171A21]" />
      </div>
    );
  }

  const selectedDescriptor =
    TRANSCRIPTION_PROVIDER_CATALOG.find(
      (p) => p.id === settings.transcriptionProviderId
    ) ?? TRANSCRIPTION_PROVIDER_CATALOG[0];

  return (
    <div className="space-y-6 max-w-5xl">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h2 className="text-2xl font-bold tracking-tight text-[#EEF0F6]">
            Configurações
          </h2>
          <p className="mt-1 text-sm text-[#9BA3B4]">
            Gerencie provedores de transcrição, modelo Gemini para atas e chat, além do armazenamento local.
          </p>
        </div>

        <div
          role="tablist"
          aria-label="Seções de configurações"
          className="flex items-center gap-1 rounded-lg border border-[#262B38] bg-[#171A21] p-1 self-start sm:self-auto"
        >
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'ai-transcription'}
            onClick={() => setActiveTab('ai-transcription')}
            className={`h-9 rounded-md px-3.5 text-xs font-medium transition-colors whitespace-nowrap ${
              activeTab === 'ai-transcription'
                ? 'bg-[#6366F1] text-white'
                : 'text-[#9BA3B4] hover:text-[#EEF0F6]'
            }`}
          >
            IA e Transcrição
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'storage-privacy'}
            onClick={() => setActiveTab('storage-privacy')}
            className={`h-9 rounded-md px-3.5 text-xs font-medium transition-colors whitespace-nowrap ${
              activeTab === 'storage-privacy'
                ? 'bg-[#6366F1] text-white'
                : 'text-[#9BA3B4] hover:text-[#EEF0F6]'
            }`}
          >
            Armazenamento e Privacidade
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

      {activeTab === 'ai-transcription' && (
        <div className="space-y-6">
          {/* Provedores de Transcrição em Tempo Real / ASR */}
          <section className="rounded-xl border border-[#262B38] bg-[#171A21] p-6 space-y-5">
            <div className="flex flex-col gap-3 border-b border-[#262B38] pb-4 sm:flex-row sm:items-center sm:justify-between">
              <div>
                <h3 className="text-base font-semibold text-[#EEF0F6]">
                  Provedor de Transcrição (Strategy)
                </h3>
                <p className="mt-0.5 text-xs text-[#9BA3B4]">
                  Selecione o provedor padrão para novas sessões. A troca só ocorre em nova reunião com autorização explícita dos participantes; o sistema nunca ativa cobrança nem alterna de fornecedor automaticamente.
                </p>
              </div>
              <button
                type="button"
                disabled={testingProviderId !== null}
                onClick={() => handleTestConnection()}
                className="inline-flex h-10 items-center gap-2 rounded-lg border border-[#6366F1]/45 bg-[#6366F1]/15 px-4 text-xs font-medium text-[#C7D2FE] hover:bg-[#6366F1]/25 disabled:opacity-50 whitespace-nowrap shrink-0"
              >
                {testingProviderId === settings.transcriptionProviderId ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                ) : (
                  <Wifi className="h-3.5 w-3.5" aria-hidden="true" />
                )}
                <span>Testar conexão</span>
              </button>
            </div>

            <div className="space-y-3">
              {TRANSCRIPTION_PROVIDER_CATALOG.map((provider) => {
                const isSelected = settings.transcriptionProviderId === provider.id;
                const runtime = providerStates[provider.id];
                const effectiveStatus =
                  testingProviderId === provider.id
                    ? 'conectando'
                    : runtime?.status ??
                      (provider.protocolImplemented ? 'nao_configurado' : 'indisponivel');

                return (
                  <div
                    key={provider.id}
                    className={`rounded-xl border p-4 transition-colors ${
                      isSelected
                        ? 'border-[#6366F1] bg-[#1A1E29]'
                        : 'border-[#262B38] bg-[#111318] hover:border-[#343C50]'
                    }`}
                  >
                    <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                      <label className="flex items-start gap-3 cursor-pointer min-w-0 flex-1">
                        <input
                          type="radio"
                          name="transcription-provider"
                          checked={isSelected}
                          onChange={() =>
                            handleSelectTranscriptionProvider(provider.id)
                          }
                          className="mt-1 h-4 w-4 shrink-0 accent-[#6366F1]"
                        />
                        <div className="min-w-0 flex-1 space-y-1.5">
                          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
                            <span className="text-sm font-semibold text-[#EEF0F6]">
                              {provider.displayName}
                            </span>
                            <span className="font-mono text-xs text-[#818CF8]">
                              {provider.modelId}
                            </span>
                          </div>

                          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-[#9BA3B4]">
                            <span>Modo: {provider.modeLabel}</span>
                            <span aria-hidden="true">·</span>
                            <span>Idioma: {provider.language}</span>
                            <span aria-hidden="true">·</span>
                            <span>
                              Detecção automática:{' '}
                              {provider.autoDetectSupported ? 'Suportada' : 'Não suportada'}
                            </span>
                          </div>

                          <p className="text-xs text-[#9BA3B4]">
                            <span className="text-[#D1D6E3]">Gratuidade:</span>{' '}
                            {provider.freeTierCondition}
                          </p>

                          <p className="text-xs text-[#7E8799]">
                            <span className="text-[#9BA3B4]">Detecção de idioma:</span>{' '}
                            {provider.autoDetectNote}
                          </p>

                          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-[#7E8799]">
                            <Lock className="h-3 w-3 shrink-0 text-[#818CF8]" aria-hidden="true" />
                            <span>
                              {provider.isSelfHosted
                                ? 'Servidor próprio protegido no backend:'
                                : 'Segredo no servidor:'}{' '}
                              <code className="font-mono text-[#D1D6E3]">
                                {provider.serverSecretVars.join(', ')}
                              </code>
                            </span>
                          </div>

                          <p className="text-xs text-[#7E8799]">
                            <span className="text-[#9BA3B4]">Protocolo:</span>{' '}
                            {provider.protocolNote}
                          </p>

                          {runtime?.message && (
                            <p className="pt-1 text-xs text-[#D1D6E3]">
                              {runtime.message}
                            </p>
                          )}
                        </div>
                      </label>

                      <div className="flex items-center gap-3 shrink-0 pl-7 sm:pl-0">
                        <div className="text-right">
                          <div
                            className={`inline-flex items-center gap-1.5 text-xs font-medium whitespace-nowrap ${getTranscriptionStatusTextClass(
                              effectiveStatus
                            )}`}
                          >
                            {effectiveStatus === 'conectando' ? (
                              <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                            ) : effectiveStatus === 'pronto' ? (
                              <Radio className="h-3.5 w-3.5" aria-hidden="true" />
                            ) : (
                              <AlertTriangle className="h-3.5 w-3.5" aria-hidden="true" />
                            )}
                            <span>{getTranscriptionStatusLabel(effectiveStatus)}</span>
                          </div>
                          {typeof runtime?.latencyMs === 'number' && (
                            <p className="mt-0.5 font-mono text-[11px] text-[#7E8799] tabular-nums">
                              {runtime.latencyMs} ms
                            </p>
                          )}
                        </div>

                        <button
                          type="button"
                          disabled={testingProviderId !== null}
                          onClick={() => handleTestConnection(provider.id)}
                          className="h-9 rounded-lg border border-[#2B3140] bg-[#171A21] px-3 text-xs font-medium text-[#D1D6E3] hover:bg-[#222735] disabled:opacity-50 whitespace-nowrap"
                        >
                          Testar
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>

            <div className="border-t border-[#262B38] pt-4 space-y-3">
              <label
                className={`flex items-center gap-2.5 text-sm ${
                  selectedDescriptor.autoDetectSupported
                    ? 'text-[#D1D6E3] cursor-pointer'
                    : 'text-[#7E8799] cursor-not-allowed'
                }`}
              >
                <input
                  type="checkbox"
                  disabled={!selectedDescriptor.autoDetectSupported}
                  checked={
                    selectedDescriptor.autoDetectSupported &&
                    settings.autoDetectLanguage
                  }
                  onChange={(e) =>
                    setSettings({
                      ...settings,
                      autoDetectLanguage: e.target.checked,
                    })
                  }
                  className="h-4 w-4 rounded border-[#2B3140] bg-[#111318] accent-[#6366F1]"
                />
                <span>
                  Ativar detecção automática de idioma quando suportada (caso contrário fixa em pt-BR)
                </span>
              </label>

              <label className="flex items-center gap-2.5 text-sm text-[#D1D6E3] cursor-pointer">
                <input
                  type="checkbox"
                  checked={settings.includeTimestampsInMinutes}
                  onChange={(e) =>
                    setSettings({
                      ...settings,
                      includeTimestampsInMinutes: e.target.checked,
                    })
                  }
                  className="h-4 w-4 rounded border-[#2B3140] bg-[#111318] accent-[#6366F1]"
                />
                <span>Incluir marcações de tempo reais ao estruturar atas</span>
              </label>
            </div>
          </section>

          {/* Provedor separado para Importação de Arquivos Gravados (IRecordedTranscriptionProvider) */}
          <section className="rounded-xl border border-[#262B38] bg-[#171A21] p-6 space-y-5">
            <div className="flex flex-col gap-3 border-b border-[#262B38] pb-4 sm:flex-row sm:items-center sm:justify-between">
              <div className="flex items-start gap-2.5">
                <FileAudio className="mt-0.5 h-4 w-4 text-[#818CF8]" aria-hidden="true" />
                <div>
                  <h3 className="text-base font-semibold text-[#EEF0F6]">
                    Provedor para Arquivos Gravados (Importação)
                  </h3>
                  <p className="mt-0.5 text-xs text-[#9BA3B4]">
                    Configurado separadamente do streaming ao vivo. Pipeline FFmpeg no servidor: {ffmpegAvailable ? 'Disponível (MP3, WAV, M4A, OGG/OPUS, MP4, WEBM)' : 'Indisponível'} · Limite: 150 MB por arquivo.
                  </p>
                </div>
              </div>
              <button
                type="button"
                disabled={testingProviderId !== null}
                onClick={() => handleTestConnection(settings.recordedProviderId, true)}
                className="inline-flex h-10 items-center gap-2 rounded-lg border border-[#6366F1]/45 bg-[#6366F1]/15 px-4 text-xs font-medium text-[#C7D2FE] hover:bg-[#6366F1]/25 disabled:opacity-50 whitespace-nowrap shrink-0"
              >
                {testingProviderId === settings.recordedProviderId ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                ) : (
                  <Wifi className="h-3.5 w-3.5" aria-hidden="true" />
                )}
                <span>Testar arquivo</span>
              </button>
            </div>

            <div className="space-y-3">
              {RECORDED_PROVIDER_CATALOG.map((provider) => {
                const isSelected = settings.recordedProviderId === provider.id;
                const runtime = recordedStates[provider.id];
                const effectiveStatus =
                  testingProviderId === provider.id
                    ? 'conectando'
                    : runtime?.status ?? 'nao_configurado';

                return (
                  <div
                    key={provider.id}
                    className={`rounded-xl border p-4 transition-colors ${
                      isSelected
                        ? 'border-[#6366F1] bg-[#1A1E29]'
                        : 'border-[#262B38] bg-[#111318] hover:border-[#343C50]'
                    }`}
                  >
                    <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                      <label className="flex items-start gap-3 cursor-pointer min-w-0 flex-1">
                        <input
                          type="radio"
                          name="recorded-provider"
                          checked={isSelected}
                          onChange={() => handleSelectRecordedProvider(provider.id)}
                          className="mt-1 h-4 w-4 shrink-0 accent-[#6366F1]"
                        />
                        <div className="min-w-0 flex-1 space-y-1.5">
                          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
                            <span className="text-sm font-semibold text-[#EEF0F6]">
                              {provider.displayName}
                            </span>
                            <span className="font-mono text-xs text-[#818CF8]">
                              {provider.modelId}
                            </span>
                          </div>

                          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-[#9BA3B4]">
                            <span>
                              Capacidades: Arquivo {provider.capabilities.supportsFile ? 'Sim' : 'Não'}
                            </span>
                            <span aria-hidden="true">·</span>
                            <span>
                              Ao vivo: {provider.capabilities.supportsLive ? 'Sim' : 'Não'}
                            </span>
                            <span aria-hidden="true">·</span>
                            <span>
                              Diarização: {provider.capabilities.supportsDiarization ? 'Sim' : 'Não'}
                            </span>
                            <span aria-hidden="true">·</span>
                            <span>
                              Timestamps: {provider.capabilities.supportsTimestamps ? 'Sim' : 'Não'}
                            </span>
                          </div>

                          <p className="text-xs text-[#9BA3B4]">
                            <span className="text-[#D1D6E3]">Gratuidade:</span>{' '}
                            {provider.freeTierCondition}
                          </p>

                          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-[#7E8799]">
                            <Lock className="h-3 w-3 shrink-0 text-[#818CF8]" aria-hidden="true" />
                            <span>
                              {provider.isLocal
                                ? 'Servidor local no backend:'
                                : 'Segredo no servidor:'}{' '}
                              <code className="font-mono text-[#D1D6E3]">
                                {provider.serverSecretVars.join(', ')}
                              </code>
                            </span>
                          </div>

                          {runtime?.message && (
                            <p className="pt-1 text-xs text-[#D1D6E3]">
                              {runtime.message}
                            </p>
                          )}
                        </div>
                      </label>

                      <div className="flex items-center gap-3 shrink-0 pl-7 sm:pl-0">
                        <div className="text-right">
                          <div
                            className={`inline-flex items-center gap-1.5 text-xs font-medium whitespace-nowrap ${getTranscriptionStatusTextClass(
                              effectiveStatus
                            )}`}
                          >
                            {effectiveStatus === 'conectando' ? (
                              <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                            ) : effectiveStatus === 'pronto' ? (
                              <Radio className="h-3.5 w-3.5" aria-hidden="true" />
                            ) : (
                              <AlertTriangle className="h-3.5 w-3.5" aria-hidden="true" />
                            )}
                            <span>{getTranscriptionStatusLabel(effectiveStatus)}</span>
                          </div>
                          {typeof runtime?.latencyMs === 'number' && (
                            <p className="mt-0.5 font-mono text-[11px] text-[#7E8799] tabular-nums">
                              {runtime.latencyMs} ms
                            </p>
                          )}
                        </div>

                        <button
                          type="button"
                          disabled={testingProviderId !== null}
                          onClick={() => handleTestConnection(provider.id, true)}
                          className="h-9 rounded-lg border border-[#2B3140] bg-[#171A21] px-3 text-xs font-medium text-[#D1D6E3] hover:bg-[#222735] disabled:opacity-50 whitespace-nowrap"
                        >
                          Testar
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          </section>

          {/* Modelo Gemini de Texto (Atas com JSON Schema + Chat com IA) */}
          <section className="rounded-xl border border-[#262B38] bg-[#171A21] p-6 space-y-4">
            <div className="flex items-center gap-2.5 border-b border-[#262B38] pb-3.5">
              <Cpu className="h-4 w-4 text-[#818CF8]" aria-hidden="true" />
              <div>
                <h3 className="text-base font-semibold text-[#EEF0F6]">
                  Geração de Ata (JSON Schema) e Chat com IA
                </h3>
                <p className="text-xs text-[#9BA3B4]">
                  A geração de ata utiliza sempre um modelo Gemini de texto disponível com suporte a JSON Schema no servidor.
                </p>
              </div>
            </div>

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div>
                <label
                  htmlFor="minutes-text-model"
                  className="block text-xs font-medium text-[#9BA3B4] mb-1.5"
                >
                  Modelo Gemini de texto (Atas e Chat)
                </label>
                <select
                  id="minutes-text-model"
                  value={settings.minutesModelId}
                  onChange={(e) =>
                    setSettings({
                      ...settings,
                      minutesModelId: e.target.value,
                      modelId: e.target.value,
                    })
                  }
                  className="h-10 w-full rounded-lg border border-[#2B3140] bg-[#111318] px-3 text-sm text-[#EEF0F6]"
                >
                  <option value="gemini-4-hydrogen">
                    gemini-4-hydrogen (Padrão · JSON Schema)
                  </option>
                  <option value="gemini-3.1-flash-lite">
                    gemini-3.1-flash-lite (Compacto · JSON Schema)
                  </option>
                </select>
              </div>

              <div className="rounded-lg border border-[#262B38] bg-[#111318] p-3.5 flex flex-col justify-center">
                <span className="text-xs text-[#9BA3B4]">
                  Status do modelo de texto no servidor
                </span>
                <span
                  className={`mt-1 text-sm font-medium ${
                    health?.geminiConfigured
                      ? 'text-emerald-400'
                      : 'text-amber-400'
                  }`}
                >
                  {health
                    ? health.geminiConfigured
                      ? 'Pronto (GEMINI_API_KEY ativa no servidor)'
                      : 'Não configurado (defina GEMINI_API_KEY)'
                    : 'Indisponível (servidor inacessível)'}
                </span>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[#262B38] pt-4">
              <p className="text-xs text-[#7E8799] tabular-nums">
                Última gravação local: {formatDateTimeBr(settings.updatedAt)}
              </p>

              <div className="flex flex-wrap items-center gap-3">
                <button
                  type="button"
                  disabled={saving}
                  onClick={handleRestoreDefaults}
                  className="inline-flex h-10 items-center gap-2 rounded-lg border border-[#2B3140] bg-[#1D212B] px-4 text-sm font-medium text-[#D1D6E3] hover:bg-[#252A37] disabled:opacity-50 whitespace-nowrap"
                >
                  <RotateCcw className="h-4 w-4" aria-hidden="true" />
                  <span>Restaurar padrão</span>
                </button>
                <button
                  type="button"
                  disabled={saving}
                  onClick={handleSaveSettings}
                  className="inline-flex h-10 items-center gap-2 rounded-lg bg-[#6366F1] px-4 text-sm font-medium text-white hover:bg-[#5457E5] disabled:opacity-50 whitespace-nowrap"
                >
                  <Save className="h-4 w-4" aria-hidden="true" />
                  <span>Salvar preferências</span>
                </button>
              </div>
            </div>
          </section>

          {/* Comparativo real entre dois provedores no mesmo áudio fictício */}
          <section className="rounded-xl border border-[#262B38] bg-[#171A21] p-6 space-y-5">
            <div className="flex flex-col gap-3 border-b border-[#262B38] pb-4 sm:flex-row sm:items-center sm:justify-between">
              <div>
                <h3 className="text-base font-semibold text-[#EEF0F6]">
                  Comparativo com Áudio Fictício (2 Provedores)
                </h3>
                <p className="mt-0.5 text-xs text-[#9BA3B4]">
                  Mede latência real até o primeiro texto e segmento final, além de erros em nomes próprios, números e termos técnicos usando o mesmo áudio fictício sintetizado em pt-BR.
                </p>
              </div>
              <button
                type="button"
                disabled={runningBenchmark || benchProviderA === benchProviderB}
                onClick={handleRunBenchmark}
                className="inline-flex h-10 items-center gap-2 rounded-lg bg-[#6366F1] px-4 text-xs font-medium text-white hover:bg-[#5457E5] disabled:opacity-50 whitespace-nowrap shrink-0"
              >
                {runningBenchmark ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                ) : (
                  <Radio className="h-3.5 w-3.5" aria-hidden="true" />
                )}
                <span>
                  {runningBenchmark
                    ? 'Executando comparativo...'
                    : 'Executar comparativo real'}
                </span>
              </button>
            </div>

            {benchmarkRef && (
              <div className="space-y-4">
                <div className="rounded-lg border border-[#262B38] bg-[#111318] p-3.5 text-xs space-y-1.5">
                  <p className="font-medium text-[#EEF0F6]">
                    Roteiro fictício de referência ({benchmarkRef.reference.title}):
                  </p>
                  <p className="text-[#9BA3B4] leading-relaxed">
                    “{benchmarkRef.reference.scriptPtBr}”
                  </p>
                  <p className="text-[11px] text-[#7E8799]">
                    Alvos avaliados — Nomes: {benchmarkRef.reference.expectedNames.join(', ')} · Números:{' '}
                    {benchmarkRef.reference.expectedNumbers.map((n) => n.label).join(', ')} · Termos técnicos:{' '}
                    {benchmarkRef.reference.expectedTechnicalTerms.map((t) => t.label).join(', ')}
                  </p>
                </div>

                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                  <div>
                    <label
                      htmlFor="bench-provider-a"
                      className="block text-xs font-medium text-[#9BA3B4] mb-1.5"
                    >
                      Provedor A
                    </label>
                    <select
                      id="bench-provider-a"
                      value={benchProviderA}
                      onChange={(e) => setBenchProviderA(e.target.value)}
                      className="h-10 w-full rounded-lg border border-[#2B3140] bg-[#111318] px-3 text-sm text-[#EEF0F6]"
                    >
                      {benchmarkRef.supportedProviders.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.label} {p.configured ? '(Configurado)' : '(Não configurado)'}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label
                      htmlFor="bench-provider-b"
                      className="block text-xs font-medium text-[#9BA3B4] mb-1.5"
                    >
                      Provedor B
                    </label>
                    <select
                      id="bench-provider-b"
                      value={benchProviderB}
                      onChange={(e) => setBenchProviderB(e.target.value)}
                      className="h-10 w-full rounded-lg border border-[#2B3140] bg-[#111318] px-3 text-sm text-[#EEF0F6]"
                    >
                      {benchmarkRef.supportedProviders.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.label} {p.configured ? '(Configurado)' : '(Não configurado)'}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
              </div>
            )}

            {benchmarkResult && (
              <div className="space-y-4 border-t border-[#262B38] pt-4">
                <p className="text-xs text-[#9BA3B4] tabular-nums">
                  Áudio WAV 16 kHz mono ({benchmarkResult.audioFixture.durationSeconds}s ·{' '}
                  {Math.round(benchmarkResult.audioFixture.sizeBytes / 1024)} KB · gerado via{' '}
                  <code className="font-mono text-[#D1D6E3]">
                    {benchmarkResult.audioFixture.generatedByModel}
                  </code>
                  )
                </p>

                <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
                  {benchmarkResult.results.map((item) => (
                    <div
                      key={item.providerId}
                      className="rounded-xl border border-[#262B38] bg-[#111318] p-4 space-y-3"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div>
                          <h4 className="text-sm font-semibold text-[#EEF0F6]">
                            {item.modelId}
                          </h4>
                          <p className="text-[11px] text-[#9BA3B4]">{item.modeLabel}</p>
                        </div>
                        <span
                          className={`text-xs font-medium ${
                            item.status === 'concluido'
                              ? 'text-emerald-400'
                              : 'text-amber-400'
                          }`}
                        >
                          {item.status}
                        </span>
                      </div>

                      {item.errorMessage ? (
                        <p className="text-xs text-rose-300">{item.errorMessage}</p>
                      ) : (
                        <>
                          <div className="grid grid-cols-3 gap-2 rounded-lg border border-[#262B38] bg-[#171A21] p-2.5 text-center tabular-nums">
                            <div>
                              <span className="block text-[10px] text-[#7E8799]">
                                1º texto
                              </span>
                              <span className="text-xs font-semibold text-[#EEF0F6]">
                                {item.latencyToFirstTextMs !== null
                                  ? `${item.latencyToFirstTextMs} ms`
                                  : '—'}
                              </span>
                            </div>
                            <div>
                              <span className="block text-[10px] text-[#7E8799]">
                                1º seg. final
                              </span>
                              <span className="text-xs font-semibold text-[#EEF0F6]">
                                {item.latencyToFinalSegmentMs !== null
                                  ? `${item.latencyToFinalSegmentMs} ms`
                                  : '—'}
                              </span>
                            </div>
                            <div>
                              <span className="block text-[10px] text-[#7E8799]">
                                Total
                              </span>
                              <span className="text-xs font-semibold text-[#EEF0F6]">
                                {item.totalDurationMs} ms
                              </span>
                            </div>
                          </div>

                          <div className="space-y-1 text-xs">
                            <p className="text-[#D1D6E3]">
                              <strong>Erros em nomes:</strong>{' '}
                              {item.nameFindings.missed.length === 0
                                ? '0 (todos preservados)'
                                : `${item.nameFindings.missed.length} ausente(s)/alterado(s): ${item.nameFindings.missed.join(', ')}`}
                            </p>
                            <p className="text-[#D1D6E3]">
                              <strong>Erros em números:</strong>{' '}
                              {item.numberFindings.missed.length === 0
                                ? '0 (todos preservados)'
                                : `${item.numberFindings.missed.length} ausente(s)/alterado(s): ${item.numberFindings.missed.join(', ')}`}
                            </p>
                            <p className="text-[#D1D6E3]">
                              <strong>Erros em termos técnicos:</strong>{' '}
                              {item.technicalTermFindings.missed.length === 0
                                ? '0 (todos preservados)'
                                : `${item.technicalTermFindings.missed.length} ausente(s)/alterado(s): ${item.technicalTermFindings.missed.join(', ')}`}
                            </p>
                          </div>

                          <div className="rounded-lg border border-[#262B38] bg-[#171A21] p-3 text-xs text-[#D1D6E3] leading-relaxed">
                            <span className="block text-[11px] font-medium text-[#7E8799] mb-1">
                              Transcrição obtida ({item.finalSegmentCount} segmento(s) final(is),{' '}
                              {item.partialCount} parcial(is)):
                            </span>
                            {item.transcript || '(vazio)'}
                          </div>
                        </>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            )}
          </section>
        </div>
      )}

      {activeTab === 'storage-privacy' && (
        <div className="space-y-6">
          <section className="rounded-xl border border-[#262B38] bg-[#171A21] p-6 space-y-4">
            <div className="flex items-center gap-2.5 border-b border-[#262B38] pb-3.5">
              <Server className="h-4 w-4 text-[#818CF8]" aria-hidden="true" />
              <h3 className="text-base font-semibold text-[#EEF0F6]">
                Segurança de segredos e servidores próprios
              </h3>
            </div>

            <div className="flex items-start gap-2.5 rounded-lg border border-[#262B38] bg-[#111318] p-4 text-xs leading-relaxed text-[#9BA3B4]">
              <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-[#818CF8]" aria-hidden="true" />
              <div className="space-y-1.5">
                <p className="text-[#D1D6E3] font-medium">
                  Separação estrita entre preferências locais e credenciais de servidor
                </p>
                <p>
                  O navegador persiste apenas preferências não sensíveis (provedores de streaming e arquivos gravados, modelo, idioma pt-BR e flags de interface). Chaves de API (<code className="font-mono">GEMINI_API_KEY</code>, <code className="font-mono">ASSEMBLYAI_API_KEY</code>, <code className="font-mono">GROQ_API_KEY</code>) e URLs/tokens de servidores próprios (<code className="font-mono">FASTER_WHISPER_URL</code>, <code className="font-mono">NEMOTRON_ASR_URL</code>, <code className="font-mono">REALTIMESTT_URL</code>) existem somente nas variáveis protegidas do servidor. Arquivos temporários de importação no servidor são apagados imediatamente após o término, cancelamento ou TTL de 30 minutos.
                </p>
              </div>
            </div>

            <label className="flex items-center gap-2.5 text-sm text-[#D1D6E3] cursor-pointer pt-1">
              <input
                type="checkbox"
                checked={settings.confirmBeforeDelete}
                onChange={(e) =>
                  setSettings({
                    ...settings,
                    confirmBeforeDelete: e.target.checked,
                  })
                }
                className="h-4 w-4 rounded border-[#2B3140] bg-[#111318] accent-[#6366F1]"
              />
              <span>Exigir confirmação antes de excluir registros</span>
            </label>

            <div className="flex justify-end">
              <button
                type="button"
                disabled={saving}
                onClick={handleSaveSettings}
                className="inline-flex h-10 items-center gap-2 rounded-lg bg-[#6366F1] px-4 text-sm font-medium text-white hover:bg-[#5457E5] disabled:opacity-50"
              >
                <Save className="h-4 w-4" aria-hidden="true" />
                <span>Salvar preferências</span>
              </button>
            </div>
          </section>

          <section className="rounded-xl border border-[#262B38] bg-[#171A21] p-6 space-y-4">
            <h3 className="text-base font-semibold text-[#EEF0F6]">
              Armazenamento local (IndexedDB)
            </h3>
            <p className="text-sm text-[#9BA3B4]">
              Todos os registros estruturados (reuniões, participantes, metadados de gravações, segmentos, atas, ações e agenda) são mantidos no navegador via IndexedDB, sem gravação de áudio bruto.
            </p>
            <div className="flex flex-wrap items-center gap-3 pt-1">
              <button
                type="button"
                onClick={handleExportBackup}
                className="inline-flex h-10 items-center gap-2 rounded-lg border border-[#2B3140] bg-[#1D212B] px-4 text-sm font-medium text-[#EEF0F6] hover:bg-[#252A37]"
              >
                <Download className="h-4 w-4 text-[#818CF8]" aria-hidden="true" />
                <span>Exportar backup JSON</span>
              </button>
              <button
                type="button"
                onClick={() => setConfirmResetOpen(true)}
                className="inline-flex h-10 items-center gap-2 rounded-lg border border-rose-500/35 bg-rose-950/25 px-4 text-sm font-medium text-rose-300 hover:bg-rose-950/50"
              >
                <Trash2 className="h-4 w-4" aria-hidden="true" />
                <span>Limpar dados locais</span>
              </button>
            </div>
          </section>
        </div>
      )}

      <ConfirmDialog
        open={confirmResetOpen}
        title="Limpar todos os dados locais"
        description="Esta operação apaga permanentemente todas as reuniões, participantes, transcrições, atas, plano de ação e eventos da agenda salvos neste navegador."
        confirmLabel="Apagar tudo"
        onConfirm={handleConfirmReset}
        onCancel={() => setConfirmResetOpen(false)}
      />
    </div>
  );
}
