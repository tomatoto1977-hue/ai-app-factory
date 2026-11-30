import assert from 'node:assert/strict';
import test from 'node:test';
import core from '../factory-core.js';

test('sha256Hex matches known NIST vector', () => {
  assert.equal(
    core.sha256Hex('abc'),
    'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'
  );
  assert.equal(
    core.sha256Hex(''),
    'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'
  );
});

test('createProjectRecord validates required fields and sets defaults', () => {
  assert.throws(() => core.createProjectRecord({ name: '', prompt: 'test' }), /アプリ名は必須/);
  assert.throws(() => core.createProjectRecord({ name: 'App', prompt: '' }), /一言開発指示は必須/);

  const project = core.createProjectRecord({
    name: '家計簿ミニ',
    genre: 'ライフスタイル',
    prompt: 'iPhoneでレシートメモを1タップ記録したい'
  }, '2026-11-29T12:00:00.000Z');

  assert.equal(project.stage, 'planning');
  assert.equal(project.revision, 1);
  assert.equal(project.createdAt, '2026-11-29T12:00:00.000Z');
});

test('buildBackupPayload and validateBackupPayload round-trip PASS', () => {
  const project = core.createProjectRecord({
    name: 'テスト案件',
    genre: 'ツール',
    prompt: '日本語テスト用アプリ'
  }, '2026-11-29T12:00:00.000Z');

  const payload = core.buildBackupPayload({
    projects: [project],
    revisions: [{ id: 'rev_1', projectId: project.id, revision: 1, stage: 'planning', summary: '初回登録', createdAt: '2026-11-29T12:00:00.000Z' }],
    approvals: [],
    auditLogs: [{ id: 'log_1', action: 'CREATE_PROJECT', message: '作成', createdAt: '2026-11-29T12:00:00.000Z' }]
  }, '2026-11-29T12:05:00.000Z');

  const jsonText = JSON.stringify(payload, null, 2);
  const result = core.validateBackupPayload(jsonText);

  assert.equal(result.ok, true);
  assert.equal(result.counts.projects, 1);
  assert.equal(result.counts.revisions, 1);
  assert.equal(result.sha256, payload.integrity.sha256);
});

test('validateBackupPayload rejects corrupted JSON, wrong appId, count mismatch, and checksum tampering', () => {
  const broken = core.validateBackupPayload('{ broken json');
  assert.equal(broken.ok, false);
  assert.equal(broken.code, 'INVALID_JSON');

  const project = core.createProjectRecord({ name: 'A', prompt: 'B' });
  const payload = core.buildBackupPayload({ projects: [project], revisions: [], approvals: [], auditLogs: [] });

  const wrongApp = structuredClone(payload);
  wrongApp.appId = 'other-app';
  assert.equal(core.validateBackupPayload(wrongApp).code, 'WRONG_APP_ID');

  const tampered = structuredClone(payload);
  tampered.data.projects[0].name = '改ざんされた名前';
  const tamperedRes = core.validateBackupPayload(tampered);
  assert.equal(tamperedRes.ok, false);
  assert.equal(tamperedRes.code, 'CHECKSUM_MISMATCH');

  const countMismatch = structuredClone(payload);
  countMismatch.counts.projects = 99;
  assert.equal(core.validateBackupPayload(countMismatch).code, 'COUNT_MISMATCH');
});

test('evaluateApprovalGate enforces all 3 safety checks and non-empty note', () => {
  const project = core.createProjectRecord({ name: '承認テスト', prompt: '検証用' });

  const blocked = core.evaluateApprovalGate({
    freeTierConfirmed: true,
    nonDestructiveConfirmed: false,
    manualPublishConfirmed: true
  }, '確認済み', project);
  assert.equal(blocked.ok, false);
  assert.ok(blocked.missing.length >= 1);

  const noNote = core.evaluateApprovalGate({
    freeTierConfirmed: true,
    nonDestructiveConfirmed: true,
    manualPublishConfirmed: true
  }, '   ', project);
  assert.equal(noNote.ok, false);

  const passed = core.evaluateApprovalGate({
    freeTierConfirmed: true,
    nonDestructiveConfirmed: true,
    manualPublishConfirmed: true
  }, '無料枠・非破壊・手動公開を確認して承認', project);
  assert.equal(passed.ok, true);
  assert.equal(passed.snapshotHash.length, 64);
});


test('validateBackupPayload rejects missing IDs, duplicate IDs, and orphan references', () => {
  const project = core.createProjectRecord({ name: '参照テスト', prompt: '検証' });
  const base = core.buildBackupPayload({
    projects: [project],
    revisions: [{ id: 'rev_1', projectId: project.id, revision: 1, stage: 'planning', summary: '初回', createdAt: '2026-11-29T12:00:00.000Z' }],
    approvals: [],
    auditLogs: [{ id: 'log_1', action: 'CREATE', message: '作成', createdAt: '2026-11-29T12:00:00.000Z' }]
  });

  const missingId = structuredClone(base);
  missingId.data.revisions[0].id = '';
  missingId.integrity.sha256 = core.sha256Hex(core.stableStringify(missingId.data));
  assert.equal(core.validateBackupPayload(missingId).code, 'INVALID_RECORD_ID');

  const duplicateId = structuredClone(base);
  duplicateId.data.auditLogs.push({ id: 'log_1', action: 'DUPLICATE', message: '重複', createdAt: '2026-11-29T12:01:00.000Z' });
  duplicateId.counts.auditLogs = duplicateId.data.auditLogs.length;
  duplicateId.integrity.sha256 = core.sha256Hex(core.stableStringify(duplicateId.data));
  assert.equal(core.validateBackupPayload(duplicateId).code, 'INVALID_RECORD_ID');

  const orphan = structuredClone(base);
  orphan.data.revisions[0].projectId = 'missing_project';
  orphan.integrity.sha256 = core.sha256Hex(core.stableStringify(orphan.data));
  assert.equal(core.validateBackupPayload(orphan).code, 'INVALID_REVISION_RECORD');
});

test('validateBackupPayload requires declared SHA-256 algorithm', () => {
  const payload = core.buildBackupPayload({ projects: [], revisions: [], approvals: [], auditLogs: [] });
  payload.integrity.algorithm = 'SHA-1';
  assert.equal(core.validateBackupPayload(payload).code, 'UNSUPPORTED_CHECKSUM');
});

test('project approval snapshot changes when purpose or device changes', () => {
  const project = core.createProjectRecord({ name: 'Snapshot', prompt: 'original' });
  const before = core.computeProjectSnapshotHash(project);
  project.prompt = 'changed';
  assert.notEqual(core.computeProjectSnapshotHash(project), before);
});


test('empty backup is a valid restorable state', () => {
  const payload = core.buildBackupPayload({
    projects: [],
    revisions: [],
    approvals: [],
    auditLogs: []
  }, '2026-11-29T12:00:00.000Z');
  const result = core.validateBackupPayload(JSON.stringify(payload));
  assert.equal(result.ok, true);
  assert.deepEqual(result.counts, {
    projects: 0,
    revisions: 0,
    approvals: 0,
    auditLogs: 0
  });
});


test('backup canonicalizes record order for stable IndexedDB read-back', () => {
  const projects = [
    core.createProjectRecord({ name: 'Z', prompt: 'z' }),
    core.createProjectRecord({ name: 'A', prompt: 'a' })
  ];
  const first = core.buildBackupPayload({
    projects,
    revisions: [],
    approvals: [],
    auditLogs: []
  });
  const second = core.buildBackupPayload({
    projects: [...projects].reverse(),
    revisions: [],
    approvals: [],
    auditLogs: []
  });
  assert.equal(first.integrity.sha256, second.integrity.sha256);
});
