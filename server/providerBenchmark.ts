import { execFile } from 'child_process';
import fs from 'fs';
import path from 'path';
import { promisify } from 'util';
import { GoogleGenAI, Modality, type LiveServerMessage } from '@google/genai';
import { WebSocket } from 'ws';
import {
  GroqSegmentedTranscriber,
  type GroqWhisperModelId,
} from './groqSegmentedWorker';
import { getConfiguredSecret, validateSelfHostedEndpointUrl } from './liveProviders';
import { RECORDED_UPLOAD_BASE_DIR, ensureTempBaseDir } from './recordedPipeline';

const execFileAsync = promisify(execFile);

export type BenchmarkProviderId =
  | 'gemini_live_stt'
  | 'gemini_file_stt'
  | 'assemblyai_stt_3_7'
  | 'groq_whisper_v3'
  | 'groq_whisper_v3_turbo'
  | 'nvidia_nemotron_asr'
  | 'faster_whisper_realtimestt';

export interface FictionalAudioReference {
  id: string;
  title: string;
  scriptPtBr: string;
  expectedNames: string[];
  expectedNumbers: Array<{ label: string; patterns: string[] }>;
  expectedTechnicalTerms: Array<{ label: string; patterns: string[] }>;
}

export const FICTIONAL_BENCHMARK_REFERENCE: FictionalAudioReference = {
  id: 'fictional_novatech_ptbr_v1',
  title: 'Reunião Fictícia NovaTech — Migração PostgreSQL & Kubernetes',
  scriptPtBr:
    'Olá, aqui é Mariana Vasconcelos com Ricardo Nogueira na reunião fictícia da NovaTech. O orçamento aprovado é de 48.750 reais para a entrega de 14 de março às 15h30, com meta de reduzir em 35% a latência do cluster PostgreSQL e Kubernetes usando WebSocket PCM 16 kHz.',
  expectedNames: ['Mariana', 'Vasconcelos', 'Ricardo', 'Nogueira', 'NovaTech'],
  expectedNumbers: [
    { label: '48.750', patterns: ['48.750', '48750', '48 750', 'quarenta e oito mil'] },
    { label: '14 de março', patterns: ['14 de marco', 'quatorze de marco', '14/03'] },
    { label: '15h30', patterns: ['15h30', '15:30', '15 30', 'quinze e trinta', 'quinze horas'] },
    { label: '35%', patterns: ['35%', '35 %', '35 por cento', 'trinta e cinco por cento'] },
    { label: '16 kHz', patterns: ['16 khz', '16khz', 'dezesseis quilohertz', '16 quilo'] },
  ],
  expectedTechnicalTerms: [
    { label: 'PostgreSQL', patterns: ['postgresql', 'postgres ql', 'postgres'] },
    { label: 'Kubernetes', patterns: ['kubernetes'] },
    { label: 'WebSocket', patterns: ['websocket', 'web socket'] },
    { label: 'PCM', patterns: ['pcm'] },
    { label: 'latência', patterns: ['latencia'] },
  ],
};

export interface ProviderBenchmarkOutcome {
  providerId: BenchmarkProviderId;
  modelId: string;
  modeLabel: string;
  status: 'concluido' | 'nao_configurado' | 'indisponivel' | 'cota_esgotada';
  errorMessage?: string;
  transcript: string;
  partialCount: number;
  finalSegmentCount: number;
  latencyToFirstTextMs: number | null;
  latencyToFinalSegmentMs: number | null;
  totalDurationMs: number;
  nameFindings: { matched: string[]; missed: string[] };
  numberFindings: { matched: string[]; missed: string[] };
  technicalTermFindings: { matched: string[]; missed: string[] };
}

export interface BenchmarkComparisonResponse {
  executedAt: string;
  audioFixture: {
    id: string;
    title: string;
    durationSeconds: number;
    sampleRateHz: number;
    sizeBytes: number;
    scriptPtBr: string;
    generatedByModel: string;
  };
  results: [ProviderBenchmarkOutcome, ProviderBenchmarkOutcome];
}

function normalizeForMatch(value: string): string {
  return value
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function evaluateTranscriptAgainstReference(
  transcript: string,
  ref: FictionalAudioReference = FICTIONAL_BENCHMARK_REFERENCE
): {
  nameFindings: { matched: string[]; missed: string[] };
  numberFindings: { matched: string[]; missed: string[] };
  technicalTermFindings: { matched: string[]; missed: string[] };
} {
  const norm = normalizeForMatch(transcript);

  const nameMatched: string[] = [];
  const nameMissed: string[] = [];
  for (const name of ref.expectedNames) {
    if (norm.includes(normalizeForMatch(name))) {
      nameMatched.push(name);
    } else {
      nameMissed.push(name);
    }
  }

  const numMatched: string[] = [];
  const numMissed: string[] = [];
  for (const item of ref.expectedNumbers) {
    const ok = item.patterns.some((pat) => norm.includes(normalizeForMatch(pat)));
    if (ok) numMatched.push(item.label);
    else numMissed.push(item.label);
  }

  const techMatched: string[] = [];
  const techMissed: string[] = [];
  for (const item of ref.expectedTechnicalTerms) {
    const ok = item.patterns.some((pat) => norm.includes(normalizeForMatch(pat)));
    if (ok) techMatched.push(item.label);
    else techMissed.push(item.label);
  }

  return {
    nameFindings: { matched: nameMatched, missed: nameMissed },
    numberFindings: { matched: numMatched, missed: numMissed },
    technicalTermFindings: { matched: techMatched, missed: techMissed },
  };
}

export async function ensureFictionalBenchmarkWav16k(
  ttsAi: GoogleGenAI | null
): Promise<{
  wavPath: string;
  wavBuffer: Buffer;
  pcm16kBuffer: Buffer;
  durationSeconds: number;
  sizeBytes: number;
  generatedByModel: string;
}> {
  ensureTempBaseDir();
  const cacheWavPath = path.join(
    RECORDED_UPLOAD_BASE_DIR,
    'fictional_benchmark_16k_v1.wav'
  );
  const rawTtsPath = path.join(
    RECORDED_UPLOAD_BASE_DIR,
    'fictional_benchmark_tts_raw.wav'
  );

  if (!fs.existsSync(cacheWavPath) || fs.statSync(cacheWavPath).size < 10000) {
    if (!ttsAi) {
      throw new Error(
        'GEMINI_API_KEY é necessária para sintetizar o áudio fictício de referência (gemini-3.8-flash-lite-tts).'
      );
    }

    const ttsResp = await ttsAi.models.generateContent({
      model: 'gemini-3.8-flash-lite-tts',
      contents: [
        {
          role: 'user',
          parts: [
            {
              text: FICTIONAL_BENCHMARK_REFERENCE.scriptPtBr,
              speechMetadata: {
                style: 'Clear, natural Brazilian Portuguese corporate speaker, moderate pace',
              },
            },
          ],
        },
      ],
      config: {
        responseModalities: ['AUDIO'],
        speechConfig: {
          voiceConfig: {
            prebuiltVoiceConfig: { voiceName: 'Kore' },
          },
        },
      },
    });

    const base64Audio =
      ttsResp.candidates?.[0]?.content?.parts?.[0]?.inlineData?.data;
    if (!base64Audio) {
      throw new Error(
        'Falha ao gerar áudio fictício via gemini-3.8-flash-lite-tts.'
      );
    }

    await fs.promises.writeFile(rawTtsPath, Buffer.from(base64Audio, 'base64'));
    await execFileAsync(
      'ffmpeg',
      [
        '-y',
        '-i',
        rawTtsPath,
        '-ac',
        '1',
        '-ar',
        '16000',
        '-c:a',
        'pcm_s16le',
        cacheWavPath,
      ],
      { shell: false, timeout: 30000 }
    );
    await fs.promises.unlink(rawTtsPath).catch(() => {});
  }

  const wavBuffer = await fs.promises.readFile(cacheWavPath);
  const dataOffset = wavBuffer.indexOf(Buffer.from('data', 'ascii'));
  const pcmStart = dataOffset >= 0 ? dataOffset + 8 : 44;
  const pcm16kBuffer = wavBuffer.subarray(pcmStart);
  const durationSeconds = Number((pcm16kBuffer.length / 32000).toFixed(2));

  return {
    wavPath: cacheWavPath,
    wavBuffer,
    pcm16kBuffer,
    durationSeconds,
    sizeBytes: wavBuffer.length,
    generatedByModel: 'gemini-3.8-flash-lite-tts',
  };
}

function getEmptyOutcome(
  providerId: BenchmarkProviderId,
  modelId: string,
  modeLabel: string,
  status: ProviderBenchmarkOutcome['status'],
  errorMessage: string
): ProviderBenchmarkOutcome {
  return {
    providerId,
    modelId,
    modeLabel,
    status,
    errorMessage,
    transcript: '',
    partialCount: 0,
    finalSegmentCount: 0,
    latencyToFirstTextMs: null,
    latencyToFinalSegmentMs: null,
    totalDurationMs: 0,
    nameFindings: { matched: [], missed: [...FICTIONAL_BENCHMARK_REFERENCE.expectedNames] },
    numberFindings: {
      matched: [],
      missed: FICTIONAL_BENCHMARK_REFERENCE.expectedNumbers.map((n) => n.label),
    },
    technicalTermFindings: {
      matched: [],
      missed: FICTIONAL_BENCHMARK_REFERENCE.expectedTechnicalTerms.map((t) => t.label),
    },
  };
}

async function benchmarkGeminiLive(
  liveAi: GoogleGenAI | null,
  pcm16kBuffer: Buffer
): Promise<ProviderBenchmarkOutcome> {
  const modelId = 'gemini-3.5-transcribe-live';
  const modeLabel = 'Streaming em tempo real (Live API v1beta)';
  if (!liveAi) {
    return getEmptyOutcome(
      'gemini_live_stt',
      modelId,
      modeLabel,
      'nao_configurado',
      'GEMINI_API_KEY não configurada no servidor.'
    );
  }

  let firstAudioSentAt = 0;
  let latencyToFirstTextMs: number | null = null;
  let latencyToFinalSegmentMs: number | null = null;
  let partialCount = 0;
  const finalPieces: string[] = [];
  let sessionClosed = false;
  let upstreamError: string | null = null;

  const startedAt = Date.now();
  let session: Awaited<ReturnType<typeof liveAi.live.connect>> | null = null;

  try {
    session = await liveAi.live.connect({
      model: modelId,
      config: {
        responseModalities: [Modality.TEXT],
        inputAudioTranscription: {
          languageCodes: ['pt-BR'],
        },
      },
      callbacks: {
        onmessage: (message: LiveServerMessage) => {
          const content = message.serverContent;
          const now = Date.now();
          if (content?.interimInputTranscription?.text?.trim()) {
            partialCount++;
            if (latencyToFirstTextMs === null && firstAudioSentAt > 0) {
              latencyToFirstTextMs = now - firstAudioSentAt;
            }
          }
          if (content?.inputTranscription?.text?.trim()) {
            const txt = content.inputTranscription.text.trim();
            if (latencyToFirstTextMs === null && firstAudioSentAt > 0) {
              latencyToFirstTextMs = now - firstAudioSentAt;
            }
            if (latencyToFinalSegmentMs === null && firstAudioSentAt > 0) {
              latencyToFinalSegmentMs = now - firstAudioSentAt;
            }
            if (finalPieces[finalPieces.length - 1] !== txt) {
              finalPieces.push(txt);
            }
          }
        },
        onerror: (err: unknown) => {
          upstreamError = err instanceof Error ? err.message : String(err);
        },
        onclose: () => {
          sessionClosed = true;
        },
      },
    });

    // Transmite PCM em quadros reais de 200ms (6400 bytes) em ritmo aproximado (100ms-160ms)
    const FRAME_BYTES = 6400; // 200 ms @ 16kHz 16-bit mono
    firstAudioSentAt = Date.now();
    for (let offset = 0; offset < pcm16kBuffer.length; offset += FRAME_BYTES) {
      if (sessionClosed || upstreamError) break;
      const chunk = pcm16kBuffer.subarray(
        offset,
        Math.min(offset + FRAME_BYTES, pcm16kBuffer.length)
      );
      session.sendRealtimeInput({
        audio: {
          data: chunk.toString('base64'),
          mimeType: 'audio/pcm;rate=16000',
        },
      });
      await new Promise((r) => setTimeout(r, 120));
    }

    session.sendRealtimeInput({ audioStreamEnd: true });
    // Aguarda resultados finais dentro de limite razoável
    const waitDeadline = Date.now() + 3500;
    while (Date.now() < waitDeadline) {
      if (upstreamError || sessionClosed) break;
      await new Promise((r) => setTimeout(r, 200));
    }

    try {
      session.close();
    } catch {
      // ignora
    }

    if (upstreamError) {
      return getEmptyOutcome(
        'gemini_live_stt',
        modelId,
        modeLabel,
        'indisponivel',
        upstreamError
      );
    }

    const transcript = finalPieces.join(' ').trim();
    const evalResult = evaluateTranscriptAgainstReference(transcript);
    return {
      providerId: 'gemini_live_stt',
      modelId,
      modeLabel,
      status: 'concluido',
      transcript,
      partialCount,
      finalSegmentCount: finalPieces.length,
      latencyToFirstTextMs,
      latencyToFinalSegmentMs,
      totalDurationMs: Date.now() - startedAt,
      ...evalResult,
    };
  } catch (err) {
    try {
      session?.close();
    } catch {
      // ignora
    }
    const msg = err instanceof Error ? err.message : String(err);
    const isQuota = msg.toLowerCase().includes('429') || msg.toLowerCase().includes('quota');
    return getEmptyOutcome(
      'gemini_live_stt',
      modelId,
      modeLabel,
      isQuota ? 'cota_esgotada' : 'indisponivel',
      msg
    );
  }
}

async function benchmarkGeminiFile(
  liveAi: GoogleGenAI | null,
  wavBuffer: Buffer
): Promise<ProviderBenchmarkOutcome> {
  const modelId = 'gemini-3.5-transcribe';
  const modeLabel = 'Transcrição em lote/arquivo (generateContent v1beta)';
  if (!liveAi) {
    return getEmptyOutcome(
      'gemini_file_stt',
      modelId,
      modeLabel,
      'nao_configurado',
      'GEMINI_API_KEY não configurada no servidor.'
    );
  }

  const startedAt = Date.now();
  try {
    const response = await liveAi.models.generateContent({
      model: modelId,
      contents: {
        parts: [
          {
            inlineData: {
              mimeType: 'audio/wav',
              data: wavBuffer.toString('base64'),
            },
          },
          {
            text: 'Transcreva fielmente em português do Brasil o áudio fornecido, preservando exatamente nomes próprios, números, datas, horários e termos técnicos.',
          },
        ],
      },
    });
    const totalMs = Date.now() - startedAt;
    const transcript = (response.text || '').trim();
    const evalResult = evaluateTranscriptAgainstReference(transcript);

    return {
      providerId: 'gemini_file_stt',
      modelId,
      modeLabel,
      status: 'concluido',
      transcript,
      partialCount: 0,
      finalSegmentCount: transcript ? 1 : 0,
      latencyToFirstTextMs: totalMs,
      latencyToFinalSegmentMs: totalMs,
      totalDurationMs: totalMs,
      ...evalResult,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const isQuota = msg.toLowerCase().includes('429') || msg.toLowerCase().includes('quota');
    return getEmptyOutcome(
      'gemini_file_stt',
      modelId,
      modeLabel,
      isQuota ? 'cota_esgotada' : 'indisponivel',
      msg
    );
  }
}

async function benchmarkAssemblyAiRealtime(
  pcm16kBuffer: Buffer
): Promise<ProviderBenchmarkOutcome> {
  const modelId = 'assemblyai-stt-3-7-realtime';
  const modeLabel = 'Streaming WebSocket v3 (AssemblyAI)';
  const apiKey = getConfiguredSecret('ASSEMBLYAI_API_KEY');
  if (!apiKey) {
    return getEmptyOutcome(
      'assemblyai_stt_3_7',
      modelId,
      modeLabel,
      'nao_configurado',
      'ASSEMBLYAI_API_KEY não configurada no servidor.'
    );
  }

  const startedAt = Date.now();
  let firstAudioSentAt = 0;
  let latencyToFirstTextMs: number | null = null;
  let latencyToFinalSegmentMs: number | null = null;
  let partialCount = 0;
  const finalPieces: string[] = [];
  const emittedOrders = new Set<number>();

  return new Promise<ProviderBenchmarkOutcome>((resolve) => {
    const ws = new WebSocket(
      'wss://streaming.assemblyai.com/v3/ws?sample_rate=16000&encoding=pcm_s16le&speech_model=assemblyai-stt-3-7-realtime&format_turns=true',
      { headers: { Authorization: apiKey } }
    );

    let finished = false;
    const done = (res: ProviderBenchmarkOutcome) => {
      if (finished) return;
      finished = true;
      resolve(res);
    };

    const guardTimer = setTimeout(() => {
      try {
        ws.terminate();
      } catch {
        // ignora
      }
      const transcript = finalPieces.join(' ').trim();
      done({
        providerId: 'assemblyai_stt_3_7',
        modelId,
        modeLabel,
        status: transcript ? 'concluido' : 'indisponivel',
        transcript,
        partialCount,
        finalSegmentCount: finalPieces.length,
        latencyToFirstTextMs,
        latencyToFinalSegmentMs,
        totalDurationMs: Date.now() - startedAt,
        ...evaluateTranscriptAgainstReference(transcript),
      });
    }, 45000);

    ws.on('unexpected-response', (_req, res) => {
      clearTimeout(guardTimer);
      done(
        getEmptyOutcome(
          'assemblyai_stt_3_7',
          modelId,
          modeLabel,
          res.statusCode === 402 || res.statusCode === 429
            ? 'cota_esgotada'
            : 'indisponivel',
          `AssemblyAI retornou HTTP ${res.statusCode ?? 'desconhecido'}.`
        )
      );
    });

    ws.on('message', (raw) => {
      try {
        const msg = JSON.parse(raw.toString()) as {
          type?: string;
          turn_order?: number;
          end_of_turn?: boolean;
          turn_is_formatted?: boolean;
          transcript?: string;
          error?: string;
        };

        if (msg.type === 'Begin') {
          void (async () => {
            const FRAME_BYTES = 3200; // 100 ms
            firstAudioSentAt = Date.now();
            for (let i = 0; i < pcm16kBuffer.length; i += FRAME_BYTES) {
              if (ws.readyState !== WebSocket.OPEN) break;
              ws.send(
                pcm16kBuffer.subarray(i, Math.min(i + FRAME_BYTES, pcm16kBuffer.length))
              );
              await new Promise((r) => setTimeout(r, 95));
            }
            if (ws.readyState === WebSocket.OPEN) {
              ws.send(JSON.stringify({ type: 'Terminate' }));
            }
          })();
          return;
        }

        if (msg.type === 'Turn') {
          const text = (msg.transcript || '').trim();
          if (!text) return;
          const now = Date.now();
          if (latencyToFirstTextMs === null && firstAudioSentAt > 0) {
            latencyToFirstTextMs = now - firstAudioSentAt;
          }
          if (
            msg.end_of_turn === true &&
            (msg.turn_is_formatted === true || msg.turn_is_formatted === undefined)
          ) {
            const ord = typeof msg.turn_order === 'number' ? msg.turn_order : -1;
            if (ord >= 0 && emittedOrders.has(ord)) return;
            if (ord >= 0) emittedOrders.add(ord);
            if (latencyToFinalSegmentMs === null && firstAudioSentAt > 0) {
              latencyToFinalSegmentMs = now - firstAudioSentAt;
            }
            finalPieces.push(text);
          } else {
            partialCount++;
          }
          return;
        }

        if (msg.type === 'Termination') {
          clearTimeout(guardTimer);
          const transcript = finalPieces.join(' ').trim();
          done({
            providerId: 'assemblyai_stt_3_7',
            modelId,
            modeLabel,
            status: 'concluido',
            transcript,
            partialCount,
            finalSegmentCount: finalPieces.length,
            latencyToFirstTextMs,
            latencyToFinalSegmentMs,
            totalDurationMs: Date.now() - startedAt,
            ...evaluateTranscriptAgainstReference(transcript),
          });
          ws.close();
        }
      } catch {
        // ignora
      }
    });

    ws.on('error', (err) => {
      clearTimeout(guardTimer);
      done(
        getEmptyOutcome(
          'assemblyai_stt_3_7',
          modelId,
          modeLabel,
          'indisponivel',
          err.message
        )
      );
    });
  });
}

async function benchmarkGroqSegmented(
  providerId: 'groq_whisper_v3' | 'groq_whisper_v3_turbo',
  pcm16kBuffer: Buffer
): Promise<ProviderBenchmarkOutcome> {
  const modelId: GroqWhisperModelId =
    providerId === 'groq_whisper_v3_turbo'
      ? 'whisper-large-v3-turbo'
      : 'whisper-large-v3';
  const modeLabel = 'Por segmentos (~5–10s), não streaming nativo';
  const apiKey = getConfiguredSecret('GROQ_API_KEY');
  if (!apiKey) {
    return getEmptyOutcome(
      providerId,
      modelId,
      modeLabel,
      'nao_configurado',
      'GROQ_API_KEY não configurada no servidor.'
    );
  }

  const startedAt = Date.now();
  let firstAudioSentAt = 0;
  let latencyToFirstTextMs: number | null = null;
  let latencyToFinalSegmentMs: number | null = null;
  let partialCount = 0;
  const finalPieces: string[] = [];
  let workerError: { status: ProviderBenchmarkOutcome['status']; message: string } | null =
    null;

  const worker = new GroqSegmentedTranscriber(
    {
      apiKey,
      modelId,
      autoDetectLanguage: false,
      language: 'pt-BR',
      windowMs: 7500,
      overlapMs: 1500,
    },
    {
      onSegment: (seg) => {
        const now = Date.now();
        if (seg.status === 'partial') {
          partialCount++;
          return;
        }
        if (latencyToFirstTextMs === null && firstAudioSentAt > 0) {
          latencyToFirstTextMs = now - firstAudioSentAt;
        }
        if (latencyToFinalSegmentMs === null && firstAudioSentAt > 0) {
          latencyToFinalSegmentMs = now - firstAudioSentAt;
        }
        finalPieces.push(seg.text);
      },
      onError: (err) => {
        workerError = {
          status:
            err.providerStatus === 'cota_esgotada'
              ? 'cota_esgotada'
              : err.providerStatus === 'nao_configurado'
                ? 'nao_configurado'
                : 'indisponivel',
          message: err.message,
        };
      },
    }
  );

  firstAudioSentAt = Date.now();
  const STEP = 32000; // 1s por passo
  for (let i = 0; i < pcm16kBuffer.length; i += STEP) {
    worker.pushPcmChunk(
      pcm16kBuffer.subarray(i, Math.min(i + STEP, pcm16kBuffer.length))
    );
  }
  await worker.stop();

  if (workerError && finalPieces.length === 0) {
    return getEmptyOutcome(
      providerId,
      modelId,
      modeLabel,
      (workerError as { status: ProviderBenchmarkOutcome['status']; message: string }).status,
      (workerError as { status: ProviderBenchmarkOutcome['status']; message: string }).message
    );
  }

  const transcript = finalPieces.join(' ').trim();
  return {
    providerId,
    modelId,
    modeLabel,
    status: 'concluido',
    transcript,
    partialCount,
    finalSegmentCount: finalPieces.length,
    latencyToFirstTextMs,
    latencyToFinalSegmentMs,
    totalDurationMs: Date.now() - startedAt,
    ...evaluateTranscriptAgainstReference(transcript),
  };
}

async function benchmarkSelfHosted(
  providerId: 'nvidia_nemotron_asr' | 'faster_whisper_realtimestt',
  pcm16kBuffer: Buffer
): Promise<ProviderBenchmarkOutcome> {
  const modelId =
    providerId === 'nvidia_nemotron_asr'
      ? 'nemotron-3.5-asr-streaming-0.6b'
      : 'faster-whisper / RealtimeSTT';
  const modeLabel = 'Streaming em servidor próprio autenticado';
  const urlVar =
    providerId === 'nvidia_nemotron_asr' ? 'NEMOTRON_ASR_URL' : 'REALTIMESTT_URL';
  const tokenVar =
    providerId === 'nvidia_nemotron_asr'
      ? 'NEMOTRON_ASR_TOKEN'
      : 'REALTIMESTT_TOKEN';

  const rawUrl = getConfiguredSecret(urlVar);
  const rawToken = getConfiguredSecret(tokenVar);
  if (!rawUrl || !rawToken) {
    return getEmptyOutcome(
      providerId,
      modelId,
      modeLabel,
      'nao_configurado',
      `${urlVar} e ${tokenVar} não configurados no servidor.`
    );
  }

  const validated = validateSelfHostedEndpointUrl(rawUrl);
  if (!validated.ok) {
    return getEmptyOutcome(
      providerId,
      modelId,
      modeLabel,
      'indisponivel',
      validated.reason
    );
  }

  const startedAt = Date.now();
  let firstSentAt = 0;
  let latencyToFirstTextMs: number | null = null;
  let latencyToFinalSegmentMs: number | null = null;
  let partialCount = 0;
  const finalPieces: string[] = [];

  return new Promise<ProviderBenchmarkOutcome>((resolve) => {
    const ws = new WebSocket(validated.wsUrl, {
      headers: {
        Authorization: `Bearer ${rawToken}`,
        'X-Meeting-Provider': providerId,
      },
    });
    let done = false;
    const finish = (outcome: ProviderBenchmarkOutcome) => {
      if (done) return;
      done = true;
      resolve(outcome);
    };

    const timer = setTimeout(() => {
      try {
        ws.terminate();
      } catch {
        // ignora
      }
      const transcript = finalPieces.join(' ').trim();
      finish({
        providerId,
        modelId,
        modeLabel,
        status: transcript ? 'concluido' : 'indisponivel',
        ...(transcript
          ? {}
          : { errorMessage: 'Tempo limite aguardando resposta do servidor próprio.' }),
        transcript,
        partialCount,
        finalSegmentCount: finalPieces.length,
        latencyToFirstTextMs,
        latencyToFinalSegmentMs,
        totalDurationMs: Date.now() - startedAt,
        ...evaluateTranscriptAgainstReference(transcript),
      });
    }, 30000);

    ws.on('open', () => {
      void (async () => {
        firstSentAt = Date.now();
        const FRAME = 6400;
        for (let i = 0; i < pcm16kBuffer.length; i += FRAME) {
          if (ws.readyState !== WebSocket.OPEN) break;
          ws.send(
            JSON.stringify({
              type: 'audio',
              pcm16kBase64: pcm16kBuffer
                .subarray(i, Math.min(i + FRAME, pcm16kBuffer.length))
                .toString('base64'),
            })
          );
          await new Promise((r) => setTimeout(r, 80));
        }
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: 'stop' }));
        }
      })();
    });

    ws.on('message', (raw) => {
      try {
        const msg = JSON.parse(raw.toString()) as {
          type?: string;
          status?: 'partial' | 'final';
          text?: string;
          transcript?: string;
          is_final?: boolean;
        };
        const txt = (msg.text ?? msg.transcript ?? '').trim();
        if (txt) {
          const now = Date.now();
          if (latencyToFirstTextMs === null && firstSentAt > 0) {
            latencyToFirstTextMs = now - firstSentAt;
          }
          if (msg.status === 'final' || msg.is_final === true) {
            if (latencyToFinalSegmentMs === null && firstSentAt > 0) {
              latencyToFinalSegmentMs = now - firstSentAt;
            }
            finalPieces.push(txt);
          } else {
            partialCount++;
          }
        }
        if (msg.type === 'stopped') {
          clearTimeout(timer);
          const transcript = finalPieces.join(' ').trim();
          finish({
            providerId,
            modelId,
            modeLabel,
            status: 'concluido',
            transcript,
            partialCount,
            finalSegmentCount: finalPieces.length,
            latencyToFirstTextMs,
            latencyToFinalSegmentMs,
            totalDurationMs: Date.now() - startedAt,
            ...evaluateTranscriptAgainstReference(transcript),
          });
          ws.close();
        }
      } catch {
        // ignora
      }
    });

    ws.on('error', (err) => {
      clearTimeout(timer);
      finish(
        getEmptyOutcome(
          providerId,
          modelId,
          modeLabel,
          'indisponivel',
          `Servidor próprio inacessível: ${err.message}`
        )
      );
    });
  });
}

async function runSingleProviderBenchmark(
  providerId: BenchmarkProviderId,
  params: {
    liveAi: GoogleGenAI | null;
    wavBuffer: Buffer;
    pcm16kBuffer: Buffer;
  }
): Promise<ProviderBenchmarkOutcome> {
  switch (providerId) {
    case 'gemini_live_stt':
      return benchmarkGeminiLive(params.liveAi, params.pcm16kBuffer);
    case 'gemini_file_stt':
      return benchmarkGeminiFile(params.liveAi, params.wavBuffer);
    case 'assemblyai_stt_3_7':
      return benchmarkAssemblyAiRealtime(params.pcm16kBuffer);
    case 'groq_whisper_v3':
    case 'groq_whisper_v3_turbo':
      return benchmarkGroqSegmented(providerId, params.pcm16kBuffer);
    case 'nvidia_nemotron_asr':
    case 'faster_whisper_realtimestt':
      return benchmarkSelfHosted(providerId, params.pcm16kBuffer);
  }
}

export async function runProviderComparisonBenchmark(params: {
  providerA: BenchmarkProviderId;
  providerB: BenchmarkProviderId;
  liveAi: GoogleGenAI | null;
  ttsAi: GoogleGenAI | null;
}): Promise<BenchmarkComparisonResponse> {
  const fixture = await ensureFictionalBenchmarkWav16k(params.ttsAi);

  const outcomeA = await runSingleProviderBenchmark(params.providerA, {
    liveAi: params.liveAi,
    wavBuffer: fixture.wavBuffer,
    pcm16kBuffer: fixture.pcm16kBuffer,
  });

  const outcomeB = await runSingleProviderBenchmark(params.providerB, {
    liveAi: params.liveAi,
    wavBuffer: fixture.wavBuffer,
    pcm16kBuffer: fixture.pcm16kBuffer,
  });

  return {
    executedAt: new Date().toISOString(),
    audioFixture: {
      id: FICTIONAL_BENCHMARK_REFERENCE.id,
      title: FICTIONAL_BENCHMARK_REFERENCE.title,
      durationSeconds: fixture.durationSeconds,
      sampleRateHz: 16000,
      sizeBytes: fixture.sizeBytes,
      scriptPtBr: FICTIONAL_BENCHMARK_REFERENCE.scriptPtBr,
      generatedByModel: fixture.generatedByModel,
    },
    results: [outcomeA, outcomeB],
  };
}
