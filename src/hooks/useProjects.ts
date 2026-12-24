import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  deleteProject,
  listProjects,
  loadProject,
  ProjectConflictError,
  renameProject,
  saveProject,
  type ProjectDoc,
  type ProjectRecord,
} from "../utils/projectStorage";

/* ---------------------------------------------------------------------------
   useProjects — salvamento automático e troca de projetos.
   O App continua dono do estado; este hook observa o documento atual, grava
   as mudanças e devolve ao App (via `applyDoc`) o documento a exibir.
--------------------------------------------------------------------------- */

const SAVE_DELAY_MS = 150;
const LAST_PROJECT_KEY = "papelaria-mestra:ultimo-projeto";

export type SaveStatus = "loading" | "saved" | "saving" | "error" | "conflict";

interface CurrentProject {
  id: string;
  name: string;
  createdAt: number;
  /** `null` enquanto o projeto ainda não foi gravado. */
  rev: number | null;
}

const sameDoc = (a: ProjectDoc, b: ProjectDoc): boolean =>
  a.templateId === b.templateId &&
  a.settings === b.settings &&
  a.artLayers === b.artLayers &&
  a.textLayers === b.textLayers;

const freshProject = (name: string): CurrentProject => ({
  id: crypto.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`,
  name,
  createdAt: Date.now(),
  rev: null,
});

/** Primeiro "Projeto N" ainda não usado. */
const nextName = (projects: { name: string }[]): string => {
  const used = new Set(projects.map((p) => p.name));
  let n = 1;
  while (used.has(`Projeto ${n}`)) n++;
  return `Projeto ${n}`;
};

/** A aba lembra o próprio projeto; uma aba nova abre o último usado. */
const lastProjectId = {
  read(): string | null {
    try {
      return sessionStorage.getItem(LAST_PROJECT_KEY) ?? localStorage.getItem(LAST_PROJECT_KEY);
    } catch {
      return null;
    }
  },
  write(id: string): void {
    try {
      sessionStorage.setItem(LAST_PROJECT_KEY, id);
      localStorage.setItem(LAST_PROJECT_KEY, id);
    } catch {
      /* sem isso, apenas abre o projeto mais recente */
    }
  },
};

function describeError(err: unknown): string {
  if (err instanceof DOMException && err.name === "QuotaExceededError") {
    return "Acabou o espaço para salvar neste navegador. Exclua projetos antigos ou use imagens menores.";
  }
  const detail = err instanceof Error && err.message ? ` (${err.message})` : "";
  return `O navegador não conseguiu acessar os projetos salvos. Se a janela for anônima, use uma janela normal.${detail}`;
}

export function useProjects(doc: ProjectDoc, emptyDoc: ProjectDoc, applyDoc: (doc: ProjectDoc) => void) {
  const [current, setCurrentState] = useState<CurrentProject>(() => freshProject("Projeto 1"));
  const [projects, setProjects] = useState<ProjectRecord[]>([]);
  const [status, setStatus] = useState<SaveStatus>("loading");
  const [error, setError] = useState<string | null>(null);

  const currentRef = useRef(current);
  const docRef = useRef(doc);
  const savedDocRef = useRef(doc);
  const savedUrlsRef = useRef<ReadonlyMap<string, string>>(new Map());
  const nameDirtyRef = useRef(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const queueRef = useRef<Promise<unknown>>(Promise.resolve());
  const applyRef = useRef(applyDoc);

  useLayoutEffect(() => {
    docRef.current = doc;
    applyRef.current = applyDoc;
  });

  const setCurrent = useCallback((next: CurrentProject) => {
    currentRef.current = next;
    setCurrentState(next);
  }, []);

  const isDirty = useCallback(() => nameDirtyRef.current || !sameDoc(docRef.current, savedDocRef.current), []);

  const refresh = useCallback(async () => setProjects(await listProjects()), []);

  /** Mostra um projeto na tela, já considerado salvo. */
  const show = useCallback(
    (project: CurrentProject, next: ProjectDoc) => {
      clearTimeout(timerRef.current);
      docRef.current = next;
      savedDocRef.current = next;
      savedUrlsRef.current = new Map(project.rev === null ? [] : next.artLayers.map((l) => [l.id, l.url]));
      nameDirtyRef.current = false;
      setCurrent({ id: project.id, name: project.name, createdAt: project.createdAt, rev: project.rev });
      lastProjectId.write(project.id);
      applyRef.current(next);
      setError(null);
      setStatus("saved");
    },
    [setCurrent],
  );

  /** Grava o que estiver pendente. Resolve `false` se não conseguiu. */
  const flush = useCallback((): Promise<boolean> => {
    clearTimeout(timerRef.current);
    const run = queueRef.current.then(async () => {
      if (!isDirty()) return true;
      const snapshot = docRef.current;
      const project = currentRef.current;
      // Um aviso de falha continua na tela até uma gravação dar certo.
      setStatus((s) => (s === "saved" ? "saving" : s));
      try {
        const record = await saveProject(project, snapshot, project.rev, savedUrlsRef.current);
        if (project.rev === null) void navigator.storage?.persist?.().catch(() => undefined);
        if (currentRef.current.id !== project.id) return true; // já trocou de projeto
        savedDocRef.current = snapshot;
        savedUrlsRef.current = new Map(snapshot.artLayers.map((l) => [l.id, l.url]));
        // O nome pode ter mudado durante a gravação.
        nameDirtyRef.current = currentRef.current.name !== record.name;
        setCurrent({ ...currentRef.current, rev: record.rev });
        lastProjectId.write(record.id);
        setError(null);
        setStatus(isDirty() ? "saving" : "saved");
        return true;
      } catch (err) {
        if (currentRef.current.id !== project.id) return false;
        if (err instanceof ProjectConflictError) {
          setError("Este projeto foi alterado ou excluído em outra aba. As mudanças feitas aqui ainda não foram salvas.");
          setStatus("conflict");
        } else {
          setError(describeError(err));
          setStatus("error");
        }
        return false;
      }
    });
    queueRef.current = run;
    return run;
  }, [isDirty, setCurrent]);

  /** Abre o projeto pedido ou, se ele não existir, o mais recente (ou um vazio). */
  const openOrFallback = useCallback(
    async (id: string | null, isCancelled: () => boolean = () => false) => {
      const list = await listProjects();
      const target = list.find((p) => p.id === id) ?? list[0];
      const loaded = target ? await loadProject(target.id) : null;
      if (isCancelled()) return;
      setProjects(list);
      if (loaded) show(loaded.record, loaded.doc);
      else show(freshProject(nextName(list)), emptyDoc);
    },
    [emptyDoc, show],
  );

  // Carga inicial.
  useEffect(() => {
    let cancelled = false;
    openOrFallback(lastProjectId.read(), () => cancelled).catch((err: unknown) => {
      if (cancelled) return;
      setError(describeError(err));
      setStatus("error");
    });
    return () => {
      cancelled = true;
    };
  }, [openOrFallback]);

  // Salvamento automático, um instante depois da última mudança.
  useEffect(() => {
    if (sameDoc(doc, savedDocRef.current)) return;
    setStatus((s) => (s === "saved" ? "saving" : s));
    clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => void flush(), SAVE_DELAY_MS);
  }, [doc, flush]);

  // Ao sair da página: grava já e, se ainda houver algo pendente, pede confirmação.
  useEffect(() => {
    const onHide = () => {
      if (document.visibilityState === "hidden") void flush();
    };
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      if (!isDirty()) return;
      void flush();
      e.preventDefault();
    };
    document.addEventListener("visibilitychange", onHide);
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => {
      document.removeEventListener("visibilitychange", onHide);
      window.removeEventListener("beforeunload", onBeforeUnload);
    };
  }, [flush, isDirty]);

  /* As ações abaixo rejeitam com uma mensagem pronta para exibir. */

  const guard = useCallback(async (action: () => Promise<void>) => {
    try {
      await action();
    } catch (err) {
      throw new Error(err instanceof ProjectConflictError ? "Este projeto não existe mais." : describeError(err));
    }
  }, []);

  const open = useCallback(
    (id: string) =>
      guard(async () => {
        const loaded = await loadProject(id);
        if (!loaded) throw new ProjectConflictError();
        show(loaded.record, loaded.doc);
      }),
    [guard, show],
  );

  const create = useCallback(
    () =>
      guard(async () => {
        const project = freshProject(nextName(await listProjects()));
        const record = await saveProject(project, emptyDoc, null, new Map());
        show(record, emptyDoc);
        await refresh();
      }),
    [emptyDoc, guard, refresh, show],
  );

  const rename = useCallback(
    (id: string, name: string) =>
      guard(async () => {
        if (id === currentRef.current.id) {
          setCurrent({ ...currentRef.current, name });
          nameDirtyRef.current = true;
          await flush(); // uma falha aparece no aviso geral
        } else {
          await renameProject(id, name);
        }
        await refresh();
      }),
    [flush, guard, refresh, setCurrent],
  );

  const remove = useCallback(
    (id: string) =>
      guard(async () => {
        const wasCurrent = id === currentRef.current.id;
        if (wasCurrent) clearTimeout(timerRef.current);
        await queueRef.current; // não deixa uma gravação em curso recriar o projeto
        await deleteProject(id);
        if (wasCurrent) await openOrFallback(null);
        else {
          await refresh();
          if (isDirty()) void flush(); // o espaço liberado pode resolver a falha anterior
        }
      }),
    [flush, guard, isDirty, openOrFallback, refresh],
  );

  /** Conflito entre abas: guarda a versão desta aba como outro projeto. */
  const saveAsCopy = useCallback(async () => {
    setCurrent(freshProject(`${currentRef.current.name} (cópia)`));
    savedUrlsRef.current = new Map();
    nameDirtyRef.current = true;
    await flush();
  }, [flush, setCurrent]);

  /** Conflito entre abas: descarta a versão desta aba. */
  const reload = useCallback(
    () => guard(() => openOrFallback(currentRef.current.id)),
    [guard, openOrFallback],
  );

  /** Tenta de novo a gravação ou, se nada mudou aqui, a leitura que falhou. */
  const retry = useCallback(async () => {
    if (isDirty()) await flush();
    else await openOrFallback(lastProjectId.read()).catch((err: unknown) => setError(describeError(err)));
  }, [flush, isDirty, openOrFallback]);

  return { current, projects, status, error, flush, retry, refresh, open, create, rename, remove, saveAsCopy, reload };
}

export type ProjectsApi = ReturnType<typeof useProjects>;
