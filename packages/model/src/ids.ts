export type AgentId = string;
export interface PositionId { readonly agent: AgentId; readonly counter: number }

export const pid = (agent: AgentId, counter: number): PositionId => ({ agent, counter });

export const pidEquals = (a: PositionId, b: PositionId): boolean =>
  a.agent === b.agent && a.counter === b.counter;

export const pidCompare = (a: PositionId, b: PositionId): number =>
  a.agent < b.agent ? -1 : a.agent > b.agent ? 1 : a.counter - b.counter;

export interface Allocator { readonly agent: AgentId; alloc(n: number): PositionId[] }

export const createAllocator = (agent: AgentId, start = 0): Allocator => {
  let next = start;
  return { agent, alloc: (n) => Array.from({ length: n }, () => pid(agent, next++)) };
};
