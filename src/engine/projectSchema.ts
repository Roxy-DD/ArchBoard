import {z} from 'zod';
import type {ArchProjectDocument} from '../types/canvas';

export const SUPPORTED_PROJECT_SCHEMA = 'archboard/v2' as const;

const finiteNumber = z.number().finite();
const positiveFiniteNumber = z.number().finite().positive();
const nonEmptyString = z.string().trim().min(1);

const canvasPointSchema = z.object({
  x: finiteNumber,
  y: finiteNumber,
});

const nodeShapeSchema = z.enum(['circle', 'diamond', 'square']);
const nodeRoleSchema = z.enum(['source', 'compute', 'sink']);
const labelSideSchema = z.enum(['left', 'right', 'top', 'bottom']);
const barSideSchema = z.enum(['left', 'right']);

const canvasNodeSchema = z.object({
  id: nonEmptyString,
  name: z.string(),
  subtitle: z.string().optional(),
  shape: nodeShapeSchema,
  role: nodeRoleSchema,
  x: finiteNumber,
  y: finiteNumber,
  width: positiveFiniteNumber,
  height: positiveFiniteNumber,
  labelSide: labelSideSchema,
  barSide: barSideSchema,
});

const canvasEdgeSchema = z.object({
  id: nonEmptyString,
  sourceId: nonEmptyString,
  targetId: nonEmptyString,
  sourceHandle: z.string().nullable().optional(),
  targetHandle: z.string().nullable().optional(),
  isFeedback: z.boolean().optional(),
  label: z.string().optional(),
  blockedSegmentIds: z.array(z.string()).optional(),
  allowedSegmentIds: z.array(z.string()).optional(),
  controlPoints: z.array(canvasPointSchema).optional(),
  sourceAnchorAngle: finiteNumber.optional(),
  targetAnchorAngle: finiteNumber.optional(),
  isAbstractDomainFlow: z.boolean().optional(),
  collapsedSourceEdgeIds: z.array(z.string()).optional(),
});

const infoSegmentSchema = z.object({
  id: nonEmptyString,
  originNodeId: nonEmptyString,
  name: z.string(),
  shortLabel: z.string(),
  fieldKey: z.string(),
  fieldType: z.string(),
  length: positiveFiniteNumber,
  fillColor: nonEmptyString,
  borderColor: nonEmptyString,
});

const canvasGroupSchema = z.object({
  id: nonEmptyString,
  title: z.string(),
  nodeIds: z.array(z.string()),
  parentGroupId: z.string().nullable().optional(),
  x: finiteNumber.optional(),
  y: finiteNumber.optional(),
  width: positiveFiniteNumber.optional(),
  height: positiveFiniteNumber.optional(),
  borderColor: z.string().optional(),
  fillColor: z.string().optional(),
  padding: finiteNumber.optional(),
  collapsed: z.boolean().optional(),
});

const storyStepSchema = z.object({
  id: nonEmptyString,
  title: z.string(),
  narrative: z.string(),
  focusNodeIds: z.array(z.string()),
  focusEdgeIds: z.array(z.string()).optional(),
  highlightSegmentId: z.string().optional(),
  accentColor: z.string().optional(),
  cameraZoom: positiveFiniteNumber.optional(),
});

export const archProjectDocumentSchema = z.object({
  schema: z.string().optional(),
  activePresetId: z.string().optional(),
  projectName: z.string().optional(),
  exportedAt: z.string().optional(),
  nodes: z.array(canvasNodeSchema),
  edges: z.array(canvasEdgeSchema),
  segments: z.array(infoSegmentSchema),
  groups: z.array(canvasGroupSchema).optional(),
  stories: z.array(storyStepSchema).optional(),
});

export type ValidatedProjectPayload = Omit<ArchProjectDocument, 'projectName' | 'groups'> & {
  activePresetId?: string;
  projectName?: string;
  groups: NonNullable<ArchProjectDocument['groups']>;
  stories: NonNullable<ArchProjectDocument['stories']>;
};

export type ParseProjectResult =
  | {ok: true; data: ValidatedProjectPayload}
  | {ok: false; error: string};

function formatZodIssue(issue: z.core.$ZodIssue): string {
  const path = issue.path.length > 0 ? issue.path.join('.') : 'root';
  return `${path}: ${issue.message}`;
}

export function validateProjectObject(input: unknown): ParseProjectResult {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return {ok: false, error: '工程文件必须是 JSON 对象'};
  }

  const rawSchema = (input as {schema?: unknown}).schema;
  if (rawSchema !== undefined && rawSchema !== SUPPORTED_PROJECT_SCHEMA) {
    return {
      ok: false,
      error: `不支持的工程文件版本：${String(rawSchema)}（当前仅支持 ${SUPPORTED_PROJECT_SCHEMA} 或旧版无 schema 字段）`,
    };
  }

  const result = archProjectDocumentSchema.safeParse(input);
  if (!result.success) {
    const first = result.error.issues[0];
    const summary = first ? formatZodIssue(first) : '字段结构校验失败';
    const extra =
      result.error.issues.length > 1 ? `（另有 ${result.error.issues.length - 1} 处错误）` : '';
    return {
      ok: false,
      error: `工程数据结构无效：${summary}${extra}`,
    };
  }

  const data = result.data;
  return {
    ok: true,
    data: {
      schema: SUPPORTED_PROJECT_SCHEMA,
      activePresetId: data.activePresetId,
      projectName: data.projectName,
      exportedAt: data.exportedAt,
      nodes: data.nodes,
      edges: data.edges,
      segments: data.segments,
      groups: data.groups ?? [],
      stories: data.stories ?? [],
    },
  };
}

export function parseProjectJson(raw: string): ParseProjectResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? `JSON 解析失败：${err.message}` : 'JSON 解析失败',
    };
  }
  return validateProjectObject(parsed);
}
