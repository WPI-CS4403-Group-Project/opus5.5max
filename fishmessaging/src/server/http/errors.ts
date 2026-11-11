/** An error that is safe to show to the client. Anything else becomes a generic 500. */
export class AppError extends Error {
  readonly status: number;
  readonly code: string;
  readonly fields: Record<string, string> | undefined;

  constructor(status: number, code: string, message: string, fields?: Record<string, string>) {
    super(message);
    this.name = 'AppError';
    this.status = status;
    this.code = code;
    this.fields = fields;
  }
}

export const badRequest = (code: string, message: string) => new AppError(400, code, message);

export const invalidField = (field: string, message: string) =>
  new AppError(400, 'invalid_input', message, { [field]: message });

export const unauthorized = () => new AppError(401, 'unauthorized', 'Please sign in to continue.');

export const forbidden = (code: string, message: string) => new AppError(403, code, message);

export const notFound = (message = 'Not found.') => new AppError(404, 'not_found', message);

export const conflict = (code: string, message: string, fields?: Record<string, string>) =>
  new AppError(409, code, message, fields);
