import { Router, type NextFunction, type Request, type Response } from "express";
import type { DbPoolLike } from "../db/pool";
import { requireAuth } from "../middleware/auth";
import { type AuthOptions, loginUser, signupUser } from "../services/authService";

export function createAuthRouter(
  pool: Pick<DbPoolLike, "query">,
  options: AuthOptions
): Router {
  const router = Router();

  router.post("/signup", async (req: Request, res: Response, next: NextFunction) => {
    try {
      const body = (req.body ?? {}) as Record<string, unknown>;
      const result = await signupUser(
        pool,
        {
          email: body.email,
          password: body.password,
          name: body.name
        },
        options
      );
      res.status(201).json(result);
    } catch (error) {
      next(error);
    }
  });

  router.post("/login", async (req: Request, res: Response, next: NextFunction) => {
    try {
      const body = (req.body ?? {}) as Record<string, unknown>;
      const result = await loginUser(
        pool,
        {
          email: body.email,
          password: body.password
        },
        options
      );
      res.status(200).json(result);
    } catch (error) {
      next(error);
    }
  });

  router.get("/me", requireAuth(options.jwtSecret), (req: Request, res: Response) => {
    res.status(200).json({ user: req.user });
  });

  return router;
}
