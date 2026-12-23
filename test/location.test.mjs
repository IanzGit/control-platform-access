import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import location, { LOCATION_API_URLS, LOCATION_REVIEWED_READ_URLS } from '../src/integration/webapi/methods/location/index.mjs';
import { METHOD_LIBRARY } from '../src/integration/webapi/methods/index.mjs';
import { createCatalog } from '../src/integration/webapi/client.mjs';
import { createDataRuntime, dataDescription } from '../src/services/data.mjs';
import { createToolGate } from '../src/integration/manifest.mjs';

const spec = (action) => location.methods.find((m) => m.action === action);
const { domains } = dataDescription(fileURLToPath(new URL('../../query/answers/domains.yaml', import.meta.url)));
const catalogFor = () => createCatalog({ allowUrls: LOCATION_API_URLS, reviewedReadUrls: LOCATION_REVIEWED_READ_URLS, methods: METHOD_LIBRARY });
const expectedActions = [
  'list-underground-staff', 'list-realtime-area-staff', 'list-staff-near-point',
  'list-realtime-area-staff-counts', 'list-realtime-point-staff-counts',
  'list-realtime-department-staff-counts', 'list-realtime-duty-staff-counts',
  'list-realtime-job-staff-counts', 'list-realtime-underground-duration-counts',
  'list-location-area-definitions', 'list-location-area-point-mappings',
  'list-area-staff-count-history', 'list-staff-history-track',
  'list-overcapacity-area-staff', 'list-staff-exception-records', 'list-overcapacity-areas',
  'list-attendance-records', 'get-monthly-attendance-detail', 'list-daily-attendance-stats',
  'list-monthly-attendance-stats', 'get-attendance-visit-count', 'list-daily-attendance-counts',
  'list-attendance-duration-ranking', 'list-daily-attendance-duration-stats',
  'list-mine-staff-ledger-stats', 'list-department-staff-ledger-counts', 'list-job-staff-ledger-counts',
  'list-staff-duty-dictionary', 'list-staff-department-definitions', 'list-staff-duty-type-definitions',
];

test('定位30项独立动作、参数声明、目录 URL 和 host 授权定位保持一致', () => {
  assert.deepEqual(location.methods.map((m) => m.action), expectedActions);
  const raw = JSON.parse(readFileSync(new URL('../assets/api-catalog.json', import.meta.url), 'utf8'));
  const catalog = catalogFor();
  const gate = createToolGate(METHOD_LIBRARY);
  const sample = {
    unitId: 1, keyword: '测试', staffId: 2, areaId: 3, pointId: 4, addrId: 5, subSysId: 6,
    departId: 7, dutyId: 8, jobId: 9, isReal: false, isConNear: false, isAllTimes: false, isOnly: false,
    beginTime: '2026-05-01', endTime: '2026-05-02', beginDate: '2026-05-01', endDate: '2026-05-02',
    bDate: '2026-05-01', eDate: '2026-05-02', staDate: '2026-05-01',
  };
  for (const m of location.methods) {
    const api = raw.find((a) => a.url === m.url);
    assert.ok(api, m.action);
    assert.deepEqual(Object.keys(m.params).sort(), Object.keys(m.input).sort(), m.action);
    const mapped = m.mapParams(sample);
    for (const key of Object.keys(mapped)) assert.ok(api.params.some((p) => p.name === key), m.action + '/' + key);
    for (const p of api.params.filter((p) => p.required && !p.def)) assert.notEqual(mapped[p.name], undefined, m.action + '/' + p.name);
    assert.equal(gate.urlFor('location', { action: m.action }), m.url);
    assert.ok(catalog.describeApi(m.url).processed_actions.includes(m.action));
  }
  assert.equal(gate.urlFor('location', { action: 'staff-current-list' }), undefined);
  const duration = spec('list-realtime-underground-duration-counts');
  assert.equal(duration.mapParams({ unitId: 1 }).relaUnitId, 0);
  assert.equal(duration.mapParams({}).relaUnitId, undefined);
  assert.deepEqual(catalog.describeApi('/StaffOrient/Real/StaAreaRealStaffCount').processed_actions,
    ['list-realtime-area-staff-counts', 'pump-area-real-staff-count']);
});

test('30项动作不再返回展示或质量加码，四个报表代码与月考勤专用结构保留', () => {
  const reportCodes = new Map([
    ['list-underground-staff', 'StaffOrient_Real_FindStaffRealData'],
    ['list-realtime-area-staff', 'StaffOrient_Real_FindstaffAreaRealData'],
    ['list-staff-history-track', 'StaffOrient_His_FindStaffTrack'],
    ['list-attendance-records', 'StaffOrient_Check_FindOneStaffCheckDetail'],
  ]);
  const qualityFields = ['recordCount', 'distinctCount', 'identityFields', 'missingIdentityRecords', 'complete', 'dataAvailability', 'missingMetricGroups'];
  for (const method of location.methods) {
    const input = method.action === 'get-attendance-visit-count' ? 0
      : method.action === 'get-monthly-attendance-detail' ? [{ rows: [] }, { rows: [] }, { rows: [] }] : [];
    const out = method.transform(input, {}, { missingSourceTable: true });
    assert.equal(out.columns, undefined, method.action);
    assert.equal(out.displayNote, undefined, method.action);
    assert.equal(out.upstreamTotal, undefined, method.action);
    assert.equal(out.reportCode, reportCodes.get(method.action), method.action);
    for (const key of qualityFields) assert.equal(out.stats?.[key], undefined, `${method.action}/${key}`);
    if (method.action === 'get-monthly-attendance-detail') {
      assert.equal(out.view, 'location-attendance-tables');
      assert.equal(out.title, '月考勤明细与汇总');
      assert.equal(out.stats.attendanceRecordCount, 0);
      for (const table of out.tables) {
        assert.deepEqual(Object.keys(table).sort(), ['id', 'returned', 'rows', 'title', 'total', 'truncated'].sort());
      }
    } else {
      assert.equal(out.view, undefined, method.action);
      assert.equal(out.title, undefined, method.action);
    }
  }
});

test('真实人员身份键、区域组合字段和业务分组保留，缺字段只按不命中处理', () => {
  const current = spec('list-underground-staff');
  const area = spec('list-realtime-area-staff');
  const person = { UnitId: 1, StaffId: 9, Id: 88, PName: '测试甲', DutyJobName: '采煤工·班组长', LUTime: '2020-01-01 09:00:00' };
  const rows = [person, { ...person, UnitId: 2 }, { UnitId: 1, Id: 9, PName: '另一条缺少人员身份的记录' }];
  const out = current.transform(rows, { staffId: 9 });
  assert.deepEqual(out.rows, rows.slice(0, 2));
  assert.equal(out.stats.staffCount, 2);
  assert.equal(out.truncated, false);
  assert.equal(out.stats.dataFreshness.status, 'stale');
  const withoutIdentity = current.transform(rows);
  assert.equal(withoutIdentity.stats.staffCount, 2);
  assert.equal(withoutIdentity.stats.missingIdentityRecords, undefined);
  assert.equal(withoutIdentity.stats.complete, undefined);
  const related = area.transform([
    { ...person, AreaId: 1, AreaName: '甲工作面', JobTitleName: '职称', InFlag: true },
    { ...person, AreaId: 2, AreaName: '乙工作面', JobTitleName: '职称', InFlag: false },
  ], { dutyName: '班组长', jobName: '采煤工', isConNear: true });
  assert.equal(related.total, 2);
  assert.equal(related.stats.relationCount, 2);
  assert.equal(related.stats.staffCount, 1);
  assert.deepEqual(related.stats.byAreaEntered, { '甲工作面（1）': 1 });
  assert.deepEqual(related.stats.byAreaNearby, { '乙工作面（2）': 1 });
  assert.equal(related.stats.unknownAreaRelationRecords, undefined);
  assert.equal(related.rows[0].JobTitleName, '职称');
  const unknownFlags = area.transform(['true', 'false', 1, 0, null].map((InFlag) => ({ ...person, AreaId: 1, InFlag })));
  assert.equal(unknownFlags.stats.unknownAreaRelationRecords, undefined);
  assert.equal(unknownFlags.stats.complete, undefined);
  assert.deepEqual(unknownFlags.stats.byAreaEntered, {});
  assert.deepEqual(unknownFlags.stats.byAreaNearby, {});
  const unknown = area.transform([{ UnitId: 1, StaffId: 9, AreaId: 2 }], { dutyName: '班组长' });
  assert.equal(unknown.total, 0);
  assert.equal(unknown.truncated, false);
  assert.doesNotMatch(unknown.note ?? '', /缺少本地筛选所需字段/);
  const rejected = area.transform([{ UnitId: 1, StaffId: 9, AreaId: 2 }], { keyword: '测试甲', staffId: 10 });
  assert.equal(rejected.truncated, false);
  assert.equal(rejected.total, 0);
  const nearby = spec('list-staff-near-point').transform([{ ...person, Distance: 12 }]);
  assert.equal(nearby.stats.staffCount, 1);
  assert.equal(nearby.stats.missingIdentityRecords, undefined);
});

test('简版表提取、占位行、本地筛选和上游截断分别处理', () => {
  const method = spec('list-location-area-definitions');
  const row = { UnitId: 1, Id: 2, AName: '区域甲' };
  const complete = method.transform({ total: 1, rows: [row] }, { keyword: '区域乙' });
  assert.equal(complete.total, 0);
  assert.equal(complete.returned, 0);
  assert.equal(complete.upstreamTotal, undefined);
  assert.equal(complete.truncated, false);
  const unavailable = method.transform([{ UnitId: 1, Id: 2 }], { keyword: '区域甲' });
  assert.equal(unavailable.total, 0);
  assert.equal(unavailable.truncated, false);
  assert.equal(unavailable.note, undefined);
  assert.equal(method.transform([]).stats.areaCount, 0);
  assert.equal(method.transform([]).stats.complete, undefined);
  const placeholder = { Sys_RowIndex_Number: 1, Id: null };
  const keptPlaceholder = method.transform({ total: 1, rows: [placeholder] });
  assert.equal(keptPlaceholder.total, 1);
  assert.equal(keptPlaceholder.returned, 1);
  assert.deepEqual(keptPlaceholder.rows, [placeholder]);
  const malformed = [null, false, {}, { rows: 'invalid' }, { rows: [{ rows: [] }] }, { total: 'invalid', rows: [] }, [row, 5]];
  const expectedRows = [0, 0, 0, 0, 1, 0, 1];
  malformed.forEach((input, index) => {
    const out = method.transform(input);
    assert.equal(out.total, expectedRows[index], JSON.stringify(input));
    assert.equal(out.truncated, false, JSON.stringify(input));
    assert.equal(out.stats.complete, undefined);
    assert.equal(out.note, undefined);
  });
  assert.equal(method.transform({ total: 20, rows: [row] }).truncated, true);
  const nested = method.transform({ total: 1, rows: { Rows: [row], Total: 20 } });
  assert.equal(nested.truncated, true);
  assert.equal(nested.upstreamTotal, undefined);
  assert.deepEqual(nested.rows, []);
  assert.equal(method.transform({ rows: [row], pageCount: 2 }).truncated, true);
  for (const legacy of [
    { total: 1, rows: [row], truncated: true },
    { Total: 1, Rows: [row], PageCount: 2 },
    { rows: { Rows: [row], Total: 1, PageCount: 2 } },
    { pageCount: 1, rows: { Rows: [row], Total: 1, PageCount: 2 } },
    { rows: { Rows: [row], Total: 1, truncated: true } },
  ]) {
    const out = method.transform(legacy);
    assert.equal(out.truncated, false, JSON.stringify(legacy));
    assert.equal(out.stats.complete, undefined);
  }
  const missing = method.transform([], {}, { missingSourceTable: true });
  assert.equal(missing.truncated, false);
  assert.equal(missing.stats.dataAvailability, undefined);
});

const attendanceRows = [
  { UnitId: 1, StaffId: 9, PName: '测试甲', DepartID: 2, DepartName: '采煤队', ClassName: '夜班', TableName: 'Orient_StaffCheckDetail202605',
    BelongDate: '2026-05-01', BeginTime: '2026-05-01 22:00:00', EndTime: '2026-05-02 06:00:00', StopLong: 28800, WorkTime: 0, ExtraColumn: '原样保留' },
  { UnitId: 1, StaffId: 9, PName: '测试甲', DepartID: 2, DepartName: '采煤队', ClassName: '日班', TableName: 'Orient_StaffCheckDetail202605',
    BelongDate: '2026-05-01', BeginTime: '2026-05-01 08:00:00', EndTime: '', StopLong: -1, WorkTime: 0 },
  { UnitId: 1, StaffId: 10, PName: '测试乙', DepartID: 3, DepartName: '运输队', ClassName: '日班',
    BelongDate: '2026-05-02', BeginTime: '2026-05-02 08:00:00', EndTime: '2026-05-02 09:00:00', StopLong: 3600, WorkTime: 0 },
];

test('考勤明细本地关键词、时长、未闭合记录、统计口径及分月来源', () => {
  const m = spec('list-attendance-records');
  const out = m.transform({ total: 3, rows: attendanceRows }, { keyword: '测试甲' });
  assert.equal(out.reportCode, 'StaffOrient_Check_FindOneStaffCheckDetail');
  assert.equal(out.total, 2);
  assert.equal(out.returned, 2);
  assert.equal(out.upstreamTotal, undefined);
  assert.equal(out.truncated, false);
  assert.equal(out.stats.staffCount, 1);
  assert.equal(out.stats.openShifts, 1);
  assert.deepEqual(out.stats.inWellMinutes, { count: 1, min: 480, max: 480, avg: 480, sum: 480 });
  assert.equal(out.stats.dataFreshness.latestBelongDate, '2026-05-01');
  assert.equal(out.stats.dataFreshness.sourceLatestBelongDate, '2026-05-02');
  assert.deepEqual(out.stats.dataFreshness.tables, ['Orient_StaffCheckDetail202605']);
  assert.equal(out.rows[0].ExtraColumn, '原样保留');
  assert.equal(out.rows[0].StopLong, 28800);
  assert.equal(out.columns, undefined);
  const invalid = m.transform([{ ...attendanceRows[0], StopLong: 20 }]);
  assert.equal(invalid.stats.invalidDurationRecords, undefined);
  assert.equal(invalid.stats.inWellMinutes, null);
  assert.equal(invalid.stats.complete, undefined);
  const missingDate = m.transform([{ ...attendanceRows[0], BelongDate: null }]);
  assert.equal(missingDate.stats.missingBelongDateRecords, undefined);
  assert.equal(missingDate.stats.complete, undefined);
  assert.deepEqual(missingDate.stats.byDay, []);
  assert.doesNotMatch(missingDate.note ?? '', /未参与按日统计/);
  const grouped = m.transform(Array.from({ length: 21 }, (_, i) => ({ ...attendanceRows[0], DepartName: '部门' + i, StaffId: i + 1 })));
  assert.equal(grouped.stats.summaryTruncated, true);
  assert.equal(grouped.stats.complete, undefined);
  assert.equal(grouped.stats.byDepart.length, 20);
  assert.equal(grouped.rows.length, 21);
  // Date.parse 会将非法日期与 24:00 自动进位；加工时不得据此生成闭合工时。
  for (const [BeginTime, EndTime] of [
    ['2026-02-30 08:00:00', '2026-03-02 09:00:00'],
    ['2026-05-01T24:00:00', '2026-05-02 01:00:00'],
  ]) {
    const malformedTime = m.transform([{ ...attendanceRows[0], BeginTime, EndTime, StopLong: 3600 }]);
    assert.equal(malformedTime.stats.invalidDurationRecords, undefined);
    assert.equal(malformedTime.stats.inWellMinutes, null);
  }
  assert.equal(m.transform({ total: 12000, rows: attendanceRows }).truncated, true);
  const unavailable = m.transform([], {}, { missingSourceTable: true });
  assert.equal(unavailable.stats.dataAvailability, undefined);
  assert.equal(unavailable.truncated, false);
  assert.equal(m.transform([], { keyword: '无匹配' }).truncated, false);
  assert.equal(spec('get-attendance-visit-count').transform(0).stats.attendanceVisits, 0);
  const missing = spec('get-attendance-visit-count').transform(0, {}, { missingSourceTable: true });
  assert.equal(missing.stats.attendanceVisits, 0);
  assert.equal(missing.stats.dataAvailability, undefined);
  assert.equal(missing.truncated, false);
});

test('冷热层考勤及异常参数契约：真实请求映射、左闭右开和合法零值', async (t) => {
  const catalog = catalogFor();
  const runtime = createDataRuntime({ domains, catalog, methods: METHOD_LIBRARY });
  const originalFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = originalFetch; });
  const calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), params: Object.fromEntries(new URLSearchParams(init?.body ?? '')) });
    // 上游若回传超出筛选区间的记录，冷热层都用实际秒数复核。
    const outside = { ...attendanceRows[0], EndTime: '2026-05-02 07:00:00', StopLong: 32400 };
    return Response.json({ IsSuccess: true, Data: { rows: [attendanceRows[0], outside], total: 2 } });
  };
  const action = 'list-attendance-records';
  const url = spec(action).url;
  const common = { unitId: 1, beginTime: '2026-05-01', endTime: '2026-05-02', isBeginTime: false };
  const hot = await runtime.queryDomain('location', action, { ...common, minWorkLong: 0, maxWorkLong: 500, keyword: '测试甲' });
  assert.equal(hot.error, undefined);
  assert.equal(hot.view, 'report-table');
  assert.equal(hot.stats.inWellMinutes.avg, 480);
  assert.equal(hot.upstreamTotal, undefined);
  assert.equal(hot.total, 1);
  assert.equal(hot.truncated, false);
  assert.equal(hot.source.fieldUnits.StopLong, '秒');
  assert.equal(calls[0].params.minWorkLong, '0');
  assert.equal(calls[0].params.maxWorkLong, '30000');
  assert.equal(calls[0].params.isBeginTime, 'false');
  assert.equal(calls[0].params.filterTxt, '');
  assert.equal(calls[0].params.className, '');
  assert.equal(calls[0].params.keyword, undefined);
  const cold = await runtime.queryApi(url, { ...common, isBeginTime: 'false', className: '', filterTxt: '测试甲', minWorkLong: '0', maxWorkLong: '30000' });
  assert.equal(cold.error, undefined);
  assert.equal(cold.action, action);
  assert.deepEqual(cold.rows, hot.rows);
  assert.equal(cold.stats.inWellMinutes.avg, 480);
  assert.equal(calls[1].params.maxWorkLong, '30000');
  assert.equal(calls[1].params.isBeginTime, 'false');

  const badInputs = [
    { ...common, unitId: undefined }, { ...common, beginTime: '2026-13-01' },
    { ...common, endTime: '2026-05-01 23:59:00' }, { ...common, staffId: 9, departId: 2 },
    { ...common, minWorkLong: 10, maxWorkLong: 5 }, { ...common, beginTime: '2026-05-01T24:00:00' },
    { ...common, beginTime: '2026-05-01T12:30:00+99:99' },
    ...[false, '', '0x10', '1e2', null, 2147483648].map((minWorkLong) => ({ ...common, minWorkLong })),
  ];
  for (const p of badInputs) assert.equal((await runtime.queryDomain('location', action, p)).error, 'invalid_action_params');
  assert.equal((await runtime.queryApi(url, { beginTime: common.beginTime, endTime: common.endTime, className: '', filterTxt: '' })).error, 'invalid_action_params');
  for (const beginTime of ['2026-02-30', '2026-05-01T24:00:00', '2026-05-01T12:30:00+99:99']) {
    assert.equal((await runtime.queryApi(url, { ...common, beginTime, className: '', filterTxt: '' })).error, 'invalid_action_params');
  }
  const exceptionUrl = spec('list-staff-exception-records').url;
  assert.equal((await runtime.queryApi(exceptionUrl, { unitId: 1, isReal: 'false' })).error, 'invalid_action_params');
  assert.equal((await runtime.queryApi(exceptionUrl, { unitId: 1, isReal: 'true', beginTime: common.beginTime })).error, 'invalid_action_params');
  assert.equal(calls.length, 2);

  const timed = await runtime.queryDomain('location', action, { ...common, isBeginTime: true, beginTime: '2026-05-01 08:00:00', endTime: '2026-05-01 09:00:00' });
  assert.equal(timed.error, undefined);
  const err = await runtime.queryDomain('location', 'get-attendance-visit-count', { unitId: 1, unitIds: '2', bDate: '2026-05-01', eDate: '2026-05-02' });
  assert.equal(err.error, 'invalid_action_params');
  const scopeUrl = spec('get-attendance-visit-count').url;
  for (const scope of [{ unitId: 1, unitIds: '' }, { unitIds: '2147483648' }, { unitIds: '' }]) {
    assert.equal((await runtime.queryApi(scopeUrl, { ...scope, bDate: '2026-05-01', eDate: '2026-05-02' })).error, 'invalid_action_params');
  }
  assert.equal(calls.length, 3);
});

test('冷层按目录参数类型解析，业务动作只处理布尔值及 Int32', async (t) => {
  const catalog = catalogFor();
  const originalFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = originalFetch; });
  const calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), params: Object.fromEntries(new URLSearchParams(init?.body ?? new URL(url).search)) });
    return Response.json({ IsSuccess: true, Data: [] });
  };
  const history = spec('list-staff-history-track').url;
  const track = { staffId: '9', beginTime: '2026-05-01', onlyPiv: 'False' };
  assert.match((await catalog.callApi(history, track)).data.note, /全部轨迹节点/);
  assert.match((await catalog.callApi(history, { ...track, onlyPiv: true })).data.note, /关键轨迹节点/);
  assert.equal(calls[0].params.onlyPiv, 'False');
  assert.equal(calls[0].params.staffId, '9');
  for (const onlyPiv of ['', 0, 1, 'yes']) {
    assert.equal((await catalog.callApi(history, { ...track, onlyPiv })).error, 'invalid_action_params');
  }
  for (const staffId of ['', true, '1e2', '0x10', '2147483648', 1.5]) {
    assert.equal((await catalog.callApi(history, { ...track, staffId })).error, 'invalid_action_params');
  }
  const daily = spec('list-daily-attendance-stats').url;
  assert.match((await catalog.callApi(daily, { unitId: 1, departId: 0, staDate: '2026-05-01', onlyShowHave: false, isOnly: 'false' })).data.note, /按多次/);
  const monthly = spec('list-monthly-attendance-stats').url;
  assert.match((await catalog.callApi(monthly, { unitId: 1, beginDate: '2026-05-01', endDate: '2026-05-02', isContionHighLevel: false, isAllTimes: 'true', isAllDepart: false })).data.note, /按出勤人次/);
  const exception = spec('list-staff-exception-records').url;
  const result = await catalog.callApi(exception, { unitId: 1, isReal: 'false', beginTime: '2026-05-01', endTime: '2026-05-02', exTypes: '', exLevel: -1, isOnlyNoPro: 'false', filterTxt: '' });
  assert.equal(result.data.title, undefined);
  assert.equal(result.data.view, undefined);
  assert.equal(calls.length, 5);
});

test('月考勤三表、布尔统计口径及分组统计边界', () => {
  const monthly = spec('get-monthly-attendance-detail');
  const out = monthly.transform([{ rows: attendanceRows }, { rows: [{ daycount: 2 }] }, { rows: [{ AvgWorkTime: 10 }] }]);
  assert.equal(out.total, 3);
  assert.equal(out.tables[1].rows[0].daycount, 2);
  assert.equal(out.tables[2].rows[0].AvgWorkTime, 10);
  assert.equal(out.truncated, false);
  assert.equal(monthly.transform([{ rows: [] }, { rows: [] }]).truncated, true);
  assert.equal(monthly.transform([{ rows: [] }, { rows: null }, { rows: [] }]).truncated, false);
  const missing = monthly.transform([{ rows: [] }, { rows: [] }, { rows: [] }], {}, { missingSourceTable: true });
  assert.equal(missing.stats.dataAvailability, undefined);
  assert.equal(missing.truncated, false);
  for (const table of out.tables) {
    assert.equal(table.view, undefined);
    assert.equal(table.columns, undefined);
    assert.equal(table.displayNote, undefined);
    assert.equal(table.stats, undefined);
    assert.equal(table.upstreamTotal, undefined);
  }
  assert.match(spec('list-daily-attendance-stats').transform([], { isOnly: false }).note, /按多次/);
  assert.match(spec('list-monthly-attendance-stats').transform([], { isAllTimes: false }).note, /提供方人数/);
  assert.equal(spec('list-realtime-area-staff-counts').transform([
    { UnitId: 1, Id: 2, AName: '区域甲', StaffNum: 2 }, { UnitId: 1, Id: 3, AName: '区域乙', StaffNum: 0 },
  ]).stats.maxProvidedValue, 2);
});
