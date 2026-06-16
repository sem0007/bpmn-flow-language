import { describe, expect, it } from 'vitest';
import { tokenize } from '../src/bfl/lexer';
import { parse } from '../src/bfl/parser';
import { resolve } from '../src/ir/model';
import { layout } from '../src/layout/layout';
import { emit } from '../src/bpmn/emit';
import { FIXTURE_NAMES, fixture } from './fixtures';

const FIXTURES = FIXTURE_NAMES;

describe.each(FIXTURES)('contract snapshots — %s', (name) => {
  const src = fixture(name);

  it('Token[]', () => {
    expect(tokenize(src)).toMatchSnapshot();
  });
  it('AST', () => {
    expect(parse(tokenize(src))).toMatchSnapshot();
  });
  it('IR', () => {
    expect(resolve(parse(tokenize(src)))).toMatchSnapshot();
  });
  it('Geometry', () => {
    expect(layout(resolve(parse(tokenize(src))))).toMatchSnapshot();
  });
  it('XML', async () => {
    const ir = resolve(parse(tokenize(src)));
    expect(await emit(ir, layout(ir))).toMatchSnapshot();
  });
});
