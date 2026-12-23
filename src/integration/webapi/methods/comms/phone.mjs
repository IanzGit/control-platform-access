// ============================================================================
// 二次处理方法库 · 通讯联络（comms）· 无线通信（电话）子系统
// ----------------------------------------------------------------------------
// 收录口径：业务方《广播.xlsx》确认纳入查数的两条——电话簿查询、通话记录查询。
//   同表列为「待定」的两条（电话实时状态和统计信息 / 电话实时状态列表数据）本次不接；
//   待业务方定调后再在本文件补 realtime-* 动作，勿提前写。
//
// 实测要点（直连 123.184.7.192:9007 验证过）：
//   · 两条接口 post=true，参数只认 form-urlencoded，返回结构同其它接口（Data.rows）。
//   · 【2026-11-09 更新】上游库已补测试数据，两条接口不再是空表：
//       电话簿   1027 井下广播 4 条（7001-7004 广播电话）/ 1028 无线通信 13 条 / 1036 调度通信 6 条
//       通话记录 1027 6 条 / 1028 20 条 / 1036 8 条，全部落在最近 7 天内
//     数据由 scripts/tel-mock-data/ 下的脚本造（表上无任何写入口，源码里只有 select）。
//   · 1027 必须去重：电话簿 SQL 的分组 join 只按 SubSysId 关联（MDeviceDepot.cs:391
//     `left join Dev_DeviceGroupInfo_View d on a.SubSysId=d.SubSysId`），而 1027 有 3 个分组
//     → 4 条号码被复制成 12 行。故 phonebook 的 transform 在 compact 之后按
//     「子系统+号码+名称」去重，否则模型会把 12 当成"井下广播有 12 个号码"。
//   · 上游 SQL 缺陷（造什么数据都为空，勿据此判断数据缺失）：
//     phonebook 的 `PowerFlag`、`SpName` 两列恒为 NULL —— 两个左连接写成
//     `and b.DTypeId=4804/4803`，b 是 TelType 的别名、恒为 4802，条件永不成立。
//   · 上游必填项偏多且"必填"不等于"有语义"：phonebook 的 groupId/telType 传 0 与传空均被接受，
//     这里按 0 兜底（＝不限定分组 / 不限定号码类型）；call-records 的 isC/haveRecording 实测 -1 被接受，
//     按 -1 兜底（＝不限定）。
//   · 通话记录只认时间区间：不传 bTime/eTime 时上游只查最近 7 天，查更早必须显式传。
// ============================================================================
import { rowsOf, project } from '../../../../domain/primitives.mjs';

const fmtLocal = (d) => {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
};

// 快照上限：界面组件按 dataRef 拉快照分页展示，模型侧只回 10 行预览。
// 电话簿是台账（本矿 13 条），通话记录按 7 天窗口一般几百条；上限放宽让组件能翻全，
// 极端量级（如一次拉数万条通话）仍由这里的上限兜底，避免快照文件过大。
const PHONEBOOK_CAP = 1000;
const CALL_CAP = 500;

// 电话簿列白名单：上游实测有值的 7 列。PowerFlag / SpName 因上游 join 写错恒空，故不投影；
// Sys_RowIndex_Number 是上游分页辅助列，对模型无意义，一并丢掉。
const TEL_KEEP = ['SubSysName', 'GroupName', 'PhoneNumber', 'PhoneType', 'UserDes', 'IsRecording', 'CallFNumbers'];

// 通话记录列白名单：通话类型上游没起别名，列名就叫 ItemName（不是 CallTypeName）。
const CALL_KEEP = ['CallingNumber', 'CallingName', 'CalledNumber', 'CalledName', 'ItemName', 'CallTime', 'ETime', 'IsC', 'HaveRecording'];

// 电话簿：先按「子系统+号码+名称」去重（1027 会被 3 个分组放大成 3 倍，见文件头），再投影。
// deduped 告知模型被折叠掉多少行，避免它把重复行数当成号码数。
// stats.byType 由服务端算好（按号码类型计数）——模型不必、也不许按明细自己数，
// 否则遇到预览截断就会"补空白"，实测出过把 9 固话+2 手机+1 广播电话+1 外线答成"12 固话+1 手机"的错。
const countBy = (rows, keyFn) => {
  const m = {};
  for (const r of rows) {
    const k = keyFn(r) ?? '(未分类)';
    m[k] = (m[k] || 0) + 1;
  }
  return m;
};

const phonebookView = (data) => {
  const rows = rowsOf(data);
  const seen = new Set();
  const uniq = [];
  for (const r of rows) {
    const k = `${r?.SubSysName ?? ''}|${r?.PhoneNumber ?? ''}|${r?.UserDes ?? ''}`;
    if (seen.has(k)) continue;
    seen.add(k);
    uniq.push(r);
  }
  const out = project(uniq, TEL_KEEP, PHONEBOOK_CAP);
  const dropped = rows.length - uniq.length;
  const stats = { byType: countBy(uniq, (r) => r?.PhoneType) };
  const withTransfer = uniq.filter((r) => String(r?.CallFNumbers ?? '').trim()).length;
  const recording = uniq.filter((r) => r?.IsRecording === true || r?.IsRecording === 1).length;
  stats.withRecording = recording;
  stats.withCallForward = withTransfer;
  // 分组分布：1027 会显示 3 个广播分组，1028/1036 无分组故落在"(未分组)"
  stats.byGroup = countBy(uniq, (r) => (String(r?.GroupName ?? '').trim() ? r.GroupName : '(未分组)'));
  return { ...out, stats, ...(dropped ? { deduped: dropped } : {}) };
};

// 通话记录：接通/未接通、有录音、按通话类型计数，同样在服务端算好再给模型。
const callRecordsView = (data) => {
  const rows = rowsOf(data);
  const out = project(rows, CALL_KEEP, CALL_CAP);
  const isOn = (v) => v === true || v === 1 || v === '1' || v === 'true';
  const times = rows.map((r) => r?.CallTime).filter((v) => v !== null && v !== undefined && String(v).trim() !== '').sort();
  return {
    ...out,
    stats: {
      connected: rows.filter((r) => isOn(r?.IsC)).length,
      missed: rows.filter((r) => !isOn(r?.IsC)).length,
      withRecording: rows.filter((r) => isOn(r?.HaveRecording)).length,
      byType: countBy(rows, (r) => r?.ItemName),
      timeRange: { first: times.length ? times[0] : null, last: times.length ? times[times.length - 1] : null },
    },
  };
};

export default {
  domain: 'comms',
  methods: [
    {
      action: 'phonebook',
      desc: '井下电话簿查询：按煤矿 + 业务系统取电话簿条目（号码、名称、分组、号码类型、是否录音、呼叫转移号码）。keyword 模糊过滤号码/名称；groupId 限定电话分组（来自 device-groups 的分组 Id，0＝全部分组）；telType 为号码类型 Id（0＝全部类型）。三个业务系统都有数据：1027 井下广播（7001-7004 广播电话，4 个号码）、1028 无线通信（13 条：调度/科室/急救/手机/外线）、1036 调度通信（6 条：调度总台 9001-9006）。⚠ 1027 因上游分组 join 缺陷会按分组数重复，本动作已按号码去重并给出 deduped 行数；`权限标志`/`特殊号码名称` 两列恒为空是上游 SQL 缺陷，不代表数据缺失。total=0 才说明该子系统确实没有电话簿数据。分类计数已由 stats.byType 给出，直接引用，不要自己按明细行数推算。列表结果请调 answer operation=table 引用 dataRef 出分页表，不要在正文写 markdown 表（markdown 只有 10 行预览，用户翻不到后面的数据）。',
      url: '/BroadcastMonitor/BroadcastMDevice/GetTelPhonebookInfo',
      params: {
        unitId: '煤矿 Id（必填，来自 resolve_unit_id）',
        subSysId: '业务系统 Id（必填，来自 resolve_subsystem_id）：1027 井下广播 / 1028 无线通信 / 1036 调度通信',
        keyword: '号码 / 名称模糊关键词（上游 name）',
        groupId: '可选，电话分组 Id（来自 device-groups），省略＝全部分组；⚠ 1027 有 3 个分组但 groupId 过滤走的是分组视图 Id，与电话簿不构成外键，传非 0 值基本查不到',
        telType: '可选，号码类型 Id：7 广播电话 / 8 固定电话 / 2 4G移动手机 / 9 外部号码；省略＝全部类型',
      },
      // 上游 5 个参数全 required：groupId/telType 用 0 兜底（实测被接受且不报错），name 空串＝不过滤。
      mapParams: ({ unitId, subSysId, keyword, groupId, telType } = {}) => ({
        unitId,
        subSysId,
        groupId: groupId ?? 0,
        telType: telType ?? 0,
        name: keyword || '',
      }),
      transform: (data) => phonebookView(data),
      returns: {
        total: '去重后条目数',
        returned: '返回行数（框架只回前 10 行预览，别拿 rows 数全量；全量口径看 total/stats）',
        truncated: '是否超 50 行',
        deduped: '被去重掉的行数（1027 按分组重复时出现）',
        stats: '{ byType: 按号码类型计数, byGroup: 按分组计数, withRecording: 开录音的号码数, withCallForward: 有呼叫转移的号码数 }',
        rows: '[SubSysName, GroupName, PhoneNumber, PhoneType, UserDes, IsRecording, CallFNumbers]',
      },
      caveats: [
        '1027 井下广播的 4 个号码在上游会按 3 个分组各返回一次（共 12 行），本动作已按"子系统+号码+名称"去重，total 是去重后的数；stats.byGroup 同样基于去重后的首行，1027 的号码只会落在第一个分组上，不代表该号码只属于那个分组。',
        '`权限标志`（PowerFlag）与 `特殊号码名称`（SpName）恒为空——上游 join 条件写错（b.DTypeId 恒 4802），不是数据缺失。',
        '`分组名称`（GroupName）在 1027 显示的是广播设备分组（PValueMonitor2-测试-*），1028/1036 无分组故为空。',
      ],
    },
    {
      action: 'call-records',
      desc: '井下电话通话记录查询：按煤矿 + 业务系统 + 时间区间取通话明细（主叫/被叫号码与名称、通话类型、开始/结束时间、是否接通、是否有录音）。bTime/eTime 缺省为最近 7 天（本地时间，格式 YYYY-MM-DD HH:mm:ss）；keyword 模糊过滤号码/名称；isC 过滤是否接通、haveRecording 过滤是否有录音（-1＝不限）。当前库有 34 条且全部落在最近 7 天内：1028 无线通信 20 条、1036 调度通信 8 条、1027 井下广播 6 条。⚠ 上游只按时间区间过滤，查更早的记录必须显式传 bTime/eTime，否则 total=0 只说明"该时段内没有记录"。接通/未接通、有录音、按类型计数已由 stats 给出，直接引用，不要自己按明细推算。列表结果请调 answer operation=table 引用 dataRef 出分页表，不要在正文写 markdown 表（markdown 只有 10 行预览，用户翻不到后面的数据）。',
      url: '/BroadcastMonitor/BroadcastMDevice/GetTelCallRecordInfo',
      params: {
        unitId: '可选，煤矿 Id（来自 resolve_unit_id）',
        subSysId: '可选，业务系统 Id（来自 resolve_subsystem_id，电话场景取"无线通信"）',
        bTime: '可选，通话时间下限（YYYY-MM-DD HH:mm:ss）；与 eTime 一起省略时默认最近 7 天',
        eTime: '可选，通话时间上限（YYYY-MM-DD HH:mm:ss）；与 bTime 一起省略时默认最近 7 天',
        keyword: '号码 / 名称模糊关键词（上游 filterTxt）',
        isC: '可选，是否接通：1 接通 / 0 未接通；省略＝不限',
        haveRecording: '可选，是否有录音：1 有 / 0 无；省略＝不限',
      },
      // 上游 required：bTime/eTime/filterTxt/isC/haveRecording。时间缺省算最近 7 天（两端必须同时给，
      // 只给一端时另一端按 7 天区间补齐，避免因半截时间触发上游 201）。
      mapParams: ({ unitId, subSysId, bTime, eTime, keyword, isC, haveRecording } = {}) => {
        const hasBegin = Boolean(bTime);
        const hasEnd = Boolean(eTime);
        let begin = bTime || '';
        let end = eTime || '';
        if (!hasBegin || !hasEnd) {
          const now = new Date();
          const from = new Date(now.getTime() - 7 * 24 * 3600 * 1000);
          begin = hasBegin ? String(bTime) : fmtLocal(from);
          end = hasEnd ? String(eTime) : fmtLocal(now);
        }
        return {
          unitId,
          subSysId,
          bTime: begin,
          eTime: end,
          filterTxt: keyword || '',
          isC: isC ?? -1,
          haveRecording: haveRecording ?? -1,
        };
      },
      transform: (data) => callRecordsView(data),
      returns: {
        total: '记录数',
        returned: '返回行数（框架只回前 10 行预览，别拿 rows 数全量；全量口径看 total/stats）',
        truncated: '是否超 50 行',
        stats: '{ connected: 接通数, missed: 未接通数, withRecording: 有录音数, byType: 按通话类型计数, timeRange: 时间跨度 first/last }',
        rows: '[CallingNumber, CallingName, CalledNumber, CalledName, ItemName(通话类型), CallTime, ETime, IsC, HaveRecording]',
      },
      caveats: [
        '时间窗是唯一硬过滤：不传 bTime/eTime 只查最近 7 天；问"上周""上个月"必须显式传区间，否则会答成"没有通话记录"。',
        '未接通的记录 ETime 为空、HaveRecording=0；IsC=0 过滤可查未接来电。',
        'keyword 是上游在内存里做的拼音/包含匹配，能匹配号码、主叫名、被叫名。',
      ],
    },
  ],
};
