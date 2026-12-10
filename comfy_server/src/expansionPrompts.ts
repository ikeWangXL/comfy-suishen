import { randomUUID } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { AppDatabase } from './database.js';
import { readJsonBody } from './http/middleware.js';
import { sendSuccess } from './http/envelope.js';
import { httpError } from './http/errors.js';

interface ExpansionPrompt { id: string; name: string; text: string }
const key = 'expansionPrompts';

export function listExpansionPrompts(db: AppDatabase): ExpansionPrompt[] {
  return db.getSetting<ExpansionPrompt[]>(key) ?? [];
}

export function globalPromptText(db: AppDatabase, id: unknown): string | undefined {
  if (id === undefined || id === '') return undefined;
  const item = listExpansionPrompts(db).find(prompt => prompt.id === id);
  if (!item) throw httpError('INVALID_REQUEST', '这条全局扩写提示词已删除，请重新选择。');
  return item.text;
}

export async function handleExpansionPrompts(req: IncomingMessage, res: ServerResponse,
  requestId: string, db: AppDatabase, id?: string): Promise<void> {
  const method = req.method;
  if (!id && method === 'GET') return sendSuccess(res, { items: listExpansionPrompts(db) }, requestId);
  if (!(id ? method === 'PUT' || method === 'DELETE' : method === 'POST')) throw httpError('NOT_FOUND', '接口不存在。');
  const body = method === 'DELETE' ? null : await readJsonBody(req);
  const items = listExpansionPrompts(db);
  const index = items.findIndex(item => item.id === id);
  if (id && index < 0) throw httpError('NOT_FOUND', '这条全局扩写提示词已删除。');
  if (method === 'DELETE') {
    items.splice(index, 1);
  } else {
    if (!body || typeof body !== 'object' || !('name' in body) || typeof body.name !== 'string' ||
      !body.name.trim() || !('text' in body) || typeof body.text !== 'string' || !body.text.trim()) {
      throw httpError('INVALID_REQUEST', '请填写提示词名称和内容。');
    }
    const item = { id: id ?? randomUUID(), name: body.name.trim(), text: body.text };
    if (id) items[index] = item;
    else items.push(item);
  }
  db.setSetting(key, items);
  sendSuccess(res, { items }, requestId);
}
