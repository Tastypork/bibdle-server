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

export class ContentError extends Error {
  constructor(public problems: string[]) {
    super(problems.join("\n"));
    this.name = "ContentError";
  }
}
