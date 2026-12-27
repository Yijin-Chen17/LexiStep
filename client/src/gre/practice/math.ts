const symbols = { '+': '+', '-': '−', '*': '×', '/': '÷' } as const;
type Operator = keyof typeof symbols;
interface Step { value: number; operator: Operator }

function format(value: number) {
  return String(Number(value.toPrecision(12)));
}

// Finish each product before adding it to the running total. Only numbers and
// the four explicit operators enter the calculation.
function calculate(steps: Step[], last: number) {
  let sum = 0;
  let correction = 0;
  let smallest = Infinity;
  // Neumaier summation preserves a small term between two large opposite terms.
  function add(value: number) {
    if (value) smallest = Math.min(smallest, Math.abs(value));
    const total = sum + value;
    correction += Math.abs(sum) >= Math.abs(value) ? (sum - total) + value : (value - total) + sum;
    sum = total;
  }
  let term = steps[0]?.value ?? last;
  for (const [i, step] of steps.entries()) {
    const right = steps[i + 1]?.value ?? last;
    switch (step.operator) {
      case '+':
      case '-':
        add(term);
        term = step.operator === '+' ? right : -right;
        break;
      case '*': term *= right; break;
      case '/':
        if (!right) return '除数不能为 0';
        term /= right;
        break;
    }
  }
  add(term);
  const total = sum + correction;
  return Math.abs(total) < Number.EPSILON * smallest * 8 ? 0 : total;
}

export function calculatorKey(key: string) {
  switch (key) {
    case 'Enter': return '=';
    case 'Delete': case 'c': return 'C';
    case 'r': case 'R': return '√';
    case 'F9': return '±';
    case 'x': case 'X': return '*';
    case ',': return '.';
    case 'Backspace': return key;
    default: return /^[0-9.+*/=±√C-]$/.test(key) ? key : null;
  }
}

export function createCalculator() {
  const steps: Step[] = [];
  let entry = '0';
  let history = '';
  let state: 'editing' | 'waiting' | 'result' | 'error' = 'editing';

  function reset() {
    steps.length = 0;
    entry = '0';
    history = '';
    state = 'editing';
  }

  function prefix() {
    return steps.map(({ value, operator }) => `${format(value)} ${symbols[operator]}`).join(' ');
  }

  function result(value: string | number) {
    if (typeof value === 'number' && Number.isFinite(value)) {
      entry = String(value);
      state = 'result';
    } else {
      entry = typeof value === 'string' ? value : '结果超出计算范围';
      state = 'error';
    }
  }

  function press(input: string) {
    const key = calculatorKey(input);
    if (!key) return;
    if (key === 'C') return reset();
    if (state === 'error') {
      if (!/^[0-9.]$/.test(key) && key !== 'Backspace') return;
      reset();
    }
    if (/^[0-9.]$/.test(key)) {
      if (state !== 'editing') entry = '0';
      state = 'editing';
      history = '';
      if (key === '.') {
        if (!entry.includes('.')) entry += '.';
      } else if (entry.replace(/\D/g, '').length < 12) {
        entry = entry.replace(/^(-?)0$/, '$1') + key;
      }
    } else if (key === 'Backspace') {
      history = '';
      if (state === 'waiting') entry = String(steps.pop()!.value);
      else if (state === 'result') entry = '0';
      else entry = entry.slice(0, -1) || '0';
      if (entry === '-') entry = '0';
      state = entry.includes('e') ? 'result' : 'editing';
    } else if (key === '±' || (key === '-' && (
      (state === 'editing' && entry === '0' && !steps.length) ||
      (state === 'waiting' && ['*', '/'].includes(steps[steps.length - 1].operator))
    ))) {
      history = '';
      if (state === 'waiting') state = 'editing';
      entry = entry.startsWith('-') ? entry.slice(1) : '-' + entry;
    } else if (key === '√') {
      if (state === 'waiting') return;
      const value = Number(entry);
      history = steps.length ? '' : `√(${format(value)}) =`;
      result(value < 0 ? '负数不能开平方' : Math.sqrt(value));
    } else if (key === '=') {
      if (!steps.length || state === 'waiting') return;
      history = `${prefix()} ${format(Number(entry))} =`;
      result(calculate(steps, Number(entry)));
      steps.length = 0;
    } else if (Object.hasOwn(symbols, key)) {
      history = '';
      const operator = key as Operator;
      if (state === 'waiting') steps[steps.length - 1].operator = operator;
      else steps.push({ value: Number(entry), operator });
      state = 'waiting';
      entry = '0';
    }
  }

  return {
    press,
    get display() { return state === 'result' ? format(Number(entry)) : entry; },
    get expression() { return history || prefix(); },
    get error() { return state === 'error'; },
    get canRecord() { return state !== 'waiting' && state !== 'error'; },
  };
}
