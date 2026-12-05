import type {
  Meeting,
  MeetingBundle,
  MeetingMinutes,
  MeetingModality,
  MeetingStatus,
  Participant,
  RagRetrievalMode,
  RagRetrievedPassage,
  SegmentEmbedding,
  TranscriptSegment,
} from '../models';
import { aiService, type AuthorizedWorkspacePayload } from './aiService';
import { meetingService } from './meetingService';

export interface RagScopeFilters {
  meetingId: string | 'all';
  modality: 'all' | MeetingModality;
  status: 'all' | MeetingStatus;
  fromDate: string;
  toDate: string;
  speakerOrParticipant: string;
}

export interface RagPreparationResult {
  scopedMeetings: Meeting[];
  authorizedWorkspace: AuthorizedWorkspacePayload;
  focusedBundle: MeetingBundle | null;
  retrievedPassages: RagRetrievedPassage[];
  usedVectorSearch: boolean;
  indexedSegmentsInScope: number;
  totalSegmentsInScope: number;
  fallbackNote: string | null;
}

const PT_BR_STOPWORDS = new Set([
  'a',
  'as',
  'o',
  'os',
  'e',
  'ou',
  'de',
  'da',
  'do',
  'das',
  'dos',
  'em',
  'na',
  'no',
  'nas',
  'nos',
  'um',
  'uma',
  'uns',
  'umas',
  'ao',
  'aos',
  'com',
  'sem',
  'por',
  'para',
  'pra',
  'que',
  'quem',
  'qual',
  'quais',
  'quando',
  'onde',
  'como',
  'se',
  'sua',
  'seu',
  'suas',
  'seus',
  'meu',
  'minha',
  'meus',
  'minhas',
  'este',
  'esta',
  'estes',
  'estas',
  'esse',
  'essa',
  'esses',
  'essas',
  'isso',
  'isto',
  'aquilo',
  'foi',
  'ser',
  'sao',
  'era',
  'tem',
  'ter',
  'tinha',
  'sobre',
  'entre',
  'mais',
  'mas',
  'tambem',
  'ja',
  'nao',
  'sim',
  'sobre',
  'pelo',
  'pela',
  'pelos',
  'pelas',
  'dos',
  'das',
  'aqui',
  'ali',
  'la',
  'vc',
  'voce',
  'voces',
  'ele',
  'ela',
  'eles',
  'elas',
  'nos',
]);

export function normalizePortugueseText(text: string): string {
  return text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
}

export function tokenizePortuguese(text: string): string[] {
  const norm = normalizePortugueseText(text);
  const rawTokens = norm.split(/[^a-z0-9]+/).filter(Boolean);
  return rawTokens.filter(
    (tok) => tok.length >= 2 && !PT_BR_STOPWORDS.has(tok)
  );
}

export function computeSegmentContentHash(seg: Pick<TranscriptSegment, 'speakerName' | 'text'>): string {
  const payload = `${seg.speakerName.trim()}::${seg.text.trim()}`;
  let hash = 2166136261;
  for (let i = 0; i < payload.length; i++) {
    hash ^= payload.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return `fnv_${(hash >>> 0).toString(16)}`;
}

function cosineSimilarity(a: number[], b: number[]): number {
  if (a.length === 0 || a.length !== b.length) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  const denom = Math.sqrt(normA) * Math.sqrt(normB);
  return denom > 0 ? dot / denom : 0;
}

function filterScopedMeetings(params: {
  meetings: Meeting[];
  participants: Participant[];
  segments: TranscriptSegment[];
  scope: RagScopeFilters;
}): Meeting[] {
  const { meetings, participants, segments, scope } = params;
  const speakerNorm = normalizePortugueseText(scope.speakerOrParticipant.trim());

  const participantsByMeeting = new Map<string, Participant[]>();
  for (const p of participants) {
    const arr = participantsByMeeting.get(p.meetingId) ?? [];
    arr.push(p);
    participantsByMeeting.set(p.meetingId, arr);
  }

  const speakersByMeeting = new Map<string, string[]>();
  for (const s of segments) {
    if (s.status === 'partial') continue;
    const arr = speakersByMeeting.get(s.meetingId) ?? [];
    if (s.speakerName) arr.push(s.speakerName);
    speakersByMeeting.set(s.meetingId, arr);
  }

  return meetings.filter((m) => {
    if (scope.meetingId !== 'all' && m.id !== scope.meetingId) return false;
    if (scope.modality !== 'all' && m.modality !== scope.modality) return false;
    if (scope.status !== 'all' && m.status !== scope.status) return false;

    const meetingDateOnly = m.scheduledAt ? m.scheduledAt.slice(0, 10) : '';
    if (scope.fromDate && (!meetingDateOnly || meetingDateOnly < scope.fromDate)) {
      return false;
    }
    if (scope.toDate && (!meetingDateOnly || meetingDateOnly > scope.toDate)) {
      return false;
    }

    if (speakerNorm) {
      const mParts = participantsByMeeting.get(m.id) ?? [];
      const mSpeakers = speakersByMeeting.get(m.id) ?? [];
      const hasMatch =
        mParts.some((p) => normalizePortugueseText(p.name).includes(speakerNorm)) ||
        mSpeakers.some((sp) => normalizePortugueseText(sp).includes(speakerNorm));
      if (!hasMatch) return false;
    }

    return true;
  });
}

function scoreLexicalText(params: {
  queryTokens: string[];
  queryNorm: string;
  docTokens: string[];
  docNorm: string;
  idfMap: Map<string, number>;
  avgDocLen: number;
  metadataNorm?: string;
}): number {
  const {
    queryTokens,
    queryNorm,
    docTokens,
    docNorm,
    idfMap,
    avgDocLen,
    metadataNorm = '',
  } = params;
  if (queryTokens.length === 0 && !queryNorm) return 0;

  const tfMap = new Map<string, number>();
  for (const tok of docTokens) {
    tfMap.set(tok, (tfMap.get(tok) ?? 0) + 1);
  }

  const k1 = 1.4;
  const b = 0.65;
  const docLen = Math.max(1, docTokens.length);
  let score = 0;
  let matchedDistinct = 0;

  for (const qTok of new Set(queryTokens)) {
    const tf = tfMap.get(qTok) ?? 0;
    if (tf > 0) {
      matchedDistinct += 1;
      const idf = idfMap.get(qTok) ?? 1.0;
      const numerator = tf * (k1 + 1);
      const denominator = tf + k1 * (1 - b + (b * docLen) / Math.max(1, avgDocLen));
      score += idf * (numerator / denominator);
    } else if (docNorm.includes(qTok)) {
      matchedDistinct += 0.6;
      score += 0.55;
    }
    if (metadataNorm && metadataNorm.includes(qTok)) {
      score += 0.4;
    }
  }

  // Bônus por correspondência de frase exata ou bigramas consecutivos
  if (queryNorm.length >= 4 && docNorm.includes(queryNorm)) {
    score += 3.0;
  } else if (queryTokens.length >= 2) {
    for (let i = 0; i < queryTokens.length - 1; i++) {
      const bigram = `${queryTokens[i]} ${queryTokens[i + 1]}`;
      if (docNorm.includes(bigram)) {
        score += 1.25;
      }
    }
  }

  if (queryTokens.length > 1 && matchedDistinct > 1) {
    score += (matchedDistinct / new Set(queryTokens).size) * 1.2;
  }

  return Number(score.toFixed(4));
}

export const ragService = {
  async retrieveRelevantContext(params: {
    query: string;
    scope: RagScopeFilters;
    mode: RagRetrievalMode;
    maxPassages?: number;
  }): Promise<RagPreparationResult> {
    const maxPassages = params.maxPassages ?? 12;
    const [
      allMeetings,
      allParticipants,
      allSegments,
      allMinutes,
      allActions,
      allEvents,
      allEmbeddings,
    ] = await Promise.all([
      meetingService.listMeetings(),
      meetingService.listAllParticipants(),
      meetingService.listAllTranscriptSegments(),
      meetingService.listAllMinutes(),
      meetingService.listActionItems(),
      meetingService.listCalendarEvents(),
      meetingService.listAllSegmentEmbeddings(),
    ]);

    const scopedMeetings = filterScopedMeetings({
      meetings: allMeetings,
      participants: allParticipants,
      segments: allSegments,
      scope: params.scope,
    });

    const allowedMeetingIds = new Set(scopedMeetings.map((m) => m.id));
    const meetingMap = new Map<string, Meeting>(
      scopedMeetings.map((m) => [m.id, m])
    );

    const minutesByMeeting = new Map<string, MeetingMinutes>();
    for (const min of allMinutes) {
      if (allowedMeetingIds.has(min.meetingId)) {
        minutesByMeeting.set(min.meetingId, min);
      }
    }

    const speakerFilterNorm = normalizePortugueseText(
      params.scope.speakerOrParticipant.trim()
    );

    const scopedFinalSegments = allSegments.filter((seg) => {
      if (!allowedMeetingIds.has(seg.meetingId)) return false;
      if (seg.status === 'partial') return false;
      if (
        speakerFilterNorm &&
        params.scope.meetingId === 'all' &&
        !normalizePortugueseText(seg.speakerName).includes(speakerFilterNorm)
      ) {
        // Ainda permite se participante da reunião casar, mas priorizamos segmentos do escopo
        return true;
      }
      return true;
    });

    const segmentCountByMeeting = new Map<string, number>();
    for (const seg of scopedFinalSegments) {
      segmentCountByMeeting.set(
        seg.meetingId,
        (segmentCountByMeeting.get(seg.meetingId) ?? 0) + 1
      );
    }

    // Verifica embeddings válidos (hash atualizado) no escopo
    const embeddingMap = new Map<string, SegmentEmbedding>();
    for (const emb of allEmbeddings) {
      if (allowedMeetingIds.has(emb.meetingId)) {
        embeddingMap.set(emb.id, emb);
      }
    }

    let validIndexedCount = 0;
    const validVectorBySegmentId = new Map<string, number[]>();
    for (const seg of scopedFinalSegments) {
      const emb = embeddingMap.get(seg.id);
      if (emb && emb.contentHash === computeSegmentContentHash(seg) && emb.vector.length > 0) {
        validIndexedCount += 1;
        validVectorBySegmentId.set(seg.id, emb.vector);
      }
    }

    // Construção de índice lexical (BM25 simplificado)
    const queryNorm = normalizePortugueseText(params.query.trim());
    const queryTokens = tokenizePortuguese(params.query);

    const docEntries = scopedFinalSegments.map((seg) => {
      const meeting = meetingMap.get(seg.meetingId)!;
      const metaText = `${meeting.title} ${meeting.objective} ${meeting.agendaItems.join(' ')} ${seg.speakerName}`;
      const docTokens = tokenizePortuguese(`${seg.speakerName} ${seg.text}`);
      const docNorm = normalizePortugueseText(`${seg.speakerName} ${seg.text}`);
      const metadataNorm = normalizePortugueseText(metaText);
      return {
        seg,
        meeting,
        docTokens,
        docNorm,
        metadataNorm,
      };
    });

    const dfMap = new Map<string, number>();
    let totalDocLen = 0;
    for (const doc of docEntries) {
      totalDocLen += Math.max(1, doc.docTokens.length);
      for (const tok of new Set(doc.docTokens)) {
        dfMap.set(tok, (dfMap.get(tok) ?? 0) + 1);
      }
    }
    const avgDocLen = docEntries.length > 0 ? totalDocLen / docEntries.length : 1;
    const N = Math.max(1, docEntries.length);
    const idfMap = new Map<string, number>();
    for (const [tok, df] of dfMap.entries()) {
      idfMap.set(tok, Math.log(1 + (N - df + 0.5) / (df + 0.5)));
    }

    const lexicalScored = docEntries.map((doc) => {
      let lexScore = scoreLexicalText({
        queryTokens,
        queryNorm,
        docTokens: doc.docTokens,
        docNorm: doc.docNorm,
        idfMap,
        avgDocLen,
        metadataNorm: doc.metadataNorm,
      });

      if (
        speakerFilterNorm &&
        normalizePortugueseText(doc.seg.speakerName).includes(speakerFilterNorm)
      ) {
        lexScore += 0.6;
      }

      return {
        doc,
        lexScore,
      };
    });

    // Busca vetorial opcional quando modo híbrido está ativo e há embeddings válidos
    let usedVectorSearch = false;
    let fallbackNote: string | null = null;
    const cosineBySegmentId = new Map<string, number>();

    if (params.mode === 'hybrid') {
      if (validVectorBySegmentId.size === 0) {
        fallbackNote =
          'Nenhum embedding vetorial indexado para o escopo atual; usando recuperação lexical.';
      } else {
        try {
          const embResponse = await aiService.generateEmbeddings([params.query.trim()]);
          const queryVector = embResponse.embeddings[0];
          if (Array.isArray(queryVector) && queryVector.length > 0) {
            usedVectorSearch = true;
            for (const [segId, vec] of validVectorBySegmentId.entries()) {
              cosineBySegmentId.set(segId, cosineSimilarity(queryVector, vec));
            }
          }
        } catch (err) {
          fallbackNote =
            err instanceof Error
              ? `Embeddings indisponíveis (${err.message}); aplicado fallback lexical.`
              : 'Embeddings indisponíveis no momento; aplicado fallback lexical.';
        }
      }
    }

    // Fusão Lexical + Vetorial (Reciprocal Rank Fusion + peso de similaridade)
    const lexicalSorted = [...lexicalScored]
      .filter((x) => x.lexScore > 0)
      .sort((a, b) => b.lexScore - a.lexScore);
    const lexRankMap = new Map<string, number>();
    lexicalSorted.forEach((item, idx) => {
      lexRankMap.set(item.doc.seg.id, idx + 1);
    });

    const vectorSorted = usedVectorSearch
      ? [...docEntries]
          .filter((d) => (cosineBySegmentId.get(d.seg.id) ?? 0) > 0.35)
          .sort(
            (a, b) =>
              (cosineBySegmentId.get(b.seg.id) ?? 0) -
              (cosineBySegmentId.get(a.seg.id) ?? 0)
          )
      : [];
    const vecRankMap = new Map<string, number>();
    vectorSorted.forEach((doc, idx) => {
      vecRankMap.set(doc.seg.id, idx + 1);
    });

    const combinedCandidates = lexicalScored
      .map(({ doc, lexScore }) => {
        const lexRank = lexRankMap.get(doc.seg.id);
        const vecRank = vecRankMap.get(doc.seg.id);
        const cosScore = cosineBySegmentId.get(doc.seg.id) ?? 0;

        let rrfScore = 0;
        if (lexRank) rrfScore += 1 / (30 + lexRank) + Math.min(2, lexScore) * 0.01;
        if (vecRank) rrfScore += 1 / (30 + vecRank) + Math.max(0, cosScore) * 0.02;

        const matchType: RagRetrievedPassage['matchType'] =
          lexRank && vecRank
            ? 'hybrid'
            : vecRank
              ? 'semantic'
              : 'lexical';

        return {
          doc,
          lexScore,
          cosScore,
          finalScore: rrfScore,
          matchType,
        };
      })
      .filter((item) => item.finalScore > 0)
      .sort((a, b) => b.finalScore - a.finalScore);

    let selectedPassages: RagRetrievedPassage[] = combinedCandidates
      .slice(0, maxPassages)
      .map((item) => ({
        segmentId: item.doc.seg.id,
        meetingId: item.doc.meeting.id,
        meetingTitle: item.doc.meeting.title,
        meetingScheduledAt: item.doc.meeting.scheduledAt,
        speakerName: item.doc.seg.speakerName || 'Interlocutor',
        timestampSeconds: item.doc.seg.timestampSeconds,
        text: item.doc.seg.text,
        score: Number(item.finalScore.toFixed(4)),
        matchType: item.matchType,
      }));

    // Se usuário selecionou UMA reunião específica e nenhuma palavra-chave deu match (ex.: "resuma esta reunião"),
    // envia amostra ordenada limitada (máx. 12 trechos) daquela única reunião, nunca do histórico inteiro.
    if (selectedPassages.length === 0 && params.scope.meetingId !== 'all') {
      selectedPassages = scopedFinalSegments
        .sort((a, b) => a.timestampSeconds - b.timestampSeconds)
        .slice(0, maxPassages)
        .map((seg) => {
          const meeting = meetingMap.get(seg.meetingId)!;
          return {
            segmentId: seg.id,
            meetingId: meeting.id,
            meetingTitle: meeting.title,
            meetingScheduledAt: meeting.scheduledAt,
            speakerName: seg.speakerName || 'Interlocutor',
            timestampSeconds: seg.timestampSeconds,
            text: seg.text,
            score: 0.01,
            matchType: 'lexical',
          };
        });
    }

    // Classifica reuniões relevantes para decidir quais atas compactas enviar (nunca envia atas de dezenas de reuniões indiscriminadamente)
    const rankedMeetings = scopedMeetings
      .map((m) => {
        const min = minutesByMeeting.get(m.id);
        const minText = min
          ? `${min.summary} ${min.decisions.join(' ')} ${(min.topicDiscussions ?? []).map((t) => `${t.topic} ${t.summary}`).join(' ')}`
          : '';
        const docStr = `${m.title} ${m.objective} ${m.agendaItems.join(' ')} ${minText}`;
        const mScore = scoreLexicalText({
          queryTokens,
          queryNorm,
          docTokens: tokenizePortuguese(docStr),
          docNorm: normalizePortugueseText(docStr),
          idfMap,
          avgDocLen: 25,
        });
        const passageHit = selectedPassages.some((p) => p.meetingId === m.id) ? 1.5 : 0;
        return {
          meeting: m,
          score: mScore + passageHit,
        };
      })
      .sort((a, b) => b.score - a.score || b.meeting.scheduledAt.localeCompare(a.meeting.scheduledAt));

    const relevantMinutesMeetingIds = new Set<string>();
    if (params.scope.meetingId !== 'all' && allowedMeetingIds.has(params.scope.meetingId)) {
      relevantMinutesMeetingIds.add(params.scope.meetingId);
    }
    for (const item of rankedMeetings.slice(0, 6)) {
      if (minutesByMeeting.has(item.meeting.id)) {
        relevantMinutesMeetingIds.add(item.meeting.id);
      }
    }

    const scopedActionItems = allActions.filter((a) => allowedMeetingIds.has(a.meetingId));
    const scopedEvents = allEvents.filter(
      (ev) => ev.meetingId === null ? params.scope.meetingId === 'all' : allowedMeetingIds.has(ev.meetingId)
    );
    const scopedParticipants = allParticipants.filter((p) =>
      allowedMeetingIds.has(p.meetingId)
    );

    const authorizedWorkspace: AuthorizedWorkspacePayload = {
      meetings: scopedMeetings.map((m) => {
        const min = minutesByMeeting.get(m.id);
        return {
          id: m.id,
          title: m.title,
          objective: m.objective,
          agendaItems: m.agendaItems,
          scheduledAt: m.scheduledAt,
          modality: m.modality,
          status: m.status,
          hasMinutes: Boolean(min),
          minutesStatus: min ? min.approvalStatus ?? 'minuta' : null,
          segmentCount: segmentCountByMeeting.get(m.id) ?? 0,
        };
      }),
      minutes: Array.from(relevantMinutesMeetingIds)
        .map((mId) => {
          const min = minutesByMeeting.get(mId);
          const m = meetingMap.get(mId);
          if (!min || !m) return null;
          return {
            meetingId: m.id,
            meetingTitle: m.title,
            approvalStatus: min.approvalStatus ?? 'minuta',
            summary: min.summary,
            keyPoints: min.keyPoints,
            decisions: min.decisions,
            topicDiscussions: min.topicDiscussions ?? [],
            proposals: min.proposals ?? [],
            structuredDecisions: min.structuredDecisions ?? [],
            referrals: min.referrals ?? [],
            tasks: min.tasks ?? [],
            openIssues: min.openIssues ?? [],
            gapsAndConflicts: min.gapsAndConflicts ?? [],
            updatedAt: min.updatedAt,
          };
        })
        .filter((x): x is NonNullable<typeof x> => x !== null),
      actionItems: scopedActionItems.map((a) => ({
        id: a.id,
        meetingId: a.meetingId,
        meetingTitle: meetingMap.get(a.meetingId)?.title,
        sourceActionId: a.sourceActionId ?? null,
        title: a.title,
        description: a.description,
        assigneeName: a.assigneeName,
        dueDate: a.dueDate,
        priority: a.priority,
        status: a.status,
      })),
      calendarEvents: scopedEvents.map((ev) => ({
        id: ev.id,
        meetingId: ev.meetingId,
        meetingTitle: ev.meetingId ? meetingMap.get(ev.meetingId)?.title ?? null : null,
        sourceActionId: ev.sourceActionId ?? null,
        title: ev.title,
        description: ev.description,
        startAt: ev.startAt,
        endAt: ev.endAt,
        modality: ev.modality,
        locationOrLink: ev.locationOrLink,
        assigneeName: ev.assigneeName ?? null,
        status: ev.status,
      })),
      participants: scopedParticipants.map((p) => ({
        id: p.id,
        meetingId: p.meetingId,
        name: p.name,
        role: p.role,
      })),
    };

    const focusedBundle =
      params.scope.meetingId !== 'all'
        ? await meetingService.getMeetingBundle(params.scope.meetingId)
        : null;

    return {
      scopedMeetings,
      authorizedWorkspace,
      focusedBundle,
      retrievedPassages: selectedPassages,
      usedVectorSearch,
      indexedSegmentsInScope: validIndexedCount,
      totalSegmentsInScope: scopedFinalSegments.length,
      fallbackNote,
    };
  },

  async getEmbeddingCoverage(scope: RagScopeFilters): Promise<{
    indexed: number;
    total: number;
  }> {
    const [allMeetings, allParticipants, allSegments, allEmbeddings] = await Promise.all([
      meetingService.listMeetings(),
      meetingService.listAllParticipants(),
      meetingService.listAllTranscriptSegments(),
      meetingService.listAllSegmentEmbeddings(),
    ]);

    const scopedMeetings = filterScopedMeetings({
      meetings: allMeetings,
      participants: allParticipants,
      segments: allSegments,
      scope,
    });
    const allowedIds = new Set(scopedMeetings.map((m) => m.id));
    const scopedSegs = allSegments.filter(
      (s) => allowedIds.has(s.meetingId) && s.status !== 'partial'
    );
    const embMap = new Map(allEmbeddings.map((e) => [e.id, e]));

    let indexed = 0;
    for (const seg of scopedSegs) {
      const emb = embMap.get(seg.id);
      if (emb && emb.contentHash === computeSegmentContentHash(seg) && emb.vector.length > 0) {
        indexed += 1;
      }
    }

    return { indexed, total: scopedSegs.length };
  },

  async indexEmbeddingsForScope(scope: RagScopeFilters): Promise<{
    newlyIndexed: number;
    indexedTotal: number;
    totalSegments: number;
    model: string;
  }> {
    const [allMeetings, allParticipants, allSegments, allEmbeddings] = await Promise.all([
      meetingService.listMeetings(),
      meetingService.listAllParticipants(),
      meetingService.listAllTranscriptSegments(),
      meetingService.listAllSegmentEmbeddings(),
    ]);

    const scopedMeetings = filterScopedMeetings({
      meetings: allMeetings,
      participants: allParticipants,
      segments: allSegments,
      scope,
    });
    const meetingMap = new Map(scopedMeetings.map((m) => [m.id, m]));
    const allowedIds = new Set(scopedMeetings.map((m) => m.id));
    const scopedSegs = allSegments.filter(
      (s) => allowedIds.has(s.meetingId) && s.status !== 'partial' && s.text.trim().length > 0
    );

    const embMap = new Map(allEmbeddings.map((e) => [e.id, e]));
    const pendingSegments = scopedSegs.filter((seg) => {
      const emb = embMap.get(seg.id);
      return !emb || emb.contentHash !== computeSegmentContentHash(seg) || emb.vector.length === 0;
    });

    let newlyIndexed = 0;
    let modelUsed = 'gemini-embedding-2';
    const BATCH_SIZE = 20;

    for (let i = 0; i < pendingSegments.length; i += BATCH_SIZE) {
      const batch = pendingSegments.slice(i, i + BATCH_SIZE);
      const texts = batch.map((seg) => {
        const m = meetingMap.get(seg.meetingId);
        const speaker = seg.speakerName ? `${seg.speakerName}: ` : '';
        return m ? `[${m.title}] ${speaker}${seg.text}` : `${speaker}${seg.text}`;
      });

      const res = await aiService.generateEmbeddings(texts);
      modelUsed = res.model;

      for (let j = 0; j < batch.length; j++) {
        const seg = batch[j];
        const vec = res.embeddings[j];
        if (Array.isArray(vec) && vec.length > 0) {
          await meetingService.saveSegmentEmbedding({
            id: seg.id,
            meetingId: seg.meetingId,
            model: res.model,
            contentHash: computeSegmentContentHash(seg),
            vector: vec,
            updatedAt: new Date().toISOString(),
          });
          newlyIndexed += 1;
        }
      }
    }

    const updatedCoverage = await this.getEmbeddingCoverage(scope);
    return {
      newlyIndexed,
      indexedTotal: updatedCoverage.indexed,
      totalSegments: updatedCoverage.total,
      model: modelUsed,
    };
  },
};
