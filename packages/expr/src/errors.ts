/** Thrown by `parse` for any syntax problem. `position` is a 0-based character offset. */
export class ParseError extends Error {
  readonly position: number;
  readonly expression: string;

  constructor(message: string, position: number, expression: string) {
    super(`${message} (at position ${position})`);
    this.name = 'ParseError';
    this.position = position;
    this.expression = expression;
  }
}
