import { Injectable } from '@nestjs/common';

export type CurriculumChunk = {
  id?: string;
  lesson_id?: string;
  document_id?: string;
  chunk_index?: number;
  chunk_text?: string;
  embedding?: number[];
  page_number?: number;
};

export type CurriculumMaterial = {
  chunks: CurriculumChunk[];
  documents: Array<{ id: string; file_name?: string }>;
};

@Injectable()
export class CurriculumMaterialCache {
  private readonly entries = new Map<string, {
    lessonId: string; expiresAt: number; bytes: number; value: CurriculumMaterial;
  }>();
  private readonly pending = new Map<string, { lessonId: string; promise: Promise<CurriculumMaterial> }>();
  private bytes = 0;
  private generation = 0;
  private static readonly TTL_MS = 60_000;
  private static readonly MAX_ENTRIES = 32;
  private static readonly MAX_BYTES = 16 * 1024 * 1024;

  get revision() { return this.generation; }

  clear() {
    this.generation++;
    this.entries.clear();
    this.pending.clear();
    this.bytes = 0;
  }

  invalidate(lessonId: string) {
    this.generation++;
    for (const [key, entry] of this.entries) {
      if (entry.lessonId === lessonId) this.remove(key);
    }
    for (const [key, entry] of this.pending) {
      if (entry.lessonId === lessonId) this.pending.delete(key);
    }
  }

  get(actorId: string, lessonId: string, load: () => Promise<CurriculumMaterial>): Promise<CurriculumMaterial> {
    const key = JSON.stringify([actorId, lessonId]);
    for (const [entryKey, entry] of this.entries) {
      if (entry.expiresAt <= Date.now()) this.remove(entryKey);
    }
    const cached = this.entries.get(key);
    if (cached) {
      this.entries.delete(key);
      this.entries.set(key, cached);
      return Promise.resolve(cached.value);
    }
    const pending = this.pending.get(key);
    if (pending) return pending.promise;

    const revision = this.revision;
    const entry = { lessonId, promise: Promise.resolve().then(load).then((value) => {
      // A read started before a mutation must not restore the old material.
      if (revision !== this.revision) {
        if (this.pending.get(key) === entry) this.pending.delete(key);
        return this.get(actorId, lessonId, load);
      }
      const bytes = Buffer.byteLength(JSON.stringify(value), 'utf8');
      if (value.chunks.length && bytes <= CurriculumMaterialCache.MAX_BYTES) {
        while (this.entries.size >= CurriculumMaterialCache.MAX_ENTRIES ||
            this.bytes + bytes > CurriculumMaterialCache.MAX_BYTES) {
          this.remove(this.entries.keys().next().value!);
        }
        this.entries.set(key, { lessonId, value, bytes, expiresAt: Date.now() + CurriculumMaterialCache.TTL_MS });
        this.bytes += bytes;
      }
      return value;
    }).finally(() => {
      if (this.pending.get(key) === entry) this.pending.delete(key);
    }) };
    this.pending.set(key, entry);
    return entry.promise;
  }

  private remove(key: string) {
    const entry = this.entries.get(key);
    if (entry) this.bytes -= entry.bytes;
    this.entries.delete(key);
  }
}
