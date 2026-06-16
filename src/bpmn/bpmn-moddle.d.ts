// Minimal ambient typings for bpmn-moddle (no bundled types).
declare module 'bpmn-moddle' {
  export interface ModdleElement {
    $type: string;
    [key: string]: unknown;
  }

  export interface ToXMLResult {
    xml: string;
  }
  export interface FromXMLResult {
    rootElement: ModdleElement;
    warnings: unknown[];
  }

  export default class BpmnModdle {
    constructor(options?: Record<string, unknown>);
    create(type: string, attrs?: Record<string, unknown>): ModdleElement;
    toXML(
      element: ModdleElement,
      options?: { format?: boolean; preamble?: boolean },
    ): Promise<ToXMLResult>;
    fromXML(xml: string, typeName?: string): Promise<FromXMLResult>;
  }
}
