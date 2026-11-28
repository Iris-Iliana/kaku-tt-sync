// 克克卡库同步：接收卡库通过系统分享发来的 User 设定（persona）PNG。
// 卡库文件格式：文件名 kaku_persona_*.png；图片即头像；tEXt 关键字 kaku_persona = base64(UTF-8 JSON)
//   { format: 'kaku-persona', version: 1, name, description, descriptor, sourceKey, kakuId, exportedAt }
// 依据 TauriTavern 提交 85dc990 的源码，详见卡库仓库 docs/TAURITAVERN_ADAPTATION.md 第 5 节。
import { saveSettings, saveSettingsDebounced, getRequestHeaders } from '../../../../script.js';
import { power_user } from '../../../power-user.js';
import { getUserAvatars } from '../../../personas.js';
import { callGenericPopup, POPUP_TYPE, POPUP_RESULT } from '../../../popup.js';
import { extension_settings } from '../../../extensions.js';

const EXT = 'kakuSync';
const BRIDGE_KEY = '__TAURITAVERN_NATIVE_SHARE__';
const FILE_PREFIX = 'kaku_persona_';
const SHARE_DIR_NAME = 'share-target-imports';
const BATCH_DELAY_MS = 800;
const MAX_PROCESSED = 500;
const DEFAULT_DESCRIPTOR = { description: '', position: 0, depth: 2, role: 0, lorebook: '', title: '' };

const log = (...a) => console.log('[kaku-sync]', ...a);
const tauri = () => window.__TAURI__;

function settings() {
    if (!extension_settings[EXT] || typeof extension_settings[EXT] !== 'object') extension_settings[EXT] = {};
    const s = extension_settings[EXT];
    if (!Array.isArray(s.processed)) s.processed = [];
    return s;
}

function isProcessed(fileName) { return settings().processed.includes(fileName); }
function markProcessed(names) {
    const s = settings();
    for (const n of names) if (!s.processed.includes(n)) s.processed.push(n);
    if (s.processed.length > MAX_PROCESSED) s.processed.splice(0, s.processed.length - MAX_PROCESSED);
    saveSettingsDebounced();
}

function baseName(path) { return String(path || '').split(/[\\/]/).pop() || ''; }
function dirName(path) { const p = String(path || ''); const i = Math.max(p.lastIndexOf('/'), p.lastIndexOf('\\')); return i > 0 ? p.slice(0, i) : ''; }
function looksLikeKaku(fileName) { return String(fileName || '').toLowerCase().startsWith(FILE_PREFIX); }

// ── PNG 解析 ──
function readKakuChunk(bytes) {
    const sig = [137, 80, 78, 71, 13, 10, 26, 10];
    if (bytes.length < 8 || !sig.every((x, i) => bytes[i] === x)) return null;
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let pos = 8;
    while (pos + 12 <= bytes.length) {
        const len = view.getUint32(pos);
        const type = String.fromCharCode(...bytes.subarray(pos + 4, pos + 8));
        if (pos + 12 + len > bytes.length) return null;
        if (type === 'tEXt') {
            const data = bytes.subarray(pos + 8, pos + 8 + len);
            const zero = data.indexOf(0);
            if (zero > 0 && new TextDecoder('latin1').decode(data.subarray(0, zero)) === 'kaku_persona') {
                const b64 = new TextDecoder('latin1').decode(data.subarray(zero + 1));
                const bin = atob(b64);
                const u8 = new Uint8Array(bin.length);
                for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
                const meta = JSON.parse(new TextDecoder().decode(u8));
                return meta && meta.format === 'kaku-persona' ? meta : null;
            }
        }
        if (type === 'IEND') break;
        pos += 12 + len;
    }
    return null;
}

async function readSharedFile(path, fileName) {
    const url = tauri().core.convertFileSrc(path, 'asset');
    const res = await fetch(url);
    if (!res.ok) throw new Error('读取分享文件失败 HTTP ' + res.status);
    const buf = await res.arrayBuffer();
    const meta = readKakuChunk(new Uint8Array(buf));
    if (!meta) return null;
    return { path, fileName: fileName || baseName(path), meta, blob: new Blob([buf], { type: 'image/png' }) };
}

// ── 收集与批量弹窗 ──
let pending = [];
let pendingNames = new Set();
let batchTimer = null;
let dialogOpen = false;
let coldStartBatch = false;

function queueItem(item, { coldStart = false } = {}) {
    if (pendingNames.has(item.fileName)) return;
    pendingNames.add(item.fileName);
    pending.push(item);
    if (coldStart) coldStartBatch = true;
    clearTimeout(batchTimer);
    batchTimer = setTimeout(flushBatch, BATCH_DELAY_MS);
}

async function flushBatch() {
    if (dialogOpen) { batchTimer = setTimeout(flushBatch, BATCH_DELAY_MS); return; }
    if (!pending.length) return;
    const items = pending; pending = []; pendingNames = new Set();
    const coldStart = coldStartBatch; coldStartBatch = false;
    dialogOpen = true;
    try { await showImportDialog(items, coldStart); }
    catch (e) { console.error('[kaku-sync]', e); toastr.error(String(e?.message || e), '克克卡库同步'); }
    finally { dialogOpen = false; markProcessed(items.map(x => x.fileName)); }
}

function escapeHtml(s) { return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }

function findSameName(name) {
    for (const [id, n] of Object.entries(power_user.personas || {})) if (n === name) return id;
    return '';
}

async function showImportDialog(items, coldStart) {
    const root = document.createElement('div');
    root.className = 'kaku-sync-dialog';
    const urls = [];
    let html = `<h3>来自克克卡库的 User 设定（${items.length}）</h3>`;
    if (coldStart) html += '<p class="kaku-sync-note">如果刚才 TauriTavern 提示角色导入失败，那是同一个文件，可以忽略。</p>';
    html += '<p class="kaku-sync-note">选择每一项的处理方式，然后点「导入」。</p>';
    items.forEach((it, i) => {
        const m = it.meta;
        const url = URL.createObjectURL(it.blob); urls.push(url);
        const sourceExists = m.sourceKey && Object.hasOwn(power_user.personas || {}, m.sourceKey);
        const sameName = sourceExists ? '' : findSameName(m.name);
        let options = '';
        if (sourceExists) options += `<option value="over:${escapeHtml(m.sourceKey)}" selected>覆盖原人设</option><option value="new">另存为新人设</option>`;
        else if (sameName) options += `<option value="new" selected>另存为新人设</option><option value="over:${escapeHtml(sameName)}">覆盖同名人设</option>`;
        else options += '<option value="new" selected>新建人设</option>';
        options += '<option value="skip">跳过</option>';
        const hint = sourceExists ? 'TT 里已有这个人设' : sameName ? 'TT 里有同名人设' : '新人设';
        html += `<div class="kaku-sync-row"><img src="${url}" alt=""><div class="kaku-sync-main"><div class="kaku-sync-name">${escapeHtml(m.name)}</div><div class="kaku-sync-desc">${escapeHtml(hint)} · ${escapeHtml(String(m.description || '').slice(0, 60))}</div></div><select class="text_pole" data-index="${i}">${options}</select></div>`;
    });
    root.innerHTML = html;
    try {
        const result = await callGenericPopup(root, POPUP_TYPE.CONFIRM, '', { okButton: '导入', cancelButton: '取消', wide: true });
        if (result !== POPUP_RESULT.AFFIRMATIVE) { toastr.info('已取消，卡库发来的 User 设定没有导入', '克克卡库同步'); return; }
        const choices = [...root.querySelectorAll('select[data-index]')].map(s => s.value);
        await importItems(items, choices);
    } finally {
        urls.forEach(u => URL.revokeObjectURL(u));
    }
}

function newAvatarId(name, used) {
    const safe = String(name || '').replace(/[^a-zA-Z0-9]/g, '') || 'kaku';
    let id = `${Date.now()}-${safe}.png`;
    for (let i = 2; used.has(id) || Object.hasOwn(power_user.personas || {}, id); i++) id = `${Date.now()}-${safe}-${i}.png`;
    used.add(id);
    return id;
}

async function uploadAvatar(blob, avatarId) {
    const form = new FormData();
    form.append('avatar', new File([blob], 'avatar.png', { type: 'image/png' }));
    form.append('overwrite_name', avatarId);
    const res = await fetch('/api/avatars/upload', { method: 'POST', headers: getRequestHeaders({ omitContentType: true }), cache: 'no-cache', body: form });
    if (!res.ok) throw new Error('头像上传失败：' + ((await res.text()).trim() || res.statusText));
    const data = await res.json().catch(() => ({}));
    return String(data?.path || avatarId);
}

function buildDescriptor(meta, existing) {
    const src = meta.descriptor && typeof meta.descriptor === 'object' ? meta.descriptor : {};
    const d = { ...DEFAULT_DESCRIPTOR };
    for (const k of ['position', 'depth', 'role', 'lorebook', 'title']) {
        if (src[k] !== undefined && src[k] !== null) d[k] = src[k];
        else if (existing && existing[k] !== undefined) d[k] = existing[k];
    }
    d.description = String(meta.description ?? src.description ?? '');
    // 角色锁定关系属于 TT 本地数据，覆盖时保留
    if (existing && existing.connections !== undefined) d.connections = existing.connections;
    return d;
}

async function importItems(items, choices) {
    const used = new Set();
    const done = [];
    const failed = [];
    for (let i = 0; i < items.length; i++) {
        const choice = choices[i] || 'skip';
        if (choice === 'skip') continue;
        const { meta, blob } = items[i];
        try {
            const target = choice.startsWith('over:') ? choice.slice(5) : newAvatarId(meta.name, used);
            const id = await uploadAvatar(blob, target);
            const existing = power_user.persona_descriptions?.[id];
            power_user.personas[id] = String(meta.name || 'User');
            power_user.persona_descriptions[id] = buildDescriptor(meta, existing);
            done.push(id);
        } catch (e) {
            failed.push(`${meta.name}：${e?.message || e}`);
        }
    }
    if (done.length) {
        const saved = await saveSettings();
        try { await getUserAvatars(true, done[done.length - 1]); } catch (e) { console.warn('[kaku-sync] 刷新人设列表失败', e); }
        if (saved) toastr.success(`已导入 ${done.length} 个 User 设定`, '克克卡库同步');
        else toastr.warning('头像已上传，但设置保存失败，请按 TT 的提示处理后重试', '克克卡库同步');
    }
    if (failed.length) toastr.error(failed.join('\n'), '部分 User 设定导入失败', { timeOut: 0, extendedTimeOut: 0 });
    if (!done.length && !failed.length) toastr.info('全部跳过，没有导入', '克克卡库同步');
}

// ── 接管分享桥 ──
function installInterceptor() {
    const bridge = window[BRIDGE_KEY];
    if (!bridge || typeof bridge.push !== 'function') return false;
    if (bridge.__kakuSyncPatched) return true;
    const original = bridge.push.bind(bridge);
    bridge.push = function (raw) {
        const kind = String(raw?.kind || raw?.type || '').toLowerCase();
        const path = String(raw?.path || '');
        const fileName = String(raw?.fileName || raw?.name || baseName(path));
        if (kind !== 'png' || !path || !looksLikeKaku(fileName)) return original(raw);
        rememberShareDir(path);
        readSharedFile(path, fileName).then(item => {
            if (item) queueItem(item);
            else { log('文件名像卡库人设但没有 kaku_persona 数据，交回官方导入', fileName); original(raw); }
        }).catch(e => {
            console.error('[kaku-sync] 读取失败，交回官方导入', e);
            original(raw);
        });
        return true;
    };
    bridge.__kakuSyncPatched = true;
    log('已接管分享桥');
    return true;
}

function rememberShareDir(path) {
    const dir = dirName(path);
    if (dir && settings().shareDir !== dir) { settings().shareDir = dir; saveSettingsDebounced(); }
}

// ── 冷启动兜底：扫描 TT 的分享缓存目录 ──
async function shareDirCandidates() {
    const list = [];
    if (settings().shareDir) list.push(settings().shareDir);
    try {
        const cache = await tauri().path.appCacheDir();
        if (cache) list.push(cache.replace(/[\\/]+$/, '') + '/' + SHARE_DIR_NAME);
    } catch (e) { log('取 appCacheDir 失败', e); }
    return [...new Set(list)];
}

async function scanShareDir({ manual = false } = {}) {
    const dirs = await shareDirCandidates();
    let found = 0, lastError = '';
    for (const dir of dirs) {
        let entries;
        try { entries = await tauri().core.invoke('plugin:fs|read_dir', { path: dir, options: {} }); }
        catch (e) { lastError = String(e?.message || e); log('读目录失败', dir, lastError); continue; }
        for (const entry of entries || []) {
            const name = String(entry?.name || '');
            if (!looksLikeKaku(name) || !name.toLowerCase().endsWith('.png') || entry?.isDirectory) continue;
            if (!manual && isProcessed(name)) continue;
            try {
                const item = await readSharedFile(dir + '/' + name, name);
                if (item) { queueItem(item, { coldStart: !manual }); found++; }
            } catch (e) { log('读取失败', name, e); }
        }
        break; // 读到一个目录就够了
    }
    return { found, lastError, dirs };
}

// ── 扩展设置面板（手动检查入口） ──
function addSettingsPanel() {
    const host = document.getElementById('extensions_settings2') || document.getElementById('extensions_settings');
    if (!host || document.getElementById('kaku_sync_settings')) return;
    const el = document.createElement('div');
    el.id = 'kaku_sync_settings';
    el.className = 'kaku-sync-settings';
    el.innerHTML = `<div class="inline-drawer"><div class="inline-drawer-toggle inline-drawer-header"><b>克克卡库同步</b><div class="inline-drawer-icon fa-solid fa-circle-chevron-down down"></div></div><div class="inline-drawer-content"><p>在卡库里把 User 设定「发送到 TauriTavern」，这里会自动弹窗导入。没弹出时可以手动检查。</p><div class="menu_button" id="kaku_sync_scan">检查卡库发来的 User 设定</div><div class="kaku-sync-status" id="kaku_sync_status"></div></div></div>`;
    host.appendChild(el);
    el.querySelector('#kaku_sync_scan').addEventListener('click', async () => {
        const status = el.querySelector('#kaku_sync_status');
        status.textContent = '检查中…';
        const r = await scanShareDir({ manual: true });
        status.textContent = r.found ? `找到 ${r.found} 个，正在弹窗` : r.lastError ? `读取分享目录失败：${r.lastError}\n目录：${r.dirs.join('；')}` : '没有找到卡库发来的 User 设定';
    });
}

// ── 启动 ──
(function init() {
    if (!tauri()?.core?.convertFileSrc) { log('不是 TauriTavern 环境，扩展不启用'); return; }
    if (!installInterceptor()) {
        // 分享桥理论上早于扩展安装；保险起见再试几次
        let tries = 0;
        const timer = setInterval(() => { if (installInterceptor() || ++tries > 20) clearInterval(timer); }, 500);
    }
    addSettingsPanel();
    setTimeout(() => { scanShareDir().catch(e => log('启动扫描失败', e)); }, 1500);
})();
