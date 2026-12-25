import type { ErrorRequestHandler, NextFunction, Request, Response } from "express";

export class AppError extends Error {
  public readonly statusCode: number;
  public readonly code: string;
  public readonly publicMessage: string;
  public readonly retryAfterSeconds?: number;

  constructor(
    statusCode: number,
    publicMessage: string,
    code = "APP_ERROR",
    retryAfterSeconds?: number
  ) {
    super(publicMessage);
    this.name = "AppError";
    this.statusCode = statusCode;
    this.code = code;
    this.publicMessage = publicMessage;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

interface BodyParserError extends Error {
  status?: number;
  type?: string;
}

export function notFoundHandler(_req: Request, res: Response, _next: NextFunction): void {
  res.status(404).json({
    error: "Resource not found",
    code: "NOT_FOUND"
  });
}

export const errorHandler: ErrorRequestHandler = (
  err: unknown,
  req: Request,
  res: Response,
  next: NextFunction
): void => {
  if (res.headersSent) {
    next(err);
    return;
  }

  if (err instanceof AppError) {
    if (err.retryAfterSeconds !== undefined) {
      res.setHeader("Retry-After", String(err.retryAfterSeconds));
    }
    res.status(err.statusCode).json({
      error: err.publicMessage,
      code: err.code
    });
    return;
  }

  const parserErr = err as BodyParserError | null;
  if (parserErr && parserErr.type === "entity.parse.failed" && parserErr.status === 400) {
    res.status(400).json({
      error: "Invalid JSON payload",
      code: "INVALID_JSON"
    });
    return;
  }

  if (parserErr && parserErr.type === "entity.too.large" && parserErr.status === 413) {
    res.status(413).json({
      error: "Request payload too large",
      code: "PAYLOAD_TOO_LARGE"
    });
    return;
  }

  const safeMessage = err instanceof Error ? err.message : "Non-error exception";
  console.error("[error] Unhandled error", {
    method: req.method,
    path: req.path,
    message: safeMessage
  });

  res.status(500).json({
    error: "Internal server error",
    code: "INTERNAL_SERVER_ERROR"
  });
};
