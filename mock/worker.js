/**
 * 架空データだけを返す独立したAPI。実予約・実PINを追加しないこと。
 * 実システムのAPI仕様・予約情報・スペース情報を表すものではない。
 */
const LOOKUP_PATH = '/api/v1/public/keybox_pins/lookup';
const MAX_RESERVATION_LENGTH = 128;
const MAX_SPACE_LENGTH = 64;
const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f-\u009f]/;
const RESERVATION_SPACES = new Map([
  ['POC-OK', 'POC-SPACE-001'],
  ['POC-OK-2', 'POC-SPACE-002'],
  ['POC-NOT-FOUND', 'POC-SPACE-001'],
  ['POC-RATE-LIMIT', 'POC-SPACE-001'],
  ['POC-SERVER-ERROR', 'POC-SPACE-001'],
  ['POC-INVALID-JSON', 'POC-SPACE-001'],
  ['POC-INVALID-DATA', 'POC-SPACE-001'],
]);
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

function isValidId(value, maxLength) {
  return (
    typeof value === 'string' &&
    value.length <= maxLength &&
    value.trim().length > 0 &&
    !CONTROL_CHARACTERS.test(value)
  );
}

function lookup(request) {
  const url = new URL(request.url);
  if (url.pathname !== LOOKUP_PATH) return error('NOT_FOUND', 404);
  if (request.method !== 'GET') return error('METHOD_NOT_ALLOWED', 405, { Allow: 'GET' });

  const reservationIds = url.searchParams.getAll('reservation_id');
  const spaceIds = url.searchParams.getAll('space_id');
  if (
    url.searchParams.has('site_id') ||
    url.searchParams.has('reservation_id_at_site') ||
    reservationIds.length !== 1 ||
    spaceIds.length !== 1 ||
    !isValidId(reservationIds[0], MAX_RESERVATION_LENGTH) ||
    !isValidId(spaceIds[0], MAX_SPACE_LENGTH)
  ) {
    return error('INVALID_INPUT', 422);
  }

  const reservationId = reservationIds[0].trim();
  const spaceId = spaceIds[0].trim();
  if (RESERVATION_SPACES.get(reservationId) !== spaceId) return error('NOT_FOUND', 404);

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
    case 'POC-OK-2':
      return json({
        space_name: 'PoC用会議室2（架空）',
        current_pin: { pin: '0099', valid_from: '2026-12-01' },
        previous_pins: [],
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
