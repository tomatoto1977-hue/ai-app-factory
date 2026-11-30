(function () {
  'use strict';

// Core logic is shared with Node tests through factory-core.js.
if (!window.FactoryCore) {
  throw new Error('FactoryCoreの読み込みに失敗しました。');
}
const {
  APP_ID,
  SCHEMA_VERSION,
  STAGES,
  STAGE_IDS,
  sha256Hex,
  stableStringify,
  generateId,
  createProjectRecord,
  getStageLabel,
  computeProjectSnapshotHash,
  evaluateApprovalGate,
  buildAiPromptForProject,
  buildBackupPayload,
  validateBackupPayload
} = window.FactoryCore;

// ============================================================
// IndexedDB Layer
// ============================================================
const DB_NAME = 'ai_app_factory_db_v1';
const DB_VERSION = 1;
const STORE_NAMES = ['projects', 'revisions', 'approvals', 'auditLogs', 'meta'];

function openFactoryDB() {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('このブラウザではIndexedDBが利用できません。'));
      return;
    }
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = (event) => {
      const db = event.target.result;
      for (const name of STORE_NAMES) {
        if (!db.objectStoreNames.contains(name)) {
          db.createObjectStore(name, { keyPath: 'id' });
        }
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('IndexedDBオープンに失敗しました。'));
  });
}

function idbGetAll(db, storeName) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readonly');
    const req = tx.objectStore(storeName).getAll();
    req.onsuccess = () => resolve(req.result || []);
    req.onerror = () => reject(req.error);
  });
}

function idbPut(db, storeName, item) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readwrite');
    tx.objectStore(storeName).put(item);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

function idbDelete(db, storeName, id) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readwrite');
    tx.objectStore(storeName).delete(id);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

function idbRestoreAll(db, data) {
  return new Promise((resolve, reject) => {
    const targets = ['projects', 'revisions', 'approvals', 'auditLogs'];
    const tx = db.transaction(targets, 'readwrite');
    for (const storeName of targets) {
      const store = tx.objectStore(storeName);
      store.clear();
      for (const row of data[storeName]) {
        store.put(row);
      }
    }
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error('復元トランザクションに失敗しました。'));
  });
}

// ============================================================
// App State & UI
// ============================================================
const state = {
  db: null,
  projects: [],
  revisions: [],
  approvals: [],
  auditLogs: [],
  lastBackupAt: null,
  selectedProjectId: null,
  pendingRestore: null,
  pendingDeleteId: null
};

const $ = (id) => document.getElementById(id);

function showToast(msg) {
  const el = $('toast');
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(showToast._t);
  showToast._t = setTimeout(() => el.classList.remove('show'), 3200);
}

function fmtDate(iso) {
  if (!iso) return '-';
  try {
    return new Date(iso).toLocaleString('ja-JP', {
      year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit'
    });
  } catch (e) {
    return iso;
  }
}

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

async function addAuditLog(action, message) {
  const entry = {
    id: generateId('log'),
    action,
    message,
    createdAt: new Date().toISOString()
  };
  await idbPut(state.db, 'auditLogs', entry);
  state.auditLogs.unshift(entry);
}

async function loadAllFromDB() {
  const [projects, revisions, approvals, auditLogs, meta] = await Promise.all([
    idbGetAll(state.db, 'projects'),
    idbGetAll(state.db, 'revisions'),
    idbGetAll(state.db, 'approvals'),
    idbGetAll(state.db, 'auditLogs'),
    idbGetAll(state.db, 'meta')
  ]);

  state.projects = projects.sort((a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || ''));
  state.revisions = revisions.sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''));
  state.approvals = approvals.sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''));
  state.auditLogs = auditLogs.sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''));
  const backupMeta = meta.find((m) => m.id === 'lastBackup');
  state.lastBackupAt = backupMeta ? backupMeta.value : null;

  // Empty is a valid state. Do not auto-create sample records:
  // an intentionally empty backup must restore as empty, not be mutated on boot.


  if (!state.selectedProjectId || !state.projects.some((p) => p.id === state.selectedProjectId)) {
    state.selectedProjectId = state.projects[0] ? state.projects[0].id : null;
  }
}

function getSelectedProject() {
  return state.projects.find((p) => p.id === state.selectedProjectId) || null;
}

function renderHeader() {
  const storageBadge = $('storage-status-badge');
  storageBadge.textContent = `IndexedDB 接続済み (${state.projects.length}件)`;
  storageBadge.className = 'badge ok';

  const backupBadge = $('backup-status-badge');
  if (state.lastBackupAt) {
    backupBadge.textContent = `最終バックアップ: ${fmtDate(state.lastBackupAt)}`;
    backupBadge.className = 'badge ok';
  } else {
    backupBadge.textContent = 'バックアップ: 未実施（保存推奨）';
    backupBadge.className = 'badge warn';
  }
}

function renderProjects() {
  const query = ($('search-input').value || '').trim().toLowerCase();
  const filterStage = $('stage-filter').value;
  const filtered = state.projects.filter((p) => {
    const matchStage = filterStage === 'all' || p.stage === filterStage;
    const matchText = !query ||
      p.name.toLowerCase().includes(query) ||
      p.prompt.toLowerCase().includes(query) ||
      p.genre.toLowerCase().includes(query);
    return matchStage && matchText;
  });

  $('project-count-label').textContent = `${filtered.length} / ${state.projects.length}件`;
  const listEl = $('project-list');
  if (filtered.length === 0) {
    listEl.innerHTML = '<p class="muted">該当する案件がありません。</p>';
    return;
  }

  listEl.innerHTML = filtered.map((p) => {
    const isSelected = p.id === state.selectedProjectId;
    return `
      <div class="project-item ${isSelected ? 'selected' : ''}" data-project-id="${escapeHtml(p.id)}">
        <div class="project-head">
          <h3 class="project-name">${escapeHtml(p.name)}</h3>
          <span class="badge accent">${escapeHtml(getStageLabel(p.stage))}</span>
        </div>
        <div class="project-prompt">${escapeHtml(p.prompt)}</div>
        <div class="muted">${escapeHtml(p.genre)} ・ Rev.${p.revision} ・ 更新 ${fmtDate(p.updatedAt)}</div>
        <div class="btn-row">
          <button type="button" class="btn btn-primary" data-action="open-ws" data-id="${escapeHtml(p.id)}">工程・指示を開く</button>
          <button type="button" class="btn" data-action="delete-prj" data-id="${escapeHtml(p.id)}">削除</button>
        </div>
      </div>
    `;
  }).join('');
}

function renderWorkspace() {
  const p = getSelectedProject();
  if (!p) {
    $('workspace-empty').style.display = 'block';
    $('workspace-body').style.display = 'none';
    return;
  }
  $('workspace-empty').style.display = 'none';
  $('workspace-body').style.display = 'block';

  $('ws-project-name').textContent = p.name;
  $('ws-revision-badge').textContent = `Rev.${p.revision}`;
  $('ws-project-meta').textContent = `${p.genre} ・ ${p.targetDevice} ・ 最終更新 ${fmtDate(p.updatedAt)}`;

  $('ws-stage-grid').innerHTML = STAGES.map((s) => `
    <button type="button" class="stage-pill ${p.stage === s.id ? 'active' : ''}" data-stage-id="${s.id}">
      ${escapeHtml(s.label)}
    </button>
  `).join('');

  $('ws-ai-prompt').value = buildAiPromptForProject(p);
  $('ws-req').value = p.requirementsText || '';
  $('ws-design').value = p.designText || '';
  $('ws-test').value = p.testChecklistText || '';

  const revs = state.revisions.filter((r) => r.projectId === p.id);
  $('ws-revision-list').innerHTML = revs.length === 0
    ? '<p class="muted">履歴はまだありません。</p>'
    : revs.slice(0, 15).map((r) => `
        <div class="log-item">
          <div><strong>Rev.${r.revision}</strong> [${escapeHtml(getStageLabel(r.stage))}] ${escapeHtml(r.summary)}</div>
          <div class="log-time">${fmtDate(r.createdAt)}</div>
        </div>
      `).join('');
}

function updateApprovalValidationUI() {
  const p = getSelectedProject();
  const checks = {
    freeTierConfirmed: $('chk-free').checked,
    nonDestructiveConfirmed: $('chk-nondestructive').checked,
    manualPublishConfirmed: $('chk-manual').checked
  };
  const res = evaluateApprovalGate(checks, $('ap-note').value, p);
  const msgBox = $('ap-validation-msg');
  if (res.ok) {
    $('approve-btn').disabled = false;
    msgBox.style.display = 'none';
  } else {
    $('approve-btn').disabled = true;
    msgBox.style.display = 'block';
    msgBox.textContent = '承認条件未達: ' + res.missing.join(' / ');
  }
}

function renderApprovals() {
  const p = getSelectedProject();
  $('ap-project-name').textContent = p ? `${p.name} (Rev.${p.revision})` : '未選択';
  $('ap-snapshot-hash').textContent = p ? computeProjectSnapshotHash(p) : '-';
  updateApprovalValidationUI();

  const listEl = $('ap-history-list');
  if (state.approvals.length === 0) {
    listEl.innerHTML = '<p class="muted">承認記録はまだありません。</p>';
    return;
  }
  listEl.innerHTML = state.approvals.slice(0, 20).map((a) => `
    <div class="log-item" style="border-left-color: var(--ok);">
      <div><strong>${escapeHtml(a.projectName)}</strong> (Rev.${a.revision}) — 承認済み</div>
      <div>メモ: ${escapeHtml(a.note)}</div>
      <div class="mono muted">SHA-256: ${escapeHtml(a.snapshotHash)}</div>
      <div class="log-time">${fmtDate(a.createdAt)}</div>
    </div>
  `).join('');
}

function renderBackup() {
  $('stat-projects').textContent = String(state.projects.length);
  $('stat-revisions').textContent = String(state.revisions.length);
  $('stat-approvals').textContent = String(state.approvals.length);
  $('stat-logs').textContent = String(state.auditLogs.length);

  const logEl = $('audit-log-list');
  logEl.innerHTML = state.auditLogs.length === 0
    ? '<p class="muted">ログはまだありません。</p>'
    : state.auditLogs.slice(0, 15).map((l) => `
        <div class="log-item">
          <div><strong>[${escapeHtml(l.action)}]</strong> ${escapeHtml(l.message)}</div>
          <div class="log-time">${fmtDate(l.createdAt)}</div>
        </div>
      `).join('');
}

function renderAll() {
  renderHeader();
  renderProjects();
  renderWorkspace();
  renderApprovals();
  renderBackup();
}

function switchTab(tabName) {
  document.querySelectorAll('.panel').forEach((el) => el.classList.remove('active'));
  document.querySelectorAll('.nav-btn').forEach((btn) => btn.classList.remove('active'));
  const panel = $(`panel-${tabName}`);
  if (panel) panel.classList.add('active');
  const btn = document.querySelector(`.nav-btn[data-tab="${tabName}"]`);
  if (btn) btn.classList.add('active');
}

  window.__FACTORY_APP__ = {
    DB_NAME,
    DB_VERSION,
    STORE_NAMES,
    openFactoryDB,
    idbGetAll,
    idbPut,
    idbDelete,
    idbRestoreAll,
    state,
    $,
    showToast,
    fmtDate,
    escapeHtml,
    addAuditLog,
    loadAllFromDB,
    getSelectedProject,
    renderHeader,
    renderProjects,
    renderWorkspace,
    updateApprovalValidationUI,
    renderApprovals,
    renderBackup,
    renderAll,
    switchTab
  };
}());
