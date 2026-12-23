// ============================================================================
// 二次处理方法库 · 灾害预警与安全态势（disaster）
// ----------------------------------------------------------------------------
// 维护灾害预警的区域定义、实时状态和历史记录查询。
// 由 disaster/index.mjs 汇总，通过总方法库注册到已有 disaster 域。
// 查询返回分页表；区域定义、实时状态与历史记录的行数口径不能互换。
// 保留完整业务文本和 Int64 字符串；原始行数、等级分布不等于唯一预警事件数。
// ============================================================================
import { groupCount, pick, rowsOf } from '../../../../domain/primitives.mjs';

const disasterWarning = {
  domain: 'disaster',
  methods: [
    {
      action: 'list-warning-area-model',
      desc: '查询已定义的区域预警模型，查看各区域配置了什么模型。可按煤矿、区域类型和灾种筛选，返回区域名称、灾种、模型名称和区域模型 ID。日期用于筛选定义的有效期。',
      url: '/Base/DWarn_AreaInfo/Query',
      params: {
        startDate: '定义有效开始时间（含），可省略，映射为 bTime；不是预警发生时间',
        endDate: '定义有效结束时间（不含），可省略，原值传递为 eTime，不自动补到次日',
        relaUnitId: '查询组织范围 ID（Int32），省略使用当前默认范围',
        unitIds: '煤矿 ID 集，多个以英文逗号分隔；省略使用当前默认值，可先 resolve_unit_id',
        areaCategorys: '区域类型集，多个以英文逗号分隔；0 为全矿井，其他值取地址类别定义，省略全部',
        isOnlyArea: '是否排除区域类型为 0 的全矿井定义（Boolean），省略上游默认 false',
        disasterFlag: '单个灾种代码：1水 / 2火 / 4瓦斯 / 8煤尘 / 16顶板 / 32复合 / 64态势感知；指定时 dFlags 失效',
        modelIds: '模型 ID 集，多个以英文逗号分隔；指定时 disasterFlag 条件失效，省略不过滤',
        isContainPoint: '是否包含监测点预警定义（Boolean），省略上游默认 false',
        areaModelIds: '区域模型 ID 集，多个以英文逗号分隔，唯一标识地点使用的模型定义；指定后区域类型、灾种等条件失效，省略不过滤',
        dFlags: '灾种代码集，多个以英文逗号分隔，代码同 disasterFlag；disasterFlag 未指定时生效，省略不过滤',
      },
      caveats: [
        '省略日期时查询当前有效定义。total 按定义行计数，同一区域可有多条定义；truncated=true 表示只返回部分定义。',
        'AddrId 是地址 ID，ModelId 是模型 ID，AreaModelId 是地点的模型定义 ID；get-warning-location-realtime-detail 使用实际 WAreaId。',
      ],
      mapParams: (p) => ({
        bTime: p.startDate || undefined,
        eTime: p.endDate || undefined,
        relaUnitId: p.relaUnitId ?? undefined,
        unitIds: p.unitIds ?? '',
        areaCategorys: p.areaCategorys ?? '',
        isOnlyArea: p.isOnlyArea ?? undefined,
        disasterFlag: p.disasterFlag ?? undefined,
        modelIds: p.modelIds ?? '',
        isContainPoint: p.isContainPoint ?? undefined,
        areaModelIds: p.areaModelIds ?? '',
        dFlags: p.dFlags ?? '',
      }),
      transform: (data) => {
        const raw = Array.isArray(data) ? data : Array.isArray(data?.rows) ? data.rows : [];
        return {
          total: data?.total ?? raw.length,
          returned: raw.length,
          truncated: data?.total > raw.length || data?.pageCount > 1,
          rows: raw.map((r) => Object.fromEntries(Object.entries(r).filter(([k]) => k !== 'Sys_RowIndex_Number'))),
        };
      },
    },

    {
      action: 'list-realtime-warning-areas',
      desc: '查询实时预警，查看当前的灾害预警区域有哪些，或查询指定区域有无预警。预警区域清单包含未预警（WLevel=0）和各级预警记录。只有明确问哪些区域当前正在预警，或指定预警等级时，才按等级筛选。可按煤矿、区域和灾种筛选，返回区域名称、灾种、预警等级、起报时间、预警说明和处置情况。',
      url: '/Synth/Disaster/GetDWarnRStatus',
      params: {
        unitId: '单个煤矿 ID（Int32），可先 resolve_unit_id，省略使用上游默认煤矿',
        addrId: '区域地址 ID（Int32），省略查全部区域',
        disasterFlag: '灾害类型，1 水害、2 火灾、4 瓦斯、8 煤尘、16 顶板、32 复合、64 矿井风险，省略查全部',
        wLevel: '预警等级，0 为未预警，1 至 4 为等级代码，省略不过滤',
        isThanwLevel: '指定 wLevel 时的上游等级范围开关，省略由上游决定',
        unShowdisasterFlag: '排除的灾害类型，省略不排除',
        wTypeId: '预警对象类型，-1 为全部，1 为区域，2 为监测点',
        filter: '按预警区域名称筛选，省略使用空字符串',
        valueTypeIds: '按测点类型 ID 列表筛选，省略使用空字符串',
        warnRiskFlag: '查询类型，0 为灾害预警，1 为风险评价，3 为顶板支护，省略使用上游默认口径',
      },
      caveats: [
        '问当前的灾害预警区域有哪些、查询实时预警或指定区域有无预警时，区域灾害预警口径传 wTypeId=1、warnRiskFlag=0，省略 wLevel 和 isThanwLevel。使用本次完整快照，保留 WLevel=0 并展示为未预警。',
        '仅在用户明确问哪些区域正在预警或指定预警等级时才筛选等级。区域灾害预警中 WLevel 为 1～4 表示正在预警，风险评价和顶板支护按各自的等级口径解读。',
        'total 按记录行计数，同一区域或事件可能对应多条记录。统计区域数时按有效 AddrId 汇总。truncated=true 表示来源缺失或明细不完整；空结果只表示本次没有返回记录。',
      ],
      mapParams(p) {
        const params = { filter: p.filter ?? '', valueTypeIds: p.valueTypeIds ?? '' };
        // 请求参数还会写入制品来源，省略的条件不能留下 undefined 属性。
        for (const key of ['addrId', 'disasterFlag', 'wTypeId', 'warnRiskFlag', 'isThanwLevel', 'unShowdisasterFlag', 'unitId', 'wLevel']) {
          if (p[key] != null) params[key] = p[key];
        }
        return params;
      },
      transform: (data, _params, meta) => {
        let table = data;
        while (table && typeof table === 'object' && !Array.isArray(table) && !Array.isArray(table.rows)) {
          const nested = table.Data ?? table.data ?? table.ResultData;
          if (!nested || typeof nested !== 'object') break;
          table = nested;
        }
        const malformedTable = !table || typeof table !== 'object'
          || (Object.hasOwn(table, 'rows') && !Array.isArray(table.rows))
          || (!Array.isArray(table) && !Array.isArray(table.rows)
            && !['WLevel', 'WAreaId', 'DisasterFlag'].some(field => Object.hasOwn(table, field)));
        const raw = malformedTable ? [] : rowsOf(table);
        const rows = raw.filter(row => row && typeof row === 'object' && !Array.isArray(row) && Object.keys(row).length > 0);
        const totalField = data?.total ?? data?.Total ?? table?.total ?? table?.Total;
        const declared = Number(totalField ?? raw.length);
        const pages = Number(data?.pageCount ?? data?.PageCount ?? table?.pageCount ?? table?.PageCount ?? 1);
        const validTotal = Number.isSafeInteger(declared) && declared >= 0;
        const missingTable = meta?.missingSourceTable === true;
        return {
          total: validTotal ? Math.max(declared, rows.length) : rows.length,
          returned: rows.length,
          truncated: missingTable || malformedTable || data?.truncated === true || table?.truncated === true
            || !validTotal || declared !== rows.length || rows.length !== raw.length
            || !Number.isSafeInteger(pages) || pages > 1 || (totalField == null && rows.length >= 10_000),
          rows,
          ...(missingTable ? { dataAvailability: 'missing-source-table' } : {}),
        };
      },
    },

    {
      action: 'get-warning-location-realtime-detail',
      desc: '按预警地点 ID 获取单个地点的预警详情，查看评分、预警等级、起报时间、预警说明和处置情况。使用 WAreaId，传 0 查询矿井级详情。',
      url: '/Synth/Disaster/GetOneDWarnRStatus',
      params: {
        unitId: '单个煤矿 ID（Int32），省略使用当前默认煤矿',
        wAreaId: '预警地点 ID（Int32），必填，使用真实 WAreaId；显式 0 查询全矿状态，不能替换为 AddrId、ModelId 或 AreaModelId',
      },
      caveats: [
        'wAreaId=0 返回全矿状态，不表示所有区域的状态明细。',
        '灾害预警与风险评价的等级含义不同，以每行 DisasterFlagName、WarnRiskFlag 和 WLevelName 为准；状态行数不是去重事件数。',
        'stats 按返回行统计；truncated=true 时统计只覆盖返回部分。',
      ],
      mapParams: (p) => ({ unitId: p.unitId ?? undefined, wAreaId: p.wAreaId }),
      transform: (data) => {
        const raw = Array.isArray(data) ? data : Array.isArray(data?.rows) ? data.rows : [];
        return {
          total: data?.total ?? raw.length,
          returned: raw.length,
          truncated: data?.total > raw.length || data?.pageCount > 1,
          stats: {
            byDisaster: groupCount(raw, 'DisasterFlagName'),
            byLevelName: groupCount(raw, 'WLevelName'),
            byWarnRiskFlag: groupCount(raw, 'WarnRiskFlag'),
          },
          rows: raw.map((r) => Object.fromEntries(Object.entries(r).filter(([k]) => k !== 'Sys_RowIndex_Number'))),
        };
      },
    },

    {
      action: 'list-warning-history-records',
      desc: '查询指定时段的历史预警记录，查看过去哪些区域出现过预警、每条记录何时开始和结束。可按煤矿、区域、灾种和等级筛选，返回灾害预警与风险评价记录的起止时间、等级和处置情况。',
      url: '/Synth/Disaster/GetDWarnHisWarnRecordV1',
      params: {
        startDate: '开始日期（含），必填，映射为 bTime',
        endDate: '结束日期（含当天），必填；纯日期补到次日零点，带时分秒则原值传递为右开边界',
        unitId: '单个煤矿 ID（Int32），省略使用当前默认煤矿',
        areaId: '区域地址 ID（Int32），可先 resolve_address_id；省略全部',
        disasterFlag: '灾种代码：1水 / 2火 / 4瓦斯 / 8煤尘 / 16顶板 / 32复合；其他代码以实际回包为准，省略全部',
        wLevel: '等级代码，0未预警，1～4 为上游等级；灾害预警与风险等级名称不同，以 WLevelName 为准，省略全部',
        isThanwLevel: '是否查询指定 wLevel 及以上的等级（Boolean），省略上游默认 false；比较规则由上游处理，不套用旧接口的等级顺序',
        wTypeId: '预警地点类型：1区域 / 2监测点；省略全部',
        ctrlFlag: '控制标志：0未控制 / 1已发起控制 / 2用户干预取消；省略不过滤',
      },
      caveats: [
        '该接口同时返回灾害预警和风险评价历史，不能统一套用某一套等级名称；名称按实际 DisasterFlagName/WLevelName 表述。',
        'total 是上游命中记录数，包含风险评价和等级为 0 的记录。stats 按返回行统计，明细不完整时只覆盖返回部分。',
      ],
      mapParams: (p) => {
        let eTime = p.endDate;
        if (/^\d{4}-\d{2}-\d{2}$/.test(eTime)) {
          const d = new Date(`${eTime}T00:00:00`);
          if (!Number.isNaN(d.getTime())) {
            d.setDate(d.getDate() + 1);
            const pad = (n) => String(n).padStart(2, '0');
            eTime = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} 00:00:00`;
          }
        }
        return {
          bTime: p.startDate,
          eTime,
          unitId: p.unitId ?? undefined,
          areaId: p.areaId ?? undefined,
          disasterFlag: p.disasterFlag ?? undefined,
          wLevel: p.wLevel ?? undefined,
          isThanwLevel: p.isThanwLevel ?? undefined,
          wTypeId: p.wTypeId ?? undefined,
          ctrlFlag: p.ctrlFlag ?? undefined,
        };
      },
      transform: (data) => {
        const raw = Array.isArray(data) ? data : Array.isArray(data?.rows) ? data.rows : [];
        const KEEP = ['UnitId', 'AddrId', 'UnitName', 'AddrName', 'DisasterFlag', 'RecordNum', 'DisasterFlagName', 'EventId', 'WLevel', 'WLevelName', 'Coor', 'PosDes', 'PosDistance', 'BTime', 'ETime', 'LUTime', 'CtrlStatus', 'CtrlStatusName', 'Category', 'CategoryName', 'ReName'];
        return {
          reportCode: 'Synth_Disaster_FindDWarnHisWarnRecord',
          title: '历史预警记录',
          total: data?.total ?? raw.length,
          returned: raw.length,
          truncated: data?.total > raw.length || data?.pageCount > 1,
          stats: {
            byDisaster: groupCount(raw, 'DisasterFlagName'),
            byLevelName: groupCount(raw, 'WLevelName'),
            byControlStatus: groupCount(raw, 'CtrlStatusName'),
          },
          rows: raw.map((r) => pick(r, KEEP)),
        };
      },
    },

    {
      action: 'list-warning-history-level-counts',
      desc: '查询某段时间各区域每个预警等级有多少条历史记录。可按煤矿、区域和灾种筛选，按预警对象返回 0～4 级记录数和上游的最大等级代码 MaxWLevel，保留缺失计数。',
      url: '/Synth/Disaster/GetDWarnRecordDetailHisSta',
      params: {
        unitId: '单个煤矿 ID（Int32），可先 resolve_unit_id；省略使用当前默认煤矿',
        addrId: '区域地址 ID（Int32），可先 resolve_address_id；省略返回全部区域',
        disasterFlag: '灾种代码（Int32）：1水 / 2火 / 4瓦斯 / 8煤尘 / 16顶板 / 32复合；省略全部',
        wTypeId: '预警地点类型：1区域 / 2监测点；省略全部',
        startDate: '统计开始时间（含），映射为 beginDate；省略按上游默认',
        endDate: '统计结束时间（不含），原值传递为 endDate，不自动补到次日',
      },
      caveats: [
        'WLevel0Count～WLevel4Count 是指定时段的历史记录条数；null 表示没有该等级的统计数据。total 按上游统计行计数，同一区域可有多行。',
        'MaxWLevel 是上游统计的最大等级代码，等级严重程度以相应灾种和模型的定义为准。实时等级使用 list-realtime-warning-areas 查询。',
        '历史记录起止时间可用 list-warning-history-records 查询，逐日等级推算区间可用 derive-warning-level-timeline 查询。',
      ],
      mapParams: (p) => ({
        unitId: p.unitId ?? undefined,
        addrId: p.addrId ?? undefined,
        disasterFlag: p.disasterFlag ?? undefined,
        wTypeId: p.wTypeId ?? undefined,
        beginDate: p.startDate || undefined,
        endDate: p.endDate || undefined,
      }),
      transform: (data) => {
        const raw = Array.isArray(data) ? data : Array.isArray(data?.rows) ? data.rows : [];
        const LEVELS = [0, 1, 2, 3, 4];
        const countOf = (r, l) => {
          const v = r?.[`WLevel${l}Count`];
          return v === null || v === undefined ? null : Number(v);
        };
        const hasAny = (r) => LEVELS.some((l) => countOf(r, l) !== null);
        const nameOf = (r) => r?.AddrName ?? r?.ReName ?? '(未命名)';
        return {
          total: data?.total ?? raw.length,
          returned: raw.length,
          truncated: data?.total > raw.length || data?.pageCount > 1,
          stats: {
            // 按区域给最高等级与各级计数：正文引"本区历史出现过几级、几次"时从这里取，
            //   不要从 rows 顺序或 MaxWLevel 单值推断各级分布。
            byArea: Object.fromEntries(raw.map((r) => [String(nameOf(r)), {
              maxLevel: r?.MaxWLevel ?? null,
              counts: Object.fromEntries(LEVELS.map((l) => [String(l), countOf(r, l)])),
            }])),
            withHistory: raw.filter(hasAny).length,
            byMaxLevel: groupCount(raw.filter((r) => r?.MaxWLevel !== null && r?.MaxWLevel !== undefined), 'MaxWLevel'),
          },
          rows: raw.map((r) => ({
            AddrName: nameOf(r),
            MaxWLevel: r?.MaxWLevel ?? null,
            WLevel0Count: countOf(r, 0),
            WLevel1Count: countOf(r, 1),
            WLevel2Count: countOf(r, 2),
            WLevel3Count: countOf(r, 3),
            WLevel4Count: countOf(r, 4),
          })),
        };
      },
    },

    {
      action: 'derive-warning-level-timeline',
      desc: '查询某个区域最近一段时间的预警等级是怎么变化的。对单个区域、单个灾种逐日取数，用每日的 MaxWLevel 推算等级变化区间，标明未查到的日期和推算延续的区间。',
      url: '/Synth/Disaster/GetDWarnRecordDetailHisSta',
      params: {
        unitId: '单个煤矿 ID（Int32），省略使用当前默认煤矿',
        addrId: '区域地址 ID（Int32），必填；可先 resolve_address_id。本动作只按单个区域取时间线',
        disasterFlag: '灾种代码（Int32）：1水 / 2火 / 4瓦斯 / 8煤尘 / 16顶板 / 32复合；默认 2（火）',
        months: '回溯月数（1～36，默认 6）；用于找到"当前等级从哪开始"，不是展示范围',
        windowDays: '展示窗口天数（1～90，默认 7）；只输出最近这些天的等级区间，超出窗口的部分裁掉',
        maxGapDays: '相邻两次等级记录之间最多按"持续"处理多少天（1～90，默认 14）。间隔超过它就断开，避免把两次不相关的预警连成一条长条',
      },
      caveats: [
        '上游没有等级时间序列接口：本动作靠"按月定位 + 命中月逐日"拼出来，请求数为月数加上命中月份的天数，比普通动作慢。',
        '等级名来自同矿历史预警记录的 WLevelName 实测映射；某等级在本矿从未出现过、取不到名称时，显示"等级 N"，不要自行补名称。',
        '末段默认延续到今天，是"最后一条记录的等级之后没有更新"的推断；当前等级须以 list-realtime-warning-areas 为准。',
        '窗口内没有等级记录、但窗口之前有记录时，用最后一条记录作为锚点铺满整个窗口（anchor=true）。这表示"这段等级延续至今"，不是"窗口内每天都实测到该等级"；正文须说明依据的是窗口前最后一条记录。',
        '段宽是按"记录间隔"推断的持续区间（间隔 ≤ maxGapDays 视为持续），不是上游给出的实际起止时刻；段内 days < spanDays 说明中间有没记录的日子，应表述为"该区间内有 N 天记录"，不要说成"连续 N 天预警"。',
        '片段之间的空档表示该区间没有产生等级记录，不等于"无预警"或"等级为 0"。',
        '必须先看 stats.windowCoverage（窗口内能不能下结论）：failed 表示近 N 天全都没查到，此时 rows 为空是"不知道"而不是"没有预警"；partial 表示窗口内有 N 天没查到。stats.coverage 反映整个回溯区间的完整性，窗口数据完整但窗口外有失败时它是 partial。',
        '没查到的日期在 stats.failedDates（窗口内逐日），对应整月区间在 stats.failedMonths。无记录的日期不会被单独查询（只有命中的月份才逐日细化），所以一个月区间失败时该月每天都算"未知"——正文必须把这些日期列出来，避免读者把缺数看成当天零预警。',
        'stats.failedDays > 0 时 stats.daysWithRecord 会低估，不能说成"确实只有 N 天有记录"；窗口内全未知时更不能下"该区未产生过预警记录"的结论。',
        'rows[].incomplete=true 表示该区间内存在没查到的日期，段的两端不完全可靠；若同时 anchorUncertain=true，说明这段"延续至今"只是按窗口前最后一条记录推断，中间失败的日子无法排除发生过等级变化。',
        'stats.nameMapFailed=true 表示等级名称映射查询失败，等级名可能显示为"等级 N"；等级代码仍然有效，不要据此否定等级本身。',
      ],
      mapParams: (p) => ({
        unitId: p.unitId ?? undefined,
        addrId: p.addrId,
        disasterFlag: p.disasterFlag ?? 2,
        months: p.months ?? 6,
        windowDays: p.windowDays ?? 7,
        maxGapDays: p.maxGapDays ?? 14,
      }),
      // 多次请求：dispatch 支持 fetch(fetchData, upstream)，这里自行编排"月定位 + 日细化"。
      fetch: async (fetchData, p) => {
        const URL = '/Synth/Disaster/GetDWarnRecordDetailHisSta';
        const unitId = p.unitId ?? 10002;
        const flag = p.disasterFlag ?? 2;
        const months = Math.min(Math.max(Number(p.months) || 12, 1), 36);
        const pad = (n) => String(n).padStart(2, '0');
        const fmtDay = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
        const today = new Date();
        today.setHours(0, 0, 0, 0);
        const addDays = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };

        // 上游每日计数里不带等级名，先取同矿历史记录的 WLevelName 建实测映射。
        // 查询窗口固定放到很宽（不随 months 收窄）：否则回溯窗口一旦错过有记录的月份，
        //   就取不到名字、退化成"等级 4"这类无意义标签。全矿记录只有几十条，代价很小。
        const nameMap = new Map();
        const from = new Date(today.getFullYear(), today.getMonth() - (months - 1), 1);
        const his = await fetchData('/Synth/Disaster/GetDWarnHisWarnRecordV1', {
          bTime: '2020-01-01', eTime: fmtDay(addDays(today, 1)), unitId, disasterFlag: flag,
        });
        if (!his.error) {
          for (const r of his.data?.rows ?? []) {
            const code = r?.WLevel;
            if (code !== null && code !== undefined && r?.WLevelName) nameMap.set(Number(code), String(r.WLevelName));
          }
        }

        // 有限并发：上游是内网只读查询，单次约数十毫秒，8 路并发足够且不打爆连接。
        const mapLimit = async (items, limit, fn) => {
          const out = new Array(items.length);
          let cursor = 0;
          await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
            for (;;) {
              const i = cursor++;
              if (i >= items.length) return;
              out[i] = await fn(items[i], i);
            }
          }));
          return out;
        };
        const queryRange = async (b, e) => {
          const r = await fetchData(URL, { unitId, addrId: p.addrId, disasterFlag: flag, beginDate: b, endDate: e });
          if (r.error) return { error: r.error, b, e };
          const row = r.data?.rows?.[0] ?? r.data?.[0] ?? null;
          const count = row ? [0, 1, 2, 3, 4].reduce((n, l) => n + (Number(row[`WLevel${l}Count`]) || 0), 0) : 0;
          return { b, e, row, count };
        };

        // 第一步：按月定位。
        const monthRanges = [];
        for (let i = months - 1; i >= 0; i--) {
          const s = new Date(today.getFullYear(), today.getMonth() - i, 1);
          const e = new Date(today.getFullYear(), today.getMonth() - i + 1, 1);
          monthRanges.push([fmtDay(s), fmtDay(e)]);
        }
        const monthScans = await mapLimit(monthRanges, 8, ([b, e]) => queryRange(b, e));
        // 失败必须带范围：只留错误字符串的话，事后只能说"有 N 次失败"，
        //   说不出是哪天——而缺数被当成"当天零预警"正是这里最容易犯的错。
        const failures = [];
        for (const m of monthScans) {
          if (m.error) failures.push({ scope: 'month', from: m.b, to: m.e, reason: String(m.error) });
        }
        const hitMonths = monthScans.filter((m) => !m.error && m.count > 0);

        // 第二步：命中月份逐日细化，收集"有记录的日期 + 当天最高等级"。
        const days = [];
        for (const m of hitMonths) {
          const s = new Date(`${m.b}T00:00:00`);
          const e = new Date(`${m.e}T00:00:00`);
          const list = [];
          for (let d = new Date(s); d < e && d <= today; d = addDays(d, 1)) list.push(fmtDay(d));
          const dayScans = await mapLimit(list, 8, (day) => queryRange(day, fmtDay(addDays(new Date(`${day}T00:00:00`), 1))));
          for (const r of dayScans) {
            if (r.error) { failures.push({ scope: 'day', from: r.b, to: r.e, reason: String(r.error) }); continue; }
            if (!r.count) continue;
            const row = r.row ?? {};
            const max = row.MaxWLevel === null || row.MaxWLevel === undefined ? null : Number(row.MaxWLevel);
            days.push({
              date: r.b,
              levelCode: max,
              left: 0,
              counts: Object.fromEntries([0, 1, 2, 3, 4].map((l) => [l, row[`WLevel${l}Count`] ?? null])),
            });
          }
        }
        days.sort((a, b) => a.date.localeCompare(b.date));
        if (days.length) days[days.length - 1].left = 1; // 末条：之后没有更新的记录
        return {
          ok: true,
          data: {
            scannedFrom: fmtDay(from),
            scannedTo: fmtDay(today),
            today: fmtDay(today),
            months,
            monthScanned: monthRanges.length,
            dataMonths: hitMonths.map((m) => m.b.slice(0, 7)),
            days,
            failures,
            // 取名失败不影响天数的完整性，但会让等级名退化成"等级 N"，单独标出来。
            nameMapFailed: Boolean(his.error),
            names: Object.fromEntries(nameMap),
          },
        };
      },
      transform: (data, params) => {
        const days = data?.days ?? [];
        const names = data?.names ?? {};
        const today = new Date(`${data?.today}T00:00:00`);
        const dayMs = 86400000;
        const maxGap = Math.min(Math.max(Number(params?.maxGapDays) || 14, 1), 90);
        const dayNum = (s) => Math.round(new Date(`${s}T00:00:00`) / dayMs);
        const daysAgo = (s) => Math.max(0, dayNum(data?.today) - dayNum(s));
        const isoOf = (n) => new Date(n * dayMs).toISOString().slice(0, 10);
        const nameOf = (code) => names[String(code)] ?? (code === null || code === undefined ? '等级未知' : `等级 ${code}`);

        // 合并规则：等级相同且与上一条记录间隔 ≤ maxGap 才视为同一段。
        //   间隔更大说明中间没有记录，不能假定"一直处于该等级"——否则会把相隔数月的两次预警连成一条长条。
        const segments = [];
        for (const d of days) {
          const last = segments[segments.length - 1];
          const gap = last ? dayNum(d.date) - last._lastDay : null;
          if (last && last.levelCode === d.levelCode && gap !== null && gap <= maxGap) {
            last._lastDay = dayNum(d.date); last.days += 1;
          } else {
            segments.push({ levelCode: d.levelCode, levelName: nameOf(d.levelCode), startDate: d.date, _lastDay: dayNum(d.date), days: 1 });
          }
        }
        const todayNum = dayNum(data?.today);
        const windowDays = Math.min(Math.max(Number(params?.windowDays) || 7, 1), 90);
        const windowStart = todayNum - (windowDays - 1);   // 含今天共 windowDays 天

        // ─── 覆盖状态：把"查询失败"与"确实没有记录"分开 ────────────────────────
        // 这两种情况的 rows 都可能是空数组，但结论完全相反：前者是"不知道"，
        //   后者才是"没有预警记录"。不区分就会把缺数当成当天零预警。
        const failures = data?.failures ?? [];
        const monthFailures = failures.filter((f) => f?.scope === 'month');
        const dayFailures = failures.filter((f) => f?.scope === 'day');
        const monthScanned = data?.monthScanned ?? 0;
        const monthOk = Math.max(monthScanned - monthFailures.length, 0);
        // 一个月都没问成 = 完全不知道；有任何失败 = 结果不完整；否则完整。
        const coverage = monthOk === 0 && monthFailures.length > 0
          ? 'failed'
          : (failures.length > 0 ? 'partial' : 'complete');

        // ─── 窗口内的"未知日期" ──────────────────────────────────────────────
        // 关键：无记录的日期不会被单独查（只有命中的月份才逐日细化），所以一个月区间失败时，
        //   该月里每一天的真实记录情况都是未知的。若不把这层算出来，窗口会被锚点铺满、
        //   看起来完整，而实际上整个窗口可能根本没查到东西。
        const dayFailSet = new Set(dayFailures.map((f) => String(f.from ?? '')).filter(Boolean));
        const unknownDates = [];
        for (let n = windowStart; n <= todayNum; n++) {
          const d = isoOf(n);
          // 该日被单独查询且失败，或落在一个整月失败的区间内 → 未知。
          const inFailedMonth = monthFailures.some((f) => {
            const b = dayNum(f.from), e = dayNum(f.to);
            return Number.isFinite(b) && Number.isFinite(e) && n >= b && n < e;
          });
          if (dayFailSet.has(d) || inFailedMonth) unknownDates.push(d);
        }
        const unknownSet = new Set(unknownDates);
        // 缺失日期的文本形式：编排层只把非 array 字段送进 summaries（array 只做校验），
        //   想让正文真的列出缺失日期，必须再给一个字符串字段。同月简写、过长截断。
        const dateText = (list) => {
          if (!list.length) return '';
          const short = list.map((d, i) => (i > 0 && d.slice(0, 7) === list[i - 1].slice(0, 7) ? d.slice(5) : d));
          return short.length <= 10 ? short.join('、') : `${short.slice(0, 10).join('、')} 等 ${short.length} 天`;
        };
        // 窗口级的覆盖状态：整个窗口都查不到 → failed；只有部分查不到 → partial。
        const windowCoverage = unknownDates.length === 0
          ? 'complete'
          : (unknownDates.length >= windowDays ? 'failed' : 'partial');
        const failedDates = unknownDates;   // 对外就用"窗口内没查到的日期"这一层语义
        const failedMonths = monthFailures
          .map((f) => ({ from: String(f.from ?? ''), to: String(f.to ?? ''), reason: String(f.reason ?? '') }))
          .sort((a, b) => a.from.localeCompare(b.from));

        // 段宽先按"到下一段起点 / 到明天"算出右边界，再统一裁到展示窗口。
        const rawRows = segments.map((s, i) => {
          const next = segments[i + 1];
          const isLast = !next;
          const endNum = isLast
            ? todayNum + 1
            : (dayNum(next.startDate) - s._lastDay <= maxGap ? dayNum(next.startDate) : s._lastDay + 1);
          return { seg: s, startNum: dayNum(s.startDate), endNum, isLast };
        });
        // 只看展示窗口：与 [windowStart, today+1) 有交集的段。
        //   窗口内若完全没有记录，就把窗口前最后一条记录当作锚点铺满窗口——
        //   这回答的是"近 N 天是什么等级"，依据是窗口前最后一次变化，须在正文说明。
        const inWindow = rawRows.filter((r) => r.endNum > windowStart && r.startNum <= todayNum);
        const rows = inWindow.map((r) => {
          const startNum = Math.max(r.startNum, windowStart);
          const endNum = Math.min(r.endNum, todayNum + 1);
          const anchor = r.startNum < windowStart;   // 段的真实起点在窗口之前
          // 段内是否有没查到的日期：有就说明这段的边界不完全可靠，UI 与正文都要标明。
          let incomplete = false;
          for (const d of unknownSet) {
            const n = dayNum(d);
            if (n >= startNum && n < endNum) { incomplete = true; break; }
          }
          return {
            levelCode: r.seg.levelCode,
            levelName: r.seg.levelName,
            startDate: isoOf(startNum),
            endDate: isoOf(endNum),
            trueStartDate: r.seg.startDate,          // 该等级真正从哪天开始
            days: r.seg.days,                        // 该段实际有记录的天数（整段，不是窗口内）
            spanDays: Math.max(endNum - startNum, 1),// 窗口内的条宽
            fromDays: Math.max(0, todayNum - endNum),
            levelIndex: r.seg.levelCode === null ? -1 : r.seg.levelCode,
            extendsToToday: endNum >= todayNum + 1,
            anchor,
            hasGap: r.seg.days < Math.max(r.endNum - r.startNum, 1),
            incomplete,
          };
        });
        // 锚点是把窗口前最后一条记录铺满窗口，本身已是推断；窗口内再有没查到的日期，
        //   就无法排除这几天里其实发生过等级变化——这时必须显式标为不可靠，不能当作"一直持续"。
        if (rows.length && rows[0].anchor && unknownDates.length) rows[0].anchorUncertain = true;

        const notes = [];
        if (windowCoverage === 'failed') {
          // 有锚点时 rows 不为空，但那是"按窗口前最后一条记录推断"，与"查到了"是两回事。
          const tail = rows.length
            ? '图中区间是按窗口前最后一条记录推断的，不代表窗口内实际记录到该等级'
            : 'rows 为空不代表没有记录';
          notes.push(`近 ${windowDays} 天的预警记录查询失败，本次无法判断该时段有无预警；缺失日期见 stats.failedDates，${tail}。`);
        } else if (windowCoverage === 'partial') {
          const shown = unknownDates.slice(0, 5).join('、') + (unknownDates.length > 5 ? ' 等' : '');
          notes.push(`近 ${windowDays} 天中有 ${unknownDates.length} 天的预警记录未查到（${shown}）；这些日子不等于当天零预警。`);
        } else if (coverage === 'partial') {
          notes.push('窗口之外有查询失败，窗口内数据完整；但 stats.daysWithRecord 只覆盖已取到的部分，不能说成"整个回溯区间只有这些天有记录"。');
        }
        if (data?.nameMapFailed) {
          notes.push('等级名称映射查询失败，等级名可能退化为"等级 N"，等级代码本身有效。');
        }
        return {
          total: rows.length,
          returned: rows.length,
          truncated: false,
          // notes 给直接调数据工具的场景；note 给固定编排——编排层只读 data.note 这一个字符串，
          //   只给 notes 数组的话，走 run 的那些场景会看不到这段缺失提示。
          ...(notes.length ? { notes, note: notes.join(' ') } : {}),
          stats: {
            windowDays,
            windowFrom: isoOf(windowStart),
            windowTo: isoOf(todayNum),
            daysWithRecord: days.filter((d) => dayNum(d.date) >= windowStart).length,
            daysWithRecordAll: days.length,
            dataMonths: data?.dataMonths ?? [],
            monthScanned,
            monthOk,
            scannedFrom: data?.scannedFrom ?? null,
            scannedTo: data?.scannedTo ?? null,
            maxGapDays: maxGap,
            levels: [...new Set(rows.map((r) => r.levelName))],
            extendsToToday: rows.length > 0 && rows[rows.length - 1].extendsToToday,
            anchored: rows.length > 0 && rows[0].anchor,
            // 覆盖状态：windowCoverage 决定"窗口内能不能下结论"，coverage 反映整个回溯区间。
            coverage,
            windowCoverage,
            failedRanges: failures.length,
            failedDates: unknownDates,
            failedDatesText: dateText(unknownDates),
            failedDays: unknownDates.length,
            failedMonths,
            failedReasons: [...new Set(failures.map((f) => String(f.reason ?? '')).filter(Boolean))].slice(0, 5),
            nameMapFailed: Boolean(data?.nameMapFailed),
          },
          rows,
        };
      },
    },

    {
      action: 'get-warning-area-model-rule',
      desc: '查询指定区域的预警模型等级规则和响应措施，包括各等级如何判定、达到该等级应采取哪些措施。可按煤矿、区域地址和灾种查询，返回规则与响应措施原文，同一等级可有多条判据。',
      url: '/Synth/Disaster/GetDWarnAreaModel',
      params: {
        unitId: '单个煤矿 ID（Int32），可先 resolve_unit_id；省略使用当前默认煤矿',
        addrId: '工作面或区域地址 ID（Int32，Mine_Address），查询指定区域时传入，可先 resolve_address_id；省略沿用上游默认范围，不能使用 WAreaId、ModelId 或 AreaModelId 代替',
        disasterFlag: '灾种代码（Int32）：1水 / 2火 / 4瓦斯 / 8煤尘 / 16顶板 / 32复合；省略按上游默认模型范围，其他代码以实际定义为准',
      },
      caveats: [
        'total 按规则行计数，同一等级可有多条规则。按 rows 中的 Level、Rules、Response 和 WarnRiskFlag 逐行读取，truncated=true 时只返回部分规则。',
        'Response 是模型规定的响应措施。等级含义以本模型和 WarnRiskFlag 为准；stats.levels 只保留每级一条摘要。',
      ],
      mapParams: (p) => ({ unitId: p.unitId ?? undefined, addrId: p.addrId ?? undefined, disasterFlag: p.disasterFlag ?? undefined }),
      transform: (data) => {
        const raw = Array.isArray(data) ? data : Array.isArray(data?.rows) ? data.rows : [];
        // 保留已有等级摘要。完整规则和响应原文在 rows 中逐行保留。
        return {
          total: data?.total ?? raw.length,
          returned: raw.length,
          truncated: data?.total > raw.length || data?.pageCount > 1,
          stats: {
            levelCount: raw.length,
            levels: Object.fromEntries(raw.map((r) => [
              String(r?.Level ?? '(空)'),
              { rules: r?.Rules ?? null, response: r?.Response ?? null },
            ])),
          },
          rows: raw.map((r) => pick(r, ['Level', 'Rules', 'Response', 'limitValue', 'Name', 'WarnRiskFlag'])),
        };
      },
    },
  ],
};

export default disasterWarning;
export const warningStatus = disasterWarning.methods.find(method => method.action === 'list-realtime-warning-areas');
