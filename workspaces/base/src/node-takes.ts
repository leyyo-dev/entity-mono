import type { TypeNode } from '@leyyo/core';

/** Whether a field type takes `undefined` or `null`: a member of its union, or `unknown`. */
export const nodeTakes = (node: TypeNode, empty: 'undefined' | 'null'): boolean => {
  switch (node.kind) {
    case 'union':
      return node.items.some((i) => nodeTakes(i, empty));
    case 'ref':
      return node.name === empty || node.name === 'unknown' || node.name === 'any';
    case 'literal':
      return empty === 'null' && node.value === null;
    case 'array':
    case 'tuple':
    case 'intersection':
      return false;
  }
};
