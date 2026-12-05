export type GroqWhisperModelId = 'whisper-large-v3' | 'whisper-large-v3-turbo';

export interface GroqSegmentedConfig {
  apiKey: string;
  modelId: GroqWhisperModelId;
  autoDetectLanguage: boolean;
  language?: string;
  windowMs?: number; // Entre 5000 e 10000 ms (padrão 7500 ms)
  overlapMs?: number; // Padrão 1500 ms
  maxSegmentBytes?: number; // Padrão 24 MB (abaixo do teto gratuito de 25 MB)
}

export interface GroqNormalizedChunkResult {
  id: string;
  status: 'partial' | 'final';
  text: string;
  startMs: number;
  endMs: number;
  segmentIndex: number;
  rawTextBeforeDedup: string;
  overlapTrimmedWords: number;
  wavBytes: number;
  requestLatencyMs: number;
  rateLimitRemainingRequests?: number | null;
  rateLimitRemainingAudioSeconds?: number | null;
}

export interface GroqWorkerError {
  code: string;
  message: string;
  providerStatus: 'nao_configurado' | 'indisponivel' | 'cota_esgotada';
}

const SAMPLE_RATE = 16000;
const CHANNELS = 1;
const BITS_PER_SAMPLE = 16;
const BYTES_PER_SAMPLE = BITS_PER_SAMPLE / 8;
const BYTES_PER_SECOND = SAMPLE_RATE * CHANNELS * BYTES_PER_SAMPLE; // 32000 B/s

export function buildWavBufferFromPcm16k(pcmData: Buffer): Buffer {
  const dataByteLength = pcmData.length;
  const header = Buffer.alloc(44);

  header.write('RIFF', 0, 'ascii');
  header.writeUInt32LE(36 + dataByteLength, 4);
  header.write('WAVE', 8, 'ascii');
  header.write('fmt ', 12, 'ascii');
  header.writeUInt32LE(16, 16); // Subchunk1Size (PCM)
  header.writeUInt16LE(1, 20); // AudioFormat = 1 (PCM)
  header.writeUInt16LE(CHANNELS, 22);
  header.writeUInt32LE(SAMPLE_RATE, 24);
  header.writeUInt32LE(BYTES_PER_SECOND, 28); // ByteRate
  header.writeUInt16LE(CHANNELS * BYTES_PER_SAMPLE, 32); // BlockAlign
  header.writeUInt16LE(BITS_PER_SAMPLE, 34);
  header.write('data', 36, 'ascii');
  header.writeUInt32LE(dataByteLength, 40);

  return Buffer.concat([header, pcmData]);
}

function normalizeTokenForOverlap(word: string): string {
  return word
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '');
}

/**
 * Remove palavras repetidas na fronteira quando há janela de sobreposição (ex.: 1,5 s).
 * Compara sufixos do texto anterior (até 18 palavras) com prefixos do novo texto.
 */
export function deduplicateBoundaryOverlap(
  previousFinalText: string,
  candidateText: string
): { deduplicatedText: string; trimmedWordCount: number } {
  const cleanCandidate = candidateText.trim();
  const cleanPrev = previousFinalText.trim();
  if (!cleanCandidate || !cleanPrev) {
    return { deduplicatedText: cleanCandidate, trimmedWordCount: 0 };
  }

  const prevRawTokens = cleanPrev.split(/\s+/).filter(Boolean);
  const candRawTokens = cleanCandidate.split(/\s+/).filter(Boolean);

  const prevNorm = prevRawTokens.slice(-18).map(normalizeTokenForOverlap);
  const candNorm = candRawTokens.slice(0, 18).map(normalizeTokenForOverlap);

  const maxK = Math.min(prevNorm.length, candNorm.length);

  for (let k = maxK; k >= 2; k--) {
    const prevTail = prevNorm.slice(prevNorm.length - k);
    const candHead = candNorm.slice(0, k);
    let matches = true;
    for (let i = 0; i < k; i++) {
      if (!prevTail[i] || prevTail[i] !== candHead[i]) {
        matches = false;
        break;
      }
    }
    if (matches) {
      const remaining = candRawTokens.slice(k).join(' ').trim();
      return { deduplicatedText: remaining, trimmedWordCount: k };
    }
  }

  // Fallback para palavra única longa idêntica na junção
  if (
    prevNorm.length > 0 &&
    candNorm.length > 1 &&
    prevNorm[prevNorm.length - 1].length >= 5 &&
    prevNorm[prevNorm.length - 1] === candNorm[0]
  ) {
    return {
      deduplicatedText: candRawTokens.slice(1).join(' ').trim(),
      trimmedWordCount: 1,
    };
  }

  return { deduplicatedText: cleanCandidate, trimmedWordCount: 0 };
}

function buildContextPrompt(accumulatedText: string): string {
  const clean = accumulatedText.trim();
  if (!clean) return '';
  // Limite seguro (~200 caracteres / bem abaixo do teto de 224 tokens do Whisper)
  return clean.length > 200 ? clean.slice(-200).replace(/^\S*\s+/, '') : clean;
}

export class GroqSegmentedTranscriber {
  private readonly apiKey: string;
  private readonly modelId: GroqWhisperModelId;
  private readonly autoDetectLanguage: boolean;
  private readonly language: string;
  private readonly windowBytes: number;
  private readonly overlapBytes: number;
  private readonly maxSegmentBytes: number;
  private readonly minFlushBytes = Math.round(BYTES_PER_SECOND * 0.4); // 400 ms mínimo útil

  private pendingPcmChunks: Buffer[] = [];
  private pendingBytes = 0;
  private overlapTailBuffer: Buffer = Buffer.alloc(0);

  private totalReceivedPcmBytes = 0;
  private currentWindowStartMs = 0;
  private segmentCounter = 0;
  private accumulatedTranscript = '';
  private stopped = false;

  private queueChain: Promise<void> = Promise.resolve();
  private inFlight = false;

  private readonly onSegment: (segment: GroqNormalizedChunkResult) => void;
  private readonly onError: (error: GroqWorkerError) => void;

  constructor(
    config: GroqSegmentedConfig,
    callbacks: {
      onSegment: (segment: GroqNormalizedChunkResult) => void;
      onError: (error: GroqWorkerError) => void;
    }
  ) {
    this.apiKey = config.apiKey;
    this.modelId = config.modelId;
    this.autoDetectLanguage = config.autoDetectLanguage;
    this.language = config.language || 'pt-BR';

    const clampedWindowMs = Math.max(5000, Math.min(10000, config.windowMs ?? 7500));
    const clampedOverlapMs = Math.max(0, Math.min(3000, config.overlapMs ?? 1500));

    this.windowBytes = Math.round((clampedWindowMs / 1000) * BYTES_PER_SECOND);
    this.overlapBytes = Math.round((clampedOverlapMs / 1000) * BYTES_PER_SECOND);
    this.maxSegmentBytes = config.maxSegmentBytes ?? 24 * 1024 * 1024;

    this.onSegment = callbacks.onSegment;
    this.onError = callbacks.onError;
  }

  public pushPcmChunk(pcm16kChunk: Buffer): void {
    if (this.stopped || pcm16kChunk.length === 0) return;

    this.pendingPcmChunks.push(pcm16kChunk);
    this.pendingBytes += pcm16kChunk.length;
    this.totalReceivedPcmBytes += pcm16kChunk.length;

    while (this.pendingBytes >= this.windowBytes) {
      this.enqueueCurrentWindow(false);
    }
  }

  public async flushPending(): Promise<void> {
    if (this.pendingBytes >= this.minFlushBytes) {
      this.enqueueCurrentWindow(true);
    } else {
      this.pendingPcmChunks = [];
      this.pendingBytes = 0;
    }
    await this.queueChain;
  }

  public async stop(): Promise<void> {
    if (this.stopped) {
      await this.queueChain;
      return;
    }
    await this.flushPending();
    this.stopped = true;
    this.pendingPcmChunks = [];
    this.pendingBytes = 0;
    this.overlapTailBuffer = Buffer.alloc(0);
  }

  private enqueueCurrentWindow(isPartialFlush: boolean): void {
    const mergedNew = Buffer.concat(this.pendingPcmChunks);

    let newChunkPortion: Buffer;
    if (!isPartialFlush && mergedNew.length > this.windowBytes) {
      newChunkPortion = mergedNew.subarray(0, this.windowBytes);
      const leftover = mergedNew.subarray(this.windowBytes);
      this.pendingPcmChunks = [leftover];
      this.pendingBytes = leftover.length;
    } else {
      newChunkPortion = mergedNew;
      this.pendingPcmChunks = [];
      this.pendingBytes = 0;
    }

    const windowDurationMs = Math.round(
      (newChunkPortion.length / BYTES_PER_SECOND) * 1000
    );
    const windowStartMs = this.currentWindowStartMs;
    const windowEndMs = windowStartMs + windowDurationMs;
    this.currentWindowStartMs = windowEndMs;

    const overlapPrefix = this.overlapTailBuffer;
    const combinedPcm =
      overlapPrefix.length > 0
        ? Buffer.concat([overlapPrefix, newChunkPortion])
        : newChunkPortion;

    // Atualiza cauda de sobreposição para o próximo segmento (exceto se flush final)
    if (!isPartialFlush && this.overlapBytes > 0) {
      const tailLen = Math.min(this.overlapBytes, newChunkPortion.length);
      this.overlapTailBuffer = Buffer.from(
        newChunkPortion.subarray(newChunkPortion.length - tailLen)
      );
    } else {
      this.overlapTailBuffer = Buffer.alloc(0);
    }

    const segmentIndex = this.segmentCounter++;
    const overlapOffsetMs = Math.round((overlapPrefix.length / BYTES_PER_SECOND) * 1000);
    const actualStartMs = Math.max(0, windowStartMs - overlapOffsetMs);

    this.queueChain = this.queueChain.then(() =>
      this.dispatchSegment({
        pcmBuffer: combinedPcm,
        segmentIndex,
        startMs: windowStartMs,
        rawAudioStartMs: actualStartMs,
        endMs: windowEndMs,
      })
    );
  }

  private async dispatchSegment(task: {
    pcmBuffer: Buffer;
    segmentIndex: number;
    startMs: number;
    rawAudioStartMs: number;
    endMs: number;
  }): Promise<void> {
    if (task.pcmBuffer.length < this.minFlushBytes) return;

    const wavBuffer = buildWavBufferFromPcm16k(task.pcmBuffer);
    if (wavBuffer.length > this.maxSegmentBytes) {
      this.onError({
        code: 'GROQ_SEGMENT_TOO_LARGE',
        providerStatus: 'indisponivel',
        message: `Segmento WAV (${wavBuffer.length} bytes) excedeu o limite seguro configurado para envio à Groq.`,
      });
      return;
    }

    // Emite aviso parcial indicando que o bloco está sendo enviado à Groq
    this.onSegment({
      id: `groq_partial_${task.segmentIndex}`,
      status: 'partial',
      text: `Processando segmento ${task.segmentIndex + 1} (${Math.round(
        (task.endMs - task.startMs) / 1000
      )}s)...`,
      startMs: task.startMs,
      endMs: task.endMs,
      segmentIndex: task.segmentIndex,
      rawTextBeforeDedup: '',
      overlapTrimmedWords: 0,
      wavBytes: wavBuffer.length,
      requestLatencyMs: 0,
    });

    this.inFlight = true;
    const startedAt = Date.now();
    try {
      const form = new FormData();
      form.append(
        'file',
        new Blob([new Uint8Array(wavBuffer)], { type: 'audio/wav' }),
        `segment_${String(task.segmentIndex).padStart(4, '0')}.wav`
      );
      form.append('model', this.modelId);
      form.append('response_format', 'verbose_json');

      if (!this.autoDetectLanguage) {
        const iso = (this.language || 'pt').split('-')[0].toLowerCase();
        form.append('language', iso || 'pt');
      }

      const contextPrompt = buildContextPrompt(this.accumulatedTranscript);
      if (contextPrompt) {
        form.append('prompt', contextPrompt);
      }

      const response = await fetch(
        'https://api.groq.com/openai/v1/audio/transcriptions',
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${this.apiKey}`,
          },
          body: form,
        }
      );

      const latencyMs = Date.now() - startedAt;
      const remReq = Number(response.headers.get('x-ratelimit-remaining-requests'));
      const remSec = Number(
        response.headers.get('x-ratelimit-remaining-audio-seconds')
      );

      if (!response.ok) {
        const bodyText = await response.text().catch(() => '');
        if (response.status === 429) {
          this.onError({
            code: 'GROQ_QUOTA_EXCEEDED',
            providerStatus: 'cota_esgotada',
            message:
              'Limite de requisições ou segundos de áudio da Groq atingido (HTTP 429). Nenhuma cobrança foi ativada nem houve troca automática de provedor.',
          });
          return;
        }
        if (response.status === 401 || response.status === 403) {
          this.onError({
            code: 'GROQ_AUTH_ERROR',
            providerStatus: 'nao_configurado',
            message:
              'GROQ_API_KEY recusada pela API da Groq (HTTP 401/403). Verifique Settings > Secrets.',
          });
          return;
        }
        this.onError({
          code: 'GROQ_UPSTREAM_ERROR',
          providerStatus: 'indisponivel',
          message: `Falha na API Groq Whisper (HTTP ${response.status}): ${bodyText.slice(
            0,
            200
          )}`,
        });
        return;
      }

      const payload = (await response.json()) as {
        text?: string;
        segments?: Array<{ start?: number; end?: number; text?: string }>;
      };

      const rawText = (payload.text || '').trim();
      if (!rawText) {
        return;
      }

      const { deduplicatedText, trimmedWordCount } = deduplicateBoundaryOverlap(
        this.accumulatedTranscript,
        rawText
      );

      if (!deduplicatedText) {
        return;
      }

      this.accumulatedTranscript = `${this.accumulatedTranscript} ${deduplicatedText}`.trim();

      let finalStartMs = task.startMs;
      let finalEndMs = task.endMs;
      if (Array.isArray(payload.segments) && payload.segments.length > 0) {
        const firstStart = payload.segments[0]?.start;
        const lastEnd = payload.segments[payload.segments.length - 1]?.end;
        if (typeof firstStart === 'number' && Number.isFinite(firstStart)) {
          finalStartMs = Math.max(
            task.startMs,
            Math.round(task.rawAudioStartMs + firstStart * 1000)
          );
        }
        if (typeof lastEnd === 'number' && Number.isFinite(lastEnd)) {
          finalEndMs = Math.max(
            finalStartMs,
            Math.round(task.rawAudioStartMs + lastEnd * 1000)
          );
        }
      }

      this.onSegment({
        id: `groq_final_${task.segmentIndex}_${Date.now()}`,
        status: 'final',
        text: deduplicatedText,
        startMs: finalStartMs,
        endMs: finalEndMs,
        segmentIndex: task.segmentIndex,
        rawTextBeforeDedup: rawText,
        overlapTrimmedWords: trimmedWordCount,
        wavBytes: wavBuffer.length,
        requestLatencyMs: latencyMs,
        rateLimitRemainingRequests: Number.isFinite(remReq) ? remReq : null,
        rateLimitRemainingAudioSeconds: Number.isFinite(remSec) ? remSec : null,
      });
    } catch (err) {
      this.onError({
        code: 'GROQ_NETWORK_ERROR',
        providerStatus: 'indisponivel',
        message:
          err instanceof Error
            ? `Erro de rede ao enviar segmento para a Groq: ${err.message}`
            : 'Erro desconhecido ao comunicar com a Groq.',
      });
    } finally {
      this.inFlight = false;
    }
  }
}
