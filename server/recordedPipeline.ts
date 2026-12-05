import { execFile } from 'child_process';
import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { promisify } from 'util';
import type { GoogleGenAI } from '@google/genai';

const execFileAsync = promisify(execFile);

export const RECORDED_MAX_FILE_SIZE_BYTES = 150 * 1024 * 1024; // 150 MB
export const RECORDED_CHUNK_SECONDS = 300; // 5 minutos
export const RECORDED_OVERLAP_SECONDS = 3; // 3s de sobreposição para consolidação
export const RECORDED_ALLOWED_EXTENSIONS = new Set([
  '.mp3',
  '.wav',
  '.m4a',
  '.ogg',
  '.opus',
  '.mp4',
  '.webm',
]);

export const RECORDED_TRANSCRIBE_MODEL = 'gemini-3.5-transcribe';
export const RECORDED_UPLOAD_BASE_DIR = path.resolve(
  os.tmpdir(),
  'meeting-ai-recorded'
);

export type RecordedProviderId =
  | 'gemini_file_stt'
  | 'groq_whisper_v3_file'
  | 'groq_whisper_v3_turbo_file'
  | 'assemblyai_file'
  | 'faster_whisper_local';

export type ServerProviderStatus =
  | 'nao_configurado'
  | 'pronto'
  | 'conectando'
  | 'indisponivel'
  | 'cota_esgotada';

export interface ServerPreparedChunk {
  chunkId: string;
  orderIndex: number;
  filePath: string;
  startOffsetMs: number;
  endOffsetMs: number;
  durationMs: number;
  sizeBytes: number;
  mimeType: string;
}

export interface ServerPreparedJob {
  jobId: string;
  jobDir: string;
  fileName: string;
  detectedFormat: string;
  detectedCodec: string;
  durationSeconds: number | null;
  audioExtractedFromVideo: boolean;
  chunks: ServerPreparedChunk[];
  createdAt: number;
}

export interface TranscribedChunkSegmentOutput {
  text: string;
  chunkRelativeStartMs?: number;
  chunkRelativeEndMs?: number;
  speakerId?: string;
  timestampsReliable: boolean;
  inaudible?: boolean;
}

const preparedJobs = new Map<string, ServerPreparedJob>();

export function ensureTempBaseDir(): void {
  fs.mkdirSync(RECORDED_UPLOAD_BASE_DIR, { recursive: true });
}

export function resolveSafeSubpath(baseDir: string, ...segments: string[]): string {
  const resolvedBase = path.resolve(baseDir);
  const resolvedTarget = path.resolve(resolvedBase, ...segments);
  if (
    resolvedTarget !== resolvedBase &&
    !resolvedTarget.startsWith(resolvedBase + path.sep)
  ) {
    throw new Error('Caminho temporário inválido fora do diretório isolado.');
  }
  return resolvedTarget;
}

export async function cleanupJobFiles(jobId: string): Promise<boolean> {
  const existing = preparedJobs.get(jobId);
  preparedJobs.delete(jobId);
  const safeJobDir = resolveSafeSubpath(RECORDED_UPLOAD_BASE_DIR, jobId);
  if (fs.existsSync(safeJobDir)) {
    await fs.promises.rm(safeJobDir, { recursive: true, force: true });
    return true;
  }
  return Boolean(existing);
}

export function getPreparedJob(jobId: string): ServerPreparedJob | null {
  return preparedJobs.get(jobId) ?? null;
}

// Limpeza periódica de jobs temporários expirados (> 30 min)
setInterval(() => {
  const cutoff = Date.now() - 30 * 60 * 1000;
  for (const [jobId, job] of preparedJobs.entries()) {
    if (job.createdAt < cutoff) {
      void cleanupJobFiles(jobId).catch(() => {});
    }
  }
}, 5 * 60 * 1000).unref();

export async function checkFfmpegAvailable(): Promise<boolean> {
  try {
    await execFileAsync('ffmpeg', ['-version'], { shell: false, timeout: 4000 });
    await execFileAsync('ffprobe', ['-version'], { shell: false, timeout: 4000 });
    return true;
  } catch {
    return false;
  }
}

interface FfprobeStream {
  codec_type?: string;
  codec_name?: string;
  duration?: string;
}

interface FfprobeResult {
  format?: {
    format_name?: string;
    duration?: string;
    size?: string;
  };
  streams?: FfprobeStream[];
}

async function runFfprobe(filePath: string): Promise<FfprobeResult> {
  const { stdout } = await execFileAsync(
    'ffprobe',
    [
      '-v',
      'error',
      '-print_format',
      'json',
      '-show_format',
      '-show_streams',
      filePath,
    ],
    { shell: false, timeout: 30000, maxBuffer: 4 * 1024 * 1024 }
  );
  return JSON.parse(stdout) as FfprobeResult;
}

const ALLOWED_FFPROBE_FORMATS = new Set([
  'mp3',
  'wav',
  'ogg',
  'opus',
  'mov',
  'mp4',
  'm4a',
  '3gp',
  '3g2',
  'mj2',
  'matroska',
  'webm',
  'aac',
]);

function isFormatAllowed(formatName?: string): boolean {
  if (!formatName) return false;
  const parts = formatName
    .toLowerCase()
    .split(',')
    .map((p) => p.trim());
  return parts.some((p) => ALLOWED_FFPROBE_FORMATS.has(p));
}

export async function validateAndPrepareAudioChunks(params: {
  uploadedTempPath: string;
  originalFileName: string;
  mimeType: string;
}): Promise<ServerPreparedJob> {
  ensureTempBaseDir();

  const safeUploadedPath = resolveSafeSubpath(
    RECORDED_UPLOAD_BASE_DIR,
    path.basename(params.uploadedTempPath)
  );
  const stat = await fs.promises.stat(safeUploadedPath).catch(() => null);
  if (!stat || stat.size <= 0) {
    throw new Error('Arquivo vazio ou ilegível recebido pelo servidor.');
  }
  if (stat.size > RECORDED_MAX_FILE_SIZE_BYTES) {
    throw new Error(
      `Arquivo excede o limite configurado de ${Math.round(
        RECORDED_MAX_FILE_SIZE_BYTES / (1024 * 1024)
      )} MB.`
    );
  }

  let probe: FfprobeResult;
  try {
    probe = await runFfprobe(safeUploadedPath);
  } catch {
    throw new Error(
      'Arquivo corrompido ou formato não reconhecido pelo decodificador de mídia (FFprobe).'
    );
  }

  const streams = Array.isArray(probe.streams) ? probe.streams : [];
  const audioStream = streams.find((s) => s.codec_type === 'audio');
  if (!audioStream) {
    throw new Error(
      'Nenhuma faixa de áudio válida foi encontrada no arquivo enviado. Arquivos de vídeo sem áudio ou documentos inválidos são rejeitados.'
    );
  }

  const formatName = probe.format?.format_name || '';
  if (!isFormatAllowed(formatName)) {
    throw new Error(
      `Contêiner real (${formatName || 'desconhecido'}) fora da lista de formatos permitidos (MP3, WAV, M4A, OGG/OPUS, MP4, WEBM).`
    );
  }

  const hasVideo = streams.some((s) => s.codec_type === 'video');
  const jobId = `job_${crypto.randomUUID()}`;
  const jobDir = resolveSafeSubpath(RECORDED_UPLOAD_BASE_DIR, jobId);
  await fs.promises.mkdir(jobDir, { recursive: true });

  const normalizedMasterMp3 = resolveSafeSubpath(jobDir, 'audio_master.mp3');

  try {
    // Extrai exclusivamente a faixa de áudio (-vn -sn -dn) para MP3 mono 16kHz 64kbps.
    // Nenhuma imagem ou quadro de vídeo é extraído ou transmitido.
    await execFileAsync(
      'ffmpeg',
      [
        '-y',
        '-i',
        safeUploadedPath,
        '-vn',
        '-sn',
        '-dn',
        '-ac',
        '1',
        '-ar',
        '16000',
        '-b:a',
        '64k',
        '-f',
        'mp3',
        normalizedMasterMp3,
      ],
      { shell: false, timeout: 180000, maxBuffer: 4 * 1024 * 1024 }
    );
  } catch {
    await fs.promises.rm(jobDir, { recursive: true, force: true }).catch(() => {});
    throw new Error(
      'Falha ao extrair ou converter a faixa de áudio com FFmpeg. Verifique se o arquivo não está danificado.'
    );
  } finally {
    // Remove o upload original (inclusive qualquer vídeo) imediatamente após extrair somente o áudio
    await fs.promises.unlink(safeUploadedPath).catch(() => {});
  }

  // Sondar duração exata do áudio normalizado
  let totalDurationSec = 0;
  try {
    const normProbe = await runFfprobe(normalizedMasterMp3);
    const parsedDur = Number(normProbe.format?.duration ?? 0);
    if (Number.isFinite(parsedDur) && parsedDur > 0) {
      totalDurationSec = parsedDur;
    }
  } catch {
    totalDurationSec = 0;
  }

  const chunks: ServerPreparedChunk[] = [];

  if (totalDurationSec <= 0 || totalDurationSec <= RECORDED_CHUNK_SECONDS + 5) {
    // Arquivo único cabe dentro de 1 bloco seguro
    const chunkPath = resolveSafeSubpath(jobDir, 'chunk_000.mp3');
    await fs.promises.rename(normalizedMasterMp3, chunkPath);
    const chunkStat = await fs.promises.stat(chunkPath);
    const durationMs =
      totalDurationSec > 0 ? Math.round(totalDurationSec * 1000) : 0;

    chunks.push({
      chunkId: 'chunk_000',
      orderIndex: 0,
      filePath: chunkPath,
      startOffsetMs: 0,
      endOffsetMs: durationMs,
      durationMs,
      sizeBytes: chunkStat.size,
      mimeType: 'audio/mp3',
    });
  } else {
    // Divide gravação longa em blocos independentes com sobreposição curta
    let startSec = 0;
    let index = 0;

    while (startSec < totalDurationSec - 0.25) {
      const remaining = totalDurationSec - startSec;
      const takeSec =
        remaining <= RECORDED_CHUNK_SECONDS + RECORDED_OVERLAP_SECONDS
          ? remaining
          : RECORDED_CHUNK_SECONDS + RECORDED_OVERLAP_SECONDS;

      const chunkId = `chunk_${String(index).padStart(3, '0')}`;
      const chunkPath = resolveSafeSubpath(jobDir, `${chunkId}.mp3`);

      await execFileAsync(
        'ffmpeg',
        [
          '-y',
          '-ss',
          String(startSec),
          '-t',
          String(takeSec),
          '-i',
          normalizedMasterMp3,
          '-c',
          'copy',
          chunkPath,
        ],
        { shell: false, timeout: 60000 }
      );

      const chunkStat = await fs.promises.stat(chunkPath);
      const startOffsetMs = Math.round(startSec * 1000);
      const endOffsetMs = Math.round(
        Math.min(totalDurationSec, startSec + takeSec) * 1000
      );

      chunks.push({
        chunkId,
        orderIndex: index,
        filePath: chunkPath,
        startOffsetMs,
        endOffsetMs,
        durationMs: Math.max(0, endOffsetMs - startOffsetMs),
        sizeBytes: chunkStat.size,
        mimeType: 'audio/mp3',
      });

      if (startSec + takeSec >= totalDurationSec - 0.25) {
        break;
      }
      startSec += RECORDED_CHUNK_SECONDS;
      index++;
    }

    await fs.promises.unlink(normalizedMasterMp3).catch(() => {});
  }

  const job: ServerPreparedJob = {
    jobId,
    jobDir,
    fileName: params.originalFileName,
    detectedFormat: formatName,
    detectedCodec: audioStream.codec_name || 'desconhecido',
    durationSeconds:
      totalDurationSec > 0 ? Math.round(totalDurationSec) : null,
    audioExtractedFromVideo: hasVideo,
    chunks,
    createdAt: Date.now(),
  };

  preparedJobs.set(jobId, job);
  return job;
}

function parseTimestampTokenToMs(token: string): number | null {
  const clean = token.replace(/[\[\]]/g, '').trim();
  const parts = clean.split(':').map((n) => Number(n));
  if (parts.some((n) => Number.isNaN(n) || n < 0)) return null;
  if (parts.length === 2) {
    return (parts[0] * 60 + parts[1]) * 1000;
  }
  if (parts.length === 3) {
    return (parts[0] * 3600 + parts[1] * 60 + parts[2]) * 1000;
  }
  return null;
}

function parseGeminiStructuredTranscript(
  rawText: string,
  chunkDurationMs: number
): {
  segments: TranscribedChunkSegmentOutput[];
  timestampsReliable: boolean;
  hasInaudibleParts: boolean;
} {
  const trimmed = rawText.trim();
  if (!trimmed) {
    return {
      segments: [],
      timestampsReliable: false,
      hasInaudibleParts: false,
    };
  }

  const lines = trimmed
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);

  const lineRegex = /^\[(\d{1,2}:\d{2}(?::\d{2})?)\]\s*(.+)$/;
  const parsedTimed: Array<{ startMs: number; text: string }> = [];

  for (const line of lines) {
    const match = lineRegex.exec(line);
    if (match) {
      const ms = parseTimestampTokenToMs(match[1]);
      if (
        ms !== null &&
        (chunkDurationMs <= 0 || ms <= chunkDurationMs + 2000)
      ) {
        parsedTimed.push({ startMs: Math.min(ms, chunkDurationMs || ms), text: match[2].trim() });
      }
    }
  }

  const hasInaudibleParts = /\[inaud[ií]vel\]/i.test(trimmed);

  // Só consideramos timestamps confiáveis se ao menos 2 marcas ordenadas ou 1 marca coerente forem retornadas
  if (
    parsedTimed.length > 0 &&
    parsedTimed.length >= Math.max(1, Math.floor(lines.length * 0.5))
  ) {
    const segments: TranscribedChunkSegmentOutput[] = parsedTimed.map(
      (item, idx) => {
        const nextStart = parsedTimed[idx + 1]?.startMs;
        const endMs =
          typeof nextStart === 'number' && nextStart > item.startMs
            ? nextStart
            : chunkDurationMs > item.startMs
              ? chunkDurationMs
              : undefined;
        return {
          text: item.text,
          chunkRelativeStartMs: item.startMs,
          ...(typeof endMs === 'number' ? { chunkRelativeEndMs: endMs } : {}),
          timestampsReliable: true,
          inaudible: /\[inaud[ií]vel\]/i.test(item.text),
        };
      }
    );
    return { segments, timestampsReliable: true, hasInaudibleParts };
  }

  return {
    segments: [
      {
        text: trimmed,
        chunkRelativeStartMs: 0,
        ...(chunkDurationMs > 0 ? { chunkRelativeEndMs: chunkDurationMs } : {}),
        timestampsReliable: false,
        inaudible: hasInaudibleParts,
      },
    ],
    timestampsReliable: false,
    hasInaudibleParts,
  };
}

export async function transcribeChunkWithGemini(params: {
  ai: GoogleGenAI;
  chunk: ServerPreparedChunk;
  autoDetectLanguage: boolean;
  language: string;
}): Promise<{
  modelId: string;
  segments: TranscribedChunkSegmentOutput[];
  timestampsReliable: boolean;
  hasInaudibleParts: boolean;
}> {
  const safePath = resolveSafeSubpath(
    RECORDED_UPLOAD_BASE_DIR,
    path.relative(RECORDED_UPLOAD_BASE_DIR, params.chunk.filePath)
  );

  const instruction = [
    'Transcreva fielmente apenas o áudio fornecido.',
    params.autoDetectLanguage
      ? 'Detecte automaticamente o idioma falado (com preferência para português do Brasil quando aplicável).'
      : `O idioma principal esperado é ${params.language || 'pt-BR'}.`,
    'Se houver trechos inaudíveis ou com silêncio completo, sinalize explicitamente com [inaudível] e nunca invente palavras.',
    'Nunca atribua nomes pessoais aos falantes.',
    'Quando conseguir identificar marcadores temporais reais do áudio, inicie cada trecho com [MM:SS] no início da linha.',
  ].join(' ');

  let uploadedRemoteName: string | null = null;
  try {
    let audioPart:
      | { inlineData: { mimeType: string; data: string } }
      | { fileData: { fileUri: string; mimeType: string } };

    if (params.chunk.sizeBytes <= 10 * 1024 * 1024) {
      const audioBytes = await fs.promises.readFile(safePath);
      audioPart = {
        inlineData: {
          mimeType: params.chunk.mimeType,
          data: audioBytes.toString('base64'),
        },
      };
    } else {
      const uploaded = await params.ai.files.upload({
        file: safePath,
        config: { mimeType: params.chunk.mimeType },
      });
      if (!uploaded.uri || !uploaded.name) {
        throw new Error('Falha ao enviar bloco de áudio para Files API do Gemini.');
      }
      uploadedRemoteName = uploaded.name;
      audioPart = {
        fileData: {
          fileUri: uploaded.uri,
          mimeType: uploaded.mimeType || params.chunk.mimeType,
        },
      };
    }

    const response = await params.ai.models.generateContent({
      model: RECORDED_TRANSCRIBE_MODEL,
      contents: {
        parts: [audioPart, { text: instruction }],
      },
    });

    const parsed = parseGeminiStructuredTranscript(
      response.text || '',
      params.chunk.durationMs
    );

    return {
      modelId: RECORDED_TRANSCRIBE_MODEL,
      ...parsed,
    };
  } finally {
    if (uploadedRemoteName) {
      await params.ai.files
        .delete({ name: uploadedRemoteName })
        .catch(() => {});
    }
  }
}

export async function transcribeChunkWithGroq(params: {
  apiKey: string;
  modelId: 'whisper-large-v3' | 'whisper-large-v3-turbo';
  chunk: ServerPreparedChunk;
  autoDetectLanguage: boolean;
}): Promise<{
  modelId: string;
  segments: TranscribedChunkSegmentOutput[];
  timestampsReliable: boolean;
  hasInaudibleParts: boolean;
}> {
  const safePath = resolveSafeSubpath(
    RECORDED_UPLOAD_BASE_DIR,
    path.relative(RECORDED_UPLOAD_BASE_DIR, params.chunk.filePath)
  );
  const buffer = await fs.promises.readFile(safePath);
  const form = new FormData();
  form.append(
    'file',
    new Blob([buffer], { type: 'audio/mpeg' }),
    `${params.chunk.chunkId}.mp3`
  );
  form.append('model', params.modelId);
  form.append('response_format', 'verbose_json');
  if (!params.autoDetectLanguage) {
    form.append('language', 'pt');
  }

  const res = await fetch(
    'https://api.groq.com/openai/v1/audio/transcriptions',
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${params.apiKey}`,
      },
      body: form,
    }
  );

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`Groq Whisper retornou HTTP ${res.status}: ${errText.slice(0, 200)}`);
  }

  const data = (await res.json()) as {
    text?: string;
    segments?: Array<{ start?: number; end?: number; text?: string }>;
  };

  if (Array.isArray(data.segments) && data.segments.length > 0) {
    const segments: TranscribedChunkSegmentOutput[] = data.segments
      .filter((s) => typeof s.text === 'string' && s.text.trim().length > 0)
      .map((s) => ({
        text: (s.text || '').trim(),
        chunkRelativeStartMs:
          typeof s.start === 'number' ? Math.round(s.start * 1000) : 0,
        chunkRelativeEndMs:
          typeof s.end === 'number' ? Math.round(s.end * 1000) : undefined,
        timestampsReliable:
          typeof s.start === 'number' && typeof s.end === 'number',
      }));
    return {
      modelId: params.modelId,
      segments,
      timestampsReliable: true,
      hasInaudibleParts: false,
    };
  }

  const fallbackText = (data.text || '').trim();
  return {
    modelId: params.modelId,
    segments: fallbackText
      ? [
          {
            text: fallbackText,
            chunkRelativeStartMs: 0,
            chunkRelativeEndMs: params.chunk.durationMs,
            timestampsReliable: false,
          },
        ]
      : [],
    timestampsReliable: false,
    hasInaudibleParts: false,
  };
}

export async function transcribeChunkWithAssemblyAi(params: {
  apiKey: string;
  chunk: ServerPreparedChunk;
  autoDetectLanguage: boolean;
}): Promise<{
  modelId: string;
  segments: TranscribedChunkSegmentOutput[];
  timestampsReliable: boolean;
  hasInaudibleParts: boolean;
}> {
  const safePath = resolveSafeSubpath(
    RECORDED_UPLOAD_BASE_DIR,
    path.relative(RECORDED_UPLOAD_BASE_DIR, params.chunk.filePath)
  );
  const buffer = await fs.promises.readFile(safePath);

  const uploadRes = await fetch('https://api.assemblyai.com/v2/upload', {
    method: 'POST',
    headers: {
      Authorization: params.apiKey,
      'Content-Type': 'application/octet-stream',
    },
    body: buffer,
  });

  if (!uploadRes.ok) {
    throw new Error(`Falha no upload AssemblyAI (HTTP ${uploadRes.status}).`);
  }

  const { upload_url } = (await uploadRes.json()) as { upload_url: string };

  const createRes = await fetch('https://api.assemblyai.com/v2/transcript', {
    method: 'POST',
    headers: {
      Authorization: params.apiKey,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      audio_url: upload_url,
      speaker_labels: true,
      ...(params.autoDetectLanguage
        ? { language_detection: true }
        : { language_code: 'pt' }),
    }),
  });

  if (!createRes.ok) {
    throw new Error(`Falha ao iniciar transcrição AssemblyAI (HTTP ${createRes.status}).`);
  }

  const created = (await createRes.json()) as { id: string };
  const transcriptId = created.id;

  try {
    const deadline = Date.now() + 180000;
    while (Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 2000));
      const pollRes = await fetch(
        `https://api.assemblyai.com/v2/transcript/${transcriptId}`,
        {
          headers: { Authorization: params.apiKey },
        }
      );
      if (!pollRes.ok) {
        throw new Error(`Erro ao consultar AssemblyAI (HTTP ${pollRes.status}).`);
      }
      const statusPayload = (await pollRes.json()) as {
        status: string;
        error?: string;
        text?: string;
        utterances?: Array<{
          speaker?: string;
          start?: number;
          end?: number;
          text?: string;
        }>;
      };

      if (statusPayload.status === 'completed') {
        if (
          Array.isArray(statusPayload.utterances) &&
          statusPayload.utterances.length > 0
        ) {
          const speakerMap = new Map<string, number>();
          const segments: TranscribedChunkSegmentOutput[] =
            statusPayload.utterances
              .filter((u) => u.text && u.text.trim())
              .map((u) => {
                let speakerLabel: string | undefined;
                if (u.speaker) {
                  if (!speakerMap.has(u.speaker)) {
                    speakerMap.set(u.speaker, speakerMap.size + 1);
                  }
                  speakerLabel = `Falante ${speakerMap.get(u.speaker)}`;
                }
                return {
                  text: (u.text || '').trim(),
                  chunkRelativeStartMs:
                    typeof u.start === 'number' ? u.start : 0,
                  chunkRelativeEndMs:
                    typeof u.end === 'number' ? u.end : undefined,
                  ...(speakerLabel ? { speakerId: speakerLabel } : {}),
                  timestampsReliable:
                    typeof u.start === 'number' && typeof u.end === 'number',
                };
              });
          return {
            modelId: 'universal-2',
            segments,
            timestampsReliable: true,
            hasInaudibleParts: false,
          };
        }

        const fallback = (statusPayload.text || '').trim();
        return {
          modelId: 'universal-2',
          segments: fallback
            ? [
                {
                  text: fallback,
                  chunkRelativeStartMs: 0,
                  chunkRelativeEndMs: params.chunk.durationMs,
                  timestampsReliable: false,
                },
              ]
            : [],
          timestampsReliable: false,
          hasInaudibleParts: false,
        };
      }

      if (statusPayload.status === 'error') {
        throw new Error(
          statusPayload.error || 'AssemblyAI retornou erro ao transcrever arquivo.'
        );
      }
    }
    throw new Error('Tempo limite excedido aguardando AssemblyAI.');
  } finally {
    await fetch(`https://api.assemblyai.com/v2/transcript/${transcriptId}`, {
      method: 'DELETE',
      headers: { Authorization: params.apiKey },
    }).catch(() => {});
  }
}

export async function transcribeChunkWithLocalFasterWhisper(params: {
  serverUrl: string;
  token: string | null;
  chunk: ServerPreparedChunk;
  autoDetectLanguage: boolean;
}): Promise<{
  modelId: string;
  segments: TranscribedChunkSegmentOutput[];
  timestampsReliable: boolean;
  hasInaudibleParts: boolean;
}> {
  const parsedUrl = new URL(params.serverUrl);
  if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
    throw new Error('FASTER_WHISPER_URL deve usar protocolo HTTP ou HTTPS.');
  }

  const safePath = resolveSafeSubpath(
    RECORDED_UPLOAD_BASE_DIR,
    path.relative(RECORDED_UPLOAD_BASE_DIR, params.chunk.filePath)
  );
  const buffer = await fs.promises.readFile(safePath);

  const form = new FormData();
  form.append(
    'file',
    new Blob([buffer], { type: 'audio/mpeg' }),
    `${params.chunk.chunkId}.mp3`
  );
  if (!params.autoDetectLanguage) {
    form.append('language', 'pt');
  }

  const headers: Record<string, string> = {};
  if (params.token) {
    headers.Authorization = `Bearer ${params.token}`;
  }

  const res = await fetch(parsedUrl.toString(), {
    method: 'POST',
    headers,
    body: form,
  });

  if (!res.ok) {
    throw new Error(
      `Servidor local Faster-Whisper retornou HTTP ${res.status}.`
    );
  }

  const data = (await res.json()) as {
    text?: string;
    segments?: Array<{ start?: number; end?: number; text?: string }>;
  };

  if (Array.isArray(data.segments) && data.segments.length > 0) {
    return {
      modelId: 'faster-whisper-local',
      segments: data.segments
        .filter((s) => typeof s.text === 'string' && s.text.trim())
        .map((s) => ({
          text: (s.text || '').trim(),
          chunkRelativeStartMs:
            typeof s.start === 'number' ? Math.round(s.start * 1000) : 0,
          chunkRelativeEndMs:
            typeof s.end === 'number' ? Math.round(s.end * 1000) : undefined,
          timestampsReliable:
            typeof s.start === 'number' && typeof s.end === 'number',
        })),
      timestampsReliable: true,
      hasInaudibleParts: false,
    };
  }

  const txt = (data.text || '').trim();
  return {
    modelId: 'faster-whisper-local',
    segments: txt
      ? [
          {
            text: txt,
            chunkRelativeStartMs: 0,
            chunkRelativeEndMs: params.chunk.durationMs,
            timestampsReliable: false,
          },
        ]
      : [],
    timestampsReliable: false,
    hasInaudibleParts: false,
  };
}
