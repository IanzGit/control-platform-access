// ============================================================================
// 二次处理方法库 · 通讯联络（comms）· 应急广播子系统
// ----------------------------------------------------------------------------
// 收录口径：来自业务方《广播.xlsx》逐条确认结果——"是否纳入查数"列为「是」的 4 个接口
//   在本次接入（设备分组 / 实时数据 2 条在本文件，电话簿 / 通话记录 2 条在 phone.mjs）；
//   「待定」「否」的一律不接：GetDeviceGroupInfoApp、GetDeviceGroupAndNum_Manual、
//   RecoveryCtrlTextTempSys（恢复系统模板，写）、DeviceDetail（设备组关联，会 insert/delete）、
//   DeviceGroupSync（同步分组，写）。
//
// 实测要点（直连 123.184.7.192:9007 验证过，别再凭字段名猜）：
//   · 接口全部 post=true，参数只认 form-urlencoded；unitId 必须显式指定——多矿模式下传 0 或省略
//     返回 ErrorCode 999「当前的 unitId 无效，多矿模式下必须通过参数指定…」，没有"默认矿"兜底；
//     subSysId 省略返回 ErrorCode 201「接口必须指定参数 subSysId」。
//   · subSysId 走业务系统字典（/Base/Base_SubSystemInfo/Query typeFlag=4 通讯联络类）：
//     1027 井下广播、1028 无线通信、1036 调度通信。本文件不写死这些 Id，由 resolve_subsystem_id 解析。
//   · GetDeviceGroupInfo 的 name 必填但传空串＝不过滤（实测返回该矿全部分组），故兜底 ''。
//   · GetPointRealDataBroadcast 的 addrTypeIds / filterTxt / devGroupId 三个必填项同理，空串＝全部；
//     filterTxt 实测按设备编号生效（'8004' → 1 行），devGroupId 传空＝全部、传分组 Id 走分组过滤。
//   · 该矿实测 235 个广播点位，ValueTypeName 全为「广播播放状态」，但 Value / ValueTime / StatusTxt
//     当前均为空（实时值未上送），真实可辨识的是 DeviceSName / IPAddress / Code —— 故投影以设备维度为主，
//     Value/ValueTime 保留占位（接口已声明该字段，换矿或数据恢复即有值），desc 里已向模型交代空值口径。
// ============================================================================
import { rowsOf, project } from '../../../../domain/primitives.mjs';

// 分组投影白名单：Id/Name 是分组标识与名称（同时有 value/text 同义列，取 Id/Name），Des 是分组说明，
// DataSources 区分数据来源，LUTime 为最后更新时间。UnitId/SubSysId 是调用方自己传入的，回包无新增信息，不透出。
const GROUP_KEEP = ['Id', 'Name', 'Des', 'DataSources', 'LUTime'];
const GROUP_CAP = 200;  // 分组是台账类，量小；同样为保证组件能翻全，上限放宽

// 实时点位投影白名单：235 行 × 80 列的宽表，实测有值的仅下列几列（Name/SName 在该矿恒为 "0-" 故不单独透出）
const REAL_KEEP = ['PointId', 'Code', 'DeviceSName', 'IPAddress', 'ValueTypeName', 'Value', 'Unit', 'StatusTxt', 'ValueTime', 'GroupId'];
// 快照上限：界面组件按 dataRef 拉快照并分页展示，截断权交给 view 层（模型侧只回 10 行预览）。
// 若在这里砍行，组件也翻不全——故放到 5000 仅作极端防御，正常矿几百个点位全量进快照。
const REAL_CAP = 5000;

const has = (v) => v !== null && v !== undefined && String(v).trim() !== '';

// 分组视图：分组本身就没几条，但换矿后可能几十条，同样把全量口径的统计算好，
// 这样即便 rows 被截，模型也能答"一共几个分组、数据来源怎么分布、最后更新时间"。
const groupsView = (data) => {
  const rows = rowsOf(data);
  const out = project(rows, GROUP_KEEP, GROUP_CAP);
  const byDataSources = {};
  for (const r of rows) {
    const k = has(r?.DataSources) ? String(r.DataSources) : '(未标注)';
    byDataSources[k] = (byDataSources[k] || 0) + 1;
  }
  const lutimes = rows.map((r) => r?.LUTime).filter(has).sort();
  return {
    ...out,
    stats: {
      groups: rows.length,
      byDataSources,
      lastLUTime: lutimes.length ? lutimes[lutimes.length - 1] : null,
      names: rows.map((r) => r?.Name).filter(has).slice(0, 20),
    },
  };
};


// 实时点位视图：全量写进快照（界面组件按 dataRef 分页翻全），模型侧只回前 10 行预览——两者单独看都不够回答
// "多少台设备在线 / 多少个点位没登记"这类问题。所以把全量口径的统计在服务端算好。
// 注意 stats 全部基于 rows（上游全量），不是投影后的 50 行，也不是预览的 10 行。
const realtimeView = (data) => {
  const rows = rowsOf(data);
  const out = project(rows, REAL_KEEP, REAL_CAP);
  const withDevice = rows.filter((r) => has(r?.DeviceSName) || has(r?.DeviceName)).length;
  const withValue = rows.filter((r) => has(r?.Value)).length;
  const withGroup = rows.filter((r) => has(r?.GroupId)).length;
  const byGroup = {};
  const orphanDeviceIds = new Set();
  for (const r of rows) {
    const k = has(r?.GroupId) ? String(r.GroupId) : '(未分组)';
    byGroup[k] = (byGroup[k] || 0) + 1;
    if (!has(r?.DeviceSName) && !has(r?.DeviceName) && r?.DeviceId) orphanDeviceIds.add(r.DeviceId);
  }
  const lutimes = rows.map((r) => r?.LUTime).filter(has).sort();
  return {
    ...out,
    stats: {
      points: rows.length,
      codes: new Set(rows.map((r) => r?.Code).filter(has)).size,
      withDevice,
      orphanPoints: rows.length - withDevice,
      orphanDeviceIds: orphanDeviceIds.size,
      withGroup,
      valuePresent: withValue,
      valueMissing: rows.length - withValue,
      byGroup,
      lastLUTime: lutimes.length ? lutimes[lutimes.length - 1] : null,
    },
  };
};

export default {
  domain: 'comms',
  methods: [
    {
      action: 'device-groups',
      desc: '应急广播的设备分组（广播分区）列表：分组 Id / 名称 / 说明 / 数据来源 / 最后更新时间。分组 Id 是 realtime 的 devGroupId 与 phonebook 的 groupId 的来源。unitId 与 subSysId 均为上游必填，缺一即报错（多矿模式无默认矿）：unitId 用 resolve_unit_id 取，subSysId 用 resolve_subsystem_id 搜"井下广播"取。name 模糊过滤分组名称，省略＝全部分组。列表结果请调 answer operation=table 引用 dataRef 出分页表，不要在正文写 markdown 表（markdown 只有 10 行预览，用户翻不到后面的数据）。',
      url: '/BroadcastMonitor/BroadcastMDevice/GetDeviceGroupInfo',
      params: {
        unitId: '煤矿 Id（必填，来自 resolve_unit_id）；上游不接受 0，不传会报 999「多矿模式下必须指定矿井」',
        subSysId: '业务系统 Id（必填，来自 resolve_subsystem_id，广播场景取"井下广播"）',
        name: '分组名称模糊关键词，省略＝返回该矿全部分组',
      },
      // 上游三个参数都 required，name 空串＝不过滤；unitId/subSysId 缺省时不填该键，
      // 让 catalog 的必填校验给出 missing_required_params，比上游 999/201 更容易定位。
      mapParams: ({ unitId, subSysId, name } = {}) => ({ unitId, subSysId, name: name || '' }),
      transform: (data) => groupsView(data),
      returns: {
        total: '分组条数',
        truncated: '是否超 50 条',
        stats: '{ groups: 分组数, byDataSources: 按数据来源计数, lastLUTime: 最后更新时间, names: 分组名清单(≤20) }',
        rows: '[{Id, Name, Des, DataSources, LUTime}]',
      },
    },
    {
      action: 'realtime',
      desc: '应急广播终端实时状态列表：点号（Code）/ 终端名（DeviceSName）/ IP / 监测类型 / 播放状态值 / 单位 / 状态文本 / 值时间 / 所属分组。keyword 按设备编号或安装位置模糊过滤；devGroupId 按分组收窄；sLevel 按复合报警等级、vStatusId 按监测值/设备状态过滤。⚠ 实测该矿 235 个点位 Value/ValueTime/StatusTxt 均为空（播放状态未上送），此时只能按终端台账（名称/IP/分组）回答，不得把空值当"未播放"；keyword 实测只对设备编号有效（安装位置字段 PointAddrName 在该矿为空，中文地名如"四盘区"会返回 0 行，找不到不等于没有该终端，改用 devGroupId 或读 DeviceSName）。本动作的 rows 只是样本（上限 50 条、预览更少），全貌一律看 stats：points 点位总数 / withDevice 能对上设备台账的 / orphanPoints 孤立点位 / withGroup 挂分组的 / valuePresent 播放状态有值的 / lastLUTime 点位表最后更新时间；回答"多少台设备、多少点位、数据停在哪天"都引 stats，不要数 rows。列表结果请调 answer operation=table 引用 dataRef 出分页表，不要在正文写 markdown 表（markdown 只有 10 行预览，用户翻不到后面的数据）。',
      url: '/BroadcastMonitor/BroadcastMReal/GetPointRealDataBroadcast',
      params: {
        unitId: '可选，煤矿 Id（来自 resolve_unit_id）；多矿部署建议显式传，省略走上游默认矿',
        keyword: '设备编号模糊关键词（上游 filterTxt），如"317"；实测中文位置词不命中（安装位置列该矿为空），按位置找设备请用 devGroupId',
        devGroupId: '可选，分组 Id（来自 device-groups），多个以英文逗号分隔；实测 devGroupId=3 命中 2 个点位、传空＝全部 235 个',
        mValueTypeId: '可选，监测点类型 Id；省略＝全部类型',
        sLevel: '可选，复合报警等级：200无值 / 201正常 / 210预警 / 220报警 / 230断电 / 240故障',
        vStatusId: '可选，监测值或设备状态 Id：0无值 1正常 10预警 20报警 30断电；设备 110正常 111调校 112复位 113初始化 114异常 115故障 116通讯异常 100通讯异常 101状态未知',
        devId: '可选，设备通讯状态 Id',
      },
      // 上游三个 required String 参数兜底空串（空串＝不过滤，实测有效）；其余可选参数有值才下发。
      mapParams: ({ unitId, keyword, devGroupId, mValueTypeId, sLevel, vStatusId, devId } = {}) => ({
        unitId,
        mValueTypeId,
        sLevel,
        vStatusId,
        devId,
        addrTypeIds: '',
        filterTxt: keyword || '',
        devGroupId: devGroupId ? String(devGroupId) : '',
      }),
      transform: (data) => realtimeView(data),
      returns: {
        total: '命中点位条数（stats 一律按此全量口径算，不是 rows 的条数）',
        truncated: '是否超 50 条（rows 只是样本）',
        stats: {
          points: '点位总数',
          codes: '不同设备编号个数',
          withDevice: '能关联到设备台账的点位数',
          orphanPoints: '关联不到设备的点位数（DeviceSName 为空）',
          orphanDeviceIds: '这些孤立点位指向的不同 DeviceId 个数',
          withGroup: '挂了分组的点位数',
          valuePresent: '播放状态有值的点位数',
          valueMissing: '播放状态为空的点位数',
          byGroup: '按分组计数',
          lastLUTime: '点位表最后更新时间（判断数据是否停更）',
        },
        rows: '样本行 [{PointId, Code, DeviceSName, IPAddress, ValueTypeName, Value, Unit, StatusTxt, ValueTime, GroupId}]',
      },
      caveats: [
        '回答"多少台设备 / 多少点位有值 / 多少没登记 / 数据停在哪天"一律引用 stats，不要从 rows 的 10 行样本里数或用它推算全量。',
        'Value / ValueTime / StatusTxt 在麦垛山煤矿当前为空（播放状态未上送），不能据此推断"全部未播放"，只能回答终端台账与分组归属。',
        'Name / SName 在该矿恒为 "0-"，真实终端名看 DeviceSName（约 48% 点位有值，其余为未登记设备）。',
        'keyword 实测仅对设备编号生效：安装位置 PointAddrName 在该矿 235 行中仅 13 行有值且为空串，中文位置词检索会返回 0 行——不要把 0 行当"该位置没有广播"。',
        '本接口只提供实时状态，没有历史值参数；问"某时段播放过什么"现有接口答不了。',
      ],
    },
  ],
};
