import { afterEach, describe, expect, it } from "vitest";
import { assertSafeUrl, isPrivateAddress, safeFetch } from "@/lib/checks/safe-url";

afterEach(() => {
  delete process.env.ALLOW_PRIVATE_URLS;
});

describe("isPrivateAddress", () => {
  it.each([
    "127.0.0.1", "10.1.2.3", "172.16.0.1", "172.31.255.255", "192.168.1.1", "169.254.169.254",
    "100.64.0.1", "0.0.0.0", "224.0.0.1", "::1", "::", "fc00::1", "fd12:3456::1", "fe80::1",
    "::ffff:127.0.0.1", "::ffff:10.0.0.1", "::ffff:7f00:1", "64:ff9b::a00:1", "2002:7f00:1::",
  ])("blocks %s", (ip) => expect(isPrivateAddress(ip)).toBe(true));

  it.each(["8.8.8.8", "1.1.1.1", "172.32.0.1", "93.184.216.34", "2606:4700:4700::1111", "::ffff:8.8.8.8"])(
    "allows %s",
    (ip) => expect(isPrivateAddress(ip)).toBe(false),
  );
});

describe("assertSafeUrl", () => {
  it.each([
    "http://localhost/", "http://127.0.0.1:5432/", "http://[::1]/", "http://169.254.169.254/latest/meta-data",
    "http://192.168.0.1/admin", "http://2130706433/", "http://0x7f.1/", "ftp://example.com/", "file:///etc/passwd",
    "https://user:pass@example.com/", "not a url",
  ])("rejects %s", async (url) => {
    await expect(assertSafeUrl(url)).rejects.toThrow();
  });

  it("allows localhost only when explicitly enabled", async () => {
    process.env.ALLOW_PRIVATE_URLS = "1";
    await expect(assertSafeUrl("http://127.0.0.1:3000/")).resolves.toBeTruthy();
  });
});

describe("safeFetch", () => {
  it("refuses to connect to a private address", async () => {
    await expect(safeFetch("http://127.0.0.1:9/")).rejects.toThrow(/private or internal/);
  });
});
