import bcrypt from "bcrypt";
import express from "express";
import jwt from "jsonwebtoken";
import type { PoolClient } from "pg";
import request from "supertest";
import { describe, expect, it, vi } from "vitest";
import { createApp } from "../src/app";
import type { DbPoolLike } from "../src/db/pool";
import { requireAuth, requireRole } from "../src/middleware/auth";
import { errorHandler } from "../src/middleware/errorHandler";
import {
  type AuthOptions,
  bootstrapAdmin,
  signAccessToken
} from "../src/services/authService";

const TEST_AUTH: AuthOptions = {
  jwtSecret: "test-only-jwt-secret-that-is-at-least-32-chars",
  jwtExpiresIn: "1h",
  bcryptRounds: 4 // Fast hash rounds strictly for unit tests
};

interface StoredUser {
  id: string;
  name: string;
  email: string;
  password_hash: string;
  role: "fan" | "admin";
}

function createInMemoryUsersPool(initialUsers: StoredUser[] = []) {
  const users = [...initialUsers];
  let counter = users.length + 1;

  const query = vi.fn(async (sql: string, params: unknown[] = []) => {
    if (sql.includes("INSERT INTO users")) {
      const [name, email, passwordHash] = params as [string, string, string];
      const normalized = email.toLowerCase();
      if (users.some((u) => u.email.toLowerCase() === normalized)) {
        const err = new Error("duplicate key value violates unique constraint") as Error & {
          code: string;
        };
        err.code = "23505";
        throw err;
      }
      const role: "fan" | "admin" = sql.includes("'admin'") ? "admin" : "fan";
      const created: StoredUser = {
        id: `user-${counter++}`,
        name,
        email: normalized,
        password_hash: passwordHash,
        role
      };
      users.push(created);
      return {
        rows: [{ id: created.id, name: created.name, email: created.email, role: created.role }],
        rowCount: 1
      };
    }

    if (sql.includes("FROM users") && sql.includes("lower(email)")) {
      const email = String(params[0]).toLowerCase();
      const found = users.find((u) => u.email.toLowerCase() === email);
      return {
        rows: found ? [found] : [],
        rowCount: found ? 1 : 0
      };
    }

    return { rows: [], rowCount: 0 };
  });

  const pool: Pick<DbPoolLike, "query" | "connect"> = { query, connect: vi.fn() };
  return { pool, users, query };
}

describe("POST /api/auth/signup", () => {
  it("creates a fan user with bcrypt-hashed password and never exposes password_hash", async () => {
    const { pool, users } = createInMemoryUsersPool();
    const app = createApp({ pool, auth: TEST_AUTH });

    const res = await request(app).post("/api/auth/signup").send({
      email: "Fan@Example.com",
      password: "strongpassword123",
      name: "Virat Fan"
    });

    expect(res.status).toBe(201);
    expect(res.body.token).toBeTypeOf("string");
    expect(res.body.user).toEqual({
      id: "user-1",
      name: "Virat Fan",
      email: "fan@example.com",
      role: "fan"
    });
    expect(res.body.user).not.toHaveProperty("password_hash");
    expect(res.text).not.toContain("strongpassword123");

    expect(users).toHaveLength(1);
    expect(users[0]?.password_hash).not.toBe("strongpassword123");
    expect(await bcrypt.compare("strongpassword123", users[0]!.password_hash)).toBe(true);
  });

  it("ignores any role field in public signup and always assigns role 'fan'", async () => {
    const { pool, users } = createInMemoryUsersPool();
    const app = createApp({ pool, auth: TEST_AUTH });

    const res = await request(app).post("/api/auth/signup").send({
      email: "attacker@example.com",
      password: "strongpassword123",
      name: "Sneaky User",
      role: "admin"
    });

    expect(res.status).toBe(201);
    expect(res.body.user.role).toBe("fan");
    expect(users[0]?.role).toBe("fan");
  });

  it("prevents duplicate email registrations with 409 Conflict", async () => {
    const { pool } = createInMemoryUsersPool();
    const app = createApp({ pool, auth: TEST_AUTH });

    const first = await request(app).post("/api/auth/signup").send({
      email: "dup@example.com",
      password: "strongpassword123",
      name: "First User"
    });
    expect(first.status).toBe(201);

    const second = await request(app).post("/api/auth/signup").send({
      email: "DUP@example.com",
      password: "anotherpassword123",
      name: "Second User"
    });
    expect(second.status).toBe(409);
    expect(second.body.code).toBe("EMAIL_EXISTS");
  });

  it("validates email, name, and password on signup", async () => {
    const { pool } = createInMemoryUsersPool();
    const app = createApp({ pool, auth: TEST_AUTH });

    const badEmail = await request(app).post("/api/auth/signup").send({
      email: "not-an-email",
      password: "strongpassword123",
      name: "Valid Name"
    });
    expect(badEmail.status).toBe(400);

    const shortPassword = await request(app).post("/api/auth/signup").send({
      email: "valid@example.com",
      password: "short",
      name: "Valid Name"
    });
    expect(shortPassword.status).toBe(400);

    const shortName = await request(app).post("/api/auth/signup").send({
      email: "valid@example.com",
      password: "strongpassword123",
      name: "A"
    });
    expect(shortName.status).toBe(400);
  });
});

describe("POST /api/auth/login", () => {
  it("authenticates valid credentials and returns token + user without password hash", async () => {
    const passwordHash = await bcrypt.hash("correcthorsebatterystaple", 4);
    const { pool } = createInMemoryUsersPool([
      {
        id: "user-42",
        name: "Rohit Fan",
        email: "rohit@example.com",
        password_hash: passwordHash,
        role: "fan"
      }
    ]);
    const app = createApp({ pool, auth: TEST_AUTH });

    const res = await request(app).post("/api/auth/login").send({
      email: "Rohit@Example.com",
      password: "correcthorsebatterystaple"
    });

    expect(res.status).toBe(200);
    expect(res.body.token).toBeTypeOf("string");
    expect(res.body.user).toEqual({
      id: "user-42",
      name: "Rohit Fan",
      email: "rohit@example.com",
      role: "fan"
    });
    expect(res.body.user).not.toHaveProperty("password_hash");
  });

  it("rejects wrong password and unknown email with identical 401 message", async () => {
    const passwordHash = await bcrypt.hash("correctpassword", 4);
    const { pool } = createInMemoryUsersPool([
      {
        id: "user-99",
        name: "Test Fan",
        email: "test@example.com",
        password_hash: passwordHash,
        role: "fan"
      }
    ]);
    const app = createApp({ pool, auth: TEST_AUTH });

    const wrongPw = await request(app).post("/api/auth/login").send({
      email: "test@example.com",
      password: "wrongpassword"
    });
    const unknownEmail = await request(app).post("/api/auth/login").send({
      email: "missing@example.com",
      password: "wrongpassword"
    });

    expect(wrongPw.status).toBe(401);
    expect(unknownEmail.status).toBe(401);
    expect(wrongPw.body).toEqual(unknownEmail.body);
  });
});

describe("Bearer token middleware and role authorization", () => {
  function createRbacTestApp() {
    const app = express();
    app.get(
      "/fan-or-admin",
      requireAuth(TEST_AUTH.jwtSecret),
      requireRole("fan", "admin"),
      (req, res) => {
        res.status(200).json({ role: req.user?.role, id: req.user?.id });
      }
    );
    app.get(
      "/admin-only",
      requireAuth(TEST_AUTH.jwtSecret),
      requireRole("admin"),
      (req, res) => {
        res.status(200).json({ ok: true, role: req.user?.role });
      }
    );
    app.use(errorHandler);
    return app;
  }

  it("allows valid fan token on GET /api/auth/me and rejects missing/invalid/expired tokens", async () => {
    const { pool } = createInMemoryUsersPool();
    const app = createApp({ pool, auth: TEST_AUTH });

    const fanToken = signAccessToken(
      { id: "fan-1", name: "Fan User", email: "fan@example.com", role: "fan" },
      TEST_AUTH.jwtSecret,
      "1h"
    );

    const okRes = await request(app)
      .get("/api/auth/me")
      .set("Authorization", `Bearer ${fanToken}`);
    expect(okRes.status).toBe(200);
    expect(okRes.body.user).toEqual({
      id: "fan-1",
      name: "Fan User",
      email: "fan@example.com",
      role: "fan"
    });

    const missingRes = await request(app).get("/api/auth/me");
    expect(missingRes.status).toBe(401);
    expect(missingRes.body.code).toBe("MISSING_TOKEN");

    const invalidRes = await request(app)
      .get("/api/auth/me")
      .set("Authorization", "Bearer not-a-valid-jwt");
    expect(invalidRes.status).toBe(401);
    expect(invalidRes.body.code).toBe("INVALID_TOKEN");

    const expiredToken = jwt.sign(
      { email: "fan@example.com", name: "Fan User", role: "fan" },
      TEST_AUTH.jwtSecret,
      { algorithm: "HS256", subject: "fan-1", expiresIn: -10 }
    );
    const expiredRes = await request(app)
      .get("/api/auth/me")
      .set("Authorization", `Bearer ${expiredToken}`);
    expect(expiredRes.status).toBe(401);
    expect(expiredRes.body.code).toBe("TOKEN_EXPIRED");
  });

  it("separates fan and admin permissions on protected routes", async () => {
    const app = createRbacTestApp();

    const fanToken = signAccessToken(
      { id: "fan-1", name: "Fan User", email: "fan@example.com", role: "fan" },
      TEST_AUTH.jwtSecret,
      "1h"
    );
    const adminToken = signAccessToken(
      { id: "admin-1", name: "Admin User", email: "admin@example.com", role: "admin" },
      TEST_AUTH.jwtSecret,
      "1h"
    );

    const fanGeneral = await request(app)
      .get("/fan-or-admin")
      .set("Authorization", `Bearer ${fanToken}`);
    expect(fanGeneral.status).toBe(200);

    const fanAdminOnly = await request(app)
      .get("/admin-only")
      .set("Authorization", `Bearer ${fanToken}`);
    expect(fanAdminOnly.status).toBe(403);
    expect(fanAdminOnly.body.code).toBe("FORBIDDEN");

    const adminAllowed = await request(app)
      .get("/admin-only")
      .set("Authorization", `Bearer ${adminToken}`);
    expect(adminAllowed.status).toBe(200);
    expect(adminAllowed.body).toEqual({ ok: true, role: "admin" });
  });
});

describe("Controlled admin bootstrap", () => {
  it("skips when ADMIN_EMAIL or ADMIN_PASSWORD is not provided", async () => {
    const pool = { connect: vi.fn() };
    const res = await bootstrapAdmin(pool, {
      email: "",
      password: "",
      name: "Admin",
      bcryptRounds: 4
    });
    expect(res).toEqual({ created: false, skipped: true });
    expect(pool.connect).not.toHaveBeenCalled();
  });

  it("creates an admin user transactionally with bcrypt hash and does not duplicate on rerun", async () => {
    const executed: Array<{ sql: string; values?: unknown[] }> = [];
    const client = {
      query: vi.fn(async (sql: string, values?: unknown[]) => {
        executed.push({ sql, values });
        if (sql.includes("SELECT id FROM users")) {
          return { rows: [], rowCount: 0 };
        }
        return { rows: [], rowCount: 1 };
      }),
      release: vi.fn()
    };
    const pool = { connect: vi.fn().mockResolvedValue(client as unknown as PoolClient) };

    const res = await bootstrapAdmin(pool, {
      email: "Admin@Example.com",
      password: "super-secure-admin-password",
      name: "Match Admin",
      bcryptRounds: 4
    });

    expect(res).toEqual({ created: true, skipped: false });
    expect(executed[0]?.sql).toBe("BEGIN");
    expect(executed[2]?.sql).toContain("'admin'");
    const insertedHash = String(executed[2]?.values?.[2]);
    expect(insertedHash).not.toBe("super-secure-admin-password");
    expect(await bcrypt.compare("super-secure-admin-password", insertedHash)).toBe(true);
    expect(executed[3]?.sql).toBe("COMMIT");
    expect(client.release).toHaveBeenCalledOnce();
  });
});
