import { rowsOf, project, flattenTree } from '../../../../domain/primitives.mjs';

const CAP = 500;
const rows = (data, columns) => project(rowsOf(data), columns, CAP);
const text = (value) => String(value ?? '').trim();
const number = (value) => value === null || value === undefined || value === '' ? null : Number.isFinite(Number(value)) ? Number(value) : null;
const sum = (items, key) => {
  const values = items.map((row) => number(row[key]));
  return values.length && values.every((value) => value !== null) ? values.reduce((a, b) => a + b, 0) : null;
};
const latest = (items) => {
  const map = new Map();
  for (const row of items) {
    const key = text(row.EvUnitId ?? row.EvUnitName ?? row.RangeDes ?? row.Id);
    if (!key) continue;
    const prior = map.get(key);
    if (!prior || text(row.JudgeTime) > text(prior.JudgeTime)) map.set(key, row);
  }
  return [...map.values()];
};
const seriesValue = (raw) => {
  if (typeof raw === 'string') { try { raw = JSON.parse(raw); } catch { return null; } }
  if (!Array.isArray(raw) || !raw.length) return number(raw);
  const latest = raw.filter((item) => item && typeof item === 'object').sort((a, b) => text(a.atime ?? a.time).localeCompare(text(b.atime ?? b.time))).at(-1);
  return number(latest?.value);
};
const spec = (action, url, mapParams, columns, desc, transform) => ({ action, url, desc, mapParams, transform: transform ?? ((data) => rows(data, columns)) });
const normalizedName = (value) => text(value).replace(/\s+/g, '').replace(/＃/g, '#');
const oneScopeNode = (items, label) => {
  if (!items.length) throw new Error(`未找到${label}，请确认名称`);
  if (items.length > 1) throw new Error(`${label}匹配到${items.length}个节点，请确认更完整的名称`);
  return items[0];
};
const withinFace = (parents, id, faceId) => {
  let current = id;
  for (let depth = 0; depth < 20; depth += 1) {
    const parent = parents.get(current);
    if (parent === faceId) return true;
    if (parent === undefined || parent === current) return false;
    current = parent;
  }
  return false;
};
const evaluationScope = (data, p = {}) => {
  const addressRows = flattenTree(rowsOf(data));
  const faceName = normalizedName(p.faceName), unitName = normalizedName(p.evUnitName);
  if (!faceName || !unitName) throw new Error('工作面和评价单元名称必填');
  const exactFaces = addressRows.filter((row) => normalizedName(row.Name) === faceName);
  const face = oneScopeNode(exactFaces.length ? exactFaces : addressRows.filter((row) => normalizedName(row.Name).includes(faceName)), `工作面「${text(p.faceName)}」`);
  const faceAddrId = text(face.Id);
  if (Number(p.faceAddrId) > 0 && text(p.faceAddrId) !== faceAddrId) throw new Error(`工作面名称与编号不一致：${text(p.faceName)}对应${faceAddrId}，不是${text(p.faceAddrId)}`);
  const parents = new Map(addressRows.map((row) => [text(row.Id), text(row.PId)]));
  const units = addressRows.filter((row) => {
    if (!withinFace(parents, text(row.Id), faceAddrId)) return false;
    const name = normalizedName(row.Name), local = name.startsWith(faceName) ? name.slice(faceName.length) : name;
    return local === unitName || local === unitName.replace(/评价单元$/, '') || local === unitName.replace(/评价单元$/, '') + '评价单元';
  });
  const unit = oneScopeNode(units, `评价单元「${text(p.evUnitName)}」`);
  const evUnitId = text(unit.Id);
  if (Number(p.evUnitId) > 0 && text(p.evUnitId) !== evUnitId) throw new Error(`评价单元名称与编号不一致：${text(p.evUnitName)}对应${evUnitId}，不是${text(p.evUnitId)}`);
  const localName = normalizedName(unit.Name).startsWith(faceName) ? normalizedName(unit.Name).slice(faceName.length) : normalizedName(unit.Name);
  const detail = { unitId: p.unitId, faceName: text(face.Name), faceAddrId: Number(faceAddrId), evUnitName: localName, evUnitId: Number(evUnitId), addrId: Number(evUnitId) };
  return { found: true, total: 1, returned: 1, truncated: false, detail, rows: [detail] };
};

export default { domain: 'gas', methods: [
  {
    action: 'extraction-evaluation-scope', url: '/Base/Mine_Address/QueryTree',
    desc: '按工作面和评价单元名称唯一解析真实地址编号；名称与编号不一致、无结果或多项命中时停止并要求确认。',
    mapParams: (p = {}) => ({ unitId: p.unitId, categorys: p.categorys ?? '', useSubSysIds: '', useDevClassIds: '' }),
    transform: evaluationScope,
  },
  spec('extraction-address-tree', '/Base/Mine_Address/QueryTree', (p = {}) => ({ unitId: p.unitId, categorys: p.categorys ?? '', useSubSysIds: '', useDevClassIds: '' }), ['Id', 'Name', 'PId', 'CategoryId', 'CategoryName', 'TypeId', 'TypeName', 'Children'], '查询真实地址树，用于工作面与评价单元消歧。'),
  spec('extraction-coal-seam', '/Base/Mine_CoalSeam/Query', (p = {}) => ({ unitId: p.unitId, filterTxt: text(p.keyword) }), ['Id', 'UnitId', 'Code', 'Name', 'GasContent', 'Sorptiona', 'Sorptionb', 'Ashcoeff', 'Watercoeff', 'Porosity', 'Apparentdensity', 'MiningStatusName'], '查询煤层瓦斯与吸附参数。'),
  spec('extraction-face-info', '/MasterData/FaceInfo/GetWorkingFaceInfo', (p = {}) => ({ addrId: p.addrId, conTxt: text(p.keyword), status: p.status ?? '' }), ['Id', 'UnitId', 'AddrId', 'Name', 'CoalCode', 'Distribution', 'Sectional', 'AbsoluteGas', 'RelativeGas', 'MiningStatusName'], '查询工作面配风、断面和瓦斯参数。'),
  spec('extraction-evaluation-criteria', '/Base/GasExtract_EvCriteria/Query', (p = {}) => ({ unitIds: p.unitId }), ['Id', 'UnitId', 'Name', 'Code', 'IsDefault', 'CreateTime', 'ModifyTime'], '查询抽采评价标准。'),
  spec('extraction-criteria-detail', '/Base/GasExtract_EvCriteriaDetail/Query', (p = {}) => ({ unitIds: p.unitId, evcId: p.evcId }), ['Id', 'UnitId', 'EvcId', 'Name', 'IndexName', 'JudgeName', 'CriteriaName', 'Code', 'JudgeMaxValue', 'JudgeMinValue', 'Unit', 'Remark'], '查询评价标准的真实阈值明细。'),
  spec('extraction-evaluation-areas', '/Base/GasExtract_EvArea/Query', (p = {}) => ({ unitIds: p.unitId, addrIds: p.addrId ?? '', evCIds: p.evcId ?? '', addrTypeIds: p.addrTypeId ?? '', filterTxt: text(p.keyword) }), ['Id', 'UnitId', 'AddrId', 'EvCId', 'Name', 'Code', 'Area', 'EvUnitId', 'IsDelete'], '查询评价区域定义。'),
  spec('extraction-evaluation-units', '/Base/GasExtract_EvUnit/Query', (p = {}) => ({ unitIds: p.unitId, addrIds: p.addrId ?? '', evUnitIds: p.evUnitId ?? '', isConDelete: false }), ['Id', 'UnitId', 'AddrId', 'EvAreaId', 'Name', 'Code', 'Area', 'IsDelete'], '查询评价单元台账。'),
  spec('extraction-unit-live-record', '/Base/GasExtract_EvUnit/QueryEvUnitRealRecord', (p = {}) => ({ unitId: p.unitId, addrId: p.addrId, evUnitId: p.evUnitId, likeStr: '' }), ['Id', 'UnitId', 'AddrId', 'EvUnitId', 'Name', 'Code', 'EvResultName', 'JudgeTime', 'Coalreserves', 'ExtractAmount', 'RemainGas', 'DetachGas'], '查询评价单元实时台账。'),
  { action: 'extraction-evaluation-history', url: '/Base/GasExtract_EvHisResult/Query', desc: '查询评价历史并按评价单元保留最新记录及汇总；上游缺页时保留原始总数并标记不完整。', mapParams: (p = {}) => ({ unitIds: p.unitId, addrIds: p.addrId ?? '', evUnitIds: p.evUnitId ?? '', evTypes: '', evResults: '', likeStr: '' }), transform: (data) => {
    const raw = rowsOf(data), items = latest(raw), upstreamTotal = number(data?.total ?? data?.Total) ?? raw.length;
    const pageCount = number(data?.pageCount ?? data?.PageCount) ?? 1, incomplete = upstreamTotal > raw.length || pageCount > 1;
    const gasTotal = sum(items, 'GasTotalAmount'), extracted = sum(items, 'ExtractAmount');
    const projected = items.map((row) => ({ Id: row.Id, UnitId: row.UnitId, AddrId: row.AddrId, AddrName: row.AddrName, EvUnitId: row.EvUnitId, EvUnitName: row.EvUnitName, EvUnitAddrName: row.EvUnitAddrName, RangeDes: row.RangeDes, JudgeTime: row.JudgeTime, Coalreserves: row.Coalreserves, GasTotalAmount: row.GasTotalAmount, ExtractAmount: row.ExtractAmount, RemainGas: seriesValue(row.RemainGas), DetachGas: seriesValue(row.DetachGas), GasPressure: row.GasPressure, WindSpeed: row.WindSpeed, GasReturnFlow: row.GasReturnFlow, PreExtractRate: row.PreExtractRate, EvResult: row.EvResult, EvResultName: row.EvResultName, UnstardReason: row.UnstardReason, EvType: row.EvType, EvTypeName: row.EvTypeName }));
    const stats = { evaluatedUnits: items.length, exactQualified: items.filter((r) => text(r.EvResultName) === '达标').length, preQualified: items.filter((r) => text(r.EvResultName) === '预达标').length, unqualified: items.filter((r) => ['未达标', '不达标'].includes(text(r.EvResultName))).length, coalReserves: sum(items, 'Coalreserves'), gasTotal, extractAmount: extracted, preExtractRate: gasTotal > 0 && extracted !== null ? extracted / gasTotal * 100 : null };
    return { total: upstreamTotal, returned: items.length, returnedBeforeLatest: raw.length, truncated: incomplete, rows: projected, stats,
      ...(incomplete ? { notes: [`上游报告共${upstreamTotal}条，本次仅取得${raw.length}条；去重后${items.length}个评价单元，计数与比例只覆盖已返回部分，不能视为已取全。`] } : {}) };
  } },
  spec('extraction-evaluation-result', '/Base/GasExtract_EvResult/Query', (p = {}) => ({ unitIds: p.unitId, addrIds: p.addrId ?? '', evUnitIds: p.evUnitId ?? '', evTypes: '', evResults: '', likeStr: '' }), ['Id', 'UnitId', 'AddrId', 'EvUnitId', 'EvAreaId', 'JudgeTime', 'Coalreserves', 'GasAmount', 'ExtractAmount', 'PreExtractRate', 'RemainGas', 'DetachGas', 'EvResult', 'EvResultName', 'EvType', 'EvTypeName'], '查询当前评价结果。'),
  spec('extraction-area-summary', '/Base/GasExtract_EvResult/QueryEvAreaSummary', (p = {}) => ({ unitIds: p.unitId, addrIds: p.addrId ?? '' }), ['Id', 'UnitId', 'AddrId', 'EvAreaId', 'Coalreserves', 'GasAmount', 'ExtractAmount', 'PreExtractRate', 'RemainGas', 'DetachGas', 'EvResultName'], '查询评价区域汇总。'),
  spec('extraction-base-conditions', '/Base/GasExtract_BaseConJudge/QueryByUnit', (p = {}) => ({ unitId: p.unitId }), ['Id', 'UnitId', 'AddrId', 'EvUnitId', 'EvUnitName', 'ConditionName', 'JudgeResult', 'JudgeResultName', 'HasDocList', 'Remark', 'JudgeTime'], '查询抽采基础条件评判记录。'),
  spec('extraction-drill-design', '/Base/GasExtract_DrillDesInfo/Query', (p = {}) => ({ unitIds: p.unitId, evUnitIds: p.evUnitId ?? '', evAreaIds: p.evAreaId ?? '', fieldIds: '', ids: '', typeFlags: '', pStatusFlags: '' }), ['Id', 'UnitId', 'AddrId', 'EvUnitId', 'EvUnitName', 'EvAreaId', 'DrillCode', 'Name', 'DesignLength', 'DesignAngle', 'DrillTypeName', 'PStatusName', 'CreateTime'], '查询设计钻孔。'),
  spec('extraction-drill-process', '/Base/GasExtract_DrillProcessRecord/Query', (p = {}) => ({ unitIds: p.unitId, addrIds: p.addrId ?? '', evUnitIds: p.evUnitId ?? '', drillFieldIds: '', drillIds: '', recordFlags: '', exTypeIds: '', bTime: p.beginTime ?? '', eTime: p.endTime ?? '', objType: p.objType }), ['Id', 'UnitId', 'AddrId', 'AddrName', 'EvUnitId', 'EvUnitName', 'EvUnitAddrName', 'DrillFieldId', 'DrillId', 'DrillCode', 'DrillNo', 'RecordFlag', 'PDate', 'RecordTime', 'BTime', 'ETime', 'ExTypeName', 'ObjType', 'ClassFlag', 'Content'], '查询钻孔施工与接抽记录。'),
  spec('extraction-fault-diagnosis', '/Base/GasExtract_FaultDiagRecord/Query', (p = {}) => ({ unitIds: p.unitId, relaTypeFlag: p.relaTypeFlag ?? '', objectId: p.objectId ?? '', aType: p.aType ?? '', result: p.result ?? '', bTime: p.beginTime ?? '', eTime: p.endTime ?? '' }), ['Id', 'UnitId', 'ObjectId', 'ObjectName', 'Code', 'AType', 'ATypeName', 'aTypeName', 'BTime', 'ETime', 'Result', 'FaultReason', 'FaultTypeName', 'Remark'], '查询故障诊断证据。'),
  spec('extraction-measured-gas', '/Base/GasExtract_MeasureGasRecord/Query', (p = {}) => ({ unitIds: p.unitId, addrIds: p.addrId, beginTime: p.beginTime ?? '2000-01-01 00:00:00', endTime: p.endTime ?? '2099-12-31 00:00:00', drillCode: text(p.drillCode), address: text(p.address) }), ['Id', 'UnitId', 'AddrId', 'EvUnitId', 'EvUnitName', 'EvAreaId', 'DrillCode', 'DrillNo', 'RemainGas', 'DetachGas', 'DesorbableGas', 'GasPressure', 'RemainPressure', 'Pressure', 'MeasureTime', 'MeasureValue', 'MeasureName', 'Unit', 'Remark'], '查询现场实测瓦斯参数。'),
  spec('extraction-monitor', '/Base/GasExtract_Monitor/Query', (p = {}) => ({ unitIds: p.unitId, addrIds: p.addrId, evUnitIds: p.evUnitId ?? '', beginTimeStr: p.beginTime, endTimeStr: p.endTime, typeId: p.typeId }), ['Id', 'UnitId', 'AddrId', 'EvUnitId', 'BeginTime', 'EndTime', 'ExtractAmount', 'GasAmount', 'RemainGas', 'Flow', 'MeasureValue', 'TypeId'], '查询评价单元抽采计量。'),
  spec('extraction-drainage-statistics', '/Base/GasExtract_HisStaRecord/Query', (p = {}) => ({ unitIds: p.unitId, addrIds: p.addrId ?? '', bTime: p.beginTime, eTime: p.endTime, staPeriod: p.staPeriod, staByLine: p.staByLine, autoFill: p.autoFill, lineIds: text(p.lineIds) }), ['Id', 'UnitId', 'AddrId', 'LineId', 'StaPeriod', 'BTime', 'ETime', 'ExtractAmount', 'Flow', 'GasAmount', 'RemainGas'], '查询时段抽采统计。'),
  {
    action: 'extraction-unit-flow', url: '/OM/LObject/QueryLinkPointData_Tree', desc: '按评价单元关联业务对象并读取标况瞬时纯流量，不使用固定流量回退。',
    mapParams: (p = {}) => ({ unitId: p.unitId, subSysId: p.subSysId ?? 1015, evUnitId: text(p.evUnitId), faceName: text(p.faceName), evUnitName: text(p.evUnitName) }),
    fetch: async (fetchData, p) => {
      const objectResult = await fetchData('/OM/LObject/ObjectList', { unitId: p.unitId, subSysId: p.subSysId, classIds: '' });
      if (objectResult.error) return objectResult;
      const objects = rowsOf(objectResult.data), target = text(p.faceName + p.evUnitName).replace(/[＃\s]/g, (value) => value === '＃' ? '#' : '');
      const fullTarget = target.endsWith('评价单元') ? target : target + '评价单元';
      const object = p.evUnitId
        ? objects.find((row) => text(row.ObjectId) === text(p.evUnitId))
        : objects.find((row) => {
          const name = text(row.AddrName).replace(/[＃\s]/g, (value) => value === '＃' ? '#' : '');
          return name === target || name === fullTarget;
        });
      if (!object) return { data: { total: 0, returned: 0, truncated: false, rows: [], reason: '未找到与评价单元对应的业务对象，无法取得实时抽采流量' } };
      const pointResult = await fetchData('/OM/LObject/QueryLinkPointData_Tree', { unitId: p.unitId, objectId: object.Id });
      if (pointResult.error) return pointResult;
      return { data: { object, points: rowsOf(pointResult.data) } };
    },
    transform: (data) => {
      if (Array.isArray(data.rows)) return data;
      const items = data.points.filter((row) => text(row.Name ?? row.PointName) === '标况瞬时纯流量').map((row) => ({
        Name: row.Name ?? row.PointName, Unit: row.Unit, Value: row.Value, LUTime: row.LUTime, BindId: row.BindId, BindName: row.BindName,
        BusinessObjectId: data.object.Id, BusinessObjectName: data.object.Name, EvaluationUnitId: data.object.ObjectId,
      }));
      return { total: items.length, returned: items.length, truncated: false, rows: items };
    },
  },
] };
