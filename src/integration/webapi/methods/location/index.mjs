// 定位域只汇总独立业务模块；公共测点 points/stats 仍来自 shared/point.mjs，不在此复制。
import { z } from 'zod';
import positioning from './positioning.mjs';
import attendance from './attendance.mjs';
import master from './master.mjs';

const int32Number = z.number().int().min(-2147483648).max(2147483647);
const int32 = z.union([int32Number, z.string().regex(/^-?\d+$/).transform(Number).pipe(int32Number)]);

// call_api 的通用参数入口允许字符串。按接口目录声明的类型解析，业务加工只使用已解析的值。
function normalizeColdParams(params, declarations) {
  const normalized = { ...params };
  for (const { name, type } of declarations) {
    const value = normalized[name];
    if (value === undefined) continue;
    if (type === 'Boolean') {
      if (typeof value === 'boolean') continue;
      const parsed = typeof value === 'string' ? value.toLowerCase() : null;
      if (parsed !== 'true' && parsed !== 'false') {
        return { error: name + '必须是布尔值 true 或 false' };
      }
      normalized[name] = parsed === 'true';
    } else if (type === 'Int32') {
      const parsed = int32.safeParse(value);
      if (!parsed.success) return { error: name + '必须是 Int32 整数' };
      normalized[name] = parsed.data;
    }
  }
  return { params: normalized };
}

const methods = [positioning, attendance, master].flatMap((g) => g.methods);
// 人工复核的历史人数只读接口；只对这个完整URL豁免未知动词，不扩大Orient前缀。
export const LOCATION_REVIEWED_READ_URLS = Object.freeze(['/StaffOrient/His/OrientHisData']);
export const LOCATION_API_URLS = Object.freeze([...new Set(methods.map((m) => m.url))]);
export default { domain: 'location', methods, normalizeColdParams };
