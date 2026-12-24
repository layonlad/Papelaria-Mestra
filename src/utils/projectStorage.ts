import type { ArtLayer, PrintSettings, TextLayer } from "../types";

/* ---------------------------------------------------------------------------
   projectStorage — projetos salvos no navegador (IndexedDB).

   As imagens ficam num store separado dos dados do projeto: arrastar uma
   camada regrava só o registro leve, não os megabytes de cada arte.
--------------------------------------------------------------------------- */

const DB_NAME = "papelaria-mestra";
const DB_VERSION = 1;
const PROJECTS = "projects";
const IMAGES = "images";
const OPEN_TIMEOUT_MS = 8000;

/** Tudo o que precisa voltar idêntico ao reabrir um projeto. */
export interface ProjectDoc {
  templateId: string;
  settings: PrintSettings;
  artLayers: ArtLayer[];
  textLayers: TextLayer[];
}

/** Registro gravado no store de projetos: as camadas vão sem a imagem. */
export interface ProjectRecord {
  id: string;
  name: string;
  createdAt: number;
  updatedAt: number;
  /** Aumenta a cada gravação; detecta alterações feitas em outra aba. */
  rev: number;
  templateId: string;
  settings: PrintSettings;
  artLayers: Omit<ArtLayer, "url">[];
  textLayers: TextLayer[];
}

/** O projeto foi alterado ou excluído em outra aba desde que foi aberto aqui. */
export class ProjectConflictError extends Error {
  override name = "ProjectConflictError";
}

let dbPromise: Promise<IDBDatabase> | null = null;

function openDb(): Promise<IDBDatabase> {
  dbPromise ??= new Promise<IDBDatabase>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("O armazenamento do navegador não respondeu.")), OPEN_TIMEOUT_MS);
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      request.result.createObjectStore(PROJECTS, { keyPath: "id" });
      request.result.createObjectStore(IMAGES); // chave: [projectId, layerId]
    };
    request.onsuccess = () => {
      clearTimeout(timer);
      const db = request.result;
      const forget = () => {
        dbPromise = null;
      };
      db.onclose = forget;
      db.onversionchange = () => {
        db.close();
        forget();
      };
      resolve(db);
    };
    request.onerror = () => {
      clearTimeout(timer);
      reject(request.error);
    };
  }).catch((err: unknown) => {
    dbPromise = null; // permite tentar de novo
    throw err;
  });
  return dbPromise;
}

/**
 * Roda `work` numa transação e só resolve depois que ela foi concluída.
 * `fail` cancela tudo o que a transação gravou e rejeita com o erro dado.
 */
async function transact<T>(
  mode: IDBTransactionMode,
  work: (projects: IDBObjectStore, images: IDBObjectStore, done: (value: T) => void, fail: (err: Error) => void) => void,
): Promise<T> {
  const db = await openDb();
  return new Promise<T>((resolve, reject) => {
    const tx = db.transaction([PROJECTS, IMAGES], mode);
    let result: T;
    let failure: Error | null = null;
    tx.oncomplete = () => resolve(result);
    tx.onabort = () => reject(failure ?? tx.error ?? new Error("Gravação cancelada pelo navegador."));
    work(
      tx.objectStore(PROJECTS),
      tx.objectStore(IMAGES),
      (value) => {
        result = value;
      },
      (err) => {
        failure = err;
        tx.abort();
      },
    );
  });
}

const imagesOf = (projectId: string) => IDBKeyRange.bound([projectId], [projectId, []]);

/** Projetos salvos, do mais recente para o mais antigo. */
export async function listProjects(): Promise<ProjectRecord[]> {
  const all = await transact<ProjectRecord[]>("readonly", (projects, _images, done) => {
    const request = projects.getAll();
    request.onsuccess = () => done(request.result as ProjectRecord[]);
  });
  return all.sort((a, b) => b.updatedAt - a.updatedAt);
}

/** Carrega o projeto com as imagens, ou `null` se ele não existe mais. */
export function loadProject(id: string): Promise<{ record: ProjectRecord; doc: ProjectDoc } | null> {
  return transact("readonly", (projects, images, done, fail) => {
    const request = projects.get(id);
    request.onsuccess = () => {
      const record = request.result as ProjectRecord | undefined;
      if (!record) return done(null);
      const range = imagesOf(id);
      const keys = images.getAllKeys(range);
      const values = images.getAll(range);
      values.onsuccess = () => {
        const urls = new Map(keys.result.map((key, i) => [(key as string[])[1]!, values.result[i] as string]));
        const artLayers: ArtLayer[] = [];
        for (const layer of record.artLayers) {
          const url = urls.get(layer.id);
          if (url === undefined) return fail(new Error(`A imagem "${layer.name}" não foi encontrada.`));
          artLayers.push({ ...layer, url });
        }
        done({
          record,
          doc: { templateId: record.templateId, settings: record.settings, artLayers, textLayers: record.textLayers },
        });
      };
    };
  });
}

/**
 * Grava o projeto inteiro de forma atômica.
 * @param expectedRev revisão que esta aba conhece; `null` para um projeto novo.
 * @param savedUrls imagens já gravadas (id da camada → url), que não são regravadas.
 */
export function saveProject(
  meta: { id: string; name: string; createdAt: number },
  doc: ProjectDoc,
  expectedRev: number | null,
  savedUrls: ReadonlyMap<string, string>,
): Promise<ProjectRecord> {
  return transact("readwrite", (projects, images, done, fail) => {
    const request = projects.get(meta.id);
    request.onsuccess = () => {
      const previous = request.result as ProjectRecord | undefined;
      if ((previous?.rev ?? null) !== expectedRev) return fail(new ProjectConflictError());

      const record: ProjectRecord = {
        ...meta,
        updatedAt: Date.now(),
        rev: (expectedRev ?? 0) + 1,
        templateId: doc.templateId,
        settings: doc.settings,
        artLayers: doc.artLayers.map(({ url: _url, ...layer }) => layer),
        textLayers: doc.textLayers,
      };
      projects.put(record);

      const kept = new Set(doc.artLayers.map((l) => l.id));
      for (const layer of previous?.artLayers ?? []) {
        if (!kept.has(layer.id)) images.delete([meta.id, layer.id]);
      }
      for (const layer of doc.artLayers) {
        if (savedUrls.get(layer.id) !== layer.url) images.put(layer.url, [meta.id, layer.id]);
      }
      done(record);
    };
  });
}

/** Troca só o nome de um projeto que não está aberto nesta aba. */
export function renameProject(id: string, name: string): Promise<void> {
  return transact("readwrite", (projects, _images, done, fail) => {
    const request = projects.get(id);
    request.onsuccess = () => {
      const record = request.result as ProjectRecord | undefined;
      if (!record) return fail(new ProjectConflictError());
      projects.put({ ...record, name, rev: record.rev + 1 });
      done();
    };
  });
}

export function deleteProject(id: string): Promise<void> {
  return transact("readwrite", (projects, images, done) => {
    projects.delete(id);
    images.delete(imagesOf(id));
    done();
  });
}
