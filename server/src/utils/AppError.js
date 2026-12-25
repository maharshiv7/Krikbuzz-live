export class AppError extends Error {
  constructor(statusCode, message, details = undefined) {
    super(message);
    this.name = "AppError";
    this.statusCode = statusCode;
    if (details !== undefined) {
      this.details = details;
    }
  }
}
