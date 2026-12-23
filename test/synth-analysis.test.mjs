import test from 'node:test';
import assert from 'node:assert/strict';
import synthAnalysis from '../src/integration/webapi/methods/shared/synth-analysis.mjs';

const runRate = synthAnalysis.methods.find((method) => method.action === 'run-rate-24h');

test('最近24小时开机率只映射合法的煤矿和子系统数字 ID', () => {
  assert.deepEqual(runRate.mapParams({ unitId: ' 10002 ', subSysId: 1009, ignored: 1 }), {
    unitId: '10002',
    subSysId: '1009',
  });
  assert.deepEqual(runRate.mapParams({ unitId: '-1', subSysId: 'abc' }), {});
});

test('最近24小时开机率保留原始行并计算设备与开机率统计', () => {
  const rows = [
    {
      SubSysId: 1009, SubSysName: '排水', DeviceId: 1, DeviceName: '1号泵',
      RunLen: '800', RunNum: 2, StopLen: 200, StopNum: 1, RunRate: 80,
    },
    {
      SubSysId: 1009, SubSysName: '排水', DeviceId: 2, DeviceName: '2号泵',
      RunLen: 100, RunNum: 1, StopLen: 0, StopNum: 0, RunRate: 100,
    },
  ];
  const result = runRate.transform({ total: 3, rows });
  assert.equal(result.total, 2);
  assert.equal(result.upstreamTotal, 3);
  assert.equal(result.returned, 2);
  assert.equal(result.truncated, true);
  assert.equal(result.reportCode, 'EquipMonitor_EquipHis_FindQueryLast24hourRunReport');
  assert.deepEqual(result.rows, rows);
  assert.notEqual(result.rows[0], rows[0]);
  assert.deepEqual(result.stats, {
    deviceCount: 2,
    subSystemCount: 1,
    validRateCount: 2,
    avgRunRate: 90,
    minRunRate: 80,
    maxRunRate: 100,
    totalRunLen: 900,
    totalStopLen: 200,
    overallRunRate: 81.82,
  });
  assert.match(result.notes[0], /上游共 3 行，本次实回 2 行/);
});

test('最近24小时开机率空结果不虚构零开机率或零时长', () => {
  const result = runRate.transform({ total: 0, rows: [] });
  assert.equal(result.total, 0);
  assert.equal(result.truncated, false);
  assert.equal(result.stats, null);
  assert.deepEqual(result.rows, []);
  assert.match(result.notes[0], /不能据此推断设备未运行或开机率为 0/);
});

test('最近24小时开机率忽略无效数值且总时长为零时不计算加权值', () => {
  const result = runRate.transform([
    { SubSysId: 1009, DeviceId: 1, RunRate: null, RunLen: null, StopLen: null },
    { SubSysId: 1009, DeviceId: 2, RunRate: 100, RunLen: 0, StopLen: 0 },
  ]);
  assert.equal(result.stats.validRateCount, 1);
  assert.equal(result.stats.avgRunRate, 100);
  assert.equal(result.stats.totalRunLen, 0);
  assert.equal(result.stats.totalStopLen, 0);
  assert.equal(result.stats.overallRunRate, null);
});
