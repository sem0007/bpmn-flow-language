import { describe, expect, it } from 'vitest';
import BpmnModdle from 'bpmn-moddle';
import { tokenize } from '../src/bfl/lexer';
import { parse } from '../src/bfl/parser';
import { resolve } from '../src/ir/model';
import { layout } from '../src/layout/layout';
import { emit } from '../src/bpmn/emit';
import { FIXTURE_NAMES, fixture, type FixtureName } from './fixtures';

const FIXTURES = FIXTURE_NAMES;

const xmlOf = async (name: FixtureName): Promise<string> => {
  const ir = resolve(parse(tokenize(fixture(name))));
  return emit(ir, layout(ir));
};

describe.each(FIXTURES)('emit — %s', (name) => {
  it('re-parses via bpmn-moddle.fromXML without errors or warnings', async () => {
    const xml = await xmlOf(name);
    const moddle = new BpmnModdle();
    const { warnings } = await moddle.fromXML(xml);
    expect(warnings).toEqual([]);
  });

  it('is byte-identical on repeat (determinism)', async () => {
    const a = await xmlOf(name);
    const b = await xmlOf(name);
    expect(a).toBe(b);
  });
});

describe('emit — structure on the canonical example', () => {
  it('produces the expected semantic backbone', async () => {
    const src = [
      'flow LR',
      'pool org "Organization"',
      '  lane sales "Sales"',
      '  lane mgmt  "Management"',
      'pool cust "Client" :blackbox',
      '',
      'sales.start(Request) --> mgmt.check{Approve?}',
      'mgmt.check -->|yes| sales.do[Do the work] --> sales.fin(Done)',
      'mgmt.check -->|no|  sales.rej(Rejected):terminate',
      'sales.do -.->|notification| cust.n',
    ].join('\n');
    const ir = resolve(parse(tokenize(src)));
    const xml = await emit(ir, layout(ir));
    expect(xml).toContain('<bpmn:participant id="org" name="Organization" processRef="Process_org"');
    expect(xml).toContain('<bpmn:participant id="cust" name="Client"');
    expect(xml).toContain('<bpmn:messageFlow id="f5" name="notification" sourceRef="sales.do" targetRef="cust"');
    expect(xml).toContain('<bpmn:exclusiveGateway id="mgmt.check" name="Approve?"');
    expect(xml).toContain('<bpmn:terminateEventDefinition');
  });
});
