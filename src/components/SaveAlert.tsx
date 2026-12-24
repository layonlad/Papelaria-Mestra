import { useState } from "react";
import { TriangleAlert } from "lucide-react";
import type { ProjectsApi } from "../hooks/useProjects";

/** Faixa fixa no topo enquanto houver mudanças que não puderam ser salvas. */
export default function SaveAlert({ api }: { api: ProjectsApi }) {
  const [reloadError, setReloadError] = useState<string | null>(null);
  if (api.status !== "error" && api.status !== "conflict") return null;

  return (
    <div role="alert" className="flex flex-wrap items-center gap-x-3 gap-y-2 bg-[#c0392b] px-4 py-2.5 text-sm text-white">
      <TriangleAlert size={18} className="shrink-0" />
      <p className="min-w-[16rem] flex-1">
        <strong>Suas mudanças não estão sendo salvas.</strong> {reloadError ?? api.error}
      </p>
      {api.status === "conflict" ? (
        <>
          <AlertButton label="Salvar como cópia" onClick={() => void api.saveAsCopy()} />
          <AlertButton
            label="Descartar as daqui e recarregar"
            onClick={() => {
              setReloadError(null);
              api.reload().catch((err: Error) => setReloadError(err.message));
            }}
          />
        </>
      ) : (
        <AlertButton label="Tentar de novo" onClick={() => void api.retry()} />
      )}
    </div>
  );
}

function AlertButton({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <button onClick={onClick} className="rounded-lg bg-white px-3 py-1.5 text-xs font-semibold text-[#c0392b] hover:bg-[#f6e2df]">
      {label}
    </button>
  );
}
