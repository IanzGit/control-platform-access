// ============================================================================
// 二次处理方法库 · 数据质量运维（dataops）· 数据接入 / 采集状态
// ----------------------------------------------------------------------------
// 本文件覆盖两个运维接口（都挂在 dataops 域）：
//   · collect-status —— /OM/OM/RealDataTransmitSubSysStatus_Data_FromRedis（数据实时采集总体状态）
//   · network-status —— /OM/OM/GetNetworkRealStatus（从 Redis 获取采集网络状态）
//
// 实测（2026-11-06 直连 UPSTREAM_BASE，麦垛山煤矿 unitId=10002）：
//   · collect-status 稳定返回 22 个子系统 / 18 列，GET、POST 都可；
//   · 上游参数只有 subSysId 生效（=1001 → 1 条）；**onlyEx 与 nodeId 实测完全无效**
//     （onlyEx=1、onlyEx=2、nodeId=2 都还是 22 条），unitId 也不起收窄作用
//     ——所以「只看异常」在加工层本地实现，不再往上游发这种假参数；
//   · StatusId：1 = 正常、0 = 异常（实测 6 个异常：电力监控 / 综掘 / 粉煤灰 / 双重预防 / 井下广播 / 灾害预警）；
//   · RealData 是**JSON 字符串**（数组，每项 Name / DataCategory(1定义 2实时 3统计) / StatusId(0|1) / LIOTime…），
//     必须由加工层 parse，否则模型只看到一坨转义字符串，无法回答「哪类数据没进来」；
//   · NetworkStatus / NetworkRealData **22 行全为 null**：网络中断信息不在本接口，
//     要回答「网络是否正常」请用同域的 network-status（GetNetworkRealStatus）；
//   · 计数列：双重预防(2016)/灾害预警(3000) 的 PointNum 等 6 列全 null（子系统未上报统计，**null ≠ 0 个测点**）；
//     FaultPointNum 只有视频监控有值（实测 166），其余为 0 不代表「无故障」；
//   · **LUTime 全表统一 2026-05-14 09:06:28（比当前早约半年）**：本接口读的是 Redis 快照、不是逐次轮询，
//     StatusId 只代表快照那一刻；各子系统 LIOTime 才是它最近一次上报的时间（有的一年多前就停了）。
//   · network-status 曾长期固定失败（2026-11-06：Method not found: IpWhitelistHelper.IsInWhitelist_DC，
//     后端程序集缺方法）。**2026-11-25 复测已恢复**：GET/POST 都可用，返回 17 行、Result 0/1/2 齐全，
//     subSysId / status / onlyEx 三个参数都由上游真过滤（与 collect-status 的 onlyEx 必须本地实现相反）。
//     注意上游对未定义的 status（如 3、4）**静默返回 0 行且 IsSuccess=true**，故加工层加了取值校验。
//
// 呈现走通用报表视图（两个动作各声明 reportCode，view 由 core 的 publish 自动置 report-table）。
// 模板经 POST /Core/Report/GetReportConfig（reportCode 只能走 form/query）实测：
//   · collect-status → OM_OM_RealDataTransmitTotalStatus，TempletID=3188，Url/Title 均为空（取数地址由信封
//     source.url 提供）。14 列里 11 列 IsShow=true：系统 / 子系统ID / 数据上传状态(RealData) / 网络状态(NetworkRealData) /
//     IO采集时间 / 最后更新时间 / 监测点 / 实时点 / 无值 / 空值 / 故障，后 5 个计数列被 ColGroups 合成「监测点」一组；
//     **StatusId、NetworkStatus、Department 是隐藏位**（Department 接口根本不返回）。所以报表里看不到「正常/异常」列，
//     异常判断只能读加工层的 statusText / byStatus / staleSubSys。
//   · RealData 在模板里就是原始 JSON 串（Format 为空、无 formatter），报表会原样显示一坨转义文本；加工层已把它
//     parse 成 dataKinds / missingData（includeItems=true 再给 dataItems），模型读这些字段而不是读串。
//   · network-status → IO_NetworkStatus，TempletID=5301。16 列里 9 列 IsShow=true：进程(PName) / 数据源(Name) /
//     地址(Source) / 采集协议(Protocol) / 状态(Result) / 上次检测结果(LastResult) / 上次检测时间(LastTime) /
//     所属部门 / 系统厂家；Port/PCode/Id/SubSysId/SubSystemName/OrderNum/Sys_RowIndex_Number 隐藏。
//     **Result 列带 Formatter**：0 正常 / 1 网络中断 / 2 端口中断 / 9 网络未知，另有 Styler 三色标注，
//     所以 rows 必须保留 Result 的数字原值，不能替上游翻成中文（否则映射与配色都失效）。
//     实测 LastResult 与 Result 一一对应（0/正常、1/网络中断、2/端口中断），两者不是两套口径。
//   · 两个模板都是 clientPaging、PageSize=200，故 rows 原样全量透传（不投影、不改名、不改值），分页交给报表组件；
//     加工结论只作为附加列挂在行尾（模板未声明它们 → 报表不渲染，模型预览能读）。
// ============================================================================
import { rowsOf, groupCount } from '../../../../domain/primitives.mjs';

// 报表模板代码（C# 端维护）：只决定呈现列，方法侧不写死组件名。
const REPORT_COLLECT = 'OM_OM_RealDataTransmitTotalStatus';
const REPORT_NETWORK = 'IO_NetworkStatus';

// 上游 SubSystemType 取值（字典 1101 口径，与 shared/point.mjs 的 subSysTypeFlag 一致）
const TYPE_NAME = { 1: '安全监测', 2: '设备监控', 3: '人员定位', 4: '通讯联络', 5: '安全管理', 6: '生产调度', 99: '其他' };

// Result 取值：与报表模板 IO_NetworkStatus 的 Result 列 Formatter 完全一致（0 正面 / 1、2 告警 / 9 未知）。
// 9 当前无数据，但模板已声明，故一并保留映射；不得把 9 归入「正常」。
const STATUS_NAME = { 0: '正常', 1: '网络中断', 2: '端口中断', 9: '网络未知' };
const STATUS_ALLOWED = Object.keys(STATUS_NAME).map(Number);

// 快照时间距今 / 子系统最后上报距今超过这个天数，就在 note 里点名（避免把半年前的快照当实时）
const STALE_DAYS = 1;

const blankCell = (v) => {
  if (v === undefined || v === null) return null;
  if (typeof v === 'string') { const s = v.trim(); return s === '' ? null : s; }
  return v;
};

const parseTime = (s) => {
  const t = Date.parse(String(s ?? '').trim().replace(' ', 'T'));
  return Number.isFinite(t) ? t : null;
};

// 本地时间文本。不能用 toISOString：那是 UTC，算「距今多少分钟」会整体偏 8 小时。
const nowLocalText = () => {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
};

const minutesBetween = (from, to) => {
  const a = parseTime(from);
  const b = parseTime(to);
  return a === null || b === null ? null : Math.round((b - a) / 60000);
};

// 源地址可疑点：只描述"看起来不对"，不断言现场断网。
// 上游 Source 可能是 host、host:port 或 host:port:slaveId，先剥后缀再判主机段。
const sourceIssueOf = (source) => {
  const raw = blankCell(source);
  if (raw === null) return '未填源地址';
  const s = String(raw).trim();
  const host = s.split(':')[0].trim();
  if (/^127\./.test(host)) return `回环地址段（${host}），疑似应为 172.17.x，需核对采集配置`;
  if (/^0\./.test(host) || host === '0') return `无效地址段（${host}）`;
  const isIpv4 = /^\d{1,3}(\.\d{1,3}){3}$/.test(host);
  const isHostname = !isIpv4 && host.includes('.') && /^[A-Za-z0-9][A-Za-z0-9.-]*$/.test(host);
  return isIpv4 || isHostname ? null : `不是有效地址（${s}），疑似录入错误`;
};

const daysBetween = (from, to) => {
  const a = parseTime(from);
  const b = parseTime(to);
  return a === null || b === null ? null : Math.round(((b - a) / 86400000) * 10) / 10;
};

// RealData 串 → 数据项数组；坏串不抛错，返回 []（上游会把 JSON 存在字符串列里）
const parseItems = (raw) => {
  if (!raw) return [];
  if (Array.isArray(raw)) return raw;
  try {
    const j = JSON.parse(String(raw));
    return Array.isArray(j) ? j : [];
  } catch {
    return [];
  }
};

const CATEGORY_NAME = { 1: '定义', 2: '实时', 3: '统计' };

export default {
  domain: 'dataops',
  methods: [
    {
      action: 'collect-status',
      desc: '各业务子系统的数据接入状态（数据采集有没有停、哪些数据类没进来）。'
        + '每个子系统一行：StatusId（1正常 / 0异常）、测点总数与有实时值的测点数、故障/错误点数、'
        + '数据类型汇总（dataKinds / missingData：哪些数据类没进来；includeItems=true 时给 dataItems 明细）。'
        + '⚠ 本接口读的是 Redis 快照：LUTime 全表统一、实测比当前早约半年，StatusId 只代表快照那一刻；'
        + '要看"这个系统现在还在传数据吗"，请读该行的 LIOTime（最后上报时间）与 staleDays，而不是只看 StatusId。'
        + '⚠ NetworkStatus / NetworkRealData 两列上游恒为 null，网络通断不要用本动作回答（改用同域 network-status）；'
        + 'PointNum 为 null 表示该子系统根本没上报统计（不是 0 个测点）。'
        + 'onlyEx 是加工层本地过滤（上游该参数实测无效）：1 = 只看总状态异常的子系统，2 = 只看有数据类没进来的子系统。'
        + '呈现走报表模板 OM_OM_RealDataTransmitTotalStatus（TempletID 3188，11 列可见）；模板把 StatusId 设为隐藏列，'
        + '所以表格里看不到「正常/异常」，异常结论读本动作的 statusText / byStatus / staleSubSys。',
      url: '/OM/OM/RealDataTransmitSubSysStatus_Data_FromRedis',
      params: {
        subSysId: '可选，只查某一个业务系统 Id（上游唯一真正生效的过滤条件）；省略查全部（实测 22 个）',
        onlyEx: '可选，本地过滤：1 只看 StatusId=0（总体异常）的子系统；2 只看存在某个数据类未接入的子系统；省略返回全部',
        includeItems: '可选，true 时把每个子系统的数据类明细（dataItems）一并返回；默认只给汇总，避免刷屏',
      },
      // 上游只认 subSysId（unitId/onlyEx/nodeId 实测无效），故只把一个真参数发上去，其余本地处理。
      mapParams: ({ subSysId } = {}) => {
        const id = String(subSysId ?? '').trim();
        return /^\d+$/.test(id) ? { subSysId: id } : {};
      },
      transform: (data, params) => {
        const p = params || {};
        const all = rowsOf(data);
        const nowText = new Date().toISOString().slice(0, 19).replace('T', ' ');
        const onlyEx = Number(p.onlyEx ?? 0);

        const base = all.map((r) => {
          const items = parseItems(r?.RealData);
          const flows = items.map((i) => ({
            Name: blankCell(i?.Name),
            category: CATEGORY_NAME[Number(i?.DataCategory)] || blankCell(i?.DataCategory),
            ok: Number(i?.StatusId) === 1,
            LIOTime: blankCell(i?.LIOTime),
          }));
          const missing = flows.filter((f) => !f.ok).map((f) => f.Name || f.category);
          const statusId = Number(r?.StatusId);
          const num = (k) => (blankCell(r?.[k]) === null ? null : Number(r[k]));
          return {
            SubSysId: r?.SubSysId ?? null,
            SubSysName: blankCell(r?.SubSysName),
            SubSystemType: r?.SubSystemType ?? null,
            SubSystemTypeName: TYPE_NAME[Number(r?.SubSystemType)] || null,
            StatusId: blankCell(r?.StatusId),
            statusText: statusId === 1 ? '正常' : statusId === 0 ? '异常' : '未知',
            PointNum: num('PointNum'),
            RealPointNum: num('RealPointNum'),
            NoRealPointNum: num('NoRealPointNum'),
            FaultPointNum: num('FaultPointNum'),
            ErrorPointNum: num('ErrorPointNum'),
            LIOTime: blankCell(r?.LIOTime),
            staleDays: daysBetween(r?.LIOTime, r?.LUTime ?? nowText),
            dataKinds: flows.length,
            missingData: missing.length ? missing.slice(0, 6) : [],
            ...(p.includeItems === true || p.includeItems === 'true' ? { dataItems: flows } : {}),
          };
        });

        // 报表按模板 Field 取列，故 rows 必须保留上游 18 列原样（含模板要显示的 RealData / NetworkRealData /
        // LUTime / EmptyPointNum），加工结论只作为附加列挂在行尾。
        const enriched = all.map((r, i) => ({
          ...r,
          statusText: base[i].statusText,
          SubSystemTypeName: base[i].SubSystemTypeName,
          staleDays: base[i].staleDays,
          dataKinds: base[i].dataKinds,
          missingData: base[i].missingData,
          ...(base[i].dataItems ? { dataItems: base[i].dataItems } : {}),
        }));
        const keep = (i) => (onlyEx === 1 ? Number(base[i].StatusId) !== 1
          : onlyEx === 2 ? base[i].missingData.length > 0 : true);
        const rows = enriched.filter((_, i) => keep(i));

        // 汇总只统计「上报了」的行：null 参与求和会被当成 0，正是要避免的口径错误。
        // 读上游原始行 all（不是加工视图 base）：EmptyPointNum 等列不在 base 里，读 base 会拿到 undefined → NaN。
        const sumOf = (k) => all.reduce((s, r) => {
          const v = blankCell(r?.[k]);
          const n = v === null ? 0 : Number(v);
          return s + (Number.isFinite(n) ? n : 0);
        }, 0);
        const unreported = base.filter((r) => r.PointNum === null).map((r) => r.SubSysName);
        const staleSubSys = base
          .filter((r) => r.staleDays !== null && r.staleDays > STALE_DAYS)
          .map((r) => ({ SubSysName: r.SubSysName, LIOTime: r.LIOTime, staleDays: r.staleDays }))
          .sort((a, b) => b.staleDays - a.staleDays);

        const pointSum = sumOf('PointNum');
        const realSum = sumOf('RealPointNum');
        const lutime = blankCell(all[0]?.LUTime);
        const snapshotAgeDays = daysBetween(lutime, nowText);
        const scopeParts = [];
        if (blankCell(p.subSysId) !== null) scopeParts.push(`子系统 ${p.subSysId}`);
        if (onlyEx === 1) scopeParts.push('仅总体异常');
        if (onlyEx === 2) scopeParts.push('仅有数据类未接入');
        const scope = scopeParts.join(' / ');

        const notes = [];
        if (lutime) {
          notes.push(`快照时间 LUTime=${lutime}${snapshotAgeDays !== null ? `，距今 ${snapshotAgeDays} 天` : ''}：本接口读 Redis 快照而非实时轮询，StatusId/计数都只代表那一刻，不要当成"现在"。`);
        }
        if (staleSubSys.length) {
          const top = staleSubSys.slice(0, 5).map((x) => `${x.SubSysName}(${x.staleDays} 天)`).join('、');
          notes.push(`按最后上报时间 LIOTime 相对快照滞后超过 ${STALE_DAYS} 天的有 ${staleSubSys.length} 个：${top}${staleSubSys.length > 5 ? ' 等' : ''}——这些是真正该查的断采对象。`);
        }
        notes.push('NetworkStatus / NetworkRealData 上游 22 行全为 null：网络通断不能用本动作回答，请改用同域 network-status（采集节点到采集服务的通断）。');
        notes.push('FaultPointNum / ErrorPointNum 只有少数子系统填了值（实测仅视频监控 FaultPointNum=166），其余为 0 不代表无故障；问故障明细要下钻到对应子系统的测点值接口。');
        if (unreported.length) notes.push(`${unreported.join('、')} 的测点计数列全为 null：该子系统没上报统计，不能读成"0 个测点"。`);
        if (onlyEx) notes.push(`onlyEx=${onlyEx} 是本地过滤（上游 onlyEx 实测无效，传了也是全量 22 条）。`);
        notes.push(`报表按模板 ${REPORT_COLLECT}（TempletID 3188）呈现 11 列，StatusId / NetworkStatus 是隐藏位：表格里看不到「正常/异常」列，异常判断读 statusText、byStatus 与 staleSubSys。`);
        notes.push('RealData 列在报表里是上游 JSON 串原样（模板无 formatter），已解析为 dataKinds / missingData；NetworkRealData 恒 null，报表「网络状态」列整列空白不代表网络正常。');
        notes.push('RealData 长串使本动作回包很大：走冷层 call_api 时会被通用字符上限折行（实测 22 行压到 5 行、truncated:true），那不是子系统只有 5 个；要全量请用本域工具或在报表中查看完整数据。');

        return {
          total: rows.length,
          upstreamTotal: all.length,
          reportCode: REPORT_COLLECT,
          title: `数据采集总体状态${scope ? ` · ${scope}` : ''}`,
          snapshot: { LUTime: lutime, ageDays: snapshotAgeDays, stale: snapshotAgeDays !== null && snapshotAgeDays > STALE_DAYS },
          byStatus: groupCount(base, 'statusText'),
          byType: groupCount(base, 'SubSystemTypeName'),
          points: {
            pointSum,
            realPointSum: realSum,
            noRealPointSum: pointSum && realSum ? pointSum - realSum : null,
            emptySum: sumOf('EmptyPointNum'),
            faultSum: sumOf('FaultPointNum'),
            errorSum: sumOf('ErrorPointNum'),
            unreported,
          },
          realRate: pointSum ? `${Math.round((realSum / pointSum) * 1000) / 10}%` : null,
          staleSubSys,
          rows,
          notes,
        };
      },
      returns: {
        total: '本次返回的子系统条数（受 onlyEx / subSysId 收窄）',
        upstreamTotal: '上游实际返回条数（全量 22）',
        reportCode: '报表模板代码 OM_OM_RealDataTransmitTotalStatus（TempletID 3188，决定呈现列，方法侧不写死组件名）',
        title: '随信封下发的标题（含子系统 / onlyEx 条件）',
        snapshot: '{ LUTime, ageDays, stale }：Redis 快照时间与距今天数（ageDays 大 → 数据只代表半年前）',
        byStatus: '{ 正常 / 异常 / 未知: 条数 }',
        byType: '{ 子系统类型: 条数 }',
        points: '{ pointSum, realPointSum, noRealPointSum, emptySum, faultSum, errorSum, unreported[] }：仅对上报了统计的子系统求和（null 不参与）',
        realRate: '有实时值测点占比（快照口径）',
        staleSubSys: '[{ SubSysName, LIOTime, staleDays }]：按最后上报时间排序的滞后子系统',
        rows: '上游 18 列原样透传（SubSysId / SubSysName / OrderNum / SubSystemType / UnitId / StatusId / RealData(JSON串) / LIOTime / LUTime / NetworkStatus / NetworkRealData / PointNum / RealPointNum / NoRealPointNum / EmptyPointNum / FaultPointNum / ErrorPointNum / Sys_RowIndex_Number）+ 行尾附加加工列 statusText / SubSystemTypeName / staleDays / dataKinds / missingData[] / dataItems?（附加列模板未声明，报表不渲染，供模型读）',
        notes: '快照口径、网络列为空、计数列语义、onlyEx 本地过滤，以及报表隐藏列与 RealData 原样呈现的说明',
      },
    },
    {
      action: 'network-status',
      desc: '采集网络状态：每个采集节点（数据源）一行，看它到采集服务的通断（Redis 快照）。'
        + 'Result / statusText：0 正常、1 网络中断、2 端口中断、9 网络未知；LastResult 是同一判定的文字版，'
        + 'LastTime 是这次判定的时间。'
        + '汇总：byResult（各状态条数）、bySubSystem（子系统维度）、byCollector（采集进程维度）、'
        + 'abnormal（异常行）、sourceIssues（源地址疑似配错）、duplicates（重复登记）、freshness（LastTime 与距今分钟数）。'
        + '三个参数都是上游真过滤：status 选状态（只收 0/1/2/9；其它值上游会静默返回 0 行，本动作已拦下并报参数错）、'
        + 'subSysId 限子系统、onlyEx=true 等价于只看 Result≠0（false 或省略等于不过滤，不是"只看正常"）。'
        + '⚠ LastTime 全表同一时刻（Redis 批量刷新），只代表那一瞬，不能用来算"某个节点多久没检测"；'
        + '问"数据还在传吗"要用同域的 collect-status 看 LIOTime。'
        + '⚠ Result≠0 的行源地址多为配置错误（127.x 回环段 / 无点号），先核对采集配置再判现场断网，明细见 sourceIssues。'
        + '呈现走报表模板 IO_NetworkStatus（TempletID 5301，9 列可见；Result 列自带 0/1/2/9 中文映射与配色，故 rows 保留原始数字）。',
      url: '/OM/OM/GetNetworkRealStatus',
      params: {
        subSysId: '可选，业务系统 Id（上游真过滤）；省略查全部子系统',
        status: '可选，网络状态：0 正常 / 1 网络中断 / 2 端口中断 / 9 网络未知。其它值上游静默返回 0 行，本动作会直接报参数错',
        onlyEx: '可选，true = 只看异常（Result≠0）；false 或省略 = 不过滤（不是"只看正常"）',
      },
      // 三个参数上游都生效（2026-11-25 实测），原样透传，不做本地过滤。
      mapParams: (p = {}) => {
        const out = {};
        const id = String(blankCell(p.subSysId) ?? '').trim();
        if (/^\d+$/.test(id)) out.subSysId = id;
        const st = String(blankCell(p.status) ?? '').trim();
        if (/^\d+$/.test(st)) out.status = st;
        if (p.onlyEx === true || p.onlyEx === 'true' || p.onlyEx === 1 || p.onlyEx === '1') out.onlyEx = true;
        return out;
      },
      // status 传 3/4 这类未定义值时上游照样回 IsSuccess=true、total=0，模型会误报"没有网络异常"，
      // 故在本地拦成参数错误，不给假阴性留口子。
      validateParams: (p = {}) => {
        const st = String(blankCell(p.status) ?? '').trim();
        if (!st) return null;
        return STATUS_ALLOWED.includes(Number(st)) ? null
          : `status 只能是 ${STATUS_ALLOWED.join(' / ')}（正常 / 网络中断 / 端口中断 / 网络未知）；`
            + '上游对其它值会静默返回 0 行，不能据此回答"当前没有网络异常"';
      },
      // 报表按模板 Field 取列，rows 必须保留上游原值：模板 Result 列的 Formatter 靠数字 0/1/2/9 映射中文、
      // Styler 靠它上色，一旦改成中文文本，映射与配色全失效。加工结论只作为行尾附加列（模板未声明 → 不渲染）。
      // 模板是 clientPaging（PageSize 200），17 行量级全量透传，分页交给报表组件。
      transform: (data) => {
        const all = rowsOf(data);
        // 必须先挡掉空值：Number(null) 和 Number('') 都是 0，会直接把"未上报"错映射成"正常"。
        const statusTextOf = (v) => {
          if (v === null || v === undefined || String(v).trim() === '') return '未知';
          return STATUS_NAME[Number(v)] ?? '未知';
        };
        const rows = all.map((r) => {
          const o = {};
          for (const [k, v] of Object.entries(r || {})) o[k] = blankCell(v);
          const sourceIssue = sourceIssueOf(r?.Source);
          return { ...o, statusText: statusTextOf(r?.Result), ...(sourceIssue ? { sourceIssue } : {}) };
        });

        // 按 statusText 判定而不是 Number(Result)===0：Result 缺失时 Number(null) 也是 0，
        // 会把"未上报"错当成"正常"，正是这里要避免的口径错误。
        const isAbnormal = (r) => r.statusText !== '正常';
        const abnormal = rows
          .filter(isAbnormal)
          .map((r) => ({
            Id: r.Id, SubSystemName: r.SubSystemName, Name: r.Name, Source: r.Source, Port: r.Port,
            Protocol: r.Protocol, Result: r.Result, statusText: r.statusText,
            ...(r.sourceIssue ? { sourceIssue: r.sourceIssue } : {}),
          }));
        const sourceIssues = rows
          .filter((r) => r.sourceIssue)
          .map((r) => ({ Id: r.Id, SubSystemName: r.SubSystemName, Name: r.Name, Source: r.Source, Result: r.Result, statusText: r.statusText, issue: r.sourceIssue }));

        // 固定顺序输出，避免对象键按插入序漂移导致每次回包顺序不同。
        const byResult = {};
        for (const name of Object.values(STATUS_NAME)) {
          const n = rows.filter((r) => r.statusText === name).length;
          if (n) byResult[name] = n;
        }
        const unknown = rows.length - Object.values(byResult).reduce((a, b) => a + b, 0);
        if (unknown > 0) byResult['未知'] = unknown;

        const roll = (keyOf) => {
          const m = new Map();
          for (const r of rows) {
            const k = keyOf(r) ?? '(未填)';
            const o = m.get(k) ?? { key: k, total: 0, abnormal: 0 };
            o.total += 1;
            if (isAbnormal(r)) o.abnormal += 1;
            m.set(k, o);
          }
          return [...m.values()].sort((a, b) => b.abnormal - a.abnormal || b.total - a.total);
        };
        const bySubSystem = roll((r) => r.SubSystemName).map(({ key, ...rest }) => ({ SubSystemName: key, ...rest }));
        const byCollector = roll((r) => [r.PCode, r.PName].filter(Boolean).join(' ') || null)
          .map(({ key, ...rest }) => ({ collector: key, ...rest }));

        // 同子系统 + 同地址 + 同端口 + 同协议、仅 Id 不同 → 上游重复登记，数节点时要去重。
        const dupMap = new Map();
        for (const r of all) {
          const k = [r?.SubSysId, r?.Name, r?.Source, r?.Port ?? '', r?.Protocol ?? ''].map((v) => String(v ?? '')).join('|');
          dupMap.set(k, [...(dupMap.get(k) ?? []), r?.Id ?? null]);
        }
        const duplicates = [...dupMap.entries()].filter(([, ids]) => ids.length > 1)
          .map(([key, Ids]) => {
            const [subSysId, name, source, port, protocol] = key.split('|');
            return { name, source, subSysId, port, protocol, count: Ids.length, Ids };
          });

        const times = [...new Set(all.map((r) => blankCell(r?.LastTime)).filter(Boolean))].sort();
        const latest = times.length ? times[times.length - 1] : null;
        const freshness = {
          LastTime: latest,
          ageMinutes: latest ? minutesBetween(latest, nowLocalText()) : null,
          distinctTimes: times.length,
        };

        const title = rows.length
          ? `采集网络状态 · ${rows.length} 个节点${abnormal.length ? `，${abnormal.length} 个异常` : '，全部正常'}`
          : '采集网络状态 · 无匹配节点';

        const notes = [];
        if (!rows.length) {
          notes.push('本次 0 行：当前没有符合该筛选条件的采集节点。这不等于"网络全部正常"，也不代表接口异常；'
            + '要看全貌请去掉 status 与 onlyEx 重新查询。');
        }
        if (latest) {
          notes.push(`LastTime=${latest}${freshness.ageMinutes !== null ? `（距本次查询 ${freshness.ageMinutes} 分钟）` : ''}`
            + `${freshness.distinctTimes > 1 ? `，有 ${freshness.distinctTimes} 个不同时刻` : '，全表同一时刻'}：`
            + 'Result 只代表 Redis 快照那一刻，且这是批量刷新时间，不能拿来算"某个节点多久没检测"。');
        }
        if (sourceIssues.length) {
          // 分母必须用全部行：正常行也可能带错误地址（只是当前还通），只说"异常行里有几个"会漏掉这些隐患。
          const abnormalWithIssue = sourceIssues.filter((x) => x.statusText !== '正常');
          const names = abnormalWithIssue.slice(0, 2).map((x) => x.Name).join('、');
          notes.push(`${sourceIssues.length} 个节点的源地址可疑（其中 ${abnormalWithIssue.length} 个正处异常${names ? `：${names}` : ''}），`
            + '疑似把 172.17 录成 127.17 或填了非地址——先核对采集配置，不能直接据此判定现场断网。');
        }
        if (duplicates.length) {
          notes.push(`有 ${duplicates.length} 组重复登记（子系统+地址+端口+协议全同、仅 Id 不同，如 Id ${duplicates[0].Ids.join(' 与 ')}）：`
            + '问"几个采集节点"要按去重算，不能直接按行数报。');
        }
        notes.push('网络通断看本动作；"这个系统的数据还在传吗"看同域 collect-status 的 LIOTime 与 staleDays（两个接口口径不同，不能互相替代）。');

        return {
          total: rows.length,
          reportCode: REPORT_NETWORK,
          title,
          byResult,
          bySubSystem,
          byCollector,
          abnormal,
          sourceIssues,
          duplicates,
          freshness,
          rows,
          notes,
        };
      },
      returns: {
        total: '本次返回的节点行数（受 subSysId / status / onlyEx 收窄）',
        reportCode: '报表模板代码 IO_NetworkStatus（TempletID 5301，9 列可见；Result 列自带 0/1/2/9 映射与配色）',
        title: '随信封下发的标题（含节点数与异常数）',
        byResult: '{ 正常 / 网络中断 / 端口中断 / 网络未知: 条数 }，固定顺序，无数据的取值不出现',
        bySubSystem: '[{ SubSystemName, total, abnormal }]：按子系统聚合，异常多的在前',
        byCollector: '[{ collector, total, abnormal }]：按采集进程（PCode PName）聚合',
        abnormal: '[{ Id, SubSystemName, Name, Source, Port, Protocol, Result, statusText, sourceIssue? }]：Result≠0 的行',
        sourceIssues: '[{ Id, SubSystemName, Name, Source, Result, statusText, issue }]：源地址疑似配错的节点',
        duplicates: '[{ name, source, subSysId, port, protocol, count, Ids }]：同子系统+地址+端口+协议的重复登记',
        freshness: '{ LastTime, ageMinutes, distinctTimes }：LastTime 是批量刷新时间，不是单节点检测时间',
        rows: '上游 20 列原样（Id / PCode / PName / UnitId / SubSysId / Name / Source / Port / Protocol / Result / LastResult / LastTime / Department / Manufacturer / NetworkStatus / LocalIPAddr / SubSystemName / OrderNum / IsICN / Sys_RowIndex_Number）+ 行尾附加 statusText / sourceIssue?（模板未声明，报表不渲染，供模型读）',
        notes: 'LastTime 口径、源地址可疑、重复登记、与 collect-status 的分工',
      },
    },
  ],
};
