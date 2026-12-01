import { createServer } from 'node:http';
import { TextDecoder } from 'node:util';

const publicPath = '/api/experiences';
const adminPath = '/api/admin/experiences';
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const themes = new Set(['reuse', 'open_source', 'data']);
const maxBytes = 24 * 1024;

class ApiError extends Error {
  constructor(status, code, message, fields) {
    super(message);
    Object.assign(this, { status, code, fields });
  }
}

const invalid = (fields) => new ApiError(400, 'VALIDATION_ERROR', 'Requête invalide.', fields);
const missing = () => new ApiError(404, 'NOT_FOUND', 'Ressource introuvable.');

function send(response, status, body) {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  response.end(JSON.stringify(body));
}

async function readJson(request, response) {
  if (request.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json') {
    throw invalid({ body: 'Le contenu doit être au format application/json.' });
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > maxBytes) {
      response.setHeader('Connection', 'close');
      throw invalid({ body: 'Le corps de la requête dépasse 24 Kio.' });
    }
    chunks.push(chunk);
  }
  let value;
  try {
    value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)));
  } catch {
    throw invalid({ body: 'Le document JSON est invalide.' });
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw invalid({ body: 'Un objet JSON est attendu.' });
  }
  return value;
}

function submission(payload) {
  const fields = {};
  function validateText(field, min, max) {
    const value = typeof payload[field] === 'string' ? payload[field].trim() : '';
    const length = [...value].length;
    if (length < min || length > max || /[\u0000\uD800-\uDFFF]/u.test(value)) {
      fields[field] = `Saisissez un texte valide de ${min} à ${max} caractères.`;
    }
    return value;
  }
  const school_name = validateText('schoolName', 2, 100);
  const body = validateText('body', 20, 1200);
  if (!themes.has(payload.theme)) fields.theme = 'Choisissez un thème parmi reuse, open_source et data.';
  if (Object.keys(fields).length) throw invalid(fields);
  return { school_name, body, theme: payload.theme };
}

function experienceItem(row) {
  return {
    id: row.id,
    schoolName: row.school_name,
    theme: row.theme,
    body: row.body,
    createdAt: new Date(row.created_at).toISOString(),
  };
}

const reviewedAt = (row) => row.reviewed_at === null ? null : new Date(row.reviewed_at).toISOString();

async function requireModerator(request, supabase) {
  const token = request.headers.authorization?.match(/^Bearer ([^\s,]+)$/i)?.[1];
  const user = token && await supabase.getUser(token);
  if (!user?.id) throw new ApiError(401, 'UNAUTHENTICATED', 'Connectez-vous avec une session valide.');
  if (user.app_metadata?.moderator !== true) {
    throw new ApiError(403, 'FORBIDDEN', 'Ce compte ne dispose pas du droit de modération.');
  }
}

function submissionLimiter() {
  const attempts = new Map();
  let nextCleanup = 0;
  const windowMs = 60_000;
  return (ip) => {
    const now = Date.now();
    if (now >= nextCleanup) {
      for (const [address, bucket] of attempts) {
        if (bucket.expires <= now) attempts.delete(address);
      }
      nextCleanup = now + windowMs;
    }
    let bucket = attempts.get(ip);
    if (!bucket || bucket.expires <= now) {
      if (!bucket && attempts.size >= 10_000) return 60;
      bucket = { count: 0, expires: now + windowMs };
      attempts.set(ip, bucket);
    }
    if (bucket.count >= 5) return Math.ceil((bucket.expires - now) / 1000);
    bucket.count += 1;
    return 0;
  };
}

export function createHandler({ supabase, frontendOrigin }) {
  const limitSubmission = submissionLimiter();
  return async (request, response) => {
    const path = request.url.split('?')[0];
    const { method } = request;
    const adminItem = path.match(/^\/api\/admin\/experiences\/([^/]+)$/);
    const originAllowed = frontendOrigin && request.headers.origin === frontendOrigin;
    response.setHeader('Vary', 'Origin');
    response.setHeader('Cache-Control', 'no-store');
    if (originAllowed) response.setHeader('Access-Control-Allow-Origin', frontendOrigin);

    try {
      if (method === 'OPTIONS' && originAllowed && (path === publicPath || path === adminPath || adminItem)) {
        response.writeHead(204, {
          'Access-Control-Allow-Methods': 'GET, POST, PATCH, OPTIONS',
          'Access-Control-Allow-Headers': 'Content-Type, Authorization',
        });
        return response.end();
      }

      if (method === 'GET' && path === publicPath) {
        const rows = await supabase.list('approved');
        return send(response, 200, { items: rows.map(experienceItem) });
      }
      if (method === 'POST' && path === publicPath) {
        const retryAfter = limitSubmission(request.socket.remoteAddress);
        if (retryAfter) {
          response.setHeader('Retry-After', retryAfter);
          throw new ApiError(429, 'RATE_LIMITED', 'Trop de soumissions. Réessayez dans quelques instants.');
        }
        const item = await supabase.submit(submission(await readJson(request, response)));
        return send(response, 201, { id: item.id, status: item.status });
      }
      if (method === 'GET' && path === adminPath) {
        await requireModerator(request, supabase);
        const rows = await supabase.list('pending');
        return send(response, 200, {
          items: rows.map((row) => ({ ...experienceItem(row), status: row.status, reviewedAt: reviewedAt(row) })),
        });
      }
      if (method === 'PATCH' && adminItem) {
        await requireModerator(request, supabase);
        const [, id] = adminItem;
        if (!uuid.test(id)) throw invalid({ id: 'Un UUID valide est attendu.' });
        const { status } = await readJson(request, response);
        if (status !== 'approved' && status !== 'rejected') {
          throw invalid({ status: 'Choisissez approved ou rejected.' });
        }
        const result = await supabase.moderate(id, status);
        if (result.item) {
          const row = result.item;
          return send(response, 200, { id: row.id, status: row.status, reviewedAt: reviewedAt(row) });
        }
        if (!result.exists) throw missing();
        throw new ApiError(409, 'ALREADY_REVIEWED', 'Cette contribution a déjà été traitée.');
      }
      throw missing();
    } catch (error) {
      if (response.destroyed) return;
      if (error instanceof ApiError) {
        return send(response, error.status, { error: { code: error.code, message: error.message, fields: error.fields } });
      }
      console.error('Échec du traitement API', error.name);
      return send(response, 500, { error: { code: 'INTERNAL_ERROR', message: 'Une erreur interne est survenue.' } });
    }
  };
}

export function createApp(options) {
  return createServer({ requestTimeout: 20_000, headersTimeout: 10_000 }, createHandler(options));
}
