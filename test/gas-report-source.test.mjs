import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createDataRuntime, dataDescription } from '../src/services/data.mjs';
import { createViewChannel } from '../../query/src/integration/storage/view-channel.mjs';
import { createAnswerRuntime } from '../../query/src/services/answers/runtime.mjs';
import { loadQuerySkills, prepareAnswerHome } from '../../query/src/integration/skills.mjs';
import extraction from '../src/integration/webapi/methods/gas/extraction.mjs';
import prediction from '../src/integration/webapi/methods/gas/prediction.mjs';
import point from '../src/integration/webapi/methods/shared/point.mjs';
import { gasServiceEnvironment } from '../src/integration/config/gas.mjs';
process.env.QUERY_DOMAINS_FILE = fileURLToPath(new URL('../../query/answers/domains.yaml', import.meta.url));

// 编排与回答规则已拆到 query 插件根，home 由 prepareAnswerHome 生成，不直读对方私有目录。
const queryRoot = fileURLToPath(new URL('../../query/', import.meta.url));
const answerRoot = await mkdtemp(join(tmpdir(), 'gas-report-answer-home-'));
const generatedHome = await prepareAnswerHome(answerRoot, queryRoot, await loadQuerySkills(queryRoot, queryRoot));
after(async () => { await generatedHome.dispose(); await rm(answerRoot, { recursive: true, force: true }); });

test('评判场景接收真实 GET 施工来源', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'gas-report-source-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const data = createDataRuntime({ channel: createViewChannel({ home }) });
  const previousFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = previousFetch; });
  globalThis.fetch = async (url) => {
    const path = String(url);
    const rows = path.includes('Mine_Address/QueryTree') ? [
      { Id: 5, PId: 1, Name: '81205工作面' }, { Id: 72, PId: 5, Name: '81205工作面1#评价单元' },
    ] : path.includes('GasExtract_EvHisResult') ? [{ EvUnitId: 72, EvUnitName: '1#', JudgeTime: '2026-11-16' }]
      : path.includes('GasExtract_DrillProcessRecord') ? [{ RecordFlag: 5, AddrId: 5, EvUnitName: '1#', PDate: '2024-10-24 00:00:00' }] : [];
    return Response.json({ IsSuccess: true, Data: { rows, total: rows.length } });
  };
  const desc = dataDescription();
  const answer = createAnswerRuntime({ home: generatedHome.path,
    domains: desc.domains, methods: [], registry: data.registry, catalog: data.catalog, channel: data.channel,
    data,
  });
  const scene = answer.describe('extraction-evaluation-report');
  assert.equal(scene.version, 4); assert.equal(scene.dataNeeds.process.method, 'GET');
  const out = await answer.execute({ operation: 'run', id: scene.id, version: scene.version });
  assert.equal(out.error, undefined, JSON.stringify(out));
  const full = data.channel.read(out.dataRef);
  assert.equal(full.title, '81205工作面1#评价单元抽采达标评判报告');
  assert.equal(full.datasets.history.data.source.params.evUnitIds, 72);
  assert.equal(full.datasets.process.status, 'ready');
});

test('评价单元按名称解析编号，编号冲突和多项命中必须确认', () => {
  const method = extraction.methods.find((item) => item.action === 'extraction-evaluation-scope');
  const rows = [
    { Id: 5, PId: 1, Name: '81205工作面' }, { Id: 72, PId: 5, Name: '81205工作面1#评价单元' },
    { Id: 6, PId: 1, Name: '110205工作面' }, { Id: 99, PId: 6, Name: '2#评价单元' },
  ];
  const resolved = method.transform({ rows }, { unitId: 10002, faceName: '110205工作面', evUnitName: '2#' });
  assert.equal(resolved.detail.evUnitId, 99);
  assert.equal(resolved.detail.faceAddrId, 6);
  assert.throws(() => method.transform({ rows }, { faceName: '110205工作面', evUnitName: '2#', evUnitId: 72 }), /名称与编号不一致/);
  assert.throws(() => method.transform({ rows: [...rows, { Id: 100, PId: 6, Name: '2#评价单元' }] }, { faceName: '110205工作面', evUnitName: '2#' }), /匹配到2个节点/);
});

test('评价历史缺页保留上游总数，去重计数和比例不得冒充完整', () => {
  const method = extraction.methods.find((item) => item.action === 'extraction-evaluation-history');
  const out = method.transform({ total: 100, pageCount: 2, rows: [{ EvUnitId: 72, EvResultName: '达标', GasTotalAmount: 10, ExtractAmount: 5 }] });
  assert.equal(out.total, 100);
  assert.equal(out.returned, 1);
  assert.equal(out.returnedBeforeLatest, 1);
  assert.equal(out.truncated, true);
  assert.equal(out.stats.evaluatedUnits, 1);
  assert.match(out.notes[0], /不能视为已取全/);
});

test('瓦斯部署配置显式转换为子进程环境变量', () => {
  assert.deepEqual(gasServiceEnvironment({
    gasExternalQueryUrl: 'http://qa.example.test/stream',
    gasPredictionServiceUrl: 'http://prediction.example.test',
    predictionServiceUrl: 'http://generic-prediction.example.test',
  }), {
    GAS_EXTERNAL_QUERY_URL: 'http://qa.example.test/stream',
    GAS_PREDICTION_SERVICE_URL: 'http://prediction.example.test',
    PREDICTION_SERVICE_URL: 'http://generic-prediction.example.test',
  });
  assert.deepEqual(gasServiceEnvironment({}), {});
});

test('瓦斯外部反演沿用旧路由前缀、smart_router、空参数和 SSE 协议', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'gas-external-source-')), previousFetch = globalThis.fetch, previousUrl = process.env.GAS_EXTERNAL_QUERY_URL;
  t.after(async () => { globalThis.fetch = previousFetch; if (previousUrl === undefined) delete process.env.GAS_EXTERNAL_QUERY_URL; else process.env.GAS_EXTERNAL_QUERY_URL = previousUrl; await rm(home, { recursive: true, force: true }); });
  process.env.GAS_EXTERNAL_QUERY_URL = gasServiceEnvironment({ gasExternalQueryUrl: 'http://gas.example.test/api/application/prompt/stream' }).GAS_EXTERNAL_QUERY_URL;
  const calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), init, body: JSON.parse(init.body) });
    return new Response('event:message\n\ndata:{"eventType":"INTENT_PROCESSING_PROGRESS","outputType":"LLM_STREAM","data":{"text":"部分"}}\n\nevent:message\n\ndata:{"eventType":"COMPLETE","data":{"finalResult":"最终结果"}}\n\n', { status: 200 });
  };
  const data = createDataRuntime({ channel: createViewChannel({ home }) });
  const result = await data.queryDomain('gas', 'external-query', { question: '计算81205工作面可解吸瓦斯含量' });
  assert.equal(result.rows[0].answer, '最终结果');
  assert.deepEqual(calls[0].body, { prompt: '瓦斯分院：计算81205工作面可解吸瓦斯含量', appId: 'smart_router', parameters: {} });
  assert.equal(calls[0].init.headers.accept, 'text/event-stream');
  await data.queryDomain('gas', 'external-query', { question: '瓦斯分院：计算81205工作面可解吸瓦斯含量' });
  assert.equal(calls[1].body.prompt, '瓦斯分院：计算81205工作面可解吸瓦斯含量');
  const desc = dataDescription(), answer = createAnswerRuntime({ home: generatedHome.path,
    domains: desc.domains, methods: [], registry: data.registry, catalog: data.catalog, channel: data.channel, data,
  });
  const scene = answer.describe('gas-desorbable-inversion'), out = await answer.execute({ operation: 'run', id: scene.id, version: scene.version, inputs: { question: '计算81205工作面可解吸瓦斯含量' } });
  assert.equal(out.error, undefined, JSON.stringify(out));
  const full = data.channel.read(out.dataRef);
  assert.equal(full.datasets.external.status, 'ready');
  assert.equal(full.datasets.external.data.rows[0].answer, '最终结果');
  assert.equal(calls[2].body.prompt, '瓦斯分院：计算81205工作面可解吸瓦斯含量');
  delete process.env.GAS_EXTERNAL_QUERY_URL;
  await data.queryDomain('gas', 'external-query', { question: '计算81205工作面可解吸瓦斯含量' });
  assert.equal(calls[3].url, 'http://82.157.111.245:8000/api/application/prompt/stream');
});

test('相关性先按时间对齐再按位置错开，并复用周期统计参数转换', () => {
  const method = prediction.methods.find((item) => item.action === 'methane-correlation');
  const params = method.mapParams({ unitId: 10002, pointIds: '1,2', startDate: '2026-11-14 00:00:00', endDate: '2026-11-16 00:00:00', cycle: 5, valueTypeId: 10101 });
  assert.equal(params.bTime, '2026-11-14 00:00:00');
  assert.equal(params.eTime, '2026-11-16 00:00:00');
  assert.equal(params.mTypeId, '10101');
  assert.equal(params.startDate, undefined);
  const left = [], right = [];
  for (let index = 0; index < 30; index += 1) {
    const time = `2026-11-18 00:${String(index).padStart(2, '0')}:00`;
    left.push({ PointId: 1, StaTime: time, AvgValue: Math.sin(index / 3) });
    right.push({ PointId: 2, StaTime: time, AvgValue: index >= 3 ? Math.sin((index - 3) / 3) : 99 });
  }
  const out = method.transform({ rows: [...left, ...right] });
  assert.equal(out.rows[0].bestLagSamples, 3);
  assert.ok(Math.abs(out.rows[0].bestCrossCorrelation - 1) < 1e-9);
  const emission = prediction.methods.find((item) => item.action === 'gas-emission');
  assert.equal(emission.mapParams({ pointIds: '1,2', startDate: '2026-11-13', endDate: '2026-11-14', cycle: 5 }).bTime, '2026-11-13 00:00:00');
});

test('涌出量缺省进风断面回退回风断面并回显实际口径', () => {
  const method = prediction.methods.find((item) => item.action === 'gas-emission');
  const rows = [
    { PointId: 1, StaTime: '2026-11-18 00:00:00', AvgValue: 0.5 },
    { PointId: 2, StaTime: '2026-11-18 00:00:00', AvgValue: 2 },
  ];
  const out = method.transform({ rows }, { returnPointId: 1, windPointId: 2, areaReturn: 10, areaIntake: 0 });
  assert.equal(out.stats.areaReturn, 10);
  assert.equal(out.stats.areaIntake, 10);
  assert.equal(out.total, 1);
  assert.equal(out.rows[0].rawRate, 6);
  assert.throws(() => method.transform({ rows }, { returnPointId: 1, windPointId: 2, areaReturn: 10, areaIntake: -1 }), /断面积必须大于0/);
});

test('完整测点范围动作不按50行截断并输出全部pointIds，上游缺页仍不完整', () => {
  const method = point.methods.find((item) => item.action === 'point-def-scope');
  const rows = Array.from({ length: 55 }, (_, index) => ({ PointId: index + 1, Code: `P${index + 1}`, Name: '甲烷点', ValueTypeName: '甲烷' }));
  const out = method.transform({ total: 55, rows }, {});
  assert.equal(out.total, 55);
  assert.equal(out.returned, 55);
  assert.equal(out.truncated, false);
  assert.equal(out.pointIds.split(',').length, 55);
  assert.deepEqual(out.byType, [{ name: '甲烷', count: 55 }]);
  assert.equal(method.transform({ total: 100, rows }, {}).truncated, true);
});

test('冷层未指定 action 时 GetStaRecord 保留原单测点周期统计', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'gas-sta-default-')), previousFetch = globalThis.fetch;
  t.after(async () => { globalThis.fetch = previousFetch; await rm(home, { recursive: true, force: true }); });
  globalThis.fetch = async () => Response.json({ IsSuccess: true, Data: { total: 1, rows: [{ PointId: 1, StaTime: '2026-11-18 00:00:00', AvgValue: 0.2, MaxValue: 0.3 }] } });
  const data = createDataRuntime({ channel: createViewChannel({ home }) });
  const out = await data.queryApi('/Monitor/MHis/GetStaRecord', { unitId: 10002, subSysId: '', pointIds: '1', mTypeId: '', bTime: '2026-11-18 00:00:00', eTime: '2026-11-19 00:00:00', cycle: 5, addrId: '', devClassId: '', propId: '', statusIds: '', thanLevel: '' });
  assert.equal(out.stats.cycleMinutes, 5);
  assert.equal(out.rows[0].leftPointId, undefined);
});

test('预测先剔除空值和无效状态，有效样本不足时不调用预测服务', async () => {
  const method = prediction.methods.find((item) => item.action === 'sensor-prediction');
  const previousFetch = globalThis.fetch;
  let called = false;
  globalThis.fetch = async () => { called = true; return Response.json({ predictions: [] }); };
  try {
    const rows = Array.from({ length: 61 }, (_, index) => ({ ValueTime: `2026-11-18 00:${String(index).padStart(2, '0')}:00`, Value: index % 2 ? null : 0.2, ValueStatusId: 200, ValueValid: 0 }));
    await assert.rejects(method.fetch(async () => ({ data: { rows } }), { unitId: 10002, pointIds: '1', beginTime: '2026-11-01', endTime: '2026-11-19' }), /有效数据不足：当前0个/);
    assert.equal(called, false);
  } finally { globalThis.fetch = previousFetch; }
});

test('测点预测固定场景使用旧版默认服务并通过测点与历史来源校验', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'gas-prediction-source-')), previousFetch = globalThis.fetch;
  const previousGas = process.env.GAS_PREDICTION_SERVICE_URL, previousGeneric = process.env.PREDICTION_SERVICE_URL;
  delete process.env.GAS_PREDICTION_SERVICE_URL; delete process.env.PREDICTION_SERVICE_URL;
  t.after(async () => {
    globalThis.fetch = previousFetch;
    if (previousGas === undefined) delete process.env.GAS_PREDICTION_SERVICE_URL; else process.env.GAS_PREDICTION_SERVICE_URL = previousGas;
    if (previousGeneric === undefined) delete process.env.PREDICTION_SERVICE_URL; else process.env.PREDICTION_SERVICE_URL = previousGeneric;
    await rm(home, { recursive: true, force: true });
  });
  const calls = [];
  globalThis.fetch = async (url, init) => {
    const target = String(url); calls.push(target);
    if (target.includes('/timeseries/api/predict_direct')) {
      return Response.json({ predictions: [{ time: '2026-11-15 00:00:00', prediction: 0.2, lower_bound: 0.1, upper_bound: 0.3 }] });
    }
    if (target.includes('/Monitor/MPoint/GetPointInfo')) return Response.json({ IsSuccess: true, Data: { total: 1, rows: [{ PointId: 33620431, Code: '027A09', ValueTypeName: '甲烷' }] } });
    if (target.includes('/Base/Dev_HisRecord/QueryChartData')) {
      const rows = Array.from({ length: 61 }, (_, index) => ({ ValueTime: `2026-11-14 23:${String(index).padStart(2, '0')}:00`, Value: 0.1 }));
      return Response.json({ IsSuccess: true, Data: { total: rows.length, rows } });
    }
    throw new Error(`unexpected url: ${target}`);
  };
  const data = createDataRuntime({ channel: createViewChannel({ home }) }), desc = dataDescription();
  const direct = await data.queryDomain('gas', 'point-def-detail', { point: '027A09', unitId: 10002 });
  assert.equal(direct.found, true, JSON.stringify(direct));
  const answer = createAnswerRuntime({ home: generatedHome.path,
    domains: desc.domains, methods: [], registry: data.registry, catalog: data.catalog, channel: data.channel, data,
  });
  const scene = answer.describe('gas-sensor-prediction');
  assert.equal(scene.version, 4);
  assert.equal(scene.layout[0].view, 'gas-prediction-report');
  const out = await answer.execute({ operation: 'run', id: scene.id, version: scene.version, inputs: { pointCode: '027A09' } });
  assert.equal(out.error, undefined, JSON.stringify(out));
  const full = data.channel.read(out.dataRef);
  assert.equal(full.datasets.point.status, 'ready'); assert.equal(full.datasets.prediction.status, 'ready');
  assert.equal(full.datasets.prediction.data.rows[0].prediction, 0.2);
  assert.equal(full.datasets.prediction.data.history.length, 60);
  assert.equal(full.datasets.prediction.data.stats.max, 0.2);
  assert.equal(full.datasets.prediction.data.stats.thresholds.alarm, 0.8);
  assert.ok(calls.includes('http://123.184.7.235:7000/timeseries/api/predict_direct'));
  process.env.GAS_PREDICTION_SERVICE_URL = gasServiceEnvironment({ gasPredictionServiceUrl: 'http://configured-prediction.example.test' }).GAS_PREDICTION_SERVICE_URL;
  await data.queryDomain('gas', 'sensor-prediction', { unitId: 10002, pointIds: '33620431', beginTime: '2026-11-14', endTime: '2026-11-15' });
  assert.equal(calls.at(-1), 'http://configured-prediction.example.test/timeseries/api/predict_direct');
});

test('测点定义按实际返回的编号、点号和中文名验证来源', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'gas-point-identity-')), previousFetch = globalThis.fetch;
  t.after(async () => { globalThis.fetch = previousFetch; await rm(home, { recursive: true, force: true }); });
  globalThis.fetch = async (url) => String(url).includes('/Monitor/MPoint/GetPointInfo')
    ? Response.json({ IsSuccess: true, Data: { total: 1, rows: [{ PointId: 33620431, Code: '027A09', Name: '110205综采工作面回风隅角甲烷' }] } })
    : Response.json({ IsSuccess: true, Data: { total: 0, rows: [] } });
  const data = createDataRuntime({ channel: createViewChannel({ home }) });
  for (const pointCode of ['33620431', '027A09', '110205综采工作面回风隅角甲烷']) {
    const out = await data.queryDomain('gas', 'point-def-detail', { point: pointCode, unitId: 10002, subSysId: 1001, valueTypeId: 10101 });
    assert.equal(out.error, undefined, JSON.stringify(out));
    assert.equal(out.detail?.PointId, 33620431);
  }
});

test('固定场景与迁移 Skill 均保留真实点集和自然日边界', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'gas-phase-one-')), previousFetch = globalThis.fetch;
  t.after(async () => { globalThis.fetch = previousFetch; await rm(home, { recursive: true, force: true }); });
  globalThis.fetch = async (url, init) => {
    const target = String(url), body = String(init?.body ?? '');
    let rows = [];
    if (target.includes('/Monitor/MPoint/GetPointInfo')) {
      rows = body.includes('mValueTypeId=10101') ? [
        { PointId: 1, Code: 'A', Name: '110205工作面甲烷A', ValueTypeName: '甲烷' },
        { PointId: 2, Code: 'B', Name: '110205工作面甲烷B', ValueTypeName: '甲烷' },
      ] : [{ PointId: 33620431, Code: '027A09', Name: '110205综采工作面回风隅角甲烷', ValueTypeName: '甲烷' }];
    }
    return Response.json({ IsSuccess: true, Data: { total: rows.length, rows } });
  };
  const data = createDataRuntime({ channel: createViewChannel({ home }) }), desc = dataDescription();
  const answer = createAnswerRuntime({ home: generatedHome.path, domains: desc.domains, methods: [], registry: data.registry, catalog: data.catalog, channel: data.channel, data });
  const scene = answer.describe('gas-nearby-personnel');
  const fixed = await answer.execute({ operation: 'run', id: scene.id, version: 2, inputs: { pointCode: '027A09' } });
  assert.equal(fixed.error, undefined, JSON.stringify(fixed));
  for (const id of [
    'gas-workface-recent-monitoring', 'gas-daily-report',
    'gas-sensor-type-recent-monitoring', 'gas-sensor-recent-monitoring',
  ]) assert.equal(answer.describe(id).mode, 'fixed');

  const points = await data.queryDomain('gas', 'point-def-scope', { unitId: 10002, subSysId: 1001, valueTypeId: 10101, keyword: '110205' });
  assert.equal(points.total, 2);
  const history = await data.queryDomain('gas', 'analog-sta', { unitId: 10002, subSysId: 1001, valueTypeId: 10101, pointIds: points.pointIds, startDate: '2026-11-14', endDate: '2026-11-16', cycle: 60 });
  const alarms = await data.queryDomain('gas', 'alarm-detail', { unitId: 10002, subSysId: 1001, valueTypeId: 10101, pointId: points.pointIds, startDate: '2026-11-14', endDate: '2026-11-16' });
  assert.equal(history.source.params.pointIds, '1,2');
  assert.equal(alarms.source.params.pointId, '1,2');

  const dailyHistory = await data.queryDomain('gas', 'analog-sta', { unitId: 10002, subSysId: 1001, valueTypeId: 10101, pointIds: points.pointIds, startDate: '2026-11-15', endDate: '2026-11-15', cycle: 5 });
  const dailyAlarms = await data.queryDomain('gas', 'alarm-detail', { unitId: 10002, subSysId: 1001, valueTypeId: 10101, pointId: points.pointIds, startDate: '2026-11-15', endDate: '2026-11-15' });
  const feedback = await data.queryDomain('gas', 'list-feedback-exception', { startDate: '2026-11-15', endDate: '2026-11-15' });
  for (const result of [history, alarms, dailyHistory, dailyAlarms, feedback]) assert.equal(result.error, undefined, JSON.stringify(result));
  for (const result of [dailyHistory, dailyAlarms, feedback]) {
    assert.equal(result.source.params.bTime, '2026-11-15 00:00:00');
    assert.equal(result.source.params.eTime, '2026-11-16 00:00:00');
  }

  const detail = await data.queryDomain('gas', 'point-def-detail', { point: '027A09', unitId: 10002 });
  assert.equal(detail.found, true);
  const sensorHistory = await data.queryDomain('gas', 'analog-sta', { unitId: 10002, pointIds: detail.detail.PointId, startDate: '2026-11-14', endDate: '2026-11-16', cycle: 60 });
  assert.equal(sensorHistory.error, undefined, JSON.stringify(sensorHistory));
});

test('工作面风险筛查分别计数、合并趋势波动并选择真实主异常点', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'gas-risk-screen-')), previousFetch = globalThis.fetch;
  t.after(async () => { globalThis.fetch = previousFetch; await rm(home, { recursive: true, force: true }); });
  globalThis.fetch = async (url) => {
    const target = String(url);
    const rows = target.includes('GetPointTrendWarningData') ? [
      { PointCode: 'A', PointName: '110205工作面报警点', StatusId: 210, Value: 1.2, ADesc: '同时波动' },
      { PointCode: 'F', PointName: '110205工作面波动点', StatusId: 210, Value: 0.5, ADesc: '趋势异常' },
      { PointCode: 'X', PointName: '其他工作面', StatusId: 210 },
    ] : [
      { Code: 'A', Name: '110205工作面报警点', AlarmLevel: 220, Value: 1.1, Unit: '%' },
      { Code: 'B', Name: '110205工作面预警点', AlarmLevel: 210, Value: 0.8, Unit: '%' },
      { Code: 'N', Name: '110205工作面正常点', AlarmLevel: 201, Value: 0.1, Unit: '%' },
      { Code: 'X', Name: '其他工作面报警点', AlarmLevel: 220 },
    ];
    return Response.json({ IsSuccess: true, Data: { rows, total: rows.length } });
  };
  const data = createDataRuntime({ channel: createViewChannel({ home }) });
  const description = data.describeAction('gas', 'workface-risk-screen');
  assert.match(description.params.faceName, /110205工作面/);
  const result = await data.queryDomain('gas', 'workface-risk-screen', { unitId: 10002, faceName: '110205工作面' });
  assert.equal(result.error, undefined, JSON.stringify(result));
  assert.deepEqual(result.stats.statusCounts, { alarm: 1, warning: 1, fluctuation: 2, disconnected: 0 });
  assert.equal(result.stats.abnormalCount, 3); assert.equal(result.primary.pointCode, 'A');
  assert.equal(result.abnormal.find((row) => row.pointCode === 'A').isFluctuation, true);
  const days = (Date.parse(result.stats.historyEnd.replace(' ', 'T')) - Date.parse(result.stats.historyStart.replace(' ', 'T'))) / 86400000;
  assert.equal(days, 30);
});
