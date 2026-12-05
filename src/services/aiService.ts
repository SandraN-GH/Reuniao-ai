import type {
  ActionItem,
  CalendarEvent,
  ChatCitation,
  ExecutedToolSummary,
  Meeting,
  MeetingBundle,
  MeetingMinutes,
  MinutesDecision,
  MinutesGapOrConflict,
  MinutesMetadataSnapshot,
  MinutesOpenIssue,
  MinutesProposal,
  MinutesReferral,
  MinutesTaskCandidate,
  MinutesTopicDiscussion,
  ProposedCalendarAppointment,
  ProposedTaskCreation,
  RagRetrievedPassage,
  RecordedProviderId,
  RecordedProviderRuntimeState,
  ServerHealthStatus,
  TranscriptionProviderId,
  TranscriptionProviderRuntimeState,
} from '../models';

export interface AuthorizedWorkspacePayload {
  meetings: Array<{
    id: string;
    title: string;
    objective?: string;
    agendaItems?: string[];
    scheduledAt: string;
    modality: Meeting['modality'];
    status: Meeting['status'];
    hasMinutes?: boolean;
    minutesStatus?: 'minuta' | 'aprovada' | null;
    segmentCount?: number;
  }>;
  minutes?: Array<{
    meetingId: string;
    meetingTitle: string;
    approvalStatus: MeetingMinutes['approvalStatus'];
    summary: string;
    keyPoints: string[];
    decisions: string[];
    topicDiscussions: MinutesTopicDiscussion[];
    proposals: MinutesProposal[];
    structuredDecisions: MinutesDecision[];
    referrals: MinutesReferral[];
    tasks: MinutesTaskCandidate[];
    openIssues: MinutesOpenIssue[];
    gapsAndConflicts: MinutesGapOrConflict[];
    updatedAt: string;
  }>;
  actionItems: Array<{
    id: string;
    meetingId: string;
    meetingTitle?: string;
    sourceActionId?: string | null;
    title: string;
    description: string;
    assigneeName: string;
    dueDate: string | null;
    priority: ActionItem['priority'];
    status: ActionItem['status'];
  }>;
  calendarEvents: Array<{
    id: string;
    meetingId: string | null;
    meetingTitle?: string | null;
    sourceActionId?: string | null;
    title: string;
    description: string;
    startAt: string | null;
    endAt: string | null;
    modality: CalendarEvent['modality'];
    locationOrLink: string;
    assigneeName?: string | null;
    status: CalendarEvent['status'];
  }>;
  participants: Array<{
    id: string;
    meetingId: string;
    name: string;
    role: string;
  }>;
}

export interface AiChatReply {
  reply: string;
  model: string;
  executedTools?: ExecutedToolSummary[];
  citations?: ChatCitation[];
  proposedTasks?: ProposedTaskCreation[];
  proposedAppointments?: ProposedCalendarAppointment[];
}

export interface GeneratedMinutesDraft {
  summary: string;
  decisions: string[];
  keyPoints: string[];
  metadataSnapshot: MinutesMetadataSnapshot;
  topicDiscussions: MinutesTopicDiscussion[];
  proposals: MinutesProposal[];
  structuredDecisions: MinutesDecision[];
  referrals: MinutesReferral[];
  tasks: MinutesTaskCandidate[];
  openIssues: MinutesOpenIssue[];
  gapsAndConflicts: MinutesGapOrConflict[];
  approvalStatus: 'minuta';
  approvedAt: null;
  approvedBy: null;
  model: string;
  processedInParts: {
    totalParts: number;
    totalSegmentsAnalyzed: number;
  };
}

export interface TranscriptionProvidersResponse {
  providers: TranscriptionProviderRuntimeState[];
  recordedProviders: RecordedProviderRuntimeState[];
  ffmpegAvailable: boolean;
  minutesModel: string;
  minutesJsonSchemaSupported: boolean;
}

export interface BenchmarkReferenceResponse {
  reference: {
    id: string;
    title: string;
    scriptPtBr: string;
    expectedNames: string[];
    expectedNumbers: Array<{ label: string; patterns: string[] }>;
    expectedTechnicalTerms: Array<{ label: string; patterns: string[] }>;
  };
  supportedProviders: Array<{
    id: string;
    label: string;
    configured: boolean;
  }>;
}

export interface ProviderBenchmarkOutcome {
  providerId: string;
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

function serializeMeetingContext(
  bundle: MeetingBundle | null,
  includeAllSegments: boolean
) {
  if (!bundle) return null;
  const finalSegments = includeAllSegments
    ? bundle.transcriptSegments.filter((s) => s.status !== 'partial')
    : [];
  return {
    meetingId: bundle.meeting.id,
    title: bundle.meeting.title,
    objective: bundle.meeting.objective,
    modality: bundle.meeting.modality,
    scheduledAt: bundle.meeting.scheduledAt,
    startedAt: bundle.meeting.startedAt,
    endedAt: bundle.meeting.endedAt,
    durationSeconds: bundle.meeting.durationSeconds,
    importStatus: bundle.meeting.importStatus ?? 'none',
    agendaItems: bundle.meeting.agendaItems,
    participants: bundle.participants.map((p) => ({
      name: p.name,
      role: p.role,
      attendanceStatus: p.attendanceStatus,
    })),
    transcriptSegments: finalSegments.map((s) => ({
      id: s.id,
      speakerName: s.speakerName,
      timestampSeconds: s.timestampSeconds,
      startMs: s.startMs,
      endMs: s.endMs,
      text: s.text,
      status: s.status ?? 'final',
      hasGap: Boolean(s.hasGap),
      inaudible: Boolean(s.inaudible),
    })),
    minutes: bundle.minutes
      ? {
          summary: bundle.minutes.summary,
          decisions: bundle.minutes.decisions,
          keyPoints: bundle.minutes.keyPoints,
          approvalStatus: bundle.minutes.approvalStatus ?? 'minuta',
        }
      : null,
    actionItems: bundle.actionItems.map((a) => ({
      title: a.title,
      status: a.status,
      priority: a.priority,
      dueDate: a.dueDate,
    })),
  };
}

async function parseErrorResponse(response: Response): Promise<string> {
  try {
    const payload = (await response.json()) as { error?: string; message?: string };
    return payload.error || payload.message || `Erro HTTP ${response.status}`;
  } catch {
    return `Erro de comunicação com o servidor (HTTP ${response.status}).`;
  }
}

export const aiService = {
  async checkServerHealth(): Promise<ServerHealthStatus> {
    const response = await fetch('/api/health', {
      method: 'GET',
      headers: { Accept: 'application/json' },
    });
    if (!response.ok) {
      throw new Error(await parseErrorResponse(response));
    }
    return (await response.json()) as ServerHealthStatus;
  },

  async fetchTranscriptionProviders(): Promise<TranscriptionProvidersResponse> {
    const response = await fetch('/api/transcription/providers', {
      method: 'GET',
      headers: { Accept: 'application/json' },
    });
    if (!response.ok) {
      throw new Error(await parseErrorResponse(response));
    }
    return (await response.json()) as TranscriptionProvidersResponse;
  },

  async testTranscriptionConnection(params: {
    providerId: TranscriptionProviderId | RecordedProviderId;
    autoDetectLanguage: boolean;
    language: 'pt-BR';
  }): Promise<TranscriptionProviderRuntimeState | RecordedProviderRuntimeState> {
    const response = await fetch('/api/transcription/test', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params),
    });
    if (!response.ok) {
      throw new Error(await parseErrorResponse(response));
    }
    return (await response.json()) as
      | TranscriptionProviderRuntimeState
      | RecordedProviderRuntimeState;
  },

  async fetchBenchmarkReference(): Promise<BenchmarkReferenceResponse> {
    const response = await fetch('/api/transcription/benchmark/reference', {
      method: 'GET',
      headers: { Accept: 'application/json' },
    });
    if (!response.ok) {
      throw new Error(await parseErrorResponse(response));
    }
    return (await response.json()) as BenchmarkReferenceResponse;
  },

  async runProviderBenchmark(params: {
    providerA: string;
    providerB: string;
  }): Promise<BenchmarkComparisonResponse> {
    const response = await fetch('/api/transcription/benchmark', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params),
    });
    if (!response.ok) {
      throw new Error(await parseErrorResponse(response));
    }
    return (await response.json()) as BenchmarkComparisonResponse;
  },

  async sendChatMessage(params: {
    messages: Array<{ role: 'user' | 'assistant'; content: string }>;
    meetingBundle: MeetingBundle | null;
    authorizedWorkspace?: AuthorizedWorkspacePayload | null;
    retrievedPassages?: RagRetrievedPassage[];
    modelId: string;
  }): Promise<AiChatReply> {
    const useRagPassages = Array.isArray(params.retrievedPassages);
    const response = await fetch('/api/ai/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        messages: params.messages,
        meetingContext: serializeMeetingContext(params.meetingBundle, !useRagPassages),
        authorizedWorkspace: params.authorizedWorkspace ?? null,
        retrievedPassages: params.retrievedPassages ?? [],
        modelId: params.modelId,
      }),
    });

    if (!response.ok) {
      throw new Error(await parseErrorResponse(response));
    }

    return (await response.json()) as AiChatReply;
  },

  async generateEmbeddings(texts: string[]): Promise<{
    model: string;
    embeddings: number[][];
  }> {
    const response = await fetch('/api/ai/embed', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ texts }),
    });

    if (!response.ok) {
      throw new Error(await parseErrorResponse(response));
    }

    return (await response.json()) as {
      model: string;
      embeddings: number[][];
    };
  },

  async generateMinutesDraft(params: {
    meetingBundle: MeetingBundle;
    modelId: string;
  }): Promise<GeneratedMinutesDraft> {
    const response = await fetch('/api/ai/generate-minutes', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        meetingContext: serializeMeetingContext(params.meetingBundle, true),
        modelId: params.modelId,
      }),
    });

    if (!response.ok) {
      throw new Error(await parseErrorResponse(response));
    }

    return (await response.json()) as GeneratedMinutesDraft;
  },
};
