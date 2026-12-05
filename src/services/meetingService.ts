import type {
  ActionItem,
  ActionPriority,
  ActionStatus,
  CalendarEvent,
  CalendarEventStatus,
  DashboardMetrics,
  Meeting,
  MeetingBundle,
  MeetingMinutes,
  MeetingModality,
  MeetingStatus,
  MinutesDecision,
  MinutesGapOrConflict,
  MinutesMetadataSnapshot,
  MinutesOpenIssue,
  MinutesProposal,
  MinutesReferral,
  MinutesTaskCandidate,
  MinutesTopicDiscussion,
  Participant,
  ProviderSettings,
  RecordedProviderId,
  RecordingFile,
  RecordingFileStatus,
  RetainedMediaBlob,
  SegmentEmbedding,
  TranscriptSegment,
} from '../models';
import {
  STORE_NAMES,
  clearAllStores,
  deleteRecord,
  getAllRecords,
  getRecordById,
  getRecordsByIndex,
  putRecord,
} from './db';

export function createId(prefix: string): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `${prefix}_${crypto.randomUUID()}`;
  }
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`;
}

export interface CreateMeetingInput {
  title: string;
  objective: string;
  agendaItems: string[];
  modality: MeetingModality;
  scheduledAt: string;
  status?: MeetingStatus;
  importStatus?: Meeting['importStatus'];
  participants: Array<{ name: string; email: string; role: string }>;
  recordings?: Array<{
    id?: string;
    fileName: string;
    mimeType: string;
    sizeBytes: number;
    durationSeconds: number | null;
    orderIndex?: number;
    processingStatus?: RecordingFileStatus;
    notes?: string;
  }>;
  createCalendarEvent?: boolean;
  locationOrLink?: string;
}

export const DEFAULT_PROVIDER_SETTINGS: ProviderSettings = {
  id: 'default',
  providerName: 'google_gemini_server',
  modelId: 'gemini-4-hydrogen',
  transcriptionProviderId: 'gemini_live_stt',
  transcriptionModelId: 'gemini-3.5-transcribe-live',
  recordedProviderId: 'gemini_file_stt',
  recordedModelId: 'gemini-3.5-transcribe',
  retainRecordedAudioByDefault: false,
  autoDetectLanguage: true,
  minutesModelId: 'gemini-4-hydrogen',
  language: 'pt-BR',
  includeTimestampsInMinutes: true,
  confirmBeforeDelete: true,
  updatedAt: new Date().toISOString(),
};

export const meetingService = {
  async listMeetings(): Promise<Meeting[]> {
    const rows = await getAllRecords(STORE_NAMES.meetings);
    return rows.sort((a, b) => b.scheduledAt.localeCompare(a.scheduledAt));
  },

  async getMeeting(id: string): Promise<Meeting | null> {
    return getRecordById(STORE_NAMES.meetings, id);
  },

  async getMeetingBundle(meetingId: string): Promise<MeetingBundle | null> {
    const meeting = await getRecordById(STORE_NAMES.meetings, meetingId);
    if (!meeting) return null;

    const [
      participants,
      recordings,
      transcriptSegments,
      minutesList,
      actionItems,
      calendarEvents,
    ] = await Promise.all([
      getRecordsByIndex(STORE_NAMES.participants, 'meetingId', meetingId),
      getRecordsByIndex(STORE_NAMES.recordingFiles, 'meetingId', meetingId),
      getRecordsByIndex(STORE_NAMES.transcriptSegments, 'meetingId', meetingId),
      getRecordsByIndex(STORE_NAMES.meetingMinutes, 'meetingId', meetingId),
      getRecordsByIndex(STORE_NAMES.actionItems, 'meetingId', meetingId),
      getRecordsByIndex(STORE_NAMES.calendarEvents, 'meetingId', meetingId),
    ]);

    return {
      meeting,
      participants: participants.sort((a, b) => a.createdAt.localeCompare(b.createdAt)),
      recordings: recordings.sort(
        (a, b) => (a.orderIndex ?? 0) - (b.orderIndex ?? 0) || a.createdAt.localeCompare(b.createdAt)
      ),
      transcriptSegments: transcriptSegments.sort((a, b) => {
        const aMs = typeof a.startMs === 'number' ? a.startMs : a.timestampSeconds * 1000;
        const bMs = typeof b.startMs === 'number' ? b.startMs : b.timestampSeconds * 1000;
        if (aMs !== bMs) return aMs - bMs;
        return a.createdAt.localeCompare(b.createdAt);
      }),
      minutes: minutesList[0] ?? null,
      actionItems: actionItems.sort((a, b) =>
        (a.dueDate || '9999-12-31').localeCompare(b.dueDate || '9999-12-31')
      ),
      calendarEvents: calendarEvents.sort((a, b) =>
        (a.startAt || '9999-12-31').localeCompare(b.startAt || '9999-12-31')
      ),
    };
  },

  async createMeeting(input: CreateMeetingInput): Promise<MeetingBundle> {
    const now = new Date().toISOString();
    const meetingId = createId('mtg');

    const participants: Participant[] = input.participants
      .filter((p) => p.name.trim().length > 0)
      .map((p) => ({
        id: createId('prt'),
        meetingId,
        name: p.name.trim(),
        email: p.email.trim(),
        role: p.role.trim(),
        attendanceStatus: 'confirmed',
        createdAt: now,
      }));

    const meeting: Meeting = {
      id: meetingId,
      title: input.title.trim(),
      objective: input.objective.trim(),
      agendaItems: input.agendaItems.map((item) => item.trim()).filter(Boolean),
      modality: input.modality,
      status: input.status ?? 'scheduled',
      ...(input.importStatus ? { importStatus: input.importStatus } : {}),
      scheduledAt: input.scheduledAt,
      startedAt: null,
      endedAt: null,
      durationSeconds: 0,
      participantIds: participants.map((p) => p.id),
      createdAt: now,
      updatedAt: now,
    };

    await putRecord(STORE_NAMES.meetings, meeting);
    await Promise.all(
      participants.map((participant) =>
        putRecord(STORE_NAMES.participants, participant)
      )
    );

    const recordings: RecordingFile[] = (input.recordings ?? []).map((rec, idx) => ({
      id: rec.id || createId('rec'),
      meetingId,
      fileName: rec.fileName,
      mimeType: rec.mimeType || 'application/octet-stream',
      sizeBytes: rec.sizeBytes,
      durationSeconds: rec.durationSeconds,
      orderIndex: typeof rec.orderIndex === 'number' ? rec.orderIndex : idx,
      processingStatus:
        rec.processingStatus ??
        (input.modality === 'recording_import'
          ? 'pendente'
          : 'metadata_only_pending_backend'),
      notes: rec.notes?.trim() || '',
      createdAt: now,
    }));

    await Promise.all(
      recordings.map((rec) => putRecord(STORE_NAMES.recordingFiles, rec))
    );

    const calendarEvents: CalendarEvent[] = [];
    if (input.createCalendarEvent) {
      const startDate = new Date(input.scheduledAt);
      const endDate = new Date(startDate.getTime() + 60 * 60 * 1000);
      const ev: CalendarEvent = {
        id: createId('evt'),
        meetingId,
        title: meeting.title,
        description: meeting.objective,
        startAt: startDate.toISOString(),
        endAt: endDate.toISOString(),
        locationOrLink: input.locationOrLink?.trim() || '',
        modality: meeting.modality,
        participantIds: meeting.participantIds,
        status: 'scheduled',
        createdAt: now,
        updatedAt: now,
      };
      await putRecord(STORE_NAMES.calendarEvents, ev);
      calendarEvents.push(ev);
    }

    return {
      meeting,
      participants,
      recordings,
      transcriptSegments: [],
      minutes: null,
      actionItems: [],
      calendarEvents,
    };
  },

  async updateMeeting(meeting: Meeting): Promise<Meeting> {
    const updated: Meeting = {
      ...meeting,
      updatedAt: new Date().toISOString(),
    };
    return putRecord(STORE_NAMES.meetings, updated);
  },

  async deleteMeeting(meetingId: string): Promise<void> {
    const [
      participants,
      recordings,
      segments,
      minutesList,
      actions,
      events,
      retainedBlobs,
      embeddings,
    ] = await Promise.all([
      getRecordsByIndex(STORE_NAMES.participants, 'meetingId', meetingId),
      getRecordsByIndex(STORE_NAMES.recordingFiles, 'meetingId', meetingId),
      getRecordsByIndex(STORE_NAMES.transcriptSegments, 'meetingId', meetingId),
      getRecordsByIndex(STORE_NAMES.meetingMinutes, 'meetingId', meetingId),
      getRecordsByIndex(STORE_NAMES.actionItems, 'meetingId', meetingId),
      getRecordsByIndex(STORE_NAMES.calendarEvents, 'meetingId', meetingId),
      getRecordsByIndex(STORE_NAMES.retainedMediaBlobs, 'meetingId', meetingId),
      getRecordsByIndex(STORE_NAMES.segmentEmbeddings, 'meetingId', meetingId),
    ]);

    await Promise.all([
      ...participants.map((p) => deleteRecord(STORE_NAMES.participants, p.id)),
      ...recordings.map((r) => deleteRecord(STORE_NAMES.recordingFiles, r.id)),
      ...segments.map((s) => deleteRecord(STORE_NAMES.transcriptSegments, s.id)),
      ...minutesList.map((m) => deleteRecord(STORE_NAMES.meetingMinutes, m.id)),
      ...actions.map((a) => deleteRecord(STORE_NAMES.actionItems, a.id)),
      ...events.map((e) => deleteRecord(STORE_NAMES.calendarEvents, e.id)),
      ...retainedBlobs.map((b) => deleteRecord(STORE_NAMES.retainedMediaBlobs, b.id)),
      ...embeddings.map((emb) => deleteRecord(STORE_NAMES.segmentEmbeddings, emb.id)),
      deleteRecord(STORE_NAMES.meetings, meetingId),
    ]);
  },

  async addParticipant(
    meetingId: string,
    input: { name: string; email: string; role: string }
  ): Promise<Participant> {
    const meeting = await getRecordById(STORE_NAMES.meetings, meetingId);
    if (!meeting) {
      throw new Error('Reunião não encontrada para vincular participante.');
    }

    const participant: Participant = {
      id: createId('prt'),
      meetingId,
      name: input.name.trim(),
      email: input.email.trim(),
      role: input.role.trim(),
      attendanceStatus: 'confirmed',
      createdAt: new Date().toISOString(),
    };

    await putRecord(STORE_NAMES.participants, participant);
    await this.updateMeeting({
      ...meeting,
      participantIds: [...meeting.participantIds, participant.id],
    });

    return participant;
  },

  async removeParticipant(meetingId: string, participantId: string): Promise<void> {
    const meeting = await getRecordById(STORE_NAMES.meetings, meetingId);
    await deleteRecord(STORE_NAMES.participants, participantId);
    if (meeting) {
      await this.updateMeeting({
        ...meeting,
        participantIds: meeting.participantIds.filter((id) => id !== participantId),
      });
    }
  },

  async addRecordingFileMetadata(
    meetingId: string,
    input: {
      id?: string;
      fileName: string;
      mimeType: string;
      sizeBytes: number;
      durationSeconds: number | null;
      orderIndex?: number;
      processingStatus?: RecordingFileStatus;
      notes?: string;
    }
  ): Promise<RecordingFile> {
    const existing = await getRecordsByIndex(
      STORE_NAMES.recordingFiles,
      'meetingId',
      meetingId
    );
    const record: RecordingFile = {
      id: input.id || createId('rec'),
      meetingId,
      fileName: input.fileName,
      mimeType: input.mimeType || 'application/octet-stream',
      sizeBytes: input.sizeBytes,
      durationSeconds: input.durationSeconds,
      orderIndex:
        typeof input.orderIndex === 'number' ? input.orderIndex : existing.length,
      processingStatus: input.processingStatus ?? 'pendente',
      notes: input.notes?.trim() || '',
      createdAt: new Date().toISOString(),
    };
    return putRecord(STORE_NAMES.recordingFiles, record);
  },

  async updateRecordingFile(record: RecordingFile): Promise<RecordingFile> {
    return putRecord(STORE_NAMES.recordingFiles, record);
  },

  async deleteRecordingFile(recordingId: string): Promise<void> {
    await Promise.all([
      deleteRecord(STORE_NAMES.recordingFiles, recordingId),
      deleteRecord(STORE_NAMES.retainedMediaBlobs, recordingId),
    ]);
  },

  async saveRetainedMediaBlob(input: {
    recordingId: string;
    meetingId: string;
    fileName: string;
    mimeType: string;
    sizeBytes: number;
    blob: Blob;
  }): Promise<RetainedMediaBlob> {
    const record: RetainedMediaBlob = {
      id: input.recordingId,
      meetingId: input.meetingId,
      fileName: input.fileName,
      mimeType: input.mimeType,
      sizeBytes: input.sizeBytes,
      blob: input.blob,
      savedAt: new Date().toISOString(),
    };
    return putRecord(STORE_NAMES.retainedMediaBlobs, record);
  },

  async getRetainedMediaBlob(
    recordingId: string
  ): Promise<RetainedMediaBlob | null> {
    return getRecordById(STORE_NAMES.retainedMediaBlobs, recordingId);
  },

  async listRetainedMediaBlobsByMeeting(
    meetingId: string
  ): Promise<RetainedMediaBlob[]> {
    return getRecordsByIndex(STORE_NAMES.retainedMediaBlobs, 'meetingId', meetingId);
  },

  async deleteRetainedMediaBlob(recordingId: string): Promise<void> {
    await deleteRecord(STORE_NAMES.retainedMediaBlobs, recordingId);
    const rec = await getRecordById(STORE_NAMES.recordingFiles, recordingId);
    if (rec) {
      await putRecord(STORE_NAMES.recordingFiles, {
        ...rec,
        retainedLocally: false,
      });
    }
  },

  async addTranscriptSegment(input: {
    id?: string;
    meetingId: string;
    participantId: string | null;
    speakerName: string;
    timestampSeconds: number;
    text: string;
    source?: 'manual_live' | 'manual_edit' | 'live_provider' | 'recorded_import';
    status?: 'partial' | 'final';
    provider?: TranscriptSegment['provider'];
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
  }): Promise<TranscriptSegment> {
    const now = new Date().toISOString();
    const segment: TranscriptSegment = {
      id: input.id || createId('seg'),
      meetingId: input.meetingId,
      participantId: input.participantId,
      speakerName: input.speakerName.trim(),
      timestampSeconds: Math.max(0, Math.floor(input.timestampSeconds)),
      text: input.text.trim(),
      source: input.source ?? 'manual_live',
      ...(input.status ? { status: input.status } : {}),
      ...(input.provider ? { provider: input.provider } : {}),
      ...(input.recordedProvider ? { recordedProvider: input.recordedProvider } : {}),
      ...(input.sourceFileId ? { sourceFileId: input.sourceFileId } : {}),
      ...(input.chunkId ? { chunkId: input.chunkId } : {}),
      ...(typeof input.fileOffsetMs === 'number'
        ? { fileOffsetMs: input.fileOffsetMs }
        : {}),
      ...(typeof input.inFileEndMs === 'number'
        ? { inFileEndMs: input.inFileEndMs }
        : {}),
      ...(typeof input.startMs === 'number' ? { startMs: input.startMs } : {}),
      ...(typeof input.endMs === 'number' ? { endMs: input.endMs } : {}),
      ...(typeof input.timestampsReliable === 'boolean'
        ? { timestampsReliable: input.timestampsReliable }
        : {}),
      ...(typeof input.hasGap === 'boolean' ? { hasGap: input.hasGap } : {}),
      ...(typeof input.inaudible === 'boolean' ? { inaudible: input.inaudible } : {}),
      ...(input.speakerId ? { speakerId: input.speakerId } : {}),
      createdAt: now,
      updatedAt: now,
    };
    return putRecord(STORE_NAMES.transcriptSegments, segment);
  },

  async updateTranscriptSegment(segment: TranscriptSegment): Promise<TranscriptSegment> {
    return putRecord(STORE_NAMES.transcriptSegments, {
      ...segment,
      updatedAt: new Date().toISOString(),
    });
  },

  async deleteTranscriptSegment(segmentId: string): Promise<void> {
    await Promise.all([
      deleteRecord(STORE_NAMES.transcriptSegments, segmentId),
      deleteRecord(STORE_NAMES.segmentEmbeddings, segmentId),
    ]);
  },

  async deleteAllTranscriptSegmentsForMeeting(
    meetingId: string,
    options?: {
      deleteDerivedMinutes?: boolean;
      deleteActionItems?: boolean;
    }
  ): Promise<{
    deletedSegments: number;
    deletedEmbeddings: number;
    deletedMinutes: number;
    deletedActionItems: number;
    preservedActionItems: number;
  }> {
    const [segments, embeddings, minutesList, actions] = await Promise.all([
      getRecordsByIndex(STORE_NAMES.transcriptSegments, 'meetingId', meetingId),
      getRecordsByIndex(STORE_NAMES.segmentEmbeddings, 'meetingId', meetingId),
      getRecordsByIndex(STORE_NAMES.meetingMinutes, 'meetingId', meetingId),
      getRecordsByIndex(STORE_NAMES.actionItems, 'meetingId', meetingId),
    ]);

    const deleteOps: Promise<void>[] = [
      ...segments.map((s) => deleteRecord(STORE_NAMES.transcriptSegments, s.id)),
      ...embeddings.map((e) => deleteRecord(STORE_NAMES.segmentEmbeddings, e.id)),
    ];

    let deletedMinutes = 0;
    if (options?.deleteDerivedMinutes && minutesList.length > 0) {
      deletedMinutes = minutesList.length;
      minutesList.forEach((m) =>
        deleteOps.push(deleteRecord(STORE_NAMES.meetingMinutes, m.id))
      );
    }

    let deletedActionItems = 0;
    let preservedActionItems = actions.length;
    if (options?.deleteActionItems && actions.length > 0) {
      deletedActionItems = actions.length;
      preservedActionItems = 0;
      actions.forEach((a) =>
        deleteOps.push(deleteRecord(STORE_NAMES.actionItems, a.id))
      );
    } else if (options?.deleteDerivedMinutes && actions.length > 0) {
      // Regra: tarefas já cadastradas permanecem como itens independentes no Plano de ação
      actions.forEach((a) => {
        if (a.sourceActionId) {
          deleteOps.push(
            putRecord(STORE_NAMES.actionItems, {
              ...a,
              sourceActionId: null,
              updatedAt: new Date().toISOString(),
            }).then(() => undefined)
          );
        }
      });
    }

    await Promise.all(deleteOps);

    return {
      deletedSegments: segments.length,
      deletedEmbeddings: embeddings.length,
      deletedMinutes,
      deletedActionItems,
      preservedActionItems,
    };
  },

  async saveMinutes(input: {
    meetingId: string;
    existingId?: string;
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
    modelUsed?: string;
    processedInParts?: { totalParts: number; totalSegmentsAnalyzed: number };
    generatedBy: 'manual' | 'server_ai';
  }): Promise<MeetingMinutes> {
    const now = new Date().toISOString();
    const existingList = await getRecordsByIndex(
      STORE_NAMES.meetingMinutes,
      'meetingId',
      input.meetingId
    );
    const existing = existingList[0];

    const normalizedStructuredDecisions = input.structuredDecisions ?? existing?.structuredDecisions;
    const syncedDecisions =
      normalizedStructuredDecisions && normalizedStructuredDecisions.length > 0
        ? normalizedStructuredDecisions.map((d) => d.description.trim()).filter(Boolean)
        : input.decisions.map((d) => d.trim()).filter(Boolean);

    const record: MeetingMinutes = {
      id: existing?.id || input.existingId || createId('min'),
      meetingId: input.meetingId,
      summary: input.summary.trim(),
      decisions: syncedDecisions,
      keyPoints: input.keyPoints.map((k) => k.trim()).filter(Boolean),
      metadataSnapshot: input.metadataSnapshot ?? existing?.metadataSnapshot,
      topicDiscussions: input.topicDiscussions ?? existing?.topicDiscussions ?? [],
      proposals: input.proposals ?? existing?.proposals ?? [],
      structuredDecisions: normalizedStructuredDecisions ?? [],
      referrals: input.referrals ?? existing?.referrals ?? [],
      tasks: input.tasks ?? existing?.tasks ?? [],
      openIssues: input.openIssues ?? existing?.openIssues ?? [],
      gapsAndConflicts: input.gapsAndConflicts ?? existing?.gapsAndConflicts ?? [],
      // Qualquer alteração ou nova geração exige aprovação explícita e volta para 'minuta'
      approvalStatus: 'minuta',
      approvedAt: null,
      approvedBy: null,
      modelUsed: input.modelUsed ?? existing?.modelUsed,
      processedInParts: input.processedInParts ?? existing?.processedInParts,
      generatedBy: input.generatedBy,
      createdAt: existing?.createdAt || now,
      updatedAt: now,
    };

    return putRecord(STORE_NAMES.meetingMinutes, record);
  },

  async approveMinutes(meetingId: string, approvedBy?: string): Promise<MeetingMinutes> {
    const existingList = await getRecordsByIndex(
      STORE_NAMES.meetingMinutes,
      'meetingId',
      meetingId
    );
    const existing = existingList[0];
    if (!existing) {
      throw new Error('Nenhuma minuta de ata encontrada para aprovação.');
    }
    const now = new Date().toISOString();
    const updated: MeetingMinutes = {
      ...existing,
      approvalStatus: 'aprovada',
      approvedAt: now,
      approvedBy: approvedBy?.trim() || null,
      updatedAt: now,
    };
    return putRecord(STORE_NAMES.meetingMinutes, updated);
  },

  async linkApprovedTaskToMinutes(
    meetingId: string,
    taskId: string,
    actionItemId: string
  ): Promise<MeetingMinutes | null> {
    const existingList = await getRecordsByIndex(
      STORE_NAMES.meetingMinutes,
      'meetingId',
      meetingId
    );
    const existing = existingList[0];
    if (!existing || !Array.isArray(existing.tasks)) return null;

    const updatedTasks = existing.tasks.map((task) =>
      task.id === taskId ? { ...task, approvedActionItemId: actionItemId } : task
    );
    return putRecord(STORE_NAMES.meetingMinutes, {
      ...existing,
      tasks: updatedTasks,
    });
  },

  async deleteMinutes(minutesId: string): Promise<void> {
    return deleteRecord(STORE_NAMES.meetingMinutes, minutesId);
  },

  async deleteMinutesWithOptions(
    meetingId: string,
    options?: {
      deleteLinkedActionItems?: boolean;
    }
  ): Promise<{
    deletedMinutes: number;
    deletedActionItems: number;
    preservedActionItems: number;
  }> {
    const [minutesList, actions] = await Promise.all([
      getRecordsByIndex(STORE_NAMES.meetingMinutes, 'meetingId', meetingId),
      getRecordsByIndex(STORE_NAMES.actionItems, 'meetingId', meetingId),
    ]);

    const ops: Promise<void>[] = minutesList.map((m) =>
      deleteRecord(STORE_NAMES.meetingMinutes, m.id)
    );

    let deletedActionItems = 0;
    let preservedActionItems = actions.length;

    if (options?.deleteLinkedActionItems && actions.length > 0) {
      deletedActionItems = actions.length;
      preservedActionItems = 0;
      actions.forEach((a) => ops.push(deleteRecord(STORE_NAMES.actionItems, a.id)));
    } else if (actions.length > 0) {
      // Regra explícita: preserva tarefas já cadastradas desvinculando apenas sourceActionId da minuta removida
      const now = new Date().toISOString();
      actions.forEach((a) => {
        if (a.sourceActionId) {
          ops.push(
            putRecord(STORE_NAMES.actionItems, {
              ...a,
              sourceActionId: null,
              updatedAt: now,
            }).then(() => undefined)
          );
        }
      });
    }

    await Promise.all(ops);

    return {
      deletedMinutes: minutesList.length,
      deletedActionItems,
      preservedActionItems,
    };
  },

  async clearDerivedDataForMeeting(
    meetingId: string,
    options: {
      deleteMinutes: boolean;
      deleteEmbeddings: boolean;
      deleteRetainedAudio: boolean;
      deleteActionItems: boolean;
    }
  ): Promise<{
    deletedMinutes: number;
    deletedEmbeddings: number;
    deletedRetainedAudio: number;
    deletedActionItems: number;
    preservedActionItems: number;
  }> {
    const [minutesList, embeddings, retainedBlobs, recordings, actions] =
      await Promise.all([
        getRecordsByIndex(STORE_NAMES.meetingMinutes, 'meetingId', meetingId),
        getRecordsByIndex(STORE_NAMES.segmentEmbeddings, 'meetingId', meetingId),
        getRecordsByIndex(STORE_NAMES.retainedMediaBlobs, 'meetingId', meetingId),
        getRecordsByIndex(STORE_NAMES.recordingFiles, 'meetingId', meetingId),
        getRecordsByIndex(STORE_NAMES.actionItems, 'meetingId', meetingId),
      ]);

    const ops: Promise<void>[] = [];
    let deletedMinutes = 0;
    let deletedEmbeddings = 0;
    let deletedRetainedAudio = 0;
    let deletedActionItems = 0;
    let preservedActionItems = actions.length;

    if (options.deleteMinutes && minutesList.length > 0) {
      deletedMinutes = minutesList.length;
      minutesList.forEach((m) =>
        ops.push(deleteRecord(STORE_NAMES.meetingMinutes, m.id))
      );
    }

    if (options.deleteEmbeddings && embeddings.length > 0) {
      deletedEmbeddings = embeddings.length;
      embeddings.forEach((e) =>
        ops.push(deleteRecord(STORE_NAMES.segmentEmbeddings, e.id))
      );
    }

    if (options.deleteRetainedAudio && retainedBlobs.length > 0) {
      deletedRetainedAudio = retainedBlobs.length;
      retainedBlobs.forEach((b) =>
        ops.push(deleteRecord(STORE_NAMES.retainedMediaBlobs, b.id))
      );
      recordings.forEach((rec) => {
        if (rec.retainedLocally) {
          ops.push(
            putRecord(STORE_NAMES.recordingFiles, {
              ...rec,
              retainedLocally: false,
            }).then(() => undefined)
          );
        }
      });
    }

    if (options.deleteActionItems && actions.length > 0) {
      deletedActionItems = actions.length;
      preservedActionItems = 0;
      actions.forEach((a) =>
        ops.push(deleteRecord(STORE_NAMES.actionItems, a.id))
      );
    } else if (options.deleteMinutes && actions.length > 0) {
      const now = new Date().toISOString();
      actions.forEach((a) => {
        if (a.sourceActionId) {
          ops.push(
            putRecord(STORE_NAMES.actionItems, {
              ...a,
              sourceActionId: null,
              updatedAt: now,
            }).then(() => undefined)
          );
        }
      });
    }

    await Promise.all(ops);

    return {
      deletedMinutes,
      deletedEmbeddings,
      deletedRetainedAudio,
      deletedActionItems,
      preservedActionItems,
    };
  },

  async listAllMinutes(): Promise<MeetingMinutes[]> {
    return getAllRecords(STORE_NAMES.meetingMinutes);
  },

  async listActionItems(): Promise<ActionItem[]> {
    const items = await getAllRecords(STORE_NAMES.actionItems);
    return items.sort((a, b) => {
      if (a.status === 'completed' && b.status !== 'completed') return 1;
      if (a.status !== 'completed' && b.status === 'completed') return -1;
      return (a.dueDate || '9999-12-31').localeCompare(b.dueDate || '9999-12-31');
    });
  },

  async saveActionItem(input: {
    id?: string;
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
    createdAt?: string;
  }): Promise<ActionItem> {
    const now = new Date().toISOString();
    const existing = input.id
      ? await getRecordById(STORE_NAMES.actionItems, input.id)
      : null;

    const normalizedDueDate =
      typeof input.dueDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(input.dueDate.trim())
        ? input.dueDate.trim()
        : null;

    const record: ActionItem = {
      id: existing?.id || input.id || createId('act'),
      meetingId: input.meetingId,
      sourceActionId:
        input.sourceActionId !== undefined
          ? input.sourceActionId
          : (existing?.sourceActionId ?? null),
      assigneeParticipantId: input.assigneeParticipantId,
      assigneeName: input.assigneeName.trim() || 'a definir',
      title: input.title.trim(),
      description: input.description.trim(),
      dueDate: normalizedDueDate,
      dueDateRaw:
        input.dueDateRaw !== undefined
          ? input.dueDateRaw
          : (existing?.dueDateRaw ?? null),
      evidenceSegmentIds:
        input.evidenceSegmentIds ?? existing?.evidenceSegmentIds ?? [],
      priority: input.priority,
      status: input.status,
      createdAt: existing?.createdAt || input.createdAt || now,
      updatedAt: now,
    };

    return putRecord(STORE_NAMES.actionItems, record);
  },

  async saveActionItemIdempotent(input: {
    meetingId: string;
    sourceActionId: string;
    assigneeParticipantId: string | null;
    assigneeName: string;
    title: string;
    description: string;
    dueDate: string | null;
    dueDateRaw?: string | null;
    evidenceSegmentIds?: string[];
    priority: ActionPriority;
    status: ActionStatus;
  }): Promise<{ item: ActionItem; created: boolean; duplicatePrevented: boolean }> {
    const cleanSourceId = input.sourceActionId.trim();
    if (cleanSourceId) {
      const existingForMeeting = await getRecordsByIndex(
        STORE_NAMES.actionItems,
        'meetingId',
        input.meetingId
      );
      const duplicate = existingForMeeting.find(
        (a) => a.sourceActionId === cleanSourceId
      );
      if (duplicate) {
        await this.linkApprovedTaskToMinutes(input.meetingId, cleanSourceId, duplicate.id);
        return {
          item: duplicate,
          created: false,
          duplicatePrevented: true,
        };
      }
    }

    const created = await this.saveActionItem({
      ...input,
      sourceActionId: cleanSourceId || null,
    });
    if (cleanSourceId) {
      await this.linkApprovedTaskToMinutes(input.meetingId, cleanSourceId, created.id);
    }
    return {
      item: created,
      created: true,
      duplicatePrevented: false,
    };
  },

  async deleteActionItem(actionId: string): Promise<void> {
    const existing = await getRecordById(STORE_NAMES.actionItems, actionId);
    await deleteRecord(STORE_NAMES.actionItems, actionId);
    if (existing?.meetingId) {
      const minutesList = await getRecordsByIndex(
        STORE_NAMES.meetingMinutes,
        'meetingId',
        existing.meetingId
      );
      const min = minutesList[0];
      if (min && Array.isArray(min.tasks)) {
        const hasLink = min.tasks.some((t) => t.approvedActionItemId === actionId);
        if (hasLink) {
          await putRecord(STORE_NAMES.meetingMinutes, {
            ...min,
            tasks: min.tasks.map((t) =>
              t.approvedActionItemId === actionId
                ? { ...t, approvedActionItemId: null }
                : t
            ),
          });
        }
      }
    }
  },

  async listCalendarEvents(): Promise<CalendarEvent[]> {
    const events = await getAllRecords(STORE_NAMES.calendarEvents);
    return events.sort((a, b) =>
      (a.startAt || '9999-12-31').localeCompare(b.startAt || '9999-12-31')
    );
  },

  async saveCalendarEvent(input: {
    id?: string;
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
  }): Promise<CalendarEvent> {
    const now = new Date().toISOString();
    const existing = input.id
      ? await getRecordById(STORE_NAMES.calendarEvents, input.id)
      : null;

    const record: CalendarEvent = {
      id: existing?.id || input.id || createId('evt'),
      meetingId: input.meetingId,
      sourceActionId:
        input.sourceActionId !== undefined
          ? input.sourceActionId
          : (existing?.sourceActionId ?? null),
      title: input.title.trim(),
      description: input.description.trim(),
      startAt: input.startAt || null,
      endAt: input.endAt || null,
      locationOrLink: input.locationOrLink.trim(),
      modality: input.modality,
      assigneeName:
        input.assigneeName !== undefined
          ? (input.assigneeName?.trim() || null)
          : (existing?.assigneeName ?? null),
      participantIds: input.participantIds,
      status: input.status,
      createdAt: existing?.createdAt || now,
      updatedAt: now,
    };

    return putRecord(STORE_NAMES.calendarEvents, record);
  },

  async saveCalendarEventIdempotent(input: {
    meetingId: string | null;
    sourceActionId: string;
    title: string;
    description: string;
    startAt: string | null;
    endAt: string | null;
    locationOrLink: string;
    modality: MeetingModality;
    assigneeName?: string | null;
    participantIds: string[];
    status: CalendarEventStatus;
  }): Promise<{ event: CalendarEvent; created: boolean; duplicatePrevented: boolean }> {
    const cleanSourceId = input.sourceActionId.trim();
    if (cleanSourceId) {
      const allEvents = await getAllRecords(STORE_NAMES.calendarEvents);
      const duplicate = allEvents.find(
        (ev) =>
          (ev.meetingId ?? null) === (input.meetingId ?? null) &&
          ev.sourceActionId === cleanSourceId
      );
      if (duplicate) {
        return {
          event: duplicate,
          created: false,
          duplicatePrevented: true,
        };
      }
    }

    const created = await this.saveCalendarEvent({
      ...input,
      sourceActionId: cleanSourceId || null,
    });
    return {
      event: created,
      created: true,
      duplicatePrevented: false,
    };
  },

  async deleteCalendarEvent(eventId: string): Promise<void> {
    return deleteRecord(STORE_NAMES.calendarEvents, eventId);
  },

  async listAllParticipants(): Promise<Participant[]> {
    return getAllRecords(STORE_NAMES.participants);
  },

  async listAllTranscriptSegments(): Promise<TranscriptSegment[]> {
    return getAllRecords(STORE_NAMES.transcriptSegments);
  },

  async listAllSegmentEmbeddings(): Promise<SegmentEmbedding[]> {
    return getAllRecords(STORE_NAMES.segmentEmbeddings);
  },

  async saveSegmentEmbedding(record: SegmentEmbedding): Promise<SegmentEmbedding> {
    return putRecord(STORE_NAMES.segmentEmbeddings, record);
  },

  async deleteSegmentEmbedding(segmentId: string): Promise<void> {
    return deleteRecord(STORE_NAMES.segmentEmbeddings, segmentId);
  },

  async getProviderSettings(): Promise<ProviderSettings> {
    const existing = await getRecordById(STORE_NAMES.providerSettings, 'default');
    if (existing) {
      return {
        ...DEFAULT_PROVIDER_SETTINGS,
        ...existing,
      };
    }
    await putRecord(STORE_NAMES.providerSettings, DEFAULT_PROVIDER_SETTINGS);
    return DEFAULT_PROVIDER_SETTINGS;
  },

  async saveProviderSettings(
    partial: Partial<Omit<ProviderSettings, 'id' | 'providerName'>>
  ): Promise<ProviderSettings> {
    const current = await this.getProviderSettings();
    const updated: ProviderSettings = {
      ...current,
      ...partial,
      id: 'default',
      providerName: 'google_gemini_server',
      updatedAt: new Date().toISOString(),
    };
    return putRecord(STORE_NAMES.providerSettings, updated);
  },

  async getDashboardData(): Promise<{
    metrics: DashboardMetrics;
    recentMeetings: Meeting[];
    pendingActions: ActionItem[];
    upcomingEvents: CalendarEvent[];
  }> {
    const [meetings, participants, segments, actionItems, events] = await Promise.all([
      this.listMeetings(),
      getAllRecords(STORE_NAMES.participants),
      getAllRecords(STORE_NAMES.transcriptSegments),
      this.listActionItems(),
      this.listCalendarEvents(),
    ]);

    const nowIso = new Date().toISOString();

    const completedMeetings = meetings.filter((m) => m.status === 'completed').length;
    const activeOrScheduledMeetings = meetings.filter(
      (m) => m.status === 'scheduled' || m.status === 'in_progress' || m.status === 'paused'
    ).length;
    const totalDurationSeconds = meetings.reduce(
      (acc, m) => acc + (m.durationSeconds || 0),
      0
    );

    const pendingActionItemsList = actionItems.filter((a) => a.status !== 'completed');
    const completedActionItemsCount = actionItems.filter(
      (a) => a.status === 'completed'
    ).length;

    const upcomingEvents = events.filter(
      (ev) => ev.status === 'scheduled' && Boolean(ev.startAt) && ev.startAt! >= nowIso
    );

    return {
      metrics: {
        totalMeetings: meetings.length,
        completedMeetings,
        activeOrScheduledMeetings,
        totalDurationSeconds,
        totalParticipants: participants.length,
        totalTranscriptSegments: segments.length,
        pendingActionItems: pendingActionItemsList.length,
        completedActionItems: completedActionItemsCount,
        upcomingEventsCount: upcomingEvents.length,
      },
      recentMeetings: meetings.slice(0, 6),
      pendingActions: pendingActionItemsList.slice(0, 5),
      upcomingEvents: upcomingEvents.slice(0, 5),
    };
  },

  async exportAllData(): Promise<string> {
    const [
      meetings,
      participants,
      recordings,
      transcriptSegments,
      minutes,
      actionItems,
      calendarEvents,
      settings,
    ] = await Promise.all([
      getAllRecords(STORE_NAMES.meetings),
      getAllRecords(STORE_NAMES.participants),
      getAllRecords(STORE_NAMES.recordingFiles),
      getAllRecords(STORE_NAMES.transcriptSegments),
      getAllRecords(STORE_NAMES.meetingMinutes),
      getAllRecords(STORE_NAMES.actionItems),
      getAllRecords(STORE_NAMES.calendarEvents),
      this.getProviderSettings(),
    ]);

    return JSON.stringify(
      {
        exportedAt: new Date().toISOString(),
        schemaVersion: 1,
        note: 'Backup estruturado sem áudio bruto e sem credenciais/segredos.',
        data: {
          meetings,
          participants,
          recordingFiles: recordings,
          transcriptSegments,
          meetingMinutes: minutes,
          actionItems,
          calendarEvents,
          providerSettings: settings,
        },
      },
      null,
      2
    );
  },

  async resetAllData(): Promise<void> {
    await clearAllStores();
    await putRecord(STORE_NAMES.providerSettings, {
      ...DEFAULT_PROVIDER_SETTINGS,
      updatedAt: new Date().toISOString(),
    });
  },
};
