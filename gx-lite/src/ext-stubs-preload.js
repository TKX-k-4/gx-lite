'use strict';
// Runs in extension pages and extension background workers (never in normal web pages).
// Adds the chrome.* APIs Electron does not have, so extensions that use them work instead of crashing with
// "Cannot read properties of undefined": chrome.tabGroups, chrome.tabs.group/ungroup, chrome.downloads and chrome.sidePanel.
// The real work happens in the main process (src/main.js, 'gx:ext').
const { contextBridge, ipcRenderer } = require('electron');
if (typeof location !== 'undefined' && location.protocol === 'chrome-extension:') {
  const call = (op, payload) => ipcRenderer.invoke('gx:ext', op, payload);
  try {
    contextBridge.executeInMainWorld({
      args: [call],
      func: (call) => {
        const c = globalThis.chrome;
        if (!c) return;
        const clone = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));
        const ev = () => ({ addListener() {}, removeListener() {}, hasListener() { return false; }, hasListeners() { return false; } });
        const clean = (err) => String((err && err.message) || err).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
        // chrome APIs take a callback or return a promise: do both
        const settle = (promise, args) => {
          const cb = args.find((a) => typeof a === 'function');
          if (!cb) return promise.catch((err) => { throw new Error(clean(err)); });
          promise.then((v) => { try { cb(v); } catch (e) {} }, (err) => {
            try { Object.defineProperty(c.runtime, 'lastError', { value: { message: clean(err) }, configurable: true }); } catch (e) {}
            try { cb(); } catch (e) {}
            try { Object.defineProperty(c.runtime, 'lastError', { value: undefined, configurable: true }); } catch (e) {}
          });
          return undefined;
        };
        const fn = (value) => function (...args) { return settle(Promise.resolve(value), args); };
        const obj = (v) => (v && typeof v === 'object' ? clone(v) : {});

        // chrome.sidePanel: GX Lite has no side panel for extensions, so these do nothing
        if (!c.sidePanel) c.sidePanel = { setOptions: fn(), getOptions: fn({}), setPanelBehavior: fn(), getPanelBehavior: fn({ openPanelOnActionClick: false }), open: fn(), onOpened: ev(), onClosed: ev() };

        // chrome.tabGroups: backed by GX Lite's own tab groups
        if (!c.tabGroups) {
          c.tabGroups = {
            TAB_GROUP_ID_NONE: -1,
            query: (...a) => settle(call('groups.query', obj(a[0])), a),
            get: (...a) => settle(call('groups.get', a[0]), a),
            update: (...a) => settle(call('groups.update', { id: a[0], props: obj(a[1]) }), a),
            move: (...a) => settle(call('groups.get', a[0]), a),
            onCreated: ev(), onUpdated: ev(), onMoved: ev(), onRemoved: ev()
          };
        }

        if (c.tabs) {
          if (!c.tabs.group) c.tabs.group = (...a) => settle(call('tabs.group', obj(a[0])), a);
          if (!c.tabs.ungroup) c.tabs.ungroup = (...a) => settle(call('tabs.ungroup', clone([].concat(a[0]))), a);
          // chrome.tabs.query: add the groupId filter, and include "sleeping" tabs (tabs GX Lite has unloaded to save memory)
          if (c.tabs.query && !c.tabs.query.__gx) {
            const orig = c.tabs.query.bind(c.tabs);
            const query = (...a) => {
              const info = obj(a[0]);
              const base = Object.assign({}, info);
              delete base.groupId;
              const live = new Promise((resolve, reject) => {
                try { const r = orig(base, (res) => resolve(res || [])); if (r && typeof r.then === 'function') r.then(resolve, reject); } catch (e) { reject(e); }
              });
              const all = Promise.all([live, call('tabs.sleeping', info).catch(() => [])]).then(([now, asleep]) => {
                const list = (now || []).filter((t) => info.groupId === undefined || (t.groupId === undefined ? -1 : t.groupId) === info.groupId);
                return list.concat(asleep || []);
              });
              return settle(all, a);
            };
            query.__gx = true;
            try { c.tabs.query = query; } catch (e) {}
          }
        }

        // chrome.downloads: saves through GX Lite's own downloads (so you still choose where it goes)
        if (!c.downloads) {
          const toDataUrl = (blob) => new Promise((res, rej) => { const fr = new FileReader(); fr.onload = () => res(fr.result); fr.onerror = () => rej(fr.error); fr.readAsDataURL(blob); });
          c.downloads = {
            download: (...a) => {
              const o = obj(a[0]);
              const go = (url) => call('downloads.download', { url, filename: o.filename });
              const p = typeof o.url === 'string' && o.url.startsWith('blob:') ? fetch(o.url).then((r) => r.blob()).then(toDataUrl).then(go) : go(o.url);
              return settle(p, a);
            },
            search: (...a) => settle(Promise.resolve([]), a),
            pause: fn(), resume: fn(), cancel: fn(), erase: fn([]), showDefaultFolder() {}, show() {}, open() {},
            onCreated: ev(), onChanged: ev(), onErased: ev(), onDeterminingFilename: ev()
          };
        }
      }
    });
  } catch (e) { /* older Electron: nothing is added */ }
}
