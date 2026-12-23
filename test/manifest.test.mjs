import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,writeFile,mkdir,readdir} from 'node:fs/promises';
import {join,dirname} from 'node:path';
import {tmpdir} from 'node:os';
import {createManifestEngine,createToolGate,stripSqlSpecials,MANIFEST_TTL} from '../src/integration/manifest.mjs';

const ENTRY = (over = {}) => ({
  Url: '/Gas/SafeM_Gas/GetNowGas', Action: 'GetNowGas', Name: '当前瓦斯', ActionName: '获取当前瓦斯实时数据',
  GroupNames: '安全管理.瓦斯', ControllerName: '瓦斯', IsOnlyPost: true, ReturnDes: '返回实时瓦斯表',
  Params: [{Name: 'unitId', TypeName: 'Int32', IsAllowNull: true, DefValue: '', Describe: '煤矿ID'}],
  HasPower: true, IsShow: true, DataChange: 0, IsAllowSpChar: true, ...over,
});

// 上游清单接口桩：按调用序列返回，记录请求参数。
function upstreamStub(sequences) {
  const calls = [];
  const impl = async (url, init) => {
    calls.push({url, body: init.body});
    const next = sequences.shift();
    if (next instanceof Error) throw next;
    if (typeof next === 'function') return next();
    return next;
  };
  const fetchImpl = async (url, init) => {
    const res = await impl(url, init);
    if (res?.ok === false) return {ok: false, status: res.status};
    return {ok: true, text: async () => JSON.stringify(res)};
  };
  return {fetchImpl, calls};
}

async function tmpInstance() {
  const dir = await mkdtemp(join(tmpdir(), 'manifest-test-'));
  return {dir, cleanup: async () => { await import('node:fs/promises').then(fs => fs.rm(dir, {recursive: true, force: true})); }};
}

test('按用户缓存 TTL：同用户 5 分钟内不重复请求上游，过期后重新拉取', async () => {
  const {dir, cleanup} = await tmpInstance();
  try {
    let clock = 0;
    const {fetchImpl, calls} = upstreamStub([
      {IsSuccess: true, Data: [ENTRY()]},
      {IsSuccess: true, Data: [ENTRY({Name: '新瓦斯'})]},
      {IsSuccess: true, Data: [ENTRY({Name: '再新瓦斯'})]},
    ]);
    const engine = createManifestEngine({upstreamBase: 'https://up.example', instanceDir: dir, fetchImpl, now: () => clock, logger: {warn() {}}});
    const first = await engine.permissionFor('u1', '/Gas/SafeM_Gas/GetNowGas');
    assert.equal(first.source, 'live');
    assert.equal(first.hasPower, true);
    const again = await engine.permissionFor('u1', '/Gas/SafeM_Gas/GetNowGas');
    assert.equal(again.source, 'memory');
    assert.equal(calls.length, 1, 'TTL 内不得重复请求');
    const other = await engine.permissionFor('u2', '/Gas/SafeM_Gas/GetNowGas');
    assert.equal(other.source, 'live');
    assert.equal(calls.length, 2, '不同用户各自拉取');
    clock += MANIFEST_TTL + 1;
    const expired = await engine.permissionFor('u1', '/Gas/SafeM_Gas/GetNowGas');
    assert.equal(expired.source, 'live');
    assert.equal(expired.name, '再新瓦斯');
    assert.equal(calls.length, 3, 'TTL 过期后重新请求');
    engine.dispose();
  } finally { await cleanup(); }
});

test('清单请求携带 userId 与 isByPower=false（全量 + HasPower 标记）', async () => {
  const {dir, cleanup} = await tmpInstance();
  try {
    const {fetchImpl, calls} = upstreamStub([{IsSuccess: true, Data: []}]);
    const engine = createManifestEngine({upstreamBase: 'https://up.example/', instanceDir: dir, fetchImpl, logger: {warn() {}}});
    await engine.permissionFor('staff-7', '/nope');
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, 'https://up.example/Core/Common/GetRegisterWebApis');
    assert.equal(String(calls[0].body), 'userId=staff-7&isByPower=false');
    engine.dispose();
  } finally { await cleanup(); }
});

test('动态清单文件：剔除 IsShow=false 与 DataChange≠0，投影 camelCase 与 assets 同构', async () => {
  const {dir, cleanup} = await tmpInstance();
  try {
    const {fetchImpl} = upstreamStub([{IsSuccess: true, Data: [
      ENTRY(),
      ENTRY({Url: '/Hidden/Thing', IsShow: false}),
      ENTRY({Url: '/Write/Thing', DataChange: 2}),
      ENTRY({Url: '/Core/Thing', DataChange: 1 | 4 | 8}),
      ENTRY({Url: '/Internal/Thing', IsShow: false, DataChange: 0}),
    ]}]);
    const engine = createManifestEngine({upstreamBase: 'https://up.example', instanceDir: dir, fetchImpl, logger: {warn() {}}});
    await engine.permissionFor('u1', '/Gas/SafeM_Gas/GetNowGas');
    const live = JSON.parse(await readFile(join(dir, 'api-catalog.u1.live.json'), 'utf8'));
    assert.equal(live.length, 1, '只保留 IsShow=true 且 DataChange=0 的接口');
    assert.deepEqual(live[0], {
      url: '/Gas/SafeM_Gas/GetNowGas', name: '当前瓦斯', group: '安全管理.瓦斯', controller: '瓦斯',
      action: 'GetNowGas', post: true, returnDes: '返回实时瓦斯表', actionName: '获取当前瓦斯实时数据',
      params: [{name: 'unitId', type: 'Int32', required: false, def: '', desc: '煤矿ID'}],
    });
    engine.dispose();
  } finally { await cleanup(); }
});

test('api-overrides.yaml：按 Url 匹配只覆盖描述字段（name/groupNames/returnDes/params.describe）', async () => {
  const {dir, cleanup} = await tmpInstance();
  try {
    await writeFile(join(dir, 'api-overrides.yaml'), [
      'overrides:',
      '  - url: /Gas/SafeM_Gas/GetNowGas',
      '    name: 本矿瓦斯口径',
      '    actionName: 本矿自定义说明',
      '    groupNames: 安全管理.瓦斯定制',
      '    returnDes: 本矿返回口径',
      '    params:',
      '      - name: unitId',
      '        describe: 本矿煤矿编码',
    ].join('\n'), 'utf8');
    const {fetchImpl} = upstreamStub([{IsSuccess: true, Data: [ENTRY()]}]);
    const engine = createManifestEngine({upstreamBase: 'https://up.example', instanceDir: dir, fetchImpl, logger: {warn() {}}});
    await engine.permissionFor('u1', '/Gas/SafeM_Gas/GetNowGas');
    const live = JSON.parse(await readFile(join(dir, 'api-catalog.u1.live.json'), 'utf8'));
    assert.equal(live[0].name, '本矿瓦斯口径');
    assert.equal(live[0].actionName, '本矿自定义说明');
    assert.equal(live[0].group, '安全管理.瓦斯定制');
    assert.equal(live[0].returnDes, '本矿返回口径');
    assert.equal(live[0].params[0].desc, '本矿煤矿编码');
    engine.dispose();
  } finally { await cleanup(); }
});

test('上游失败：沿用磁盘上一份清单并告警；全无清单时不拦截只告警', async () => {
  const {dir, cleanup} = await tmpInstance();
  try {
    const warnings = [];
    const logger = {warn: (m) => warnings.push(String(m))};
    let clock = 0;
    const {fetchImpl} = upstreamStub([
      {IsSuccess: true, Data: [ENTRY({HasPower: false})]},
      new Error('network down'),
      new Error('still down'),
    ]);
    const engine = createManifestEngine({upstreamBase: 'https://up.example', instanceDir: dir, fetchImpl, now: () => clock, logger});
    await engine.permissionFor('u1', '/Gas/SafeM_Gas/GetNowGas');
    clock += MANIFEST_TTL + 1;
    const degraded = await engine.permissionFor('u1', '/Gas/SafeM_Gas/GetNowGas');
    assert.equal(degraded.source, 'disk');
    assert.equal(degraded.hasPower, false, '沿用磁盘的 HasPower 标记');
    assert.ok(warnings.some((w) => w.includes('沿用最近一次成功清单')), '失败告警');
    // 第二级兜底：缓存同样要落成该用户的 live，子进程视图必须跟着缓存走
    const cachedLive = JSON.parse(await readFile(join(dir, 'api-catalog.u1.live.json'), 'utf8'));
    assert.equal(cachedLive.length, 1, '缓存分支也要生成 live');
    // 无历史清单的用户：known=false 放行（上游全开放阶段不拦截）
    const none = await engine.permissionFor('u2', '/Gas/SafeM_Gas/GetNowGas');
    assert.equal(none.source, 'none');
    assert.equal(none.known, false);
    assert.equal(none.hasPower, true);
    assert.ok(warnings.some((w) => w.includes('权限预筛暂不生效')), '无清单告警');
    // 第三级兜底：既拉不到也没有缓存 → 故意不写 live，子进程按 ENOENT 回落包内 assets
    await assert.rejects(() => readFile(join(dir, 'api-catalog.u2.live.json'), 'utf8'), (e) => e.code === 'ENOENT');
    engine.dispose();
  } finally { await cleanup(); }
});

test('permissionFor：HasPower=false 与 IsAllowSpChar=false 如实返回', async () => {
  const {dir, cleanup} = await tmpInstance();
  try {
    const {fetchImpl} = upstreamStub([{IsSuccess: true, Data: [ENTRY({HasPower: false, IsAllowSpChar: false})]}]);
    const engine = createManifestEngine({upstreamBase: 'https://up.example', instanceDir: dir, fetchImpl, logger: {warn() {}}});
    const gate = await engine.permissionFor('u1', '/Gas/SafeM_Gas/GetNowGas');
    assert.equal(gate.known, true);
    assert.equal(gate.hasPower, false);
    assert.equal(gate.isAllowSpChar, false);
    const missing = await engine.permissionFor('u1', '/Not/Registered');
    assert.equal(missing.known, false);
    engine.dispose();
  } finally { await cleanup(); }
});

test('stripSqlSpecials：递归剔除引号/分号/反引号/反斜杠，保留日期减号', () => {
  assert.equal(stripSqlSpecials("a'b\"c`d;e\\f"), 'abcdef');
  assert.equal(stripSqlSpecials('2024-01-01'), '2024-01-01');
  assert.equal(stripSqlSpecials('正常中文'), '正常中文');
  assert.deepEqual(stripSqlSpecials({k: "x';y", n: 3, a: ["a'", {b: 'c"d'}]}), {k: 'xy', n: 3, a: ['a', {b: 'cd'}]});
});

test('createToolGate：域工具按 action 定位 url，_resolve 按 toolName，call_api 直接取 url', () => {
  const methods = [
    {domain: ['gas', 'comms'], methods: [{action: 'gas-now', url: '/Gas/Now'}]},
    {domain: '_resolve', methods: [{action: 'mine', toolName: 'resolve_mine_id', url: '/MasterData/Mine'}]},
  ];
  const gate = createToolGate(methods);
  assert.equal(gate.urlFor('gas', {action: 'gas-now', params: {}}), '/Gas/Now');
  assert.equal(gate.urlFor('comms', {action: 'gas-now'}), '/Gas/Now');
  assert.equal(gate.urlFor('gas', {action: 'unknown'}), undefined);
  assert.equal(gate.urlFor('resolve_mine_id', {name: 'x'}), '/MasterData/Mine');
  assert.equal(gate.urlFor('call_api', {url: '/Cold/U'}), '/Cold/U');
  assert.equal(gate.urlFor('search_actions', {query: 'x'}), undefined);
  assert.equal(gate.actionUrl('gas', 'gas-now'), '/Gas/Now');
});

test('磁盘清单缓存按用户隔离，整份存储', async () => {
  const {dir, cleanup} = await tmpInstance();
  try {
    const {fetchImpl} = upstreamStub([{IsSuccess: true, Data: [ENTRY()]}]);
    const engine = createManifestEngine({upstreamBase: 'https://up.example', instanceDir: dir, fetchImpl, logger: {warn() {}}});
    await engine.permissionFor('user-a', '/Gas/SafeM_Gas/GetNowGas');
    const disk = JSON.parse(await readFile(join(dir, 'manifests', 'user-a.json'), 'utf8'));
    assert.equal(disk.entries.length, 1);
    assert.equal(disk.entries[0].url, '/Gas/SafeM_Gas/GetNowGas');
    assert.ok(disk.fetchedAt);
    engine.dispose();
  } finally { await cleanup(); }
});

test('动态清单按用户隔离：各自一份 live，后一个用户不覆盖前一个', async () => {
  const {dir, cleanup} = await tmpInstance();
  try {
    const {fetchImpl} = upstreamStub([
      {IsSuccess: true, Data: [ENTRY({Name: '甲的口径'})]},
      {IsSuccess: true, Data: [ENTRY({Name: '乙的口径'})]},
    ]);
    const engine = createManifestEngine({upstreamBase: 'https://up.example', instanceDir: dir, fetchImpl, logger: {warn() {}}});
    await engine.permissionFor('u1', '/Gas/SafeM_Gas/GetNowGas');
    await engine.permissionFor('u2', '/Gas/SafeM_Gas/GetNowGas');
    const a = JSON.parse(await readFile(join(dir, 'api-catalog.u1.live.json'), 'utf8'));
    const b = JSON.parse(await readFile(join(dir, 'api-catalog.u2.live.json'), 'utf8'));
    assert.equal(a[0].name, '甲的口径');
    assert.equal(b[0].name, '乙的口径');
    assert.equal(engine.liveCatalogFileFor('u1'), join(dir, 'api-catalog.u1.live.json'));
    engine.dispose();
  } finally { await cleanup(); }
});

test('userId 清洗：路径穿越字符被编码，缓存与 live 都落在实例目录内', async () => {
  const {dir, cleanup} = await tmpInstance();
  try {
    const {fetchImpl} = upstreamStub([{IsSuccess: true, Data: [ENTRY()]}]);
    const engine = createManifestEngine({upstreamBase: 'https://up.example', instanceDir: dir, fetchImpl, logger: {warn() {}}});
    const gate = await engine.permissionFor('../../evil', '/Gas/SafeM_Gas/GetNowGas');
    assert.equal(gate.source, 'live');
    assert.equal(dirname(engine.liveCatalogFileFor('../../evil')), dir, 'live 路径不得逃出实例目录');
    assert.equal(dirname(engine.liveCatalogFileFor('a/b')), dir);
    const cached = await readdir(join(dir, 'manifests'));
    assert.equal(cached.length, 1);
    assert.ok(!cached[0].includes('/') && !cached[0].includes('\\'), '缓存文件名不得含路径分隔符');
    const live = await readdir(dir);
    assert.ok(live.some((f) => f.startsWith('api-catalog.') && f.endsWith('.live.json')), 'live 落在实例目录内');
    engine.dispose();
  } finally { await cleanup(); }
});
