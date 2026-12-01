import { createHandler } from '../backend/src/app.js';
import { createSupabase } from '../backend/src/supabase.js';

const {
  SUPABASE_URL: url,
  SUPABASE_PUBLISHABLE_KEY: publishableKey,
  SUPABASE_SECRET_KEY: secretKey,
} = process.env;

const handler = url && publishableKey && secretKey
  ? createHandler({ supabase: createSupabase({ url, publishableKey, secretKey }) })
  : null;

export default function village(request, response) {
  if (!handler) {
    response.writeHead(503, { 'Content-Type': 'application/json' });
    return response.end(JSON.stringify({ error: { code: 'SERVICE_UNAVAILABLE' } }));
  }

  const route = new URL(request.url, 'http://localhost');
  if (route.pathname === '/api/village') {
    request.url = '/api/' + (route.searchParams.get('villageRoute') ?? '');
  }
  return handler(request, response);
}
