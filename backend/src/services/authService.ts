import bcrypt from "bcrypt";
import jwt, { type SignOptions } from "jsonwebtoken";
import { type DbPoolLike, withTransaction } from "../db/pool";
import { AppError } from "../middleware/errorHandler";

export type UserRole = "fan" | "admin";

export interface PublicUser {
  id: string;
  name: string;
  email: string;
  role: UserRole;
}

export interface UserRow extends PublicUser {
  password_hash: string;
}

export interface AuthResponse {
  token: string;
  user: PublicUser;
}

export interface AuthOptions {
  jwtSecret: string;
  jwtExpiresIn: string;
  bcryptRounds: number;
}

export interface SignupInput {
  email?: unknown;
  password?: unknown;
  name?: unknown;
}

export interface LoginInput {
  email?: unknown;
  password?: unknown;
}

export interface AdminBootstrapInput {
  email: string;
  password: string;
  name: string;
  bcryptRounds: number;
}

export interface AdminBootstrapResult {
  created: boolean;
  skipped: boolean;
}

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MIN_PASSWORD_LENGTH = 8;
const MAX_PASSWORD_LENGTH = 128;

export function toPublicUser(row: PublicUser | UserRow): PublicUser {
  return {
    id: row.id,
    name: row.name,
    email: row.email,
    role: row.role
  };
}

function normalizeEmail(raw: unknown): string {
  if (typeof raw !== "string") {
    throw new AppError(400, "Valid email is required", "INVALID_EMAIL");
  }
  const email = raw.trim().toLowerCase();
  if (!EMAIL_PATTERN.test(email) || email.length > 255) {
    throw new AppError(400, "Valid email is required", "INVALID_EMAIL");
  }
  return email;
}

function validateName(raw: unknown): string {
  if (typeof raw !== "string") {
    throw new AppError(400, "Name is required", "INVALID_NAME");
  }
  const name = raw.trim();
  if (name.length < 2 || name.length > 120) {
    throw new AppError(400, "Name must be between 2 and 120 characters", "INVALID_NAME");
  }
  return name;
}

function validatePassword(raw: unknown): string {
  if (typeof raw !== "string") {
    throw new AppError(400, "Password is required", "INVALID_PASSWORD");
  }
  if (raw.length < MIN_PASSWORD_LENGTH || raw.length > MAX_PASSWORD_LENGTH) {
    throw new AppError(
      400,
      `Password must be between ${MIN_PASSWORD_LENGTH} and ${MAX_PASSWORD_LENGTH} characters`,
      "INVALID_PASSWORD"
    );
  }
  return raw;
}

export async function hashPassword(password: string, rounds: number): Promise<string> {
  return bcrypt.hash(password, rounds);
}

export async function verifyPassword(password: string, hash: string): Promise<boolean> {
  return bcrypt.compare(password, hash);
}

export function signAccessToken(user: PublicUser, jwtSecret: string, jwtExpiresIn: string): string {
  if (!jwtSecret) {
    throw new Error("JWT secret is required to sign tokens");
  }
  const options: SignOptions = {
    algorithm: "HS256",
    subject: user.id,
    expiresIn: jwtExpiresIn as SignOptions["expiresIn"]
  };
  return jwt.sign(
    {
      email: user.email,
      name: user.name,
      role: user.role
    },
    jwtSecret,
    options
  );
}

export function verifyAccessToken(token: string, jwtSecret: string): PublicUser {
  if (!jwtSecret) {
    throw new Error("JWT secret is required to verify tokens");
  }

  let decoded: string | jwt.JwtPayload;
  try {
    decoded = jwt.verify(token, jwtSecret, { algorithms: ["HS256"] });
  } catch (err) {
    if (err instanceof jwt.TokenExpiredError) {
      throw new AppError(401, "Authentication token has expired", "TOKEN_EXPIRED");
    }
    throw new AppError(401, "Invalid authentication token", "INVALID_TOKEN");
  }

  if (typeof decoded === "string") {
    throw new AppError(401, "Invalid authentication token payload", "INVALID_TOKEN");
  }

  const id = decoded.sub;
  const email = decoded.email;
  const name = decoded.name;
  const role = decoded.role;

  if (
    typeof id !== "string" ||
    id.length === 0 ||
    typeof email !== "string" ||
    email.length === 0 ||
    typeof name !== "string" ||
    name.length === 0 ||
    (role !== "fan" && role !== "admin")
  ) {
    throw new AppError(401, "Invalid authentication token claims", "INVALID_TOKEN");
  }

  return { id, name, email, role };
}

function isUniqueViolation(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: unknown }).code === "23505"
  );
}

export async function signupUser(
  pool: Pick<DbPoolLike, "query">,
  input: SignupInput,
  options: AuthOptions
): Promise<AuthResponse> {
  const email = normalizeEmail(input.email);
  const name = validateName(input.name);
  const password = validatePassword(input.password);
  const passwordHash = await hashPassword(password, options.bcryptRounds);

  // Public signup ALWAYS assigns role 'fan' regardless of request body fields.
  let inserted: PublicUser;
  try {
    const result = await pool.query<PublicUser>(
      `
      INSERT INTO users (name, email, password_hash, role)
      VALUES ($1, $2, $3, 'fan')
      RETURNING id, name, email, role;
      `,
      [name, email, passwordHash]
    );
    const row = result.rows[0];
    if (!row) {
      throw new AppError(500, "Failed to create user account", "USER_CREATE_FAILED");
    }
    inserted = toPublicUser(row);
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw new AppError(409, "An account with this email already exists", "EMAIL_EXISTS");
    }
    throw error;
  }

  const token = signAccessToken(inserted, options.jwtSecret, options.jwtExpiresIn);
  return { token, user: inserted };
}

export async function loginUser(
  pool: Pick<DbPoolLike, "query">,
  input: LoginInput,
  options: AuthOptions
): Promise<AuthResponse> {
  const email = normalizeEmail(input.email);
  if (typeof input.password !== "string" || input.password.length === 0) {
    throw new AppError(400, "Password is required", "INVALID_PASSWORD");
  }

  const result = await pool.query<UserRow>(
    `
    SELECT id, name, email, role, password_hash
    FROM users
    WHERE lower(email) = $1
    LIMIT 1;
    `,
    [email]
  );

  const row = result.rows[0];
  if (!row) {
    throw new AppError(401, "Invalid email or password", "INVALID_CREDENTIALS");
  }

  const valid = await verifyPassword(input.password, row.password_hash);
  if (!valid) {
    throw new AppError(401, "Invalid email or password", "INVALID_CREDENTIALS");
  }

  const user = toPublicUser(row);
  const token = signAccessToken(user, options.jwtSecret, options.jwtExpiresIn);
  return { token, user };
}

export async function bootstrapAdmin(
  pool: Pick<DbPoolLike, "connect">,
  input: AdminBootstrapInput
): Promise<AdminBootstrapResult> {
  const email = input.email.trim().toLowerCase();
  if (!email || !input.password) {
    return { created: false, skipped: true };
  }

  const validatedEmail = normalizeEmail(email);
  const validatedName = validateName(input.name || "Admin");
  const validatedPassword = validatePassword(input.password);
  const passwordHash = await hashPassword(validatedPassword, input.bcryptRounds);

  return withTransaction(pool, async (client) => {
    const existing = await client.query<{ id: string }>(
      "SELECT id FROM users WHERE lower(email) = $1 LIMIT 1",
      [validatedEmail]
    );
    if (existing.rows.length > 0) {
      return { created: false, skipped: false };
    }

    await client.query(
      `
      INSERT INTO users (name, email, password_hash, role)
      VALUES ($1, $2, $3, 'admin')
      ON CONFLICT (email) DO NOTHING;
      `,
      [validatedName, validatedEmail, passwordHash]
    );

    return { created: true, skipped: false };
  });
}
