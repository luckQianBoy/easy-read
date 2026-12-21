import { selectAll, selectOne } from 'css-select';
import { type AnyNode, type Document, type Element, isTag } from 'domhandler';
import { getInnerHTML, textContent } from 'domutils';
import { parseDocument } from 'htmlparser2';

function normalizeSelector(query: string, scoped: boolean): string {
  const trimmed = (query ?? '').trim();
  if (!trimmed) return '';
  if (scoped && trimmed.startsWith('>')) {
    return `:scope ${trimmed}`;
  }
  return trimmed;
}

function safeSelectOne(query: string, root: Document | Element, scoped: boolean): Element | null {
  const sel = normalizeSelector(query, scoped);
  if (!sel) return null;
  try {
    const match = selectOne(sel, root, scoped ? { context: root } : undefined);
    return match && isTag(match) ? match : null;
  } catch {
    return null;
  }
}

function safeSelectAll(query: string, root: Document | Element, scoped: boolean): Element[] {
  const sel = normalizeSelector(query, scoped);
  if (!sel) return [];
  try {
    const matches = selectAll(sel, root, scoped ? { context: root } : undefined);
    return matches.filter(isTag);
  } catch {
    return [];
  }
}

export class VeneraHtmlNode {
  private readonly node: AnyNode;

  constructor(node: AnyNode) {
    this.node = node;
  }

  get text(): string {
    return textContent(this.node) ?? '';
  }

  get type(): 'text' | 'element' | 'comment' | 'document' | 'unknown' {
    switch (this.node.type) {
      case 'text':
        return 'text';
      case 'tag':
      case 'script':
      case 'style':
        return 'element';
      case 'comment':
        return 'comment';
      case 'root':
        return 'document';
      default:
        return 'unknown';
    }
  }

  toElement(): VeneraHtmlElement | null {
    return isTag(this.node) ? new VeneraHtmlElement(this.node) : null;
  }
}

export class VeneraHtmlElement {
  private readonly el: Element;

  constructor(el: Element) {
    this.el = el;
  }

  get text(): string {
    return textContent(this.el) ?? '';
  }

  get attributes(): Record<string, string> {
    return { ...(this.el.attribs ?? {}) };
  }

  querySelector(query: string): VeneraHtmlElement | null {
    const match = safeSelectOne(query, this.el, true);
    return match ? new VeneraHtmlElement(match) : null;
  }

  querySelectorAll(query: string): VeneraHtmlElement[] {
    return safeSelectAll(query, this.el, true).map((n) => new VeneraHtmlElement(n));
  }

  get children(): VeneraHtmlElement[] {
    return (this.el.children ?? []).filter(isTag).map((n) => new VeneraHtmlElement(n));
  }

  get nodes(): VeneraHtmlNode[] {
    return (this.el.children ?? []).map((n) => new VeneraHtmlNode(n));
  }

  get innerHTML(): string {
    return getInnerHTML(this.el) ?? '';
  }

  get parent(): VeneraHtmlElement | null {
    const p = this.el.parent;
    return p && isTag(p) ? new VeneraHtmlElement(p) : null;
  }

  get classNames(): string[] {
    const cls = this.el.attribs?.class ?? '';
    return cls
      .split(/\s+/)
      .map((s) => s.trim())
      .filter(Boolean);
  }

  get id(): string | null {
    return this.el.attribs?.id ?? null;
  }

  get localName(): string {
    return this.el.name ?? '';
  }

  get previousElementSibling(): VeneraHtmlElement | null {
    let cur = this.el.prev;
    while (cur) {
      if (isTag(cur)) return new VeneraHtmlElement(cur);
      cur = cur.prev;
    }
    return null;
  }

  get nextElementSibling(): VeneraHtmlElement | null {
    let cur = this.el.next;
    while (cur) {
      if (isTag(cur)) return new VeneraHtmlElement(cur);
      cur = cur.next;
    }
    return null;
  }
}

export class VeneraHtmlDocument {
  private readonly doc: Document;

  constructor(html: string) {
    this.doc = parseDocument(String(html ?? ''));
  }

  querySelector(query: string): VeneraHtmlElement | null {
    const match = safeSelectOne(query, this.doc, false);
    return match ? new VeneraHtmlElement(match) : null;
  }

  querySelectorAll(query: string): VeneraHtmlElement[] {
    return safeSelectAll(query, this.doc, false).map((n) => new VeneraHtmlElement(n));
  }

  getElementById(id: string): VeneraHtmlElement | null {
    if (!id) return null;
    const escaped = id.replace(/([ #;?%&,.+*~':"!^$[\]()=>|/@])/g, '\\$1');
    return this.querySelector(`#${escaped}`);
  }

  dispose(): void {
    // Garbage-collected automatically in JS runtime
  }
}
