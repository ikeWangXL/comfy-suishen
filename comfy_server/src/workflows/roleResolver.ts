import type {
  ApiWorkflow,
  InspectionIssue,
  ParameterRole,
  ParsedParameter
} from './profileStore.js';

/** 普通模式角色按“参数在图中的功能锚点”判定（接线为准，名称只做消歧与回退），修复按名称误判角色的问题。 */

export interface RoleAnchors {
  /** 基础采样器：latent_image 链接来源节点同时带 width/height 输入的采样节点。 */
  baseSamplerIds: string[];
  /** 基础画布来源：基础采样器 latent 来源节点的 width/height 链接来源节点集合。 */
  resolutionNodeIds: Set<string>;
  /** 基础采样器 positive 输入的链接来源节点集合。 */
  positiveSourceIds: Set<string>;
  /** 基础画布来源节点上 MP 类输入的链接来源节点集合。 */
  megapixelsAnchorIds: Set<string>;
}

type ConsumerIndex = Map<string, Array<{ consumerId: string; inputName: string }>>;

const MP_INPUT_PATTERN = /^(megapixels?|mp|target_?mp|target_?megapixels?)$/i;
const BASE_CANVAS_INPUTS = ['width', 'height'] as const;

/** 判为链接的口径与 schemaParser.reachableNodeIds 一致：[sourceId, slot] 且 sourceId 在工作流内。 */
function linkSourceId(value: unknown): string | null {
  return Array.isArray(value) && typeof value[0] === 'string' ? value[0] : null;
}

function isLinkedInWorkflow(workflow: ApiWorkflow, value: unknown): string | null {
  const sourceId = linkSourceId(value);
  return sourceId !== null && sourceId in workflow ? sourceId : null;
}

/** sourceId → 消费者列表；BFS 前向可达与锚点定位共用。 */
function buildConsumerIndex(workflow: ApiWorkflow): ConsumerIndex {
  const index: ConsumerIndex = new Map();
  for (const [consumerId, node] of Object.entries(workflow)) {
    for (const [inputName, value] of Object.entries(node.inputs)) {
      const sourceId = linkSourceId(value);
      if (sourceId === null || !(sourceId in workflow)) continue;
      const consumers = index.get(sourceId);
      if (consumers) consumers.push({ consumerId, inputName });
      else index.set(sourceId, [{ consumerId, inputName }]);
    }
  }
  return index;
}

/** 从起点沿消费者边前向 BFS（visited 防环）；起点自身包含在结果内。 */
function forwardReachable(consumerIndex: ConsumerIndex, startIds: string[]): Set<string> {
  const visited = new Set<string>();
  const stack = [...startIds];
  while (stack.length > 0) {
    const nodeId = stack.pop() as string;
    if (visited.has(nodeId)) continue;
    visited.add(nodeId);
    for (const consumer of consumerIndex.get(nodeId) ?? []) {
      if (!visited.has(consumer.consumerId)) stack.push(consumer.consumerId);
    }
  }
  return visited;
}

/** 锚点分析（调试/测试可单独调用）：不依赖节点 ID、类名白名单或语言关键词。 */
export function analyzeRoleAnchors(workflow: ApiWorkflow): RoleAnchors {
  const anchors: RoleAnchors = {
    baseSamplerIds: [],
    resolutionNodeIds: new Set(),
    positiveSourceIds: new Set(),
    megapixelsAnchorIds: new Set()
  };
  for (const [nodeId, node] of Object.entries(workflow)) {
    const latentSourceId = isLinkedInWorkflow(workflow, node.inputs.latent_image);
    // 第二段采样/高清修复的 latent 来自 VAE 编码或放大链，这些节点没有 width/height 输入，被存在性条件自然排除。
    if (latentSourceId === null) continue;
    const latentSource = workflow[latentSourceId];
    if (!BASE_CANVAS_INPUTS.every((name) => name in latentSource.inputs)) continue;
    anchors.baseSamplerIds.push(nodeId);
    for (const name of BASE_CANVAS_INPUTS) {
      const sourceId = isLinkedInWorkflow(workflow, latentSource.inputs[name]);
      if (sourceId !== null) anchors.resolutionNodeIds.add(sourceId);
    }
    const positiveSourceId = isLinkedInWorkflow(workflow, node.inputs.positive);
    if (positiveSourceId !== null) anchors.positiveSourceIds.add(positiveSourceId);
  }
  for (const resolutionId of anchors.resolutionNodeIds) {
    const node = workflow[resolutionId];
    if (!node) continue;
    for (const [inputName, value] of Object.entries(node.inputs)) {
      if (!MP_INPUT_PATTERN.test(inputName)) continue;
      const sourceId = isLinkedInWorkflow(workflow, value);
      if (sourceId !== null) anchors.megapixelsAnchorIds.add(sourceId);
    }
  }
  return anchors;
}

/** 与 schemaParser.detectRole 的 isAiNamed 同口径（避免互相 import 形成循环依赖）。 */
function isAiExpansionNamed(name: string): boolean {
  const lower = name.toLowerCase();
  return lower.includes('ai扩写') || name.includes('AI扩写') || lower.includes('ai 扩写');
}

function isPreferredPromptName(name: string): boolean {
  const mentionsPrompt = name.includes('提示词') || /prompt/i.test(name);
  const mentionsNegative = name.includes('反向') || name.includes('负向') || /negative/i.test(name);
  return mentionsPrompt && !mentionsNegative;
}

function describeParams(params: ReadonlyArray<ParsedParameter>): string {
  return params.map((param) => `节点 ${param.nodeId}（${param.name}）`).join('、');
}

/**
 * 就地修正 parameters 的 role（provisional 名称规则已由 schemaParser 写入）：
 * 找得到锚点时以功能判定为准（0 命中不可用、多命中待确认，均不按名字兜底）；
 * 找不到锚点时保留名称规则并追加 warning。返回锚点供调试。
 */
export function resolveParameterRoles(
  workflow: ApiWorkflow,
  parameters: ParsedParameter[],
  issues: InspectionIssue[]
): RoleAnchors {
  const anchors = analyzeRoleAnchors(workflow);
  const consumerIndex = buildConsumerIndex(workflow);
  const reachCache = new Map<string, Set<string>>();

  const forwardReach = (startId: string): Set<string> => {
    const cached = reachCache.get(startId);
    if (cached) return cached;
    const visited = forwardReachable(consumerIndex, [startId]);
    reachCache.set(startId, visited);
    return visited;
  };

  const reachesAnyAnchor = (param: ParsedParameter, anchorIds: ReadonlySet<string>): boolean => {
    if (anchorIds.size === 0) return false;
    if (anchorIds.has(String(param.nodeId))) return true;
    const visited = forwardReach(String(param.nodeId));
    for (const anchorId of anchorIds) {
      if (visited.has(anchorId)) return true;
    }
    return false;
  };

  /** 功能判定唯一命中 → 赋角色；候选中未命中的 provisional 角色一律清除。 */
  const applyFunctionalRole = (
    role: ParameterRole,
    assigned: ParsedParameter | null,
    candidates: ReadonlyArray<ParsedParameter>
  ): void => {
    for (const param of candidates) {
      if (param.role === role && param !== assigned) param.role = null;
    }
    if (assigned !== null) assigned.role = role;
  };

  const warnFallbackByName = (role: ParameterRole, label: string): void => {
    if (parameters.some((param) => param.role === role)) {
      issues.push({ nodeId: null, severity: 'warning', message: `未能从接线确认角色 ${label}（${role}），按名称识别` });
    }
  };

  // --- megapixels（float）：供值基础画布来源节点的 MP 类输入（本身是来源，或前向可达该来源） ---
  const floatParams = parameters.filter((param) => param.type === 'float');
  if (anchors.resolutionNodeIds.size > 0) {
    const qualified = floatParams.filter((param) =>
      (anchors.resolutionNodeIds.has(String(param.nodeId)) && MP_INPUT_PATTERN.test(param.inputName)) ||
      reachesAnyAnchor(param, anchors.megapixelsAnchorIds)
    );
    const assigned = qualified.length === 1 ? qualified[0] : null;
    applyFunctionalRole('megapixels', assigned, floatParams);
    if (qualified.length > 1) {
      issues.push({
        nodeId: null,
        severity: 'warning',
        message: `多个 float 参数（${describeParams(qualified)}）都直接或间接供值基础分辨率的像素输入，无法唯一确认 megapixels 角色，已全部按专业模式处理`
      });
    }
  } else {
    warnFallbackByName('megapixels', '像素/分辨率');
  }

  // --- aspectRatio（enum）：参数节点位于基础画布来源节点集合内，或前向可达该集合 ---
  const enumParams = parameters.filter((param) => param.type === 'enum');
  if (anchors.resolutionNodeIds.size > 0) {
    const qualified = enumParams.filter((param) => reachesAnyAnchor(param, anchors.resolutionNodeIds));
    const assigned = qualified.length === 1 ? qualified[0] : null;
    applyFunctionalRole('aspectRatio', assigned, enumParams);
    if (enumParams.length > 0 && qualified.length === 0) {
      issues.push({
        nodeId: null,
        severity: 'warning',
        message: `没有任何枚举参数（${describeParams(enumParams)}）位于基础画布来源节点或其上游，aspectRatio 角色不启用`
      });
    } else if (qualified.length > 1) {
      issues.push({
        nodeId: null,
        severity: 'warning',
        message: `多个枚举参数（${describeParams(qualified)}）都位于基础画布来源节点或其上游，无法唯一确认 aspectRatio 角色，已全部按专业模式处理`
      });
    }
  } else {
    warnFallbackByName('aspectRatio', '比例');
  }

  // --- prompt（string，排除 AI 扩写命名）：前向可达基础采样器的 positive 来源 ---
  const stringParams = parameters.filter((param) => param.type === 'string' && !isAiExpansionNamed(param.name));
  if (anchors.positiveSourceIds.size > 0) {
    const qualified = stringParams.filter((param) => reachesAnyAnchor(param, anchors.positiveSourceIds));
    let assigned: ParsedParameter | null = qualified.length === 1 ? qualified[0] : null;
    if (qualified.length > 1) {
      const preferred = qualified.filter((param) => isPreferredPromptName(param.name));
      if (preferred.length === 1) assigned = preferred[0];
    }
    applyFunctionalRole('prompt', assigned, stringParams);
    if (qualified.length === 0) {
      issues.push({
        nodeId: null,
        severity: 'warning',
        message: `没有任何 string 参数（${describeParams(stringParams)}）汇入基础采样器的正向条件链路，prompt 角色不启用`
      });
    } else if (assigned === null) {
      issues.push({
        nodeId: null,
        severity: 'warning',
        message: `多个 string 参数（${describeParams(qualified)}）都汇入基础采样器的正向条件链路，无法唯一确认 prompt 角色，已全部按专业模式处理`
      });
    }
  } else {
    // positive 锚点不存在：回退现有名称规则，要求唯一“提示词/prompt”候选
    const nameMatches = stringParams.filter((param) => param.name.includes('提示词') || /prompt/i.test(param.name));
    if (nameMatches.length === 1) {
      nameMatches[0].role = 'prompt';
      warnFallbackByName('prompt', '提示词');
    } else if (nameMatches.length > 1) {
      for (const param of nameMatches) param.role = null;
      issues.push({
        nodeId: null,
        severity: 'warning',
        message: `未能从接线确认角色 提示词（prompt），按名称识别到多个候选（${describeParams(nameMatches)}），已全部按专业模式处理`
      });
    }
  }

  // --- aiExpansion（boolean）：沿用名称规则；多个只保留声明顺序第一个，其余降专业模式（不阻塞普通模式） ---
  const aiParams = parameters.filter((param) => param.role === 'aiExpansion');
  for (const extra of aiParams.slice(1)) {
    extra.role = null;
    issues.push({
      nodeId: extra.nodeId,
      severity: 'warning',
      message: `节点 ${extra.nodeId}（${extra.name}）：aiExpansion 角色重复，仅保留声明顺序第一个（${aiParams[0].name}），该参数降为专业模式控件`
    });
  }

  return anchors;
}
