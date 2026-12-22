#!/usr/bin/env node
"use strict";

// src/main.ts
var import_node_fs = require("node:fs");

// ../expr/src/errors.ts
var ParseError = class extends Error {
  position;
  expression;
  constructor(message, position, expression) {
    super(`${message} (at position ${position})`);
    this.name = "ParseError";
    this.position = position;
    this.expression = expression;
  }
};

// ../expr/src/tokenizer.ts
var WORD_START = /[A-Za-z_]/;
var WORD_PART = /[A-Za-z0-9_]/;
var DIGIT = /[0-9]/;
var SINGLE = {
  "(": "lparen",
  ")": "rparen",
  "[": "lbracket",
  "]": "rbracket",
  ",": "comma",
  ".": "dot"
};
function tokenize(src) {
  const tokens = [];
  let i = 0;
  while (i < src.length) {
    const ch = src.charAt(i);
    if (/\s/.test(ch)) {
      i++;
      continue;
    }
    const start = i;
    if (ch === "'" || ch === '"') {
      const close = src.indexOf(ch, i + 1);
      if (close === -1) throw new ParseError("Unterminated string literal", start, src);
      tokens.push({
        type: "string",
        text: src.slice(start, close + 1),
        value: src.slice(i + 1, close),
        start,
        end: close + 1
      });
      i = close + 1;
      continue;
    }
    if (DIGIT.test(ch) || ch === "-" && DIGIT.test(src.charAt(i + 1))) {
      i++;
      while (DIGIT.test(src.charAt(i))) i++;
      if (src.charAt(i) === "." && DIGIT.test(src.charAt(i + 1))) {
        i++;
        while (DIGIT.test(src.charAt(i))) i++;
      }
      if (WORD_START.test(src.charAt(i))) {
        throw new ParseError("Invalid number literal", start, src);
      }
      const text2 = src.slice(start, i);
      tokens.push({ type: "number", text: text2, value: Number(text2), start, end: i });
      continue;
    }
    if (WORD_START.test(ch)) {
      i++;
      while (i < src.length && WORD_PART.test(src.charAt(i))) i++;
      tokens.push({ type: "word", text: src.slice(start, i), start, end: i });
      continue;
    }
    const two = src.slice(i, i + 2);
    if (two === "==" || two === "!=" || two === "<=" || two === ">=") {
      tokens.push({ type: "op", text: two, start, end: i + 2 });
      i += 2;
      continue;
    }
    if (two === ">-") {
      tokens.push({ type: "word", text: "HAS", start, end: i + 2 });
      i += 2;
      continue;
    }
    if (ch === "<" || ch === ">") {
      tokens.push({ type: "op", text: ch, start, end: i + 1 });
      i++;
      continue;
    }
    if (ch === "=") {
      tokens.push({ type: "op", text: "==", start, end: i + 1 });
      i++;
      continue;
    }
    const single = SINGLE[ch];
    if (single) {
      tokens.push({ type: single, text: ch, start, end: i + 1 });
      i++;
      continue;
    }
    throw new ParseError(`Unexpected character '${ch}'`, start, src);
  }
  tokens.push({ type: "eof", text: "", start: src.length, end: src.length });
  return tokens;
}

// ../expr/src/parser.ts
var RESERVED = /* @__PURE__ */ new Set(["AND", "OR", "NOT", "IN", "HAS", "CONTAINS"]);
var SYMBOL_OPS = /* @__PURE__ */ new Set(["==", "!=", "<", "<=", ">", ">="]);
function parse(expr) {
  return new Parser(expr).parseExpression();
}
var Parser = class {
  constructor(src) {
    this.src = src;
    this.tokens = tokenize(src);
  }
  tokens;
  pos = 0;
  parseExpression() {
    if (this.peek().type === "eof") {
      throw new ParseError("Empty expression", 0, this.src);
    }
    const node = this.parseOr();
    const t = this.peek();
    if (t.type !== "eof") throw this.unexpected(t);
    return node;
  }
  parseOr() {
    let left = this.parseAnd();
    while (this.isKeyword("OR")) {
      this.pos++;
      left = this.logical("OR", left, this.parseAnd());
    }
    return left;
  }
  parseAnd() {
    let left = this.parseCondition();
    while (this.isKeyword("AND")) {
      this.pos++;
      left = this.logical("AND", left, this.parseCondition());
    }
    return left;
  }
  logical(op, left, right) {
    return {
      type: "logical",
      op,
      left,
      right,
      start: left.start,
      end: right.end,
      text: this.src.slice(left.start, right.end)
    };
  }
  parseCondition() {
    if (this.peek().type === "lparen") {
      this.pos++;
      const inner = this.parseOr();
      const close = this.peek();
      if (close.type !== "rparen") {
        throw new ParseError("Expected ')'", close.start, this.src);
      }
      this.pos++;
      return inner;
    }
    const left = this.parseOperand();
    const op = this.tryOperator();
    if (op === null) {
      return {
        type: "truthy",
        operand: left,
        start: left.start,
        end: left.end,
        text: left.text
      };
    }
    const right = this.parseOperand();
    const node = {
      type: "compare",
      op,
      left,
      right,
      start: left.start,
      end: right.end,
      text: this.src.slice(left.start, right.end)
    };
    return node;
  }
  tryOperator() {
    const t = this.peek();
    if (t.type === "op" && SYMBOL_OPS.has(t.text)) {
      this.pos++;
      return t.text;
    }
    if (t.type !== "word") return null;
    const kw = t.text.toUpperCase();
    if (kw === "HAS" || kw === "CONTAINS" || kw === "IN") {
      this.pos++;
      return kw;
    }
    if (kw === "NOT") {
      const next = this.tokens[this.pos + 1];
      if (next && next.type === "word" && next.text.toUpperCase() === "IN") {
        this.pos += 2;
        return "NOT IN";
      }
      throw new ParseError(
        "'NOT' is only supported as 'NOT IN' (a prefix NOT is not documented by TaskRouter)",
        t.start,
        this.src
      );
    }
    return null;
  }
  parseOperand() {
    const t = this.peek();
    switch (t.type) {
      case "string":
      case "number":
        this.pos++;
        return {
          type: "literal",
          value: t.value,
          start: t.start,
          end: t.end,
          text: t.text
        };
      case "lbracket":
        return this.parseArray();
      case "word": {
        const kw = t.text.toUpperCase();
        if (RESERVED.has(kw)) throw this.unexpected(t);
        if (kw === "TRUE" || kw === "FALSE") {
          this.pos++;
          return {
            type: "literal",
            value: kw === "TRUE",
            start: t.start,
            end: t.end,
            text: t.text
          };
        }
        return this.parseIdentifier();
      }
      default:
        throw this.unexpected(t);
    }
  }
  parseArray() {
    const open = this.next();
    const elements = [];
    if (this.peek().type !== "rbracket") {
      elements.push(this.parseOperand());
      while (this.peek().type === "comma") {
        this.pos++;
        elements.push(this.parseOperand());
      }
    }
    const close = this.peek();
    if (close.type !== "rbracket") {
      throw new ParseError("Expected ']'", close.start, this.src);
    }
    this.pos++;
    return {
      type: "array",
      elements,
      start: open.start,
      end: close.end,
      text: this.src.slice(open.start, close.end)
    };
  }
  parseIdentifier() {
    const first = this.next();
    const path = [first.text];
    let end = first.end;
    for (; ; ) {
      const t = this.peek();
      if (t.type === "dot") {
        this.pos++;
        const name = this.peek();
        if (name.type !== "word") {
          throw new ParseError("Expected a name after '.'", name.start, this.src);
        }
        this.pos++;
        path.push(name.text);
        end = name.end;
      } else if (t.type === "lbracket") {
        this.pos++;
        const idx = this.peek();
        if (idx.type !== "number" || !/^\d+$/.test(idx.text)) {
          throw new ParseError("Expected a non-negative integer array index", idx.start, this.src);
        }
        this.pos++;
        const close = this.peek();
        if (close.type !== "rbracket") {
          throw new ParseError("Expected ']'", close.start, this.src);
        }
        this.pos++;
        path.push(Number(idx.text));
        end = close.end;
      } else {
        break;
      }
    }
    return {
      type: "identifier",
      path,
      start: first.start,
      end,
      text: this.src.slice(first.start, end)
    };
  }
  peek() {
    return this.tokens[this.pos];
  }
  next() {
    const t = this.peek();
    this.pos++;
    return t;
  }
  isKeyword(kw) {
    const t = this.peek();
    return t.type === "word" && t.text.toUpperCase() === kw;
  }
  unexpected(t) {
    const what = t.type === "eof" ? "end of expression" : `'${t.text}'`;
    return new ParseError(`Unexpected ${what}`, t.start, this.src);
  }
};

// ../expr/src/evaluate.ts
function evaluate(ast, ctx) {
  const trace = ev(ast, ctx);
  return { result: trace.value === true, trace };
}
function ev(node, ctx) {
  switch (node.type) {
    case "literal":
      return { node, value: node.value, children: [] };
    case "array": {
      const children = node.elements.map((e) => ev(e, ctx));
      return { node, value: children.map((c) => c.value), children };
    }
    case "identifier":
      return { node, children: [], ...resolveIdentifier(node, ctx) };
    case "truthy": {
      const child = ev(node.operand, ctx);
      return { node, value: child.value === true, children: [child] };
    }
    case "logical": {
      const left = ev(node.left, ctx);
      const right = ev(node.right, ctx);
      const value = node.op === "AND" ? left.value === true && right.value === true : left.value === true || right.value === true;
      return { node, value, children: [left, right] };
    }
    case "compare": {
      const left = ev(node.left, ctx);
      const right = ev(node.right, ctx);
      return { node, value: compare(node.op, left.value, right.value), children: [left, right] };
    }
  }
}
function isScalar(v) {
  return typeof v === "string" || typeof v === "number" || typeof v === "boolean";
}
var NUMERIC = /^-?\d+(\.\d+)?$/;
function comparable(l, r) {
  if (typeof l === typeof r) return [l, r];
  if (typeof l === "number" && typeof r === "string" && NUMERIC.test(r)) return [l, Number(r)];
  if (typeof l === "string" && typeof r === "number" && NUMERIC.test(l)) return [Number(l), r];
  return null;
}
function contains(list, item) {
  if (!isScalar(item)) return false;
  return Array.isArray(list) ? list.includes(item) : list === item;
}
function compare(op, l, r) {
  switch (op) {
    case "==":
    case "!=": {
      if (l === null || r === null) return l === r === (op === "==");
      const pair = isScalar(l) && isScalar(r) ? comparable(l, r) : null;
      return pair !== null && pair[0] === pair[1] === (op === "==");
    }
    case "<":
    case "<=":
    case ">":
    case ">=": {
      const pair = isScalar(l) && isScalar(r) ? comparable(l, r) : null;
      if (!pair || typeof pair[0] === "boolean") return false;
      const [a, b] = pair;
      if (op === "<") return a < b;
      if (op === "<=") return a <= b;
      if (op === ">") return a > b;
      return a >= b;
    }
    case "HAS":
      return contains(l, r);
    case "CONTAINS": {
      const text2 = (v) => typeof v === "string" || typeof v === "number";
      return text2(l) && text2(r) && String(l).toLowerCase().includes(String(r).toLowerCase());
    }
    case "IN":
      return contains(r, l);
    case "NOT IN":
      return isScalar(l) && r !== null && !contains(r, l);
  }
}
function formatPath(path) {
  return path.reduce(
    (acc, seg) => typeof seg === "number" ? `${acc}[${seg}]` : acc ? `${acc}.${seg}` : seg,
    ""
  );
}
function walk(root, path) {
  let cur = root;
  for (const seg of path) {
    if (cur === null) return null;
    if (typeof seg === "number") {
      if (!Array.isArray(cur)) return null;
      cur = cur[seg] ?? null;
    } else {
      if (typeof cur !== "object" || Array.isArray(cur)) return null;
      cur = Object.prototype.hasOwnProperty.call(cur, seg) ? cur[seg] ?? null : null;
    }
  }
  return cur;
}
function resolveIdentifier(node, ctx) {
  const [head, ...rest] = node.path;
  if (head === "task") {
    return { value: walk(ctx.task ?? null, rest), resolvedPath: formatPath(node.path) };
  }
  if (head === "worker") {
    return { value: walk(ctx.worker ?? null, rest), resolvedPath: formatPath(node.path) };
  }
  if (head === "workers") {
    const key = rest[0];
    const count2 = typeof key === "string" && rest.length === 1 ? ctx.workers?.[key] : void 0;
    return { value: count2 ?? null, resolvedPath: formatPath(node.path) };
  }
  switch (ctx.bareScope) {
    case "task":
      return {
        value: walk(ctx.task ?? null, node.path),
        resolvedPath: `task.${formatPath(node.path)}`
      };
    case "worker":
      return {
        value: walk(ctx.worker ?? null, node.path),
        resolvedPath: `worker.${formatPath(node.path)}`
      };
    case "strict":
      return {
        value: null,
        resolvedPath: formatPath(node.path),
        note: "bare identifiers are not allowed here: prefix with task. or worker."
      };
  }
}

// ../../serverless/src/logic.ts
var MAX_CONJUNCTIONS = 64;
function keyOf(path, bare) {
  const head = path[0];
  const scoped = head === "task" || head === "worker" || head === "workers" || bare === "strict";
  return JSON.stringify(scoped ? path : [bare, ...path]);
}
function atomOf(ast, bare) {
  if (ast.type === "truthy") {
    if (ast.operand.type === "literal") return { kind: "const", value: ast.operand.value === true };
    if (ast.operand.type === "identifier") {
      const key = keyOf(ast.operand.path, bare);
      return { kind: "cmp", key, op: "==", literal: true, flipped: false };
    }
  }
  if (ast.type === "compare") {
    const { left, right, op } = ast;
    const l = literalOf(left);
    const r = literalOf(right);
    if (l !== void 0 && r !== void 0) return { kind: "const", value: compare(op, l, r) };
    if (left.type === "identifier" && r !== void 0) {
      const key = keyOf(left.path, bare);
      if (Array.isArray(r)) {
        const list = r.filter((x) => x !== null && typeof x !== "object");
        if (op === "IN" || op === "NOT IN") return { kind: "in", key, op, list };
      } else {
        return { kind: "cmp", key, op, literal: r, flipped: false };
      }
    }
    if (right.type === "identifier" && l !== void 0 && !Array.isArray(l)) {
      const key = keyOf(right.path, bare);
      return { kind: "cmp", key, op, literal: l, flipped: true };
    }
  }
  return { kind: "opaque", text: `${bare}:${textOf(ast)}` };
}
var textOf = (ast) => ast.type === "compare" ? `${ast.left.text} ${ast.op} ${ast.right.text}` : ast.text;
function literalOf(ast) {
  if (ast.type === "literal") return ast.value;
  if (ast.type !== "array") return void 0;
  const items2 = ast.elements.map(literalOf);
  return items2.some((i) => i === void 0) ? void 0 : items2;
}
function conjunctions(ast, bare) {
  if (ast.type !== "logical") {
    const atom = atomOf(ast, bare);
    if (atom.kind === "const") return atom.value ? [[]] : [];
    return [[atom]];
  }
  const left = conjunctions(ast.left, bare);
  const right = conjunctions(ast.right, bare);
  if (!left || !right) return null;
  return ast.op === "AND" ? both(left, right) : capped([...left, ...right]);
}
var capped = (c) => c.length > MAX_CONJUNCTIONS ? null : c;
function both(a, b) {
  if (a.length * b.length > MAX_CONJUNCTIONS) return null;
  return a.flatMap((x) => b.map((y) => [...x, ...y]));
}
var holds = (a, v) => a.kind === "in" ? compare(a.op, v, a.list) : a.flipped ? compare(a.op, a.literal, v) : compare(a.op, v, a.literal);
var isEquality = (a) => a.kind === "cmp" && a.op === "==";
function candidates(atoms, extra) {
  let values = null;
  const list = atoms.find((a) => a.kind === "in" && a.op === "IN");
  const text2 = atoms.find((a) => isEquality(a) && typeof a.literal !== "number");
  const number = atoms.find(isEquality);
  if (list?.kind === "in") {
    values = list.list;
  } else if (text2?.kind === "cmp") {
    values = [text2.literal];
    if (typeof text2.literal === "string" && compare("==", Number(text2.literal), text2.literal))
      values.push(Number(text2.literal));
  } else if (number?.kind === "cmp") {
    const literals = [...atoms, ...extra].flatMap((a) => a.kind === "in" ? a.list : [a.literal]);
    if (literals.some((l) => typeof l === "string")) return null;
    if ([...atoms, ...extra].some((a) => a.kind === "cmp" && a.op === "CONTAINS")) return null;
    values = [number.literal, String(number.literal)];
  }
  return values?.filter((v) => atoms.every((a) => holds(a, v))) ?? null;
}
var FLIP = { "<": ">", "<=": ">=", ">": "<", ">=": "<=" };
function ordering(a) {
  if (a.kind !== "cmp" || typeof a.literal !== "number" || !FLIP[a.op]) return null;
  return { op: a.flipped ? FLIP[a.op] : a.op, n: a.literal };
}
function bounds(atoms) {
  const b = { low: -Infinity, lowOpen: true, high: Infinity, highOpen: true };
  for (const a of atoms) {
    const o = ordering(a);
    if (!o) continue;
    const open = o.op === ">" || o.op === "<";
    if (o.op.startsWith(">")) {
      if (o.n > b.low || o.n === b.low && open) [b.low, b.lowOpen] = [o.n, open];
    } else if (o.n < b.high || o.n === b.high && open) [b.high, b.highOpen] = [o.n, open];
  }
  return b;
}
function byKey(c) {
  const map = /* @__PURE__ */ new Map();
  for (const a of c) {
    if (a.kind === "cmp" || a.kind === "in") map.set(a.key, [...map.get(a.key) ?? [], a]);
  }
  return map;
}
function impossible(c) {
  if (c.some((a) => a.kind === "const" && !a.value)) return true;
  for (const atoms of byKey(c).values()) {
    if (candidates(atoms, [])?.length === 0) return true;
    const b = bounds(atoms);
    if (b.low > b.high || b.low === b.high && (b.lowOpen || b.highOpen)) return true;
  }
  return false;
}
function implies(c, ast, bare) {
  if (ast.type === "logical") {
    const left = implies(c, ast.left, bare);
    const right = implies(c, ast.right, bare);
    return ast.op === "AND" ? left && right : left || right;
  }
  const want = atomOf(ast, bare);
  if (want.kind === "const") return want.value;
  if (c.some((a) => JSON.stringify(a) === JSON.stringify(want))) return true;
  if (want.kind === "opaque") return false;
  const atoms = byKey(c).get(want.key) ?? [];
  const values = candidates(atoms, [want]);
  if (values) return values.every((v) => holds(want, v));
  const o = ordering(want);
  if (!o) return false;
  const b = bounds(atoms);
  if (o.op === ">") return b.low > o.n || b.low === o.n && b.lowOpen;
  if (o.op === ">=") return b.low >= o.n;
  if (o.op === "<") return b.high < o.n || b.high === o.n && b.highOpen;
  return b.high <= o.n;
}

// ../../serverless/src/report.ts
var tryParse = (expr) => {
  try {
    return { ast: parse(expr) };
  } catch (e) {
    return { error: e instanceof ParseError ? e.message : String(e) };
  }
};
var workerContext = (w) => ({
  ...w.attributes,
  sid: w.sid,
  friendly_name: w.friendlyName,
  activity_sid: w.activitySid,
  activity_name: w.activityName
});

// ../../serverless/src/lint.ts
var SEVERITY = { error: 0, warning: 1, info: 2 };
var WORKER_FIELDS = /* @__PURE__ */ new Set(["sid", "friendly_name", "activity_sid", "activity_name"]);
function lint(data2, now = /* @__PURE__ */ new Date()) {
  const findings = [];
  const queues = new Map(data2.queues.map((q) => [q.sid, q]));
  const workers = data2.workers.map(workerContext);
  const workerNames = attributeNames(workers);
  const taskNames = attributeNames(data2.taskAttributes);
  const used = /* @__PURE__ */ new Set();
  const matching = (sid) => {
    const text2 = queues.get(sid)?.targetWorkers;
    if (!text2) return queues.has(sid) ? workers : null;
    const p = tryParse(text2);
    return "error" in p ? null : workers.filter((worker) => evaluate(p.ast, { bareScope: "worker", worker }).result);
  };
  const checkWorkerSide = (ast, bare, at) => {
    if (workers.length === 0) return;
    for (const path of unique(paths(ast, "worker", bare))) {
      if (WORKER_FIELDS.has(String(path[0]))) continue;
      const name = dotted(path);
      if (workerNames.has(name)) continue;
      const near = closest(name, workerNames);
      findings.push({
        ...at,
        rule: "unknown_worker_attribute",
        severity: "warning",
        certainty: "possible",
        message: `No worker has the attribute "${name}".`,
        hint: near ? `Did you mean "${near}"?` : "Add it to the workers who need it, or fix the name."
      });
    }
    for (const { path, value } of comparedText(ast, bare)) {
      const held = new Set(workers.flatMap((w) => textValues(walk2(w, path))));
      const near = held.has(value) ? null : closest(value, held);
      if (!near) continue;
      findings.push({
        ...at,
        rule: "unknown_worker_value",
        severity: "warning",
        certainty: "possible",
        message: `No worker has "${value}" in "${dotted(path)}".`,
        hint: `Did you mean "${near}"? Values are case-sensitive.`
      });
    }
  };
  for (const wf of data2.workflows) {
    lintWorkflow({ sid: wf.sid, friendlyName: wf.friendlyName }, wf.configuration);
  }
  for (const q of data2.queues) lintQueue(q);
  findings.sort((a, b) => SEVERITY[a.severity] - SEVERITY[b.severity]);
  return {
    generatedAt: now.toISOString(),
    workflowCount: data2.workflows.length,
    queueCount: data2.queues.length,
    workerCount: data2.workers.length,
    taskSampleCount: data2.taskAttributes.length,
    findings
  };
  function lintQueue(q) {
    const at = {
      workflow: null,
      location: `Queue "${q.friendlyName}"`,
      expression: q.targetWorkers || null
    };
    if (!q.targetWorkers) return;
    const p = tryParse(q.targetWorkers);
    if ("error" in p) {
      findings.push(broken(at, p.error));
      return;
    }
    if (workers.length > 0 && matching(q.sid)?.length === 0) {
      const inUse = used.has(q.sid);
      findings.push({
        ...at,
        rule: "queue_no_workers",
        severity: inUse ? "warning" : "info",
        certainty: "certain",
        message: inUse ? "No worker matches this queue right now, so its tasks can only wait." : "No worker matches this queue right now. No workflow uses it.",
        hint: "Compare its expression with your workers\u2019 attributes."
      });
    }
    checkWorkerSide(p.ast, "worker", at);
  }
  function lintWorkflow(workflow, text2) {
    const top = { workflow, location: "Whole workflow", expression: null };
    let routing;
    try {
      routing = JSON.parse(text2)?.task_routing;
    } catch {
      routing = void 0;
    }
    if (!wellFormed(routing)) {
      findings.push({
        ...top,
        rule: "invalid_config",
        severity: "error",
        certainty: "certain",
        message: 'The configuration is not valid JSON with a "task_routing" section holding a list of filters.',
        hint: null
      });
      return;
    }
    const keepers = [];
    const unseenTaskNames = /* @__PURE__ */ new Set();
    (routing.filters ?? []).forEach((f, i) => {
      const name = f.filter_friendly_name ? `"${f.filter_friendly_name}"` : `${i + 1}`;
      const expression = f.expression ?? "";
      const at = { workflow, location: `Filter ${name}`, expression: expression || null };
      const steps = resolve(f.targets ?? []);
      const p = tryParse(expression);
      let reachable = true;
      if ("error" in p) {
        findings.push(broken(at, p.error));
      } else {
        const any = conjunctions(p.ast, "task");
        const possible = any?.filter((c) => !impossible(c));
        if (possible?.length === 0) {
          reachable = false;
          findings.push({
            ...at,
            rule: "filter_never_matches",
            severity: "error",
            certainty: "certain",
            message: "No task can ever match this filter: its conditions contradict each other.",
            hint: "Check for an AND that should be an OR."
          });
        } else if (possible) {
          const blockers = possible.map((c) => keepers.find((k) => implies(c, k.ast, "task")));
          if (blockers.every((b) => b !== void 0)) {
            reachable = false;
            const names = [...new Set(blockers.map((b) => b?.name))].join(" and ");
            findings.push({
              ...at,
              rule: "filter_never_reached",
              severity: "error",
              certainty: "certain",
              message: `Never used: filter ${names} above it already takes and keeps every task it would match.`,
              hint: "Move this filter up, or make the one above it more specific."
            });
          }
        }
        for (const path of paths(p.ast, "task", "task")) {
          const attribute = dotted(path);
          if (!taskNames.has(attribute)) unseenTaskNames.add(attribute);
        }
        const last = steps.at(-1);
        if (last && (steps.some(noExit) || !last.skip_if)) keepers.push({ name, ast: p.ast });
      }
      if (steps.length === 0) {
        findings.push({
          ...at,
          rule: "filter_without_steps",
          severity: "error",
          certainty: "certain",
          message: "This filter has no routing steps, so it cannot send a task anywhere.",
          hint: "Add a step with a queue."
        });
      }
      lintSteps(workflow, `Filter ${name}`, steps, reachable && !("error" in p) ? p.ast : null);
    });
    if (routing.default_filter) {
      lintSteps(workflow, "Default filter", resolve([routing.default_filter]), null);
    } else {
      findings.push({
        ...top,
        rule: "missing_default_filter",
        severity: "warning",
        certainty: "certain",
        message: "There is no default filter to catch tasks that match no other filter.",
        hint: "Twilio recommends always having one."
      });
    }
    if (data2.taskAttributes.length > 0) {
      const unseen = [...unseenTaskNames];
      const lookalikes = unseen.flatMap((n) => {
        const near = closest(n, taskNames);
        return near ? [{ n, near }] : [];
      });
      for (const { n, near } of lookalikes) {
        findings.push({
          ...top,
          rule: "unknown_task_attribute",
          severity: "warning",
          certainty: "possible",
          message: `No current task has the attribute "${n}".`,
          hint: `Did you mean "${near}"?`
        });
      }
      const rest = unseen.filter((n) => !lookalikes.some((l) => l.n === n));
      if (rest.length > 0) {
        findings.push({
          ...top,
          rule: "unknown_task_attribute",
          severity: "info",
          certainty: "possible",
          message: `Not on any of the ${data2.taskAttributes.length} current tasks checked: ${rest.map((n) => `"${n}"`).join(", ")}.`,
          hint: "Fine if those tasks are rare. Otherwise check the names."
        });
      }
    }
  }
  function lintSteps(workflow, where, steps, filter) {
    const stuckAt = steps.findIndex(noExit);
    steps.forEach((s, i) => {
      used.add(s.queueSid);
      const location = where === "Default filter" ? where : `${where}, step ${i + 1}`;
      const at = { workflow, location, expression: s.expression ?? null };
      const queue = queues.get(s.queueSid);
      if (!queue && !(s.queueSid && data2.unknown?.queues)) {
        findings.push({
          ...at,
          rule: "unknown_queue",
          severity: "error",
          certainty: "certain",
          message: s.queueSid ? `Queue ${s.queueSid} does not exist in this workspace.` : "This step has no queue.",
          hint: "Pick an existing queue."
        });
      }
      if (stuckAt >= 0 && i > stuckAt) {
        findings.push({
          ...at,
          rule: "step_never_reached",
          severity: "error",
          certainty: "certain",
          message: `Never reached: step ${stuckAt + 1} has no timeout and no skip rule, so tasks stay there.`,
          hint: `Add a timeout to step ${stuckAt + 1}.`
        });
      }
      if (s.skip_if) lintSkipIf(at, s.skip_if);
      if (!s.expression) return;
      const p = tryParse(s.expression);
      if ("error" in p) {
        findings.push(broken(at, p.error));
        return;
      }
      const bare = unique(paths(p.ast, "bare", "strict")).map(dotted);
      if (bare.length > 0) {
        findings.push({
          ...at,
          rule: "unprefixed_attribute",
          severity: "warning",
          certainty: "possible",
          message: `Twilio requires "task." or "worker." in front of: ${bare.join(", ")}.`,
          hint: `For example worker.${bare[0]}.`
        });
        return;
      }
      checkWorkerSide(p.ast, "strict", at);
      if (contradicts(filter, p.ast, queue?.targetWorkers)) {
        findings.push({
          ...at,
          rule: "step_never_matches",
          severity: "error",
          // Task attributes can change after the filter matched, so a clash with it is a guess.
          certainty: contradicts(null, p.ast, queue?.targetWorkers) ? "certain" : "possible",
          message: "No worker can ever match: the step contradicts itself, its filter or its queue.",
          hint: queue?.targetWorkers ? `The queue requires: ${queue.targetWorkers}` : null
        });
        return;
      }
      const inQueue = matching(s.queueSid);
      if (inQueue?.length && paths(p.ast, "task", "strict").length === 0) {
        if (!inQueue.some((worker) => evaluate(p.ast, { bareScope: "strict", worker }).result)) {
          findings.push({
            ...at,
            rule: "step_no_workers",
            severity: "warning",
            certainty: "certain",
            message: `None of the ${inQueue.length} workers in queue "${queue?.friendlyName}" match this step right now.`,
            hint: "Compare its expression with your workers\u2019 attributes."
          });
        }
      }
    });
  }
  function lintSkipIf(step, text2) {
    const at = { ...step, expression: text2 };
    const p = tryParse(text2);
    if ("error" in p) {
      findings.push(broken(at, p.error));
      return;
    }
    for (const path of unique(allPaths(p.ast))) {
      const [head, variable] = path;
      if (head === "workers" && path.length === 2) {
        if (variable === "available" || variable === "unavailable") continue;
        if (/^WA[0-9a-fA-F]{32}$/.test(String(variable))) {
          if (data2.unknown?.activities || data2.activities.some((a) => a.sid === variable)) continue;
          findings.push({
            ...at,
            rule: "unknown_activity",
            severity: "error",
            certainty: "certain",
            message: `The skip rule uses activity ${variable}, which does not exist in this workspace.`,
            hint: null
          });
          continue;
        }
      }
      findings.push({
        ...at,
        rule: "unknown_skip_variable",
        severity: "warning",
        certainty: "possible",
        message: `The skip rule uses "${dotted(path)}", which Twilio does not document.`,
        hint: "Documented: workers.available, workers.unavailable and workers.<activity SID>."
      });
    }
  }
}
function wellFormed(r) {
  const isObject2 = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
  const listOf = (v, each) => v === void 0 || Array.isArray(v) && v.every(each);
  return isObject2(r) && (r.default_filter === void 0 || isObject2(r.default_filter)) && listOf(r.filters, (f) => isObject2(f) && listOf(f.targets, isObject2));
}
var noExit = (s) => !s.timeout && !s.skip_if;
function resolve(targets) {
  let queueSid = "";
  return targets.map((t) => ({ ...t, queueSid: queueSid = t.queue ?? queueSid }));
}
function broken(at, error) {
  return {
    ...at,
    rule: "broken_expression",
    severity: "error",
    certainty: "possible",
    // our parser's opinion; TaskRouter may accept syntax the docs leave out
    message: `This expression can't be read: ${error}`,
    // Typical after pasting from a document; seen in a real workflow.
    hint: /[\u2018\u2019\u201c\u201d]/.test(at.expression ?? "") ? `It contains curly quotes. Retype them as straight quotes (' or ").` : null
  };
}
function contradicts(filter, step, queueText) {
  const queue = queueText ? tryParse(queueText) : null;
  let all = conjunctions(step, "strict");
  for (const [ast, bare] of [
    [filter, "task"],
    [queue && "ast" in queue ? queue.ast : null, "worker"]
  ]) {
    if (!all || !ast) continue;
    const more = conjunctions(ast, bare);
    all = more && both(all, more);
  }
  return all !== null && all.every(impossible);
}
function allPaths(ast) {
  switch (ast.type) {
    case "identifier":
      return [ast.path];
    case "logical":
    case "compare":
      return [...allPaths(ast.left), ...allPaths(ast.right)];
    case "truthy":
      return allPaths(ast.operand);
    case "array":
      return ast.elements.flatMap(allPaths);
    case "literal":
      return [];
  }
}
function owner(path, bare) {
  const [head, ...rest] = path;
  if (head === "task" || head === "worker" || head === "workers") return [head, rest];
  return [bare === "strict" ? "bare" : bare, path];
}
function paths(ast, whose, bare) {
  return allPaths(ast).map((p) => owner(p, bare)).filter(([o, rest]) => o === whose && rest.length > 0).map(([, rest]) => rest);
}
var dotted = (path) => {
  const end = path.findIndex((s) => typeof s === "number");
  return (end < 0 ? path : path.slice(0, end)).join(".");
};
var unique = (all) => [...new Map(all.map((p) => [dotted(p), p])).values()];
function attributeNames(objects) {
  const names = /* @__PURE__ */ new Set();
  const visit = (o, prefix) => {
    for (const [k, v] of Object.entries(o)) {
      names.add(prefix + k);
      if (v !== null && typeof v === "object" && !Array.isArray(v)) visit(v, `${prefix}${k}.`);
    }
  };
  objects.forEach((o) => visit(o, ""));
  return names;
}
function walk2(root, path) {
  let cur = root;
  for (const seg of path) {
    if (typeof seg === "number") break;
    if (cur === null || typeof cur !== "object" || Array.isArray(cur)) return null;
    cur = Object.prototype.hasOwnProperty.call(cur, seg) ? cur[seg] : null;
  }
  return cur;
}
var textValues = (v) => typeof v === "string" ? [v] : Array.isArray(v) ? v.filter((x) => typeof x === "string") : [];
function comparedText(ast, bare) {
  if (ast.type === "logical")
    return [...comparedText(ast.left, bare), ...comparedText(ast.right, bare)];
  if (ast.type !== "compare" || !["==", "HAS", "IN"].includes(ast.op)) return [];
  const one = (id, value) => {
    if (id.type !== "identifier") return [];
    const [who, path] = owner(id.path, bare);
    if (who !== "worker" || path.length === 0) return [];
    const items2 = value.type === "array" ? value.elements : [value];
    return items2.flatMap(
      (v) => v.type === "literal" && typeof v.value === "string" ? [{ path, value: v.value }] : []
    );
  };
  return [...one(ast.left, ast.right), ...one(ast.right, ast.left)];
}
var normal = (s) => s.toLowerCase().replace(/[_\s-]/g, "");
function closest(word, known) {
  const w = normal(word);
  const allowed = w.length >= 8 ? 2 : w.length >= 5 ? 1 : 0;
  let best = null;
  for (const k of known) {
    const d = distance(w, normal(k));
    if (k !== word && d <= allowed && (!best || d < best.d)) best = { k, d };
  }
  return best?.k ?? null;
}
function distance(a, b) {
  const d = Array.from({ length: a.length + 1 }, (_x, i) => [i]);
  for (let j = 0; j <= b.length; j++) d[0][j] = j;
  const at = (i, j) => d[i][j];
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      const same = a[i - 1] === b[j - 1] ? 0 : 1;
      let v = Math.min(at(i - 1, j) + 1, at(i, j - 1) + 1, at(i - 1, j - 1) + same);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1])
        v = Math.min(v, at(i - 2, j - 2) + 1);
      d[i][j] = v;
    }
  }
  return at(a.length, b.length);
}

// src/input.ts
var InputError = class extends Error {
};
var isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
var field = (o, camel) => o[camel] ?? o[camel.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`)];
var text = (o, camel) => {
  const v = field(o, camel);
  return typeof v === "string" ? v : "";
};
function parseJson(file, content) {
  try {
    return JSON.parse(content.replace(/^\uFEFF/, ""));
  } catch (e) {
    throw new InputError(`${file} is not valid JSON: ${e.message}`);
  }
}
function items(file, content, key) {
  const v = parseJson(file, content);
  const list = isObject(v) ? v[key] : v;
  if (!Array.isArray(list) || !list.every(isObject))
    throw new InputError(`${file} should hold a list, or an object with "${key}".`);
  return list;
}
function attributes(v) {
  let parsed = v;
  if (typeof v === "string") {
    try {
      parsed = JSON.parse(v);
    } catch {
      return {};
    }
  }
  return isObject(parsed) ? parsed : {};
}
function readWorkflows(file, content) {
  const v = parseJson(file, content);
  if (isObject(v) && "task_routing" in v)
    return [{ sid: file, friendlyName: file, configuration: JSON.stringify(v) }];
  const list = isObject(v) && Array.isArray(v.workflows) ? v.workflows : Array.isArray(v) ? v : [v];
  if (list.length === 0) throw new InputError(`${file} holds no workflow.`);
  return list.map((w, i) => {
    const c = isObject(w) ? w.configuration : void 0;
    if (!isObject(w) || typeof c !== "string" && !isObject(c))
      throw new InputError(
        `${file} is not a workflow: it needs "task_routing", or a "configuration" that holds it.`
      );
    return {
      sid: `${file}#${i}`,
      friendlyName: text(w, "friendlyName") || file,
      configuration: typeof c === "string" ? c : JSON.stringify(c)
    };
  });
}
function readQueues(file, content) {
  return items(file, content, "task_queues").map((q) => ({
    sid: text(q, "sid"),
    friendlyName: text(q, "friendlyName"),
    targetWorkers: text(q, "targetWorkers"),
    maxReservedWorkers: 1,
    taskOrder: "FIFO"
  }));
}
function readWorkers(file, content) {
  return items(file, content, "workers").map((w) => ({
    sid: text(w, "sid"),
    friendlyName: text(w, "friendlyName"),
    activitySid: text(w, "activitySid"),
    activityName: text(w, "activityName"),
    attributes: attributes(w.attributes)
  }));
}

// src/output.ts
function lineOf(content, f) {
  const name = /"(.*)"/.exec(f.location)?.[1];
  for (const wanted of [f.expression, name, f.workflow?.friendlyName]) {
    if (!wanted) continue;
    const once = JSON.stringify(wanted).slice(1, -1);
    const twice = JSON.stringify(once).slice(1, -1);
    for (const needle of [once, twice]) {
      const at = content.indexOf(needle);
      if (at >= 0) return content.slice(0, at).split("\n").length;
    }
  }
  return null;
}
var plain = (s) => (
  // eslint-disable-next-line no-control-regex
  s.replace(/[\u0000-\u001f\u007f-\u009f]+/g, " ")
);
var LABEL = { error: "error", warning: "warning", info: "note" };
var count = (n, one) => `${n} ${one}${n === 1 ? "" : "s"}`;
function toText(findings, report) {
  const blocks = findings.map((f) => {
    const guess = f.certainty === "possible" && f.severity !== "info" ? "possible " : "";
    const where = f.line === null ? f.file : `${f.file}:${f.line}`;
    return [
      `${where}  ${guess}${LABEL[f.severity]}  ${f.location}`,
      `  ${f.message}`,
      ...f.expression ? [`  > ${f.expression}`] : [],
      ...f.hint ? [`  ${f.hint}`] : []
    ].map((l) => /^\s*/.exec(l)?.[0] + plain(l.trimStart())).join("\n");
  });
  const n = (s) => findings.filter((f) => f.severity === s).length;
  const summary = `Checked ${count(report.workflowCount, "workflow")}: ${count(n("error"), "error")}, ${count(n("warning"), "warning")}, ${count(n("info"), "note")}.`;
  return [...blocks, summary].join("\n\n") + "\n";
}
function toJson(findings, report) {
  return JSON.stringify({ ...report, findings }, null, 2) + "\n";
}
var data = (s) => s.replace(/%/g, "%25").replace(/\r/g, "%0D").replace(/\n/g, "%0A");
var property = (s) => data(s).replace(/:/g, "%3A").replace(/,/g, "%2C");
function toGitHub(findings) {
  return findings.map((f) => {
    const level = { error: "error", warning: "warning", info: "notice" }[f.severity];
    const line = f.line === null ? "" : `,line=${f.line}`;
    const message = [f.message, f.hint].filter(Boolean).join("\n");
    return `::${level} file=${property(f.file)}${line},title=${property(f.location)}::${data(message)}
`;
  }).join("");
}

// src/cli.ts
var HELP = `Finds mistakes in Twilio TaskRouter workflow files. Reads files only: no Twilio account needed.

Usage: routing-check [options] <workflow.json> [more.json ...]

A workflow file holds {"task_routing": ...}, or a workflow as the Twilio CLI or API returns it.

Options:
  --queues <file>    Task queues, to also check that queues exist and fit their steps
  --workers <file>   Workers, to also find rules nobody matches and likely misspellings
  --strict           Fail on warnings too
  --json             Write the findings as JSON
  --help             Show this text

Exit code: 0 nothing to fix, 1 problems found, 2 a file or option can't be used.
`;
function parseArgs(args) {
  const o = { files: [], strict: false, json: false, help: false };
  let onlyFiles = false;
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (onlyFiles || !a.startsWith("-")) o.files.push(a);
    else if (a === "--") onlyFiles = true;
    else if (a === "--strict") o.strict = true;
    else if (a === "--json") o.json = true;
    else if (a === "--help" || a === "-h") o.help = true;
    else if (a === "--queues" || a === "--workers") {
      const file = args[++i];
      if (!file) throw new InputError(`${a} needs a file.`);
      o[a === "--queues" ? "queues" : "workers"] = file;
    } else throw new InputError(`Unknown option ${a}. See --help.`);
  }
  return o;
}
function run(args, io) {
  try {
    const o = parseArgs(args);
    if (o.help) {
      io.out(HELP);
      return 0;
    }
    if (o.files.length === 0) throw new InputError("Name at least one workflow file. See --help.");
    const contents = /* @__PURE__ */ new Map();
    const read = (file) => {
      let content = contents.get(file);
      if (content === void 0) {
        try {
          content = io.read(file);
        } catch (e) {
          throw new InputError(`Cannot read ${file}: ${e.message}`);
        }
        contents.set(file, content);
      }
      return content;
    };
    const source = /* @__PURE__ */ new Map();
    const workflows = [...new Set(o.files)].flatMap((file) => {
      const found = readWorkflows(file, read(file));
      found.forEach((w) => source.set(w.sid, file));
      return found;
    });
    const report = lint({
      workflows,
      queues: o.queues ? readQueues(o.queues, read(o.queues)) : [],
      workers: o.workers ? readWorkers(o.workers, read(o.workers)) : [],
      activities: [],
      taskAttributes: [],
      unknown: { queues: !o.queues, activities: true }
    });
    const findings = report.findings.map((f) => {
      const file = (f.workflow && source.get(f.workflow.sid)) ?? o.queues ?? "";
      const line = lineOf(contents.get(file) ?? "", f);
      const crowded = workflows.filter((w) => source.get(w.sid) === file).length > 1;
      const location = f.workflow && crowded ? `Workflow "${f.workflow.friendlyName}", ${f.location.replace(/^[A-Z]/, (c) => c.toLowerCase())}` : f.location;
      return { ...f, location, file, line };
    });
    io.out(o.json ? toJson(findings, report) : toText(findings, report));
    if (!o.json && io.env.GITHUB_ACTIONS === "true") io.out(toGitHub(findings));
    const bad = findings.some(
      (f) => f.severity === "error" || o.strict && f.severity === "warning"
    );
    return bad ? 1 : 0;
  } catch (e) {
    if (!(e instanceof InputError)) throw e;
    io.err(`routing-check: ${e.message}
`);
    return 2;
  }
}

// src/main.ts
process.exitCode = run(process.argv.slice(2), {
  read: (file) => (0, import_node_fs.readFileSync)(file, "utf8"),
  out: (text2) => void process.stdout.write(text2),
  err: (text2) => void process.stderr.write(text2),
  env: process.env
});
