import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createViewChannel } from '../../query/src/integration/storage/view-channel.mjs';
import { createDataRuntime } from '../src/services/data.mjs';
import { waterHazardGroup } from '../src/integration/webapi/methods/geology/water-hazard.mjs';

const definitions = {
  1009: [
    { PointId: 34146243, SubSysId: 1009, Name: '主水平中央水泵房总流量', Code: 'CenterBF_GlobalTotalFlow', Unit: 'm3/h', AddrId: 100903 },
    { PointId: 34145829, SubSysId: 1009, Name: '主水平中央水泵房水仓液位', Code: 'CenterBF_SumpWaterLevel', Unit: 'm', AddrId: 100903 },
  ],
  1025: [
    { PointId: 35210449, SubSysId: 1025, Name: 'ZL1水位', Code: '10002102500105MN050200000001WaterLevel', Unit: 'm', AddrId: 200001 },
  ],
};

test('水文周期报告保留完整空集和单项未配置状态，详细来源仅留在快照', async t => {
  const home = mkdtempSync(join(tmpdir(), 'water-period-review-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  t.mock.method(Date, 'now', () => Date.parse('2026-12-04T02:35:39.639Z'));
  const calls = [];
  const catalog = {
    describeApi: () => ({ method: 'GET' }),
    fetchData: async (url, params, action) => {
      calls.push({ url, params, action });
      if (url === '/Monitor/MPoint/GetPointInfo') {
        const rows = definitions[params.subSysId] ?? [];
        return { data: { total: rows.length, pageCount: 1, rows } };
      }
      assert.ok([
        '/Monitor/MHis/GetPointHisExRecord', '/Synth/Disaster/GetDWarnHisWarnRecordV1',
        '/Base/Dev_HisRecord/QueryChartData', '/Base/Dev_HisStaRecord/QueryChartData',
      ].includes(url), url);
      return { data: { total: 0, pageCount: 1, rows: [] } };
    },
  };
  const channel = createViewChannel({ home });
  const runtime = createDataRuntime({
    domains: [{ id: 'geology', title: '地测防治水' }],
    methods: [waterHazardGroup], catalog, channel,
  });

  const result = await runtime.queryDomain('geology', 'water-period-review', {
    report_type: 'monthly', report_date: '2026-08-31',
  });

  // 全矿总涌水量未绑定只令对应指标缺项，不能抹掉其他来源已经确认的零记录。
  assert.ok(result.source, JSON.stringify(result));
  assert.equal(result.source.complete, false);
  assert.equal(result.returned, 0);
  assert.equal(result.stats.alarms.count, 0);
  assert.equal(result.stats.faults.count, 0);
  assert.equal(result.stats.warnings.count, 0);
  assert.deepEqual(result.quality.issues, { 全矿总涌水量: '未配置可信测点绑定' });
  assert.deepEqual(result.quality.checks.slice(0, 3).map(row => ({
    status: row.status, count: row.count, integrity: row.integrity,
  })), [
    { status: '成功', count: 0, integrity: '完整' },
    { status: '成功', count: 0, integrity: '完整' },
    { status: '成功', count: 0, integrity: '完整' },
  ]);
  assert.equal(result.quality.checks.find(row => row.subject === '全矿总涌水量').status, '未配置');
  assert.equal(result.summaryTruncated, undefined);
  assert.equal(result.sources, undefined);
  assert.equal(result.tables, undefined);

  const snapshot = channel.read(result.dataRef);
  assert.equal(snapshot.sources.length, 11);
  assert.equal(snapshot.tables.length, 6);
  assert.deepEqual(snapshot.stats, result.stats);
  assert.ok(snapshot.sources.every(source => source.complete));
  assert.equal(calls.length, 11);
});
