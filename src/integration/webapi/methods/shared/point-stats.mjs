// ============================================================================
// 二次处理方法库 · 监测点【数量统计】通用能力（跨域共用）
// ----------------------------------------------------------------------------
// 与 shared/point.mjs 的分工：那边回答"有哪些测点 / 明细与分布"（points / stats 走 QueryBaseInfo 全量回数），
// 这里只回答"有多少个测点"——直接调上游统计接口拿数量，避免全量明细的行数上限把数造错。
//
// 已直连上游实证（2026-11-06，单个实际煤矿的安全监控子系统），列名非猜测：
//   StaNowNumByUnitMValueType → 一个煤矿一个监测点类型一行：
//     UnitId / UnitName / ValueTypeId / ValueTypeName / StdUnit / PointNum（其余 UnitSName/UnitOrderNum 等不投影）
//   GetPointNumByMValueType → 单根树对象（不是数组）：根 { TopoCode:'-1', Name:'全部', PCount, NumRatio:100, Children:[...] }，
//     逐级 Children 嵌套；每行带 PCount（数量）与 NumRatio（占总数百分比，上游已给），传 compareDate 时另带 NumChange。
//     TopoCode 层级：01/02 为大类（模拟量/开关量）、0101 等为分组、末级为具体类型；大类与分组行本身是合计行。
//     staDate 为必填，支持 'YYYY-MM-DD' 或 'YYYY-MM-DD HH:mm:ss'。
//
// 类型树展示由 gas 域 point-count-tree 场景编排：指标卡、饼图、柱状图和表格直接消费统计字段，
//   方法只提供真实统计数据，不要求模型生成图表代码。
//
// 参数兜底的硬约束（collapse.mjs 的 invoke）：上游把 unitIds/subSysIds/mValueTypes 标成 required 且 def 为空，
//   缺省会直接 missing_required_params；但空串 '' 会被当作"不过滤"保留下来（isAbsent 不剔空串），
//   所以 mapParams 对"不限定"一律给 ''，绝不给 undefined，也不给 0/-1 这类下拉伪选项。
//
// 域归属：与 point.mjs 同一组 CROSS_DOMAINS；subSysTypeFlag 大类默认复用 POINT_DEFAULTS（单一来源在 point.mjs）。
//   本接口声明了 subSysTypeFlag 才挂域默认；其它没有该参数的统计接口不要挂。
// ============================================================================
import { flattenTree, project, rowsOf } from '../../../../domain/primitives.mjs';
import { POINT_DEFAULTS } from './point.mjs';

const CROSS_DOMAINS = ['gas', 'geology', 'equipment', 'video', 'location', 'disaster', 'comms', 'dataops'];

const CAP = 60;  // 统计行上限（一矿一类型一行，量级远小于明细）
const TREE_CAP = 100;  // 树拍平行上限（实测安全监控全树 43 行）

// 单个正整数 Id（树接口 subSysId/unitId 都是 Int32 单值，不给逗号串）
const oneId = (value, name, required) => {
  const text = String(value ?? '').trim();
  if (!text) {
    if (required) throw new Error(`${name} 为必填：1 个正整数 Id（中文名先用 resolve_subsystem_id / resolve_unit_id 解析）`);
    return undefined;
  }
  if (!/^[1-9]\d*$/.test(text)) {
    throw new Error(`${name} 须为单个正整数 Id，不支持逗号多个；0、-1、"全部"是伪选项，不能当 Id`);
  }
  return Number(text);
};

// 统计日期：支持 YYYY-MM-DD 或 YYYY-MM-DD HH:mm[:ss]，校验真实日期；空由调用方给默认
const dateText = (value, name) => {
  const text = String(value ?? '').trim();
  if (!text) return undefined;
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2}))?)?$/.exec(text);
  if (!m) throw new Error(`${name} 格式须为 YYYY-MM-DD 或 YYYY-MM-DD HH:mm:ss`);
  const [, y, mo, d, h = '0', mi = '0', s = '0'] = m;
  const dt = new Date(Number(y), Number(mo) - 1, Number(d), Number(h), Number(mi), Number(s));
  if (dt.getFullYear() !== Number(y) || dt.getMonth() !== Number(mo) - 1 || dt.getDate() !== Number(d)) {
    throw new Error(`${name} 不是真实存在的日期：${text}`);
  }
  return text;
};

// 本地日历日（不用 toISOString，避免 UTC 换算把日期推前一天）
const todayText = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

// 逗号 Id 串归一：空 = 不限定（给上游 ''）；只收正整数，0/-1/"全部"一律拒绝——
// 这类伪选项混进统计条件会静默算出错误口径的数量。
const ids = (value, name) => {
  const text = (Array.isArray(value) ? value.join(',') : String(value ?? '')).trim();
  if (!text) return '';
  const list = text.split(',').map((x) => x.trim()).filter(Boolean);
  if (list.some((x) => !/^[1-9]\d*$/.test(x))) {
    throw new Error(`${name} 须为正整数 Id，多个以英文逗号分隔（中文名先用 resolve_unit_id / resolve_subsystem_id / resolve_value_type_id 解析）；0、-1、"全部"是下拉伪选项，不能当 Id，省略该参数才表示不限定`);
  }
  return [...new Set(list)].join(',');
};

// 枚举大类参数：只在显式给了值时才带上，并校验取值，避免把非法大类发给上游得到空结果
const flag = (value, name, allowed) => {
  if (value === undefined || value === null || value === '') return {};
  const n = Number(value);
  if (!allowed.includes(n)) throw new Error(`${name} 只能取 ${allowed.join('/')}`);
  return { [name]: n };
};

export default {
  domain: CROSS_DOMAINS,
  methods: [
    {
      action: 'point-count-by-unit-type',
      desc: '按"煤矿 + 监测点类型"统计当前测点数量：一矿一类型一行（UnitId/UnitName/ValueTypeId/ValueTypeName/StdUnit/PointNum）。byUnit 为各煤矿的测点合计（{煤矿名: 数量}，全量求和），totalPointNum 为所有命中行合计，均不受 rows 截断影响。适合"各煤矿分别有多少测点""某矿各类型测点数量""某矿安全监控系统甲烷测点有多少个"（甲烷/一氧化碳/温度等各多少）。只要一个总数时可改用更省的 Count 类接口；要测点明细用 points。',
      url: '/Base/Dev_PointInfo/StaNowNumByUnitMValueType',
      params: {
        unitIds: '可选，煤矿 Id，多个以英文逗号分隔（来自 resolve_unit_id）；省略=不限定煤矿',
        subSysIds: '可选，业务系统 Id，多个逗号分隔（来自 resolve_subsystem_id）；省略时用本域默认的 subSysTypeFlag 大类；指定后大类失效',
        mValueTypes: '可选，监测点类型 Id，多个逗号分隔（来自 resolve_value_type_id）；省略=全部类型',
        subSysTypeFlag: '可选，业务系统大类：1安全监测/2设备监控/3定位/4通讯联络/5安全管理/6生产调度/99其他；本域已给默认，指定 subSysIds 后本参数失效',
        valueTypeFlag: '可选，测点类别：1模拟量/2离散量/3字符量；指定 mValueTypes 后本参数失效',
      },
      caveats: [
        '统计的是当前生效的测点定义数量，不是历史测点、不是监测值条数或报警条数。',
        'byUnit 只汇总本次命中范围内的煤矿，没命中的煤矿不会出现在里面（命中为 0 的矿也没有"0"行）。',
        '省略 unitIds 时为煤矿不限定（多矿合计口径），不要把合计当成某一个矿的数量。',
        '不传 subSysIds 时按本域 subSysTypeFlag 大类统计，范围比单个业务系统宽（实测同一煤矿：安全监测类 80 行合计 12235，仅安全监控系统 subSysIds=1001 为 29 行合计 1852）。要精确到某个系统必须传 subSysIds，两种口径的数量不可混用或相减。',
      ],
      mapParams: (p = {}) => ({
        unitIds: ids(p.unitIds ?? p.unitId, 'unitIds'),
        subSysIds: ids(p.subSysIds ?? p.subSysId, 'subSysIds'),
        mValueTypes: ids(p.mValueTypes ?? p.mValueTypeIds ?? p.valueTypeId, 'mValueTypes'),
        ...flag(p.subSysTypeFlag, 'subSysTypeFlag', [1, 2, 3, 4, 5, 6, 99]),
        ...flag(p.valueTypeFlag, 'valueTypeFlag', [1, 2, 3]),
      }),
      domainDefaults: POINT_DEFAULTS,
      transform: (data) => {
        const rows = rowsOf(data);
        const byUnit = {};
        for (const r of rows) {
          const name = r?.UnitName ?? r?.UnitId ?? '(未知煤矿)';
          byUnit[name] = (byUnit[name] || 0) + (Number(r?.PointNum) || 0);
        }
        return {
          ...project(rows, ['UnitId', 'UnitName', 'ValueTypeId', 'ValueTypeName', 'StdUnit', 'PointNum'], CAP),
          byUnit,
          totalPointNum: rows.reduce((acc, r) => acc + (Number(r?.PointNum) || 0), 0),
        };
      },
      returns: {
        total: '矿×类型行数',
        returned: '已返回行数',
        truncated: '是否超行数上限',
        byUnit: '{煤矿名: 测点合计}',
        totalPointNum: '测点总数（全量求和）',
        rows: '[{UnitId,UnitName,ValueTypeId,ValueTypeName,StdUnit,PointNum}]',
      },
    },

    // GetPointNumByMValueType：按单个业务系统给“监测点类型树”的数量与占比（上游已算 NumRatio）。
    // 该接口没有 subSysTypeFlag 参数，故不挂 domainDefaults；subSysId 必填且只收单值。
    {
      action: 'point-count-tree',
      desc: '按监测点类型树统计某个业务系统的测点数量与占比：totalPointNum 为总数（根节点“全部”），rows 为拍平后的类型树（Id/Name/TopoCode/IsGroup/StdUnit/PCount/NumRatio，TopoCode 保留层级：01/02 大类、0101 分组、末级具体类型），stats.byCategory 为大类数量，stats.topTypes 为末级类型数量前 10 项（供柱状图）。NumRatio 是上游给的占总数百分比；传 compareDate 时附 NumChange 增减。subSysId 必填（单个业务系统 Id），unitId 可选（单个煤矿），staDate 默认今天。适合“某系统测点总数多少、模拟量和开关量各占多少、各类型分别多少”。',
      url: '/Monitor/MPoint/GetPointNumByMValueType',
      params: {
        subSysId: '必填，单个业务系统 Id（来自 resolve_subsystem_id，如安全监控 1001）；不支持逗号多个',
        unitId: '可选，单个煤矿 Id（来自 resolve_unit_id）；省略=不限定煤矿',
        staDate: '可选，统计日期 YYYY-MM-DD 或 YYYY-MM-DD HH:mm:ss；默认今天（本地日历日）',
        compareDate: '可选，对比日期，格式同 staDate；传入后各行附 NumChange（与对比日的数量增减）',
      },
      caveats: [
        '大类（TopoCode 两位）与分组（四位）行本身是合计行：不要把所有行 PCount 相加，总数只看 totalPointNum；占比直接用上行 NumRatio。',
        '这是测点定义数量口径，不是监测值条数或报警条数；占比是数量构成，不代表重要程度或异常程度。',
        'staDate 是统计日期：换日期数量不变属于正常（台账不天变），不要把“与昨天一样”当成接口没生效。',
      ],
      mapParams: (p = {}) => ({
        subSysId: oneId(p.subSysId ?? p.subSysIds, 'subSysId', true),
        unitId: oneId(p.unitId ?? p.unitIds, 'unitId', false),
        staDate: dateText(p.staDate, 'staDate') ?? todayText(),
        compareDate: dateText(p.compareDate, 'compareDate'),
      }),
      transform: (data) => {
        // 上游是单根对象（Children 嵌套），flattenTree 统一拍平并剔掉 Children；根用 TopoCode 识别（Id 会随是否对比变化）
        const all = flattenTree(data);
        const root = all.find((r) => r?.TopoCode === '-1') ?? all[0];
        const flat = all.filter((r) => r && r.TopoCode !== '-1');
        const totalPointNum = Number.isFinite(Number(root?.PCount)) ? Number(root.PCount) : null;
        const byCategory = {};
        for (const r of flat) {
          if (String(r?.TopoCode ?? '').length === 2) byCategory[r.Name ?? r.TopoCode] = Number(r?.PCount) || 0;
        }
        const topTypes = flat
          .filter((r) => Number(r?.IsGroup) === 0)
          .map((r) => ({ Name: r?.Name, PCount: Number(r?.PCount) || 0 }))
          .sort((a, b) => b.PCount - a.PCount)
          .slice(0, 10);
        return {
          totalPointNum,
          ...project(flat, ['Id', 'Name', 'TopoCode', 'TypeFlagName', 'IsGroup', 'StdUnit', 'PCount', 'NumRatio', 'NumChange'], TREE_CAP),
          stats: { byCategory, topTypes },
          notes: [
            'IsGroup=1 是大类/分组合计行，IsGroup=0 是末级具体类型；stats.topTypes 只取末级类型，避免与合计行重复计数。',
            'NumRatio 为占 totalPointNum 的百分比（上游给出）；NumChange 仅在传 compareDate 时存在，未传时为 undefined。',
          ],
        };
      },
      returns: {
        totalPointNum: '测点总数（根节点 PCount）',
        total: '拍平后的类型行数（不含根）',
        returned: '已返回行数（≤100）',
        truncated: '是否超行数上限',
        stats: '{ byCategory: {大类名: 数量}, topTypes: [{Name,PCount}] 末级类型数量前 10 项 }',
        rows: '[{Id,Name,TopoCode,TypeFlagName,IsGroup,StdUnit,PCount,NumRatio,NumChange}]',
        notes: '类型层级、末级统计与占比口径提醒',
      },
    },
  ],
};
