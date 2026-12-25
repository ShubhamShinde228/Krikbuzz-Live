import http from "node:http";
import type { AddressInfo } from "node:net";
import type { PoolClient } from "pg";
import request from "supertest";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WebSocket } from "ws";
import { createApp } from "../src/app";
import { WsHub } from "../src/realtime/wsHub";
import { type AuthOptions, signAccessToken } from "../src/services/authService";
import type { ChatMessage } from "../src/services/chatService";
import {
  AiModerationService,
  type ModerationResult,
  type ModerationService,
  parseModerationResponse
} from "../src/services/moderationService";
import { SlidingWindowRateLimiter } from "../src/services/rateLimiter";

const TEST_AUTH: AuthOptions = {
  jwtSecret: "test-only-jwt-secret-that-is-at-least-32-chars",
  jwtExpiresIn: "1h",
  bcryptRounds: 4
};

interface TestUser {
  id: string;
  name: string;
  email: string;
  role: "fan" | "admin";
}

interface StoredChatRow {
  id: number;
  match_id: string;
  user_id: string;
  text: string;
  moderation_category: string;
  created_at: string;
}

function tokenFor(user: TestUser): string {
  return signAccessToken(user, TEST_AUTH.jwtSecret, "1h");
}

function createInMemoryChatPool(
  matchIds: string[] = ["demo"],
  users: TestUser[] = []
) {
  const userMap = new Map<string, TestUser>(users.map((u) => [u.id, u]));
  const messages: StoredChatRow[] = [];

  const runQuery = async (sql: string, params: unknown[] = []) => {
    if (sql === "BEGIN" || sql === "COMMIT" || sql === "ROLLBACK") {
      return { rows: [], rowCount: 0 };
    }

    if (sql.includes("SELECT id FROM matches WHERE id = $1")) {
      const id = String(params[0]);
      return matchIds.includes(id)
        ? { rows: [{ id }], rowCount: 1 }
        : { rows: [], rowCount: 0 };
    }

    if (sql.includes("INSERT INTO chat_messages")) {
      const [matchId, userId, text, category] = params as [string, string, string, string];
      const row: StoredChatRow = {
        id: messages.length + 1,
        match_id: matchId,
        user_id: userId,
        text,
        moderation_category: category,
        created_at: new Date(1_700_000_000_000 + messages.length * 1000).toISOString()
      };
      messages.push(row);
      return { rows: [row], rowCount: 1 };
    }

    if (sql.includes("FROM chat_messages c") && sql.includes("JOIN users u")) {
      const matchId = String(params[0]);
      const limit = Number(params[1] ?? 50);
      const rows = messages
        .filter((m) => m.match_id === matchId)
        .slice(0, limit)
        .map((m) => ({
          id: m.id,
          match_id: m.match_id,
          user_id: m.user_id,
          name: userMap.get(m.user_id)?.name ?? "Unknown",
          text: m.text,
          created_at: m.created_at
        }));
      return { rows, rowCount: rows.length };
    }

    return { rows: [], rowCount: 0 };
  };

  const client = {
    query: vi.fn(runQuery),
    release: vi.fn()
  };

  const pool = {
    query: vi.fn(runQuery),
    connect: vi.fn(async () => client as unknown as PoolClient)
  };

  return { pool, messages };
}

function createStubModeration(result: ModerationResult): ModerationService {
  return {
    moderateMessage: vi.fn().mockResolvedValue(result)
  };
}

describe("Chat authentication, anti-spoofing, and validation", () => {
  const fan: TestUser = { id: "fan-1", name: "Ananya", email: "ananya@example.com", role: "fan" };
  const admin: TestUser = { id: "admin-1", name: "Admin", email: "admin@example.com", role: "admin" };

  it("rejects unauthenticated and admin users, accepts fan, and ignores spoofed user_id", async () => {
    const { pool, messages } = createInMemoryChatPool(["demo"], [fan, admin]);
    const moderationService = createStubModeration({
      allowed: true,
      category: "safe",
      reason: "Normal cricket discussion"
    });
    const rateLimiter = new SlidingWindowRateLimiter({ maxRequests: 5, windowMs: 10_000 });
    const app = createApp({ pool, auth: TEST_AUTH, chat: { rateLimiter, moderationService } });

    const unauth = await request(app)
      .post("/api/matches/demo/chat")
      .send({ text: "Great shot!" });
    expect(unauth.status).toBe(401);

    const adminRes = await request(app)
      .post("/api/matches/demo/chat")
      .set("Authorization", `Bearer ${tokenFor(admin)}`)
      .send({ text: "Great shot!" });
    expect(adminRes.status).toBe(403);

    const fanRes = await request(app)
      .post("/api/matches/demo/chat")
      .set("Authorization", `Bearer ${tokenFor(fan)}`)
      .send({
        text: "What a fantastic six!",
        user_id: "spoofed-id",
        name: "Fake User",
        role: "admin"
      });
    expect(fanRes.status).toBe(201);
    expect(fanRes.body.message.user_id).toBe("fan-1");
    expect(fanRes.body.message.name).toBe("Ananya");
    expect(messages).toHaveLength(1);
    expect(messages[0]?.user_id).toBe("fan-1");
  });

  it("rejects empty, oversized, HTML/script, malformed, and unknown-match requests", async () => {
    const { pool } = createInMemoryChatPool(["demo"], [fan]);
    const moderationService = createStubModeration({
      allowed: true,
      category: "safe",
      reason: "Safe"
    });
    const rateLimiter = new SlidingWindowRateLimiter({ maxRequests: 20, windowMs: 10_000 });
    const app = createApp({ pool, auth: TEST_AUTH, chat: { rateLimiter, moderationService } });
    const authHeader = `Bearer ${tokenFor(fan)}`;

    const empty = await request(app)
      .post("/api/matches/demo/chat")
      .set("Authorization", authHeader)
      .send({ text: "   " });
    expect(empty.status).toBe(400);

    const tooLong = await request(app)
      .post("/api/matches/demo/chat")
      .set("Authorization", authHeader)
      .send({ text: "a".repeat(501) });
    expect(tooLong.status).toBe(400);

    const script = await request(app)
      .post("/api/matches/demo/chat")
      .set("Authorization", authHeader)
      .send({ text: "<script>alert(1)</script>" });
    expect(script.status).toBe(400);

    const nonString = await request(app)
      .post("/api/matches/demo/chat")
      .set("Authorization", authHeader)
      .send({ text: 12345 });
    expect(nonString.status).toBe(400);

    const unknownMatch = await request(app)
      .post("/api/matches/no-such-match/chat")
      .set("Authorization", authHeader)
      .send({ text: "Hello!" });
    expect(unknownMatch.status).toBe(404);
  });
});

describe("Sliding-window rate limiter (5 messages / 10s)", () => {
  const fanA: TestUser = { id: "fan-a", name: "Alice", email: "a@example.com", role: "fan" };
  const fanB: TestUser = { id: "fan-b", name: "Bob", email: "b@example.com", role: "fan" };

  it("allows 5 messages, rejects the 6th with 429 + Retry-After, resets after window, and isolates users", async () => {
    let nowMs = 1_000_000;
    const rateLimiter = new SlidingWindowRateLimiter({
      maxRequests: 5,
      windowMs: 10_000,
      now: () => nowMs
    });
    const moderationService = createStubModeration({
      allowed: true,
      category: "safe",
      reason: "Cricket cheer"
    });
    const { pool } = createInMemoryChatPool(["demo"], [fanA, fanB]);
    const app = createApp({ pool, auth: TEST_AUTH, chat: { rateLimiter, moderationService } });

    for (let i = 0; i < 5; i++) {
      const ok = await request(app)
        .post("/api/matches/demo/chat")
        .set("Authorization", `Bearer ${tokenFor(fanA)}`)
        .send({ text: `Cheer ${i + 1}!` });
      expect(ok.status).toBe(201);
      nowMs += 500;
    }

    const sixth = await request(app)
      .post("/api/matches/demo/chat")
      .set("Authorization", `Bearer ${tokenFor(fanA)}`)
      .send({ text: "Too fast!" });
    expect(sixth.status).toBe(429);
    expect(sixth.headers["retry-after"]).toBeDefined();

    // Independent user B is NOT rate limited.
    const userB = await request(app)
      .post("/api/matches/demo/chat")
      .set("Authorization", `Bearer ${tokenFor(fanB)}`)
      .send({ text: "Go India!" });
    expect(userB.status).toBe(201);

    // Advance past 10-second sliding window.
    nowMs += 10_000;
    const afterWindow = await request(app)
      .post("/api/matches/demo/chat")
      .set("Authorization", `Bearer ${tokenFor(fanA)}`)
      .send({ text: "Back after cooldown!" });
    expect(afterWindow.status).toBe(201);
  });

  it("prevents concurrent bursts from exceeding the 5-message limit", async () => {
    const rateLimiter = new SlidingWindowRateLimiter({ maxRequests: 5, windowMs: 10_000 });
    const moderationService = createStubModeration({
      allowed: true,
      category: "safe",
      reason: "Safe"
    });
    const { pool } = createInMemoryChatPool(["demo"], [fanA]);
    const app = createApp({ pool, auth: TEST_AUTH, chat: { rateLimiter, moderationService } });

    const responses = await Promise.all(
      Array.from({ length: 8 }, (_, i) =>
        request(app)
          .post("/api/matches/demo/chat")
          .set("Authorization", `Bearer ${tokenFor(fanA)}`)
          .send({ text: `Burst ${i + 1}` })
      )
    );

    const accepted = responses.filter((r) => r.status === 201);
    const limited = responses.filter((r) => r.status === 429);
    expect(accepted).toHaveLength(5);
    expect(limited).toHaveLength(3);
  });
});

describe("AI moderation service (fail-closed) and persistence", () => {
  const fan: TestUser = { id: "fan-m", name: "Riya", email: "riya@example.com", role: "fan" };

  it("allows banter, blocks harassment/abuse with 422, and never persists blocked messages", async () => {
    const { pool, messages } = createInMemoryChatPool(["demo"], [fan]);
    const moderateMessage = vi
      .fn()
      .mockResolvedValueOnce({
        allowed: true,
        category: "safe",
        reason: "Friendly sports rivalry"
      })
      .mockResolvedValueOnce({
        allowed: false,
        category: "harassment",
        reason: "Targeted abusive language"
      });
    const rateLimiter = new SlidingWindowRateLimiter({ maxRequests: 5, windowMs: 10_000 });
    const app = createApp({
      pool,
      auth: TEST_AUTH,
      chat: { rateLimiter, moderationService: { moderateMessage } }
    });

    const banter = await request(app)
      .post("/api/matches/demo/chat")
      .set("Authorization", `Bearer ${tokenFor(fan)}`)
      .send({ text: "Aussies are going to need a miracle today!" });
    expect(banter.status).toBe(201);

    const abuse = await request(app)
      .post("/api/matches/demo/chat")
      .set("Authorization", `Bearer ${tokenFor(fan)}`)
      .send({ text: "Simulated abusive message" });
    expect(abuse.status).toBe(422);
    expect(abuse.body.code).toBe("MESSAGE_BLOCKED");
    expect(messages).toHaveLength(1);

    const history = await request(app).get("/api/matches/demo/chat?limit=50");
    expect(history.status).toBe(200);
    expect(history.body.messages).toHaveLength(1);
    expect(history.body.messages[0]).not.toHaveProperty("email");
    expect(history.body.messages[0].text).toBe("Aussies are going to need a miracle today!");
  });

  it("fails closed with 503 on malformed JSON, timeout, missing API key, and never leaks secrets", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});

    expect(() => parseModerationResponse("not-json")).toThrow(/temporarily unavailable/i);
    expect(() => parseModerationResponse('{"allowed":"yes","category":"safe","reason":"x"}')).toThrow(
      /temporarily unavailable/i
    );

    const unconfigured = new AiModerationService({ apiKey: "" });
    await expect(unconfigured.moderateMessage("Hello")).rejects.toMatchObject({ statusCode: 503 });

    const timeoutFetch = vi.fn().mockRejectedValue(Object.assign(new Error("aborted"), { name: "AbortError" }));
    const timeoutSvc = new AiModerationService({
      apiKey: "super-secret-api-key",
      fetchImpl: timeoutFetch as unknown as typeof fetch
    });
    const { pool, messages } = createInMemoryChatPool(["demo"], [fan]);
    const rateLimiter = new SlidingWindowRateLimiter({ maxRequests: 5, windowMs: 10_000 });
    const app = createApp({
      pool,
      auth: TEST_AUTH,
      chat: { rateLimiter, moderationService: timeoutSvc }
    });

    const res = await request(app)
      .post("/api/matches/demo/chat")
      .set("Authorization", `Bearer ${tokenFor(fan)}`)
      .send({ text: "Six!" });
    expect(res.status).toBe(503);
    expect(res.body.code).toBe("MODERATION_UNAVAILABLE");
    expect(res.text).not.toContain("super-secret-api-key");
    expect(messages).toHaveLength(0);
  });
});

describe("WebSocket chat broadcast and match isolation", () => {
  let server: http.Server | null = null;
  let hub: WsHub | null = null;

  afterEach(async () => {
    await hub?.close();
    hub = null;
    if (server) {
      await new Promise<void>((resolve) => server!.close(() => resolve()));
      server = null;
    }
  });

  it("broadcasts accepted chat only to the matching room and never broadcasts blocked messages", async () => {
    const fan: TestUser = { id: "fan-w", name: "Karan", email: "karan@example.com", role: "fan" };
    const { pool } = createInMemoryChatPool(["demo", "other"], [fan]);
    const moderateMessage = vi
      .fn()
      .mockResolvedValueOnce({ allowed: true, category: "safe", reason: "Safe" })
      .mockResolvedValueOnce({ allowed: false, category: "abuse", reason: "Blocked" });

    server = http.createServer();
    hub = new WsHub({ server, pool, path: "/ws", heartbeatIntervalMs: 60000 });
    await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", () => resolve()));
    const { port } = server.address() as AddressInfo;

    const app = createApp({
      pool,
      auth: TEST_AUTH,
      chat: {
        rateLimiter: new SlidingWindowRateLimiter({ maxRequests: 5, windowMs: 10_000 }),
        moderationService: { moderateMessage },
        onChatCommitted: (msg: ChatMessage) => hub!.broadcastChat(msg.match_id, msg)
      }
    });

    const demoClient = new WebSocket(`ws://127.0.0.1:${port}/ws?matchId=demo&since=0`);
    const otherClient = new WebSocket(`ws://127.0.0.1:${port}/ws?matchId=other&since=0`);
    const demoMsgs: Array<{ type: string; matchId?: string; message?: ChatMessage }> = [];
    const otherMsgs: Array<{ type: string; matchId?: string; message?: ChatMessage }> = [];
    demoClient.on("message", (d) => demoMsgs.push(JSON.parse(d.toString())));
    otherClient.on("message", (d) => otherMsgs.push(JSON.parse(d.toString())));

    await Promise.all([
      new Promise<void>((r) => demoClient.once("open", () => r())),
      new Promise<void>((r) => otherClient.once("open", () => r()))
    ]);
    await new Promise((r) => setTimeout(r, 30));

    const okRes = await request(app)
      .post("/api/matches/demo/chat")
      .set("Authorization", `Bearer ${tokenFor(fan)}`)
      .send({ text: "What a cover drive!" });
    expect(okRes.status).toBe(201);

    const blockedRes = await request(app)
      .post("/api/matches/demo/chat")
      .set("Authorization", `Bearer ${tokenFor(fan)}`)
      .send({ text: "Blocked abuse" });
    expect(blockedRes.status).toBe(422);

    await new Promise((r) => setTimeout(r, 40));

    expect(demoMsgs).toHaveLength(1);
    expect(demoMsgs[0]?.type).toBe("chat");
    expect(demoMsgs[0]?.matchId).toBe("demo");
    expect(demoMsgs[0]?.message?.text).toBe("What a cover drive!");
    expect(otherMsgs).toHaveLength(0);

    demoClient.close();
    otherClient.close();
  });
});
