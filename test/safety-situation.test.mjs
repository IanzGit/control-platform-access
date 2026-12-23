import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mineSafetyGroups } from '../src/integration/webapi/methods/disaster/safety-situation.mjs';
import { createDataRuntime } from '../src/services/data.mjs';
import { createViewChannel } from '../../query/src/integration/storage/view-channel.mjs';
import { createDataTools } from '../src/tools/definitions.mjs';

function method(action) {
  const spec = mineSafetyGroups.flatMap(group => group.methods).find(item => item.action === action);
  assert.ok(spec, `缺少动作 ${action}`);
  return spec;
}

function result(rows) {
  return { rows, source: { status: rows.length ? 'ready' : 'empty', sourceTime: null } };
}

const envelope = { asOf: '2026-12-02T10:55:08.000Z', sources: [] };

test('总体态势只统计四档区域风险，来源直接使用业务名称', async t => {
  const home = mkdtempSync(join(tmpdir(), 'coal-safety-situation-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const domains = [{ id: 'disaster', title: '灾害预警', desc: '安全态势', keywords: [] }];
  const scoreUrl = method('situation-scores').url;
  const sourceTime = '2026-11-20 09:00:00';
  const excluded = [null, undefined, '', 0, 5, -1, 2.5, '未知'];
  const levels = [1, '1', 1, 2, 2, '2', 2, 2, 2, 3, 4, ...excluded];
  const table = rows => ({ data: { total: rows.length, rows } });
  const areaTable = values => table(values.map(WLevel => ({ WLevel, ValueTime: sourceTime })));
  let areaResponse = areaTable(levels);
  const calls = [];
  const catalog = {
    describeApi: () => ({ method: 'POST' }),
    fetchData: async (url, params) => {
      calls.push({ url, params });
      if (url !== scoreUrl) return table([]);
      return params.isOnlyArea ? areaResponse : table([{ PIndexId: null, WLevel: 3, ValueTime: sourceTime }]);
    },
  };
  const runtime = createDataRuntime({ domains, methods: mineSafetyGroups, catalog, channel: createViewChannel({ home }) });
  const tool = createDataTools({ domains, answers: runtime }).find(item => item.name === 'disaster');
  const execute = async () => {
    const response = await tool.execute({ action: 'situation-overview-stats', params: {} });
    const payload = response.content[0].text;
    assert.doesNotMatch(payload, /indexLevel|isOnlyArea|modelIds|一级区域/);
    return JSON.parse(payload);
  };

  const overview = await execute();
  const scores = calls.filter(call => call.url === scoreUrl);
  assert.equal(scores.length, 2);
  assert.equal(scores[0].params.modelIds, 10);
  assert.equal(scores[1].params.indexLevel, '1');
  assert.equal(scores[1].params.isOnlyArea, true);
  assert.equal(overview.stats.mineRisk, '较高风险');
  assert.deepEqual(overview.stats.regionalRisk, { 低风险: 3, 中风险: 6, 较高风险: 1, 高风险: 1 });
  assert.equal(overview.stats.regionalRiskTotal, 11);
  assert.deepEqual(overview.sources.slice(0, 2).map(({ title, status, sourceTime }) => ({ title, status, sourceTime })), [
    { title: '全矿井安全态势等级', status: 'ready', sourceTime },
    { title: '区域风险统计', status: 'ready', sourceTime },
  ]);
  assert.ok(overview.sources.every(source => !Object.hasOwn(source, 'params') && !Object.hasOwn(source, 'rowCount')));
  assert.deepEqual(runtime.channel.read(overview.dataRef).sources, overview.sources);
  const description = runtime.describeAction('disaster', 'situation-overview-stats');
  assert.match(description.desc, /全矿井安全态势等级、区域风险统计/);

  for (const values of [excluded, []]) {
    areaResponse = areaTable(values);
    const empty = await execute();
    assert.deepEqual(empty.stats.regionalRisk, { 低风险: 0, 中风险: 0, 较高风险: 0, 高风险: 0 });
    assert.equal(empty.stats.regionalRiskTotal, 0);
    assert.equal(empty.sources[1].status, values.length ? 'ready' : 'empty');
    assert.equal(empty.truncated, false);
  }

  areaResponse = { error: 'upstream_unreachable' };
  const failed = await execute();
  assert.equal(failed.stats.regionalRisk, null);
  assert.equal(failed.stats.regionalRiskTotal, null);
  assert.equal(failed.sources[1].status, 'failed');
  assert.equal(failed.truncated, true);
  assert.deepEqual(failed.quality.reasons, ['区域风险统计：上游连接失败或超时']);
});

test('灾害预警保留区域关联、源时间与火灾目录分类，区域数不等同于目录行数', () => {
  const rows = [
    {
      EventId: 'fire-1', AddrId: 200288, addrName: '四盘区集中胶带运输巷', WLevel: 1,
      WDes: '一氧化碳突增', ATime: '2026-09-23 16:45:00', Category: 24,
      CategoryName: '皮带巷', ModelId: 12, ModelName: '胶带巷火灾评价模型',
    },
    {
      EventId: 'fire-2', AddrId: 200288, addrName: '四盘区集中胶带运输巷', WLevel: 0,
      Category: 24, CategoryName: '皮带巷',
    },
    {
      EventId: 'fire-3', AddrId: 300001, addrName: '开放采空区一', WLevel: 0,
      Category: 23, CategoryName: '开放采空区',
    },
    { EventId: 'fire-4', addrName: '类别缺失区域', WLevel: 0 },
  ];
  const out = method('situation-warning-stats').transform({
    ...envelope,
    overall: result(rows.filter(row => row.WLevel > 0)),
    warnings: [{ key: 'fire', result: result(rows) }],
  });

  assert.equal(out.stats.topics.fire.total, 4);
  assert.equal(out.stats.topics.fire.active, 1);
  assert.equal(out.stats.topics.fire.areaCount, 3);
  assert.deepEqual(out.stats.topics.fire.categories, [
    { categoryId: 24, category: '皮带巷', count: 2, areaCount: 1 },
    { categoryId: 23, category: '开放采空区', count: 1, areaCount: 1 },
    { categoryId: null, category: '未提供', count: 1, areaCount: 1 },
  ]);
  assert.deepEqual(out.stats.topics.fire.classes, {
    internal: { count: 1, areaCount: 1 },
    external: { count: 2, areaCount: 1 },
    unclassified: { count: 1, areaCount: 1 },
  });
  assert.deepEqual(out.rows, [{
    topic: '火灾', eventId: 'fire-1', areaId: 200288, area: '四盘区集中胶带运输巷',
    levelCode: 1, level: '蓝色预警（IV级）', description: '一氧化碳突增',
    categoryId: 24, category: '皮带巷', modelId: 12, model: '胶带巷火灾评价模型',
    warningTime: '2026-09-23 16:45:00',
  }]);
});

test('专题监测区分报警等级缺失与实时值缺失，水文设备分类保留合计口径', () => {
  const monitoring = [
    { key: 'water', monitor: [result([
      { PointId: 1, PDeviceId: 10, PDeviceName: '长观孔', Value: 12.3, ValueStatusName: '正常' },
      { PointId: 2, PDeviceId: 10, PDeviceName: '长观孔', Value: null, ShowText: '' },
      { PointId: 3, PDeviceId: 20, PDeviceName: '水渠', AlarmLevel: 220, Value: 0 },
      { PointId: 4, Value: 1, StatusTxt: '正常' },
    ])], history: result([]), trend: undefined },
    { key: 'gas', monitor: [result([
      { PointId: 5, Value: 0.5, ValueStatusName: '正常' },
    ])], history: result([
      { STime: '2026-11-20 08:00:00' },
      { STime: '2026-11-20 09:00:00' },
      { STime: null },
    ]), trend: result([]) },
  ];
  const out = method('situation-topic-stats').transform({
    ...envelope,
    dates: { start: '2026-11-18 00:00:00', end: '2026-12-02 18:55:08' },
    monitoring,
  });

  assert.deepEqual(out.stats.water.monitor, {
    total: 4, alarm: 1, fault: 0, alarmLevelMissing: 3, valueMissing: 1, valueStatusMissing: 1, onlineRate: 100,
  });
  assert.deepEqual(out.stats.water.devices, [
    { category: '长观孔', count: 2 },
    { category: '水渠', count: 1 },
    { category: '设备分类未提供', count: 1 },
  ]);
  assert.equal(out.stats.water.devices.reduce((sum, row) => sum + row.count, 0), out.stats.water.monitor.total);
  assert.deepEqual(out.stats.gas.history, {
    total: 3, dated: 2, unassigned: 1, outside: 0,
    nonZeroDays: [{ date: '2026-11-20', count: 2 }],
  });
  assert.equal(Object.hasOwn(out.stats.water.monitor, 'unknown'), false);
});

test('历史统计只把真实记录归入非零日期，无记录日不伪造为零或趋势', () => {
  const out = method('situation-topic-stats').transform({
    ...envelope,
    dates: { start: '2026-11-18 00:00:00', end: '2026-12-02 18:55:08' },
    monitoring: [{ key: 'roof', monitor: [result([])], history: result([]), trend: undefined }],
  });
  assert.deepEqual(out.stats.roof.history.nonZeroDays, []);
  assert.equal(out.stats.roof.history.total, 0);
  assert.equal(out.stats.roof.monitor.onlineRate, null);
  assert.equal(Object.hasOwn(out, 'historyRows'), false);
  assert.equal(Object.hasOwn(out.stats.roof, 'change'), false);
});
