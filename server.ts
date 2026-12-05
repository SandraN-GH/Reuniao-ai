import 'dotenv/config';
import crypto from 'crypto';
import express from 'express';
import type { Request, Response } from 'express';
import fs from 'fs';
import http from 'http';
import multer from 'multer';
import path from 'path';
import { fileURLToPath } from 'url';
import { GoogleGenAI, Modality } from '@google/genai';
import type { LiveServerMessage } from '@google/genai';
import { WebSocket, WebSocketServer } from 'ws';
import {
  generateStructuredMinutesWithGemini,
  type MinutesMeetingContextInput,
} from './server/minutesGenerator';
import {
  runAssistantChatWithTools,
  type AuthorizedWorkspaceContext,
  type RagRetrievedPassageInput,
} from './server/assistantTools';
import {
  RECORDED_ALLOWED_EXTENSIONS,
  RECORDED_CHUNK_SECONDS,
  RECORDED_MAX_FILE_SIZE_BYTES,
  RECORDED_OVERLAP_SECONDS,
  RECORDED_TRANSCRIBE_MODEL,
  RECORDED_UPLOAD_BASE_DIR,
  checkFfmpegAvailable,
  cleanupJobFiles,
  ensureTempBaseDir,
  getPreparedJob,
  transcribeChunkWithAssemblyAi,
  transcribeChunkWithGemini,
  transcribeChunkWithGroq,
  transcribeChunkWithLocalFasterWhisper,
  validateAndPrepareAudioChunks,
  type RecordedProviderId,
} from './server/recordedPipeline';
import {
  handleAssemblyAiWsBridge,
  handleGroqSegmentedWsBridge,
  handleSelfHostedAsrWsBridge,
  testAssemblyAiRealtimeConnection,
  testGroqModelConnection,
  testSelfHostedAsrConnection,
  validateSelfHostedEndpointUrl,
} from './server/liveProviders';
import {
  FICTIONAL_BENCHMARK_REFERENCE,
  runProviderComparisonBenchmark,
  type BenchmarkProviderId,
} from './server/providerBenchmark';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const ALLOWED_TEXT_MODELS = new Set(['gemini-4-hydrogen', 'gemini-3.1-flash-lite']);
const DEFAULT_TEXT_MODEL = 'gemini-4-hydrogen';
const LIVE_TRANSCRIBE_MODEL = 'gemini-3.5-transcribe-live';

type ProviderStatus =
  | 'nao_configurado'
  | 'pronto'
  | 'conectando'
  | 'indisponivel'
  | 'cota_esgotada';

interface ChatTurnInput {
  role: 'user' | 'assistant';
  content: string;
}

interface MeetingContextInput {
  meetingId?: string;
  title?: string;
  objective?: string;
  modality?: string;
  scheduledAt?: string;
  agendaItems?: string[];
  participants?: Array<{ name: string; role?: string }>;
  transcriptSegments?: Array<{ speakerName: string; timestampSeconds: number; text: string }>;
  minutes?: { summary?: string; decisions?: string[]; keyPoints?: string[] } | null;
  actionItems?: Array<{ title: string; status: string; priority: string; dueDate?: string }>;
}

function getConfiguredEnvSecret(name: string, placeholder?: string): string | null {
  const raw = process.env[name]?.trim();
  if (!raw || (placeholder && raw === placeholder)) {
    return null;
  }
  return raw;
}

function getGeminiApiKey(): string | null {
  return getConfiguredEnvSecret('GEMINI_API_KEY', 'MY_GEMINI_API_KEY');
}

function createGeminiTextClient(apiKey: string): GoogleGenAI {
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

// Cliente Live API dedicado em escopo de módulo (v1beta obrigatório para BidiGenerateContent)
let cachedLiveKey: string | null = getGeminiApiKey();
let liveAi: GoogleGenAI | null = cachedLiveKey
  ? new GoogleGenAI({
      apiKey: cachedLiveKey,
      apiVersion: 'v1beta',
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    })
  : null;

function getLiveAiClient(): GoogleGenAI | null {
  const currentKey = getGeminiApiKey();
  if (!currentKey) {
    cachedLiveKey = null;
    liveAi = null;
    return null;
  }
  if (!liveAi || cachedLiveKey !== currentKey) {
    cachedLiveKey = currentKey;
    liveAi = new GoogleGenAI({
      apiKey: currentKey,
      apiVersion: 'v1beta',
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    });
  }
  return liveAi;
}

function resolveTextModel(requested?: unknown): string {
  if (typeof requested === 'string' && ALLOWED_TEXT_MODELS.has(requested)) {
    return requested;
  }
  return DEFAULT_TEXT_MODEL;
}

function formatSeconds(totalSeconds: number): string {
  const mins = Math.floor(Math.max(0, totalSeconds) / 60);
  const secs = Math.floor(Math.max(0, totalSeconds) % 60);
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

function buildContextPromptBlock(ctx?: MeetingContextInput | null): string {
  if (!ctx || !ctx.title) {
    return 'Nenhuma reunião específica foi selecionada como contexto. Responda apenas sobre orientações gerais de organização de reuniões ou peça que o usuário selecione ou registre uma reunião real.';
  }

  const lines: string[] = [
    `Reunião selecionada: ${ctx.title}`,
    ctx.objective ? `Objetivo: ${ctx.objective}` : '',
    ctx.modality ? `Modalidade: ${ctx.modality}` : '',
    ctx.scheduledAt ? `Data/Hora: ${ctx.scheduledAt}` : '',
  ].filter(Boolean);

  if (ctx.agendaItems && ctx.agendaItems.length > 0) {
    lines.push('Pauta:');
    ctx.agendaItems.forEach((item, idx) => {
      lines.push(`  ${idx + 1}. ${item}`);
    });
  }

  if (ctx.participants && ctx.participants.length > 0) {
    lines.push(
      `Participantes: ${ctx.participants
        .map((p) => (p.role ? `${p.name} (${p.role})` : p.name))
        .join(', ')}`
    );
  }

  if (ctx.transcriptSegments && ctx.transcriptSegments.length > 0) {
    lines.push('Segmentos de transcrição registrados:');
    ctx.transcriptSegments.slice(0, 120).forEach((seg) => {
      const prefix = seg.speakerName ? `${seg.speakerName}: ` : '';
      lines.push(`  [${formatSeconds(seg.timestampSeconds)}] ${prefix}${seg.text}`);
    });
  } else {
    lines.push('Segmentos de transcrição registrados: nenhum segmento registrado até o momento.');
  }

  if (ctx.minutes?.summary) {
    lines.push(`Ata registrada (resumo): ${ctx.minutes.summary}`);
  }

  if (ctx.actionItems && ctx.actionItems.length > 0) {
    lines.push('Itens de ação vinculados:');
    ctx.actionItems.forEach((item) => {
      lines.push(
        `  - ${item.title} [status: ${item.status}, prioridade: ${item.priority}${
          item.dueDate ? `, prazo: ${item.dueDate}` : ''
        }]`
      );
    });
  }

  return lines.join('\n');
}

function mapGeminiError(error: unknown): {
  status: number;
  message: string;
  code: string;
  providerStatus: ProviderStatus;
} {
  const rawMessage = error instanceof Error ? error.message : String(error);
  const lower = rawMessage.toLowerCase();

  if (
    lower.includes('permission_denied') ||
    lower.includes('403') ||
    lower.includes('api_key_invalid') ||
    lower.includes('api key not valid')
  ) {
    return {
      status: 403,
      code: 'GEMINI_AUTH_ERROR',
      providerStatus: 'nao_configurado',
      message:
        'A chave GEMINI_API_KEY configurada no servidor foi recusada. Verifique Settings > Secrets no Google AI Studio.',
    };
  }
  if (lower.includes('resource_exhausted') || lower.includes('429') || lower.includes('quota')) {
    return {
      status: 429,
      code: 'GEMINI_QUOTA_EXCEEDED',
      providerStatus: 'cota_esgotada',
      message:
        'Cota da API Gemini esgotada no momento (429 / RESOURCE_EXHAUSTED). Nenhuma cobrança foi ativada nem houve troca automática de provedor.',
    };
  }
  if (lower.includes('not_found') || lower.includes('404')) {
    return {
      status: 404,
      code: 'GEMINI_MODEL_NOT_FOUND',
      providerStatus: 'indisponivel',
      message: 'O modelo solicitado não está disponível na API configurada.',
    };
  }

  return {
    status: 502,
    code: 'GEMINI_UPSTREAM_ERROR',
    providerStatus: 'indisponivel',
    message: `Falha ao consultar o runtime de IA no servidor: ${rawMessage}`,
  };
}

function buildProviderStatesSnapshot() {
  const geminiConfigured = getGeminiApiKey() !== null;
  const assemblyConfigured = getConfiguredEnvSecret('ASSEMBLYAI_API_KEY') !== null;
  const groqConfigured = getConfiguredEnvSecret('GROQ_API_KEY') !== null;

  const nemotronUrl = getConfiguredEnvSecret('NEMOTRON_ASR_URL');
  const nemotronToken = getConfiguredEnvSecret('NEMOTRON_ASR_TOKEN');
  const nemotronConfigured = Boolean(nemotronUrl && nemotronToken);
  const nemotronUrlCheck = nemotronUrl ? validateSelfHostedEndpointUrl(nemotronUrl) : null;

  const realtimeSttUrl = getConfiguredEnvSecret('REALTIMESTT_URL');
  const realtimeSttToken = getConfiguredEnvSecret('REALTIMESTT_TOKEN');
  const realtimeSttConfigured = Boolean(realtimeSttUrl && realtimeSttToken);
  const realtimeSttUrlCheck = realtimeSttUrl ? validateSelfHostedEndpointUrl(realtimeSttUrl) : null;

  return [
    {
      id: 'gemini_live_stt',
      configuredInServer: geminiConfigured,
      status: geminiConfigured ? 'pronto' : 'nao_configurado',
      message: geminiConfigured
        ? 'GEMINI_API_KEY detectada no servidor. Clique em Testar conexão para validar uma sessão Live API real.'
        : 'Defina GEMINI_API_KEY em Settings > Secrets para habilitar a transcrição ao vivo gratuita.',
      checkedAt: new Date().toISOString(),
    },
    {
      id: 'assemblyai_stt_3_7',
      configuredInServer: assemblyConfigured,
      status: assemblyConfigured ? 'pronto' : 'nao_configurado',
      message: assemblyConfigured
        ? 'ASSEMBLYAI_API_KEY detectada no servidor (WebSocket v3 assemblyai-stt-3-7-realtime). Clique em Testar para validar handshake real.'
        : 'ASSEMBLYAI_API_KEY não configurada no servidor.',
      checkedAt: new Date().toISOString(),
    },
    {
      id: 'groq_whisper_v3',
      configuredInServer: groqConfigured,
      status: groqConfigured ? 'pronto' : 'nao_configurado',
      message: groqConfigured
        ? 'GROQ_API_KEY detectada. Modo por segmentos (~5–10s com WAV independente e deduplicação), não streaming nativo.'
        : 'GROQ_API_KEY não configurada no servidor.',
      checkedAt: new Date().toISOString(),
    },
    {
      id: 'groq_whisper_v3_turbo',
      configuredInServer: groqConfigured,
      status: groqConfigured ? 'pronto' : 'nao_configurado',
      message: groqConfigured
        ? 'GROQ_API_KEY detectada. Modo por segmentos (~5–10s com WAV independente e deduplicação), não streaming nativo.'
        : 'GROQ_API_KEY não configurada no servidor.',
      checkedAt: new Date().toISOString(),
    },
    {
      id: 'nvidia_nemotron_asr',
      configuredInServer: nemotronConfigured,
      status: !nemotronConfigured
        ? 'nao_configurado'
        : nemotronUrlCheck && !nemotronUrlCheck.ok
          ? 'indisponivel'
          : 'indisponivel',
      message: !nemotronConfigured
        ? 'NEMOTRON_ASR_URL e NEMOTRON_ASR_TOKEN não configurados no servidor. Nenhuma simulação é executada.'
        : nemotronUrlCheck && !nemotronUrlCheck.ok
          ? nemotronUrlCheck.reason
          : 'Credenciais detectadas no servidor. Clique em Testar para validar conexão real ao servidor próprio autenticado.',
      checkedAt: new Date().toISOString(),
    },
    {
      id: 'faster_whisper_realtimestt',
      configuredInServer: realtimeSttConfigured,
      status: !realtimeSttConfigured
        ? 'nao_configurado'
        : realtimeSttUrlCheck && !realtimeSttUrlCheck.ok
          ? 'indisponivel'
          : 'indisponivel',
      message: !realtimeSttConfigured
        ? 'REALTIMESTT_URL e REALTIMESTT_TOKEN não configurados no servidor. Nenhuma simulação é executada.'
        : realtimeSttUrlCheck && !realtimeSttUrlCheck.ok
          ? realtimeSttUrlCheck.reason
          : 'Credenciais detectadas no servidor. Clique em Testar para validar conexão real ao servidor próprio autenticado.',
      checkedAt: new Date().toISOString(),
    },
  ];
}

function buildRecordedProviderStatesSnapshot() {
  const geminiConfigured = getGeminiApiKey() !== null;
  const groqConfigured = getConfiguredEnvSecret('GROQ_API_KEY') !== null;
  const assemblyConfigured = getConfiguredEnvSecret('ASSEMBLYAI_API_KEY') !== null;
  const fasterWhisperLocalUrl = getConfiguredEnvSecret('FASTER_WHISPER_URL');

  return [
    {
      id: 'gemini_file_stt' as RecordedProviderId,
      configuredInServer: geminiConfigured,
      status: (geminiConfigured ? 'pronto' : 'nao_configurado') as ProviderStatus,
      message: geminiConfigured
        ? `GEMINI_API_KEY detectada no servidor. Modelo padrão para arquivos: ${RECORDED_TRANSCRIBE_MODEL}.`
        : `Defina GEMINI_API_KEY em Settings > Secrets para habilitar a transcrição de arquivos com ${RECORDED_TRANSCRIBE_MODEL}.`,
      checkedAt: new Date().toISOString(),
    },
    {
      id: 'groq_whisper_v3_file' as RecordedProviderId,
      configuredInServer: groqConfigured,
      status: (groqConfigured ? 'pronto' : 'nao_configurado') as ProviderStatus,
      message: groqConfigured
        ? 'GROQ_API_KEY detectada no servidor para whisper-large-v3 (arquivos em blocos).'
        : 'GROQ_API_KEY não configurada no servidor.',
      checkedAt: new Date().toISOString(),
    },
    {
      id: 'groq_whisper_v3_turbo_file' as RecordedProviderId,
      configuredInServer: groqConfigured,
      status: (groqConfigured ? 'pronto' : 'nao_configurado') as ProviderStatus,
      message: groqConfigured
        ? 'GROQ_API_KEY detectada no servidor para whisper-large-v3-turbo (arquivos em blocos).'
        : 'GROQ_API_KEY não configurada no servidor.',
      checkedAt: new Date().toISOString(),
    },
    {
      id: 'assemblyai_file' as RecordedProviderId,
      configuredInServer: assemblyConfigured,
      status: (assemblyConfigured ? 'pronto' : 'nao_configurado') as ProviderStatus,
      message: assemblyConfigured
        ? 'ASSEMBLYAI_API_KEY detectada no servidor para transcrição de arquivos com diarização.'
        : 'ASSEMBLYAI_API_KEY não configurada no servidor.',
      checkedAt: new Date().toISOString(),
    },
    {
      id: 'faster_whisper_local' as RecordedProviderId,
      configuredInServer: fasterWhisperLocalUrl !== null,
      status: (fasterWhisperLocalUrl !== null
        ? 'pronto'
        : 'nao_configurado') as ProviderStatus,
      message:
        fasterWhisperLocalUrl !== null
          ? 'FASTER_WHISPER_URL detectada no servidor para processamento local sem envio à nuvem.'
          : 'FASTER_WHISPER_URL não configurada no servidor.',
      checkedAt: new Date().toISOString(),
    },
  ];
}

async function testGeminiRecordedModel(): Promise<{
  id: RecordedProviderId;
  configuredInServer: boolean;
  status: ProviderStatus;
  latencyMs: number | null;
  message: string;
  checkedAt: string;
}> {
  const ai = getLiveAiClient();
  const checkedAt = new Date().toISOString();
  if (!ai) {
    return {
      id: 'gemini_file_stt',
      configuredInServer: false,
      status: 'nao_configurado',
      latencyMs: null,
      message:
        'GEMINI_API_KEY não está configurada no servidor. Adicione-a em Settings > Secrets.',
      checkedAt,
    };
  }

  const startedAt = Date.now();
  try {
    await ai.models.get({ model: RECORDED_TRANSCRIBE_MODEL });
    const latencyMs = Date.now() - startedAt;
    return {
      id: 'gemini_file_stt',
      configuredInServer: true,
      status: 'pronto',
      latencyMs,
      message: `Modelo ${RECORDED_TRANSCRIBE_MODEL} (v1beta) validado no servidor em ${latencyMs} ms.`,
      checkedAt: new Date().toISOString(),
    };
  } catch (error) {
    const mapped = mapGeminiError(error);
    return {
      id: 'gemini_file_stt',
      configuredInServer: true,
      status: mapped.providerStatus,
      latencyMs: null,
      message: mapped.message,
      checkedAt: new Date().toISOString(),
    };
  }
}

async function testGeminiLiveSession(params: {
  autoDetectLanguage: boolean;
  language: string;
}): Promise<{
  id: 'gemini_live_stt';
  configuredInServer: boolean;
  status: ProviderStatus;
  latencyMs: number | null;
  message: string;
  checkedAt: string;
}> {
  const client = getLiveAiClient();
  const checkedAt = new Date().toISOString();

  if (!client) {
    return {
      id: 'gemini_live_stt',
      configuredInServer: false,
      status: 'nao_configurado',
      latencyMs: null,
      message:
        'GEMINI_API_KEY não está configurada no servidor. Adicione-a em Settings > Secrets.',
      checkedAt,
    };
  }

  const startedAt = Date.now();
  let sessionRef: Awaited<ReturnType<typeof client.live.connect>> | null = null;
  let asyncCallbackError: unknown = null;

  try {
    const connectPromise = client.live.connect({
      model: LIVE_TRANSCRIBE_MODEL,
      config: {
        responseModalities: [Modality.TEXT],
        inputAudioTranscription: {
          languageCodes: params.autoDetectLanguage ? [] : [params.language || 'pt-BR'],
        },
      },
      callbacks: {
        onmessage: () => {
          // Teste de handshake apenas
        },
        onerror: (err: unknown) => {
          asyncCallbackError = err;
        },
      },
    });

    const timeoutPromise = new Promise<never>((_, reject) => {
      setTimeout(() => reject(new Error('Tempo limite excedido ao abrir sessão Live API.')), 9000);
    });

    sessionRef = await Promise.race([connectPromise, timeoutPromise]);

    // Breve espera para capturar eventual rejeição imediata pós-handshake (ex: cota/modelo)
    await new Promise((resolve) => setTimeout(resolve, 250));
    if (asyncCallbackError) {
      throw asyncCallbackError;
    }

    const latencyMs = Date.now() - startedAt;
    sessionRef.close();

    return {
      id: 'gemini_live_stt',
      configuredInServer: true,
      status: 'pronto',
      latencyMs,
      message: `Sessão real Live API (v1beta) validada com ${LIVE_TRANSCRIBE_MODEL} em ${latencyMs} ms.`,
      checkedAt: new Date().toISOString(),
    };
  } catch (error) {
    try {
      sessionRef?.close();
    } catch {
      // ignora erro de fechamento
    }
    const mapped = mapGeminiError(error);
    return {
      id: 'gemini_live_stt',
      configuredInServer: true,
      status: mapped.providerStatus,
      latencyMs: null,
      message: mapped.message,
      checkedAt: new Date().toISOString(),
    };
  }
}

async function startServer() {
  const app = express();
  const httpServer = http.createServer(app);
  const port = process.env.PORT ? Number(process.env.PORT) : 3000;

  app.use(express.json({ limit: '1mb' }));

  app.use('/api', (_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'no-store');
    next();
  });

  const ffmpegAvailable = await checkFfmpegAvailable();
  ensureTempBaseDir();

  const recordedUpload = multer({
    storage: multer.diskStorage({
      destination: (_req, _file, cb) => {
        ensureTempBaseDir();
        cb(null, RECORDED_UPLOAD_BASE_DIR);
      },
      filename: (_req, file, cb) => {
        const ext = path.extname(file.originalname || '').toLowerCase();
        const safeExt = RECORDED_ALLOWED_EXTENSIONS.has(ext) ? ext : '.bin';
        cb(null, `upload_${crypto.randomUUID()}${safeExt}`);
      },
    }),
    limits: {
      fileSize: RECORDED_MAX_FILE_SIZE_BYTES,
      files: 1,
    },
    fileFilter: (_req, file, cb) => {
      const ext = path.extname(file.originalname || '').toLowerCase();
      if (RECORDED_ALLOWED_EXTENSIONS.has(ext)) {
        cb(null, true);
        return;
      }
      cb(
        new Error(
          'Extensão de arquivo não suportada. Envie MP3, WAV, M4A, OGG/OPUS, MP4 ou WEBM.'
        )
      );
    },
  });

  app.get('/api/health', async (_req: Request, res: Response) => {
    const hasKey = getGeminiApiKey() !== null;
    const ffmpegOk = await checkFfmpegAvailable();
    res.json({
      status: 'ok',
      runtime: 'express-node',
      geminiConfigured: hasKey,
      ffmpegAvailable: ffmpegOk,
      embeddingModel: 'gemini-embedding-2',
      supportedModels: Array.from(ALLOWED_TEXT_MODELS),
      defaultModel: DEFAULT_TEXT_MODEL,
      minutesModel: DEFAULT_TEXT_MODEL,
      minutesJsonSchemaSupported: true,
      recordedUploadLimits: {
        maxFileSizeMb: Math.round(RECORDED_MAX_FILE_SIZE_BYTES / (1024 * 1024)),
        chunkSeconds: RECORDED_CHUNK_SECONDS,
        overlapSeconds: RECORDED_OVERLAP_SECONDS,
        allowedExtensions: Array.from(RECORDED_ALLOWED_EXTENSIONS),
      },
      timestamp: new Date().toISOString(),
    });
  });

  app.get('/api/transcription/providers', (_req: Request, res: Response) => {
    res.json({
      providers: buildProviderStatesSnapshot(),
      recordedProviders: buildRecordedProviderStatesSnapshot(),
      ffmpegAvailable,
      minutesModel: DEFAULT_TEXT_MODEL,
      minutesJsonSchemaSupported: true,
    });
  });

  app.post('/api/transcription/test', async (req: Request, res: Response) => {
    const body = req.body as {
      providerId?: string;
      autoDetectLanguage?: boolean;
      language?: string;
    };

    const providerId = body?.providerId;
    if (!providerId) {
      res.status(400).json({
        error: 'Informe providerId para testar a conexão.',
      });
      return;
    }

    if (providerId === 'gemini_live_stt') {
      const result = await testGeminiLiveSession({
        autoDetectLanguage: body.autoDetectLanguage !== false,
        language: typeof body.language === 'string' ? body.language : 'pt-BR',
      });
      res.json(result);
      return;
    }

    if (providerId === 'gemini_file_stt') {
      const result = await testGeminiRecordedModel();
      res.json(result);
      return;
    }

    if (providerId === 'assemblyai_stt_3_7') {
      const result = await testAssemblyAiRealtimeConnection();
      res.json(result);
      return;
    }

    if (
      providerId === 'groq_whisper_v3' ||
      providerId === 'groq_whisper_v3_turbo' ||
      providerId === 'groq_whisper_v3_file' ||
      providerId === 'groq_whisper_v3_turbo_file'
    ) {
      const result = await testGroqModelConnection(providerId);
      res.json(result);
      return;
    }

    if (
      providerId === 'nvidia_nemotron_asr' ||
      providerId === 'faster_whisper_realtimestt' ||
      providerId === 'faster_whisper_local'
    ) {
      const result = await testSelfHostedAsrConnection(providerId);
      res.json(result);
      return;
    }

    const recordedSnap = buildRecordedProviderStatesSnapshot().find(
      (p) => p.id === providerId
    );
    if (recordedSnap) {
      res.json({ ...recordedSnap, latencyMs: null });
      return;
    }

    res.status(404).json({ error: 'Provedor de transcrição desconhecido.' });
  });

  app.get('/api/transcription/benchmark/reference', (_req: Request, res: Response) => {
    res.json({
      reference: FICTIONAL_BENCHMARK_REFERENCE,
      supportedProviders: [
        {
          id: 'gemini_live_stt',
          label: 'Google Gemini Live API (gemini-3.5-transcribe-live)',
          configured: getGeminiApiKey() !== null,
        },
        {
          id: 'gemini_file_stt',
          label: 'Google Gemini Arquivo/Lote (gemini-3.5-transcribe)',
          configured: getGeminiApiKey() !== null,
        },
        {
          id: 'assemblyai_stt_3_7',
          label: 'AssemblyAI STT 3.7 Realtime (WebSocket v3)',
          configured: getConfiguredEnvSecret('ASSEMBLYAI_API_KEY') !== null,
        },
        {
          id: 'groq_whisper_v3',
          label: 'Groq Whisper Large v3 (Segmentos ~7,5s)',
          configured: getConfiguredEnvSecret('GROQ_API_KEY') !== null,
        },
        {
          id: 'groq_whisper_v3_turbo',
          label: 'Groq Whisper Large v3 Turbo (Segmentos ~7,5s)',
          configured: getConfiguredEnvSecret('GROQ_API_KEY') !== null,
        },
        {
          id: 'nvidia_nemotron_asr',
          label: 'NVIDIA Nemotron 3.5 ASR (Servidor Próprio)',
          configured:
            getConfiguredEnvSecret('NEMOTRON_ASR_URL') !== null &&
            getConfiguredEnvSecret('NEMOTRON_ASR_TOKEN') !== null,
        },
        {
          id: 'faster_whisper_realtimestt',
          label: 'Faster-Whisper / RealtimeSTT (Servidor Próprio)',
          configured:
            getConfiguredEnvSecret('REALTIMESTT_URL') !== null &&
            getConfiguredEnvSecret('REALTIMESTT_TOKEN') !== null,
        },
      ],
    });
  });

  app.post('/api/transcription/benchmark', async (req: Request, res: Response) => {
    const body = req.body as {
      providerA?: string;
      providerB?: string;
    };

    const allowedBenchmarkIds = new Set<BenchmarkProviderId>([
      'gemini_live_stt',
      'gemini_file_stt',
      'assemblyai_stt_3_7',
      'groq_whisper_v3',
      'groq_whisper_v3_turbo',
      'nvidia_nemotron_asr',
      'faster_whisper_realtimestt',
    ]);

    const providerA = body?.providerA as BenchmarkProviderId | undefined;
    const providerB = body?.providerB as BenchmarkProviderId | undefined;

    if (
      !providerA ||
      !providerB ||
      !allowedBenchmarkIds.has(providerA) ||
      !allowedBenchmarkIds.has(providerB)
    ) {
      res.status(400).json({
        error: 'Selecione dois provedores válidos para executar o comparativo real.',
      });
      return;
    }

    if (providerA === providerB) {
      res.status(400).json({
        error: 'Selecione dois provedores distintos para comparar no mesmo áudio fictício.',
      });
      return;
    }

    const liveClient = getLiveAiClient();
    if (!liveClient) {
      res.status(503).json({
        error:
          'GEMINI_API_KEY é necessária para sintetizar o áudio fictício de referência (gemini-3.8-flash-lite-tts). Nenhuma simulação foi executada.',
      });
      return;
    }

    try {
      const comparison = await runProviderComparisonBenchmark({
        providerA,
        providerB,
        liveAi: liveClient,
        ttsAi: liveClient,
      });
      res.json(comparison);
    } catch (err) {
      res.status(502).json({
        error:
          err instanceof Error
            ? err.message
            : 'Falha ao executar comparativo com áudio fictício.',
      });
    }
  });

  app.post('/api/recorded/prepare', (req: Request, res: Response) => {
    recordedUpload.single('file')(req, res, async (uploadErr: unknown) => {
      if (uploadErr) {
        if (uploadErr instanceof multer.MulterError && uploadErr.code === 'LIMIT_FILE_SIZE') {
          res.status(413).json({
            code: 'FILE_TOO_LARGE',
            error: `Arquivo excede o limite de ${Math.round(
              RECORDED_MAX_FILE_SIZE_BYTES / (1024 * 1024)
            )} MB por gravação.`,
          });
          return;
        }
        const msg =
          uploadErr instanceof Error ? uploadErr.message : 'Falha ao receber arquivo.';
        res.status(400).json({ code: 'INVALID_UPLOAD', error: msg });
        return;
      }

      const file = req.file;
      if (!file) {
        res.status(400).json({
          code: 'MISSING_FILE',
          error: 'Nenhum arquivo de áudio ou vídeo foi enviado.',
        });
        return;
      }

      const ffmpegOk = await checkFfmpegAvailable();
      if (!ffmpegOk) {
        await fs.promises.unlink(file.path).catch(() => {});
        res.status(503).json({
          code: 'FFMPEG_UNAVAILABLE',
          error:
            'Conversão e extração de áudio indisponíveis no servidor (FFmpeg/FFprobe não encontrado). Envie um formato compatível quando o pipeline estiver ativo.',
        });
        return;
      }

      try {
        const job = await validateAndPrepareAudioChunks({
          uploadedTempPath: file.path,
          originalFileName: path.basename(file.originalname || 'gravacao'),
          mimeType: file.mimetype || 'application/octet-stream',
        });

        res.json({
          jobId: job.jobId,
          fileName: job.fileName,
          detectedFormat: job.detectedFormat,
          detectedCodec: job.detectedCodec,
          durationSeconds: job.durationSeconds,
          audioExtractedFromVideo: job.audioExtractedFromVideo,
          chunks: job.chunks.map((c) => ({
            chunkId: c.chunkId,
            orderIndex: c.orderIndex,
            startOffsetMs: c.startOffsetMs,
            endOffsetMs: c.endOffsetMs,
            durationMs: c.durationMs,
            sizeBytes: c.sizeBytes,
            mimeType: c.mimeType,
          })),
        });
      } catch (err) {
        await fs.promises.unlink(file.path).catch(() => {});
        res.status(422).json({
          code: 'INVALID_OR_CORRUPT_MEDIA',
          error:
            err instanceof Error
              ? err.message
              : 'Arquivo inválido, corrompido ou sem faixa de áudio.',
        });
      }
    });
  });

  app.post('/api/recorded/transcribe-chunk', async (req: Request, res: Response) => {
    const body = req.body as {
      jobId?: string;
      chunkId?: string;
      providerId?: RecordedProviderId;
      autoDetectLanguage?: boolean;
      language?: string;
    };

    const jobId = body?.jobId;
    const chunkId = body?.chunkId;
    const providerId = body?.providerId;

    if (!jobId || !chunkId || !providerId) {
      res.status(400).json({
        code: 'INVALID_CHUNK_REQUEST',
        error: 'Informe jobId, chunkId e providerId.',
      });
      return;
    }

    const job = getPreparedJob(jobId);
    if (!job) {
      res.status(404).json({
        code: 'JOB_NOT_FOUND',
        error:
          'Sessão temporária de arquivo expirada ou já removida. Reenvie o arquivo para tentar novamente.',
      });
      return;
    }

    const chunk = job.chunks.find((c) => c.chunkId === chunkId);
    if (!chunk) {
      res.status(404).json({
        code: 'CHUNK_NOT_FOUND',
        error: 'Bloco de áudio solicitado não foi encontrado neste lote.',
      });
      return;
    }

    const autoDetectLanguage = body.autoDetectLanguage !== false;
    const language = typeof body.language === 'string' ? body.language : 'pt-BR';

    try {
      if (providerId === 'gemini_file_stt') {
        const ai = getLiveAiClient();
        if (!ai) {
          res.status(503).json({
            code: 'PROVIDER_NOT_CONFIGURED',
            providerStatus: 'nao_configurado',
            error:
              'GEMINI_API_KEY não está configurada no servidor. Nenhuma troca automática de fornecedor foi realizada.',
          });
          return;
        }
        const result = await transcribeChunkWithGemini({
          ai,
          chunk,
          autoDetectLanguage,
          language,
        });
        res.json({
          chunkId: chunk.chunkId,
          providerId,
          modelId: result.modelId,
          segments: result.segments,
          timestampsReliable: result.timestampsReliable,
          hasInaudibleParts: result.hasInaudibleParts,
        });
        return;
      }

      if (
        providerId === 'groq_whisper_v3_file' ||
        providerId === 'groq_whisper_v3_turbo_file'
      ) {
        const groqKey = getConfiguredEnvSecret('GROQ_API_KEY');
        if (!groqKey) {
          res.status(503).json({
            code: 'PROVIDER_NOT_CONFIGURED',
            providerStatus: 'nao_configurado',
            error:
              'GROQ_API_KEY não está configurada no servidor. Nenhuma troca automática de fornecedor foi realizada.',
          });
          return;
        }
        const modelId =
          providerId === 'groq_whisper_v3_turbo_file'
            ? 'whisper-large-v3-turbo'
            : 'whisper-large-v3';
        const result = await transcribeChunkWithGroq({
          apiKey: groqKey,
          modelId,
          chunk,
          autoDetectLanguage,
        });
        res.json({
          chunkId: chunk.chunkId,
          providerId,
          ...result,
        });
        return;
      }

      if (providerId === 'assemblyai_file') {
        const assemblyKey = getConfiguredEnvSecret('ASSEMBLYAI_API_KEY');
        if (!assemblyKey) {
          res.status(503).json({
            code: 'PROVIDER_NOT_CONFIGURED',
            providerStatus: 'nao_configurado',
            error:
              'ASSEMBLYAI_API_KEY não está configurada no servidor. Nenhuma troca automática de fornecedor foi realizada.',
          });
          return;
        }
        const result = await transcribeChunkWithAssemblyAi({
          apiKey: assemblyKey,
          chunk,
          autoDetectLanguage,
        });
        res.json({
          chunkId: chunk.chunkId,
          providerId,
          ...result,
        });
        return;
      }

      if (providerId === 'faster_whisper_local') {
        const localUrl = getConfiguredEnvSecret('FASTER_WHISPER_URL');
        const localToken = getConfiguredEnvSecret('FASTER_WHISPER_TOKEN');
        if (!localUrl) {
          res.status(503).json({
            code: 'PROVIDER_NOT_CONFIGURED',
            providerStatus: 'nao_configurado',
            error:
              'FASTER_WHISPER_URL não está configurada no servidor para processamento local.',
          });
          return;
        }
        const result = await transcribeChunkWithLocalFasterWhisper({
          serverUrl: localUrl,
          token: localToken,
          chunk,
          autoDetectLanguage,
        });
        res.json({
          chunkId: chunk.chunkId,
          providerId,
          ...result,
        });
        return;
      }

      res.status(400).json({
        code: 'UNSUPPORTED_RECORDED_PROVIDER',
        error: 'Provedor selecionado não é compatível com arquivos gravados.',
      });
    } catch (error) {
      if (providerId === 'gemini_file_stt') {
        const mapped = mapGeminiError(error);
        res.status(mapped.status).json({
          code: mapped.code,
          providerStatus: mapped.providerStatus,
          error: mapped.message,
        });
        return;
      }
      const message =
        error instanceof Error
          ? error.message
          : 'Erro ao transcrever bloco de áudio.';
      const lower = message.toLowerCase();
      const status = lower.includes('429') || lower.includes('quota') ? 429 : 502;
      res.status(status).json({
        code: status === 429 ? 'PROVIDER_QUOTA_EXCEEDED' : 'TRANSCRIPTION_CHUNK_ERROR',
        providerStatus: status === 429 ? 'cota_esgotada' : 'indisponivel',
        error: message,
      });
    }
  });

  app.delete('/api/recorded/job/:jobId', async (req: Request, res: Response) => {
    const jobId = String(req.params.jobId || '').trim();
    if (!jobId || !/^job_[a-f0-9-]+$/i.test(jobId)) {
      res.status(400).json({ error: 'Identificador de lote inválido.' });
      return;
    }
    try {
      await cleanupJobFiles(jobId);
      res.json({ cleaned: true });
    } catch {
      res.status(500).json({ error: 'Falha ao limpar arquivos temporários.' });
    }
  });

  app.post('/api/ai/embed', async (req: Request, res: Response) => {
    const apiKey = getGeminiApiKey();
    if (!apiKey) {
      res.status(503).json({
        code: 'SERVER_API_KEY_MISSING',
        error:
          'GEMINI_API_KEY não está configurada no servidor para gerar embeddings vetoriais.',
      });
      return;
    }

    const body = req.body as { texts?: unknown };
    if (!Array.isArray(body?.texts) || body.texts.length === 0) {
      res.status(400).json({
        code: 'INVALID_REQUEST',
        error: 'Informe ao menos um texto válido em texts.',
      });
      return;
    }

    const sanitizedTexts = body.texts
      .filter((t): t is string => typeof t === 'string' && t.trim().length > 0)
      .slice(0, 40)
      .map((t) => t.trim().slice(0, 4000));

    if (sanitizedTexts.length === 0) {
      res.status(400).json({
        code: 'EMPTY_TEXTS',
        error: 'Nenhum texto válido informado para vetorização.',
      });
      return;
    }

    try {
      const ai = createGeminiTextClient(apiKey);
      const result = await ai.models.embedContent({
        model: 'gemini-embedding-2',
        contents: sanitizedTexts.map((text) => ({ parts: [{ text }] })),
      });

      const vectors = (result.embeddings ?? []).map((item) =>
        Array.isArray(item.values) ? item.values : []
      );
      res.json({
        model: 'gemini-embedding-2',
        embeddings: vectors,
      });
    } catch (error) {
      const mapped = mapGeminiError(error);
      res.status(mapped.status).json({
        code: mapped.code,
        error: mapped.message,
      });
    }
  });

  app.post('/api/ai/chat', async (req: Request, res: Response) => {
    const apiKey = getGeminiApiKey();
    if (!apiKey) {
      res.status(503).json({
        code: 'SERVER_API_KEY_MISSING',
        error:
          'GEMINI_API_KEY não está configurada no servidor. Adicione a variável em Settings > Secrets para habilitar o Chat com IA.',
      });
      return;
    }

    const body = req.body as {
      messages?: unknown;
      meetingContext?: MinutesMeetingContextInput | null;
      authorizedWorkspace?: AuthorizedWorkspaceContext | null;
      retrievedPassages?: RagRetrievedPassageInput[];
      modelId?: unknown;
    };

    if (!Array.isArray(body?.messages) || body.messages.length === 0) {
      res.status(400).json({
        code: 'INVALID_REQUEST',
        error: 'Envie ao menos uma mensagem válida no campo messages.',
      });
      return;
    }

    const sanitizedTurns: ChatTurnInput[] = body.messages
      .filter(
        (m): m is ChatTurnInput =>
          Boolean(m) &&
          typeof m === 'object' &&
          ((m as ChatTurnInput).role === 'user' || (m as ChatTurnInput).role === 'assistant') &&
          typeof (m as ChatTurnInput).content === 'string' &&
          (m as ChatTurnInput).content.trim().length > 0
      )
      .slice(-20);

    if (sanitizedTurns.length === 0) {
      res.status(400).json({
        code: 'EMPTY_MESSAGES',
        error: 'Nenhuma mensagem com conteúdo textual válido foi enviada.',
      });
      return;
    }

    const model = resolveTextModel(body.modelId);

    try {
      const ai = createGeminiTextClient(apiKey);
      const result = await runAssistantChatWithTools({
        ai,
        model,
        turns: sanitizedTurns,
        meetingContext: body.meetingContext ?? null,
        authorizedWorkspace: body.authorizedWorkspace ?? null,
        retrievedPassages: Array.isArray(body.retrievedPassages)
          ? body.retrievedPassages.slice(0, 20)
          : [],
      });

      res.json(result);
    } catch (error) {
      const mapped = mapGeminiError(error);
      res.status(mapped.status).json({
        code: mapped.code,
        error: mapped.message,
      });
    }
  });

  app.post('/api/ai/generate-minutes', async (req: Request, res: Response) => {
    const apiKey = getGeminiApiKey();
    if (!apiKey) {
      res.status(503).json({
        code: 'SERVER_API_KEY_MISSING',
        error:
          'GEMINI_API_KEY não está configurada no servidor. Adicione a variável em Settings > Secrets para gerar a ata.',
      });
      return;
    }

    const body = req.body as {
      meetingContext?: MinutesMeetingContextInput;
      modelId?: unknown;
    };

    const ctx = body?.meetingContext;
    if (!ctx || typeof ctx.title !== 'string' || !ctx.title.trim()) {
      res.status(400).json({
        code: 'INVALID_MEETING_CONTEXT',
        error: 'É necessário informar uma reunião válida para estruturar a ata.',
      });
      return;
    }

    const finalSegments = Array.isArray(ctx.transcriptSegments)
      ? ctx.transcriptSegments.filter(
          (s) =>
            s &&
            typeof s.id === 'string' &&
            s.id.trim().length > 0 &&
            typeof s.text === 'string' &&
            s.text.trim().length > 0 &&
            s.status !== 'partial'
        )
      : [];

    const hasTranscript = finalSegments.length > 0;
    const hasAgenda = Array.isArray(ctx.agendaItems) && ctx.agendaItems.length > 0;
    const hasObjective = typeof ctx.objective === 'string' && ctx.objective.trim().length > 0;

    if (!hasTranscript && !hasAgenda && !hasObjective) {
      res.status(400).json({
        code: 'INSUFFICIENT_SOURCE_DATA',
        error:
          'Registre ao menos objetivo, tópicos de pauta ou segmentos finais de transcrição antes de gerar a ata.',
      });
      return;
    }

    const model = resolveTextModel(body.modelId);

    try {
      const ai = createGeminiTextClient(apiKey);
      const result = await generateStructuredMinutesWithGemini({
        ai,
        model,
        context: ctx,
      });
      res.json(result);
    } catch (error) {
      const mapped = mapGeminiError(error);
      res.status(mapped.status).json({
        code: mapped.code,
        error: mapped.message,
      });
    }
  });

  // Ponte WebSocket para provedores de transcrição ao vivo e por segmentos
  const wss = new WebSocketServer({ noServer: true });
  const wsPaths = new Set([
    '/ws/transcription/gemini',
    '/ws/transcription/assemblyai',
    '/ws/transcription/groq',
    '/ws/transcription/self-hosted',
  ]);

  httpServer.on('upgrade', (request, socket, head) => {
    const parsedUrl = new URL(request.url || '/', 'http://localhost');
    if (!wsPaths.has(parsedUrl.pathname)) {
      socket.destroy();
      return;
    }

    const originHeader = request.headers.origin;
    const hostHeader = request.headers['x-forwarded-host'] || request.headers.host;
    if (originHeader && hostHeader) {
      try {
        const originHost = new URL(originHeader).host;
        const allowedHosts = String(hostHeader)
          .split(',')
          .map((h) => h.trim());
        if (!allowedHosts.includes(originHost)) {
          socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
          socket.destroy();
          return;
        }
      } catch {
        socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
        socket.destroy();
        return;
      }
    }

    wss.handleUpgrade(request, socket, head, (ws) => {
      wss.emit('connection', ws, request);
    });
  });

  wss.on('connection', async (clientWs: WebSocket, request: http.IncomingMessage) => {
    const parsedUrl = new URL(request.url || '/', 'http://localhost');
    const autoDetect = parsedUrl.searchParams.get('autoDetect') !== 'false';
    const language = parsedUrl.searchParams.get('language') || 'pt-BR';
    const providerParam = parsedUrl.searchParams.get('provider') || '';

    if (parsedUrl.pathname === '/ws/transcription/assemblyai') {
      handleAssemblyAiWsBridge(clientWs, { autoDetect, language });
      return;
    }

    if (parsedUrl.pathname === '/ws/transcription/groq') {
      const providerId =
        providerParam === 'groq_whisper_v3' ? 'groq_whisper_v3' : 'groq_whisper_v3_turbo';
      handleGroqSegmentedWsBridge(clientWs, {
        providerId,
        autoDetect,
        language,
        windowMs: 7500,
      });
      return;
    }

    if (parsedUrl.pathname === '/ws/transcription/self-hosted') {
      const providerId =
        providerParam === 'nvidia_nemotron_asr'
          ? 'nvidia_nemotron_asr'
          : 'faster_whisper_realtimestt';
      handleSelfHostedAsrWsBridge(clientWs, {
        providerId,
        autoDetect,
        language,
      });
      return;
    }

    const liveClient = getLiveAiClient();
    if (!liveClient) {
      clientWs.send(
        JSON.stringify({
          type: 'error',
          code: 'SERVER_API_KEY_MISSING',
          providerStatus: 'nao_configurado',
          message:
            'GEMINI_API_KEY não configurada no servidor. Adicione a chave em Settings > Secrets.',
        })
      );
      clientWs.close();
      return;
    }

    let session: Awaited<ReturnType<typeof liveClient.live.connect>> | null = null;
    let isClosing = false;

    try {
      session = await liveClient.live.connect({
        model: LIVE_TRANSCRIBE_MODEL,
        config: {
          responseModalities: [Modality.TEXT],
          inputAudioTranscription: {
            languageCodes: autoDetect ? [] : [language],
          },
        },
        callbacks: {
          onmessage: (message: LiveServerMessage) => {
            if (clientWs.readyState !== WebSocket.OPEN) return;
            const content = message.serverContent;

            if (content?.interimInputTranscription?.text) {
              clientWs.send(
                JSON.stringify({
                  type: 'segment',
                  status: 'partial',
                  text: content.interimInputTranscription.text,
                })
              );
            }

            if (content?.inputTranscription?.text) {
              clientWs.send(
                JSON.stringify({
                  type: 'segment',
                  status: 'final',
                  text: content.inputTranscription.text,
                })
              );
            }
          },
          onerror: (err: unknown) => {
            const mapped = mapGeminiError(err);
            if (clientWs.readyState === WebSocket.OPEN) {
              clientWs.send(
                JSON.stringify({
                  type: 'error',
                  code: mapped.code,
                  providerStatus: mapped.providerStatus,
                  message: mapped.message,
                })
              );
            }
          },
          onclose: () => {
            if (!isClosing && clientWs.readyState === WebSocket.OPEN) {
              clientWs.close();
            }
          },
        },
      });

      if (clientWs.readyState === WebSocket.OPEN) {
        clientWs.send(
          JSON.stringify({
            type: 'ready',
            model: LIVE_TRANSCRIBE_MODEL,
          })
        );
      }
    } catch (error) {
      const mapped = mapGeminiError(error);
      if (clientWs.readyState === WebSocket.OPEN) {
        clientWs.send(
          JSON.stringify({
            type: 'error',
            code: mapped.code,
            providerStatus: mapped.providerStatus,
            message: mapped.message,
          })
        );
        clientWs.close();
      }
      return;
    }

    clientWs.on('message', (rawData) => {
      if (!session || isClosing) return;
      try {
        const payload = JSON.parse(rawData.toString()) as {
          type?: string;
          audio?: string;
        };

        if (payload.type === 'audio' && typeof payload.audio === 'string' && payload.audio.length > 0) {
          session.sendRealtimeInput({
            audio: {
              data: payload.audio,
              mimeType: 'audio/pcm;rate=16000',
            },
          });
        } else if (payload.type === 'pause') {
          try {
            session.sendRealtimeInput({ audioStreamEnd: true });
          } catch {
            // Ignora se sessão já estiver encerrando
          }
        } else if (payload.type === 'stop') {
          isClosing = true;
          try {
            session.sendRealtimeInput({ audioStreamEnd: true });
          } catch {
            // Ignora se o upstream já encerrou
          }

          // Aguarda resultados finais pendentes dentro de limite razoável antes de fechar
          setTimeout(() => {
            try {
              if (clientWs.readyState === WebSocket.OPEN) {
                clientWs.send(JSON.stringify({ type: 'stopped' }));
              }
            } catch {
              // Ignora
            }
            try {
              session?.close();
            } catch {
              // Ignora
            }
            if (clientWs.readyState === WebSocket.OPEN) {
              clientWs.close();
            }
          }, 1800);
        }
      } catch {
        // Ignora pacote JSON inválido
      }
    });

    clientWs.on('close', () => {
      isClosing = true;
      try {
        session?.close();
      } catch {
        // ignora erro no encerramento
      }
    });
  });

  const isProduction = process.env.NODE_ENV === 'production';

  if (!isProduction) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req: Request, res: Response) => {
      const indexFile = path.join(distDir, 'index.html');
      if (fs.existsSync(indexFile)) {
        res.sendFile(indexFile);
      } else {
        res.status(404).send('Aplicação não compilada. Execute npm run build.');
      }
    });
  }

  httpServer.listen(port, '0.0.0.0', () => {
    console.log(`[Meeting AI] Servidor ativo em http://0.0.0.0:${port}`);
  });
}

startServer().catch((err) => {
  console.error('[Meeting AI] Falha ao iniciar servidor:', err);
  process.exit(1);
});
