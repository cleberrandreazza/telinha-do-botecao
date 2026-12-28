import { useEffect, useState } from 'react';
import { m } from 'motion/react';
import { MODAL_TRANSITION, modalBackdrop, modalPanel } from './motionSurfaces';
import { autoReportTitle, buildReportContext, submitProblemReport, type ReportContext } from '../lib/problemReport';
import { useModalClose } from '../lib/useModalClose';
import Button from './ui/Button';
import Icon from './ui/Icon';
import { FeedbackBanner } from './ui/FeedbackBanner';

interface ProblemReportDialogProps {
  mode: 'auto' | 'manual';
  onClose: () => void;
}

/** Modal de relato de problema: modo automático ou issue manual. */
export default function ProblemReportDialog({ mode, onClose }: ProblemReportDialogProps) {
  const { closing, requestClose } = useModalClose(onClose);
  const auto = mode === 'auto';
  const [context, setContext] = useState<ReportContext | null>(null);
  const [description, setDescription] = useState('');
  const [title, setTitle] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');
  const [issue, setIssue] = useState<{ number: number; url: string; projectAdded: boolean } | null>(null);

  useEffect(() => {
    let alive = true;
    void buildReportContext()
      .then((next) => { if (alive) setContext(next); })
      .catch(() => { if (alive) setContext(null); });
    return () => { alive = false; };
  }, []);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') requestClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [requestClose]);

  const send = async () => {
    if (sending) return;
    const cleanTitle = title.trim();
    const cleanDescription = description.trim();
    if (!auto) {
      if (!cleanTitle) { setError('Informe um título.'); return; }
      if (!cleanDescription) { setError('Informe uma descrição.'); return; }
    }
    setError('');
    setSending(true);
    try {
      const usedContext = context ?? await buildReportContext();
      const payload = auto
        ? {
            kind: 'auto' as const,
            title: autoReportTitle(cleanDescription, usedContext),
            description: cleanDescription,
            context: usedContext,
          }
        : { kind: 'manual' as const, title: cleanTitle, description: cleanDescription, context: usedContext };
      const result = await submitProblemReport(payload);
      setIssue(result);
    } catch (err) {
      setError(err instanceof Error && err.message ? err.message : 'Não foi possível criar a issue.');
    } finally {
      setSending(false);
    }
  };

  const label = auto ? 'Reportar problema' : 'Criar issue manualmente';
  const ready = auto || !sending;
  const titleId = `problem-report-title-${mode}`;

  return (
    <m.div
      className="fixed inset-0 z-[80] flex items-center justify-center bg-black/60 p-4 backdrop-blur-sm"
      variants={modalBackdrop}
      initial="closed"
      animate={closing ? 'closed' : 'open'}
      transition={MODAL_TRANSITION}
      onClick={(event) => { if (event.target === event.currentTarget) requestClose(); }}
    >
      <m.div
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        variants={modalPanel}
        transition={MODAL_TRANSITION}
        className="w-full max-w-lg rounded-2xl border border-outline-variant/30 bg-surface-container p-6 text-left shadow-modal"
      >
        <div className="flex items-center gap-3">
          <span className="flex h-10 w-10 items-center justify-center rounded-xl border border-primary-container/30 bg-primary-container/10 text-primary">
            <Icon name={auto ? 'warning' : 'edit'} size={18} />
          </span>
          <h2 id={titleId} className="text-callout font-semibold text-on-surface">{label}</h2>
        </div>

        {issue ? (
          <div className="mt-5 flex flex-col gap-3">
            <p role="status" className="text-body text-on-surface">Issue #{issue.number} criada</p>
            {!issue.projectAdded && (
              <FeedbackBanner tone="warning" message="A issue foi criada, mas não entrou no quadro do projeto. Confira se o token do servidor tem o escopo project." />
            )}
            <a
              href={issue.url}
              target="_blank"
              rel="noreferrer"
              className="text-body font-semibold text-primary underline underline-offset-2"
            >
              Ver issue no GitHub
            </a>
            <div className="mt-2 flex justify-end">
              <Button variant="primary" onClick={requestClose}>Fechar</Button>
            </div>
          </div>
        ) : (
          <>
            <p className="mt-4 text-body leading-relaxed text-on-surface-variant">
              {auto
                ? 'A coleta automática envia a versão, o sistema/navegador e os últimos diagnósticos. Não envia imagem, som, IP nem apelido.'
                : 'Descreva o problema para abrir uma issue no GitHub. O contexto técnico (versão, sistema/navegador e diagnósticos recentes) vai junto, sem imagem, som, IP ou apelido.'}
            </p>
            <div className="mt-4 flex flex-col gap-3">
              {!auto && (
                <label className="flex flex-col gap-1 text-label text-on-surface-variant">
                  Título
                  <input
                    value={title}
                    onChange={(event) => { setTitle(event.target.value); setError(''); }}
                    maxLength={120}
                    placeholder="Resumo do problema"
                    className="h-10 rounded-lg border border-line bg-surface-container-high px-3 text-body text-on-surface outline-none focus:border-primary"
                  />
                </label>
              )}
              <label className="flex flex-col gap-1 text-label text-on-surface-variant">
                {auto ? 'Descreva o que aconteceu (opcional)' : 'Descrição'}
                <textarea
                  value={description}
                  onChange={(event) => { setDescription(event.target.value); setError(''); }}
                  maxLength={auto ? 1000 : 4000}
                  rows={auto ? 3 : 5}
                  className="resize-y rounded-lg border border-line bg-surface-container-high px-3 py-2 text-body text-on-surface outline-none focus:border-primary"
                />
              </label>
            </div>
            {auto && !context && (
              <p className="mt-3 text-caption text-on-surface-variant">Preparando relatório…</p>
            )}
            {error && <div className="mt-3"><FeedbackBanner tone="error" message={error} /></div>}
            <div className="mt-5 flex items-center justify-end gap-2">
              <Button variant="ghost" onClick={requestClose} disabled={sending}>Cancelar</Button>
              <Button
                variant="primary"
                icon={auto ? 'send' : 'check'}
                onClick={() => void send()}
                disabled={!ready || sending || !context}
                loading={sending}
              >
                {auto ? 'Enviar relato' : 'Criar issue'}
              </Button>
            </div>
          </>
        )}
      </m.div>
    </m.div>
  );
}
