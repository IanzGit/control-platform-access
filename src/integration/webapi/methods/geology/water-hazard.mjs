import { z } from 'zod';
import { warningStatus } from '../disaster/disaster-warning.mjs';

/**
 * 水害和水文监测只读动作。
 *
 * 输入为按动作需要的 PointId、时间区间、事件类型或钻孔 ID；取数以上游当前矿井为准，不按 unitId 过滤。
 * 原始取数保留上游行、总记录数和截断状态，统计动作复用这些数据生成指标与附表。
 * 管控平台连接、调用授权和快照归属统一由 control-platform-access 负责。
 */

// 当前目录尚未覆盖的接口逐条精确放行，不按路径前缀扩大范围。
export const WATER_HAZARD_EXACT_URLS = [
  '/Base/Dev_HisStaRecord/QueryChartData',
  '/Others/HdyGeololgy/Hdy_PumpTestResult_Data',
  '/Others/TransGeololgy/DrillIndex_Data',
  '/Others/TransGeololgy/DrillData_Data',
];

// 这三个已实测的只读动作不以后缀 Get/Query 命名，逐 URL 审核开放，不扩大动作名称规则。
export const WATER_HAZARD_REVIEWED_READ_URLS = [
  '/Others/HdyGeololgy/Hdy_PumpTestResult_Data',
  '/Others/TransGeololgy/DrillIndex_Data',
  '/Others/TransGeololgy/DrillData_Data',
];

function positive(value, name) {
  const number = Number(value);
  if (!Number.isSafeInteger(number) || number <= 0) {
    throw new Error(`${name} 必须是正整数 ID`);
  }
  return number;
}

function pointIds(value) {
  const ids = String(value ?? '')
    .split(',')
    .map(id => id.trim())
    .filter(Boolean);
  if (!ids.length || ids.some(id => !/^[1-9]\d*$/.test(id))) {
    throw new Error('pointIds 必须为数字 PointId');
  }
  return [...new Set(ids)].join(',');
}

function timestamp(value, name) {
  const text = String(value ?? '');
  const valid = /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}(?:\.\d{1,7})?$/.test(text) &&
    Number.isFinite(Date.parse(text.slice(0, 19).replace(' ', 'T')));
  if (!valid) {
    throw new Error(`${name} 必须为有效的平台日期时间`);
  }
  return text;
}

function range(params) {
  const bTime = timestamp(params.startTime, 'startTime');
  const eTime = timestamp(params.endTime, 'endTime');
  if (bTime >= eTime) {
    throw new Error('startTime 必须早于 endTime');
  }
  return { bTime, eTime };
}

/** 所有动作共用的完整性校验；不做展示行裁剪。 */
function waterTable(data, _params = {}, meta = {}) {
  if (!data || !Array.isArray(data.rows)) {
    throw new Error('水害上游数据表格式错误');
  }

  const rows = data.rows;
  const declared = Number(data.total);
  if (!Number.isSafeInteger(declared) || declared < 0) {
    throw new Error('水害上游总记录数无效');
  }

  const truncated = declared !== rows.length ||
    Number(data.pageCount) > 1 ||
    meta.missingSourceTable === true;
  return {
    total: declared,
    returned: rows.length,
    truncated,
    rows,
    ...(truncated
      ? {
          notes: [
            '上游结果不完整，不能按当前返回直接计算全量指标；时间区间查询应缩小范围后重取。',
          ],
        }
      : {}),
  };
}

const hydrologySubsystem = 1025;
const waterDisaster = 1;
const warningLevels = ['正常（无预警）', '蓝色预警', '黄色预警', '橙色预警', '红色预警'];

export const waterHazardGroup = {
  domain: 'geology',
  methods: [
    {
      action: 'water-realtime-list',
      desc: '水文监测实时测点完整列表，使用 GetPointRealData2 标准状态口径',
      url: '/Monitor/MReal/GetPointRealData2',
      params: {
      },
      mapParams: params => ({
        subSysId: hydrologySubsystem,
        devicePropImportance: '0,1,2,3',
        addrTypeIds: '',
        filterTxt: '',
        pointIds: '',
        addrId: -1,
        sLevel: -1,
      }),
      transform: waterTable,
      returns: {
        total: '上游声明的实时测点总数',
        rows: '完整实时测点原始行，含设备分类、状态、监测值、单位和采集时间',
        truncated: 'true 表示实时测点不完整，禁止用于全量统计',
      },
    },
    {
      action: 'water-point-realtime',
      desc: '指定测点的实时读数，不使用水文全量列表的重要度过滤',
      url: '/Monitor/MReal/GetPointRealData2',
      params: {
        pointIds: '数字 PointId，多个用英文逗号分隔',
      },
      mapParams: params => ({
        pointIds: pointIds(params.pointIds),
        addrTypeIds: '',
        filterTxt: '',
        devicePropImportance: '',
      }),
      transform: waterTable,
      returns: {
        total: '上游声明的指定测点记录总数',
        rows: '指定测点的实时原始记录',
        truncated: 'true 表示实时读数不完整',
      },
    },
    {
      action: 'water-point-definitions',
      desc: '水害分析使用的完整测点定义及设备、单位和地址字段',
      url: '/Monitor/MPoint/GetPointInfo',
      params: {
        subSysId: '业务子系统 ID',
      },
      mapParams: params => ({
        subSysId: positive(params.subSysId, 'subSysId'),
        filterTxt: '',
        pointIds: '',
      }),
      transform: waterTable,
      returns: {
        total: '上游声明的测点定义总数',
        rows: '完整测点定义，保留 PointId、编码、名称、子系统、设备、单位和地址字段',
        truncated: 'true 表示测点定义不完整，禁止据此核验可信测点绑定',
      },
    },
    {
      action: 'water-realtime-warnings',
      desc: '水害实时预警结果，含正常和等级未知记录',
      url: warningStatus.url,
      method: 'GET',
      params: {},
      mapParams: () => warningStatus.mapParams({
        addrId: -1,
        disasterFlag: waterDisaster,
        wTypeId: -1,
        wLevel: -1,
        isThanwLevel: 'false',
        unShowdisasterFlag: 64,
        warnRiskFlag: '',
      }),
      transform(data, params, meta) {
        const table = warningStatus.transform(data, params, meta);
        return { ...table, ...(table.truncated ? {
          notes: ['上游实时预警明细不完整，不能按当前返回直接计算全量指标。'],
        } : {}) };
      },
      returns: {
        total: '上游声明的水害实时预警结果总数，包含正常状态',
        rows: '完整实时预警原始行，保留地点、类型、等级和时间字段',
        truncated: 'true 表示实时预警结果不完整',
      },
    },
    {
      action: 'water-run-record',
      desc: '指定测点历史运行记录；截断由调用方按时间继续拆分',
      url: '/Monitor/MHis/GetRunRecord',
      params: {
        pointIds: '数字 PointId',
        startTime: '开始时间（含）',
        endTime: '结束时间（不含）',
      },
      mapParams: params => ({
        pointIds: pointIds(params.pointIds),
        ...range(params),
      }),
      transform: waterTable,
      returns: {
        total: '请求区间内的上游运行记录总数',
        rows: '指定测点在请求区间内的运行记录原始行',
        truncated: 'true 表示区间被截断，调用方必须缩小时间范围后重取',
      },
    },
    {
      action: 'water-history-exceptions',
      desc: '水文测点报警或设备故障历史，保留事件区间',
      url: '/Monitor/MHis/GetPointHisExRecord',
      params: {
        kind: 'alarm 报警或 fault 设备故障',
        startTime: '开始时间（含）',
        endTime: '结束时间（不含）',
      },
      mapParams: params => {
        if (!['alarm', 'fault'].includes(params.kind)) {
          throw new Error('kind 必须为 alarm 或 fault');
        }

        const common = {
          subSysId: hydrologySubsystem,
          mValueTypeId: -1,
          addrId: -1,
          filterTxt: '',
          ...range(params),
        };
        return params.kind === 'alarm'
          ? {
              ...common,
              addrTypeIds: -1,
              pointId: '',
              statusIds: '',
              conDebug: 1,
              statusLevels: '210,220,230',
            }
          : {
              ...common,
              addrTypeIds: '',
              pointId: -1,
              statusIds: '100,115',
              statusLevels: 240,
              minLen: '',
              maxLen: '',
            };
      },
      transform: waterTable,
      returns: {
        total: '请求区间内的报警或设备故障记录总数',
        rows: '历史异常原始行，保留事件起止、测点、状态、等级和期间极值',
        truncated: 'true 表示异常记录不完整，必须缩小时间范围后重取',
      },
    },
    {
      action: 'water-area-warning-history',
      desc: '水害区域历史预警，保留事件区间和控制状态',
      url: '/Synth/Disaster/GetDWarnHisWarnRecordV1',
      method: 'GET',
      params: {
        minLevel: '最低预警等级，默认1',
        startTime: '开始时间（含）',
        endTime: '结束时间（不含）',
      },
      mapParams: params => {
        const minLevel = params.minLevel === undefined
          ? 1
          : positive(params.minLevel, 'minLevel');
        if (minLevel > 4) {
          throw new Error('minLevel 必须在1至4之间');
        }

        return {
          areaId: -1,
          disasterFlag: waterDisaster,
          wLevel: minLevel,
          ctrlFlag: -1,
          isThanwLevel: 'true',
          wTypeId: 1,
          ...range(params),
        };
      },
      transform: waterTable,
      returns: {
        total: '请求区间内的区域历史预警记录总数',
        rows: '区域历史预警原始行，保留事件、地点、等级、起止时间和控制状态',
        truncated: 'true 表示区域历史预警不完整，必须缩小时间范围后重取',
      },
    },
    {
      action: 'water-raw-history',
      desc: '指定测点原始历史曲线，显式保留重复采样',
      url: '/Base/Dev_HisRecord/QueryChartData',
      params: {
        pointIds: '数字 PointId',
        startTime: '开始时间（含）',
        endTime: '结束时间（不含）',
      },
      mapParams: params => {
        const { bTime, eTime } = range(params);
        return {
          pointIds: pointIds(params.pointIds),
          isFilterRepeatRecord: 'false',
          beginTime: bTime,
          endTime: eTime,
        };
      },
      transform: waterTable,
      returns: {
        total: '请求区间内的原始采样记录总数',
        rows: '原始采样行，保留重复时间戳、测点、监测值、有效标记和采集时间',
        truncated: 'true 表示原始采样不完整，必须缩小时间范围后重取',
      },
    },
    {
      action: 'water-hourly-history',
      desc: '指定测点小时统计曲线，cycleFlag=3',
      url: '/Base/Dev_HisStaRecord/QueryChartData',
      params: {
        pointIds: '数字 PointId',
        startTime: '开始时间（含）',
        endTime: '结束时间（不含）',
      },
      mapParams: params => {
        const { bTime, eTime } = range(params);
        return {
          pointIds: pointIds(params.pointIds),
          cycleFlag: 3,
          beginTime: bTime,
          endTime: eTime,
        };
      },
      transform: waterTable,
      returns: {
        total: '请求区间内的小时统计记录总数',
        rows: '小时统计原始行，保留统计时间、最大值、最小值、平均值及极值时间',
        truncated: 'true 表示小时统计不完整，必须缩小时间范围后重取',
      },
    },
    {
      action: 'water-warning-areas',
      desc: '水害预警区域定义目录',
      url: '/Synth/Disaster/GetDWarnAreaInfo',
      params: {
      },
      mapParams: params => ({
        disasterFlag: waterDisaster,
        filter: '',
      }),
      transform: waterTable,
      returns: {
        total: '上游声明的水害预警区域定义总数',
        rows: '完整区域定义，保留 ReName、AddrId 和 UnitId 等目录字段',
        truncated: 'true 表示区域定义目录不完整',
      },
    },
    {
      action: 'water-working-faces',
      desc: '水害地点目录所需工作面身份、编码、名称和开采状态',
      url: '/MasterData/FaceInfo/GetWorkingFaceInfo',
      params: {
      },
      mapParams: params => ({
        conTxt: '',
        status: '',
      }),
      transform: waterTable,
      returns: {
        total: '上游声明的采煤工作面总数',
        rows: '完整工作面目录行，保留 AddrId、编码、名称、开采状态、采区和煤矿字段',
        truncated: 'true 表示工作面目录不完整，禁止据此确认顶板分析目标',
      },
    },
    {
      action: 'water-pump-tests',
      desc: '顶板静态分析使用的抽水试验成果',
      url: '/Others/HdyGeololgy/Hdy_PumpTestResult_Data',
      params: {
      },
      mapParams: params => ({
      }),
      transform: waterTable,
      returns: {
        total: '上游声明的抽水试验成果记录总数',
        rows: '完整抽水试验成果及明细字段，供顶板富水性和保护层厚度计算使用',
        truncated: 'true 表示抽水试验成果不完整，禁止生成静态分区结论',
      },
    },
    {
      action: 'water-drill-index',
      desc: '顶板静态分析使用的钻孔索引和坐标',
      url: '/Others/TransGeololgy/DrillIndex_Data',
      params: {
      },
      mapParams: params => ({
        conTxt: '',
      }),
      transform: waterTable,
      returns: {
        total: '上游声明的钻孔索引总数',
        rows: '完整钻孔索引，保留钻孔 ID、编号和平面坐标等字段',
        truncated: 'true 表示钻孔索引不完整，禁止据此关联抽水试验样点',
      },
    },
    {
      action: 'water-drill-geology',
      desc: '指定钻孔的逐层地质编录',
      url: '/Others/TransGeololgy/DrillData_Data',
      params: {
        drillId: '钻孔索引返回的数值 ID',
      },
      mapParams: params => ({
        drillId: positive(params.drillId, 'drillId'),
        drillNumder: '',
      }),
      transform: waterTable,
      returns: {
        total: '指定钻孔的地质编录记录总数',
        rows: '指定钻孔的完整逐层编录原始行，保留煤层、岩性和真厚度等字段',
        truncated: 'true 表示地质编录不完整，相关样点不得进入静态计算',
      },
    },
    // 内部标识用于统计快照。实际取数复用上面的只读动作。
    {
      action: 'water-monitoring-stats',
      desc: '统计水文测点按所属设备及监测量的分布、测点实时状态和非正常测点明细。',
      url: '/internal/hydrology/water-monitoring-stats',
      params: {},
      input: {},
      async fetch(fetchData) {
        const asOf = new Date().toISOString();
        const read = createWaterReader(fetchData, asOf);
        const { value: rows, source } = await read('water-realtime-list', '水文测点实时监测', {});
        return { data: { asOf, rows, source } };
      },
      transform({ asOf, rows, source }) {
        function increment(counts, key, label) {
          const counter = counts.get(key) ?? { label, count: 0 };
          counter.count++;
          counts.set(key, counter);
        }

        function distribution(groups) {
          const result = new Map();
          for (const { label, count } of groups) result.set(label, (result.get(label) ?? 0) + count);
          return Object.fromEntries(result);
        }

        function countTable(title, groups, total, source) {
          return factTable(title, ['label', 'count'], [...groups, { label: '合计', count: total }], [source]);
        }

        function monitoringFacts(rows) {
          const points = onlyRows(rows, row => {
            if (integer(row.SubSysId, 'SubSysId') !== hydrologySubsystem) throw new Error('实时测点子系统冲突');
            return integer(row.PointId, 'PointId');
          }, '实时监测');
          const quantities = new Map();
          const devices = new Map();
          const statuses = new Map();
          const abnormal = [];
          let latestTime = null;
          let latestKey = '';
          for (const row of points) {
            const quantity = text(row.ValueTypeName) ?? '类型未提供';
            const device = text(row.PDeviceName) ?? '设备分类未提供';
            increment(quantities, row.ValueTypeId == null ? quantity : integer(row.ValueTypeId, 'ValueTypeId', 0), quantity);
            increment(devices, row.PDeviceId == null ? device : integer(row.PDeviceId, 'PDeviceId', 0), device);
            const statusText = text(row.StatusTxt);
            const status = ['未知', '状态未提供'].includes(statusText) ? null : statusText;
            increment(statuses, status, status ?? '状态未提供');
            const time = text(row.ValueTime);
            if (time) {
              try {
                const key = timeKey(time);
                if (key > latestKey) {
                  latestKey = key;
                  latestTime = time;
                }
              } catch {
                // 明细保留原始显示时间，格式异常的值不用于判断数据新鲜度。
              }
            }
            if (status && status !== '正常') {
              abnormal.push({ name: text(row.Name), value: reading(row.Value), unit: text(row.Unit), status, time });
            }
          }
          return { total: points.length, quantities: [...quantities.values()], devices: [...devices.values()],
            statuses: [...statuses.values()], abnormal, unknown: statuses.get(null)?.count ?? 0, latestTime };
        }

        const unavailable = 'hydrology_monitoring_unavailable';
        if (rows === null) return { error: unavailable, message: source.reason, sources: [source] };
        let facts;
        try {
          facts = monitoringFacts(rows);
        } catch (error) {
          return { error: unavailable, message: error.message,
            sources: [{ ...source, status: 'incomplete', complete: false, reason: error.message }] };
        }
        const { total, quantities, devices, statuses, abnormal, unknown, latestTime } = facts;
        return {
          asOf, sources: [source],
          deviceStats: { total, quantityTypes: quantities.length, deviceTypes: devices.length,
            quantities: distribution(quantities), devices: distribution(devices) },
          statusStats: { total, abnormal: abnormal.length, unknown, statuses: distribution(statuses), latestTime },
          tables: [
            countTable('水文监测量类型统计表', quantities, total, source),
            countTable('按所属设备分类的水文测点统计表', devices, total, source),
            countTable('水文监测点状态统计表', statuses, total, source),
            factTable('非正常水文监测点明细', ['name', 'value', 'unit', 'status', 'time'], abnormal, [source]),
          ],
        };
      },
      modelProjection: { snapshotOnly: ['tables'] },
      returns: {
        deviceStats: '按所属设备与监测量分组的测点数，单位为个',
        statusStats: '状态分布和最后采集时间',
      },
    },
    {
      action: 'water-realtime-warning-stats',
      desc: '按地点类型统计水文监测实时预警，包含正常与等级未知记录。',
      url: '/internal/hydrology/water-realtime-warning-stats',
      params: {},
      input: {},
      async fetch(fetchData) {
        const asOf = new Date().toISOString();
        const read = createWaterReader(fetchData, asOf);
        const { value: rows, source } = await read('water-realtime-warnings', '水害区域实时预警', {});
        return { data: { asOf, rows, source } };
      },
      transform({ asOf, rows, source }) {
        const warningColumns = ['location', 'category', 'type', 'time', 'level'];
        const [normalLevel, ...alertLevels] = warningLevels;

        function warningFacts(rows) {
          const groups = new Map();
          for (const row of onlyRows(rows, row => integer(row.WAreaId, 'WAreaId'), '实时预警')) {
            if (integer(row.DisasterFlag, 'DisasterFlag') !== waterDisaster) throw new Error('实时预警包含非水害记录');
            const level = row.WLevel == null ? null : integer(row.WLevel, 'WLevel', 0);
            if (level !== null && level >= warningLevels.length) throw new Error('实时预警等级超出 0 至 4');
            const category = text(row.CategoryName);
            const name = category ?? '地点类别未提供';
            if (!groups.has(name)) groups.set(name, { name,
              levels: Object.fromEntries([...warningLevels, '等级未知'].map(label => [label, 0])), rows: [] });
            const group = groups.get(name);
            const levelName = level === null ? null : text(row.WLevelName);
            const known = level === 0 ? normalLevel : alertLevels.find(label => levelName?.startsWith(label));
            group.levels[known ?? '等级未知']++;
            const times = [[row.WBTime, '预警时间'], [row.ATime, '分析时间'], [row.LUTime, '更新时间']];
            if (level === 0) times.shift();
            const [time, timeLabel] = times.find(([value]) => text(value)) ?? [];
            group.rows.push({
              location: text(row.addrName), category, type: text(row.ModelSName) ?? text(row.DisasterFlagName),
              time: time ? `${timeLabel}：${text(time)}` : null,
              level: level === 0 ? normalLevel : levelName,
            });
          }
          return [...groups.values()];
        }

        const unavailable = 'hydrology_warnings_unavailable';
        if (rows === null) return { error: unavailable, message: source.reason, sources: [source] };
        let groups;
        try {
          groups = warningFacts(rows);
        } catch (error) {
          return { error: unavailable, message: error.message,
            sources: [{ ...source, status: 'incomplete', complete: false, reason: error.message }] };
        }
        const categories = Object.fromEntries(groups.map(group => [group.name, group.rows.length]));
        const groupStats = groups.map(({ name, rows, levels }) => ({
          name, count: rows.length, levels, highest: alertLevels.findLast(level => levels[level] > 0) ?? null,
          activeCount: alertLevels.reduce((total, level) => total + levels[level], 0),
          levelCounts: [...warningLevels, '等级未知'].map(level => levels[level]),
        }));
        return {
          asOf, sources: [source],
          stats: { count: source.rowCount, activeCount: groupStats.reduce((total, group) => total + group.activeCount, 0),
            categoryCount: groups.length, categories },
          groupStats,
          rows: groups.flatMap(group => group.rows),
          tables: groups.length
            ? groups.map(group => factTable(group.name, warningColumns, group.rows, [source]))
            : [factTable('水文监测实时预警明细', warningColumns, [], [source])],
        };
      },
      modelProjection: { snapshotOnly: ['tables'] },
      returns: {
        stats: '记录数、已识别等级的活动预警记录数与地点类型分布',
        groupStats: '各地点类型等级统计',
      },
    },
    {
      action: 'water-period-review',
      desc: '查询全矿水文监测日报、周报或月报的事件、关键测点趋势与联动事实。',
      url: '/internal/hydrology/water-period-review',
      params: {
        report_type: 'daily 日报、weekly 周报或 monthly 月报',
        report_date: '周期内任一 YYYY-MM-DD 日期，省略使用北京时间当天',
      },
      input: {
        report_type: z.enum(['daily', 'weekly', 'monthly']),
        report_date: z.string().refine(date => date === '' || calendarDate(date) !== null, '日期须为有效 YYYY-MM-DD').default(''),
      },
      async fetch(fetchData, { report_type, report_date }) {
        // 继承已登记的业务测点。取数前逐项与当前上游目录核对。
        const metrics = [
          { key: 'inflow', label: '全矿总涌水量', scope: '全矿配置测点' },
          { key: 'drainage', label: '中央泵房流量', scope: '中央泵房背景监测',
            binding: { id: 34146243, subsystem: 1009, code: 'CenterBF_GlobalTotalFlow', unit: 'm³/h' } },
          { key: 'borehole', label: '代表性长观孔水位', scope: '矿井代表性长观孔',
            binding: { id: 35210449, subsystem: 1025, code: '10002102500105MN050200000001WaterLevel', unit: 'm' } },
          { key: 'sump', label: '中央水仓水位', scope: '中央水仓背景监测',
            binding: { id: 34145829, subsystem: 1009, code: 'CenterBF_SumpWaterLevel', unit: 'm' } },
        ];

        const dayMs = 24 * hourMs;
        const beijingTime = value => Math.floor(value / 1000) * 1000 + 8 * hourMs;
        function reviewWindow(type, date, now) {
          const localNow = beijingTime(now);
          const anchor = date || platformTime(localNow).slice(0, 10);
          const selected = calendarDate(anchor);
          if (selected === null || !['daily', 'weekly', 'monthly'].includes(type)) throw new Error('报告类型或日历日期无效');
          let begin = selected;
          let periodEnd = begin + dayMs;
          if (type === 'weekly') {
            begin -= ((new Date(selected).getUTCDay() + 6) % 7) * dayMs;
            periodEnd = begin + 7 * dayMs;
          } else if (type === 'monthly') {
            begin = calendarDate(anchor.slice(0, 7) + '-01');
            const next = new Date(begin);
            next.setUTCMonth(next.getUTCMonth() + 1);
            periodEnd = +next;
          }
          const end = Math.min(periodEnd, localNow);
          return {
            begin, end, completedThrough: Math.floor(end / hourMs) * hourMs,
            period: {
              type, start: platformTime(begin).slice(0, 10), end: platformTime(periodEnd - dayMs).slice(0, 10),
              queriedThrough: platformTime(end), timezone: 'Asia/Shanghai',
              periodHours: (periodEnd - begin) / hourMs, elapsedHours: Math.max(0, Math.floor((end - begin) / hourMs)),
            },
          };
        }

        function optionalTime(value) {
          if (value == null || value === '') return null;
          timeKey(value);
          return value;
        }

        function validateEvents(startField, endOf) {
          return (rows, startTime, endTime) => {
            const lower = timeKey(startTime);
            const upper = timeKey(endTime);
            for (const row of rows) {
              const start = timeKey(row[startField]);
              const end = optionalTime(endOf(row));
              if (start >= upper || (end !== null && (timeKey(end) < lower || timeKey(end) < start))) {
                throw new Error('事件时间与请求区间冲突');
              }
            }
            return rows;
          };
        }

        function validateSamples(point, timeField) {
          return (rows, startTime, endTime) => {
            const lower = timeKey(startTime);
            const upper = timeKey(endTime);
            for (const row of rows) {
              const time = timeKey(row[timeField]);
              if (integer(row.PointId, 'PointId') !== point.id ||
                  (row.SubSysId != null && integer(row.SubSysId, 'SubSysId') !== point.subsystem)) {
                throw new Error('曲线接口返回了其他测点');
              }
              if (time < lower || time >= upper) throw new Error('曲线记录超出请求区间');
            }
            return rows;
          };
        }

        const byTime = (a, b) => timeKey(a.time).localeCompare(timeKey(b.time));
        const cycleRelation = (time, begin) => timeKey(time) < timeKey(platformTime(begin)) ? '跨期持续' : '本期新发生';
        const nullableId = (value, field) => value == null ? null : integer(value, field);

        function uniqueEvents(rows, project) {
          const unique = new Map();
          for (const row of rows) {
            const event = project(row);
            const previous = unique.get(event.id);
            if (previous && JSON.stringify(previous) !== JSON.stringify(event)) throw new Error('同一事件 ID 的记录内容冲突');
            unique.set(event.id, event);
          }
          return [...unique.values()].sort((a, b) => timeKey(a.start).localeCompare(timeKey(b.start)) || a.id.localeCompare(b.id));
        }

        const exceptionEnd = row => row.ETIme ?? row.ETime;
        function exceptions(rows, kind, begin) {
          return uniqueEvents(rows, row => {
            const alarmLevel = integer(row.AlarmLevel, 'AlarmLevel', 0);
            if (integer(row.SubSysId, 'SubSysId') !== hydrologySubsystem ||
                !(kind === 'alarm' ? [210, 220, 230].includes(alarmLevel) : alarmLevel === 240)) {
              throw new Error('异常记录超出所请求的水文子系统或等级');
            }
            return {
              id: String(integer(row.Id, 'Id')), relation: cycleRelation(row.STime, begin),
              pointId: integer(row.PointId, 'PointId'), name: text(row.Name), code: text(row.Code),
              location: text(row.AddrTypeName), quantity: text(row.ValueTypeName), unit: unit(row.Unit), start: row.STime,
              end: optionalTime(exceptionEnd(row)), seconds: row.ExTime == null ? null : integer(row.ExTime, 'ExTime', 0),
              valueStatus: text(row.ValueStatusName), deviceStatus: text(row.DevStatusName), alarmLevel,
              minimum: reading(row.MinValue), minimumTime: optionalTime(row.MinValueTime),
              maximum: reading(row.MaxValue), maximumTime: optionalTime(row.MaxValueTime),
              average: reading(row.AvgValue), reason: text(row.ReasonDes), handledAt: optionalTime(row.LHTime),
            };
          });
        }

        function areaWarnings(rows, begin) {
          return uniqueEvents(rows, row => {
            const level = integer(row.WLevel, 'WLevel');
            if (integer(row.DisasterFlag, 'DisasterFlag') !== waterDisaster || level >= warningLevels.length) {
              throw new Error('预警事件超出所请求的水害类型或等级');
            }
            return {
              id: String(integer(row.EventId, 'EventId')), relation: cycleRelation(row.BTime, begin),
              areaId: integer(row.AddrId, 'AddrId'), name: text(row.ReName) ?? text(row.AddrName),
              level, levelName: text(row.WLevelName) ?? warningLevels[level], start: row.BTime, end: optionalTime(row.ETime),
              control: text(row.CtrlStatusName), category: text(row.CategoryName),
            };
          });
        }

        function pointCatalogue(read) {
          const catalogues = new Map();
          return subsystem => {
            if (!catalogues.has(subsystem)) {
              catalogues.set(subsystem, read('water-point-definitions', '监测测点目录', { subSysId: subsystem }, rows =>
                onlyRows(rows, row => {
                  if (integer(row.SubSysId, 'SubSysId') !== subsystem) throw new Error('测点目录子系统冲突');
                  return integer(row.PointId, 'PointId');
                }, '测点目录')));
            }
            return catalogues.get(subsystem);
          };
        }

        async function readMetric(read, catalogue, metric, range) {
          const { binding } = metric;
          if (!binding) return { ...metric, point: null, sources: [], reason: '未配置可信测点绑定' };
          const definition = await catalogue(binding.subsystem);
          if (!definition.value) return { ...metric, point: null, sources: [definition.source], reason: definition.source.reason };
          const row = definition.value.find(row => Number(row.PointId) === binding.id);
          const name = text(row?.Name);
          if (!name || text(row.Code) !== binding.code || unit(row.Unit) !== binding.unit) {
            return { ...metric, point: null, sources: [definition.source], reason: '测点绑定与目录的 PointId、编码或单位不一致' };
          }
          let addrId;
          try {
            addrId = nullableId(row.AddrId, 'AddrId');
          } catch (error) {
            return { ...metric, point: null, sources: [definition.source], reason: error.message };
          }
          const point = { ...binding, name, addrId };
          const [raw, hourly] = await Promise.all([
            read('water-raw-history', '测点历史采样值', { pointIds: point.id }, rows => rows.map(row => ({
              time: row.ValueTime, value: [false, 0, '0', 'false'].includes(row.ValueValid) ? null : reading(row.Value),
            })).sort(byTime), { ...range, validate: validateSamples(point, 'ValueTime') }),
            read('water-hourly-history', '测点小时统计', { pointIds: point.id }, rows => rows.map(row => ({
              time: row.StaTime, value: reading(row.AvgValue), minimum: reading(row.MinValue), maximum: reading(row.MaxValue),
              minimumTime: optionalTime(row.MinValueTime), maximumTime: optionalTime(row.MaxValueTime),
            })).sort(byTime), { ...range, validate: validateSamples(point, 'StaTime') }),
          ]);
          const history = raw.value?.some(row => row.value !== null) ? raw : hourly.value?.some(row => row.value !== null) ? hourly : null;
          return {
            ...metric, point, raw, hourly, history, observations: history?.value.filter(row => row.value !== null) ?? [],
            observationSource: history === raw ? '原始历史记录' : history === hourly ? '小时统计均值（非原始采样）' : null,
            sources: [definition.source, raw.source, hourly.source],
            reason: [raw.source.reason && `原始采样：${raw.source.reason}`, hourly.source.reason && `小时统计：${hourly.source.reason}`]
              .filter(Boolean).join('；') || null,
          };
        }

        const now = Date.now();
        const window = reviewWindow(report_type, report_date, now);
        const { begin, end } = window;
        if (end <= begin) return { error: 'period_not_started', message: '该报告周期尚无已到达的取数时段' };
        const asOf = new Date(now).toISOString();
        const read = createWaterReader(fetchData, asOf);
        const catalogue = pointCatalogue(read);
        const eventRange = { begin, end, overlaps: true };
        const exceptionRange = { ...eventRange, validate: validateEvents('STime', exceptionEnd) };
        const [alarms, faults, warnings, histories] = await Promise.all([
          read('water-history-exceptions', '水文测点报警记录', { kind: 'alarm' }, rows => exceptions(rows, 'alarm', begin), exceptionRange),
          read('water-history-exceptions', '水文设备故障记录', { kind: 'fault' }, rows => exceptions(rows, 'fault', begin), exceptionRange),
          read('water-area-warning-history', '水害区域历史预警', { minLevel: 1 }, rows => areaWarnings(rows, begin),
            { ...eventRange, validate: validateEvents('BTime', row => row.ETime) }),
          Promise.all(metrics.map(metric => readMetric(read, catalogue, metric, { begin, end }))),
        ]);
        return { data: { window, asOf, alarms, faults, warnings, histories } };
      },
      transform({ window, asOf, alarms, faults, warnings, histories }) {
        const exceptionColumns = ['id', 'relation', 'pointId', 'name', 'code', 'location', 'quantity', 'unit', 'start', 'end',
          'seconds', 'valueStatus', 'deviceStatus', 'alarmLevel', 'minimum', 'minimumTime', 'maximum', 'maximumTime', 'average', 'reason', 'handledAt'];
        const areaColumns = ['id', 'relation', 'areaId', 'name', 'level', 'levelName', 'start', 'end', 'control', 'category'];
        const qualityColumns = ['section', 'subject', 'status', 'count', 'sourceTime', 'integrity', 'reason'];
        const trendColumns = ['metric', 'name', 'pointId', 'unit', 'scope', 'rawCount', 'validCount', 'hourlyCount',
          'coveredHours', 'periodHours', 'elapsedHours', 'coverage', 'firstTime', 'first', 'lastTime', 'last', 'change',
          'minimum', 'minimumTime', 'maximum', 'maximumTime', 'average', 'observationSource', 'trend'];
        const linkageColumns = ['source', 'eventId', 'object', 'point', 'relation', 'observationSource', 'before', 'count', 'minimum', 'maximum', 'after', 'finding'];

        const round = number => Number(number.toFixed(6));
        function extreme(rows, field, timeField, maximum) {
          let best = null;
          for (const row of rows) {
            const value = row[field];
            if (value !== null && (best === null || (maximum ? value > best.value : value < best.value))) {
              best = { value, time: row[timeField] ?? row.time };
            }
          }
          return best;
        }

        function trendStats(metric, window) {
          const { point, raw, hourly, observations, observationSource } = metric;
          const first = observations[0];
          const last = observations.at(-1);
          const fromRaw = metric.history === raw;
          const minimum = fromRaw ? extreme(observations, 'value', 'time', false)
            : extreme(hourly.value ?? [], 'minimum', 'minimumTime', false);
          const maximum = fromRaw ? extreme(observations, 'value', 'time', true)
            : extreme(hourly.value ?? [], 'maximum', 'maximumTime', true);
          const statsSource = observationSource ?? (minimum || maximum ? '小时统计极值（均值未提供）' : null);
          const elapsedHours = window.period.elapsedHours;
          const completedThrough = timeKey(platformTime(window.completedThrough));
          const coveredHours = hourly.value ? new Set(hourly.value
            .filter(row => timeKey(row.time) < completedThrough && [row.value, row.minimum, row.maximum].some(value => value !== null))
            .map(row => row.time.slice(0, 13))).size : null;
          const change = observations.length >= 2 ? round(last.value - first.value) : null;
          return {
            metric: metric.label, name: point.name, pointId: point.id, unit: point.unit, scope: metric.scope,
            rawCount: raw.value?.length ?? null, validCount: raw.value?.filter(row => row.value !== null).length ?? null,
            hourlyCount: hourly.value?.length ?? null, coveredHours, periodHours: window.period.periodHours, elapsedHours,
            coverage: elapsedHours && coveredHours !== null ? Number((100 * coveredHours / elapsedHours).toFixed(1)) : null,
            firstTime: first?.time ?? null, first: first?.value ?? null, lastTime: last?.time ?? null, last: last?.value ?? null,
            change, minimum: minimum?.value ?? null, minimumTime: minimum?.time ?? null,
            maximum: maximum?.value ?? null, maximumTime: maximum?.time ?? null,
            average: observations.length ? round(observations.reduce((sum, row) => sum + row.value, 0) / observations.length) : null,
            observationSource: statsSource, trend: change === null ? '有效观测不足' : change > 0 ? '上升' : change < 0 ? '下降' : '持平',
          };
        }

        function linkEvent(source, event, metric, relation) {
          const { point, observations, observationSource } = metric ?? {};
          const lower = timeKey(event.start);
          const upper = event.end && timeKey(event.end);
          const during = observations?.filter(row => {
            const time = timeKey(row.time);
            return time >= lower && (!upper || time <= upper);
          });
          const before = observations?.findLast(row => timeKey(row.time) < lower);
          const after = upper ? observations?.find(row => timeKey(row.time) > upper) : null;
          const describe = row => row ? `${row.value} ${point.unit} @ ${row.time}` : null;
          const dataAvailable = observationSource || (metric?.raw?.value && metric?.hourly?.value);
          const count = dataAvailable ? during.length : null;
          let finding = '未建立对应关系，仅供同期核查';
          if (point) {
            finding = count === null ? '观测来源缺失，关联区间数据未知'
              : source === '设备故障' ? '结合设备状态核查该区间的观测和数据缺口' : '按时间相交核查事件与观测';
          }
          return {
            source, eventId: event.id, object: event.name, point: point?.name ?? null, relation,
            observationSource: observationSource ?? null, before: describe(before), count,
            minimum: during ? extreme(during, 'value', 'time', false)?.value ?? null : null,
            maximum: during ? extreme(during, 'value', 'time', true)?.value ?? null : null,
            after: describe(after), finding,
          };
        }

        function eventStats(rows, field) {
          if (!rows) return { count: null };
          const carried = rows.filter(row => row.relation === '跨期持续').length;
          return {
            count: rows.length, started: rows.length - carried, carried,
            open: rows.filter(row => row.end === null).length, first: rows[0]?.start ?? null,
            objects: new Set(rows.map(row => row.pointId ?? row.areaId)).size,
            distribution: countBy(rows, row => row[field] ?? '未提供'),
          };
        }

        function countBy(rows, key) {
          const counts = new Map();
          for (const row of rows) {
            const name = key(row);
            counts.set(name, (counts.get(name) ?? 0) + 1);
          }
          return Object.fromEntries(counts);
        }

        const { period } = window;
        const events = [['报警记录', alarms, exceptionColumns], ['设备故障', faults, exceptionColumns],
          ['区域预警', warnings, areaColumns]];
        const sources = [...new Set([...events.map(([, section]) => section.source), ...histories.flatMap(metric => metric.sources)])];
        const bound = histories.filter(metric => metric.point);
        const partial = sources.some(source => !source.complete) || bound.length !== histories.length;
        if (events.every(([, section]) => section.value === null) && bound.every(metric => !metric.raw.value && !metric.hourly.value)) {
          return { error: 'hydrology_sources_unavailable', message: `水文周期数据未取得：${[...new Set(sources.map(source => source.reason).filter(Boolean))].join('；')}` };
        }

        const quality = [
          ...events.map(([section, data]) => ({ section, subject: '全矿', status: data.value ? '成功' : '失败',
            count: data.value?.length ?? null, sourceTime: data.source.sourceTime,
            integrity: data.source.complete ? '完整' : '不完整', reason: data.source.reason ?? null })),
          ...histories.map(metric => ({ section: '关键测点趋势', subject: metric.label,
            status: !metric.binding ? '未配置' : metric.reason ? '不完整' : '成功',
            count: metric.raw?.value?.length ?? null, integrity: metric.reason ? '不完整' : '完整', reason: metric.reason ?? null })),
        ];
        const trends = bound.map(metric => trendStats(metric, window));
        const linkage = events.flatMap(([name, section]) => (section.value ?? []).flatMap(event => {
          const matching = bound.filter(metric => event.pointId ? event.pointId === metric.point.id : event.areaId === metric.point.addrId);
          const relation = event.pointId ? 'PointId直接关联' : 'AddrId同区域关联';
          return matching.length ? matching.map(metric => linkEvent(name, event, metric, relation))
            : [linkEvent(name, event, null, event.pointId ? '无对应关键测点' : '未建立区域与关键测点映射')];
        }));
        const curves = bound.filter(metric => metric.history).map(metric => ({
          key: metric.key, name: metric.point.name, unit: metric.point.unit, observationSource: metric.observationSource,
          rows: metric.history.value.map(({ time, value }) => ({ time, value })),
          sources: [metric.sources[0], metric.history.source],
        }));

        return {
          reportLabel: { daily: '日报', weekly: '周报', monthly: '月报' }[period.type], period, asOf, truncated: partial, sources,
          rows: curves.flatMap(({ name, unit, observationSource, rows }) =>
            rows.map(({ time, value }) => ({ name, time, value, unit, observationSource }))),
          stats: {
            alarms: eventStats(alarms.value, 'valueStatus'), faults: eventStats(faults.value, 'deviceStatus'),
            warnings: eventStats(warnings.value, 'levelName'),
            trends: Object.fromEntries(bound.map((metric, index) => [metric.key, trends[index]])),
            linkage: { count: linkage.length, byRelation: countBy(linkage, row => row.relation),
              faultGaps: linkage.filter(row => row.source === '设备故障' && row.count === 0 && row.point).length },
          },
          quality: { partial, checks: quality, issues: Object.fromEntries(quality.filter(row => row.reason).map(row => [
            row.subject === '全矿' ? row.section : row.subject, row.reason,
          ])) },
          tables: [
            factTable('数据来源与完整性', qualityColumns, quality, sources, true),
            ...events.map(([title, result, columns]) => factTable(title, columns, result.value, [result.source])),
            factTable('关键测点周期统计', trendColumns, trends, [...new Set(histories.flatMap(metric => metric.sources))],
              histories.every(metric => !metric.reason)),
            factTable('联动分析', linkageColumns, linkage, sources, !partial),
            ...curves.map(curve => factTable(`${curve.name} · ${curve.observationSource}`, ['time', 'value'], curve.rows, curve.sources)),
          ],
          curves: curves.map(({ key, name, unit, observationSource }, index) => ({
            key, name, unit, observationSource, tableIndex: 6 + index,
          })),
        };
      },
      // 模型使用各节质量状态和统计，来源明细及附表留在快照。
      modelProjection: { snapshotOnly: ['sources', 'tables'] },
      returns: {
        period: '自然周期及北京时间取数截止时刻',
        stats: '各项统计事实',
        quality: '数据缺口及各节成功、空集、未配置或失败状态',
      },
    },
  ],
};

const hourMs = 3_600_000;

function text(value) {
  return typeof value === 'string' ? value.trim() || null : null;
}

function reading(value) {
  if (typeof value === 'string' && /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(value.trim())) value = Number(value);
  return typeof value === 'number' && Number.isFinite(value) ? value || 0 : null;
}

function integer(value, field, min = 1) {
  if (typeof value === 'string' && /^\d+$/.test(value.trim())) value = Number(value);
  if (!Number.isSafeInteger(value) || value < min) throw new Error(`${field} 无效`);
  return value;
}

function unit(value) {
  return (text(value) ?? '').replaceAll('m3', 'm³').replace(/^mpa$/i, 'MPa').replace(/^ph$/i, 'pH');
}

function calendarDate(value) {
  if (typeof value !== 'string' || !/^(?!0000)\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(+date) && date.toISOString().slice(0, 10) === value ? +date : null;
}

// 使用 UTC 数值计算平台的北京时间自然日和区间，避免依赖进程时区。
const platformTime = value => new Date(value).toISOString().slice(0, -5).replace('T', ' ');

function timeKey(value) {
  const match = typeof value === 'string' && /^(\d{4}-\d{2}-\d{2})[ T]((?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d)(?:\.(\d{1,7}))?$/.exec(value);
  if (!match || calendarDate(match[1]) === null) throw new Error('平台时间格式无效');
  return `${match[1]} ${match[2]}.${(match[3] ?? '').padEnd(7, '0')}`;
}

function onlyRows(rows, key, label) {
  const ids = new Set();
  for (const row of rows) {
    const id = key(row);
    if (ids.has(id)) throw new Error(`${label} 存在重复 ID`);
    ids.add(id);
  }
  return rows;
}

/** 复用只读动作的取数与完整性核验。 */
function createWaterReader(fetchData, asOf) {
  async function request(spec, params) {
    const actual = spec.mapParams(params);
    const result = await fetchData(spec.url, actual);
    if (result.error) {
      const reason = result.error === 'upstream_unreachable' ? '上游连接失败或超时'
        : result.error === 'upstream_business_error' ? '上游返回业务错误' : '上游读取失败';
      throw new Error(reason);
    }
    if (result.upstreamMeta?.missingSourceTable) throw new Error('上游缺少源表');
    const table = spec.transform(result.data, params, result.upstreamMeta);
    if (table.rows.length > table.total || table.rows.some(row => !row || typeof row !== 'object' || Array.isArray(row))) {
      throw new Error('源数据行格式或声明行数无效');
    }
    return table;
  }

  async function interval(spec, params, begin, end, overlaps, validate) {
    const startTime = platformTime(begin);
    const endTime = platformTime(end);
    const table = await request(spec, { ...params, startTime, endTime });
    if (!table.truncated) return validate(table.rows, startTime, endTime);
    if (end - begin <= 1000) throw new Error('一秒区间仍被截断');
    const middle = begin + Math.floor((end - begin) / 2000) * 1000;
    const first = await interval(spec, params, begin, middle, overlaps, validate);
    const second = await interval(spec, params, middle, end, overlaps, validate);
    if (!overlaps && first.length + second.length !== table.total) throw new Error('分段总数与原区间不一致');
    return first.concat(second);
  }

  function latestWaterTime(rows) {
    let latest = null;
    for (const row of rows) {
      for (const field of ['ValueTime', 'StaTime', 'STime', 'BTime', 'ATime', 'WBTime', 'LUTime']) {
        const value = text(row[field])?.replace('T', ' ');
        if (value && /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}/.test(value) && (!latest || value > latest)) latest = value;
      }
    }
    return latest;
  }

  async function read(action, title, params, project, range) {
    const spec = waterHazardGroup.methods.find(method => method.action === action);
    const source = { title, action, url: spec.url, method: spec.method ?? 'POST', queriedAt: asOf,
      complete: false, rowCount: null, sourceTime: null };
    try {
      let rows;
      if (range) {
        rows = await interval(spec, params, range.begin, range.end, range.overlaps, range.validate);
      } else {
        const table = await request(spec, params);
        if (table.truncated) throw new Error('上游结果不完整');
        rows = table.rows;
      }
      const value = project ? project(rows) : rows;
      return { value, source: { ...source, status: rows.length ? 'ready' : 'empty', complete: true,
        rowCount: rows.length, sourceTime: latestWaterTime(rows) } };
    } catch (error) {
      if (error?.name === 'AbortError') throw error;
      return { value: null, source: { ...source, status: 'unavailable', reason: error.message } };
    }
  }

  return read;
}

/** 附表的完整性、来源和全局报告完整性分别记录。 */
function factTable(title, columns, rows, sources, complete = sources.every(source => source.complete)) {
  return {
    title, columns, rows,
    total: rows?.length ?? null,
    source: { tool: 'geology', complete, sources },
    truncated: !complete,
  };
}
