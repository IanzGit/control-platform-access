import {isDeepStrictEqual} from 'node:util';

// 用于带总数、页码和稳定全局行号的表格接口。全量校验后才交给动作生成快照。
export async function readNumberedPages(first, rowNumberField, fetchPage) {
  if (first.error || first.upstreamMeta?.missingSourceTable) return first;
  const incomplete = () => ({error:'incomplete_pages', message:'原查询范围的分页不完整或记录发生变化，无法计算全量指标。请保留原条件重试。'});
  const initial = first.data;
  if (initial?.pageCount == null) {
    if (initial?.total != null && Array.isArray(initial.rows) && Number(initial.total) !== initial.rows.length) return incomplete();
    return first;
  }
  const {total, pageCount, pageSize} = initial;
  if (!Array.isArray(initial.rows) || !Number.isSafeInteger(total) || total < 0 || !Number.isSafeInteger(pageCount) || pageCount < 0) return incomplete();
  if (pageCount <= 1) {
    if (initial.rows.length !== total || (pageCount === 0 && total !== 0) || (total > 0 && (initial.pageIndex ?? 1) !== 1)) return incomplete();
    return first;
  }
  if (!Number.isSafeInteger(pageSize) || pageSize <= 0 || Math.ceil(total / pageSize) !== pageCount) return incomplete();

  const rows = [];
  for (let number = 1; number <= pageCount; number++) {
    const result = number === 1 ? first : await fetchPage(number, pageSize);
    if (result.error) return result;
    const page = result.data;
    if (result.upstreamMeta?.missingSourceTable || page?.total !== total || page.pageCount !== pageCount ||
        page.pageSize !== pageSize || page.pageIndex !== number || !Array.isArray(page.rows)) return incomplete();

    // 有些服务返回当前页，有些服务在末页重发从首行起的全部数据。
    const end = Math.min(number * pageSize, total);
    const start = end - page.rows.length;
    if (start !== 0 && start !== rows.length) return incomplete();
    for (const [offset, row] of page.rows.entries()) {
      const index = start + offset;
      if (Number(row?.[rowNumberField]) !== index + 1) return incomplete();
      if (index < rows.length) {
        if (!isDeepStrictEqual(row, rows[index])) return incomplete();
      } else {
        rows.push(row);
      }
    }
    if (rows.length !== end) return incomplete();
  }
  const {pageIndex: ignoredIndex, pageCount: ignoredCount, pageSize: ignoredSize, ...table} = initial;
  return {...first, data:{...table,rows}, upstreamMeta:{...first.upstreamMeta,sourcePageCount:pageCount}};
}
