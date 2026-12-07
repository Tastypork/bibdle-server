export class ApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

/** DATABASE_URL is missing. Database routes fail closed. The message contains no connection details. */
export class DbNotConfiguredError extends ApiError {
  constructor() {
    super(503, "db_not_configured", "Database is not configured.");
    this.name = "DbNotConfiguredError";
  }
}

/** A remote database URL does not require verified TLS. The message contains no connection details. */
export class DbTlsRequiredError extends ApiError {
  constructor() {
    super(503, "db_tls_required", "Database TLS is required.");
    this.name = "DbTlsRequiredError";
  }
}

export class ContentError extends Error {
  constructor(public problems: string[]) {
    super(problems.join("\n"));
    this.name = "ContentError";
  }
}
