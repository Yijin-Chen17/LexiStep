import assert from 'node:assert/strict';
import test from 'node:test';
import { calculatorKey, createCalculator } from '../client/src/gre/practice/math.ts';

function enter(sequence) {
  const calculator = createCalculator();
  for (const key of sequence) calculator.press(key);
  return calculator;
}

test('calculator applies multiplication and division before addition and subtraction', () => {
  const result = enter('12+3*4-6/2=');
  assert.equal(result.expression, '12 + 3 × 4 − 6 ÷ 2 =');
  assert.equal(result.display, '21');
  assert.equal(enter('24/4/3=').display, '2');
  assert.equal(enter('2*3+4*5=').display, '26');
  assert.equal(enter('8/2*3=').display, '12');
});

test('calculator supports decimal input, signs, square roots and chaining a previous result', () => {
  assert.equal(enter('.5+.25=').display, '0.75');
  assert.equal(enter('1..5+0.1=').display, '1.6');
  assert.equal(enter('0.3-0.1*3=').display, '0');
  assert.equal(enter('-3*4=').display, '-12');
  assert.equal(enter('2*-3=').display, '-6');
  assert.equal(enter('12/4±=').display, '-3');
  assert.equal(enter('2+9√=').display, '5');
  assert.equal(enter('16√+2=').display, '6');
  assert.equal(enter('1/3=*3=').display, '1');
  assert.equal(enter('3+2=7').display, '7');
});

test('calculator allows correcting entries, replacing operators, and clearing a calculation', () => {
  const result = enter('84+');
  assert.equal(result.canRecord, false);
  result.press('Backspace');
  assert.equal(result.display, '84');
  result.press('Backspace');
  assert.equal(result.display, '8');
  assert.equal(result.expression, '');
  assert.equal(enter('8+*2=').display, '16');
  assert.equal(enter('5*2C3=').display, '3');
  assert.equal(enter('1234567890123').display, '123456789012');
});

test('calculator preserves small terms when large numbers cancel on either side', () => {
  assert.equal(enter('999999999999+.001-999999999999=').display, '0.001');
  assert.equal(enter('.001-999999999999+999999999999=').display, '0.001');
  assert.equal(enter('999999999999-1/100000-999999999999=').display, '-0.00001');
  assert.equal(enter('0.1+0.2-0.3=').display, '0');
});

test('calculator reports domain errors and recovers without carrying invalid values forward', () => {
  for (const input of ['3/0=', '9±√']) {
    const result = enter(input);
    assert.ok(result.error);
    assert.equal(result.canRecord, false);
    assert.doesNotMatch(result.display, /NaN|Infinity/);
    result.press('7');
    assert.equal(result.error, false);
    assert.equal(result.canRecord, true);
    assert.equal(result.display, '7');
    assert.equal(result.expression, '');
  }
  assert.equal(enter('999999999999' + '*999999999999'.repeat(26) + '=').error, true);
});

test('calculator keyboard shortcuts accept only supported actions and leave dialog navigation alone', () => {
  assert.equal(enter(['2', '5', 'r', 'x', '2', 'Enter']).display, '10');
  assert.equal(enter(['8', 'F9', 'Delete']).display, '0');
  for (const key of ['Escape', 'Tab', 'Home', ' ', '12', '1+3', 'constructor']) {
    assert.equal(calculatorKey(key), null);
  }
});
