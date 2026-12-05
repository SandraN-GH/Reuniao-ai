import type { TranscriptionProviderId } from '../../models';
import { GeminiLiveTranscriptionProvider } from './GeminiLiveTranscriptionProvider';
import {
  AssemblyAiRealtimeProvider,
  GroqSegmentedTranscriptionProvider,
  SelfHostedAsrTranscriptionProvider,
} from './ServerWsTranscriptionProvider';
import type { ITranscriptionProvider } from './types';

export function createTranscriptionProvider(
  providerId: TranscriptionProviderId
): ITranscriptionProvider {
  switch (providerId) {
    case 'gemini_live_stt':
      return new GeminiLiveTranscriptionProvider();
    case 'assemblyai_stt_3_7':
      return new AssemblyAiRealtimeProvider();
    case 'groq_whisper_v3':
    case 'groq_whisper_v3_turbo':
      return new GroqSegmentedTranscriptionProvider(providerId);
    case 'nvidia_nemotron_asr':
    case 'faster_whisper_realtimestt':
      return new SelfHostedAsrTranscriptionProvider(providerId);
  }
}
