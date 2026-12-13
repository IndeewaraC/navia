import { NextResponse } from 'next/server';

export class RequestError extends Error {
  constructor(message: string, public status: number, public retryAfter?: number) {
    super(message);
  }
}

export async function readJson(request: Request, maxBytes = 16_384): Promise<unknown> {
  const declaredLength = Number(request.headers.get('content-length'));
  if (declaredLength > maxBytes) throw new RequestError('Request body is too large.', 413);
  if (!request.body) throw new RequestError('Invalid JSON body.', 400);

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) {
        await reader.cancel();
        throw new RequestError('Request body is too large.', 413);
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch {
    throw new RequestError('Invalid JSON body.', 400);
  }
}

export function requestFailure(error: unknown) {
  if (!(error instanceof RequestError)) return null;
  return NextResponse.json({ error: error.message }, {
    status: error.status,
    headers: {
      'Cache-Control': 'no-store',
      ...(error.retryAfter ? { 'Retry-After': String(error.retryAfter) } : {}),
    },
  });
}
