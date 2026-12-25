import express from "express";
import request from "supertest";
import { describe, expect, it, vi } from "vitest";
import { createApp } from "../src/app";
import type { DbPoolLike } from "../src/db/pool";
import { AppError, errorHandler } from "../src/middleware/errorHandler";

function createMockPool(): Pick<DbPoolLike, "query" | "connect"> {
  return {
    query: vi.fn().mockResolvedValue({ rows: [], rowCount: 0 }),
    connect: vi.fn()
  };
}

describe("GET /api/health", () => {
  it("returns 200 and exact body {\"status\":\"ok\"}", async () => {
    const app = createApp({ pool: createMockPool() });
    const res = await request(app).get("/api/health");

    expect(res.status).toBe(200);
    expect(res.headers["content-type"]).toMatch(/application\/json/);
    expect(res.text).toBe('{"status":"ok"}');
    expect(res.body).toEqual({ status: "ok" });
  });

  it("does not expose x-powered-by header", async () => {
    const app = createApp({ pool: createMockPool() });
    const res = await request(app).get("/api/health");

    expect(res.headers["x-powered-by"]).toBeUndefined();
  });
});

describe("Security-conscious error handling", () => {
  it("returns structured 404 for unknown routes", async () => {
    const app = createApp({ pool: createMockPool() });
    const res = await request(app).get("/api/does-not-exist");

    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      error: "Resource not found",
      code: "NOT_FOUND"
    });
  });

  it("returns 400 on malformed JSON without leaking stack trace", async () => {
    const app = createApp({ pool: createMockPool() });
    const res = await request(app)
      .post("/api/health")
      .set("Content-Type", "application/json")
      .send("{bad json");

    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      error: "Invalid JSON payload",
      code: "INVALID_JSON"
    });
  });

  it("masks unexpected errors and supports AppError", async () => {
    const consoleSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const testApp = express();

    testApp.get("/app-error", (_req, _res, next) => {
      next(new AppError(403, "Forbidden action", "FORBIDDEN"));
    });

    testApp.get("/boom", (_req, _res, next) => {
      next(new Error("password=secret-db-password connection refused"));
    });

    testApp.use(errorHandler);

    const appErrRes = await request(testApp).get("/app-error");
    expect(appErrRes.status).toBe(403);
    expect(appErrRes.body).toEqual({
      error: "Forbidden action",
      code: "FORBIDDEN"
    });

    const boomRes = await request(testApp).get("/boom");
    expect(boomRes.status).toBe(500);
    expect(boomRes.body).toEqual({
      error: "Internal server error",
      code: "INTERNAL_SERVER_ERROR"
    });
    expect(boomRes.text).not.toContain("secret-db-password");
    expect(consoleSpy).toHaveBeenCalledOnce();
  });
});
