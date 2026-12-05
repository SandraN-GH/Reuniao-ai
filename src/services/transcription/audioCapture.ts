export type AudioCaptureSource = 'microphone' | 'tab_audio' | 'both';

export interface AudioCaptureCallbacks {
  onPcm16kChunk: (base64Pcm: string) => void;
  onAudioLevel: (rmsLevel: number) => void;
  onTrackEnded: (sourceLabel: string) => void;
}

const WORKLET_PROCESSOR_CODE = `
class MeetingPcmCaptureProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.bufferSize = 2048;
    this.buffer = new Float32Array(this.bufferSize);
    this.offset = 0;
  }

  process(inputs) {
    const input = inputs[0];
    if (!input || !input[0]) {
      return true;
    }
    const channel = input[0];
    let sumSq = 0;
    for (let i = 0; i < channel.length; i += 1) {
      const sample = channel[i];
      sumSq += sample * sample;
      this.buffer[this.offset] = sample;
      this.offset += 1;
      if (this.offset >= this.bufferSize) {
        const copy = this.buffer.slice(0);
        this.port.postMessage({ samples: copy, rms: Math.sqrt(sumSq / channel.length) }, [copy.buffer]);
        this.offset = 0;
        sumSq = 0;
      }
    }
    if (channel.length > 0 && this.offset > 0) {
      this.port.postMessage({ rmsOnly: Math.sqrt(sumSq / channel.length) });
    }
    return true;
  }
}
registerProcessor('meeting-pcm-capture-processor', MeetingPcmCaptureProcessor);
`;

function resampleLinear(
  input: Float32Array,
  fromSampleRate: number,
  toSampleRate: number
): Float32Array {
  if (fromSampleRate === toSampleRate || input.length === 0) {
    return input;
  }
  const ratio = fromSampleRate / toSampleRate;
  const newLength = Math.max(1, Math.round(input.length / ratio));
  const output = new Float32Array(newLength);
  for (let i = 0; i < newLength; i += 1) {
    const srcIndex = i * ratio;
    const low = Math.floor(srcIndex);
    const high = Math.min(low + 1, input.length - 1);
    const weight = srcIndex - low;
    output[i] = input[low] * (1 - weight) + input[high] * weight;
  }
  return output;
}

function float32ToInt16Base64(float32: Float32Array): string {
  const buffer = new ArrayBuffer(float32.length * 2);
  const view = new DataView(buffer);
  for (let i = 0; i < float32.length; i += 1) {
    const clamped = Math.max(-1, Math.min(1, float32[i]));
    view.setInt16(
      i * 2,
      clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff,
      true
    );
  }
  const bytes = new Uint8Array(buffer);
  let binary = '';
  for (let i = 0; i < bytes.byteLength; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

function computeRms(samples: Float32Array): number {
  if (samples.length === 0) return 0;
  let sum = 0;
  for (let i = 0; i < samples.length; i += 1) {
    sum += samples[i] * samples[i];
  }
  return Math.min(1, Math.sqrt(sum / samples.length) * 2.5);
}

function mapMediaPermissionError(err: unknown, context: string): Error {
  if (err instanceof DOMException) {
    if (err.name === 'NotAllowedError' || err.name === 'PermissionDeniedError') {
      return new Error(
        `Permissão negada para ${context}. Autorize o acesso nas permissões do navegador e tente novamente.`
      );
    }
    if (err.name === 'NotFoundError' || err.name === 'DevicesNotFoundError') {
      return new Error(
        `Nenhum dispositivo de áudio encontrado para ${context}.`
      );
    }
    if (err.name === 'NotReadableError' || err.name === 'TrackStartError') {
      return new Error(
        `O dispositivo de áudio (${context}) está em uso por outro aplicativo.`
      );
    }
  }
  return new Error(
    err instanceof Error
      ? `Falha ao capturar ${context}: ${err.message}`
      : `Falha ao capturar ${context}.`
  );
}

export class MixedAudioCaptureSession {
  private audioCtx: AudioContext | null = null;
  private micStream: MediaStream | null = null;
  private displayStream: MediaStream | null = null;
  private workletNode: AudioWorkletNode | null = null;
  private scriptProcessor: ScriptProcessorNode | null = null;
  private silentGain: GainNode | null = null;
  private paused = false;
  private disposed = false;

  public async start(
    source: AudioCaptureSource,
    callbacks: AudioCaptureCallbacks
  ): Promise<void> {
    if (
      typeof navigator === 'undefined' ||
      !navigator.mediaDevices
    ) {
      throw new Error(
        'API de captura de mídia indisponível neste navegador ou contexto inseguro (use HTTPS).'
      );
    }

    if ((source === 'microphone' || source === 'both') && !navigator.mediaDevices.getUserMedia) {
      throw new Error('Captura de microfone (getUserMedia) não suportada neste navegador.');
    }

    if ((source === 'tab_audio' || source === 'both') && !navigator.mediaDevices.getDisplayMedia) {
      throw new Error(
        'Compartilhamento de aba com áudio (getDisplayMedia) não suportado neste navegador.'
      );
    }

    try {
      if (source === 'microphone' || source === 'both') {
        try {
          this.micStream = await navigator.mediaDevices.getUserMedia({
            audio: {
              channelCount: 1,
              echoCancellation: true,
              noiseSuppression: true,
              autoGainControl: true,
            },
          });
        } catch (err) {
          throw mapMediaPermissionError(err, 'microfone');
        }

        if (this.micStream.getAudioTracks().length === 0) {
          throw new Error('Nenhuma faixa de áudio disponível no microfone selecionado.');
        }

        this.micStream.getAudioTracks().forEach((track) => {
          track.onended = () => {
            if (!this.disposed) {
              callbacks.onTrackEnded('Microfone');
            }
          };
        });
      }

      if (source === 'tab_audio' || source === 'both') {
        let rawDisplay: MediaStream;
        try {
          rawDisplay = await navigator.mediaDevices.getDisplayMedia({
            video: true,
            audio: {
              echoCancellation: true,
              noiseSuppression: true,
              autoGainControl: true,
            },
          });
        } catch (err) {
          throw mapMediaPermissionError(err, 'aba compartilhada');
        }

        // Nunca envia imagens da tela: interrompe e descarta faixas de vídeo imediatamente
        rawDisplay.getVideoTracks().forEach((videoTrack) => {
          videoTrack.stop();
          rawDisplay.removeTrack(videoTrack);
        });

        const audioTracks = rawDisplay.getAudioTracks();
        if (audioTracks.length === 0) {
          rawDisplay.getTracks().forEach((t) => t.stop());
          throw new Error(
            'Nenhuma faixa de áudio foi detectada na aba compartilhada. Marque a opção "Compartilhar áudio da guia" ao selecionar a aba.'
          );
        }

        this.displayStream = rawDisplay;
        audioTracks.forEach((track) => {
          track.onended = () => {
            if (!this.disposed) {
              callbacks.onTrackEnded('Aba compartilhada');
            }
          };
        });
      }

      const audioCtx = new AudioContext({ sampleRate: 16000 });
      this.audioCtx = audioCtx;
      if (audioCtx.state === 'suspended') {
        await audioCtx.resume();
      }

      // Mixer mono sem retorno para alto-falantes (evita eco acústico e duplicação)
      const compressor = audioCtx.createDynamicsCompressor();
      compressor.threshold.value = -18;
      compressor.knee.value = 18;
      compressor.ratio.value = 4;
      compressor.attack.value = 0.005;
      compressor.release.value = 0.12;

      const silentGain = audioCtx.createGain();
      silentGain.gain.value = 0;
      this.silentGain = silentGain;

      const hasBoth = Boolean(this.micStream && this.displayStream);
      const sourceGainValue = hasBoth ? 0.8 : 1.0;

      if (this.micStream) {
        const micSource = audioCtx.createMediaStreamSource(this.micStream);
        const micGain = audioCtx.createGain();
        micGain.gain.value = sourceGainValue;
        micSource.connect(micGain);
        micGain.connect(compressor);
      }

      if (this.displayStream) {
        const tabSource = audioCtx.createMediaStreamSource(this.displayStream);
        const tabGain = audioCtx.createGain();
        tabGain.gain.value = sourceGainValue;
        tabSource.connect(tabGain);
        tabGain.connect(compressor);
      }

      const handlePcmSamples = (samples: Float32Array, rmsValue?: number) => {
        if (this.disposed || this.paused) {
          callbacks.onAudioLevel(0);
          return;
        }
        const level =
          typeof rmsValue === 'number'
            ? Math.min(1, rmsValue * 2.5)
            : computeRms(samples);
        callbacks.onAudioLevel(level);

        const resampled = resampleLinear(samples, audioCtx.sampleRate, 16000);
        const base64Pcm = float32ToInt16Base64(resampled);
        callbacks.onPcm16kChunk(base64Pcm);
      };

      let workletAttached = false;
      if (typeof AudioWorkletNode !== 'undefined' && audioCtx.audioWorklet) {
        const blob = new Blob([WORKLET_PROCESSOR_CODE], {
          type: 'application/javascript',
        });
        const workletUrl = URL.createObjectURL(blob);
        try {
          await audioCtx.audioWorklet.addModule(workletUrl);
          const workletNode = new AudioWorkletNode(
            audioCtx,
            'meeting-pcm-capture-processor',
            { numberOfInputs: 1, numberOfOutputs: 1, channelCount: 1 }
          );
          workletNode.port.onmessage = (ev: MessageEvent<{ samples?: Float32Array; rms?: number; rmsOnly?: number }>) => {
            if (ev.data?.samples) {
              handlePcmSamples(ev.data.samples, ev.data.rms);
            } else if (typeof ev.data?.rmsOnly === 'number' && !this.paused && !this.disposed) {
              callbacks.onAudioLevel(Math.min(1, ev.data.rmsOnly * 2.5));
            }
          };
          compressor.connect(workletNode);
          workletNode.connect(silentGain);
          silentGain.connect(audioCtx.destination);
          this.workletNode = workletNode;
          workletAttached = true;
        } catch {
          workletAttached = false;
        } finally {
          URL.revokeObjectURL(workletUrl);
        }
      }

      if (!workletAttached) {
        const processor = audioCtx.createScriptProcessor(4096, 1, 1);
        processor.onaudioprocess = (event) => {
          const channelData = event.inputBuffer.getChannelData(0);
          handlePcmSamples(channelData);
        };
        compressor.connect(processor);
        processor.connect(silentGain);
        silentGain.connect(audioCtx.destination);
        this.scriptProcessor = processor;
      }
    } catch (err) {
      await this.dispose();
      throw err;
    }
  }

  public setPaused(paused: boolean): void {
    this.paused = paused;
  }

  public async dispose(): Promise<void> {
    if (this.disposed) return;
    this.disposed = true;
    this.paused = true;

    if (this.workletNode) {
      this.workletNode.port.onmessage = null;
      this.workletNode.disconnect();
      this.workletNode = null;
    }

    if (this.scriptProcessor) {
      this.scriptProcessor.onaudioprocess = null;
      this.scriptProcessor.disconnect();
      this.scriptProcessor = null;
    }

    if (this.silentGain) {
      this.silentGain.disconnect();
      this.silentGain = null;
    }

    if (this.micStream) {
      this.micStream.getTracks().forEach((track) => track.stop());
      this.micStream = null;
    }

    if (this.displayStream) {
      this.displayStream.getTracks().forEach((track) => track.stop());
      this.displayStream = null;
    }

    if (this.audioCtx) {
      await this.audioCtx.close().catch(() => undefined);
      this.audioCtx = null;
    }
  }
}
