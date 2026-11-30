// AIアプリ開発工場 v1.0 — コアロジック (Browser & Node.js 共通)
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.FactoryCore = factory();
  }
}(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const APP_ID = 'ai-app-factory';
  const SCHEMA_VERSION = '1.0.0';

  const STAGES = [
    { id: 'planning', label: '1. 企画' },
    { id: 'requirements', label: '2. 要件定義' },
    { id: 'design', label: '3. 設計' },
    { id: 'implementation', label: '4. 実装' },
    { id: 'qa_fix', label: '5. 検証・修正' },
    { id: 'approval_pending', label: '6. 承認待ち' },
    { id: 'completed', label: '7. 完了' }
  ];

  const STAGE_IDS = STAGES.map((s) => s.id);

  // 純JS SHA-256 (UTF-8対応・外部依存ゼロ・file://環境でも動作)
  function utf8ToBytes(str) {
    if (typeof TextEncoder !== 'undefined') {
      return new TextEncoder().encode(str);
    }
    const bytes = [];
    for (let i = 0; i < str.length; i++) {
      let c = str.charCodeAt(i);
      if (c < 0x80) {
        bytes.push(c);
      } else if (c < 0x800) {
        bytes.push(0xc0 | (c >> 6), 0x80 | (c & 0x3f));
      } else if (c >= 0xd800 && c <= 0xdbff && i + 1 < str.length) {
        const c2 = str.charCodeAt(++i);
        const cp = 0x10000 + (((c & 0x3ff) << 10) | (c2 & 0x3ff));
        bytes.push(
          0xf0 | (cp >> 18),
          0x80 | ((cp >> 12) & 0x3f),
          0x80 | ((cp >> 6) & 0x3f),
          0x80 | (cp & 0x3f)
        );
      } else {
        bytes.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 0x3f), 0x80 | (c & 0x3f));
      }
    }
    return new Uint8Array(bytes);
  }

  const K256 = new Uint32Array([
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
  ]);

  function rotr(x, n) {
    return (x >>> n) | (x << (32 - n));
  }

  function sha256Hex(input) {
    const msg = utf8ToBytes(String(input));
    const bitLen = msg.length * 8;
    const withOne = msg.length + 1;
    const padLen = (withOne % 64 <= 56) ? (56 - (withOne % 64)) : (120 - (withOne % 64));
    const padded = new Uint8Array(withOne + padLen + 8);
    padded.set(msg);
    padded[msg.length] = 0x80;
    const view = new DataView(padded.buffer);
    view.setUint32(padded.length - 8, Math.floor(bitLen / 0x100000000), false);
    view.setUint32(padded.length - 4, bitLen >>> 0, false);

    let h0 = 0x6a09e667, h1 = 0xbb67ae85, h2 = 0x3c6ef372, h3 = 0xa54ff53a;
    let h4 = 0x510e527f, h5 = 0x9b05688c, h6 = 0x1f83d9ab, h7 = 0x5be0cd19;
    const w = new Uint32Array(64);

    for (let offset = 0; offset < padded.length; offset += 64) {
      for (let i = 0; i < 16; i++) {
        w[i] = view.getUint32(offset + i * 4, false);
      }
      for (let i = 16; i < 64; i++) {
        const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
        const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
        w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
      }

      let a = h0, b = h1, c = h2, d = h3, e = h4, f = h5, g = h6, h = h7;
      for (let i = 0; i < 64; i++) {
        const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
        const ch = (e & f) ^ ((~e) & g);
        const temp1 = (h + S1 + ch + K256[i] + w[i]) >>> 0;
        const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
        const maj = (a & b) ^ (a & c) ^ (b & c);
        const temp2 = (S0 + maj) >>> 0;

        h = g; g = f; f = e; e = (d + temp1) >>> 0;
        d = c; c = b; b = a; a = (temp1 + temp2) >>> 0;
      }

      h0 = (h0 + a) >>> 0; h1 = (h1 + b) >>> 0; h2 = (h2 + c) >>> 0; h3 = (h3 + d) >>> 0;
      h4 = (h4 + e) >>> 0; h5 = (h5 + f) >>> 0; h6 = (h6 + g) >>> 0; h7 = (h7 + h) >>> 0;
    }

    return [h0, h1, h2, h3, h4, h5, h6, h7]
      .map((v) => v.toString(16).padStart(8, '0'))
      .join('');
  }

  function stableStringify(value) {
    if (value === null || typeof value !== 'object') {
      return JSON.stringify(value);
    }
    if (Array.isArray(value)) {
      return '[' + value.map((item) => stableStringify(item)).join(',') + ']';
    }
    const keys = Object.keys(value).sort();
    return '{' + keys.map((k) => JSON.stringify(k) + ':' + stableStringify(value[k])).join(',') + '}';
  }

  function generateId(prefix) {
    const rand = Math.random().toString(36).slice(2, 8);
    return `${prefix}_${Date.now().toString(36)}_${rand}`;
  }

  function createProjectRecord(input, nowIso) {
    const name = String(input?.name || '').trim();
    const genre = String(input?.genre || '汎用Webアプリ').trim();
    const prompt = String(input?.prompt || '').trim();
    if (!name) {
      throw new Error('アプリ名は必須です。');
    }
    if (!prompt) {
      throw new Error('一言開発指示は必須です。');
    }
    const ts = nowIso || new Date().toISOString();
    return {
      id: generateId('prj'),
      name,
      genre,
      prompt,
      targetDevice: String(input?.targetDevice || 'iPhone中心・完全無料(0円)').trim(),
      stage: 'planning',
      revision: 1,
      requirementsText: '',
      designText: '',
      testChecklistText: '',
      lastErrorNote: '',
      createdAt: ts,
      updatedAt: ts
    };
  }

  function getStageLabel(stageId) {
    const found = STAGES.find((s) => s.id === stageId);
    return found ? found.label : stageId;
  }

  function computeProjectSnapshotHash(project) {
    const snapshot = {
      id: project.id,
      name: project.name,
      genre: project.genre || '',
      prompt: project.prompt || '',
      targetDevice: project.targetDevice || '',
      stage: project.stage,
      revision: project.revision,
      requirementsText: project.requirementsText || '',
      designText: project.designText || '',
      testChecklistText: project.testChecklistText || '',
      lastErrorNote: project.lastErrorNote || ''
    };
    return sha256Hex(stableStringify(snapshot));
  }

  function evaluateApprovalGate(checks, note, project) {
    const missing = [];
    if (!project || !project.id) missing.push('対象案件が選択されていません');
    if (!checks?.freeTierConfirmed) missing.push('「完全無料（課金API・有料プラン不使用）」の確認が未チェックです');
    if (!checks?.nonDestructiveConfirmed) missing.push('「既存プロジェクト非破壊・別環境分離」の確認が未チェックです');
    if (!checks?.manualPublishConfirmed) missing.push('「公開・デプロイ・外部送信は手動承認後に実施」の確認が未チェックです');
    const cleanNote = String(note || '').trim();
    if (!cleanNote) missing.push('承認メモ（確認内容）を入力してください');

    if (missing.length > 0) {
      return { ok: false, missing };
    }
    return {
      ok: true,
      missing: [],
      snapshotHash: computeProjectSnapshotHash(project),
      note: cleanNote
    };
  }

  function buildAiPromptForProject(project) {
    if (!project) return '';
    return [
      '【AIアプリ開発工場 v1.0 開発指示】',
      `・アプリ名: ${project.name}`,
      `・ジャンル: ${project.genre}`,
      `・対象環境: ${project.targetDevice}`,
      `・現在工程: ${getStageLabel(project.stage)} (Rev.${project.revision})`,
      '・絶対制約: 完全無料(0円) / API課金禁止 / iPhone操作最優先 / 公開・デプロイは人間承認必須',
      '',
      '【一言開発指示】',
      project.prompt,
      '',
      project.requirementsText ? `【現在の要件定義】\n${project.requirementsText}\n` : '',
      project.designText ? `【現在の設計メモ】\n${project.designText}\n` : '',
      '上記に基づき、無料枠のみで動作する要件定義・画面構成・実装案とテスト項目を作成してください。'
    ].filter(Boolean).join('\n');
  }

  function buildBackupPayload(data, nowIso) {
    const byId = (rows) => rows.slice().sort((a, b) =>
      String(a?.id || '').localeCompare(String(b?.id || ''))
    );
    const normalizedData = {
      projects: byId(Array.isArray(data?.projects) ? data.projects : []),
      revisions: byId(Array.isArray(data?.revisions) ? data.revisions : []),
      approvals: byId(Array.isArray(data?.approvals) ? data.approvals : []),
      auditLogs: byId(Array.isArray(data?.auditLogs) ? data.auditLogs : [])
    };
    const counts = {
      projects: normalizedData.projects.length,
      revisions: normalizedData.revisions.length,
      approvals: normalizedData.approvals.length,
      auditLogs: normalizedData.auditLogs.length
    };
    const canonicalData = stableStringify(normalizedData);
    const sha256 = sha256Hex(canonicalData);
    return {
      appId: APP_ID,
      schemaVersion: SCHEMA_VERSION,
      exportedAt: nowIso || new Date().toISOString(),
      counts,
      integrity: {
        algorithm: 'SHA-256',
        sha256
      },
      data: normalizedData
    };
  }

  function validateRecordIds(rows, storeName) {
    const seen = new Set();
    for (const row of rows) {
      if (!row || typeof row !== 'object' || Array.isArray(row) ||
          typeof row.id !== 'string' || row.id.trim() === '') {
        return { ok: false, error: `ストア「${storeName}」にIDのないレコードがあります。` };
      }
      if (seen.has(row.id)) {
        return { ok: false, error: `ストア「${storeName}」に重複IDがあります。` };
      }
      seen.add(row.id);
    }
    return { ok: true, ids: seen };
  }

  function validateBackupPayload(rawInput) {
    let parsed;
    try {
      parsed = typeof rawInput === 'string' ? JSON.parse(rawInput) : rawInput;
    } catch (err) {
      return { ok: false, code: 'INVALID_JSON', error: 'JSONの構文が破損しているため読み込めません。' };
    }

    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { ok: false, code: 'INVALID_ROOT', error: 'バックアップデータの形式が不正です。' };
    }
    if (parsed.appId !== APP_ID) {
      return { ok: false, code: 'WRONG_APP_ID', error: `対象外のファイルです（appId不一致: ${parsed.appId || 'なし'}）。` };
    }
    if (parsed.schemaVersion !== SCHEMA_VERSION) {
      return { ok: false, code: 'UNSUPPORTED_VERSION', error: `未対応のスキーマバージョンです（${parsed.schemaVersion || 'なし'}）。` };
    }
    if (!parsed.data || typeof parsed.data !== 'object') {
      return { ok: false, code: 'MISSING_DATA', error: 'data領域が欠落しています。' };
    }

    const stores = ['projects', 'revisions', 'approvals', 'auditLogs'];
    for (const store of stores) {
      if (!Array.isArray(parsed.data[store])) {
        return { ok: false, code: 'INVALID_STORE', error: `必須ストア「${store}」が配列ではありません。` };
      }
    }

    if (!parsed.counts || typeof parsed.counts !== 'object') {
      return { ok: false, code: 'MISSING_COUNTS', error: '件数メタデータ（counts）が欠落しています。' };
    }
    for (const store of stores) {
      if (parsed.counts[store] !== parsed.data[store].length) {
        return {
          ok: false,
          code: 'COUNT_MISMATCH',
          error: `件数不整合を検出しました（${store}: 記録=${parsed.counts[store]}, 実データ=${parsed.data[store].length}）。`
        };
      }
    }

    const idSets = {};
    for (const store of stores) {
      const idCheck = validateRecordIds(parsed.data[store], store);
      if (!idCheck.ok) {
        return { ok: false, code: 'INVALID_RECORD_ID', error: idCheck.error };
      }
      idSets[store] = idCheck.ids;
    }

    for (const p of parsed.data.projects) {
      if (typeof p.name !== 'string' || p.name.trim() === '' ||
          typeof p.prompt !== 'string' || !STAGE_IDS.includes(p.stage) ||
          !Number.isInteger(p.revision) || p.revision < 1) {
        return { ok: false, code: 'INVALID_PROJECT_RECORD', error: '案件レコードに必須項目欠落または不正な工程・リビジョンがあります。' };
      }
    }

    const projectIds = idSets.projects;
    for (const row of parsed.data.revisions) {
      if (typeof row.projectId !== 'string' || !projectIds.has(row.projectId) ||
          !Number.isInteger(row.revision) || row.revision < 1 ||
          !STAGE_IDS.includes(row.stage)) {
        return { ok: false, code: 'INVALID_REVISION_RECORD', error: 'リビジョン履歴の案件参照または項目が不正です。' };
      }
    }
    for (const row of parsed.data.approvals) {
      if (typeof row.projectId !== 'string' || !projectIds.has(row.projectId) ||
          typeof row.snapshotHash !== 'string' || !/^[a-f0-9]{64}$/i.test(row.snapshotHash) ||
          typeof row.note !== 'string' || row.note.trim() === '') {
        return { ok: false, code: 'INVALID_APPROVAL_RECORD', error: '承認記録の案件参照または項目が不正です。' };
      }
    }
    for (const row of parsed.data.auditLogs) {
      if (typeof row.action !== 'string' || typeof row.message !== 'string' ||
          typeof row.createdAt !== 'string') {
        return { ok: false, code: 'INVALID_AUDIT_RECORD', error: '監査ログの必須項目が不正です。' };
      }
    }

    if (!parsed.integrity || parsed.integrity.algorithm !== 'SHA-256') {
      return { ok: false, code: 'UNSUPPORTED_CHECKSUM', error: 'チェックサム方式がSHA-256ではありません。' };
    }
    const expectedHash = parsed.integrity.sha256;
    if (typeof expectedHash !== 'string' || !/^[a-f0-9]{64}$/i.test(expectedHash)) {
      return { ok: false, code: 'MISSING_CHECKSUM', error: '整合性チェックサム（SHA-256）が欠落または不正です。' };
    }

    const normalized = {
      projects: parsed.data.projects,
      revisions: parsed.data.revisions,
      approvals: parsed.data.approvals,
      auditLogs: parsed.data.auditLogs
    };
    const actualHash = sha256Hex(stableStringify(normalized));
    if (actualHash !== expectedHash) {
      return {
        ok: false,
        code: 'CHECKSUM_MISMATCH',
        error: 'SHA-256チェックサムが一致しません。ファイルが破損または改変されています。'
      };
    }

    return {
      ok: true,
      payload: parsed,
      counts: parsed.counts,
      sha256: actualHash
    };
  }

  return {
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
  };
}));
