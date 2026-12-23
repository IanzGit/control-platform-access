// 跨域动作检索的召回回归：长句必须能召回，短词行为保持不变。
// 背景：检索打分是「方法描述反含 token」，而中文提问没有空格，整句会成为一个 token，
// 导致「网络中断」命中、同一句的自然问法 0 命中的怪象。这里锁住修复后的行为。
import test from 'node:test';
import assert from 'node:assert/strict';
import {createRegistry} from '../src/services/registry.mjs';
import {dataDescription} from '../src/services/data.mjs';
import {METHOD_LIBRARY} from '../src/integration/webapi/methods/index.mjs';
import {fileURLToPath} from 'node:url';
process.env.QUERY_DOMAINS_FILE = fileURLToPath(new URL('../../query/answers/domains.yaml', import.meta.url));

const {domains} = dataDescription();
const registry = createRegistry({fetchData: async () => ({data: []}), domains, methods: METHOD_LIBRARY});
const rankOf = (query, domain, action) => registry.search(query, 12).hits.findIndex((h) => h.domain === domain && h.action === action);

test('长句提问也能召回目标动作（不再要求用户自己先分词）', () => {
  // 自然整句：修复前 matched=0，一个候选都没有。
  for (const query of ['采集网络现在有没有中断的节点', '采集服务连不上怎么办']) {
    const result = registry.search(query, 12);
    assert.ok(result.matched > 0, `「${query}」应至少召回到候选，实际 matched=${result.matched}`);
    const rank = rankOf(query, 'dataops', 'network-status');
    assert.ok(rank >= 0, `「${query}」应召回到 dataops/network-status，实际未进前 12（matched=${result.matched}）`);
  }
});

test('短关键词行为与原来一致：命中且排第一', () => {
  for (const query of ['网络中断', '端口中断']) {
    const hits = registry.search(query, 12).hits;
    assert.equal(hits[0].domain, 'dataops', `「${query}」首位应是 dataops 域`);
    assert.equal(hits[0].action, 'network-status');
  }
});

test('预警常用问法按取数意图命中对应动作', () => {
  const cases = [
    ['查询当前的灾害预警区域有哪些', 'list-realtime-warning-areas'],
    ['全矿哪些区域当前正在预警', 'list-realtime-warning-areas'],
    ['查询实时预警', 'list-realtime-warning-areas'],
    ['查询区域预警模型的定义', 'list-warning-area-model'],
    ['查询定义的区域预警模型有哪些', 'list-warning-area-model'],
    ['某区域预警等级怎么判定，要采取什么措施', 'get-warning-area-model-rule'],
    ['按预警地点 ID 查预警评分', 'get-warning-location-realtime-detail'],
    ['过去一周有哪些历史预警记录', 'list-warning-history-records'],
    ['某区域各个预警等级有多少条历史记录', 'list-warning-history-level-counts'],
    ['最近一周预警等级怎么变化的', 'derive-warning-level-timeline'],
  ];
  for (const [query, action] of cases) {
    assert.equal(rankOf(query, 'disaster', action), 0, query);
  }
});

test('整词命中不再拆子串加分：分数与原公式一致', () => {
  // 「网络中断」恰好是 desc 的子串，整词命中得 8 分。若再拆出「网络」「中断」叠加，
  // 分数会被放大到 14 左右，等于变相削弱 query 侧给动作候选的类别权重（0.8）。
  const hit = registry.search('网络中断', 12).hits.find((h) => h.domain === 'dataops' && h.action === 'network-status');
  assert.ok(hit, '「网络中断」应召回 network-status');
  assert.equal(hit.score, 8, `整词命中分数应为 8，实际 ${hit.score}（疑似子串重复加分）`);
  // 两个字的关键词只有一个 token，行为必须与旧实现完全一致：
  // 「隐患」同时命中 hazard 域关键词，故 8（desc）+ 4（域文本）= 12。
  const hazard = registry.search('隐患', 12).hits[0];
  assert.equal(hazard.domain, 'hazard');
  assert.equal(hazard.score, 12);
});

test('长句不把候选撑成全部动作：低区分度条目被门槛挡掉', () => {
  const total = registry.search('网络中断', 1000).matched;
  const long = registry.search('哪些子系统的数据没传上来', 1000).matched;
  // 「数据」「系统」这类词几乎人人有，若不过滤会把 300+ 动作全部算作候选。
  assert.ok(long < METHOD_LIBRARY.reduce((n, g) => n + g.methods.length, 0) * 0.6,
    `长句候选数 ${long} 过高，说明高频词仍在放大噪声`);
  assert.ok(total > 0);
});

test('重叠子串只计一次：长词不会因拆成多个子串反复加分', () => {
  // 「监控系统」若按 监控/控系/监控系/控系统/系统 五次计分，会压过更具体的词。
  const hits = registry.search('皮带运输监控系统网络断了吗', 12).hits;
  const network = hits.find((h) => h.domain === 'dataops' && h.action === 'network-status');
  assert.ok(network, '含具体词「网络」的提问应召回 network-status');
  // 分数不应超过单次最强命中（8 分）加上一个其他词的量级，避免重叠放大。
  assert.ok(network.weightedScore < 20, `network-status 得分 ${network.weightedScore} 异常偏高，疑似重叠子串重复计分`);
});
const locationQueries = [
  ['当前井下总共有多少人', 'list-underground-staff'],
  ['当前井下有哪些人员', 'list-underground-staff'],
  ['张三现在在什么位置', 'list-underground-staff'],
  ['I040206 工作面现在有哪些人员', 'list-realtime-area-staff'],
  ['某基站附近有哪些人员', 'list-staff-near-point'],
  ['各工作面的实时人数是多少', 'list-realtime-area-staff-counts'],
  ['各定位基站当前人数分布', 'list-realtime-point-staff-counts'],
  ['哪个部门当前井下人数最多', 'list-realtime-department-staff-counts'],
  ['各职务当前井下人数', 'list-realtime-duty-staff-counts'],
  ['当前井下各工种人员分布情况', 'list-realtime-job-staff-counts'],
  ['入井时长各区间分别有多少人', 'list-realtime-underground-duration-counts'],
  ['矿井有哪些定位区域', 'list-location-area-definitions'],
  ['某定位区域的核定人数是多少', 'list-location-area-definitions'],
  ['某定位区域关联哪些定位基站', 'list-location-area-point-mappings'],
  ['某区域最近24小时人数变化', 'list-area-staff-count-history'],
  ['张三昨天的活动轨迹', 'list-staff-history-track'],
  ['当前有哪些超员区域', 'list-overcapacity-areas'],
  ['超员区域关联了哪些人员', 'list-overcapacity-area-staff'],
  ['昨天有哪些人员入井超时异常记录', 'list-staff-exception-records'],
  ['查询某员工昨天的考勤明细', 'list-attendance-records'],
  ['查询月考勤明细及工时汇总', 'get-monthly-attendance-detail'],
  ['查询昨天各部门的日考勤统计', 'list-daily-attendance-stats'],
  ['查询本月各部门月考勤统计', 'list-monthly-attendance-stats'],
  ['本月累计出勤多少人次', 'get-attendance-visit-count'],
  ['最近一周每天出勤多少人', 'list-daily-attendance-counts'],
  ['本月出勤时长排行榜', 'list-attendance-duration-ranking'],
  ['最近一周每天平均在井时长', 'list-daily-attendance-duration-stats'],
  ['全矿员工台账总人数', 'list-mine-staff-ledger-stats'],
  ['各部门登记员工人数', 'list-department-staff-ledger-counts'],
  ['各工种登记员工人数', 'list-job-staff-ledger-counts'],
  ['查询职务字典和职务等级', 'list-staff-duty-dictionary'],
  ['查询矿井部门定义及层级', 'list-staff-department-definitions'],
  ['查询员工职务类型定义', 'list-staff-duty-type-definitions'],
];

test('人员定位自然语言问法按业务意图首位命中', () => {
  for (const [query, action] of locationQueries) {
    const hit = registry.search(query, 12).hits[0];
    assert.equal(hit?.domain + '/' + hit?.action, 'location/' + action, query);
  }
});

test('定位口语化、同义及跨域相近问法仍按实际查询意图命中', () => {
  const cases = [
    ['井下还有多少人没出来', 'location', 'list-underground-staff'],
    ['目前井下人员名单给我看一下', 'location', 'list-underground-staff'],
    ['工作面A里都有哪些人员', 'location', 'list-realtime-area-staff'],
    ['查一下定位基站附近的人', 'location', 'list-staff-near-point'],
    ['定位基站的报警计数', 'location', 'list-realtime-point-staff-counts'],
    ['当前各个部门的井下人数', 'location', 'list-realtime-department-staff-counts'],
    ['各职务下井人员分布', 'location', 'list-realtime-duty-staff-counts'],
    ['定位区域的配置阈值', 'location', 'list-location-area-definitions'],
    ['查定位区域和基站的配置关联', 'location', 'list-location-area-point-mappings'],
    ['昨天人员去了哪些地方，有历史活动轨迹吗', 'location', 'list-staff-history-track'],
    ['现在哪些地点超员了', 'location', 'list-overcapacity-areas'],
    ['有没有人员入井超时报警', 'location', 'list-staff-exception-records'],
    ['帮我看看员工上周的考勤记录', 'location', 'list-attendance-records'],
    ['上个月各部门的月考勤汇总', 'location', 'list-monthly-attendance-stats'],
    ['这个月累计出勤人次是多少', 'location', 'get-attendance-visit-count'],
    ['每天在井平均出勤时长', 'location', 'list-daily-attendance-duration-stats'],
    ['矿里登记员工总人数', 'location', 'list-mine-staff-ledger-stats'],
    ['各工种台账人数', 'location', 'list-job-staff-ledger-counts'],
    ['查询当前灾害预警区域有哪些', 'disaster', 'list-realtime-warning-areas'],
    ['工作面甲烷浓度历史曲线', 'gas', 'mine-monitoring-summary'],
  ];
  for (const [query, domain, action] of cases) assert.equal(rankOf(query, domain, action), 0, query);
});
