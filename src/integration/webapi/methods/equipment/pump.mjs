// ============================================================================
// 二次处理方法库 · 设备域（equipment）· 水泵
// ----------------------------------------------------------------------------
// 23 个单项动作对应上游只读接口，5 个综合动作按泵房核验来源后取数和统计。
// 单项保留上游明细，综合动作的完整附表与来源由快照通道保存。
// ============================================================================
import { z } from 'zod';
import { rowsOf } from '../../../../domain/primitives.mjs';
import { warningStatus } from '../disaster/disaster-warning.mjs';
const pointDataUrl = '/Monitor/MReal/GetPointRealDatas';
const optionalScalar = z.union([z.string(), z.number(), z.boolean()]).optional();
const singleRoomCode = z.union([z.string(), z.number()]);
const pumpRoomNameInput = z.string().max(200).default('');
const pumpRoomIdInput = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).default(0);
const pumpDateInput = z.string().max(10).default('');

const unitIdParam = '煤矿 ID，可选，省略时沿用上游默认范围';
const addrIdParam = '泵房区域编码，必填正整数，取自 pump-water-pump-room-combox';
const optionalAddrIdParam = '区域编码，可选，指定泵房时取自 pump-water-pump-room-combox';
const subSysIdParam = '子系统 ID，可选，主排水为 1009';
const beginTimeParam = '查询开始时间，可选，按上游接口格式原值传递';
const endTimeParam = '查询结束时间，可选，按上游接口格式原值传递';
const pumpRoomParam = '泵房名称。名称和编码均省略时，实时字典必须只有一个泵房';
const pumpRoomIdParam = '实时泵房字典中的正整数编码，0 表示省略';
const pumpEndDateParam = '北京时间结束日期 YYYY-MM-DD，包含当天，省略取北京时间当天';

const recentStartDateParam = '北京时间开始日期 YYYY-MM-DD，省略时从结束日期向前推 30 天';const reportProjection = { snapshotOnly: ['tables', 'sources'], dropOnOverflow: ['samples'] };const pumpGroup = {
  domain: 'equipment',
  methods: [
    /* 1. 泵房字典 */
    {
      action: 'pump-water-pump-room-combox',
      desc: '查询当前矿井主排水泵房名录，返回泵房名称和区域编码。',
      url: '/EquipMonitor/WaterPump/GetWaterPumpRoom_Combox',
      method: 'POST',
      input: { unitId: optionalScalar },
      params: {
        unitId: unitIdParam,
      },
      returns: {
        rows: '泵房名称与区域编码，供其他水泵动作选择泵房',
      },
      mapParams: (p) => definedParams({ unitId: p.unitId }),
      transform: pumpTransform(null, { scope: 'mine', envelope: function roomEnvelope(data, params, meta) {
        const raw = pumpEnvelope(data, params, meta);
        const validRows = raw.rows.filter(row => row && typeof row === 'object' && !Array.isArray(row));
        const truncated = raw.truncated || validRows.length !== raw.rows.length;
        const rows = validRows.map(row => ({
          addrId: [row.value, row.Value, row.addrId, row.AddrId, row.id, row.Id].map(number).find(positiveId),
          name: [row.text, row.Text, row.name, row.Name, row.label, row.Label]
            .map(value => String(value ?? '').trim()).find(Boolean),
        })).filter(room => room.addrId && room.name);
        return { ...raw, rows, columns: ['name', 'addrId'], truncated, total: truncated ? raw.total : rows.length };
      } }),
    },

    /* 2. 实时测点 */
    {
      action: 'pump-point-real-datas',
      desc: '查询指定泵房的实时测点，可按水仓液位、水泵正压、管路流量、开停或设备温振的属性条件筛选。',
      url: pointDataUrl,
      method: 'POST',
      input: {
        addrIds: z.union([singleRoomCode, z.tuple([singleRoomCode])]).optional(),
        addrTypeIds: optionalScalar,
        bDevClassIds: optionalScalar,
        cpropIds: optionalScalar,
        devClassIds: optionalScalar,
        devId: optionalScalar,
        filterTxt: optionalScalar,
        mValueTypeIds: optionalScalar,
        pointIds: optionalScalar,
        pointRWs: optionalScalar,
        sLevel: optionalScalar,
        sLevels: optionalScalar,
        similarRate: optionalScalar,
        similarTxt: optionalScalar,
        subSysIds: optionalScalar,
        unitId: optionalScalar,
        vStatusId: optionalScalar,
      },
      params: {
        addrIds: addrIdParam,
        addrTypeIds: '区域类型 ID 列表，省略传空字符串',
        bDevClassIds: '设备大类 ID 列表，省略传空字符串',
        cpropIds: '部件属性 ID 列表，省略传空字符串',
        devClassIds: '设备类别 ID 列表，省略传空字符串',
        devId: '设备 ID，可选',
        filterTxt: '测点筛选文本，省略传空字符串',
        mValueTypeIds: '测值类型 ID 列表，省略传空字符串',
        pointIds: '测点 ID 列表，省略传空字符串',
        pointRWs: '测点读写类型筛选，省略传空字符串',
        sLevel: '单个测点状态等级，可选',
        sLevels: '测点状态等级列表，省略传空字符串',
        similarRate: '相似度筛选，可选',
        similarTxt: '相似度匹配文本，省略传空字符串',
        subSysIds: '子系统 ID 列表，省略传空字符串',
        unitId: unitIdParam,
        vStatusId: '测值状态 ID，可选',
      },
      returns: {
        rows: '实时测点记录，保留源值、显示值、单位、状态、报警阈值、测点 ID 和源时间',
      },
      mapParams: (p) => definedParams({
        subSysIds: p.subSysIds === undefined ? '' : p.subSysIds,
        mValueTypeIds: p.mValueTypeIds === undefined ? '' : p.mValueTypeIds,
        addrTypeIds: p.addrTypeIds === undefined ? '' : p.addrTypeIds,
        addrIds: (Array.isArray(p.addrIds) ? p.addrIds[0] : p.addrIds) ?? '',
        filterTxt: p.filterTxt === undefined ? '' : p.filterTxt,
        pointIds: p.pointIds === undefined ? '' : p.pointIds,
        cpropIds: p.cpropIds === undefined ? '' : p.cpropIds,
        devClassIds: p.devClassIds === undefined ? '' : p.devClassIds,
        bDevClassIds: p.bDevClassIds === undefined ? '' : p.bDevClassIds,
        similarTxt: p.similarTxt === undefined ? '' : p.similarTxt,
        sLevels: p.sLevels === undefined ? '' : p.sLevels,
        pointRWs: p.pointRWs === undefined ? '' : p.pointRWs,
        unitId: p.unitId,
        sLevel: p.sLevel,
        vStatusId: p.vStatusId,
        devId: p.devId,
        similarRate: p.similarRate,
      }),
      validateParams: (p) => validateRoomCode(p?.addrIds, 'addrIds'),
      fetch: fetchAllPumpPoints,
      transform: pumpTransform(function pointFacts(source, params) {
        const environmentTypes = new Map([[10101, '甲烷'], [10102, '一氧化碳'], [10201, '温度'], [18531, '湿度']]);

        function switches(rows, field) {
          const identity = row => deviceKey(row) ?? deviceName(row);
          const groups = Map.groupBy(rows.filter(row => identity(row)), identity);
          const states = [];
          for (const [deviceKey, records] of groups) {
            const codes = new Set(records.map(row => operationalValue(row, field)));
            const code = codes.size === 1 ? codes.values().next().value : null;
            const time = records.map(sourceValueTime).filter(Boolean).sort().at(-1) ?? null;
            states.push({ deviceKey, device: deviceName(records[0]), code, time });
          }
          return { states, identityMissing: rows.some(row => !identity(row)) };
        }

        function uniqueEvents(source) {
          const seen = new Set();
          return (source.rows ?? []).filter(row => {
            if (!positiveId(row.PointId)) return true;
            const id = Number(row.PointId);
            if (seen.has(id)) return false;
            seen.add(id);
            return true;
          });
        }

        const { rows } = source;
        const measurements = rows.map(row => measurement(row));
        const details = rows.map(row => sensor(row));
        const known = measurements.filter(row => row.value !== null && row.status !== '未知');
        const stats = {
          pointCount: rows.length,
          selectedValue: measurements.length === 1 ? measurements[0] : null,
          normalCount: known.filter(row => row.status === '正常').length,
          unknownCount: rows.length - known.length,
          abnormalCount: details.filter(row => row.normal === false).length,
          unknownStatusCount: details.filter(row => row.normal === null).length,
        };
        const facts = { measurements, details, stats };
        const property = number(params.cpropIds), deviceClass = number(params.devClassIds);
        if (property === 11 && deviceClass === 843 || property === 280) {
          const { states, identityMissing } = switches(rows, property === 280 ? 'Value' : 'IsRunState');
          Object.assign(facts, { states, identityMissing });
          const active = identityMissing ? null : states.filter(row => row.code === 1).length;
          const inactive = identityMissing ? null : states.filter(row => row.code === 0).length;
          if (property === 280) stats.inMaintenance = inactive;
          else Object.assign(stats, { pumpCount: identityMissing ? null : states.length, running: active, stopped: inactive });
          stats.unknownDeviceStateCount = identityMissing ? null : states.length - active - inactive;
        }
        if (property === 11 && deviceClass === 845) {
          facts.faults = rows.map((row, i) => ({ ...measurements[i], fault: hasNoValue(row) ? null : switchValue(row.Value) }));
          stats.roomFault = facts.faults.length === 1 ? facts.faults[0].fault : null;
        }
        if (number(params.subSysIds) === 1001) {
          facts.environment = rows.map((row, i) => ({
            value: { ...measurements[i], category: environmentTypes.get(number(row.ValueTypeId)) ?? '环境监测' },
            addrId: number(row.DevAddrId), addrName: row.DevAddrName,
          }));
        }
        if (params.sLevels) {
          facts.events = uniqueEvents(source).map(event);
          stats.events = facts.events.length;
        }
        return facts;
      }, { period: 'realtime', envelope: function pumpPointEnvelope(data, params, meta) {
        const pumpPointFields = [
          'Name', 'PointId', 'DeviceSName', 'Value', 'ShowText', 'Unit', 'ValueTime', 'StatusSTime',
          'StatusTxt', 'ValueStatusName', 'ValueStatusId', 'AlarmLevel', 'UAlarm', 'DAlarm',
          'IsRunState', 'ValueTypeId', 'DevClassId', 'CPropId', 'SubSysId', 'AddrId', 'DevAddrId',
          'PointAddrName', 'DevAddrName', 'DeviceId', 'Code',
        ];
        const result = pumpEnvelope(data, params, meta);
        // 测点定义列较多，把测值、阈值和时间置于模型预览前部，快照仍保存全部字段。
        const rows = result.rows.map(row => !row || typeof row !== 'object' || Array.isArray(row) ? row : ({
          ...Object.fromEntries(pumpPointFields.filter(key => Object.hasOwn(row, key)).map(key => [key, row[key]])),
          ...row,
        }));
        return { ...result, rows, columns: rows.length ? Object.keys(rows[0] ?? {}) : result.columns };
      } }),
    },

    /* 3. 累计排水与耗电 */
    {
      action: 'pump-water-pump-sum',
      desc: '水泵只读数据：GetWaterPumpSum',
      url: '/AI/Api/GetWaterPumpSum',
      method: 'POST',
      input: { addrId: optionalScalar },
      params: {
        addrId: addrIdParam,
      },
      returns: {
        rows: '上游本期和上期累计排水量、耗电量，统计周期与原始单位以上游为准',
      },
      mapParams: (p) => definedParams({ addrId: p.addrId === undefined ? '' : p.addrId }),
      validateParams: (p) => validateRoomCode(p?.addrId, 'addrId'),
      transform: pumpTransform(function cumulativeFacts(source) {
        const details = source.rows.map(row => {
          const drainage = number(row.ThisDrainageSum), previous = number(row.LastDrainageSum);
          const electricity = number(row.ThisPowerConsump), previousElectricity = number(row.LastPowerConsump);
          return {
            drainage: drainage == null ? null : drainage / 10000, previousDrainage: previous == null ? null : previous / 10000,
            drainageChangePercent: drainage !== null && previous > 0 ? Number(((drainage / previous - 1) * 100).toFixed(2)) : null,
            electricity: electricity == null ? null : electricity / 10000,
            previousElectricity: previousElectricity == null ? null : previousElectricity / 10000,
            drainageUnit: '万 m³', electricityUnit: '万 kWh',
          };
        });
        return { details, stats: { totals: details.length === 1 ? details[0] : null } };
      }),
    },

    /* 4. 灾害预警状态 */
    {
      action: 'pump-disaster-warning-status',
      desc: '按泵房和灾害预警条件读取状态，整理水泵工况需要的预警明细和来源统计。',
      url: warningStatus.url,
      method: 'GET',
      input: {
        addrId: optionalScalar,
        disasterFlag: optionalScalar,
        filter: optionalScalar,
        isThanwLevel: optionalScalar,
        unShowdisasterFlag: optionalScalar,
        unitId: optionalScalar,
        valueTypeIds: optionalScalar,
        wLevel: optionalScalar,
        wTypeId: optionalScalar,
        warnRiskFlag: optionalScalar,
      },
      params: {
        ...warningStatus.params,
        addrId: optionalAddrIdParam,
      },
      returns: {
        rows: '筛选范围内的上游灾害预警状态记录，保留预警类型、等级及位置',
      },
      mapParams: warningStatus.mapParams,
      transform: pumpTransform(function warningFacts(source) {
        return { details: source.rows.map(event), stats: { warningRecords: source.rows.length } };
      }, {
        period: 'realtime',
        envelope(data, params, meta) {
          const { returned, ...table } = warningStatus.transform(data, params, meta);
          return pumpTableView(table);
        },
      }),
    },

    /* 5. 区域实时人数 */
    {
      action: 'pump-area-real-staff-count',
      desc: '水泵只读数据：StaAreaRealStaffCount',
      url: '/StaffOrient/Real/StaAreaRealStaffCount',
      method: 'POST',
      input: {
        addrIds: optionalScalar,
        isConWholeMine: optionalScalar,
        isOnlyHaveStaff: optionalScalar,
        relaUnitId: optionalScalar,
        statusFlag: optionalScalar,
        unitId: optionalScalar,
      },
      params: {
        addrIds: addrIdParam,
        isConWholeMine: '是否纳入全矿统计，可选',
        isOnlyHaveStaff: '是否仅返回有人员的区域，可选',
        relaUnitId: '关联组织机构 ID，可选',
        statusFlag: '人员状态标记，可选',
        unitId: unitIdParam,
      },
      returns: {
        rows: '区域当前人数、限员值、报警人数和超时人数',
      },
      mapParams: (p) => definedParams({
        addrIds: p.addrIds === undefined ? '' : p.addrIds,
        isConWholeMine: p.isConWholeMine,
        isOnlyHaveStaff: p.isOnlyHaveStaff,
        relaUnitId: p.relaUnitId,
        statusFlag: p.statusFlag,
        unitId: p.unitId,
      }),
      validateParams: (p) => validateRoomCode(p?.addrIds, 'addrIds'),
      transform: pumpTransform(function staffFacts(source) {
        const details = source.rows.map(row => ({
          limit: number(row.MaxNum), current: number(row.StaffNum), alarms: number(row.AlarmCount), overtime: number(row.OverTimeCount),
        }));
        return { details, stats: { staff: details.length === 1 ? details[0] : null } };
      }, { period: 'realtime' }),
    },

    /* 6. 水泵实时工况 */
    {
      action: 'pump-water-pump-real-data',
      desc: '水泵只读数据：WaterPumpRealData',
      url: '/Customize/AISupport/WaterPumpRealData',
      method: 'GET',
      input: { addrId: optionalScalar },
      params: {
        addrId: addrIdParam,
      },
      returns: {
        rows: '水泵实时测值，保留设备、属性、显示值、状态与源时间',
      },
      mapParams: (p) => definedParams({ addrId: p.addrId === undefined ? '' : p.addrId }),
      validateParams: (p) => validateRoomCode(p?.addrId, 'addrId'),
      transform: pumpTransform(function pumpConditions(source) {
        const operationalProperties = new Map([[14, [22002, 'operationMode']], [134, [22002, 'controlMode']],
          [35, [10601, 'current']], [7, [10301, 'pressure']], [19, [10214, 'motorTemp']],
          [20, [10214, 'shaftTemp']], [21, [10214, 'shaftTemp']]]);
        const chartUnits = { current: /^A$/i, pressure: /^MPa$/i, motorTemp: /^℃$|^°C$/i, shaftTemp: /^℃$|^°C$/i };

        const matching = source.rows.filter(row => {
          const property = operationalProperties.get(number(row.CPropId));
          return row.Group && property?.[0] === number(row.ValueTypeId);
        });
        const rows = [];
        for (const [pump, measurements] of Map.groupBy(matching, row => row.Group)) {
          const values = {};
          const byProperty = Map.groupBy(measurements, row => operationalProperties.get(number(row.CPropId))[1]);
          for (const [property, records] of byProperty) {
            if (records.some(row => hasNoValue(row))) continue;
            const unit = chartUnits[property];
            if (unit) {
              const numbers = records.map(row => number(row.Value));
              if (records.some(row => !unit.test(row.Unit ?? '')) || numbers.some(value => value === null)) continue;
              if (property === 'shaftTemp') {
                // 前后轴均有可信值时取两者最大值。
                if (new Set(records.map(row => number(row.CPropId))).size === 2) values[property] = Math.max(...numbers);
              } else if (new Set(numbers).size === 1) values[property] = numbers[0];
            } else {
              const labels = new Set(records.map(row => row.ShowText).filter(Boolean));
              if (labels.size === 1) values[property] = labels.values().next().value;
            }
          }
          rows.push({ pump, ...values });
        }
        return { details: rows, signals: source.rows.map(row => sensor(row)), stats: { pumpCount: rows.length } };
      }, { period: 'realtime' }),
    },

    /* 7. 阀门及管路状态 */
    {
      action: 'pump-water-pump-gate-valve-status',
      desc: '水泵只读数据：WaterPumpGateValveStatus',
      url: '/Customize/AISupport/WaterPumpGateValveStatus',
      method: 'GET',
      input: { addrId: optionalScalar },
      params: {
        addrId: addrIdParam,
      },
      returns: {
        rows: '阀门与管路测点状态，保留开到位、关到位等上游属性',
      },
      mapParams: (p) => definedParams({ addrId: p.addrId === undefined ? '' : p.addrId }),
      validateParams: (p) => validateRoomCode(p?.addrId, 'addrId'),
      transform: pumpTransform(function valveConditions(source) {
        const rows = [];
        for (const [pump, records] of Map.groupBy(source.rows.filter(row => row.Group && number(row.ValueTypeId) === 20108), row => row.Group)) {
          for (const [valve, points] of Map.groupBy(records.filter(row => deviceName(row)), deviceName)) {
            const contact = id => new Set(points.filter(row => number(row.CPropId) === id).map(row => operationalValue(row, 'Value')));
            const open = contact(14), closed = contact(15);
            const both = open.has(1) && closed.has(1);
            const conflicting = both || open.size > 1 || closed.size > 1;
            const position = conflicting ? '信号冲突' : open.has(1) ? '开到位' : closed.has(1) ? '关到位' : '未知';
            rows.push({ pump, valve, position });
          }
        }
        const count = position => rows.filter(row => row.position === position).length;
        return { details: rows, signals: source.rows.map(row => sensor(row)), stats: {
          valves: { checked: rows.length, open: count('开到位'), closed: count('关到位'), conflicts: count('信号冲突'), unknown: count('未知') },
        } };
      }, { period: 'realtime' }),
    },

    /* 8. 测点趋势异常 */
    {
      action: 'pump-point-trend-warning-data',
      desc: '水泵只读数据：PointTrendWarningData',
      url: '/Customize/AISupport/PointTrendWarningData',
      method: 'GET',
      input: {
        addrId: optionalScalar,
        eTime: optionalScalar,
        mTypes: optionalScalar,
        mValueTypeId: optionalScalar,
        sTime: optionalScalar,
        status: optionalScalar,
        subSysId: optionalScalar,
        type: optionalScalar,
        unitId: optionalScalar,
      },
      params: {
        addrId: addrIdParam,
        eTime: endTimeParam,
        mTypes: '上游测值类型列表筛选，省略传空字符串',
        mValueTypeId: '测值类型 ID，可选，10214 为温度，11603 为振动',
        sTime: beginTimeParam,
        status: '趋势状态筛选，可选',
        subSysId: subSysIdParam,
        type: '上游趋势类型筛选，可选',
        unitId: unitIdParam,
      },
      returns: {
        rows: '测点趋势异常记录，保留测点 ID、事件时间、测值和状态',
      },
      mapParams: (p) => definedParams({
        mTypes: p.mTypes === undefined ? '' : p.mTypes,
        addrId: p.addrId,
        subSysId: p.subSysId,
        mValueTypeId: p.mValueTypeId,
        sTime: p.sTime,
        eTime: p.eTime,
        status: p.status,
        type: p.type,
        unitId: p.unitId,
      }),
      validateParams: (p) => validateRoomCode(p?.addrId, 'addrId'),
      transform: pumpTransform(function sensorWarningFacts(source) {
        const details = source.rows.map(row => ({
          kind: '趋势异常', pointId: row.PointId, name: row.Name ?? row.PointName,
          time: sourceTime(row.ValueTime ?? row.BTime ?? row.STime), displayValue: row.ShowText ?? row.Value,
          status: row.StatusTxt ?? row.StatusName,
        }));
        const pointIds = source.meta.status === 'ready'
          ? [...new Set(details.map(row => row.pointId).filter(positiveId).map(Number))] : [];
        return { details, pointIds, stats: { trends: rangeVerified(source) ? details.length : null, pointCount: pointIds.length } };
      }, { period: 'requested' }),
    },

    /* 9. 测点历史曲线 */
    {
      action: 'pump-query-chart-data',
      desc: '水泵只读数据：QueryChartData',
      url: '/Customize/AISupport/QueryChartData',
      method: 'GET',
      input: {
        beginTime: optionalScalar,
        endTime: optionalScalar,
        pointIds: optionalScalar,
        unitId: optionalScalar,
      },
      params: {
        beginTime: beginTimeParam,
        endTime: endTimeParam,
        pointIds: '测点 ID 或 ID 列表，指定测点时取自实时测点或趋势异常结果，省略传空字符串',
        unitId: unitIdParam,
      },
      returns: {
        rows: '历史曲线原始数据，保留源时间、测值、有效性和单位',
      },
      mapParams: (p) => definedParams({
        pointIds: p.pointIds === undefined ? '' : p.pointIds,
        beginTime: p.beginTime,
        endTime: p.endTime,
        unitId: p.unitId,
      }),
      transform: pumpTransform(function curveFacts(source) {
        const details = source.rows.map(row => ({
          time: sourceValueTime(row), value: number(row.ValueValid) === 0 ? null : number(row.Value),
          displayValue: row.ShowText, unit: row.Unit, rangeVerified: rangeVerified(source),
        }));
        return { details, stats: { validSamples: details.filter(row => row.value !== null).length } };
      }, { scope: 'point', period: 'requested' }),
    },

    /* 10. 报警与故障趋势 */
    {
      action: 'pump-exception-duration-stats',
      desc: '水泵只读数据：StaExceptByDuration',
      url: '/Customize/AISupport/StaExceptByDuration',
      method: 'GET',
      input: {
        addrId: optionalScalar,
        bTime: optionalScalar,
        cycleFlag: optionalScalar,
        devClassId: optionalScalar,
        devClassTypeFlag: optionalScalar,
        displayFlag: optionalScalar,
        eTime: optionalScalar,
        mValueTypeId: optionalScalar,
        onlyMajorDevice: optionalScalar,
        relaUnitId: optionalScalar,
        sceneId: optionalScalar,
        subSysFlag: optionalScalar,
        subSysId: optionalScalar,
        subSysTypeFlag: optionalScalar,
        unitId: optionalScalar,
      },
      params: {
        addrId: addrIdParam,
        bTime: beginTimeParam,
        cycleFlag: '统计周期标记，可选',
        devClassId: '设备类别 ID，可选',
        devClassTypeFlag: '设备分类标记，可选',
        displayFlag: '上游显示类型标记，省略传空字符串',
        eTime: endTimeParam,
        mValueTypeId: '测值类型 ID，可选',
        onlyMajorDevice: '是否仅统计主要设备，可选',
        relaUnitId: '关联组织机构 ID，可选',
        sceneId: '场景 ID，可选',
        subSysFlag: '子系统筛选标记，可选',
        subSysId: subSysIdParam,
        subSysTypeFlag: '子系统类型标记，可选',
        unitId: unitIdParam,
      },
      returns: {
        rows: '按上游周期汇总的报警与故障记录，保留统计日期和各等级次数',
      },
      mapParams: (p) => definedParams({
        displayFlag: p.displayFlag === undefined ? '' : p.displayFlag,
        addrId: p.addrId,
        subSysId: p.subSysId,
        bTime: p.bTime,
        eTime: p.eTime,
        cycleFlag: p.cycleFlag,
        devClassId: p.devClassId,
        devClassTypeFlag: p.devClassTypeFlag,
        mValueTypeId: p.mValueTypeId,
        onlyMajorDevice: p.onlyMajorDevice,
        relaUnitId: p.relaUnitId,
        sceneId: p.sceneId,
        subSysFlag: p.subSysFlag,
        subSysTypeFlag: p.subSysTypeFlag,
        unitId: p.unitId,
      }),
      validateParams: (p) => validateRoomCode(p?.addrId, 'addrId'),
      transform: pumpTransform(function alarmTrendFacts(source) {
        function maximum(rows, field) {
          if (rows.some(row => !row.date || row[field] == null)) return null;
          const row = rows.reduce((best, item) => !best || item[field] > best[field] ? item : best, null);
          return row ? { date: row.date, value: row[field] } : null;
        }

        const details = source.rows.map(row => ({
          date: sourceTime(row.StaTimeStr) ?? sourceTime(row.StaTime),
          alarms: nonnegative(row.Level220Num), faults: nonnegative(row.Level240Num), alarmDuration: nonnegative(row.Level220Length),
        })).sort(byDate);
        const actualAlarms = sum(details, 'alarms', 0), actualFaults = sum(details, 'faults', 0);
        return {
          details,
          stats: { alarms: rangeVerified(source) ? actualAlarms : null, faults: rangeVerified(source) ? actualFaults : null,
            actualAlarms, actualFaults, alarmCountPeak: maximum(details, 'alarms'), faultCountPeak: maximum(details, 'faults'),
            alarmDurationPeak: maximum(details, 'alarmDuration') },
        };
      }, { period: 'requested' }),
    },

    /* 11. 报警与故障分类统计 */
    {
      action: 'pump-exception-type-stats',
      desc: '水泵只读数据：StaHisExceptByType',
      url: '/Customize/AISupport/StaHisExceptByType',
      method: 'GET',
      input: {
        addrId: optionalScalar,
        bTime: optionalScalar,
        eTime: optionalScalar,
        subSysId: optionalScalar,
        unitId: optionalScalar,
      },
      params: {
        addrId: addrIdParam,
        bTime: beginTimeParam,
        eTime: endTimeParam,
        subSysId: subSysIdParam,
        unitId: unitIdParam,
      },
      returns: {
        rows: '按属性分类的报警与故障计数，保留设备大类、部件属性和次数',
      },
      mapParams: (p) => definedParams({
        addrId: p.addrId,
        subSysId: p.subSysId,
        bTime: p.bTime,
        eTime: p.eTime,
        unitId: p.unitId,
      }),
      validateParams: (p) => validateRoomCode(p?.addrId, 'addrId'),
      transform: pumpTransform(function alarmCategoryFacts(source) {
        const details = source.rows.map(row => ({
          deviceClassId: number(row.BDevClassId), propertyId: number(row.CPropId),
          name: String(row.PropName ?? '').trim() || row.Name, count: nonnegative(row.Count),
        }));
        const valid = details.every(row => Number.isSafeInteger(row.count));
        const highest = valid ? details.reduce((best, row) => Math.max(best, row.count), 0) : null;
        const leaders = highest > 0 ? details.filter(row => row.count === highest) : [];
        return { details, leaders, stats: {
          categoryCount: details.length, categoryOccurrences: valid ? sum(details, 'count', 0) : null,
          categoryPeriod: '上游分类结果未提供统计起止日期',
          topCategoryCount: valid ? leaders.length : null,
          topCategories: smallTable(leaders),
        } };
      }),
    },

    /* 12. 报警与故障明细 */
    {
      action: 'pump-exception-detail',
      desc: '水泵只读数据：HisExceptDetail',
      url: '/Customize/AISupport/HisExceptDetail',
      method: 'GET',
      input: {
        addrId: optionalScalar,
        bDevClassId: optionalScalar,
        bTime: optionalScalar,
        cPropId: optionalScalar,
        eTime: optionalScalar,
        subSysId: optionalScalar,
        unitId: optionalScalar,
      },
      params: {
        addrId: addrIdParam,
        bDevClassId: '设备大类 ID，可选，从 pump-exception-type-stats 获取',
        bTime: beginTimeParam,
        cPropId: '部件属性 ID，可选，从 pump-exception-type-stats 获取',
        eTime: endTimeParam,
        subSysId: subSysIdParam,
        unitId: unitIdParam,
      },
      returns: {
        rows: '指定类别的历史异常记录，保留测点名称、显示值和事件起止时间',
      },
      mapParams: (p) => definedParams({
        addrId: p.addrId,
        subSysId: p.subSysId,
        bDevClassId: p.bDevClassId,
        cPropId: p.cPropId,
        bTime: p.bTime,
        eTime: p.eTime,
        unitId: p.unitId,
      }),
      validateParams: (p) => validateRoomCode(p?.addrId, 'addrId'),
      transform: pumpTransform(function alarmDetailFacts(source) {
        const details = source.rows.map(row => {
          const start = sourceTime(row.BTime), end = sourceTime(row.ETime);
          const durationSeconds = (eventMillis(end) - eventMillis(start)) / 1000;
          return { name: row.Name, value: row.ShowText ?? row.Value, start, end,
            durationSeconds: Number.isFinite(durationSeconds) && durationSeconds >= 0 ? durationSeconds : null };
        }).sort((a, b) => (a.start ?? '').localeCompare(b.start ?? ''));
        const known = details.filter(row => row.durationSeconds !== null);
        return { details, stats: {
          detailCount: details.length, unknownDurationCount: details.length - known.length, durationSeconds: sum(details, 'durationSeconds', 0),
        } };
      }, { period: 'requested', event: true }),
    },

    /* 13. 水泵开停记录 */
    {
      action: 'pump-his-run-record',
      desc: '水泵只读数据：HisRunRecord',
      url: '/Customize/AISupport/HisRunRecord',
      method: 'GET',
      input: {
        addrId: optionalScalar,
        bTime: optionalScalar,
        cPropId: optionalScalar,
        devClassId: optionalScalar,
        eTime: optionalScalar,
        mTypeId: optionalScalar,
        subSysId: optionalScalar,
        unitId: optionalScalar,
      },
      params: {
        addrId: addrIdParam,
        bTime: beginTimeParam,
        cPropId: '部件属性 ID，可选，开停测点为 11',
        devClassId: '设备类别 ID，可选，水泵为 843',
        eTime: endTimeParam,
        mTypeId: '测值类型 ID，可选',
        subSysId: '子系统 ID，主排水为 1009，省略传空字符串',
        unitId: unitIdParam,
      },
      returns: {
        rows: '开停变位明细，保留设备、源时间、开停值和显示文本',
      },
      mapParams: (p) => definedParams({
        subSysId: p.subSysId === undefined ? '' : p.subSysId,
        addrId: p.addrId,
        devClassId: p.devClassId,
        cPropId: p.cPropId,
        bTime: p.bTime,
        eTime: p.eTime,
        mTypeId: p.mTypeId,
        unitId: p.unitId,
      }),
      validateParams: (p) => validateRoomCode(p?.addrId, 'addrId'),
      transform: pumpTransform(function runEventFacts(source) {
        function pairRunIntervals(rows) {
          const groups = Map.groupBy(rows.filter(row => row.deviceId != null || row.device), row => row.deviceId ?? row.device);
          const intervals = [];
          for (const events of groups.values()) {
            // 缺少时间的记录会使同泵事件的相邻关系无法核实。
            if (events.some(row => !Number.isFinite(eventMillis(row.time)))) continue;
            for (let i = 0; i + 1 < events.length; i++) {
              const first = events[i], next = events[i + 1];
              const start = eventMillis(first.time), end = eventMillis(next.time);
              if (first.state !== 1 || next.state !== 0 || end <= start ||
                  events[i - 1]?.time === first.time || events[i + 2]?.time === next.time) continue;
              intervals.push({ device: first.device, deviceId: first.deviceId, start: first.time, end: next.time, seconds: (end - start) / 1000 });
            }
          }
          return intervals.sort((a, b) => a.start.localeCompare(b.start));
        }

        const details = source.rows.map(row => ({
          device: deviceName(row), deviceId: deviceKey(row), time: sourceTime(row.ValueTime),
          state: switchValue(row.IsRunState ?? row.Value), label: row.ShowText, rangeVerified: rangeVerified(source),
        })).sort((a, b) => (a.time ?? '').localeCompare(b.time ?? ''));
        const intervals = rangeVerified(source) ? pairRunIntervals(details) : [];
        return { details, intervals, stats: {
          events: rangeVerified(source) ? details.length : null, pairedIntervals: rangeVerified(source) ? intervals.length : null,
        } };
      }, { period: 'requested' }),
    },

    /* 14. 水泵运行汇总 */
    {
      action: 'pump-water-pump-run-summary',
      desc: '查询指定泵房各水泵的运行次数和运行时长汇总，统计周期由上游决定。',
      url: '/Customize/AISupport/WaterPumpRunSummary',
      method: 'GET',
      input: { addrId: optionalScalar },
      params: {
        addrId: addrIdParam,
      },
      returns: {
        rows: '各泵操作模式、运行次数和运行时长秒数，周期由上游决定',
      },
      mapParams: (p) => definedParams({ addrId: p.addrId }),
      validateParams: (p) => validateRoomCode(p?.addrId, 'addrId'),
      transform: pumpTransform(function runSummaryFacts(source) {
        const details = source.rows.map(row => {
          const seconds = nonnegative(row.RunDurationSeconds);
          return { device: deviceName(row), mode: row.OperationMode, count: nonnegative(row.RunCount), seconds, hours: hours(seconds) };
        });
        const runSeconds = sum(details, 'seconds'), runCount = sum(details, 'count');
        const share = (value, total) => value != null && total > 0 ? Number((100 * value / total).toFixed(2)) : null;
        const byMode = [...Map.groupBy(details, row => row.mode || '模式未提供')].map(([mode, rows]) => {
          const count = sum(rows, 'count'), seconds = sum(rows, 'seconds');
          return { mode, devices: rows.length, count, hours: hours(seconds), runSharePercent: share(count, runCount), durationSharePercent: share(seconds, runSeconds) };
        });
        return { details, stats: { runCount, runSeconds, runHours: hours(runSeconds), byMode: smallTable(byMode) } };
      }),
    },

    /* 15. 峰谷平运行 */
    {
      action: 'pump-water-pump-peak-cut-analysis',
      desc: '水泵只读数据：WaterPumpPeakCutAnalysis',
      url: '/Customize/AISupport/WaterPumpPeakCutAnalysis',
      method: 'GET',
      input: { addrId: optionalScalar, unitId: optionalScalar },
      params: {
        addrId: addrIdParam,
        unitId: unitIdParam,
      },
      returns: {
        rows: '各泵峰、谷、平时段运行时长秒数，周期由上游决定',
      },
      mapParams: (p) => definedParams({ addrId: p.addrId, unitId: p.unitId }),
      validateParams: (p) => validateRoomCode(p?.addrId, 'addrId'),
      transform: pumpTransform(function peakValleyFacts(source) {
        const details = source.rows.map(row => {
          const peak = nonnegative(row.Peak), valley = nonnegative(row.Valley), flat = nonnegative(row.Flat);
          return { device: deviceName(row), peak, valley, flat, peakHours: hours(peak), valleyHours: hours(valley), flatHours: hours(flat) };
        });
        const peakSeconds = { peak: sum(details, 'peak'), valley: sum(details, 'valley'), flat: sum(details, 'flat') };
        const peakHours = Object.fromEntries(Object.entries(peakSeconds).map(([period, seconds]) => [period, hours(seconds)]));
        return { details, stats: { peakSeconds, peakHours } };
      }),
    },

    /* 16. 排水量趋势 */
    {
      action: 'pump-pump-room-drainage-chart-analysis',
      desc: '按日期查询指定泵房的排水量趋势及各水泵明细。',
      url: '/Customize/AISupport/GetPumpRoomDrainageChartAnaData',
      method: 'GET',
      input: {
        addrId: optionalScalar,
        bTime: optionalScalar,
        eTime: optionalScalar,
        unitId: optionalScalar,
      },
      params: {
        addrId: addrIdParam,
        bTime: beginTimeParam,
        eTime: endTimeParam,
        unitId: unitIdParam,
      },
      returns: {
        rows: '排水统计日期、设备和排水量明细，实际区间以源数据为准',
      },
      mapParams: (p) => definedParams({
        addrId: p.addrId,
        bTime: p.bTime,
        eTime: p.eTime,
        unitId: p.unitId,
      }),
      validateParams: (p) => validateRoomCode(p?.addrId, 'addrId'),
      transform: pumpTransform(function drainageFacts(source) {
        const details = source.rows.map(row => ({
          date: sourceTime(row.StaTime ?? row.StaTimeStr), device: deviceName(row), volume: nonnegative(row.TotalNum), rangeVerified: rangeVerified(source),
        })).sort(byDate);
        const groups = new Set(details.map(row => JSON.stringify([row.date?.slice(0, 10), row.device])));
        const drainageM3 = rangeVerified(source) && groups.size === details.length ? sum(details, 'volume') : null;
        return { details, stats: { drainageM3 } };
      }, { period: 'requested' }),
    },

    /* 17. 排水耗电与能耗比 */
    {
      action: 'pump-water-dump-analysis',
      desc: '查询指定泵房的排水量、耗电量和能耗比，统计周期由上游决定。',
      url: '/Customize/AISupport/WaterDumpAnalysis',
      method: 'GET',
      input: { addrId: optionalScalar, unitId: optionalScalar },
      params: {
        addrId: addrIdParam,
        unitId: unitIdParam,
      },
      returns: {
        rows: '上游统计日期、排水量、耗电量和能耗比，周期由上游决定',
      },
      mapParams: (p) => definedParams({ addrId: p.addrId, unitId: p.unitId }),
      validateParams: (p) => validateRoomCode(p?.addrId, 'addrId'),
      transform: pumpTransform(function energyFacts(source) {
        const details = source.rows.map(row => ({
          date: sourceTime(row.StaTime ?? row.StaTimeStr), volume: nonnegative(row.DrainageSum),
          electricity: nonnegative(row.PowerConsump), energyRatio: nonnegative(row.EnergyConsump),
        })).sort(byDate);
        const latest = details.filter(row => source.meta.latest && row.date === source.meta.latest);
        return { details, stats: { latestEnergyRecord: latest.length === 1 ? latest[0] : null } };
      }),
    },

    /* 18. 设备检测检验 */
    {
      action: 'pump-water-pump-inspection-info',
      desc: '水泵只读数据：WaterPumpInspectionInfo',
      url: '/Customize/AISupport/WaterPumpInspectionInfo',
      method: 'GET',
      input: { addrId: optionalScalar },
      params: {
        addrId: addrIdParam,
      },
      returns: {
        rows: '设备名称、型号、检测机构、检验日期、有效期和结果',
      },
      mapParams: (p) => definedParams({ addrId: p.addrId }),
      validateParams: (p) => validateRoomCode(p?.addrId, 'addrId'),
      transform: pumpTransform(function inspectionFacts(source) {
        const details = source.rows.map(row => ({
          device: row.Equipment, model: row.Model, institution: row.Institution,
          inspectionDate: sourceTime(row.InspectionDate), validityDate: sourceTime(row.ValidityDate), result: row.Result,
        }));
        const day = beijing.format(new Date());
        return { details, stats: {
          inspections: details.length,
          expiredInspections: details.filter(row => row.validityDate && row.validityDate.slice(0, 10) < day).length,
          inspectionValidityUnknown: details.filter(row => !row.validityDate).length,
        } };
      }),
    },

    /* 19. 月度维保统计 */
    {
      action: 'pump-maintenance-monthly-stats',
      desc: '水泵只读数据：MaintenanceMonthlyStats',
      url: '/Customize/AISupport/MaintenanceMonthlyStats',
      method: 'GET',
      input: { addrId: optionalScalar, year: optionalScalar },
      params: {
        addrId: addrIdParam,
        year: '统计年份，可选，按上游年份口径查询',
      },
      returns: {
        rows: '上游按月份统计的维保次数',
      },
      mapParams: (p) => definedParams({ addrId: p.addrId, year: p.year }),
      validateParams: (p) => validateRoomCode(p?.addrId, 'addrId'),
      transform: pumpTransform(function maintenanceMonthlyFacts(source) {
        const details = source.rows.map(row => ({ month: row.Month, count: nonnegative(row.Count) }));
        const actualMaintenanceCount = sum(details, 'count', 0);
        return { details, stats: { actualMaintenanceCount, maintenanceCount: rangeVerified(source) ? actualMaintenanceCount : null } };
      }, { yearly: true }),
    },

    /* 20. 子系统故障分类 */
    {
      action: 'pump-fault-category-stats',
      desc: '水泵只读数据：FaultCategoryStats',
      url: '/Customize/AISupport/FaultCategoryStats',
      method: 'GET',
      input: { subSysId: optionalScalar },
      params: {
        subSysId: subSysIdParam,
      },
      returns: {
        rows: '子系统设备故障类别及计数，范围为所选子系统',
      },
      mapParams: (p) => definedParams({ subSysId: p.subSysId }),
      transform: pumpTransform(function faultCategoryFacts(source) {
        const details = source.rows.map(row => ({ category: row.Category, count: nonnegative(row.Count) }));
        const highest = details.every(row => row.count !== null) ? details.reduce((best, row) => Math.max(best, row.count), 0) : null;
        const top = highest > 0 ? details.filter(row => row.count === highest) : [];
        return { details, top, stats: { faultCount: sum(details, 'count', 0), faultCategoryCount: details.length,
          highestFaultCount: highest, highestFaultCategoryCount: highest === null ? null : top.length } };
      }, { scope: 'subsystem' }),
    },

    /* 21. 维保记录明细 */
    {
      action: 'pump-maintenance-record-detail',
      desc: '水泵只读数据：MaintenanceRecordDetail',
      url: '/Customize/AISupport/MaintenanceRecordDetail',
      method: 'GET',
      input: {
        addrId: optionalScalar,
        bTime: optionalScalar,
        eTime: optionalScalar,
        subSysId: optionalScalar,
      },
      params: {
        addrId: addrIdParam,
        bTime: beginTimeParam,
        eTime: endTimeParam,
        subSysId: subSysIdParam,
      },
      returns: {
        rows: '维保记录，保留设备、维保部位、日期、维保人和结果',
      },
      mapParams: (p) => definedParams({
        addrId: p.addrId,
        bTime: p.bTime,
        eTime: p.eTime,
        subSysId: p.subSysId,
      }),
      validateParams: (p) => validateRoomCode(p?.addrId, 'addrId'),
      transform: pumpTransform(null, { period: 'requested' }),
    },

    /* 22. 备件库存 */
    {
      action: 'pump-spare-parts-inventory',
      desc: '水泵只读数据：SparePartsInventory',
      url: '/Customize/AISupport/SparePartsInventory',
      method: 'GET',
      input: { subSysId: optionalScalar },
      params: {
        subSysId: subSysIdParam,
      },
      returns: {
        rows: '子系统备件名称、数量、位置和状态，范围为所选子系统',
      },
      mapParams: (p) => definedParams({ subSysId: p.subSysId }),
      transform: pumpTransform(null, { scope: 'subsystem' }),
    },

    /* 23. 实时与检验对比 */
    {
      action: 'pump-water-pump-realtime-monitor',
      desc: '水泵只读数据：WaterPumpRealTimeMonitor',
      url: '/Customize/AISupport/WaterPumpRealTimeMonitor',
      method: 'GET',
      input: { addrId: optionalScalar, subSysId: optionalScalar },
      params: {
        addrId: addrIdParam,
        subSysId: subSysIdParam,
      },
      returns: {
        rows: '当前运行参数与最近一次检验数据的对比明细',
      },
      mapParams: (p) => definedParams({ addrId: p.addrId, subSysId: p.subSysId }),
      validateParams: (p) => validateRoomCode(p?.addrId, 'addrId'),
      transform: pumpTransform(null, { period: 'realtime' }),
    },

    /* 24. 泵房实时工况 */
    {
      modelProjection: reportProjection,
      action: 'pump-realtime-condition',
      desc: '统计泵房实时工况和温振趋势。',
      url: '/internal/pump/pump-realtime-condition',
      input: {
        pump_room: pumpRoomNameInput,
        addr_id: pumpRoomIdInput,
        start_date: pumpDateInput,
        end_date: pumpDateInput,
      },
      params: {
        pump_room: pumpRoomParam,
        addr_id: pumpRoomIdParam,
        start_date: recentStartDateParam,
        end_date: pumpEndDateParam,
      },
      returns: {
        stats: '水泵开停、检修、排水耗电、实时测值、人员、温振与预警统计，缺少可用来源的指标可为空',
      },
      async fetch(fetchData, inputs) {
        return fetchPumpReport(fetchData, inputs, 'recent', async (read, room, window) => {
          const { addrId } = room;
          const point = (name, filters) => read('pump-point-real-datas', name,
            { addrIds: addrId, subSysIds: 1009, ...filters }, 'room', 'realtime');
          const trend = (name, mValueTypeId) => read('pump-point-trend-warning-data', name,
            { addrId, subSysId: 1009, mValueTypeId, sTime: window.bTime, eTime: window.eTime }, 'room', 'requested');
          const [
            running, maintenance, roomFault, totals, level, pressure, flow, pumps, valves,
            temperaturePoints, temperatureTrends, vibrationPoints, vibrationTrends,
            environment, staff, warnings, video, exceptions,
          ] = await Promise.all([
            point('水泵开停', { devClassIds: 843, cpropIds: 11 }),
            point('水泵检修状态', { cpropIds: 280 }),
            point('泵房系统故障信号', { devClassIds: 845, cpropIds: 11 }),
            read('pump-water-pump-sum', '累计排水与耗电', { addrId }),
            point('水仓液位', { devClassIds: 844, cpropIds: 8 }),
            point('水泵正压', { devClassIds: 843, cpropIds: 7 }),
            point('管路流量', { devClassIds: 845, cpropIds: 32 }),
            read('pump-water-pump-real-data', '水泵工况', { addrId }, 'room', 'realtime'),
            read('pump-water-pump-gate-valve-status', '阀门及管路', { addrId }, 'room', 'realtime'),
            point('温度实时测点', { mValueTypeIds: 10214, pointRWs: 1 }),
            trend('温度趋势异常', 10214),
            point('振动实时测点', { mValueTypeIds: 11603, pointRWs: 1 }),
            trend('振动趋势异常', 11603),
            point('环境监测', { subSysIds: 1001, mValueTypeIds: '10101,10102,10201,18531' }),
            read('pump-area-real-staff-count', '人员状态', { addrIds: addrId }, 'room', 'realtime'),
            read('pump-disaster-warning-status', '水灾预警',
              { addrId, disasterFlag: 1, wTypeId: 1, warnRiskFlag: 0 }, 'room', 'realtime'),
            point('AI 视频报警', { subSysIds: 1055, sLevels: 220 }),
            point('实时监测异常', { sLevels: '220,230,240' }),
          ]);

          // 两类趋势命中同一测点时，历史曲线只补查一次。
          const pointIds = new Set([...(temperatureTrends.pointIds ?? []), ...(vibrationTrends.pointIds ?? [])]);
          const curves = new Map();
          for (const pointId of pointIds) {
            const curve = await read('pump-query-chart-data', `测点历史曲线（${pointId}）`, {
              pointIds: pointId, beginTime: window.bTime, endTime: window.eTime,
            }, 'point', 'requested');
            curves.set(pointId, curve);
          }
          return {
            running, maintenance, roomFault, totals, level, pressure, flow, pumps, valves,
            temperaturePoints, temperatureTrends, vibrationPoints, vibrationTrends,
            environment, staff, warnings, video, exceptions, curves,
          };
        });
      },
      transform(context) {
        const {
          room, running, maintenance, roomFault, totals, level, pressure, flow, pumps, valves,
          temperaturePoints, temperatureTrends, vibrationPoints, vibrationTrends,
          environment, staff, warnings, video, exceptions, curves,
        } = context;
        const available = source => Array.isArray(source?.rows);

        function deviceStates(running, maintenance) {
          const upkeep = new Map((maintenance.states ?? []).map(row => [row.deviceKey, row.code]));
          const states = (running.states ?? []).map(({ deviceKey, device, code, time }) => {
            const mode = upkeep.get(deviceKey) ?? null;
            return { device, runState: code === 1 ? '运行' : code === 0 ? '停止' : '未知',
              maintenance: mode === null ? null : mode === 0,
              maintenanceLabel: mode === null ? '未知' : mode === 0 ? '是' : '否', time };
          });
          const result = table('deviceStates', '设备运行状态', running, states);
          if (running.identityMissing) {
            result.status = 'unverified';
            result.reason = '部分开停记录缺少设备标识';
          }
          if (result.source && (result.status === 'unverified' || !rangeVerified(maintenance))) result.source.complete = false;
          return result;
        }

        const namedRows = (rows, category) => (rows ?? []).map(row => ({ ...row, category }));

        function sensorTrends(realtime, trends, curves, name) {
          const live = namedRows(realtime.details, name);
          const trendRows = namedRows(trends.details, name);
          const identifiers = new Map(trendRows.map(row => [Number(row.pointId), row]));
          const history = [...trendRows];
          for (const id of trends.pointIds ?? []) {
            const row = identifiers.get(id);
            const livePoint = live.find(item => number(item.pointId) === id);
            for (const point of curves.get(id)?.details ?? []) {
              history.push({ ...point, category: name, kind: '趋势曲线', pointId: id, name: row.name ?? livePoint?.name,
                unit: point.unit ?? livePoint?.unit });
            }
          }
          const { pointCount: points = null, abnormalCount: abnormal = null, unknownStatusCount: unknown = null } = realtime.stats;
          return {
            live, history, stats: { points, abnormal, unknown, trends: trends.stats.trends ?? null },
            issue: trendRows.some(row => !positiveId(row.pointId)) ? name + '部分趋势异常缺少有效测点编号' : null,
          };
        }

        function measurementSummary(source) {
          const { pointCount = null, selectedValue, normalCount = null, unknownCount = null } = source.stats;
          return selectedValue ? { pointCount, ...selectedValue, category: source.meta.name } : { pointCount, normalCount, unknownCount };
        }

        function environmentForRoom(source, room) {
          const normalize = value => String(value ?? '').replace(/\s/g, '');
          const roomName = normalize(room.name);
          const rows = (source.environment ?? []).map(({ value, addrId, addrName }) => ({
            ...value,
            // 通用平台地址可能同时包含异地测点，使用设备归属或完整泵房名称核验。
            roomVerified: addrId === room.addrId || normalize(addrName) === roomName || normalize(value.name).includes(roomName),
          }));
          return { rows, verified: rows.filter(row => row.roomVerified), unverified: rows.filter(row => !row.roomVerified).length };
        }

        const temperature = sensorTrends(temperaturePoints, temperatureTrends, curves, '温度');
        const vibration = sensorTrends(vibrationPoints, vibrationTrends, curves, '振动');
        const states = deviceStates(running, maintenance);
        const pumpTable = table('pumpConditions', '各泵实时工况', pumps);
        const valveTable = table('valveConditions', '阀门与管路到位状态', valves);
        const environmentRows = environmentForRoom(environment, room);
        const count = test => available(running) && states.status !== 'unverified' ? states.rows.filter(test).length : null;
        const amounts = table('cumulativeWaterAndPower', '累计排水与耗电', totals);
        const people = table('staffStatus', '人员状态', staff);
        const faults = table('roomFault', '泵房系统故障信号', roomFault, namedRows(roomFault.faults, roomFault.meta.name));
        const measurements = [level, pressure, flow].flatMap(source => namedRows(source.measurements, source.meta.name));
        const abnormalRows = namedRows(exceptions.events, exceptions.meta.name);
        const waterWarnings = namedRows(warnings.details, warnings.meta.name);
        const videoEvents = namedRows(video.events, video.meta.name);
        const events = [...waterWarnings, ...videoEvents, ...abnormalRows];
        const abnormal = rows => rows.filter(row => row.normal === false);
        const exceptionFields = ({ name, value, unit, upperLimit, lowerLimit, status, start, time }) =>
          ({ name, value, unit, upperLimit, lowerLimit, status, start, time });
        const roomEnvironment = environmentRows.verified.map(({ category, displayValue, unit, time }) => ({ category, displayValue, unit, time }));
        const flowRows = flow.measurements ?? [];
        const pipelineFlowM3PerHour = flowRows.every(row => /^m[³3]\/h$/i.test(row.unit ?? '')) ? sum(flowRows, 'value') : null;
        return pumpReport(context, {
          stats: {
            pumpCount: running.stats.pumpCount ?? null, running: running.stats.running ?? null, stopped: running.stats.stopped ?? null,
            unknown: running.stats.unknownDeviceStateCount ?? null, inMaintenance: available(maintenance) ? count(row => row.maintenance === true) : null,
            maintenanceUnknown: count(row => row.maintenance === null),
            standby: available(maintenance) ? count(row => row.runState === '停止' && row.maintenance === false) : null,
            roomFault: roomFault.stats.roomFault ?? null,
            totals: totals.stats.totals ?? null,
            waterLevel: measurementSummary(level), pressure: measurementSummary(pressure), flow: measurementSummary(flow),
            pipelineFlowM3PerHour,
            valves: valves.stats.valves ?? { checked: null, open: null, closed: null, conflicts: null, unknown: null },
            staff: staff.stats.staff ?? null,
            environmentCount: available(environment) ? roomEnvironment.length : null,
            environmentUnverified: available(environment) ? environmentRows.unverified : null,
            temperature: temperature.stats, vibration: vibration.stats, warnings: warnings.stats.warningRecords ?? null,
            videoAlerts: video.stats.events ?? null, exceptions: exceptions.stats.events ?? null,
          },
          samples: {
            deviceStates: smallTable(states.rows.map(({ device, runState, maintenanceLabel }) => ({ device, runState, maintenanceLabel }))),
            pumpConditions: smallTable(pumpTable.rows),
            environment: smallTable(roomEnvironment),
            waterWarnings: smallTable(waterWarnings.map(({ name, area, status, time }) => ({ name, area, status, time }))),
            temperatureAbnormal: smallTable(abnormal(temperature.live).map(row => exceptionFields({ ...row, name: [row.device, row.name].filter(Boolean).join(' '), value: row.displayValue }))),
            vibrationAbnormal: smallTable(abnormal(vibration.live).map(row => exceptionFields({ ...row, name: [row.device, row.name].filter(Boolean).join(' '), value: row.displayValue }))),
            realtimeExceptions: smallTable(abnormalRows.map(exceptionFields)),
          },
          issues: [temperature.issue, vibration.issue, states.reason,
            environmentRows.unverified ? '部分环境测点仅匹配到平台通用地址，未计入泵房环境测值' : null].filter(Boolean),
          tables: [
            states, amounts, { id: 'measurements', title: '泵房实时测值', rows: [...measurements, ...environmentRows.verified] },
            { id: 'pumpAndValveStatus', title: '水泵与阀门管路', rows: [pumps, valves].flatMap(source => namedRows(source.signals, source.meta.name)) },
            { id: 'sensorReadings', title: '设备温度与振动实时测点', rows: [...temperature.live, ...vibration.live] },
            { id: 'sensorTrends', title: '温振趋势异常与曲线记录', rows: [...temperature.history, ...vibration.history] },
            people, { id: 'warningEvents', title: '水灾预警、视频报警与实时异常', rows: events },
            pumpTable, valveTable,
            table('temperatureReadings', '设备温度明细', temperaturePoints, temperature.live),
            table('vibrationReadings', '设备振动明细', vibrationPoints, vibration.live),
            table('realtimeExceptions', '实时监测异常', exceptions, abnormalRows.map(exceptionFields)),
            faults,
            { id: 'environmentReadings', title: '环境测点与归属核验', rows: environmentRows.rows },
          ],
        });
      },
    },

    /* 25. 泵房历史报警 */
    {
      modelProjection: reportProjection,
      action: 'pump-alarm-history',
      desc: '统计泵房历史报警和故障。',
      url: '/internal/pump/pump-alarm-history',
      input: {
        pump_room: pumpRoomNameInput,
        addr_id: pumpRoomIdInput,
        start_date: pumpDateInput,
        end_date: pumpDateInput,
      },
      params: {
        pump_room: pumpRoomParam,
        addr_id: pumpRoomIdParam,
        start_date: '北京时间开始日期 YYYY-MM-DD，省略时从结束日期向前推三个月',
        end_date: pumpEndDateParam,
      },
      returns: {
        stats: '请求区间的报警和故障次数、分类数、最高频类别及其明细来源状态',
      },
      async fetch(fetchData, inputs) {
        return fetchPumpReport(fetchData, inputs, 'alarm', async (read, { addrId }, window) => {
          const params = { addrId, subSysId: 1009, bTime: window.bTime, eTime: window.eTime };
          const [trend, types] = await Promise.all([
            read('pump-exception-duration-stats', '报警故障趋势', params, 'room', 'requested'),
            read('pump-exception-type-stats', '报警故障分类统计', params, 'room', 'upstream'),
          ]);
          const leaders = types.leaders ?? [];
          const selected = leaders.find(row => positiveId(row.deviceClassId) && positiveId(row.propertyId));
          const detail = selected
            ? await read('pump-exception-detail', '最高频类别报警明细', {
              ...params, bDevClassId: selected.deviceClassId, cPropId: selected.propertyId,
            }, 'room', 'requested')
            : null;
          return { trend, types, leaders, selected, detail };
        });
      },
      transform(context) {
        const { trend, types, leaders, selected, detail } = context;
        const history = table('alarmTrend', '报警故障趋势', trend);
        const categories = table('alarmCategories', '报警故障分类统计', types);
        const details = table('alarmDetails', '最高频类别报警明细', detail);
        const detailStatus = detail?.meta.status ?? (types.stats.categoryOccurrences === 0 ? 'not-applicable' : 'unavailable');
        if (!detail) {
          details.status = detailStatus;
          details.reason = detailStatus === 'not-applicable' ? '分类中没有可补查的异常' : '未能核实最高频类别的编码或次数';
        }
        const { alarms = null, faults = null, actualAlarms = null, actualFaults = null,
          alarmCountPeak = null, faultCountPeak = null, alarmDurationPeak = null } = trend.stats;
        const { categoryCount = null, categoryOccurrences = null, categoryPeriod = null, topCategoryCount = null } = types.stats;
        return pumpReport(context, {
          stats: {
            alarms, faults, actualAlarms, actualFaults, alarmCountPeak, faultCountPeak, alarmDurationPeak,
            categoryCount, categoryOccurrences, categoryPeriod, topCategoryCount,
            topCategory: selected ?? null, detailCount: detail?.stats.detailCount ?? (detailStatus === 'not-applicable' ? 0 : null), detailStatus,
          },
          samples: {
            alarmCategories: smallTable(categories.rows),
            tiedCategories: smallTable(leaders.map(({ name, count }) => ({ name, count }))),
            alarmDetails: smallTable(details.rows),
          },
          tables: [history, categories, details],
        });
      },
    },

    /* 26. 泵房运行与能耗 */
    {
      modelProjection: reportProjection,
      action: 'pump-run-condition',
      desc: '统计泵房运行、能耗和排水。',
      url: '/internal/pump/pump-run-condition',
      input: {
        pump_room: pumpRoomNameInput,
        addr_id: pumpRoomIdInput,
        start_date: pumpDateInput,
        end_date: pumpDateInput,
      },
      params: {
        pump_room: pumpRoomParam,
        addr_id: pumpRoomIdParam,
        start_date: recentStartDateParam,
        end_date: pumpEndDateParam,
      },
      returns: {
        stats: '用电峰谷平时段运行时长、请求区间排水量和最新排水耗电及能耗比',
      },
      async fetch(fetchData, inputs) {
        return fetchPumpReport(fetchData, inputs, 'recent', async (read, { addrId }, window) => {
          const [peak, drainage, energy] = await Promise.all([
            read('pump-water-pump-peak-cut-analysis', '峰谷平运行', { addrId }),
            read('pump-pump-room-drainage-chart-analysis', '排水量趋势',
              { addrId, bTime: window.bTime, eTime: window.eTime }, 'room', 'requested'),
            read('pump-water-dump-analysis', '排水耗电与能耗比', { addrId }),
          ]);
          return { peak, drainage, energy };
        });
      },
      transform(context) {
        const { peak, drainage, energy } = context;
        const peakTable = table('peakValleyPeriods', '用电峰谷平时段运行时长', peak);
        return pumpReport(context, {
          stats: {
            drainageM3: drainage.stats.drainageM3 ?? null,
            peakSeconds: peak.stats.peakSeconds ?? { peak: null, valley: null, flat: null },
            peakHours: peak.stats.peakHours ?? { peak: null, valley: null, flat: null },
            latestEnergyRecord: energy.stats.latestEnergyRecord ?? null,
          },
          samples: { peakValleyPeriods: smallTable(peakTable.rows.map(({ device, peakHours, valleyHours, flatHours }) =>
            ({ device, peakHours, valleyHours, flatHours }))) },
          tables: [peakTable, table('drainageTrend', '排水量趋势', drainage), table('energyUse', '排水耗电与能耗比', energy)],
        });
      },
    },

    /* 27. 水泵开停工况 */
    {
      modelProjection: reportProjection,
      action: 'pump-start-stop-condition',
      desc: '统计水泵开停事件、运行次数和时长。',
      url: '/internal/pump/pump-start-stop-condition',
      input: {
        pump_room: pumpRoomNameInput,
        addr_id: pumpRoomIdInput,
        start_date: pumpDateInput,
        end_date: pumpDateInput,
      },
      params: {
        pump_room: pumpRoomParam,
        addr_id: pumpRoomIdParam,
        start_date: recentStartDateParam,
        end_date: pumpEndDateParam,
      },
      returns: {
        stats: '请求区间开停事件数，以及按上游周期汇总的运行次数和运行秒数',
      },
      async fetch(fetchData, inputs) {
        return fetchPumpReport(fetchData, inputs, 'recent', async (read, { addrId }, window) => {
          const [events, summary] = await Promise.all([
            read('pump-his-run-record', '水泵开停记录',
              { addrId, subSysId: 1009, devClassId: 843, cPropId: 11, bTime: window.bTime, eTime: window.eTime }, 'room', 'requested'),
            read('pump-water-pump-run-summary', '各泵运行汇总', { addrId }),
          ]);
          return { events, summary };
        });
      },
      transform(context) {
        const { events, summary } = context;
        const { events: eventCount = null, pairedIntervals = null } = events.stats;
        const { runCount = null, runSeconds = null, runHours = null, byMode = null } = summary.stats;
        const durations = table('runSummary', '各泵运行汇总', summary);
        return pumpReport(context, {
          stats: { events: eventCount, pairedIntervals, runCount, runSeconds, runHours, byMode },
          samples: { runSummary: smallTable(durations.rows) },
          tables: [table('runEvents', '水泵开停记录', events), durations,
            table('runIntervals', '已配对运行时间段', events, events.intervals ?? [])],
        });
      },
    },

    /* 28. 泵房设备运维 */
    {
      modelProjection: reportProjection,
      action: 'pump-maintenance-condition',
      desc: '统计泵房检验、维保和子系统故障。',
      url: '/internal/pump/pump-maintenance-condition',
      input: {
        pump_room: pumpRoomNameInput,
        addr_id: pumpRoomIdInput,
        year: z.number().int().min(1000).max(9999).optional(),
      },
      params: {
        pump_room: pumpRoomParam,
        addr_id: pumpRoomIdParam,
        year: '仅用于月度维保统计，可选四位年份，省略时沿用上游周期',
      },
      returns: {
        window: '空对象，检测检验、月度维保和故障库的周期以上游为准',
        stats: '本泵房检测检验记录数、月度维保次数与整个水泵子系统的故障库计数',
      },
      async fetch(fetchData, inputs) {
        return fetchPumpReport(fetchData, inputs, null, async (read, { addrId }) => {
          const [inspection, monthly, faults] = await Promise.all([
            read('pump-water-pump-inspection-info', '重大设备检测检验', { addrId }),
            read('pump-maintenance-monthly-stats', '设备定期日常维保', { addrId, year: inputs.year }, 'room', inputs.year ? 'requested' : 'upstream'),
            read('pump-fault-category-stats', '主排水子系统设备故障库', { subSysId: 1009 }, 'subsystem'),
          ]);
          return { inspection, monthly, faults };
        });
      },
      transform(context) {
        const { inspection, monthly, faults } = context;
        const inspections = table('inspections', '重大设备检测检验', inspection);
        const { inspections: inspectionCount = null, expiredInspections = null, inspectionValidityUnknown = null } = inspection.stats;
        const { maintenanceCount = null, actualMaintenanceCount = null } = monthly.stats;
        const { faultCount = null, faultCategoryCount = null, highestFaultCount = null, highestFaultCategoryCount = null } = faults.stats;
        return pumpReport(context, {
          stats: {
            inspections: inspectionCount, expiredInspections, inspectionValidityUnknown, maintenanceCount, actualMaintenanceCount,
            faultCount, faultCategoryCount, highestFaultCount, highestFaultCategoryCount, prohibitedEquipmentCheck: 'unavailable',
          },
          samples: { inspections: smallTable(inspections.rows), highestFaultCategories: smallTable(faults.top ?? []) },
          tables: [inspections, table('maintenanceMonthly', '设备定期日常维保', monthly), table('faultCategories', '主排水子系统设备故障库', faults)],
        });
      },
    },
  ],
};

export default pumpGroup;

// 只读目录使用同一份单项动作声明，内部综合动作由设备域直接执行。
export const PUMP_API_URLS = pumpGroup.methods
  .filter(({ method }) => method === 'GET' || method === 'POST')
  .map(({ url }) => url);

const waterPumpSum = pumpGroup.methods.find(({ action }) => action === 'pump-water-pump-sum');
export const PUMP_EXTRA_ENTRIES = [{
  url: waterPumpSum.url,
  name: '水泵累计排水与耗电',
  group: '设备监测.水泵.统计',
  action: 'GetWaterPumpSum',
  post: waterPumpSum.method === 'POST',
  params: [{ name: 'addrId', type: 'Int32', required: true, desc: '泵房区域编码' }],
}];

// ── 单项查询的参数与回包 ────────────────────────────────────────────────────

function definedParams(params) {
  return Object.fromEntries(Object.entries(params).filter(([, value]) => value !== undefined));
}

function validateRoomCode(value, key) {
  if (!/^[1-9]\d*$/.test(String(value ?? ''))) {
    return `需要从泵房列表解析出的正整数 ${key}`;
  }
}

function pumpRows(data) {
  if (Array.isArray(data) || Array.isArray(data?.rows)) return rowsOf(data);
  if (data == null) return [];
  for (const key of ['Data', 'data']) {
    if (Array.isArray(data[key])) return data[key];
  }
  if (data.Data && typeof data.Data === 'object') return pumpRows(data.Data);
  if (data.ResultData) return pumpRows(data.ResultData);
  if (typeof data === 'object') return rowsOf(data);
  throw new Error('水泵接口返回结构不可识别');
}

export function pumpEnvelope(data, _params, meta) {
  const rows = pumpRows(data);
  const total = Number(data?.total ?? data?.Total ?? rows.length);
  const pages = Number(data?.pageCount ?? data?.PageCount ?? 1);
  const truncated = !Number.isSafeInteger(total) || total !== rows.length || !Number.isSafeInteger(pages) || pages > 1;
  return pumpTableView({
    rows, total: Math.max(total, rows.length), truncated,
    ...(meta?.missingSourceTable ? { dataAvailability: 'missing-source-table', truncated: true } : {}),
  });
}

function pumpTableView(table) {
  const { rows } = table;
  return {
    ...table,
    view: 'pump-data',
    columns: rows.length ? Object.keys(rows[0] ?? {}) : ['value'],
    note: '接口统计周期以源数据为准；未提供起止日期的接口不能解释为用户任意指定的日期范围。',
  };
}

/** 分页在数据层完成后才生成快照，任何页失败都不能发布完整结果。 */
export async function fetchAllPumpPoints(fetchData, params) {
  const rows = [];
  const seen = new Set();
  let expected;
  let pageCount = 1;
  for (let page = 1; page <= pageCount; page++) {
    if (page > 1000) return { error: 'pump_paging_limit' };
    const result = await fetchData(pointDataUrl, { ...params, pageIndex: page, pageSize: 10000 });
    if (result.error) return result;
    const data = result.data;
    const batch = pumpRows(data);
    const total = Number(data?.total ?? data?.Total ?? batch.length);
    pageCount = Number(data?.pageCount ?? data?.PageCount ?? Math.max(1, Math.ceil(total / 10000)));
    // 上游空表可返回 pageCount=0，这仍是有效空集。
    if (pageCount === 0 && total === 0 && batch.length === 0) pageCount = 1;
    if (!Number.isSafeInteger(total) || total < 0 || !Number.isSafeInteger(pageCount) || pageCount < 1) {
      return { error: 'pump_invalid_paging' };
    }
    if (expected !== undefined && expected !== total) return { error: 'pump_paging_changed' };
    expected = total;
    const fingerprint = JSON.stringify(batch);
    if (pageCount > 1 && (!batch.length || seen.has(fingerprint))) return { error: 'pump_paging_repeated' };
    seen.add(fingerprint);
    rows.push(...batch);
    if (result.upstreamMeta?.missingSourceTable) return { error: 'pump_missing_source' };
  }
  if (rows.length !== expected) return { error: 'pump_incomplete_rows' };
  return { data: { rows, total: rows.length, pageCount: 1 } };
}

function resolveRoom(entries, { pump_room, addr_id }) {
  const clean = value => String(value ?? '').toLowerCase().replace(/\s/g, '');
  const rooms = [...new Map(entries.map(room => [room.addrId + ':' + clean(room.name), room])).values()];
  const query = clean(pump_room);
  const exact = query ? rooms.filter(room => clean(room.name) === query) : [];
  const named = exact.length ? exact : rooms.filter(room => clean(room.name).includes(query));
  const matches = addr_id ? named.filter(room => room.addrId === addr_id) : named;
  if (matches.length === 1) return matches[0];
  if (!matches.length) throw new Error('未找到匹配的泵房，请核对泵房名称和编码');
  const options = matches.slice(0, 20).map(room => `${room.name}（${room.addrId}）`).join('、');
  throw new Error(`泵房不唯一，请明确选择：${options}${matches.length > 20 ? '等，可查询完整泵房列表' : ''}`);
}

const dayMs = 86_400_000;
const beijing = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' });
const dateOnly = milliseconds => new Date(milliseconds).toISOString().slice(0, 10);
const midnight = day => Date.parse(`${day}T00:00:00Z`);
const validDay = day => /^\d{4}-\d{2}-\d{2}$/.test(day) && Number.isFinite(midnight(day)) && dateOnly(midnight(day)) === day;

function dateRange({ start_date, end_date }, now, alarm) {
  const endDate = end_date || beijing.format(now);
  if (!validDay(endDate)) throw new Error('结束日期须为有效的 YYYY-MM-DD');
  const end = midnight(endDate);
  let startDate = start_date;
  if (!startDate && alarm) {
    const day = new Date(end);
    const originalDay = day.getUTCDate();
    day.setUTCDate(1);
    day.setUTCMonth(day.getUTCMonth() - 3);
    const lastDay = new Date(Date.UTC(day.getUTCFullYear(), day.getUTCMonth() + 1, 0)).getUTCDate();
    day.setUTCDate(Math.min(originalDay, lastDay));
    startDate = dateOnly(day.getTime());
  }
  startDate ||= dateOnly(end - 30 * dayMs);
  if (!validDay(startDate) || startDate > endDate) throw new Error('开始日期须为有效的 YYYY-MM-DD 且不晚于结束日期');
  if (end - midnight(startDate) > 366 * dayMs) throw new Error('查询范围超过366天，请分段查询');
  return { startDate, endDate, bTime: `${startDate} 00:00:00`, eTime: `${dateOnly(end + dayMs)} 00:00:00`, timezone: 'Asia/Shanghai' };
}

const statuses = { ready: '已读取', empty: '无记录', incomplete: '来源不完整', unverified: '区间未核实' };
const scopes = { mine: '当前矿井', room: '本次泵房', subsystem: '主排水子系统', point: '所选测点' };
const periods = { realtime: '实时记录', requested: '本次请求区间', upstream: '上游口径' };

// 单项动作保存原始明细。综合动作读取同一次 transform 产生的结构化事实。
const pumpEvidence = Symbol('pumpEvidence');

function pumpTransform(analyze, { scope = 'room', period = 'upstream', event = false, yearly = false, envelope = pumpEnvelope } = {}) {
  return (data, params = {}, upstreamMeta) => {
    const result = envelope(data, params, upstreamMeta);
    const source = verifyPumpSource(result, params, { scope, period, event, yearly });
    const facts = source.rows ? analyze?.(source, params) : null;
    const { status, reason, rowCount, earliest, latest } = source.meta;
    const stats = { status, period: periods[source.meta.period], records: rowCount, earliest, latest, ...(reason ? { reason } : {}), ...facts?.stats };
    const response = { ...result, truncated: result.truncated || status === 'incomplete', stats };
    Object.defineProperty(response, pumpEvidence, { value: { ...source, ...facts, stats } });
    return response;
  };
}

function recordTime(row, period, event, yearly) {
  if (period === 'realtime') return sourceTime(row.ValueTime ?? row.WarnTime);
  if (event) return sourceTime(row.BTime);
  if (yearly) {
    const match = /^(\d{4})[-/年](\d{1,2})(?:月)?$/.exec(String(row.Month ?? ''));
    if (match) return sourceTime(match[1] + '-' + match[2].padStart(2, '0') + '-01');
  }
  return sourceTime(row.ValueTime ?? row.StaTime ?? row.StaTimeStr ?? row.BTime ?? row.STime ?? row.InspectionDate ?? row.MaintenanceDate);
}

function inPumpPeriod(row, time, start, end, event) {
  if (!time) return false;
  const timestamp = value => value.length === 10 ? value + ' 00:00:00' : value;
  if (end && (end.length === 10 ? time.slice(0, 10) > end : timestamp(time) >= end)) return false;
  if (!start || timestamp(time) >= timestamp(start)) return true;
  // 报警可以始于窗口之前，结束时间须证明与窗口重叠。
  const eventEnd = event ? sourceTime(row.ETime) : null;
  return Boolean(eventEnd && timestamp(eventEnd) >= timestamp(start));
}

function verifyPumpSource(data, params, { scope, period, event, yearly }) {
  const startParam = params.bTime ?? params.sTime ?? params.beginTime;
  const endParam = params.eTime ?? params.endTime;
  const start = sourceTime(startParam), end = sourceTime(endParam);
  const hasWindow = Boolean(startParam || endParam);
  const meta = {
    scope, period: yearly && params.year ? 'requested' : period === 'requested' && !hasWindow ? 'upstream' : period,
    status: 'incomplete', rowCount: null, earliest: null, latest: null,
  };
  const missing = reason => ({ rows: null, meta: { ...meta, reason } });
  const { rows } = data;
  if (data.truncated || !Array.isArray(rows) || data.total !== rows.length ||
      !rows.every(row => row && typeof row === 'object' && !Array.isArray(row) && Object.keys(row).length > 0)) {
    return missing(data.dataAvailability === 'missing-source-table' ? '上游缺少源表' : '来源缺失、分页截断或返回记录结构异常');
  }
  const requestedPoints = String(params.pointIds ?? '').trim();
  if (scope === 'point' && requestedPoints) {
    const pointIds = new Set(requestedPoints.split(',').map(Number));
    if (rows.some(row => row.PointId != null && !pointIds.has(Number(row.PointId)))) return missing('返回记录包含其他测点');
  }
  const room = params.addrId ?? params.addrIds;
  const expectedRoom = number(Array.isArray(room) ? room[0] : room);
  if (scope === 'room' && positiveId(expectedRoom) && rows.some(row => {
    const reportedRoom = row.AddrId ?? row.addrId;
    return positiveId(reportedRoom) && Number(reportedRoom) !== expectedRoom;
  })) return missing('返回记录包含其他区域');

  const invalidWindow = (startParam && !start) || (endParam && !end);
  meta.status = rows.length ? 'ready' : 'empty';
  for (const row of rows) {
    const time = recordTime(row, period, event, yearly);
    if (time && (!meta.earliest || time < meta.earliest)) meta.earliest = time;
    if (time && (!meta.latest || time > meta.latest)) meta.latest = time;
    const outsideYear = yearly && params.year && Number(time?.slice(0, 4)) !== Number(params.year);
    if (outsideYear || (period === 'requested' && hasWindow && (invalidWindow || !inPumpPeriod(row, time, start, end, event)))) {
      meta.status = 'unverified';
      meta.reason = invalidWindow ? '请求日期无法核验，明细按实际范围展示'
        : time ? '返回日期与请求区间不一致，明细按实际范围展示' : '来源缺少可核验的统计日期';
    }
  }
  meta.rowCount = rows.length;
  return { rows, meta };
}

async function readSource(fetchData, action, name, params, scope, period) {
  const adapter = pumpGroup.methods.find((method) => method.action === action);
  const actual = adapter.mapParams(params);
  const meta = {
    action, name, scope, period, url: adapter.url, method: adapter.method,
    status: 'incomplete', queriedAt: new Date().toISOString(), rowCount: null, earliest: null, latest: null,
  };
  const missing = reason => ({ rows: null, stats: {}, meta: { ...meta, reason } });
  const invalid = adapter.validateParams?.(params);
  if (invalid) throw new Error(invalid);

  try {
    const response = adapter.fetch ? await adapter.fetch(fetchData, actual) : await fetchData(adapter.url, actual, action);
    if (response.error) {
      return missing(response.error === 'pump_missing_source' ? '上游缺少源表' : '上游查询失败或无法取得完整分页');
    }
    const data = await adapter.transform(response.data, params, response.upstreamMeta);
    const facts = data[pumpEvidence];
    if (!facts) return missing('水泵接口未返回可复用的加工结果');
    return { ...facts, meta: { ...meta, ...facts.meta } };
  } catch (error) {
    if (error?.name === 'AbortError') throw error;
    return missing('读取上游数据失败或返回结构异常');
  }
}

async function fetchPumpReport(fetchData, inputs, period, query) {
  try {
    const now = new Date();
    const businessDate = beijing.format(now);
    const window = period ? dateRange(inputs, now, period === 'alarm') : null;
    const dictionary = await readSource(fetchData, 'pump-water-pump-room-combox', '主排水泵房名录', {}, 'mine', 'upstream');
    if (!dictionary.rows) throw new Error('无法核验泵房范围。' + dictionary.meta.reason);
    const room = resolveRoom(dictionary.rows, inputs);

    const reads = [];
    const read = (action, name, params, scope = 'room', sourcePeriod = 'upstream') => {
      const result = readSource(fetchData, action, name, params, scope, sourcePeriod);
      reads.push(result);
      return result;
    };
    const data = await query(read, room, window);
    const entries = (await Promise.all(reads)).map(({ meta }) => meta);
    if (entries.every(item => item.status === 'incomplete')) {
      throw new Error('该泵房的业务来源均未取得完整结果，请核查上游接口');
    }

    return { data: { ...data, room, asOf: now.toISOString(), businessDate, window: window ?? {}, dictionary: dictionary.meta, entries } };
  } catch (error) {
    if (error?.name === 'AbortError') throw error;
    return { error: 'pump_query_failed', message: error.message };
  }
}

function pumpReport({ room, asOf, businessDate, window, dictionary, entries }, { stats, tables, samples, issues = [] }) {
  const reasons = [...issues, ...entries.flatMap(item => item.reason ? [`${item.name}：${item.reason}`] : [])];
  const latest = entries.reduce((time, item) => item.latest && (!time || item.latest > time) ? item.latest : time, null);
  const sources = [dictionary, ...entries].map(item => ({
    ...item, statusLabel: statuses[item.status], scopeLabel: scopes[item.scope], periodLabel: periods[item.period],
    complete: item.status === 'ready' || item.status === 'empty',
  }));
  const sourceSummary = Object.fromEntries(sources.filter(item => item.scope !== 'point').map(item => [item.name, {
    status: item.status, complete: item.complete, scope: item.scopeLabel, period: item.periodLabel,
    rows: item.rowCount, earliest: item.earliest, latest: item.latest, ...(item.reason ? { reason: item.reason } : {}),
  }]));
  const attachments = Object.fromEntries(tables.map((table, i) => ['table:' + i, {
    id: table.id, title: table.title, rows: table.rows.length, status: table.status ?? null,
    exportable: table.rows.length > 0 && (table.source?.complete ?? reasons.length === 0),
  }]));
  return {
    room, asOf, businessDate, window, stats,
    tables, sources, sourceSummary, samples, attachments,
    quality: { issueCount: reasons.length, reasons: reasons.slice(0, 4).join('；'), latestSourceTime: latest },
    truncated: reasons.length > 0,
  };
}

function number(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value !== 'string' || !value.trim()) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function positiveId(value) {
  const parsed = number(value);
  return Number.isSafeInteger(parsed) && parsed > 0;
}

function switchValue(value) {
  const code = typeof value === 'boolean' ? Number(value) : number(value);
  return code === 0 || code === 1 ? code : null;
}

function sourceTime(value) {
  if (typeof value !== 'string') return null;
  const time = value.trim().replace('T', ' ');
  const match = /^(\d{4}-\d{2}-\d{2})(?: (\d{2}):(\d{2}):(\d{2})(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?)?$/.exec(time);
  if (!match) return null;
  const [, day, hours, minutes, seconds] = match;
  const parsed = new Date(day + 'T00:00:00Z');
  if (!Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== day ||
      Number(hours) > 23 || Number(minutes) > 59 || Number(seconds) > 59) return null;
  if (hours && /(?:Z|[+-]\d{2}:?\d{2})$/.test(time)) {
    const timestamp = Date.parse(time.replace(' ', 'T'));
    if (!Number.isFinite(timestamp)) return null;
    return new Date(timestamp + 8 * 3600_000).toISOString().slice(0, 19).replace('T', ' ');
  }
  return time;
}

function eventMillis(value) {
  const time = sourceTime(value);
  return time?.includes(' ') ? Date.parse(time.replace(' ', 'T') + '+08:00') : NaN;
}

const rangeVerified = source => source?.meta.status === 'ready' || source?.meta.status === 'empty';
const deviceName = row => row.DeviceSName ?? row.DevSName ?? row.Name ?? null;
const deviceKey = row => positiveId(row.DeviceId ?? row.DevId) ? String(Number(row.DeviceId ?? row.DevId)) : null;

function smallTable(rows) {
  return rows.length <= 10 && rows.every(row => Object.values(row).every(value => typeof value !== 'string' || value.length <= 120))
    ? rows : null;
}

function sum(rows, field, empty = null) {
  if (rows.some(row => !Number.isFinite(row[field]))) return null;
  return rows.length ? rows.reduce((total, row) => total + row[field], 0) : empty;
}

const nonnegative = value => {
  const parsed = number(value);
  return parsed !== null && parsed >= 0 ? parsed : null;
};
const hours = seconds => seconds == null ? null : Number((seconds / 3600).toFixed(2));

function table(id, title, source, rows = source?.details ?? []) {
  const meta = source?.meta;
  return {
    id, title, total: rows.length, rows,
    status: meta?.status ?? 'incomplete',
    reason: meta?.reason ?? null,
    ...(meta ? { source: { ...meta, tool: 'equipment', domain: 'equipment', complete: rangeVerified(source) } } : {}),
  };
}

const byDate = (a, b) => (a.date ?? '').localeCompare(b.date ?? '');

const valueStatuses = { 0: '无监测值', 1: '正常', 10: '预警', 11: '上限预警', 12: '下限预警', 20: '报警', 21: '上限报警', 22: '下限报警', 30: '断电', 31: '上限断电', 32: '下限断电' };
const alarmStatuses = { 200: '无值', 201: '正常', 210: '预警', 220: '报警', 230: '断电', 240: '故障' };
const sourceValueTime = row => sourceTime(row.ValueTime);
const hasNoValue = row => number(row.ValueStatusId) === 0 || number(row.AlarmLevel) === 200;

function measurement(row, category) {
  return {
    category,
    name: row.Name ?? row.DeviceSName ?? row.PointAddrName,
    value: hasNoValue(row) ? null : number(row.Value),
    displayValue: hasNoValue(row) ? null : row.ShowText ?? row.Value,
    unit: row.Unit, upperLimit: row.UAlarm, lowerLimit: row.DAlarm,
    status: row.StatusTxt || row.ValueStatusName || valueStatuses[number(row.ValueStatusId)] || alarmStatuses[number(row.AlarmLevel)] || '未知', time: sourceValueTime(row),
  };
}

function sensor(row, category) {
  const level = number(row.AlarmLevel);
  const valueStatus = number(row.ValueStatusId);
  const normal = hasNoValue(row) ? null : level === 201 || level == null && valueStatus === 1 ? true
    : level >= 210 || valueStatus >= 10 ? false : null;
  return {
    ...measurement(row, category),
    area: row.PointAddrName, device: [row.DeviceSName ?? row.DevSName, row.ComponentSName].filter(Boolean).join(''),
    name: row.SName ?? row.PropName ?? row.Name, group: row.Group, property: row.PropName ?? row.CPropId,
    normal, pointId: row.PointId,
  };
}

function operationalValue(row, field) {
  return hasNoValue(row) || number(row.AlarmLevel) >= 220 ? null : switchValue(row[field] ?? row.Value);
}

function event(row) {
  return {
    name: row.Name ?? row.DeviceSName ?? row.WarnName, area: row.PointAddrName ?? row.AddrName ?? row.AreaName,
    status: row.StatusTxt ?? row.ValueStatusName ?? row.LevelName ?? row.WLevelName ?? row.SLevelName ?? row.WLevel ?? row.SLevel,
    value: row.ShowText ?? row.Value, unit: row.Unit, upperLimit: row.UAlarm, lowerLimit: row.DAlarm,
    description: row.WarnDesc ?? row.WarnInfo ?? row.Description ?? row.Content,
    time: sourceTime(row.ValueTime ?? row.WarnTime), start: sourceTime(row.StatusSTime ?? row.BTime), raw: row,
  };
}
