const { app, BrowserWindow, dialog, globalShortcut, ipcMain, nativeImage, screen, session, shell } = require('electron');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { WebSocket } = require('ws');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.wasm': 'application/wasm',
};

const DEFAULT_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

// In-memory registry of custom headers for image URLs (book covers & comic panels)
const imageHeaderRegistry = new Map();
const MAX_IMAGE_HEADER_ENTRIES = 1500;

let staticServer = null;
let staticServerPort = 0;
let mainWindow = null;
let stealthWindow = null;
let stealthActive = false;
let stealthCurrentMode = 'text';
let stealthCurrentDisguise = 'excel';
let latestStealthPayload = null;
let cachedDataDir = null;
let registeredBossKey = null;

const STEALTH_DISGUISE_META = {
  excel: { title: 'Book1.xlsx - Excel', iconFile: 'disguise-excel.png' },
  word: { title: '文档1.docx - Word', iconFile: 'disguise-word.png' },
  vscode: { title: 'index.ts - Visual Studio Code', iconFile: 'disguise-vscode.png' },
};

function isOnCDrive(targetPath) {
  return process.platform === 'win32' && /^[cC]:[\\/]/.test(String(targetPath || ''));
}

function getConfigPointerPath() {
  const portableDir = process.env.PORTABLE_EXECUTABLE_DIR;
  if (portableDir) {
    try {
      fs.accessSync(portableDir, fs.constants.W_OK);
      return path.join(portableDir, 'EasyRead-config.json');
    } catch {
      // Fall back to userData if exe directory is read-only
    }
  }
  const userDataDir = app.getPath('userData');
  fs.mkdirSync(userDataDir, { recursive: true });
  return path.join(userDataDir, 'EasyRead-config.json');
}

function loadDesktopConfig() {
  try {
    const p = getConfigPointerPath();
    if (!fs.existsSync(p)) return {};
    const parsed = JSON.parse(fs.readFileSync(p, 'utf8'));
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function saveDesktopConfig(patch) {
  const current = loadDesktopConfig();
  const next = { ...current, ...patch };
  const p = getConfigPointerPath();
  const tmp = `${p}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(next, null, 2), 'utf8');
  fs.renameSync(tmp, p);
  return next;
}

function findFirstNonCDataDir() {
  if (process.platform !== 'win32') return null;
  for (const letter of 'DEFGHIJKLMNOPQRSTUVWXYZ') {
    const root = `${letter}:\\`;
    try {
      if (!fs.existsSync(root) || !fs.statSync(root).isDirectory()) continue;
      const candidate = path.join(root, 'EasyRead-Data');
      fs.mkdirSync(candidate, { recursive: true });
      fs.accessSync(candidate, fs.constants.W_OK);
      return candidate;
    } catch {
      // Skip optical, disconnected, or read-only drives
    }
  }
  return null;
}

function resolveDataDir() {
  if (cachedDataDir) {
    try {
      fs.mkdirSync(cachedDataDir, { recursive: true });
      return cachedDataDir;
    } catch {
      cachedDataDir = null;
    }
  }

  const config = loadDesktopConfig();
  if (typeof config.dataDir === 'string' && config.dataDir.trim()) {
    try {
      const custom = path.resolve(config.dataDir.trim());
      fs.mkdirSync(custom, { recursive: true });
      cachedDataDir = custom;
      return custom;
    } catch {
      // Fall through to default resolution if custom drive is disconnected
    }
  }

  const portableDir = process.env.PORTABLE_EXECUTABLE_DIR;
  let baseDir = null;

  // Prefer portable dir next to .exe when the .exe itself is NOT on C:\
  if (portableDir && !isOnCDrive(portableDir)) {
    baseDir = path.join(portableDir, 'EasyRead-Data');
  } else {
    // Avoid C:\ by default whenever a writable non-C: drive (D:, E:, etc.) exists
    baseDir =
      findFirstNonCDataDir() ||
      (portableDir
        ? path.join(portableDir, 'EasyRead-Data')
        : path.join(app.getPath('userData'), 'EasyRead-Data'));
  }

  fs.mkdirSync(baseDir, { recursive: true });
  cachedDataDir = baseDir;
  return baseDir;
}

function migrateDataDirectory(oldDir, newDir) {
  if (!oldDir || !newDir) return false;
  const normOld = path.resolve(oldDir).toLowerCase();
  const normNew = path.resolve(newDir).toLowerCase();
  if (normOld === normNew) return false;

  fs.mkdirSync(newDir, { recursive: true });
  let migrated = false;

  const oldDb = path.join(oldDir, 'library.json');
  const newDb = path.join(newDir, 'library.json');
  if (fs.existsSync(oldDb) && !fs.existsSync(newDb)) {
    fs.copyFileSync(oldDb, newDb);
    migrated = true;
  }

  const oldChapters = path.join(oldDir, 'chapters');
  const newChapters = path.join(newDir, 'chapters');
  if (fs.existsSync(oldChapters)) {
    fs.cpSync(oldChapters, newChapters, { recursive: true, force: false });
    migrated = true;
  }

  return migrated;
}

function handleBossKeyTrigger() {
  if (stealthActive && stealthWindow && !stealthWindow.isDestroyed()) {
    if (stealthWindow.isVisible()) {
      stealthWindow.hide();
    } else {
      stealthWindow.show();
      stealthWindow.focus();
    }
    return;
  }
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (mainWindow.isVisible()) {
    mainWindow.hide();
  } else {
    mainWindow.show();
    mainWindow.focus();
  }
}

function registerBossKeyAccelerator(accelerator) {
  const clean = String(accelerator || '').trim();
  if (!clean) {
    return { ok: false, conflict: false, error: '老板键不能为空' };
  }
  const previous = registeredBossKey;
  if (previous) {
    try {
      globalShortcut.unregister(previous);
    } catch {
      // Ignore unregister errors
    }
  }
  try {
    const ok = globalShortcut.register(clean, handleBossKeyTrigger);
    if (!ok) {
      if (previous) {
        try {
          globalShortcut.register(previous, handleBossKeyTrigger);
        } catch {
          // Ignore rollback failure
        }
      }
      return {
        ok: false,
        conflict: true,
        error: `全局快捷键「${clean}」已被 Windows 系统或其他软件占用，请换一个组合键`,
      };
    }
    registeredBossKey = clean;
    return { ok: true, conflict: false, accelerator: clean };
  } catch (err) {
    if (previous) {
      try {
        globalShortcut.register(previous, handleBossKeyTrigger);
      } catch {
        // Ignore rollback failure
      }
    }
    return {
      ok: false,
      conflict: true,
      error: err instanceof Error ? err.message : `无效的全局快捷键：${clean}`,
    };
  }
}

function resolveChaptersDir() {
  const dir = path.join(resolveDataDir(), 'chapters');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function sanitizeFileSegment(raw) {
  return String(raw || 'item').replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 160);
}

function resolveWebDistDir() {
  const packagedDist = path.join(__dirname, 'web-dist');
  if (fs.existsSync(path.join(packagedDist, 'index.html'))) {
    return packagedDist;
  }
  return path.resolve(__dirname, '..', 'dist');
}

function startStaticServer(distDir) {
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      try {
        const parsed = new URL(req.url || '/', 'http://127.0.0.1');
        let relPath = decodeURIComponent(parsed.pathname).replace(/^\/+/, '');
        if (!relPath) relPath = 'index.html';

        // Map Expo Web's /assets/node_modules/... to /assets/_nm/... (preserved inside app.asar)
        let filePath = path.resolve(distDir, relPath);
        if (relPath.startsWith('assets/node_modules/')) {
          const mappedPath = path.resolve(
            distDir,
            'assets/_nm/' + relPath.slice('assets/node_modules/'.length)
          );
          if (mappedPath.startsWith(path.resolve(distDir)) && fs.existsSync(mappedPath)) {
            filePath = mappedPath;
          }
        }

        if (!filePath.startsWith(path.resolve(distDir))) {
          res.writeHead(403);
          res.end('Forbidden');
          return;
        }

        if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
          const reqExt = path.extname(relPath).toLowerCase();
          if (reqExt && reqExt !== '.html') {
            res.writeHead(404);
            res.end('Not Found');
            return;
          }
          // SPA fallback for Expo Router client-side routes (/reader/[id], /history, /stats)
          filePath = path.join(distDir, 'index.html');
        }

        const ext = path.extname(filePath).toLowerCase();
        res.writeHead(200, {
          'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
          'Cache-Control': ext === '.html' ? 'no-cache' : 'public, max-age=31536000',
        });
        fs.createReadStream(filePath).pipe(res);
      } catch (err) {
        res.writeHead(500);
        res.end(String(err));
      }
    });

    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      staticServer = server;
      staticServerPort = typeof addr === 'object' && addr ? addr.port : 0;
      resolve(staticServerPort);
    });
  });
}

function installNetworkHeaderHooks() {
  const defaultSession = session.defaultSession;

  // Inject custom Referer / User-Agent / Cookie for anti-hotlink comic images & covers
  defaultSession.webRequest.onBeforeSendHeaders(
    { urls: ['http://*/*', 'https://*/*'] },
    (details, callback) => {
      const url = details.url;
      if (url.startsWith(`http://127.0.0.1:${staticServerPort}`)) {
        callback({ requestHeaders: details.requestHeaders });
        return;
      }

      const nextHeaders = { ...details.requestHeaders };
      const custom = imageHeaderRegistry.get(url);
      if (custom && typeof custom === 'object') {
        for (const [k, v] of Object.entries(custom)) {
          if (v == null || k.toLowerCase() === 'proxy') continue;
          // Remove case-insensitive duplicates
          for (const existingKey of Object.keys(nextHeaders)) {
            if (existingKey.toLowerCase() === k.toLowerCase()) {
              delete nextHeaders[existingKey];
            }
          }
          nextHeaders[k] = String(v);
        }
      } else if (details.resourceType === 'image') {
        // Fallback: provide origin Referer so anti-hotlink cover/comic CDNs accept requests
        try {
          const origin = new URL(url).origin + '/';
          if (!nextHeaders.Referer && !nextHeaders.referer) {
            nextHeaders.Referer = origin;
          }
          if (!nextHeaders['User-Agent'] && !nextHeaders['user-agent']) {
            nextHeaders['User-Agent'] = DEFAULT_UA;
          }
        } catch {
          // Ignore malformed URLs
        }
      }

      delete nextHeaders.Origin;
      delete nextHeaders.origin;
      callback({ requestHeaders: nextHeaders });
    }
  );

  // Relax CORS on third-party responses so images/audio/canvas never fail CORS checks
  defaultSession.webRequest.onHeadersReceived(
    { urls: ['http://*/*', 'https://*/*'] },
    (details, callback) => {
      const url = details.url;
      if (url.startsWith(`http://127.0.0.1:${staticServerPort}`)) {
        callback({ responseHeaders: details.responseHeaders });
        return;
      }
      const headers = { ...(details.responseHeaders || {}) };
      for (const k of Object.keys(headers)) {
        const low = k.toLowerCase();
        if (
          low === 'access-control-allow-origin' ||
          low === 'access-control-allow-headers' ||
          low === 'access-control-allow-methods'
        ) {
          delete headers[k];
        }
      }
      headers['Access-Control-Allow-Origin'] = ['*'];
      headers['Access-Control-Allow-Headers'] = ['*'];
      headers['Access-Control-Allow-Methods'] = ['GET, POST, PUT, DELETE, OPTIONS, HEAD'];
      callback({ responseHeaders: headers });
    }
  );
}

function registerIpcHandlers() {
  // 1. Register per-URL image headers (used by BookCover & ComicReaderStage on desktop)
  ipcMain.on('easyread:register-image-headers', (_event, entries) => {
    if (!Array.isArray(entries)) return;
    for (const item of entries) {
      if (!item || typeof item.url !== 'string' || !item.headers) continue;
      imageHeaderRegistry.set(item.url, item.headers);
      if (imageHeaderRegistry.size > MAX_IMAGE_HEADER_ENTRIES) {
        const oldest = imageHeaderRegistry.keys().next().value;
        if (oldest) imageHeaderRegistry.delete(oldest);
      }
    }
  });

  // 2. Full-power Node fetch proxy (supports custom Referer/UA/Cookie, zero CORS restrictions)
  ipcMain.handle('easyread:fetch', async (_event, req) => {
    const controller = new AbortController();
    const timeoutMs = Math.max(1000, Math.min(60000, Number(req.timeoutMs) || 15000));
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const headers = {};
      if (req.headers && typeof req.headers === 'object') {
        for (const [k, v] of Object.entries(req.headers)) {
          if (v != null && k.toLowerCase() !== 'proxy') {
            headers[k] = String(v);
          }
        }
      }
      if (!Object.keys(headers).some((k) => k.toLowerCase() === 'user-agent')) {
        headers['User-Agent'] = DEFAULT_UA;
      }

      const method = (req.method || 'GET').toUpperCase();
      const response = await fetch(req.url, {
        method,
        headers,
        body: method !== 'GET' && method !== 'HEAD' ? req.body : undefined,
        redirect: 'follow',
        signal: controller.signal,
      });

      const respHeaders = {};
      response.headers.forEach((value, key) => {
        respHeaders[key] = value;
      });
      const buf = new Uint8Array(await response.arrayBuffer());
      return {
        ok: true,
        status: response.status,
        statusText: response.statusText || '',
        url: response.url || req.url,
        headers: respHeaders,
        bodyBytes: buf,
      };
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : String(err || 'Network request failed'),
      };
    } finally {
      clearTimeout(timer);
    }
  });

  // 3. Persistent portable DB snapshot (library.json inside EasyRead-Data)
  ipcMain.handle('easyread:db-load', async () => {
    const filePath = path.join(resolveDataDir(), 'library.json');
    try {
      if (!fs.existsSync(filePath)) return null;
      return await fs.promises.readFile(filePath, 'utf8');
    } catch {
      return null;
    }
  });

  ipcMain.handle('easyread:db-save', async (_event, jsonText) => {
    const dir = resolveDataDir();
    const target = path.join(dir, 'library.json');
    const tmp = path.join(dir, `library.${Date.now()}.tmp`);
    await fs.promises.writeFile(tmp, String(jsonText || '{}'), 'utf8');
    await fs.promises.rename(tmp, target);
    return true;
  });

  // 4. Persistent chapter text storage (EasyRead-Data/chapters/<bookId>/<key>.txt)
  ipcMain.handle('easyread:chapter-write', async (_event, { bookId, key, content }) => {
    const bookDir = path.join(resolveChaptersDir(), sanitizeFileSegment(bookId));
    await fs.promises.mkdir(bookDir, { recursive: true });
    const fileName = `${sanitizeFileSegment(key)}.txt`;
    await fs.promises.writeFile(path.join(bookDir, fileName), String(content || ''), 'utf8');
    return true;
  });

  ipcMain.handle('easyread:chapter-read', async (_event, { bookId, key }) => {
    const filePath = path.join(
      resolveChaptersDir(),
      sanitizeFileSegment(bookId),
      `${sanitizeFileSegment(key)}.txt`
    );
    try {
      if (!fs.existsSync(filePath)) return '';
      return await fs.promises.readFile(filePath, 'utf8');
    } catch {
      return '';
    }
  });

  ipcMain.handle('easyread:chapter-delete-book', async (_event, { bookId }) => {
    const bookDir = path.join(resolveChaptersDir(), sanitizeFileSegment(bookId));
    try {
      await fs.promises.rm(bookDir, { recursive: true, force: true });
    } catch {
      // Ignore cleanup errors
    }
    return true;
  });

  ipcMain.handle('easyread:chapter-clear-all', async () => {
    const root = resolveChaptersDir();
    try {
      await fs.promises.rm(root, { recursive: true, force: true });
      await fs.promises.mkdir(root, { recursive: true });
    } catch {
      // Ignore cleanup errors
    }
    return true;
  });

  ipcMain.handle('easyread:chapter-size', async (_event, { bookIds }) => {
    const root = resolveChaptersDir();
    let total = 0;
    const sumDir = async (dirPath) => {
      try {
        const entries = await fs.promises.readdir(dirPath, { withFileTypes: true });
        for (const entry of entries) {
          const full = path.join(dirPath, entry.name);
          if (entry.isDirectory()) {
            await sumDir(full);
          } else if (entry.isFile()) {
            const st = await fs.promises.stat(full);
            total += st.size;
          }
        }
      } catch {
        // Ignore missing directories
      }
    };

    if (Array.isArray(bookIds) && bookIds.length > 0) {
      for (const id of bookIds) {
        await sumDir(path.join(root, sanitizeFileSegment(id)));
      }
    } else {
      await sumDir(root);
    }
    return total;
  });

  // 5. Microsoft Edge Neural TTS over native Node WebSocket (with full custom headers)
  ipcMain.handle('easyread:edge-tts', async (_event, { wsUrl, headers, ssml, reqId, timeoutMs }) => {
    return new Promise((resolve) => {
      const chunks = [];
      let settled = false;
      const done = (payload) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        try {
          ws.close();
        } catch {
          // Ignore close errors
        }
        resolve(payload);
      };

      const ws = new WebSocket(wsUrl, {
        headers: headers || {},
        handshakeTimeout: Math.min(8000, Number(timeoutMs) || 8000),
      });

      const timer = setTimeout(() => {
        done({ ok: false, error: 'Edge 语音合成超时' });
      }, Math.max(4000, Number(timeoutMs) || 10000));

      ws.on('open', () => {
        const nowStr = new Date().toUTCString();
        const configMsg =
          `X-Timestamp:${nowStr}\r\n` +
          `Content-Type:application/json; charset=utf-8\r\n` +
          `Path:speech.config\r\n\r\n` +
          JSON.stringify({
            context: {
              synthesis: {
                audio: {
                  metadataoptions: {
                    sentenceBoundaryEnabled: 'false',
                    wordBoundaryEnabled: 'false',
                  },
                  outputFormat: 'audio-24khz-48kbitrate-mono-mp3',
                },
              },
            },
          });
        const ssmlMsg =
          `X-RequestId:${reqId}\r\n` +
          `Content-Type:application/ssml+xml\r\n` +
          `X-Timestamp:${nowStr}Z\r\n` +
          `Path:ssml\r\n\r\n` +
          ssml;
        try {
          ws.send(configMsg);
          ws.send(ssmlMsg);
        } catch (err) {
          done({ ok: false, error: err instanceof Error ? err.message : 'Edge 发送失败' });
        }
      });

      ws.on('message', (data, isBinary) => {
        if (!isBinary) {
          const txt = data.toString('utf8');
          if (txt.includes('Path:turn.end')) {
            const merged = Buffer.concat(chunks);
            if (merged.byteLength < 128) {
              done({ ok: false, error: 'Edge 语音未返回有效音频' });
            } else {
              done({ ok: true, bytes: new Uint8Array(merged) });
            }
          }
          return;
        }
        const buf = Buffer.isBuffer(data) ? data : Buffer.from(data);
        if (buf.byteLength < 2) return;
        const headerLen = (buf[0] << 8) | buf[1];
        if (2 + headerLen >= buf.byteLength) return;
        const headerStr = buf.subarray(2, 2 + headerLen).toString('ascii');
        if (headerStr.includes('Path:audio')) {
          chunks.push(buf.subarray(2 + headerLen));
        }
      });

      ws.on('error', (err) => {
        done({ ok: false, error: err instanceof Error ? err.message : 'Edge 连接失败' });
      });

      ws.on('close', (code, reasonBuf) => {
        if (!settled) {
          const reason = reasonBuf ? reasonBuf.toString('utf8') : '';
          done({
            ok: false,
            error: `Edge 连接关闭：${reason ? `${reason} (code ${code})` : `code ${code}`}`,
          });
        }
      });
    });
  });

  ipcMain.handle('easyread:get-data-dir', () => resolveDataDir());

  ipcMain.handle('easyread:open-data-dir', async () => {
    const dir = resolveDataDir();
    await shell.openPath(dir);
    return dir;
  });

  ipcMain.handle('easyread:choose-data-dir', async () => {
    const currentDir = resolveDataDir();
    const res = await dialog.showOpenDialog(mainWindow || undefined, {
      title: '选择闪耀之书数据存储目录',
      defaultPath: currentDir,
      properties: ['openDirectory', 'createDirectory'],
    });
    if (res.canceled || !res.filePaths || res.filePaths.length === 0) {
      return { canceled: true, ok: false, dataDir: currentDir };
    }
    const picked = path.resolve(res.filePaths[0]);
    let targetDir = picked;
    // Avoid scattering library.json directly in a drive root or non-empty unrelated folder
    const isDriveRoot = /^[a-zA-Z]:\\?$/.test(picked);
    const baseName = path.basename(picked).toLowerCase();
    const hasExistingDb = fs.existsSync(path.join(picked, 'library.json'));
    let isEmptyDir = false;
    try {
      isEmptyDir = fs.readdirSync(picked).length === 0;
    } catch {
      isEmptyDir = false;
    }
    if (isDriveRoot || (!hasExistingDb && !isEmptyDir && baseName !== 'easyread-data')) {
      targetDir = path.join(picked, 'EasyRead-Data');
    }

    try {
      const migrated = migrateDataDirectory(currentDir, targetDir);
      saveDesktopConfig({ dataDir: targetDir });
      cachedDataDir = targetDir;
      return { canceled: false, ok: true, dataDir: targetDir, migrated };
    } catch (err) {
      return {
        canceled: false,
        ok: false,
        dataDir: currentDir,
        error: err instanceof Error ? err.message : '切换存储目录失败，请确认该目录可写',
      };
    }
  });

  ipcMain.handle('easyread:set-boss-key', (_event, accelerator) => {
    const result = registerBossKeyAccelerator(accelerator);
    if (result.ok) {
      try {
        saveDesktopConfig({ bossKey: result.accelerator });
      } catch {
        // Non-fatal
      }
    }
    return result;
  });

  ipcMain.handle('easyread:get-shortcuts', () => {
    const cfg = loadDesktopConfig();
    return cfg.shortcuts && typeof cfg.shortcuts === 'object' ? cfg.shortcuts : null;
  });

  ipcMain.handle('easyread:save-shortcuts', (_event, shortcuts) => {
    try {
      saveDesktopConfig({ shortcuts });
      return true;
    } catch {
      return false;
    }
  });

  ipcMain.on('easyread:set-title', (_event, title) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.setTitle(String(title || '闪耀之书'));
    }
  });

  function resolveDisguiseMeta(disguiseId) {
    const id = disguiseId === 'word' || disguiseId === 'vscode' ? disguiseId : 'excel';
    const meta = STEALTH_DISGUISE_META[id];
    const iconPath = path.join(__dirname, 'assets', meta.iconFile);
    let icon = undefined;
    if (fs.existsSync(iconPath)) {
      try {
        const img = nativeImage.createFromPath(iconPath);
        if (img && !img.isEmpty()) icon = img;
      } catch {
        // Fallback to default app icon
      }
    }
    return { id, title: meta.title, icon: icon || resolveAppIcon() };
  }

  let stealthRecreating = false;

  function applyMacDockDisguise(icon) {
    if (process.platform === 'darwin' && app.dock && icon) {
      try {
        app.dock.setIcon(icon);
      } catch {
        // Non-fatal
      }
    }
  }

  function restoreNormalDockIcon() {
    if (process.platform === 'darwin' && app.dock) {
      const appIcon = resolveAppIcon();
      if (appIcon) {
        try {
          app.dock.setIcon(appIcon);
        } catch {
          // Non-fatal
        }
      }
    }
  }

  function getDefaultStealthBounds(mode) {
    const workArea = screen.getPrimaryDisplay().workArea;
    if (mode === 'tts') {
      const w = Math.min(620, Math.max(420, Math.round(workArea.width * 0.38)));
      const h = 48;
      return {
        x: Math.round(workArea.x + (workArea.width - w) / 2),
        y: Math.round(workArea.y + workArea.height - h - 22),
        width: w,
        height: h,
      };
    }
    const w = 450;
    const h = 210;
    return {
      x: Math.round(workArea.x + workArea.width - w - 36),
      y: Math.round(workArea.y + workArea.height - h - 36),
      width: w,
      height: h,
    };
  }

  function resolveSavedStealthBounds(mode) {
    const cfg = loadDesktopConfig();
    const key = mode === 'tts' ? 'stealthTtsBounds' : 'stealthTextBounds';
    const saved = cfg[key];
    const minW = mode === 'tts' ? 280 : 200;
    const minH = mode === 'tts' ? 42 : 76;
    if (
      saved &&
      typeof saved === 'object' &&
      Number.isFinite(saved.width) &&
      Number.isFinite(saved.height) &&
      saved.width >= minW &&
      saved.height >= minH
    ) {
      return {
        x: Math.round(saved.x),
        y: Math.round(saved.y),
        width: Math.round(saved.width),
        height: Math.round(saved.height),
      };
    }
    return getDefaultStealthBounds(mode);
  }

  let stealthBoundsSaveTimer = null;

  function persistCurrentStealthBounds(immediate = false) {
    if (!stealthWindow || stealthWindow.isDestroyed()) return;
    const saveNow = () => {
      stealthBoundsSaveTimer = null;
      if (!stealthWindow || stealthWindow.isDestroyed()) return;
      try {
        const b = stealthWindow.getBounds();
        const key = stealthCurrentMode === 'tts' ? 'stealthTtsBounds' : 'stealthTextBounds';
        saveDesktopConfig({ [key]: b });
      } catch {
        // Non-fatal
      }
    };
    if (stealthBoundsSaveTimer) {
      clearTimeout(stealthBoundsSaveTimer);
      stealthBoundsSaveTimer = null;
    }
    if (immediate) {
      saveNow();
    } else {
      stealthBoundsSaveTimer = setTimeout(saveNow, 220);
    }
  }

  async function ensureStealthWindow(mode, disguiseId) {
    const bounds = resolveSavedStealthBounds(mode);
    const { id, title, icon } = resolveDisguiseMeta(disguiseId);

    // If disguise icon/title changed, recreate window instead of calling setTitle/setIcon
    // dynamically, which triggers Windows 11 DWM to paint a native white caption bar.
    if (stealthWindow && !stealthWindow.isDestroyed() && stealthCurrentDisguise !== id) {
      stealthRecreating = true;
      try {
        stealthWindow.destroy();
      } catch {
        // Ignore
      }
      stealthWindow = null;
      stealthRecreating = false;
    }

    if (stealthWindow && !stealthWindow.isDestroyed()) {
      stealthWindow.setMinimumSize(mode === 'tts' ? 280 : 200, mode === 'tts' ? 42 : 76);
      stealthWindow.setBounds(bounds, false);
      applyMacDockDisguise(icon);
      return stealthWindow;
    }

    stealthCurrentDisguise = id;
    const win = new BrowserWindow({
      x: bounds.x,
      y: bounds.y,
      width: bounds.width,
      height: bounds.height,
      minWidth: mode === 'tts' ? 280 : 200,
      minHeight: mode === 'tts' ? 42 : 76,
      title,
      frame: false,
      transparent: true,
      thickFrame: false,
      roundedCorners: false,
      backgroundMaterial: 'none',
      hasShadow: false,
      autoHideMenuBar: true,
      alwaysOnTop: true,
      resizable: true,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      backgroundColor: '#00000000',
      ...(icon ? { icon } : {}),
      webPreferences: {
        preload: path.join(__dirname, 'stealthPreload.js'),
        contextIsolation: true,
        nodeIntegration: false,
      },
    });

    win.setAlwaysOnTop(true, 'screen-saver');
    win.on('page-title-updated', (e) => e.preventDefault());
    applyMacDockDisguise(icon);

    win.on('moved', () => persistCurrentStealthBounds());
    win.on('resized', () => persistCurrentStealthBounds());
    win.on('closed', () => {
      stealthWindow = null;
      if (stealthRecreating) return;
      if (stealthActive) {
        stealthActive = false;
        restoreNormalDockIcon();
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.show();
          mainWindow.focus();
          mainWindow.webContents.send('easyread:stealth-action', { action: 'exit' });
        }
      }
    });

    await win.loadFile(path.join(__dirname, 'stealth.html'));
    stealthWindow = win;
    return win;
  }

  ipcMain.handle('easyread:set-stealth-mode', async (_event, params) => {
    if (!mainWindow || mainWindow.isDestroyed()) return false;
    const nextEnabled = Boolean(params && params.enabled);
    const nextMode = params && params.mode === 'tts' ? 'tts' : 'text';
    const nextDisguise =
      (params && params.payload && params.payload.disguise) || stealthCurrentDisguise || 'excel';
    if (params && params.payload) {
      latestStealthPayload = params.payload;
    }

    if (nextEnabled) {
      if (stealthActive && stealthCurrentMode !== nextMode) {
        persistCurrentStealthBounds(true);
      }
      stealthCurrentMode = nextMode;
      stealthActive = true;

      const win = await ensureStealthWindow(nextMode, nextDisguise);
      if (latestStealthPayload) {
        win.webContents.send('easyread:stealth-sync', latestStealthPayload);
      }
      if (mainWindow.isVisible()) {
        mainWindow.hide();
      }
      if (!win.isVisible()) {
        win.show();
      }
      win.setAlwaysOnTop(true, 'screen-saver');
      win.focus();
    } else if (stealthActive) {
      persistCurrentStealthBounds(true);
      stealthActive = false;
      restoreNormalDockIcon();
      if (stealthWindow && !stealthWindow.isDestroyed()) {
        stealthWindow.hide();
      }
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.show();
        mainWindow.focus();
      }
    }
    return stealthActive;
  });

  ipcMain.on('easyread:stealth-sync', (_event, payload) => {
    latestStealthPayload = payload;
    if (stealthActive && stealthWindow && !stealthWindow.isDestroyed()) {
      const incomingMode = payload && payload.mode === 'tts' ? 'tts' : 'text';
      if (incomingMode !== stealthCurrentMode) {
        persistCurrentStealthBounds();
        stealthCurrentMode = incomingMode;
        stealthWindow.setMinimumSize(
          incomingMode === 'tts' ? 280 : 200,
          incomingMode === 'tts' ? 42 : 76
        );
        stealthWindow.setBounds(resolveSavedStealthBounds(incomingMode), false);
      }
      stealthWindow.webContents.send('easyread:stealth-sync', payload);
    }
  });

  ipcMain.on('easyread:stealth-action', (_event, data) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('easyread:stealth-action', data);
    }
  });

  ipcMain.handle('easyread:stealth-get-bounds', () => {
    if (!stealthWindow || stealthWindow.isDestroyed()) return null;
    return stealthWindow.getBounds();
  });

  ipcMain.on('easyread:stealth-set-bounds', (_event, bounds) => {
    if (!stealthWindow || stealthWindow.isDestroyed() || !bounds) return;
    const minW = stealthCurrentMode === 'tts' ? 280 : 200;
    const minH = stealthCurrentMode === 'tts' ? 42 : 76;
    try {
      stealthWindow.setBounds({
        x: Math.round(bounds.x),
        y: Math.round(bounds.y),
        width: Math.max(minW, Math.round(bounds.width)),
        height: Math.max(minH, Math.round(bounds.height)),
      });
    } catch {
      // Ignore invalid bounds
    }
  });

  ipcMain.on('easyread:stealth-set-position', (_event, pos) => {
    if (!stealthWindow || stealthWindow.isDestroyed() || !pos) return;
    try {
      stealthWindow.setPosition(Math.round(pos.x), Math.round(pos.y), false);
    } catch {
      // Ignore invalid position
    }
  });
}

function resolveAppIcon() {
  const candidates = [
    path.join(__dirname, 'build', 'icon.ico'),
    path.join(__dirname, 'build', 'icon-256.png'),
    path.join(process.resourcesPath || '', 'icon.ico'),
  ];
  for (const p of candidates) {
    if (!p || !fs.existsSync(p)) continue;
    try {
      const img = nativeImage.createFromPath(p);
      if (img && !img.isEmpty()) return img;
    } catch {
      // Try next icon candidate
    }
  }
  return undefined;
}

async function createWindow() {
  const distDir = resolveWebDistDir();
  const port = await startStaticServer(distDir);
  installNetworkHeaderHooks();

  const windowIcon = resolveAppIcon();

  mainWindow = new BrowserWindow({
    width: 1240,
    height: 820,
    minWidth: 640,
    minHeight: 520,
    title: '闪耀之书',
    backgroundColor: '#F4F6FA',
    autoHideMenuBar: true,
    ...(windowIcon ? { icon: windowIcon } : {}),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      webSecurity: false,
    },
  });

  if (windowIcon && typeof mainWindow.setIcon === 'function') {
    try {
      mainWindow.setIcon(windowIcon);
    } catch {
      // Non-fatal
    }
  }

  mainWindow.setMenuBarVisibility(false);

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) {
      void shell.openExternal(url);
    }
    return { action: 'deny' };
  });

  await mainWindow.loadURL(`http://127.0.0.1:${port}/`);

  mainWindow.on('closed', () => {
    mainWindow = null;
    stealthActive = false;
    if (stealthWindow && !stealthWindow.isDestroyed()) {
      stealthWindow.close();
      stealthWindow = null;
    }
  });
}

if (process.platform === 'win32') {
  app.setAppUserModelId('com.thousander.easyread.desktop');
  // Keep full-resolution tiles during fast scroll while using neutral grayscale AA (zero RGB/green subpixel fringing)
  app.commandLine.appendSwitch('disable-low-res-tiling');
  app.commandLine.appendSwitch('disable-lcd-text');
  app.commandLine.appendSwitch('high-dpi-support', '1');
}

app.whenReady().then(() => {
  registerIpcHandlers();
  void createWindow();

  // Global Boss Key: read persisted bossKey (default Alt+H) and register globally
  const initialConfig = loadDesktopConfig();
  const initialBossKey =
    typeof initialConfig.bossKey === 'string' && initialConfig.bossKey.trim()
      ? initialConfig.bossKey.trim()
      : 'Alt+H';
  registerBossKeyAccelerator(initialBossKey);

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      void createWindow();
    }
  });
});

app.on('will-quit', () => {
  globalShortcut.unregisterAll();
});

app.on('window-all-closed', () => {
  if (staticServer) {
    try {
      staticServer.close();
    } catch {
      // Ignore close errors
    }
    staticServer = null;
  }
  if (process.platform !== 'darwin') {
    app.quit();
  }
});
