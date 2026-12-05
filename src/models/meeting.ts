export type MeetingModality = 'in_person' | 'online' | 'recording_import';

export type MeetingStatus =
  | 'draft'
  | 'scheduled'
  | 'in_progress'
  | 'paused'
  | 'completed';

export type MeetingImportStatus = 'none' | 'complete' | 'partial';

export type AttendanceStatus = 'confirmed' | 'present' | 'absent';

export type ActionPriority = 'low' | 'medium' | 'high';

export type ActionStatus = 'pending' | 'in_progress' | 'completed';

export type CalendarEventStatus = 'scheduled' | 'completed' | 'cancelled';

export type AppSection =
  | 'dashboard'
  | 'new-meeting'
  | 'history'
  | 'action-plan'
  | 'agenda'
  | 'ai-chat'
  | 'settings';

export type TranscriptionProviderId =
  | 'gemini_live_stt'
  | 'assemblyai_stt_3_7'
  | 'groq_whisper_v3'
  | 'groq_whisper_v3_turbo'
  | 'nvidia_nemotron_asr'
  | 'faster_whisper_realtimestt';

export type RecordedProviderId =
  | 'gemini_file_stt'
  | 'groq_whisper_v3_file'
  | 'groq_whisper_v3_turbo_file'
  | 'assemblyai_file'
  | 'faster_whisper_local';

export type TranscriptionProviderStatus =
  | 'nao_configurado'
  | 'pronto'
  | 'conectando'
  | 'indisponivel'
  | 'cota_esgotada';

export type TranscriptionMode = 'streaming' | 'batch_chunks' | 'self_hosted_streaming';

export type RecordingFileStatus =
  | 'metadata_only_pending_backend'
  | 'pendente'
  | 'validando'
  | 'convertendo'
  | 'dividindo'
  | 'transcrevendo'
  | 'concluido'
  | 'parcial'
  | 'erro'
  | 'cancelado';

export interface TranscriptionProviderDescriptor {
  id: TranscriptionProviderId;
  displayName: string;
  modelId: string;
  mode: TranscriptionMode;
  modeLabel: string;
  language: 'pt-BR';
  autoDetectSupported: boolean;
  autoDetectNote: string;
  freeTierCondition: string;
  isFreeTierCompatible: boolean;
  isSelfHosted: boolean;
  serverSecretVars: string[];
  protocolImplemented: boolean;
  protocolNote: string;
}

export interface TranscriptionProviderRuntimeState {
  id: TranscriptionProviderId;
  status: TranscriptionProviderStatus;
  configuredInServer: boolean;
  message: string;
  latencyMs?: number | null;
  checkedAt?: string | null;
}

export interface RecordedProviderCapabilities {
  supportsLive: boolean;
  supportsFile: boolean;
  supportsDiarization: boolean;
  supportsTimestamps: boolean;
  isLocal: boolean;
  maxFileSizeMb: number;
  maxChunkMinutes: number;
}

export interface RecordedProviderDescriptor {
  id: RecordedProviderId;
  displayName: string;
  modelId: string;
  language: 'pt-BR';
  autoDetectSupported: boolean;
  autoDetectNote: string;
  freeTierCondition: string;
  isFreeTierCompatible: boolean;
  isLocal: boolean;
  serverSecretVars: string[];
  protocolImplemented: boolean;
  protocolNote: string;
  capabilities: RecordedProviderCapabilities;
}

export interface RecordedProviderRuntimeState {
  id: RecordedProviderId;
  status: TranscriptionProviderStatus;
  configuredInServer: boolean;
  message: string;
  latencyMs?: number | null;
  checkedAt?: string | null;
  capabilities?: RecordedProviderCapabilities;
}

export interface NormalizedTranscriptionSegment {
  id: string;
  meetingId: string;
  text: string;
  status: 'partial' | 'final';
  provider: TranscriptionProviderId | RecordedProviderId;
  startMs?: number;
  endMs?: number;
  speakerId?: string;
  sourceFileId?: string;
  chunkId?: string;
  fileOffsetMs?: number;
  inFileEndMs?: number;
  timestampsReliable?: boolean;
  hasGap?: boolean;
  inaudible?: boolean;
}

export interface Meeting {
  id: string;
  title: string;
  objective: string;
  agendaItems: string[];
  modality: MeetingModality;
  status: MeetingStatus;
  importStatus?: MeetingImportStatus;
  scheduledAt: string;
  startedAt: string | null;
  endedAt: string | null;
  durationSeconds: number;
  participantIds: string[];
  createdAt: string;
  updatedAt: string;
}

export interface Participant {
  id: string;
  meetingId: string;
  name: string;
  email: string;
  role: string;
  attendanceStatus: AttendanceStatus;
  createdAt: string;
}

export interface RecordingFile {
  id: string;
  meetingId: string;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  durationSeconds: number | null;
  orderIndex?: number;
  processingStatus: RecordingFileStatus;
  errorMessage?: string;
  chunksTotal?: number;
  chunksCompleted?: number;
  providerId?: RecordedProviderId;
  retainedLocally?: boolean;
  cumulativeStartOffsetMs?: number;
  notes: string;
  createdAt: string;
}

export interface RetainedMediaBlob {
  id: string; // mesmo ID de RecordingFile
  meetingId: string;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  blob: Blob;
  savedAt: string;
}

export interface TranscriptSegment {
  id: string;
  meetingId: string;
  participantId: string | null;
  speakerName: string;
  timestampSeconds: number;
  text: string;
  source: 'manual_live' | 'manual_edit' | 'live_provider' | 'recorded_import';
  status?: 'partial' | 'final';
  provider?: TranscriptionProviderId;
  recordedProvider?: RecordedProviderId;
  sourceFileId?: string;
  chunkId?: string;
  fileOffsetMs?: number;
  inFileEndMs?: number;
  startMs?: number;
  endMs?: number;
  timestampsReliable?: boolean;
  hasGap?: boolean;
  inaudible?: boolean;
  speakerId?: string;
  createdAt: string;
  updatedAt: string;
}

export type MinutesApprovalStatus = 'minuta' | 'aprovada';

export interface MinutesTopicDiscussion {
  id: string;
  topic: string;
  summary: string;
  sourceSegmentIds: string[];
}

export interface MinutesProposal {
  id: string;
  description: string;
  proponent: string | null;
  statusNote: string;
  sourceSegmentIds: string[];
}

export interface MinutesDecision {
  id: string;
  description: string;
  sourceSegmentIds: string[];
}

export interface MinutesReferral {
  id: string;
  description: string;
  assigneeName: string | null;
  sourceSegmentIds: string[];
}

export interface MinutesTaskCandidate {
  id: string;
  title: string;
  description: string;
  assigneeName: string | null;
  dueDateRaw: string | null;
  dueDateAbsolute: string | null;
  priority: ActionPriority;
  approvedActionItemId: string | null;
  sourceSegmentIds: string[];
}

export interface MinutesOpenIssue {
  id: string;
  description: string;
  sourceSegmentIds: string[];
}

export interface MinutesGapOrConflict {
  id: string;
  kind: 'lacuna' | 'conflito' | 'ambiguidade';
  description: string;
  sourceSegmentIds: string[];
}

export interface MinutesMetadataSnapshot {
  title: string;
  date: string;
  startTime: string | null;
  endTime: string | null;
  durationSummary: string | null;
  modality: MeetingModality;
  confirmedParticipants: string[];
  objective: string | null;
  agendaItems: string[];
}

export interface MeetingMinutes {
  id: string;
  meetingId: string;
  summary: string;
  decisions: string[];
  keyPoints: string[];
  metadataSnapshot?: MinutesMetadataSnapshot;
  topicDiscussions?: MinutesTopicDiscussion[];
  proposals?: MinutesProposal[];
  structuredDecisions?: MinutesDecision[];
  referrals?: MinutesReferral[];
  tasks?: MinutesTaskCandidate[];
  openIssues?: MinutesOpenIssue[];
  gapsAndConflicts?: MinutesGapOrConflict[];
  approvalStatus?: MinutesApprovalStatus;
  approvedAt?: string | null;
  approvedBy?: string | null;
  modelUsed?: string;
  processedInParts?: {
    totalParts: number;
    totalSegmentsAnalyzed: number;
  };
  generatedBy: 'manual' | 'server_ai';
  createdAt: string;
  updatedAt: string;
}

export interface SuggestedActionItem {
  title: string;
  description: string;
  suggestedAssigneeName: string;
  suggestedDueDate: string;
  priority: ActionPriority;
  evidenceQuote: string;
}

export interface ActionItem {
  id: string;
  meetingId: string;
  sourceActionId?: string | null;
  assigneeParticipantId: string | null;
  assigneeName: string;
  title: string;
  description: string;
  dueDate: string | null;
  dueDateRaw?: string | null;
  evidenceSegmentIds?: string[];
  priority: ActionPriority;
  status: ActionStatus;
  createdAt: string;
  updatedAt: string;
}

export interface CalendarEvent {
  id: string;
  meetingId: string | null;
  sourceActionId?: string | null;
  title: string;
  description: string;
  startAt: string | null;
  endAt: string | null;
  locationOrLink: string;
  modality: MeetingModality;
  assigneeName?: string | null;
  participantIds: string[];
  status: CalendarEventStatus;
  createdAt: string;
  updatedAt: string;
}

export interface ProviderSettings {
  id: 'default';
  providerName: 'google_gemini_server';
  modelId: string;
  transcriptionProviderId: TranscriptionProviderId;
  transcriptionModelId: string;
  recordedProviderId: RecordedProviderId;
  recordedModelId: string;
  retainRecordedAudioByDefault: boolean;
  autoDetectLanguage: boolean;
  minutesModelId: string;
  language: 'pt-BR';
  includeTimestampsInMinutes: boolean;
  confirmBeforeDelete: boolean;
  updatedAt: string;
}

export interface MeetingBundle {
  meeting: Meeting;
  participants: Participant[];
  recordings: RecordingFile[];
  transcriptSegments: TranscriptSegment[];
  minutes: MeetingMinutes | null;
  actionItems: ActionItem[];
  calendarEvents: CalendarEvent[];
}

export interface DashboardMetrics {
  totalMeetings: number;
  completedMeetings: number;
  activeOrScheduledMeetings: number;
  totalDurationSeconds: number;
  totalParticipants: number;
  totalTranscriptSegments: number;
  pendingActionItems: number;
  completedActionItems: number;
  upcomingEventsCount: number;
}

export interface ServerHealthStatus {
  status: string;
  runtime: string;
  geminiConfigured: boolean;
  ffmpegAvailable?: boolean;
  embeddingModel?: string;
  supportedModels: string[];
  defaultModel: string;
  minutesModel: string;
  minutesJsonSchemaSupported: boolean;
  recordedUploadLimits?: {
    maxFileSizeMb: number;
    chunkSeconds: number;
    overlapSeconds: number;
    allowedExtensions: string[];
  };
  timestamp: string;
}

export interface SegmentEmbedding {
  id: string; // segmentId
  meetingId: string;
  model: string;
  contentHash: string;
  vector: number[];
  updatedAt: string;
}

export type RagRetrievalMode = 'lexical' | 'hybrid';

export interface RagRetrievedPassage {
  segmentId: string;
  meetingId: string;
  meetingTitle: string;
  meetingScheduledAt: string;
  speakerName: string;
  timestampSeconds: number;
  text: string;
  score: number;
  matchType: 'lexical' | 'semantic' | 'hybrid';
}

export interface ChatCitation {
  meetingId: string;
  meetingTitle: string;
  segmentId: string;
  speakerName: string;
  timestampSeconds: number;
  excerpt: string;
}

export interface ProposedTaskCreation {
  proposalId: string;
  sourceActionId: string;
  meetingId: string | null;
  meetingTitle: string | null;
  title: string;
  description: string;
  assigneeName: string | null;
  dueDate: string | null;
  dueDateRaw: string | null;
  priority: ActionPriority;
  evidenceQuote: string | null;
  sourceSegmentIds: string[];
  alreadyExists?: boolean;
}

export interface ProposedCalendarAppointment {
  proposalId: string;
  sourceActionId: string;
  meetingId: string | null;
  meetingTitle: string | null;
  title: string;
  description: string;
  startAt: string | null;
  endAt: string | null;
  modality: MeetingModality;
  locationOrLink: string;
  assigneeName: string | null;
  evidenceQuote: string | null;
  sourceSegmentIds: string[];
  alreadyExists?: boolean;
}

export interface ExecutedToolSummary {
  name:
    | 'listarReunioes'
    | 'consultarAta'
    | 'listarTarefas'
    | 'consultarAgenda'
    | 'proporCriacaoTarefa'
    | 'proporCompromisso';
  summary: string;
}

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  createdAt: string;
  model?: string;
  executedTools?: ExecutedToolSummary[];
  citations?: ChatCitation[];
  retrievalInfo?: {
    mode: RagRetrievalMode;
    searchedMeetings: number;
    retrievedPassages: number;
    usedVectorSearch: boolean;
    fallbackNote?: string | null;
  };
  proposedTasks?: ProposedTaskCreation[];
  proposedAppointments?: ProposedCalendarAppointment[];
}
