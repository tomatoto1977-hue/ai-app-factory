(function () {
  'use strict';
  if (!window.FactoryCore || !window.__FACTORY_APP__) {
    throw new Error('依存モジュールの読み込みに失敗しました。');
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

  const {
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
    renderWorkspace,
    updateApprovalValidationUI,
    renderProjects,
    renderAll,
    switchTab,
    openFactoryDB
  } = window.__FACTORY_APP__;

// ============================================================
// Event Handlers
// ============================================================
function bindEvents() {
  document.querySelectorAll('.nav-btn').forEach((btn) => {
    btn.addEventListener('click', () => switchTab(btn.dataset.tab));
  });

  const filterSelect = $('stage-filter');
  STAGES.forEach((s) => {
    const opt = document.createElement('option');
    opt.value = s.id;
    opt.textContent = s.label;
    filterSelect.appendChild(opt);
  });

  $('search-input').addEventListener('input', renderProjects);
  $('stage-filter').addEventListener('change', renderProjects);

  $('new-project-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const project = createProjectRecord({
        name: $('new-name').value,
        genre: $('new-genre').value,
        prompt: $('new-prompt').value
      });
      await idbPut(state.db, 'projects', project);
      const rev = {
        id: generateId('rev'),
        projectId: project.id,
        revision: 1,
        stage: project.stage,
        summary: '新規案件を登録',
        createdAt: project.createdAt
      };
      await idbPut(state.db, 'revisions', rev);
      await addAuditLog('CREATE_PROJECT', `案件「${project.name}」を登録`);
      state.projects.unshift(project);
      state.revisions.unshift(rev);
      state.selectedProjectId = project.id;
      $('new-name').value = '';
      $('new-prompt').value = '';
      renderAll();
      showToast(`「${project.name}」を登録しました`);
    } catch (err) {
      showToast(err.message);
    }
  });

  $('project-list').addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-action]');
    if (!btn) return;
    const id = btn.dataset.id;
    if (btn.dataset.action === 'open-ws') {
      state.selectedProjectId = id;
      renderAll();
      switchTab('workspace');
    } else if (btn.dataset.action === 'delete-prj') {
      const p = state.projects.find((x) => x.id === id);
      if (!p) return;
      state.pendingDeleteId = id;
      $('delete-modal-text').textContent = `案件「${p.name}」を削除します。削除後は元に戻せないため、必要なら先にJSONバックアップを保存してください。`;
      $('delete-modal').classList.add('open');
    }
  });

  $('cancel-delete-btn').addEventListener('click', () => {
    state.pendingDeleteId = null;
    $('delete-modal').classList.remove('open');
  });

  $('confirm-delete-btn').addEventListener('click', async () => {
    const id = state.pendingDeleteId;
    $('delete-modal').classList.remove('open');
    state.pendingDeleteId = null;
    if (!id) return;
    const p = state.projects.find((x) => x.id === id);
    await idbDelete(state.db, 'projects', id);
    await addAuditLog('DELETE_PROJECT', `案件「${p ? p.name : id}」を削除`);
    await loadAllFromDB();
    renderAll();
    showToast('案件を削除しました');
  });

  $('ws-stage-grid').addEventListener('click', async (e) => {
    const pill = e.target.closest('.stage-pill');
    if (!pill) return;
    const p = getSelectedProject();
    if (!p) return;
    const nextStage = pill.dataset.stageId;
    if (p.stage === nextStage) return;
    p.stage = nextStage;
    p.revision += 1;
    p.updatedAt = new Date().toISOString();
    await idbPut(state.db, 'projects', p);
    const rev = {
      id: generateId('rev'),
      projectId: p.id,
      revision: p.revision,
      stage: p.stage,
      summary: `工程を「${getStageLabel(p.stage)}」へ変更`,
      createdAt: p.updatedAt
    };
    await idbPut(state.db, 'revisions', rev);
    await addAuditLog('CHANGE_STAGE', `${p.name}: ${getStageLabel(p.stage)}`);
    state.revisions.unshift(rev);
    renderAll();
    showToast(`工程を ${getStageLabel(p.stage)} に更新しました`);
  });

  $('copy-prompt-btn').addEventListener('click', async () => {
    const text = $('ws-ai-prompt').value;
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(text);
      } else {
        $('ws-ai-prompt').select();
        document.execCommand('copy');
      }
      showToast('指示プロンプトをコピーしました');
    } catch (err) {
      $('ws-ai-prompt').select();
      document.execCommand('copy');
      showToast('指示プロンプトをコピーしました');
    }
  });

  $('save-workspace-btn').addEventListener('click', async () => {
    const p = getSelectedProject();
    if (!p) return;
    p.requirementsText = $('ws-req').value;
    p.designText = $('ws-design').value;
    p.testChecklistText = $('ws-test').value;
    p.revision += 1;
    p.updatedAt = new Date().toISOString();
    const note = ($('ws-rev-note').value || '').trim() || '要件・設計・テスト記録を更新';

    await idbPut(state.db, 'projects', p);
    const rev = {
      id: generateId('rev'),
      projectId: p.id,
      revision: p.revision,
      stage: p.stage,
      summary: note,
      createdAt: p.updatedAt
    };
    await idbPut(state.db, 'revisions', rev);
    await addAuditLog('SAVE_SPEC', `${p.name} (Rev.${p.revision}): ${note}`);
    state.revisions.unshift(rev);
    $('ws-rev-note').value = '';
    renderAll();
    showToast(`Rev.${p.revision} を保存しました`);
  });

  ['chk-free', 'chk-nondestructive', 'chk-manual'].forEach((id) => {
    $(id).addEventListener('change', updateApprovalValidationUI);
  });
  $('ap-note').addEventListener('input', updateApprovalValidationUI);

  $('approve-btn').addEventListener('click', async () => {
    const p = getSelectedProject();
    const res = evaluateApprovalGate({
      freeTierConfirmed: $('chk-free').checked,
      nonDestructiveConfirmed: $('chk-nondestructive').checked,
      manualPublishConfirmed: $('chk-manual').checked
    }, $('ap-note').value, p);

    if (!res.ok) {
      updateApprovalValidationUI();
      return;
    }

    const nowIso = new Date().toISOString();
    const approval = {
      id: generateId('apr'),
      projectId: p.id,
      approvalScope: 'PROJECT_SNAPSHOT_REVIEW',
      projectName: p.name,
      revision: p.revision,
      snapshotHash: res.snapshotHash,
      note: res.note,
      createdAt: nowIso
    };
    await idbPut(state.db, 'approvals', approval);
    await addAuditLog('HUMAN_APPROVAL', `${p.name} (Rev.${p.revision}) を承認`);
    state.approvals.unshift(approval);

    $('chk-free').checked = false;
    $('chk-nondestructive').checked = false;
    $('chk-manual').checked = false;
    $('ap-note').value = '';
    renderAll();
    showToast('人間承認を記録しました');
  });

  $('export-json-btn').addEventListener('click', async () => {
    const nowIso = new Date().toISOString();
    const payload = buildBackupPayload({
      projects: state.projects,
      revisions: state.revisions,
      approvals: state.approvals,
      auditLogs: state.auditLogs
    }, nowIso);
    const jsonText = JSON.stringify(payload, null, 2);
    const blob = new Blob([jsonText], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `ai-app-factory-backup-${nowIso.slice(0, 10)}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);

    await idbPut(state.db, 'meta', { id: 'lastBackup', value: nowIso });
    await addAuditLog('EXPORT_BACKUP', `JSONバックアップを出力 (SHA-256: ${payload.integrity.sha256.slice(0, 12)}...)`);
    state.lastBackupAt = nowIso;
    renderAll();
    showToast('JSONバックアップを保存しました');
  });

  $('import-file-input').addEventListener('change', async (e) => {
    const errBox = $('import-error-box');
    errBox.style.display = 'none';
    const file = e.target.files && e.target.files[0];
    if (!file) return;

    try {
      const MAX_BACKUP_BYTES = 20 * 1024 * 1024;
      if (file.size > MAX_BACKUP_BYTES) {
        throw new Error('バックアップファイルが大きすぎます（上限20MB）。');
      }
      const text = await file.text();
      const res = validateBackupPayload(text);
      if (!res.ok) {
        errBox.style.display = 'block';
        errBox.textContent = `検証エラー [${res.code}]: ${res.error}`;
        e.target.value = '';
        return;
      }
      state.pendingRestore = res;
      $('restore-preview-body').innerHTML = `
        <div class="alert-box alert-ok">整合性チェック（SHA-256・件数・スキーマ）に合格しました（改ざん者が再計算したハッシュの真正性までは保証しません）。</div>
        <p class="muted" style="margin-top:10px;">エクスポート日時: ${fmtDate(res.payload.exportedAt)}</p>
        <div class="stat-grid" style="margin-top:8px;">
          <div class="stat-box"><div class="stat-num">${res.counts.projects}</div><div class="stat-label">復元後の案件数</div></div>
          <div class="stat-box"><div class="stat-num">${res.counts.revisions}</div><div class="stat-label">リビジョン数</div></div>
          <div class="stat-box"><div class="stat-num">${res.counts.approvals}</div><div class="stat-label">承認記録数</div></div>
          <div class="stat-box"><div class="stat-num">${res.counts.auditLogs}</div><div class="stat-label">監査ログ数</div></div>
        </div>
        <p class="mono muted" style="margin-top:8px;">SHA-256: ${escapeHtml(res.sha256)}</p>
        <p class="alert-box alert-warn">復元を実行すると、現在の端末内データは上記のバックアップ内容で置き換わります。</p>
      `;
      $('restore-modal').classList.add('open');
    } catch (err) {
      errBox.style.display = 'block';
      errBox.textContent = 'ファイルの読み込みに失敗しました: ' + err.message;
    }
    e.target.value = '';
  });

  $('cancel-restore-btn').addEventListener('click', () => {
    state.pendingRestore = null;
    $('restore-modal').classList.remove('open');
  });

  $('confirm-restore-btn').addEventListener('click', async () => {
    const pending = state.pendingRestore;
    $('restore-modal').classList.remove('open');
    state.pendingRestore = null;
    if (!pending) return;

    try {
      await idbRestoreAll(state.db, pending.payload.data);
      const [projects, revisions, approvals, auditLogs] = await Promise.all([
        idbGetAll(state.db, 'projects'),
        idbGetAll(state.db, 'revisions'),
        idbGetAll(state.db, 'approvals'),
        idbGetAll(state.db, 'auditLogs')
      ]);
      const actual = {
        projects: projects.length,
        revisions: revisions.length,
        approvals: approvals.length,
        auditLogs: auditLogs.length
      };
      for (const key of Object.keys(actual)) {
        if (actual[key] !== pending.counts[key]) {
          throw new Error(`復元後の件数検証に失敗しました（${key}）。`);
        }
      }
      const readBack = buildBackupPayload({ projects, revisions, approvals, auditLogs });
      if (readBack.integrity.sha256 !== buildBackupPayload(pending.payload.data).integrity.sha256) {
        throw new Error('復元後のデータSHA-256がバックアップと一致しません。');
      }
      await addAuditLog('RESTORE_BACKUP', `JSONから復元完了・件数とSHA-256の読戻し検証済み (案件=${pending.counts.projects}件)`);
      await loadAllFromDB();
      renderAll();
      showToast('復元と読戻し検証が完了しました');
    } catch (err) {
      showToast(`復元処理を確認してください: ${err.message}`);
      await loadAllFromDB();
      renderAll();
    }
  });

  $('run-selftest-btn').addEventListener('click', async () => {
    const out = $('selftest-result');
    const checks = [];
    try {
      // 1. SHA-256 vector check
      const h = sha256Hex('abc');
      checks.push({
        name: 'SHA-256 標準ベクタ一致',
        ok: h === 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'
      });

      // 2. Backup roundtrip & tamper rejection
      const payload = buildBackupPayload({
        projects: state.projects,
        revisions: state.revisions,
        approvals: state.approvals,
        auditLogs: state.auditLogs
      });
      const validRes = validateBackupPayload(JSON.stringify(payload));
      checks.push({ name: 'JSONバックアップ生成＋整合性検証', ok: validRes.ok === true });

      const brokenRes = validateBackupPayload('{invalid json');
      checks.push({ name: '破損JSONの拒否', ok: brokenRes.ok === false && brokenRes.code === 'INVALID_JSON' });

      const tampered = JSON.parse(JSON.stringify(payload));
      if (tampered.data.projects[0]) tampered.data.projects[0].name += '_tamper';
      else tampered.counts.projects = 999;
      const tamperRes = validateBackupPayload(tampered);
      checks.push({ name: '改ざんデータ検知・拒否', ok: tamperRes.ok === false });

      // 3. IndexedDB roundtrip
      const testMeta = { id: '__selftest__', value: new Date().toISOString() };
      await idbPut(state.db, 'meta', testMeta);
      const allMeta = await idbGetAll(state.db, 'meta');
      const found = allMeta.find((m) => m.id === '__selftest__' && m.value === testMeta.value);
      await idbDelete(state.db, 'meta', '__selftest__');
      checks.push({ name: 'IndexedDB 書き込み・再読込・削除', ok: Boolean(found) });

      const allOk = checks.every((c) => c.ok);
      out.innerHTML = `<div class="alert-box ${allOk ? 'alert-ok' : 'alert-danger'}">` +
        checks.map((c) => `${c.ok ? 'PASS' : 'FAIL'}: ${escapeHtml(c.name)}`).join('<br>') +
        '</div>';
    } catch (err) {
      out.innerHTML = `<div class="alert-box alert-danger">診断エラー: ${escapeHtml(err.message)}</div>`;
    }
  });
}

async function boot() {
  try {
    state.db = await openFactoryDB();
    await loadAllFromDB();
    bindEvents();
    renderAll();
  } catch (err) {
    $('storage-status-badge').textContent = 'IndexedDB エラー';
    $('storage-status-badge').className = 'badge warn';
    showToast(err.message || '初期化に失敗しました');
  }
}

// テスト用フック（純粋な参照・読み取り確認用）
window.__FACTORY_CORE__ = window.FactoryCore;

if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  });
}
window.addEventListener('DOMContentLoaded', boot);
}());
