import assert from 'node:assert/strict';
import test from 'node:test';
import {
  conclusionStatus, deviceDisplayStatus, hasBadcase, hasUncertainty, reportStatusLabel
} from '../apps/extension/conclusion.mjs';

test('a triggered badcase always displays as failed even when checks are also uncertain', () => {
  const findings = {
    status: '存疑',
    checks: [
      { status: '命中 Badcase', rule: { id: 'T1' } },
      { status: '存疑', rule: { id: 'T2' } }
    ],
    problems: []
  };
  assert.equal(hasBadcase(findings), true);
  assert.equal(hasUncertainty(findings), true);
  assert.equal(conclusionStatus(findings), '不通过');
  assert.equal(conclusionStatus(findings, { modelPending: true }), '不通过');
  for (const status of ['未判定', '存疑', '评测中', '通过']) {
    assert.equal(deviceDisplayStatus(status, findings), '不通过');
  }
  assert.equal(reportStatusLabel('命中 Badcase', findings), '不通过');
  assert.equal(reportStatusLabel('存疑', findings), '不通过');
});

test('a problem hit also takes priority over an inconsistent summary status', () => {
  const findings = {
    status: '存疑',
    checks: [],
    problems: [{ hits: [{ status: '命中 Badcase' }] }]
  };
  assert.equal(hasBadcase(findings), true);
  assert.equal(conclusionStatus(findings), '不通过');
  assert.equal(deviceDisplayStatus('未判定', findings), '不通过');
});

test('uncertainty is displayed only when no badcase has been triggered', () => {
  const uncertain = {
    status: '存疑',
    checks: [{ status: '未命中' }, { status: '存疑' }],
    problems: []
  };
  assert.equal(hasBadcase(uncertain), false);
  assert.equal(hasUncertainty(uncertain), true);
  assert.equal(conclusionStatus(uncertain), '存疑');
  assert.equal(conclusionStatus(uncertain, { modelPending: true }), '评测中');
  assert.equal(deviceDisplayStatus('未判定', uncertain), '存疑');
  assert.equal(deviceDisplayStatus('评测中', uncertain), '评测中');
  assert.equal(deviceDisplayStatus('通过', uncertain), '存疑');

  const unlocated = { status: '未定位商品', checks: [], problems: [] };
  assert.equal(hasUncertainty(unlocated), true);
  assert.equal(conclusionStatus(unlocated), '存疑');
});

test('completed conclusions keep their existing display mapping', () => {
  assert.equal(conclusionStatus({ status: '未命中', checks: [{ status: '未命中' }] }), '通过');
  assert.equal(conclusionStatus({ status: '未执行', checks: [{ status: '未执行' }] }), '未执行');
  assert.equal(conclusionStatus({ status: '无适用检查项', checks: [] }), '范围外');
  assert.equal(conclusionStatus({ status: '未定位商品', checks: [] }), '存疑');
  assert.equal(deviceDisplayStatus('通过', { status: '未命中', checks: [] }), '通过');
  assert.equal(deviceDisplayStatus('未判定', { status: '未命中', checks: [] }), '通过');
  assert.equal(reportStatusLabel('未命中', { status: '未命中', checks: [] }), '未命中');
  assert.equal(deviceDisplayStatus('未判定', { status: '待核对', checks: [] }), '存疑');
});
