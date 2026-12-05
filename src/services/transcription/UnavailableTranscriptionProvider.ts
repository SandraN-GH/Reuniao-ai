import type { TranscriptionProviderId } from '../../models';
import {
  getProviderDescriptor,
  type ITranscriptionProvider,
  type TranscriptionErrorCallback,
  type TranscriptionResultCallback,
  type TranscriptionStartOptions,
  type TranscriptionStateCallback,
} from './types';

export class UnavailableTranscriptionProvider implements ITranscriptionProvider {
  public readonly id: TranscriptionProviderId;
  public readonly modelId: string;

  private errorListeners = new Set<TranscriptionErrorCallback>();

  constructor(providerId: TranscriptionProviderId) {
    this.id = providerId;
    this.modelId = getProviderDescriptor(providerId).modelId;
  }

  public async start(_options: TranscriptionStartOptions): Promise<void> {
    const desc = getProviderDescriptor(this.id);
    const message = `${desc.displayName} (${desc.modelId}) está explicitamente indisponível nesta versão: ${desc.protocolNote}`;
    this.errorListeners.forEach((cb) =>
      cb({
        code: 'PROVIDER_NOT_IMPLEMENTED',
        message,
        status: 'indisponivel',
      })
    );
    throw new Error(message);
  }

  public sendAudio(_pcm16kBase64: string): void {
    // Provedor indisponível: nenhum áudio é enviado
  }

  public pause(): void {
    // Sem sessão ativa
  }

  public resume(): void {
    // Sem sessão ativa
  }

  public async stop(): Promise<void> {
    // Sem sessão ativa
  }

  public onResult(_callback: TranscriptionResultCallback): () => void {
    return () => undefined;
  }

  public onError(callback: TranscriptionErrorCallback): () => void {
    this.errorListeners.add(callback);
    return () => this.errorListeners.delete(callback);
  }

  public onStateChange(_callback: TranscriptionStateCallback): () => void {
    return () => undefined;
  }
}
