import test from 'node:test';
import assert from 'node:assert/strict';
import monitorHis from '../src/integration/webapi/methods/shared/monitor-his.mjs';

const rateChart = monitorHis.methods.find((method) => method.action === 'rate-chart');

test('开机率统计不补默认煤矿，实际煤矿由调用方或上游当前范围决定', () => {
  const input = { startDate: '2026-01-01', endDate: '2026-01-02', pointIds: '1' };
  assert.equal(rateChart.mapParams(input).unitId, '');
  assert.equal(rateChart.mapParams({ ...input, unitId: 20003 }).unitId, '20003');
  assert.equal(rateChart.mapParams({ ...input, unitId: 30004 }).unitId, '30004');
});
