const { isFromWindow } = require("./ipcSender");

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);
const MAX_RESPONSE_BYTES = 16 * 1024 * 1024;
const DEFAULT_TIMEOUT_MS = 30_000;
const ALLOWED_METHODS = new Set(["GET", "POST", "PUT", "DELETE", "HEAD", "PATCH"]);

function isStrictOfflineMode() {
  return process.env.OPENWHISPR_STRICT_OFFLINE !== "0";
}

function isLoopbackHost(hostname) {
  return LOOPBACK_HOSTS.has((hostname || "").toLowerCase());
}

function validateProviderUrl(rawUrl, { strictOffline = isStrictOfflineMode() } = {}) {
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error("Invalid provider URL");
  }
  if (parsed.username || parsed.password) {
    throw new Error("Credentials in provider URL are not allowed");
  }
  const loopback = isLoopbackHost(parsed.hostname);
  if (parsed.protocol === "https:") {
    if (strictOffline && !loopback) {
      throw Object.assign(
        new Error("External network requests are blocked in Strict Offline Mode"),
        {
          code: "STRICT_OFFLINE_BLOCKED",
        }
      );
    }
    return parsed;
  }
  if (parsed.protocol === "http:" && loopback) {
    return parsed;
  }
  throw new Error("Only HTTPS or loopback HTTP provider URLs are allowed");
}

function sanitizeHeaders(rawHeaders) {
  const headers = {};
  if (!rawHeaders || typeof rawHeaders !== "object") return headers;
  for (const [k, v] of Object.entries(rawHeaders)) {
    const key = String(k).trim();
    if (!key) continue;
    const lower = key.toLowerCase();
    // Never forward browser cookie/origin headers from the renderer.
    if (lower === "cookie" || lower === "origin" || lower === "host") continue;
    headers[key] = String(v);
  }
  return headers;
}

async function readBoundedBody(response, maxBytes = MAX_RESPONSE_BYTES) {
  const contentLength = Number(response.headers.get("content-length"));
  if (Number.isFinite(contentLength) && contentLength > maxBytes) {
    throw new Error("Provider response exceeded size limit");
  }
  if (!response.body) {
    return await response.text();
  }
  const reader = response.body.getReader();
  const chunks = [];
  let total = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        throw new Error("Provider response exceeded size limit");
      }
      chunks.push(Buffer.from(value));
    }
    return Buffer.concat(chunks, total).toString("utf8");
  } finally {
    reader.releaseLock();
  }
}

function buildBody(request) {
  if (request.bodyText !== undefined && request.bodyText !== null) {
    return String(request.bodyText);
  }
  if (Array.isArray(request.formParts)) {
    const form = new FormData();
    for (const part of request.formParts) {
      if (!part || typeof part.name !== "string") continue;
      if (part.bytes instanceof ArrayBuffer || ArrayBuffer.isView(part.bytes)) {
        const bytes =
          part.bytes instanceof ArrayBuffer
            ? part.bytes
            : part.bytes.buffer.slice(
                part.bytes.byteOffset,
                part.bytes.byteOffset + part.bytes.byteLength
              );
        const blob = new Blob([bytes], { type: part.contentType || "application/octet-stream" });
        form.append(part.name, blob, part.filename || "file");
      } else if (part.value !== undefined) {
        form.append(part.name, String(part.value));
      }
    }
    return form;
  }
  return undefined;
}

async function executeProviderHttpFetch(
  request,
  { fetchImpl = globalThis.fetch, strictOffline = isStrictOfflineMode() } = {}
) {
  if (!request || typeof request.url !== "string") {
    throw new Error("Invalid provider fetch request");
  }
  const method = String(request.method || "GET").toUpperCase();
  if (!ALLOWED_METHODS.has(method)) {
    throw new Error("Unsupported HTTP method");
  }
  const parsed = validateProviderUrl(request.url, { strictOffline });
  const headers = sanitizeHeaders(request.headers);
  const body = method === "GET" || method === "HEAD" ? undefined : buildBody(request);
  const timeoutMs = Math.min(
    Math.max(Number(request.timeoutMs) || DEFAULT_TIMEOUT_MS, 500),
    120_000
  );
  const redirectMode =
    request.redirect === "manual" || request.redirect === "error" ? "manual" : "follow";

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchImpl(parsed.toString(), {
      method,
      headers,
      body,
      credentials: "omit",
      redirect: redirectMode,
      signal: controller.signal,
    });
    if (redirectMode === "follow" && response.url && response.url !== parsed.toString()) {
      validateProviderUrl(response.url, { strictOffline });
    }
    const responseHeaders = {};
    response.headers.forEach((value, key) => {
      responseHeaders[key.toLowerCase()] = value;
    });
    if (response.type === "opaqueredirect") {
      return {
        ok: false,
        status: 0,
        statusText: "",
        type: "opaqueredirect",
        headers: responseHeaders,
        bodyText: "",
      };
    }
    const bodyText = await readBoundedBody(response);
    return {
      ok: response.ok,
      status: response.status,
      statusText: response.statusText || "",
      type: response.type || "basic",
      headers: responseHeaders,
      bodyText,
    };
  } finally {
    clearTimeout(timer);
  }
}

function registerProviderHttpProxy({ ipcMain, windows }) {
  ipcMain.handle("provider-http-fetch", async (event, request) => {
    if (
      !isFromWindow(event, windows.controlPanelWindow) &&
      !isFromWindow(event, windows.mainWindow)
    ) {
      throw new Error("Unauthorized provider fetch sender");
    }
    return executeProviderHttpFetch(request);
  });
}

module.exports = {
  isStrictOfflineMode,
  isLoopbackHost,
  validateProviderUrl,
  executeProviderHttpFetch,
  registerProviderHttpProxy,
};
