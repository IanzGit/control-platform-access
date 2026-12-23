import {readFile} from 'node:fs/promises';
/** 构建时公开的固定目录元数据；不包含执行器、凭据或数据库连接。 */
export async function loadDataDescription(){return JSON.parse(await readFile(new URL('../dist/manifest.json',import.meta.url),'utf8')).description;}
export {analyzeColumns,cnLabel} from './domain/table-columns.mjs';
