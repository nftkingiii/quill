import assert from "node:assert/strict";
import { test } from "node:test";
import { isPublic, readable, readPage } from "../src/web.ts";

test("only public addresses may be read", async () => {
  for (const a of ["127.0.0.1", "10.1.2.3", "169.254.169.254", "192.168.1.1", "100.64.0.1", "::1", "::ffff:127.0.0.1", "fd00::1", "fe80::1", "2002:7f00:1::"]) assert.equal(isPublic(a), false, a);
  for (const a of ["8.8.8.8", "2606:4700::1111"]) assert.equal(isPublic(a), true, a);
  for (const u of ["http://127.0.0.1/", "http://[::1]/", "http://localhost/", "file:///etc/passwd", "http://example.com:8080/", "http://2130706433/"])
    await assert.rejects(readPage(u), Error, u);
});

test("a page is reduced to its words", () => {
  assert.deepEqual(readable("<html><head><title>A &amp; B</title></head><body><script>x()</script><p>One</p><p>Two&#33;</p></body></html>"), { title: "A & B", text: "One\nTwo!" });
  assert.deepEqual(readable("<h2 class=x>Head</h2><p>Body</p>"), { title: "", text: "# Head\nBody" });
});
