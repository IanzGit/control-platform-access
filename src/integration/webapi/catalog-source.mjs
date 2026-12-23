// 包内离线清单（assets/api-catalog.json）的定位。
// 同一份代码有两种运行形态：MCP 子进程直接跑 src（本模块在 src/integration/webapi/ 下），
// host/agent 入口则被打成单文件 bundle（模块位置塌缩成 dist/host.js）。
// 固定上溯层数只在其中一种形态成立，故从当前模块目录逐级向上找插件根（以 sources.yaml 为标志），
// 命中即止；找不到返回 null，由调用方决定报错口径。
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const CATALOG = join('assets', 'api-catalog.json');

export function bundledCatalogFile() {
  let dir = dirname(fileURLToPath(import.meta.url));
  for (let depth = 0; depth < 8; depth += 1) {
    if (existsSync(join(dir, 'sources.yaml')) && existsSync(join(dir, CATALOG))) return join(dir, CATALOG);
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return null;
}
