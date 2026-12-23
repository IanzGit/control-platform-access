// ============================================================================
// 二次处理方法库 · 安全隐患（hazard）· 隐患管理子系统
// ----------------------------------------------------------------------------
// 本文件是"隐患闭环管理业务系统"的全部二次加工方法，当前 15 条动作按上游控制器分四段：
//   1) 一般隐患（/Base/SafeM_Hazard 的 *General 组，动作 1-7）；
//   2) 重大隐患（*Serious 组，动作 8-11）；
//   3) 相似性分析（*Similarity 组，动作 12-13）；
//   4) 隐患来源 / 隐患专业字典（/Base/SafeM_HazardSource、/Base/SafeM_HazardType，动作 14-15）。
// "子系统"按业务系统划分（隐患闭环管理 = 一个业务系统 = 一个 mjs），不按上游控制器分组；
// 后续若接入其他隐患业务系统（如风险分级管控、应急预案）请在 hazard/ 下另建文件、由 hazard/index.mjs 汇总。
//
// "原始 WebAPI 返回 → 加工成模型可用的紧凑结果"的处理逻辑（core 层）。
// 取数走注入的 fetchData，mapParams 须把用户参数翻译成 allWebapi.json 声明的上游参数名并给必填项兜底。
// 方法按 domain 归组，由 registry 绑进调用方同名域插槽。
//
// 【当前状态：逐接口观察期】
// 上游 /Base/SafeM_Hazard/ 这一族接口参数命名不统一（status vs statusIds、unitIds vs unitId、
// bTime vs bDate），所以每条 spec 自包含：mapParams / transform 全部内联写死，不抽公共工厂——
// 便于逐条独立观察真实回包后再决定哪些值得合并。观察期结束前勿在此文件加共享 helper。
//
// 动作名锚点：QueryNowGeneral 的动作名现为 list-now（曾名 list），answers/interfaces/hazard.yaml 与
// core/answers/runtime.test.mjs 按此名引用，改名须三处同步；其余 answers 视图名 hazard-list/hazard-card
// 是呈现层铭牌，与动作名无关，勿一并改。
// 呈现层两种接法：①transform 给 view 铭牌（本文件现已不用，answers/scenarios 里仍可显式指定 hazard-list）；
// ②transform 只给 reportCode（报表模板）+ title，由 core 的 publish 自动挂共用视图 report-table
// （package views/mine-views/src/views/report/ReportTable.tsx）。四条明细动作（list-now / list-by-date /
// list-now-serious / list-serious）都走第二种，报表列由上游报表模板决定，组件里不固化模板与接口。
//
// 参数命名口径：用户侧统一用 keyword 收模糊词（本库跨域约定，id/mine/point 各动作都这么收），由 mapParams
// 翻成上游的 likeStr/filterTxt；其余过滤项照上游名对外（addrIds/sourceFlags/typeIds/status/levelIds），所见即所传。
// addrName 与 departName 是加工层本地过滤专用：上游未声明这两个参数，传给上游会被 invoke 白名单静默丢弃，
// 所以绝不能进 mapParams。
//
// 存续隐患分两条动作：list-now＝一般隐患，list-now-serious＝重大隐患（同在本文件）。
// 两者是各自独立的记录与 ID 序列，问“当前存续隐患”须分别取数、分别报数，不可用一个代表全部。
// ============================================================================
import { toIdName } from '../../../../domain/primitives.mjs';

// 一般隐患明细的报表模板（列结构与 SafeM_HazardInfoSimpleView 对应）。
// transform 只报这个代码，由 core 自动把 view 指向共用报表视图，组件里不再固化模板与接口。
const REPORT_CODE = 'SafeM_HazardGeneral_Report';
// 重大隐患明细的报表模板（列结构以该模板与真实回包为准）。
const REPORT_CODE_SERIOUS = 'SafeM_HazardSerious_Report';

export default {
  domain: 'hazard',
  methods: [

    // ── 1. QueryNowGeneral · 当前存续一般隐患明细 ─────────────────────────
    // 上游：POST，7 个必填 String 参数（空串＝不过滤）；returnDes 实证：返回与视图 SafeM_HazardInfoSimpleView
    // 同构的 DataTable（已关连出 UnitName、AddrIdName 等外键名称），所以本条可以放心套列白名单。
    // 状态取值来自数据字典 4104，上游在 StaGeneralNumber.statusIds 的说明里逐值写明。
    {
      action: 'list-now',
      desc: '当前存续（未闭环）的一般安全隐患明细：待整改、整改中、已整改待验收都算存续，已销号（状态 50）不在内。重大隐患是另一套记录与 ID 序列，本动作查不到，须用 list-now-serious；问“当前存续隐患有多少”须两个动作分别查、分别报，不能拿本动作的 total 代表全部。keyword 模糊匹配隐患描述；地址/来源/类型/状态走上游过滤；地点名称与整改责任部门由加工层在返回行上本地匹配。本动作没有日期参数，问某段时间的量不能用它。total 与 stats 均为全量（过滤后）统计：byType/bySource/overdue、byCheckStaff（排查人→排查条数）、byReformUnit（整改责任部门→条数）、byReformStatus（整改状态→条数）、byAgeDays（“N天”→存续时长为该天数的条数）与 ageStats（counted/minDays/maxDays/avgDays/medianDays），另有 dataFreshness（latestCheckDate 全量最晚排查日期、daysSince 距查询当日天数，用于判数据是否疑似停更）；overdue 仅统计上游 IsOverDue=1。rows 在模型侧是预览，完整结果由 dataRef 引用。',
      url: '/Base/SafeM_Hazard/QueryNowGeneral',
      params: {
        keyword: '隐患描述模糊过滤（上游 likeStr），省略＝不过滤',
        addrIds: '平台统一地址 ID（Mine_Address.Id），多个逗号分隔；只给了地点名称时先用 resolve_address_id 换 ID，找不到时，直接使用addrName条件查询',
        addrName: '按地点名称模糊过滤 HazardArea 列（平台地址已与隐患自有地址合并到该列：关联了平台地址时是平台地址名，否则是隐患子系统自己的名称）；加工层本地过滤，省略＝不过滤',
        sourceFlags: '隐患来源代码（数据字典 4102），多个逗号分隔，省略＝全部',
        typeIds: '隐患类型代码，多个逗号分隔，省略＝全部',
        status: '隐患状态代码（数据字典 4104）：10未整改 / 20整改中 / 30已整改 / 40已验收；多个逗号分隔，省略＝全部存续',
        departName: '整改责任部门名称模糊过滤 ReformUnit 列（隐患子系统自有的部门，与热层 resolve_depart_id 的平台部门无关）；加工层本地过滤',
      },
      caveats: [
        'keyword 只匹配隐患描述，addrName/departName 只在接口返回的行上本地匹配，三者都不代表煤矿或日期筛选；提问限定煤矿或时间时须核对实际查询参数，未覆盖就换支持该筛选的只读接口，不能把命中数当作指定范围的答案。',
        '本动作只覆盖一般隐患。问“当前存续隐患”须与 list-now-serious 分别取数、分别表述，两个数不可混报。',
        'status 传 50（已销号）与“当前存续”口径互斥，通常返回空行；要查已闭环的历史隐患须改用按时间查询的动作。',
        'byReformStatus 只是库内标志位，不代表整改进度：存续行实测全为“未整改”，而同批行多数已填 ReformedDate；byAgeDays/ageStats 按 CheckDate 到查询当日的自然日差算（未闭环无销号日期可当终点），天数只列最长 40 个。',
      ],
      mapParams: (p) => ({
        relaUnitId: 0,
        unitIds: '',
        addrIds: p.addrIds || '',
        sourceFlags: p.sourceFlags || '',
        typeIds: p.typeIds || '',
        status: p.status || '',
        levelIds: '',
        likeStr: p.keyword || '',
      }),
      transform: (data, params = {}) => {
        // 明细列白名单（13 列，与 mine-views HazardTable 渲染列对齐；CheckStaff 用于排查人统计能逐条回溯）
        const KEEP = ['Id', 'DesText', 'HazardTypeName', 'HazardArea', 'CheckDate', 'CheckStaff', 'ReformDeadline', 'LevelName', 'IsOverDue', 'ReformStatusName', 'ReformUnit', 'ReformStaff', 'HazardSourceName'];
        let raw = Array.isArray(data) ? data : Array.isArray(data?.rows) ? data.rows : [];
        // 本地过滤：addrName/departName 不在上游参数白名单里，只能在返回行上匹配，
        // 所以 total 与 stats 是“过滤后”的口径，必须随结果把这条限制回传给模型。
        const addrName = String(params.addrName ?? '').trim();
        const departName = String(params.departName ?? '').trim();
        const notes = [];
        if (addrName) raw = raw.filter((r) => String(r?.HazardArea ?? '').includes(addrName));
        if (departName) raw = raw.filter((r) => String(r?.ReformUnit ?? '').includes(departName));
        if (addrName || departName) notes.push('addrName/departName 由加工层在接口返回的行上本地匹配（地址比 HazardArea、部门比 ReformUnit），不是上游过滤；total 与 stats 已按过滤后的行重算。');
        const rows = raw.map((r) => {
          const o = {};
          for (const k of KEEP) o[k] = r?.[k];
          return o;
        });
        // 钻取映射：分类名→上游 ID，供视图点击过滤用
        const typeIds = {};
        const sourceIds = {};
        for (const r of raw) {
          if (!r) continue;
          if (r.HazardTypeName != null && r.HazardTypeId != null) typeIds[r.HazardTypeName] = r.HazardTypeId;
          if (r.HazardSourceName != null) sourceIds[r.HazardSourceName] = r.HazardSourceId ?? r.SourceFlag ?? null;
        }
        const count = (key) => {
          const m = {};
          for (const r of rows) { const v = r[key]; if (v != null && v !== '') m[v] = (m[v] || 0) + 1; }
          return m;
        };
        // 分组计数：值取自上游原始行 raw（不受明细列白名单限制），按数量降序写入——
        // 投影层只保留对象的前 60 个键（view-channel bounded），不降序就会把低频项挤掉高频项。
        // cap 用于人名/部门这类无上限的分组：超出部分不假装存下，而是汇成一条提醒。
        const groupCount = (key, emptyLabel, cap) => {
          const m = {};
          for (const r of raw) {
            const v = r?.[key];
            const name = v == null || String(v).trim() === '' ? emptyLabel : String(v).trim();
            if (name == null || name === '') continue;
            m[name] = (m[name] || 0) + 1;
          }
          const sorted = Object.entries(m).sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1));
          const kept = cap && sorted.length > cap ? sorted.slice(0, cap) : sorted;
          const rest = sorted.slice(kept.length);
          return {
            out: Object.fromEntries(kept),
            distinct: sorted.length,
            cut: rest.length,
            cutRows: rest.reduce((n, [, c]) => n + c, 0),
          };
        };
        // 存续时长：未闭环记录没有销号日期可当终点，所以以查询当日为本机零点、按 CheckDate 的自然日差算。
        const today = new Date();
        const t0 = new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime();
        const dayNum = {};
        let ageBad = 0;
        for (const r of raw) {
          const s = String(r?.CheckDate ?? '').slice(0, 10);
          const d = /^\d{4}-\d{2}-\d{2}$/.test(s) ? new Date(`${s}T00:00:00`) : null;
          const days = d && !Number.isNaN(d.getTime()) ? Math.round((t0 - d.getTime()) / 86400000) : -1;
          if (days < 0) { ageBad++; continue; } // 日期缺失、解不出来或在未来，进不了时长分布
          dayNum[days] = (dayNum[days] || 0) + 1;
        }
        const asc = Object.entries(dayNum).map(([n, c]) => [Number(n), c]).sort((a, b) => a[0] - b[0]);
        const ageCounted = asc.reduce((n, [, c]) => n + c, 0);
        const ageTotal = asc.reduce((n, [d, c]) => n + d * c, 0);
        let acc = 0, ageMedian = null;
        for (const [d, c] of asc) { acc += c; if (acc >= Math.ceil(ageCounted / 2)) { ageMedian = d; break; } }
        // 天数基数可以跨年成百上千：只展最长的 40 个天数（风险相关端），短的那部分显式说明未列。
        const AGE_CAP = 40;
        const ageKept = asc.slice(Math.max(0, asc.length - AGE_CAP));
        const byAgeDays = Object.fromEntries(ageKept.map(([d, c]) => [`${d}天`, c]));
        // 数据新鲜度：全量行里最晚的排查日期，及其距查询当日的天数（不依赖预览、给模型一个判停更的现成数字）。
        let latestCheckDate = null;
        for (const r of raw) {
          const s = String(r?.CheckDate ?? '').slice(0, 10);
          if (/^\d{4}-\d{2}-\d{2}$/.test(s) && (latestCheckDate === null || s > latestCheckDate)) latestCheckDate = s;
        }
        const freshnessDays = latestCheckDate ? Math.round((t0 - new Date(`${latestCheckDate}T00:00:00`).getTime()) / 86400000) : null;
        const cuts = [];
        const staff = groupCount('CheckStaff', null, 40);
        const unit = groupCount('ReformUnit', '未提供责任部门', 40);
        const status = groupCount('ReformStatusName', '未提供整改状态', null);
        if (staff.cut) cuts.push(`byCheckStaff 共 ${staff.distinct} 人，仅列前 40（其余 ${staff.cut} 人合计 ${staff.cutRows} 条）`);
        if (unit.cut) cuts.push(`byReformUnit 共 ${unit.distinct} 个部门，仅列前 40（其余 ${unit.cut} 个合计 ${unit.cutRows} 条）`);
        if (asc.length > AGE_CAP) cuts.push(`存续时长共 ${asc.length} 个不同天数，仅列最长的 ${AGE_CAP} 个（较短的 ${asc.length - AGE_CAP} 个天数未列）`);
        if (cuts.length) notes.push(`统计已截断：${cuts.join('；')}；被省略的项已计入 total，但本结果里逐项名字不可得，要看全得缩小查询范围重查。`);
        if (ageBad) notes.push(`存续时长未能统计 ${ageBad} 条（CheckDate 缺失、不可解析或晚于查询当日）。`);
        if (freshnessDays != null && freshnessDays > 90) notes.push(`本批隐患最新的排查日期为 ${latestCheckDate}，距查询当日已 ${freshnessDays} 天，远超常规同步节奏，疑似数据源已停止更新；须按陈旧数据表述，不得当作实时现状。`);
        return {
          total: rows.length,
          reportCode: REPORT_CODE,
          // 标题随信封下发：存续口径没有日期范围，只补关键词，视图层不用再猜
          title: `一般隐患 · 存续明细${String(params.keyword ?? '').trim() ? ` · 关键词：${String(params.keyword).trim()}` : ''}`,
          ...(notes.length ? { notes } : {}),
          stats: {
            byType: count('HazardTypeName'),
            bySource: count('HazardSourceName'),
            overdue: rows.filter((r) => r.IsOverDue === 1).length,
            byCheckStaff: staff.out,
            byReformUnit: unit.out,
            byReformStatus: status.out,
            byAgeDays,
            ageStats: {
              counted: ageCounted,
              unparsed: ageBad,
              minDays: asc.length ? asc[0][0] : null,
              maxDays: asc.length ? asc[asc.length - 1][0] : null,
              avgDays: ageCounted ? Math.round(ageTotal / ageCounted * 10) / 10 : null,
              medianDays: ageMedian,
            },
            dataFreshness: { latestCheckDate, daysSince: freshnessDays },
            drill: { 'hazard.type': typeIds, 'hazard.source': sourceIds },
          },
          rows,
        };
      },
    },

    // ── 2. QueryGeneral · 指定时间隐患明细 ────────────────────────────────
    // 上游：POST，bTime/eTime 必填（DateTime，eTime 不含）；其余必填 String 同 list-now。
    // 注意本接口没有 levelIds，但多一个 isCheckDate（时间口径开关，上游默认 true）。
    {
      action: 'list-by-date',
      desc: '指定时间范围的安全隐患明细（含已闭环）。byCheckDate=true 按排查时间（这段时间查出了什么），false 按存续时间（这段时间清单上存过什么），两种口径数量不可互换。startDate/endDate 按"含当天"填写，加工层自动把 endDate 补到次日零点喂上游右开 eTime。total 与 stats 均为本次筛选条件下的全量统计：byType/bySource/overdue、byCheckStaff（排查人→条数）、byReformUnit（整改责任部门→条数）、byReformStatus（整改状态→条数）、closed（已整改及以后状态数）、dataFreshness（latestCheckDate 区间内最晚排查日期、daysSince 距查询当日天数，用于判数据是否疑似停更）与 drill（分类名→上游 ID）；分组按数量降序、排查人/部门各封顶 40，超限发 note。overdue 仅统计上游 IsOverDue=1。rows 在模型侧是预览，完整结果由 dataRef 引用。因上游 QueryGeneral 调用暂未取到真实回包，列白名单与统计口径参照同视图结构的 list-now 预置，字段名以真实回包为准。',
      url: '/Base/SafeM_Hazard/QueryGeneral',
      params: {
        startDate: '开始日期（含），必填，如 2026-10-01',
        endDate: '结束日期（含当天），必填；加工层补到次日零点',
        byCheckDate: 'true＝按排查时间（默认），false＝按时间段存续',
        keyword: '隐患描述模糊关键词，可省略',
      },
      caveats: [
        '包含已闭环隐患，与 list-now（仅存续）口径不同，两个数不能混报或相加。',
        'total 是本次筛选条件下的命中数，不是全库总量。',
        '本动作含已闭环记录，未套用 list-now 的“存续时长”分布（byAgeDays/ageStats）：已闭环隐患有销号日期、以 CheckDate 到今日算时长会失真；要看存续时长请用 list-now。',
        '上游 QueryGeneral 真实回包尚未取得，rows 列白名单与 stats 字段按同视图 SafeM_HazardInfoSimpleView（与 list-now 一致）预置，若真实列名不同须据实回包订正。',
      ],
      mapParams: (p) => {
        let eTime = String(p.endDate ?? '').trim();
        if (/^\d{4}-\d{2}-\d{2}$/.test(eTime)) {
          const d = new Date(`${eTime}T00:00:00`);
          if (!Number.isNaN(d.getTime())) {
            d.setDate(d.getDate() + 1);
            const pad = (n) => String(n).padStart(2, '0');
            eTime = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} 00:00:00`;
          }
        }
        return {
          bTime: p.startDate || '',
          eTime,
          isCheckDate: p.byCheckDate !== false,
          relaUnitId: 0,
          unitIds: '',
          addrIds: '',
          sourceFlags: '',
          typeIds: '',
          status: '',
          likeStr: p.keyword || '',
        };
      },
      transform: (data, p = {}) => {
        // QueryGeneral 与 QueryNowGeneral 同为 SafeM_HazardInfoSimpleView 结构，
        // 列白名单与统计口径直接参照 list-now；观察期各写各的，不做共享 helper。
        const KEEP = ['Id', 'DesText', 'HazardTypeName', 'HazardArea', 'CheckDate', 'CheckStaff', 'ReformDeadline', 'LevelName', 'IsOverDue', 'ReformStatusName', 'ReformUnit', 'ReformStaff', 'HazardSourceName'];
        const raw = Array.isArray(data) ? data : Array.isArray(data?.rows) ? data.rows : [];
        const rows = raw.map((r) => { const o = {}; for (const k of KEEP) o[k] = r?.[k]; return o; });
        // 标题口径在数据层算好随信封下发：期间发现/期间曾存续与日期范围只能由入参判定，
        // 交给视图按 args 猜就会把两种口径写反（byCheckDate=false 是按存续时间）。
        const dayOnly = (v) => (typeof v === 'string' ? v.slice(0, 10) : '');
        const start = dayOnly(p.startDate);
        const end = dayOnly(p.endDate);
        const range = start && end ? `${start} 至 ${end}` : (start || end);
        const byCheckDate = p.byCheckDate !== false;
        const keyword = typeof p.keyword === 'string' ? p.keyword.trim() : '';
        const title = `一般隐患 · ${byCheckDate ? '期间发现' : '期间曾存续'}明细${range ? `（${range}）` : ''}${keyword ? ` · 关键词：${keyword}` : ''}`;
        const notes = [];
        // 钻取映射：分类名→上游 ID，供视图点击过滤用
        const typeIds = {};
        const sourceIds = {};
        for (const r of raw) {
          if (!r) continue;
          if (r.HazardTypeName != null && r.HazardTypeId != null) typeIds[r.HazardTypeName] = r.HazardTypeId;
          if (r.HazardSourceName != null) sourceIds[r.HazardSourceName] = r.HazardSourceId ?? r.SourceFlag ?? null;
        }
        const count = (key) => {
          const m = {};
          for (const r of rows) { const v = r[key]; if (v != null && v !== '') m[v] = (m[v] || 0) + 1; }
          return m;
        };
        // 分组计数取自原始行 raw（不受明细列白名单限制），按数量降序、无上限项封顶 40：
        // 投影层只保留对象前 60 个键，不降序会把高频项挤掉；被截断的项计入 total 但不可逐项取得。
        const groupCount = (key, emptyLabel, cap) => {
          const m = {};
          for (const r of raw) {
            const v = r?.[key];
            const name = v == null || String(v).trim() === '' ? emptyLabel : String(v).trim();
            if (name == null || name === '') continue;
            m[name] = (m[name] || 0) + 1;
          }
          const sorted = Object.entries(m).sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1));
          const kept = cap && sorted.length > cap ? sorted.slice(0, cap) : sorted;
          const rest = sorted.slice(kept.length);
          return { out: Object.fromEntries(kept), distinct: sorted.length, cut: rest.length, cutRows: rest.reduce((n, [, c]) => n + c, 0) };
        };
        // 数据新鲜度：区间内最晚的排查日期及距查询当日的天数（给模型一个判数据是否停更的现成数字）。
        const today = new Date();
        const t0 = new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime();
        let latestCheckDate = null;
        for (const r of raw) {
          const s = String(r?.CheckDate ?? '').slice(0, 10);
          if (/^\d{4}-\d{2}-\d{2}$/.test(s) && (latestCheckDate === null || s > latestCheckDate)) latestCheckDate = s;
        }
        const freshnessDays = latestCheckDate ? Math.round((t0 - new Date(`${latestCheckDate}T00:00:00`).getTime()) / 86400000) : null;
        const cuts = [];
        const staff = groupCount('CheckStaff', null, 40);
        const unit = groupCount('ReformUnit', '未提供责任部门', 40);
        const status = groupCount('ReformStatusName', '未提供整改状态', null);
        if (staff.cut) cuts.push(`byCheckStaff 共 ${staff.distinct} 人，仅列前 40（其余 ${staff.cut} 人合计 ${staff.cutRows} 条）`);
        if (unit.cut) cuts.push(`byReformUnit 共 ${unit.distinct} 个部门，仅列前 40（其余 ${unit.cut} 个合计 ${unit.cutRows} 条）`);
        if (cuts.length) notes.push(`统计已截断：${cuts.join('；')}；被省略的项已计入 total，但本结果里逐项名字不可得，要看全得缩小查询范围重查。`);
        return {
          total: rows.length,
          // 呈现：不按行数分流，一律出整表——报 reportCode 即由 core 自动挂通用报表视图 report-table，
          // 模板代码、接口地址、标题都不在组件里固化；0 行也照样渲染空表。
          reportCode: REPORT_CODE,
          title,
          ...(notes.length ? { notes } : {}),
          stats: {
            byType: count('HazardTypeName'),
            bySource: count('HazardSourceName'),
            overdue: rows.filter((r) => r.IsOverDue === 1).length,
            closed: rows.filter((r) => r.ReformStatusName && r.ReformStatusName !== '未整改').length,
            byCheckStaff: staff.out,
            byReformUnit: unit.out,
            byReformStatus: status.out,
            dataFreshness: { latestCheckDate, daysSince: freshnessDays },
            drill: { 'hazard.type': typeIds, 'hazard.source': sourceIds },
          },
          rows,
        };
      },
    },

    // ── 3. StaGeneralNumber · 一般隐患数量统计（一行汇总） ────────────────
    // 上游：POST，返回"仅一行统计数据"（总数、各等级数、各状态数）。
    // ⚠ 本族参数命名分叉先例：本接口是 statusIds（不是 status），且没有 addrIds/sourceFlags/likeStr。
    {
      action: 'count',
      desc: '统计满足条件的一般隐患数量，上游只返回一行汇总（总数量、各等级数量、各状态数量），不返回明细行。日期可省略：不传 bTime/eTime 时上游按全部时间统计。',
      url: '/Base/SafeM_Hazard/StaGeneralNumber',
      params: {
        startDate: '排查开始日期（含），可省略，如 2026-10-01',
        endDate: '排查结束日期（含当天），可省略；加工层补到次日零点',
        levelIds: '隐患等级，多个逗号分隔：1 A级 / 2 B级 / 3 C级；省略＝全部',
        statusIds: '状态ID，多个逗号分隔（字典4104）：10未整改 / 20整改中 / 30已整改 / 40已验收 / 50已销号；省略＝全部',
        typeIds: '隐患类别（专业）ID，多个逗号分隔；省略＝全部',
      },
      caveats: ['只返回一行汇总数；要"各专业/各来源分别多少"须换 by-source 或明细接口，不要拿本接口的总数硬拆分类。'],
      mapParams: (p) => {
        let eTime = String(p.endDate ?? '').trim();
        if (/^\d{4}-\d{2}-\d{2}$/.test(eTime)) {
          const d = new Date(`${eTime}T00:00:00`);
          if (!Number.isNaN(d.getTime())) {
            d.setDate(d.getDate() + 1);
            const pad = (n) => String(n).padStart(2, '0');
            eTime = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} 00:00:00`;
          }
        }
        return {
          bTime: p.startDate || '',
          eTime,
          relaUnitId: 0,
          unitIds: '',
          levelIds: p.levelIds || '',
          statusIds: p.statusIds || '',
          typeIds: p.typeIds || '',
        };
      },
      transform: (data) => {
        // 上游返回单行统计对象（字段名待真实回包观察）：原样摊平，长文本折叠，不猜字段名
        const row = Array.isArray(data) ? data[0] : Array.isArray(data?.rows) ? data.rows[0] : data;
        if (!row || typeof row !== 'object') return { stats: null };
        const stats = {};
        for (const [k, v] of Object.entries(row)) stats[k] = typeof v === 'string' && v.length > 120 ? `${v.slice(0, 120)}…` : v;
        return { stats };
      },
    },

    // ── 4. StaGeneralHotWord · 隐患描述热词 ───────────────────────────────
    // 上游：POST，bDate/eDate 必填（注意本接口是 eDate 不是 eTime，状态参数又回到 status）。
    {
      action: 'hotword',
      desc: '对隐患描述文本本身做高频词统计，用来分析隐患集中在哪些方面、哪些问题反复出现（如“某月/某专业/某来源里最常见的隐患主题是什么”）。返回「词 + 出现条数」列表，上游已按频次由高到低排好，条数越高说明该主题越突出。日期必填（按排查日期统计）；可用 sourceFlags/typeIds 把分析范围收窄到某来源或某专业，只看该范围内描述的高频词。wordNum 控制取词条数，省略默认 100，传 0 返回全部。适合定性归纳共性隐患，不用于精确统计某类隐患有多少条（那用 count / 明细接口）。',
      url: '/Base/SafeM_Hazard/StaGeneralHotWord',
      params: {
        startDate: '排查开始日期（含），必填，如 2026-10-01',
        endDate: '排查结束日期（含当天），必填；加工层补到次日零点',
        sourceFlags: '隐患来源代码（数据字典 4102），多个逗号分隔，省略＝全部来源；用于只看某来源描述里的高频词',
        typeIds: '隐患专业/类型代码，多个逗号分隔，省略＝全部专业；用于只看某专业描述里的高频词',
        wordNum: '取词数量，默认 100，0＝全部（条数多时慎用）',
      },
      caveats: [
        'bDate/eDate 上游必填，不能省略后当"全部时间"用（与 count 不同，本接口没有默认）。',
        '热词是文字出现频次，不反映隐患严重程度；顺序按上游返回（已按频次排好），不要自行重排。',
        '一条隐患描述可命中多个词，各词条数相加不等于隐患总条数；sourceFlags/typeIds 只按来源/专业收窄描述文本，不改变“词频≠隐患数”这一口径。',
      ],
      mapParams: (p) => {
        let eDate = String(p.endDate ?? '').trim();
        if (/^\d{4}-\d{2}-\d{2}$/.test(eDate)) {
          const d = new Date(`${eDate}T00:00:00`);
          if (!Number.isNaN(d.getTime())) {
            d.setDate(d.getDate() + 1);
            const pad = (n) => String(n).padStart(2, '0');
            eDate = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} 00:00:00`;
          }
        }
        return {
          bDate: p.startDate || '',
          eDate,
          relaUnitId: 0,
          unitIds: '',
          addrIds: '',
          sourceFlags: p.sourceFlags || '',
          typeIds: p.typeIds || '',
          status: '',
          wordNum: p.wordNum ?? 100,
        };
      },
      transform: (data) => {
        // 返回"热词字符串及其数量"的行集（列名待真实回包观察）：取前 30 词进模型，行数给全量
        const raw = Array.isArray(data) ? data : Array.isArray(data?.rows) ? data.rows : [];
        const rows = raw.slice(0, 30).map((r) => {
          const o = {};
          for (const [k, v] of Object.entries(r || {})) o[k] = typeof v === 'string' && v.length > 120 ? `${v.slice(0, 120)}…` : v;
          return o;
        });
        return { total: raw.length, returned: rows.length, truncated: raw.length > 30, rows };
      },
    },

    // ── 5. QuerySegmentWordGeneral · 分词明细 + 分词统计（DataSet 两张表） ──
    // 上游：POST，bDate/eDate 必填；word 必填（包含关键词，分词后匹配）；返回 DataSet：
    //   Table0＝隐患简单信息（描述已分词、\t 分隔），Table1＝分词统计。
    {
      action: 'segment-word',
      desc: '按关键词查隐患明细并做描述分词：返回两张表——hazards（隐患简单信息，描述列已按词切分）与 words（分词频次统计，minWordNum 以上的词）。适合"描述里带某词的隐患有哪些、这些描述都由哪些高频词构成"类问题。',
      url: '/Base/SafeM_Hazard/QuerySegmentWordGeneral',
      params: {
        word: '关键词，必填（对分词后的描述匹配，不是整段子串）',
        startDate: '开始日期（含），必填',
        endDate: '结束日期（含当天），必填；加工层补到次日零点',
        byCheckDate: 'true＝按排查时间（默认），false＝按时间段存续',
        minWordNum: '分词统计门槛：词频低于此值不统计，默认 5（分词总数<200 时该条件失效、全部返回）',
      },
      caveats: ['word 必填：本接口不是全量查询入口，空词会被上游拒绝或返回无意义结果；要先看全量热词用 hotword。'],
      mapParams: (p) => {
        let eDate = String(p.endDate ?? '').trim();
        if (/^\d{4}-\d{2}-\d{2}$/.test(eDate)) {
          const d = new Date(`${eDate}T00:00:00`);
          if (!Number.isNaN(d.getTime())) {
            d.setDate(d.getDate() + 1);
            const pad = (n) => String(n).padStart(2, '0');
            eDate = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} 00:00:00`;
          }
        }
        return {
          bDate: p.startDate || '',
          eDate,
          isCheckDate: p.byCheckDate !== false,
          relaUnitId: 0,
          unitIds: '',
          addrIds: '',
          sourceFlags: '',
          typeIds: '',
          status: '',
          word: p.word || '',
          minWordNum: p.minWordNum ?? 5,
        };
      },
      transform: (data) => {
        // DataSet 两张表分开承接；Table0 的分词描述（\t 串）还原为空格便于阅读
        const t0 = data?.Table0 ?? data?.table0 ?? [];
        const t1 = data?.Table1 ?? data?.table1 ?? [];
        const clip = (v) => (typeof v === 'string' && v.length > 120 ? `${v.slice(0, 120)}…` : v);
        const hazards = (Array.isArray(t0) ? t0 : []).slice(0, 20).map((r) => {
          const o = {};
          for (const [k, v] of Object.entries(r || {})) o[k] = clip(typeof v === 'string' ? v.replace(/\t/g, ' ') : v);
          return o;
        });
        const words = (Array.isArray(t1) ? t1 : []).slice(0, 30).map((r) => {
          const o = {};
          for (const [k, v] of Object.entries(r || {})) o[k] = clip(v);
          return o;
        });
        return { hazardTotal: Array.isArray(t0) ? t0.length : 0, hazards, wordTotal: Array.isArray(t1) ? t1.length : 0, words };
      },
    },

    // ── 6. StaHazardGeneralBySource · 按来源分组计数 ──────────────────
    // 上游：POST，参数极少且命名又变：unitId（单数 Int32，非 unitIds 串）、status_Lt（状态小于值）。
    {
      action: 'count-by-source',
      desc: '按来源分组统计一般隐患数量，一个来源一行（来源 + 条数）。statusLt=30 时只统计待整改（状态码小于 30）的隐患，省略或负数＝全部状态。',
      url: '/Base/SafeM_Hazard/StaHazardGeneralBySource',
      params: {
        unitId: '煤矿 ID（单个整数，先 resolve_unit_id）；省略按上游默认矿井',
        statusLt: '状态上限（不含）：传 30＝只统计待整改；省略＝全部状态',
      },
      caveats: ['本接口不支持日期与类型/等级筛选，分组维度只有来源；问"某月各专业来源分布"做不到，须换明细接口自行聚合。'],
      mapParams: (p) => ({
        unitId: p.unitId ?? undefined,
        status_Lt: p.statusLt ?? -1,
      }),
      transform: (data) => {
        // DataTable：来源→数量。列名待真实回包观察，先原样保留非空列并压行数
        const raw = Array.isArray(data) ? data : Array.isArray(data?.rows) ? data.rows : [];
        const rows = raw.slice(0, 50).map((r) => {
          const o = {};
          for (const [k, v] of Object.entries(r || {})) if (v !== null && v !== undefined && v !== '') o[k] = typeof v === 'string' && v.length > 120 ? `${v.slice(0, 120)}…` : v;
          return o;
        });
        return { total: raw.length, returned: rows.length, truncated: raw.length > 50, rows };
      },
    },

    // ── 7. QueryOneGeneralDetail · 单条隐患详情 ───────────────────────────
    // 上游：POST，id 必填（Int32）；returnDes 上游标注"待完善说明"，字段结构以真实回包为准。
    {
      action: 'detail',
      desc: '按 ID 查询单条一般隐患的详细信息（含整改流程、责任人、复查等明细列表里没有的字段）。id 取自 list-now / list-by-date 返回行的 Id 列；返回单个对象。',
      url: '/Base/SafeM_Hazard/QueryOneGeneralDetail',
      params: {
        id: '隐患 ID，必填（取自明细接口 rows 的 Id，不得凭序号猜）',
        unitId: '煤矿 ID；省略按上游默认矿井',
      },
      caveats: ['只适用于一般隐患；重大隐患 ID 是另一套序列，传进来会取到错误记录或空。'],
      mapParams: (p) => ({
        unitId: p.unitId ?? undefined,
        id: p.id,
      }),
      transform: (data) => {
        // 单对象详情：字段全保留（上游未说明结构），只折叠超长字符串防上下文爆炸
        const row = Array.isArray(data) ? data[0] : data?.rows?.[0] ?? data;
        if (!row || typeof row !== 'object') return { detail: null };
        const detail = {};
        for (const [k, v] of Object.entries(row)) detail[k] = typeof v === 'string' && v.length > 200 ? `${v.slice(0, 200)}…` : v;
        return { detail };
      },
    },

    // ── 8. QueryNowSerious · 当前存续重大隐患明细 ─────────────────────────
    // 上游：POST，与 QueryNowGeneral 同参数族但【没有 levelIds】；returnDes 上游只写“待完善说明”，
    // 列结构未实证，所以本条不套列白名单；呈现改由重大隐患自己的报表模板 REPORT_CODE_SERIOUS 承担
    // （模板列名须与真实回包对齐，不对齐的单元格会空着），行原样全量透传给快照。
    {
      action: 'list-now-serious',
      desc: '当前存续（未闭环）的重大安全隐患明细，参数含义与 list-now 一致，但没有等级（levelIds）筛选项。重大隐患与一般隐患是两套独立记录与 ID 序列：本动作不含一般隐患，list-now 也不含重大隐患，问“当前存续隐患”须两个动作分别查、分别报数。明细行原样返回，界面上由报表模板 SafeM_HazardSerious_Report 的明细表呈现，正文只给结论与统计、不重复整表。',
      url: '/Base/SafeM_Hazard/QueryNowSerious',
      params: {
        keyword: '隐患描述模糊过滤（上游 likeStr），省略＝不过滤',
        addrIds: '平台统一地址 ID（Mine_Address.Id），多个逗号分隔；只给了地点名称时先用 resolve_address_id 换 ID',
        sourceFlags: '隐患来源代码（数据字典 4102），多个逗号分隔，省略＝全部；只知道来源名称时先用 list-source 换 ID',
        typeIds: '隐患类型（专业）代码，多个逗号分隔，省略＝全部；只知道专业名称时先用 list-type 换 ID',
        status: '隐患状态代码（数据字典 4104）：10未整改 / 20整改中 / 30已整改 / 40已验收；多个逗号分隔，省略＝全部存续',
      },
      caveats: [
        '只覆盖重大隐患，不能代表“全部存续隐患”；与 list-now 的数不可混报，相加须说明是两类之和。',
        '本接口上游未给列结构说明（returnDes＝待完善说明），返回列名以真实回包为准；detail-serious 才适用本动作的 Id 去查单条详细，不要拿一般隐患的 detail。',
        '地点名称与整改责任部门的本地过滤（addrName/departName）尚未接入：要等真实回包确认这两列在重大隐患里叫什么。',
      ],
      mapParams: (p) => ({
        relaUnitId: 0,
        unitIds: '',
        addrIds: p.addrIds || '',
        sourceFlags: p.sourceFlags || '',
        typeIds: p.typeIds || '',
        status: p.status || '',
        likeStr: p.keyword || '',
      }),
      transform: (data, params = {}) => {
        // 列名未实证：不投影、不取统计字段，行原样全量透传——呈现列由报表模板 REPORT_CODE_SERIOUS
        // 决定，模型侧只看预览行、全量留在快照里（原先的 30 行截断与 120 字折叠会让报表缺行缺字）。
        const raw = Array.isArray(data) ? data : Array.isArray(data?.rows) ? data.rows : [];
        const rows = raw.map((r) => ({ ...(r || {}) }));
        return {
          total: raw.length,
          reportCode: REPORT_CODE_SERIOUS,
          title: `重大隐患 · 存续明细${String(params.keyword ?? '').trim() ? ` · 关键词：${String(params.keyword).trim()}` : ''}`,
          notes: ['重大隐患的列名未实证，行原样全量透传，呈现列由报表模板 SafeM_HazardSerious_Report 决定（模板未含的字段界面上不显示）；需要分类计数请从 rows 逐条读，不要臄造统计。'],
          rows,
        };
      },
    },

    // ── 9. QuerySerious · 指定时间段重大隐患明细（含已闭环） ──────────────
    // 上游：POST，bTime/eTime 必填（DateTime，eTime 不含），isCheckDate 可选（默 true）；
    // 其余必填 String 同 list-now-serious；returnDes 上游标为“待完善说明”，列结构未实证。
    {
      action: 'list-serious',
      desc: '按时间段查询重大安全隐患明细（含已闭环），对应一般隐患的 list-by-date。bTime/eTime 均必填、eTime 不含当天；byCheckDate=true 按排查时间统计（这段时间查出了什么），false 按该时间段存续统计（这段时间清单上存过什么），两种口径数量不可互换。重大隐患与一般隐患是两套独立记录与 ID 序列，本动作不含一般隐患、也不与 list-by-date 混报。上游 returnDes 未定义字段结构，加工层原样全量透传、不套列白名单、不做 stats 分组（列名未实证）；明细由报表模板 SafeM_HazardSerious_Report 呈现，正文只给结论与统计。',
      url: '/Base/SafeM_Hazard/QuerySerious',
      params: {
        startDate: '开始日期（含），必填，如 2026-10-01',
        endDate: '结束日期（含当天），必填；加工层补到次日零点喂上游 eTime',
        byCheckDate: 'true＝按排查时间（默认），false＝按该时间段存续',
        keyword: '隐患描述模糊过滤（上游 likeStr），省略＝不过滤',
        addrIds: '平台统一地址 ID（Mine_Address.Id），多个逗号分隔；省略＝不过滤',
        sourceFlags: '隐患来源代码（数据字典 4102），多个逗号分隔；省略＝全部，只知道来源名称时先用 list-source 换 ID',
        typeIds: '隐患类型（专业）代码，多个逗号分隔；省略＝全部，只知道专业名称时先用 list-type 换 ID',
        status: '隐患状态代码（数据字典 4104）：10未整改/20整改中/30已整改/40已验收/50已销号；多个逗号分隔；省略＝全部（本动作含已闭环，与 list-now-serious 口径不同）',
      },
      caveats: [
        '只覆盖重大隐患，不能代替“全部隐患”；与 list-now-serious（重大存续）与 list-by-date（一般含闭环）口径都不同，混合报数须显式说明是哪类之和。',
        '上游 returnDes 未列出列名，不套列白名单、不做 stats 分组；呈现列由报表模板 SafeM_HazardSerious_Report 决定，模板未含的字段界面上看不到。要按来源/专业分组须从 rows 逐条自行统计或换接口。',
        'endDate 由加工层补到次日零点（对齐 eTime 游标右开），传入 endDate 视为“含当天”，模型须按含头不含尾口径写文案。',
        'status 传 50 表示“已销号闭环”，与 list-now-serious 的“存续”互斐；要查闭环历史须用本动作而不是 list-now-serious。',
      ],
      mapParams: (p) => {
        let eTime = String(p.endDate ?? '').trim();
        if (/^\d{4}-\d{2}-\d{2}$/.test(eTime)) {
          const d = new Date(`${eTime}T00:00:00`);
          if (!Number.isNaN(d.getTime())) {
            d.setDate(d.getDate() + 1);
            const pad = (n) => String(n).padStart(2, '0');
            eTime = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} 00:00:00`;
          }
        }
        return {
          bTime: p.startDate || '',
          eTime,
          isCheckDate: p.byCheckDate !== false,
          relaUnitId: 0,
          unitIds: '',
          addrIds: p.addrIds || '',
          sourceFlags: p.sourceFlags || '',
          typeIds: p.typeIds || '',
          status: p.status || '',
          likeStr: p.keyword || '',
        };
      },
      transform: (data, p = {}) => {
        // 上游未列字段结构：原样全量透传，呈现列由报表模板 REPORT_CODE_SERIOUS 决定；
        // 原先的 30 行截断与 120 字折叠会让报表缺行缺字，故改为全量（模型侧只吃预览）。
        const raw = Array.isArray(data) ? data : Array.isArray(data?.rows) ? data.rows : [];
        const rows = raw.map((r) => ({ ...(r || {}) }));
        // 标题口径同 list-by-date：只能由入参判定，byCheckDate=false 是按存续时间取
        const day = (v) => (typeof v === 'string' ? v.slice(0, 10) : '');
        const start = day(p.startDate);
        const end = day(p.endDate);
        const range = start && end ? `${start} 至 ${end}` : (start || end);
        const kw = String(p.keyword ?? '').trim();
        return {
          total: raw.length,
          reportCode: REPORT_CODE_SERIOUS,
          title: `重大隐患 · ${p.byCheckDate === false ? '期间曾存续' : '期间发现'}明细${range ? `（${range}）` : ''}${kw ? ` · 关键词：${kw}` : ''}`,
          notes: ['重大隐患明细列名未实证（上游 returnDes 未填），行原样全量透传，呈现列由报表模板 SafeM_HazardSerious_Report 决定；需分组统计请从 rows 逐条读取，不要臄造字段名。'],
          rows,
        };
      },
    },

    // ── 10. QueryOneSeriousDetail · 单条重大隐患详细 ──────────────────
    // 上游：POST，id 必填（Int32），unitId 可选（省略按上游默认矿井）；returnDes 上游标“待完善说明”。
    {
      action: 'detail-serious',
      desc: '按 ID 查询单条重大安全隐患的详细明细（对应一般隐患 detail 的重大版），含流程节点、责任人、复查记录等明细列表里没有的字段。id 必填、取自 list-now-serious 或 list-serious 返回行的 Id 列；unitId 可省略按上游默认矿井。返回单个对象；上游 returnDes 未定义字段结构，加工层只折叠超长字符串、不重命名。',
      url: '/Base/SafeM_Hazard/QueryOneSeriousDetail',
      params: {
        id: '重大隐患 ID（Int32），必填；取自 list-now-serious / list-serious 返回行的 Id，不得凭序号猜',
        unitId: '煤矿 ID（Int32）；省略按上游默认矿井',
      },
      caveats: [
        '只适用重大隐患；一般隐患是另一套 ID 序列，传进来会取到错误记录或空，须改用 detail（一般隐患版）。',
        '上游 returnDes 为“待完善说明”，字段名以真实回包为准；若需要拆字段/归一，须先据实回包补齐。',
        'id 必须是“重大隐患”的 Id 而不是“一般隐患”的 Id：两个序列互不相通，跨表用会拿到别条记录。',
      ],
      mapParams: (p) => ({
        unitId: p.unitId ?? undefined,
        id: p.id,
      }),
      transform: (data) => {
        // 单对象详情：字段全保留（上游未说明结构），只折叠超长字符串防上下文爆炸
        const row = Array.isArray(data) ? data[0] : data?.rows?.[0] ?? data;
        if (!row || typeof row !== 'object') return { detail: null };
        const detail = {};
        for (const [k, v] of Object.entries(row)) detail[k] = typeof v === 'string' && v.length > 200 ? `${v.slice(0, 200)}…` : v;
        return { detail };
      },
    },

    // ── 11. StaSeriousNumByDuration · 按周期数量与整改效率趋势 ─────────
    // 上游：POST，bDate/eDate/cycleFlag 均必填；cycleFlag 是 3/4/5/6/7/8/9 的枚举（天/周/旬/月/季/半年/年），
    // 会被上游按 cycleFlag 归整；returnDes 只说“一个统计周期一条记录，包括隐患的数量及整改效率”、未列具体列名。
    {
      action: 'count-serious-by-duration',
      desc: '按统计周期分档汇总重大隐患数量与整改效率（每个周期一行，长周期趋势图专用）。cycleFlag 必填：3天/4周/5旬/6月/7季/8半年/9年；bDate/eDate 会被上游按 cycleFlag 归整（如选“月”，bDate 2026-01-15 会被视为 2026-01-01）。hazardSourceIds/hazardTypeIds 可收窄来源/专业；isFillBlankCycle=true 时上游对至少有一行数据的区间补全空缺周期（全空区间仍无行）。返回字段名未实证，加工层原样透传。',
      url: '/Base/SafeM_Hazard/StaSeriousNumByDuration',
      params: {
        startDate: '统计开始日期（含），必填，如 2026-01-01；会被 cycleFlag 归整',
        endDate: '统计结束日期（含当天），必填；加工层补到次日零点喂 eDate，会被 cycleFlag 归整',
        cycleFlag: '统计周期，必填：3=天 / 4=周 / 5=旬 / 6=月 / 7=季 / 8=半年 / 9=年；用户未表达时默认 6（月）',
        hazardSourceIds: '隐患来源 ID（数据字典 4102），多个逗号分隔；省略＝全部，只知道名称时先用 list-source 换 ID',
        hazardTypeIds: '隐患类别（专业）ID，多个逗号分隔；省略＝全部，只知道名称时先用 list-type 换 ID',
        isFillBlankCycle: 'true＝补全空缺周期（仅在至少有一行数据时生效），默认 false',
      },
      caveats: [
        'cycleFlag 必填且必须为整数枚举 3/4/5/6/7/8/9；用户没表达方式时默认 6（月），但结果叙述须明确按“月”归整。',
        '统计口径是重大隐患；一般隐患的横向时间趋势无对应接口，本动作不代表全部隐患。',
        'bDate/eDate 会被 cycleFlag 归整：如选“月”，bDate 2026-01-15 视为 2026-01-01；须按归整后的周期表述结果，不要用用户字面日期。',
        'returnDes 只写“包括隐患的数量及整改效率”、未列具体列名——加工层原样透传，不猜字段名；模型须按真实回包列名读数。',
        '不同 cycleFlag 的行数不可直接混同比：例如“月”6 行 ≠ “半年”6 行。',
      ],
      mapParams: (p) => {
        let eDate = String(p.endDate ?? '').trim();
        if (/^\d{4}-\d{2}-\d{2}$/.test(eDate)) {
          const d = new Date(`${eDate}T00:00:00`);
          if (!Number.isNaN(d.getTime())) {
            d.setDate(d.getDate() + 1);
            const pad = (n) => String(n).padStart(2, '0');
            eDate = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} 00:00:00`;
          }
        }
        return {
          bDate: p.startDate || '',
          eDate,
          cycleFlag: Number(p.cycleFlag ?? 6),
          relaUnitId: 0,
          unitIds: '',
          hazardSourceIds: p.hazardSourceIds || '',
          hazardTypeIds: p.hazardTypeIds || '',
          isFillBlankCycle: p.isFillBlankCycle === true,
        };
      },
      transform: (data) => {
        // 列名未实证：原样透传 + 限行 60（长跨度趋势图最多几年月/几十旬），不做分组
        const raw = Array.isArray(data) ? data : Array.isArray(data?.rows) ? data.rows : [];
        const rows = raw.slice(0, 60).map((r) => {
          const o = {};
          for (const [k, v] of Object.entries(r || {})) o[k] = typeof v === 'string' && v.length > 120 ? `${v.slice(0, 120)}…` : v;
          return o;
        });
        return {
          total: raw.length,
          returned: rows.length,
          truncated: raw.length > 60,
          notes: ['上游未列周期趋势的具体字段名（returnDes 只说“包括数量及整改效率”），本处原样透传；请从 rows 直接读列，勿臄造字段。'],
          rows,
        };
      },
    },

    // ── 12. StaGeneralRepeatHazard_RA · 相似隐患实时分析统计 ───────────
    // 上游：POST，10 个参数，bDate/eDate/unitIds/addrIds/sourceFlags/typeIds/status 均 required；
    // isCheckDate/relaUnitId/similarity/isSameMajor 可选；returnDes 明说“A 与 B 相似时结果里只保留 A、
    // B 的 ID 挂在 A 行”，所以本动作返回的是“相似组的代表行 + 组员 ID 列表”，不是全量相似对。
    {
      action: 'similarity-stat',
      desc: '分析指定条件内一般隐患描述的相似性并统计重复项（实时分析，上游标注“速度较慢”，请求大时间跨度须谨慎）。返回有相同隐患的代表行：每行含该代表隐患的基本信息 + 与之相似的隐患数量 + 相似隐患 ID 列表；A 与 B 相似时只保留 A、B 的 ID 挂在 A 的记录里，B 不会独立成行。相似阈值 similarity 取值 0~100、默认 80（越大越严格、相似组越少）；isSameMajor=true（默认）只在相同专业之间比较，false 时跨专业比较。isCheckDate=true 按排查时间过滤（默认），false 时按该时间段存续。本动作只覆盖一般隐患。',
      url: '/Base/SafeM_Hazard/StaGeneralRepeatHazard_RA',
      params: {
        startDate: '开始日期（含），必填',
        endDate: '结束日期（含当天），必填；加工层补到次日零点喂 eDate',
        byCheckDate: 'true＝按排查时间过滤（默认），false＝按该时间段存续',
        addrIds: '平台统一地址 ID（Mine_Address.Id），多个逗号分隔；省略＝不过滤',
        sourceFlags: '隐患来源代码（数据字典 4102），多个逗号分隔；省略＝全部，只知道名称时先用 list-source 换 ID',
        typeIds: '隐患类型（专业）代码，多个逗号分隔；省略＝全部，只知道名称时先用 list-type 换 ID',
        status: '隐患状态代码（数据字典 4104），多个逗号分隔；省略＝全部',
        similarity: '相似阈值 0~100，默认 80；数值越高要求越像、组越少',
        isSameMajor: '是否只在相同专业之间比较，默认 true；false 时跨专业比较（结果条数一般更多）',
      },
      caveats: [
        '只覆盖一般隐患（接口名 StaGeneralRepeatHazard）；重大隐患的相似性无对应接口，问“重大隐患是否重复”本动作不适用。',
        '上游“实时分析、速度较慢”：大时间跨度或全库请求可能超时或长尾；须先用日期/来源/专业收窄范围再取数。',
        '每行只是“代表隐患 + 相似计数 + 相似 ID 列表”，相似隐患的具体描述须用 similarity-detail 或 detail 逐 ID 查；不能仅凭本结果就写出“这些相似隐患分别是什么”。',
        'PD 版（StaGeneralRepeatHazard_PD，基于预分析数据）上游存在但未在本库接入；本动作固定走实时版，若需预分析结果须新增独立动作，不宜暗换。',
        '同参数下 similarity 阈值不同，返回组数不可比；对比不同阈值须分别取数、分别叙述。',
      ],
      mapParams: (p) => {
        let eDate = String(p.endDate ?? '').trim();
        if (/^\d{4}-\d{2}-\d{2}$/.test(eDate)) {
          const d = new Date(`${eDate}T00:00:00`);
          if (!Number.isNaN(d.getTime())) {
            d.setDate(d.getDate() + 1);
            const pad = (n) => String(n).padStart(2, '0');
            eDate = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} 00:00:00`;
          }
        }
        return {
          bDate: p.startDate || '',
          eDate,
          isCheckDate: p.byCheckDate !== false,
          relaUnitId: 0,
          unitIds: '',
          addrIds: p.addrIds || '',
          sourceFlags: p.sourceFlags || '',
          typeIds: p.typeIds || '',
          status: p.status || '',
          similarity: p.similarity ?? 80,
          isSameMajor: p.isSameMajor !== false,
        };
      },
      transform: (data) => {
        // 相似组代表行：字段结构由上游“基本信息+相似数量+相似ID”隐式承诺，具体列名以真实回包为准；
        // 只折叠长文本 + 限 30 组，不猜列名
        const raw = Array.isArray(data) ? data : Array.isArray(data?.rows) ? data.rows : [];
        const rows = raw.slice(0, 30).map((r) => {
          const o = {};
          for (const [k, v] of Object.entries(r || {})) o[k] = typeof v === 'string' && v.length > 160 ? `${v.slice(0, 160)}…` : v;
          return o;
        });
        return {
          total: raw.length,
          returned: rows.length,
          truncated: raw.length > 30,
          notes: ['返回的是“相似组代表行”：每行含代表隐患基本信息 + 相似隐患数量 + 相似隐患 ID 列表；相似成员的详细描述须用 similarity-detail 或 detail 逐 ID 查。', '上游实时分析较慢：若为长时间跨度结果可能滞后；组数不可跨不同 similarity 阈值直接比较。'],
          rows,
        };
      },
    },

    // ── 13. QueryGeneralSimilarityDetail · 单条隐患 + 相似清单（DataSet） ───
    // 上游：POST，unitId/hazardId/bDate/eDate 必填，isRealtimeAnalysis 可选（true 强制实时、false 优先预分析、
    // 省略=自动）；returnDes 明说 DataSet：Table0＝hazardId 的详细，Table1＝与之相似的清单。
    {
      action: 'similarity-detail',
      desc: '按单个隐患 ID 查询其详细信息（Table0）与“与之相似的隐患清单”（Table1），对应 similarity-stat 拿到代表行后逐条深挖的场景。isRealtimeAnalysis=true 强制实时分析（不看 SafeM_HazardSimilarity 预分析结果、按相同专业重算）；false 以预分析结果为准、没结果才回落到实时分析；省略＝上游自动判断。bDate/eDate 是“相似清单”的时间范围（不影响被查询隐患本身的详细）。仅适用一般隐患。',
      url: '/Base/SafeM_Hazard/QueryGeneralSimilarityDetail',
      params: {
        hazardId: '隐患 ID（Int32），必填；一般隐患序列（不得拿重大隐患 ID 传），取自 list-now / list-by-date / similarity-stat 代表行的 Id',
        unitId: '煤矿 ID（Int32），必填；上游 required；先 resolve_unit_id 取得',
        startDate: '相似隐患时间范围开始（含），必填',
        endDate: '相似隐患时间范围结束（含当天），必填；加工层补到次日零点',
        isRealtimeAnalysis: 'true＝强制实时分析；false＝以预分析结果为准；省略＝上游自动判断',
      },
      caveats: [
        '只适用一般隐患；hazardId 属一般隐患序列，重大隐患须用 detail-serious 单独查（本接口无重大版）。',
        'unitId 上游 required=true：若省略须由模型先跑 resolve_unit_id 或从隐患归属反查；缺失时上游会拒绝请求。',
        'bDate/eDate 只圈“相似隐患清单”的时间范围，不影响 Table0（被查询隐患本身的详细）。',
        'returnDes 只写“两张表”未列字段名——加工层原样透传两张表并折叠长文本，模型须按真实回包列名读数。',
        'isRealtimeAnalysis=true 与 false 走两条不同的数据链路（前者慢、后者依赖预分析任务是否跑过），同一 hazardId 两种取值结果可能不同，须按用户诉求明确选一种。',
      ],
      mapParams: (p) => {
        let eDate = String(p.endDate ?? '').trim();
        if (/^\d{4}-\d{2}-\d{2}$/.test(eDate)) {
          const d = new Date(`${eDate}T00:00:00`);
          if (!Number.isNaN(d.getTime())) {
            d.setDate(d.getDate() + 1);
            const pad = (n) => String(n).padStart(2, '0');
            eDate = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} 00:00:00`;
          }
        }
        return {
          unitId: p.unitId,
          hazardId: p.hazardId,
          bDate: p.startDate || '',
          eDate,
          isRealtimeAnalysis: p.isRealtimeAnalysis,
        };
      },
      transform: (data) => {
        // DataSet 两张表：Table0 详细（1~3 行），Table1 相似清单；分表承接、各自限行，避免混在一起
        const t0 = data?.Table0 ?? data?.table0 ?? [];
        const t1 = data?.Table1 ?? data?.table1 ?? [];
        const clip = (v) => (typeof v === 'string' && v.length > 160 ? `${v.slice(0, 160)}…` : v);
        const detail = (Array.isArray(t0) ? t0 : []).slice(0, 3).map((r) => {
          const o = {};
          for (const [k, v] of Object.entries(r || {})) o[k] = clip(v);
          return o;
        });
        const similar = (Array.isArray(t1) ? t1 : []).slice(0, 30).map((r) => {
          const o = {};
          for (const [k, v] of Object.entries(r || {})) o[k] = clip(v);
          return o;
        });
        const similarTotal = Array.isArray(t1) ? t1.length : 0;
        return {
          detail,
          similarTotal,
          similarReturned: similar.length,
          similarTruncated: similarTotal > 30,
          similar,
          notes: ['上游返回 DataSet：detail（Table0，被查询隐患本身的详细）与 similar（Table1，相似清单）字段名未列于 returnDes，本处原样透传；相似清单超 30 条已截断。'],
        };
      },
    },

    // ── 14. SafeM_HazardSource/Query · 隐患来源数据字典 ─────────────────
    // 上游：POST，1 个可选 Int32 参数 id（省略＝返回全部来源定义）；returnDes 上游标注“待完善说明”，
    // 字段结构未实证，加工层走 toIdName（兼容 {Id,Name} 与 {value,text} 两套方言、剔 -1/0/“全部”伪选项、按 id 去重）。
    // 本动作只解决“隐患来源名称→sourceFlags 里能填的 ID”，不提供数量统计——各来源实际多少条须走 count-by-source 或明细接口。
    {
      action: 'list-source',
      desc: '隐患来源数据字典（对应数据字典 4102），返回来源 Id 与名称，供 list-now / list-now-serious / list-serious / list-by-date / hotword / count-serious-by-duration / similarity-stat 等动作的 sourceFlags / hazardSourceIds 参数取值。上游只支持按 id 精确定位、没有关键词过滤，keyword 由加工层在返回的名称上做本地模糊匹配，非上游过滤。省略 id 时加工层不向上游发该键（上游 required=false 真生效、直接返回全部来源定义）；total=0 不得臄造 ID。输出形态：字典以 `dict` 字符串一次全量透传（按 ID 升序、条目形如 `<id>=<name>`、逗号分隔的扁平清单、不含业务分组信息），transform 不输出 rows 字段、不触发视图通道预览裁行，模型看到的就是全量。若 toIdName truncated=true（候选超 30 条）须收窄 keyword 定位。',
      url: '/Base/SafeM_HazardSource/Query',
      params: {
        id: '隐患来源 ID（Int32），单值精确定位；省略＝加工层不向上游发该键、上游返回全部',
        keyword: '来源名称关键词，加工层本地过滤，如“班检”“安全大检查”；省略＝不过滤',
      },
      caveats: [
        '本动作只提供 sourceFlags / hazardSourceIds 的候选取值，不代表某来源的实际隐患数量；问“各来源分别多少”须用 count-by-source 或明细接口自行聚合。',
        'dict 是按 ID 升序的扁平字典、不含业务分组信息：呈现时须平铺为单一列表，严禁按固定条数（如每 5 条）机械切组；确需归类只能按名称的业务语义分并说明依据。dict 即全量候选，禁止逐 id 单查或走冷层兜底补齐。',
        'keyword 是加工层本地匹配、不是上游过滤，所以 total 反映的是过滤后行数；要拿全量候选须省略 keyword。',
        '隐患来源对应数据字典 4102；上游只按 id 精确定位、无关键词过滤，returnDes 未给字段结构（“待完善说明”），加工层按 toIdName 默认候选取 ID+名称拼 dict。',
      ],
      mapParams: (p) => ({ id: p.id }),
      transform: (data, params = {}) => {
        const r = toIdName(data, { keyword: params.keyword || '', cap: 30 });
        const rows = r.rows.slice().sort((a, b) => Number(a.id) - Number(b.id));
        return { total: r.total, truncated: r.truncated, ...(r.ambiguous ? { ambiguous: true, hint: r.hint } : {}), dict: rows.map((x) => `${x.id}=${x.name}`).join(', ') };
      },
      returns: { total: '命中条数', truncated: '候选是否超 30 条（超须收窄 keyword）', ambiguous: 'keyword 命中多行时为 true', hint: '歧义提醒（仅 ambiguous 时）', dict: '「<id>=<name>, ...」形式的字典全量串' },
    },

    // ── 15. SafeM_HazardType/Query · 隐患专业（类型）数据字典 ────────────
    // 上游：GET（post=false，由 invoke 层按 allWebapi.json 声明处理），1 个可选 Int32 参数 id
    // （省略＝全部专业定义）；returnDes 上游标“待完善说明”，字段结构未实证，走 toIdName 通用形态。
    {
      action: 'list-type',
      desc: '隐患专业（类型）数据字典，返回专业 Id 与名称，供 list-now / list-now-serious / list-serious / list-by-date / count / hotword / count-serious-by-duration / similarity-stat 等动作的 typeIds / hazardTypeIds 参数取值。上游只支持按 id 精确定位、没有关键词过滤，keyword 由加工层在返回的名称上做本地模糊匹配，非上游过滤。省略 id 时加工层不向上游发该键（上游 required=false 真生效、直接返回全部专业定义）；total=0 不得臄造 ID。输出形态：字典以 `dict` 字符串一次全量透传（按 ID 升序、条目形如 `<id>=<name>`、逗号分隔的扁平清单、不含业务分组信息），transform 不输出 rows 字段、不触发视图通道预览裁行，模型看到的就是全量。若 toIdName truncated=true（候选超 30 条）须收窄 keyword 定位。',
      url: '/Base/SafeM_HazardType/Query',
      params: {
        id: '隐患专业 ID（Int32），单值精确定位；省略＝加工层不向上游发该键、上游返回全部',
        keyword: '专业名称关键词，加工层本地过滤，如“采煤”“机电”“运输”；省略＝不过滤',
      },
      caveats: [
        '本动作只提供 typeIds / hazardTypeIds 的候选取值，不代表某专业的实际隐患数量；要按专业统计数量须用 count / 明细接口自行聚合。',
        'dict 是按 ID 升序的扁平字典、不含业务分组信息：呈现时须平铺为单一列表，严禁按固定条数（如每 5 条）机械切组；确需归类只能按名称的业务语义分并说明依据。dict 即全量候选，禁止逐 id 单查或走冷层兜底补齐。',
        'keyword 是加工层本地匹配、不是上游过滤，所以 total 反映的是过滤后行数；要拿全量候选须省略 keyword。',
        '“隐患专业”与“隐患类型”在本库指同一字典（上游控制器名 SafeM_HazardType、参数名 typeIds/hazardTypeIds），两词同义。',
      ],
      mapParams: (p) => ({ id: p.id }),
      transform: (data, params = {}) => {
        const r = toIdName(data, { keyword: params.keyword || '', cap: 30 });
        const rows = r.rows.slice().sort((a, b) => Number(a.id) - Number(b.id));
        return { total: r.total, truncated: r.truncated, ...(r.ambiguous ? { ambiguous: true, hint: r.hint } : {}), dict: rows.map((x) => `${x.id}=${x.name}`).join(', ') };
      },
      returns: { total: '命中条数', truncated: '候选是否超 30 条（超须收窄 keyword）', ambiguous: 'keyword 命中多行时为 true', hint: '歧义提醒（仅 ambiguous 时）', dict: '「<id>=<name>, ...」形式的字典全量串' },
    },

  ],
};
