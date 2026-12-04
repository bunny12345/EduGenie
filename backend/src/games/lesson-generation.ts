import { SupabaseService } from '../supabase.service';

export function generatedQuestionKey(text: string): string {
  return String(text).trim().toLowerCase().replace(/\s+/g, ' ').replace(/[?!.]+$/, '').trim();
}

export async function readGenerationRows(
  db: SupabaseService,
  table: string,
  filters: Array<[string, string]>,
): Promise<any[]> {
  const rows: any[] = [];
  const pageSize = 500;
  for (let offset = 0; ; offset += pageSize) {
    let query = db.client.from(table).select('*');
    for (const [key, value] of filters) query = query.eq(key, value);
    const result = await query.order('id').range(offset, offset + pageSize - 1);
    if (result.error) throw new Error(`Unable to read ${table} for lesson generation: ${result.error.message}`);
    rows.push(...(result.data || []));
    if ((result.data || []).length < pageSize) return rows;
  }
}

export async function runLessonGeneration<T>(
  pending: Map<string, Promise<void>>,
  lessonId: string,
  generate: () => Promise<T>,
): Promise<T> {
  const previous = pending.get(lessonId);
  let release: () => void;
  const current = new Promise<void>((resolve) => { release = resolve; });
  pending.set(lessonId, current);
  await previous;
  try {
    return await generate();
  } finally {
    release();
    if (pending.get(lessonId) === current) pending.delete(lessonId);
  }
}
