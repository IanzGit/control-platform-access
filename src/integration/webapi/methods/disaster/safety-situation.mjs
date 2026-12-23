// ============================================================================
// 二次处理方法库 · 矿井安全态势
// ----------------------------------------------------------------------------
// 9 个单项动作和 5 个综合动作沿用灾害预警、设备和隐患三个域。
// 综合动作在各自的 fetch 中声明来源，完整性核验共用同一只读取数流程。
// ============================================================================
import { z } from 'zod';
import alarm from '../shared/alarm.mjs';
import realtime from '../shared/mreal.mjs';
import { warningStatus } from './disaster-warning.mjs';

const SITUATION_SCORE = '/Base/DWarn_RealData/QueryOneSituationIndexScore';
const KEY_AREA_WARNINGS = '/AI/Api/GetDWarnRStatusOfKeyAreas';
const HAZARD_CATEGORY_STATS = '/Synth/V1/SafeHome_StaticData_hazardSta';

const topics = Object.freeze({ gas: '瓦斯', water: '水害', fire: '火灾', roof: '顶板矿压', dust: '粉尘' });
const riskLevels = ['低风险', '中风险', '较高风险', '高风险'];
const warningLevels = ['无预警', '蓝色预警（IV级）', '黄色预警（III级）', '橙色预警（II级）', '红色预警（I级）'];

// 顺序沿用数据目录中的单项入口与综合入口，综合标识由所属域直接执行。
export const mineSafetyGroups = [
  {
    domain: 'disaster',
    methods: [
      /* 1. 融合态势评分 */
      {
        action: 'situation-scores',
        desc: '读取全矿井安全态势等级或区域风险统计所需的上游评分记录。',
        url: SITUATION_SCORE,
        params: {
          unitId: '煤矿 ID，省略沿用上游当前矿井',
          scope: '必填，mine 查询全矿井安全态势评分，area 查询区域安全态势评分',
        },
        returns: { rows: '上游评分行，保留等级 WLevel、指标父级 PIndexId 和权重 TIndexWeight' },
        caveats: ['全矿和区域评分采用各自的上游口径。WLevel 保留上游等级原值。'],
        mapParams: (p) => {
          if (!['mine', 'area'].includes(p.scope)) throw new Error('scope 须为 mine 或 area');
          return {
            unitIds: p.unitId ?? '', areaCategorys: '', addrIds: '', indexIds: '',
            modelIds: p.scope === 'mine' ? 10 : '', indexLevel: p.scope === 'area' ? '1' : '',
            ...(p.scope === 'area' ? { isOnlyArea: true } : {}),
          };
        },
        transform: completeTable,
      },

      /* 2. 重点区域预警与风险 */
      {
        action: 'situation-key-areas',
        desc: '按采煤、掘进或其他重点区域查询融合态势和各灾种预警字段。',
        url: KEY_AREA_WARNINGS,
        params: {
          unitId: '煤矿 ID，省略沿用上游当前矿井',
          category: '必填，coal 为采煤工作面，driving 为掘进工作面，other 为其他重点区域',
        },
        returns: { rows: '区域名称、融合风险等级和瓦斯、水害、火灾、顶板矿压、粉尘五类预警字段' },
        caveats: ['每次查询一种区域类别。RiskLevel 是融合风险等级，各 WarnLevel_* 字段是对应灾种的预警等级。'],
        mapParams: (p) => {
          const areaFilters = { coal: { category: 21 }, driving: { category: 22 }, other: { categoryBig: 2 } };
          if (!Object.hasOwn(areaFilters, p.category)) throw new Error('不支持的区域类别');
          return { unitId: p.unitId, ...areaFilters[p.category] };
        },
        transform: completeTable,
      },

      /* 3. 环境甲烷趋势异常 */
      {
        action: 'situation-gas-trends',
        desc: '读取环境甲烷 210 级趋势异常记录，保留上游完整明细。',
        url: '/Monitor/MReal/GetPointTrendWarningData',
        params: {
          unitId: '煤矿 ID，省略沿用上游当前矿井',
          start: '必填，起始本地时间，格式 YYYY-MM-DD HH:mm:ss',
          end: '必填，截止本地时间，格式同 start，须晚于或等于 start',
        },
        returns: { rows: '筛选条件内的上游趋势异常记录，同一测点可能有多条记录' },
        caveats: ['固定筛选安全监控子系统 1001、环境甲烷测值类型 10101 和趋势状态 210。趋势异常与历史报警分别计数。'],
        mapParams: (p) => {
          const timestamp = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/;
          if (![p.start, p.end].every(value => typeof value === 'string' && timestamp.test(value)) || p.start > p.end) {
            throw new Error('趋势查询须提供有效且有序的起止时间');
          }
          return { unitId: p.unitId, subSysId: 1001, isReal: true, mValueTypeId: 10101, status: 210, sTime: p.start, eTime: p.end, mTypes: '' };
        },
        transform: completeTable,
      },

      /* 4. 实时监测点 */
      {
        action: 'situation-point-realtime',
        desc: '读取监测点实时数据及状态分布，供安全态势按子系统统计，校验来源表和明细完整性。',
        ...completeSourceFields(realtime, 'point-realtime', '缺表或明细不完整时，truncated 为 true，测点数量保持未知。'),
      },

      /* 5. 测点历史报警明细 */
      {
        action: 'situation-alarm-detail',
        desc: '读取指定时段的测点报警和异常明细，可按状态等级筛选，校验来源表和明细完整性。',
        ...completeSourceFields(alarm, 'alarm-detail', '安全态势的历史报警统计使用 levels=220，按报警片段记录计数。'),
      },

      /* 6. 异常分类统计 */
      {
        action: 'situation-exception-sta',
        desc: '读取监测异常按测值类型的区间汇总，校验来源表和统计行完整性。',
        ...completeSourceFields(alarm, 'exception-sta', '安全态势按上游测值类型读取火灾相关参数的报警次数 warnin。'),
      },
    ],
  },
  {
    domain: 'hazard',
    methods: [
      /* 7. 存续风险点 */
      {
        action: 'situation-risk-points',
        desc: '读取当前存续风险点和平台风险等级。',
        url: '/SafetyManagement/SimpleRiskPoint/GetNowRiskPointDetail',
        params: { unitId: '煤矿 ID，省略沿用上游当前矿井' },
        returns: { rows: '存续风险点明细，保留原始等级 RiskLevelId' },
        caveats: ['范围为上游当前存续风险点。RiskLevelId 是平台风险点等级，独立于融合评分等级。'],
        mapParams: (p) => ({ unitId: p.unitId, addrIds: '', likeStr: '' }),
        transform: completeTable,
      },

      /* 8. 存续一般隐患 */
      {
        action: 'situation-open-hazards',
        desc: '读取存续一般隐患的排查、整改和验收字段。',
        url: '/SafetyManagement/SimpleHazard/GetNowHazardGeneralDetail',
        params: {
          unitId: '煤矿 ID，省略沿用上游当前矿井',
          awaitingReview: '布尔值，true 查询状态 30 的待验收隐患，省略查询全部存续一般隐患',
        },
        returns: { rows: '存续隐患明细，保留排查日期、整改期限和验收超期标记的原值' },
        caveats: ['范围为当前存续一般隐患。CheckDate、ReformDeadline 和 IsReviewOverDue 分别用于排查日期、整改期限和验收超期统计。'],
        mapParams: (p) => ({ unitId: p.unitId, addrIds: '', likeStr: '', ...(p.awaitingReview === true ? { status: 30 } : {}) }),
        transform: completeTable,
      },

      /* 9. 存续隐患分类 */
      {
        action: 'situation-hazard-categories',
        desc: '读取上游存续隐患分类名称和数量。',
        url: HAZARD_CATEGORY_STATS,
        params: { unitId: '煤矿 ID，省略沿用上游当前矿井' },
        returns: { rows: '隐患类别名称 Name 和上游分类数量 Num' },
        caveats: ['该接口按类别返回汇总记录。分类数量采用每行的 Num，total 表示分类结果行数。'],
        mapParams: (p) => ({ unitId: p.unitId }),
        transform: completeTable,
      },
    ],
  },
  {
    domain: 'disaster',
    methods: [
      /* 10. 全矿安全态势总体情况 */
      (() => {
        const mineRiskTitle = '全矿井安全态势等级';
        const regionalRiskTitle = '区域风险统计';

        return {
          action: 'situation-overview-stats',
          desc: `查询${mineRiskTitle}、${regionalRiskTitle}及五个子系统的报警级测点数。`,
          url: '/internal/mine-safety/situation-overview-stats',
          input: { unitId: z.unknown().optional() },
          params: { unitId: '煤矿 ID，省略沿用上游当前矿井' },
          returns: {
            stats: `${mineRiskTitle}与来源状态、${regionalRiskTitle}（只计入 WLevel 为 1 至 4 的记录）、报警级测点数及最新源时间`,
          },
          async fetch(fetchData, p) {
            return fetchSituation(fetchData, p, async (read) => {
              const [mine, regions, alarms] = await Promise.all([
                read(mineRiskTitle, 'situation-scores', { scope: 'mine' }),
                read(regionalRiskTitle, 'situation-scores', { scope: 'area' }),
                readRealtimeSubsystems(read, '报警级测点', 220),
              ]);
              return { mine, regions, alarms };
            });
          },
          transform(data) {
            const { mine, regions, alarms } = data;
            const regionalRisk = regionRisks(regions);
            const stats = {
              mineRisk: mineRisk(mine),
              mineStatus: mine.source.status,
              regionalRisk,
              regionalRiskTotal: regionalRisk && Object.values(regionalRisk).reduce((sum, count) => sum + count, 0),
              alarmCount: alarms.every(available) ? alarms.reduce((sum, result) => sum + result.rows.length, 0) : null,
              latestAlarmSourceTime: latestSourceTime(alarms),
            };
            return withSourceQuality({ stats }, data);

            /** @param {Result} result */
            function mineRisk(result) {
              if (!available(result) || !result.rows.length) return null;
              const root = result.rows.find(row => row.PIndexId == null || integer(row.TIndexWeight) === 1) ?? result.rows[0];
              return level(root.WLevel, riskLevels, 1);
            }

            /** @param {Result} result */
            function regionRisks(result) {
              if (!available(result)) return null;
              const totals = Object.fromEntries(riskLevels.map(label => [label, 0]));
              for (const row of result.rows) {
                const label = level(row.WLevel, riskLevels, 1);
                if (label !== '未知') totals[label]++;
              }
              return totals;
            }
          },
        };
      })(),

      /* 11. 重点区域安全态势 */
      (() => {
        const areas = Object.freeze({ coal: '采煤工作面', driving: '掘进工作面', other: '其他重点区域' });

        return {
          action: 'situation-key-area-stats',
          desc: '统计采煤工作面、掘进工作面和其他重点区域的融合风险及五类预警，返回可用区域明细。',
          url: '/internal/mine-safety/situation-key-area-stats',
          input: { unitId: z.unknown().optional() },
          params: { unitId: '煤矿 ID，省略沿用上游当前矿井' },
          returns: {
            stats: '各类别的来源状态、区域总数、中风险及以上数、预警数、展示数及风险未知数',
            total: '本次纳入明细的区域数量',
            rows: '区域类别、融合风险和五类预警。其他重点区域明细仅包含中风险及以上或有预警的区域',
          },
          async fetch(fetchData, p) {
            return fetchSituation(fetchData, p, async (read) => {
              const areaResults = await Promise.all(Object.entries(areas).map(async ([key, title]) => ({
                key,
                result: await read(title, 'situation-key-areas', { category: key }),
              })));
              return { areaResults };
            });
          },
          transform(data) {
            const areaFields = { gas: 'Gas', water: 'Water', fire: 'Fire', roof: 'Roof', dust: 'Dust' };
            const stats = {};
            const rows = [];
            for (const { key, result } of data.areaResults) {
              const evaluated = result.rows.map(assessAreaRisk);
              // 其他重点区域明细按中风险及以上和有预警的并集筛选，两项指标独立统计。
              const displayed = key === 'other' ? evaluated.filter(item => item.higher || item.warning) : evaluated;
              const category = areas[key];
              stats[key] = {
                category,
                status: result.source.status,
                ...(available(result) ? {
                  total: evaluated.length,
                  higher: evaluated.filter(item => item.higher).length,
                  warning: evaluated.filter(item => item.warning).length,
                  displayed: displayed.length,
                  unknownRisk: evaluated.filter(item => !item.known).length,
                } : {}),
              };
              for (const item of displayed) rows.push({ category, ...item.row });
            }
            return withSourceQuality({ stats, total: rows.length, rows }, data);

            /** @param {unknown} text @param {unknown} code @param {string[]} names */
            function displayLevel(text, code, names, offset = 0) {
              const label = str(text);
              return label && label !== '/' ? label : level(code, names, offset);
            }

            /** @param {Row} source */
            function assessAreaRisk(source) {
              const warnings = {};
              let warning = false;
              for (const [topic, field] of Object.entries(areaFields)) {
                const name = 'WarnLevel_' + field;
                const label = displayLevel(source[name + '_Display'], source[name], warningLevels);
                warnings[topic] = label;
                if ((integer(source[name]) ?? 0) > 0) warning = true;
              }
              const ranked = integer(source.RiskLevel);
              const risk = displayLevel(source.RiskLevel_Display, ranked, riskLevels, 1);
              const higher = ranked !== null && ranked >= 2;
              const known = ranked !== null && ranked >= 1 && ranked <= 4;
              return { row: { area: areaLabel(source), ...warnings, risk }, warning, higher, known };
            }
          },
        };
      })(),

      /* 12. 灾害专题监测 */
      {
        action: 'situation-topic-stats',
        desc: '统计瓦斯、水害、火灾、顶板矿压和粉尘的实时测点、近十五天报警记录及分日趋势。',
        url: '/internal/mine-safety/situation-topic-stats',
        input: { unitId: z.unknown().optional() },
        params: { unitId: '煤矿 ID，省略沿用上游当前矿井' },
        returns: {
          window: '北京时间从查询时刻回溯 15 天至次日零点，结束边界不含',
          stats: '各灾种实时测点、报警、故障和按故障统计的在线率，水害按所属设备名称分组，历史含有报警记录的日期，瓦斯含环境甲烷趋势异常，火灾含上游分类报警次数和持续秒数',
        },
        async fetch(fetchData, p) {
          /** @type {Record<'gas'|'water'|'roof'|'dust', {subSysId:number, valueTypeId?:number}>} */
          const topicSensors = {
            gas: { subSysId: 1001, valueTypeId: 10101 }, water: { subSysId: 1025 },
            roof: { subSysId: 1022 }, dust: { subSysId: 1001, valueTypeId: 10114 },
          };
          return fetchSituation(fetchData, p, async (read, { start, end }) => {
            const monitoring = await Promise.all(Object.entries(topics).map(async ([key, name]) => {
              const sensor = topicSensors[key];
              const [monitor, history, trend] = await Promise.all([
                sensor
                  ? Promise.all([read(name + '实时测点', 'situation-point-realtime', {
                    subSysId: sensor.subSysId, mValueTypeId: sensor.valueTypeId,
                  })])
                  : readRealtimeSubsystems(read, '火灾相关实时测点'),
                sensor
                  ? read(name + '历史监测报警', 'situation-alarm-detail', {
                    ...sensor, startDate: start, endDate: end, levels: '220',
                  })
                  : read('火灾相关测值报警统计', 'situation-exception-sta', {
                    subSysId: 1001, startDate: start, endDate: end,
                  }),
                key === 'gas' ? read('环境甲烷趋势异常', 'situation-gas-trends', { start, end }) : undefined,
              ]);
              return { key, monitor, history, trend };
            }));
            return { monitoring };
          });
        },
        transform(data) {
          const { dates, monitoring } = data;
          const stats = {};
          for (const { key, monitor, history, trend } of monitoring) {
            const topic = topics[key];
            const detail = {
              topic, monitor: monitorFacts(monitor), latestMonitorSourceTime: latestSourceTime(monitor), history: null,
            };
            if (key === 'water') detail.devices = deviceFacts(monitor);
            if (trend) detail.trend = available(trend) ? trend.rows.length : null;
            if (key === 'fire') detail.fire = fireFacts(history);
            else detail.history = historyFacts(history, dates.start, dates.end);
            stats[key] = detail;
          }
          return withSourceQuality({ window: dates, stats }, data);

          /** @param {Result[]} results */
          function monitorFacts(results) {
            if (!results.every(available)) return null;
            const stats = { total: 0, alarm: 0, fault: 0, alarmLevelMissing: 0, valueMissing: 0, valueStatusMissing: 0 };
            for (const { rows } of results) {
              for (const row of rows) {
                const levels = [integer(row.AlarmLevel), integer(row.ValueStatusAlarmLevel), integer(row.DevStatusAlarmLevel)];
                stats.total++;
                if (levels.includes(220)) stats.alarm++;
                if (levels.includes(240)) stats.fault++;
                if (levels.every(value => value === null)) stats.alarmLevelMissing++;
                const valueMissing = row.Value == null || (typeof row.Value === 'string' && !str(row.Value));
                if (valueMissing && !str(row.ShowText)
                    && typeof row.ShowText !== 'number') stats.valueMissing++;
                const hasStatus = levels.some(value => value !== null) || integer(row.ValueStatusId) !== null
                  || str(row.ValueStatusName) || str(row.StatusTxt);
                if (!hasStatus) stats.valueStatusMissing++;
              }
            }
            return { ...stats, onlineRate: stats.total ? (stats.total - stats.fault) / stats.total * 100 : null };
          }

          /** @param {Result[]} results */
          function deviceFacts(results) {
            if (!results.every(available)) return null;
            const groups = new Map();
            for (const { rows } of results) {
              for (const row of rows) {
                const category = str(row.PDeviceName) ?? '设备分类未提供';
                const group = groups.get(category) ?? { category, count: 0 };
                group.count++;
                groups.set(category, group);
              }
            }
            return [...groups.values()].sort((a, b) => b.count - a.count);
          }

          /** @param {Result} result @param {string} start @param {string} end */
          function historyFacts(result, start, end) {
            if (!available(result)) return null;
            const totals = new Map();
            let unassigned = 0;
            let outside = 0;
            for (const row of result.rows) {
              const time = str(row.STime)?.replace('T', ' ');
              const date = day(time);
              if (!date || !/^\d{4}-\d{2}-\d{2} (?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d/.test(time)) { unassigned++; continue; }
              if (time.slice(0, 19) < start || time.slice(0, 19) >= end) { outside++; continue; }
              totals.set(date, (totals.get(date) ?? 0) + 1);
            }
            const nonZeroDays = [...totals.entries()].sort(([a], [b]) => a.localeCompare(b))
              .map(([date, count]) => ({ date, count }));
            return { total: result.rows.length, dated: result.rows.length - unassigned - outside, unassigned, outside, nonZeroDays };
          }

          /** @param {Result} result */
          function fireFacts(result) {
            if (!available(result)) return null;
            const fireParameters = { 一氧化碳: /一氧化碳|^CO$/i, 温度: /温度/, 烟雾: /烟雾/, 烯炔类: /烯|乙炔/ };
            const parameters = Object.entries(fireParameters);
            const groups = Object.fromEntries(parameters.map(([name]) => [name, { count: null, durationSeconds: null }]));
            const missingCount = new Set();
            const missingDuration = new Set();
            for (const row of result.rows) {
              const parameter = parameters.find(([, pattern]) => pattern.test(str(row.TypeName) ?? ''))?.[0];
              if (!parameter) continue;
              const count = integer(row.warnin);
              const duration = integer(row.warninExTime);
              if (count === null || count < 0) missingCount.add(parameter);
              else groups[parameter].count = (groups[parameter].count ?? 0) + count;
              if (duration === null || duration < 0) missingDuration.add(parameter);
              else groups[parameter].durationSeconds = (groups[parameter].durationSeconds ?? 0) + duration;
            }
            for (const name of missingCount) groups[name].count = null;
            for (const name of missingDuration) groups[name].durationSeconds = null;
            return groups;
          }
        },
      },
    ],
  },
  {
    domain: 'equipment',
    methods: [
      /* 13. 灾害预警分布 */
      {
        action: 'situation-warning-stats',
        desc: '统计当前矿井灾害预警的等级分布和活动预警，支持按灾种筛选。',
        url: '/internal/mine-safety/situation-warning-stats',
        input: {
          unitId: z.unknown().optional(),
          topic: z.enum(['all', ...Object.keys(topics)]).default('all'),
        },
        params: { unitId: '煤矿 ID，省略沿用上游当前矿井', topic: 'all 或 gas、water、fire、roof、dust' },
        returns: {
          stats: '全矿活动预警等级分布，以及所选灾种的预警目录记录数、去重区域数、活动数及未知等级数，火灾含内因、外因和目录类别统计',
          distribution: '各灾种按预警等级的计数',
          total: '各所选灾种的活动预警明细行数',
          rows: '各所选灾种活动预警的事件、区域关联、等级、描述、目录类别、模型和预警源时间',
        },
        async fetch(fetchData, p) {
          const disasterFlags = { gas: 4, water: 1, fire: 2, roof: 16, dust: 8 };
          return fetchSituation(fetchData, p, async (read) => {
            const [overall, warnings] = await Promise.all([
              read('全矿活动灾害预警', warningStatus, { warnRiskFlag: 0, wLevel: 1, isThanwLevel: true }),
              Promise.all(selected(p.topic, Object.keys(topics)).map(async (key) => ({
                key,
                result: await read(topics[key] + '灾害预警', warningStatus, {
                  warnRiskFlag: 0, disasterFlag: disasterFlags[key],
                }),
              }))),
            ]);
            return { overall, warnings };
          });
        },
        transform(data) {
          const { overall, warnings } = data;
          const overallDistribution = warningDistribution(overall);
          const topicStats = {};
          const distribution = [];
          const rows = [];
          for (const { key, result } of warnings) {
            const topic = topics[key];
            const warning = warningFacts(result);
            const levels = warning.distribution;
            topicStats[key] = {
              topic,
              total: warning.total,
              areaCount: warningAreaCount(result),
              active: warning.active,
              unknown: levels?.['未知'] ?? null,
              ...(key === 'fire' ? { categories: warningCategories(result), classes: fireClassFacts(result) } : {}),
              exampleArea: warning.rows[0]?.area.slice(0, 100),
              exampleLevel: warning.rows[0]?.level,
            };
            if (levels !== null) {
              const countsByLevel = Object.fromEntries(warningLevels.map((label, level) => ['level' + level, levels[label]]));
              distribution.push({ topic, ...countsByLevel, unknown: levels['未知'] });
            }
            for (const row of warning.rows) rows.push({ topic, ...row });
          }
          const stats = {
            overall: overallDistribution,
            overallRankedCount: overallDistribution && warningLevels.slice(1).reduce((sum, label) => sum + overallDistribution[label], 0),
            topics: topicStats,
          };
          return withSourceQuality({ stats, distribution, total: rows.length, rows }, data);

          /** @param {Result} result */
          function warningDistribution(result) {
            return counts(result, row => level(row.WLevel, warningLevels), warningLevels);
          }

          /** @param {Result} result */
          function warningFacts(result) {
            const active = result.rows.filter(row => (integer(row.WLevel) ?? 0) > 0)
              .sort((a, b) => Number(b.WLevel) - Number(a.WLevel));
            return {
              total: available(result) ? result.rows.length : null,
              active: available(result) ? active.length : null,
              distribution: warningDistribution(result),
              rows: active.map(row => ({
                eventId: integer(row.EventId) ?? str(row.EventId),
                areaId: integer(row.AddrId),
                area: areaLabel(row),
                levelCode: integer(row.WLevel),
                level: level(row.WLevel, warningLevels),
                description: str(row.WDes),
                categoryId: integer(row.Category),
                category: str(row.CategoryName),
                modelId: integer(row.ModelId),
                model: str(row.ModelName),
                warningTime: [row.WBTime, row.WarnTime, row.ATime, row.LUTime].map(str).find(Boolean) ?? null,
              })),
            };
          }

          /** @param {Row} row @param {number} index */
          function warningAreaKey(row, index) {
            const areaId = integer(row.AddrId);
            if (areaId !== null) return `id:${areaId}`;
            const area = areaLabel(row);
            return area === '未提供' ? `row:${index}` : `name:${area}`;
          }

          /** @param {Result} result */
          function warningAreaCount(result) {
            if (!available(result)) return null;
            return new Set(result.rows.map(warningAreaKey)).size;
          }

          /** @param {Result} result */
          function warningCategories(result) {
            if (!available(result)) return null;
            const groups = new Map();
            result.rows.forEach((row, index) => {
              const categoryId = integer(row.Category);
              const category = str(row.CategoryName) ?? '未提供';
              const key = categoryId === null ? `name:${category}` : `id:${categoryId}`;
              const group = groups.get(key) ?? { categoryId, category, count: 0, areas: new Set() };
              group.count++;
              group.areas.add(warningAreaKey(row, index));
              groups.set(key, group);
            });
            return [...groups.values()]
              .map(({ areas, ...group }) => ({ ...group, areaCount: areas.size }))
              .sort((a, b) => b.count - a.count);
          }

          /** @param {Result} result */
          function fireClassFacts(result) {
            if (!available(result)) return null;
            const summarize = (key) => {
              const rows = result.rows.map((row, index) => ({ row, index })).filter(({ row }) => fireCategory(row.Category) === key);
              const selected = new Set(rows.map(({ row, index }) => warningAreaKey(row, index)));
              return { count: rows.length, areaCount: selected.size };
            };
            return { internal: summarize('internal'), external: summarize('external'), unclassified: summarize('unclassified') };
          }
        },
      },
    ],
  },
  {
    domain: 'hazard',
    methods: [
      /* 14. 安全管理 */
      {
        action: 'situation-management-stats',
        desc: '统计当前存续风险点、存续隐患、近七天新增、整改期限及待验收超期。',
        url: '/internal/mine-safety/situation-management-stats',
        input: { unitId: z.unknown().optional() },
        params: { unitId: '煤矿 ID，省略沿用上游当前矿井' },
        returns: {
          businessDate: '用于计算近七天与逾期的北京时间日期',
          stats: '存续风险点分级、存续一般隐患总数、近七天新增、整改期限已过和待验收超期统计',
          categoryChart: '存续隐患按上游分类数量排列的前八项',
          tables: '完整附表依次保存存续隐患分类、整改期限已过的存续隐患、待验收超期隐患',
        },
        async fetch(fetchData, p) {
          return fetchSituation(fetchData, p, async (read) => {
            const [risks, hazards, review, categories] = await Promise.all([
              read('存续风险点', 'situation-risk-points'),
              read('存续隐患', 'situation-open-hazards'),
              read('待验收隐患', 'situation-open-hazards', { awaitingReview: true }),
              read('存续隐患分类', 'situation-hazard-categories'),
            ]);
            return { risks, hazards, review, categories };
          });
        },
        transform(data) {
          const { risks, hazards, review, categories, dates: { today } } = data;
          const riskByCode = { 10: '轻微风险点', 20: '一般风险点', 30: '较大风险点', 40: '重大风险点' };
          const recentStart = shiftDay(today, -6);
          const categoryRows = categories.rows.map(row => {
            const count = integer(row.Num);
            return { category: str(row.Name) ?? '未提供', count: count !== null && count >= 0 ? count : null };
          });
          const categoryChart = categoryRows.filter(row => row.category !== '未提供' && row.count !== null)
            .sort((a, b) => Number(b.count) - Number(a.count)).slice(0, 8);
          const reviewRows = review.rows.filter(row => reviewOverdue(row) === true).map(hazardDetail);
          const hazardRows = hazards.rows.filter(row => {
            const deadline = day(row.ReformDeadline);
            return deadline && deadline < today;
          }).map(row => ({ ...hazardDetail(row), deadline: str(row.ReformDeadline) }));
          const stats = {
            riskTotal: available(risks) ? risks.rows.length : null,
            riskLevels: counts(risks, row => riskByCode[Number(row.RiskLevelId)] ?? '未知', Object.values(riskByCode)),
            hazardTotal: available(hazards) ? hazards.rows.length : null,
            recent: dateCounts(hazards, 'CheckDate', date => date >= recentStart && date <= today),
            reform: dateCounts(hazards, 'ReformDeadline', date => date < today),
            review: available(review) ? { count: reviewRows.length, unknown: review.rows.filter(row => reviewOverdue(row) === null).length } : null,
          };
          const tables = [
            { title: '存续隐患分类统计', rows: categoryRows },
            { title: '整改期限已过的存续隐患', rows: hazardRows },
            { title: '待验收超期隐患', rows: reviewRows },
          ];
          return withSourceQuality({ businessDate: today, stats, categoryChart, tables }, data);

          /** @param {Result} result @param {string} field @param {(date:string)=>boolean} matches */
          function dateCounts(result, field, matches) {
            if (!available(result)) return null;
            const dates = result.rows.map(row => day(row[field]));
            return { count: dates.filter(date => date !== null && matches(date)).length, unknown: dates.filter(date => date === null).length };
          }

          /** @param {Row} row */
          function hazardDetail(row) {
            return {
              id: integer(row.Id) ?? str(row.Id), area: str(row.HazardArea ?? row.AddrIdName ?? row.AddrName),
              description: str(row.DesText ?? row.Name),
            };
          }

          /** @param {Row} row */
          function reviewOverdue(row) {
            const flag = String(row.IsReviewOverDue ?? '').trim().toLowerCase();
            if (['1', 'true', 'yes', 'y'].includes(flag)) return true;
            if (['0', 'false', 'no', 'n'].includes(flag)) return false;
            return null;
          }
        },
      },
    ],
  },
];

// ── 只读接口目录 ──────────────────────────────────────────────────────

export const MINE_SAFETY_EXACT_URLS = [SITUATION_SCORE, KEY_AREA_WARNINGS, HAZARD_CATEGORY_STATS];
export const MINE_SAFETY_REVIEWED_READ_URLS = [HAZARD_CATEGORY_STATS];
export const MINE_SAFETY_EXTRA_ENTRIES = [
  {
    url: KEY_AREA_WARNINGS,
    name: '按类别查询重点区域态势',
    group: '矿井安全态势.只读接口',
    action: 'GetDWarnRStatusOfKeyAreas',
    post: true,
    params: ['unitId', 'category', 'categoryBig'].map(name => ({ name, type: 'Int32', required: false })),
  },
  {
    url: HAZARD_CATEGORY_STATS,
    name: '存续隐患分类统计',
    group: '矿井安全态势.只读接口',
    action: 'SafeHome_StaticData_hazardSta',
    post: true,
    params: [{ name: 'unitId', type: 'Int32', required: false }],
  },
];

// ── 单项回包完整性 ──────────────────────────────────────────────────────

function isDataRow(row) {
  return row && typeof row === 'object' && !Array.isArray(row);
}

export function completeTable(data, _params, meta) {
  const raw = Array.isArray(data) ? data : data?.rows;
  const rows = Array.isArray(raw) ? raw.filter(isDataRow) : [];
  const declared = data?.total == null || data.total === '' ? null : Number(data.total);
  const validTotal = Number.isSafeInteger(declared) && declared >= 0;
  const total = validTotal ? declared : rows.length;
  const truncated = meta?.missingSourceTable === true || !Array.isArray(raw) || rows.length !== raw?.length
    || (declared !== null && !validTotal) || total !== rows.length || Number(data?.pageCount) > 1
    || (declared === null && rows.length >= 10_000);
  return { total, returned: rows.length, truncated, rows };
}

function sharedAction(group, action) {
  const spec = group.methods.find(method => method.action === action);
  if (!spec) throw new Error(`矿井安全态势的基础数据动作缺失：${action}`);
  return spec;
}

function completeSourceFields(group, action, caveat) {
  const spec = sharedAction(group, action);
  const { url, params, returns, caveats, mapParams } = spec;
  const { truncated, ...returnDescriptions } = withoutReportCode(returns);
  return {
    url,
    params,
    returns: returnDescriptions,
    caveats: [...caveats, caveat],
    mapParams,
    transform(data, p, meta) {
      const { transform } = spec;
      // 先检查原始回包，再复用基础动作的加工。
      const table = completeTable(data, p, meta);
      return table.truncated ? table : withoutReportCode(transform(data, p, meta));
    },
  };

  function withoutReportCode({ reportCode, ...result }) {
    return result;
  }
}

// ── 综合取数与来源核验 ──────────────────────────────────────────────────

function selected(filter, codes) {
  return filter === 'all' ? codes : [filter];
}

async function fetchSituation(fetchData, { unitId }, query) {
  const queriedAt = new Date();
  const requestedUnitId = integer(unitId);
  const { today, end } = period(queriedAt);
  const dates = { today, start: shiftDay(today, -15) + end.slice(10), end: shiftDay(today, 1) + ' 00:00:00', timezone: 'Asia/Shanghai' };
  const sourceFields = ['ValueTime', 'StaTime', 'ATime', 'STime', 'WBTime', 'WarnTime', 'CheckDate'];
  const sourceErrors = new Map([
    ['upstream_business_error', '上游返回业务错误'],
    ['upstream_unreachable', '上游连接失败或超时'],
  ]);
  const reads = new Map();
  const read = (title, action, params = {}) => {
    const spec = typeof action === 'string' ? sourceAction(action) : action;
    const request = { ...params, ...(unitId == null ? {} : { unitId }) };
    const actual = spec.mapParams(request);
    const key = JSON.stringify([spec.action, actual]);
    // 相同来源只查一次，来源列表按发起顺序登记。
    if (!reads.has(key)) reads.set(key, fetchSource(spec, title, request, actual));
    return reads.get(key);
  };

  const result = await query(read, dates);
  const sources = (await Promise.all(reads.values())).map(item => item.source);
  return { data: { ...result, dates, asOf: queriedAt.toISOString(), sources } };

  function sourceAction(action) {
    for (const { methods } of mineSafetyGroups) {
      const spec = methods.find(method => method.action === action && method.mapParams);
      if (spec) return spec;
    }
    throw new Error('矿井安全态势来源动作缺失：' + action);
  }

  async function fetchSource(spec, title, request, upstreamParams) {
    const source = {
      title, action: spec.action, url: spec.url, queriedAt: new Date().toISOString(), sourceTime: null,
    };
    const unavailableSource = (status, reason) => ({ source: { ...source, status, complete: false, reason }, rows: [] });
    try {
      const response = await fetchData(spec.url, upstreamParams);
      if (response.error) {
        const reason = sourceErrors.get(response.error) ?? '当前数据动作执行失败';
        return unavailableSource('failed', reason);
      }
      const result = spec.transform(response.data, request, response.upstreamMeta);
      const total = integer(result?.total);
      const rows = result?.rows;
      if (result?.truncated || total === null || !Array.isArray(rows) || rows.length !== total ||
          !rows.every(isDataRow)) {
        return unavailableSource('incomplete', '来源缺失、分页截断或记录数不一致');
      }
      if (unitId != null && rows.some(row => {
        const rowUnit = integer(row.UnitId ?? row.unitId);
        return rowUnit > 0 && rowUnit !== requestedUnitId;
      })) {
        return unavailableSource('incomplete', '来源存在其他矿井记录');
      }
      return {
        source: { ...source, status: total ? 'ready' : 'empty', complete: true, sourceTime: latestRowTime(rows) },
        rows,
      };
    } catch (error) {
      if (error?.name === 'AbortError') throw error;
      return unavailableSource('failed', '读取上游完整数据失败');
    }
  }

  function latestRowTime(rows) {
    let latest = null;
    for (const row of rows) {
      for (const field of sourceFields) {
        const time = str(row[field])?.replace('T', ' ');
        if (time && /^\d{4}-\d{2}-\d{2}(?: |$)/.test(time) && (!latest || time > latest)) latest = time;
      }
    }
    return latest;
  }
}

function readRealtimeSubsystems(read, title, sLevel) {
  const monitorSubsystems = { 1001: '安全监控', 1020: '综采', 1022: '顶板监测', 1025: '水文监测', 1029: 'DTS测温' };
  return Promise.all(Object.entries(monitorSubsystems).map(([subSysId, name]) => read(
    `${title}（${name}）`, 'situation-point-realtime', { subSysId: Number(subSysId), sLevel },
  )));
}

// ── 综合动作共用的统计与结果辅助 ───────────────────────────────────────

/** @typedef {Record<string, unknown>} Row */
/** @typedef {{rows: Row[], source: {status: string}}} Result */
/** @param {Result} result */
const available = (result) => result.source.status === 'ready' || result.source.status === 'empty';
/** @param {unknown} value */
function integer(value) {
  if (typeof value !== 'number' && (typeof value !== 'string' || !value.trim())) return null;
  const number = Number(value);
  return Number.isSafeInteger(number) ? number : null;
}
/** @param {unknown} value */
function str(value) {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}
/** @param {unknown} value */
function day(value) {
  const prefix = str(value)?.slice(0, 10);
  if (!prefix || !/^\d{4}-\d{2}-\d{2}$/.test(prefix)) return null;
  const date = new Date(prefix + 'T00:00:00Z');
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === prefix ? prefix : null;
}
/** @param {string} date @param {number} offset */
function shiftDay(date, offset) {
  const shifted = new Date(date + 'T00:00:00Z');
  shifted.setUTCDate(shifted.getUTCDate() + offset);
  return shifted.toISOString().slice(0, 10);
}
/** @param {Date} now */
export function period(now) {
  const dateTime = new Date(now.getTime() + 8 * 60 * 60_000).toISOString();
  const today = dateTime.slice(0, 10);
  return { today, start: shiftDay(today, -14) + ' 00:00:00', end: dateTime.slice(0, 19).replace('T', ' '), timezone: 'Asia/Shanghai' };
}
/** @param {Row} row */
const areaLabel = (row) => str(row.addrName ?? row.AddrName ?? row.MineAddressName ?? row.Name) ?? '未提供';
/** @param {unknown} value @param {string[]} names */
function level(value, names, offset = 0) {
  const code = integer(value);
  return code === null ? '未知' : names[code - offset] ?? '未知';
}
/** @param {Result} result @param {(row: Row) => string} classify @param {string[]} labels */
function counts(result, classify, labels) {
  if (!available(result)) return null;
  const totals = Object.fromEntries([...labels, '未知'].map(label => [label, 0]));
  for (const row of result.rows) totals[classify(row)]++;
  return totals;
}

// 已核验的火灾目录口径：类别 23、25 为采空区内因火灾，其余已分类区域为外因火灾。
export function fireCategory(value) {
  const category = integer(value);
  if (category === null) return 'unclassified';
  return category === 23 || category === 25 ? 'internal' : 'external';
}

function withSourceQuality(data, { asOf, sources }) {
  const issues = [];
  for (const source of sources) {
    if (source.reason) issues.push(source.title + '：' + source.reason);
  }
  return {
    ...data,
    asOf,
    sources,
    quality: { unavailable: issues.length, reasons: issues.slice(0, 3) },
    truncated: issues.length > 0,
  };
}

function latestSourceTime(results) {
  return results.reduce((latest, { source }) =>
    source.sourceTime && (!latest || source.sourceTime > latest) ? source.sourceTime : latest, null);
}
