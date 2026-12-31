/** The two things Quill reads from the web: a page a caller asks to have read, and encyclopedia passages for open
 * questions. A caller's URL may only reach public addresses, checked at the moment of connecting. */
import { lookup } from "node:dns";
import http from "node:http";
import https from "node:https";
import { BlockList, isIP } from "node:net";

const AGENT = "quill-miner/0.1";

const blocked = new BlockList();
for (const [net, bits] of [["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16], ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15], ["224.0.0.0", 3]] as const)
  blocked.addSubnet(net, bits, "ipv4");

/** IPv4 outside the private ranges, or an IPv6 address in the global unicast block (mapped and tunnelled forms are not). */
export function isPublic(address: string): boolean {
  if (isIP(address) === 4) return !blocked.check(address, "ipv4");
  return isIP(address) === 6 && /^[23]/.test(address) && !/^200[12]:/i.test(address) && address[3] !== ":";
}

export interface Page {
  url: string;
  title: string;
  text: string;
}

export type ReadPage = (url: string) => Promise<Page>;

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };

export function readable(html: string): { title: string; text: string } {
  const decode = (s: string) => s.replace(/&(#x?[0-9a-f]+|\w+);/gi, (m, e: string) => {
    if (e[0] !== "#") return ENTITIES[e.toLowerCase()] ?? m;
    const n = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : Number(e.slice(1));
    return n <= 0x10ffff ? String.fromCodePoint(n) : m;
  });
  const title = decode(html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] ?? "").trim();
  const body = html.replace(/<(script|style|noscript|svg|head|nav|footer)\b[\s\S]*?<\/\1>/gi, " ").replace(/<!--[\s\S]*?-->/g, " ").replace(/<h[1-6]\b[^>]*>/gi, "\n# ").replace(/<\/(p|div|li|tr|h\d)>|<br\s*\/?>/gi, "\n").replace(/<[^>]+>/g, " ");
  return { title, text: decode(body).replace(/[ \t]+/g, " ").replace(/\s*\n\s*/g, "\n").trim() };
}

export const readPage: ReadPage = async (url) => {
  const deadline = AbortSignal.timeout(8_000);
  let next = new URL(url);
  for (let hop = 0; hop < 4; hop++) {
    const host = next.hostname.replace(/^\[|\]$/g, "");
    if (!/^https?:$/.test(next.protocol) || next.username || next.port || (isIP(host) && !isPublic(host))) throw new Error("that address cannot be read");
    const res = await new Promise<http.IncomingMessage>((resolve, reject) => {
      const req = (next.protocol === "https:" ? https : http).get(next, {
        signal: deadline,
        headers: { "user-agent": AGENT, accept: "text/html,text/plain" },
        lookup: (name, options, done) =>
          lookup(name, { ...options, all: true }, (error, found) => {
            if (error) return done(error, "", 4);
            if (!found.length || !found.every((a) => isPublic(a.address))) return done(new Error("that address is not public"), "", 4);
            if ((options as { all?: boolean }).all) return (done as (e: null, a: typeof found) => void)(null, found);
            done(null, found[0]!.address, found[0]!.family);
          }),
      }, resolve);
      req.on("error", reject);
    });
    const status = res.statusCode ?? 0;
    if (status >= 300 && status < 400 && res.headers.location) {
      res.resume();
      next = new URL(res.headers.location, next);
      continue;
    }
    if (status !== 200 || !/text\/|json|xml/i.test(res.headers["content-type"] ?? "text/")) {
      res.destroy();
      throw new Error(status === 200 ? "that address does not serve text" : `that address answered HTTP ${status}`);
    }
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of res) {
      chunks.push(chunk as Buffer);
      if ((size += (chunk as Buffer).length) > 500_000) break;
    }
    const raw = Buffer.concat(chunks).toString("utf8");
    const page = /html/i.test(res.headers["content-type"] ?? "") ? readable(raw) : { title: "", text: raw };
    return { url: next.href, title: page.title, text: page.text.slice(0, 20_000) };
  }
  throw new Error("that address redirects too often");
};

export type Search = (question: string) => Promise<Page[]>;

/** The opening sections of the three Wikipedia articles that best match; none if Wikipedia does not answer. */
export const searchEncyclopedia: Search = async (question) => {
  const query = new URLSearchParams({ action: "query", format: "json", generator: "search", gsrsearch: question.slice(0, 250), gsrlimit: "3", prop: "extracts|info", inprop: "url", exintro: "1", explaintext: "1", exlimit: "3" });
  try {
    const res = await fetch(`https://en.wikipedia.org/w/api.php?${query}`, { headers: { "user-agent": AGENT }, signal: AbortSignal.timeout(5_000) });
    const data: any = await res.json(); // eslint-disable-line @typescript-eslint/no-explicit-any
    return Object.values<any>(data?.query?.pages ?? {}) // eslint-disable-line @typescript-eslint/no-explicit-any
      .sort((a, b) => a.index - b.index)
      .filter((p) => p.extract)
      .map((p) => ({ title: String(p.title), url: String(p.fullurl), text: String(p.extract).slice(0, 2_500) }));
  } catch {
    return [];
  }
};
