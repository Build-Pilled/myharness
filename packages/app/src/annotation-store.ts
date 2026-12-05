import type { Annotation } from "./annotations.ts";

export type AnnotationState = { list: Annotation[]; open?: string };

const EMPTY: AnnotationState = { list: [] };
const states = new Map<string, AnnotationState>();
const listeners = new Set<() => void>();

function set(scope: string, next: AnnotationState) {
  if (!next.list.length && !next.open) states.delete(scope); else states.set(scope, next);
  for (const l of [...listeners]) l();
}

export const annotationStore = {
  get: (scope: string): AnnotationState => states.get(scope) ?? EMPTY,
  subscribe(listener: () => void): () => void { listeners.add(listener); return () => listeners.delete(listener); },
  add(scope: string, a: Annotation) { const s = this.get(scope); set(scope, { list: [...s.list, a], open: a.id }); },
  open(scope: string, id?: string) { const s = this.get(scope); set(scope, { list: s.list, open: id && s.list.some((a) => a.id === id) ? id : undefined }); },
  save(scope: string, id: string, comment: string) {
    const s = this.get(scope);
    set(scope, { list: s.list.map((a) => (a.id === id ? { ...a, comment } : a)), open: s.open === id ? undefined : s.open });
  },
  remove(scope: string, ids: string[]) {
    const s = this.get(scope);
    set(scope, { list: s.list.filter((a) => !ids.includes(a.id)), open: s.open && ids.includes(s.open) ? undefined : s.open });
  },
  clear(scope: string) { set(scope, EMPTY); },
};
