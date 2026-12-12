import { readFileSync } from 'node:fs';
import vm from 'node:vm';

export const API_URL = 'https://keybox-pins-poc.example.workers.dev/api/v1/public/keybox_pins/lookup';
const source = readFileSync(new URL('../src/Code.gs', import.meta.url), 'utf8');

/** GASサービスだけをスタブ化。許可URLの追加はVM内の試験用ソースに限定する。 */
export function createGas({ properties = {}, fetch, approveMock = true, approveReal = false } = {}) {
  const calls = [];
  const settings = { LOOKUP_API_URL: API_URL, ...properties };
  const html = { title: null, meta: [], frameMode: null };
  const output = {
    setTitle(value) { html.title = value; return this; },
    addMetaTag(...value) { html.meta.push(value); return this; },
    setXFrameOptionsMode(value) { html.frameMode = value; return this; },
  };
  const template = { evaluate: () => output };
  const context = vm.createContext({
    PropertiesService: { getScriptProperties: () => ({ getProperty: key => settings[key] ?? null }) },
    UrlFetchApp: {
      fetch(url, options) {
        calls.push({ url, options: JSON.parse(JSON.stringify(options)) });
        return fetch ? fetch(url, options) : response(200, sample());
      },
    },
    HtmlService: {
      createTemplateFromFile(name) { html.templateName = name; return template; },
      XFrameOptionsMode: { ALLOWALL: 'ALLOWALL' },
    },
    // 予約番号・PIN・トークンをログへ出す変更が入るとテストが失敗する。
    console: { log() { throw new Error('Unexpected logging'); }, error() { throw new Error('Unexpected logging'); } },
    Logger: { log() { throw new Error('Unexpected logging'); } },
  });
  let testSource = source;
  if (approveMock) testSource = testSource.replace('mock: Object.freeze([])', `mock: Object.freeze([${JSON.stringify(API_URL)}])`);
  if (approveReal) testSource = testSource.replace('real: Object.freeze([])', `real: Object.freeze([${JSON.stringify(API_URL)}])`);
  vm.runInContext(testSource, context, { filename: 'Code.gs' });
  return {
    lookup: (site = '1', reservation = 'POC-OK') => JSON.parse(JSON.stringify(context.lookupPins(site, reservation))),
    doGet: () => context.doGet(),
    context, calls, settings, html, template,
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
