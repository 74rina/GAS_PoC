import { readFileSync } from 'node:fs';
import { formatWithOptions } from 'node:util';
import vm from 'node:vm';

export const API_URL = 'https://api.example.test/api/v1/public/keybox_pins/lookup';
const source = readFileSync(new URL('../src/Code.gs', import.meta.url), 'utf8');

/** GASサービスだけをスタブ化。許可URLの追加はVM内の試験用ソースに限定する。 */
export function createGas({ properties = {}, fetch, approveUrl = true } = {}) {
  const calls = [];
  const logs = [];
  // GASのログはテスト内だけで捕捉し、標準出力には流さない。
  const captureLog = (...args) => { logs.push(formatWithOptions({ depth: null }, ...args)); };
  const settings = { LOOKUP_API_URL: API_URL, ...properties };
  const html = { title: null, meta: [], frameMode: null };
  const output = {
    setTitle(value) { html.title = value; return this; },
    addMetaTag(...value) { html.meta.push(value); return this; },
    setXFrameOptionsMode(value) { html.frameMode = value; return this; },
  };
  const context = vm.createContext({
    PropertiesService: { getScriptProperties: () => ({ getProperty: key => settings[key] ?? null }) },
    UrlFetchApp: {
      fetch(url, options) {
        calls.push({ url, options: JSON.parse(JSON.stringify(options)) });
        return fetch ? fetch(url, options) : response(200, sample());
      },
    },
    HtmlService: {
      createHtmlOutputFromFile(name) { html.fileName = name; return output; },
      XFrameOptionsMode: { ALLOWALL: 'ALLOWALL' },
    },
    console: { log: captureLog, debug: captureLog, info: captureLog, warn: captureLog, error: captureLog },
    Logger: { log: captureLog },
  });
  let testSource = source;
  if (approveUrl) testSource = testSource.replace(
    'const APPROVED_LOOKUP_URLS_ = Object.freeze([]);',
    `const APPROVED_LOOKUP_URLS_ = Object.freeze([${JSON.stringify(API_URL)}]);`
  );
  vm.runInContext(testSource, context, { filename: 'Code.gs' });
  return {
    lookup: (reservation = 'POC-OK', space = '1') => JSON.parse(JSON.stringify(context.lookupPins(reservation, space))),
    doGet: () => context.doGet(),
    context, calls, logs, settings, html,
  };
}

export function response(status, data, raw = false) {
  return { getResponseCode: () => status, getContentText: () => raw ? data : JSON.stringify(data) };
}

export function sample() {
  return {
    space_name: 'PoC用会議室',
    current_pin: { pin: '0123', valid_from: '2026-12-01' },
    previous_pins: [
      { pin: '0456', valid_from: '2026-11-01' },
      { pin: '0789', valid_from: '2026-10-01' },
      { pin: '0987', valid_from: '2026-09-01' },
    ],
  };
}
