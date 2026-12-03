import { readFile } from 'node:fs/promises';

let moduleId = 0;

export async function importWithClient(file, client) {
  globalThis.__testClient = client;
  const stub = `export const getAuth = (...args) => globalThis.__testClient.getAuth(...args);
  export { hostPermissionPattern } from '${new URL('../ncClient.js', import.meta.url).href}';
export const normalizeServerUrl = (...args) => globalThis.__testClient.normalizeServerUrl(...args);
export const saveAuth = (...args) => globalThis.__testClient.saveAuth(...args);
export const uploadToNextcloud = (...args) => globalThis.__testClient.uploadToNextcloud(...args);
export const listNextcloudFolder = (...args) => globalThis.__testClient.listNextcloudFolder(...args);
export const createPublicShare = (...args) => globalThis.__testClient.createPublicShare(...args);`;
  const stubUrl = `data:text/javascript;base64,${Buffer.from(stub).toString('base64')}`;
  const source = (await readFile(new URL(`../${file}`, import.meta.url), 'utf8'))
    .replace("'./ncClient.js'", `'${stubUrl}'`)
    .replace("'./assetUtils.js'", `'${new URL('../assetUtils.js', import.meta.url).href}'`);
  await import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}#${moduleId++}`);
}

export function element() {
  const listeners = {};
  return {
    listeners,
    style: {},
    classList: { add() {}, remove() {} },
    value: '',
    textContent: '',
    disabled: false,
    children: [],
    files: [],
    addEventListener(name, fn) { listeners[name] = fn; },
    append(child) { this.children.push(child); },
    replaceChildren(...children) { this.children = children; },
    querySelectorAll(selector) {
      if (selector !== 'button') throw new Error(`Unexpected selector: ${selector}`);
      return this.children.flatMap((child) => child.children);
    },
    click() { return listeners.click?.({ preventDefault() {} }); },
    select() { this.selected = true; }
  };
}

export async function waitFor(predicate) {
  for (let i = 0; i < 100; i++) {
    if (predicate()) return;
    await new Promise((resolve) => setImmediate(resolve));
  }
  throw new Error('Timed out waiting for the UI');
}
