import type {
  NormalizedTranscriptionSegment,
  TranscriptionProviderId,
} from '../../models';
import { MixedAudioCaptureSession } from './audioCapture';
import type {
  ITranscriptionProvider,
  TranscriptionErrorCallback,
  TranscriptionGapNotice,
  TranscriptionResultCallback,
  TranscriptionStartOptions,
  TranscriptionStateCallback,
} from './types';

const MAX_RECONNECT_ATTEMPTS = 3;

export class ServerWsTranscriptionProvider implements ITranscriptionProvider {
  public readonly id: TranscriptionProviderId;
  public readonly modelId: string;
  private readonly wsEndpointPath: string;
  private readonly stopFlushTimeoutMs: number;

  private ws: WebSocket | null = null;
  private capture: MixedAudioCaptureSession | null = null;
  private options: TranscriptionStartOptions | null = null;

  private paused = false;
  private stopped = false;
  private stopRequested = false;
  private fatalErrorReceived = false;
  private reconnectAttempts = 0;
  private reconnectTimer: number | null = null;
  private activeGap: TranscriptionGapNotice | null = null;

  private sessionStartEpochMs = 0;
  private lastFinalText = '';

  private resultListeners = new Set<TranscriptionResultCallback>();
  private errorListeners = new Set<TranscriptionErrorCallback>();
  private stateListeners = new Set<TranscriptionStateCallback>();
  private audioLevelListeners = new Set<(rmsLevel: number) => void>();
  private gapListeners = new Set<(gap: TranscriptionGapNotice) => void>();

  constructor(config: {
    id: TranscriptionProviderId;
    modelId: string;
    wsEndpointPath: string;
    stopFlushTimeoutMs?: number;
  }) {
    this.id = config.id;
    this.modelId = config.modelId;
    this.wsEndpointPath = config.wsEndpointPath;
    this.stopFlushTimeoutMs = config.stopFlushTimeoutMs ?? 3500;
  }

  public onResult(callback: TranscriptionResultCallback): () => void {
    this.resultListeners.add(callback);
    return () => this.resultListeners.delete(callback);
  }

  public onError(callback: TranscriptionErrorCallback): () => void {
    this.errorListeners.add(callback);
    return () => this.errorListeners.delete(callback);
  }

  public onStateChange(callback: TranscriptionStateCallback): () => void {
    this.stateListeners.add(callback);
    return () => this.stateListeners.delete(callback);
  }

  public onAudioLevel(callback: (rmsLevel: number) => void): () => void {
    this.audioLevelListeners.add(callback);
    return () => this.audioLevelListeners.delete(callback);
  }

  public onGap(callback: (gap: TranscriptionGapNotice) => void): () => void {
    this.gapListeners.add(callback);
    return () => this.gapListeners.delete(callback);
  }

  private emitResult(segment: NormalizedTranscriptionSegment): void {
    this.resultListeners.forEach((cb) => cb(segment));
  }

  private emitError(
    code: string,
    message: string,
    status: 'nao_configurado' | 'indisponivel' | 'cota_esgotada'
  ): void {
    this.errorListeners.forEach((cb) => cb({ code, message, status }));
  }

  private emitState(
    state:
      | 'conectando'
      | 'pronto'
      | 'pausado'
      | 'reconectando'
      | 'finalizando'
      | 'encerrado'
  ): void {
    this.stateListeners.forEach((cb) => cb(state));
  }

  private emitAudioLevel(level: number): void {
    this.audioLevelListeners.forEach((cb) => cb(level));
  }

  private emitGap(gap: TranscriptionGapNotice): void {
    this.gapListeners.forEach((cb) => cb(gap));
  }

  private getCurrentElapsedSeconds(): number {
    if (this.options?.getElapsedSeconds) {
      return this.options.getElapsedSeconds();
    }
    if (this.sessionStartEpochMs > 0) {
      return Math.max(0, Math.floor((Date.now() - this.sessionStartEpochMs) / 1000));
    }
    return 0;
  }

  private openSocket(options: TranscriptionStartOptions): Promise<void> {
    const wsProtocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const query = new URLSearchParams({
      meetingId: options.meetingId,
      language: options.language,
      autoDetect: String(options.autoDetectLanguage),
      provider: this.id,
    });
    const wsUrl = `${wsProtocol}//${window.location.host}${this.wsEndpointPath}?${query.toString()}`;

    return new Promise<void>((resolve, reject) => {
      const socket = new WebSocket(wsUrl);
      this.ws = socket;
      let settled = false;

      socket.onmessage = (event) => {
        try {
          const payload = JSON.parse(String(event.data)) as {
            type?: string;
            text?: string;
            status?: 'partial' | 'final';
            id?: string;
            startMs?: number;
            endMs?: number;
            speakerId?: string;
            code?: string;
            message?: string;
            providerStatus?: 'nao_configurado' | 'indisponivel' | 'cota_esgotada';
          };

          if (payload.type === 'ready') {
            this.reconnectAttempts = 0;
            if (this.activeGap && !this.activeGap.resolved) {
              const resolvedGap: TranscriptionGapNotice = {
                ...this.activeGap,
                endedAtSeconds: this.getCurrentElapsedSeconds(),
                resolved: true,
              };
              this.activeGap = null;
              this.emitGap(resolvedGap);
            }
            if (!settled) {
              settled = true;
              this.emitState(this.paused ? 'pausado' : 'pronto');
              resolve();
            }
            return;
          }

          if (payload.type === 'stopped') {
            return;
          }

          if (payload.type === 'segment' && typeof payload.text === 'string') {
            const cleanText = payload.text.trim();
            if (!cleanText) return;

            if (payload.status === 'partial') {
              this.emitResult({
                id: payload.id || `partial_${Date.now()}`,
                meetingId: options.meetingId,
                text: cleanText,
                status: 'partial',
                provider: this.id,
                ...(typeof payload.startMs === 'number'
                  ? { startMs: payload.startMs }
                  : {}),
                ...(payload.speakerId ? { speakerId: payload.speakerId } : {}),
              });
              return;
            }

            if (cleanText === this.lastFinalText) {
              return;
            }
            this.lastFinalText = cleanText;

            this.emitResult({
              id:
                payload.id ||
                `seg_${this.id}_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
              meetingId: options.meetingId,
              text: cleanText,
              status: 'final',
              provider: this.id,
              ...(typeof payload.startMs === 'number'
                ? { startMs: payload.startMs }
                : {}),
              ...(typeof payload.endMs === 'number'
                ? { endMs: payload.endMs }
                : {}),
              ...(payload.speakerId ? { speakerId: payload.speakerId } : {}),
            });
            return;
          }

          if (payload.type === 'error') {
            const mappedStatus = payload.providerStatus ?? 'indisponivel';
            const message =
              payload.message || `Erro no provedor ${this.id}.`;

            if (
              mappedStatus === 'nao_configurado' ||
              mappedStatus === 'cota_esgotada'
            ) {
              this.fatalErrorReceived = true;
            }

            this.emitError(
              payload.code || `${this.id.toUpperCase()}_ERROR`,
              message,
              mappedStatus
            );
            if (!settled) {
              settled = true;
              reject(new Error(message));
            }
          }
        } catch {
          // ignora JSON inválido
        }
      };

      socket.onerror = () => {
        if (!settled) {
          settled = true;
          reject(
            new Error(
              'Falha de conexão WebSocket com o servidor de transcrição.'
            )
          );
        }
      };

      socket.onclose = () => {
        if (!settled) {
          settled = true;
          reject(
            new Error(
              'A conexão de transcrição foi encerrada antes de concluir o handshake.'
            )
          );
          return;
        }
        if (!this.stopped && !this.stopRequested && !this.fatalErrorReceived) {
          this.handleUnexpectedDisconnect();
        }
      };
    });
  }

  private handleUnexpectedDisconnect(): void {
    if (this.stopped || this.stopRequested || this.fatalErrorReceived || !this.options) {
      return;
    }

    if (!this.activeGap) {
      const gap: TranscriptionGapNotice = {
        id: `gap_${Date.now()}`,
        startedAtSeconds: this.getCurrentElapsedSeconds(),
        endedAtSeconds: null,
        reason: 'Conexão WebSocket perdida durante a sessão.',
        resolved: false,
      };
      this.activeGap = gap;
      this.emitGap(gap);
    }

    if (this.reconnectAttempts >= MAX_RECONNECT_ATTEMPTS) {
      this.emitError(
        'WS_RECONNECT_EXHAUSTED',
        'Conexão perdida e tentativas esgotadas. Segmentos finais anteriores foram preservados; troque de provedor apenas em nova sessão com autorização.',
        'indisponivel'
      );
      return;
    }

    this.reconnectAttempts += 1;
    const delayMs = 1000 * Math.pow(2, this.reconnectAttempts - 1);
    this.emitState('reconectando');

    if (this.reconnectTimer !== null) {
      window.clearTimeout(this.reconnectTimer);
    }

    this.reconnectTimer = window.setTimeout(() => {
      this.reconnectTimer = null;
      if (this.stopped || this.stopRequested || !this.options) return;
      void this.openSocket(this.options).catch(() => {
        this.handleUnexpectedDisconnect();
      });
    }, delayMs);
  }

  public async start(options: TranscriptionStartOptions): Promise<void> {
    this.options = options;
    this.stopped = false;
    this.stopRequested = false;
    this.paused = false;
    this.fatalErrorReceived = false;
    this.reconnectAttempts = 0;
    this.activeGap = null;
    this.lastFinalText = '';
    this.sessionStartEpochMs = Date.now();

    this.emitState('conectando');

    const capture = new MixedAudioCaptureSession();
    this.capture = capture;

    try {
      await capture.start(options.audioSource, {
        onPcm16kChunk: (base64Pcm) => this.sendAudio(base64Pcm),
        onAudioLevel: (rms) => this.emitAudioLevel(rms),
        onTrackEnded: (sourceLabel) => {
          const gap: TranscriptionGapNotice = {
            id: `gap_track_${Date.now()}`,
            startedAtSeconds: this.getCurrentElapsedSeconds(),
            endedAtSeconds: this.getCurrentElapsedSeconds(),
            reason: `Faixa de áudio interrompida (${sourceLabel}).`,
            resolved: false,
          };
          this.emitGap(gap);
          this.emitError(
            'AUDIO_TRACK_ENDED',
            `A captura de ${sourceLabel} foi encerrada no navegador.`,
            'indisponivel'
          );
        },
      });
    } catch (err) {
      await capture.dispose();
      this.capture = null;
      const msg =
        err instanceof Error ? err.message : 'Erro ao iniciar captura de áudio.';
      this.emitError('CAPTURE_START_FAILED', msg, 'indisponivel');
      throw err;
    }

    try {
      await this.openSocket(options);
    } catch (err) {
      await this.capture?.dispose();
      this.capture = null;
      const msg =
        err instanceof Error
          ? err.message
          : 'Erro ao conectar ao servidor de transcrição.';
      if (!this.fatalErrorReceived) {
        this.emitError('WS_HANDSHAKE_FAILED', msg, 'indisponivel');
      }
      throw err;
    }
  }

  public async reconnect(): Promise<void> {
    if (!this.options || this.stopped) return;
    if (this.reconnectTimer !== null) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.fatalErrorReceived = false;
    this.reconnectAttempts = 0;
    this.emitState('reconectando');
    await this.openSocket(this.options);
  }

  public sendAudio(pcm16kBase64: string): void {
    if (this.stopped || this.stopRequested || this.paused) return;
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    this.ws.send(JSON.stringify({ type: 'audio', audio: pcm16kBase64 }));
  }

  public pause(): void {
    this.paused = true;
    this.capture?.setPaused(true);
    this.emitAudioLevel(0);
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: 'pause' }));
    }
    this.emitState('pausado');
  }

  public resume(): void {
    if (this.stopped || this.stopRequested) return;
    this.paused = false;
    this.capture?.setPaused(false);
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: 'resume' }));
      this.emitState('pronto');
    } else if (this.options) {
      void this.reconnect().catch(() => undefined);
    }
  }

  public async stop(): Promise<void> {
    if (this.stopped) return;
    this.stopRequested = true;
    this.paused = true;
    this.emitAudioLevel(0);
    this.emitState('finalizando');

    if (this.reconnectTimer !== null) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }

    if (this.capture) {
      await this.capture.dispose();
      this.capture = null;
    }

    const socket = this.ws;
    if (socket && socket.readyState === WebSocket.OPEN) {
      await new Promise<void>((resolve) => {
        const timeout = window.setTimeout(() => {
          resolve();
        }, this.stopFlushTimeoutMs);

        const prevOnMessage = socket.onmessage;
        socket.onmessage = (event) => {
          prevOnMessage?.call(socket, event);
          try {
            const parsed = JSON.parse(String(event.data)) as { type?: string };
            if (parsed.type === 'stopped') {
              window.clearTimeout(timeout);
              resolve();
            }
          } catch {
            // ignora
          }
        };

        const prevOnClose = socket.onclose;
        socket.onclose = (ev) => {
          window.clearTimeout(timeout);
          prevOnClose?.call(socket, ev);
          resolve();
        };

        socket.send(JSON.stringify({ type: 'stop' }));
      });
    }

    this.stopped = true;
    if (this.ws) {
      if (
        this.ws.readyState === WebSocket.OPEN ||
        this.ws.readyState === WebSocket.CONNECTING
      ) {
        this.ws.close();
      }
      this.ws = null;
    }

    this.emitState('encerrado');
  }
}

export class AssemblyAiRealtimeProvider extends ServerWsTranscriptionProvider {
  constructor() {
    super({
      id: 'assemblyai_stt_3_7',
      modelId: 'assemblyai-stt-3-7-realtime',
      wsEndpointPath: '/ws/transcription/assemblyai',
      stopFlushTimeoutMs: 3200,
    });
  }
}

export class GroqSegmentedTranscriptionProvider extends ServerWsTranscriptionProvider {
  constructor(providerId: 'groq_whisper_v3' | 'groq_whisper_v3_turbo') {
    super({
      id: providerId,
      modelId:
        providerId === 'groq_whisper_v3_turbo'
          ? 'whisper-large-v3-turbo'
          : 'whisper-large-v3',
      wsEndpointPath: '/ws/transcription/groq',
      stopFlushTimeoutMs: 8500, // aguarda envio final do segmento WAV pendente
    });
  }
}

export class SelfHostedAsrTranscriptionProvider extends ServerWsTranscriptionProvider {
  constructor(
    providerId: 'nvidia_nemotron_asr' | 'faster_whisper_realtimestt'
  ) {
    super({
      id: providerId,
      modelId:
        providerId === 'nvidia_nemotron_asr'
          ? 'nemotron-3.5-asr-streaming-0.6b'
          : 'faster-whisper / RealtimeSTT',
      wsEndpointPath: '/ws/transcription/self-hosted',
      stopFlushTimeoutMs: 3000,
    });
  }
}
