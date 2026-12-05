import type {
  NormalizedTranscriptionSegment,
  TranscriptionProviderDescriptor,
  TranscriptionProviderId,
} from '../../models';
import type { AudioCaptureSource } from './audioCapture';

export interface TranscriptionStartOptions {
  meetingId: string;
  language: 'pt-BR';
  autoDetectLanguage: boolean;
  audioSource: AudioCaptureSource;
  getElapsedSeconds?: () => number;
}

export interface TranscriptionProviderError {
  code: string;
  message: string;
  status: 'nao_configurado' | 'indisponivel' | 'cota_esgotada';
}

export interface TranscriptionGapNotice {
  id: string;
  startedAtSeconds: number;
  endedAtSeconds: number | null;
  reason: string;
  resolved: boolean;
}

export type TranscriptionResultCallback = (
  segment: NormalizedTranscriptionSegment
) => void;

export type TranscriptionErrorCallback = (
  error: TranscriptionProviderError
) => void;

export type TranscriptionStateCallback = (
  state:
    | 'conectando'
    | 'pronto'
    | 'pausado'
    | 'reconectando'
    | 'finalizando'
    | 'encerrado'
) => void;

export interface ITranscriptionProvider {
  readonly id: TranscriptionProviderId;
  readonly modelId: string;
  start(options: TranscriptionStartOptions): Promise<void>;
  sendAudio(pcm16kBase64: string): void;
  pause(): void;
  resume(): void;
  stop(): Promise<void>;
  reconnect?(): Promise<void>;
  onResult(callback: TranscriptionResultCallback): () => void;
  onError(callback: TranscriptionErrorCallback): () => void;
  onStateChange?(callback: TranscriptionStateCallback): () => void;
  onAudioLevel?(callback: (rmsLevel: number) => void): () => void;
  onGap?(callback: (gap: TranscriptionGapNotice) => void): () => void;
}

export const TRANSCRIPTION_PROVIDER_CATALOG: TranscriptionProviderDescriptor[] = [
  {
    id: 'gemini_live_stt',
    displayName: 'Google Gemini (Live API)',
    modelId: 'gemini-3.5-transcribe-live',
    mode: 'streaming',
    modeLabel: 'Streaming em tempo real (WebSocket v1beta)',
    language: 'pt-BR',
    autoDetectSupported: true,
    autoDetectNote:
      'Suportada (languageCodes vazio ativa detecção automática; ou fixo em pt-BR)',
    freeTierCondition:
      'Compatível com camada gratuita da Gemini API (sem ativação de faturamento; sujeita a limites de cota)',
    isFreeTierCompatible: true,
    isSelfHosted: false,
    serverSecretVars: ['GEMINI_API_KEY'],
    protocolImplemented: true,
    protocolNote:
      'Protocolo oficial Live API BidiGenerateContent (PCM 16kHz -> texto parcial e final).',
  },
  {
    id: 'assemblyai_stt_3_7',
    displayName: 'AssemblyAI STT 3.7 Realtime',
    modelId: 'assemblyai-stt-3-7-realtime',
    mode: 'streaming',
    modeLabel: 'Streaming em tempo real (WebSocket v3)',
    language: 'pt-BR',
    autoDetectSupported: true,
    autoDetectNote: 'Suportada quando habilitada na sessão WebSocket v3 do provedor',
    freeTierCondition:
      'Créditos gratuitos iniciais de avaliação (sem ativação automática de cobrança)',
    isFreeTierCompatible: false,
    isSelfHosted: false,
    serverSecretVars: ['ASSEMBLYAI_API_KEY'],
    protocolImplemented: true,
    protocolNote:
      'Conector oficial AssemblyAI Streaming v3 (PCM 16kHz binário -> Turn parcial/final com timestamps de palavras e Terminate).',
  },
  {
    id: 'groq_whisper_v3',
    displayName: 'Groq Whisper Large v3',
    modelId: 'whisper-large-v3',
    mode: 'batch_chunks',
    modeLabel: 'Por segmentos (~5–10s), não streaming nativo',
    language: 'pt-BR',
    autoDetectSupported: true,
    autoDetectNote: 'Suportada automaticamente quando parâmetro language é omitido',
    freeTierCondition:
      'Camada gratuita da Groq com limites de RPM e mínimo faturável de 10s por segmento',
    isFreeTierCompatible: true,
    isSelfHosted: false,
    serverSecretVars: ['GROQ_API_KEY'],
    protocolImplemented: true,
    protocolNote:
      'Modo por segmentos (~7,5s em arquivos WAV PCM 16kHz independentes, 1,5s de sobreposição, deduplicação de fronteira e prompt de contexto). Não é streaming nativo.',
  },
  {
    id: 'groq_whisper_v3_turbo',
    displayName: 'Groq Whisper Large v3 Turbo',
    modelId: 'whisper-large-v3-turbo',
    mode: 'batch_chunks',
    modeLabel: 'Por segmentos (~5–10s), não streaming nativo',
    language: 'pt-BR',
    autoDetectSupported: true,
    autoDetectNote: 'Suportada automaticamente quando parâmetro language é omitido',
    freeTierCondition:
      'Camada gratuita da Groq com limites de RPM e mínimo faturável de 10s por segmento',
    isFreeTierCompatible: true,
    isSelfHosted: false,
    serverSecretVars: ['GROQ_API_KEY'],
    protocolImplemented: true,
    protocolNote:
      'Modo por segmentos (~7,5s em arquivos WAV PCM 16kHz independentes, 1,5s de sobreposição, deduplicação de fronteira e prompt de contexto). Não é streaming nativo.',
  },
  {
    id: 'nvidia_nemotron_asr',
    displayName: 'NVIDIA Nemotron 3.5 ASR Streaming 0.6B',
    modelId: 'nemotron-3.5-asr-streaming-0.6b',
    mode: 'self_hosted_streaming',
    modeLabel: 'Streaming em servidor próprio autenticado',
    language: 'pt-BR',
    autoDetectSupported: false,
    autoDetectNote: 'Não suportada neste perfil (idioma definido pelo modelo carregado)',
    freeTierCondition:
      'Servidor próprio sem custo de API externa (requer infraestrutura própria autenticada)',
    isFreeTierCompatible: true,
    isSelfHosted: true,
    serverSecretVars: ['NEMOTRON_ASR_URL', 'NEMOTRON_ASR_TOKEN'],
    protocolImplemented: true,
    protocolNote:
      'Conecta exclusivamente a servidor próprio autenticado via URL + Bearer Token protegidos no backend. Nunca simulado no AI Studio.',
  },
  {
    id: 'faster_whisper_realtimestt',
    displayName: 'Faster-Whisper / RealtimeSTT',
    modelId: 'faster-whisper / RealtimeSTT',
    mode: 'self_hosted_streaming',
    modeLabel: 'Streaming em servidor próprio autenticado',
    language: 'pt-BR',
    autoDetectSupported: true,
    autoDetectNote: 'Suportada pelo motor Faster-Whisper quando language não é fixado',
    freeTierCondition:
      'Open-source auto-hospedado sem cobrança por minuto (requer infraestrutura própria autenticada)',
    isFreeTierCompatible: true,
    isSelfHosted: true,
    serverSecretVars: ['REALTIMESTT_URL', 'REALTIMESTT_TOKEN'],
    protocolImplemented: true,
    protocolNote:
      'Conecta exclusivamente a servidor próprio autenticado via URL + Bearer Token protegidos no backend. Nunca simulado no AI Studio.',
  },
];

export function getProviderDescriptor(
  id: TranscriptionProviderId
): TranscriptionProviderDescriptor {
  return (
    TRANSCRIPTION_PROVIDER_CATALOG.find((item) => item.id === id) ??
    TRANSCRIPTION_PROVIDER_CATALOG[0]
  );
}
