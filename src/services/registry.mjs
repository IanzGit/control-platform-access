// ============================================================================
// 加工能力注册中心（registry）——MCP 封装的一部分（共享内核 core，零矿山语义）。
// 把"手工加工过的接口"作为【数据】集中管理，通过固定的少量工具暴露，而不是逐动作 registerTool。
// ----------------------------------------------------------------------------
// 引擎本身不认识具体域与方法，全部由调用方注入，因此同一套派发可服务任意 Agent / 任意后端：
//   · domains —— 业务域插槽清单（由具体 Agent 定义，如 data-query 的 12 域），决定暴露哪些域入口；
//   · methods —— 二次处理方法库（[{ domain, methods:[spec] }]，如 core webapi/methods），按域绑进插槽；
//     domain 可为字符串或字符串数组——一份实现绑进多个同名插槽（跨域视图），数组里未声明的域逐个跳过；
//   · fetchData —— 取数管线（WebAPI 用 catalog.fetchData，将来 DB 宽表给另一个实现即可）。
// 换 Agent = 传不同 domains；换后端 = 传不同 fetchData；方法库不变。
//
// 一条方法 spec 的字段：
//   { action, desc, url, params:{ 名:说明 }, mapParams?(in)->upstreamParams, transform?(data,in)->result,
//     returns?, view?, domainDefaults?:{ [domainId]:{ 默认参数 } } }
//   —— 不写 transform 则原样返回 data（一般都要写，做投影/聚合）。
//   —— view：前端可视化组件名（可选）。有值时随派发结果信封注入 { view, ...result }，
//      供 UI 侧 keyed toolview 按名分发渲染组件；registry 自身不认识具体取值，属机制不属内容。
//   —— domainDefaults：跨域共用 spec（数组铭牌挂多个域）时的每域默认过滤参数表，dispatch 时按当前
//      domainId 取该表，与用户传入 params 合并后再喂 mapParams/transform；用户显式传的字段优先覆盖默认。
//      单域 spec 不填即可，行为零变化。冷层 callApi 走 url 索引不经本合并（冷层没有"域"上下文）。
//
// 不变量：暴露给模型的工具数 = 注入的域数 + describe_action + search_actions，恒定，
//   与已绑定的方法数量无关——方法库加到第 500 条，工具面纹丝不动。
// ============================================================================


// 检索分词：中文没有空格，整句会被当成一个 token，而匹配方向是「描述反含 token」，
// 整句必然落空。这里对 4 字以上的中文片段补充 2/3 字子串（无分词器时的通行做法），
// 子串按长度给不同权重，避免与整词命中等价。2—3 字短词不生成子串，行为与原来一致。
const CJK_RE = /[\u3400-\u9fff]/;
const SPLIT_RE = /[\s,，、;；:：。.!！?？/|]+/;
const GRAM_MIN = 2;
const GRAM_MAX = 3;
const GRAM_MIN_LENGTH = 4;  // 片段达到这个长度才拆子串
const GRAM_CAP = 60;        // 单个片段最多产生多少个子串，绑定超长文本的计算量
const SCORE_FLOOR = 1.5;    // 低于此分的候选区分度不足（只命中一个高频虚词），不入榜
const RELATIVE_FLOOR = 0.3; // 相对最高分的下限：低于最高分 30% 的不与它同级上榜
// 通用汉语虚词/疑问词：只用来丢弃噪声子串，不是业务关键词，也不随域变化。
const STOP_GRAMS = new Set([
  '现在', '目前', '当前', '今天', '昨天', '最近', '有没', '没有', '是不', '不是', '多少', '什么',
  '怎么', '哪些', '哪个', '一下', '看看', '帮我', '请问', '是否', '可以', '这个', '那个', '我们',
  '以及', '还有', '就是', '的话', '了吗', '呢吗', '时候', '情况', '怎样', '如何', '为什', '么样',
]);

function queryTokens(raw) {
  const tokens = [];
  let part = -1;
  for (const piece of String(raw ?? '').split(SPLIT_RE).filter(Boolean)) {
    part += 1;
    tokens.push({text: piece, weight: 1, exact: true, part, start: 0, size: piece.length});
    if (piece.length < GRAM_MIN_LENGTH || !CJK_RE.test(piece)) continue;
    // 长 gram 优先：同一片段里更长的子串通常更具体。超长片段（用户整段粘贴）按上限截断，
    // 避免子串数量随长度平方增长。
    let budget = GRAM_CAP;
    for (let size = GRAM_MAX; size >= GRAM_MIN && budget > 0; size--) {
      for (let i = 0; i + size <= piece.length && budget > 0; i++) {
        const gram = piece.slice(i, i + size);
        if (!CJK_RE.test(gram) || STOP_GRAMS.has(gram)) continue;
        tokens.push({text: gram, weight: size === GRAM_MAX ? 0.75 : 0.5, exact: false, part, start: i, size});
        budget -= 1;
      }
    }
  }
  // 同一子串只保留一次：整句里重复出现的词不该重复加分。
  const seen = new Set();
  return tokens.filter((t) => (seen.has(t.text) ? false : (seen.add(t.text), true)));
}

export function createRegistry({ fetchData, domains = [], methods = [] }) {
  const byDomain = new Map(domains.map((d) => [d.id, { ...d, actions: new Map() }]));

  // 把方法库按域绑进各插槽；调用方未声明的域直接跳过（域权威在注入方，如 data-query 的 DOMAINS）。
  // domain 支持数组：同一 spec 对象绑进多个域插槽，实现只写一份（共享函数引用，各自浅拷贝记录）。
  for (const group of methods) {
    const domainIds = Array.isArray(group.domain) ? group.domain : [group.domain];
    for (const domainId of domainIds) {
      const slot = byDomain.get(domainId);
      if (!slot) continue;
      for (const m of group.methods) {
        if (slot.actions.has(m.action)) throw new Error(`业务动作重复：${domainId}/${m.action}；请为独立能力使用唯一动作名`);
        slot.actions.set(m.action, { ...m, domainId });
      }
    }
  }

  const allActions = () =>
    [...byDomain.values()].flatMap((d) => [...d.actions.values()].map((a) => ({ ...a, domain: d.id, domainTitle: d.title })));

  function listActions(domainId) {
    const d = byDomain.get(domainId);
    if (!d) return { error: 'unknown_domain', available: domains.map((x) => x.id) };
    return {
      domain: d.id, title: d.title, count: d.actions.size,
      note: d.actions.size ? undefined : '本域动作尚在接入中，可退回冷层 call_api',
      actions: [...d.actions.values()].map((a) => ({ action: a.action, desc: a.desc, params: Object.keys(a.params || {}) })),
    };
  }

  function describeAction(domainId, action) {
    const d = byDomain.get(domainId);
    const a = d?.actions.get(action);
    if (!a) return { error: 'action_not_found', domain: domainId, action, available: d ? [...d.actions.keys()] : [] };
    return { domain: d.title, action: a.action, desc: a.desc, params: a.params || {}, returns: a.returns || null };
  }

  async function dispatch(domainId, action, params) {
    const d = byDomain.get(domainId);
    if (!d) return { error: 'unknown_domain', available: domains.map((x) => x.id) };
    if (!action || action === '__list__') return listActions(domainId);
    const a = d.actions.get(action);
    if (!a) return { error: 'action_not_found', domain: domainId, action, available: [...d.actions.keys()], hint: 'action 传 "__list__" 列本域动作，或用 search_actions 跨域检索' };
    // 跨域共用 spec：先按当前 domainId 取 domainDefaults，用户显式传入的字段覆盖默认，再喂 mapParams/transform。
    // 无 domainDefaults 或该域未列则完全等价旧行为，单域 spec 零影响。冷层 callApi 不经此路径（无域上下文）。
    const domainDefault = a.domainDefaults ? a.domainDefaults[domainId] : null;
    const effective = domainDefault ? { ...domainDefault, ...(params || {}) } : (params || {});
    const invalid = a.validateParams?.(effective);
    if (invalid) return { error: 'invalid_action_params', message: invalid };
    const upstream = a.mapParams ? a.mapParams(effective) : effective;
    // 已审核的本地方法可完成分页；仍复用同一只读目录与执行授权。
    const r = a.fetch ? await a.fetch(fetchData, upstream) : await fetchData(a.url, upstream, a.action);
    if (r.error) return r;
    const out = a.transform ? await a.transform(r.data, effective, r.upstreamMeta) : r.data;
    // 视图铭牌随结果信封下发：UI 按 view 选组件，模型见到也无害（desc 已告知明细由界面展示）。
    if (a.view && out && typeof out === 'object' && !Array.isArray(out)) return { view: a.view, ...out };
    return out;
  }

  // 跨域检索已绑定方法：OR 语义（任一命中即候选，命中越多排越前）——与冷层目录同一套经验。
  //
  // 分词：中文提问没有空格，整句会被当成一个 token，而打分用的是「描述反含 token」，
  // 整句必然落空——现象是搜「网络中断」命中、搜「采集网络现在有没有中断的节点」0 命中。
  // 因此对 4 字以上的中文片段补充 2/3 字子串参与匹配（中文在没有分词器时的通行做法），
  // 让长句靠内部关键词命中；2—3 字的短词不生成子串，行为与原来完全一致。
  function search(query, top = 15) {
    const tokens = queryTokens(query);
    // 子串普遍性：df 越大越没有区分度（「数据」「系统」几乎人人有），必须按 df 降权，
    // 否则长句里堆十几个常见词，会把真正命中的稀有词（如「网络」df=2）淹没。
    const docs = allActions().map((a) => ({
      action: a,
      desc: a.desc || '',
      lowerAction: a.action.toLowerCase(),
      domainText: a.domainTitle + (a.keywords || []).join(''),
    }));
    const total = docs.length;
    const weightOf = (t) => {
      if (t.exact) return 1;  // 整词命中不进 df 加权，保持原有短词行为
      let df = 0;
      for (const d of docs) if (d.desc.includes(t.text) || d.lowerAction.includes(t.text.toLowerCase()) || d.domainText.includes(t.text)) df += 1;
      return t.weight * Math.log(1 + total / Math.max(1, df)) / Math.log(1 + total);
    };
    const fieldScore = (d, t) =>
      (d.desc.includes(t.text) ? 8 : 0)
      + (d.lowerAction.includes(t.text.toLowerCase()) ? 6 : 0)
      + (d.domainText.includes(t.text) ? 4 : 0);
    const exact = tokens.filter((t) => t.exact), grams = tokens.filter((t) => !t.exact).sort((x, y) => y.size - x.size || x.start - y.start);
    const scored = [];
    for (const d of docs) {
      let s = 0;
      let exactHit = 0;
      for (const t of exact) { const h = fieldScore(d, t); if (h) { s += h; exactHit += 1; } }
      // 整词已经命中就不再补子串：否则「网络中断」既按整词得 8 分、又拆出「网络」「中断」再加分，
      // 分数被系统性放大，等于变相削弱了 query 侧给动作候选的权重。子串只用于补救整句命中不了的长句。
      // 重叠抑制：同一段文字只按最长的一次计分，否则「监控系统」会被
      // 监控/控系/监控系/控系统/系统 五个子串各算一遍，把真正的关键词压下去。
      if (!exactHit) {
        const taken = [];
        for (const t of grams) {
          if (taken.some((u) => u.part === t.part && u.start < t.start + t.size && t.start < u.start + u.size)) continue;
          const hit = fieldScore(d, t);
          if (!hit) continue;
          taken.push(t);
          s += hit * weightOf(t);
        }
      }
      if (s > 0) {
        // 子串命中会累出小数，保留一位便于排查「为什么这条排在前面」。
        s = Math.round(s * 10) / 10;
        // 只命中一个高频虚词（如「数据」）的条目区分度接近零，低于门槛不入候选，
        // 免得长句把 matched 撑成「几乎全部动作」。
        if (s < SCORE_FLOOR) continue;
        scored.push({domain: d.action.domain, domainTitle: d.action.domainTitle, action: d.action.action, desc: d.action.desc, score: s, domainWeight: 1, weightedScore: s});
      }
    }
    // 相对门槛：长句里命中泛词（「节点」「数据」）的动作会堆出一批低分候选，
    // 分数只有最高分的零头，却占满 top。按最高分的比例再筛一次，只保留同量级的候选。
    // 绝对门槛仍生效，避免整批都很低时（最高分本身就低）把候选全删。
    const ceiling = scored.reduce((m, x) => Math.max(m, x.score), 0);
    const cut = Math.max(SCORE_FLOOR, ceiling * RELATIVE_FLOOR);
    const kept = scored.filter((x) => x.score >= cut);
    // 用户域偏好先于第一次截取生效；不按 domain 过滤动作，也不让零分入选。
    kept.sort((x, y) => y.weightedScore - x.weightedScore || y.score - x.score);
    return {
      query, matched: kept.length,
      hits: kept.slice(0, top),
    };
  }

  return { DOMAINS: domains, domainIds: domains.map((d) => d.id), listActions, describeAction, dispatch, search };
}
