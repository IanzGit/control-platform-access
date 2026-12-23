// ============================================================================
// 煤矿信息域（mine）· 子系统汇总
// ----------------------------------------------------------------------------
// 本文件只做汇总：把 mine/ 目录下各子系统的 methods 拼成一个 { domain, methods } 组，
// 供 methods/index.mjs 挂进 METHOD_LIBRARY。新的煤矿侧子系统（如工作面/煤层台账）请在此目录下
// 另建文件并在此 import + 展开。同域动作名（action）须保持唯一，重名会被 registry 后写入者覆盖。
// ============================================================================
import unitInfo from './unit-info.mjs';
import workingFace from './working-face.mjs';
import sceneInfo from './scene-info.mjs';
import coalSeam from './coal-seam.mjs';

export default {
  domain: 'mine',
  methods: [...unitInfo.methods, ...workingFace.methods, ...sceneInfo.methods, ...coalSeam.methods],
};
