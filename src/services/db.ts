import type {
  ActionItem,
  CalendarEvent,
  Meeting,
  MeetingMinutes,
  Participant,
  ProviderSettings,
  RecordingFile,
  RetainedMediaBlob,
  SegmentEmbedding,
  TranscriptSegment,
} from '../models';

const DB_NAME = 'meeting_ai_db';
const DB_VERSION = 3;

export const STORE_NAMES = {
  meetings: 'meetings',
  participants: 'participants',
  recordingFiles: 'recordingFiles',
  transcriptSegments: 'transcriptSegments',
  meetingMinutes: 'meetingMinutes',
  actionItems: 'actionItems',
  calendarEvents: 'calendarEvents',
  providerSettings: 'providerSettings',
  retainedMediaBlobs: 'retainedMediaBlobs',
  segmentEmbeddings: 'segmentEmbeddings',
} as const;

export type StoreName = (typeof STORE_NAMES)[keyof typeof STORE_NAMES];

export interface StoreRecordMap {
  meetings: Meeting;
  participants: Participant;
  recordingFiles: RecordingFile;
  transcriptSegments: TranscriptSegment;
  meetingMinutes: MeetingMinutes;
  actionItems: ActionItem;
  calendarEvents: CalendarEvent;
  providerSettings: ProviderSettings;
  retainedMediaBlobs: RetainedMediaBlob;
  segmentEmbeddings: SegmentEmbedding;
}

let dbPromise: Promise<IDBDatabase> | null = null;

function isIndexedDbAvailable(): boolean {
  return typeof window !== 'undefined' && 'indexedDB' in window;
}

export function openDatabase(): Promise<IDBDatabase> {
  if (!isIndexedDbAvailable()) {
    return Promise.reject(
      new Error('IndexedDB não está disponível neste navegador para persistência local.')
    );
  }

  if (dbPromise) {
    return dbPromise;
  }

  dbPromise = new Promise((resolve, reject) => {
    const request = window.indexedDB.open(DB_NAME, DB_VERSION);

    request.onupgradeneeded = () => {
      const db = request.result;

      if (!db.objectStoreNames.contains(STORE_NAMES.meetings)) {
        const store = db.createObjectStore(STORE_NAMES.meetings, { keyPath: 'id' });
        store.createIndex('scheduledAt', 'scheduledAt', { unique: false });
        store.createIndex('status', 'status', { unique: false });
      }

      if (!db.objectStoreNames.contains(STORE_NAMES.participants)) {
        const store = db.createObjectStore(STORE_NAMES.participants, { keyPath: 'id' });
        store.createIndex('meetingId', 'meetingId', { unique: false });
      }

      if (!db.objectStoreNames.contains(STORE_NAMES.recordingFiles)) {
        const store = db.createObjectStore(STORE_NAMES.recordingFiles, { keyPath: 'id' });
        store.createIndex('meetingId', 'meetingId', { unique: false });
      }

      if (!db.objectStoreNames.contains(STORE_NAMES.transcriptSegments)) {
        const store = db.createObjectStore(STORE_NAMES.transcriptSegments, { keyPath: 'id' });
        store.createIndex('meetingId', 'meetingId', { unique: false });
      }

      if (!db.objectStoreNames.contains(STORE_NAMES.meetingMinutes)) {
        const store = db.createObjectStore(STORE_NAMES.meetingMinutes, { keyPath: 'id' });
        store.createIndex('meetingId', 'meetingId', { unique: true });
      }

      if (!db.objectStoreNames.contains(STORE_NAMES.actionItems)) {
        const store = db.createObjectStore(STORE_NAMES.actionItems, { keyPath: 'id' });
        store.createIndex('meetingId', 'meetingId', { unique: false });
        store.createIndex('status', 'status', { unique: false });
      }

      if (!db.objectStoreNames.contains(STORE_NAMES.calendarEvents)) {
        const store = db.createObjectStore(STORE_NAMES.calendarEvents, { keyPath: 'id' });
        store.createIndex('meetingId', 'meetingId', { unique: false });
        store.createIndex('startAt', 'startAt', { unique: false });
      }

      if (!db.objectStoreNames.contains(STORE_NAMES.providerSettings)) {
        db.createObjectStore(STORE_NAMES.providerSettings, { keyPath: 'id' });
      }

      if (!db.objectStoreNames.contains(STORE_NAMES.retainedMediaBlobs)) {
        const store = db.createObjectStore(STORE_NAMES.retainedMediaBlobs, {
          keyPath: 'id',
        });
        store.createIndex('meetingId', 'meetingId', { unique: false });
      }

      if (!db.objectStoreNames.contains(STORE_NAMES.segmentEmbeddings)) {
        const store = db.createObjectStore(STORE_NAMES.segmentEmbeddings, {
          keyPath: 'id',
        });
        store.createIndex('meetingId', 'meetingId', { unique: false });
      }
    };

    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => {
        db.close();
        dbPromise = null;
      };
      resolve(db);
    };

    request.onerror = () => {
      dbPromise = null;
      reject(
        new Error(
          request.error?.message || 'Erro ao abrir o banco local IndexedDB.'
        )
      );
    };
  });

  return dbPromise;
}

export async function getAllRecords<K extends StoreName>(
  storeName: K
): Promise<Array<StoreRecordMap[K]>> {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readonly');
    const store = tx.objectStore(storeName);
    const req = store.getAll();

    req.onsuccess = () => resolve((req.result || []) as Array<StoreRecordMap[K]>);
    req.onerror = () =>
      reject(new Error(req.error?.message || `Falha ao listar ${storeName}.`));
  });
}

export async function getRecordById<K extends StoreName>(
  storeName: K,
  id: string
): Promise<StoreRecordMap[K] | null> {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readonly');
    const store = tx.objectStore(storeName);
    const req = store.get(id);

    req.onsuccess = () => resolve((req.result as StoreRecordMap[K]) || null);
    req.onerror = () =>
      reject(new Error(req.error?.message || `Falha ao buscar registro em ${storeName}.`));
  });
}

export async function getRecordsByIndex<K extends StoreName>(
  storeName: K,
  indexName: string,
  value: IDBValidKey
): Promise<Array<StoreRecordMap[K]>> {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readonly');
    const store = tx.objectStore(storeName);
    const index = store.index(indexName);
    const req = index.getAll(value);

    req.onsuccess = () => resolve((req.result || []) as Array<StoreRecordMap[K]>);
    req.onerror = () =>
      reject(
        new Error(
          req.error?.message || `Falha ao consultar índice ${indexName} em ${storeName}.`
        )
      );
  });
}

export async function putRecord<K extends StoreName>(
  storeName: K,
  record: StoreRecordMap[K]
): Promise<StoreRecordMap[K]> {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readwrite');
    const store = tx.objectStore(storeName);
    const req = store.put(record);

    req.onsuccess = () => resolve(record);
    req.onerror = () =>
      reject(new Error(req.error?.message || `Falha ao salvar registro em ${storeName}.`));
  });
}

export async function deleteRecord<K extends StoreName>(
  storeName: K,
  id: string
): Promise<void> {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readwrite');
    const store = tx.objectStore(storeName);
    const req = store.delete(id);

    req.onsuccess = () => resolve();
    req.onerror = () =>
      reject(new Error(req.error?.message || `Falha ao excluir registro em ${storeName}.`));
  });
}

export async function clearAllStores(): Promise<void> {
  const db = await openDatabase();
  const names = Object.values(STORE_NAMES);
  return new Promise((resolve, reject) => {
    const tx = db.transaction(names, 'readwrite');
    names.forEach((name) => {
      tx.objectStore(name).clear();
    });
    tx.oncomplete = () => resolve();
    tx.onerror = () =>
      reject(new Error(tx.error?.message || 'Falha ao limpar banco local.'));
  });
}
