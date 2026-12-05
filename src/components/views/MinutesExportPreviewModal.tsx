import { useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  Eye,
  FileCode2,
  FileText,
  Printer,
  X,
} from 'lucide-react';
import {
  downloadBlobFile,
  exportMinutesAsDocxBlob,
  renderMinutesToMarkdown,
  slugifyFileName,
  type MinutesExportData,
} from '../../utils/exportMinutes';
import { downloadTextFile } from '../../utils/exportTranscript';

interface MinutesExportPreviewModalProps {
  open: boolean;
  data: MinutesExportData | null;
  onClose: () => void;
}

type PreviewTab = 'document' | 'markdown';

export function MinutesPrintSheet({ data }: { data: MinutesExportData }) {
  const combinedActions = [
    ...data.registeredActionItems.map((row) => ({
      ...row,
      originLabel: 'Cadastrada no Plano de ação',
    })),
    ...data.candidateTasks.map((row) => ({
      ...row,
      originLabel: 'Identificada na ata',
    })),
  ];

  return (
    <article className="minutes-print-sheet mx-auto max-w-[820px] bg-white p-8 text-[#111827] shadow-xl rounded-md">
      {/* Faixa explícita de MINUTA — não aprovada quando aplicável */}
      {data.isDraftUnapproved ? (
        <div className="minutes-print-avoid-break mb-6 rounded border-2 border-amber-600 bg-amber-50 px-4 py-3 text-amber-950">
          <p className="text-sm font-bold tracking-wide uppercase">
            {data.approvalBadgeText}
          </p>
          <p className="mt-0.5 text-xs leading-relaxed text-amber-900">
            {data.approvalDetailText}
          </p>
        </div>
      ) : (
        <div className="minutes-print-avoid-break mb-6 rounded border border-emerald-700/40 bg-emerald-50 px-4 py-2.5 text-emerald-950">
          <p className="text-xs font-bold tracking-wide uppercase text-emerald-800">
            {data.approvalBadgeText}
          </p>
          <p className="mt-0.5 text-xs text-emerald-900">{data.approvalDetailText}</p>
        </div>
      )}

      {/* Cabeçalho formal */}
      <header className="border-b-2 border-slate-900 pb-4">
        <p className="text-[11px] font-semibold uppercase tracking-widest text-slate-500">
          Ata de Reunião · Exportação Individual
        </p>
        <h1 className="mt-1 text-2xl font-bold text-slate-950">{data.title}</h1>
        <p className="mt-1 text-xs text-slate-600 tabular-nums">
          Reunião ID: {data.meetingId} · Atualizada em {data.updatedAtFormatted}
        </p>
      </header>

      {/* Metadados */}
      <section className="minutes-print-avoid-break mt-5">
        <h2 className="minutes-print-heading border-b border-slate-300 pb-1 text-xs font-bold uppercase tracking-wider text-slate-700">
          Identificação e Metadados
        </h2>
        <dl className="mt-2.5 grid grid-cols-2 gap-x-6 gap-y-2 text-xs">
          <div>
            <dt className="font-semibold text-slate-600">Data</dt>
            <dd className="text-slate-900 tabular-nums">{data.dateFormatted}</dd>
          </div>
          <div>
            <dt className="font-semibold text-slate-600">Modalidade</dt>
            <dd className="text-slate-900">{data.modalityLabel}</dd>
          </div>
          <div className="col-span-2">
            <dt className="font-semibold text-slate-600">Horários e duração</dt>
            <dd className="text-slate-900 tabular-nums">
              Início: {data.startTimeLabel} · Término: {data.endTimeLabel} · Duração:{' '}
              {data.durationLabel}
            </dd>
          </div>
          <div className="col-span-2">
            <dt className="font-semibold text-slate-600">Participantes confirmados</dt>
            <dd className="text-slate-900">
              {data.confirmedParticipants.length > 0
                ? data.confirmedParticipants.join(', ')
                : 'a definir'}
            </dd>
          </div>
          <div className="col-span-2">
            <dt className="font-semibold text-slate-600">Objetivo</dt>
            <dd className="text-slate-900">{data.objective}</dd>
          </div>
          <div className="col-span-2">
            <dt className="font-semibold text-slate-600">Pauta</dt>
            <dd className="text-slate-900">
              {data.agendaItems.length > 0 ? (
                <ol className="mt-0.5 list-decimal pl-5 space-y-0.5">
                  {data.agendaItems.map((item, idx) => (
                    <li key={`${item}-${idx}`}>{item}</li>
                  ))}
                </ol>
              ) : (
                'a definir'
              )}
            </dd>
          </div>
        </dl>
      </section>

      {/* Resumo executivo */}
      <section className="minutes-print-section mt-5">
        <h2 className="minutes-print-heading border-b border-slate-300 pb-1 text-xs font-bold uppercase tracking-wider text-slate-700">
          Resumo Executivo
        </h2>
        <p className="mt-2 whitespace-pre-wrap text-xs leading-relaxed text-slate-800">
          {data.summary || 'Sem resumo registrado.'}
        </p>
      </section>

      {/* Discussão por assunto */}
      <section className="minutes-print-section mt-5">
        <h2 className="minutes-print-heading border-b border-slate-300 pb-1 text-xs font-bold uppercase tracking-wider text-slate-700">
          Discussão por Assunto
        </h2>
        {data.topicDiscussions.length === 0 ? (
          <p className="mt-2 text-xs italic text-slate-500">
            Nenhuma discussão por assunto registrada.
          </p>
        ) : (
          <div className="mt-2 space-y-2.5">
            {data.topicDiscussions.map((t, i) => (
              <div key={`${t.topic}-${i}`} className="minutes-print-avoid-break text-xs">
                <p className="font-semibold text-slate-900">{t.topic}</p>
                <p className="mt-0.5 text-slate-700 leading-relaxed">{t.summary}</p>
                {t.sourceSegmentIds.length > 0 && (
                  <p className="mt-0.5 text-[10px] text-slate-500">
                    Evidências: {t.sourceSegmentIds.join(', ')}
                  </p>
                )}
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Propostas e Decisões */}
      <section className="minutes-print-section mt-5 grid grid-cols-1 gap-4 sm:grid-cols-2">
        <div className="minutes-print-avoid-break">
          <h2 className="minutes-print-heading border-b border-slate-300 pb-1 text-xs font-bold uppercase tracking-wider text-slate-700">
            Propostas (em debate)
          </h2>
          {data.proposals.length === 0 ? (
            <p className="mt-2 text-xs italic text-slate-500">
              Nenhuma proposta registrada.
            </p>
          ) : (
            <ul className="mt-2 list-disc pl-4 space-y-1.5 text-xs text-slate-800">
              {data.proposals.map((p, i) => (
                <li key={i}>
                  <span>{p.description}</span>
                  <span className="block text-[11px] text-slate-500">
                    Proponente: {p.proponent} · Situação: {p.statusNote}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>

        <div className="minutes-print-avoid-break">
          <h2 className="minutes-print-heading border-b border-slate-300 pb-1 text-xs font-bold uppercase tracking-wider text-slate-700">
            Decisões
          </h2>
          {data.decisions.length === 0 ? (
            <p className="mt-2 text-xs italic text-slate-500">
              Nenhuma decisão explícita registrada.
            </p>
          ) : (
            <ol className="mt-2 list-decimal pl-4 space-y-1.5 text-xs text-slate-900">
              {data.decisions.map((d, i) => (
                <li key={i} className="font-medium">
                  {d.description}
                  {d.sourceSegmentIds.length > 0 && (
                    <span className="block text-[10px] font-normal text-slate-500">
                      Segmentos: {d.sourceSegmentIds.join(', ')}
                    </span>
                  )}
                </li>
              ))}
            </ol>
          )}
        </div>
      </section>

      {/* Encaminhamentos */}
      <section className="minutes-print-section mt-5">
        <h2 className="minutes-print-heading border-b border-slate-300 pb-1 text-xs font-bold uppercase tracking-wider text-slate-700">
          Encaminhamentos
        </h2>
        {data.referrals.length === 0 ? (
          <p className="mt-2 text-xs italic text-slate-500">
            Nenhum encaminhamento registrado.
          </p>
        ) : (
          <ul className="mt-2 list-disc pl-4 space-y-1 text-xs text-slate-800">
            {data.referrals.map((r, i) => (
              <li key={i}>
                {r.description}{' '}
                <span className="text-slate-600">(Responsável: {r.assigneeName})</span>
              </li>
            ))}
          </ul>
        )}
      </section>

      {/* Plano de Ação */}
      <section className="minutes-print-section mt-5">
        <h2 className="minutes-print-heading border-b border-slate-300 pb-1 text-xs font-bold uppercase tracking-wider text-slate-700">
          Plano de Ação
        </h2>
        {combinedActions.length === 0 ? (
          <p className="mt-2 text-xs italic text-slate-500">
            Nenhuma tarefa cadastrada ou identificada nesta reunião.
          </p>
        ) : (
          <table className="mt-2.5 w-full border-collapse text-left text-xs">
            <thead>
              <tr className="bg-slate-100 text-slate-700">
                <th className="border border-slate-300 px-2.5 py-1.5 font-semibold">
                  Tarefa
                </th>
                <th className="border border-slate-300 px-2.5 py-1.5 font-semibold">
                  Responsável
                </th>
                <th className="border border-slate-300 px-2.5 py-1.5 font-semibold">
                  Prazo
                </th>
                <th className="border border-slate-300 px-2.5 py-1.5 font-semibold">
                  Prioridade
                </th>
                <th className="border border-slate-300 px-2.5 py-1.5 font-semibold">
                  Status / Origem
                </th>
              </tr>
            </thead>
            <tbody>
              {combinedActions.map((row, idx) => (
                <tr key={idx} className="minutes-print-avoid-break">
                  <td className="border border-slate-300 px-2.5 py-1.5 align-top">
                    <p className="font-medium text-slate-900">{row.title}</p>
                    {row.description && row.description !== row.title && (
                      <p className="mt-0.5 text-[11px] text-slate-600">
                        {row.description}
                      </p>
                    )}
                  </td>
                  <td className="border border-slate-300 px-2.5 py-1.5 align-top text-slate-800">
                    {row.assigneeName}
                  </td>
                  <td className="border border-slate-300 px-2.5 py-1.5 align-top tabular-nums text-slate-800">
                    {row.dueDateLabel}
                    {row.dueDateRawLabel && row.dueDateRawLabel !== row.dueDateLabel && (
                      <span className="block text-[10px] text-slate-500">
                        ({row.dueDateRawLabel})
                      </span>
                    )}
                  </td>
                  <td className="border border-slate-300 px-2.5 py-1.5 align-top text-slate-800">
                    {row.priorityLabel}
                  </td>
                  <td className="border border-slate-300 px-2.5 py-1.5 align-top text-slate-800">
                    <span className="block font-medium">{row.statusLabel}</span>
                    <span className="text-[10px] text-slate-500">{row.originLabel}</span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>

      {/* Pendências, Lacunas e Conflitos */}
      <section className="minutes-print-avoid-break mt-5">
        <h2 className="minutes-print-heading border-b border-slate-300 pb-1 text-xs font-bold uppercase tracking-wider text-slate-700">
          Pendências, Lacunas e Conflitos
        </h2>
        {data.openIssues.length === 0 && data.gapsAndConflicts.length === 0 ? (
          <p className="mt-2 text-xs italic text-slate-500">
            Nenhuma pendência, lacuna ou conflito sinalizado.
          </p>
        ) : (
          <ul className="mt-2 space-y-1.5 text-xs text-slate-800">
            {data.openIssues.map((o, idx) => (
              <li key={`iss-${idx}`}>
                <strong className="text-slate-900">Pendência:</strong> {o.description}
              </li>
            ))}
            {data.gapsAndConflicts.map((g, idx) => (
              <li key={`gap-${idx}`} className="text-amber-950">
                <strong className="text-amber-800">[{g.kindLabel}]</strong>{' '}
                {g.description}
              </li>
            ))}
          </ul>
        )}
      </section>

      {/* Campos de aprovação */}
      <section className="minutes-print-avoid-break mt-6 rounded border border-slate-300 bg-slate-50 p-4">
        <h2 className="text-xs font-bold uppercase tracking-wider text-slate-700">
          Campos de Aprovação e Registro
        </h2>
        <div className="mt-2.5 grid grid-cols-1 gap-2.5 text-xs sm:grid-cols-2">
          <div>
            <span className="font-semibold text-slate-600">Estado documental: </span>
            <span
              className={`font-bold ${
                data.isDraftUnapproved ? 'text-amber-700' : 'text-emerald-700'
              }`}
            >
              {data.approvalBadgeText}
            </span>
          </div>
          <div>
            <span className="font-semibold text-slate-600">Aprovado por: </span>
            <span className="text-slate-900">{data.approvedByLabel}</span>
          </div>
          <div>
            <span className="font-semibold text-slate-600">Data da aprovação: </span>
            <span className="text-slate-900 tabular-nums">{data.approvedAtFormatted}</span>
          </div>
          <div>
            <span className="font-semibold text-slate-600">Exportado em: </span>
            <span className="text-slate-900 tabular-nums">{data.exportedAtFormatted}</span>
          </div>
          <div className="sm:col-span-2 pt-2 border-t border-slate-200 text-[11px] text-slate-600">
            {data.approvalDetailText}
          </div>
        </div>
      </section>
    </article>
  );
}

export function MinutesExportPreviewModal({
  open,
  data,
  onClose,
}: MinutesExportPreviewModalProps) {
  const [previewTab, setPreviewTab] = useState<PreviewTab>('document');
  const [exportingDocx, setExportingDocx] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);

  const markdownText = useMemo(
    () => (data ? renderMinutesToMarkdown(data) : ''),
    [data]
  );

  if (!open || !data) return null;

  const baseName = `${slugifyFileName(data.title)}-ata${
    data.isDraftUnapproved ? '-minuta' : ''
  }`;

  const handleDownloadMarkdown = () => {
    setExportError(null);
    downloadTextFile(`${baseName}.md`, markdownText, 'text/markdown;charset=utf-8');
  };

  const handleDownloadDocx = async () => {
    setExportingDocx(true);
    setExportError(null);
    try {
      const blob = await exportMinutesAsDocxBlob(data);
      downloadBlobFile(`${baseName}.docx`, blob);
    } catch (err) {
      setExportError(
        err instanceof Error ? err.message : 'Erro ao gerar arquivo DOCX real.'
      );
    } finally {
      setExportingDocx(false);
    }
  };

  const handlePrintPdf = () => {
    setExportError(null);
    window.print();
  };

  return (
    <>
      <div
        className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-xs"
        role="dialog"
        aria-modal="true"
        aria-labelledby="minutes-preview-title"
      >
        <div className="flex max-h-[92vh] w-full max-w-5xl flex-col overflow-hidden rounded-2xl border border-[#2B3140] bg-[#171A21] shadow-2xl">
          {/* Cabeçalho do modal */}
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#262B38] px-5 py-4">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <Eye className="h-4 w-4 text-[#818CF8]" aria-hidden="true" />
                <h3
                  id="minutes-preview-title"
                  className="text-base font-semibold text-[#EEF0F6] truncate"
                >
                  Prévia de Exportação da Ata
                </h3>
                {data.isDraftUnapproved ? (
                  <span className="inline-flex items-center gap-1 rounded border border-amber-500/40 bg-amber-950/40 px-2 py-0.5 text-[11px] font-semibold text-amber-300">
                    <AlertTriangle className="h-3 w-3" aria-hidden="true" />
                    MINUTA — não aprovada
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-1 rounded border border-emerald-500/40 bg-emerald-950/40 px-2 py-0.5 text-[11px] font-semibold text-emerald-300">
                    <CheckCircle2 className="h-3 w-3" aria-hidden="true" />
                    Ata aprovada
                  </span>
                )}
              </div>
              <p className="mt-1 text-xs text-[#9BA3B4] truncate">
                Escopo exclusivo da reunião selecionada: <strong>{data.title}</strong>
              </p>
            </div>

            <button
              type="button"
              onClick={onClose}
              aria-label="Fechar prévia"
              className="rounded-lg p-1.5 text-[#9BA3B4] hover:bg-[#222735] hover:text-white"
            >
              <X className="h-5 w-5" />
            </button>
          </div>

          {/* Barra de abas e ações */}
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#262B38] bg-[#111318] px-5 py-3">
            <div className="flex items-center gap-1 rounded-lg border border-[#262B38] bg-[#171A21] p-1">
              <button
                type="button"
                onClick={() => setPreviewTab('document')}
                className={`inline-flex h-8 items-center gap-1.5 rounded-md px-3 text-xs font-medium ${
                  previewTab === 'document'
                    ? 'bg-[#6366F1] text-white'
                    : 'text-[#9BA3B4] hover:text-[#EEF0F6]'
                }`}
              >
                <FileText className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Layout Documento / PDF</span>
              </button>
              <button
                type="button"
                onClick={() => setPreviewTab('markdown')}
                className={`inline-flex h-8 items-center gap-1.5 rounded-md px-3 text-xs font-medium ${
                  previewTab === 'markdown'
                    ? 'bg-[#6366F1] text-white'
                    : 'text-[#9BA3B4] hover:text-[#EEF0F6]'
                }`}
              >
                <FileCode2 className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Markdown (.md)</span>
              </button>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={handlePrintPdf}
                className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-[#2B3140] bg-[#171A21] px-3 text-xs font-medium text-[#EEF0F6] hover:bg-[#222735]"
              >
                <Printer className="h-3.5 w-3.5 text-[#818CF8]" aria-hidden="true" />
                <span>Imprimir / Salvar PDF</span>
              </button>
              <button
                type="button"
                onClick={handleDownloadMarkdown}
                className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-[#2B3140] bg-[#171A21] px-3 text-xs font-medium text-[#EEF0F6] hover:bg-[#222735]"
              >
                <Download className="h-3.5 w-3.5 text-[#818CF8]" aria-hidden="true" />
                <span>Baixar .md</span>
              </button>
              <button
                type="button"
                disabled={exportingDocx}
                onClick={() => void handleDownloadDocx()}
                className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-[#6366F1] px-3.5 text-xs font-medium text-white hover:bg-[#5457E5] disabled:opacity-50"
              >
                <Download className="h-3.5 w-3.5" aria-hidden="true" />
                <span>{exportingDocx ? 'Gerando DOCX...' : 'Baixar DOCX real'}</span>
              </button>
            </div>
          </div>

          {exportError && (
            <div className="border-b border-rose-500/30 bg-rose-950/30 px-5 py-2.5 text-xs text-rose-200">
              {exportError}
            </div>
          )}

          {/* Área de prévia rolável */}
          <div className="flex-1 overflow-y-auto bg-[#0D0F14] p-5">
            {previewTab === 'document' ? (
              <MinutesPrintSheet data={data} />
            ) : (
              <pre className="mx-auto max-w-[820px] overflow-x-auto whitespace-pre-wrap rounded-xl border border-[#262B38] bg-[#111318] p-5 font-mono text-xs leading-relaxed text-[#D1D6E3]">
                {markdownText}
              </pre>
            )}
          </div>
        </div>
      </div>

      {/* Portal oculto na tela e exclusivo para impressão/PDF limpo */}
      {typeof document !== 'undefined' &&
        createPortal(
          <div className="minutes-print-portal">
            <MinutesPrintSheet data={data} />
          </div>,
          document.body
        )}
    </>
  );
}
