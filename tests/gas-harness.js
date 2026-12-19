import { readFileSync } from 'node:fs';
import { formatWithOptions } from 'node:util';
import { Script } from 'node:vm';

export const API_URL = 'https://api.example.test/api/v1/public/keybox_pins/lookup';

const source = readFileSync(new URL('../src/Code.gs', import.meta.url), 'utf8');
const allowlist = /^const APPROVED_LOOKUP_URLS_ = Object\.freeze\(\[[^\]]*\]\);/m;
if (!allowlist.test(source)) {
  throw new Error('Could not configure the GAS lookup URL allowlist for testing');
}

// Approve the fixture URL in the VM so the real configuration check still runs.
const script = new Script(
  source.replace(allowlist, `const APPROVED_LOOKUP_URLS_ = Object.freeze([${JSON.stringify(API_URL)}]);`),
  { filename: 'Code.gs' },
);

export function createGas(fetchResponse = () => { throw new Error('Unexpected API request'); }) {
  const requests = [];
  const logs = [];

  function captureLog(...args) {
    logs.push(formatWithOptions({ depth: null }, ...args));
  }

  const sandbox = {
    PropertiesService: {
      getScriptProperties() {
        return {
          getProperty(key) {
            return key === 'LOOKUP_API_URL' ? API_URL : null;
          },
        };
      },
    },
    UrlFetchApp: {
      fetch(url, options) {
        requests.push({ url, options });
        return fetchResponse(url, options);
      },
    },
    Logger: { log: captureLog },
    console: {
      log: captureLog,
      debug: captureLog,
      info: captureLog,
      warn: captureLog,
      error: captureLog,
    },
  };
  script.runInNewContext(sandbox);

  return {
    requests,
    logs,
    lookup(...args) {
      return structuredClone(sandbox.lookupPins(...args));
    },
  };
}
