/**
 * 架空データだけを返す独立したAPI。実予約・実PINを追加しないこと。
 * site_idはkaigiwebの定数に合わせる（Googleカレンダーの2は対象外）。
 */
export const MOCK_SITE_IDS = Object.freeze(['1', '3', '11', '12', '13']);

const LOOKUP_PATH = '/api/v1/public/keybox_pins/lookup';
const MAX_RESERVATION_LENGTH = 128;
const RESPONSE_HEADERS = {
  'Content-Type': 'application/json; charset=utf-8',
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
};

function json(body, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...RESPONSE_HEADERS, ...extraHeaders },
  });
}

function error(code, status, extraHeaders) {
  return json({ error: { code } }, status, extraHeaders);
}

function lookup(request) {
  const url = new URL(request.url);
  if (url.pathname !== LOOKUP_PATH) return error('NOT_FOUND', 404);
  if (request.method !== 'GET') return error('METHOD_NOT_ALLOWED', 405, { Allow: 'GET' });

  const siteIds = url.searchParams.getAll('site_id');
  const reservationIds = url.searchParams.getAll('reservation_id_at_site');
  const siteId = siteIds[0];
  const reservationId = (reservationIds[0] || '').trim();
  if (
    siteIds.length !== 1 ||
    reservationIds.length !== 1 ||
    !MOCK_SITE_IDS.includes(siteId) ||
    !reservationId ||
    reservationId.length > MAX_RESERVATION_LENGTH ||
    /[\u0000-\u001f\u007f]/.test(reservationId)
  ) {
    return error('INVALID_INPUT', 422);
  }

  switch (reservationId) {
    case 'POC-OK':
      return json({
        space_name: 'PoC用会議室（架空）',
        current_pin: { pin: '0123', valid_from: '2026-12-01' },
        // GAS側が直前2件だけ返すことも検証するため、モックは3件返す。
        previous_pins: [
          { pin: '0456', valid_from: '2026-11-01' },
          { pin: '0789', valid_from: '2026-10-01' },
          { pin: '0987', valid_from: '2026-09-01' },
        ],
      });
    case 'POC-RATE-LIMIT':
      return error('RATE_LIMITED', 429, { 'Retry-After': '60' });
    case 'POC-SERVER-ERROR':
      return error('INTERNAL_ERROR', 500);
    case 'POC-INVALID-JSON':
      return new Response('{"space_name":', { status: 200, headers: RESPONSE_HEADERS });
    case 'POC-INVALID-DATA':
      // 数値PINは先頭0を保持できないため、GASが拒否するべき不正な形。
      return json({
        space_name: 'PoC用会議室（架空）',
        current_pin: { pin: 123, valid_from: '2026-12-01' },
        previous_pins: [],
      });
    case 'POC-NOT-FOUND':
    default:
      return error('NOT_FOUND', 404);
  }
}

export default {
  fetch(request) {
    return lookup(request);
  },
};
