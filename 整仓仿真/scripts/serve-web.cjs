#!/usr/bin/env node
"use strict";

const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");

const ROOT_DIR = path.resolve(__dirname, "..");
const DEFAULT_HOST = "127.0.0.1";
const DEFAULT_PORT = 4173;

const MIME_TYPES = Object.freeze({
  ".html": "text/html; charset=utf-8",
  ".htm": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".cjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".csv": "text/csv; charset=utf-8",
  ".svg": "image/svg+xml; charset=utf-8",
  ".md": "text/markdown; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".wasm": "application/wasm"
});

function resolveSafePath(urlPathname, rootDir = ROOT_DIR) {
  let decoded;
  try {
    decoded = decodeURIComponent(urlPathname);
  } catch {
    return {status: 400, error: "Malformed URI"};
  }
  if (decoded.includes("\0")) {
    return {status: 400, error: "Null byte in path"};
  }
  // Reject alternate separators on every host, before POSIX normalization.
  if (decoded.includes("\\") || decoded.split("/").includes("..")) {
    return {status: 403, error: "Path traversal"};
  }
  const normalized = path.posix.normalize(decoded);
  const rel = normalized.replace(/^\/+/, "");
  const resolvedRoot = path.resolve(rootDir);
  const fullPath = path.resolve(resolvedRoot, rel);
  if (fullPath !== resolvedRoot && !fullPath.startsWith(resolvedRoot + path.sep)) {
    return {status: 403, error: "Forbidden"};
  }
  return {status: 200, fullPath};
}

function createServer(rootDir = ROOT_DIR) {
  return http.createServer((req, res) => {
    const method = req.method || "GET";
    if (method !== "GET" && method !== "HEAD") {
      res.writeHead(405, {"Content-Type": "text/plain; charset=utf-8", Allow: "GET, HEAD"});
      res.end("Method Not Allowed\n");
      return;
    }

    let pathname;
    try {
      const parsed = new URL(req.url || "/", "http://127.0.0.1");
      pathname = parsed.pathname;
    } catch {
      res.writeHead(400, {"Content-Type": "text/plain; charset=utf-8"});
      res.end("Bad Request\n");
      return;
    }

    if (pathname === "/" || pathname === "/index.html") {
      res.writeHead(302, {Location: "/web/index.html#normal", "Cache-Control": "no-store"});
      res.end();
      return;
    }

    const resolved = resolveSafePath(pathname, rootDir);
    if (resolved.status !== 200) {
      res.writeHead(resolved.status, {"Content-Type": "text/plain; charset=utf-8"});
      res.end(resolved.error + "\n");
      return;
    }

    fs.stat(resolved.fullPath, (err, stat) => {
      if (err || !stat.isFile()) {
        res.writeHead(404, {"Content-Type": "text/plain; charset=utf-8"});
        res.end("Not Found\n");
        return;
      }
      const ext = path.extname(resolved.fullPath).toLowerCase();
      const contentType = MIME_TYPES[ext] || "application/octet-stream";
      res.writeHead(200, {
        "Content-Type": contentType,
        "Content-Length": stat.size,
        "Cache-Control": "no-store"
      });
      if (method === "HEAD") {
        res.end();
        return;
      }
      const stream = fs.createReadStream(resolved.fullPath);
      stream.on("error", () => {
        if (!res.headersSent) {
          res.writeHead(500, {"Content-Type": "text/plain; charset=utf-8"});
        }
        res.end("Internal Server Error\n");
      });
      stream.pipe(res);
    });
  });
}

function parsePort(argv = process.argv.slice(2)) {
  let raw = process.env.PORT;
  for (const arg of argv) {
    if (arg.startsWith("--port=")) {
      raw = arg.slice("--port=".length);
    }
  }
  if (raw === undefined || raw === "") return DEFAULT_PORT;
  const port = Number(raw);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error(`Invalid port: ${raw}`);
  }
  return port;
}

function main() {
  const port = parsePort();
  const server = createServer(ROOT_DIR);

  const shutdown = (signal) => {
    process.stdout.write(`\nReceived ${signal}, shutting down server...\n`);
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 2000).unref();
  };
  process.on("SIGINT", () => shutdown("SIGINT"));
  process.on("SIGTERM", () => shutdown("SIGTERM"));

  server.listen(port, DEFAULT_HOST, () => {
    const addr = server.address();
    const boundPort = typeof addr === "object" && addr ? addr.port : port;
    process.stdout.write(`CoPatrol simulation server listening at http://${DEFAULT_HOST}:${boundPort}/web/index.html#normal\n`);
    process.stdout.write(`Serving directory: ${ROOT_DIR}\n`);
    process.stdout.write("Press Ctrl+C to stop.\n");
  });
}

if (require.main === module) {
  main();
}

module.exports = {ROOT_DIR, DEFAULT_HOST, DEFAULT_PORT, MIME_TYPES, resolveSafePath, createServer, parsePort};
