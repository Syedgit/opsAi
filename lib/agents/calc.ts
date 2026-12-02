/**
 * Arithmetic for the chat agent: numbers, + - * /, parentheses. No eval — anything else is rejected.
 * "$1,234.50" and "12%" are accepted as 1234.5 and 0.12.
 */

type Token = { kind: 'num'; value: number } | { kind: 'op'; value: '+' | '-' | '*' | '/' | '(' | ')' };

function tokenize(expression: string): Token[] {
  const src = expression.replace(/\$/g, '').replace(/(\d),(?=\d{3}\b)/g, '$1');
  const tokens: Token[] = [];
  let i = 0;
  while (i < src.length) {
    const ch = src[i];
    if (/\s/.test(ch)) {
      i += 1;
      continue;
    }
    if ('+-*/()'.includes(ch)) {
      tokens.push({ kind: 'op', value: ch as '+' });
      i += 1;
      continue;
    }
    const m = src.slice(i).match(/^\d+(?:\.\d+)?|^\.\d+/);
    if (!m) throw new Error(`Unexpected "${ch}"`);
    let value = Number(m[0]);
    i += m[0].length;
    if (src[i] === '%') {
      value /= 100;
      i += 1;
    }
    tokens.push({ kind: 'num', value });
  }
  return tokens;
}

/** Evaluates the expression; throws on anything that is not plain arithmetic. */
export function evaluateArithmetic(expression: string): number {
  if (expression.length > 300) throw new Error('Expression too long');
  const tokens = tokenize(expression);
  let pos = 0;

  const peek = () => tokens[pos];
  const isOp = (v: string) => peek()?.kind === 'op' && peek()?.value === v;

  function primary(): number {
    const t = peek();
    if (!t) throw new Error('Unexpected end');
    if (t.kind === 'num') {
      pos += 1;
      return t.value;
    }
    if (t.value === '-') {
      pos += 1;
      return -primary();
    }
    if (t.value === '+') {
      pos += 1;
      return primary();
    }
    if (t.value === '(') {
      pos += 1;
      const v = sum();
      if (!isOp(')')) throw new Error('Missing )');
      pos += 1;
      return v;
    }
    throw new Error(`Unexpected "${t.value}"`);
  }

  function product(): number {
    let v = primary();
    while (isOp('*') || isOp('/')) {
      const op = (tokens[pos] as { value: string }).value;
      pos += 1;
      const rhs = primary();
      if (op === '/' && rhs === 0) throw new Error('Division by zero');
      v = op === '*' ? v * rhs : v / rhs;
    }
    return v;
  }

  function sum(): number {
    let v = product();
    while (isOp('+') || isOp('-')) {
      const op = (tokens[pos] as { value: string }).value;
      pos += 1;
      const rhs = product();
      v = op === '+' ? v + rhs : v - rhs;
    }
    return v;
  }

  const result = sum();
  if (pos !== tokens.length) throw new Error('Unexpected input after expression');
  if (!Number.isFinite(result)) throw new Error('Result is not a number');
  return result;
}
