import { httpError } from '../http/errors.js';
import type { ApiWorkflow, ParsedLora } from './profileStore.js';

function link(value: unknown): value is [string, number] {
  return Array.isArray(value) && value.length === 2 && typeof value[0] === 'string' && typeof value[1] === 'number';
}

// A second pass consumes latents or conditioning derived from the first pass.
export function baseSampler(graph: ApiWorkflow): string | undefined {
  const samplers = Object.keys(graph).filter(id =>
    ['KSampler', 'KSamplerAdvanced'].includes(graph[id].class_type) && link(graph[id].inputs.model));
  const roots = samplers.filter(id => {
    const pending = Object.values(graph[id].inputs).filter(link).map(edge => edge[0]);
    const visited = new Set<string>();
    while (pending.length) {
      const key = pending.pop()!;
      if (samplers.includes(key)) return false;
      if (visited.has(key)) continue;
      visited.add(key);
      for (const input of Object.values(graph[key]?.inputs ?? {})) if (link(input)) pending.push(input[0]);
    }
    return true;
  });
  return roots.length === 1 ? roots[0] : undefined;
}

export function readLoraList(raw: unknown, originals: ParsedLora[]): ParsedLora[] {
  if (!Array.isArray(raw)) throw httpError('INVALID_REQUEST', 'LoRA 列表格式错误。');
  const ids = new Set<string>();
  return raw.map(item => {
    const original = originals.find(l => String(l.nodeId) === String(item?.nodeId));
    const added = Number.isSafeInteger(item?.nodeId) && item.nodeId < 0;
    if (!item || (!original && !added) || (original && item.loraName !== original.loraName) ||
        typeof item.loraName !== 'string' || !item.loraName.trim() || ids.has(String(item.nodeId)) ||
        typeof item.enabled !== 'boolean' || !Number.isFinite(item.strength) || Math.abs(item.strength) > 100) {
      throw httpError('INVALID_REQUEST', 'LoRA 名称、编号或强度无效。');
    }
    ids.add(String(item.nodeId));
    return { nodeId: original?.nodeId ?? item.nodeId, loraName: item.loraName, strength: item.strength, enabled: item.enabled };
  });
}

export function editLoraGraph(graph: ApiWorkflow, originals: ParsedLora[], list: ParsedLora[]): void {
  for (const original of originals) {
    if (list.some(l => String(l.nodeId) === String(original.nodeId))) continue;
    const id = String(original.nodeId);
    const inputs = graph[id].inputs;
    for (const node of Object.values(graph)) {
      for (const [name, edge] of Object.entries(node.inputs)) {
        if (link(edge) && edge[0] === id) node.inputs[name] = edge[1] === 0 ? inputs.model : inputs.clip;
      }
    }
    delete graph[id];
  }
  const added = list.filter(l => typeof l.nodeId === 'number' && l.nodeId < 0);
  if (!added.length) return;
  const sampler = baseSampler(graph);
  if (!sampler) throw httpError('WORKFLOW_INVALID', '无法确定唯一的基础采样阶段。');
  for (const lora of added) {
    const id = String(lora.nodeId);
    if (graph[id]) throw httpError('WORKFLOW_INVALID', '新增 LoRA 编号与工作流节点冲突。');
    graph[id] = { class_type: 'LoraLoaderModelOnly', inputs: {
      model: graph[sampler].inputs.model, lora_name: lora.loraName, strength_model: lora.enabled ? lora.strength : 0
    } };
    graph[sampler].inputs.model = [id, 0];
  }
}
