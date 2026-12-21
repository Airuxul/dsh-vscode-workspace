window.__ModuleLoader__.load({
  id: '@local/dsh-vscode-workspace',
  factory(require) {
    const React = require('react');
    const h = React.createElement;
    const delivered = new Set();
    const codeReferenceSource = 'dsh-vscode-code';

    function route(operation, sessionId, init = {}) {
      const query = new URLSearchParams({ sessionId });
      return fetch('/api/dsh-vscode-workspace/' + operation + '?' + query, {
        cache: 'no-store',
        credentials: 'same-origin',
        ...init,
      });
    }

    async function responseJson(response) {
      const text = await response.text();
      let value;
      try { value = text ? JSON.parse(text) : {}; }
      catch { throw new Error(`VS Code Web API returned non-JSON (${response.status}): ${text.slice(0, 240)}`); }
      if (!response.ok) throw new Error(value?.error || `VS Code Web API request failed (${response.status}).`);
      return value;
    }

    function promptFor(packet) {
      if (!packet.text) return packet.title;
      const runs = packet.text.match(/`+/g) || [];
      const fence = '`'.repeat(Math.max(3, ...runs.map(run => run.length + 1)));
      return packet.title + '\n\n' + fence + '\n' + packet.text + '\n' + fence;
    }

    // One atomic DSH reference chip represents the whole code citation. The chip owns
    // display metadata; its opaque ref carries the code and is expanded by our registered
    // reference codec only when DSH serializes the draft for the model.
    function codeFence(text) {
      const runs = text.match(/`+/g) || [];
      return '`'.repeat(Math.max(3, ...runs.map(run => run.length + 1)));
    }

    async function serializeCodeReference(ref) {
      const value = JSON.parse(ref);
      if (!value || typeof value.mention !== 'string' || typeof value.text !== 'string') {
        throw new Error('Invalid VS Code code reference.');
      }
      const text = value.text.replace(/\r\n?/gu, '\n');
      const language = String(value.language || '').replace(/[^A-Za-z0-9_+#.-]/gu, '');
      const fence = codeFence(text);
      return value.mention + '\n\n' + fence + language + '\n' + text + (text.endsWith('\n') ? '' : '\n') + fence;
    }

    function codeReferenceDraft(input, packet) {
      const snapshot = input?.draftSnapshot;
      if (!snapshot || !packet?.text || !Array.isArray(snapshot.references)) return null;
      const titleMatch = /^(.*):(\d+)(?:-(\d+))?$/.exec(packet.title || '');
      const file = packet.file || titleMatch?.[1];
      if (!file) return null;
      const startLine = Number(packet.startLine ?? titleMatch?.[2]) || 1;
      const endLine = Math.max(startLine, Number(packet.endLine ?? titleMatch?.[3]) || startLine);
      const name = file.split('/').pop() || file;
      const root = String(packet.root || '').replaceAll('\\', '/').replace(/\/+$/, '');
      const absolute = (root ? root + '/' : '') + file;
      const mention = root && !/[\u0000-\u001f\u007f-\u009f"]/u.test(absolute)
        ? (/\s/u.test(absolute) ? '@"' + absolute + '"' : '@' + absolute)
        : null;
      if (!mention) return null;

      let text = String(snapshot.text || '');
      const references = snapshot.references.map(reference => ({ ...reference }));
      if (text !== '') {
        if (text.endsWith('\n\n')) { /* already separated */ }
        else if (text.endsWith('\n')) text += '\n';
        else text += '\n\n';
      }

      const source = String(packet.text).replace(/\r\n?/gu, '\n');
      const language = String(packet.language || '').replace(/[^A-Za-z0-9_+#.-]/gu, '');
      const range = startLine === endLine ? 'L' + startLine : 'L' + startLine + '-' + endLine;
      const label = name + ' ' + range;
      const ref = JSON.stringify({ mention, file, startLine, endLine, language, text: source, label });
      const offset = text.length;
      text += label;
      references.push({
        source: codeReferenceSource, ref, offset, length: label.length, label,
        appearance: 'file', clipboardText: label,
      });
      return {
        text,
        references,
        ...(snapshot.command === undefined ? {} : { command: snapshot.command }),
        ...(snapshot.quotes === undefined ? {} : { quotes: snapshot.quotes.map(quote => ({ ...quote })) }),
      };
    }

    // DSH Desktop intercepts its configurable shortcuts in Electron's main process before an
    // embedded page sees them, including while a Sidebar webview is focused. DSH has no
    // per-webview binding, so isolate the two keyboard owners by temporarily parking DSH's
    // configurable bindings while focus is inside our VS Code webview, then restoring the
    // exact previous overrides/defaults when focus returns to DSH.
    const shortcutLeaseKey = 'dshVscodeWorkspace.shortcutLease.v1';
    const legacyMigrationKey = 'dshVscodeWorkspace.globalCtrlPMigration.v1';
    const vscodeOrigins = new Set();
    const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
    const hasOwn = (object, key) => Object.prototype.hasOwnProperty.call(object, key);

    function rememberVscodeUrl(value) {
      try {
        const url = new URL(value);
        if (url.protocol === 'http:' || url.protocol === 'https:') vscodeOrigins.add(url.origin);
      } catch {}
    }

    function readShortcutLease() {
      try {
        const value = JSON.parse(window.localStorage.getItem(shortcutLeaseKey) || 'null');
        if (!value || value.version !== 1 || typeof value.owner !== 'string' ||
            !value.entries || typeof value.entries !== 'object' || Array.isArray(value.entries)) return null;
        return value;
      } catch {
        return null;
      }
    }

    function writeShortcutLease(lease) {
      try {
        if (!lease || Object.keys(lease.entries).length === 0) {
          window.localStorage.removeItem(shortcutLeaseKey);
          return;
        }
        window.localStorage.setItem(shortcutLeaseKey, JSON.stringify(lease));
      } catch {}
    }

    function desktopOverrides(snapshot) {
      return snapshot.document?.profiles?.['desktop:windows'] || {};
    }

    function isLegacyGlobalCtrlP(value) {
      return !!value && typeof value === 'object' && value.code === 'KeyP' &&
        Array.isArray(value.modifiers) && value.modifiers.length === 2 &&
        value.modifiers.includes('primary') && value.modifiers.includes('alt') &&
        value.secondCode === undefined;
    }

    function installVscodeShortcutPassThrough(ctx) {
      const shortcuts = ctx.shortcuts;
      if (!shortcuts || shortcuts.runtime !== 'desktop' || shortcuts.platform !== 'windows') return () => {};

      const owner = Date.now().toString(36) + '-' + Math.random().toString(36).slice(2);
      let lease = readShortcutLease();
      if (lease) {
        // Take over a lease left by an interrupted renderer or a hot reload. The previous
        // owner checks ownership before its delayed cleanup and will stand down.
        lease.owner = owner;
        writeShortcutLease(lease);
      } else {
        lease = { version: 1, owner, entries: {} };
      }

      let disposed = false;
      let busy = false;
      let pending = false;
      let scheduled = false;
      let timer;

      const vscodeWebviewFocused = () => {
        let element = document.activeElement;
        while (element?.shadowRoot?.activeElement &&
               !element.matches?.('webview[data-sidebar-browser-frame]')) {
          element = element.shadowRoot.activeElement;
        }
        if (!(element instanceof Element) || !element.matches('webview[data-sidebar-browser-frame]')) return false;
        try {
          return vscodeOrigins.has(new URL(element.getURL()).origin);
        } catch {
          return false;
        }
      };

      const apply = async (buildEdit, needed) => {
        for (let attempt = 0; attempt < 12; attempt++) {
          if (disposed) return 'cancelled';
          const snapshot = shortcuts.config.getSnapshot();
          if (snapshot.status === 'loading') { await sleep(15); continue; }
          if (snapshot.status !== 'ready') return 'unavailable';
          if (!needed(snapshot)) return 'skip';
          let result;
          try {
            result = await shortcuts.edit(buildEdit(snapshot), snapshot.revision);
          } catch {
            return 'failed';
          }
          if (result.status === 'saved') return 'saved';
          if (result.status === 'stale' || result.status === 'not-ready') { await sleep(10); continue; }
          return result.status;
        }
        return 'failed';
      };

      const requestPump = () => {
        if (disposed) return;
        if (busy) { pending = true; return; }
        if (scheduled) return;
        scheduled = true;
        queueMicrotask(() => { scheduled = false; void pump(); });
      };

      const pump = async () => {
        if (disposed || busy) return;
        busy = true;
        pending = false;
        try {
          for (let step = 0; step < 512 && !disposed; step++) {
            const snapshot = shortcuts.config.getSnapshot();
            if (snapshot.status !== 'ready') break;

            // One-time repair for the first implementation, which moved workspace.files
            // globally. From now on that command uses its normal default outside VS Code.
            if (!window.localStorage.getItem(legacyMigrationKey)) {
              const raw = desktopOverrides(snapshot);
              if (hasOwn(raw, 'workspace.files') && isLegacyGlobalCtrlP(raw['workspace.files'])) {
                const status = await apply(() => ({ type: 'reset', id: 'workspace.files' }), current => {
                  const value = desktopOverrides(current);
                  return hasOwn(value, 'workspace.files') && isLegacyGlobalCtrlP(value['workspace.files']);
                });
                if (status !== 'saved' && status !== 'skip') break;
              }
              try { window.localStorage.setItem(legacyMigrationKey, '1'); } catch {}
              continue;
            }

            let raw = desktopOverrides(snapshot);
            let changedLease = false;
            for (const id of Object.keys(lease.entries)) {
              // If a parked binding is no longer null, it was restored or edited elsewhere.
              if (!(hasOwn(raw, id) && raw[id] === null)) {
                delete lease.entries[id];
                changedLease = true;
              }
            }
            if (changedLease) writeShortcutLease(lease);
            raw = desktopOverrides(snapshot);

            if (vscodeWebviewFocused()) {
              const row = shortcuts.catalog.getSnapshot().find(entry => {
                if (entry.binding === null) return false;
                const explicit = hasOwn(raw, entry.id);
                if (explicit && raw[entry.id] === null) return false; // already explicitly unbound
                return !hasOwn(lease.entries, entry.id);
              });
              if (!row) break;
              const hadOverride = hasOwn(raw, row.id);
              lease.entries[row.id] = {
                hadOverride,
                binding: hadOverride ? raw[row.id] : null,
              };
              writeShortcutLease(lease);
              const status = await apply(() => ({ type: 'set', id: row.id, binding: null }), current => {
                const value = desktopOverrides(current);
                return !(hasOwn(value, row.id) && value[row.id] === null);
              });
              if (status === 'saved' || status === 'skip') { pending = true; continue; }
              break;
            }

            const [id] = Object.keys(lease.entries);
            if (id === undefined) break;
            raw = desktopOverrides(snapshot);
            if (!(hasOwn(raw, id) && raw[id] === null)) {
              delete lease.entries[id];
              writeShortcutLease(lease);
              continue;
            }
            const entry = lease.entries[id];
            const edit = entry.hadOverride
              ? { type: 'set', id, binding: entry.binding }
              : { type: 'reset', id };
            const status = await apply(() => edit, current => {
              const value = desktopOverrides(current);
              return hasOwn(value, id) && value[id] === null;
            });
            if (status === 'saved' || status === 'skip') {
              delete lease.entries[id];
              writeShortcutLease(lease);
              continue;
            }
            break;
          }
        } catch (error) {
          console.warn('[dsh-vscode-workspace] Shortcut isolation failed: ' +
            (error && error.message ? error.message : error));
        } finally {
          busy = false;
          if (!disposed && pending) {
            pending = false;
            requestPump();
          }
        }
      };

      const onFocusChange = () => { setTimeout(requestPump, 0); };
      window.addEventListener('focusin', onFocusChange, true);
      window.addEventListener('focusout', onFocusChange, true);
      window.addEventListener('blur', onFocusChange, true);
      window.addEventListener('focus', onFocusChange, true);
      document.addEventListener('pointerdown', onFocusChange, true);
      document.addEventListener('pointerup', onFocusChange, true);
      const unsubscribeShortcuts = shortcuts.config.subscribe(requestPump);
      timer = setInterval(requestPump, 100);

      // After a hot reload or restored DSH session, recover the VS Code server origin from
      // the current session instead of guessing by URL or page title.
      const refreshOrigin = () => {
        const sessionId = ctx.sidebarRight?.mounted?.getSnapshot?.();
        if (!sessionId) return;
        void route('url', sessionId).then(responseJson).then(body => {
          rememberVscodeUrl(body.url);
          requestPump();
        }).catch(() => {});
      };
      const unsubscribeMounted = ctx.sidebarRight?.mounted?.subscribe?.(refreshOrigin) || (() => {});
      refreshOrigin();
      requestPump();

      return () => {
        disposed = true;
        clearInterval(timer);
        window.removeEventListener('focusin', onFocusChange, true);
        window.removeEventListener('focusout', onFocusChange, true);
        window.removeEventListener('blur', onFocusChange, true);
        window.removeEventListener('focus', onFocusChange, true);
        document.removeEventListener('pointerdown', onFocusChange, true);
        document.removeEventListener('pointerup', onFocusChange, true);
        unsubscribeShortcuts();
        unsubscribeMounted();

        // A hot-reloaded replacement claims the lease immediately and cancels this cleanup.
        // If the plugin is disabled or unloaded for good, restore its exact prior bindings.
        setTimeout(async () => {
          let stored = readShortcutLease();
          if (!stored || stored.owner !== owner) return;
          for (const id of Object.keys(stored.entries)) {
            stored = readShortcutLease();
            if (!stored || stored.owner !== owner) return;
            const snapshot = shortcuts.config.getSnapshot();
            if (snapshot.status !== 'ready') return;
            const raw = desktopOverrides(snapshot);
            const entry = stored.entries[id];
            if (!(hasOwn(raw, id) && raw[id] === null)) {
              delete stored.entries[id];
              writeShortcutLease(stored);
              continue;
            }
            const edit = entry.hadOverride
              ? { type: 'set', id, binding: entry.binding }
              : { type: 'reset', id };
            let restored = false;
            for (let attempt = 0; attempt < 8; attempt++) {
              const current = shortcuts.config.getSnapshot();
              if (current.status !== 'ready') break;
              const value = desktopOverrides(current);
              if (!(hasOwn(value, id) && value[id] === null)) { restored = true; break; }
              try {
                const result = await shortcuts.edit(edit, current.revision);
                if (result.status === 'saved' || result.status === 'stale' || result.status === 'not-ready') {
                  restored = result.status === 'saved';
                  if (restored) break;
                  await sleep(20);
                  continue;
                }
              } catch {}
              break;
            }
            if (!restored) return; // Keep the crash-recovery lease for the next load.
            stored = readShortcutLease();
            if (!stored || stored.owner !== owner) return;
            delete stored.entries[id];
            writeShortcutLease(stored);
          }
        }, 350);
      };
    }

    // VS Code Explorer drags carry VS Code's internal transfer types instead of
    // the OS "Files" type DSH's native drop overlay accepts. Capture the source
    // resources inside the VS Code webview, then accept the drop on DSH's side
    // and append native @file references to the active composer.
    const vscodeDragTypeNames = new Set([
      'application/vnd.code.uri-list', 'codefiles', 'resourceurls', 'codeeditors',
      'application/vnd.code.tree.explorer',
    ]);
    const vscodeDragPrefix = '__DSH_VSCODE_FILE_DRAG__';
    const vscodeDragEndPrefix = '__DSH_VSCODE_FILE_DRAG_END__';

    function guestDragBridge() {
      const key = '__dshVscodeWorkspaceDragBridgeV2';
      if (globalThis[key]) return globalThis[key].version;
      const wanted = new Set(['codefiles', 'resourceurls', 'codeeditors', 'application/vnd.code.uri-list',
        'application/vnd.code.tree.explorer']);
      const state = globalThis[key] = { version: 2, last: null };
      const captured = new WeakSet();
      const take = transfer => {
        if (!transfer) return;
        if (captured.has(transfer)) return;
        const types = Array.from(transfer.types || []).map(String);
        if (!types.some(type => wanted.has(type.toLowerCase()))) return;
        captured.add(transfer);
        const data = {};
        for (const type of types) {
          if (!wanted.has(type.toLowerCase()) && !['text/plain', 'text/uri-list', 'downloadurl'].includes(type.toLowerCase())) continue;
          try {
            const value = transfer.getData(type);
            if (value) data[type] = value.slice(0, 100000);
          } catch {}
        }
        state.last = { types, data, at: Date.now(), ended: false };
        try { console.log('__DSH_VSCODE_FILE_DRAG__' + JSON.stringify(state.last)); } catch {}
      };
      // VS Code fills the transfer during its own dragstart handler. Capture sees
      // empty types; the bubble pass reads the finished data, while deferred reads
      // cover a target handler that stops propagation.
      window.addEventListener('dragstart', event => {
        const transfer = event.dataTransfer;
        queueMicrotask(() => take(transfer));
        setTimeout(() => take(transfer), 0);
        setTimeout(() => take(transfer), 30);
      }, true);
      window.addEventListener('dragstart', event => { take(event.dataTransfer); }, false);
      const finish = () => {
        if (state.last) { state.last.ended = true; state.last.endedAt = Date.now(); }
        try { console.log('__DSH_VSCODE_FILE_DRAG_END__'); } catch {}
      };
      window.addEventListener('dragend', finish, true);
      window.addEventListener('drop', finish, true);
      return state.version;
    }

    function fileUriToPath(value) {
      const text = String(value || '').trim();
      if (!text) return null;
      if (/^(file|vscode-remote):\/\//iu.test(text)) {
        try {
          const url = new URL(text);
          let pathname = decodeURIComponent(url.pathname);
          if (url.protocol === 'file:' && url.hostname && url.hostname !== 'localhost') {
            return '\\\\' + url.hostname + '\\' + pathname.replace(/^\/+/u, '').replaceAll('/', '\\');
          }
          if (/^\/[A-Za-z]:[\\/]/u.test(pathname)) pathname = pathname.slice(1);
          if (!/^[A-Za-z]:[\\/]/u.test(pathname)) return null;
          return pathname.replaceAll('/', '\\');
        } catch {
          return null;
        }
      }
      if (/^\/[A-Za-z]:[\\/]/u.test(text)) return text.slice(1).replaceAll('/', '\\');
      if (/^[A-Za-z]:[\\/]/u.test(text) || text.startsWith('\\\\')) return text;
      return null;
    }

    function parseDragPaths(payload) {
      if (!payload || !payload.data || typeof payload.data !== 'object') return [];
      const data = new Map(Object.entries(payload.data).map(([key, value]) => [key.toLowerCase(), String(value || '')]));
      const lines = raw => raw.split(/\r?\n/u).map(line => line.trim()).filter(line => line && !line.startsWith('#'));
      const json = raw => {
        try {
          const value = JSON.parse(raw);
          return Array.isArray(value) ? value : [];
        } catch {
          return [];
        }
      };
      const sources = [
        ['application/vnd.code.uri-list', lines],
        ['codefiles', json],
        ['resourceurls', json],
        ['codeeditors', raw => json(raw).map(item => typeof item === 'string'
          ? item : item?.resource?.external || item?.resource?.path || item?.resource).filter(item => typeof item === 'string')],
        ['text/uri-list', lines],
        ['text/plain', lines],
      ];
      for (const [type, parse] of sources) {
        const raw = data.get(type);
        if (!raw) continue;
        const paths = parse(raw).map(fileUriToPath).filter(Boolean);
        if (paths.length > 0) return [...new Set(paths)];
      }
      return [];
    }

    function installVscodeFileDrop(ctx, t) {
      const attachedWebviews = new WeakSet();
      let lastGuestDrag = null;
      let dragDepth = 0;
      let indicator = null;
      let active = false;
      let guestReadPending = false;
      let guestReadAt = 0;

      const findVscodeWebview = () => {
        for (const webview of document.querySelectorAll('webview[data-sidebar-browser-frame]')) {
          try {
            if (vscodeOrigins.has(new URL(webview.getURL()).origin)) return webview;
          } catch {}
        }
        return null;
      };

      const attachGuest = webview => {
        if (!webview || attachedWebviews.has(webview) || typeof webview.executeJavaScript !== 'function') return;
        attachedWebviews.add(webview);
        try {
          webview.addEventListener('console-message', event => {
            const message = typeof event.message === 'string' ? event.message : String(event.detail?.message || '');
            try {
              if (message.startsWith(vscodeDragPrefix)) {
                lastGuestDrag = JSON.parse(message.slice(vscodeDragPrefix.length));
              } else if (message.startsWith(vscodeDragEndPrefix) && lastGuestDrag) {
                lastGuestDrag.ended = true;
              }
            } catch {}
          });
          void webview.executeJavaScript('(' + guestDragBridge.toString() + ')()', true).catch(() => {});
        } catch {}
      };

      const readGuestDrag = async webview => {
        if (!webview || typeof webview.executeJavaScript !== 'function') return null;
        try {
          const raw = await webview.executeJavaScript(
            'JSON.stringify(globalThis.__dshVscodeWorkspaceDragBridgeV2?.last || null)', true);
          return raw ? JSON.parse(raw) : null;
        } catch {
          return null;
        }
      };
      const refreshGuestDrag = () => {
        if (guestReadPending) return;
        if (lastGuestDrag && !lastGuestDrag.ended && Date.now() - lastGuestDrag.at < 2000) return;
        if (Date.now() - guestReadAt < 300) return;
        guestReadAt = Date.now();
        const webview = findVscodeWebview();
        if (!webview) return;
        guestReadPending = true;
        void readGuestDrag(webview).then(captured => {
          if (captured && Date.now() - captured.at < 15000) lastGuestDrag = captured;
        }).finally(() => { guestReadPending = false; });
      };

      const hideIndicator = () => {
        if (indicator) indicator.remove();
        indicator = null;
      };
      const showIndicator = () => {
        // dragover fires dozens of times per second. Re-reading layout and
        // rewriting styles on every event makes the native drag loop stutter,
        // so the overlay is created and measured once per drag gesture.
        if (indicator?.isConnected) return;
        const card = document.querySelector('[data-composer-card]');
        if (!card) return;
        const rect = card.getBoundingClientRect();
        indicator = document.createElement('div');
        indicator.dataset.dshVscodeDrop = '';
        Object.assign(indicator.style, {
          position: 'fixed', zIndex: '2147483000', pointerEvents: 'none', boxSizing: 'border-box',
          display: 'flex', alignItems: 'center', justifyContent: 'center', borderRadius: '18px',
          border: '2px dashed var(--dsw-alias-brand-primary, #4c9aff)',
          background: 'color-mix(in srgb, var(--dsw-alias-brand-primary, #4c9aff) 14%, transparent)',
          color: 'var(--dsw-alias-label-primary, #fff)', fontSize: '14px', fontWeight: '600',
        });
        indicator.textContent = t('dropHint');
        indicator.style.left = rect.left + 'px';
        indicator.style.top = rect.top + 'px';
        indicator.style.width = rect.width + 'px';
        indicator.style.height = rect.height + 'px';
        document.body.appendChild(indicator);
      };
      const clearDrag = () => {
        dragDepth = 0;
        active = false;
        hideIndicator();
      };

      const isVscodeDrag = event => {
        const types = event.dataTransfer ? Array.from(event.dataTransfer.types || []).map(String) : [];
        if (types.some(type => vscodeDragTypeNames.has(type.toLowerCase()))) return true;
        return !!(lastGuestDrag && !lastGuestDrag.ended && Date.now() - lastGuestDrag.at < 15000);
      };

      const directPayload = transfer => {
        if (!transfer) return null;
        const types = Array.from(transfer.types || []).map(String);
        const data = {};
        for (const type of types) {
          if (!vscodeDragTypeNames.has(type.toLowerCase()) && !['text/plain', 'text/uri-list'].includes(type.toLowerCase())) continue;
          try { data[type] = transfer.getData(type); } catch {}
        }
        return { types, data };
      };

      const notify = (input, text) => {
        try { input.notify('error', text); } catch {}
      };

      const addDroppedFiles = async payload => {
        const paths = parseDragPaths(payload);
        if (paths.length === 0) return;
        const sessionId = ctx.sidebarRight?.mounted?.getSnapshot?.();
        if (!sessionId) return;
        const scope = ctx.sessions.scope(sessionId);
        const conversation = scope?.get('conversation');
        if (!scope || !conversation) return;
        const input = conversation.input.for(scope);
        try {
          const response = await route('workspace-files', sessionId, {
            method: 'POST', headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ paths }),
          });
          const body = await responseJson(response);
          if (!Array.isArray(body.files) || body.files.length === 0) return;
          if (input.state.getSnapshot().phase !== 'plain' || !input.canInsertReferences()) {
            notify(input, t('dropBlocked'));
            return;
          }
          const references = body.files.map(file => {
            const absolute = String(file.absolute).replaceAll('\\', '/');
            const directory = file.isDirectory === true;
            const target = directory && !absolute.endsWith('/') ? absolute + '/' : absolute;
            const mention = directory
              ? (/\s/u.test(absolute) ? '@"' + target : '@' + target)
              : (/\s/u.test(absolute) ? '@"' + absolute + '"' : '@' + absolute);
            return {
              source: 'reference', ref: mention, label: directory ? file.name + '/' : file.name,
              appearance: directory ? 'folder' : 'file', clipboardText: mention,
            };
          });
          input.focus();
          if (!input.addReferences(references)) notify(input, t('dropBlocked'));
        } catch (error) {
          notify(input, error?.message || t('dropEmpty'));
        }
      };

      const onDragEnter = event => {
        // A finished payload may remain cached briefly for the drop that ends
        // the previous gesture. Never let it satisfy a new drag gesture.
        if (!active && lastGuestDrag?.ended) lastGuestDrag = null;
        const recognized = isVscodeDrag(event);
        // Fetch the guest's captured paths while the pointer is still moving,
        // so drop never has to wait for a WebView round-trip.
        refreshGuestDrag();
        if (!recognized) return;
        active = true;
        dragDepth += 1;
        event.preventDefault();
        event.stopImmediatePropagation();
        if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
        showIndicator();
      };
      const onDragOver = event => {
        if (!active) {
          const recognized = isVscodeDrag(event);
          refreshGuestDrag();
          if (!recognized) return;
        }
        active = true;
        event.preventDefault();
        event.stopImmediatePropagation();
        if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
        showIndicator();
      };
      const onDragLeave = event => {
        if (!active) return;
        event.stopImmediatePropagation();
        dragDepth = Math.max(0, dragDepth - 1);
        if (dragDepth === 0) { hideIndicator(); active = false; }
      };
      const onDrop = event => {
        if (!active && !isVscodeDrag(event)) return;
        event.preventDefault();
        event.stopImmediatePropagation();
        const direct = directPayload(event.dataTransfer);
        clearDrag();
        void (async () => {
          let payload = lastGuestDrag && Date.now() - lastGuestDrag.at < 15000 ? lastGuestDrag : null;
          let paths = payload ? parseDragPaths(payload) : [];
          if (paths.length === 0) paths = parseDragPaths(direct);
          if (paths.length === 0) {
            const webview = findVscodeWebview();
            const captured = await readGuestDrag(webview);
            if (captured) {
              payload = captured;
              paths = parseDragPaths(payload);
            }
          }
          if (paths.length > 0) await addDroppedFiles(payload && parseDragPaths(payload).length > 0 ? payload : direct);
        })().catch(() => {});
      };
      const onDragEnd = () => {
        if (lastGuestDrag) lastGuestDrag.ended = true;
        clearDrag();
      };

      const installTimer = setInterval(() => {
        const webview = findVscodeWebview();
        if (webview) attachGuest(webview);
      }, 500);
      const initial = setTimeout(() => { const webview = findVscodeWebview(); if (webview) attachGuest(webview); }, 150);
      window.addEventListener('dragenter', onDragEnter, true);
      window.addEventListener('dragover', onDragOver, true);
      window.addEventListener('dragleave', onDragLeave, true);
      window.addEventListener('drop', onDrop, true);
      window.addEventListener('dragend', onDragEnd, true);
      return () => {
        clearInterval(installTimer);
        clearTimeout(initial);
        hideIndicator();
        window.removeEventListener('dragenter', onDragEnter, true);
        window.removeEventListener('dragover', onDragOver, true);
        window.removeEventListener('dragleave', onDragLeave, true);
        window.removeEventListener('drop', onDrop, true);
        window.removeEventListener('dragend', onDragEnd, true);
      };
    }

    function WorkspaceControl(ctx, t) {
      return function DshVscodeWorkspaceControl({ sessionId }) {
        const [status, setStatus] = React.useState('');

        React.useEffect(() => {
          let active = true;
          let busy = false;
          const poll = async () => {
            const current = ctx.sidebarRight.mounted.getSnapshot();
            if (!active || busy || current !== sessionId) return;
            const scope = ctx.sessions.scope(sessionId);
            const binding = ctx.sessions.binding(sessionId);
            const conversation = scope?.get('conversation');
            if (!scope || !binding || !conversation) return;
            const input = conversation.input.for(scope);
            if (input.state.getSnapshot().phase !== 'plain') return;

            busy = true;
            try {
              const response = await route('pending', sessionId);
              if (!response.ok) return;
              const body = await response.json();
              const packet = body?.packet;
              if (!packet) return;
              if (delivered.has(packet.id)) {
                await route('ack', sessionId, {
                  method: 'POST',
                  headers: { 'content-type': 'application/json' },
                  body: JSON.stringify({ id: packet.id, result: 'accepted' }),
                });
                return;
              }
              if (!active || ctx.sidebarRight.mounted.getSnapshot() !== sessionId ||
                  ctx.sessions.binding(sessionId) !== binding || input.state.getSnapshot().phase !== 'plain') return;

              let applied = false;
              let nativeDraft = null;
              try { nativeDraft = codeReferenceDraft(input, packet); } catch { nativeDraft = null; }
              if (nativeDraft && typeof input.setDraft === 'function') {
                try {
                  input.setDraft(nativeDraft);
                  const stateNow = input.state.getSnapshot();
                  const semantic = input.draftSnapshot;
                  applied = stateNow.phase === 'plain' && stateNow.draft === nativeDraft.text &&
                    stateNow.occurrences.length === nativeDraft.references.length &&
                    (semantic?.quotes?.length ?? 0) === (nativeDraft.quotes?.length ?? 0);
                } catch {
                  applied = false;
                }
              } else {
                // Older DSH hosts without native references still get the plain fallback.
                const result = conversation.input.requestDraftInitialization(binding, {
                  prompt: promptFor(packet),
                  whenDraftExists: 'append',
                });
                applied = result === 'applied';
              }
              if (applied) {
                delivered.add(packet.id);
                input.focus();
                setStatus(t('added'));
              }
              await route('ack', sessionId, {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({ id: packet.id, result: applied ? 'accepted' : 'failed' }),
              });
            } catch {
              // The selection remains queued until its short lease expires.
            } finally {
              busy = false;
            }
          };
          void poll();
          const timer = setInterval(poll, 400);
          return () => { active = false; clearInterval(timer); };
        }, [sessionId]);

        const open = async () => {
          if (ctx.sidebarRight.mounted.getSnapshot() !== sessionId) return;
          setStatus(t('opening'));
          try {
              const stateResponse = await route('state', sessionId);
            const state = await responseJson(stateResponse);
            if (!state.running) {
              setStatus(t('notStarted'));
              return;
            }
            const response = await route('url', sessionId);
            const body = await responseJson(response);
            if (ctx.sidebarRight.mounted.getSnapshot() !== sessionId) return;
            rememberVscodeUrl(body.url);
            ctx.sidebarRight.openTab('browser', { params: { url: body.url } });
            setStatus(t('opened'));
          } catch (error) {
            setStatus(error.message || t('unavailable'));
          }
        };

        return h('span', { style: { display: 'inline-flex', alignItems: 'center', gap: 6 } },
          h('button', {
            type: 'button',
            onClick: open,
            title: t('title'),
            style: {
              color: 'var(--dsw-alias-label-primary)',
              background: 'transparent',
              border: '1px solid var(--dsw-alias-border-l1)',
              borderRadius: 8,
              padding: '5px 9px',
              cursor: 'pointer',
              font: 'inherit',
            },
          }, t('button')),
          status ? h('span', {
            role: 'status',
            style: { color: 'var(--dsw-alias-label-secondary)', fontSize: 12, maxWidth: 220 },
          }, status) : null,
        );
      };
    }

    return {
      inject: ['slots', 'sidebarRight', 'sessions', 'locale', 'shortcuts'],
      apply(ctx) {
        const namespace = 'dshVscodeWorkspace';
        const t = ctx.locale.bind(namespace);
        ctx.effect(() => installVscodeShortcutPassThrough(ctx), 'dsh-vscode-workspace: VS Code shortcut pass-through');
        ctx.inject(['inputTriggers'], (scope) => {
          scope.effect(() => scope.inputTriggers.registerSource({
            trigger: '@', name: codeReferenceSource, order: 1000, showGroupTitle: false,
            candidates: async () => [],
            onPick: () => undefined,
            codec: {
              clipboardText: ref => {
                try { return String(JSON.parse(ref).label || ''); } catch { return ''; }
              },
              serialize: ref => serializeCodeReference(ref),
            },
          }), 'dsh-vscode-workspace: code reference codec');
        });
        ctx.effect(() => ctx.locale.register(namespace, {
          zh: {
            button: 'VS Code',
            title: '在 DSH 右侧栏打开当前项目的 VS Code Web',
            opening: '正在打开 VS Code Web…',
            notStarted: '请先让 DSH 启动当前项目的 VS Code Web。',
            opened: '已在 DSH 右侧栏打开 VS Code Web',
            added: '已追加到当前 DSH 草稿',
            unavailable: 'VS Code Web 暂时不可用',
            dropHint: '松开以引用文件到 DSH 草稿',
            dropBlocked: '当前输入框暂时不能添加文件引用',
            dropEmpty: '未找到可引用的工作区文件',
          },
          en: {
            button: 'VS Code',
            title: 'Open this project’s VS Code Web in the DSH right Sidebar',
            opening: 'Opening VS Code Web…',
            notStarted: 'Start VS Code Web for this project with DSH first.',
            opened: 'VS Code Web opened in the DSH right Sidebar',
            added: 'Added to the current DSH draft',
            unavailable: 'VS Code Web is not available right now',
            dropHint: 'Drop to reference files in the DSH draft',
            dropBlocked: 'The DSH draft cannot accept file references right now',
            dropEmpty: 'No workspace files could be referenced',
          },
        }), 'dsh-vscode-workspace: localized Client copy');
        ctx.effect(() => installVscodeFileDrop(ctx, t), 'dsh-vscode-workspace: VS Code file drop');
        const View = WorkspaceControl(ctx, t);
        ctx.slots.inject('conversation.input.left', () => ctx.slots.register({
          name: 'conversation.input.left',
          id: 'dsh-vscode-workspace',
          order: 8,
        }, View));
      },
    };
  },
});
