import { S3RestError } from "./s3-sigv4";

/**
 * Minimal XML for the S3 REST protocol: a serializer for responses and a strict,
 * non-validating parser for request documents. No DTDs or entity expansion.
 */

export const S3_NS = "http://s3.amazonaws.com/doc/2006-03-01/";

export function escapeXml(value: string | number | boolean): string {
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

/**
 * A value tree: objects become elements, arrays repeat the element, null/undefined are
 * skipped. "@attrs" holds attributes and "#text" text content of an element.
 */
export type XmlValue = string | number | boolean | null | undefined | XmlObject | XmlValue[];
export type XmlObject = { [name: string]: XmlValue };

function render(name: string, value: XmlValue): string {
  if (value === null || value === undefined) return "";
  if (Array.isArray(value)) return value.map((v) => render(name, v)).join("");
  if (typeof value === "object") {
    const attrs = value["@attrs"] as XmlObject | undefined;
    const attrText = attrs
      ? Object.entries(attrs)
          .map(([k, v]) => ` ${k}="${escapeXml(String(v))}"`)
          .join("")
      : "";
    const text = value["#text"];
    const inner =
      (text !== undefined && text !== null ? escapeXml(text as string) : "") +
      Object.entries(value)
        .filter(([k]) => k !== "@attrs" && k !== "#text")
        .map(([k, v]) => render(k, v))
        .join("");
    return `<${name}${attrText}>${inner}</${name}>`;
  }
  return `<${name}>${escapeXml(value)}</${name}>`;
}

/** Serialize one root element with the S3 namespace (pass xmlns: false to omit it). */
export function toXml(root: string, value: XmlObject, xmlns: boolean | string = true): string {
  const withNs: XmlObject = xmlns
    ? {
        ...value,
        "@attrs": {
          xmlns: typeof xmlns === "string" ? xmlns : S3_NS,
          ...((value["@attrs"] as XmlObject | undefined) ?? {}),
        },
      }
    : value;
  return `<?xml version="1.0" encoding="UTF-8"?>\n${render(root, withNs)}`;
}

export type XmlNode = { name: string; attrs: Record<string, string>; children: XmlNode[]; text: string };

function decodeEntities(text: string) {
  if (/&(?!(?:#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos);)/.test(text)) throw malformed();
  return text.replace(/&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos);/g, (_m, e: string) => {
    if (e === "amp") return "&";
    if (e === "lt") return "<";
    if (e === "gt") return ">";
    if (e === "quot") return '"';
    if (e === "apos") return "'";
    const code = e.startsWith("#x") ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
    if (!(code === 9 || code === 10 || code === 13 || (code >= 0x20 && code <= 0xd7ff) || (code >= 0xe000 && code <= 0xfffd) || (code >= 0x10000 && code <= 0x10ffff))) throw malformed();
    return String.fromCodePoint(code);
  });
}

const malformed = () =>
  new S3RestError(
    "MalformedXML",
    "The XML you provided was not well-formed or did not validate against our published schema.",
    400,
  );

/** Parse a request document. Namespace prefixes are stripped from element names. */
export function parseXml(input: string | Buffer): XmlNode {
  const text = typeof input === "string" ? input : input.toString("utf8");
  if (/<!DOCTYPE|<!ENTITY/i.test(text)) throw malformed();
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(text)) throw malformed();
  let i = 0;
  const skip = () => {
    for (;;) {
      while (i < text.length && /\s/.test(text[i])) i++;
      if (text.startsWith("<?", i)) {
        const end = text.indexOf("?>", i);
        if (end < 0) throw malformed();
        i = end + 2;
      } else if (text.startsWith("<!--", i)) {
        const end = text.indexOf("-->", i);
        if (end < 0) throw malformed();
        i = end + 3;
      } else return;
    }
  };
  const localName = (n: string) => n.slice(n.indexOf(":") + 1);
  function element(depth: number): XmlNode {
    if (depth > 64 || text[i] !== "<") throw malformed();
    let close = i + 1, quote = "";
    for (; close < text.length; close++) {
      const c = text[close];
      if (quote) { if (c === quote) quote = ""; }
      else if (c === '"' || c === "'") quote = c;
      else if (c === ">") break;
      else if (c === "<") throw malformed();
    }
    if (close >= text.length || quote) throw malformed();
    const tag = text.slice(i + 1, close);
    i = close + 1;
    const selfClosing = tag.endsWith("/");
    const body = selfClosing ? tag.slice(0, -1) : tag;
    const nameMatch = /^([A-Za-z_][\w.:-]*)/.exec(body);
    if (!nameMatch) throw malformed();
    const node: XmlNode = { name: localName(nameMatch[1]), attrs: {}, children: [], text: "" };
    let attributes = body.slice(nameMatch[1].length);
    const names = new Set<string>();
    while (attributes.trim()) {
      const m = /^\s+([A-Za-z_][\w.:-]*)\s*=\s*("([^"<]*)"|'([^'<]*)')/.exec(attributes);
      if (!m || names.has(m[1])) throw malformed();
      names.add(m[1]);
      node.attrs[localName(m[1])] = decodeEntities(m[3] ?? m[4] ?? "");
      attributes = attributes.slice(m[0].length);
    }
    if (selfClosing) return node;
    let content = "";
    for (;;) {
      if (i >= text.length) throw malformed();
      if (text.startsWith("</", i)) {
        const end = text.indexOf(">", i);
        if (end < 0 || text.slice(i + 2, end).trim() !== nameMatch[1]) throw malformed();
        i = end + 1;
        node.text = node.children.length ? content.trim() : content;
        return node;
      }
      if (text.startsWith("<!--", i)) {
        const end = text.indexOf("-->", i);
        if (end < 0) throw malformed();
        i = end + 3;
        continue;
      }
      if (text.startsWith("<![CDATA[", i)) {
        const end = text.indexOf("]]>", i);
        if (end < 0) throw malformed();
        content += text.slice(i + 9, end);
        i = end + 3;
        continue;
      }
      if (text[i] === "<") {
        node.children.push(element(depth + 1));
        continue;
      }
      const next = text.indexOf("<", i);
      if (next < 0) throw malformed();
      content += decodeEntities(text.slice(i, next));
      i = next;
    }
  }
  skip();
  if (i >= text.length) throw malformed();
  const root = element(0);
  skip();
  if (i < text.length) throw malformed();
  return root;
}

/** First child with this name. */
export const child = (node: XmlNode | undefined, name: string) => node?.children.find((c) => c.name === name);
/** All children with this name. */
export const children = (node: XmlNode | undefined, name: string) =>
  node?.children.filter((c) => c.name === name) ?? [];
/** Text of the first child with this name, or undefined. */
export const textOf = (node: XmlNode | undefined, name: string) => child(node, name)?.text;
