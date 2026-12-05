import type {
  NormalizedTranscriptionSegment,
  RecordedProviderCapabilities,
  RecordedProviderId,
} from '../../models';
import {
  getRecordedProviderDescriptor,
  type IRecordedTranscriptionProvider,
  type PreparedRecordingJob,
  type RecordedChunkTranscriptionResult,
  type RecordedTranscriptionChunkParams,
} from './recordedTypes';

async function readErrorMessage(response: Response): Promise<string> {
  try {
    const payload = (await response.json()) as { error?: string; message?: string };
    return payload.error || payload.message || `Erro HTTP ${response.status}`;
  } catch {
    return `Erro HTTP ${response.status} ao comunicar com o servidor.`;
  }
}

export class ServerRecordedTranscriptionProvider
  implements IRecordedTranscriptionProvider
{
  readonly id: RecordedProviderId;
  readonly modelId: string;
  readonly capabilities: RecordedProviderCapabilities;

  constructor(providerId: RecordedProviderId) {
    const descriptor = getRecordedProviderDescriptor(providerId);
    this.id = descriptor.id;
    this.modelId = descriptor.modelId;
    this.capabilities = descriptor.capabilities;
  }

  async prepareFile(file: File, signal?: AbortSignal): Promise<PreparedRecordingJob> {
    const formData = new FormData();
    formData.append('file', file, file.name);

    const response = await fetch('/api/recorded/prepare', {
      method: 'POST',
      body: formData,
      signal,
    });

    if (!response.ok) {
      throw new Error(await readErrorMessage(response));
    }

    return (await response.json()) as PreparedRecordingJob;
  }

  async transcribeChunk(
    params: RecordedTranscriptionChunkParams
  ): Promise<RecordedChunkTranscriptionResult> {
    const response = await fetch('/api/recorded/transcribe-chunk', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        jobId: params.jobId,
        chunkId: params.chunk.chunkId,
        providerId: this.id,
        autoDetectLanguage: params.autoDetectLanguage,
        language: params.language,
      }),
      signal: params.signal,
    });

    if (!response.ok) {
      throw new Error(await readErrorMessage(response));
    }

    const data = (await response.json()) as {
      chunkId: string;
      providerId: RecordedProviderId;
      modelId: string;
      timestampsReliable: boolean;
      hasInaudibleParts: boolean;
      segments: Array<{
        text: string;
        chunkRelativeStartMs?: number;
        chunkRelativeEndMs?: number;
        speakerId?: string;
        timestampsReliable: boolean;
        inaudible?: boolean;
      }>;
    };

    const normalizedSegments: NormalizedTranscriptionSegment[] = data.segments.map(
      (seg, idx) => {
        const relStart =
          typeof seg.chunkRelativeStartMs === 'number'
            ? seg.chunkRelativeStartMs
            : 0;
        const relEnd =
          typeof seg.chunkRelativeEndMs === 'number'
            ? seg.chunkRelativeEndMs
            : undefined;

        const fileOffsetMs = params.chunk.startOffsetMs + relStart;
        const inFileEndMs =
          typeof relEnd === 'number'
            ? params.chunk.startOffsetMs + relEnd
            : undefined;

        const cumulativeStartMs = params.cumulativeFileBaseMs + fileOffsetMs;
        const cumulativeEndMs =
          typeof inFileEndMs === 'number'
            ? params.cumulativeFileBaseMs + inFileEndMs
            : undefined;

        return {
          // Identificador determinístico/idempotente por arquivo, bloco e índice
          id: `seg_${params.sourceFileId}_${params.chunk.chunkId}_${idx}`,
          meetingId: params.meetingId,
          text: seg.text,
          status: 'final',
          provider: this.id,
          sourceFileId: params.sourceFileId,
          chunkId: params.chunk.chunkId,
          fileOffsetMs,
          ...(typeof inFileEndMs === 'number' ? { inFileEndMs } : {}),
          startMs: cumulativeStartMs,
          ...(typeof cumulativeEndMs === 'number' ? { endMs: cumulativeEndMs } : {}),
          timestampsReliable: Boolean(seg.timestampsReliable),
          ...(seg.inaudible ? { inaudible: true } : {}),
          ...(seg.speakerId ? { speakerId: seg.speakerId } : {}),
        };
      }
    );

    return {
      chunkId: data.chunkId,
      providerId: this.id,
      modelId: data.modelId,
      segments: normalizedSegments,
      timestampsReliable: Boolean(data.timestampsReliable),
      hasInaudibleParts: Boolean(data.hasInaudibleParts),
    };
  }

  async cleanupJob(jobId: string): Promise<void> {
    if (!jobId) return;
    await fetch(`/api/recorded/job/${encodeURIComponent(jobId)}`, {
      method: 'DELETE',
    }).catch(() => {});
  }
}

export function createRecordedTranscriptionProvider(
  providerId: RecordedProviderId
): IRecordedTranscriptionProvider {
  return new ServerRecordedTranscriptionProvider(providerId);
}
