import { WebSocket } from 'ws';
import {
  GroqSegmentedTranscriber,
  type GroqWhisperModelId,
} from './groqSegmentedWorker';

export type ProviderRuntimeStatus =
  | 'nao_configurado'
  | 'pronto'
  | 'conectando'
  | 'indisponivel'
  | 'cota_esgotada';

export interface ProviderTestResult {
  id: string;
  configuredInServer: boolean;
  status: ProviderRuntimeStatus;
  latencyMs: number | null;
  message: string;
  checkedAt: string;
}

const BLOCKED_METADATA_HOSTS = new Set([
  '169.254.169.254',
  '169.254.170.2',
  'metadata.google.internal',
  'metadata',
  'fd00:ec2::254',
  '[fd00:ec2::254]',
]);

export function getConfiguredSecret(name: string, placeholder?: string): string | null {
  const raw = process.env[name]?.trim();
  if (!raw || (placeholder && raw === placeholder)) {
    return null;
  }
  return raw;
}

export function validateSelfHostedEndpointUrl(rawUrl: string):
  | { ok: true; url: URL; wsUrl: string }
  | { ok: false; reason: string } {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return {
      ok: false,
      reason: 'URL de servidor próprio inválida.',
    };
  }

  const allowedProtocols = new Set(['ws:', 'wss:', 'http:', 'https:']);
  if (!allowedProtocols.has(parsed.protocol)) {
    return {
      ok: false,
      reason: `Protocolo não suportado (${parsed.protocol}). Utilize ws://, wss://, http:// ou https://.`,
    };
  }

  if (parsed.username || parsed.password) {
    return {
      ok: false,
      reason:
        'Não inclua usuário/senha na URL. A autenticação deve usar o token protegido no cabeçalho Authorization.',
    };
  }

  const hostLower = parsed.hostname.toLowerCase();
  if (BLOCKED_METADATA_HOSTS.has(hostLower)) {
    return {
      ok: false,
      reason: 'Endereço bloqueado por política de segurança (SSRF metadata guard).',
    };
  }

  const wsTarget = new URL(parsed.toString());
  if (wsTarget.protocol === 'http:') wsTarget.protocol = 'ws:';
  if (wsTarget.protocol === 'https:') wsTarget.protocol = 'wss:';

  return { ok: true, url: parsed, wsUrl: wsTarget.toString() };
}

function mapAssemblyAiStatusCode(statusCode?: number, errorText?: string): {
  providerStatus: ProviderRuntimeStatus;
  code: string;
  message: string;
} {
  const lower = (errorText || '').toLowerCase();
  if (statusCode === 401 || statusCode === 403 || lower.includes('unauthorized') || lower.includes('invalid api key')) {
    return {
      providerStatus: 'nao_configurado',
      code: 'ASSEMBLYAI_AUTH_ERROR',
      message:
        'ASSEMBLYAI_API_KEY recusada pela AssemblyAI (401/403). Verifique Settings > Secrets.',
    };
  }
  if (statusCode === 402 || statusCode === 429 || lower.includes('quota') || lower.includes('credit') || lower.includes('payment')) {
    return {
      providerStatus: 'cota_esgotada',
      code: 'ASSEMBLYAI_QUOTA_EXCEEDED',
      message:
        'Créditos ou cota da AssemblyAI esgotados (402/429). Nenhuma cobrança automática foi habilitada nem houve troca de provedor.',
    };
  }
  return {
    providerStatus: 'indisponivel',
    code: 'ASSEMBLYAI_UNAVAILABLE',
    message: errorText
      ? `Falha ao conectar ao AssemblyAI STT 3.7 Realtime: ${errorText}`
      : 'AssemblyAI STT 3.7 Realtime indisponível no momento.',
  };
}

export async function testAssemblyAiRealtimeConnection(): Promise<ProviderTestResult> {
  const checkedAt = new Date().toISOString();
  const apiKey = getConfiguredSecret('ASSEMBLYAI_API_KEY');
  if (!apiKey) {
    return {
      id: 'assemblyai_stt_3_7',
      configuredInServer: false,
      status: 'nao_configurado',
      latencyMs: null,
      message:
        'ASSEMBLYAI_API_KEY não configurada no servidor. Defina o segredo no ambiente para habilitar o streaming.',
      checkedAt,
    };
  }

  const startedAt = Date.now();
  const wsUrl =
    'wss://streaming.assemblyai.com/v3/ws?sample_rate=16000&encoding=pcm_s16le&speech_model=assemblyai-stt-3-7-realtime&format_turns=true';

  return new Promise<ProviderTestResult>((resolve) => {
    let settled = false;
    const finish = (res: ProviderTestResult) => {
      if (settled) return;
      settled = true;
      resolve(res);
    };

    const socket = new WebSocket(wsUrl, {
      headers: {
        Authorization: apiKey,
      },
    });

    const timeout = setTimeout(() => {
      try {
        socket.terminate();
      } catch {
        // ignora
      }
      finish({
        id: 'assemblyai_stt_3_7',
        configuredInServer: true,
        status: 'indisponivel',
        latencyMs: null,
        message: 'Tempo limite excedido ao abrir sessão WebSocket v3 na AssemblyAI.',
        checkedAt: new Date().toISOString(),
      });
    }, 7500);

    socket.on('unexpected-response', (_req, res) => {
      clearTimeout(timeout);
      const mapped = mapAssemblyAiStatusCode(
        res.statusCode,
        `HTTP ${res.statusCode ?? 'desconhecido'}`
      );
      try {
        socket.terminate();
      } catch {
        // ignora
      }
      finish({
        id: 'assemblyai_stt_3_7',
        configuredInServer: mapped.providerStatus !== 'nao_configurado',
        status: mapped.providerStatus,
        latencyMs: null,
        message: mapped.message,
        checkedAt: new Date().toISOString(),
      });
    });

    socket.on('open', () => {
      // Aguarda evento Begin ou erro imediato antes de enviar Terminate
    });

    socket.on('message', (raw) => {
      try {
        const msg = JSON.parse(raw.toString()) as { type?: string; error?: string };
        if (msg.type === 'Begin') {
          clearTimeout(timeout);
          const latencyMs = Date.now() - startedAt;
          try {
            socket.send(JSON.stringify({ type: 'Terminate' }));
            socket.close();
          } catch {
            // ignora
          }
          finish({
            id: 'assemblyai_stt_3_7',
            configuredInServer: true,
            status: 'pronto',
            latencyMs,
            message: `Sessão WebSocket v3 (assemblyai-stt-3-7-realtime) validada em ${latencyMs} ms.`,
            checkedAt: new Date().toISOString(),
          });
        } else if (msg.error) {
          clearTimeout(timeout);
          const mapped = mapAssemblyAiStatusCode(undefined, msg.error);
          try {
            socket.close();
          } catch {
            // ignora
          }
          finish({
            id: 'assemblyai_stt_3_7',
            configuredInServer: mapped.providerStatus !== 'nao_configurado',
            status: mapped.providerStatus,
            latencyMs: null,
            message: mapped.message,
            checkedAt: new Date().toISOString(),
          });
        }
      } catch {
        // ignora
      }
    });

    socket.on('error', (err) => {
      clearTimeout(timeout);
      const mapped = mapAssemblyAiStatusCode(undefined, err.message);
      finish({
        id: 'assemblyai_stt_3_7',
        configuredInServer: true,
        status: mapped.providerStatus,
        latencyMs: null,
        message: mapped.message,
        checkedAt: new Date().toISOString(),
      });
    });
  });
}

export async function testGroqModelConnection(
  providerId: 'groq_whisper_v3' | 'groq_whisper_v3_turbo' | 'groq_whisper_v3_file' | 'groq_whisper_v3_turbo_file'
): Promise<ProviderTestResult> {
  const checkedAt = new Date().toISOString();
  const apiKey = getConfiguredSecret('GROQ_API_KEY');
  const modelId: GroqWhisperModelId =
    providerId.includes('turbo') ? 'whisper-large-v3-turbo' : 'whisper-large-v3';

  if (!apiKey) {
    return {
      id: providerId,
      configuredInServer: false,
      status: 'nao_configurado',
      latencyMs: null,
      message: 'GROQ_API_KEY não configurada no servidor.',
      checkedAt,
    };
  }

  const startedAt = Date.now();
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 7000);
    const res = await fetch(`https://api.groq.com/openai/v1/models/${modelId}`, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${apiKey}`,
      },
      signal: controller.signal,
    });
    clearTimeout(timer);

    const latencyMs = Date.now() - startedAt;

    if (res.status === 401 || res.status === 403) {
      return {
        id: providerId,
        configuredInServer: false,
        status: 'nao_configurado',
        latencyMs: null,
        message: 'GROQ_API_KEY recusada pela API da Groq (HTTP 401/403).',
        checkedAt: new Date().toISOString(),
      };
    }

    if (res.status === 429) {
      return {
        id: providerId,
        configuredInServer: true,
        status: 'cota_esgotada',
        latencyMs: null,
        message: 'Cota da API Groq esgotada no momento (HTTP 429).',
        checkedAt: new Date().toISOString(),
      };
    }

    if (!res.ok) {
      return {
        id: providerId,
        configuredInServer: true,
        status: 'indisponivel',
        latencyMs: null,
        message: `Modelo ${modelId} indisponível na API Groq (HTTP ${res.status}).`,
        checkedAt: new Date().toISOString(),
      };
    }

    return {
      id: providerId,
      configuredInServer: true,
      status: 'pronto',
      latencyMs,
      message: `API Groq validada para ${modelId} (modo por segmentos ~5–10s, não streaming nativo) em ${latencyMs} ms.`,
      checkedAt: new Date().toISOString(),
    };
  } catch (err) {
    return {
      id: providerId,
      configuredInServer: true,
      status: 'indisponivel',
      latencyMs: null,
      message:
        err instanceof Error
          ? `Falha ao alcançar API da Groq: ${err.message}`
          : 'Erro ao validar conexão com a Groq.',
      checkedAt: new Date().toISOString(),
    };
  }
}

export async function testSelfHostedAsrConnection(
  providerId: 'nvidia_nemotron_asr' | 'faster_whisper_realtimestt' | 'faster_whisper_local'
): Promise<ProviderTestResult> {
  const checkedAt = new Date().toISOString();

  const urlVar =
    providerId === 'nvidia_nemotron_asr'
      ? 'NEMOTRON_ASR_URL'
      : providerId === 'faster_whisper_realtimestt'
        ? 'REALTIMESTT_URL'
        : 'FASTER_WHISPER_URL';
  const tokenVar =
    providerId === 'nvidia_nemotron_asr'
      ? 'NEMOTRON_ASR_TOKEN'
      : providerId === 'faster_whisper_realtimestt'
        ? 'REALTIMESTT_TOKEN'
        : 'FASTER_WHISPER_TOKEN';

  const rawUrl = getConfiguredSecret(urlVar);
  const rawToken = getConfiguredSecret(tokenVar);

  if (!rawUrl || !rawToken) {
    return {
      id: providerId,
      configuredInServer: false,
      status: 'nao_configurado',
      latencyMs: null,
      message: `${urlVar} e ${tokenVar} são obrigatórios no servidor próprio. Nenhuma simulação local é executada.`,
      checkedAt,
    };
  }

  const validated = validateSelfHostedEndpointUrl(rawUrl);
  if (!validated.ok) {
    return {
      id: providerId,
      configuredInServer: false,
      status: 'indisponivel',
      latencyMs: null,
      message: validated.reason,
      checkedAt,
    };
  }

  const startedAt = Date.now();

  if (providerId === 'faster_whisper_local' && (validated.url.protocol === 'http:' || validated.url.protocol === 'https:')) {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 4500);
      const res = await fetch(validated.url.toString(), {
        method: 'OPTIONS',
        headers: {
          Authorization: `Bearer ${rawToken}`,
        },
        signal: controller.signal,
      });
      clearTimeout(timer);
      const latencyMs = Date.now() - startedAt;
      if (res.status === 401 || res.status === 403) {
        return {
          id: providerId,
          configuredInServer: true,
          status: 'indisponivel',
          latencyMs: null,
          message: `Servidor local recusou o token de autenticação (HTTP ${res.status}).`,
          checkedAt: new Date().toISOString(),
        };
      }
      if (res.status >= 500) {
        return {
          id: providerId,
          configuredInServer: true,
          status: 'indisponivel',
          latencyMs: null,
          message: `Servidor local retornou HTTP ${res.status}.`,
          checkedAt: new Date().toISOString(),
        };
      }
      return {
        id: providerId,
        configuredInServer: true,
        status: 'pronto',
        latencyMs,
        message: `Servidor local autenticado acessível em ${latencyMs} ms.`,
        checkedAt: new Date().toISOString(),
      };
    } catch (err) {
      return {
        id: providerId,
        configuredInServer: true,
        status: 'indisponivel',
        latencyMs: null,
        message:
          err instanceof Error
            ? `Servidor próprio inacessível (${err.message}).`
            : 'Servidor próprio inacessível.',
        checkedAt: new Date().toISOString(),
      };
    }
  }

  // Teste real via WebSocket autenticado para Nemotron / RealtimeSTT
  return new Promise<ProviderTestResult>((resolve) => {
    let settled = false;
    const finish = (res: ProviderTestResult) => {
      if (settled) return;
      settled = true;
      resolve(res);
    };

    const socket = new WebSocket(validated.wsUrl, {
      headers: {
        Authorization: `Bearer ${rawToken}`,
        'X-Meeting-Provider': providerId,
      },
    });

    const timeout = setTimeout(() => {
      try {
        socket.terminate();
      } catch {
        // ignora
      }
      finish({
        id: providerId,
        configuredInServer: true,
        status: 'indisponivel',
        latencyMs: null,
        message:
          'Tempo limite excedido ao conectar ao servidor próprio WebSocket autenticado.',
        checkedAt: new Date().toISOString(),
      });
    }, 5000);

    socket.on('unexpected-response', (_req, res) => {
      clearTimeout(timeout);
      try {
        socket.terminate();
      } catch {
        // ignora
      }
      finish({
        id: providerId,
        configuredInServer: true,
        status: 'indisponivel',
        latencyMs: null,
        message:
          res.statusCode === 401 || res.statusCode === 403
            ? `Token recusado pelo servidor próprio (HTTP ${res.statusCode}).`
            : `Servidor próprio respondeu HTTP ${res.statusCode ?? 'desconhecido'}.`,
        checkedAt: new Date().toISOString(),
      });
    });

    socket.on('open', () => {
      clearTimeout(timeout);
      const latencyMs = Date.now() - startedAt;
      try {
        socket.close();
      } catch {
        // ignora
      }
      finish({
        id: providerId,
        configuredInServer: true,
        status: 'pronto',
        latencyMs,
        message: `Conexão WebSocket autenticada confirmada com o servidor próprio em ${latencyMs} ms.`,
        checkedAt: new Date().toISOString(),
      });
    });

    socket.on('error', (err) => {
      clearTimeout(timeout);
      finish({
        id: providerId,
        configuredInServer: true,
        status: 'indisponivel',
        latencyMs: null,
        message: `Servidor próprio inacessível: ${err.message}. Nenhuma execução simulada foi iniciada.`,
        checkedAt: new Date().toISOString(),
      });
    });
  });
}

/**
 * Ponte WebSocket oficial para AssemblyAI Streaming v3 (STT 3.7 Realtime)
 */
export function handleAssemblyAiWsBridge(
  clientWs: WebSocket,
  params: { autoDetect: boolean; language: string }
): void {
  const apiKey = getConfiguredSecret('ASSEMBLYAI_API_KEY');
  if (!apiKey) {
    clientWs.send(
      JSON.stringify({
        type: 'error',
        code: 'SERVER_API_KEY_MISSING',
        providerStatus: 'nao_configurado',
        message:
          'ASSEMBLYAI_API_KEY não configurada no servidor. Nenhuma troca automática de fornecedor foi realizada.',
      })
    );
    clientWs.close();
    return;
  }

  const upstreamUrl = new URL('wss://streaming.assemblyai.com/v3/ws');
  upstreamUrl.searchParams.set('sample_rate', '16000');
  upstreamUrl.searchParams.set('encoding', 'pcm_s16le');
  upstreamUrl.searchParams.set('speech_model', 'assemblyai-stt-3-7-realtime');
  upstreamUrl.searchParams.set('format_turns', 'true');
  if (!params.autoDetect) {
    upstreamUrl.searchParams.set('language_detection', 'false');
  } else {
    upstreamUrl.searchParams.set('language_detection', 'true');
  }

  const upstreamWs = new WebSocket(upstreamUrl.toString(), {
    headers: {
      Authorization: apiKey,
    },
  });

  let isClosing = false;
  let paused = false;
  let sessionReady = false;
  let pcmBatchBuffers: Buffer[] = [];
  let pcmBatchBytes = 0;
  const MIN_FRAME_BYTES = 3200; // 100 ms em 16kHz PCM 16-bit mono (dentro da janela 50ms-1000ms)
  const emittedFormattedTurnOrders = new Set<number>();

  const flushAudioBatch = () => {
    if (
      paused ||
      isClosing ||
      !sessionReady ||
      pcmBatchBytes === 0 ||
      upstreamWs.readyState !== WebSocket.OPEN
    ) {
      return;
    }
    const frame = Buffer.concat(pcmBatchBuffers);
    pcmBatchBuffers = [];
    pcmBatchBytes = 0;
    upstreamWs.send(frame);
  };

  const batchTimer = setInterval(flushAudioBatch, 100);

  upstreamWs.on('unexpected-response', (_req, res) => {
    const mapped = mapAssemblyAiStatusCode(res.statusCode, `HTTP ${res.statusCode}`);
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
  });

  upstreamWs.on('message', (raw) => {
    if (clientWs.readyState !== WebSocket.OPEN) return;
    try {
      const msg = JSON.parse(raw.toString()) as {
        type?: string;
        turn_order?: number;
        end_of_turn?: boolean;
        turn_is_formatted?: boolean;
        transcript?: string;
        words?: Array<{ start?: number; end?: number; text?: string }>;
        error?: string;
      };

      if (msg.type === 'Begin') {
        sessionReady = true;
        clientWs.send(
          JSON.stringify({
            type: 'ready',
            model: 'assemblyai-stt-3-7-realtime',
          })
        );
        return;
      }

      if (msg.type === 'Turn') {
        const text = (msg.transcript || '').trim();
        if (!text) return;

        const words = Array.isArray(msg.words) ? msg.words : [];
        const firstStart = words.length > 0 && typeof words[0]?.start === 'number'
          ? words[0].start
          : undefined;
        const lastEnd =
          words.length > 0 && typeof words[words.length - 1]?.end === 'number'
            ? words[words.length - 1].end
            : undefined;

        const turnOrder = typeof msg.turn_order === 'number' ? msg.turn_order : -1;
        const isFinalTurn =
          msg.end_of_turn === true &&
          (msg.turn_is_formatted === true || msg.turn_is_formatted === undefined);

        if (isFinalTurn) {
          if (turnOrder >= 0 && emittedFormattedTurnOrders.has(turnOrder)) {
            return;
          }
          if (turnOrder >= 0) {
            emittedFormattedTurnOrders.add(turnOrder);
          }
          clientWs.send(
            JSON.stringify({
              type: 'segment',
              id: turnOrder >= 0 ? `aai_turn_${turnOrder}` : undefined,
              status: 'final',
              text,
              ...(typeof firstStart === 'number' ? { startMs: firstStart } : {}),
              ...(typeof lastEnd === 'number' ? { endMs: lastEnd } : {}),
            })
          );
          return;
        }

        // Parcial (ou fim de turno ainda não formatado aguardando turn_is_formatted=true)
        clientWs.send(
          JSON.stringify({
            type: 'segment',
            status: 'partial',
            text,
            ...(typeof firstStart === 'number' ? { startMs: firstStart } : {}),
          })
        );
        return;
      }

      if (msg.type === 'Termination') {
        if (isClosing && clientWs.readyState === WebSocket.OPEN) {
          clientWs.send(JSON.stringify({ type: 'stopped' }));
          clientWs.close();
        }
        return;
      }

      if (msg.error) {
        const mapped = mapAssemblyAiStatusCode(undefined, msg.error);
        clientWs.send(
          JSON.stringify({
            type: 'error',
            code: mapped.code,
            providerStatus: mapped.providerStatus,
            message: mapped.message,
          })
        );
      }
    } catch {
      // ignora payload inválido
    }
  });

  upstreamWs.on('error', (err) => {
    const mapped = mapAssemblyAiStatusCode(undefined, err.message);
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
  });

  upstreamWs.on('close', () => {
    clearInterval(batchTimer);
    if (!isClosing && clientWs.readyState === WebSocket.OPEN) {
      clientWs.close();
    }
  });

  clientWs.on('message', (rawData) => {
    if (isClosing) return;
    try {
      const payload = JSON.parse(rawData.toString()) as {
        type?: string;
        audio?: string;
      };

      if (payload.type === 'audio' && typeof payload.audio === 'string' && !paused) {
        const buf = Buffer.from(payload.audio, 'base64');
        if (buf.length > 0) {
          pcmBatchBuffers.push(buf);
          pcmBatchBytes += buf.length;
          if (pcmBatchBytes >= MIN_FRAME_BYTES) {
            flushAudioBatch();
          }
        }
      } else if (payload.type === 'pause') {
        flushAudioBatch();
        paused = true;
      } else if (payload.type === 'resume') {
        paused = false;
      } else if (payload.type === 'stop') {
        isClosing = true;
        flushAudioBatch();
        clearInterval(batchTimer);

        if (upstreamWs.readyState === WebSocket.OPEN) {
          try {
            upstreamWs.send(JSON.stringify({ type: 'Terminate' }));
          } catch {
            // ignora
          }
        }

        setTimeout(() => {
          try {
            if (clientWs.readyState === WebSocket.OPEN) {
              clientWs.send(JSON.stringify({ type: 'stopped' }));
              clientWs.close();
            }
          } catch {
            // ignora
          }
          try {
            upstreamWs.close();
          } catch {
            // ignora
          }
        }, 2000);
      }
    } catch {
      // ignora
    }
  });

  clientWs.on('close', () => {
    isClosing = true;
    clearInterval(batchTimer);
    try {
      if (upstreamWs.readyState === WebSocket.OPEN) {
        upstreamWs.send(JSON.stringify({ type: 'Terminate' }));
      }
      upstreamWs.close();
    } catch {
      // ignora
    }
  });
}

/**
 * Ponte WebSocket para Groq Whisper Large V3 / Turbo em modo por segmentos (~5-10s), não streaming nativo.
 */
export function handleGroqSegmentedWsBridge(
  clientWs: WebSocket,
  params: {
    providerId: 'groq_whisper_v3' | 'groq_whisper_v3_turbo';
    autoDetect: boolean;
    language: string;
    windowMs?: number;
  }
): void {
  const apiKey = getConfiguredSecret('GROQ_API_KEY');
  if (!apiKey) {
    clientWs.send(
      JSON.stringify({
        type: 'error',
        code: 'SERVER_API_KEY_MISSING',
        providerStatus: 'nao_configurado',
        message:
          'GROQ_API_KEY não configurada no servidor. Nenhuma troca automática de fornecedor foi realizada.',
      })
    );
    clientWs.close();
    return;
  }

  const modelId: GroqWhisperModelId =
    params.providerId === 'groq_whisper_v3_turbo'
      ? 'whisper-large-v3-turbo'
      : 'whisper-large-v3';

  let paused = false;
  let isClosing = false;

  const worker = new GroqSegmentedTranscriber(
    {
      apiKey,
      modelId,
      autoDetectLanguage: params.autoDetect,
      language: params.language,
      windowMs: params.windowMs ?? 7500,
      overlapMs: 1500,
    },
    {
      onSegment: (seg) => {
        if (clientWs.readyState !== WebSocket.OPEN) return;
        clientWs.send(
          JSON.stringify({
            type: 'segment',
            id: seg.id,
            status: seg.status,
            text: seg.text,
            startMs: seg.startMs,
            endMs: seg.endMs,
            mode: 'segmented_5_10s',
            overlapTrimmedWords: seg.overlapTrimmedWords,
          })
        );
      },
      onError: (err) => {
        if (clientWs.readyState !== WebSocket.OPEN) return;
        clientWs.send(
          JSON.stringify({
            type: 'error',
            code: err.code,
            providerStatus: err.providerStatus,
            message: err.message,
          })
        );
      },
    }
  );

  clientWs.send(
    JSON.stringify({
      type: 'ready',
      model: modelId,
      mode: 'segmented_5_10s',
    })
  );

  clientWs.on('message', (rawData) => {
    if (isClosing) return;
    try {
      const payload = JSON.parse(rawData.toString()) as {
        type?: string;
        audio?: string;
      };

      if (payload.type === 'audio' && typeof payload.audio === 'string' && !paused) {
        worker.pushPcmChunk(Buffer.from(payload.audio, 'base64'));
      } else if (payload.type === 'pause') {
        paused = true;
        void worker.flushPending();
      } else if (payload.type === 'resume') {
        paused = false;
      } else if (payload.type === 'stop') {
        isClosing = true;
        void worker.stop().finally(() => {
          if (clientWs.readyState === WebSocket.OPEN) {
            clientWs.send(JSON.stringify({ type: 'stopped' }));
            clientWs.close();
          }
        });
      }
    } catch {
      // ignora
    }
  });

  clientWs.on('close', () => {
    isClosing = true;
    void worker.stop();
  });
}

/**
 * Ponte WebSocket autenticada para servidores próprios (NVIDIA Nemotron 3.5 ASR / Faster-Whisper RealtimeSTT).
 * Nunca simula execução local quando indisponível ou sem credenciais.
 */
export function handleSelfHostedAsrWsBridge(
  clientWs: WebSocket,
  params: {
    providerId: 'nvidia_nemotron_asr' | 'faster_whisper_realtimestt';
    autoDetect: boolean;
    language: string;
  }
): void {
  const urlVar =
    params.providerId === 'nvidia_nemotron_asr' ? 'NEMOTRON_ASR_URL' : 'REALTIMESTT_URL';
  const tokenVar =
    params.providerId === 'nvidia_nemotron_asr'
      ? 'NEMOTRON_ASR_TOKEN'
      : 'REALTIMESTT_TOKEN';

  const rawUrl = getConfiguredSecret(urlVar);
  const rawToken = getConfiguredSecret(tokenVar);

  if (!rawUrl || !rawToken) {
    clientWs.send(
      JSON.stringify({
        type: 'error',
        code: 'SELF_HOSTED_NOT_CONFIGURED',
        providerStatus: 'nao_configurado',
        message: `${urlVar} e ${tokenVar} não configurados no servidor. Nenhuma simulação é executada no AI Studio.`,
      })
    );
    clientWs.close();
    return;
  }

  const validated = validateSelfHostedEndpointUrl(rawUrl);
  if (!validated.ok) {
    clientWs.send(
      JSON.stringify({
        type: 'error',
        code: 'SELF_HOSTED_INVALID_URL',
        providerStatus: 'indisponivel',
        message: validated.reason,
      })
    );
    clientWs.close();
    return;
  }

  const upstreamUrl = new URL(validated.wsUrl);
  upstreamUrl.searchParams.set('language', params.language || 'pt-BR');
  upstreamUrl.searchParams.set('auto_detect', String(params.autoDetect));

  const upstreamWs = new WebSocket(upstreamUrl.toString(), {
    headers: {
      Authorization: `Bearer ${rawToken}`,
      'X-Meeting-Provider': params.providerId,
    },
  });

  let isClosing = false;
  let paused = false;

  upstreamWs.on('open', () => {
    if (clientWs.readyState === WebSocket.OPEN) {
      clientWs.send(
        JSON.stringify({
          type: 'ready',
          model:
            params.providerId === 'nvidia_nemotron_asr'
              ? 'nemotron-3.5-asr-streaming-0.6b'
              : 'faster-whisper / RealtimeSTT',
        })
      );
    }
  });

  upstreamWs.on('unexpected-response', (_req, res) => {
    if (clientWs.readyState === WebSocket.OPEN) {
      clientWs.send(
        JSON.stringify({
          type: 'error',
          code: 'SELF_HOSTED_HTTP_ERROR',
          providerStatus: 'indisponivel',
          message:
            res.statusCode === 401 || res.statusCode === 403
              ? `Servidor próprio recusou autenticação (HTTP ${res.statusCode}).`
              : `Servidor próprio retornou HTTP ${res.statusCode ?? 'desconhecido'}.`,
        })
      );
      clientWs.close();
    }
  });

  upstreamWs.on('message', (raw) => {
    if (clientWs.readyState !== WebSocket.OPEN) return;
    try {
      const payload = JSON.parse(raw.toString()) as {
        type?: string;
        status?: 'partial' | 'final';
        text?: string;
        transcript?: string;
        is_final?: boolean;
        startMs?: number;
        endMs?: number;
        start_ms?: number;
        end_ms?: number;
        speakerId?: string;
        error?: string;
      };

      if (payload.error) {
        clientWs.send(
          JSON.stringify({
            type: 'error',
            code: 'SELF_HOSTED_RUNTIME_ERROR',
            providerStatus: 'indisponivel',
            message: payload.error,
          })
        );
        return;
      }

      if (payload.type === 'stopped') {
        clientWs.send(JSON.stringify({ type: 'stopped' }));
        return;
      }

      const text = (payload.text ?? payload.transcript ?? '').trim();
      if (!text) return;

      const status: 'partial' | 'final' =
        payload.status === 'final' || payload.is_final === true ? 'final' : 'partial';
      const startMs = payload.startMs ?? payload.start_ms;
      const endMs = payload.endMs ?? payload.end_ms;

      clientWs.send(
        JSON.stringify({
          type: 'segment',
          status,
          text,
          ...(typeof startMs === 'number' ? { startMs } : {}),
          ...(typeof endMs === 'number' ? { endMs } : {}),
          ...(payload.speakerId ? { speakerId: payload.speakerId } : {}),
        })
      );
    } catch {
      // ignora payload inesperado
    }
  });

  upstreamWs.on('error', (err) => {
    if (clientWs.readyState === WebSocket.OPEN) {
      clientWs.send(
        JSON.stringify({
          type: 'error',
          code: 'SELF_HOSTED_UNREACHABLE',
          providerStatus: 'indisponivel',
          message: `Falha ao conectar ao servidor próprio (${err.message}). Nenhuma execução simulada foi iniciada.`,
        })
      );
    }
  });

  upstreamWs.on('close', () => {
    if (!isClosing && clientWs.readyState === WebSocket.OPEN) {
      clientWs.close();
    }
  });

  clientWs.on('message', (rawData) => {
    if (isClosing) return;
    try {
      const payload = JSON.parse(rawData.toString()) as {
        type?: string;
        audio?: string;
      };

      if (
        payload.type === 'audio' &&
        typeof payload.audio === 'string' &&
        !paused &&
        upstreamWs.readyState === WebSocket.OPEN
      ) {
        upstreamWs.send(
          JSON.stringify({
            type: 'audio',
            pcm16kBase64: payload.audio,
          })
        );
      } else if (payload.type === 'pause') {
        paused = true;
        if (upstreamWs.readyState === WebSocket.OPEN) {
          upstreamWs.send(JSON.stringify({ type: 'pause' }));
        }
      } else if (payload.type === 'resume') {
        paused = false;
        if (upstreamWs.readyState === WebSocket.OPEN) {
          upstreamWs.send(JSON.stringify({ type: 'resume' }));
        }
      } else if (payload.type === 'stop') {
        isClosing = true;
        if (upstreamWs.readyState === WebSocket.OPEN) {
          upstreamWs.send(JSON.stringify({ type: 'stop' }));
        }
        setTimeout(() => {
          if (clientWs.readyState === WebSocket.OPEN) {
            clientWs.send(JSON.stringify({ type: 'stopped' }));
            clientWs.close();
          }
          try {
            upstreamWs.close();
          } catch {
            // ignora
          }
        }, 1800);
      }
    } catch {
      // ignora
    }
  });

  clientWs.on('close', () => {
    isClosing = true;
    try {
      upstreamWs.close();
    } catch {
      // ignora
    }
  });
}
