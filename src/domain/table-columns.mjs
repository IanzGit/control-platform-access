// ============================================================================
// 通用数据表·列分析（共享内核 core，零矿山业务语义）——
// 给 answer table 兜底组件用：程序按示例行确定性算每列重要度，并用通用词典给中文列名。
// 这里只放通用数据库/界面词汇；业务专有列名（如某域特有字段）由模型经 columns 补充，
// 本模块不猜业务含义，也不请求上游。重要度是启发式，不保证语义正确。
// ============================================================================

// 通用词元 → 中文（仅通用词，命中不了保留英文原名；矿山/业务专有词不在此，交模型补充）。
const TOKEN_CN = {
  id: '编号', ids: '编号', no: '编号', seq: '序号', index: '序号', sort: '排序', order: '顺序',
  num: '数量', number: '数量', count: '数量', qty: '数量', quantity: '数量', total: '总数', sum: '合计',
  name: '名称', title: '标题', code: '编码', key: '键', value: '值',
  type: '类型', kind: '种类', category: '类别', class: '种类', status: '状态', state: '状态',
  level: '等级', grade: '等级', rank: '排名',
  date: '日期', time: '时间', datetime: '时间', day: '日', month: '月', year: '年', week: '周',
  begin: '开始', start: '开始', end: '结束', finish: '完成', from: '起', to: '止', deadline: '期限', limit: '限额', period: '周期',
  unit: '单位', dept: '部门', depart: '部门', department: '部门', org: '组织', company: '公司', group: '分组', team: '班组',
  staff: '人员', person: '人员', employee: '员工', user: '用户',
  addr: '地址', address: '地址', area: '区域', location: '位置', place: '地点', position: '位置', site: '场所',
  source: '来源', origin: '来源', channel: '渠道', way: '方式', method: '方法', mode: '方式',
  desc: '描述', description: '描述', text: '文本', content: '内容', remark: '备注', note: '备注', memo: '备注', reason: '原因', cause: '原因',
  is: '是否', has: '是否', can: '能否', flag: '标记', mark: '标记', enable: '启用',
  check: '检查', reform: '整改', overdue: '逾期', over: '超', due: '到期', submit: '提交', audit: '审核', approve: '批准',
  create: '创建', created: '创建', update: '更新', updated: '更新', modify: '修改', send: '发送', plan: '计划', result: '结果',
  url: '链接', link: '链接', img: '图片', image: '图片', photo: '照片', picture: '图片', file: '文件', path: '路径',
  size: '大小', length: '长度', width: '宽度', height: '高度', weight: '重量',
  price: '价格', money: '金额', amount: '金额', cost: '成本', fee: '费用', rate: '比率', ratio: '比率',
  percent: '百分比', percentage: '百分比', score: '评分', version: '版本', parent: '上级', child: '子级',
};

// 能提升"值得看"的通用展示词（命中即认为列名带业务展示语义）。
const MEANINGFUL = new Set([
  'name', 'title', 'type', 'kind', 'category', 'status', 'state', 'level', 'grade', 'date', 'time', 'datetime',
  'desc', 'description', 'remark', 'note', 'reason', 'result', 'source', 'address', 'addr', 'area', 'location',
  'unit', 'staff', 'person', 'dept', 'department', 'deadline', 'amount', 'count', 'number', 'quantity', 'total',
  'score', 'begin', 'start', 'end', 'finish', 'check', 'reform', 'overdue', 'submit', 'audit', 'approve', 'plan', 'version',
]);

const splitTokens = (field) =>
  String(field).replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/[_\-.]+/g, ' ').split(/\s+/).filter(Boolean);

/** 通用词典给中文列名：整名命中优先，否则逐词元翻译；全部命中不了则保留英文原名。 */
export function cnLabel(field) {
  const whole = TOKEN_CN[String(field).toLowerCase()];
  if (whole) return whole;
  const tokens = splitTokens(field);
  if (!tokens.length) return String(field);
  let hit = false;
  const out = tokens.map((t) => {
    const c = TOKEN_CN[t.toLowerCase()];
    if (c) { hit = true; return c; }
    return t;
  }).join('');
  return hit ? out : String(field);
}

const pct = (x) => `${Math.round(x * 100)}%`;
const isDateLike = (s) => /^\d{4}[-/]\d{1,2}[-/]\d{1,2}([T ]\d{1,2}:\d{2})?/.test(s) || /^\d{4}-\d{2}-\d{2}T/.test(s);

/**
 * 按示例行分析列：返回按重要度降序的 [{ field, label, importance, reason }]。
 * importance: 'high' | 'normal' | 'low'（low 默认折叠，前端"显示全部"才展开）。
 * 纯函数、确定性、可单测；不访问上游、不判业务语义。
 */
export function analyzeColumns(rows, { sampleCap = 200 } = {}) {
  const arr = Array.isArray(rows) ? rows : [];
  const sample = arr.slice(0, sampleCap);
  if (!sample.length) return [];

  const fields = [];
  const seen = new Set();
  for (const r of sample) {
    if (!r || typeof r !== 'object') continue;
    for (const k of Object.keys(r)) if (!seen.has(k)) { seen.add(k); fields.push(k); }
  }

  const n = sample.length;
  const cols = fields.map((field) => {
    let filled = 0, lenSum = 0, lenMax = 0, blobCount = 0, boolish = true, dateish = true, numish = true;
    const distinct = new Set();
    for (const r of sample) {
      const v = r ? r[field] : undefined;
      if (v === undefined || v === null || v === '') continue;
      filled++;
      const s = typeof v === 'object' ? JSON.stringify(v) : String(v);
      distinct.add(s);
      lenSum += s.length;
      if (s.length > lenMax) lenMax = s.length;
      if (s.length > 120 || /^[{[]/.test(s) || /^[A-Za-z0-9+/=]{120,}$/.test(s)) blobCount++;
      if (!(v === 0 || v === 1 || v === true || v === false || v === '0' || v === '1')) boolish = false;
      if (!isDateLike(s)) dateish = false;
      if (!(typeof v === 'number' || /^-?\d+(\.\d+)?$/.test(s))) numish = false;
    }

    const fillRate = filled / n;
    const distinctCount = distinct.size;
    const distinctRatio = filled ? distinctCount / filled : 0;
    const avgLen = filled ? lenSum / filled : 0;
    const lower = String(field).toLowerCase();
    const tokens = splitTokens(field);
    const meaningful = tokens.some((t) => MEANINGFUL.has(t.toLowerCase()));
    const technical = /(id|guid|uuid)$/.test(lower) || /(^|_)(guid|uuid)/.test(lower);
    const allEmpty = filled === 0;
    const isConstant = filled > 0 && distinctCount <= 1;
    const isBlob = blobCount > 0 && (avgLen > 120 || lenMax > 200);

    let score = 0;
    const flags = [];
    if (allEmpty) { score -= 100; flags.push('整列为空'); }
    if (isConstant && !allEmpty) { score -= 25; flags.push('取值单一'); }
    if (isBlob) { score -= 30; flags.push('含超长/结构化文本'); }
    score += Math.round(fillRate * 30);
    if (!allEmpty) {
      if (distinctRatio >= 0.98 && filled >= 3) { score += 4; flags.push('近乎逐行唯一'); }
      else if (distinctRatio >= 0.05) { score += 12; flags.push(`去重 ${distinctCount} 值`); }
      else { score += 6; flags.push(`取值集中（${distinctCount} 值）`); }
    }
    if (technical) { score -= 18; flags.push('疑似内部编号/外键'); }
    else if (meaningful) score += 15;
    if (dateish && filled > 0 && !numish) { score += 8; flags.push('日期/时间'); }
    else if (boolish && filled > 0 && distinctCount <= 2) { score += 6; flags.push('是否/状态类'); }
    if (avgLen > 60 && !isBlob) score -= 6;

    const importance = allEmpty || isConstant || isBlob ? 'low' : score >= 45 ? 'high' : score >= 22 ? 'normal' : 'low';
    const reason = [`填充率 ${pct(fillRate)}`, ...flags].join('，');
    return { field, label: cnLabel(field), importance, score, reason };
  });

  cols.sort((a, b) => b.score - a.score || (a.field < b.field ? -1 : a.field > b.field ? 1 : 0));
  return cols.map(({ field, label, importance, reason }) => ({ field, label, importance, reason }));
}
