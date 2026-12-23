import {describe, expect, it} from 'vitest';
import {parseProjectJson, SUPPORTED_PROJECT_SCHEMA, validateProjectObject} from '../projectSchema';

const VALID_NODE = {
  id: 'n1',
  name: 'Producer',
  shape: 'circle' as const,
  role: 'source' as const,
  x: 100,
  y: 200,
  width: 64,
  height: 64,
  labelSide: 'top' as const,
  barSide: 'left' as const,
};

const VALID_EDGE = {
  id: 'e1',
  sourceId: 'n1',
  targetId: 'n2',
};

const VALID_SEGMENT = {
  id: 's1',
  originNodeId: 'n1',
  name: 'Payload',
  shortLabel: 'P1',
  fieldKey: 'payload',
  fieldType: 'string',
  length: 32,
  fillColor: '#0284c7',
  borderColor: '#0369a1',
};

describe('projectSchema validation', () => {
  it('accepts a valid archboard/v2 document with groups and stories', () => {
    const raw = JSON.stringify({
      schema: SUPPORTED_PROJECT_SCHEMA,
      projectName: 'demo.arch.json',
      nodes: [VALID_NODE],
      edges: [VALID_EDGE],
      segments: [VALID_SEGMENT],
      groups: [{id: 'g1', title: 'Core', nodeIds: ['n1']}],
      stories: [{id: 'st1', title: 'Step 1', narrative: 'Intro', focusNodeIds: ['n1']}],
    });
    const res = parseProjectJson(raw);
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.data.schema).toBe('archboard/v2');
      expect(res.data.nodes).toHaveLength(1);
      expect(res.data.groups).toHaveLength(1);
      expect(res.data.stories).toHaveLength(1);
    }
  });

  it('accepts legacy documents without schema field', () => {
    const res = validateProjectObject({
      projectName: 'legacy.arch.json',
      nodes: [VALID_NODE],
      edges: [],
      segments: [],
    });
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.data.groups).toEqual([]);
      expect(res.data.stories).toEqual([]);
    }
  });

  it('rejects unsupported future schema versions clearly', () => {
    const res = validateProjectObject({
      schema: 'archboard/v99',
      nodes: [],
      edges: [],
      segments: [],
    });
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.error).toContain('archboard/v99');
    }
  });

  it('rejects malformed nodes, invalid roles, and non-positive lengths', () => {
    const badRole = validateProjectObject({
      nodes: [{...VALID_NODE, role: 'unknown'}],
      edges: [],
      segments: [],
    });
    expect(badRole.ok).toBe(false);

    const badLength = validateProjectObject({
      nodes: [VALID_NODE],
      edges: [],
      segments: [{...VALID_SEGMENT, length: -5}],
    });
    expect(badLength.ok).toBe(false);

    const nanCoord = validateProjectObject({
      nodes: [{...VALID_NODE, x: Number.NaN}],
      edges: [],
      segments: [],
    });
    expect(nanCoord.ok).toBe(false);
  });

  it('rejects invalid JSON text and non-object roots', () => {
    expect(parseProjectJson('{broken').ok).toBe(false);
    expect(parseProjectJson('[]').ok).toBe(false);
    expect(parseProjectJson('null').ok).toBe(false);
  });
});
