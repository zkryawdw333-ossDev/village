import { validateExperienceInput } from '../utils/validation.js';

const rawBaseUrl = import.meta.env.VITE_API_BASE_URL?.trim() || '';
const API_BASE_URL = rawBaseUrl.replace(/\/+$/, '');
const USE_MOCKS =
  import.meta.env.VITE_USE_MOCKS === 'true' || rawBaseUrl.length === 0;

export const isMockApiMode = USE_MOCKS;

const MOCK_STORAGE_KEY = 'village_resistant_experiences_v1';

const DEFAULT_MOCK_ITEMS = [
  {
    id: '11111111-1111-4111-8111-111111111111',
    schoolName: 'Lycée Jean-Jaurès (Montreuil)',
    theme: 'reuse',
    body: 'Nous avons monté un atelier de réemploi avec 12 élèves volontaires : 18 anciens PC du CDI ont reçu un SSD de récupération et Linux Mint. Ils tournent aujourd’hui en salle de permanence.',
    status: 'approved',
    createdAt: '2026-11-24T10:15:00.000Z',
    reviewedAt: '2026-11-24T14:00:00.000Z',
  },
  {
    id: '22222222-2222-4222-8222-222222222222',
    schoolName: 'Lycée Olympe-de-Gouges (Toulouse)',
    theme: 'open_source',
    body: 'Passage progressif à LibreOffice et aux formats ouverts ODT en Seconde : les élèves retrouvent exactement les mêmes outils à la maison sans payer de licence.',
    status: 'approved',
    createdAt: '2026-11-20T09:30:00.000Z',
    reviewedAt: '2026-11-20T16:45:00.000Z',
  },
  {
    id: '33333333-3333-4333-8333-333333333333',
    schoolName: 'Lycée Marie-Curie (Sceaux)',
    theme: 'data',
    body: 'Audit complet des outils numériques utilisés en classe et migration des quiz vers une instance académique hébergée sur Apps.education.fr avec export régulier.',
    status: 'pending',
    createdAt: '2026-11-29T17:20:00.000Z',
    reviewedAt: null,
  },
];

export class ApiError extends Error {
  constructor({ status = 500, code = 'INTERNAL_ERROR', message, fields = null }) {
    super(message || 'Une erreur est survenue.');
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.fields = fields;
  }
}

const DEFAULT_ERROR_MESSAGES = {
  VALIDATION_ERROR: 'Certains champs du formulaire sont invalides.',
  UNAUTHENTICATED: 'Votre session a expiré. Veuillez vous reconnecter.',
  FORBIDDEN: 'Votre compte ne dispose pas des droits de modération.',
  NOT_FOUND: 'La contribution demandée est introuvable.',
  ALREADY_REVIEWED: 'Cette contribution a déjà été modérée.',
  RATE_LIMITED: 'Trop de tentatives. Merci de patienter quelques instants.',
  INTERNAL_ERROR: 'Le serveur rencontre une erreur temporaire.',
};

function readMockStore() {
  try {
    const raw = window.localStorage.getItem(MOCK_STORAGE_KEY);
    if (!raw) {
      window.localStorage.setItem(
        MOCK_STORAGE_KEY,
        JSON.stringify(DEFAULT_MOCK_ITEMS)
      );
      return [...DEFAULT_MOCK_ITEMS];
    }
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [...DEFAULT_MOCK_ITEMS];
  } catch {
    return [...DEFAULT_MOCK_ITEMS];
  }
}

function writeMockStore(items) {
  try {
    window.localStorage.setItem(MOCK_STORAGE_KEY, JSON.stringify(items));
  } catch {
    // Ignorer si localStorage est indisponible
  }
}

function generateUuid() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (char) => {
    const r = (Math.random() * 16) | 0;
    const v = char === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

function delay(ms = 220) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function requestJson(path, options = {}) {
  const url = `${API_BASE_URL}${path}`;
  let response;

  try {
    response = await fetch(url, {
      ...options,
      headers: {
        'Content-Type': 'application/json',
        ...(options.headers || {}),
      },
    });
  } catch {
    throw new ApiError({
      status: 0,
      code: 'NETWORK_ERROR',
      message:
        'Impossible de joindre le serveur. Vérifiez votre connexion ou l’URL de l’API.',
    });
  }

  let payload = null;
  try {
    payload = await response.json();
  } catch {
    payload = null;
  }

  if (!response.ok) {
    const err = payload?.error || {};
    const code = err.code || 'INTERNAL_ERROR';
    throw new ApiError({
      status: response.status,
      code,
      message:
        err.message ||
        DEFAULT_ERROR_MESSAGES[code] ||
        'Une erreur inattendue est survenue.',
      fields: err.fields || null,
    });
  }

  return payload;
}

export async function getPublicExperiences() {
  if (USE_MOCKS) {
    await delay(180);
    const items = readMockStore()
      .filter((item) => item.status === 'approved')
      .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt))
      .map(({ id, schoolName, theme, body, createdAt }) => ({
        id,
        schoolName,
        theme,
        body,
        createdAt,
      }));
    return { items };
  }

  const data = await requestJson('/api/experiences', { method: 'GET' });
  const items = Array.isArray(data?.items)
    ? [...data.items].sort(
        (a, b) => new Date(b.createdAt) - new Date(a.createdAt)
      )
    : [];
  return { items };
}

export async function submitExperience(input) {
  if (USE_MOCKS) {
    await delay(260);
    const validation = validateExperienceInput(input);
    if (!validation.valid) {
      throw new ApiError({
        status: 400,
        code: 'VALIDATION_ERROR',
        message: DEFAULT_ERROR_MESSAGES.VALIDATION_ERROR,
        fields: validation.fields,
      });
    }

    const items = readMockStore();
    const newItem = {
      id: generateUuid(),
      schoolName: validation.values.schoolName,
      theme: validation.values.theme,
      body: validation.values.body,
      status: 'pending',
      createdAt: new Date().toISOString(),
      reviewedAt: null,
    };
    items.unshift(newItem);
    writeMockStore(items);
    return { id: newItem.id, status: 'pending' };
  }

  return requestJson('/api/experiences', {
    method: 'POST',
    body: JSON.stringify({
      schoolName: input.schoolName?.trim() ?? '',
      theme: input.theme?.trim() ?? '',
      body: input.body?.trim() ?? '',
    }),
  });
}

export async function getPendingExperiences(accessToken) {
  if (!accessToken) {
    throw new ApiError({
      status: 401,
      code: 'UNAUTHENTICATED',
      message: DEFAULT_ERROR_MESSAGES.UNAUTHENTICATED,
    });
  }

  if (USE_MOCKS) {
    await delay(200);
    const items = readMockStore()
      .filter((item) => item.status === 'pending')
      .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt))
      .map(({ id, schoolName, theme, body, createdAt, status, reviewedAt }) => ({
        id,
        schoolName,
        theme,
        body,
        createdAt,
        status,
        reviewedAt,
      }));
    return { items };
  }

  return requestJson('/api/admin/experiences', {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${accessToken}`,
    },
  });
}

export async function reviewExperience(id, status, accessToken) {
  if (!accessToken) {
    throw new ApiError({
      status: 401,
      code: 'UNAUTHENTICATED',
      message: DEFAULT_ERROR_MESSAGES.UNAUTHENTICATED,
    });
  }

  if (USE_MOCKS) {
    await delay(220);
    const items = readMockStore();
    const index = items.findIndex((item) => item.id === id);
    if (index === -1) {
      throw new ApiError({
        status: 404,
        code: 'NOT_FOUND',
        message: DEFAULT_ERROR_MESSAGES.NOT_FOUND,
      });
    }
    if (items[index].status !== 'pending') {
      throw new ApiError({
        status: 409,
        code: 'ALREADY_REVIEWED',
        message: DEFAULT_ERROR_MESSAGES.ALREADY_REVIEWED,
      });
    }
    if (status !== 'approved' && status !== 'rejected') {
      throw new ApiError({
        status: 400,
        code: 'VALIDATION_ERROR',
        message: 'Statut de modération invalide.',
      });
    }

    const reviewedAt = new Date().toISOString();
    items[index] = {
      ...items[index],
      status,
      reviewedAt,
    };
    writeMockStore(items);
    return { id, status, reviewedAt };
  }

  return requestJson(`/api/admin/experiences/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    headers: {
      Authorization: `Bearer ${accessToken}`,
    },
    body: JSON.stringify({ status }),
  });
}
