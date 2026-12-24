import { useEffect, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import { FolderOpen, Pencil, Plus, Trash2, X } from "lucide-react";
import { getTemplateById } from "../data/dielineTemplates";
import type { ProjectsApi } from "../hooks/useProjects";

/* ---------------------------------------------------------------------------
   ProjectsModal — lista de projetos salvos: criar, abrir, renomear e excluir.
--------------------------------------------------------------------------- */

interface ProjectsModalProps {
  open: boolean;
  onClose: () => void;
  api: ProjectsApi;
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

const formatDate = (ms: number) =>
  new Date(ms).toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" });

export default function ProjectsModal({ open, onClose, api }: ProjectsModalProps) {
  const [editing, setEditing] = useState<{ id: string; name: string } | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  /** Troca de projeto à espera de confirmação, porque o atual não foi salvo. */
  const [pendingSwitch, setPendingSwitch] = useState<{ run: () => Promise<void> } | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const { flush, refresh } = api;

  useEffect(() => {
    if (!open) return;
    setEditing(null);
    setDeletingId(null);
    setPendingSwitch(null);
    setMessage(null);
    void flush()
      .then(refresh)
      .catch(() => setMessage("Não foi possível carregar a lista de projetos."));
  }, [open, flush, refresh]);

  const run = async (action: () => Promise<void>) => {
    setBusy(true);
    setMessage(null);
    try {
      await action();
    } catch (err) {
      setMessage(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  /** Só sai do projeto atual depois de salvá-lo, ou com a confirmação da pessoa. */
  const switchTo = (action: () => Promise<void>) => {
    const go = async () => {
      await action();
      onClose();
    };
    void run(async () => {
      if (await flush()) await go();
      else setPendingSwitch({ run: go });
    });
  };

  const commitRename = () => {
    if (!editing) return;
    const { id } = editing;
    const name = editing.name.trim();
    setEditing(null);
    if (name && name !== api.projects.find((p) => p.id === id)?.name) void run(() => api.rename(id, name));
  };

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          className="fixed inset-0 z-50 grid place-items-center bg-[#3a3a2e]/40 p-4 backdrop-blur-sm"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          onClick={onClose}
        >
          <motion.div
            role="dialog"
            aria-modal="true"
            aria-label="Meus projetos"
            className="flex max-h-[85vh] w-full max-w-xl flex-col overflow-hidden rounded-2xl bg-[#faf6f0] shadow-2xl"
            initial={{ scale: 0.96, y: 12 }}
            animate={{ scale: 1, y: 0 }}
            exit={{ scale: 0.96, y: 12 }}
            onClick={(e) => e.stopPropagation()}
          >
            <header className="flex items-center gap-2 border-b border-[#e6ddd0] px-5 py-3">
              <FolderOpen size={18} className="text-[#5a5a40]" />
              <h2 className="flex-1 font-[var(--font-title)] text-lg text-[#5a5a40]">Meus projetos</h2>
              <button
                onClick={() => switchTo(api.create)}
                disabled={busy}
                className="flex items-center gap-1.5 rounded-lg bg-[#5a5a40] px-3 py-2 text-sm font-semibold text-white hover:bg-[#4a4a34] disabled:opacity-60"
              >
                <Plus size={16} /> Novo projeto
              </button>
              <button onClick={onClose} title="Fechar" className="rounded-lg p-1.5 text-[#5a5a40] hover:bg-[#efe9df]">
                <X size={18} />
              </button>
            </header>

            <div className="min-h-0 flex-1 space-y-2 overflow-y-auto p-4">
              {message && (
                <p role="alert" className="rounded-lg bg-[#f6e2df] p-3 text-sm text-[#c0392b]">
                  {message}
                </p>
              )}
              {pendingSwitch && (
                <div role="alert" className="rounded-lg bg-[#f6e2df] p-3 text-sm text-[#c0392b]">
                  <p>As últimas mudanças de “{api.current.name}” não foram salvas e serão perdidas se você sair dele.</p>
                  <div className="mt-2 flex gap-2">
                    <button
                      onClick={() => {
                        const { run: go } = pendingSwitch;
                        setPendingSwitch(null);
                        void run(go);
                      }}
                      className="rounded-lg bg-[#c0392b] px-3 py-1.5 text-xs font-semibold text-white"
                    >
                      Sair sem salvar
                    </button>
                    <button
                      onClick={() => setPendingSwitch(null)}
                      className="rounded-lg border border-[#e6ddd0] bg-white px-3 py-1.5 text-xs font-semibold text-[#5a5a40]"
                    >
                      Continuar neste projeto
                    </button>
                  </div>
                </div>
              )}

              {api.projects.length === 0 && (
                <p className="rounded-lg border border-dashed border-[#e6ddd0] p-6 text-center text-sm text-[#8a8a6e]">
                  Nenhum projeto salvo ainda. Comece a montar a arte e ela aparece aqui sozinha.
                </p>
              )}

              {api.projects.map((p) => {
                const isCurrent = p.id === api.current.id;
                return (
                  <div
                    key={p.id}
                    data-testid="projeto"
                    className={`flex items-center gap-2 rounded-xl border p-3 ${isCurrent ? "border-[#d97724] bg-white" : "border-[#e6ddd0] bg-[#fcfaf7]"}`}
                  >
                    {editing?.id === p.id ? (
                      <input
                        autoFocus
                        aria-label="Nome do projeto"
                        maxLength={80}
                        value={editing.name}
                        onChange={(e) => setEditing({ id: p.id, name: e.target.value })}
                        onFocus={(e) => e.target.select()}
                        onBlur={commitRename}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") commitRename();
                          if (e.key === "Escape") setEditing(null);
                        }}
                        className="min-w-0 flex-1 rounded border border-[#e6ddd0] bg-white px-2 py-1 text-sm"
                      />
                    ) : (
                      <button
                        onClick={() => (isCurrent ? onClose() : switchTo(() => api.open(p.id)))}
                        disabled={busy}
                        title={isCurrent ? "Voltar a este projeto" : "Abrir projeto"}
                        className="min-w-0 flex-1 text-left"
                      >
                        <span className="flex items-center gap-2">
                          <span className="truncate text-sm font-semibold text-[#3a3a2e]">{p.name}</span>
                          {isCurrent && <span className="shrink-0 rounded-full bg-[#d97724] px-2 py-0.5 text-[10px] font-semibold text-white">Aberto</span>}
                        </span>
                        <span className="block truncate text-xs text-[#8a8a6e]">
                          {getTemplateById(p.templateId)?.name ?? "Molde"} · {plural(p.artLayers.length, "imagem", "imagens")} ·{" "}
                          {plural(p.textLayers.length, "texto", "textos")} · {formatDate(p.updatedAt)}
                        </span>
                      </button>
                    )}

                    {deletingId === p.id ? (
                      <div className="flex shrink-0 items-center gap-2 text-xs">
                        <span className="text-[#c0392b]">Excluir de vez?</span>
                        <button
                          onClick={() => {
                            setDeletingId(null);
                            void run(() => api.remove(p.id));
                          }}
                          className="rounded-lg bg-[#c0392b] px-2.5 py-1.5 font-semibold text-white"
                        >
                          Excluir
                        </button>
                        <button onClick={() => setDeletingId(null)} className="rounded-lg border border-[#e6ddd0] bg-white px-2.5 py-1.5 font-semibold text-[#5a5a40]">
                          Cancelar
                        </button>
                      </div>
                    ) : (
                      <>
                        <button
                          onClick={() => setEditing({ id: p.id, name: p.name })}
                          disabled={busy}
                          title="Renomear"
                          className="rounded p-1.5 text-[#5a5a40] hover:bg-[#efe9df]"
                        >
                          <Pencil size={16} />
                        </button>
                        <button
                          onClick={() => setDeletingId(p.id)}
                          disabled={busy}
                          title="Excluir"
                          className="rounded p-1.5 text-[#c0392b] hover:bg-[#f6e2df]"
                        >
                          <Trash2 size={16} />
                        </button>
                      </>
                    )}
                  </div>
                );
              })}
            </div>

            <footer className="border-t border-[#e6ddd0] px-5 py-3 text-xs text-[#8a8a6e]">
              Os projetos ficam salvos só neste navegador e neste aparelho. Limpar os dados do navegador apaga todos eles.
            </footer>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
