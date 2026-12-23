// ============================================================================
// 二次处理方法库 · 全矿火灾总体安全态势
// ----------------------------------------------------------------------------
// 综合动作在 fetch 中声明只读来源，在 transform 中加工预警和监测事实。
// ============================================================================
import { z } from 'zod';
import alarm from '../shared/alarm.mjs';
import realtime from '../shared/mreal.mjs';
import monitoringHistory from '../shared/monitor-his.mjs';
import disasterWarning, { warningStatus } from './disaster-warning.mjs';
import { completeTable, fireCategory, period } from './safety-situation.mjs';
const FIRE_DISASTER_FLAG = 2;
const MAX_FOCUS_AREAS = 4;

export default [
  {
    action: 'fire-mine-warning-stats',
    desc: '查询全矿火灾总体态势的区域预警，统计内因、外因和未分类的等级分布及去重区域。',
    url: '/internal/fire/mine-warning-stats',
    input: { unitId: z.union([z.number().int().positive().safe(), z.string().regex(/^[1-9]\d*$/)]).optional() },
    params: { unitId: '煤矿 ID，可选，省略沿用上游当前矿井' },
    returns: {
      stats: '预警记录数、去重区域数、记录等级分布 levels、按地址最高等级去重的 areasByLevel、源时间与重点区域 focusAreaIds；来源不可用时为 null',
      rows: '每类火灾每个地址的代表预警，优先级为等级最高、同级最新；未提供地址的记录单列',
    },
    async fetch(fetchData, { unitId }) {
      const warnings = await fetchSource(fetchData, warningStatus, '全矿火灾区域预警状态', {
        unitId, disasterFlag: FIRE_DISASTER_FLAG, warnRiskFlag: 0, wTypeId: 1,
      }, ['WBTime', 'WarnTime', 'ATime', 'LUTime', 'LUTIme']);
      return { data: { warnings, scope: { unitId: unitId ?? null }, sources: [warnings.source] } };
    },
    transform(data) {
      const levelLabels = ['未预警', '蓝色预警（IV级）', '黄色预警（III级）', '橙色预警（II级）', '红色预警（I级）'];
      const classLabels = { internal: '内因', external: '外因', unclassified: '未分类' };
      const kinds = Object.keys(classLabels);

      function warningRow(row) {
        const levelCode = number(row.WLevel);
        const named = levelFromName(row.WLevelName);
        const rank = named >= 0 ? named : levelCode;
        const level = levelLabels[rank] ?? text(row.WLevelName) ?? '未知';
        return {
          areaId: id(row.AddrId), area: row.addrName ?? row.AddrName ?? row.ReName ?? row.Name ?? null,
          level, levelCode, rank: levelLabels[rank] ? rank : null,
          eventId: id(row.EventId), modelId: id(row.ModelId), modelName: text(row.ModelName), areaModelId: id(row.AreaModelId),
          pointId: id(row.PointId), indicator: text(row.PointName) ?? text(row.ValueTypeName), description: text(row.WDes),
          time: timestamp(row.WBTime) ?? timestamp(row.WarnTime) ?? timestamp(row.ATime),
          updatedAt: timestamp(row.LUTime ?? row.LUTIme),
          controlStatus: row.CtrlStatusName ?? row.CtrlStatus ?? null,
        };
      }

      function warningStats(rows) {
        const levels = Object.fromEntries(levelLabels.map(level => [level, 0]));
        const areasByLevel = { ...levels, '未知': 0 };
        const active = rows.filter(row => row.rank > 0);
        const areaRanks = new Map();
        for (const row of rows) {
          if (row.rank !== null) levels[levelLabels[row.rank]]++;
          if (row.areaId !== null) {
            areaRanks.set(row.areaId, Math.max(areaRanks.get(row.areaId) ?? -1, row.rank ?? -1));
          }
        }
        for (const rank of areaRanks.values()) areasByLevel[levelLabels[rank] ?? '未知']++;
        return {
          records: rows.length, areas: areaRanks.size, areasByLevel,
          missingArea: rows.filter(row => row.areaId === null).length,
          active: active.length, activeAreas: new Set(active.map(row => row.areaId).filter(Boolean)).size,
          unknown: rows.filter(row => row.rank === null).length, levels,
          highest: active.length ? levelLabels[active.reduce((max, row) => Math.max(max, row.rank), 0)] : null,
        };
      }

      const { scope, warnings } = data;
      const classified = warnings.rows
        .filter(row => [null, FIRE_DISASTER_FLAG].includes(number(row.DisasterFlag)) && [null, 0].includes(number(row.WarnRiskFlag)))
        .map(row => ({
          ...warningRow(row), fireClass: classLabels[fireCategory(id(row.Category))], category: row.CategoryName ?? null,
        }));
      const byRankAndTime = (a, b) => (b.rank ?? -1) - (a.rank ?? -1) || (b.time ?? '').localeCompare(a.time ?? '')
        || (a.areaId ?? '').localeCompare(b.areaId ?? '');
      const active = classified.filter(row => row.rank > 0).sort(byRankAndTime);
      const focus = [...new Set(active.map(row => row.areaId).filter(areaId => areaId && Number(areaId) <= 2147483647))]
        .slice(0, MAX_FOCUS_AREAS);
      const focusPointIds = focus.map(areaId => active.find(row => row.areaId === areaId && row.pointId)?.pointId).filter(Boolean);
      const candidates = active.length ? [...active, ...classified.filter(row => row.rank === null).sort(byRankAndTime)]
        : [...classified].sort(byRankAndTime);
      const shown = new Set();
      const rows = candidates.filter(row => {
        if (row.areaId === null) return true;
        const key = `${row.fireClass}:${row.areaId}`;
        if (shown.has(key)) return false;
        shown.add(key);
        return true;
      });
      const stats = warnings.source.complete ? {
        ...warningStats(classified), latest: warnings.source.sourceTime,
        focusAreaIds: focus.map(Number), focusPointIds: [...new Set(focusPointIds)],
        classes: Object.fromEntries(kinds.map(kind => [kind, warningStats(classified.filter(row => row.fireClass === classLabels[kind]))])),
      } : null;
      const tables = kinds.map(kind => attachment(kind, classLabels[kind] + '火灾活动预警', warnings,
        active.filter(row => row.fireClass === classLabels[kind])));
      return withSourceQuality({ title: '全矿火灾区域预警', scope, stats, rows, tables }, data);
    },
    modelProjection: { snapshotOnly: ['tables'] },
  },
  {
    action: 'fire-mine-monitoring-stats',
    desc: '查询全矿火灾相关子系统监测覆盖、关键参数与异常测点，以及近十五天安全监控火灾参数报警统计。',
    url: '/internal/fire/mine-monitoring-stats',
    input: {
      unitId: z.union([z.number().int().positive().safe(), z.string().regex(/^[1-9]\d*$/)]).optional(),
      focusAreaIds: z.array(z.number().int().positive().max(2147483647)).max(MAX_FOCUS_AREAS).optional(),
      focusPointIds: z.array(z.string().regex(/^[1-9]\d{0,18}$/)).max(MAX_FOCUS_AREAS).optional(),
    },
    params: {
      unitId: '煤矿 ID，可选，省略沿用上游当前矿井',
      focusAreaIds: '可选，预警统计返回的重点区域地址 ID（最多四个）；传空数组可补查独立异常点，省略则只查监测统计',
      focusPointIds: '可选，预警统计返回的关联测点 ID 字符串；仅在地址和本次监测点匹配时优先补查',
    },
    returns: {
      stats: '子系统覆盖、报警、故障、断线、缺测和关键参数统计，以及安全监控子系统近十五日历史报警',
      rows: '火灾关键参数异常测点；没有异常时返回关键参数测点',
      evidence: '可选，重点区域模型可用性、所选测点的近七个自然日统计及不可用原因。周期明细与全部补查来源留在完整查询结果中',
      modelRules: '按地址 ID 返回的、有明确等级名称的火灾模型判据和响应；全部原文见完整结果附表',
    },
    async fetch(fetchData, { unitId, focusAreaIds, focusPointIds }) {
      const { today, start, end } = period(new Date());
      const pointRealtime = realtime.methods.find(method => method.action === 'point-realtime');
      const exceptionSta = alarm.methods.find(method => method.action === 'exception-sta');
      const FIRE_MONITORING_SYSTEMS = {
        1001: '安全监控', 1029: 'DTS测温', 1034: '束管系统', 1038: '硐室灭火',
        1041: '液氮', 1042: '粉煤灰灭火', 1046: '采空区密闭', 1048: '喷粉灭火', 1058: '皮带机组监测',
      };
      const fireTypes = new Map([
        [10102, '一氧化碳'], [10201, '温度'], [10216, '温度'], [10217, '温度'], [10218, '温度'],
        [10209, '烟雾'], [20101, '烟雾'], [10107, '标志气体'], [10108, '标志气体'],
        [10109, '标志气体'], [10110, '标志气体'],
      ]);
      const statusLabels = { 200: '无效', 201: '正常', 210: '监测预警', 220: '报警', 230: '断电', 240: '故障', 999: '断线' };

      function parameter(row) {
        return fireTypes.get(number(row.MValueTypeId ?? row.ValueTypeId ?? row.mValueTypeId ?? row.TypeId))
          ?? parameterName(row.ValueTypeName ?? row.TypeName);
      }

      function parameterName(value) {
        const name = text(value) ?? '';
        if (/一氧化碳|^CO$/i.test(name)) return '一氧化碳';
        if (/氧气|氧浓度|^O[2₂]$/i.test(name)) return '氧气';
        if (/温度/.test(name)) return '温度';
        if (/烟雾/.test(name)) return '烟雾';
        if (/乙[烯炔烷]|丙烷|^C[23]H[2468]$/i.test(name)) return '标志气体';
        return null;
      }

      function monitorRow(row, system) {
        const alarmLevel = number(row.AlarmLevel);
        const valueType = number(row.ValueTypeId ?? row.MValueTypeId ?? row.mValueTypeId);
        const levels = [alarmLevel, number(row.ValueStatusAlarmLevel), number(row.DevStatusAlarmLevel)].filter(value => value !== null);
        const statusCodes = [...new Set(levels)];
        const status = text(row.StatusTxt ?? row.ValueStatusName)
          ?? (statusCodes.map(code => statusLabels[code]).filter(Boolean).join('、') || null);
        const value = row.Value === '' || row.Value == null ? text(row.ShowText) ?? number(row.ShowText) : row.Value;
        const statusSince = timestamp(row.StatusSTime);
        return {
          system, systemName: FIRE_MONITORING_SYSTEMS[system], pointId: id(row.PointId), code: row.Code ?? null,
          name: row.Name ?? null, areaId: id(row.AddrId), deviceId: id(row.DeviceId ?? row.DevId),
          area: row.AddrName ?? row.PointAddrName ?? row.AddrTagName ?? null, type: row.ValueTypeName ?? null,
          parameter: parameter(row), value: value ?? null, unit: text(row.Unit), status, statusCodes,
          fireAlarm: fireTypes.has(valueType) && [220, 230].includes(alarmLevel), fault: alarmLevel === 240,
          time: timestamp(row.ValueTime), upperLimit: number(row.UAlarm), lowerLimit: number(row.DAlarm),
          alarmStartTime: number(row.ValueStatusAlarmLevel) === 220 || [20, 21].includes(number(row.ValueStatusId)) ? statusSince : null,
        };
      }

      const read = (spec, title, params, timeFields = []) =>
        fetchSource(fetchData, spec, title, { ...params, unitId }, timeFields);
      const [systems, past] = await Promise.all([
        Promise.all(Object.entries(FIRE_MONITORING_SYSTEMS).map(async ([key, name]) => ({
          system: Number(key),
          result: await read(pointRealtime, name + '实时测点', { subSysId: Number(key), sLevel: '全部' }, ['ValueTime']),
        }))),
        read(exceptionSta, '安全监控火灾参数历史报警统计', { subSysId: 1001, startDate: start, endDate: end }),
      ]);
      const checked = systems.flatMap(({ system, result }) => result.rows.map(row => monitorRow(row, system)));
      const isException = row => row.statusCodes.some(code => [210, 220, 230, 240, 999].includes(code))
        || /报警|预警|断电|故障|断线/.test(row.status ?? '');
      const keyPoints = checked.filter(row => row.parameter !== null);
      const exceptions = keyPoints.filter(isException);
      const historyRows = past.rows.map(row => ({
        parameter: parameter(row), type: row.TypeName, alarmCount: number(row.warnin),
      })).filter(row => row.parameter !== null);
      const sources = [...systems.map(({ result }) => result.source), past.source];
      const data = { scope: { unitId: unitId ?? null }, systems, past, checked, keyPoints, exceptions, historyRows, window: { start, end }, sources };
      if (focusAreaIds === undefined) return { data };

      const historyDays = 7;
      const areaModel = disasterWarning.methods.find(method => method.action === 'get-warning-area-model-rule');
      const analogSta = monitoringHistory.methods.find(method => method.action === 'analog-sta');
      function historyDay(today, offset) {
        const date = new Date(today + 'T00:00:00Z');
        date.setUTCDate(date.getUTCDate() + offset);
        return date.toISOString().slice(0, 10);
      }

      function normalizeHistory(system, pointIds, results) {
        const samples = new Map();
        let invalidRows = 0;
        for (const { params, rows } of results) {
          if (!params) continue;
          const { bTime, eTime } = params;
          for (const row of rows) {
            const pointId = id(row.PointId);
            const day = calendarDay(row.StaTime) ?? calendarDay(row.StaIndexTxt);
            if (!pointIds.includes(pointId) || day === null || day < bTime.slice(0, 10) || day + ' 00:00:00' >= eTime) {
              invalidRows++;
              continue;
            }
            const peakTime = timestamp(row.MaxValueTime);
            const sample = {
              pointId, day, unit: text(row.Unit), average: number(row.AvgValue), minimum: number(row.MinValue),
              peak: number(row.MaxValue), upperLimit: number(row.UAlarm),
              peakTime: peakTime?.startsWith(day) && peakTime < eTime ? peakTime : null,
            };
            const key = pointId + ':' + day;
            const previous = samples.get(key);
            if (previous === null || (previous && JSON.stringify(previous) !== JSON.stringify(sample))) {
              samples.set(key, null);
              invalidRows++;
            } else {
              samples.set(key, sample);
            }
          }
        }
        const sources = results.map(result => result.source);
        const source = {
          title: FIRE_MONITORING_SYSTEMS[system] + '火灾测点周期统计', system, action: analogSta.action, url: analogSta.url,
          complete: invalidRows === 0 && sources.every(item => item.complete), queriedAt: latest(sources.map(item => item.queriedAt)),
          sourceTime: latest(sources.map(item => item.sourceTime)),
        };
        const rows = [...samples.values()].filter(Boolean).sort((a, b) => a.day.localeCompare(b.day));
        return { system, source, sources, rows };
      }

      const areaIds = [...new Set(focusAreaIds.map(String))];
      const requestedIds = new Set(focusPointIds);
      const points = checked.filter(point => point.pointId !== null && point.parameter !== null && point.parameter !== '烟雾')
        .sort((a, b) => Number(requestedIds.has(b.pointId)) - Number(requestedIds.has(a.pointId))
          || Number(isException(b)) - Number(isException(a))
          || (b.time ?? '').localeCompare(a.time ?? '')
          || a.pointId.localeCompare(b.pointId));
      const areas = areaIds.map(areaId => {
        const related = points.filter(point => point.areaId === areaId);
        const primary = related[0];
        const secondary = primary && (
          related.find(point => point.pointId !== primary.pointId && point.parameter !== primary.parameter
            && primary.deviceId !== null && point.deviceId === primary.deviceId)
          ?? related.find(point => point.pointId !== primary.pointId && point.parameter !== primary.parameter)
        );
        return { areaId, points: [primary, secondary].filter(Boolean) };
      });
      const remaining = MAX_FOCUS_AREAS - areas.length;
      const independentGroups = Map.groupBy(
        points.filter(point => isException(point) && !areaIds.includes(point.areaId)), point => point.pointId,
      );
      const independent = [...independentGroups.values()].slice(0, remaining).map(([point]) => point);
      const evidenceSystems = Object.groupBy([...areas.flatMap(area => area.points), ...independent], point => point.system);
      // analog-sta 单次最多三个自然日。最后一段只取到本次查询时刻。
      const windows = [
        [historyDay(today, 1 - historyDays), historyDay(today, -4)],
        [historyDay(today, -3), historyDay(today, -1)],
      ];
      if (end > today + ' 00:00:00') windows.push([today, end]);
      const [models, batches] = await Promise.all([
        Promise.all(areas.map(({ areaId }) => read(areaModel, '区域 ' + areaId + ' 火灾模型', {
          addrId: Number(areaId), disasterFlag: FIRE_DISASTER_FLAG,
        }))),
        Promise.all(Object.entries(evidenceSystems).map(async ([system, group]) => {
          const pointIds = [...new Set(group.map(point => point.pointId))];
          const results = await Promise.all(windows.map(([startDate, endDate]) => read(
            analogSta, '子系统 ' + system + ' 火灾测点周期统计',
            { subSysId: system, pointIds, startDate, endDate, cycle: 1440 }, ['StaTime', 'StaIndexTxt'],
          )));
          return normalizeHistory(system, pointIds, results);
        })),
      ]);
      return { data: { ...data, evidence: {
        areas, independent, models, batches, historyDays, window: { start: windows[0][0] + ' 00:00:00', end, cycleMinutes: 1440 },
      } } };
    },
    transform(data) {
      function monitorStats(rows) {
        const types = Object.groupBy(rows, row => row.parameter ?? '其他');
        return {
          points: rows.length, alarms: rows.filter(row => row.fireAlarm).length,
          faults: rows.filter(row => row.fault).length,
          disconnected: rows.filter(row => row.statusCodes.includes(999) || /断线/.test(row.status ?? '')).length,
          missingValue: rows.filter(row => row.value === null).length,
          missingStatus: rows.filter(row => row.statusCodes.length === 0 && row.status === null).length,
          missingAlarmLevel: rows.filter(row => row.statusCodes.length === 0).length,
          withTimedValue: rows.filter(row => row.value !== null && row.time !== null).length,
          latest: latest(rows.map(row => row.time)),
          byParameter: Object.fromEntries(Object.entries(types).map(([type, group]) => [type, group.length])),
        };
      }

      function pointEvidence(point, evidence) {
        const batch = evidence.batches.find(item => item.system === String(point.system));
        const rows = batch.rows.filter(row => row.pointId === point.pointId && (row.average !== null || row.peak !== null));
        const units = new Set(rows.map(row => row.unit?.toLowerCase()).filter(Boolean));
        const comparable = units.size === 1 ? rows.filter(row => row.unit !== null) : [];
        const averages = comparable.filter(row => row.average !== null);
        const withUpperLimit = comparable.filter(row => row.minimum !== null && row.upperLimit !== null);
        const peak = comparable.reduce((best, row) => row.peak !== null && (best === null || row.peak > best.peak) ? row : best, null);
        const endpoint = row => row ? { day: row.day, value: row.average } : null;
        const issues = [];
        if (!batch.source.complete) issues.push('周期回包不完整或含无法核验的点位、日期');
        if (!rows.length) issues.push('所查窗口未返回可用周期值');
        else if (rows.length < evidence.historyDays) issues.push('部分日期未返回可用周期值');
        if (units.size > 1) issues.push('周期记录单位不一致');
        else if (rows.length > comparable.length) issues.push('部分周期记录缺少单位');
        return {
          pointId: point.pointId, areaId: point.areaId, deviceId: point.deviceId, system: point.system, name: point.name,
          parameter: point.parameter, value: point.value, unit: point.unit, time: point.time, status: point.status,
          upperLimit: point.upperLimit, lowerLimit: point.lowerLimit,
          history: {
            validDays: rows.length, comparableDays: comparable.length, averageDays: averages.length, unit: comparable[0]?.unit ?? null,
            firstAverage: endpoint(averages[0]), lastAverage: endpoint(averages.at(-1)),
            peak: peak ? { day: peak.day, time: peak.peakTime, value: peak.peak } : null,
            daysWithUpperLimit: withUpperLimit.length,
            daysMinAboveLimit: withUpperLimit.filter(row => row.minimum > row.upperLimit).length,
            complete: batch.source.complete, issues,
          },
        };
      }

      function evidenceResult(evidence) {
        const tables = evidence.batches.map(batch => attachment(
          'trend:' + batch.system, batch.source.title, batch, batch.rows,
        ));
        const modelRules = [];
        const areas = evidence.areas.map(({ areaId, points }, index) => {
          const model = evidence.models[index];
          const rules = model.rows.map(row => ({
            modelId: id(row.ModelId), modelName: text(row.ModelName),
            level: number(row.Level), warnRiskFlag: number(row.WarnRiskFlag),
            name: text(row.Name), rule: text(row.Rules), response: text(row.Response), limit: number(row.limitValue) ?? text(row.limitValue),
          }));
          tables.push(attachment('model:' + areaId, model.source.title, model, rules));
          // 规则接口的 Level 与状态接口的等级码可能采用不同口径。正文只交付有明确等级名称的规则。
          const named = rules.filter(rule => rule.warnRiskFlag === 0 && levelFromName(rule.name) > 0);
          if (named.length) modelRules.push({
            areaId,
            rules: named.slice(0, 4).map(rule => ({
              ...rule, rule: rule.rule?.slice(0, 160) ?? null, response: rule.response?.slice(0, 120) ?? null,
              shortened: (rule.rule?.length ?? 0) > 160 || (rule.response?.length ?? 0) > 120,
            })),
          });
          return {
            areaId, modelStatus: model.source.status, modelRuleCount: rules.length,
            pointIds: points.map(point => point.pointId),
            pointGap: points.length ? null : '本轮未能按地址 ID 关联可查周期统计的火灾参数测点',
          };
        });
        return {
          evidence: {
            window: evidence.window, areas,
            points: evidence.areas.flatMap(area => area.points.map(point => pointEvidence(point, evidence))),
            independent: evidence.independent.map(point => pointEvidence(point, evidence)),
          },
          modelRules,
          evidenceSources: [...evidence.models.map(model => model.source), ...evidence.batches.flatMap(batch => batch.sources)],
          tables,
        };
      }

      const { scope, systems, past, window, checked, evidence, keyPoints, exceptions, historyRows } = data;
      const rows = exceptions.length ? exceptions : keyPoints;
      const perSystem = Object.fromEntries(systems.map(({ system, result }) => [
        system, result.source.complete ? monitorStats(checked.filter(row => row.system === system)) : null,
      ]));
      const available = systems.filter(({ result }) => result.source.complete).length;
      const stats = {
        covered: available, requested: systems.length, nonEmpty: systems.filter(({ result }) => result.rows.length > 0).length,
        withTimedValue: Object.values(perSystem).filter(item => item?.withTimedValue > 0).length,
        monitoring: available ? monitorStats(checked) : null, perSystem, detail: exceptions.length ? 'exceptions' : 'parameters',
        keyMonitoring: available ? monitorStats(keyPoints) : null,
        history: { ...window, system: 1001, byType: past.source.complete ? historyRows : null,
          coverage: !past.source.complete ? 'unavailable' : historyRows.length ? 'reported' : 'not-provided' },
      };
      const tables = [attachment('history', '安全监控火灾参数历史报警统计', past, historyRows)];
      if (!evidence) return withSourceQuality({ title: '全矿火灾监测', scope, stats, rows, tables }, data);
      const extra = evidenceResult(evidence);
      tables.push(attachment('monitoring', '火灾监测点明细', {
        source: { title: '火灾监测点明细', complete: available === systems.length, action: systems[0].result.source.action, url: systems[0].result.source.url,
          sourceTime: stats.monitoring?.latest ?? null },
      }, rows), ...extra.tables);
      return withSourceQuality({ title: '全矿火灾监测', scope, stats, rows, ...extra, tables }, data);
    },
    modelProjection: { snapshotOnly: ['tables', 'evidenceSources'], dropOnOverflow: ['modelRules'] },
  },
];

async function fetchSource(fetchData, spec, title, request, timeFields) {
  const params = spec.mapParams(request);
  const source = { title, action: spec.action, url: spec.url, queriedAt: new Date().toISOString() };
  const unavailable = (status, reason) => ({
    source: { ...source, status, reason, complete: false, rowCount: null, sourceTime: null }, rows: [],
  });
  const other = (value, wanted) => id(value) !== null && id(wanted) !== null && id(value) !== id(wanted);
  const otherScope = row => other(row.UnitId ?? row.UnitID, params.unitId)
    || other(row.SubSysId ?? row.SubSysID, params.subSysId)
    || other(row.AddrId ?? row.AddrID, params.addrId);
  try {
    const response = await fetchData(spec.url, params, spec.action);
    if (response.error || response.data?.error) return unavailable('failed', '上游查询失败');
    const { rows, truncated } = spec === warningStatus
      ? warningStatus.transform(response.data, params, response.upstreamMeta)
      : completeTable(response.data, params, response.upstreamMeta);
    if (truncated || response.data?.truncated === true || rows.some(otherScope)) {
      return unavailable('incomplete', '来源缺表、记录范围异常或明细不完整');
    }
    const sourceTime = latest(rows.flatMap(row => timeFields.map(field => timestamp(row[field]))));
    return { source: { ...source, status: rows.length ? 'ready' : 'empty', complete: true, rowCount: rows.length, sourceTime }, rows, params };
  } catch (error) {
    if (error?.name === 'AbortError') throw error;
    return unavailable('failed', '读取上游失败或返回结构异常');
  }
}

const text = value => typeof value === 'string' && value.trim() ? value.trim() : null;
const number = value => (typeof value === 'number' || text(value) !== null) && Number.isFinite(Number(value)) ? Number(value) : null;
const id = value => /^[1-9]\d*$/.test(String(value ?? '')) ? String(value) : null;
const latest = values => values.filter(Boolean).sort().at(-1) ?? null;

function calendarDay(value) {
  const date = text(value)?.slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date ?? '')) return null;
  const time = Date.parse(date + 'T00:00:00Z');
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === date ? date : null;
}

function timestamp(value) {
  const input = text(value);
  if (!input || !calendarDay(input)) return null;
  const time = input.replace('T', ' ').slice(0, 19);
  return /^\d{4}-\d{2}-\d{2} (?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d$/.test(time) ? time : null;
}

function levelFromName(value) {
  const prefix = text(value)?.match(/^(未预警|无预警|蓝色|黄色|橙色|红色)/)?.[1];
  return ['未预警', '蓝色', '黄色', '橙色', '红色'].indexOf(prefix === '无预警' ? '未预警' : prefix);
}

function attachment(key, title, result, rows) {
  return { key, title, source: result.source, total: rows.length, rows };
}

function withSourceQuality(data, { sources }) {
  const issues = sources.filter(source => !source.complete);
  return {
    ...data,
    total: data.rows.length,
    sources,
    attachments: Object.fromEntries(data.tables.map((table, index) => ['table:' + index, {
      key: table.key, title: table.title, rows: table.total, exportable: table.source.complete && table.total > 0,
    }])),
    truncated: issues.length > 0,
    quality: { incomplete: issues.map(({ title, reason }) => ({ title, reason })) },
  };
}
