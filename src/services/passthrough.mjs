// ============================================================================
// 直传结果通道（passthrough）——MCP 子进程不再落快照、不再瘦身。
// 全量结果由服务层收编：常规大小随 JSON-RPC 直传；超过预算时写入系统临时
// 文件并回传 {overflowFile,bytes}，由 control host 服务读取后立即删除。
// 模型直调路径（不经服务）由宿主侧 agent patch 就地瘦身，防止全量进上下文。
// 快照落盘、预览预算与 dataRef 生成统一由 query 存储服务在收编时完成。
// ============================================================================
import { randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

export function createPassthroughChannel({ maxBytes = 8 * 1024 * 1024 } = {}) {
  return {
    project(value, source) {
      if (!value || typeof value !== 'object' || Array.isArray(value) || (!value.view && !source)) return value;
      const full = { ...value, source };
      const wire = JSON.stringify(full);
      if (wire.length <= maxBytes) return full;
      const file = join(tmpdir(), `coal-query-${randomUUID()}.json`);
      writeFileSync(file, wire, { mode: 0o600 });
      return { overflowFile: file, bytes: wire.length };
    },
  };
}
