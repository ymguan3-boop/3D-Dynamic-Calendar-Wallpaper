# 建置期工具：把 PrimeTTS v2 Xinran（fp16）的卷積權重量化成 int8（每個輸出通道對稱縮放），運算仍為 fp16。
# 用法：python -I tools/quantize-tts.py <onnx 套件路徑> <fp16 模型> <輸出 int8 模型>
# 測試時使用 onnx 1.23.2、numpy 2.5.5（PyPI 官方 wheel）。輸出 SHA-256 記錄在 tools/fetch-ai-model.cjs。
import sys
sys.path.insert(0, sys.argv[1])
import onnx, numpy as np
from onnx import numpy_helper, helper, TensorProto
src, dst = sys.argv[2], sys.argv[3]
m = onnx.load(src); g = m.graph
inits = {t.name: t for t in g.initializer}
conv_w = {}
for n in g.node:
    if n.op_type in ('Conv', 'ConvTranspose') and len(n.input) > 1 and n.input[1] in inits:
        conv_w.setdefault(n.input[1], set()).add(n.op_type)
new_nodes, done, saved = [], 0, 0
for name, ops in conv_w.items():
    if len(ops) != 1: continue
    t = inits[name]; w = numpy_helper.to_array(t).astype(np.float32)
    if w.size < 4096: continue
    axis = 1 if 'ConvTranspose' in ops else 0
    red = tuple(i for i in range(w.ndim) if i != axis)
    scale = np.max(np.abs(w), axis=red) / 127.0
    scale[scale == 0] = 1e-8
    shape = [1] * w.ndim; shape[axis] = -1
    q = np.clip(np.round(w / scale.reshape(shape)), -127, 127).astype(np.int8)
    g.initializer.remove(t)
    g.initializer.extend([numpy_helper.from_array(q, name + '_q'), numpy_helper.from_array(scale.astype(np.float32), name + '_s'),
                          numpy_helper.from_array(np.zeros(scale.shape, np.int8), name + '_z')])
    new_nodes += [helper.make_node('DequantizeLinear', [name + '_q', name + '_s', name + '_z'], [name + '_f32'], axis=axis, name=name + '_dq'),
                  helper.make_node('Cast', [name + '_f32'], [name], to=TensorProto.FLOAT16, name=name + '_cast')]
    done += 1; saved += w.size
for n in reversed(new_nodes): g.node.insert(0, n)
# 原檔的節點本身未依拓撲排序（官方 checker 對原檔也報同樣錯誤），改以 ONNX Runtime 載入與推論驗證
onnx.save(m, dst)
print('quantized tensors', done, 'params', saved)
