import type {
  NormalizedTranscriptionSegment,
  RecordedProviderCapabilities,
  RecordedProviderDescriptor,
  RecordedProviderId,
} from '../../models';

export interface PreparedAudioChunk {
  chunkId: string;
  orderIndex: number;
  startOffsetMs: number;
  endOffsetMs: number;
  durationMs: number;
  sizeBytes: number;
  mimeType: string;
}

export interface PreparedRecordingJob {
  jobId: string;
  fileName: string;
  detectedFormat: string;
  detectedCodec: string;
  durationSeconds: number | null;
  audioExtractedFromVideo: boolean;
  chunks: PreparedAudioChunk[];
}

export interface RecordedTranscriptionChunkParams {
  meetingId: string;
  sourceFileId: string;
  jobId: string;
  chunk: PreparedAudioChunk;
  cumulativeFileBaseMs: number;
  providerId: RecordedProviderId;
  language: 'pt-BR';
  autoDetectLanguage: boolean;
  signal?: AbortSignal;
}

export interface RecordedChunkTranscriptionResult {
  chunkId: string;
  providerId: RecordedProviderId;
  modelId: string;
  segments: NormalizedTranscriptionSegment[];
  timestampsReliable: boolean;
  hasInaudibleParts: boolean;
}

/**
 * Contrato independente para transcrição de arquivos gravados (Strategy separado do streaming ao vivo).
 */
export interface IRecordedTranscriptionProvider {
  readonly id: RecordedProviderId;
  readonly modelId: string;
  readonly capabilities: RecordedProviderCapabilities;
  prepareFile(file: File, signal?: AbortSignal): Promise<PreparedRecordingJob>;
  transcribeChunk(
    params: RecordedTranscriptionChunkParams
  ): Promise<RecordedChunkTranscriptionResult>;
  cleanupJob(jobId: string): Promise<void>;
}

export const RECORDED_PROVIDER_CATALOG: RecordedProviderDescriptor[] = [
  {
    id: 'gemini_file_stt',
    displayName: 'Google Gemini (Transcrição de Áudio Gravado)',
    modelId: 'gemini-3.5-transcribe',
    language: 'pt-BR',
    autoDetectSupported: true,
    autoDetectNote:
      'Suportada; quando desativada orienta explicitamente transcrição em português do Brasil (pt-BR).',
    freeTierCondition:
      'Compatível com camada gratuita da Gemini API via GEMINI_API_KEY no servidor (sem cobrança automática).',
    isFreeTierCompatible: true,
    isLocal: false,
    serverSecretVars: ['GEMINI_API_KEY'],
    protocolImplemented: true,
    protocolNote:
      'Processa segmentos de áudio extraídos via generateContent / Files API com remoção imediata após o uso.',
    capabilities: {
      supportsLive: false,
      supportsFile: true,
      supportsDiarization: false,
      supportsTimestamps: true,
      isLocal: false,
      maxFileSizeMb: 150,
      maxChunkMinutes: 5,
    },
  },
  {
    id: 'groq_whisper_v3_file',
    displayName: 'Groq Whisper Large v3 (Arquivos)',
    modelId: 'whisper-large-v3',
    language: 'pt-BR',
    autoDetectSupported: true,
    autoDetectNote: 'Suportada quando o parâmetro language é omitido na chamada REST.',
    freeTierCondition:
      'Camada gratuita da Groq sujeita a limites estritos de requisições e áudio por minuto.',
    isFreeTierCompatible: true,
    isLocal: false,
    serverSecretVars: ['GROQ_API_KEY'],
    protocolImplemented: true,
    protocolNote:
      'Requer GROQ_API_KEY configurada no servidor; retorna timestamps de segmento via verbose_json.',
    capabilities: {
      supportsLive: false,
      supportsFile: true,
      supportsDiarization: false,
      supportsTimestamps: true,
      isLocal: false,
      maxFileSizeMb: 150,
      maxChunkMinutes: 5,
    },
  },
  {
    id: 'groq_whisper_v3_turbo_file',
    displayName: 'Groq Whisper Large v3 Turbo (Arquivos)',
    modelId: 'whisper-large-v3-turbo',
    language: 'pt-BR',
    autoDetectSupported: true,
    autoDetectNote: 'Suportada quando o parâmetro language é omitido na chamada REST.',
    freeTierCondition:
      'Camada gratuita da Groq sujeita a limites estritos de requisições e áudio por minuto.',
    isFreeTierCompatible: true,
    isLocal: false,
    serverSecretVars: ['GROQ_API_KEY'],
    protocolImplemented: true,
    protocolNote:
      'Requer GROQ_API_KEY configurada no servidor; otimizado para menor latência em blocos.',
    capabilities: {
      supportsLive: false,
      supportsFile: true,
      supportsDiarization: false,
      supportsTimestamps: true,
      isLocal: false,
      maxFileSizeMb: 150,
      maxChunkMinutes: 5,
    },
  },
  {
    id: 'assemblyai_file',
    displayName: 'AssemblyAI (Arquivos + Diarização)',
    modelId: 'universal-2',
    language: 'pt-BR',
    autoDetectSupported: true,
    autoDetectNote: 'Suporta detecção automática de idioma ou fixo em pt.',
    freeTierCondition:
      'Créditos gratuitos iniciais de avaliação (sem renovação gratuita contínua).',
    isFreeTierCompatible: false,
    isLocal: false,
    serverSecretVars: ['ASSEMBLYAI_API_KEY'],
    protocolImplemented: true,
    protocolNote:
      'Requer ASSEMBLYAI_API_KEY no servidor; suporta upload de áudio, diarização genérica (Falante 1/2) e timestamps.',
    capabilities: {
      supportsLive: false,
      supportsFile: true,
      supportsDiarization: true,
      supportsTimestamps: true,
      isLocal: false,
      maxFileSizeMb: 150,
      maxChunkMinutes: 10,
    },
  },
  {
    id: 'faster_whisper_local',
    displayName: 'Faster-Whisper Local (Servidor Próprio)',
    modelId: 'faster-whisper-local',
    language: 'pt-BR',
    autoDetectSupported: true,
    autoDetectNote: 'Detecção nativa quando language não é fixado no servidor local.',
    freeTierCondition:
      'Execução local/auto-hospedada sem envio de áudio para serviços de nuvem externos.',
    isFreeTierCompatible: true,
    isLocal: true,
    serverSecretVars: ['FASTER_WHISPER_URL', 'FASTER_WHISPER_TOKEN'],
    protocolImplemented: true,
    protocolNote:
      'Disponível somente quando FASTER_WHISPER_URL está configurada no servidor (compatível com endpoint HTTP /asr ou /v1/audio/transcriptions).',
    capabilities: {
      supportsLive: false,
      supportsFile: true,
      supportsDiarization: false,
      supportsTimestamps: true,
      isLocal: true,
      maxFileSizeMb: 150,
      maxChunkMinutes: 5,
    },
  },
];

export function getRecordedProviderDescriptor(
  id: RecordedProviderId
): RecordedProviderDescriptor {
  return (
    RECORDED_PROVIDER_CATALOG.find((item) => item.id === id) ??
    RECORDED_PROVIDER_CATALOG[0]
  );
}

function normalizeWords(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .split(/\s+/)
    .filter(Boolean);
}

/**
 * Consolida segmentos de blocos consecutivos que possuem sobreposição temporal curta (ex.: 3s),
 * removendo apenas duplicação exata na fronteira de sobreposição sem apagar repetições legítimas no meio da fala.
 */
export function consolidateOverlappingSegment(
  previousText: string,
  nextText: string,
  isOverlapBoundary: boolean
): string {
  const cleanNext = nextText.trim();
  if (!cleanNext || !isOverlapBoundary || !previousText.trim()) {
    return cleanNext;
  }

  const prevWords = normalizeWords(previousText);
  const nextRawTokens = cleanNext.split(/\s+/);
  const nextWords = normalizeWords(cleanNext);

  if (prevWords.length === 0 || nextWords.length === 0) {
    return cleanNext;
  }

  // Verifica se o início de nextText coincide com o sufixo final de previousText (entre 3 e 14 palavras)
  const maxCheck = Math.min(14, prevWords.length, nextWords.length);
  for (let overlapLen = maxCheck; overlapLen >= 3; overlapLen--) {
    const prevTail = prevWords.slice(prevWords.length - overlapLen).join(' ');
    const nextHead = nextWords.slice(0, overlapLen).join(' ');
    if (prevTail === nextHead) {
      // Remove apenas os primeiros `overlapLen` tokens correspondentes do próximo bloco
      let removedNormCount = 0;
      let cutIdx = 0;
      while (cutIdx < nextRawTokens.length && removedNormCount < overlapLen) {
        const tokenNorm = normalizeWords(nextRawTokens[cutIdx]);
        removedNormCount += tokenNorm.length;
        cutIdx++;
      }
      return nextRawTokens.slice(cutIdx).join(' ').trim();
    }
  }

  return cleanNext;
}
