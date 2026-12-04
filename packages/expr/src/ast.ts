export type Scalar = string | number | boolean;

/** A runtime value: what an identifier resolves to, or what a node evaluates to. */
export type Value = Scalar | null | Value[] | { [key: string]: Value };

export type CompareOp =
  '==' | '!=' | '<' | '<=' | '>' | '>=' | 'HAS' | 'CONTAINS' | 'IN' | 'NOT IN';

interface Base {
  /** Offsets into the source expression (end is exclusive). */
  start: number;
  end: number;
  /** Source slice for this node, used in explanations. */
  text: string;
}

export interface LogicalNode extends Base {
  type: 'logical';
  op: 'AND' | 'OR';
  left: Ast;
  right: Ast;
}

export interface CompareNode extends Base {
  type: 'compare';
  op: CompareOp;
  left: Ast;
  right: Ast;
}

/** A bare operand used as a whole condition, e.g. `true`. Holds only if its value is `true`. */
export interface TruthyNode extends Base {
  type: 'truthy';
  operand: Ast;
}

export interface IdentifierNode extends Base {
  type: 'identifier';
  /** Path segments: names, or numbers for `[n]` indexes. */
  path: (string | number)[];
}

export interface LiteralNode extends Base {
  type: 'literal';
  value: Scalar;
}

export interface ArrayNode extends Base {
  type: 'array';
  elements: Ast[];
}

export type Ast = LogicalNode | CompareNode | TruthyNode | IdentifierNode | LiteralNode | ArrayNode;
